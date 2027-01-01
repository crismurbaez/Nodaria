import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  computed,
  effect,
  ElementRef,
  EventEmitter,
  HostListener,
  inject,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  signal,
  SimpleChanges,
  untracked,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import {
  AnnotationType,
  NoteFormatConfig,
  PdfAnnotationRect,
  PdfDrawingData,
  TextAnnotation,
} from '../../core/models/annotation.model';
import { LessonBlock, PdfDocumentContent } from '../../core/models/block.model';
import { AnnotationApiService } from '../../core/services/annotation-api.service';
import { GraphApiService } from '../../core/services/graph-api.service';
import { LessonApiService } from '../../core/services/lesson-api.service';
import { MascotService } from '../../core/services/mascot.service';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import { NodariaToastService } from '../../core/services/nodaria-toast.service';
import {
  SelectionRibbonItem,
  SelectionToolbarState,
} from '../../core/services/selection-toolbar.service';
import {
  ExternalPdfAnnotation,
  PdfAnnotationInteropService,
  PdfBookmarkItem,
  PdfSearchMatch,
  PdfSearchTextItem,
} from '../../core/services/pdf-annotation-interop.service';
import { PdfRepairService } from '../../core/services/pdf-repair.service';
import { PdfSettingsService } from '../../core/services/pdf-settings.service';
import {
  NodariaFileSystemFileHandle,
  PdfStorageService,
} from '../../core/services/pdf-storage.service';
import {
  PdfViewPrefsService,
  SummaryItemPos,
  TraySortMode,
} from '../../core/services/pdf-view-prefs.service';
import { GoogleDriveSyncService } from '../../core/storage/google-drive-sync.service';
import { HybridStorageRepository } from '../../core/storage/hybrid-storage.repository';
import { SyncSettingsService } from '../../core/storage/sync-settings.service';
import {
  classifyAnnotationEndpointKind,
  CrossLinkTarget,
  formatEndpointKindLabel,
  ResolvedRelationTarget,
  StudyLinkService,
} from '../../core/services/study-link.service';
import { formatTimestamp } from '../interactive-video/youtube.util';
import {
  renderFormattedNoteHtml,
  stripNoteFormatting,
} from '../../core/utils/note-format.util';
import { KeepInViewportDirective } from '../../shared/directives/keep-in-viewport.directive';
import { RichNoteEditorComponent } from '../../shared/rich-note-editor/rich-note-editor.component';
import {
  UndoHistoryDisplayItem,
  UndoSplitButtonComponent,
} from '../../shared/undo-split-button/undo-split-button.component';
import { SelectionRibbonComponent } from '../../shared/selection-ribbon/selection-ribbon.component';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/pdfjs/pdf.worker.min.mjs';

export interface NodeFromPdfRequest {
  sourceBlockId: string;
  sourceAnnotationId: string | null;
  sourcePageNumber: number;
  sourceRectsJson?: PdfAnnotationRect[] | null;
  suggestedLabel: string;
  suggestedSummary: string;
}

type ViewerToolMode = 'text' | 'select' | 'free_note' | 'free_text' | 'draw' | 'pan';
type DrawToolShape = 'ink' | 'arrow' | 'line' | 'circle' | 'square' | 'eraser';
type TrayScopeMode = 'visible' | 'all' | 'range';
type TrayGroupByMode = 'custom' | 'type_color' | 'color' | 'type' | 'page';
type TrayViewMode = 'summary' | 'cards';
type BookmarksDockPosition = 'left' | 'right' | 'top' | 'bottom';

interface FlatBookmarkRow {
  item: PdfBookmarkItem;
  depth: number;
  hasChildren: boolean;
}

interface BookmarkHighlightTarget {
  pageNumber: number;
  destY: number;
  title: string;
}

type PdfUndoAction =
  | { kind: 'create'; annotation: TextAnnotation; label: string }
  | { kind: 'update'; before: TextAnnotation; label: string }
  | { kind: 'batch_update'; beforeList: TextAnnotation[]; label: string }
  | { kind: 'delete'; deleted: TextAnnotation[]; prevDeletedUids: string[]; label: string }
  | {
      kind: 'summary_layout';
      scopeKey: string;
      prevManual: Record<string, SummaryItemPos>;
      prevCustomOrder?: string[];
      prevSortMode?: TraySortMode;
      label: string;
    }
  | {
      kind: 'tray_order';
      prevOrder: string[];
      prevSortMode: TraySortMode;
      label: string;
    };

interface SummaryParagraph {
  id: string;
  pageNumber: number | null;
  items: TextAnnotation[];
}

interface PendingSelection {
  pageNumber: number;
  rects: PdfAnnotationRect[];
  selectedText: string | null;
  anchorXPercent: number;
  anchorYPercent: number;
}

interface PageSlot {
  pageNumber: number;
  width: number;
  height: number;
}

interface PdfContextMenuState {
  x: number;
  y: number;
  pageNumber: number | null;
  normX: number;
  normY: number;
  annotations: TextAnnotation[];
  externalTargets: ExternalPdfAnnotation[];
  ghostTarget: GhostOriginHighlight | null;
  fromTray: boolean;
  bulkTraySelection?: boolean;
}

interface OverlapPickerState {
  x: number;
  y: number;
  annotations: TextAnnotation[];
}

interface GroupIndexEntry {
  key: string;
  label: string;
  count: number;
  isCustom: boolean;
  dotColor?: string;
}

interface GhostOriginHighlight {
  nodeId: string;
  nodeLabel: string;
  pageNumber: number;
  rects: PdfAnnotationRect[];
}

const UNDERLINE_COLOR_MAP: Record<string, string> = {
  '#FEF08A': '#CA8A04',
  '#BFDBFE': '#2563EB',
  '#BBF7D0': '#059669',
  '#FBCFE8': '#DB2777',
  '#FED7AA': '#EA580C',
  '#DDD6FE': '#7C3AED',
  '#FECACA': '#DC2626',
};

@Component({
  selector: 'app-pdf-viewer',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    KeepInViewportDirective,
    RichNoteEditorComponent,
    UndoSplitButtonComponent,
    SelectionRibbonComponent,
  ],
  template: `
    <section class="pdf-viewer card">
      <header class="pdf-toolbar no-print">
        <!-- Row 1: Document Identity + Primary Actions -->
        <div class="pdf-toolbar-top">
          <div class="pdf-title-group">
            <span class="pdf-doc-icon" aria-hidden="true">
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                <polyline stroke-linecap="round" stroke-linejoin="round" points="14 2 14 8 20 8"/>
                <line x1="8" y1="13" x2="16" y2="13"/>
                <line x1="8" y1="17" x2="13" y2="17"/>
              </svg>
            </span>
            <div class="pdf-title-meta">
              <h3 class="pdf-title">{{ pdfContent().title || pdfContent().fileName }}</h3>
              <div class="pdf-meta-line">
                <span class="pdf-filename">{{ pdfContent().fileName }}</span>
                @if (canWriteDirect()) {
                  <span
                    class="badge badge-emerald"
                    title="Archivo conectado directamente desde tu equipo sin duplicar espacio"
                  >
                    Conectado a tu archivo
                  </span>
                } @else if (pdfLoaded()) {
                  <span class="badge" title="Copia abierta en el navegador">
                    Copia en el navegador
                  </span>
                }
              </div>
            </div>
          </div>

          <div class="pdf-primary-actions">
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="showSearchBar()"
              (click)="toggleSearchBar()"
              [disabled]="!pdfLoaded()"
              title="Buscar texto dentro del documento PDF (Ctrl+F)"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <circle cx="11" cy="11" r="7"/>
                <line x1="20" y1="20" x2="16.65" y2="16.65"/>
              </svg>
              <span class="btn-label-md">Buscar</span>
            </button>

            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="showBookmarksPanel()"
              (click)="toggleBookmarksPanel()"
              [disabled]="!pdfLoaded()"
              title="Mostrar u ocultar el índice de marcadores del PDF"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
              <span class="btn-label-md">Marcadores</span>
              @if (totalBookmarksCount() > 0) {
                <span class="btn-count-pill">{{ totalBookmarksCount() }}</span>
              }
            </button>

            <app-undo-split-button
              [items]="undoDisplayItems()"
              [busy]="undoBusy() || interopBusy()"
              tooltip="Deshacer el último cambio sin guardar (Ctrl+Z)"
              (undoOne)="undoLastPdfAction()"
              (undoItem)="undoPdfActionAt($event)"
              (undoAll)="undoAllPdfActions()"
            />

            <button
              type="button"
              class="btn btn-sm"
              [class.btn-emerald]="unsavedPdfChanges() > 0 || !canWriteDirect()"
              [class.btn-primary]="unsavedPdfChanges() === 0 && canWriteDirect()"
              (click)="saveOrExportPdf()"
              [disabled]="!pdfLoaded() || interopBusy() || repairBusy()"
              [title]="
                shouldWriteDirectToDisk()
                  ? 'Guardar anotaciones y resaltados directamente en el archivo PDF original (Ctrl+S)'
                  : 'Descargar una copia del PDF con todas tus anotaciones, resaltados y subrayados'
              "
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
                <polyline stroke-linecap="round" stroke-linejoin="round" points="17 21 17 13 7 13 7 21"/>
                <polyline stroke-linecap="round" stroke-linejoin="round" points="7 3 7 8 15 8"/>
              </svg>
              <span>
                @if (interopBusy()) {
                  Guardando…
                } @else if (shouldWriteDirectToDisk()) {
                  Guardar PDF{{ unsavedPdfChanges() > 0 ? ' (' + unsavedPdfChanges() + ')' : '' }}
                } @else {
                  Exportar PDF ({{ annotations().length }})
                }
              </span>
            </button>

            <!-- Secondary PDF options dropdown ("Más") -->
            <div class="pdf-more-wrap" (click)="$event.stopPropagation()">
              <button
                type="button"
                class="btn btn-sm btn-icon-label"
                [class.btn-primary]="showPdfMoreMenu()"
                (click)="togglePdfMoreMenu($event)"
                [attr.aria-expanded]="showPdfMoreMenu()"
                title="Más opciones del documento y navegación"
                aria-label="Más opciones del documento"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none"/>
                  <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>
                  <circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none"/>
                </svg>
                <span class="btn-label-lg">Más</span>
              </button>

              @if (showPdfMoreMenu() && pdfMoreMenuPos(); as mp) {
                <div
                  class="pdf-more-popover card"
                  [appKeepInViewport]="mp.x + ',' + mp.y + ',' + showPdfMoreMenu()"
                  [style.left.px]="mp.x"
                  [style.top.px]="mp.y"
                >
                  <div class="pdf-more-section-label">Archivo PDF</div>
                  <button
                    type="button"
                    class="ctx-item pdf-more-item"
                    (click)="relinkPdfFile(); showPdfMoreMenu.set(false)"
                    [disabled]="loadingPdf() || interopBusy()"
                  >
                    <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                      <path stroke-linecap="round" stroke-linejoin="round" d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                    </svg>
                    <span>Revincular archivo PDF</span>
                  </button>

                  <button
                    type="button"
                    class="ctx-item pdf-more-item"
                    (click)="importAllExternalAnnotations(); showPdfMoreMenu.set(false)"
                    [disabled]="!pdfLoaded() || interopBusy()"
                  >
                    <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                      <polyline stroke-linecap="round" stroke-linejoin="round" points="7 10 12 15 17 10"/>
                      <line x1="12" y1="15" x2="12" y2="3"/>
                    </svg>
                    <span>Traer anotaciones del PDF</span>
                  </button>

                  <button
                    type="button"
                    class="ctx-item pdf-more-item"
                    (click)="repairPdfCopy(); showPdfMoreMenu.set(false)"
                    [disabled]="!pdfLoaded() || interopBusy() || repairBusy()"
                  >
                    <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
                    </svg>
                    <span>{{ repairBusy() ? 'Reparando copia…' : 'Reparar copia del PDF' }}</span>
                  </button>

                  <div class="ctx-divider"></div>
                  <div class="pdf-more-section-label">Navegación de páginas</div>

                  <button
                    type="button"
                    class="ctx-item pdf-more-toggle"
                    (click)="toggleWheelPageTurn()"
                    title="Si lo activas, girar la rueda del ratón sobre el PDF cambiará de página directamente. Desactivado por defecto para no bloquear el desplazamiento vertical por las secciones."
                  >
                    <span class="pdf-more-toggle-text">
                      <strong>Cambiar página con la rueda</strong>
                      <small>Siempre disponible con Alt + rueda</small>
                    </span>
                    <span class="mini-switch" [class.is-on]="wheelPageTurnEnabled()">
                      {{ wheelPageTurnEnabled() ? 'Sí' : 'No' }}
                    </span>
                  </button>

                  <div class="pdf-more-shortcuts">
                    <span><strong>Alt + ← / →</strong> pasar página</span>
                    <span><strong>Alt + rueda</strong> pasar página</span>
                    <span><strong>Espacio</strong> mover con mano</span>
                  </div>
                </div>
              }
            </div>
          </div>
        </div>

        <!-- Row 2: Studio Bar (Tools | Page Navigation | Layout & Zoom) -->
        <div class="pdf-toolbar-studio">
          <!-- Interactive tool mode -->
          <div class="segmented-group pdf-tools-group" role="group" aria-label="Herramienta del visor">
            <button
              type="button"
              class="seg-btn"
              [class.is-active]="toolMode() === 'select' && !spacePanning()"
              (click)="setToolMode('select')"
              title="Seleccionar cualquier anotación, nota o dibujo con un clic, o arrastrar un recuadro para seleccionar varios"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M5 3l14 9-6.5 1.5L9.5 20 5 3z"/>
              </svg>
              <span class="tool-btn-label">Seleccionar</span>
            </button>
            <button
              type="button"
              class="seg-btn"
              [class.is-active]="toolMode() === 'text' && !spacePanning()"
              (click)="setToolMode('text')"
              title="Seleccionar texto del PDF para resaltar, subrayar, anotar o crear conceptos"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 7V4h16v3M9 20h6M12 4v16"/>
              </svg>
              <span class="tool-btn-label">Texto</span>
            </button>
            <button
              type="button"
              class="seg-btn"
              [class.is-active]="toolMode() === 'free_note' && !spacePanning()"
              (click)="setToolMode('free_note')"
              title="Hacer clic en cualquier parte del PDF para agregar una tarjeta de nota"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3z"/>
                <polyline points="14 3 14 9 20 9"/>
              </svg>
              <span class="tool-btn-label">Nota</span>
            </button>
            <button
              type="button"
              class="seg-btn"
              [class.is-active]="toolMode() === 'free_text' && !spacePanning()"
              (click)="setToolMode('free_text')"
              title="Escribir texto libre directamente sobre cualquier zona del PDF"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 20h9"/>
                <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
              </svg>
              <span class="tool-btn-label">Texto libre</span>
            </button>
            <button
              type="button"
              class="seg-btn"
              [class.is-active]="toolMode() === 'draw' && !spacePanning()"
              (click)="setToolMode('draw')"
              title="Dibujar a mano alzada o trazar flechas, líneas, óvalos y rectángulos sobre el PDF"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M2 17c2-4 5-6 8-4s4 6 8 2c1.5-1.5 2.5-3.5 4-6"/>
                <circle cx="19" cy="5" r="2"/>
              </svg>
              <span class="tool-btn-label">Dibujar</span>
            </button>
            <button
              type="button"
              class="seg-btn"
              [class.is-active]="toolMode() === 'pan' || spacePanning()"
              (click)="setToolMode('pan')"
              title="Mover el documento arrastrando con la mano (también puedes mantener Espacio)"
            >
              <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10V5a2 2 0 0 0-4 0v8l-1.2-1.2a2 2 0 0 0-2.8 2.8l4.4 4.8A5 5 0 0 0 10.1 21H14a6 6 0 0 0 6-6v-4a2 2 0 0 0-2-2z"/>
              </svg>
              <span class="tool-btn-label">Mover</span>
            </button>
          </div>

          <div class="pdf-studio-right">
            <!-- Navigation -->
            <div class="segmented-group pdf-nav-group" role="group" aria-label="Navegación de página">
              <button
                type="button"
                class="seg-btn seg-btn-icon"
                (click)="stepPages(-1)"
                [disabled]="!pdfLoaded() || currentPage() <= 1"
                title="Página anterior (Alt + ←)"
                aria-label="Página anterior"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <polyline stroke-linecap="round" stroke-linejoin="round" points="15 18 9 12 15 6"/>
                </svg>
              </button>

              <label class="page-jump">
                <span class="sr-only">Página</span>
                <input
                  type="number"
                  class="input page-input"
                  [min]="1"
                  [max]="totalPages()"
                  [ngModel]="pageInput()"
                  (ngModelChange)="pageInput.set($event)"
                  (keydown.enter)="jumpToInputPage()"
                  (blur)="jumpToInputPage()"
                  [disabled]="!pdfLoaded()"
                />
                <span class="page-total">/ {{ totalPages() }}</span>
              </label>

              <button
                type="button"
                class="seg-btn seg-btn-icon"
                (click)="stepPages(1)"
                [disabled]="!pdfLoaded() || !canGoNext()"
                title="Página siguiente (Alt + →)"
                aria-label="Página siguiente"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <polyline stroke-linecap="round" stroke-linejoin="round" points="9 18 15 12 9 6"/>
                </svg>
              </button>
            </div>

            <!-- 1 page vs 2 pages spread toggle -->
            <div class="segmented-group pdf-layout-group" role="group" aria-label="Disposición de páginas">
              <button
                type="button"
                class="seg-btn"
                [class.is-active]="pageLayout() === 'single'"
                (click)="setPageLayout('single')"
                title="Ver 1 página a ancho completo"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <rect x="5" y="3" width="14" height="18" rx="2"/>
                </svg>
                <span class="tool-btn-label-sm">1 pág.</span>
              </button>
              <button
                type="button"
                class="seg-btn"
                [class.is-active]="pageLayout() === 'double'"
                (click)="setPageLayout('double')"
                [disabled]="totalPages() < 2"
                title="Ver 2 páginas lado a lado"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <rect x="2.5" y="4" width="8.5" height="16" rx="1.5"/>
                  <rect x="13" y="4" width="8.5" height="16" rx="1.5"/>
                </svg>
                <span class="tool-btn-label-sm">2 págs.</span>
              </button>
            </div>

            <!-- Zoom (editable percentage!) & Fit Width -->
            <div class="segmented-group pdf-zoom-group" role="group" aria-label="Zoom">
              <button
                type="button"
                class="seg-btn seg-btn-icon"
                (click)="changeZoom(-0.15)"
                [disabled]="!pdfLoaded() || scale() <= 0.45"
                title="Alejar"
                aria-label="Alejar"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12"/>
                </svg>
              </button>
              <label class="zoom-input-wrap" title="Escribe el porcentaje de zoom y pulsa Enter">
                <span class="sr-only">Porcentaje de zoom</span>
                <input
                  type="number"
                  class="input zoom-input"
                  min="45"
                  max="300"
                  step="5"
                  [ngModel]="zoomInput()"
                  (ngModelChange)="zoomInput.set($event)"
                  (keydown.enter)="applyZoomInput()"
                  (blur)="applyZoomInput()"
                  [disabled]="!pdfLoaded()"
                />
                <span class="zoom-suffix">%</span>
              </label>
              <button
                type="button"
                class="seg-btn seg-btn-icon"
                (click)="changeZoom(0.15)"
                [disabled]="!pdfLoaded() || scale() >= 3.0"
                title="Acercar"
                aria-label="Acercar"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19"/>
                  <line x1="5" y1="12" x2="19" y2="12"/>
                </svg>
              </button>
              <button
                type="button"
                class="seg-btn"
                [class.is-emerald-active]="fitWidth()"
                (click)="enableFitWidth()"
                [disabled]="!pdfLoaded()"
                title="Ajustar al ancho completo disponible"
              >
                <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <polyline points="15 3 21 3 21 9"/>
                  <polyline points="9 21 3 21 3 15"/>
                  <line x1="21" y1="3" x2="14" y2="10"/>
                  <line x1="3" y1="21" x2="10" y2="14"/>
                </svg>
                <span class="tool-btn-label-sm">Ajustar</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <!-- Dedicated Fixed Contextual Bar for the PDF section (zero layout shift!) -->
      <app-selection-ribbon
        [state]="pdfContextRibbon()"
        emptyText="Selecciona texto o haz clic en cualquier anotación o dibujo para ver aquí sus herramientas"
      />

      <input
        #fallbackFileInput
        type="file"
        accept="application/pdf"
        (change)="onFallbackRelinkSelected($event)"
        hidden
      />

      @if (showSearchBar() && pdfLoaded()) {
        <div class="pdf-search-bar no-print" (click)="$event.stopPropagation()">
          <input
            #pdfSearchInput
            type="text"
            class="input pdf-search-input"
            placeholder="Buscar texto en el documento PDF…"
            [ngModel]="searchQuery()"
            (ngModelChange)="onSearchQueryChanged($event)"
            (keydown.enter)="onSearchEnter($event)"
            (keydown.escape)="closeSearchBar()"
          />

          <button
            type="button"
            class="btn btn-sm"
            [class.btn-primary]="searchCaseSensitive()"
            (click)="toggleSearchCaseSensitive()"
            title="Distinguir mayúsculas y minúsculas"
          >
            Aa
          </button>

          <span class="pdf-search-status">
            @if (searchScanning()) {
              Buscando… pág. {{ searchScanPage() }}/{{ totalPages() }}
              @if (searchMatches().length > 0) {
                ({{ searchMatches().length }})
              }
            } @else if (!searchQuery().trim()) {
              Escribe para buscar
            } @else if (searchMatches().length === 0) {
              Sin resultados
            } @else {
              {{ activeSearchMatchIndex() + 1 }} / {{ searchMatches().length }}
            }
          </span>

          <div class="control-group" role="group" aria-label="Navegar resultados de búsqueda">
            <button
              type="button"
              class="btn btn-sm"
              [disabled]="searchMatches().length === 0"
              (click)="stepSearchMatch(-1)"
              title="Resultado anterior (Shift+Enter)"
            >
              ▲
            </button>
            <button
              type="button"
              class="btn btn-sm"
              [disabled]="searchMatches().length === 0"
              (click)="stepSearchMatch(1)"
              title="Siguiente resultado (Enter)"
            >
              ▼
            </button>
          </div>

          <button
            type="button"
            class="btn btn-sm"
            (click)="closeSearchBar()"
            title="Cerrar buscador (Esc)"
          >
            ✕
          </button>
        </div>
      }

      @if (needsPermissionHandle() && !pdfLoaded() && !loadingPdf()) {
        <div class="pdf-relink-box">
          <h4>Confirmar acceso al documento en tu equipo</h4>
          <p>
            Tu documento <strong>{{ pdfContent().fileName }}</strong> ya está conectado
            directamente desde tu equipo. Por seguridad del navegador, solo necesitas confirmar el
            acceso una vez en esta sesión.
          </p>
          <div class="relink-actions">
            <button type="button" class="btn btn-emerald" (click)="authorizeStoredHandle()">
              Autorizar y abrir {{ pdfContent().fileName }}
            </button>
            <button type="button" class="btn" (click)="relinkPdfFile()">
              Elegir otro archivo
            </button>
          </div>
        </div>
      } @else if (!pdfLoaded() && !loadingPdf()) {
        <div class="pdf-relink-box">
          <h4>Conectar archivo PDF</h4>
          <p>
            Tu archivo <strong>{{ pdfContent().fileName }}</strong> todavía no está guardado en este
            equipo.
            @if (canOfferCloudPdfDownload()) {
              Puedes traerlo directamente desde Google Drive (si ya lo sincronizaste desde otro
              equipo) o elegirlo desde este dispositivo.
            } @else if (pdfSettings.supportsDirectFileAccess) {
              En tu navegador actual puedes conectarlo directamente para leerlo y guardar tus
              anotaciones y resaltados sobre el mismo documento.
            } @else {
              En tu navegador actual puedes abrirlo aquí y luego descargar una copia actualizada
              con todas tus anotaciones y resaltados.
            }
          </p>
          <div class="relink-actions">
            @if (canOfferCloudPdfDownload()) {
              <button
                type="button"
                class="btn btn-emerald"
                [disabled]="downloadingFromCloud()"
                (click)="downloadPdfFromPersonalCloud()"
              >
                {{
                  downloadingFromCloud()
                    ? 'Descargando desde Google Drive…'
                    : 'Traer desde Google Drive'
                }}
              </button>
            }
            <button type="button" class="btn btn-primary" (click)="relinkPdfFile()">
              Elegir archivo PDF desde tu equipo
            </button>
          </div>
        </div>
      }

      @if (loadingPdf()) {
        <div class="pdf-loading">Cargando documento PDF…</div>
      }

      <!-- Dockable PDF Bookmarks + Full Vertical Height PDF Viewport -->
      <div
        class="pdf-reader-layout"
        [class.hidden-stage]="!pdfLoaded()"
        [class.dock-left]="showBookmarksPanel() && bookmarksDock() === 'left'"
        [class.dock-right]="showBookmarksPanel() && bookmarksDock() === 'right'"
        [class.dock-top]="showBookmarksPanel() && bookmarksDock() === 'top'"
        [class.dock-bottom]="showBookmarksPanel() && bookmarksDock() === 'bottom'"
      >
        @if (showBookmarksPanel()) {
          <aside
            class="pdf-bookmarks-panel no-print"
            aria-label="Marcadores del documento"
            [style.width.px]="
              bookmarksDock() === 'left' || bookmarksDock() === 'right'
                ? bookmarksPanelWidth()
                : null
            "
            [style.maxHeight.px]="
              bookmarksDock() === 'top' || bookmarksDock() === 'bottom'
                ? bookmarksPanelHeight()
                : null
            "
            [style.--bm-font-px]="bookmarksFontSizePx() + 'px'"
          >
            <div class="bm-header">
              <div class="bm-title-row">
                <strong>📑 Marcadores</strong>
                <span class="badge">{{ totalBookmarksCount() }}</span>
              </div>
              <div class="bm-header-controls">
                <div class="bm-dock-group" role="group" aria-label="Tamaño de letra de marcadores">
                  <button
                    type="button"
                    class="bm-dock-btn bm-font-btn"
                    (click)="adjustBookmarksFontSize(-1)"
                    title="Achicar letra de marcadores"
                  >
                    A−
                  </button>
                  <button
                    type="button"
                    class="bm-dock-btn bm-font-btn"
                    (click)="adjustBookmarksFontSize(1)"
                    title="Agrandar letra de marcadores"
                  >
                    A+
                  </button>
                </div>
                <div class="bm-dock-group" role="group" aria-label="Posición del panel de marcadores">
                  <button
                    type="button"
                    class="bm-dock-btn"
                    [class.active]="bookmarksDock() === 'left'"
                    (click)="setBookmarksDock('left')"
                    title="Ubicar a la izquierda"
                  >
                    ◧
                  </button>
                  <button
                    type="button"
                    class="bm-dock-btn"
                    [class.active]="bookmarksDock() === 'right'"
                    (click)="setBookmarksDock('right')"
                    title="Ubicar a la derecha"
                  >
                    ◨
                  </button>
                  <button
                    type="button"
                    class="bm-dock-btn"
                    [class.active]="bookmarksDock() === 'top'"
                    (click)="setBookmarksDock('top')"
                    title="Ubicar arriba"
                  >
                    ⬒
                  </button>
                  <button
                    type="button"
                    class="bm-dock-btn"
                    [class.active]="bookmarksDock() === 'bottom'"
                    (click)="setBookmarksDock('bottom')"
                    title="Ubicar abajo"
                  >
                    ⬓
                  </button>
                </div>
                <button
                  type="button"
                  class="bm-dock-btn"
                  (click)="toggleBookmarksPanel()"
                  title="Ocultar marcadores"
                >
                  ×
                </button>
              </div>
            </div>

            <div class="bm-actions-row">
              <input
                type="text"
                class="input bm-search-input"
                placeholder="Buscar marcador…"
                [ngModel]="bookmarkSearchQuery()"
                (ngModelChange)="bookmarkSearchQuery.set($event)"
              />
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                (click)="createBookmarkWithCurrentSelection(null)"
                title="Crear un nuevo marcador en la página actual (si tienes texto seleccionado, se usará como título)"
              >
                + Nuevo
              </button>
            </div>

            @if (flattenedBookmarks().length === 0) {
              <p class="bm-empty">
                @if (bookmarkSearchQuery().trim()) {
                  No hay marcadores que coincidan con tu búsqueda.
                } @else {
                  Este documento no tiene marcadores todavía. Selecciona texto o pulsa
                  <strong>+ Nuevo</strong> (o clic derecho en el PDF) para crear uno.
                }
              </p>
            } @else {
              <div #bookmarksList class="bm-list">
                @for (row of flattenedBookmarks(); track row.item.id) {
                  <div
                    class="bm-row"
                    [attr.data-bm-id]="row.item.id"
                    [class.is-active]="activeBookmarkId() === row.item.id"
                    [class.is-newly-created]="newlyCreatedBookmarkId() === row.item.id"
                    [class.is-dragging]="draggingBookmarkId() === row.item.id"
                    [class.is-drop-before]="dragOverBookmarkId() === row.item.id && dragOverBookmarkPos() === 'before'"
                    [class.is-drop-after]="dragOverBookmarkId() === row.item.id && dragOverBookmarkPos() === 'after'"
                    [class.is-drop-inside]="dragOverBookmarkId() === row.item.id && dragOverBookmarkPos() === 'inside'"
                    [style.paddingLeft.px]="6 + row.depth * 14"
                    draggable="true"
                    (dragstart)="onBookmarkDragStart($event, row.item.id)"
                    (dragover)="onBookmarkDragOver($event, row.item.id)"
                    (dragleave)="onBookmarkDragLeave(row.item.id)"
                    (drop)="onBookmarkDrop($event, row.item.id)"
                    (dragend)="onBookmarkDragEnd()"
                  >
                    <span class="bm-drag-grip" title="Arrastra para mover este marcador a otra posición">⋮⋮</span>
                    @if (row.hasChildren) {
                      <button
                        type="button"
                        class="bm-expand-btn"
                        (click)="toggleBookmarkExpand(row.item.id, $event)"
                        [title]="row.item.expanded ? 'Plegar submarcadores' : 'Desplegar submarcadores'"
                      >
                        {{ row.item.expanded ? '▾' : '▸' }}
                      </button>
                    } @else {
                      <span class="bm-leaf-dot">•</span>
                    }

                    <button
                      type="button"
                      class="bm-link-btn"
                      (click)="goToBookmark(row.item)"
                      [title]="row.item.title + ' (pág. ' + row.item.pageNumber + ')'"
                    >
                      <span class="bm-link-title">{{ row.item.title }}</span>
                      <span class="bm-page-num">p. {{ row.item.pageNumber }}</span>
                    </button>

                    <div class="bm-row-actions">
                      <button
                        type="button"
                        class="bm-mini-act"
                        title="Agregar submarcador aquí"
                        (click)="createBookmarkWithCurrentSelection(row.item.id); $event.stopPropagation()"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        class="bm-mini-act"
                        title="Cambiar nombre"
                        (click)="renameBookmark(row.item); $event.stopPropagation()"
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        class="bm-mini-act is-del"
                        title="Eliminar marcador"
                        (click)="deleteBookmark(row.item); $event.stopPropagation()"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                }
              </div>
            }

            <div
              class="bm-resize-handle no-print"
              title="Arrastra para cambiar el tamaño del panel de marcadores"
              (mousedown)="startResizingBookmarksPanel($event)"
            ></div>
          </aside>
        }

      <!-- Stage Viewport Wrapper: houses sticky floating page arrows (non-blocking) + PDF canvas scroll -->
      <div class="pdf-stage-viewport">
        @if (pdfLoaded() && totalPages() > 1) {
          <div
            class="pdf-floating-nav-rail no-print"
            [class.is-hidden-while-editing]="isPdfFloatingNavHidden()"
            aria-label="Navegación rápida de páginas"
          >
            <button
              type="button"
              class="pdf-float-arrow is-prev"
              [disabled]="currentPage() <= 1"
              (mousedown)="$event.stopPropagation()"
              (click)="stepPages(-1); $event.stopPropagation()"
              [title]="
                currentPage() > 1
                  ? 'Página anterior (Alt + ← · Alt + rueda)'
                  : 'Estás en la primera página'
              "
              aria-label="Página anterior"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <polyline stroke-linecap="round" stroke-linejoin="round" points="15 18 9 12 15 6"/>
              </svg>
            </button>

            <button
              type="button"
              class="pdf-float-arrow is-next"
              [disabled]="!canGoNext()"
              (mousedown)="$event.stopPropagation()"
              (click)="stepPages(1); $event.stopPropagation()"
              [title]="
                canGoNext()
                  ? 'Página siguiente (Alt + → · Alt + rueda)'
                  : 'Estás en la última página'
              "
              aria-label="Página siguiente"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <polyline stroke-linecap="round" stroke-linejoin="round" points="9 18 15 12 9 6"/>
              </svg>
            </button>
          </div>
        }

      <!-- Full vertical height PDF viewport (horizontal scroll only when zoomed wider than viewport!) -->
      <div
        #canvasScroll
        class="pdf-canvas-scroll"
        [class.pan-mode]="isPanActive()"
        [class.is-panning]="isPanDragging()"
        (mousedown)="onScrollContainerMouseDown($event)"
        (mousemove)="onScrollContainerMouseMove($event)"
        (mouseup)="onScrollContainerMouseUp()"
        (mouseleave)="onScrollContainerMouseUp()"
        (wheel)="onPdfStageWheel($event)"
        (touchstart)="onPdfTouchStart($event)"
        (touchend)="onPdfTouchEnd($event)"
      >
        <div
          #pagesHost
          class="pdf-pages-spread"
          [class.is-double]="pageLayout() === 'double' && visiblePageSlots().length === 2"
        >
          @for (slot of visiblePageSlots(); track slot.pageNumber) {
            <div
              class="pdf-page-stage"
              [attr.data-slot-page]="slot.pageNumber"
              [class.box-mode]="toolMode() === 'draw' && !spacePanning()"
              [class.draw-mode]="toolMode() === 'draw' && drawShape() !== 'eraser' && !spacePanning()"
              [class.eraser-mode]="toolMode() === 'draw' && drawShape() === 'eraser' && !spacePanning()"
              [class.select-mode]="toolMode() === 'select' && !spacePanning()"
              [class.free-note-mode]="(toolMode() === 'free_note' || toolMode() === 'free_text') && !spacePanning()"
              [class.pan-mode]="isPanActive()"
              [style.width.px]="slot.width"
              [style.height.px]="slot.height"
              (mousedown)="onStageMouseDown($event, slot.pageNumber)"
              (mousemove)="onStageMouseMove($event, slot.pageNumber)"
              (mouseup)="onStageMouseUp($event, slot.pageNumber)"
              (mouseleave)="onStageMouseLeave(slot.pageNumber)"
              (click)="onStageClick($event, slot.pageNumber)"
              (dblclick)="onStageDblClick($event, slot.pageNumber)"
              (contextmenu)="onStageContextMenu($event, slot.pageNumber)"
            >
              <span class="page-corner-badge no-print">Pág. {{ slot.pageNumber }}</span>

              @if (bookmarkHighlight(); as bmHl) {
                @if (bmHl.pageNumber === slot.pageNumber) {
                  <div
                    class="pdf-bookmark-highlight no-print"
                    [attr.data-bm-hl]="slot.pageNumber"
                    [style.top.%]="bmHl.destY * 100"
                    (click)="bookmarkHighlight.set(null); $event.stopPropagation()"
                    title="Destino del marcador (haz clic para ocultar)"
                  >
                    <span class="bm-hl-pill">📑 {{ bmHl.title }}</span>
                  </div>
                }
              }

              <canvas class="pdf-canvas"></canvas>

              <div
                class="pdf-text-layer"
                [class.disable-text]="toolMode() !== 'text' || spacePanning()"
                (mouseup)="onTextSelectionEnd(slot.pageNumber)"
              ></div>

              <!-- Passive Visual Layer for Highlights, Underlines, Ghost Origins & Subtle Connector Lines -->
              <div class="pdf-annotation-layer">
                <!-- PDF Text Search Match Highlights -->
                @for (sm of searchMatchesForPage(slot.pageNumber); track sm.id) {
                  @for (rect of sm.rects; track $index) {
                    <div
                      class="pdf-search-match"
                      [attr.data-search-match]="sm.id"
                      [class.is-active-match]="activeSearchMatch()?.id === sm.id"
                      [style.left.%]="rect.x * 100"
                      [style.top.%]="rect.y * 100"
                      [style.width.%]="rect.width * 100"
                      [style.height.%]="rect.height * 100"
                    ></div>
                  }
                }

                <!-- Subtle dashed connector line between a selected note and its highlighted text anchor -->
                <svg class="pdf-connector-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                  @for (note of noteAnnotationsForPage(slot.pageNumber); track note.id) {
                    @if (shouldShowNoteConnector(note)) {
                      @if (getConnectorPoints(note); as pts) {
                        <line
                          [attr.x1]="pts.x1"
                          [attr.y1]="pts.y1"
                          [attr.x2]="pts.x2"
                          [attr.y2]="pts.y2"
                          class="note-connector-line"
                        ></line>
                      }
                    }
                  }
                </svg>

                <!-- Ghost origin highlight when a node has no active highlight in the PDF (right-click right here!) -->
                @if (ghostOrigin(); as ghost) {
                  @if (ghost.pageNumber === slot.pageNumber) {
                    @if (ghost.rects.length > 0) {
                      @for (gRect of ghost.rects; track $index) {
                        <div
                          class="pdf-ghost-origin-rect"
                          [attr.data-ghost-node]="ghost.nodeId"
                          [style.left.%]="gRect.x * 100"
                          [style.top.%]="gRect.y * 100"
                          [style.width.%]="gRect.width * 100"
                          [style.height.%]="gRect.height * 100"
                          [title]="'Origen del concepto «' + ghost.nodeLabel + '» — clic derecho para volver a resaltar o subrayar'"
                          (click)="onGhostOriginContextMenu($event, ghost)"
                          (contextmenu)="onGhostOriginContextMenu($event, ghost)"
                        ></div>
                      }
                    } @else {
                      <div
                        class="pdf-ghost-page-pill no-print"
                        [attr.data-ghost-node]="ghost.nodeId"
                        (click)="onGhostOriginContextMenu($event, ghost)"
                        (contextmenu)="onGhostOriginContextMenu($event, ghost)"
                      >
                        Origen de “{{ ghost.nodeLabel }}” (clic derecho para opciones)
                      </div>
                    }
                  }
                }

                <!-- Unimported external marks (only if auto-import is disabled and not deleted) -->
                @for (ext of externalNonDrawingAnnotationsForPage(slot.pageNumber); track ext.externalId) {
                  @for (rect of ext.rectsJson; track $index) {
                    <div
                      class="pdf-ann-rect is-external"
                      [class.is-highlight]="ext.annotationType === 'highlight'"
                      [class.is-underline]="ext.annotationType === 'underline'"
                      [class.is-note]="ext.annotationType === 'note'"
                      [style.left.%]="rect.x * 100"
                      [style.top.%]="rect.y * 100"
                      [style.width.%]="rect.width * 100"
                      [style.height.%]="rect.height * 100"
                      [style.--ann-color]="ext.colorHex"
                      [style.--underline-color]="resolveUnderlineColor(ext.colorHex)"
                    ></div>
                  }
                }

                <!-- Imported & External Vector Drawings and Geometric Shapes (Ink, Circle, Square, Line, PolyLine, Polygon, Stamp) -->
                @if (
                  drawingAnnotationsForPage(slot.pageNumber).length > 0 ||
                  externalDrawingsForPage(slot.pageNumber).length > 0
                ) {
                  <!-- Pixel-faithful /AP appearance vector layer (0..1000 normalized coords + non-scaling-stroke) -->
                  <svg
                    class="pdf-drawing-svg"
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                  >
                    @for (ext of externalDrawingsForPage(slot.pageNumber); track ext.externalId) {
                      @if (ext.drawingData; as d) {
                        @if (d.vectorOps && d.vectorOps.length > 0) {
                          <g
                            class="pdf-drawing-group is-external-drawing"
                            [class.is-eraser-target]="eraserPendingIds().has('ext:' + ext.externalId)"
                          >
                            @for (op of d.vectorOps; track $index) {
                              <path
                                [attr.d]="op.d"
                                [attr.fill]="op.fill || 'none'"
                                [attr.fill-rule]="op.fillRule || null"
                                [attr.stroke]="op.stroke || 'none'"
                                [attr.stroke-width]="op.stroke ? getDrawingStrokePxFromNorm(op.strokeWidthNorm ?? d.strokeWidthNorm, slot.width) : null"
                                [attr.opacity]="op.opacity ?? d.opacity ?? 1"
                                [attr.stroke-dasharray]="op.dashed ? '6 4' : null"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                vector-effect="non-scaling-stroke"
                              />
                            }
                          </g>
                        }
                      }
                    }

                    @for (ann of drawingAnnotationsForPage(slot.pageNumber); track ann.id) {
                      @if (ann.noteFormatJson?.drawing; as d) {
                        @if (d.vectorOps && d.vectorOps.length > 0) {
                          <g
                            class="pdf-drawing-group"
                            [class.is-eraser-target]="eraserPendingIds().has(ann.id)"
                            [attr.data-ann-id]="ann.id"
                            [attr.transform]="getDrawingSvgTransform(d, ann.rectsJson?.[0])"
                          >
                            @for (op of d.vectorOps; track $index) {
                              <path
                                [attr.d]="op.d"
                                [attr.fill]="op.fill ? (d.colorOverridden ? ann.colorHex : op.fill) : 'none'"
                                [attr.fill-rule]="op.fillRule || null"
                                [attr.stroke]="op.stroke ? (d.colorOverridden ? ann.colorHex : op.stroke) : 'none'"
                                [attr.stroke-width]="op.stroke ? getDrawingStrokePxFromNorm(d.styleOverridden ? d.strokeWidthNorm : (op.strokeWidthNorm ?? d.strokeWidthNorm), slot.width) : null"
                                [attr.opacity]="d.styleOverridden ? (d.opacity ?? 1) : (op.opacity ?? d.opacity ?? 1)"
                                [attr.stroke-dasharray]="(d.styleOverridden ? d.dashed : op.dashed) ? '6 4' : null"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                vector-effect="non-scaling-stroke"
                              />
                            }
                          </g>
                        } @else if (d.rasterDataUrl && ann.rectsJson?.[0]) {
                          @let rBox = ann.rectsJson![0];
                          <g
                            class="pdf-drawing-group"
                            [class.is-eraser-target]="eraserPendingIds().has(ann.id)"
                            [attr.data-ann-id]="ann.id"
                          >
                            <image
                              [attr.href]="d.rasterDataUrl"
                              [attr.x]="rBox.x * 1000"
                              [attr.y]="rBox.y * 1000"
                              [attr.width]="rBox.width * 1000"
                              [attr.height]="rBox.height * 1000"
                              preserveAspectRatio="none"
                            />
                          </g>
                        }
                      }
                    }
                  </svg>

                  <!-- Primitive fallback layer for drawings without /AP appearance stream or raster fallback -->
                  <svg
                    class="pdf-drawing-svg"
                    [attr.viewBox]="'0 0 ' + slot.width + ' ' + slot.height"
                  >
                    @for (ext of externalDrawingsForPage(slot.pageNumber); track ext.externalId) {
                      @if (ext.drawingData; as d) {
                        @if ((!d.vectorOps || d.vectorOps.length === 0) && !d.rasterDataUrl) {
                        @let box = ext.rectsJson[0];
                        @let sw = getDrawingStrokePx(d, slot.width);
                        <g
                          class="pdf-drawing-group is-external-drawing"
                          [class.is-eraser-target]="eraserPendingIds().has('ext:' + ext.externalId)"
                          [attr.opacity]="d.opacity ?? 1"
                        >
                          @if (d.shapeType === 'ink') {
                            <path
                              [attr.d]="buildDrawingSvgPath(d, slot.width, slot.height)"
                              fill="none"
                              [attr.stroke]="ext.colorHex"
                              [attr.stroke-width]="sw"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else if (d.shapeType === 'circle' && box) {
                            <ellipse
                              [attr.cx]="(box.x + box.width / 2) * slot.width"
                              [attr.cy]="(box.y + box.height / 2) * slot.height"
                              [attr.rx]="Math.max(2, (box.width * slot.width) / 2 - sw / 2)"
                              [attr.ry]="Math.max(2, (box.height * slot.height) / 2 - sw / 2)"
                              [attr.fill]="d.fillColorHex || 'none'"
                              [attr.fill-opacity]="d.fillColorHex ? 0.22 : null"
                              [attr.stroke]="ext.colorHex"
                              [attr.stroke-width]="sw"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else if (d.shapeType === 'square' && box) {
                            <rect
                              [attr.x]="box.x * slot.width + sw / 2"
                              [attr.y]="box.y * slot.height + sw / 2"
                              [attr.width]="Math.max(2, box.width * slot.width - sw)"
                              [attr.height]="Math.max(2, box.height * slot.height - sw)"
                              [attr.fill]="d.fillColorHex || 'none'"
                              [attr.fill-opacity]="d.fillColorHex ? 0.22 : null"
                              [attr.stroke]="ext.colorHex"
                              [attr.stroke-width]="sw"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else if (d.shapeType === 'polygon') {
                            <polygon
                              [attr.points]="buildDrawingSvgPoints(d, slot.width, slot.height)"
                              [attr.fill]="d.fillColorHex || 'none'"
                              [attr.fill-opacity]="d.fillColorHex ? 0.22 : null"
                              [attr.stroke]="ext.colorHex"
                              [attr.stroke-width]="sw"
                              stroke-linejoin="round"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else {
                            <polyline
                              [attr.points]="buildDrawingSvgPoints(d, slot.width, slot.height)"
                              fill="none"
                              [attr.stroke]="ext.colorHex"
                              [attr.stroke-width]="sw"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                            @if (buildDrawingArrowPath(d, slot.width, slot.height); as arrowD) {
                              <path
                                [attr.d]="arrowD"
                                fill="none"
                                [attr.stroke]="ext.colorHex"
                                [attr.stroke-width]="sw"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              />
                            }
                          }
                        </g>
                        }
                      }
                    }

                    @for (ann of drawingAnnotationsForPage(slot.pageNumber); track ann.id) {
                      @if (ann.noteFormatJson?.drawing; as d) {
                        @if ((!d.vectorOps || d.vectorOps.length === 0) && !d.rasterDataUrl) {
                        @let box = ann.rectsJson?.[0];
                        @let sw = getDrawingStrokePx(d, slot.width);
                        <g
                          class="pdf-drawing-group"
                          [class.is-eraser-target]="eraserPendingIds().has(ann.id)"
                          [attr.data-ann-id]="ann.id"
                          [attr.opacity]="d.opacity ?? 1"
                        >
                          @if (d.shapeType === 'ink') {
                            <path
                              [attr.d]="buildDrawingSvgPath(d, slot.width, slot.height)"
                              fill="none"
                              [attr.stroke]="ann.colorHex"
                              [attr.stroke-width]="sw"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else if (d.shapeType === 'circle' && box) {
                            <ellipse
                              [attr.cx]="(box.x + box.width / 2) * slot.width"
                              [attr.cy]="(box.y + box.height / 2) * slot.height"
                              [attr.rx]="Math.max(2, (box.width * slot.width) / 2 - sw / 2)"
                              [attr.ry]="Math.max(2, (box.height * slot.height) / 2 - sw / 2)"
                              [attr.fill]="d.fillColorHex || 'none'"
                              [attr.fill-opacity]="d.fillColorHex ? 0.22 : null"
                              [attr.stroke]="ann.colorHex"
                              [attr.stroke-width]="sw"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else if (d.shapeType === 'square' && box) {
                            <rect
                              [attr.x]="box.x * slot.width + sw / 2"
                              [attr.y]="box.y * slot.height + sw / 2"
                              [attr.width]="Math.max(2, box.width * slot.width - sw)"
                              [attr.height]="Math.max(2, box.height * slot.height - sw)"
                              [attr.fill]="d.fillColorHex || 'none'"
                              [attr.fill-opacity]="d.fillColorHex ? 0.22 : null"
                              [attr.stroke]="ann.colorHex"
                              [attr.stroke-width]="sw"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else if (d.shapeType === 'polygon') {
                            <polygon
                              [attr.points]="buildDrawingSvgPoints(d, slot.width, slot.height)"
                              [attr.fill]="d.fillColorHex || 'none'"
                              [attr.fill-opacity]="d.fillColorHex ? 0.22 : null"
                              [attr.stroke]="ann.colorHex"
                              [attr.stroke-width]="sw"
                              stroke-linejoin="round"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                          } @else {
                            <polyline
                              [attr.points]="buildDrawingSvgPoints(d, slot.width, slot.height)"
                              fill="none"
                              [attr.stroke]="ann.colorHex"
                              [attr.stroke-width]="sw"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              [attr.stroke-dasharray]="d.dashed ? '6 4' : null"
                            />
                            @if (buildDrawingArrowPath(d, slot.width, slot.height); as arrowD) {
                              <path
                                [attr.d]="arrowD"
                                fill="none"
                                [attr.stroke]="ann.colorHex"
                                [attr.stroke-width]="sw"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              />
                            }
                          }
                        </g>
                        }
                      }
                    }
                  </svg>

                  <!-- Selection, drag-move & corner resize frame for selected/related drawings (never blocks text selection at rest!) -->
                  @for (ann of drawingAnnotationsForPage(slot.pageNumber); track ann.id) {
                    @if (
                      (selectedAnnotationId() === ann.id ||
                        selectedTrayIds().has(ann.id) ||
                        isAnnotationRelated(ann.id)) &&
                      ann.rectsJson?.[0]
                    ) {
                      @let box = ann.rectsJson![0];
                      <div
                        class="pdf-drawing-select-frame no-print"
                        [attr.data-ann-id]="ann.id"
                        [class.is-selected]="selectedAnnotationId() === ann.id || selectedTrayIds().has(ann.id)"
                        [class.is-related]="isAnnotationRelated(ann.id)"
                        [style.left.%]="box.x * 100"
                        [style.top.%]="box.y * 100"
                        [style.width.%]="box.width * 100"
                        [style.height.%]="box.height * 100"
                      >
                        <button
                          type="button"
                          class="pdf-drawing-move-pill"
                          title="Arrastra para mover este dibujo o figura (clic derecho para editar estilo)"
                          (mousedown)="startDraggingBoxAnnotation($event, ann, slot.pageNumber)"
                          (click)="$event.stopPropagation()"
                          (contextmenu)="onStageContextMenu($event, slot.pageNumber)"
                        >
                          ⋮⋮ {{ formatAnnotationKind(ann) }}
                        </button>
                        <div
                          class="pdf-drawing-resize-handle"
                          title="Arrastra para cambiar el tamaño de este dibujo o figura"
                          (mousedown)="startResizingDrawing($event, ann, slot.pageNumber)"
                          (click)="$event.stopPropagation()"
                        ></div>
                      </div>
                    }
                  }
                }

                <!-- Live Preview Overlay while drawing a new freehand stroke, arrow, line, oval, or rectangle -->
                @if (activeDrawPreview(); as dp) {
                  @if (dp.pageNumber === slot.pageNumber) {
                    @let sw = getDrawingStrokePxFromNorm(drawStrokeNorm(), slot.width);
                    <svg
                      class="pdf-drawing-svg is-live-preview"
                      [attr.viewBox]="'0 0 ' + slot.width + ' ' + slot.height"
                    >
                      <g [attr.opacity]="drawOpacity()">
                        @if (dp.shape === 'ink') {
                          <path
                            [attr.d]="buildLiveInkPath(dp.points, slot.width, slot.height)"
                            fill="none"
                            [attr.stroke]="drawColor()"
                            [attr.stroke-width]="sw"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            [attr.stroke-dasharray]="drawDashed() ? '6 4' : null"
                          />
                        } @else if (dp.shape === 'circle') {
                          @let b = buildRectFromEndpoints(dp.start, dp.end);
                          <ellipse
                            [attr.cx]="(b.x + b.width / 2) * slot.width"
                            [attr.cy]="(b.y + b.height / 2) * slot.height"
                            [attr.rx]="Math.max(1, (b.width * slot.width) / 2)"
                            [attr.ry]="Math.max(1, (b.height * slot.height) / 2)"
                            [attr.fill]="drawFilled() ? drawColor() : 'none'"
                            [attr.fill-opacity]="drawFilled() ? 0.22 : null"
                            [attr.stroke]="drawColor()"
                            [attr.stroke-width]="sw"
                            [attr.stroke-dasharray]="drawDashed() ? '6 4' : null"
                          />
                        } @else if (dp.shape === 'square') {
                          @let b = buildRectFromEndpoints(dp.start, dp.end);
                          <rect
                            [attr.x]="b.x * slot.width"
                            [attr.y]="b.y * slot.height"
                            [attr.width]="Math.max(1, b.width * slot.width)"
                            [attr.height]="Math.max(1, b.height * slot.height)"
                            [attr.fill]="drawFilled() ? drawColor() : 'none'"
                            [attr.fill-opacity]="drawFilled() ? 0.22 : null"
                            [attr.stroke]="drawColor()"
                            [attr.stroke-width]="sw"
                            [attr.stroke-dasharray]="drawDashed() ? '6 4' : null"
                          />
                        } @else {
                          <line
                            [attr.x1]="dp.start[0] * slot.width"
                            [attr.y1]="dp.start[1] * slot.height"
                            [attr.x2]="dp.end[0] * slot.width"
                            [attr.y2]="dp.end[1] * slot.height"
                            [attr.stroke]="drawColor()"
                            [attr.stroke-width]="sw"
                            stroke-linecap="round"
                            [attr.stroke-dasharray]="drawDashed() ? '6 4' : null"
                          />
                          @if (dp.shape === 'arrow') {
                            @if (buildLiveArrowHead(dp.start, dp.end, slot.width, slot.height, sw); as arrD) {
                              <path
                                [attr.d]="arrD"
                                fill="none"
                                [attr.stroke]="drawColor()"
                                [attr.stroke-width]="sw"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              />
                            }
                          }
                        }
                      </g>
                    </svg>
                  }
                }

                <!-- Live circular Eraser cursor while in Dibujar -> Goma mode -->
                @if (
                  toolMode() === 'draw' &&
                  drawShape() === 'eraser' &&
                  !spacePanning() &&
                  eraserCursor();
                  as ec
                ) {
                  @if (ec.pageNumber === slot.pageNumber) {
                    @let erPx = Math.max(14, drawEraserRadiusNorm() * slot.width * 2);
                    <div
                      class="pdf-eraser-cursor no-print"
                      [class.is-erasing]="ec.active"
                      [style.left.px]="ec.nx * slot.width"
                      [style.top.px]="ec.ny * slot.height"
                      [style.width.px]="erPx"
                      [style.height.px]="erPx"
                    ></div>
                  }
                }

                <!-- Highlights & Underlines (never block textLayer selection!) -->
                @for (ann of textMarkupAnnotationsForPage(slot.pageNumber); track ann.id) {
                  @for (rect of ann.rectsJson ?? []; track $index) {
                    <div
                      class="pdf-ann-rect"
                      [attr.data-ann-id]="ann.id"
                      [class.is-highlight]="ann.annotationType === 'highlight'"
                      [class.is-underline]="ann.annotationType === 'underline'"
                      [class.is-selected]="selectedAnnotationId() === ann.id || selectedTrayIds().has(ann.id)"
                      [class.is-related]="isAnnotationRelated(ann.id)"
                      [class.is-draggable-box]="isDraggableBoxAnnotation(ann)"
                      [style.left.%]="rect.x * 100"
                      [style.top.%]="rect.y * 100"
                      [style.width.%]="rect.width * 100"
                      [style.height.%]="rect.height * 100"
                      [style.--ann-color]="ann.colorHex"
                      [style.--underline-color]="resolveUnderlineColor(ann.colorHex)"
                      (mousedown)="isDraggableBoxAnnotation(ann) ? startDraggingBoxAnnotation($event, ann, slot.pageNumber) : null"
                    ></div>
                  }
                }

                <!-- Highlight Anchors for Notes attached to selected text (stay fixed when note moves!) -->
                @for (note of noteAnnotationsForPage(slot.pageNumber); track note.id) {
                  @if (hasAnchoredHighlight(note)) {
                    @for (rect of note.rectsJson ?? []; track $index) {
                      <div
                        class="pdf-ann-rect is-note-anchor"
                        [attr.data-ann-id]="note.id"
                        [class.is-selected]="selectedAnnotationId() === note.id || selectedTrayIds().has(note.id)"
                        [class.is-related]="isAnnotationRelated(note.id)"
                        [style.left.%]="rect.x * 100"
                        [style.top.%]="rect.y * 100"
                        [style.width.%]="rect.width * 100"
                        [style.height.%]="rect.height * 100"
                        [style.--ann-color]="note.colorHex"
                      ></div>
                    }
                  }
                }

                <!-- Free Text Items on PDF (transparent, clean, WYSIWYG editable in-place, draggable & resizable!) -->
                @for (ft of freeTextAnnotationsForPage(slot.pageNumber); track ft.id) {
                  @if (getNoteCardPosition(ft); as ftPos) {
                    <div
                      class="pdf-free-text-box"
                      [attr.data-ann-id]="ft.id"
                      [class.is-selected]="selectedAnnotationId() === ft.id || selectedTrayIds().has(ft.id)"
                      [class.is-related]="isAnnotationRelated(ft.id)"
                      [class.is-editing]="editingAnnotationId() === ft.id"
                      [class.is-dragging]="draggingNoteId() === ft.id"
                      [class.has-bg]="!!ft.noteFormatJson?.bgColorHex"
                      [class.font-sm]="!ft.noteFormatJson?.fontSizePx && ft.noteFormatJson?.fontSize === 'sm'"
                      [class.font-lg]="!ft.noteFormatJson?.fontSizePx && ft.noteFormatJson?.fontSize === 'lg'"
                      [style.left.%]="ftPos.x * 100"
                      [style.top.%]="ftPos.y * 100"
                      [style.width.%]="ft.noteFormatJson?.boxWidth ? ft.noteFormatJson!.boxWidth! * 100 : null"
                      [style.minHeight.%]="ft.noteFormatJson?.boxHeight ? ft.noteFormatJson!.boxHeight! * 100 : null"
                      [style.fontSize.px]="ft.noteFormatJson?.fontSizePx || null"
                      [style.--ft-bg]="ft.noteFormatJson?.bgColorHex || null"
                      (mousedown)="editingAnnotationId() !== ft.id ? startDraggingNoteCard($event, ft, slot.pageNumber) : $event.stopPropagation()"
                      (click)="onFloatingNoteClick($event, ft)"
                      (dblclick)="onFreeTextDblClick($event, ft)"
                      (contextmenu)="onFloatingNoteContextMenu($event, ft, slot.pageNumber)"
                    >
                      @if (editingAnnotationId() === ft.id) {
                        <div class="inline-wysiwyg-card" [appKeepInViewport]="ft.id" [escapeOverflow]="true" (click)="$event.stopPropagation()" (mousedown)="$event.stopPropagation()">
                          <div class="note-color-row">
                            <span class="ctx-sub-label">Fondo:</span>
                            <button
                              type="button"
                              class="color-dot is-transparent-dot"
                              [class.active]="!editingNoteFormat().bgColorHex"
                              (click)="setEditingFreeTextBg(null)"
                              title="Sin fondo (transparente)"
                              aria-label="Sin fondo"
                            >
                              ∅
                            </button>
                            @for (color of palette; track color) {
                              <button
                                type="button"
                                class="color-dot"
                                [style.backgroundColor]="color"
                                [class.active]="(editingNoteFormat().bgColorHex || '').toUpperCase() === color"
                                (click)="setEditingFreeTextBg(color)"
                                [attr.aria-label]="'Fondo ' + color"
                              ></button>
                            }
                            <button
                              type="button"
                              class="color-dot"
                              style="background-color: #FFFCF5"
                              [class.active]="(editingNoteFormat().bgColorHex || '').toUpperCase() === '#FFFCF5'"
                              (click)="setEditingFreeTextBg('#FFFCF5')"
                              title="Fondo blanco"
                              aria-label="Fondo blanco"
                            ></button>
                          </div>
                          <app-rich-note-editor
                            [value]="editingNoteText()"
                            [fontSize]="editingNoteFormat().fontSize || 'md'"
                            placeholder="Escribe tu texto libre…"
                            (valueChange)="editingNoteText.set($event)"
                            (fontSizeChange)="setEditingFontSize($event)"
                            (commit)="saveEditedAnnotation(ft)"
                            (cancel)="cancelEditAnnotation()"
                          />
                          <div class="pdf-note-editor-actions">
                            <button type="button" class="btn btn-sm btn-primary" (click)="saveEditedAnnotation(ft)">
                              Guardar
                            </button>
                            <button type="button" class="btn btn-sm" (click)="cancelEditAnnotation()">
                              Cancelar
                            </button>
                          </div>
                        </div>
                      } @else {
                        <div class="free-text-controls no-print" (mousedown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
                          <span
                            class="free-text-drag-pill"
                            title="Arrastra para mover este texto libre"
                            (mousedown)="startDraggingNoteCard($event, ft, slot.pageNumber)"
                          >
                            ⋮⋮
                          </span>
                          <button
                            type="button"
                            class="ft-size-btn"
                            title="Achicar letra"
                            (click)="adjustFreeTextFontSize(ft, -2)"
                          >
                            A−
                          </button>
                          <button
                            type="button"
                            class="ft-size-btn"
                            title="Agrandar letra"
                            (click)="adjustFreeTextFontSize(ft, 2)"
                          >
                            A+
                          </button>
                        </div>
                        <div
                          class="pdf-free-text-content"
                          [innerHTML]="formatNoteHtml(ft.noteText)"
                        ></div>
                        <div
                          class="free-text-resize-handle no-print"
                          title="Arrastra para cambiar el tamaño de este texto libre"
                          (mousedown)="startResizingFreeText($event, ft, slot.pageNumber)"
                          (click)="$event.stopPropagation()"
                        ></div>
                      }
                    </div>
                  }
                }

                <!-- Draggable Sticky Note Cards (decoupled from text highlight!) -->
                @for (note of noteAnnotationsForPage(slot.pageNumber); track note.id) {
                  @if (getNoteCardPosition(note); as nPos) {
                    <div
                      class="pdf-floating-note"
                      [attr.data-ann-id]="note.id"
                      [class.is-expanded]="expandedNoteId() === note.id || editingAnnotationId() === note.id"
                      [class.is-selected]="selectedAnnotationId() === note.id || selectedTrayIds().has(note.id)"
                      [class.is-related]="isAnnotationRelated(note.id)"
                      [class.is-dragging]="draggingNoteId() === note.id"
                      [class.has-custom-size]="!!(note.noteFormatJson?.boxWidth || note.noteFormatJson?.boxHeight)"
                      [class.font-sm]="note.noteFormatJson?.fontSize === 'sm'"
                      [class.font-lg]="note.noteFormatJson?.fontSize === 'lg'"
                      [style.left.%]="nPos.x * 100"
                      [style.top.%]="nPos.y * 100"
                      [style.width.%]="note.noteFormatJson?.boxWidth ? note.noteFormatJson!.boxWidth! * 100 : null"
                      [style.height.%]="note.noteFormatJson?.boxHeight ? note.noteFormatJson!.boxHeight! * 100 : null"
                      [style.--note-bg]="note.colorHex"
                      (mousedown)="$event.stopPropagation()"
                      (click)="onFloatingNoteClick($event, note)"
                      (dblclick)="onFloatingNoteDblClick($event, note)"
                      (contextmenu)="onFloatingNoteContextMenu($event, note, slot.pageNumber)"
                    >
                      <div
                        class="pdf-note-drag-bar"
                        (mousedown)="startDraggingNoteCard($event, note, slot.pageNumber)"
                        title="Arrastra para mover esta nota (el resaltado del texto queda en su lugar)"
                      >
                        <span class="note-drag-grip">⋮⋮ Nota</span>
                        @if (hasLinkedNode(note.id)) {
                          <span class="note-node-dot" title="Vinculada a un concepto en el mapa">●</span>
                        }
                        <button
                          type="button"
                          class="note-mini-toggle"
                          (mousedown)="$event.stopPropagation()"
                          (click)="toggleNoteExpanded(note, $event)"
                          [title]="expandedNoteId() === note.id ? 'Plegar nota' : 'Ver / editar nota'"
                        >
                          {{ expandedNoteId() === note.id || editingAnnotationId() === note.id ? '−' : '+' }}
                        </button>
                      </div>

                      @if (editingAnnotationId() === note.id) {
                        <div class="pdf-note-editor" [appKeepInViewport]="note.id" [escapeOverflow]="true" (click)="$event.stopPropagation()">
                          <div class="note-color-row">
                            @for (color of notePalette; track color) {
                              <button
                                type="button"
                                class="color-dot"
                                [style.backgroundColor]="color"
                                [class.active]="editingColorHex() === color"
                                (click)="editingColorHex.set(color)"
                                [attr.aria-label]="'Color de nota ' + color"
                              ></button>
                            }
                          </div>

                          <app-rich-note-editor
                            [value]="editingNoteText()"
                            [fontSize]="editingNoteFormat().fontSize || 'md'"
                            placeholder="Escribe tu nota…"
                            (valueChange)="editingNoteText.set($event)"
                            (fontSizeChange)="setEditingFontSize($event)"
                            (commit)="saveEditedAnnotation(note)"
                            (cancel)="cancelEditAnnotation()"
                          />

                          <div class="pdf-note-editor-actions">
                            <button
                              type="button"
                              class="btn btn-sm btn-primary"
                              (click)="saveEditedAnnotation(note)"
                            >
                              Guardar
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              (click)="cancelEditAnnotation()"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      } @else if (expandedNoteId() === note.id) {
                        <div
                          class="pdf-note-body"
                          [innerHTML]="formatNoteHtml(note.noteText)"
                        ></div>
                      } @else {
                        <div class="pdf-note-preview">
                          {{ plainPreview(note.noteText, 48) }}
                        </div>
                      }
                      @if (editingAnnotationId() !== note.id) {
                        <div
                          class="note-resize-handle no-print"
                          title="Arrastra para cambiar el tamaño de esta nota"
                          (mousedown)="startResizingNoteCard($event, note, slot.pageNumber)"
                          (click)="$event.stopPropagation()"
                        ></div>
                      }
                    </div>
                  }
                }

                @if (pdfMarqueeBox() && pdfMarqueePage() === slot.pageNumber) {
                  <div
                    class="pdf-marquee-box no-print"
                    [style.left.%]="pdfMarqueeBox()!.x * 100"
                    [style.top.%]="pdfMarqueeBox()!.y * 100"
                    [style.width.%]="pdfMarqueeBox()!.width * 100"
                    [style.height.%]="pdfMarqueeBox()!.height * 100"
                  ></div>
                }
              </div>
            </div>
          }
        </div>
      </div>
      </div>
      </div>

      <!-- Viewport-Fixed Floating Annotation / Free-Text Composer (NEVER clipped by PDF scroll or topbar!) -->
      @if (pendingSelection() && floatingToolbarPos(); as ftPos) {
        <div
          class="floating-toolbar no-print"
          [class.is-below-selection]="ftPos.placeBelow"
          [appKeepInViewport]="ftPos.x + ',' + ftPos.y + ',' + ftPos.placeBelow + ',' + showNoteComposer() + ',' + pendingKind()"
          [style.left.px]="ftPos.x"
          [style.top.px]="ftPos.y"
          (mousedown)="$event.stopPropagation()"
          (mouseup)="$event.stopPropagation()"
          (click)="$event.stopPropagation()"
        >
          <div class="floating-top-row">
            @if (pendingKind() !== 'free_text') {
              <div class="floating-colors">
                @for (color of palette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="activeColor() === color"
                    (click)="activeColor.set(color)"
                    [attr.aria-label]="'Color ' + color"
                  ></button>
                }
              </div>
            } @else {
              <div class="floating-colors">
                <strong class="floating-ft-title">Fondo:</strong>
                <button
                  type="button"
                  class="color-dot is-transparent-dot"
                  [class.active]="!pendingFreeTextBg()"
                  (click)="pendingFreeTextBg.set(null)"
                  title="Sin fondo (transparente)"
                  aria-label="Sin fondo"
                >
                  ∅
                </button>
                @for (color of palette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="pendingFreeTextBg() === color"
                    (click)="pendingFreeTextBg.set(color)"
                    [attr.aria-label]="'Fondo ' + color"
                  ></button>
                }
                <button
                  type="button"
                  class="color-dot"
                  style="background-color: #FFFCF5"
                  [class.active]="pendingFreeTextBg() === '#FFFCF5'"
                  (click)="pendingFreeTextBg.set('#FFFCF5')"
                  title="Fondo blanco"
                  aria-label="Fondo blanco"
                ></button>
              </div>
            }

            @if (customGroups().length > 0) {
              <select
                class="select floating-group-select"
                [ngModel]="pendingGroupTitle()"
                (ngModelChange)="pendingGroupTitle.set($event)"
                title="Asignar a un subgrupo (opcional)"
              >
                <option value="">Sin subgrupo</option>
                @for (g of customGroups(); track g) {
                  <option [value]="g">{{ g }}</option>
                }
              </select>
            }
          </div>

          @if (pendingKind() === 'selection') {
            <div class="floating-actions">
              <button
                type="button"
                class="btn btn-sm"
                [disabled]="savingAnnotation()"
                (click)="savePendingAnnotation('highlight')"
              >
                Resaltar
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [disabled]="savingAnnotation()"
                (click)="savePendingAnnotation('underline')"
              >
                Subrayar
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="showNoteComposer()"
                [disabled]="savingAnnotation()"
                (click)="showNoteComposer.set(!showNoteComposer())"
              >
                Nota
              </button>
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                [disabled]="savingAnnotation()"
                (click)="saveAndCreateNode()"
              >
                + Nodo conceptual
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [disabled]="savingAnnotation()"
                (click)="saveAndRelateToVideo()"
                title="Relacionar este fragmento del PDF con un momento o nota de un video"
              >
                🔗 Relacionar con video
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [disabled]="savingAnnotation()"
                (click)="createBookmarkFromPendingSelection()"
                title="Crear un marcador del PDF usando el texto seleccionado"
              >
                📑 Marcador
              </button>
              <button
                type="button"
                class="btn btn-sm"
                (click)="clearPendingSelection()"
                aria-label="Cancelar selección"
              >
                ✕
              </button>
            </div>
          }

          @if (showNoteComposer() || pendingKind() !== 'selection') {
            <div class="floating-note-box">
              <app-rich-note-editor
                [value]="pendingNoteText()"
                [fontSize]="pendingNoteFontSize()"
                [placeholder]="
                  pendingKind() === 'free_text'
                    ? 'Escribe tu texto libre…'
                    : 'Escribe tu nota con formato…'
                "
                (valueChange)="pendingNoteText.set($event)"
                (fontSizeChange)="pendingNoteFontSize.set($event)"
                (commit)="savePendingAnnotation('note')"
                (cancel)="clearPendingSelection()"
              />
              <div class="floating-note-footer">
                <button
                  type="button"
                  class="btn btn-sm btn-emerald"
                  [disabled]="savingAnnotation() || !hasPlainContent(pendingNoteText())"
                  (click)="saveAndCreateNode()"
                >
                  Guardar y + Nodo
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  [disabled]="savingAnnotation() || !hasPlainContent(pendingNoteText())"
                  (click)="savePendingAnnotation('note')"
                >
                  {{ pendingKind() === 'free_text' ? 'Guardar texto' : 'Guardar nota' }}
                </button>
                @if (pendingKind() !== 'selection') {
                  <button
                    type="button"
                    class="btn btn-sm"
                    (click)="clearPendingSelection()"
                  >
                    Cancelar
                  </button>
                }
              </div>
            </div>
          }
        </div>
      }

      <!-- Overlap Quick Picker -->
      @if (overlapPicker(); as picker) {
        <div
          class="overlap-picker no-print"
          [appKeepInViewport]="picker.x + ',' + picker.y + ',' + picker.annotations.length"
          [style.left.px]="picker.x"
          [style.top.px]="picker.y"
          (click)="$event.stopPropagation()"
        >
          <div class="overlap-picker-title">
            {{ picker.annotations.length }} anotaciones en esta zona
          </div>
          @for (ann of picker.annotations; track ann.id) {
            <button
              type="button"
              class="overlap-picker-item"
              [class.is-active]="selectedAnnotationId() === ann.id"
              (click)="selectFromOverlapPicker(ann)"
            >
              <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
              <span>{{ formatAnnotationKind(ann) }}</span>
              <span class="overlap-preview">{{ plainPreview(ann.noteText || ann.selectedText, 24) }}</span>
            </button>
          }
          <div class="overlap-picker-hint">Pulsa Supr para eliminar la seleccionada o clic derecho para más opciones.</div>
        </div>
      }

      <!-- Context Menu (Right-click on PDF annotations, external marks, empty page, or Tray items) -->
      @if (contextMenu(); as menu) {
        <div
          class="pdf-context-menu no-print"
          [appKeepInViewport]="menu.x + ',' + menu.y + ',' + menu.annotations.length + ',' + menu.externalTargets.length + ',' + !!menu.ghostTarget + ',' + menu.fromTray"
          [style.left.px]="menu.x"
          [style.top.px]="menu.y"
          (click)="$event.stopPropagation()"
          (contextmenu)="$event.preventDefault()"
        >
          @if (menu.ghostTarget; as ghost) {
            <div class="ctx-header">
              <strong>Origen de “{{ ghost.nodeLabel }}”</strong>
              <span class="ctx-page">p. {{ ghost.pageNumber }}</span>
            </div>
            @if (ghost.rects.length > 0) {
              <div class="ctx-colors">
                @for (color of palette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="activeColor() === color"
                    (click)="activeColor.set(color)"
                    [attr.aria-label]="'Color ' + color"
                  ></button>
                }
              </div>
              <button
                type="button"
                class="ctx-item"
                (click)="recreateMarkFromGhost(ghost, 'highlight'); closeContextMenu()"
              >
                Volver a resaltar y vincular
              </button>
              <button
                type="button"
                class="ctx-item"
                (click)="recreateMarkFromGhost(ghost, 'underline'); closeContextMenu()"
              >
                Volver a subrayar y vincular
              </button>
            } @else {
              <div class="ctx-hint-line">
                Selecciona cualquier texto en esta página para volver a resaltarlo.
              </div>
            }
            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item"
              (click)="ghostOrigin.set(null); closeContextMenu()"
            >
              Ocultar indicador de origen
            </button>
          } @else if (menu.annotations.length === 0 && menu.externalTargets.length === 0) {
            @if (menu.pageNumber !== null) {
              <button
                type="button"
                class="ctx-item"
                (click)="openFreeItemAt(menu.pageNumber, menu.normX, menu.normY, 'free_text')"
              >
                + Agregar texto libre aquí
              </button>
              <button
                type="button"
                class="ctx-item"
                (click)="openFreeItemAt(menu.pageNumber, menu.normX, menu.normY, 'free_note')"
              >
                + Agregar nota aquí
              </button>
              <button
                type="button"
                class="ctx-item"
                (click)="createBookmarkAt(menu.pageNumber, menu.normY, null); closeContextMenu()"
              >
                📑 Crear marcador aquí (p. {{ menu.pageNumber }})
              </button>
            }
            <button type="button" class="ctx-item" (click)="enableFitWidth(); closeContextMenu()">
              Ajustar al ancho
            </button>
          } @else if (menu.annotations.length === 0 && menu.externalTargets.length > 0) {
            @let ext = menu.externalTargets[0];
            <div class="ctx-header">
              <span class="ann-dot" [style.backgroundColor]="ext.colorHex"></span>
              <strong>Anotación de otro lector</strong>
            </div>
            <button
              type="button"
              class="ctx-item"
              (click)="importSingleExternalAnnotation(ext, false); closeContextMenu()"
            >
              Integrar a Nodaria
            </button>
            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="dismissExternalAnnotation(ext); closeContextMenu()"
            >
              Eliminar esta anotación
            </button>
          } @else if (menu.annotations.length === 1) {
            @let target = menu.annotations[0];
            <div class="ctx-header">
              <span class="ann-dot" [style.backgroundColor]="target.colorHex"></span>
              <strong>{{ formatAnnotationKind(target) }}</strong>
              @if (target.pageNumber) {
                <span class="ctx-page">p. {{ target.pageNumber }}</span>
              }
            </div>

            @if (target.noteFormatJson?.kind === 'drawing' && target.noteFormatJson?.drawing; as drawCfg) {
              <div class="ctx-colors">
                @for (color of drawingPalette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="target.colorHex.toUpperCase() === color"
                    (click)="changeAnnotationColor(target, color)"
                    [attr.aria-label]="'Cambiar color a ' + color"
                  ></button>
                }
                <label class="draw-custom-color" title="Elegir color personalizado" (click)="$event.stopPropagation()">
                  <input
                    type="color"
                    [ngModel]="target.colorHex"
                    (ngModelChange)="changeAnnotationColor(target, $event)"
                  />
                </label>
              </div>

              <div class="ctx-submenu-group" (click)="$event.stopPropagation()">
                <span class="ctx-sub-label">Grosor:</span>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="drawCfg.strokeWidthNorm <= 0.003"
                  (click)="updateDrawingStyle(target, { strokeWidthNorm: 0.0024 })"
                >
                  Fino
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="drawCfg.strokeWidthNorm > 0.003 && drawCfg.strokeWidthNorm <= 0.0055"
                  (click)="updateDrawingStyle(target, { strokeWidthNorm: 0.0042 })"
                >
                  Medio
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="drawCfg.strokeWidthNorm > 0.0055 && drawCfg.strokeWidthNorm <= 0.009"
                  (click)="updateDrawingStyle(target, { strokeWidthNorm: 0.007 })"
                >
                  Grueso
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="drawCfg.strokeWidthNorm > 0.009"
                  (click)="updateDrawingStyle(target, { strokeWidthNorm: 0.0115 })"
                >
                  Extra
                </button>
              </div>

              <div class="ctx-submenu-group" (click)="$event.stopPropagation()">
                <span class="ctx-sub-label">Trazo:</span>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="!drawCfg.dashed"
                  (click)="updateDrawingStyle(target, { dashed: false })"
                >
                  Llena
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="!!drawCfg.dashed"
                  (click)="updateDrawingStyle(target, { dashed: true })"
                >
                  Punteada
                </button>
                @if (
                  drawCfg.shapeType === 'circle' ||
                  drawCfg.shapeType === 'square' ||
                  drawCfg.shapeType === 'polygon'
                ) {
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="!!drawCfg.fillColorHex"
                    (click)="updateDrawingStyle(target, { fillColorHex: drawCfg.fillColorHex ? null : target.colorHex })"
                  >
                    {{ drawCfg.fillColorHex ? 'Quitar relleno' : 'Relleno' }}
                  </button>
                }
              </div>

              @if (drawCfg.shapeType === 'line' || drawCfg.shapeType === 'polyline') {
                <div class="ctx-submenu-group" (click)="$event.stopPropagation()">
                  <span class="ctx-sub-label">Punta:</span>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="!drawCfg.lineEndings || (drawCfg.lineEndings[0] === 'None' && drawCfg.lineEndings[1] === 'None')"
                    (click)="updateDrawingStyle(target, { lineEndings: ['None', 'None'] })"
                  >
                    —
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="drawCfg.lineEndings?.[0] === 'None' && drawCfg.lineEndings?.[1] === 'OpenArrow'"
                    (click)="updateDrawingStyle(target, { lineEndings: ['None', 'OpenArrow'] })"
                  >
                    →
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="drawCfg.lineEndings?.[0] === 'OpenArrow' && drawCfg.lineEndings?.[1] === 'None'"
                    (click)="updateDrawingStyle(target, { lineEndings: ['OpenArrow', 'None'] })"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="drawCfg.lineEndings?.[0] === 'OpenArrow' && drawCfg.lineEndings?.[1] === 'OpenArrow'"
                    (click)="updateDrawingStyle(target, { lineEndings: ['OpenArrow', 'OpenArrow'] })"
                  >
                    ↔
                  </button>
                </div>
              }
            } @else if (target.noteFormatJson?.kind !== 'free_text') {
              <div class="ctx-colors">
                @for (color of palette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="target.colorHex.toUpperCase() === color"
                    (click)="changeAnnotationColor(target, color)"
                    [attr.aria-label]="'Cambiar color a ' + color"
                  ></button>
                }
              </div>
            } @else {
              <div class="ctx-colors">
                <span class="ctx-sub-label">Fondo:</span>
                <button
                  type="button"
                  class="color-dot is-transparent-dot"
                  [class.active]="!target.noteFormatJson?.bgColorHex"
                  (click)="changeFreeTextBgColor(target, null)"
                  title="Sin fondo (transparente)"
                  aria-label="Sin fondo"
                >
                  ∅
                </button>
                @for (color of palette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="(target.noteFormatJson?.bgColorHex || '').toUpperCase() === color"
                    (click)="changeFreeTextBgColor(target, color)"
                    [attr.aria-label]="'Cambiar fondo a ' + color"
                  ></button>
                }
                <button
                  type="button"
                  class="color-dot"
                  style="background-color: #FFFCF5"
                  [class.active]="(target.noteFormatJson?.bgColorHex || '').toUpperCase() === '#FFFCF5'"
                  (click)="changeFreeTextBgColor(target, '#FFFCF5')"
                  title="Fondo blanco"
                  aria-label="Fondo blanco"
                ></button>
              </div>
            }

            <button type="button" class="ctx-item" (click)="openEditorFromMenu(target)">
              {{ target.noteText ? 'Editar texto y formato' : 'Agregar nota' }}
            </button>

            @if (target.annotationType === 'note') {
              @if (target.noteFormatJson?.kind === 'free_text') {
                <div class="ctx-submenu-group">
                  <span class="ctx-sub-label">Tamaño:</span>
                  <button type="button" class="btn btn-sm" (click)="adjustFreeTextFontSize(target, -2)">
                    A−
                  </button>
                  <button type="button" class="btn btn-sm" (click)="adjustFreeTextFontSize(target, 2)">
                    A+
                  </button>
                </div>
              }
              <button
                type="button"
                class="ctx-item"
                (click)="toggleNoteVsFreeText(target); closeContextMenu()"
              >
                {{
                  target.noteFormatJson?.kind === 'free_text'
                    ? 'Convertir en tarjeta de nota'
                    : 'Convertir en texto libre'
                }}
              </button>
            }

            @if (hasLinkedNode(target.id)) {
              <button type="button" class="ctx-item" (click)="jumpToLinkedNode(target); closeContextMenu()">
                Ir al concepto en el mapa
              </button>
            } @else {
              <button type="button" class="ctx-item" (click)="emitNodeFromExistingAnnotation(target); closeContextMenu()">
                + Crear concepto en el mapa
              </button>
            }

            <button
              type="button"
              class="ctx-item"
              (click)="relateAnnotationToVideo(target); closeContextMenu()"
            >
              🔗 Relacionar con video / PDF / nodo…
            </button>

            @if (getResolvedRelations(target); as relTargets) {
              @if (relTargets.length > 0) {
                <div class="ctx-divider"></div>
                <div class="ctx-sub-label" style="padding: 0.15rem 0.45rem;">
                  Ir a relación ({{ relTargets.length }}):
                </div>
                @for (rt of relTargets; track $index) {
                  <div class="ctx-rel-row" style="display:flex;align-items:center;gap:0.25rem;">
                    <button
                      type="button"
                      class="ctx-item"
                      style="flex:1;"
                      (click)="studyLink.navigateToTarget(rt); closeContextMenu()"
                    >
                      {{ formatRelationTargetLabel(rt) }}
                    </button>
                    @if (rt.relationId) {
                      <button
                        type="button"
                        class="btn btn-sm"
                        title="Quitar esta relación"
                        (click)="studyLink.removeRelation(rt.relationId); closeContextMenu()"
                      >
                        ×
                      </button>
                    }
                  </div>
                }
              }
            }

            @if (menu.fromTray && target.pageNumber !== null) {
              <button type="button" class="ctx-item" (click)="jumpToAnnotationInPdf(target); closeContextMenu()">
                Ver en el documento (p. {{ target.pageNumber }})
              </button>
            }

            <div class="ctx-submenu-group">
              <span class="ctx-sub-label">Subgrupo:</span>
              <select
                class="select ctx-group-select"
                [ngModel]="target.groupTitle || ''"
                (ngModelChange)="assignAnnotationToGroup(target, $event)"
              >
                <option value="">Sin subgrupo</option>
                @for (g of customGroups(); track g) {
                  <option [value]="g">{{ g }}</option>
                }
              </select>
            </div>

            @if (hasCustomSizeForAnnotation(target.id)) {
              <button
                type="button"
                class="ctx-item"
                (click)="resetSingleAnnotationSize(target.id); closeContextMenu()"
              >
                ⇕ Ajustar tamaño para ver todo
              </button>
            }

            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="requestDeleteAnnotation(target); closeContextMenu()"
            >
              Eliminar {{ formatAnnotationKind(target).toLowerCase() }}
            </button>
          } @else if (menu.bulkTraySelection && menu.annotations.length > 1) {
            <div class="ctx-header">
              <strong>{{ menu.annotations.length }} anotaciones seleccionadas</strong>
            </div>
            <button
              type="button"
              class="ctx-item"
              (click)="createSubgroupFromSelection(); closeContextMenu()"
            >
              + Nuevo subgrupo con seleccionadas ({{ menu.annotations.length }})
            </button>
            <div class="ctx-submenu-group">
              <span class="ctx-sub-label">Subgrupo:</span>
              <select
                class="select ctx-group-select"
                [ngModel]="''"
                (ngModelChange)="assignSelectionToGroup($event); closeContextMenu()"
              >
                <option value="" disabled>Elegir subgrupo…</option>
                <option value="__none__">Sin subgrupo</option>
                @for (g of customGroups(); track g) {
                  <option [value]="g">{{ g }}</option>
                }
              </select>
            </div>
            <button
              type="button"
              class="ctx-item"
              (click)="clearTraySelection(); closeContextMenu()"
            >
              Limpiar selección
            </button>
            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="deleteSelectedTrayItems(); closeContextMenu()"
            >
              Eliminar seleccionadas ({{ menu.annotations.length }})
            </button>
          } @else {
            <div class="ctx-header">
              <strong>{{ menu.annotations.length }} anotaciones superpuestas</strong>
            </div>
            <div class="ctx-multi-list">
              @for (item of menu.annotations; track item.id) {
                <div class="ctx-multi-row">
                  <div class="ctx-multi-info">
                    <span class="ann-dot" [style.backgroundColor]="item.colorHex"></span>
                    <span class="ctx-multi-name">{{ formatAnnotationKind(item) }}</span>
                    @if (item.groupTitle) {
                      <span class="badge">{{ item.groupTitle }}</span>
                    }
                  </div>
                  <div class="ctx-multi-actions">
                    <button
                      type="button"
                      class="btn btn-sm"
                      (click)="openEditorFromMenu(item)"
                    >
                      Editar
                    </button>
                    @if (hasLinkedNode(item.id)) {
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="jumpToLinkedNode(item); closeContextMenu()"
                      >
                        Mapa
                      </button>
                    } @else {
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="emitNodeFromExistingAnnotation(item); closeContextMenu()"
                      >
                        + Nodo
                      </button>
                    }
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      (click)="requestDeleteAnnotation(item); closeContextMenu()"
                    >
                      Eliminar
                    </button>
                  </div>
                </div>
              }
            </div>
            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="requestDeleteMultipleAnnotations(menu.annotations); closeContextMenu()"
            >
              Eliminar todas en esta zona ({{ menu.annotations.length }})
            </button>
          }
        </div>
      }

      <!-- Annotations & Highlights Tray Below PDF -->
      @if (pdfLoaded()) {
        <section class="pdf-annotations-tray no-print">
          <div class="tray-header">
            <div class="tray-title-group">
              <h4>Anotaciones y resaltados</h4>
              <span class="badge">{{ filteredTrayAnnotations().length }}</span>
              @if (pdfSettings.settings().storagePolicy === 'pdf_priority') {
                <span class="badge" title="Guardando anotaciones únicamente dentro del archivo PDF">
                  Solo en el PDF
                </span>
              }
              @if (unimportedExternalOnVisiblePages().length > 0) {
                <span class="badge badge-primary">
                  +{{ unimportedExternalOnVisiblePages().length }} de otros lectores
                </span>
              }
            </div>

            <div class="tray-header-controls">
              <div class="control-group" role="group" aria-label="Formato de vista de anotaciones">
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="trayViewMode() === 'summary'"
                  (click)="setTrayViewMode('summary')"
                  title="Ver como resumen continuo siguiendo el orden y párrafos del PDF"
                >
                  Resumen
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="trayViewMode() === 'cards'"
                  (click)="setTrayViewMode('cards')"
                  title="Ver como tarjetas movibles y redimensionables"
                >
                  Tarjetas
                </button>
              </div>

              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="!showTrayMetadata()"
                (click)="toggleTrayMetadata()"
                title="Mostrar u ocultar el tipo de marca y la página de origen para leer solo el texto"
              >
                {{ showTrayMetadata() ? 'Ocultar tipo y origen' : 'Mostrar tipo y origen' }}
              </button>

              @if (trayViewMode() === 'summary') {
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="summaryFreeLayout()"
                  (click)="toggleSummaryFreeLayout()"
                  title="Activa la ubicación libre para arrastrar cualquier texto del resumen a cualquier lado y cambiar su tamaño"
                >
                  {{ summaryFreeLayout() ? '✋ Ubicación libre activa' : '✋ Mover libremente' }}
                </button>

                @if (summaryFreeLayout()) {
                  <button
                    type="button"
                    class="btn btn-sm"
                    (click)="resetSummaryFreePositions()"
                    title="Reacomodar todos los textos del resumen en el orden del PDF"
                  >
                    Restablecer ubicación
                  </button>
                }

                <div class="control-group" role="group" aria-label="Tamaño de texto del resumen">
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="summaryFontSize() === 'sm'"
                    (click)="setSummaryFontSize('sm')"
                    title="Texto pequeño"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="summaryFontSize() === 'md'"
                    (click)="setSummaryFontSize('md')"
                    title="Texto normal"
                  >
                    A
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="summaryFontSize() === 'lg'"
                    (click)="setSummaryFontSize('lg')"
                    title="Texto grande"
                  >
                    A+
                  </button>
                </div>
              }

              <div class="control-group" role="group" aria-label="Orden de anotaciones">
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="traySortMode() === 'pdf'"
                  (click)="setTraySortMode('pdf')"
                  title="Ordenar exactamente como aparecen en el PDF"
                >
                  Orden del PDF
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="traySortMode() === 'alpha_asc' || traySortMode() === 'alpha_desc'"
                  (click)="toggleAlphabeticalSort()"
                  [title]="
                    traySortMode() === 'alpha_asc'
                      ? 'Orden alfabético A–Z (pulsa de nuevo para ordenar Z–A)'
                      : traySortMode() === 'alpha_desc'
                        ? 'Orden alfabético Z–A (pulsa de nuevo para ordenar A–Z)'
                        : 'Ordenar alfabéticamente de la A a la Z'
                  "
                >
                  {{
                    traySortMode() === 'alpha_desc'
                      ? 'Z–A ↓'
                      : traySortMode() === 'alpha_asc'
                        ? 'A–Z ↑'
                        : 'A–Z'
                  }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="traySortMode() === 'custom'"
                  (click)="setTraySortMode('custom')"
                  title="Orden propio: arrastra cualquier anotación para moverla a la posición que quieras; se conserva al alternar entre órdenes"
                >
                  Mi orden
                </button>
              </div>

              <div class="control-group" role="group" aria-label="Alcance de anotaciones">
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="trayScope() === 'visible'"
                  (click)="setTrayScope('visible')"
                >
                  {{ visiblePageRangeLabel() }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="trayScope() === 'all'"
                  (click)="setTrayScope('all')"
                >
                  Todo el PDF ({{ annotations().length }})
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="trayScope() === 'range'"
                  (click)="setTrayScope('range')"
                >
                  Sector
                </button>
              </div>

              @if (trayScope() === 'range') {
                <div class="tray-range-inputs">
                  <span>Págs.</span>
                  <input
                    type="number"
                    class="input range-num-input"
                    min="1"
                    [max]="totalPages()"
                    [ngModel]="rangeStartPage()"
                    (ngModelChange)="setRangeStartPage(+$event || 1)"
                  />
                  <span>a</span>
                  <input
                    type="number"
                    class="input range-num-input"
                    min="1"
                    [max]="totalPages()"
                    [ngModel]="rangeEndPage()"
                    (ngModelChange)="setRangeEndPage(+$event || totalPages())"
                  />
                </div>
              }

              @if (hasCustomAnnotationDimensions()) {
                <button
                  type="button"
                  class="btn btn-sm btn-emerald"
                  (click)="fitAllAnnotationsSize()"
                  title="Ajusta automáticamente el alto y tamaño para mostrar todo el contenido completo"
                >
                  ⇕ Ver todo completo
                </button>
              }

              <app-undo-split-button
                [items]="undoDisplayItems()"
                [busy]="undoBusy() || interopBusy()"
                tooltip="Deshacer el último cambio en el PDF o anotaciones (Ctrl+Z)"
                (undoOne)="undoLastPdfAction()"
                (undoItem)="undoPdfActionAt($event)"
                (undoAll)="undoAllPdfActions()"
              />

              <button
                type="button"
                class="btn btn-sm"
                (click)="toggleAnnotationsTray()"
              >
                {{ showAnnotationsTray() ? 'Ocultar lista' : 'Mostrar lista' }}
              </button>
            </div>
          </div>

          @if (scanProgress(); as prog) {
            <div class="tray-scan-bar no-print">
              <div class="tray-scan-top">
                <span>
                  {{ prog.label }}
                  <strong>{{ prog.current }} / {{ prog.total }}</strong>
                  ({{ Math.round((prog.current / Math.max(1, prog.total)) * 100) }}%)
                  @if (prog.found > 0) {
                    · {{ prog.found }} nueva(s) encontrada(s)
                  }
                </span>
                <button type="button" class="btn btn-sm" (click)="cancelDocumentScan()">
                  Detener
                </button>
              </div>
              <div class="tray-scan-track">
                <div
                  class="tray-scan-fill"
                  [style.width.%]="Math.min(100, (prog.current / Math.max(1, prog.total)) * 100)"
                ></div>
              </div>
            </div>
          }

          @if (showAnnotationsTray()) {
            <div class="subgroups-index-bar">
              <div class="group-by-row">
                <span class="subgroups-index-label">Agrupar por:</span>
                <div class="control-group" role="group" aria-label="Modo de agrupación rápida">
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="trayGroupBy() === 'custom'"
                    (click)="setTrayGroupBy('custom')"
                  >
                    Subgrupos
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="trayGroupBy() === 'type_color'"
                    (click)="setTrayGroupBy('type_color')"
                    title="Agrupa automáticamente según los tipos y colores que existen en este momento"
                  >
                    Tipo y color
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="trayGroupBy() === 'color'"
                    (click)="setTrayGroupBy('color')"
                  >
                    Color
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="trayGroupBy() === 'type'"
                    (click)="setTrayGroupBy('type')"
                  >
                    Tipo
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="trayGroupBy() === 'page'"
                    (click)="setTrayGroupBy('page')"
                  >
                    Página
                  </button>
                </div>

                @if ((trayGroupBy() === 'custom' || trayGroupBy() === 'type_color') && dynamicTypeColorGroups().length > 0) {
                  <button
                    type="button"
                    class="btn btn-sm"
                    (click)="createAutoSubgroupsByTypeAndColor()"
                    title="Crear automáticamente subgrupos según los tipos y colores que existen en este momento (resaltado amarillo, resaltado verde, subrayado azul, etc.)"
                  >
                    ⚡ Crear subgrupos por tipo y color
                  </button>
                }

                @if (trayGroupBy() !== 'custom' && activeGroupFilter() !== '__all__' && filteredTrayAnnotations().length > 0) {
                  <button
                    type="button"
                    class="btn btn-sm btn-emerald"
                    (click)="saveFilteredAsCustomSubgroup()"
                    title="Guardar todas las anotaciones filtradas en un subgrupo con tu propio título"
                  >
                    + Guardar vista como subgrupo ({{ filteredTrayAnnotations().length }})
                  </button>
                }
              </div>

              <div class="subgroups-chips">
                @for (entry of groupIndexEntries(); track entry.key) {
                  <div class="subgroup-chip-wrap">
                    <button
                      type="button"
                      class="subgroup-chip"
                      [class.is-active]="activeGroupFilter() === entry.key"
                      (click)="setActiveGroupFilter(entry.key)"
                    >
                      @if (entry.dotColor) {
                        <span class="ann-dot" [style.backgroundColor]="entry.dotColor"></span>
                      }
                      <span>{{ entry.label }}</span>
                      <span class="subgroup-count">{{ entry.count }}</span>
                    </button>
                    @if (entry.isCustom) {
                      <button
                        type="button"
                        class="subgroup-chip-action"
                        title="Renombrar subgrupo"
                        (click)="renameCustomGroup(entry.label)"
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        class="subgroup-chip-action"
                        title="Quitar subgrupo (sin borrar anotaciones)"
                        (click)="removeCustomGroup(entry.label)"
                      >
                        ×
                      </button>
                    }
                  </div>
                }

                @if (trayGroupBy() === 'custom') {
                  @if (showNewGroupForm()) {
                    <form class="new-group-inline" (ngSubmit)="createCustomGroup()">
                      <input
                        type="text"
                        class="input new-group-input"
                        name="newGroupTitle"
                        placeholder="Nombre del subgrupo…"
                        [ngModel]="newGroupTitleInput()"
                        (ngModelChange)="newGroupTitleInput.set($event)"
                        required
                      />
                      <button type="submit" class="btn btn-sm btn-emerald">Crear</button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="showNewGroupForm.set(false); newGroupTitleInput.set('')"
                      >
                        ✕
                      </button>
                    </form>
                  } @else {
                    <button
                      type="button"
                      class="btn btn-sm btn-emerald"
                      (click)="showNewGroupForm.set(true)"
                    >
                      + Nuevo subgrupo
                    </button>
                  }
                }
              </div>
            </div>

            <p class="tray-gesture-tip">
              @if (trayViewMode() === 'summary') {
                Un clic selecciona · <strong>Arrastra</strong> para cambiar el orden (<em>Mi orden</em>) ·
                <strong>Shift / Ctrl + clic</strong> selección múltiple · <strong>Doble clic</strong> va
                al origen en el PDF · <strong>Clic derecho</strong> abre opciones.
              } @else {
                Un clic selecciona · <strong>Arrastra</strong> para cambiar el orden (<em>Mi orden</em>) ·
                <strong>Shift / Ctrl + clic</strong> selección múltiple · <strong>Doble clic</strong> va
                al origen en el PDF · <strong>Clic derecho</strong> (o ⋮) abre opciones.
              }
            </p>

            <!-- Dedicated Fixed Contextual Bar for Anotaciones y resaltados (zero layout shift!) -->
            <div class="tray-fixed-ribbon-wrap no-print">
              <app-selection-ribbon
                [state]="trayContextRibbon()"
                emptyText="Un clic selecciona una anotación · Shift / Ctrl o arrastra para seleccionar varias · Doble clic va al PDF"
              />
            </div>

            <div
              #trayScrollBody
              class="tray-scroll-body"
              [class.has-custom-height]="trayBodyHeightPx() !== null"
              [class.is-marquee-selecting]="!!trayMarqueeRect()"
              [style.height.px]="trayBodyHeightPx()"
              (mousedown)="onTrayMarqueeMouseDown($event)"
            >
            @if (
              filteredTrayAnnotations().length === 0 &&
              (trayScope() !== 'visible' || unimportedExternalOnVisiblePages().length === 0)
            ) {
              <p class="empty-hint">
                No hay anotaciones en esta vista. Selecciona texto en el documento o usa
                <strong>Nota</strong>, <strong>Texto libre</strong> o <strong>Dibujar</strong>.
              </p>
            } @else if (trayViewMode() === 'summary') {
              @if (summaryFreeLayout()) {
                <!-- Freeform Summary Canvas: drag any text (or multi-selection!) to ANY (x, y) & resize freely -->
                <div
                  #summaryFreeBoard
                  class="summary-free-board"
                  [class.font-sm]="summaryFontSize() === 'sm'"
                  [class.font-lg]="summaryFontSize() === 'lg'"
                  [style.minHeight.px]="summaryFreeBoardHeight()"
                  (click)="clearTraySelection()"
                >
                  @for (ann of filteredTrayAnnotations(); track ann.id) {
                    @let sPos = getSummaryItemPos(ann, $index);
                    <div
                      class="summary-free-item"
                      [attr.data-summary-id]="ann.id"
                      [class.is-highlight]="ann.annotationType === 'highlight'"
                      [class.is-underline]="ann.annotationType === 'underline'"
                      [class.is-note-span]="ann.annotationType === 'note'"
                      [class.is-selected]="selectedTrayIds().has(ann.id) || selectedAnnotationId() === ann.id"
                      [class.is-related]="isAnnotationRelated(ann.id)"
                      [class.is-dragging]="draggingSummaryId() === ann.id"
                      [class.is-editing]="editingAnnotationId() === ann.id"
                      [class.is-custom-size]="!!sPos.resized"
                      [style.left.px]="sPos.x"
                      [style.top.px]="sPos.y"
                      [style.width.px]="sPos.resized ? (sPos.w ?? null) : null"
                      [style.height.px]="sPos.resized ? (sPos.h ?? null) : null"
                      [style.--ann-color]="ann.colorHex"
                      [style.--underline-color]="resolveUnderlineColor(ann.colorHex)"
                      (mousedown)="editingAnnotationId() !== ann.id ? startDraggingSummaryItem($event, ann) : $event.stopPropagation()"
                      (click)="onSummaryFreeItemClick($event, ann)"
                      (dblclick)="onTrayItemDblClick($event, ann)"
                      (contextmenu)="onTrayItemContextMenu($event, ann)"
                    >
                      @if (editingAnnotationId() === ann.id) {
                        <div class="summary-inline-edit" (click)="$event.stopPropagation()" (mousedown)="$event.stopPropagation()">
                          <app-rich-note-editor
                            [value]="editingNoteText()"
                            [fontSize]="editingNoteFormat().fontSize || 'md'"
                            placeholder="Editar texto…"
                            (valueChange)="editingNoteText.set($event)"
                            (fontSizeChange)="setEditingFontSize($event)"
                            (commit)="saveEditedAnnotation(ann)"
                            (cancel)="cancelEditAnnotation()"
                          />
                          <div class="ann-item-actions">
                            <button
                              type="button"
                              class="btn btn-sm btn-primary"
                              (click)="saveEditedAnnotation(ann)"
                            >
                              Guardar
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              (click)="cancelEditAnnotation()"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      } @else {
                        <span class="summary-free-grip no-print" title="Arrastra para mover a cualquier lado">⋮⋮</span>
                        @if (showTrayMetadata()) {
                          <span class="summary-inline-meta">
                            <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
                            <span>{{ formatAnnotationKind(ann) }}</span>
                            @if (ann.pageNumber) {
                              <span>· p. {{ ann.pageNumber }}</span>
                            }
                          </span>
                        }
                        @if (ann.noteText) {
                          <span class="summary-text-body" [innerHTML]="formatNoteHtml(ann.noteText)"></span>
                        } @else if (ann.selectedText) {
                          <span class="summary-text-body">{{ ann.selectedText }}</span>
                        } @else {
                          <span class="summary-text-body is-muted">(Selección visual en pág. {{ ann.pageNumber }})</span>
                        }
                        <div
                          class="summary-free-resize-handle no-print"
                          title="Arrastra para cambiar el tamaño de este bloque"
                          (mousedown)="startResizingSummaryItem($event, ann)"
                          (click)="$event.stopPropagation()"
                        ></div>
                      }
                    </div>
                  }
                </div>
              } @else {
              <!-- Continuous Summary Reading View mirroring PDF reading order & paragraph breaks -->
              <div
                #summaryFlowSheet
                class="summary-flow-sheet"
                [class.font-sm]="summaryFontSize() === 'sm'"
                [class.font-lg]="summaryFontSize() === 'lg'"
                (click)="clearTraySelection()"
                (dragover)="onTrayContainerDragOver($event, '[data-flow-id]', 'flowId')"
                (drop)="onTrayContainerDrop($event, '[data-flow-id]', 'flowId')"
              >
                @for (para of summaryParagraphs(); track para.id) {
                  <div class="summary-paragraph">
                    @for (ann of para.items; track ann.id) {
                      @if (editingAnnotationId() === ann.id) {
                        <div class="summary-inline-edit" (click)="$event.stopPropagation()">
                          <app-rich-note-editor
                            [value]="editingNoteText()"
                            [fontSize]="editingNoteFormat().fontSize || 'md'"
                            placeholder="Editar texto…"
                            (valueChange)="editingNoteText.set($event)"
                            (fontSizeChange)="setEditingFontSize($event)"
                            (commit)="saveEditedAnnotation(ann)"
                            (cancel)="cancelEditAnnotation()"
                          />
                          <div class="ann-item-actions">
                            <button
                              type="button"
                              class="btn btn-sm btn-primary"
                              (click)="saveEditedAnnotation(ann)"
                            >
                              Guardar
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              (click)="cancelEditAnnotation()"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      } @else {
                        <span
                          class="summary-span"
                          [attr.data-flow-id]="ann.id"
                          [class.is-highlight]="ann.annotationType === 'highlight'"
                          [class.is-underline]="ann.annotationType === 'underline'"
                          [class.is-note-span]="ann.annotationType === 'note'"
                          [class.is-selected]="selectedTrayIds().has(ann.id) || selectedAnnotationId() === ann.id"
                          [class.is-related]="isAnnotationRelated(ann.id)"
                          [class.is-dragging-card]="draggingTrayAnnId() === ann.id"
                          [class.is-drag-before]="dragOverAnnId() === ann.id && dragOverAnnSide() === 'before'"
                          [class.is-drag-after]="dragOverAnnId() === ann.id && dragOverAnnSide() === 'after'"
                          [style.--ann-color]="ann.colorHex"
                          [style.--underline-color]="resolveUnderlineColor(ann.colorHex)"
                          draggable="true"
                          (dragstart)="onTrayDragStart($event, ann.id)"
                          (dragover)="onTrayDragOver($event, ann.id)"
                          (dragleave)="onTrayDragLeave($event, ann.id)"
                          (drop)="onTrayDrop($event, ann.id)"
                          (dragend)="onTrayDragEnd()"
                          (click)="onTrayItemClick($event, ann)"
                          (dblclick)="onTrayItemDblClick($event, ann)"
                          (contextmenu)="onTrayItemContextMenu($event, ann)"
                        >
                          @if (showTrayMetadata()) {
                            <span class="summary-inline-meta">
                              <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
                              <span>{{ formatAnnotationKind(ann) }}</span>
                              @if (ann.pageNumber) {
                                <span>· p. {{ ann.pageNumber }}</span>
                              }
                            </span>
                          }
                          @if (ann.noteText) {
                            <span class="summary-text-body" [innerHTML]="formatNoteHtml(ann.noteText)"></span>
                          } @else if (ann.selectedText) {
                            <span class="summary-text-body">{{ ann.selectedText }}</span>
                          } @else {
                            <span class="summary-text-body is-muted">(Selección visual en pág. {{ ann.pageNumber }})</span>
                          }
                        </span>
                      }
                    }
                  </div>
                }
              </div>
              }
            } @else {
              <div
                class="annotation-grid"
                (click)="clearTraySelection()"
                (dragover)="onTrayContainerDragOver($event, '[data-tray-ann-id]', 'trayAnnId')"
                (drop)="onTrayContainerDrop($event, '[data-tray-ann-id]', 'trayAnnId')"
              >
                @if (trayScope() === 'visible' && activeGroupFilter() === '__all__') {
                  @for (ext of unimportedExternalOnVisiblePages(); track ext.externalId) {
                    <article class="annotation-item is-external-card">
                      <div class="annotation-meta">
                        <span class="ann-dot" [style.backgroundColor]="ext.colorHex"></span>
                        <span class="ann-type">De otro lector de PDF</span>
                        <span class="ann-page">p. {{ ext.pageNumber }}</span>
                      </div>

                      @if (ext.noteText || ext.selectedText) {
                        <p class="ann-note-text">{{ ext.noteText || ext.selectedText }}</p>
                      } @else {
                        <p class="ann-external-hint">
                          Resaltado o anotación detectada en el archivo PDF original.
                        </p>
                      }

                      <div class="ann-item-actions">
                        <button
                          type="button"
                          class="btn btn-sm btn-primary"
                          [disabled]="interopBusy()"
                          (click)="importSingleExternalAnnotation(ext, false)"
                        >
                          Integrar a Nodaria
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm btn-emerald"
                          [disabled]="interopBusy()"
                          (click)="importSingleExternalAnnotation(ext, true)"
                        >
                          Integrar y + Nodo
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm btn-danger"
                          [disabled]="interopBusy()"
                          (click)="dismissExternalAnnotation(ext)"
                        >
                          Eliminar
                        </button>
                      </div>
                    </article>
                  }
                }

                @for (ann of visibleTrayAnnotations(); track ann.id) {
                  @let cSize = getCardSize(ann.id);
                  <article
                    class="annotation-item is-resizable-card"
                    [attr.data-tray-ann-id]="ann.id"
                    [class.is-selected]="selectedTrayIds().has(ann.id) || selectedAnnotationId() === ann.id"
                    [class.is-related]="isAnnotationRelated(ann.id)"
                    [class.is-dragging-card]="draggingTrayAnnId() === ann.id"
                    [class.is-drag-before]="dragOverAnnId() === ann.id && dragOverAnnSide() === 'before'"
                    [class.is-drag-after]="dragOverAnnId() === ann.id && dragOverAnnSide() === 'after'"
                    [style.width.px]="cSize?.w ?? null"
                    [style.height.px]="cSize?.h ?? null"
                    draggable="true"
                    (dragstart)="onTrayDragStart($event, ann.id)"
                    (dragover)="onTrayDragOver($event, ann.id)"
                    (dragleave)="onTrayDragLeave($event, ann.id)"
                    (drop)="onTrayDrop($event, ann.id)"
                    (dragend)="onTrayDragEnd()"
                    (mouseup)="captureCardResize($event, ann.id)"
                    (click)="onTrayItemClick($event, ann)"
                    (dblclick)="onTrayItemDblClick($event, ann)"
                    (contextmenu)="onTrayItemContextMenu($event, ann)"
                  >
                    @if (showTrayMetadata()) {
                      <div class="annotation-meta">
                        <span class="card-drag-grip" title="Arrastra para mover esta tarjeta">⋮⋮</span>
                        <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
                        <span class="ann-type">{{ formatAnnotationKind(ann) }}</span>
                        @if (ann.groupTitle) {
                          <span class="badge badge-subgroup" [title]="'Subgrupo: ' + ann.groupTitle">
                            📁 {{ ann.groupTitle }}
                          </span>
                        }
                        @if (hasLinkedNode(ann.id)) {
                          <span class="badge badge-emerald" title="Vinculada al mapa de conceptos">
                            Concepto
                          </span>
                        }
                        @for (vLink of getVideoCrossLinks(ann.id); track vLink.nodeId) {
                          <button
                            type="button"
                            class="badge badge-primary cross-jump-chip"
                            (click)="jumpToVideoCrossLink(vLink, $event)"
                            [title]="'Ir al video en ' + formatVideoSec(vLink.timestampSec ?? 0) + (vLink.relationLabel ? ' (' + vLink.relationLabel + ')' : '')"
                          >
                            🎬 {{ formatVideoSec(vLink.timestampSec ?? 0) }}
                          </button>
                        }
                        <span class="ann-page">p. {{ ann.pageNumber }}</span>
                        <button
                          type="button"
                          class="ann-more-btn"
                          title="Opciones (o clic derecho)"
                          (click)="onTrayItemContextMenu($event, ann)"
                        >
                          ⋮
                        </button>
                      </div>
                    }

                    @if (ann.noteFormatJson?.kind === 'drawing' && ann.noteFormatJson?.drawing; as drawPreview) {
                      <div class="ann-drawing-preview-row">
                        @if (drawPreview.vectorOps && drawPreview.vectorOps.length > 0) {
                          <svg
                            class="ann-drawing-thumb"
                            [attr.viewBox]="buildDrawingThumbViewBox(ann)"
                            preserveAspectRatio="xMidYMid meet"
                            aria-hidden="true"
                          >
                            <g [attr.transform]="getDrawingSvgTransform(drawPreview, ann.rectsJson?.[0])">
                              @for (op of drawPreview.vectorOps; track $index) {
                                <path
                                  [attr.d]="op.d"
                                  [attr.fill]="op.fill ? (drawPreview.colorOverridden ? ann.colorHex : op.fill) : 'none'"
                                  [attr.fill-rule]="op.fillRule || null"
                                  [attr.stroke]="op.stroke ? (drawPreview.colorOverridden ? ann.colorHex : op.stroke) : 'none'"
                                  [attr.stroke-width]="op.stroke ? 2 : null"
                                  vector-effect="non-scaling-stroke"
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                />
                              }
                            </g>
                          </svg>
                        } @else if (drawPreview.rasterDataUrl) {
                          <img
                            class="ann-drawing-thumb"
                            [src]="drawPreview.rasterDataUrl"
                            alt=""
                            style="object-fit: contain;"
                          />
                        } @else {
                          <svg class="ann-drawing-thumb" viewBox="0 0 68 34" aria-hidden="true">
                            @if (drawPreview.shapeType === 'ink') {
                              <path
                                [attr.d]="buildDrawingThumbPath(ann)"
                                fill="none"
                                [attr.stroke]="ann.colorHex"
                                stroke-width="2.4"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              />
                            } @else if (drawPreview.shapeType === 'circle') {
                              <ellipse
                                cx="34"
                                cy="17"
                                rx="26"
                                ry="12"
                                [attr.fill]="drawPreview.fillColorHex || 'none'"
                                [attr.fill-opacity]="drawPreview.fillColorHex ? 0.25 : null"
                                [attr.stroke]="ann.colorHex"
                                stroke-width="2.4"
                              />
                            } @else if (drawPreview.shapeType === 'square') {
                              <rect
                                x="8"
                                y="5"
                                width="52"
                                height="24"
                                rx="2"
                                [attr.fill]="drawPreview.fillColorHex || 'none'"
                                [attr.fill-opacity]="drawPreview.fillColorHex ? 0.25 : null"
                                [attr.stroke]="ann.colorHex"
                                stroke-width="2.4"
                              />
                            } @else if (drawPreview.shapeType === 'polygon') {
                              <polygon
                                [attr.points]="buildDrawingThumbPoints(ann)"
                                [attr.fill]="drawPreview.fillColorHex || 'none'"
                                [attr.fill-opacity]="drawPreview.fillColorHex ? 0.25 : null"
                                [attr.stroke]="ann.colorHex"
                                stroke-width="2.4"
                                stroke-linejoin="round"
                              />
                            } @else {
                              <polyline
                                [attr.points]="buildDrawingThumbPoints(ann)"
                                fill="none"
                                [attr.stroke]="ann.colorHex"
                                stroke-width="2.4"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              />
                            }
                          </svg>
                        }
                        @if (!ann.selectedText && !ann.noteText) {
                          <span class="ann-drawing-caption">
                            {{ formatAnnotationKind(ann) }} · pág. {{ ann.pageNumber }}
                          </span>
                        }
                      </div>
                    }

                    @if (ann.selectedText) {
                      <blockquote class="ann-quote" [class.clean-quote]="!showTrayMetadata()">
                        {{ ann.selectedText }}
                      </blockquote>
                    }

                    @if (editingAnnotationId() === ann.id) {
                      <div class="ann-edit-box" (click)="$event.stopPropagation()">
                        <app-rich-note-editor
                          [value]="editingNoteText()"
                          [fontSize]="editingNoteFormat().fontSize || 'md'"
                          placeholder="Editar texto de nota…"
                          (valueChange)="editingNoteText.set($event)"
                          (fontSizeChange)="setEditingFontSize($event)"
                          (commit)="saveEditedAnnotation(ann)"
                          (cancel)="cancelEditAnnotation()"
                        />

                        <select
                          class="select"
                          [ngModel]="editingGroupTitle()"
                          (ngModelChange)="editingGroupTitle.set($event)"
                        >
                          <option value="">Sin subgrupo</option>
                          @for (g of customGroups(); track g) {
                            <option [value]="g">{{ g }}</option>
                          }
                        </select>

                        <div class="ann-item-actions">
                          <button
                            type="button"
                            class="btn btn-sm btn-primary"
                            (click)="saveEditedAnnotation(ann)"
                          >
                            Guardar
                          </button>
                          <button
                            type="button"
                            class="btn btn-sm"
                            (click)="cancelEditAnnotation()"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    } @else if (ann.noteText) {
                      <div
                        class="ann-note-text"
                        [innerHTML]="formatNoteHtml(ann.noteText)"
                      ></div>
                    }
                  </article>
                }
              </div>

              @if (remainingTrayCount() > 0) {
                <div class="tray-load-more no-print">
                  <button type="button" class="btn btn-sm btn-primary" (click)="loadMoreTrayItems()">
                    Cargar más anotaciones (quedan {{ remainingTrayCount() }})
                  </button>
                  <button type="button" class="btn btn-sm" (click)="showAllTrayItems()">
                    Mostrar todas ({{ filteredTrayAnnotations().length }})
                  </button>
                </div>
              }
            }
            </div>
            <div
              class="tray-resize-bar no-print"
              title="Arrastra hacia arriba o abajo para cambiar el alto de las anotaciones (doble clic para ver todo completo)"
              (mousedown)="startResizingTrayHeight($event)"
              (dblclick)="fitAllAnnotationsSize()"
            >
              <span class="tray-resize-pill" aria-hidden="true"></span>
            </div>
          }
        </section>
      }

      @if (trayMarqueeRect(); as mr) {
        <div
          class="marquee-selection-box no-print"
          [style.left.px]="mr.left"
          [style.top.px]="mr.top"
          [style.width.px]="mr.width"
          [style.height.px]="mr.height"
        ></div>
      }
    </section>
  `,
  styleUrl: './pdf-viewer.component.css',
})
export class PdfViewerComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly pdfStorage = inject(PdfStorageService);
  private readonly annotationApi = inject(AnnotationApiService);
  private readonly graphApi = inject(GraphApiService);
  private readonly lessonApi = inject(LessonApiService);
  private readonly mascot = inject(MascotService);
  private readonly dialog = inject(NodariaDialogService);
  private readonly toast = inject(NodariaToastService);
  private readonly interop = inject(PdfAnnotationInteropService);
  private readonly pdfRepair = inject(PdfRepairService);
  private readonly pdfViewPrefs = inject(PdfViewPrefsService);
  readonly pdfSettings = inject(PdfSettingsService);
  readonly studyLink = inject(StudyLinkService);
  readonly driveSync = inject(GoogleDriveSyncService);
  private readonly storageRepo = inject(HybridStorageRepository);
  private readonly syncSettings = inject(SyncSettingsService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly ngZone = inject(NgZone);

  @Input({ required: true }) block!: LessonBlock;
  @Input({ required: true }) lessonId!: string;
  @Input() targetPage: number | null = null;
  @Input() jumpToken = 0;

  @Output() annotationsChanged = new EventEmitter<TextAnnotation[]>();
  @Output() blockUpdated = new EventEmitter<LessonBlock>();
  @Output() createNodeRequested = new EventEmitter<NodeFromPdfRequest>();

  @ViewChild('canvasScroll') canvasScrollRef?: ElementRef<HTMLDivElement>;
  @ViewChild('pagesHost') pagesHostRef?: ElementRef<HTMLDivElement>;
  @ViewChild('fallbackFileInput') fallbackFileInputRef?: ElementRef<HTMLInputElement>;
  @ViewChild('summaryFlowSheet') summaryFlowSheetRef?: ElementRef<HTMLDivElement>;
  @ViewChild('summaryFreeBoard') summaryFreeBoardRef?: ElementRef<HTMLDivElement>;
  @ViewChild('trayScrollBody') trayScrollBodyRef?: ElementRef<HTMLDivElement>;
  @ViewChild('bookmarksList') bookmarksListRef?: ElementRef<HTMLDivElement>;
  @ViewChild('pdfSearchInput') pdfSearchInputRef?: ElementRef<HTMLInputElement>;

  readonly palette = [
    '#FEF08A',
    '#BFDBFE',
    '#BBF7D0',
    '#FBCFE8',
    '#FED7AA',
    '#DDD6FE',
    '#FECACA',
  ];
  readonly drawingPalette = [
    '#16A34A',
    '#2563EB',
    '#06B6D4',
    '#DC2626',
    '#EA580C',
    '#7C3AED',
    '#CA8A04',
    '#1F2937',
  ];
  readonly notePalette = ['#FEF08A', '#BFDBFE', '#BBF7D0', '#FBCFE8', '#FFFCF5'];

  // Drawing & Geometric Shapes Studio state
  readonly drawShape = signal<DrawToolShape>('ink');
  readonly drawColor = signal<string>('#16A34A');
  readonly drawStrokeNorm = signal<number>(0.0042);
  readonly drawDashed = signal<boolean>(false);
  readonly drawFilled = signal<boolean>(false);
  readonly drawOpacity = signal<number>(1);
  readonly drawEraserRadiusNorm = signal<number>(0.018);
  readonly eraserCursor = signal<{
    pageNumber: number;
    nx: number;
    ny: number;
    active: boolean;
  } | null>(null);
  readonly eraserPendingIds = signal<Set<string>>(new Set());
  private eraserLastPoint: { pageNumber: number; nx: number; ny: number } | null = null;
  private eraserPendingExt = new Map<string, ExternalPdfAnnotation>();
  readonly activeDrawPreview = signal<{
    pageNumber: number;
    shape: DrawToolShape;
    points: Array<[number, number]>;
    start: [number, number];
    end: [number, number];
  } | null>(null);

  readonly pdfLoaded = signal(false);
  readonly loadingPdf = signal(false);
  readonly downloadingFromCloud = signal(false);
  readonly interopBusy = signal(false);
  readonly repairBusy = signal(false);
  readonly needsRepairNotice = signal(false);
  readonly canWriteDirect = signal(false);
  readonly needsPermissionHandle = signal<NodariaFileSystemFileHandle | null>(null);
  readonly unsavedPdfChanges = signal(0);
  readonly undoStack = signal<PdfUndoAction[]>([]);
  readonly undoBusy = signal(false);

  readonly undoDisplayItems = computed<UndoHistoryDisplayItem[]>(() =>
    this.undoStack().map((action) => ({
      label: action.label,
      detail: this.formatPdfUndoDetail(action),
    })),
  );

  readonly errorMessage = signal<string | null>(null);
  readonly offerDownloadFallback = signal(false);
  readonly infoMessage = signal<string | null>(null);
  readonly currentPage = signal(1);
  readonly pageInput = signal(1);
  readonly totalPages = signal(1);
  readonly pageLayout = signal<'single' | 'double'>('single');
  readonly fitWidth = signal(true);
  readonly scale = signal(1.0);
  readonly zoomInput = signal(100);
  readonly toolMode = signal<ViewerToolMode>('text');
  readonly spacePanning = signal(false);
  readonly isPanDragging = signal(false);
  readonly showAnnotationsTray = signal(true);
  readonly trayBodyHeightPx = signal<number | null>(null);
  readonly showPdfMoreMenu = signal(false);
  readonly pdfMoreMenuPos = signal<{ x: number; y: number } | null>(null);
  readonly floatingViewportTick = signal(0);
  readonly wheelPageTurnEnabled = signal<boolean>(this.readWheelPageTurnPref());
  private lastWheelTurnAt = 0;
  private pdfTouchStart: { x: number; y: number; time: number } | null = null;

  // Full-Document PDF Text Search (Ctrl+F)
  readonly showSearchBar = signal(false);
  readonly searchQuery = signal('');
  readonly searchCaseSensitive = signal(false);
  readonly searchMatches = signal<PdfSearchMatch[]>([]);
  readonly activeSearchMatchIndex = signal(0);
  readonly searchScanning = signal(false);
  readonly searchScanPage = signal(0);
  readonly activeSearchMatch = computed<PdfSearchMatch | null>(() => {
    const list = this.searchMatches();
    const idx = this.activeSearchMatchIndex();
    return list.length > 0 && idx >= 0 && idx < list.length ? list[idx] : null;
  });
  private pageSearchTextCache = new Map<number, PdfSearchTextItem[]>();
  private searchRunId = 0;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingScrollToSearchMatchId: string | null = null;
  private safeHtmlCache = new Map<string, SafeHtml>();

  // Interactive Dockable Bookmarks (ISO 32000 /Outlines)
  readonly bookmarks = signal<PdfBookmarkItem[]>([]);
  readonly showBookmarksPanel = signal(false);
  readonly bookmarksDock = signal<BookmarksDockPosition>('left');
  readonly bookmarksPanelWidth = signal(270);
  readonly bookmarksPanelHeight = signal(220);
  readonly bookmarksFontSizePx = signal(13);
  readonly bookmarkSearchQuery = signal('');
  readonly activeBookmarkId = signal<string | null>(null);
  readonly newlyCreatedBookmarkId = signal<string | null>(null);
  readonly draggingBookmarkId = signal<string | null>(null);
  readonly dragOverBookmarkId = signal<string | null>(null);
  readonly dragOverBookmarkPos = signal<'before' | 'after' | 'inside'>('before');
  readonly bookmarkHighlight = signal<BookmarkHighlightTarget | null>(null);
  readonly bookmarksDirty = signal(false);
  private hasExplicitBookmarksPanelPref = false;
  private pendingScrollToBookmark = false;
  private bookmarkHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  private newlyCreatedBookmarkTimer: ReturnType<typeof setTimeout> | null = null;
  private bookmarksResizeState: {
    dock: BookmarksDockPosition;
    startClientX: number;
    startClientY: number;
    origSize: number;
  } | null = null;

  readonly visiblePageSlots = signal<PageSlot[]>([]);
  readonly annotations = signal<TextAnnotation[]>([]);
  readonly rawExternalVisibleAnnotations = signal<ExternalPdfAnnotation[]>([]);
  readonly deletedExternalUids = signal<string[]>([]);
  readonly ghostOrigin = signal<GhostOriginHighlight | null>(null);

  // Expose Math to template for progress percentage
  readonly Math = Math;

  // Tray scope, quick/custom grouping, progressive scan & summary view
  readonly trayScope = signal<TrayScopeMode>('visible');
  readonly trayGroupBy = signal<TrayGroupByMode>('custom');
  readonly trayViewMode = signal<TrayViewMode>(this.readTrayViewModePref());
  readonly traySortMode = signal<TraySortMode>('pdf');
  readonly showTrayMetadata = signal<boolean>(this.readShowTrayMetadataPref());
  readonly summaryFontSize = signal<'sm' | 'md' | 'lg'>('md');
  readonly summaryFreeLayout = signal(false);
  readonly summaryPositions = signal<Record<string, SummaryItemPos>>({});
  readonly summaryManualByScope = signal<Record<string, Record<string, SummaryItemPos>>>({});
  readonly draggingSummaryId = signal<string | null>(null);
  readonly customTrayOrder = signal<string[]>([]);
  readonly cardSizes = signal<Record<string, { w: number; h: number }>>({});
  readonly trayRenderLimit = signal(60);
  readonly scanProgress = signal<{
    active: boolean;
    current: number;
    total: number;
    found: number;
    label: string;
  } | null>(null);
  readonly draggingTrayAnnId = signal<string | null>(null);
  readonly dragOverAnnId = signal<string | null>(null);
  readonly dragOverAnnSide = signal<'before' | 'after'>('before');
  readonly rangeStartPage = signal(1);
  readonly rangeEndPage = signal(10);
  readonly activeGroupFilter = signal<string>('__all__');
  readonly savedEmptyGroups = signal<string[]>([]);
  readonly showNewGroupForm = signal(false);
  readonly newGroupTitleInput = signal('');

  // Floating menus & note states
  readonly contextMenu = signal<PdfContextMenuState | null>(null);
  readonly overlapPicker = signal<OverlapPickerState | null>(null);
  readonly expandedNoteId = signal<string | null>(null);
  readonly draggingNoteId = signal<string | null>(null);

  readonly activeColor = signal('#FEF08A');
  readonly pendingFreeTextBg = signal<string | null>(null);
  readonly textMarkupAction = signal<'ask' | 'highlight' | 'underline'>('ask');
  readonly textDefaultGroup = signal<string>('');
  readonly pendingSelection = signal<PendingSelection | null>(null);
  readonly pendingKind = signal<'selection' | 'free_note' | 'free_text'>('selection');
  readonly pendingGroupTitle = signal('');
  readonly pendingNoteFontSize = signal<'sm' | 'md' | 'lg'>('md');
  readonly showNoteComposer = signal(false);
  readonly pendingNoteText = signal('');
  readonly savingAnnotation = signal(false);

  readonly selectedAnnotationId = signal<string | null>(null);
  readonly selectedTrayIds = signal<Set<string>>(new Set());
  readonly lastTrayAnchorId = signal<string | null>(null);
  readonly editingAnnotationId = signal<string | null>(null);
  readonly editingNoteText = signal('');
  readonly editingGroupTitle = signal('');
  readonly editingColorHex = signal('#FEF08A');
  readonly editingNoteFormat = signal<NoteFormatConfig>({});

  readonly pdfMarqueeBox = signal<PdfAnnotationRect | null>(null);
  readonly pdfMarqueePage = signal<number | null>(null);
  readonly trayMarqueeRect = signal<{ left: number; top: number; width: number; height: number } | null>(null);

  readonly isPanActive = computed(() => this.toolMode() === 'pan' || this.spacePanning());

  /**
   * Automatically hides & disables the floating side arrows whenever the user is writing,
   * editing a note/free text, placing text on the PDF, selecting, dragging, or opening a menu,
   * so the arrows NEVER obstruct or intercept clicks/typing over the document.
   */
  readonly isPdfFloatingNavHidden = computed(
    () =>
      !this.pdfLoaded() ||
      this.totalPages() <= 1 ||
      this.editingAnnotationId() !== null ||
      this.showNoteComposer() ||
      this.pendingSelection() !== null ||
      this.draggingNoteId() !== null ||
      this.isPanDragging() ||
      this.pdfMarqueeBox() !== null ||
      this.contextMenu() !== null ||
      this.overlapPicker() !== null ||
      this.toolMode() === 'free_note' ||
      this.toolMode() === 'free_text' ||
      this.toolMode() === 'draw',
  );

  /**
   * Dedicated fixed contextual bar for THIS PDF section — shows tools for the active tool mode
   * (Dibujar/Goma, Nota, Texto libre, Seleccionar, Mover) OR the currently selected annotation(s)/drawing(s)
   * with ZERO layout shift.
   */
  readonly pdfContextRibbon = computed<SelectionToolbarState | null>(() => {
    const mode = this.toolMode();
    const loaded = this.pdfLoaded();
    const selId = this.selectedAnnotationId();
    const trayIds = this.selectedTrayIds();
    const anns = this.annotations();
    const groups = this.customGroups();
    const sourceId = `pdf:${this.block?.id ?? 'active'}`;

    // 1. Active Drawing / Eraser Studio mode
    if (loaded && mode === 'draw') {
      const shape = this.drawShape();
      const items: SelectionRibbonItem[] = [
        {
          kind: 'segmented',
          id: 'draw-shape',
          options: [
            {
              label: 'Lápiz',
              title: 'Dibujo a mano alzada',
              active: shape === 'ink',
              onClick: () => this.setDrawShape('ink'),
            },
            {
              label: 'Flecha',
              title: 'Flecha recta (mantén Shift para ángulos rectos)',
              active: shape === 'arrow',
              onClick: () => this.setDrawShape('arrow'),
            },
            {
              label: 'Línea',
              title: 'Línea recta (mantén Shift para horizontal/vertical)',
              active: shape === 'line',
              onClick: () => this.setDrawShape('line'),
            },
            {
              label: 'Óvalo',
              title: 'Óvalo o círculo (mantén Shift para círculo perfecto)',
              active: shape === 'circle',
              onClick: () => this.setDrawShape('circle'),
            },
            {
              label: 'Rectángulo',
              title: 'Rectángulo o cuadrado (mantén Shift para cuadrado perfecto)',
              active: shape === 'square',
              onClick: () => this.setDrawShape('square'),
            },
            {
              label: 'Goma',
              title: 'Goma de borrar: haz clic o arrastra sobre dibujos y figuras para borrarlos',
              active: shape === 'eraser',
              danger: true,
              onClick: () => this.setDrawShape('eraser'),
            },
          ],
        },
        { kind: 'divider', id: 'draw-div-1' },
      ];

      if (shape === 'eraser') {
        const er = this.drawEraserRadiusNorm();
        items.push({
          kind: 'segmented',
          id: 'eraser-size',
          label: 'Tamaño:',
          options: [
            {
              label: 'Chica',
              active: er <= 0.014,
              onClick: () => this.drawEraserRadiusNorm.set(0.011),
            },
            {
              label: 'Media',
              active: er > 0.014 && er <= 0.025,
              onClick: () => this.drawEraserRadiusNorm.set(0.018),
            },
            {
              label: 'Grande',
              active: er > 0.025,
              onClick: () => this.drawEraserRadiusNorm.set(0.032),
            },
          ],
        });
        items.push({
          kind: 'hint',
          id: 'eraser-hint',
          text: 'Haz clic o arrastra sobre dibujos y figuras para borrarlos',
        });
      } else {
        const sw = this.drawStrokeNorm();
        const dashed = this.drawDashed();
        const filled = this.drawFilled();
        const op = this.drawOpacity();
        items.push({
          kind: 'color-dots',
          id: 'draw-palette',
          colors: this.drawingPalette,
          activeColor: this.drawColor(),
          allowCustom: true,
          onSelect: (c) => {
            if (c) this.drawColor.set(c);
          },
        });
        items.push({
          kind: 'segmented',
          id: 'draw-stroke',
          label: 'Grosor:',
          options: [
            { label: 'Fino', active: sw <= 0.003, onClick: () => this.drawStrokeNorm.set(0.0024) },
            {
              label: 'Medio',
              active: sw > 0.003 && sw <= 0.0055,
              onClick: () => this.drawStrokeNorm.set(0.0042),
            },
            {
              label: 'Grueso',
              active: sw > 0.0055 && sw <= 0.009,
              onClick: () => this.drawStrokeNorm.set(0.007),
            },
            { label: 'Extra', active: sw > 0.009, onClick: () => this.drawStrokeNorm.set(0.0115) },
          ],
        });
        items.push({
          kind: 'segmented',
          id: 'draw-style',
          options: [
            { label: 'Llena', active: !dashed, onClick: () => this.drawDashed.set(false) },
            { label: 'Punteada', active: dashed, onClick: () => this.drawDashed.set(true) },
          ],
        });
        if (shape === 'circle' || shape === 'square') {
          items.push({
            kind: 'button',
            id: 'draw-fill-toggle',
            label: filled ? 'Con relleno' : 'Sin relleno',
            active: filled,
            onClick: () => this.drawFilled.set(!filled),
          });
        }
        items.push({
          kind: 'button',
          id: 'draw-opacity',
          label: op < 0.9 ? '50 %' : '100 %',
          active: op < 0.9,
          title: 'Alternar entre trazo opaco (100 %) o semitransparente (50 %)',
          onClick: () => this.drawOpacity.set(op < 0.9 ? 1 : 0.5),
        });
      }

      items.push({ kind: 'divider', id: 'draw-div-end' });
      items.push({
        kind: 'button',
        id: 'draw-done',
        label: 'Listo',
        title: 'Volver a selección de texto',
        onClick: () => this.setToolMode('text'),
      });

      return {
        sourceId,
        badge: shape === 'eraser' ? 'Goma' : 'Dibujar',
        badgeColor: shape === 'eraser' ? '#ef4444' : this.drawColor(),
        hideClear: true,
        items,
      };
    }

    // 2. Active Nota or Texto libre placement modes
    if (loaded && mode === 'free_note') {
      return {
        sourceId,
        badge: 'Nueva nota',
        badgeColor: this.activeColor(),
        hideClear: true,
        items: [
          {
            kind: 'color-dots',
            id: 'new-note-color',
            label: 'Color:',
            colors: this.notePalette,
            activeColor: this.activeColor(),
            onSelect: (c) => {
              if (c) this.activeColor.set(c);
            },
          },
          { kind: 'divider', id: 'new-note-div' },
          {
            kind: 'hint',
            id: 'new-note-hint',
            text: 'Haz clic en cualquier parte de la página para colocar la nota',
          },
          {
            kind: 'button',
            id: 'new-note-done',
            label: 'Listo',
            onClick: () => this.setToolMode('text'),
          },
        ],
      };
    }

    if (loaded && mode === 'free_text') {
      return {
        sourceId,
        badge: 'Texto libre',
        badgeColor: this.pendingFreeTextBg(),
        hideClear: true,
        items: [
          {
            kind: 'color-dots',
            id: 'new-ft-bg',
            label: 'Fondo:',
            colors: [...this.palette, '#FFFCF5'],
            activeColor: this.pendingFreeTextBg(),
            allowTransparent: true,
            onSelect: (c) => this.pendingFreeTextBg.set(c),
          },
          { kind: 'divider', id: 'new-ft-div' },
          {
            kind: 'hint',
            id: 'new-ft-hint',
            text: 'Haz clic en la página para escribir texto directamente',
          },
          {
            kind: 'button',
            id: 'new-ft-done',
            label: 'Listo',
            onClick: () => this.setToolMode('text'),
          },
        ],
      };
    }

    // 3. Active Text tool with live text selection OR text-markup preset tools
    const pendingSel = this.pendingSelection();
    if (loaded && mode === 'text' && pendingSel && this.pendingKind() === 'selection') {
      const items: SelectionRibbonItem[] = [
        {
          kind: 'color-dots',
          id: 'text-sel-color',
          colors: this.palette,
          activeColor: this.activeColor(),
          onSelect: (c) => {
            if (c) this.activeColor.set(c);
          },
        },
        { kind: 'divider', id: 'text-sel-div-1' },
        {
          kind: 'button',
          id: 'text-sel-hl',
          label: 'Resaltar',
          primary: true,
          onClick: () => this.savePendingAnnotation('highlight'),
        },
        {
          kind: 'button',
          id: 'text-sel-ul',
          label: 'Subrayar',
          onClick: () => this.savePendingAnnotation('underline'),
        },
        {
          kind: 'button',
          id: 'text-sel-note',
          label: 'Nota',
          active: this.showNoteComposer(),
          onClick: () => this.showNoteComposer.set(!this.showNoteComposer()),
        },
        {
          kind: 'button',
          id: 'text-sel-node',
          label: '+ Concepto',
          onClick: () => this.saveAndCreateNode(),
        },
        {
          kind: 'button',
          id: 'text-sel-rel',
          label: 'Relacionar',
          onClick: () => this.saveAndRelateToVideo(),
        },
        {
          kind: 'button',
          id: 'text-sel-bm',
          label: 'Marcador',
          onClick: () => this.createBookmarkFromPendingSelection(),
        },
        {
          kind: 'select',
          id: 'text-sel-grp',
          label: 'Subgrupo:',
          value: this.pendingGroupTitle(),
          options: [
            { value: '', label: 'Sin subgrupo' },
            ...groups.map((g) => ({ value: g, label: g })),
          ],
          onChange: (val) => this.pendingGroupTitle.set(val),
        },
      ];
      return {
        sourceId,
        badge: 'Texto seleccionado',
        badgeColor: this.activeColor(),
        items,
        onClear: () => this.clearPendingSelection(),
      };
    }

    // 4. Selected existing object(s) in PDF or Anotaciones y resaltados
    const selectedList =
      trayIds.size > 1
        ? anns.filter((a) => trayIds.has(a.id))
        : selId
          ? anns.filter((a) => a.id === selId)
          : trayIds.size === 1
            ? anns.filter((a) => trayIds.has(a.id))
            : [];

    if (selectedList.length > 1) {
      const count = selectedList.length;
      return {
        sourceId,
        badge: `${count} seleccionadas`,
        items: [
          {
            kind: 'button',
            id: 'bulk-new-group',
            label: '+ Nuevo subgrupo',
            title: `Crear subgrupo con ${count} anotaciones seleccionadas`,
            onClick: () => this.createSubgroupFromSelection(),
          },
          {
            kind: 'select',
            id: 'bulk-assign-group',
            label: 'Subgrupo:',
            value: '',
            placeholder: 'Elegir subgrupo…',
            options: [
              { value: '__none__', label: 'Sin subgrupo' },
              ...groups.map((g) => ({ value: g, label: g })),
            ],
            onChange: (val) => this.assignSelectionToGroup(val),
          },
          { kind: 'divider', id: 'bulk-div' },
          {
            kind: 'button',
            id: 'bulk-delete',
            label: `Eliminar (${count})`,
            danger: true,
            onClick: () => void this.deleteSelectedTrayItems(),
          },
        ],
        onClear: () => this.clearSelectionAndFocus(),
      };
    }

    if (selectedList.length === 1) {
      const target = selectedList[0];
      const items: SelectionRibbonItem[] = [];
      const drawCfg =
        target.noteFormatJson?.kind === 'drawing'
          ? (target.noteFormatJson.drawing ?? null)
          : null;

      if (drawCfg) {
        items.push({
          kind: 'color-dots',
          id: 'draw-color',
          colors: this.drawingPalette,
          activeColor: target.colorHex,
          allowCustom: true,
          onSelect: (c) => {
            if (c) this.changeAnnotationColor(target, c);
          },
        });
        items.push({
          kind: 'segmented',
          id: 'draw-width',
          label: 'Grosor:',
          options: [
            {
              label: 'Fino',
              active: drawCfg.strokeWidthNorm <= 0.003,
              onClick: () => this.updateDrawingStyle(target, { strokeWidthNorm: 0.0024 }),
            },
            {
              label: 'Medio',
              active: drawCfg.strokeWidthNorm > 0.003 && drawCfg.strokeWidthNorm <= 0.0055,
              onClick: () => this.updateDrawingStyle(target, { strokeWidthNorm: 0.0042 }),
            },
            {
              label: 'Grueso',
              active: drawCfg.strokeWidthNorm > 0.0055 && drawCfg.strokeWidthNorm <= 0.009,
              onClick: () => this.updateDrawingStyle(target, { strokeWidthNorm: 0.007 }),
            },
            {
              label: 'Extra',
              active: drawCfg.strokeWidthNorm > 0.009,
              onClick: () => this.updateDrawingStyle(target, { strokeWidthNorm: 0.0115 }),
            },
          ],
        });
        items.push({
          kind: 'segmented',
          id: 'draw-dash',
          options: [
            {
              label: 'Llena',
              active: !drawCfg.dashed,
              onClick: () => this.updateDrawingStyle(target, { dashed: false }),
            },
            {
              label: 'Punteada',
              active: Boolean(drawCfg.dashed),
              onClick: () => this.updateDrawingStyle(target, { dashed: true }),
            },
          ],
        });
        if (
          drawCfg.shapeType === 'circle' ||
          drawCfg.shapeType === 'square' ||
          drawCfg.shapeType === 'polygon'
        ) {
          items.push({
            kind: 'button',
            id: 'draw-fill',
            label: drawCfg.fillColorHex ? 'Con relleno' : 'Sin relleno',
            active: Boolean(drawCfg.fillColorHex),
            onClick: () =>
              this.updateDrawingStyle(target, {
                fillColorHex: drawCfg.fillColorHex ? null : target.colorHex,
              }),
          });
        }
        if (drawCfg.shapeType === 'line' || drawCfg.shapeType === 'polyline') {
          const sEnd = drawCfg.lineEndings?.[0] ?? 'None';
          const eEnd = drawCfg.lineEndings?.[1] ?? 'None';
          items.push({
            kind: 'segmented',
            id: 'draw-tips',
            label: 'Puntas:',
            options: [
              {
                label: '—',
                title: 'Sin puntas',
                active: sEnd === 'None' && eEnd === 'None',
                onClick: () => this.updateDrawingStyle(target, { lineEndings: ['None', 'None'] }),
              },
              {
                label: '→',
                title: 'Flecha al final',
                active: sEnd === 'None' && eEnd !== 'None',
                onClick: () =>
                  this.updateDrawingStyle(target, { lineEndings: ['None', 'OpenArrow'] }),
              },
              {
                label: '←',
                title: 'Flecha al inicio',
                active: sEnd !== 'None' && eEnd === 'None',
                onClick: () =>
                  this.updateDrawingStyle(target, { lineEndings: ['OpenArrow', 'None'] }),
              },
              {
                label: '↔',
                title: 'Flecha en ambos extremos',
                active: sEnd !== 'None' && eEnd !== 'None',
                onClick: () =>
                  this.updateDrawingStyle(target, { lineEndings: ['OpenArrow', 'OpenArrow'] }),
              },
            ],
          });
        }
      } else if (target.noteFormatJson?.kind === 'free_text') {
        items.push({
          kind: 'color-dots',
          id: 'ft-bg',
          label: 'Fondo:',
          colors: [...this.palette, '#FFFCF5'],
          activeColor: target.noteFormatJson?.bgColorHex ?? null,
          allowTransparent: true,
          onSelect: (c) => this.changeFreeTextBgColor(target, c),
        });
        items.push({
          kind: 'segmented',
          id: 'ft-size',
          label: 'Letra:',
          options: [
            {
              label: 'A−',
              title: 'Reducir tamaño de letra',
              active: false,
              onClick: () => this.adjustFreeTextFontSize(target, -2),
            },
            {
              label: 'A+',
              title: 'Aumentar tamaño de letra',
              active: false,
              onClick: () => this.adjustFreeTextFontSize(target, 2),
            },
          ],
        });
      } else {
        items.push({
          kind: 'color-dots',
          id: 'ann-color',
          colors: target.annotationType === 'note' ? this.notePalette : this.palette,
          activeColor: target.colorHex,
          onSelect: (c) => {
            if (c) this.changeAnnotationColor(target, c);
          },
        });
      }

      items.push({ kind: 'divider', id: 'ann-div-1' });
      items.push({
        kind: 'button',
        id: 'ann-edit',
        label: target.noteText ? 'Editar texto' : 'Agregar nota',
        onClick: () => this.openEditorFromMenu(target),
      });

      if (target.annotationType === 'note') {
        items.push({
          kind: 'button',
          id: 'ann-convert',
          label:
            target.noteFormatJson?.kind === 'free_text'
              ? 'A tarjeta de nota'
              : 'A texto libre',
          onClick: () => this.toggleNoteVsFreeText(target),
        });
      }

      if (this.hasLinkedNode(target.id)) {
        items.push({
          kind: 'button',
          id: 'ann-jump-node',
          label: 'Ir al concepto',
          primary: true,
          onClick: () => this.jumpToLinkedNode(target),
        });
      } else {
        items.push({
          kind: 'button',
          id: 'ann-create-node',
          label: '+ Concepto',
          onClick: () => this.emitNodeFromExistingAnnotation(target),
        });
      }

      items.push({
        kind: 'button',
        id: 'ann-relate',
        label: 'Relacionar',
        title: 'Relacionar con video, PDF o concepto',
        onClick: () => this.relateAnnotationToVideo(target),
      });

      items.push({
        kind: 'select',
        id: 'ann-group',
        label: 'Subgrupo:',
        value: target.groupTitle || '',
        options: [
          { value: '', label: 'Sin subgrupo' },
          ...groups.map((g) => ({ value: g, label: g })),
        ],
        onChange: (val) => this.assignAnnotationToGroup(target, val),
      });

      if (this.hasCustomSizeForAnnotation(target.id)) {
        items.push({
          kind: 'button',
          id: 'ann-reset-size',
          label: 'Ajustar tamaño',
          onClick: () => this.resetSingleAnnotationSize(target.id),
        });
      }

      items.push({ kind: 'divider', id: 'ann-div-2' });
      items.push({
        kind: 'button',
        id: 'ann-delete',
        label: 'Eliminar',
        danger: true,
        onClick: () => void this.requestDeleteAnnotation(target),
      });

      const pageTag = target.pageNumber ? ` · p. ${target.pageNumber}` : '';
      return {
        sourceId,
        badge: `${this.formatAnnotationKind(target)}${pageTag}`,
        badgeColor:
          target.noteFormatJson?.kind === 'free_text'
            ? (target.noteFormatJson?.bgColorHex ?? null)
            : target.colorHex,
        items,
        onClear: () => this.clearSelectionAndFocus(),
      };
    }

    // 5. Text tool active (no existing object selected) -> show standard PDF text-markup studio tools!
    if (loaded && mode === 'text') {
      const action = this.textMarkupAction();
      return {
        sourceId,
        badge: 'Texto',
        badgeColor: this.activeColor(),
        hideClear: true,
        items: [
          {
            kind: 'segmented',
            id: 'text-action-mode',
            label: 'Al seleccionar:',
            options: [
              {
                label: 'Preguntar',
                title: 'Al seleccionar texto abre las opciones para elegir entre resaltar, subrayar, nota, concepto o marcador',
                active: action === 'ask',
                onClick: () => this.textMarkupAction.set('ask'),
              },
              {
                label: 'Resaltar',
                title: 'Modo resaltador directo: arrastra sobre el texto para resaltarlo al instante',
                active: action === 'highlight',
                onClick: () => this.textMarkupAction.set('highlight'),
              },
              {
                label: 'Subrayar',
                title: 'Modo subrayador directo: arrastra sobre el texto para subrayarlo al instante',
                active: action === 'underline',
                onClick: () => this.textMarkupAction.set('underline'),
              },
            ],
          },
          { kind: 'divider', id: 'text-div-1' },
          {
            kind: 'color-dots',
            id: 'text-color-palette',
            label: 'Color:',
            colors: this.palette,
            activeColor: this.activeColor(),
            onSelect: (c) => {
              if (c) this.activeColor.set(c);
            },
          },
          {
            kind: 'select',
            id: 'text-default-group',
            label: 'Subgrupo:',
            value: this.textDefaultGroup(),
            options: [
              { value: '', label: 'Sin subgrupo' },
              ...groups.map((g) => ({ value: g, label: g })),
            ],
            onChange: (val) => {
              this.textDefaultGroup.set(val);
              this.pendingGroupTitle.set(val);
            },
          },
        ],
      };
    }

    // 6. Pointer Select & Pan modes with no active selection
    if (loaded && mode === 'select') {
      return {
        sourceId,
        badge: 'Seleccionar',
        hideClear: true,
        items: [
          {
            kind: 'hint',
            id: 'select-hint',
            text: 'Haz clic en cualquier anotación, nota o dibujo para editarlo, o arrastra un recuadro para seleccionar varios',
          },
        ],
      };
    }

    if (loaded && (mode === 'pan' || this.spacePanning())) {
      return {
        sourceId,
        badge: 'Mover',
        hideClear: true,
        items: [
          {
            kind: 'hint',
            id: 'pan-hint',
            text: 'Arrastra para desplazar el documento (también puedes mantener Espacio)',
          },
          {
            kind: 'button',
            id: 'pan-done',
            label: 'Volver a Seleccionar',
            onClick: () => this.setToolMode('select'),
          },
        ],
      };
    }

    return null;
  });

  /**
   * Dedicated fixed contextual bar inside "Anotaciones y resaltados" so selecting 1 or N cards
   * NEVER shifts the list down!
   */
  readonly trayContextRibbon = computed<SelectionToolbarState | null>(() => {
    const selected = this.selectedTrayAnnotations();
    const filtered = this.filteredTrayAnnotations();
    const groups = this.customGroups();
    const sourceId = `pdf-tray:${this.block?.id ?? 'active'}`;

    if (selected.length === 0) {
      return null;
    }

    if (selected.length > 1) {
      const count = selected.length;
      const items: SelectionRibbonItem[] = [
        {
          kind: 'button',
          id: 'tray-bulk-new-group',
          label: '+ Nuevo subgrupo',
          onClick: () => this.createSubgroupFromSelection(),
        },
        {
          kind: 'select',
          id: 'tray-bulk-assign-group',
          label: 'Subgrupo:',
          value: '',
          placeholder: 'Agregar a subgrupo…',
          options: [
            { value: '__none__', label: 'Quitar de subgrupo' },
            ...groups.map((g) => ({ value: g, label: g })),
          ],
          onChange: (val) => this.assignSelectionToGroup(val),
        },
      ];
      if (count < filtered.length) {
        items.push({
          kind: 'button',
          id: 'tray-bulk-all',
          label: `Todas (${filtered.length})`,
          onClick: () => this.selectAllTrayItems(),
        });
      }
      items.push({ kind: 'divider', id: 'tray-bulk-div' });
      items.push({
        kind: 'button',
        id: 'tray-bulk-del',
        label: `Eliminar (${count})`,
        danger: true,
        onClick: () => void this.deleteSelectedTrayItems(),
      });

      return {
        sourceId,
        badge: `${count} seleccionadas`,
        items,
        onClear: () => this.clearTraySelection(),
      };
    }

    const target = selected[0];
    const items: SelectionRibbonItem[] = [];

    if (target.noteFormatJson?.kind === 'free_text') {
      items.push({
        kind: 'color-dots',
        id: 'tray-ft-bg',
        label: 'Fondo:',
        colors: [...this.palette, '#FFFCF5'],
        activeColor: target.noteFormatJson?.bgColorHex ?? null,
        allowTransparent: true,
        onSelect: (c) => this.changeFreeTextBgColor(target, c),
      });
    } else if (target.noteFormatJson?.kind === 'drawing') {
      items.push({
        kind: 'color-dots',
        id: 'tray-draw-color',
        colors: this.drawingPalette,
        activeColor: target.colorHex,
        allowCustom: true,
        onSelect: (c) => {
          if (c) this.changeAnnotationColor(target, c);
        },
      });
    } else {
      items.push({
        kind: 'color-dots',
        id: 'tray-ann-color',
        colors: target.annotationType === 'note' ? this.notePalette : this.palette,
        activeColor: target.colorHex,
        onSelect: (c) => {
          if (c) this.changeAnnotationColor(target, c);
        },
      });
    }

    items.push({ kind: 'divider', id: 'tray-div-1' });
    items.push({
      kind: 'button',
      id: 'tray-edit',
      label: target.noteText ? 'Editar' : 'Agregar nota',
      onClick: () => this.openEditorFromMenu(target),
    });

    if (target.pageNumber !== null) {
      items.push({
        kind: 'button',
        id: 'tray-go-pdf',
        label: `Ver en PDF (p. ${target.pageNumber})`,
        primary: true,
        onClick: () => this.jumpToAnnotationInPdf(target),
      });
    }

    if (this.hasLinkedNode(target.id)) {
      items.push({
        kind: 'button',
        id: 'tray-go-node',
        label: 'Ir al concepto',
        onClick: () => this.jumpToLinkedNode(target),
      });
    } else {
      items.push({
        kind: 'button',
        id: 'tray-add-node',
        label: '+ Concepto',
        onClick: () => this.emitNodeFromExistingAnnotation(target),
      });
    }

    items.push({
      kind: 'button',
      id: 'tray-relate',
      label: 'Relacionar',
      onClick: () => this.relateAnnotationToVideo(target),
    });

    items.push({
      kind: 'select',
      id: 'tray-group',
      label: 'Subgrupo:',
      value: target.groupTitle || '',
      options: [
        { value: '', label: 'Sin subgrupo' },
        ...groups.map((g) => ({ value: g, label: g })),
      ],
      onChange: (val) => this.assignAnnotationToGroup(target, val),
    });

    items.push({
      kind: 'button',
      id: 'tray-new-group',
      label: '+ Nuevo subgrupo',
      onClick: () => this.createSubgroupFromSelection(),
    });

    if (filtered.length > 1) {
      items.push({
        kind: 'button',
        id: 'tray-sel-all',
        label: `Todas (${filtered.length})`,
        onClick: () => this.selectAllTrayItems(),
      });
    }

    items.push({ kind: 'divider', id: 'tray-div-2' });
    items.push({
      kind: 'button',
      id: 'tray-del',
      label: 'Eliminar',
      danger: true,
      onClick: () => void this.requestDeleteAnnotation(target),
    });

    const pageTag = target.pageNumber ? ` · p. ${target.pageNumber}` : '';
    return {
      sourceId,
      badge: `${this.formatAnnotationKind(target)}${pageTag}`,
      badgeColor:
        target.noteFormatJson?.kind === 'free_text'
          ? (target.noteFormatJson?.bgColorHex ?? null)
          : target.colorHex,
      items,
      onClear: () => this.clearTraySelection(),
    };
  });

  readonly floatingToolbarPos = computed<{ x: number; y: number; placeBelow: boolean } | null>(() => {
    const pending = this.pendingSelection();
    this.floatingViewportTick();
    this.scale();
    this.showNoteComposer();
    if (!pending || typeof window === 'undefined') return null;

    const stageEl = this.findStageElement(pending.pageNumber);
    if (!stageEl) {
      return { x: 24, y: 110, placeBelow: true };
    }
    const stageRect = stageEl.getBoundingClientRect();
    const firstRect = pending.rects[0];
    const selLeft = stageRect.left + (firstRect ? firstRect.x * stageRect.width : (pending.anchorXPercent / 100) * stageRect.width);
    const selTop = stageRect.top + (firstRect ? firstRect.y * stageRect.height : (pending.anchorYPercent / 100) * stageRect.height);
    const selBottom = stageRect.top + (firstRect ? (firstRect.y + firstRect.height) * stageRect.height : (pending.anchorYPercent / 100) * stageRect.height + 20);

    const header =
      document.querySelector<HTMLElement>('.topbar') ??
      document.querySelector<HTMLElement>('.popout-topbar');
    const safeTop = header ? Math.max(12, Math.round(header.getBoundingClientRect().bottom + 8)) : 12;
    const estHeight = this.showNoteComposer() || this.pendingKind() !== 'selection' ? 270 : 130;

    const placeBelow = selTop - estHeight - 10 < safeTop;
    return {
      x: Math.round(Math.max(12, Math.min(window.innerWidth - 320, selLeft))),
      y: Math.round(placeBelow ? selBottom + 10 : selTop - 10),
      placeBelow,
    };
  });

  readonly totalBookmarksCount = computed<number>(() => {
    const countItems = (items: PdfBookmarkItem[]): number =>
      items.reduce((sum, item) => sum + 1 + countItems(item.children ?? []), 0);
    return countItems(this.bookmarks());
  });

  readonly flattenedBookmarks = computed<FlatBookmarkRow[]>(() => {
    const query = this.bookmarkSearchQuery().trim().toLowerCase();
    const rows: FlatBookmarkRow[] = [];

    const walk = (items: PdfBookmarkItem[], depth: number): void => {
      for (const item of items) {
        const children = item.children ?? [];
        const matches = !query || item.title.toLowerCase().includes(query);
        if (query) {
          if (matches) {
            rows.push({ item, depth: 0, hasChildren: false });
          }
          walk(children, depth + 1);
        } else {
          rows.push({ item, depth, hasChildren: children.length > 0 });
          if (item.expanded && children.length > 0) {
            walk(children, depth + 1);
          }
        }
      }
    };

    walk(this.bookmarks(), 0);
    return rows;
  });

  readonly shouldWriteDirectToDisk = computed(
    () =>
      this.pdfSettings.effectiveWriteMode() === 'direct_manual' &&
      this.canWriteDirect() &&
      this.activeFileHandle !== null,
  );

  readonly customGroups = computed<string[]>(() => {
    const set = new Set<string>(this.savedEmptyGroups());
    for (const ann of this.annotations()) {
      if (ann.groupTitle && ann.groupTitle.trim()) {
        set.add(ann.groupTitle.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  });

  readonly scopedTrayAnnotations = computed<TextAnnotation[]>(() => {
    const scope = this.trayScope();
    const all = this.annotations();
    let list: TextAnnotation[];

    if (scope === 'all') {
      list = [...all];
    } else if (scope === 'range') {
      const lo = Math.min(this.rangeStartPage(), this.rangeEndPage());
      const hi = Math.max(this.rangeStartPage(), this.rangeEndPage());
      list = all.filter(
        (ann) => ann.pageNumber !== null && ann.pageNumber >= lo && ann.pageNumber <= hi,
      );
    } else {
      const visibleNums = new Set(this.visiblePageSlots().map((s) => s.pageNumber));
      list = all.filter((ann) => ann.pageNumber !== null && visibleNums.has(ann.pageNumber));
    }

    return this.sortAnnotationsForTray(list);
  });

  /**
   * Groups sorted annotations into flowing paragraphs mirroring the PDF's own layout
   * (same paragraph flows inline; page breaks, vertical gaps, or paragraph-ending periods start a new paragraph).
   */
  readonly summaryParagraphs = computed<SummaryParagraph[]>(() => {
    const items = this.filteredTrayAnnotations();
    if (items.length === 0) return [];

    const paragraphs: SummaryParagraph[] = [];
    let current: SummaryParagraph | null = null;

    for (let i = 0; i < items.length; i += 1) {
      const ann = items[i];
      const prev = i > 0 ? items[i - 1] : null;
      const shouldBreak = !current || !prev || this.shouldBreakSummaryParagraph(prev, ann);

      if (shouldBreak) {
        current = {
          id: `para-${ann.id}`,
          pageNumber: ann.pageNumber,
          items: [ann],
        };
        paragraphs.push(current);
      } else {
        current!.items.push(ann);
      }
    }

    return paragraphs;
  });

  /**
   * Dynamically computes ONLY the (Type + Color) combinations that actually exist right now
   * (e.g. "Resaltado amarillo", "Resaltado verde", "Subrayado azul", "Nota amarilla", "Texto libre").
   */
  readonly dynamicTypeColorGroups = computed<
    Array<{ key: string; label: string; dotColor?: string; sortRank: number; items: TextAnnotation[] }>
  >(() => {
    const scoped = this.scopedTrayAnnotations();
    const map = new Map<
      string,
      { key: string; label: string; dotColor?: string; sortRank: number; items: TextAnnotation[] }
    >();

    for (const ann of scoped) {
      const info = this.getTypeColorInfo(ann);
      const existing = map.get(info.key);
      if (existing) {
        existing.items.push(ann);
      } else {
        map.set(info.key, {
          key: info.key,
          label: info.label,
          dotColor: info.dotColor,
          sortRank: info.sortRank,
          items: [ann],
        });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.sortRank !== b.sortRank ? a.sortRank - b.sortRank : a.label.localeCompare(b.label, 'es'),
    );
  });

  readonly groupIndexEntries = computed<GroupIndexEntry[]>(() => {
    const scoped = this.scopedTrayAnnotations();
    const mode = this.trayGroupBy();

    if (mode === 'type_color') {
      const entries: GroupIndexEntry[] = [
        { key: '__all__', label: 'Todas', count: scoped.length, isCustom: false },
      ];
      for (const grp of this.dynamicTypeColorGroups()) {
        entries.push({
          key: grp.key,
          label: grp.label,
          count: grp.items.length,
          isCustom: false,
          dotColor: grp.dotColor,
        });
      }
      return entries;
    }

    if (mode === 'color') {
      const counts = new Map<string, { label: string; color: string; count: number }>();
      for (const ann of scoped) {
        const key = this.normalizeColorGroupKey(ann.colorHex);
        const existing = counts.get(key.key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key.key, { label: key.label, color: key.dotColor, count: 1 });
        }
      }
      const entries: GroupIndexEntry[] = [
        { key: '__all__', label: 'Todos los colores', count: scoped.length, isCustom: false },
      ];
      for (const [key, info] of counts.entries()) {
        entries.push({
          key,
          label: info.label,
          count: info.count,
          isCustom: false,
          dotColor: info.color,
        });
      }
      return entries;
    }

    if (mode === 'type') {
      const highlightCount = scoped.filter(
        (a) => a.annotationType === 'highlight' && a.noteFormatJson?.kind !== 'drawing',
      ).length;
      const underlineCount = scoped.filter((a) => a.annotationType === 'underline').length;
      const noteCount = scoped.filter(
        (a) => a.annotationType === 'note' && a.noteFormatJson?.kind !== 'free_text',
      ).length;
      const freeTextCount = scoped.filter(
        (a) => a.annotationType === 'note' && a.noteFormatJson?.kind === 'free_text',
      ).length;
      const drawingCount = scoped.filter((a) => a.noteFormatJson?.kind === 'drawing').length;
      const entries: GroupIndexEntry[] = [
        { key: '__all__', label: 'Todos los tipos', count: scoped.length, isCustom: false },
      ];
      if (highlightCount > 0) {
        entries.push({ key: 'type:highlight', label: 'Resaltado', count: highlightCount, isCustom: false });
      }
      if (underlineCount > 0) {
        entries.push({ key: 'type:underline', label: 'Subrayado', count: underlineCount, isCustom: false });
      }
      if (noteCount > 0) {
        entries.push({ key: 'type:note', label: 'Nota', count: noteCount, isCustom: false });
      }
      if (freeTextCount > 0) {
        entries.push({ key: 'type:free_text', label: 'Texto libre', count: freeTextCount, isCustom: false });
      }
      if (drawingCount > 0) {
        entries.push({ key: 'type:drawing', label: 'Dibujos y figuras', count: drawingCount, isCustom: false });
      }
      return entries;
    }

    if (mode === 'page') {
      const pageCounts = new Map<number, number>();
      for (const ann of scoped) {
        if (ann.pageNumber !== null) {
          pageCounts.set(ann.pageNumber, (pageCounts.get(ann.pageNumber) ?? 0) + 1);
        }
      }
      const entries: GroupIndexEntry[] = [
        { key: '__all__', label: 'Todas las páginas', count: scoped.length, isCustom: false },
      ];
      for (const [page, count] of Array.from(pageCounts.entries()).sort((a, b) => a[0] - b[0])) {
        entries.push({
          key: `page:${page}`,
          label: `Pág. ${page}`,
          count,
          isCustom: false,
        });
      }
      return entries;
    }

    const ungroupedCount = scoped.filter((a) => !a.groupTitle || !a.groupTitle.trim()).length;
    const entries: GroupIndexEntry[] = [
      { key: '__all__', label: 'Todas', count: scoped.length, isCustom: false },
      { key: '__ungrouped__', label: 'Sin subgrupo', count: ungroupedCount, isCustom: false },
    ];
    for (const group of this.customGroups()) {
      const count = scoped.filter((a) => (a.groupTitle ?? '').trim() === group).length;
      entries.push({ key: group, label: group, count, isCustom: true });
    }
    return entries;
  });

  readonly filteredTrayAnnotations = computed<TextAnnotation[]>(() => {
    const scoped = this.scopedTrayAnnotations();
    const filter = this.activeGroupFilter();
    const mode = this.trayGroupBy();

    if (filter === '__all__') {
      return scoped;
    }
    if (mode === 'type_color') {
      const match = this.dynamicTypeColorGroups().find((g) => g.key === filter);
      return match ? match.items : scoped;
    }
    if (mode === 'color') {
      return scoped.filter((a) => this.normalizeColorGroupKey(a.colorHex).key === filter);
    }
    if (mode === 'type') {
      if (filter === 'type:highlight') {
        return scoped.filter(
          (a) => a.annotationType === 'highlight' && a.noteFormatJson?.kind !== 'drawing',
        );
      }
      if (filter === 'type:underline') return scoped.filter((a) => a.annotationType === 'underline');
      if (filter === 'type:free_text') {
        return scoped.filter(
          (a) => a.annotationType === 'note' && a.noteFormatJson?.kind === 'free_text',
        );
      }
      if (filter === 'type:note') {
        return scoped.filter(
          (a) => a.annotationType === 'note' && a.noteFormatJson?.kind !== 'free_text',
        );
      }
      if (filter === 'type:drawing') {
        return scoped.filter((a) => a.noteFormatJson?.kind === 'drawing');
      }
      return scoped;
    }
    if (mode === 'page') {
      const pageNum = Number(filter.replace('page:', ''));
      return scoped.filter((a) => a.pageNumber === pageNum);
    }
    if (filter === '__ungrouped__') {
      return scoped.filter((a) => !a.groupTitle || !a.groupTitle.trim());
    }
    return scoped.filter((a) => (a.groupTitle ?? '').trim() === filter);
  });

  readonly visibleTrayAnnotations = computed<TextAnnotation[]>(() =>
    this.filteredTrayAnnotations().slice(0, this.trayRenderLimit()),
  );

  readonly selectedTrayAnnotations = computed<TextAnnotation[]>(() => {
    const ids = this.selectedTrayIds();
    if (ids.size === 0) return [];
    return this.filteredTrayAnnotations().filter((a) => ids.has(a.id));
  });

  readonly summaryFreeBoardHeight = computed<number>(() => {
    const items = this.filteredTrayAnnotations();
    const posMap = this.summaryPositions();
    let maxY = 140;
    items.forEach((ann, idx) => {
      const p = posMap[ann.id] ?? this.defaultSummaryPos(idx);
      const bottom = p.y + (p.h ?? 44) + 28;
      if (bottom > maxY) maxY = bottom;
    });
    return Math.max(180, Math.round(maxY));
  });

  readonly hasCustomAnnotationDimensions = computed<boolean>(() => {
    if (this.trayBodyHeightPx() !== null) return true;
    if (Object.keys(this.cardSizes()).length > 0) return true;
    const scopeKey = this.currentSummaryScopeKey();
    const scopeManual = this.summaryManualByScope()[scopeKey] ?? {};
    return Object.values(scopeManual).some((p) => !!p.resized);
  });

  readonly remainingTrayCount = computed<number>(() =>
    Math.max(0, this.filteredTrayAnnotations().length - this.trayRenderLimit()),
  );

  readonly unimportedExternalOnVisiblePages = computed(() =>
    this.interop.filterUnimportedExternal(
      this.rawExternalVisibleAnnotations(),
      this.annotations(),
      this.deletedExternalUids(),
    ),
  );

  readonly visiblePageRangeLabel = computed(() => {
    const slots = this.visiblePageSlots();
    if (slots.length === 0) return `Pág. ${this.currentPage()}`;
    if (slots.length === 1) return `Pág. ${slots[0].pageNumber}`;
    return `Págs. ${slots[0].pageNumber}–${slots[1].pageNumber}`;
  });

  private pdfDoc: PDFDocumentProxy | null = null;
  private activeBlob: Blob | null = null;
  private activeFileHandle: NodariaFileSystemFileHandle | null = null;
  private objectUrl: string | null = null;
  private activeRenderTasks: RenderTask[] = [];
  private lastPageTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private summaryBoardResizeObserver: ResizeObserver | null = null;
  private observedSummaryBoardEl: HTMLElement | null = null;
  private summaryPackRaf: number | null = null;
  private summaryResizeTimer: ReturnType<typeof setTimeout> | null = null;
  private renderVersion = 0;
  private loadedBlockId: string | null = null;
  private lastHandledJumpToken = 0;
  private lastHandledFocusToken = 0;
  private lastHandledSyncToken = 0;
  private lastHandledDeleteToken = 0;
  private pdfMarqueeState: {
    pageNumber: number;
    startX: number;
    startY: number;
    additive: boolean;
    baseIds: Set<string>;
    moved: boolean;
  } | null = null;
  private trayMarqueeState: {
    startClientX: number;
    startClientY: number;
    additive: boolean;
    baseIds: Set<string>;
    active: boolean;
  } | null = null;
  private suppressNextTrayClearClick = false;
  private suppressNextStageClick = false;
  private panDragState: { startX: number; startY: number; scrollLeft: number; windowY: number } | null = null;
  private noteCardDragState: {
    ann: TextAnnotation;
    pageNumber: number;
    startClientX: number;
    startClientY: number;
    origPos: { x: number; y: number };
    moved: boolean;
  } | null = null;
  private boxDragState: {
    ann: TextAnnotation;
    pageNumber: number;
    startClientX: number;
    startClientY: number;
    origRects: PdfAnnotationRect[];
    origDrawing?: PdfDrawingData | null;
    moved: boolean;
  } | null = null;
  private drawingResizeState: {
    ann: TextAnnotation;
    pageNumber: number;
    startClientX: number;
    startClientY: number;
    origBox: PdfAnnotationRect;
    origDrawing: PdfDrawingData;
    moved: boolean;
  } | null = null;
  private freeTextResizeState: {
    ann: TextAnnotation;
    pageNumber: number;
    startClientX: number;
    startClientY: number;
    origWidthNorm: number;
    origHeightNorm: number;
    moved: boolean;
  } | null = null;
  private summaryDragState: {
    primaryId: string;
    scopeKey: string;
    startClientX: number;
    startClientY: number;
    items: Array<{ id: string; origX: number; origY: number }>;
    prevManualSnapshot: Record<string, SummaryItemPos>;
    startedFromNonCustom: boolean;
    baseOrderedIds: string[];
    moved: boolean;
  } | null = null;
  private summaryResizeState: {
    id: string;
    scopeKey: string;
    startClientX: number;
    startClientY: number;
    origW: number;
    origH: number;
    prevManualSnapshot: Record<string, SummaryItemPos>;
    moved: boolean;
  } | null = null;
  private trayHeightResizeState: {
    startClientY: number;
    origH: number;
    moved: boolean;
  } | null = null;
  private suppressNextSummaryClick = false;
  private autoImportedPages = new Set<number>();
  private scannedDocumentPages = new Set<number>();
  private scanRunId = 0;
  private touchedPages = new Set<number>();
  private pendingScrollToAnnId: string | null = null;
  private pendingScrollToGhostNodeId: string | null = null;

  constructor() {
    // Route all PDF notifications to floating Nodaria toasts (zero layout shift!)
    effect(
      () => {
        const msg = this.infoMessage();
        const key = `pdf-info-${this.block?.id ?? 'active'}`;
        untracked(() => {
          if (msg) {
            this.toast.info(msg, {
              key,
              durationMs: 4000,
              onDismiss: () => {
                if (this.infoMessage() === msg) {
                  this.infoMessage.set(null);
                }
              },
            });
          } else {
            this.toast.dismissByKey(key);
          }
        });
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const err = this.errorMessage();
        const fallback = this.offerDownloadFallback();
        const busy = this.interopBusy();
        const key = `pdf-error-${this.block?.id ?? 'active'}`;
        untracked(() => {
          if (err) {
            this.toast.error(err, {
              key,
              persistent: true,
              action: fallback
                ? {
                    label: 'Descargar copia PDF',
                    primary: true,
                    disabled: busy,
                    onClick: () => void this.saveOrExportPdf(true),
                  }
                : undefined,
              onDismiss: () => {
                if (this.errorMessage() === err) {
                  this.errorMessage.set(null);
                  this.offerDownloadFallback.set(false);
                }
              },
            });
          } else {
            this.toast.dismissByKey(key);
          }
        });
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const needsRepair = this.needsRepairNotice();
        const repairBusy = this.repairBusy();
        const interopBusy = this.interopBusy();
        const key = `pdf-repair-${this.block?.id ?? 'active'}`;
        untracked(() => {
          if (needsRepair) {
            this.toast.warning(
              'Detectamos un daño en la estructura original de este archivo PDF. Tus anotaciones en Nodaria están a salvo, pero otros lectores de PDF podrían tener problemas al editarlo o guardarlo. Puedes crear una copia reparada sin perder tus apuntes ni tus nodos.',
              {
                key,
                persistent: true,
                action: {
                  label: repairBusy ? 'Reparando PDF…' : 'Crear copia reparada',
                  primary: true,
                  disabled: repairBusy || interopBusy,
                  onClick: () => void this.repairPdfCopy(),
                },
                onDismiss: () => {
                  this.needsRepairNotice.set(false);
                },
              },
            );
          } else {
            this.toast.dismissByKey(key);
          }
        });
      },
      { allowSignalWrites: true },
    );

    // Automatically open the PDF as soon as a personal cloud sync downloads it in the background
    let lastCloudPdfTick = this.driveSync.pdfsUpdatedTick();
    effect(
      () => {
        const tick = this.driveSync.pdfsUpdatedTick();
        if (tick === lastCloudPdfTick) return;
        lastCloudPdfTick = tick;
        if (this.block && !this.pdfLoaded() && !this.loadingPdf()) {
          untracked(() => {
            void this.loadStoredPdf();
          });
        }
      },
      { allowSignalWrites: true },
    );

    // React to double-click jump requests from the Concept Graph (including ghost origin when highlight was deleted!)
    effect(
      () => {
        const req = this.studyLink.pdfFocusRequest();
        if (!req || req.token === this.lastHandledFocusToken) {
          return;
        }
        if (req.blockId && this.block && req.blockId !== this.block.id) {
          return;
        }
        this.lastHandledFocusToken = req.token;

        let existingAnn = req.annotationId
          ? this.annotations().find((a) => a.id === req.annotationId) ?? null
          : null;

        // Fallback matching for pre-existing/re-imported PDF highlights when node lost exact ID or matched by text/rects
        if (!existingAnn) {
          existingAnn = this.findMatchingAnnotationForNode(
            req.pageNumber,
            req.sourceRectsJson ?? null,
            req.nodeLabel ?? null,
          );
        }

        if (existingAnn) {
          this.ghostOrigin.set(null);
          this.selectedAnnotationId.set(existingAnn.id);
          this.selectedTrayIds.set(new Set([existingAnn.id]));
          this.lastTrayAnchorId.set(existingAnn.id);
          this.studyLink.focusedAnnotationId.set(existingAnn.id);
          this.pendingScrollToAnnId = existingAnn.id;
        } else if (req.nodeId) {
          this.selectedAnnotationId.set(null);
          this.selectedTrayIds.set(new Set());
          this.lastTrayAnchorId.set(null);
          this.ghostOrigin.set({
            nodeId: req.nodeId,
            nodeLabel: req.nodeLabel || 'Concepto',
            pageNumber: req.pageNumber,
            rects: req.sourceRectsJson ?? [],
          });
          this.pendingScrollToGhostNodeId = req.nodeId;
        }

        this.goToPage(req.pageNumber, true);
      },
      { allowSignalWrites: true },
    );

    // Keep tray & PDF single selection strictly synced to the last clicked Node/Annotation across the workspace!
    effect(
      () => {
        const focusedNodeId = this.studyLink.focusedNodeId();
        const focusedAnnId = this.studyLink.focusedAnnotationId();
        if (!focusedNodeId) return;
        if (this.selectedTrayIds().size > 1) return;

        if (focusedAnnId && this.annotations().some((a) => a.id === focusedAnnId)) {
          if (this.selectedAnnotationId() !== focusedAnnId) {
            this.selectedAnnotationId.set(focusedAnnId);
          }
          const curSel = this.selectedTrayIds();
          if (curSel.size !== 1 || !curSel.has(focusedAnnId)) {
            this.selectedTrayIds.set(new Set([focusedAnnId]));
            this.lastTrayAnchorId.set(focusedAnnId);
          }
        } else {
          if (this.selectedAnnotationId() !== null) {
            this.selectedAnnotationId.set(null);
          }
          if (this.selectedTrayIds().size > 0) {
            this.selectedTrayIds.set(new Set());
            this.lastTrayAnchorId.set(null);
          }
        }
      },
      { allowSignalWrites: true },
    );

    // React to live edits pushed from the Concept Graph (Node -> Note sync)
    effect(
      () => {
        const synced = this.studyLink.annotationSynced();
        if (!synced || synced.token === this.lastHandledSyncToken) {
          return;
        }
        if (!this.block || synced.annotation.blockId !== this.block.id) {
          return;
        }
        this.lastHandledSyncToken = synced.token;
        const cur = this.annotations();
        const exists = cur.some((item) => item.id === synced.annotation.id);
        const nextList = exists
          ? cur.map((item) => (item.id === synced.annotation.id ? synced.annotation : item))
          : [...cur, synced.annotation];
        this.setAnnotationsAndBroadcast(nextList);
        this.unsavedPdfChanges.update((c) => c + 1);
      },
      { allowSignalWrites: true },
    );

    // React when an annotation was deleted from the Concept Graph's smart-delete dialog
    effect(
      () => {
        const del = this.studyLink.annotationDeleted();
        if (!del || del.token === this.lastHandledDeleteToken) {
          return;
        }
        this.lastHandledDeleteToken = del.token;
        const found = this.annotations().find((a) => a.id === del.annotationId);
        if (found) {
          this.registerExternalDeletionIfNeeded(found);
          const nextList = this.annotations().filter((a) => a.id !== del.annotationId);
          this.setAnnotationsAndBroadcast(nextList);
          if (found.pageNumber !== null) {
            this.touchedPages.add(found.pageNumber);
          }
          this.unsavedPdfChanges.update((c) => c + 1);
        }
      },
      { allowSignalWrites: true },
    );

    // Automatically pack Freeform Summary Board from real DOM dimensions (zero overlaps, zero empty gaps)
    effect(
      () => {
        const active =
          this.showAnnotationsTray() &&
          this.trayViewMode() === 'summary' &&
          this.summaryFreeLayout();
        const items = this.filteredTrayAnnotations();
        // Track all visual layout triggers so repacking runs immediately on any change
        this.showTrayMetadata();
        this.summaryFontSize();
        this.editingAnnotationId();
        this.trayScope();
        this.trayGroupBy();
        this.activeGroupFilter();
        this.traySortMode();

        if (!active || this.summaryDragState || this.summaryResizeState) {
          return;
        }
        untracked(() => {
          if (items.length > 0) {
            this.seedSummaryFreePositionsFromFlow(false);
            this.scheduleSummaryDomPack(0);
          } else {
            this.summaryPositions.set({});
          }
        });
      },
      { allowSignalWrites: true },
    );
  }

  @HostListener('window:keydown', ['$event'])
  onWindowKeyDown(event: KeyboardEvent): void {
    const isTyping = this.isEditableTarget(event.target);

    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 'f' &&
      this.pdfLoaded()
    ) {
      event.preventDefault();
      this.openSearchBar();
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 's' &&
      this.pdfLoaded() &&
      !this.interopBusy()
    ) {
      event.preventDefault();
      void this.saveOrExportPdf();
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z' &&
      !isTyping &&
      this.pdfLoaded() &&
      this.undoStack().length > 0
    ) {
      const owner = this.studyLink.peekUndoOwner();
      if (owner === 'pdf' || owner === null) {
        event.preventDefault();
        void this.undoLastPdfAction();
        return;
      }
    }

    if (event.key === 'Escape') {
      if (this.showPdfMoreMenu()) {
        this.showPdfMoreMenu.set(false);
        return;
      }
      if (this.showSearchBar()) {
        this.closeSearchBar();
        return;
      }
      this.closeContextMenu();
      this.overlapPicker.set(null);
      this.clearPendingSelection();
      this.clearTraySelection();
      return;
    }

    // Conflict-free keyboard page navigation: Alt + ArrowLeft / ArrowRight
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !isTyping &&
      this.pdfLoaded() &&
      this.totalPages() > 1
    ) {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.stepPages(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.stepPages(1);
        return;
      }
    }

    if (event.code === 'Space' && !isTyping && this.pdfLoaded() && !this.spacePanning()) {
      event.preventDefault();
      this.spacePanning.set(true);
      return;
    }

    if ((event.key === 'Delete' || event.key === 'Backspace') && !isTyping && this.pdfLoaded()) {
      const bulkSelected = this.getSelectedAnnotationsForBulk();
      if (bulkSelected.length > 1) {
        event.preventDefault();
        void this.deleteSelectedTrayItems();
        return;
      }
      const selectedId = this.selectedAnnotationId();
      if (selectedId) {
        const ann = this.annotations().find((a) => a.id === selectedId);
        if (ann) {
          event.preventDefault();
          void this.requestDeleteAnnotation(ann);
        }
      }
    }
  }

  @HostListener('window:keyup', ['$event'])
  onWindowKeyUp(event: KeyboardEvent): void {
    if (event.code === 'Space' && this.spacePanning()) {
      this.spacePanning.set(false);
      this.onScrollContainerMouseUp();
    }
  }

  @HostListener('window:click')
  onWindowClick(): void {
    if (this.showPdfMoreMenu()) {
      this.showPdfMoreMenu.set(false);
    }
    if (this.contextMenu()) {
      this.closeContextMenu();
    }
    if (this.overlapPicker()) {
      this.overlapPicker.set(null);
    }
  }

  @HostListener('window:mousemove', ['$event'])
  onWindowMouseMove(event: MouseEvent): void {
    // -1. Resizing the Bookmarks Panel width/height
    if (this.bookmarksResizeState) {
      const rz = this.bookmarksResizeState;
      if (rz.dock === 'left') {
        const nextW = Math.round(Math.max(180, Math.min(620, rz.origSize + (event.clientX - rz.startClientX))));
        this.bookmarksPanelWidth.set(nextW);
      } else if (rz.dock === 'right') {
        const nextW = Math.round(Math.max(180, Math.min(620, rz.origSize - (event.clientX - rz.startClientX))));
        this.bookmarksPanelWidth.set(nextW);
      } else if (rz.dock === 'top') {
        const nextH = Math.round(Math.max(120, Math.min(520, rz.origSize + (event.clientY - rz.startClientY))));
        this.bookmarksPanelHeight.set(nextH);
      } else {
        const nextH = Math.round(Math.max(120, Math.min(520, rz.origSize - (event.clientY - rz.startClientY))));
        this.bookmarksPanelHeight.set(nextH);
      }
      return;
    }

    // -2. Marquee rubber-band selection inside Annotations & Highlights Tray
    if (this.trayMarqueeState) {
      const mq = this.trayMarqueeState;
      const dx = event.clientX - mq.startClientX;
      const dy = event.clientY - mq.startClientY;
      if (!mq.active && Math.hypot(dx, dy) > 5) {
        mq.active = true;
      }
      if (!mq.active) return;

      window.getSelection()?.removeAllRanges();
      const left = Math.min(mq.startClientX, event.clientX);
      const top = Math.min(mq.startClientY, event.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);
      this.trayMarqueeRect.set({ left, top, width, height });
      this.applyTrayMarqueeSelection(left, top, left + width, top + height, mq.additive, mq.baseIds);
      return;
    }

    // -1. Resizing the overall Annotations & Highlights Tray height
    if (this.trayHeightResizeState) {
      const rz = this.trayHeightResizeState;
      const dy = event.clientY - rz.startClientY;
      if (Math.abs(dy) > 2) {
        rz.moved = true;
      }
      if (!rz.moved) return;
      const nextH = Math.round(Math.max(120, Math.min(1400, rz.origH + dy)));
      this.trayBodyHeightPx.set(nextH);
      return;
    }

    // 0. Dragging or Resizing a text block anywhere on the Free Summary Board
    if (this.summaryDragState) {
      const drag = this.summaryDragState;
      const dx = event.clientX - drag.startClientX;
      const dy = event.clientY - drag.startClientY;
      const justStartedMove = !drag.moved && Math.hypot(dx, dy) > 3;
      if (justStartedMove) {
        drag.moved = true;
      }
      if (!drag.moved) return;

      const boardW = this.summaryFreeBoardRef?.nativeElement.clientWidth ?? 900;
      const nextMap = { ...this.summaryPositions() };
      const allManual = { ...this.summaryManualByScope() };
      const scopeManual =
        justStartedMove && drag.startedFromNonCustom
          ? {}
          : { ...(allManual[drag.scopeKey] ?? {}) };

      for (const item of drag.items) {
        const existing = nextMap[item.id] ?? { x: item.origX, y: item.origY };
        const maxX = Math.max(20, boardW - (existing.w ?? 120));
        const updated: SummaryItemPos = {
          ...existing,
          x: Math.round(Math.max(8, Math.min(maxX, item.origX + dx))),
          y: Math.round(Math.max(8, item.origY + dy)),
          manual: true,
        };
        nextMap[item.id] = updated;
        scopeManual[item.id] = updated;
      }
      allManual[drag.scopeKey] = scopeManual;
      this.summaryManualByScope.set(allManual);
      this.summaryPositions.set(nextMap);
      return;
    }

    if (this.summaryResizeState) {
      const rz = this.summaryResizeState;
      const dx = event.clientX - rz.startClientX;
      const dy = event.clientY - rz.startClientY;
      if (Math.hypot(dx, dy) > 2) {
        rz.moved = true;
      }
      if (!rz.moved) return;

      const boardW = this.summaryFreeBoardRef?.nativeElement.clientWidth ?? 900;
      const existing = this.summaryPositions()[rz.id] ?? { x: 16, y: 16 };
      const maxW = Math.max(120, boardW - existing.x - 12);
      const nextW = Math.round(Math.max(90, Math.min(maxW, rz.origW + dx)));
      const nextH = Math.round(Math.max(32, Math.min(900, rz.origH + dy)));
      const updated: SummaryItemPos = {
        ...existing,
        w: nextW,
        h: nextH,
        manual: true,
        resized: true,
      };
      const allManual = { ...this.summaryManualByScope() };
      allManual[rz.scopeKey] = {
        ...(allManual[rz.scopeKey] ?? {}),
        [rz.id]: updated,
      };
      this.summaryManualByScope.set(allManual);
      this.summaryPositions.set({
        ...this.summaryPositions(),
        [rz.id]: updated,
      });
      return;
    }

    // 1. Resizing a Free Text box on the PDF
    if (this.freeTextResizeState) {
      const rz = this.freeTextResizeState;
      const stageEl = this.findStageElement(rz.pageNumber);
      if (!stageEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      const dxPx = event.clientX - rz.startClientX;
      const dyPx = event.clientY - rz.startClientY;
      if (Math.hypot(dxPx, dyPx) > 2) {
        rz.moved = true;
      }
      if (!rz.moved) return;

      const nextW = Number(
        Math.max(0.08, Math.min(0.85, rz.origWidthNorm + dxPx / stageRect.width)).toFixed(4),
      );
      const nextH = Number(
        Math.max(0.025, Math.min(0.65, rz.origHeightNorm + dyPx / stageRect.height)).toFixed(4),
      );

      this.annotations.set(
        this.annotations().map((item) => {
          if (item.id !== rz.ann.id) return item;
          const isFreeText = item.noteFormatJson?.kind === 'free_text';
          const nextFormat: NoteFormatConfig = {
            ...(item.noteFormatJson ?? {}),
            ...(isFreeText ? { kind: 'free_text' } : {}),
            boxWidth: nextW,
            boxHeight: nextH,
          };
          const keepAnchorRects = !isFreeText && this.hasAnchoredHighlight(item);
          const nextRects = keepAnchorRects
            ? item.rectsJson
            : (item.rectsJson ?? []).map((r, idx) =>
                idx === 0 ? { ...r, width: nextW, height: nextH } : r,
              );
          return { ...item, noteFormatJson: nextFormat, rectsJson: nextRects };
        }),
      );
      return;
    }

    // 2. Dragging decoupled Note Card or Free Text (NEVER moves the text highlight!)
    if (this.noteCardDragState) {
      const drag = this.noteCardDragState;
      const stageEl = this.findStageElement(drag.pageNumber);
      if (!stageEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      const dxPx = event.clientX - drag.startClientX;
      const dyPx = event.clientY - drag.startClientY;
      if (Math.hypot(dxPx, dyPx) > 3) {
        drag.moved = true;
      }
      if (!drag.moved) return;

      const nextX = Number(
        this.clamp01(Math.min(0.92, Math.max(0.01, drag.origPos.x + dxPx / stageRect.width))).toFixed(4),
      );
      const nextY = Number(
        this.clamp01(Math.min(0.95, Math.max(0.01, drag.origPos.y + dyPx / stageRect.height))).toFixed(4),
      );

      const dragId = drag.ann.id;
      this.annotations.set(
        this.annotations().map((item) => {
          if (item.id !== dragId) return item;
          const nextFormat: NoteFormatConfig = {
            ...(item.noteFormatJson ?? {}),
            notePos: { x: nextX, y: nextY },
          };
          // For independent free_note/free_text (no text highlight), keep rectsJson synced with card pos too
          const isAnchored = this.hasAnchoredHighlight(item);
          const nextRects = isAnchored
            ? item.rectsJson
            : (item.rectsJson ?? [{ x: nextX, y: nextY, width: 0.22, height: 0.06 }]).map((r, idx) =>
                idx === 0 ? { ...r, x: nextX, y: nextY } : r,
              );
          return { ...item, noteFormatJson: nextFormat, rectsJson: nextRects };
        }),
      );
      return;
    }

    // 2. Resizing a Drawing or Geometric Shape (both imported /AP drawings and new Nodaria shapes!)
    if (this.drawingResizeState) {
      const rz = this.drawingResizeState;
      const stageEl = this.findStageElement(rz.pageNumber);
      if (!stageEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      const dxPx = event.clientX - rz.startClientX;
      const dyPx = event.clientY - rz.startClientY;
      if (Math.hypot(dxPx, dyPx) > 2) {
        rz.moved = true;
      }
      if (!rz.moved) return;

      const nextW = Number(
        Math.max(0.015, Math.min(1 - rz.origBox.x, rz.origBox.width + dxPx / stageRect.width)).toFixed(4),
      );
      const nextH = Number(
        Math.max(0.012, Math.min(1 - rz.origBox.y, rz.origBox.height + dyPx / stageRect.height)).toFixed(4),
      );
      const nextBox: PdfAnnotationRect = {
        x: rz.origBox.x,
        y: rz.origBox.y,
        width: nextW,
        height: nextH,
      };

      const scaleX = rz.origBox.width > 1e-5 ? nextW / rz.origBox.width : 1;
      const scaleY = rz.origBox.height > 1e-5 ? nextH / rz.origBox.height : 1;

      // Capture immutable original box for /AP vectorOps affine transform
      const baseOrigBox: PdfAnnotationRect = rz.origDrawing.origBox ?? {
        x: Number((rz.origBox.x - (rz.origDrawing.offsetX ?? 0)).toFixed(4)),
        y: Number((rz.origBox.y - (rz.origDrawing.offsetY ?? 0)).toFixed(4)),
        width: rz.origBox.width,
        height: rz.origBox.height,
      };

      const resizedDrawing: PdfDrawingData = {
        ...rz.origDrawing,
        origBox: baseOrigBox,
        ...(rz.origDrawing.strokes
          ? {
              strokes: rz.origDrawing.strokes.map((stroke) =>
                stroke.map(
                  ([px, py]) =>
                    [
                      Number(this.clamp01(rz.origBox.x + (px - rz.origBox.x) * scaleX).toFixed(4)),
                      Number(this.clamp01(rz.origBox.y + (py - rz.origBox.y) * scaleY).toFixed(4)),
                    ] as [number, number],
                ),
              ),
            }
          : {}),
      };

      this.annotations.set(
        this.annotations().map((item) =>
          item.id === rz.ann.id
            ? {
                ...item,
                rectsJson: [nextBox],
                noteFormatJson: {
                  ...(item.noteFormatJson ?? {}),
                  kind: 'drawing',
                  drawing: resizedDrawing,
                },
              }
            : item,
        ),
      );
      return;
    }

    // 2b. Dragging a standalone Diagram Box or Drawing/Shape
    if (this.boxDragState) {
      const drag = this.boxDragState;
      const stageEl = this.findStageElement(drag.pageNumber);
      if (!stageEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      const dxPx = event.clientX - drag.startClientX;
      const dyPx = event.clientY - drag.startClientY;
      if (Math.hypot(dxPx, dyPx) > 3) {
        drag.moved = true;
      }
      if (!drag.moved) return;

      const dxNorm = dxPx / stageRect.width;
      const dyNorm = dyPx / stageRect.height;

      // Clamp delta against bounding box so strokes & box stay aligned inside page bounds
      const refRect = drag.origRects[0];
      const clampedDx = Math.min(1 - refRect.width - refRect.x, Math.max(-refRect.x, dxNorm));
      const clampedDy = Math.min(1 - refRect.height - refRect.y, Math.max(-refRect.y, dyNorm));

      const movedRects: PdfAnnotationRect[] = drag.origRects.map((r) => ({
        x: Number(this.clamp01(Math.min(1 - r.width, Math.max(0, r.x + clampedDx))).toFixed(4)),
        y: Number(this.clamp01(Math.min(1 - r.height, Math.max(0, r.y + clampedDy))).toFixed(4)),
        width: r.width,
        height: r.height,
      }));

      const movedDrawing: PdfDrawingData | null | undefined = drag.origDrawing
        ? {
            ...drag.origDrawing,
            offsetX: Number(((drag.origDrawing.offsetX ?? 0) + clampedDx).toFixed(4)),
            offsetY: Number(((drag.origDrawing.offsetY ?? 0) + clampedDy).toFixed(4)),
            ...(drag.origDrawing.strokes
              ? {
                  strokes: drag.origDrawing.strokes.map((stroke) =>
                    stroke.map(
                      ([px, py]) =>
                        [
                          Number(this.clamp01(px + clampedDx).toFixed(4)),
                          Number(this.clamp01(py + clampedDy).toFixed(4)),
                        ] as [number, number],
                    ),
                  ),
                }
              : {}),
          }
        : undefined;

      this.annotations.set(
        this.annotations().map((item) => {
          if (item.id !== drag.ann.id) return item;
          if (movedDrawing) {
            return {
              ...item,
              rectsJson: movedRects,
              noteFormatJson: {
                ...(item.noteFormatJson ?? {}),
                kind: 'drawing',
                drawing: movedDrawing,
              },
            };
          }
          return { ...item, rectsJson: movedRects };
        }),
      );
    }
  }

  @HostListener('window:mouseup')
  onWindowMouseUp(): void {
    if (this.bookmarksResizeState) {
      this.bookmarksResizeState = null;
      this.saveCurrentViewPrefs();
      return;
    }

    if (this.trayMarqueeState) {
      const wasActive = this.trayMarqueeState.active;
      this.trayMarqueeState = null;
      this.trayMarqueeRect.set(null);
      if (wasActive) {
        this.suppressNextTrayClearClick = true;
        setTimeout(() => (this.suppressNextTrayClearClick = false), 80);
      }
      return;
    }

    if (this.pdfMarqueeState) {
      const wasMoved = this.pdfMarqueeState.moved;
      this.pdfMarqueeState = null;
      this.pdfMarqueeBox.set(null);
      this.pdfMarqueePage.set(null);
      if (wasMoved) {
        this.suppressNextStageClick = true;
        setTimeout(() => (this.suppressNextStageClick = false), 80);
      }
      return;
    }

    if (this.trayHeightResizeState) {
      const rz = this.trayHeightResizeState;
      this.trayHeightResizeState = null;
      if (rz.moved) {
        this.saveCurrentViewPrefs();
      }
      return;
    }

    if (this.summaryDragState) {
      const drag = this.summaryDragState;
      this.summaryDragState = null;
      this.draggingSummaryId.set(null);
      if (drag.moved) {
        this.suppressNextSummaryClick = true;
        setTimeout(() => (this.suppressNextSummaryClick = false), 50);
        this.pushPdfUndo({
          kind: 'summary_layout',
          scopeKey: drag.scopeKey,
          prevManual: drag.prevManualSnapshot,
          label: 'ubicación en resumen',
        });
        this.syncCustomTrayOrderFromSummaryPositions(
          drag.startedFromNonCustom ? drag.baseOrderedIds : undefined,
        );
        this.traySortMode.set('custom');
        this.saveCurrentViewPrefs();
        this.scheduleSummaryDomPack(0);
      }
      return;
    }

    if (this.summaryResizeState) {
      const rz = this.summaryResizeState;
      this.summaryResizeState = null;
      this.draggingSummaryId.set(null);
      if (rz.moved) {
        this.suppressNextSummaryClick = true;
        setTimeout(() => (this.suppressNextSummaryClick = false), 50);
        this.pushPdfUndo({
          kind: 'summary_layout',
          scopeKey: rz.scopeKey,
          prevManual: rz.prevManualSnapshot,
          label: 'tamaño en resumen',
        });
        this.saveCurrentViewPrefs();
        this.scheduleSummaryDomPack(0);
      }
      return;
    }

    if (this.freeTextResizeState) {
      const rz = this.freeTextResizeState;
      this.freeTextResizeState = null;
      this.draggingNoteId.set(null);
      if (!rz.moved) return;

      const updatedLocal = this.annotations().find((a) => a.id === rz.ann.id);
      if (!updatedLocal) return;

      if (updatedLocal.externalUid?.startsWith('pdfext:')) {
        this.registerExternalDeletionIfNeeded(rz.ann);
      }
      const nextExternalUid = updatedLocal.externalUid?.startsWith('pdfext:')
        ? null
        : updatedLocal.externalUid;

      if (updatedLocal.id.startsWith('local-')) {
        this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(rz.ann), label: 'tamaño de texto libre' });
        this.setAnnotationsAndBroadcast(this.annotations());
        this.unsavedPdfChanges.update((c) => c + 1);
        return;
      }

      this.annotationApi
        .updateAnnotation(updatedLocal.id, {
          rectsJson: updatedLocal.rectsJson ?? undefined,
          noteFormatJson: updatedLocal.noteFormatJson ?? null,
          externalUid: nextExternalUid ?? null,
        })
        .subscribe({
          next: (saved) => {
            this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(rz.ann), label: 'tamaño de texto libre' });
            this.setAnnotationsAndBroadcast(
              this.annotations().map((item) => (item.id === saved.id ? saved : item)),
            );
            this.unsavedPdfChanges.update((c) => c + 1);
          },
        });
      return;
    }

    if (this.noteCardDragState) {
      const drag = this.noteCardDragState;
      this.noteCardDragState = null;
      this.draggingNoteId.set(null);

      if (!drag.moved) return;

      const updatedLocal = this.annotations().find((a) => a.id === drag.ann.id);
      if (!updatedLocal) return;

      // If this was an external PDF note/free_text that was moved, retire its old external copy on save
      if (updatedLocal.externalUid?.startsWith('pdfext:')) {
        this.registerExternalDeletionIfNeeded(drag.ann);
      }
      const nextExternalUid = updatedLocal.externalUid?.startsWith('pdfext:')
        ? null
        : updatedLocal.externalUid;

      if (updatedLocal.id.startsWith('local-')) {
        this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(drag.ann), label: 'ubicación' });
        this.setAnnotationsAndBroadcast(this.annotations());
        this.unsavedPdfChanges.update((c) => c + 1);
        return;
      }

      this.annotationApi
        .updateAnnotation(updatedLocal.id, {
          rectsJson: updatedLocal.rectsJson ?? undefined,
          noteFormatJson: updatedLocal.noteFormatJson ?? null,
          externalUid: nextExternalUid ?? null,
        })
        .subscribe({
          next: (saved) => {
            this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(drag.ann), label: 'ubicación' });
            const nextList = this.annotations().map((item) =>
              item.id === saved.id ? saved : item,
            );
            this.setAnnotationsAndBroadcast(nextList);
            this.unsavedPdfChanges.update((c) => c + 1);
          },
          error: () => {
            this.errorMessage.set('No se pudo guardar la nueva ubicación.');
          },
        });
      return;
    }

    if (this.eraserLastPoint) {
      void this.finishActiveEraser();
      return;
    }

    if (this.activeDrawPreview()) {
      const dp = this.activeDrawPreview()!;
      void this.finishActiveDrawing(dp.pageNumber);
      return;
    }

    if (this.drawingResizeState) {
      const rz = this.drawingResizeState;
      this.drawingResizeState = null;
      this.draggingNoteId.set(null);
      if (!rz.moved) return;

      const updatedLocal = this.annotations().find((a) => a.id === rz.ann.id);
      if (!updatedLocal || !updatedLocal.rectsJson) return;

      if (updatedLocal.externalUid?.startsWith('pdfext:')) {
        this.registerExternalDeletionIfNeeded(rz.ann);
      }
      const nextExternalUid = updatedLocal.externalUid?.startsWith('pdfext:')
        ? null
        : updatedLocal.externalUid;

      if (updatedLocal.id.startsWith('local-')) {
        this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(rz.ann), label: 'tamaño de dibujo' });
        this.setAnnotationsAndBroadcast(this.annotations());
        this.unsavedPdfChanges.update((c) => c + 1);
        return;
      }

      this.annotationApi
        .updateAnnotation(updatedLocal.id, {
          rectsJson: updatedLocal.rectsJson,
          externalUid: nextExternalUid ?? null,
          noteFormatJson: updatedLocal.noteFormatJson ?? null,
        })
        .subscribe({
          next: (saved) => {
            this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(rz.ann), label: 'tamaño de dibujo' });
            const nextList = this.annotations().map((item) =>
              item.id === saved.id ? saved : item,
            );
            this.setAnnotationsAndBroadcast(nextList);
            this.unsavedPdfChanges.update((c) => c + 1);
          },
          error: () => {
            this.errorMessage.set('No se pudo guardar el nuevo tamaño del dibujo.');
          },
        });
      return;
    }

    if (this.boxDragState) {
      const drag = this.boxDragState;
      this.boxDragState = null;
      this.draggingNoteId.set(null);
      if (!drag.moved) return;

      const updatedLocal = this.annotations().find((a) => a.id === drag.ann.id);
      if (!updatedLocal || !updatedLocal.rectsJson) return;

      if (updatedLocal.externalUid?.startsWith('pdfext:')) {
        this.registerExternalDeletionIfNeeded(drag.ann);
      }
      const nextExternalUid = updatedLocal.externalUid?.startsWith('pdfext:')
        ? null
        : updatedLocal.externalUid;

      if (updatedLocal.id.startsWith('local-')) {
        this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(drag.ann), label: 'ubicación' });
        this.setAnnotationsAndBroadcast(this.annotations());
        this.unsavedPdfChanges.update((c) => c + 1);
        return;
      }

      this.annotationApi
        .updateAnnotation(updatedLocal.id, {
          rectsJson: updatedLocal.rectsJson,
          externalUid: nextExternalUid ?? null,
          ...(updatedLocal.noteFormatJson?.kind === 'drawing'
            ? { noteFormatJson: updatedLocal.noteFormatJson }
            : {}),
        })
        .subscribe({
          next: (saved) => {
            this.pushPdfUndo({ kind: 'update', before: this.cloneAnn(drag.ann), label: 'ubicación' });
            const nextList = this.annotations().map((item) =>
              item.id === saved.id ? saved : item,
            );
            this.setAnnotationsAndBroadcast(nextList);
            this.unsavedPdfChanges.update((c) => c + 1);
          },
          error: () => {
            this.errorMessage.set('No se pudo guardar la nueva ubicación.');
          },
        });
    }
  }

  pdfContent(): PdfDocumentContent {
    return this.block.contentJson as PdfDocumentContent;
  }

  ngAfterViewInit(): void {
    if (typeof ResizeObserver !== 'undefined' && this.canvasScrollRef) {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.pdfDoc || !this.fitWidth()) {
          return;
        }
        if (this.resizeTimer) {
          clearTimeout(this.resizeTimer);
        }
        this.resizeTimer = setTimeout(() => {
          this.ngZone.run(() => {
            void this.renderVisiblePages();
          });
        }, 120);
      });
      this.resizeObserver.observe(this.canvasScrollRef.nativeElement);
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['block'] && this.block) {
      const content = this.pdfContent();
      const incomingAnns = this.block.annotations ?? [];
      this.annotations.set(incomingAnns);
      this.studyLink.setBlockAnnotations(this.block.id, incomingAnns);
      this.studyLink.reportPdfPage(this.block.id, this.currentPage());
      this.totalPages.set(content.totalPages || 1);

      if (this.loadedBlockId !== this.block.id) {
        this.loadedBlockId = this.block.id;
        this.autoImportedPages.clear();
        this.scannedDocumentPages.clear();
        this.pageSearchTextCache.clear();
        this.searchRunId += 1;
        this.searchMatches.set([]);
        this.searchScanning.set(false);
        this.scanRunId += 1;
        this.scanProgress.set(null);
        this.touchedPages.clear();
        this.needsRepairNotice.set(false);
        this.unsavedPdfChanges.set(0);
        this.clearPdfUndoStack();
        this.ghostOrigin.set(null);
        this.trayRenderLimit.set(60);
        this.loadSavedGroupsForBlock(this.block.id);
        this.loadCustomTrayOrderForBlock(this.block.id);

        // Restore ALL saved per-PDF preferences (zoom, 1/2 pages, lastPage, tray visibility, scope, grouping, view mode, card sizes, deleted external UIDs)
        const savedPrefs = this.pdfViewPrefs.getPrefs(this.getPdfPrefKeys());
        const mergedDeleted = Array.from(
          new Set([
            ...(content.deletedExternalUids ?? []),
            ...(savedPrefs?.deletedExternalUids ?? []),
          ]),
        );
        this.deletedExternalUids.set(mergedDeleted);

        if (savedPrefs) {
          this.pageLayout.set(savedPrefs.pageLayout);
          this.fitWidth.set(savedPrefs.fitWidth);
          if (!savedPrefs.fitWidth) {
            this.scale.set(savedPrefs.scale);
            this.zoomInput.set(Math.round(savedPrefs.scale * 100));
          }
          if (typeof savedPrefs.showAnnotationsTray === 'boolean') {
            this.showAnnotationsTray.set(savedPrefs.showAnnotationsTray);
          }
          if (typeof savedPrefs.trayBodyHeightPx === 'number' && savedPrefs.trayBodyHeightPx >= 100) {
            this.trayBodyHeightPx.set(Math.round(savedPrefs.trayBodyHeightPx));
          } else {
            this.trayBodyHeightPx.set(null);
          }
          if (savedPrefs.trayScope) {
            this.trayScope.set(savedPrefs.trayScope);
          }
          if (savedPrefs.trayGroupBy) {
            this.trayGroupBy.set(savedPrefs.trayGroupBy);
          }
          if (savedPrefs.activeGroupFilter) {
            this.activeGroupFilter.set(savedPrefs.activeGroupFilter);
          }
          if (savedPrefs.trayViewMode) {
            this.trayViewMode.set(savedPrefs.trayViewMode);
          }
          if (savedPrefs.traySortMode) {
            this.traySortMode.set(savedPrefs.traySortMode);
          } else {
            this.traySortMode.set(this.customTrayOrder().length > 0 ? 'custom' : 'pdf');
          }
          if (typeof savedPrefs.showTrayMetadata === 'boolean') {
            this.showTrayMetadata.set(savedPrefs.showTrayMetadata);
          }
          if (savedPrefs.summaryFontSize) {
            this.summaryFontSize.set(savedPrefs.summaryFontSize);
          }
          if (typeof savedPrefs.summaryFreeLayout === 'boolean') {
            this.summaryFreeLayout.set(savedPrefs.summaryFreeLayout);
          }
          if (savedPrefs.summaryManualByScope && typeof savedPrefs.summaryManualByScope === 'object') {
            this.summaryManualByScope.set(savedPrefs.summaryManualByScope);
          } else {
            this.summaryManualByScope.set({});
          }
          if (savedPrefs.cardSizes && typeof savedPrefs.cardSizes === 'object') {
            this.cardSizes.set(savedPrefs.cardSizes);
          }
          if (typeof savedPrefs.showBookmarksPanel === 'boolean') {
            this.showBookmarksPanel.set(savedPrefs.showBookmarksPanel);
            this.hasExplicitBookmarksPanelPref = true;
          } else {
            this.hasExplicitBookmarksPanelPref = false;
          }
          if (savedPrefs.bookmarksDock) {
            this.bookmarksDock.set(savedPrefs.bookmarksDock);
          }
          if (typeof savedPrefs.bookmarksPanelWidth === 'number') {
            this.bookmarksPanelWidth.set(Math.max(180, Math.min(620, savedPrefs.bookmarksPanelWidth)));
          }
          if (typeof savedPrefs.bookmarksPanelHeight === 'number') {
            this.bookmarksPanelHeight.set(Math.max(120, Math.min(520, savedPrefs.bookmarksPanelHeight)));
          }
          if (typeof savedPrefs.bookmarksFontSizePx === 'number') {
            this.bookmarksFontSizePx.set(Math.max(10, Math.min(22, savedPrefs.bookmarksFontSizePx)));
          }
          if (savedPrefs.bookmarksModified && Array.isArray(savedPrefs.customBookmarks)) {
            this.bookmarks.set(savedPrefs.customBookmarks);
            this.bookmarksDirty.set(true);
          } else {
            this.bookmarks.set([]);
            this.bookmarksDirty.set(false);
          }
        } else {
          this.hasExplicitBookmarksPanelPref = false;
          this.showBookmarksPanel.set(false);
          this.bookmarksDock.set('left');
          this.bookmarks.set([]);
          this.bookmarksDirty.set(false);
        }

        this.rangeStartPage.set(savedPrefs?.rangeStartPage ?? 1);
        this.rangeEndPage.set(
          Math.min(content.totalPages || 1, savedPrefs?.rangeEndPage ?? Math.min(content.totalPages || 1, 20)),
        );
        const preferredPage =
          content.lastPage && content.lastPage > 1
            ? content.lastPage
            : (savedPrefs?.lastPage ?? content.lastPage ?? 1);
        const initialPage = Math.max(1, Math.min(preferredPage, content.totalPages || 1));
        this.currentPage.set(initialPage);
        this.pageInput.set(initialPage);
        void this.loadStoredPdf();
      }
    }

    if (
      (changes['jumpToken'] || changes['targetPage']) &&
      this.targetPage !== null &&
      this.jumpToken !== this.lastHandledJumpToken
    ) {
      this.lastHandledJumpToken = this.jumpToken;
      this.goToPage(this.targetPage, true);
    }
  }

  ngOnDestroy(): void {
    if (this.lastPageTimer) {
      clearTimeout(this.lastPageTimer);
    }
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
    }
    if (this.bookmarkHighlightTimer) {
      clearTimeout(this.bookmarkHighlightTimer);
    }
    if (this.newlyCreatedBookmarkTimer) {
      clearTimeout(this.newlyCreatedBookmarkTimer);
    }
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
    }
    if (this.summaryPackRaf !== null) {
      cancelAnimationFrame(this.summaryPackRaf);
      this.summaryPackRaf = null;
    }
    if (this.summaryResizeTimer) {
      clearTimeout(this.summaryResizeTimer);
    }
    this.summaryBoardResizeObserver?.disconnect();
    this.resizeObserver?.disconnect();
    const idKey = this.block?.id ?? 'active';
    this.toast.dismissByKey(`pdf-info-${idKey}`);
    this.toast.dismissByKey(`pdf-error-${idKey}`);
    this.toast.dismissByKey(`pdf-repair-${idKey}`);
    this.cleanupPdfInstance();
  }

  // --- Filtered Page Layers ---
  searchMatchesForPage(pageNumber: number): PdfSearchMatch[] {
    return this.searchMatches().filter((m) => m.pageNumber === pageNumber);
  }

  toggleSearchBar(): void {
    if (this.showSearchBar()) {
      this.closeSearchBar();
    } else {
      this.openSearchBar();
    }
  }

  openSearchBar(): void {
    this.showSearchBar.set(true);
    setTimeout(() => {
      const input = this.pdfSearchInputRef?.nativeElement;
      if (input) {
        input.focus();
        input.select();
      }
    }, 30);
  }

  closeSearchBar(): void {
    this.showSearchBar.set(false);
    this.searchRunId += 1;
    this.searchScanning.set(false);
    this.searchMatches.set([]);
    this.activeSearchMatchIndex.set(0);
    this.pendingScrollToSearchMatchId = null;
  }

  toggleSearchCaseSensitive(): void {
    this.searchCaseSensitive.set(!this.searchCaseSensitive());
    void this.runDocumentSearch(this.searchQuery(), true);
  }

  onSearchQueryChanged(value: string): void {
    this.searchQuery.set(value);
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
    }
    const trimmed = value.trim();
    if (!trimmed) {
      this.searchRunId += 1;
      this.searchScanning.set(false);
      this.searchMatches.set([]);
      this.activeSearchMatchIndex.set(0);
      return;
    }
    this.searchDebounceTimer = setTimeout(() => {
      void this.runDocumentSearch(trimmed, true);
    }, 220);
  }

  onSearchEnter(event: Event): void {
    const keyEv = event as KeyboardEvent;
    keyEv.preventDefault();
    if (this.searchMatches().length === 0 && this.searchQuery().trim()) {
      void this.runDocumentSearch(this.searchQuery().trim(), true);
      return;
    }
    this.stepSearchMatch(keyEv.shiftKey ? -1 : 1);
  }

  stepSearchMatch(delta: -1 | 1): void {
    const list = this.searchMatches();
    if (list.length === 0) return;
    const nextIdx = (this.activeSearchMatchIndex() + delta + list.length) % list.length;
    this.activeSearchMatchIndex.set(nextIdx);
    this.focusSearchMatch(list[nextIdx]);
  }

  private focusSearchMatch(match: PdfSearchMatch): void {
    const alreadyVisible = this.visiblePageSlots().some((s) => s.pageNumber === match.pageNumber);
    if (alreadyVisible) {
      this.scrollSearchMatchIntoView(match.id);
    } else {
      this.pendingScrollToSearchMatchId = match.id;
      this.goToPage(match.pageNumber, true);
    }
  }

  private scrollSearchMatchIntoView(matchId: string): void {
    setTimeout(() => {
      const el = this.pagesHostRef?.nativeElement.querySelector<HTMLElement>(
        `[data-search-match="${matchId}"]`,
      );
      el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }, 70);
  }

  private async runDocumentSearch(rawQuery: string, autoJumpToFirst: boolean): Promise<void> {
    if (!this.pdfDoc) return;
    const query = rawQuery.replace(/\s+/g, ' ').trim();
    if (!query) return;

    const runId = ++this.searchRunId;
    const caseSensitive = this.searchCaseSensitive();
    const total = this.pdfDoc.numPages;

    this.searchMatches.set([]);
    this.activeSearchMatchIndex.set(0);
    this.searchScanning.set(true);
    this.searchScanPage.set(0);

    const allMatches: PdfSearchMatch[] = [];
    let jumpedToFirst = false;

    const startPage = Math.max(1, Math.min(this.currentPage(), total));
    const pageOrder: number[] = [];
    for (let p = startPage; p <= total; p += 1) pageOrder.push(p);
    for (let p = 1; p < startPage; p += 1) pageOrder.push(p);

    try {
      for (let i = 0; i < pageOrder.length; i += 1) {
        if (runId !== this.searchRunId || !this.pdfDoc) return;
        const pageNum = pageOrder[i];

        let items = this.pageSearchTextCache.get(pageNum);
        if (!items) {
          try {
            const page = await this.pdfDoc.getPage(pageNum);
            if (runId !== this.searchRunId) return;
            items = await this.interop.extractPageTextItemsForSearch(page);
            this.pageSearchTextCache.set(pageNum, items);
          } catch {
            items = [];
          }
        }

        const pageHits = this.interop.findMatchesInPageTextItems(
          items,
          pageNum,
          query,
          caseSensitive,
        );
        if (pageHits.length > 0) {
          allMatches.push(...pageHits);
          const sorted = [...allMatches].sort((a, b) => a.pageNumber - b.pageNumber);
          this.searchMatches.set(sorted);

          if (autoJumpToFirst && !jumpedToFirst) {
            jumpedToFirst = true;
            const firstHit = pageHits[0];
            const firstIdx = sorted.findIndex((m) => m.id === firstHit.id);
            this.activeSearchMatchIndex.set(Math.max(0, firstIdx));
            this.focusSearchMatch(firstHit);
          }
        }

        if ((i + 1) % 6 === 0 || i === pageOrder.length - 1) {
          this.searchScanPage.set(i + 1);
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    } finally {
      if (runId === this.searchRunId) {
        this.searchScanning.set(false);
      }
    }
  }

  textMarkupAnnotationsForPage(pageNumber: number): TextAnnotation[] {
    return this.annotations().filter(
      (ann) =>
        ann.pageNumber === pageNumber &&
        ann.annotationType !== 'note' &&
        ann.noteFormatJson?.kind !== 'drawing',
    );
  }

  drawingAnnotationsForPage(pageNumber: number): TextAnnotation[] {
    return this.annotations().filter(
      (ann) =>
        ann.pageNumber === pageNumber &&
        ann.noteFormatJson?.kind === 'drawing' &&
        Boolean(ann.noteFormatJson?.drawing),
    );
  }

  externalDrawingsForPage(pageNumber: number): ExternalPdfAnnotation[] {
    return this.externalAnnotationsForPage(pageNumber).filter((ext) => Boolean(ext.drawingData));
  }

  externalNonDrawingAnnotationsForPage(pageNumber: number): ExternalPdfAnnotation[] {
    return this.externalAnnotationsForPage(pageNumber).filter((ext) => !ext.drawingData);
  }

  getDrawingStrokePx(drawing: PdfDrawingData, pageWidthPx: number): number {
    return this.getDrawingStrokePxFromNorm(drawing.strokeWidthNorm, pageWidthPx);
  }

  getDrawingStrokePxFromNorm(strokeWidthNorm: number, pageWidthPx: number): number {
    return Number(Math.max(1.5, Math.min(18, strokeWidthNorm * pageWidthPx)).toFixed(2));
  }

  getDrawingTranslateTransform(drawing: PdfDrawingData): string | null {
    const dx = (drawing.offsetX ?? 0) * 1000;
    const dy = (drawing.offsetY ?? 0) * 1000;
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) return null;
    return `translate(${dx.toFixed(1)} ${dy.toFixed(1)})`;
  }

  /**
   * Computes exact SVG affine transform for /AP vectorOps supporting BOTH drag-move AND resize!
   */
  getDrawingSvgTransform(
    drawing: PdfDrawingData,
    currentBox?: PdfAnnotationRect,
  ): string | null {
    const orig = drawing.origBox;
    if (orig && currentBox && orig.width > 1e-5 && orig.height > 1e-5) {
      const sx = currentBox.width / orig.width;
      const sy = currentBox.height / orig.height;
      const cx = currentBox.x * 1000;
      const cy = currentBox.y * 1000;
      const ox = orig.x * 1000;
      const oy = orig.y * 1000;
      return `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(${(-ox).toFixed(1)} ${(-oy).toFixed(1)})`;
    }
    return this.getDrawingTranslateTransform(drawing);
  }

  buildLiveInkPath(points: Array<[number, number]>, pageW: number, pageH: number): string {
    if (points.length < 2) return '';
    return points
      .map(
        ([x, y], idx) =>
          `${idx === 0 ? 'M' : 'L'}${(x * pageW).toFixed(1)} ${(y * pageH).toFixed(1)}`,
      )
      .join(' ');
  }

  buildRectFromEndpoints(
    start: [number, number],
    end: [number, number],
  ): PdfAnnotationRect {
    const x = Math.min(start[0], end[0]);
    const y = Math.min(start[1], end[1]);
    return {
      x,
      y,
      width: Math.max(0.002, Math.abs(end[0] - start[0])),
      height: Math.max(0.002, Math.abs(end[1] - start[1])),
    };
  }

  buildLiveArrowHead(
    start: [number, number],
    end: [number, number],
    pageW: number,
    pageH: number,
    strokeW: number,
  ): string | null {
    const x1 = start[0] * pageW;
    const y1 = start[1] * pageH;
    const x2 = end[0] * pageW;
    const y2 = end[1] * pageH;
    if (Math.hypot(x2 - x1, y2 - y1) < 6) return null;
    const arrowSize = Math.max(9, Math.min(20, strokeW * 3.8));
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const spread = Math.PI / 6.5;
    const lx = x2 - arrowSize * Math.cos(angle - spread);
    const ly = y2 - arrowSize * Math.sin(angle - spread);
    const rx = x2 - arrowSize * Math.cos(angle + spread);
    const ry = y2 - arrowSize * Math.sin(angle + spread);
    return `M${lx.toFixed(1)} ${ly.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)} L${rx.toFixed(1)} ${ry.toFixed(1)}`;
  }

  startResizingDrawing(
    event: MouseEvent,
    ann: TextAnnotation,
    pageNumber: number,
  ): void {
    if (event.button !== 0 || this.isPanActive()) return;
    const origBox = ann.rectsJson?.[0];
    const origDrawing = ann.noteFormatJson?.drawing;
    if (!origBox || !origDrawing) return;

    event.stopPropagation();
    event.preventDefault();
    this.closeContextMenu();
    this.overlapPicker.set(null);

    this.draggingNoteId.set(ann.id);
    this.drawingResizeState = {
      ann,
      pageNumber,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origBox: { ...origBox },
      origDrawing: {
        ...origDrawing,
        ...(origDrawing.strokes
          ? {
              strokes: origDrawing.strokes.map((s) =>
                s.map(([x, y]) => [x, y] as [number, number]),
              ),
            }
          : {}),
      },
      moved: false,
    };
  }

  updateDrawingStyle(
    ann: TextAnnotation,
    patch: Partial<Pick<PdfDrawingData, 'strokeWidthNorm' | 'dashed' | 'fillColorHex' | 'lineEndings' | 'opacity'>>,
  ): void {
    const existing = ann.noteFormatJson?.drawing;
    if (!existing) return;
    const before = this.cloneAnn(ann);
    if (ann.externalUid?.startsWith('pdfext:')) {
      this.registerExternalDeletionIfNeeded(ann);
    }
    const nextExternalUid = ann.externalUid?.startsWith('pdfext:') ? null : ann.externalUid;
    const nextDrawing: PdfDrawingData = {
      ...existing,
      ...patch,
      styleOverridden: true,
    };
    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      kind: 'drawing',
      drawing: nextDrawing,
    };

    if (ann.id.startsWith('local-')) {
      const updated: TextAnnotation = {
        ...ann,
        externalUid: nextExternalUid,
        noteFormatJson: nextFormat,
      };
      this.pushPdfUndo({ kind: 'update', before, label: 'estilo de dibujo' });
      this.setAnnotationsAndBroadcast(
        this.annotations().map((item) => (item.id === updated.id ? updated : item)),
      );
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi
      .updateAnnotation(ann.id, {
        externalUid: nextExternalUid ?? null,
        noteFormatJson: nextFormat,
      })
      .subscribe({
        next: (saved) => {
          this.pushPdfUndo({ kind: 'update', before, label: 'estilo de dibujo' });
          this.setAnnotationsAndBroadcast(
            this.annotations().map((item) => (item.id === saved.id ? saved : item)),
          );
          this.unsavedPdfChanges.update((c) => c + 1);
        },
        error: () => {
          this.errorMessage.set('No se pudo actualizar el estilo del dibujo.');
        },
      });
  }

  buildDrawingThumbViewBox(ann: TextAnnotation): string {
    const box = ann.rectsJson?.[0];
    if (!box) return '0 0 1000 1000';
    const padX = Math.max(8, box.width * 1000 * 0.14);
    const padY = Math.max(8, box.height * 1000 * 0.14);
    const vx = Math.max(0, box.x * 1000 - padX);
    const vy = Math.max(0, box.y * 1000 - padY);
    const vw = Math.max(20, box.width * 1000 + padX * 2);
    const vh = Math.max(20, box.height * 1000 + padY * 2);
    return `${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`;
  }

  buildDrawingSvgPath(drawing: PdfDrawingData, pageW: number, pageH: number): string {
    const strokes = drawing.strokes ?? [];
    const segments: string[] = [];
    for (const stroke of strokes) {
      if (stroke.length < 2) continue;
      const parts = stroke.map(
        ([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${(x * pageW).toFixed(1)} ${(y * pageH).toFixed(1)}`,
      );
      segments.push(parts.join(' '));
    }
    return segments.join(' ');
  }

  buildDrawingSvgPoints(drawing: PdfDrawingData, pageW: number, pageH: number): string {
    const pts = drawing.strokes?.[0] ?? [];
    return pts.map(([x, y]) => `${(x * pageW).toFixed(1)},${(y * pageH).toFixed(1)}`).join(' ');
  }

  buildDrawingArrowPath(drawing: PdfDrawingData, pageW: number, pageH: number): string | null {
    const endings = drawing.lineEndings;
    const pts = drawing.strokes?.[0];
    if (!endings || !pts || pts.length < 2) return null;

    const arrowSize = Math.max(8, Math.min(18, this.getDrawingStrokePx(drawing, pageW) * 3.8));
    const paths: string[] = [];

    const addHead = (tipX: number, tipY: number, fromX: number, fromY: number, style: string) => {
      if (!/Arrow/i.test(style)) return;
      const angle = Math.atan2(tipY - fromY, tipX - fromX);
      const spread = Math.PI / 6.5;
      const lx = tipX - arrowSize * Math.cos(angle - spread);
      const ly = tipY - arrowSize * Math.sin(angle - spread);
      const rx = tipX - arrowSize * Math.cos(angle + spread);
      const ry = tipY - arrowSize * Math.sin(angle + spread);
      paths.push(
        `M${lx.toFixed(1)} ${ly.toFixed(1)} L${tipX.toFixed(1)} ${tipY.toFixed(1)} L${rx.toFixed(1)} ${ry.toFixed(1)}`,
      );
    };

    const p0 = pts[0];
    const p1 = pts[1];
    addHead(p0[0] * pageW, p0[1] * pageH, p1[0] * pageW, p1[1] * pageH, endings[0] || '');

    const pLast = pts[pts.length - 1];
    const pPrev = pts[pts.length - 2];
    addHead(
      pLast[0] * pageW,
      pLast[1] * pageH,
      pPrev[0] * pageW,
      pPrev[1] * pageH,
      endings[1] || '',
    );

    return paths.length > 0 ? paths.join(' ') : null;
  }

  buildDrawingThumbPath(ann: TextAnnotation): string {
    const drawing = ann.noteFormatJson?.drawing;
    const strokes = drawing?.strokes ?? [];
    if (strokes.length === 0) return '';
    const box = ann.rectsJson?.[0];
    const minX = box ? box.x : 0;
    const minY = box ? box.y : 0;
    const w = Math.max(0.005, box ? box.width : 1);
    const h = Math.max(0.005, box ? box.height : 1);
    const padX = 6;
    const padY = 4;
    const innerW = 68 - padX * 2;
    const innerH = 34 - padY * 2;

    const segments: string[] = [];
    for (const stroke of strokes) {
      if (stroke.length < 2) continue;
      const parts = stroke.map(([x, y], idx) => {
        const tx = padX + this.clamp01((x - minX) / w) * innerW;
        const ty = padY + this.clamp01((y - minY) / h) * innerH;
        return `${idx === 0 ? 'M' : 'L'}${tx.toFixed(1)} ${ty.toFixed(1)}`;
      });
      segments.push(parts.join(' '));
    }
    return segments.join(' ');
  }

  buildDrawingThumbPoints(ann: TextAnnotation): string {
    const pts = ann.noteFormatJson?.drawing?.strokes?.[0] ?? [];
    if (pts.length === 0) return '';
    const box = ann.rectsJson?.[0];
    const minX = box ? box.x : 0;
    const minY = box ? box.y : 0;
    const w = Math.max(0.005, box ? box.width : 1);
    const h = Math.max(0.005, box ? box.height : 1);
    return pts
      .map(([x, y]) => {
        const tx = 6 + this.clamp01((x - minX) / w) * 56;
        const ty = 4 + this.clamp01((y - minY) / h) * 26;
        return `${tx.toFixed(1)},${ty.toFixed(1)}`;
      })
      .join(' ');
  }

  noteAnnotationsForPage(pageNumber: number): TextAnnotation[] {
    return this.annotations().filter(
      (ann) =>
        ann.pageNumber === pageNumber &&
        ann.annotationType === 'note' &&
        ann.noteFormatJson?.kind !== 'free_text',
    );
  }

  freeTextAnnotationsForPage(pageNumber: number): TextAnnotation[] {
    return this.annotations().filter(
      (ann) =>
        ann.pageNumber === pageNumber &&
        ann.annotationType === 'note' &&
        ann.noteFormatJson?.kind === 'free_text',
    );
  }

  externalAnnotationsForPage(pageNumber: number): ExternalPdfAnnotation[] {
    return this.unimportedExternalOnVisiblePages().filter(
      (ext) => ext.pageNumber === pageNumber,
    );
  }

  resolveUnderlineColor(colorHex: string): string {
    return UNDERLINE_COLOR_MAP[colorHex.toUpperCase()] ?? colorHex;
  }

  hasAnchoredHighlight(note: TextAnnotation): boolean {
    if (note.noteFormatJson?.kind === 'free_text' || note.noteFormatJson?.isFreeNote) {
      return false;
    }
    return Boolean(note.selectedText || (note.rectsJson && note.rectsJson.length > 0));
  }

  getNoteCardPosition(ann: TextAnnotation): { x: number; y: number } | null {
    if (ann.noteFormatJson?.notePos) {
      return ann.noteFormatJson.notePos;
    }
    const primary = ann.rectsJson && ann.rectsJson.length > 0 ? ann.rectsJson[0] : null;
    if (!primary) return null;

    // For anchored notes without explicit notePos, place slightly aside so it doesn't cover text!
    if (this.hasAnchoredHighlight(ann)) {
      const rightEdge = primary.x + primary.width + 0.015;
      const x = rightEdge <= 0.72 ? rightEdge : Math.min(0.72, Math.max(0.02, primary.x));
      const y = rightEdge <= 0.72 ? primary.y : Math.min(0.88, primary.y + primary.height + 0.012);
      return { x, y };
    }
    return { x: primary.x, y: primary.y };
  }

  shouldShowNoteConnector(note: TextAnnotation): boolean {
    if (!this.hasAnchoredHighlight(note)) {
      return false;
    }
    return (
      this.selectedAnnotationId() === note.id ||
      this.isAnnotationRelated(note.id) ||
      this.draggingNoteId() === note.id
    );
  }

  getConnectorPoints(
    note: TextAnnotation,
  ): { x1: number; y1: number; x2: number; y2: number } | null {
    const anchor = note.rectsJson && note.rectsJson.length > 0 ? note.rectsJson[0] : null;
    const cardPos = this.getNoteCardPosition(note);
    if (!anchor || !cardPos) return null;

    const anchorCenterX = (anchor.x + anchor.width / 2) * 100;
    const anchorCenterY = (anchor.y + anchor.height / 2) * 100;
    const noteX = (cardPos.x + 0.04) * 100;
    const noteY = (cardPos.y + 0.015) * 100;
    return { x1: anchorCenterX, y1: anchorCenterY, x2: noteX, y2: noteY };
  }

  isAnnotationRelated(annotationId: string): boolean {
    return this.studyLink.relatedAnnotationIds().has(annotationId);
  }

  hasLinkedNode(annotationId: string): boolean {
    return this.studyLink.findNodesForAnnotation(annotationId).length > 0;
  }

  isDraggableBoxAnnotation(ann: TextAnnotation): boolean {
    return (
      ann.annotationType === 'highlight' &&
      !ann.selectedText &&
      Array.isArray(ann.rectsJson) &&
      ann.rectsJson.length === 1 &&
      ann.rectsJson[0].height >= 0.04 &&
      this.toolMode() !== 'text'
    );
  }

  hasPlainContent(html: string): boolean {
    return stripNoteFormatting(html).length > 0;
  }

  canGoNext(): boolean {
    if (this.pageLayout() === 'double') {
      return this.currentPage() + 1 < this.totalPages();
    }
    return this.currentPage() < this.totalPages();
  }

  setPageLayout(layout: 'single' | 'double'): void {
    if (this.pageLayout() === layout) {
      return;
    }
    this.pageLayout.set(layout);
    this.fitWidth.set(true);
    this.saveCurrentViewPrefs();
    this.clearPendingSelection();
    if (this.pdfDoc) {
      void this.renderVisiblePages();
    }
  }

  setToolMode(mode: ViewerToolMode): void {
    this.toolMode.set(mode);
    this.clearPendingSelection();
    if (mode !== 'draw') {
      this.resetEraserState();
    }
  }

  setDrawShape(shape: DrawToolShape): void {
    this.drawShape.set(shape);
    if (shape !== 'eraser') {
      this.resetEraserState();
    }
  }

  private resetEraserState(): void {
    this.eraserLastPoint = null;
    this.eraserCursor.set(null);
    this.eraserPendingIds.set(new Set());
    this.eraserPendingExt.clear();
  }

  clearSelectionAndFocus(): void {
    this.selectedAnnotationId.set(null);
    this.selectedTrayIds.set(new Set());
    this.lastTrayAnchorId.set(null);
    this.ghostOrigin.set(null);
    this.studyLink.clearFocus();
    this.overlapPicker.set(null);
    this.closeContextMenu();
    this.clearPendingSelection();
  }

  // --- Recreate Mark from Node Ghost Origin ---
  recreateMarkFromGhost(ghost: GhostOriginHighlight, type: 'highlight' | 'underline'): void {
    if (ghost.rects.length === 0) return;

    this.annotationApi
      .createAnnotation(this.block.id, {
        annotationType: type,
        colorHex: this.activeColor(),
        pageNumber: ghost.pageNumber,
        rectsJson: ghost.rects,
        selectedText: ghost.nodeLabel,
        noteText: null,
      })
      .subscribe({
        next: (created) => {
          this.pushPdfUndo({ kind: 'create', annotation: this.cloneAnn(created), label: `nuevo ${this.formatAnnotationKind(created).toLowerCase()}` });
          const updated = this.mergeAnnotationIntoList(this.annotations(), created);
          this.setAnnotationsAndBroadcast(updated);
          this.unsavedPdfChanges.update((c) => c + 1);
          this.ghostOrigin.set(null);
          this.selectedAnnotationId.set(created.id);
          // Re-link node to the newly created annotation!
          this.graphApi
            .updateNode(ghost.nodeId, { sourceAnnotationId: created.id })
            .subscribe({
              next: (updatedNode) => {
                this.studyLink.notifyNodeUpdated(updatedNode);
                this.studyLink.focusAnnotation(created.id);
              },
            });
          this.mascot.onAnnotationSaved(type);
        },
        error: () => {
          this.errorMessage.set('No se pudo recrear la marca sobre el documento.');
        },
      });
  }

  // --- Hand Pan on Scroll Container (horizontal in container + vertical on window) ---
  onScrollContainerMouseDown(event: MouseEvent): void {
    if (!this.isPanActive() && event.button !== 1) {
      return;
    }
    if (event.button !== 0 && event.button !== 1) {
      return;
    }
    const el = this.canvasScrollRef?.nativeElement;
    if (!el) return;
    event.preventDefault();
    this.isPanDragging.set(true);
    this.panDragState = {
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: el.scrollLeft,
      windowY: window.scrollY,
    };
  }

  onScrollContainerMouseMove(event: MouseEvent): void {
    if (!this.panDragState || !this.canvasScrollRef) {
      return;
    }
    const el = this.canvasScrollRef.nativeElement;
    const dx = event.clientX - this.panDragState.startX;
    const dy = event.clientY - this.panDragState.startY;
    el.scrollLeft = this.panDragState.scrollLeft - dx;
    window.scrollTo({ top: Math.max(0, this.panDragState.windowY - dy) });
  }

  onScrollContainerMouseUp(): void {
    this.panDragState = null;
    this.isPanDragging.set(false);
  }

  // --- Dragging Notes, Free Text & Diagram Boxes ---
  startDraggingNoteCard(
    event: MouseEvent,
    ann: TextAnnotation,
    pageNumber: number,
  ): void {
    if (event.button !== 0 || this.isPanActive()) {
      return;
    }
    event.stopPropagation();
    this.closeContextMenu();
    this.overlapPicker.set(null);

    const origPos = this.getNoteCardPosition(ann);
    if (!origPos) return;

    this.noteCardDragState = {
      ann,
      pageNumber,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origPos: { ...origPos },
      moved: false,
    };
  }

  startDraggingBoxAnnotation(
    event: MouseEvent,
    ann: TextAnnotation,
    pageNumber: number,
  ): void {
    if (event.button !== 0 || this.isPanActive()) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    this.closeContextMenu();
    this.overlapPicker.set(null);

    const origRects = (ann.rectsJson ?? []).map((r) => ({ ...r }));
    if (origRects.length === 0) return;

    const origDrawing = ann.noteFormatJson?.drawing
      ? {
          ...ann.noteFormatJson.drawing,
          ...(ann.noteFormatJson.drawing.strokes
            ? {
                strokes: ann.noteFormatJson.drawing.strokes.map((s) =>
                  s.map(([x, y]) => [x, y] as [number, number]),
                ),
              }
            : {}),
        }
      : null;

    this.draggingNoteId.set(ann.id);
    this.boxDragState = {
      ann,
      pageNumber,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origRects,
      origDrawing,
      moved: false,
    };
  }

  onFloatingNoteClick(event: MouseEvent, note: TextAnnotation): void {
    event.stopPropagation();
    this.closeContextMenu();
    this.overlapPicker.set(null);
    this.selectedAnnotationId.set(note.id);
    this.selectedTrayIds.set(new Set([note.id]));
    this.lastTrayAnchorId.set(note.id);
    this.studyLink.focusAnnotation(note.id);
  }

  onFloatingNoteDblClick(event: MouseEvent, note: TextAnnotation): void {
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const targets = this.studyLink.getResolvedTargetsForAnnotation(note);
    if (targets.length > 0) {
      this.studyLink.navigateToTarget(targets[0]);
    } else {
      this.jumpToAnnotationInTray(note);
    }
  }

  onFreeTextDblClick(event: MouseEvent, ft: TextAnnotation): void {
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const targets = this.studyLink.getResolvedTargetsForAnnotation(ft);
    if (targets.length > 0) {
      this.studyLink.navigateToTarget(targets[0]);
    } else {
      this.jumpToAnnotationInTray(ft);
    }
  }

  private jumpToAnnotationInTray(ann: TextAnnotation): void {
    this.showAnnotationsTray.set(true);
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);

    // Ensure the annotation is visible in the current tray filter/scope
    if (!this.filteredTrayAnnotations().some((a) => a.id === ann.id)) {
      if (this.activeGroupFilter() !== '__all__') {
        this.activeGroupFilter.set('__all__');
      }
      if (!this.filteredTrayAnnotations().some((a) => a.id === ann.id)) {
        this.trayScope.set('all');
      }
    }

    const idx = this.filteredTrayAnnotations().findIndex((a) => a.id === ann.id);
    if (idx >= this.trayRenderLimit()) {
      this.trayRenderLimit.set(idx + 20);
    }

    setTimeout(() => {
      const selector = `[data-tray-ann-id="${ann.id}"], [data-flow-id="${ann.id}"], [data-summary-id="${ann.id}"]`;
      const el = document.querySelector<HTMLElement>(selector);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      } else {
        const trayEl = document.querySelector<HTMLElement>('.annotations-tray');
        trayEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 60);
  }

  onFloatingNoteContextMenu(
    event: MouseEvent,
    note: TextAnnotation,
    pageNumber: number,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    this.selectedAnnotationId.set(note.id);
    this.studyLink.focusAnnotation(note.id);
    this.openContextMenuAt(event.clientX, event.clientY, pageNumber, 0.5, 0.5, [note], [], null, false);
  }

  onGhostOriginContextMenu(event: MouseEvent, ghost: GhostOriginHighlight): void {
    event.preventDefault();
    event.stopPropagation();
    this.openContextMenuAt(
      event.clientX,
      event.clientY,
      ghost.pageNumber,
      0.5,
      0.5,
      [],
      [],
      ghost,
      false,
    );
  }

  toggleNoteExpanded(note: TextAnnotation, event: MouseEvent): void {
    event.stopPropagation();
    if (this.expandedNoteId() === note.id) {
      this.expandedNoteId.set(null);
      if (this.editingAnnotationId() === note.id) {
        this.editingAnnotationId.set(null);
      }
    } else {
      this.expandedNoteId.set(note.id);
      this.selectedAnnotationId.set(note.id);
      this.studyLink.focusAnnotation(note.id);
    }
  }

  // --- Stage Hit-Testing (Supports Overlapping Marks + Clean Deselection) ---
  onStageClick(event: MouseEvent, pageNumber: number): void {
    if (this.suppressNextStageClick) {
      return;
    }
    if (this.isPanActive() || this.noteCardDragState || this.boxDragState) {
      return;
    }
    const target = event.target as HTMLElement;
    if (
      target.closest('.floating-toolbar') ||
      target.closest('.pdf-floating-note') ||
      target.closest('.pdf-free-text-box')
    ) {
      return;
    }

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      return;
    }

    this.closeContextMenu();
    this.overlapPicker.set(null);

    const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
    if (!coords) return;

    if (this.toolMode() === 'free_note') {
      this.openFreeItemAt(pageNumber, coords.nx, coords.ny, 'free_note');
      return;
    }
    if (this.toolMode() === 'free_text') {
      this.openFreeItemAt(pageNumber, coords.nx, coords.ny, 'free_text');
      return;
    }
    if (this.toolMode() === 'draw' && this.drawShape() === 'eraser') {
      return;
    }

    const hits = this.hitTestAnnotations(pageNumber, coords.nx, coords.ny);
    if (hits.length === 0) {
      this.clearSelectionAndFocus();
      return;
    }

    if (hits.length === 1) {
      this.selectAnnotation(hits[0], false);
      return;
    }

    const currentId = this.selectedAnnotationId();
    const currentIdx = hits.findIndex((h) => h.id === currentId);
    const chosen = currentIdx >= 0 ? hits[(currentIdx + 1) % hits.length] : hits[0];
    this.selectAnnotation(chosen, false);

    const clamped = this.clampMenuPosition(event.clientX + 8, event.clientY + 8, 250, 180);
    this.overlapPicker.set({
      x: clamped.x,
      y: clamped.y,
      annotations: hits,
    });
  }

  onStageDblClick(event: MouseEvent, pageNumber: number): void {
    if (this.isPanActive()) return;
    const target = event.target as HTMLElement;
    if (
      target.closest('.floating-toolbar') ||
      target.closest('.pdf-floating-note') ||
      target.closest('.pdf-free-text-box')
    ) {
      return;
    }
    const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
    if (!coords) return;

    const hits = this.hitTestAnnotations(pageNumber, coords.nx, coords.ny);
    if (hits.length === 0) return;

    const linkedAnn =
      hits.find((h) => this.studyLink.getResolvedTargetsForAnnotation(h).length > 0) ?? hits[0];
    window.getSelection()?.removeAllRanges();
    this.pendingSelection.set(null);
    this.overlapPicker.set(null);

    const targets = this.studyLink.getResolvedTargetsForAnnotation(linkedAnn);
    if (targets.length > 0) {
      this.studyLink.navigateToTarget(targets[0]);
    } else {
      this.jumpToAnnotationInTray(linkedAnn);
    }
  }

  onStageContextMenu(event: MouseEvent, pageNumber: number): void {
    const target = event.target as HTMLElement;
    if (
      target.closest('.floating-toolbar') ||
      target.closest('.pdf-floating-note') ||
      target.closest('.pdf-free-text-box')
    ) {
      return;
    }
    const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
    if (!coords) return;

    event.preventDefault();
    event.stopPropagation();
    this.overlapPicker.set(null);

    const hits = this.hitTestAnnotations(pageNumber, coords.nx, coords.ny);
    const extHits = hits.length === 0 ? this.hitTestExternalAnnotations(pageNumber, coords.nx, coords.ny) : [];

    // If multiple annotations are selected on the PDF (e.g. via marquee box), open bulk context menu!
    const bulkSelected = this.getSelectedAnnotationsForBulk();
    if (
      bulkSelected.length > 1 &&
      (hits.some((h) => this.selectedTrayIds().has(h.id)) || this.toolMode() === 'select')
    ) {
      const clamped = this.clampMenuPosition(event.clientX, event.clientY, 270, 220);
      this.contextMenu.set({
        x: clamped.x,
        y: clamped.y,
        pageNumber,
        normX: coords.nx,
        normY: coords.ny,
        annotations: bulkSelected,
        externalTargets: [],
        ghostTarget: null,
        fromTray: false,
        bulkTraySelection: true,
      });
      return;
    }

    if (hits.length === 1) {
      this.selectAnnotation(hits[0], false);
    }
    this.openContextMenuAt(
      event.clientX,
      event.clientY,
      pageNumber,
      coords.nx,
      coords.ny,
      hits,
      extHits,
      null,
      false,
    );
  }

  selectFromOverlapPicker(ann: TextAnnotation): void {
    this.selectAnnotation(ann, false);
    this.overlapPicker.set(null);
  }

  openFreeItemAt(
    pageNumber: number,
    nx: number,
    ny: number,
    kind: 'free_note' | 'free_text',
  ): void {
    this.closeContextMenu();
    this.overlapPicker.set(null);
    const width = 0.24;
    const height = 0.06;
    const clampedX = Number(Math.min(1 - width, Math.max(0.02, nx)).toFixed(4));
    const clampedY = Number(Math.min(1 - height, Math.max(0.02, ny)).toFixed(4));

    this.pendingKind.set(kind);
    this.pendingSelection.set({
      pageNumber,
      rects: [{ x: clampedX, y: clampedY, width, height }],
      selectedText: null,
      anchorXPercent: Math.min(58, Math.max(4, clampedX * 100)),
      anchorYPercent: Math.min(82, Math.max(12, clampedY * 100)),
    });
    this.showNoteComposer.set(true);
    this.pendingNoteText.set('');
    this.pendingNoteFontSize.set('md');
    this.activeColor.set('#FEF08A');
  }

  // --- Context Menu Actions ---
  openContextMenuAt(
    clientX: number,
    clientY: number,
    pageNumber: number | null,
    normX: number,
    normY: number,
    annotations: TextAnnotation[],
    externalTargets: ExternalPdfAnnotation[],
    ghostTarget: GhostOriginHighlight | null,
    fromTray: boolean,
  ): void {
    const estHeight = annotations.length > 1 ? 260 : 250;
    const clamped = this.clampMenuPosition(clientX, clientY, 275, estHeight);
    this.contextMenu.set({
      x: clamped.x,
      y: clamped.y,
      pageNumber,
      normX,
      normY,
      annotations,
      externalTargets,
      ghostTarget,
      fromTray,
    });
  }

  closeContextMenu(): void {
    this.contextMenu.set(null);
  }

  openEditorFromMenu(ann: TextAnnotation): void {
    this.closeContextMenu();
    this.startEditAnnotation(ann);
    if (ann.annotationType === 'note') {
      this.expandedNoteId.set(ann.id);
    } else {
      this.showAnnotationsTray.set(true);
    }
  }

  jumpToLinkedNode(ann: TextAnnotation): void {
    const linked = this.studyLink.findNodesForAnnotation(ann.id);
    if (linked.length === 0) return;
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.studyLink.requestJumpToGraphNode(linked[0].id, ann.id);
  }

  jumpToAnnotationInPdf(ann: TextAnnotation): void {
    this.ghostOrigin.set(null);
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);
    if (ann.pageNumber !== null) {
      this.pendingScrollToAnnId = ann.id;
      this.goToPage(ann.pageNumber, true);
    }
  }

  changeAnnotationColor(ann: TextAnnotation, colorHex: string): void {
    this.closeContextMenu();
    const before = this.cloneAnn(ann);
    if (ann.externalUid?.startsWith('pdfext:')) {
      this.registerExternalDeletionIfNeeded(ann);
    }
    const nextExternalUid = ann.externalUid?.startsWith('pdfext:') ? null : ann.externalUid;
    const nextFormat: NoteFormatConfig | undefined =
      ann.noteFormatJson?.kind === 'drawing' && ann.noteFormatJson.drawing
        ? {
            ...ann.noteFormatJson,
            drawing: { ...ann.noteFormatJson.drawing, colorOverridden: true },
          }
        : undefined;

    if (ann.id.startsWith('local-')) {
      const updated: TextAnnotation = {
        ...ann,
        colorHex,
        externalUid: nextExternalUid,
        ...(nextFormat ? { noteFormatJson: nextFormat } : {}),
      };
      this.pushPdfUndo({ kind: 'update', before, label: 'cambio de color' });
      const nextList = this.annotations().map((item) => (item.id === updated.id ? updated : item));
      this.setAnnotationsAndBroadcast(nextList);
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi
      .updateAnnotation(ann.id, {
        colorHex,
        externalUid: nextExternalUid ?? null,
        ...(nextFormat ? { noteFormatJson: nextFormat } : {}),
      })
      .subscribe({
        next: (updated) => {
          this.pushPdfUndo({ kind: 'update', before, label: 'cambio de color' });
          const nextList = this.annotations().map((item) =>
            item.id === updated.id ? updated : item,
          );
          this.setAnnotationsAndBroadcast(nextList);
          this.unsavedPdfChanges.update((c) => c + 1);
        },
        error: () => {
          this.errorMessage.set('No se pudo cambiar el color de la anotación.');
        },
      });
  }

  assignAnnotationToGroup(ann: TextAnnotation, rawGroup: string, recordUndo = true): void {
    const groupTitle = rawGroup.trim() || null;
    this.closeContextMenu();
    const before = this.cloneAnn(ann);

    if (ann.id.startsWith('local-')) {
      const updated: TextAnnotation = { ...ann, groupTitle };
      if (recordUndo) {
        this.pushPdfUndo({ kind: 'update', before, label: 'cambio de subgrupo' });
      }
      const nextList = this.annotations().map((item) => (item.id === updated.id ? updated : item));
      this.setAnnotationsAndBroadcast(nextList);
      return;
    }

    this.annotationApi.updateAnnotation(ann.id, { groupTitle }).subscribe({
      next: (updated) => {
        if (recordUndo) {
          this.pushPdfUndo({ kind: 'update', before, label: 'cambio de subgrupo' });
        }
        const nextList = this.annotations().map((item) =>
          item.id === updated.id ? updated : item,
        );
        this.setAnnotationsAndBroadcast(nextList);
      },
      error: () => {
        this.errorMessage.set('No se pudo asignar la anotación al subgrupo.');
      },
    });
  }

  // --- Smart Deletion with Nodaria Checklist Modal & External Mark Cleanup ---
  dismissExternalAnnotation(ext: ExternalPdfAnnotation): void {
    const nextDeleted = Array.from(
      new Set([...this.deletedExternalUids(), ext.externalUid, ext.geomUid]),
    );
    this.deletedExternalUids.set(nextDeleted);
    this.touchedPages.add(ext.pageNumber);
    this.unsavedPdfChanges.update((c) => c + 1);
    this.saveCurrentViewPrefs();
    this.persistBlockMetadata(this.totalPages(), this.currentPage());
  }

  async requestDeleteAnnotation(ann: TextAnnotation): Promise<void> {
    const linkedNodes = this.studyLink.findNodesForAnnotation(ann.id);

    if (linkedNodes.length > 0) {
      const result = await this.dialog.checklist({
        title: 'Eliminar anotación con elementos relacionados',
        message: `Esta anotación (${this.formatAnnotationKind(ann).toLowerCase()}) está vinculada a ${linkedNodes.length} concepto(s) en el mapa. Elige qué elementos relacionados deseas eliminar también:`,
        items: linkedNodes.map((n) => ({
          id: n.id,
          label: n.label,
          subtitle: n.sourcePageNumber ? `Concepto en el mapa · pág. ${n.sourcePageNumber}` : 'Concepto en el mapa',
          checked: false,
        })),
        onlyPrimaryLabel: 'Eliminar solo esta marca',
        confirmLabel: 'Eliminar marca y seleccionados',
        cancelLabel: 'Cancelar',
        danger: true,
      });

      if (!result.confirmed) {
        return;
      }

      // Preserve sourceRectsJson on kept nodes so user can still locate their origin in the PDF!
      const toDeleteIds = new Set(result.selectedIds);
      for (const node of linkedNodes) {
        if (toDeleteIds.has(node.id)) {
          this.graphApi.deleteNode(node.id).subscribe({
            next: () => this.studyLink.notifyNodeDeleted(node.id),
          });
        } else if (ann.rectsJson && ann.rectsJson.length > 0 && !node.sourceRectsJson) {
          this.graphApi
            .updateNode(node.id, { sourceRectsJson: ann.rectsJson })
            .subscribe({
              next: (updatedNode) => this.studyLink.notifyNodeUpdated(updatedNode),
            });
        }
      }
    }

    this.executeDeleteAnnotation(ann);
  }

  async requestDeleteMultipleAnnotations(list: TextAnnotation[]): Promise<void> {
    if (list.length === 0) return;
    const totalCount = this.annotations().length;
    const deletingAll = totalCount > 0 && list.length >= totalCount;
    const allLinkedNodes = list.flatMap((ann) => this.studyLink.findNodesForAnnotation(ann.id));
    const uniqueNodes = Array.from(new Map(allLinkedNodes.map((n) => [n.id, n])).values());

    if (uniqueNodes.length > 0) {
      const result = await this.dialog.checklist({
        title: deletingAll
          ? `Eliminar todas las anotaciones (${list.length})`
          : `Eliminar ${list.length} anotaciones seleccionadas`,
        message: `Algunas de estas anotaciones tienen ${uniqueNodes.length} concepto(s) vinculado(s) en el mapa. Selecciona si deseas eliminar alguno también:`,
        items: uniqueNodes.map((n) => ({
          id: n.id,
          label: n.label,
          subtitle: 'Concepto en el mapa',
          checked: false,
        })),
        onlyPrimaryLabel: 'Solo las anotaciones',
        confirmLabel: 'Eliminar todo lo seleccionado',
        cancelLabel: 'Cancelar',
        danger: true,
      });

      if (!result.confirmed) {
        return;
      }

      for (const nodeId of result.selectedIds) {
        this.graphApi.deleteNode(nodeId).subscribe({
          next: () => this.studyLink.notifyNodeDeleted(nodeId),
        });
      }
    } else {
      const ok = await this.dialog.confirm({
        title: deletingAll
          ? `Eliminar todas las anotaciones (${list.length})`
          : `Eliminar ${list.length} anotaciones seleccionadas`,
        message: deletingAll
          ? `¿Seguro que quieres eliminar todas las anotaciones (${list.length}) de este documento PDF?`
          : `¿Seguro que quieres eliminar las ${list.length} anotaciones seleccionadas?`,
        details: [
          'Podrás deshacer esta acción con Ctrl + Z antes de guardar el PDF.',
        ],
        confirmLabel: deletingAll ? `Eliminar todas (${list.length})` : `Eliminar (${list.length})`,
        cancelLabel: 'Cancelar',
        danger: true,
      });

      if (!ok) {
        return;
      }
    }

    const prevDeletedUids = [...this.deletedExternalUids()];
    const deletedCopies = list.map((item) => this.cloneAnn(item));
    if (deletedCopies.length > 0) {
      this.pushPdfUndo({
        kind: 'delete',
        deleted: deletedCopies,
        prevDeletedUids,
        label: `eliminación de ${deletedCopies.length} anotaciones`,
      });
    }

    // 1. Collect ALL external deletion signatures (first line + union box + externalUid) in ONE pass
    const additions: string[] = [];
    const deletedIdSet = new Set<string>();
    const persistIds: string[] = [];

    for (const ann of list) {
      deletedIdSet.add(ann.id);
      if (!ann.id.startsWith('local-')) {
        persistIds.push(ann.id);
      }
      if (ann.externalUid) {
        additions.push(ann.externalUid);
      }
      additions.push(...this.interop.buildGeomSignaturesForAnnotation(ann));
      if (ann.pageNumber !== null) {
        this.touchedPages.add(ann.pageNumber);
      }
    }

    const mergedDeleted = Array.from(new Set([...this.deletedExternalUids(), ...additions]));
    this.deletedExternalUids.set(mergedDeleted);

    // 2. Update UI state atomically in ONE pass
    const nextList = this.annotations().filter((item) => !deletedIdSet.has(item.id));
    this.setAnnotationsAndBroadcast(nextList);
    this.unsavedPdfChanges.update((c) => c + list.length);

    if (this.selectedAnnotationId() && deletedIdSet.has(this.selectedAnnotationId()!)) {
      this.selectedAnnotationId.set(null);
      this.studyLink.clearFocus();
    }
    if (this.expandedNoteId() && deletedIdSet.has(this.expandedNoteId()!)) {
      this.expandedNoteId.set(null);
    }

    // 3. Persist batch deletion atomically to IndexedDB / backend FIRST, then persist block metadata ONCE
    if (persistIds.length > 0) {
      try {
        await firstValueFrom(
          this.annotationApi.deleteAnnotationsBatch(this.block.id, persistIds),
        );
      } catch (err) {
        const msg =
          (err as { error?: { error?: string } })?.error?.error ??
          'No se pudieron eliminar algunas anotaciones.';
        this.errorMessage.set(msg);
      }
    }

    this.saveCurrentViewPrefs();
    this.persistBlockMetadata(this.totalPages(), this.currentPage());
  }

  private executeDeleteAnnotation(ann: TextAnnotation, recordUndo = true): void {
    const prevDeletedUids = [...this.deletedExternalUids()];
    const snapshot = this.cloneAnn(ann);
    const cleanup = () => {
      if (recordUndo) {
        this.pushPdfUndo({
          kind: 'delete',
          deleted: [snapshot],
          prevDeletedUids,
          label: `eliminación de ${this.formatAnnotationKind(snapshot).toLowerCase()}`,
        });
      }
      this.registerExternalDeletionIfNeeded(ann);

      const nextList = this.annotations().filter((item) => item.id !== ann.id);
      this.setAnnotationsAndBroadcast(nextList);
      if (ann.pageNumber !== null) {
        this.touchedPages.add(ann.pageNumber);
      }
      this.unsavedPdfChanges.update((c) => c + 1);
      if (this.selectedAnnotationId() === ann.id) {
        this.selectedAnnotationId.set(null);
        this.studyLink.clearFocus();
      }
      if (this.expandedNoteId() === ann.id) {
        this.expandedNoteId.set(null);
      }
    };

    if (ann.id.startsWith('local-')) {
      cleanup();
      return;
    }

    this.annotationApi.deleteAnnotation(ann.id).subscribe({
      next: () => cleanup(),
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo eliminar la anotación.');
      },
    });
  }

  private registerExternalDeletionIfNeeded(ann: TextAnnotation): void {
    const additions: string[] = [];
    if (ann.externalUid) {
      additions.push(ann.externalUid);
    }
    additions.push(...this.interop.buildGeomSignaturesForAnnotation(ann));
    if (additions.length === 0) return;

    const merged = Array.from(new Set([...this.deletedExternalUids(), ...additions]));
    if (merged.length !== this.deletedExternalUids().length) {
      this.deletedExternalUids.set(merged);
      this.saveCurrentViewPrefs();
      this.persistBlockMetadata(this.totalPages(), this.currentPage());
    }
  }

  // --- Tray Interactions: Single-Click Select, Shift/Ctrl Multi-Select, Double-Click to PDF, Right-Click to Modify ---
  onTrayItemClick(event: MouseEvent, ann: TextAnnotation): void {
    event.stopPropagation();

    const ordered = this.filteredTrayAnnotations();

    // Shift + Click: contiguous range from anchor to clicked item
    if (event.shiftKey && this.lastTrayAnchorId()) {
      window.getSelection()?.removeAllRanges();
      const anchorIdx = ordered.findIndex((a) => a.id === this.lastTrayAnchorId());
      const targetIdx = ordered.findIndex((a) => a.id === ann.id);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const lo = Math.min(anchorIdx, targetIdx);
        const hi = Math.max(anchorIdx, targetIdx);
        const next = event.ctrlKey || event.metaKey
          ? new Set(this.selectedTrayIds())
          : new Set<string>();
        for (let i = lo; i <= hi; i += 1) {
          next.add(ordered[i].id);
        }
        this.selectedTrayIds.set(next);
        this.selectedAnnotationId.set(ann.id);
        return;
      }
    }

    // Ctrl / Cmd + Click: toggle individual item in non-contiguous multi-selection
    if (event.ctrlKey || event.metaKey) {
      window.getSelection()?.removeAllRanges();
      const next = new Set(this.selectedTrayIds());
      if (next.has(ann.id)) {
        next.delete(ann.id);
      } else {
        next.add(ann.id);
      }
      this.selectedTrayIds.set(next);
      this.lastTrayAnchorId.set(ann.id);
      this.selectedAnnotationId.set(next.has(ann.id) ? ann.id : null);
      return;
    }

    // Plain single click: select ONLY this annotation (never jumps to PDF!)
    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.selectedAnnotationId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);
  }

  onTrayItemDblClick(event: MouseEvent, ann: TextAnnotation): void {
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    this.jumpToAnnotationInPdf(ann);
  }

  onTrayItemContextMenu(event: MouseEvent, ann: TextAnnotation): void {
    event.preventDefault();
    event.stopPropagation();

    const currentSel = this.selectedTrayIds();
    if (currentSel.size > 1 && currentSel.has(ann.id)) {
      const selectedList = this.selectedTrayAnnotations();
      const pos = this.clampMenuPosition(event.clientX, event.clientY, 270, 260);
      this.contextMenu.set({
        x: pos.x,
        y: pos.y,
        pageNumber: ann.pageNumber,
        normX: 0.5,
        normY: 0.5,
        annotations: selectedList,
        externalTargets: [],
        ghostTarget: null,
        fromTray: true,
        bulkTraySelection: true,
      });
      return;
    }

    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.selectedAnnotationId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);
    this.openContextMenuAt(event.clientX, event.clientY, ann.pageNumber, 0.5, 0.5, [ann], [], null, true);
  }

  selectAllTrayItems(): void {
    const all = this.filteredTrayAnnotations();
    this.selectedTrayIds.set(new Set(all.map((a) => a.id)));
    if (all.length > 0) {
      this.lastTrayAnchorId.set(all[0].id);
    }
  }

  onTrayMarqueeMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        '.annotation-item, .summary-free-item, .summary-span, .summary-inline-edit, .tray-load-more, button, input, select, textarea, a',
      )
    ) {
      return;
    }
    this.trayMarqueeState = {
      startClientX: event.clientX,
      startClientY: event.clientY,
      additive: event.ctrlKey || event.metaKey || event.shiftKey,
      baseIds: new Set(this.selectedTrayIds()),
      active: false,
    };
  }

  private applyTrayMarqueeSelection(
    left: number,
    top: number,
    right: number,
    bottom: number,
    additive: boolean,
    baseIds: Set<string>,
  ): void {
    const bodyEl = this.trayScrollBodyRef?.nativeElement;
    if (!bodyEl) return;

    const nextIds = additive ? new Set<string>(baseIds) : new Set<string>();
    const elements = bodyEl.querySelectorAll<HTMLElement>(
      '[data-tray-ann-id], [data-summary-id], [data-flow-id]',
    );
    let lastHitId: string | null = null;

    elements.forEach((el) => {
      const id = el.dataset['trayAnnId'] || el.dataset['summaryId'] || el.dataset['flowId'];
      if (!id) return;
      const r = el.getBoundingClientRect();
      const overlaps = r.left <= right && r.right >= left && r.top <= bottom && r.bottom >= top;
      if (overlaps) {
        nextIds.add(id);
        lastHitId = id;
      }
    });

    this.selectedTrayIds.set(nextIds);
    const primary = lastHitId ?? (nextIds.size > 0 ? Array.from(nextIds)[nextIds.size - 1] : null);
    this.lastTrayAnchorId.set(primary);
    this.selectedAnnotationId.set(primary);
    if (primary) {
      this.studyLink.focusAnnotation(primary);
    } else {
      this.studyLink.clearFocus();
    }
  }

  private getSelectedAnnotationsForBulk(): TextAnnotation[] {
    const ids = this.selectedTrayIds();
    if (ids.size === 0) return [];
    return this.annotations().filter((a) => ids.has(a.id));
  }

  clearTraySelection(): void {
    if (this.suppressNextTrayClearClick) {
      return;
    }
    if (this.selectedTrayIds().size > 0) {
      this.selectedTrayIds.set(new Set());
    }
    this.lastTrayAnchorId.set(null);
    this.selectedAnnotationId.set(null);
    this.studyLink.clearFocus();
  }

  assignSelectionToGroup(groupValue: string): void {
    if (!groupValue) return;
    const selected = this.getSelectedAnnotationsForBulk();
    if (selected.length === 0) return;
    const targetGroup = groupValue === '__none__' ? '' : groupValue;
    this.pushPdfUndo({
      kind: 'batch_update',
      beforeList: selected.map((a) => this.cloneAnn(a)),
      label: 'asignación a subgrupo',
    });
    for (const ann of selected) {
      this.assignAnnotationToGroup(ann, targetGroup, false);
    }
    this.infoMessage.set(
      targetGroup
        ? `Se agregaron ${selected.length} anotación(es) al subgrupo “${targetGroup}”.`
        : `Se quitaron ${selected.length} anotación(es) de su subgrupo.`,
    );
  }

  async createSubgroupFromSelection(): Promise<void> {
    const selected = this.getSelectedAnnotationsForBulk();
    if (selected.length === 0) return;

    const name = await this.dialog.prompt({
      title: 'Crear subgrupo con seleccionadas',
      message: `Escribe un nombre para el nuevo subgrupo con las ${selected.length} anotación(es) seleccionada(s):`,
      placeholder: 'Ej. Definiciones clave, Vocabulario, Repaso…',
      confirmLabel: 'Crear y agregar',
    });
    if (!name) return;

    if (!this.customGroups().includes(name)) {
      const next = [...this.savedEmptyGroups(), name];
      this.savedEmptyGroups.set(next);
      this.persistSavedGroupsForBlock(this.block.id, next);
    }
    this.pushPdfUndo({
      kind: 'batch_update',
      beforeList: selected.map((a) => this.cloneAnn(a)),
      label: `creación de subgrupo "${name}"`,
    });
    for (const ann of selected) {
      this.assignAnnotationToGroup(ann, name, false);
    }
    this.trayGroupBy.set('custom');
    this.activeGroupFilter.set(name);
    this.clearTraySelection();
    this.saveCurrentViewPrefs();
    this.infoMessage.set(`Subgrupo “${name}” creado con ${selected.length} anotación(es).`);
  }

  async deleteSelectedTrayItems(): Promise<void> {
    const selected = this.getSelectedAnnotationsForBulk();
    if (selected.length === 0) return;
    if (selected.length === 1) {
      await this.requestDeleteAnnotation(selected[0]);
    } else {
      await this.requestDeleteMultipleAnnotations(selected);
    }
    this.clearTraySelection();
  }

  setTrayGroupBy(mode: TrayGroupByMode): void {
    this.trayGroupBy.set(mode);
    this.activeGroupFilter.set('__all__');
    this.trayRenderLimit.set(60);
    this.saveCurrentViewPrefs();
  }

  setActiveGroupFilter(filterKey: string): void {
    this.activeGroupFilter.set(filterKey);
    this.trayRenderLimit.set(60);
    this.saveCurrentViewPrefs();
  }

  setTrayScope(scope: TrayScopeMode): void {
    this.trayScope.set(scope);
    this.trayRenderLimit.set(60);
    this.saveCurrentViewPrefs();

    if (scope === 'all' && this.pdfDoc) {
      void this.scanDocumentPagesProgressively(1, this.totalPages(), 'Cargando anotaciones de todo el PDF…');
    } else if (scope === 'range' && this.pdfDoc) {
      const lo = Math.min(this.rangeStartPage(), this.rangeEndPage());
      const hi = Math.max(this.rangeStartPage(), this.rangeEndPage());
      void this.scanDocumentPagesProgressively(lo, hi, `Cargando anotaciones de págs. ${lo}–${hi}…`);
    }
  }

  setRangeStartPage(page: number): void {
    const clamped = Math.max(1, Math.min(this.totalPages(), Math.floor(page)));
    this.rangeStartPage.set(clamped);
    this.saveCurrentViewPrefs();
    if (this.trayScope() === 'range' && this.pdfDoc) {
      const lo = Math.min(clamped, this.rangeEndPage());
      const hi = Math.max(clamped, this.rangeEndPage());
      void this.scanDocumentPagesProgressively(lo, hi, `Cargando anotaciones de págs. ${lo}–${hi}…`);
    }
  }

  setRangeEndPage(page: number): void {
    const clamped = Math.max(1, Math.min(this.totalPages(), Math.floor(page)));
    this.rangeEndPage.set(clamped);
    this.saveCurrentViewPrefs();
    if (this.trayScope() === 'range' && this.pdfDoc) {
      const lo = Math.min(this.rangeStartPage(), clamped);
      const hi = Math.max(this.rangeStartPage(), clamped);
      void this.scanDocumentPagesProgressively(lo, hi, `Cargando anotaciones de págs. ${lo}–${hi}…`);
    }
  }

  toggleAnnotationsTray(): void {
    this.showAnnotationsTray.set(!this.showAnnotationsTray());
    this.saveCurrentViewPrefs();
  }

  setSummaryFontSize(size: 'sm' | 'md' | 'lg'): void {
    this.summaryFontSize.set(size);
    this.saveCurrentViewPrefs();
  }

  toggleSummaryFreeLayout(): void {
    const next = !this.summaryFreeLayout();
    this.summaryFreeLayout.set(next);
    if (next) {
      this.seedSummaryFreePositionsFromFlow(false);
      this.scheduleSummaryDomPack(0);
    }
    this.saveCurrentViewPrefs();
  }

  resetSummaryFreePositions(): void {
    const scopeKey = this.currentSummaryScopeKey();
    const prevManual = JSON.parse(
      JSON.stringify(this.summaryManualByScope()[scopeKey] ?? {}),
    ) as Record<string, SummaryItemPos>;
    const prevSortMode = this.traySortMode();
    const prevCustomOrder = [...this.customTrayOrder()];

    this.pushPdfUndo({
      kind: 'summary_layout',
      scopeKey,
      prevManual,
      prevCustomOrder,
      prevSortMode,
      label: 'restablecer ubicación del resumen',
    });

    const allManual = { ...this.summaryManualByScope() };
    delete allManual[scopeKey];
    this.summaryManualByScope.set(allManual);

    if (prevSortMode === 'custom') {
      this.customTrayOrder.set([]);
      this.persistCustomTrayOrderForBlock(this.block.id, []);
      this.traySortMode.set('pdf');
    }

    this.seedSummaryFreePositionsFromFlow(true);
    this.scheduleSummaryDomPack(0);
    this.saveCurrentViewPrefs();
  }

  getSummaryItemPos(ann: TextAnnotation, index: number): SummaryItemPos {
    return this.summaryPositions()[ann.id] ?? this.defaultSummaryPos(index);
  }

  private currentSummaryScopeKey(): string {
    return `${this.trayScope()}|${this.trayGroupBy()}|${this.activeGroupFilter()}`;
  }

  private defaultSummaryPos(index: number): SummaryItemPos {
    return {
      x: 10,
      y: 10 + index * 46,
      manual: false,
    };
  }

  private scheduleSummaryDomPack(pass: number): void {
    if (typeof requestAnimationFrame === 'undefined') return;
    if (this.summaryPackRaf !== null) {
      cancelAnimationFrame(this.summaryPackRaf);
    }
    this.summaryPackRaf = requestAnimationFrame(() => {
      this.summaryPackRaf = requestAnimationFrame(() => {
        this.summaryPackRaf = null;
        this.ensureSummaryBoardResizeObserver();
        this.packSummaryFreeBoardFromDom(pass);
      });
    });
  }

  private ensureSummaryBoardResizeObserver(): void {
    const board = this.summaryFreeBoardRef?.nativeElement ?? null;
    if (!board || typeof ResizeObserver === 'undefined') return;
    if (this.observedSummaryBoardEl === board) return;

    this.summaryBoardResizeObserver?.disconnect();
    this.observedSummaryBoardEl = board;
    let lastW = board.clientWidth;
    this.summaryBoardResizeObserver = new ResizeObserver(() => {
      const nextW = board.clientWidth;
      if (Math.abs(nextW - lastW) < 4) return;
      lastW = nextW;
      if (this.summaryResizeTimer) {
        clearTimeout(this.summaryResizeTimer);
      }
      this.summaryResizeTimer = setTimeout(() => {
        this.ngZone.run(() => {
          if (this.summaryFreeLayout() && this.trayViewMode() === 'summary') {
            this.scheduleSummaryDomPack(0);
          }
        });
      }, 90);
    });
    this.summaryBoardResizeObserver.observe(board);
  }

  private seedSummaryFreePositionsFromFlow(overwriteAll: boolean): void {
    const scopeKey = this.currentSummaryScopeKey();
    const useManual = !overwriteAll && this.traySortMode() === 'custom';
    const manualMap = useManual ? (this.summaryManualByScope()[scopeKey] ?? {}) : {};
    const nextMap: Record<string, SummaryItemPos> = {};
    const occupied: Array<{ x: number; y: number; w: number; h: number }> = [];

    const boardW = Math.max(360, (this.summaryFreeBoardRef?.nativeElement.clientWidth || 860) - 4);
    const padX = 10;
    const gapX = 6;
    const gapY = 6;
    const fontMult =
      this.summaryFontSize() === 'lg' ? 1.15 : this.summaryFontSize() === 'sm' ? 0.88 : 1;
    const metaExtraW = this.showTrayMetadata() ? 130 : 0;

    for (const ann of this.filteredTrayAnnotations()) {
      const man = manualMap[ann.id];
      if (man?.manual) {
        const w = man.w ?? 260;
        const h = man.h ?? 44;
        nextMap[ann.id] = { ...man, manual: true };
        occupied.push({ x: man.x, y: man.y, w, h });
      }
    }

    let curY = 10;
    const paragraphs = this.summaryParagraphs();
    for (const para of paragraphs) {
      let curX = padX;
      let rowMaxH = 0;

      for (const ann of para.items) {
        if (nextMap[ann.id]?.manual) continue;

        const plain = (
          ann.noteText ? stripNoteFormatting(ann.noteText) : (ann.selectedText ?? '')
        ).trim();
        const isNoteOrFree = ann.annotationType === 'note';
        const maxItemW = boardW - padX * 2;
        const estW = Math.max(
          110,
          Math.min(maxItemW, Math.round((plain.length * 7.6 + 52 + metaExtraW) * fontMult)),
        );
        const charsPerLine = Math.max(16, Math.floor((estW - 32) / (7.6 * fontMult)));
        const lineCount = Math.max(
          1,
          plain
            .split(/\r?\n/)
            .reduce((sum, ln) => sum + Math.max(1, Math.ceil(ln.length / charsPerLine)), 0),
        );
        const estH = Math.max(34, Math.round((lineCount * 22 + 14) * fontMult));

        if ((isNoteOrFree && curX > padX) || (curX > padX && curX + estW > boardW - padX)) {
          curX = padX;
          curY += Math.max(rowMaxH, 34) + gapY;
          rowMaxH = 0;
        }

        let guard = 0;
        while (guard < 80) {
          guard += 1;
          const hit = occupied.find(
            (r) =>
              curX < r.x + r.w + gapX &&
              curX + estW + gapX > r.x &&
              curY < r.y + r.h + gapY &&
              curY + estH + gapY > r.y,
          );
          if (!hit) break;
          const sameColumn = Math.abs(hit.x - curX) < Math.min(estW, hit.w) * 0.65;
          const shiftedX = hit.x + hit.w + gapX;
          if (!sameColumn && shiftedX + estW <= boardW - padX) {
            curX = shiftedX;
          } else {
            curX = padX;
            curY = Math.max(curY + Math.max(rowMaxH, 34) + gapY, hit.y + hit.h + gapY);
            rowMaxH = 0;
          }
        }

        const px = Math.round(curX);
        const py = Math.round(curY);
        nextMap[ann.id] = { x: px, y: py, h: estH, manual: false };
        occupied.push({ x: px, y: py, w: estW, h: estH });
        rowMaxH = Math.max(rowMaxH, estH);
        curX = px + estW + gapX;

        if (isNoteOrFree) {
          curX = padX;
          curY += rowMaxH + gapY;
          rowMaxH = 0;
        }
      }

      if (rowMaxH > 0) {
        curY += rowMaxH + gapY;
      }
    }

    this.summaryPositions.set(nextMap);
  }

  /**
   * Measures the REAL rendered offsetWidth/offsetHeight of every `.summary-free-item`
   * and packs all non-manual items tightly in PDF reading order with 0px overlap and 0 empty voids.
   */
  private packSummaryFreeBoardFromDom(pass: number): void {
    const board = this.summaryFreeBoardRef?.nativeElement;
    if (!board || !this.summaryFreeLayout() || this.trayViewMode() !== 'summary') {
      return;
    }

    const items = this.filteredTrayAnnotations();
    if (items.length === 0) return;

    const elMap = new Map<string, HTMLElement>();
    board.querySelectorAll<HTMLElement>('.summary-free-item[data-summary-id]').forEach((el) => {
      const id = el.dataset['summaryId'];
      if (id) elMap.set(id, el);
    });
    if (elMap.size === 0) return;

    const boardW = Math.max(320, Math.floor(board.clientWidth) - 4);
    const padX = 10;
    const gapX = 6;
    const gapY = 6;
    const scopeKey = this.currentSummaryScopeKey();
    const useManual = this.traySortMode() === 'custom';
    const manualMap = useManual ? (this.summaryManualByScope()[scopeKey] ?? {}) : {};

    const nextMap: Record<string, SummaryItemPos> = {};
    const occupied: Array<{ x: number; y: number; w: number; h: number }> = [];

    // 1. Place user-moved/resized manual items for this scope first
    for (const ann of items) {
      const man = manualMap[ann.id];
      if (man?.manual) {
        const el = elMap.get(ann.id);
        const realW = Math.max(80, Math.ceil(el ? el.offsetWidth : (man.w ?? 220)));
        const realH = Math.max(32, Math.ceil(el ? el.offsetHeight : (man.h ?? 42)));
        nextMap[ann.id] = {
          ...man,
          h: man.h ?? realH,
          manual: true,
        };
        occupied.push({ x: man.x, y: man.y, w: realW, h: realH });
      }
    }

    // 2. Pack all non-manual items tightly using REAL measured DOM widths & heights
    let curY = 10;
    const paragraphs = this.summaryParagraphs();
    for (const para of paragraphs) {
      let curX = padX;
      let rowMaxH = 0;

      for (const ann of para.items) {
        if (nextMap[ann.id]?.manual) continue;

        const el = elMap.get(ann.id);
        const w = Math.min(boardW - padX * 2, Math.max(76, Math.ceil(el ? el.offsetWidth : 180)));
        const h = Math.max(32, Math.ceil(el ? el.offsetHeight : 40));
        const isNoteOrFree = ann.annotationType === 'note';

        if ((isNoteOrFree && curX > padX) || (curX > padX && curX + w > boardW - padX)) {
          curX = padX;
          curY += Math.max(rowMaxH, 32) + gapY;
          rowMaxH = 0;
        }

        let guard = 0;
        while (guard < 120) {
          guard += 1;
          const hit = occupied.find(
            (r) =>
              curX < r.x + r.w + gapX &&
              curX + w + gapX > r.x &&
              curY < r.y + r.h + gapY &&
              curY + h + gapY > r.y,
          );
          if (!hit) break;
          const sameColumn = Math.abs(hit.x - curX) < Math.min(w, hit.w) * 0.65;
          const shiftedX = hit.x + hit.w + gapX;
          if (!sameColumn && shiftedX + w <= boardW - padX) {
            curX = shiftedX;
          } else {
            curX = padX;
            curY = Math.max(curY + Math.max(rowMaxH, 32) + gapY, hit.y + hit.h + gapY);
            rowMaxH = 0;
          }
        }

        const px = Math.round(curX);
        const py = Math.round(curY);
        nextMap[ann.id] = { x: px, y: py, h, manual: false };
        occupied.push({ x: px, y: py, w, h });
        rowMaxH = Math.max(rowMaxH, h);
        curX = px + w + gapX;

        if (isNoteOrFree) {
          curX = padX;
          curY += rowMaxH + gapY;
          rowMaxH = 0;
        }
      }

      if (rowMaxH > 0) {
        curY += rowMaxH + gapY;
      }
    }

    const prevMap = this.summaryPositions();
    let changed = Object.keys(prevMap).length !== Object.keys(nextMap).length;
    if (!changed) {
      for (const ann of items) {
        const a = prevMap[ann.id];
        const b = nextMap[ann.id];
        if (!a || !b || Math.abs(a.x - b.x) >= 1 || Math.abs(a.y - b.y) >= 1 || a.h !== b.h) {
          changed = true;
          break;
        }
      }
    }

    if (changed) {
      this.summaryPositions.set(nextMap);
      if (pass < 1) {
        this.scheduleSummaryDomPack(pass + 1);
      }
    }
  }

  onSummaryFreeItemClick(event: MouseEvent, ann: TextAnnotation): void {
    if (this.suppressNextSummaryClick) {
      event.stopPropagation();
      return;
    }
    this.onTrayItemClick(event, ann);
  }

  startDraggingSummaryItem(event: MouseEvent, ann: TextAnnotation): void {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
    event.stopPropagation();

    const list = this.filteredTrayAnnotations();
    const curSel = this.selectedTrayIds();
    const idsToMove =
      curSel.size > 1 && curSel.has(ann.id) ? Array.from(curSel) : [ann.id];

    const scopeKey = this.currentSummaryScopeKey();
    const posMap = this.summaryPositions();
    const items = idsToMove.map((id) => {
      const idx = list.findIndex((a) => a.id === id);
      const p = posMap[id] ?? this.defaultSummaryPos(Math.max(0, idx));
      return { id, origX: p.x, origY: p.y };
    });

    this.draggingSummaryId.set(ann.id);
    this.summaryDragState = {
      primaryId: ann.id,
      scopeKey,
      startClientX: event.clientX,
      startClientY: event.clientY,
      items,
      prevManualSnapshot: JSON.parse(
        JSON.stringify(this.summaryManualByScope()[scopeKey] ?? {}),
      ),
      startedFromNonCustom: this.traySortMode() !== 'custom',
      baseOrderedIds: this.sortAnnotationsForTray([...this.annotations()]).map((a) => a.id),
      moved: false,
    };
  }

  /**
   * Synchronizes `customTrayOrder` with the visual (top-to-bottom, left-to-right) order
   * of blocks on the Free Summary Board so "Mi orden" stays consistent across Tarjetas & Resumen.
   */
  private syncCustomTrayOrderFromSummaryPositions(overrideBaseIds?: string[]): void {
    const visible = this.filteredTrayAnnotations();
    if (visible.length === 0) return;
    const posMap = this.summaryPositions();
    const visibleSortedIds = [...visible]
      .sort((a, b) => {
        const pa = posMap[a.id];
        const pb = posMap[b.id];
        const ya = pa?.y ?? 0;
        const yb = pb?.y ?? 0;
        if (Math.abs(ya - yb) > 18) return ya - yb;
        const xa = pa?.x ?? 0;
        const xb = pb?.x ?? 0;
        return xa - xb;
      })
      .map((a) => a.id);

    const visibleSet = new Set(visibleSortedIds);
    const fullIds = overrideBaseIds
      ? [...overrideBaseIds]
      : this.customTrayOrder().length > 0
        ? [...this.customTrayOrder()]
        : this.sortAnnotationsForTray([...this.annotations()]).map((a) => a.id);

    // Ensure every current annotation is represented
    for (const a of this.annotations()) {
      if (!fullIds.includes(a.id)) fullIds.push(a.id);
    }

    let cursor = 0;
    const merged = fullIds.map((id) =>
      visibleSet.has(id) ? (visibleSortedIds[cursor++] ?? id) : id,
    );
    this.customTrayOrder.set(merged);
    this.persistCustomTrayOrderForBlock(this.block.id, merged);
  }

  startResizingSummaryItem(event: MouseEvent, ann: TextAnnotation): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const itemEl = (event.currentTarget as HTMLElement).closest('.summary-free-item') as HTMLElement | null;
    if (!itemEl) return;

    const scopeKey = this.currentSummaryScopeKey();
    const posMap = this.summaryPositions();
    const idx = this.filteredTrayAnnotations().findIndex((a) => a.id === ann.id);
    if (!posMap[ann.id]) {
      const def = this.defaultSummaryPos(Math.max(0, idx));
      this.summaryPositions.set({ ...posMap, [ann.id]: def });
    }

    this.draggingSummaryId.set(ann.id);
    this.summaryResizeState = {
      id: ann.id,
      scopeKey,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origW: itemEl.offsetWidth,
      origH: itemEl.offsetHeight,
      prevManualSnapshot: JSON.parse(
        JSON.stringify(this.summaryManualByScope()[scopeKey] ?? {}),
      ),
      moved: false,
    };
  }

  startResizingTrayHeight(event: MouseEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const bodyEl = this.trayScrollBodyRef?.nativeElement;
    const origH = this.trayBodyHeightPx() ?? Math.max(160, Math.round(bodyEl?.offsetHeight ?? 320));
    this.trayHeightResizeState = {
      startClientY: event.clientY,
      origH,
      moved: false,
    };
  }

  fitAllAnnotationsSize(): void {
    this.trayBodyHeightPx.set(null);
    if (Object.keys(this.cardSizes()).length > 0) {
      this.cardSizes.set({});
    }
    const bodyEl = this.trayScrollBodyRef?.nativeElement;
    if (bodyEl) {
      bodyEl.querySelectorAll<HTMLElement>('.annotation-item').forEach((card) => {
        card.style.width = '';
        card.style.height = '';
      });
    }
    const scopeKey = this.currentSummaryScopeKey();
    const allManual = { ...this.summaryManualByScope() };
    const scopeManual = allManual[scopeKey];
    if (scopeManual) {
      let changed = false;
      const cleaned: Record<string, SummaryItemPos> = {};
      for (const [id, pos] of Object.entries(scopeManual)) {
        if (pos.resized) {
          changed = true;
          cleaned[id] = { x: pos.x, y: pos.y, manual: pos.manual, resized: false };
        } else {
          cleaned[id] = pos;
        }
      }
      if (changed) {
        allManual[scopeKey] = cleaned;
        this.summaryManualByScope.set(allManual);
        this.seedSummaryFreePositionsFromFlow(false);
        this.scheduleSummaryDomPack(0);
      }
    }
    this.saveCurrentViewPrefs();
  }

  hasCustomSizeForAnnotation(annId: string): boolean {
    if (this.cardSizes()[annId]) return true;
    const scopeKey = this.currentSummaryScopeKey();
    return !!this.summaryManualByScope()[scopeKey]?.[annId]?.resized;
  }

  resetSingleAnnotationSize(annId: string): void {
    if (this.cardSizes()[annId]) {
      const next = { ...this.cardSizes() };
      delete next[annId];
      this.cardSizes.set(next);
    }
    const scopeKey = this.currentSummaryScopeKey();
    const allManual = { ...this.summaryManualByScope() };
    const scopeManual = allManual[scopeKey];
    if (scopeManual?.[annId]?.resized) {
      allManual[scopeKey] = {
        ...scopeManual,
        [annId]: { x: scopeManual[annId].x, y: scopeManual[annId].y, manual: true, resized: false },
      };
      this.summaryManualByScope.set(allManual);
      this.seedSummaryFreePositionsFromFlow(false);
      this.scheduleSummaryDomPack(0);
    }
    this.saveCurrentViewPrefs();
  }

  loadMoreTrayItems(): void {
    this.trayRenderLimit.update((n) => n + 60);
  }

  showAllTrayItems(): void {
    this.trayRenderLimit.set(Math.max(60, this.filteredTrayAnnotations().length));
  }

  getCardSize(annId: string): { w: number; h: number } | null {
    return this.cardSizes()[annId] ?? null;
  }

  captureCardResize(event: MouseEvent, annId: string): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (!el.style.width && !el.style.height) return;
    const prev = this.cardSizes()[annId];
    if (prev && Math.abs(prev.w - w) < 3 && Math.abs(prev.h - h) < 3) return;
    this.cardSizes.set({ ...this.cardSizes(), [annId]: { w, h } });
    this.saveCurrentViewPrefs();
  }

  startResizingNoteCard(event: MouseEvent, ann: TextAnnotation, pageNumber: number): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const cardEl = (event.currentTarget as HTMLElement).closest('.pdf-floating-note') as HTMLElement | null;
    const stageEl = this.findStageElement(pageNumber);
    if (!cardEl || !stageEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    this.expandedNoteId.set(ann.id);
    this.draggingNoteId.set(ann.id);
    this.freeTextResizeState = {
      ann,
      pageNumber,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origWidthNorm: ann.noteFormatJson?.boxWidth ?? cardRect.width / stageRect.width,
      origHeightNorm: ann.noteFormatJson?.boxHeight ?? cardRect.height / stageRect.height,
      moved: false,
    };
  }

  startResizingFreeText(event: MouseEvent, ann: TextAnnotation, pageNumber: number): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const boxEl = (event.currentTarget as HTMLElement).closest('.pdf-free-text-box') as HTMLElement | null;
    const stageEl = this.findStageElement(pageNumber);
    if (!boxEl || !stageEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    const boxRect = boxEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    this.draggingNoteId.set(ann.id);
    this.freeTextResizeState = {
      ann,
      pageNumber,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origWidthNorm: ann.noteFormatJson?.boxWidth ?? boxRect.width / stageRect.width,
      origHeightNorm: ann.noteFormatJson?.boxHeight ?? boxRect.height / stageRect.height,
      moved: false,
    };
  }

  setEditingFreeTextBg(colorHex: string | null): void {
    this.editingNoteFormat.set({
      ...this.editingNoteFormat(),
      bgColorHex: colorHex,
    });
  }

  changeFreeTextBgColor(ann: TextAnnotation, bgColorHex: string | null): void {
    this.closeContextMenu();
    const before = this.cloneAnn(ann);
    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      kind: 'free_text',
      bgColorHex,
    };
    const nextColor = bgColorHex ?? ann.colorHex;

    if (ann.id.startsWith('local-')) {
      this.pushPdfUndo({ kind: 'update', before, label: 'color de fondo' });
      this.setAnnotationsAndBroadcast(
        this.annotations().map((a) =>
          a.id === ann.id ? { ...a, colorHex: nextColor, noteFormatJson: nextFormat } : a,
        ),
      );
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi
      .updateAnnotation(ann.id, { colorHex: nextColor, noteFormatJson: nextFormat })
      .subscribe({
        next: (saved) => {
          this.pushPdfUndo({ kind: 'update', before, label: 'color de fondo' });
          this.setAnnotationsAndBroadcast(
            this.annotations().map((a) => (a.id === saved.id ? saved : a)),
          );
          this.unsavedPdfChanges.update((c) => c + 1);
        },
        error: () => {
          this.errorMessage.set('No se pudo cambiar el color de fondo del texto libre.');
        },
      });
  }

  adjustFreeTextFontSize(ann: TextAnnotation, deltaPx: number): void {
    const before = this.cloneAnn(ann);
    const currentPx =
      ann.noteFormatJson?.fontSizePx ??
      (ann.noteFormatJson?.fontSize === 'sm'
        ? 12
        : ann.noteFormatJson?.fontSize === 'lg'
          ? 17
          : 14);
    const nextPx = Math.max(9, Math.min(36, currentPx + deltaPx));
    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      kind: 'free_text',
      fontSizePx: nextPx,
    };

    if (ann.id.startsWith('local-')) {
      this.pushPdfUndo({ kind: 'update', before, label: 'tamaño de letra' });
      this.setAnnotationsAndBroadcast(
        this.annotations().map((a) => (a.id === ann.id ? { ...a, noteFormatJson: nextFormat } : a)),
      );
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi.updateAnnotation(ann.id, { noteFormatJson: nextFormat }).subscribe({
      next: (saved) => {
        this.pushPdfUndo({ kind: 'update', before, label: 'tamaño de letra' });
        this.setAnnotationsAndBroadcast(
          this.annotations().map((a) => (a.id === saved.id ? saved : a)),
        );
        this.unsavedPdfChanges.update((c) => c + 1);
      },
    });
  }

  cancelDocumentScan(): void {
    this.scanRunId += 1;
    this.scanProgress.set(null);
  }

  private async scanDocumentPagesProgressively(
    fromPage: number,
    toPage: number,
    label: string,
    forceAll = false,
  ): Promise<number> {
    if (!this.pdfDoc) return 0;
    const lo = Math.max(1, Math.min(fromPage, this.totalPages()));
    const hi = Math.max(lo, Math.min(toPage, this.totalPages()));

    const pagesToScan: number[] = [];
    for (let p = lo; p <= hi; p += 1) {
      if (forceAll || !this.scannedDocumentPages.has(p)) {
        pagesToScan.push(p);
      }
    }
    if (pagesToScan.length === 0) {
      return 0;
    }

    if (forceAll) {
      // User explicitly asked to bring ALL annotations currently inside the PDF file:
      // clear deletedExternalUids so previously dismissed marks present in the PDF can be re-imported!
      if (this.deletedExternalUids().length > 0) {
        this.deletedExternalUids.set([]);
        this.saveCurrentViewPrefs();
        this.persistBlockMetadata(this.totalPages(), this.currentPage());
      }
    }

    const runId = ++this.scanRunId;
    let foundTotal = 0;

    this.scanProgress.set({
      active: true,
      current: 0,
      total: pagesToScan.length,
      found: 0,
      label,
    });

    try {
      for (let i = 0; i < pagesToScan.length; i += 1) {
        if (runId !== this.scanRunId || !this.pdfDoc) {
          return foundTotal;
        }
        const pageNum = pagesToScan[i];
        try {
          const page = await this.pdfDoc.getPage(pageNum);
          if (runId !== this.scanRunId) return foundTotal;

          const extList = await this.interop.extractPageExternalAnnotations(
            page,
            pageNum,
            this.activeBlob,
          );
          if (runId !== this.scanRunId) return foundTotal;

          // Reconcile any existing DB annotations on this page (fixes over-captured text & FreeText kind)
          await this.reconcileExistingExternalAnnotations(extList, [page], [pageNum]);

          if (this.pdfSettings.settings().autoImportExternal || forceAll) {
            this.autoImportedPages.add(pageNum);
            const candidates = this.interop.filterUnimportedExternal(
              extList,
              this.annotations(),
              forceAll ? [] : this.deletedExternalUids(),
            );
            if (candidates.length > 0) {
              const createdBatch: TextAnnotation[] = [];
              for (const ext of candidates) {
                if (runId !== this.scanRunId) return foundTotal;
                try {
                  const created = await this.persistExternalAnnotation(ext);
                  createdBatch.push(created);
                  foundTotal += 1;
                } catch {
                  // Non-blocking
                }
              }
              if (createdBatch.length > 0) {
                // Merge into LIVE annotations() so concurrent page renders / reconciles are NEVER overwritten!
                let merged = [...this.annotations()];
                for (const created of createdBatch) {
                  merged = this.mergeAnnotationIntoList(merged, created);
                }
                this.setAnnotationsAndBroadcast(merged);
              }
            }
          }

          this.scannedDocumentPages.add(pageNum);
        } catch {
          // Continue scanning remaining pages if one page fails
        }

        if ((i + 1) % 2 === 0 || i === pagesToScan.length - 1) {
          this.scanProgress.set({
            active: true,
            current: i + 1,
            total: pagesToScan.length,
            found: foundTotal,
            label,
          });
          // Yield to browser paint so progress bar animates smoothly & UI stays interactive
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    } finally {
      if (runId === this.scanRunId) {
        this.scanProgress.set(null);
      }
    }

    return foundTotal;
  }

  setTrayViewMode(mode: TrayViewMode): void {
    this.trayViewMode.set(mode);
    try {
      localStorage.setItem('nodaria_tray_view_mode', mode);
    } catch {
      // Ignore
    }
    this.saveCurrentViewPrefs();
  }

  toggleTrayMetadata(): void {
    const next = !this.showTrayMetadata();
    this.showTrayMetadata.set(next);
    try {
      localStorage.setItem('nodaria_tray_show_meta', next ? '1' : '0');
    } catch {
      // Ignore
    }
    this.saveCurrentViewPrefs();
  }

  setTraySortMode(mode: TraySortMode): void {
    if (mode === 'custom' && this.customTrayOrder().length === 0) {
      const initialIds = this.sortAnnotationsForTray([...this.annotations()]).map((a) => a.id);
      this.customTrayOrder.set(initialIds);
      this.persistCustomTrayOrderForBlock(this.block.id, initialIds);
    }
    this.traySortMode.set(mode);
    if (this.summaryFreeLayout() && this.trayViewMode() === 'summary') {
      this.seedSummaryFreePositionsFromFlow(false);
      this.scheduleSummaryDomPack(0);
    }
    this.saveCurrentViewPrefs();
  }

  toggleAlphabeticalSort(): void {
    const next: TraySortMode = this.traySortMode() === 'alpha_asc' ? 'alpha_desc' : 'alpha_asc';
    this.setTraySortMode(next);
  }

  resetTrayOrder(): void {
    this.setTraySortMode('pdf');
  }

  onTrayDragStart(event: DragEvent, annId: string): void {
    this.draggingTrayAnnId.set(annId);
    event.dataTransfer?.setData('text/plain', annId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  onTrayDragOver(event: DragEvent, targetId: string): void {
    const sourceId = this.draggingTrayAnnId();
    if (!sourceId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (sourceId === targetId) {
      this.dragOverAnnId.set(null);
      return;
    }
    const el = event.currentTarget as HTMLElement | null;
    if (el) {
      const rect = el.getBoundingClientRect();
      const side: 'before' | 'after' =
        event.clientX >= rect.left + rect.width / 2 ? 'after' : 'before';
      this.dragOverAnnSide.set(side);
    }
    this.dragOverAnnId.set(targetId);
  }

  onTrayDragLeave(event: DragEvent, targetId: string): void {
    const current = event.currentTarget as HTMLElement | null;
    const related = event.relatedTarget as Node | null;
    if (current && related && current.contains(related)) return;
    if (this.dragOverAnnId() === targetId) {
      this.dragOverAnnId.set(null);
    }
  }

  onTrayDrop(event: DragEvent, targetId: string): void {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = this.draggingTrayAnnId();
    let side = this.dragOverAnnSide();
    const el = event.currentTarget as HTMLElement | null;
    if (el) {
      const rect = el.getBoundingClientRect();
      side = event.clientX >= rect.left + rect.width / 2 ? 'after' : 'before';
    }
    this.draggingTrayAnnId.set(null);
    this.dragOverAnnId.set(null);
    if (!sourceId || sourceId === targetId) return;
    this.applyTrayReorder(sourceId, targetId, side);
  }

  onTrayContainerDragOver(
    event: DragEvent,
    selector: string,
    datasetKey: 'trayAnnId' | 'flowId',
  ): void {
    const sourceId = this.draggingTrayAnnId();
    if (!sourceId) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    const container = event.currentTarget as HTMLElement | null;
    if (!container) return;
    const resolved = this.resolveTrayDropFromPoint(
      container,
      selector,
      datasetKey,
      event.clientX,
      event.clientY,
      sourceId,
    );
    if (!resolved) {
      this.dragOverAnnId.set(null);
      return;
    }
    this.dragOverAnnId.set(resolved.targetId);
    this.dragOverAnnSide.set(resolved.side);
  }

  onTrayContainerDrop(
    event: DragEvent,
    selector: string,
    datasetKey: 'trayAnnId' | 'flowId',
  ): void {
    const sourceId = this.draggingTrayAnnId();
    if (!sourceId) return;
    event.preventDefault();
    const container = event.currentTarget as HTMLElement | null;
    const resolved = container
      ? this.resolveTrayDropFromPoint(
          container,
          selector,
          datasetKey,
          event.clientX,
          event.clientY,
          sourceId,
        )
      : null;
    const fallbackTarget = this.dragOverAnnId();
    const fallbackSide = this.dragOverAnnSide();
    this.draggingTrayAnnId.set(null);
    this.dragOverAnnId.set(null);

    const targetId = resolved?.targetId ?? fallbackTarget;
    const side = resolved?.side ?? fallbackSide;
    if (!targetId || targetId === sourceId) return;
    this.applyTrayReorder(sourceId, targetId, side);
  }

  private resolveTrayDropFromPoint(
    container: HTMLElement,
    selector: string,
    datasetKey: 'trayAnnId' | 'flowId',
    clientX: number,
    clientY: number,
    sourceId: string,
  ): { targetId: string; side: 'before' | 'after' } | null {
    const items: Array<{ id: string; rect: DOMRect }> = [];
    container.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      const id = el.dataset[datasetKey];
      if (!id) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      items.push({ id, rect });
    });
    if (items.length === 0) return null;

    // Pick cards on the visual row closest to clientY
    let rowItems = items.filter((it) => clientY >= it.rect.top - 10 && clientY <= it.rect.bottom + 10);
    if (rowItems.length === 0) {
      let bestDist = Infinity;
      let bestCenterY = items[0].rect.top + items[0].rect.height / 2;
      for (const it of items) {
        const cy = it.rect.top + it.rect.height / 2;
        const d = Math.abs(clientY - cy);
        if (d < bestDist) {
          bestDist = d;
          bestCenterY = cy;
        }
      }
      rowItems = items.filter(
        (it) => Math.abs(it.rect.top + it.rect.height / 2 - bestCenterY) <= Math.max(it.rect.height, 44),
      );
    }

    rowItems.sort((a, b) => a.rect.left - b.rect.left);
    if (rowItems.length === 0) return null;

    for (const it of rowItems) {
      const midX = it.rect.left + it.rect.width / 2;
      if (clientX < midX) {
        if (it.id === sourceId) return null;
        return { targetId: it.id, side: 'before' };
      }
    }

    const last = rowItems[rowItems.length - 1];
    if (last.id === sourceId) return null;
    return { targetId: last.id, side: 'after' };
  }

  private applyTrayReorder(
    sourceId: string,
    targetId: string,
    side: 'before' | 'after',
  ): void {
    const prevOrder = [...this.customTrayOrder()];
    const prevSortMode = this.traySortMode();

    const currentOrderedIds = this.sortAnnotationsForTray([...this.annotations()]).map((a) => a.id);
    const fromIdx = currentOrderedIds.indexOf(sourceId);
    if (fromIdx < 0) return;

    currentOrderedIds.splice(fromIdx, 1);
    const targetIdx = currentOrderedIds.indexOf(targetId);
    if (targetIdx < 0) return;

    const insertIdx = side === 'after' ? targetIdx + 1 : targetIdx;
    currentOrderedIds.splice(insertIdx, 0, sourceId);

    this.pushPdfUndo({
      kind: 'tray_order',
      prevOrder,
      prevSortMode,
      label: 'reordenar anotaciones',
    });
    this.customTrayOrder.set(currentOrderedIds);
    this.persistCustomTrayOrderForBlock(this.block.id, currentOrderedIds);
    this.traySortMode.set('custom');
    this.saveCurrentViewPrefs();
  }

  onTrayDragEnd(): void {
    this.draggingTrayAnnId.set(null);
    this.dragOverAnnId.set(null);
  }

  toggleNoteVsFreeText(ann: TextAnnotation): void {
    if (ann.annotationType !== 'note') return;
    const before = this.cloneAnn(ann);
    const isCurrentlyFree = ann.noteFormatJson?.kind === 'free_text';
    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      kind: isCurrentlyFree ? 'note' : 'free_text',
      isFreeNote: true,
    };

    if (ann.id.startsWith('local-')) {
      const updated: TextAnnotation = { ...ann, noteFormatJson: nextFormat };
      this.pushPdfUndo({ kind: 'update', before, label: 'cambio de tipo' });
      this.setAnnotationsAndBroadcast(
        this.annotations().map((a) => (a.id === updated.id ? updated : a)),
      );
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi.updateAnnotation(ann.id, { noteFormatJson: nextFormat }).subscribe({
      next: (saved) => {
        this.pushPdfUndo({ kind: 'update', before, label: 'cambio de tipo' });
        this.setAnnotationsAndBroadcast(
          this.annotations().map((a) => (a.id === saved.id ? saved : a)),
        );
        this.unsavedPdfChanges.update((c) => c + 1);
      },
    });
  }

  async createAutoSubgroupsByTypeAndColor(): Promise<void> {
    const groups = this.dynamicTypeColorGroups();
    if (groups.length === 0) return;

    const result = await this.dialog.checklist({
      title: 'Crear subgrupos según lo que existe ahora',
      message:
        'Elige qué subgrupos automáticos quieres crear y completar con las anotaciones actuales de esta vista:',
      items: groups.map((g) => ({
        id: g.key,
        label: g.label,
        subtitle: `${g.items.length} anotación(es)`,
        checked: true,
      })),
      confirmLabel: 'Crear subgrupos elegidos',
      cancelLabel: 'Cancelar',
    });

    if (!result.confirmed || result.selectedIds.length === 0) return;

    const chosenKeys = new Set(result.selectedIds);
    const chosenGroups = groups.filter((g) => chosenKeys.has(g.key));
    const nextEmpty = [...this.savedEmptyGroups()];
    const beforeList: TextAnnotation[] = [];
    let assignedCount = 0;

    for (const grp of chosenGroups) {
      if (!this.customGroups().includes(grp.label) && !nextEmpty.includes(grp.label)) {
        nextEmpty.push(grp.label);
      }
      for (const ann of grp.items) {
        if ((ann.groupTitle ?? '').trim() !== grp.label) {
          beforeList.push(this.cloneAnn(ann));
          this.assignAnnotationToGroup(ann, grp.label, false);
          assignedCount += 1;
        }
      }
    }

    if (beforeList.length > 0) {
      this.pushPdfUndo({ kind: 'batch_update', beforeList, label: 'subgrupos automáticos' });
    }

    this.savedEmptyGroups.set(nextEmpty);
    this.persistSavedGroupsForBlock(this.block.id, nextEmpty);
    this.trayGroupBy.set('custom');
    this.activeGroupFilter.set(chosenGroups[0]?.label ?? '__all__');
    this.saveCurrentViewPrefs();
    this.infoMessage.set(
      `Se actualizaron ${chosenGroups.length} subgrupo(s) (${assignedCount} anotación(es) clasificadas).`,
    );
  }

  async saveFilteredAsCustomSubgroup(): Promise<void> {
    const list = this.filteredTrayAnnotations();
    if (list.length === 0) return;
    const currentEntry = this.groupIndexEntries().find((e) => e.key === this.activeGroupFilter());
    const name = await this.dialog.prompt({
      title: 'Guardar grupo personalizado',
      message: `Se asignarán ${list.length} anotación(es) a un subgrupo propio:`,
      defaultValue: currentEntry?.label ?? '',
      placeholder: 'Ej. Resaltados importantes, Repaso pág. 50…',
      confirmLabel: 'Guardar subgrupo',
    });
    if (!name) return;

    if (!this.customGroups().includes(name)) {
      const next = [...this.savedEmptyGroups(), name];
      this.savedEmptyGroups.set(next);
      this.persistSavedGroupsForBlock(this.block.id, next);
    }
    for (const ann of list) {
      this.assignAnnotationToGroup(ann, name);
    }
    this.trayGroupBy.set('custom');
    this.activeGroupFilter.set(name);
  }

  createCustomGroup(): void {
    const title = this.newGroupTitleInput().trim();
    if (!title) return;
    if (!this.customGroups().includes(title)) {
      const next = [...this.savedEmptyGroups(), title];
      this.savedEmptyGroups.set(next);
      this.persistSavedGroupsForBlock(this.block.id, next);
    }
    this.activeGroupFilter.set(title);
    this.newGroupTitleInput.set('');
    this.showNewGroupForm.set(false);
  }

  async renameCustomGroup(oldName: string): Promise<void> {
    const nextName = await this.dialog.prompt({
      title: 'Renombrar subgrupo',
      message: 'Escribe el nuevo nombre para este subgrupo de anotaciones:',
      defaultValue: oldName,
      placeholder: 'Nombre del subgrupo',
      confirmLabel: 'Renombrar',
    });
    if (!nextName || nextName === oldName) return;

    const updatedEmpty = this.savedEmptyGroups().map((g) => (g === oldName ? nextName : g));
    if (!updatedEmpty.includes(nextName)) {
      updatedEmpty.push(nextName);
    }
    this.savedEmptyGroups.set(updatedEmpty);
    this.persistSavedGroupsForBlock(this.block.id, updatedEmpty);

    if (this.activeGroupFilter() === oldName) {
      this.activeGroupFilter.set(nextName);
    }

    const affected = this.annotations().filter((a) => (a.groupTitle ?? '').trim() === oldName);
    for (const ann of affected) {
      this.assignAnnotationToGroup(ann, nextName);
    }
  }

  async removeCustomGroup(groupName: string): Promise<void> {
    const ok = await this.dialog.confirm({
      title: 'Quitar subgrupo',
      message: `¿Quitar el subgrupo “${groupName}”?`,
      details: ['Las anotaciones de este subgrupo no se eliminarán; pasarán a "Sin subgrupo".'],
      confirmLabel: 'Quitar subgrupo',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    const updatedEmpty = this.savedEmptyGroups().filter((g) => g !== groupName);
    this.savedEmptyGroups.set(updatedEmpty);
    this.persistSavedGroupsForBlock(this.block.id, updatedEmpty);

    if (this.activeGroupFilter() === groupName) {
      this.activeGroupFilter.set('__all__');
    }

    const affected = this.annotations().filter((a) => (a.groupTitle ?? '').trim() === groupName);
    for (const ann of affected) {
      this.assignAnnotationToGroup(ann, '');
    }
  }

  // --- Interactive PDF Bookmarks Panel & ISO 32000 Outlines Management ---
  toggleBookmarksPanel(): void {
    this.hasExplicitBookmarksPanelPref = true;
    this.showBookmarksPanel.set(!this.showBookmarksPanel());
    this.saveCurrentViewPrefs();
  }

  setBookmarksDock(dock: BookmarksDockPosition): void {
    this.bookmarksDock.set(dock);
    this.saveCurrentViewPrefs();
  }

  adjustBookmarksFontSize(delta: number): void {
    const next = Math.max(10, Math.min(22, this.bookmarksFontSizePx() + delta));
    this.bookmarksFontSizePx.set(next);
    this.saveCurrentViewPrefs();
  }

  startResizingBookmarksPanel(event: MouseEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const dock = this.bookmarksDock();
    this.bookmarksResizeState = {
      dock,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origSize:
        dock === 'left' || dock === 'right'
          ? this.bookmarksPanelWidth()
          : this.bookmarksPanelHeight(),
    };
  }

  createBookmarkFromPendingSelection(): void {
    const pending = this.pendingSelection();
    if (!pending) return;
    const text = (pending.selectedText ?? '').replace(/\s+/g, ' ').trim();
    const destY = pending.rects[0]?.y ?? 0.04;
    const pageNum = pending.pageNumber;
    this.clearPendingSelection();
    void this.createBookmarkAt(pageNum, destY, null, text);
  }

  createBookmarkWithCurrentSelection(parentId: string | null): void {
    const pending = this.pendingSelection();
    const rawBrowserSel = window.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? '';
    const suggested = (pending?.selectedText ?? rawBrowserSel).trim();
    const pageNum = pending?.pageNumber ?? this.currentPage();
    const destY = pending?.rects[0]?.y ?? 0.04;
    if (pending) {
      this.clearPendingSelection();
    }
    void this.createBookmarkAt(pageNum, destY, parentId, suggested);
  }

  toggleBookmarkExpand(id: string, event: MouseEvent): void {
    event.stopPropagation();
    const toggleTree = (items: PdfBookmarkItem[]): PdfBookmarkItem[] =>
      items.map((item) => ({
        ...item,
        expanded: item.id === id ? !item.expanded : item.expanded,
        children: toggleTree(item.children ?? []),
      }));
    this.bookmarks.set(toggleTree(this.bookmarks()));
  }

  goToBookmark(bm: PdfBookmarkItem): void {
    this.activeBookmarkId.set(bm.id);
    const destY = typeof bm.destY === 'number' && Number.isFinite(bm.destY) ? bm.destY : 0.03;
    this.bookmarkHighlight.set({
      pageNumber: bm.pageNumber,
      destY,
      title: bm.title,
    });
    if (this.bookmarkHighlightTimer) {
      clearTimeout(this.bookmarkHighlightTimer);
    }
    this.bookmarkHighlightTimer = setTimeout(() => {
      this.bookmarkHighlight.set(null);
    }, 5500);

    const alreadyVisible = this.visiblePageSlots().some((s) => s.pageNumber === bm.pageNumber);
    if (alreadyVisible) {
      this.scrollBookmarkHighlightIntoView(bm.pageNumber);
    } else {
      this.pendingScrollToBookmark = true;
      this.goToPage(bm.pageNumber, true);
    }
  }

  async createBookmarkAt(
    pageNumber: number,
    destY: number,
    parentId: string | null,
    suggestedTitle = '',
  ): Promise<void> {
    const browserSel = suggestedTitle
      ? suggestedTitle
      : (window.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? '');
    const cleanSuggested = browserSel.length > 140 ? `${browserSel.slice(0, 137)}…` : browserSel;

    const title = await this.dialog.prompt({
      title: parentId ? 'Nuevo submarcador' : 'Nuevo marcador del PDF',
      message: `Escribe o ajusta el título del marcador para la página ${pageNumber}:`,
      defaultValue: cleanSuggested,
      placeholder: 'Ej. Capítulo 3, Algoritmo de búsqueda…',
      confirmLabel: 'Crear marcador',
    });
    if (!title) return;

    const newItem: PdfBookmarkItem = {
      id: `bm-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      pageNumber,
      destY: Number(this.clamp01(destY).toFixed(4)),
      children: [],
      expanded: true,
      isCustom: true,
    };

    const insertInPdfOrder = (list: PdfBookmarkItem[], item: PdfBookmarkItem): PdfBookmarkItem[] => {
      const next = [...list];
      const itemY = item.destY ?? 0;
      const idx = next.findIndex((existing) => {
        if (existing.pageNumber !== item.pageNumber) {
          return existing.pageNumber > item.pageNumber;
        }
        return (existing.destY ?? 0) > itemY;
      });
      if (idx === -1) {
        next.push(item);
      } else {
        next.splice(idx, 0, item);
      }
      return next;
    };

    if (!parentId) {
      this.bookmarks.set(insertInPdfOrder(this.bookmarks(), newItem));
    } else {
      const insertChild = (items: PdfBookmarkItem[]): PdfBookmarkItem[] =>
        items.map((item) => {
          if (item.id === parentId) {
            return {
              ...item,
              expanded: true,
              children: insertInPdfOrder(item.children ?? [], newItem),
            };
          }
          const updatedChildren = insertChild(item.children ?? []);
          const containsParent = this.treeContainsId(updatedChildren, newItem.id);
          return {
            ...item,
            ...(containsParent ? { expanded: true } : {}),
            children: updatedChildren,
          };
        });
      this.bookmarks.set(insertChild(this.bookmarks()));
    }

    this.bookmarksDirty.set(true);
    this.showBookmarksPanel.set(true);
    this.hasExplicitBookmarksPanelPref = true;
    this.bookmarkSearchQuery.set('');
    this.unsavedPdfChanges.update((c) => c + 1);
    this.saveCurrentViewPrefs();

    // Highlight & gently breathe the newly created bookmark in the list and scroll it into view!
    this.newlyCreatedBookmarkId.set(newItem.id);
    if (this.newlyCreatedBookmarkTimer) {
      clearTimeout(this.newlyCreatedBookmarkTimer);
    }
    this.newlyCreatedBookmarkTimer = setTimeout(() => {
      this.newlyCreatedBookmarkId.set(null);
    }, 4500);

    setTimeout(() => {
      const rowEl = this.bookmarksListRef?.nativeElement.querySelector<HTMLElement>(
        `[data-bm-id="${newItem.id}"]`,
      );
      rowEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);

    this.goToBookmark(newItem);
    this.infoMessage.set(
      `Marcador “${title}” creado en su orden del PDF (pág. ${pageNumber}). Pulsa "Guardar en PDF" para incluirlo en el archivo.`,
    );
  }

  // --- Drag & Drop Reordering / Nesting of Bookmarks ---
  onBookmarkDragStart(event: DragEvent, bookmarkId: string): void {
    this.draggingBookmarkId.set(bookmarkId);
    event.dataTransfer?.setData('text/plain', bookmarkId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  onBookmarkDragOver(event: DragEvent, targetId: string): void {
    const srcId = this.draggingBookmarkId();
    if (!srcId || srcId === targetId) return;
    event.preventDefault();

    const rowEl = event.currentTarget as HTMLElement | null;
    if (!rowEl) return;
    const rect = rowEl.getBoundingClientRect();
    const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;

    let pos: 'before' | 'after' | 'inside' = 'before';
    if (relY < 0.3) {
      pos = 'before';
    } else if (relY > 0.7) {
      pos = 'after';
    } else {
      pos = 'inside';
    }

    this.dragOverBookmarkId.set(targetId);
    this.dragOverBookmarkPos.set(pos);
  }

  onBookmarkDragLeave(targetId: string): void {
    if (this.dragOverBookmarkId() === targetId) {
      this.dragOverBookmarkId.set(null);
    }
  }

  onBookmarkDrop(event: DragEvent, targetId: string): void {
    event.preventDefault();
    const srcId = this.draggingBookmarkId();
    const dropPos = this.dragOverBookmarkPos();
    this.draggingBookmarkId.set(null);
    this.dragOverBookmarkId.set(null);
    if (!srcId || srcId === targetId) return;

    const extracted = this.extractBookmarkFromTree(this.bookmarks(), srcId);
    if (!extracted.removed) return;

    // Prevent dropping a parent bookmark inside one of its own descendants
    if (this.treeContainsId(extracted.removed.children ?? [], targetId)) {
      return;
    }

    const updatedTree = this.insertBookmarkRelative(
      extracted.tree,
      targetId,
      extracted.removed,
      dropPos,
    );

    this.bookmarks.set(updatedTree);
    this.bookmarksDirty.set(true);
    this.unsavedPdfChanges.update((c) => c + 1);
    this.saveCurrentViewPrefs();
  }

  onBookmarkDragEnd(): void {
    this.draggingBookmarkId.set(null);
    this.dragOverBookmarkId.set(null);
  }

  private treeContainsId(items: PdfBookmarkItem[], id: string): boolean {
    for (const item of items) {
      if (item.id === id) return true;
      if (item.children && this.treeContainsId(item.children, id)) return true;
    }
    return false;
  }

  private extractBookmarkFromTree(
    items: PdfBookmarkItem[],
    id: string,
  ): { tree: PdfBookmarkItem[]; removed: PdfBookmarkItem | null } {
    let removed: PdfBookmarkItem | null = null;
    const walk = (list: PdfBookmarkItem[]): PdfBookmarkItem[] => {
      const result: PdfBookmarkItem[] = [];
      for (const item of list) {
        if (item.id === id) {
          removed = item;
          continue;
        }
        const nextChildren = item.children && item.children.length > 0 ? walk(item.children) : [];
        result.push({ ...item, children: nextChildren });
      }
      return result;
    };
    const tree = walk(items);
    return { tree, removed };
  }

  private insertBookmarkRelative(
    items: PdfBookmarkItem[],
    targetId: string,
    toInsert: PdfBookmarkItem,
    position: 'before' | 'after' | 'inside',
  ): PdfBookmarkItem[] {
    const result: PdfBookmarkItem[] = [];
    for (const item of items) {
      if (item.id === targetId) {
        if (position === 'before') {
          result.push(toInsert);
          result.push(item);
        } else if (position === 'after') {
          result.push(item);
          result.push(toInsert);
        } else {
          result.push({
            ...item,
            expanded: true,
            children: [...(item.children ?? []), toInsert],
          });
        }
        continue;
      }
      result.push({
        ...item,
        children:
          item.children && item.children.length > 0
            ? this.insertBookmarkRelative(item.children, targetId, toInsert, position)
            : [],
      });
    }
    return result;
  }

  async renameBookmark(bm: PdfBookmarkItem): Promise<void> {
    const nextTitle = await this.dialog.prompt({
      title: 'Cambiar nombre del marcador',
      message: 'Escribe el nuevo nombre para este marcador:',
      defaultValue: bm.title,
      placeholder: 'Título del marcador',
      confirmLabel: 'Guardar',
    });
    if (!nextTitle || nextTitle === bm.title) return;

    const renameTree = (items: PdfBookmarkItem[]): PdfBookmarkItem[] =>
      items.map((item) => ({
        ...item,
        title: item.id === bm.id ? nextTitle : item.title,
        children: renameTree(item.children ?? []),
      }));
    this.bookmarks.set(renameTree(this.bookmarks()));
    this.bookmarksDirty.set(true);
    this.unsavedPdfChanges.update((c) => c + 1);
    this.saveCurrentViewPrefs();
  }

  async deleteBookmark(bm: PdfBookmarkItem): Promise<void> {
    const ok = await this.dialog.confirm({
      title: 'Eliminar marcador',
      message: `¿Eliminar el marcador “${bm.title}”?`,
      details:
        bm.children && bm.children.length > 0
          ? ['También se quitarán sus submarcadores asociados.']
          : undefined,
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;

    const removeTree = (items: PdfBookmarkItem[]): PdfBookmarkItem[] =>
      items
        .filter((item) => item.id !== bm.id)
        .map((item) => ({ ...item, children: removeTree(item.children ?? []) }));

    this.bookmarks.set(removeTree(this.bookmarks()));
    if (this.activeBookmarkId() === bm.id) {
      this.activeBookmarkId.set(null);
      this.bookmarkHighlight.set(null);
    }
    this.bookmarksDirty.set(true);
    this.unsavedPdfChanges.update((c) => c + 1);
    this.saveCurrentViewPrefs();
  }

  private scrollBookmarkHighlightIntoView(pageNumber: number): void {
    setTimeout(() => {
      const el = this.pagesHostRef?.nativeElement.querySelector<HTMLElement>(
        `[data-bm-hl="${pageNumber}"]`,
      );
      el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }, 80);
  }

  // --- Formatting Helpers (cached SafeHtml so DOM inside free texts/notes is NEVER destroyed between double-click clicks!) ---
  formatNoteHtml(raw: string | null | undefined): SafeHtml {
    const key = raw ?? '';
    const cached = this.safeHtmlCache.get(key);
    if (cached) return cached;
    const safe = this.sanitizer.bypassSecurityTrustHtml(renderFormattedNoteHtml(raw));
    if (this.safeHtmlCache.size > 600) {
      this.safeHtmlCache.clear();
    }
    this.safeHtmlCache.set(key, safe);
    return safe;
  }

  plainPreview(raw: string | null | undefined, maxLen: number): string {
    const plain = stripNoteFormatting(raw);
    if (!plain) return '';
    return plain.length > maxLen ? `${plain.slice(0, maxLen - 1)}…` : plain;
  }

  setEditingFontSize(size: 'sm' | 'md' | 'lg'): void {
    this.editingNoteFormat.set({ ...this.editingNoteFormat(), fontSize: size });
  }

  formatAnnotationKind(ann: TextAnnotation): string {
    if (ann.noteFormatJson?.kind === 'drawing' && ann.noteFormatJson.drawing) {
      const shape = ann.noteFormatJson.drawing.shapeType;
      if (shape === 'ink') return 'Dibujo';
      if (shape === 'circle') return 'Óvalo / Círculo';
      if (shape === 'square') return 'Rectángulo';
      if (shape === 'line') return 'Línea';
      if (shape === 'polyline') return 'Trazo poligonal';
      if (shape === 'polygon') return 'Polígono';
      if (shape === 'stamp') return 'Figura / Sello';
      return 'Dibujo / Figura';
    }
    if (ann.annotationType === 'highlight') return 'Resaltado';
    if (ann.annotationType === 'underline') return 'Subrayado';
    if (ann.noteFormatJson?.kind === 'free_text') return 'Texto libre';
    return 'Nota';
  }

  // --- PDF File Authorization, Relink, Import, Export & Repair ---
  async authorizeStoredHandle(): Promise<void> {
    const handle = this.needsPermissionHandle();
    if (!handle) return;
    this.errorMessage.set(null);
    this.loadingPdf.set(true);

    try {
      const mode =
        this.pdfSettings.effectiveWriteMode() === 'direct_manual' ? 'readwrite' : 'read';
      const file = await this.pdfStorage.authorizeAndReadHandle(handle, mode);
      if (!file) {
        this.errorMessage.set('No se otorgó permiso para leer el archivo.');
        this.loadingPdf.set(false);
        return;
      }

      this.needsPermissionHandle.set(null);
      this.activeFileHandle = handle;
      this.canWriteDirect.set(true);
      await this.openPdfBlob(file, true);
    } catch (err) {
      this.errorMessage.set(
        err instanceof Error ? err.message : 'No se pudo autorizar el acceso al archivo.',
      );
      this.loadingPdf.set(false);
    }
  }

  async relinkPdfFile(): Promise<void> {
    this.errorMessage.set(null);
    this.infoMessage.set(null);

    if (this.pdfStorage.supportsFileSystemAccess()) {
      try {
        const picked = await this.pdfStorage.pickPdfWithFileSystemAccess();
        if (!picked) return;
        this.loadingPdf.set(true);
        const content = this.pdfContent();
        this.activeFileHandle = picked.handle;
        this.canWriteDirect.set(true);
        this.needsPermissionHandle.set(null);

        const detectedFp = await this.openPdfBlob(picked.file, true);
        await this.pdfStorage.saveFileHandle(
          content.fileKey,
          picked.handle,
          picked.file,
          detectedFp ?? content.pdfFingerprint,
        );
        this.mascot.onPdfLinked(picked.file.name);
        this.infoMessage.set(
          `Documento "${picked.file.name}" conectado desde tu equipo (tus anotaciones y nodos previos se conservaron).`,
        );
      } catch (err) {
        this.errorMessage.set(
          err instanceof Error ? err.message : 'No se pudo vincular el PDF seleccionado.',
        );
        this.loadingPdf.set(false);
      }
      return;
    }

    this.fallbackFileInputRef?.nativeElement.click();
  }

  async onFallbackRelinkSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    this.errorMessage.set(null);
    this.loadingPdf.set(true);

    try {
      const content = this.pdfContent();
      this.activeFileHandle = null;
      this.canWriteDirect.set(false);
      this.needsPermissionHandle.set(null);

      const detectedFp = await this.openPdfBlob(file, true);
      await this.pdfStorage.saveFile(
        content.fileKey,
        file,
        detectedFp ?? content.pdfFingerprint,
      );
      this.mascot.onPdfLinked(file.name);
      this.infoMessage.set(
        `Documento "${file.name}" vuelto a conectar (tus anotaciones y nodos previos se conservaron).`,
      );
    } catch (err) {
      this.errorMessage.set(
        err instanceof Error ? err.message : 'No se pudo cargar el archivo PDF.',
      );
      this.loadingPdf.set(false);
    } finally {
      input.value = '';
    }
  }

  async importSingleExternalAnnotation(
    ext: ExternalPdfAnnotation,
    openNodeDraft: boolean,
  ): Promise<void> {
    this.interopBusy.set(true);
    this.errorMessage.set(null);

    try {
      const created = await this.persistExternalAnnotation(ext);
      const updated = this.mergeAnnotationIntoList(this.annotations(), created);
      this.setAnnotationsAndBroadcast(updated);
      this.selectedAnnotationId.set(created.id);
      this.infoMessage.set(`Anotación de la página ${ext.pageNumber} integrada en Nodaria.`);

      if (openNodeDraft) {
        this.emitNodeFromExistingAnnotation(created);
      } else {
        this.mascot.onAnnotationSaved(created.annotationType);
      }
    } catch {
      this.errorMessage.set('No se pudo integrar la anotación del documento PDF.');
    } finally {
      this.interopBusy.set(false);
    }
  }

  async importAllExternalAnnotations(): Promise<void> {
    if (!this.pdfDoc) return;

    this.interopBusy.set(true);
    this.errorMessage.set(null);
    this.infoMessage.set(null);

    try {
      const importedCount = await this.scanDocumentPagesProgressively(
        1,
        this.totalPages(),
        'Escaneando anotaciones de todo el PDF…',
        true,
      );

      if (importedCount === 0) {
        this.infoMessage.set('No se encontraron anotaciones ni resaltados nuevos en este PDF.');
        return;
      }

      this.infoMessage.set(
        `Se integraron ${importedCount} anotación(es) y resaltado(s) desde el PDF.`,
      );
      this.mascot.showMessage(`¡Se integraron ${importedCount} anotaciones desde tu PDF!`, 'happy');
    } catch {
      this.errorMessage.set('No se pudieron leer las anotaciones del documento PDF.');
    } finally {
      this.interopBusy.set(false);
    }
  }

  async saveOrExportPdf(forceDownloadCopy = false): Promise<void> {
    this.interopBusy.set(true);
    this.errorMessage.set(null);
    this.offerDownloadFallback.set(false);
    this.infoMessage.set(null);

    const writeDirect =
      !forceDownloadCopy && this.shouldWriteDirectToDisk() && this.activeFileHandle !== null;

    try {
      if (writeDirect && this.activeFileHandle) {
        const granted = await this.pdfStorage.ensureWritePermission(this.activeFileHandle);
        if (!granted) {
          this.errorMessage.set(
            'No se otorgó permiso para modificar el archivo en tu equipo. Vuelve a intentarlo aceptando el permiso o descarga una copia actualizada.',
          );
          this.offerDownloadFallback.set(true);
          return;
        }
      }

      const sourceBlob = await this.getLiveSourceBlob();
      if (!sourceBlob) {
        this.errorMessage.set(
          'Vuelve a conectar el archivo PDF desde tu equipo antes de guardar o exportar.',
        );
        return;
      }

      const { blob: updatedBlob, usedFallback } =
        await this.interop.exportPdfWithAnnotations(
          sourceBlob,
          this.annotations(),
          Array.from(this.touchedPages),
          this.deletedExternalUids(),
          this.bookmarksDirty() ? this.bookmarks() : null,
        );

      if (usedFallback) {
        this.needsRepairNotice.set(true);
      }

      if (writeDirect && this.activeFileHandle) {
        const content = this.pdfContent();
        await this.pdfStorage.writeBlobToHandle(this.activeFileHandle, updatedBlob);
        await this.reloadInMemoryPdfAfterSave(updatedBlob);
        this.unsavedPdfChanges.set(0);
        this.bookmarksDirty.set(false);
        this.saveCurrentViewPrefs();
        this.clearPdfUndoStack();
        this.touchedPages.clear();
        this.storageRepo.notifyPdfModifiedForDrive(
          this.lessonId,
          content.pdfFingerprint || content.fileKey,
        );
        this.infoMessage.set(
          `Cambios guardados directamente en "${content.fileName}". Al abrirlo en otros lectores de PDF verás tus anotaciones, resaltados y marcadores actualizados.`,
        );
        this.mascot.showMessage('¡PDF actualizado con tus anotaciones y marcadores!', 'happy');
        return;
      }

      // In browser-copy mode, ALSO persist updatedBlob into local browser storage and reload in memory
      // so moving to other pages in Nodaria immediately reflects the saved deletions/changes!
      const content = this.pdfContent();
      const updatedFile = new File([updatedBlob], content.fileName || 'documento.pdf', {
        type: 'application/pdf',
      });
      await this.pdfStorage.saveFile(content.fileKey, updatedFile, content.pdfFingerprint);
      await this.reloadInMemoryPdfAfterSave(updatedBlob);
      this.storageRepo.notifyPdfModifiedForDrive(
        this.lessonId,
        content.pdfFingerprint || content.fileKey,
      );

      const baseName = content.fileName.replace(/\.pdf$/i, '');
      const downloadUrl = URL.createObjectURL(updatedBlob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = `${baseName}-nodaria.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);

      this.unsavedPdfChanges.set(0);
      this.bookmarksDirty.set(false);
      this.saveCurrentViewPrefs();
      this.clearPdfUndoStack();
      this.touchedPages.clear();
      this.infoMessage.set(
        `Copia "${baseName}-nodaria.pdf" descargada con tus anotaciones, resaltados y subrayados compatibles con otros lectores de PDF.`,
      );
      this.mascot.onPrintTriggered();
    } catch (err) {
      console.error('Error al guardar o exportar el PDF:', err);
      const errName = err instanceof Error ? err.name : '';
      const errMsg = err instanceof Error ? err.message : '';

      if (
        errName === 'NotAllowedError' ||
        errName === 'SecurityError' ||
        errName === 'PermissionDeniedError'
      ) {
        this.errorMessage.set(
          'El navegador bloqueó el guardado directo sobre el archivo original. Puedes aceptar el permiso al reintentar o descargar una copia actualizada.',
        );
        this.offerDownloadFallback.set(true);
      } else if (
        errName === 'NoModificationAllowedError' ||
        errName === 'InvalidStateError' ||
        /locked|in use|being used/i.test(errMsg)
      ) {
        this.errorMessage.set(
          'No se pudo modificar el archivo porque está abierto en otro programa o protegido contra escritura. Ciérralo en otros programas o descarga una copia actualizada.',
        );
        this.offerDownloadFallback.set(true);
      } else if (/encrypted|password/i.test(errMsg)) {
        this.errorMessage.set(
          'Este documento PDF tiene una protección de seguridad que impide guardar cambios dentro del archivo. Tus anotaciones siguen guardadas en Nodaria.',
        );
      } else {
        this.errorMessage.set(
          'Este archivo PDF tiene una estructura especial que impidió guardar las anotaciones dentro del documento. Tus anotaciones siguen seguras en Nodaria.',
        );
        if (writeDirect) {
          this.offerDownloadFallback.set(true);
        }
      }
    } finally {
      this.interopBusy.set(false);
    }
  }

  async repairPdfCopy(): Promise<void> {
    if (!this.pdfLoaded() || this.repairBusy() || this.interopBusy()) {
      return;
    }

    this.errorMessage.set(null);
    this.offerDownloadFallback.set(false);
    this.infoMessage.set(null);

    const baseName = this.pdfContent().fileName.replace(/\.pdf$/i, '');
    const suggestedName = `${baseName}-reparado.pdf`;

    let saveHandle: NodariaFileSystemFileHandle | null = null;
    if (this.pdfStorage.supportsSaveFilePicker()) {
      try {
        saveHandle = await this.pdfStorage.pickSavePdfHandle(suggestedName);
        if (!saveHandle) return;
      } catch (err) {
        console.error('Error al elegir ubicación de copia reparada:', err);
        this.errorMessage.set('No se pudo abrir el selector para guardar la copia reparada.');
        return;
      }
    }

    this.repairBusy.set(true);

    try {
      const sourceBlob = await this.getLiveSourceBlob();
      if (!sourceBlob) {
        this.errorMessage.set(
          'Vuelve a conectar el archivo PDF desde tu equipo antes de repararlo.',
        );
        return;
      }

      const structurallyRepaired = await this.pdfRepair.repairPdfBlob(sourceBlob);
      const { blob: finalRepairedBlob } = await this.interop.exportPdfWithAnnotations(
        structurallyRepaired,
        this.annotations(),
        [],
        this.deletedExternalUids(),
        this.bookmarksDirty() ? this.bookmarks() : null,
      );

      if (saveHandle) {
        await this.pdfStorage.writeBlobToHandle(saveHandle, finalRepairedBlob);

        const repairedFile = await saveHandle.getFile();
        this.activeFileHandle = saveHandle;
        this.canWriteDirect.set(true);
        this.needsRepairNotice.set(false);
        this.unsavedPdfChanges.set(0);
        this.touchedPages.clear();

        const newFingerprint = await this.openPdfBlob(repairedFile, false);
        const content = this.pdfContent();
        const nextFileKey = this.pdfStorage.buildFileKey(repairedFile, newFingerprint);

        await this.pdfStorage.saveFileHandle(
          nextFileKey,
          saveHandle,
          repairedFile,
          newFingerprint ?? content.pdfFingerprint,
        );

        this.persistBlockMetadata(
          this.totalPages(),
          this.currentPage(),
          newFingerprint ?? content.pdfFingerprint,
          repairedFile.name,
          nextFileKey,
        );

        this.infoMessage.set(
          `Copia reparada "${repairedFile.name}" creada y conectada en esta lección con todas tus anotaciones y resaltados. Ya puedes editarla sin problemas en otros lectores de PDF.`,
        );
        this.mascot.showMessage(
          '¡Copia reparada lista y conectada! Tus anotaciones y nodos siguen intactos.',
          'happy',
        );
        return;
      }

      const downloadUrl = URL.createObjectURL(finalRepairedBlob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);

      this.needsRepairNotice.set(false);
      this.unsavedPdfChanges.set(0);
      this.touchedPages.clear();
      this.infoMessage.set(
        `Copia reparada "${suggestedName}" descargada con todas tus anotaciones y resaltados. Pulsa "Revincular archivo" para abrir esta versión reparada aquí.`,
      );
      this.mascot.showMessage('¡Copia reparada descargada!', 'happy');
    } catch (err) {
      console.error('Error al reparar el PDF:', err);
      this.errorMessage.set(
        'No se pudo reparar automáticamente este documento PDF. Tus anotaciones y nodos siguen guardados en Nodaria.',
      );
    } finally {
      this.repairBusy.set(false);
    }
  }

  // --- Navigation & Editable Zoom (persisted per PDF!) ---
  @HostListener('window:scroll')
  onWindowScrollRepositionFloating(): void {
    if (this.pendingSelection()) {
      this.floatingViewportTick.update((n) => n + 1);
    }
    if (this.showPdfMoreMenu()) {
      this.showPdfMoreMenu.set(false);
    }
  }

  togglePdfMoreMenu(event: MouseEvent): void {
    event.stopPropagation();
    const nextOpen = !this.showPdfMoreMenu();
    if (nextOpen) {
      const btn = event.currentTarget as HTMLElement | null;
      if (btn) {
        const rect = btn.getBoundingClientRect();
        this.pdfMoreMenuPos.set({
          x: Math.round(Math.max(10, rect.right - 280)),
          y: Math.round(rect.bottom + 6),
        });
      }
    }
    this.showPdfMoreMenu.set(nextOpen);
  }

  toggleWheelPageTurn(): void {
    const next = !this.wheelPageTurnEnabled();
    this.wheelPageTurnEnabled.set(next);
    try {
      localStorage.setItem('nodaria_pdf_wheel_nav', next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  private readWheelPageTurnPref(): boolean {
    try {
      return localStorage.getItem('nodaria_pdf_wheel_nav') === '1';
    } catch {
      return false;
    }
  }

  onPdfStageWheel(event: WheelEvent): void {
    if (!this.pdfLoaded() || this.totalPages() <= 1) return;
    if (event.ctrlKey || event.metaKey) return; // preserve browser pinch/zoom
    if (this.isEditableTarget(event.target)) return;

    // Trigger page turn ONLY when Alt is held OR when the user explicitly opted into wheel-page-turn.
    // Default behavior keeps normal vertical scrolling completely intact across the tall PDF and sections below.
    const shouldTurnPage = event.altKey || this.wheelPageTurnEnabled();
    if (!shouldTurnPage) return;

    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) < 12) return;

    const direction: -1 | 1 = delta > 0 ? 1 : -1;
    const canMove = direction === 1 ? this.canGoNext() : this.currentPage() > 1;
    if (!canMove) {
      // At the first/last page: release wheel so user can still scroll naturally to other sections!
      return;
    }

    event.preventDefault();
    const now = Date.now();
    if (now - this.lastWheelTurnAt < 240) return;
    this.lastWheelTurnAt = now;
    this.stepPages(direction);
  }

  onPdfTouchStart(event: TouchEvent): void {
    if (event.touches.length !== 1 || !this.pdfLoaded() || this.totalPages() <= 1) {
      this.pdfTouchStart = null;
      return;
    }
    if (this.isPdfFloatingNavHidden()) {
      this.pdfTouchStart = null;
      return;
    }
    const t = event.touches[0];
    this.pdfTouchStart = { x: t.clientX, y: t.clientY, time: Date.now() };
  }

  onPdfTouchEnd(event: TouchEvent): void {
    const start = this.pdfTouchStart;
    this.pdfTouchStart = null;
    if (!start || event.changedTouches.length !== 1) return;
    const elapsed = Date.now() - start.time;
    if (elapsed > 650) return;

    // Do not hijack swipe if horizontally zoomed wider than the container
    const scroller = this.canvasScrollRef?.nativeElement;
    if (scroller && scroller.scrollWidth > scroller.clientWidth + 12) return;

    const t = event.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) >= 72 && Math.abs(dx) > Math.abs(dy) * 1.8) {
      if (dx < 0 && this.canGoNext()) {
        this.stepPages(1);
      } else if (dx > 0 && this.currentPage() > 1) {
        this.stepPages(-1);
      }
    }
  }

  stepPages(direction: -1 | 1): void {
    const step = this.pageLayout() === 'double' ? 2 : 1;
    this.goToPage(this.currentPage() + direction * step);
  }

  goToPage(page: number, preserveSelection = false): void {
    const clamped = Math.max(1, Math.min(Math.floor(page), this.totalPages()));
    const alreadyVisible = this.visiblePageSlots().some((s) => s.pageNumber === clamped);

    this.clearPendingSelection();
    if (!preserveSelection) {
      this.selectedAnnotationId.set(null);
      this.ghostOrigin.set(null);
    }

    // When jumping to a page that is ALREADY visible (e.g. double-clicking a node on p.51 while viewing 50-51),
    // preserve the exact current spread, zoom, and horizontal scroll!
    if (this.pdfDoc && alreadyVisible && preserveSelection) {
      if (this.pendingScrollToSearchMatchId) {
        const smId = this.pendingScrollToSearchMatchId;
        this.pendingScrollToSearchMatchId = null;
        this.scrollSearchMatchIntoView(smId);
      } else if (this.pendingScrollToBookmark && this.bookmarkHighlight()) {
        const bmPage = this.bookmarkHighlight()!.pageNumber;
        this.pendingScrollToBookmark = false;
        this.scrollBookmarkHighlightIntoView(bmPage);
      } else if (this.pendingScrollToAnnId) {
        this.scrollAnnotationIntoView(this.pendingScrollToAnnId);
        this.pendingScrollToAnnId = null;
      } else if (this.pendingScrollToGhostNodeId) {
        this.scrollGhostIntoView(this.pendingScrollToGhostNodeId);
        this.pendingScrollToGhostNodeId = null;
      }
      return;
    }

    this.currentPage.set(clamped);
    this.pageInput.set(clamped);
    this.saveCurrentViewPrefs();

    if (this.pdfDoc) {
      void this.renderVisiblePages();
      this.schedulePersistLastPage(clamped);
    }
  }

  jumpToInputPage(): void {
    const value = Number(this.pageInput());
    if (Number.isFinite(value) && value >= 1) {
      this.goToPage(value);
    } else {
      this.pageInput.set(this.currentPage());
    }
  }

  changeZoom(delta: number): void {
    this.setZoomScale(this.scale() + delta);
  }

  applyZoomInput(): void {
    const raw = Number(this.zoomInput());
    if (!Number.isFinite(raw)) {
      this.zoomInput.set(Math.round(this.scale() * 100));
      return;
    }
    const clampedPct = Math.max(45, Math.min(300, Math.round(raw)));
    this.setZoomScale(clampedPct / 100);
  }

  private setZoomScale(nextScale: number): void {
    this.fitWidth.set(false);
    const clamped = Math.round(Math.max(0.45, Math.min(3.0, nextScale)) * 100) / 100;
    this.scale.set(clamped);
    this.zoomInput.set(Math.round(clamped * 100));
    this.saveCurrentViewPrefs();
    this.clearPendingSelection();
    if (this.pdfDoc) {
      void this.renderVisiblePages();
    }
  }

  enableFitWidth(): void {
    this.fitWidth.set(true);
    this.saveCurrentViewPrefs();
    this.clearPendingSelection();
    if (this.pdfDoc) {
      void this.renderVisiblePages();
    }
  }

  // --- Text & Box Selection ---
  onTextSelectionEnd(pageNumber: number): void {
    if (this.toolMode() !== 'text' || this.spacePanning()) {
      return;
    }

    const stageEl = this.findStageElement(pageNumber);
    const textLayerEl = stageEl?.querySelector<HTMLDivElement>('.pdf-text-layer');
    if (!stageEl || !textLayerEl) return;

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) return;

    const selectedText = selection.toString().replace(/\s+/g, ' ').trim();
    if (!selectedText) return;

    const stageRect = stageEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    const rawRects = Array.from(range.getClientRects()).filter(
      (r) => r.width >= 2 && r.height >= 2,
    );
    const rects: PdfAnnotationRect[] = rawRects
      .map((r) => this.normalizeClientRect(r, stageRect))
      .filter((r): r is PdfAnnotationRect => r !== null);

    if (rects.length === 0) return;

    const first = rects[0];
    this.pendingKind.set('selection');
    this.pendingGroupTitle.set(this.textDefaultGroup());
    this.pendingSelection.set({
      pageNumber,
      rects,
      selectedText,
      anchorXPercent: Math.min(62, Math.max(3, first.x * 100)),
      anchorYPercent: Math.max(4, first.y * 100 - 2),
    });
    this.showNoteComposer.set(false);
    this.pendingNoteText.set('');

    // Instant one-gesture highlight/underline when chosen in the Texto contextual ribbon
    const quickAction = this.textMarkupAction();
    if (quickAction === 'highlight') {
      this.savePendingAnnotation('highlight');
    } else if (quickAction === 'underline') {
      this.savePendingAnnotation('underline');
    }
  }

  onStageMouseDown(event: MouseEvent, pageNumber: number): void {
    if (this.spacePanning() || event.button !== 0) {
      return;
    }
    const mode = this.toolMode();
    if (mode !== 'select' && mode !== 'draw') {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('.floating-toolbar')) {
      return;
    }
    if (
      mode === 'draw' &&
      this.drawShape() !== 'eraser' &&
      (target.closest('.pdf-floating-note') ||
        target.closest('.pdf-free-text-box') ||
        target.closest('.pdf-drawing-move-pill') ||
        target.closest('.pdf-drawing-resize-handle'))
    ) {
      return;
    }

    const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
    if (!coords) return;

    if (mode === 'draw') {
      event.preventDefault();
      this.closeContextMenu();
      this.overlapPicker.set(null);
      this.clearPendingSelection();

      if (this.drawShape() === 'eraser') {
        this.eraserLastPoint = { pageNumber, nx: coords.nx, ny: coords.ny };
        this.eraserPendingIds.set(new Set());
        this.eraserPendingExt.clear();
        this.eraserCursor.set({ pageNumber, nx: coords.nx, ny: coords.ny, active: true });
        this.markDrawingsUnderEraserSegment(
          pageNumber,
          coords.nx,
          coords.ny,
          coords.nx,
          coords.ny,
        );
        return;
      }

      const pt: [number, number] = [coords.nx, coords.ny];
      this.activeDrawPreview.set({
        pageNumber,
        shape: this.drawShape(),
        points: [pt],
        start: pt,
        end: pt,
      });
      return;
    }

    if (mode === 'select') {
      event.preventDefault();
      this.closeContextMenu();
      this.overlapPicker.set(null);
      this.clearPendingSelection();
      this.pdfMarqueeState = {
        pageNumber,
        startX: coords.nx,
        startY: coords.ny,
        additive: event.ctrlKey || event.metaKey || event.shiftKey,
        baseIds: new Set(this.selectedTrayIds()),
        moved: false,
      };
      this.pdfMarqueePage.set(pageNumber);
      this.pdfMarqueeBox.set({ x: coords.nx, y: coords.ny, width: 0.001, height: 0.001 });
      return;
    }
  }

  onStageMouseMove(event: MouseEvent, pageNumber: number): void {
    if (this.spacePanning()) return;

    if (this.toolMode() === 'draw' && this.drawShape() === 'eraser') {
      const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
      if (!coords) return;
      const isActive =
        this.eraserLastPoint !== null && this.eraserLastPoint.pageNumber === pageNumber;
      this.eraserCursor.set({
        pageNumber,
        nx: coords.nx,
        ny: coords.ny,
        active: isActive,
      });
      if (isActive && this.eraserLastPoint) {
        this.markDrawingsUnderEraserSegment(
          pageNumber,
          this.eraserLastPoint.nx,
          this.eraserLastPoint.ny,
          coords.nx,
          coords.ny,
        );
        this.eraserLastPoint = { pageNumber, nx: coords.nx, ny: coords.ny };
      }
      return;
    }

    const dp = this.activeDrawPreview();
    if (dp && dp.pageNumber === pageNumber) {
      const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
      if (!coords) return;

      if (dp.shape === 'ink') {
        const last = dp.points[dp.points.length - 1];
        if (Math.hypot(coords.nx - last[0], coords.ny - last[1]) >= 0.0022) {
          this.activeDrawPreview.set({
            ...dp,
            points: [...dp.points, [coords.nx, coords.ny]],
            end: [coords.nx, coords.ny],
          });
        }
        return;
      }

      let ex = coords.nx;
      let ey = coords.ny;
      if (event.shiftKey) {
        const dx = ex - dp.start[0];
        const dy = ey - dp.start[1];
        if (dp.shape === 'circle' || dp.shape === 'square') {
          const stageEl = this.findStageElement(pageNumber);
          const ratio = stageEl && stageEl.clientHeight > 0 ? stageEl.clientWidth / stageEl.clientHeight : 0.77;
          const sizeX = Math.max(Math.abs(dx), Math.abs(dy) / ratio);
          ex = this.clamp01(dp.start[0] + Math.sign(dx || 1) * sizeX);
          ey = this.clamp01(dp.start[1] + Math.sign(dy || 1) * sizeX * ratio);
        } else {
          // Snap arrow/line to 45° increments
          const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const dist = Math.hypot(dx, dy);
          ex = this.clamp01(dp.start[0] + Math.cos(angle) * dist);
          ey = this.clamp01(dp.start[1] + Math.sin(angle) * dist);
        }
      }

      this.activeDrawPreview.set({
        ...dp,
        end: [Number(ex.toFixed(4)), Number(ey.toFixed(4))],
      });
      return;
    }

    if (this.pdfMarqueeState && this.pdfMarqueeState.pageNumber === pageNumber) {
      const coords = this.clientToNormalized(event.clientX, event.clientY, pageNumber);
      if (!coords) return;

      const x = Math.min(this.pdfMarqueeState.startX, coords.nx);
      const y = Math.min(this.pdfMarqueeState.startY, coords.ny);
      const width = Math.max(0.001, Math.abs(coords.nx - this.pdfMarqueeState.startX));
      const height = Math.max(0.001, Math.abs(coords.ny - this.pdfMarqueeState.startY));
      if (width > 0.006 || height > 0.006) {
        this.pdfMarqueeState.moved = true;
      }
      this.pdfMarqueeBox.set({ x, y, width, height });
      if (this.pdfMarqueeState.moved) {
        this.applyPdfMarqueeSelection(
          pageNumber,
          { x, y, width, height },
          this.pdfMarqueeState.additive,
          this.pdfMarqueeState.baseIds,
        );
      }
      return;
    }
  }

  onStageMouseLeave(pageNumber: number): void {
    if (!this.eraserLastPoint && this.eraserCursor()?.pageNumber === pageNumber) {
      this.eraserCursor.set(null);
    }
  }

  onStageMouseUp(_event: MouseEvent, pageNumber: number): void {
    if (this.eraserLastPoint?.pageNumber === pageNumber) {
      void this.finishActiveEraser();
      return;
    }

    if (this.activeDrawPreview()?.pageNumber === pageNumber) {
      void this.finishActiveDrawing(pageNumber);
      return;
    }

    if (this.pdfMarqueeState && this.pdfMarqueeState.pageNumber === pageNumber) {
      const moved = this.pdfMarqueeState.moved;
      this.pdfMarqueeState = null;
      this.pdfMarqueeBox.set(null);
      this.pdfMarqueePage.set(null);
      if (moved) {
        this.suppressNextStageClick = true;
        setTimeout(() => (this.suppressNextStageClick = false), 80);
      }
      return;
    }
  }

  private async finishActiveDrawing(pageNumber: number): Promise<void> {
    const dp = this.activeDrawPreview();
    this.activeDrawPreview.set(null);
    if (!dp || dp.pageNumber !== pageNumber) return;

    this.suppressNextStageClick = true;
    setTimeout(() => (this.suppressNextStageClick = false), 80);

    const colorHex = this.drawColor();
    const strokeWidthNorm = this.drawStrokeNorm();
    const dashed = this.drawDashed();
    const opacity = this.drawOpacity();
    const filled = this.drawFilled();

    let drawing: PdfDrawingData;
    let rect: PdfAnnotationRect;

    if (dp.shape === 'ink') {
      if (dp.points.length < 2) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of dp.points) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      if (Math.hypot(maxX - minX, maxY - minY) < 0.008) return;
      const pad = 0.007;
      const rx = this.clamp01(minX - pad);
      const ry = this.clamp01(minY - pad);
      const rw = Math.min(1 - rx, Math.max(0.016, maxX - minX + pad * 2));
      const rh = Math.min(1 - ry, Math.max(0.014, maxY - minY + pad * 2));
      rect = {
        x: Number(rx.toFixed(4)),
        y: Number(ry.toFixed(4)),
        width: Number(rw.toFixed(4)),
        height: Number(rh.toFixed(4)),
      };
      drawing = {
        shapeType: 'ink',
        strokeWidthNorm,
        opacity,
        ...(dashed ? { dashed: true } : {}),
        strokes: [dp.points],
      };
    } else if (dp.shape === 'circle' || dp.shape === 'square') {
      const box = this.buildRectFromEndpoints(dp.start, dp.end);
      if (box.width < 0.012 && box.height < 0.012) return;
      rect = {
        x: Number(box.x.toFixed(4)),
        y: Number(box.y.toFixed(4)),
        width: Number(Math.min(1 - box.x, Math.max(0.014, box.width)).toFixed(4)),
        height: Number(Math.min(1 - box.y, Math.max(0.014, box.height)).toFixed(4)),
      };
      drawing = {
        shapeType: dp.shape,
        strokeWidthNorm,
        opacity,
        ...(dashed ? { dashed: true } : {}),
        ...(filled ? { fillColorHex: colorHex } : {}),
      };
    } else {
      // 'arrow' or 'line'
      const dist = Math.hypot(dp.end[0] - dp.start[0], dp.end[1] - dp.start[1]);
      if (dist < 0.012) return;
      const box = this.buildRectFromEndpoints(dp.start, dp.end);
      const pad = 0.008;
      const rx = this.clamp01(box.x - pad);
      const ry = this.clamp01(box.y - pad);
      const rw = Math.min(1 - rx, Math.max(0.018, box.width + pad * 2));
      const rh = Math.min(1 - ry, Math.max(0.016, box.height + pad * 2));
      rect = {
        x: Number(rx.toFixed(4)),
        y: Number(ry.toFixed(4)),
        width: Number(rw.toFixed(4)),
        height: Number(rh.toFixed(4)),
      };
      drawing = {
        shapeType: 'line',
        strokeWidthNorm,
        opacity,
        ...(dashed ? { dashed: true } : {}),
        strokes: [[dp.start, dp.end]],
        ...(dp.shape === 'arrow' ? { lineEndings: ['None', 'OpenArrow'] } : {}),
      };
    }

    const noteFormatJson: NoteFormatConfig = {
      kind: 'drawing',
      drawing,
    };

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      const localAnn: TextAnnotation = {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        blockId: this.block.id,
        annotationType: 'highlight',
        colorHex,
        startOffset: null,
        endOffset: null,
        pageNumber,
        rectsJson: [rect],
        selectedText: null,
        noteText: null,
        noteFormatJson,
      };
      this.pushPdfUndo({
        kind: 'create',
        annotation: this.cloneAnn(localAnn),
        label: `nuevo ${this.formatAnnotationKind(localAnn).toLowerCase()}`,
      });
      this.setAnnotationsAndBroadcast(this.mergeAnnotationIntoList(this.annotations(), localAnn));
      this.touchedPages.add(pageNumber);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.mascot.onDrawingSaved(this.formatAnnotationKind(localAnn));
      return;
    }

    try {
      const created = await firstValueFrom(
        this.annotationApi.createAnnotation(this.block.id, {
          annotationType: 'highlight',
          colorHex,
          pageNumber,
          rectsJson: [rect],
          selectedText: null,
          noteText: null,
          noteFormatJson,
        }),
      );
      this.pushPdfUndo({
        kind: 'create',
        annotation: this.cloneAnn(created),
        label: `nuevo ${this.formatAnnotationKind(created).toLowerCase()}`,
      });
      this.setAnnotationsAndBroadcast(this.mergeAnnotationIntoList(this.annotations(), created));
      this.touchedPages.add(pageNumber);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.mascot.onDrawingSaved(this.formatAnnotationKind(created));
    } catch {
      this.errorMessage.set('No se pudo guardar el dibujo en el documento.');
    }
  }

  private markDrawingsUnderEraserSegment(
    pageNumber: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): void {
    const slot = this.visiblePageSlots().find((s) => s.pageNumber === pageNumber);
    const aspect = slot && slot.width > 0 ? slot.height / slot.width : 1.3;
    const baseRadius = this.drawEraserRadiusNorm();

    const pending = new Set(this.eraserPendingIds());
    let changed = false;

    for (const ann of this.drawingAnnotationsForPage(pageNumber)) {
      if (pending.has(ann.id)) continue;
      const drawing = ann.noteFormatJson?.drawing;
      const box = ann.rectsJson?.[0];
      if (!drawing || !box) continue;
      if (
        this.doesEraserSegmentTouchDrawing(
          drawing,
          box,
          x0,
          y0,
          x1,
          y1,
          baseRadius,
          aspect,
        )
      ) {
        pending.add(ann.id);
        changed = true;
      }
    }

    for (const ext of this.externalDrawingsForPage(pageNumber)) {
      const key = `ext:${ext.externalId}`;
      if (pending.has(key)) continue;
      const drawing = ext.drawingData;
      const box = ext.rectsJson[0];
      if (!drawing || !box) continue;
      if (
        this.doesEraserSegmentTouchDrawing(
          drawing,
          box,
          x0,
          y0,
          x1,
          y1,
          baseRadius,
          aspect,
        )
      ) {
        pending.add(key);
        this.eraserPendingExt.set(key, ext);
        changed = true;
      }
    }

    if (changed) {
      this.eraserPendingIds.set(pending);
    }
  }

  private async finishActiveEraser(): Promise<void> {
    const last = this.eraserLastPoint;
    this.eraserLastPoint = null;
    if (last) {
      const cur = this.eraserCursor();
      if (cur && cur.pageNumber === last.pageNumber) {
        this.eraserCursor.set({ ...cur, active: false });
      }
    }

    const markedIds = Array.from(this.eraserPendingIds());
    const markedExts = Array.from(this.eraserPendingExt.values());
    this.eraserPendingIds.set(new Set());
    this.eraserPendingExt.clear();

    this.suppressNextStageClick = true;
    setTimeout(() => (this.suppressNextStageClick = false), 80);

    if (markedIds.length === 0 && markedExts.length === 0) {
      return;
    }

    for (const ext of markedExts) {
      this.dismissExternalAnnotation(ext);
    }

    const idSet = new Set(markedIds.filter((id) => !id.startsWith('ext:')));
    const targets = this.annotations().filter((ann) => idSet.has(ann.id));
    if (targets.length === 1) {
      await this.requestDeleteAnnotation(targets[0]);
    } else if (targets.length > 1) {
      await this.requestDeleteMultipleAnnotations(targets);
    }
  }

  private doesEraserSegmentTouchDrawing(
    drawing: PdfDrawingData,
    box: PdfAnnotationRect,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    baseRadius: number,
    aspect: number,
  ): boolean {
    const r = baseRadius + Math.max(0.003, (drawing.strokeWidthNorm ?? 0.004) * 0.65);
    const ry = r / aspect;

    // Fast bounding-box rejection against the drag segment AABB
    const segMinX = Math.min(x0, x1) - r;
    const segMaxX = Math.max(x0, x1) + r;
    const segMinY = Math.min(y0, y1) - ry;
    const segMaxY = Math.max(y0, y1) + ry;
    if (
      segMaxX < box.x ||
      segMinX > box.x + box.width ||
      segMaxY < box.y ||
      segMinY > box.y + box.height
    ) {
      return false;
    }

    // Sample points along the eraser swipe so rapid dragging never skips over thin strokes
    const segLen = Math.hypot(x1 - x0, (y1 - y0) * aspect);
    const step = Math.max(0.004, r * 0.5);
    const steps = Math.max(1, Math.min(40, Math.ceil(segLen / step)));
    const samples: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      samples.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    }

    const rSq = r * r;

    // 1. Explicit stroke polylines (ink, arrow, line, polyline, polygon)
    if (drawing.strokes && drawing.strokes.length > 0 && (!drawing.vectorOps || drawing.vectorOps.length === 0)) {
      if (drawing.shapeType === 'polygon' && drawing.fillColorHex) {
        return true;
      }
      for (const stroke of drawing.strokes) {
        if (stroke.length === 0) continue;
        if (stroke.length === 1) {
          const [ax, ay] = stroke[0];
          for (const [px, py] of samples) {
            const dx = px - ax;
            const dy = (py - ay) * aspect;
            if (dx * dx + dy * dy <= rSq) return true;
          }
          continue;
        }
        const segCount = drawing.shapeType === 'polygon' ? stroke.length : stroke.length - 1;
        for (let i = 0; i < segCount; i++) {
          const [ax, ay] = stroke[i];
          const [bx, by] = stroke[(i + 1) % stroke.length];
          for (const [px, py] of samples) {
            if (this.pointToSegmentDistSq(px, py, ax, ay, bx, by, aspect) <= rSq) {
              return true;
            }
          }
        }
      }
      return false;
    }

    // 2. Circle / ellipse primitive
    if (drawing.shapeType === 'circle' && (!drawing.vectorOps || drawing.vectorOps.length === 0)) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const rx = Math.max(0.004, box.width / 2);
      const ryBox = Math.max(0.004, box.height / 2);
      const tolX = r / rx;
      const tolY = ry / ryBox;
      const tol = Math.max(tolX, tolY);
      for (const [px, py] of samples) {
        const ux = (px - cx) / rx;
        const uy = (py - cy) / ryBox;
        const dist = Math.hypot(ux, uy);
        if (drawing.fillColorHex) {
          if (dist <= 1 + tol) return true;
        } else if (Math.abs(dist - 1) <= tol) {
          return true;
        }
      }
      return false;
    }

    // 3. Rectangle / square primitive
    if (drawing.shapeType === 'square' && (!drawing.vectorOps || drawing.vectorOps.length === 0)) {
      if (drawing.fillColorHex) {
        return true;
      }
      const xA = box.x;
      const yA = box.y;
      const xB = box.x + box.width;
      const yB = box.y + box.height;
      const edges: Array<[number, number, number, number]> = [
        [xA, yA, xB, yA],
        [xB, yA, xB, yB],
        [xB, yB, xA, yB],
        [xA, yB, xA, yA],
      ];
      for (const [ax, ay, bx, by] of edges) {
        for (const [px, py] of samples) {
          if (this.pointToSegmentDistSq(px, py, ax, ay, bx, by, aspect) <= rSq) {
            return true;
          }
        }
      }
      return false;
    }

    // 4. Imported /AP vectorOps drawings (check actual vector path segments with affine box transform!)
    if (drawing.vectorOps && drawing.vectorOps.length > 0) {
      const paths = this.extractSampledPathsFromVectorOps(drawing, box);
      if (paths.length > 0) {
        for (const poly of paths) {
          if (poly.length === 1) {
            const [ax, ay] = poly[0];
            for (const [px, py] of samples) {
              const dx = px - ax;
              const dy = (py - ay) * aspect;
              if (dx * dx + dy * dy <= rSq) return true;
            }
          } else {
            for (let i = 0; i < poly.length - 1; i++) {
              const [ax, ay] = poly[i];
              const [bx, by] = poly[i + 1];
              for (const [px, py] of samples) {
                if (this.pointToSegmentDistSq(px, py, ax, ay, bx, by, aspect) <= rSq) {
                  return true;
                }
              }
            }
          }
        }
        return false;
      }
    }

    // 5. Fallback for raster / stamp drawings: bounding-box intersection already passed
    return true;
  }

  private pointToSegmentDistSq(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    aspect: number,
  ): number {
    const pax = px - ax;
    const pay = (py - ay) * aspect;
    const bax = bx - ax;
    const bay = (by - ay) * aspect;
    const lenSq = bax * bax + bay * bay;
    if (lenSq <= 1e-10) {
      return pax * pax + pay * pay;
    }
    const t = Math.max(0, Math.min(1, (pax * bax + pay * bay) / lenSq));
    const dx = pax - bax * t;
    const dy = pay - bay * t;
    return dx * dx + dy * dy;
  }

  private extractSampledPathsFromVectorOps(
    drawing: PdfDrawingData,
    currentBox: PdfAnnotationRect,
  ): Array<Array<[number, number]>> {
    const ops = drawing.vectorOps;
    if (!ops || ops.length === 0) return [];

    const orig = drawing.origBox;
    const mapPt = (x1000: number, y1000: number): [number, number] => {
      let nx = x1000 / 1000;
      let ny = y1000 / 1000;
      if (orig && orig.width > 1e-5 && orig.height > 1e-5) {
        nx = currentBox.x + ((nx - orig.x) / orig.width) * currentBox.width;
        ny = currentBox.y + ((ny - orig.y) / orig.height) * currentBox.height;
      } else {
        nx += drawing.offsetX ?? 0;
        ny += drawing.offsetY ?? 0;
      }
      return [nx, ny];
    };

    const result: Array<Array<[number, number]>> = [];
    const tokenRe = /([MLHVCQZmlhvcqz])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/g;

    for (const op of ops) {
      const tokens = op.d.match(tokenRe);
      if (!tokens) continue;

      let cmd = '';
      let i = 0;
      let curX = 0;
      let curY = 0;
      let startX = 0;
      let startY = 0;
      let poly: Array<[number, number]> = [];

      const flushPoly = () => {
        if (poly.length > 0) {
          result.push(poly);
          poly = [];
        }
      };

      const readNum = (): number => Number(tokens[i++] ?? 0);

      while (i < tokens.length) {
        const tk = tokens[i];
        if (/^[MLHVCQZmlhvcqz]$/.test(tk)) {
          cmd = tk;
          i++;
          if (cmd === 'Z' || cmd === 'z') {
            if (poly.length > 0) {
              poly.push(mapPt(startX, startY));
            }
            curX = startX;
            curY = startY;
            flushPoly();
          }
          continue;
        }

        if (cmd === 'M' || cmd === 'm') {
          flushPoly();
          const x = readNum();
          const y = readNum();
          curX = cmd === 'm' ? curX + x : x;
          curY = cmd === 'm' ? curY + y : y;
          startX = curX;
          startY = curY;
          poly.push(mapPt(curX, curY));
          cmd = cmd === 'm' ? 'l' : 'L';
        } else if (cmd === 'L' || cmd === 'l') {
          const x = readNum();
          const y = readNum();
          curX = cmd === 'l' ? curX + x : x;
          curY = cmd === 'l' ? curY + y : y;
          poly.push(mapPt(curX, curY));
        } else if (cmd === 'H' || cmd === 'h') {
          const x = readNum();
          curX = cmd === 'h' ? curX + x : x;
          poly.push(mapPt(curX, curY));
        } else if (cmd === 'V' || cmd === 'v') {
          const y = readNum();
          curY = cmd === 'v' ? curY + y : y;
          poly.push(mapPt(curX, curY));
        } else if (cmd === 'C' || cmd === 'c') {
          const x1 = readNum();
          const y1 = readNum();
          const x2 = readNum();
          const y2 = readNum();
          const x = readNum();
          const y = readNum();
          const cx1 = cmd === 'c' ? curX + x1 : x1;
          const cy1 = cmd === 'c' ? curY + y1 : y1;
          const cx2 = cmd === 'c' ? curX + x2 : x2;
          const cy2 = cmd === 'c' ? curY + y2 : y2;
          const ex = cmd === 'c' ? curX + x : x;
          const ey = cmd === 'c' ? curY + y : y;
          // Sample cubic Bézier at t = 0.33, 0.67, 1.0 for faithful curved hit-testing
          for (const t of [0.33, 0.67, 1]) {
            const mt = 1 - t;
            const bx =
              mt * mt * mt * curX +
              3 * mt * mt * t * cx1 +
              3 * mt * t * t * cx2 +
              t * t * t * ex;
            const by =
              mt * mt * mt * curY +
              3 * mt * mt * t * cy1 +
              3 * mt * t * t * cy2 +
              t * t * t * ey;
            poly.push(mapPt(bx, by));
          }
          curX = ex;
          curY = ey;
        } else if (cmd === 'Q' || cmd === 'q') {
          const x1 = readNum();
          const y1 = readNum();
          const x = readNum();
          const y = readNum();
          const cx1 = cmd === 'q' ? curX + x1 : x1;
          const cy1 = cmd === 'q' ? curY + y1 : y1;
          const ex = cmd === 'q' ? curX + x : x;
          const ey = cmd === 'q' ? curY + y : y;
          for (const t of [0.5, 1]) {
            const mt = 1 - t;
            const bx = mt * mt * curX + 2 * mt * t * cx1 + t * t * ex;
            const by = mt * mt * curY + 2 * mt * t * cy1 + t * t * ey;
            poly.push(mapPt(bx, by));
          }
          curX = ex;
          curY = ey;
        } else {
          i++;
        }
      }
      flushPoly();
    }

    return result;
  }

  private applyPdfMarqueeSelection(
    pageNumber: number,
    box: PdfAnnotationRect,
    additive: boolean,
    baseIds: Set<string>,
  ): void {
    const bx2 = box.x + box.width;
    const by2 = box.y + box.height;
    const intersects = (r: PdfAnnotationRect): boolean =>
      r.x <= bx2 && r.x + r.width >= box.x && r.y <= by2 && r.y + r.height >= box.y;

    const nextIds = additive ? new Set<string>(baseIds) : new Set<string>();
    let lastHitId: string | null = null;

    for (const ann of this.annotations()) {
      if (ann.pageNumber !== pageNumber) continue;
      let hit = (ann.rectsJson ?? []).some((r) => intersects(r));
      if (!hit && ann.annotationType === 'note') {
        const pos = this.getNoteCardPosition(ann);
        if (pos) {
          const cardRect: PdfAnnotationRect = {
            x: pos.x,
            y: pos.y,
            width: ann.noteFormatJson?.boxWidth ?? 0.2,
            height: ann.noteFormatJson?.boxHeight ?? 0.055,
          };
          hit = intersects(cardRect);
        }
      }
      if (hit) {
        nextIds.add(ann.id);
        lastHitId = ann.id;
      }
    }

    this.selectedTrayIds.set(nextIds);
    const primary = lastHitId ?? (nextIds.size > 0 ? Array.from(nextIds)[nextIds.size - 1] : null);
    this.lastTrayAnchorId.set(primary);
    this.selectedAnnotationId.set(primary);
    if (primary) {
      this.studyLink.focusAnnotation(primary);
    } else {
      this.studyLink.clearFocus();
    }
  }

  // --- Saving, Editing & Syncing Annotations ---
  savePendingAnnotation(type: AnnotationType): void {
    const pending = this.pendingSelection();
    if (!pending) return;

    const rawNote = this.pendingNoteText().trim();
    const noteText = type === 'note' ? rawNote : null;
    if (type === 'note' && !this.hasPlainContent(rawNote)) return;

    const kind = this.pendingKind();
    const groupTitle = this.pendingGroupTitle().trim() || null;
    const noteFormatJson = this.buildPendingNoteFormat(type, kind, pending.rects);

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      const localAnn = this.createLocalOnlyAnnotation(
        type,
        pending.pageNumber,
        pending.rects,
        pending.selectedText,
        noteText,
        null,
        groupTitle,
        noteFormatJson,
      );
      this.pushPdfUndo({ kind: 'create', annotation: this.cloneAnn(localAnn), label: `nuevo ${this.formatAnnotationKind(localAnn).toLowerCase()}` });
      this.setAnnotationsAndBroadcast([...this.annotations(), localAnn]);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.selectedAnnotationId.set(type === 'note' ? localAnn.id : null);
      if (type === 'note' && kind !== 'free_text') {
        this.expandedNoteId.set(localAnn.id);
      }
      this.clearPendingSelection();
      if (this.toolMode() === 'free_note' || this.toolMode() === 'free_text') {
        this.toolMode.set('text');
      }
      this.mascot.onAnnotationSaved(type);
      return;
    }

    this.savingAnnotation.set(true);
    this.errorMessage.set(null);

    this.annotationApi
      .createAnnotation(this.block.id, {
        annotationType: type,
        colorHex: this.activeColor(),
        pageNumber: pending.pageNumber,
        rectsJson: pending.rects,
        selectedText: pending.selectedText,
        noteText,
        groupTitle,
        noteFormatJson,
      })
      .subscribe({
        next: (created) => {
          this.pushPdfUndo({ kind: 'create', annotation: this.cloneAnn(created), label: `nuevo ${this.formatAnnotationKind(created).toLowerCase()}` });
          const updated = this.mergeAnnotationIntoList(this.annotations(), created);
          this.setAnnotationsAndBroadcast(updated);
          this.selectedAnnotationId.set(type === 'note' ? created.id : null);
          if (type === 'note' && kind !== 'free_text') {
            this.expandedNoteId.set(created.id);
          }
          this.unsavedPdfChanges.update((c) => c + 1);
          this.clearPendingSelection();
          if (this.toolMode() === 'free_note' || this.toolMode() === 'free_text') {
            this.toolMode.set('text');
          }
          this.savingAnnotation.set(false);
          this.mascot.onAnnotationSaved(type);
        },
        error: () => {
          this.errorMessage.set('No se pudo guardar la anotación. Intenta nuevamente.');
          this.savingAnnotation.set(false);
        },
      });
  }

  formatVideoSec(sec: number): string {
    return formatTimestamp(sec);
  }

  getVideoCrossLinks(annId: string): CrossLinkTarget[] {
    return this.studyLink.getCrossTargetsForAnnotation(annId, 'video');
  }

  jumpToVideoCrossLink(link: CrossLinkTarget, event: Event): void {
    event.stopPropagation();
    this.studyLink.requestJumpToVideoMoment(
      link.blockId,
      link.timestampSec ?? 0,
      link.annotationId,
      link.nodeId,
    );
  }

  getResolvedRelations(ann: TextAnnotation): ResolvedRelationTarget[] {
    return this.studyLink.getResolvedTargetsForAnnotation(ann);
  }

  formatRelationTargetLabel(rt: ResolvedRelationTarget): string {
    const ep = rt.endpoint;
    const kindLbl = formatEndpointKindLabel(ep.kind);
    const loc =
      ep.media === 'video'
        ? formatTimestamp(ep.timestampSec ?? 0)
        : ep.media === 'pdf' && ep.pageNumber
          ? `p. ${ep.pageNumber}`
          : '';
    const extra = rt.relationLabel ? ` · ${rt.relationLabel}` : '';
    const text = ep.label.length > 26 ? `${ep.label.slice(0, 25)}…` : ep.label;
    return `[${kindLbl}${loc ? ' ' + loc : ''}] ${text}${extra}`;
  }

  relateAnnotationToVideo(ann: TextAnnotation): void {
    const rawText = ann.noteText ? stripNoteFormatting(ann.noteText) : (ann.selectedText ?? '');
    const suggested = rawText.trim().slice(0, 80) || `PDF pág. ${ann.pageNumber ?? this.currentPage()}`;
    this.studyLink.openCrossLinkDialog({
      sourceKind: 'pdf',
      sourceEndpointKind: classifyAnnotationEndpointKind(ann),
      sourceBlockId: this.block.id,
      sourceAnnotationId: ann.id.startsWith('local-') ? null : ann.id,
      sourcePageNumber: ann.pageNumber ?? this.currentPage(),
      sourceRectsJson: ann.rectsJson ?? null,
      suggestedLabel: suggested,
      suggestedSummary: rawText.trim(),
    });
  }

  saveAndRelateToVideo(): void {
    const pending = this.pendingSelection();
    if (!pending) return;

    const kind = this.pendingKind();
    const rawNote = this.pendingNoteText().trim();
    const hasNote = this.hasPlainContent(rawNote);
    const annotationType: AnnotationType = hasNote || kind !== 'selection' ? 'note' : 'highlight';
    const groupTitle = this.pendingGroupTitle().trim() || null;
    const noteFormatJson = this.buildPendingNoteFormat(annotationType, kind, pending.rects);

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      const localAnn = this.createLocalOnlyAnnotation(
        annotationType,
        pending.pageNumber,
        pending.rects,
        pending.selectedText,
        hasNote ? rawNote : null,
        null,
        groupTitle,
        noteFormatJson,
      );
      this.setAnnotationsAndBroadcast([...this.annotations(), localAnn]);
      this.selectedAnnotationId.set(localAnn.id);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.clearPendingSelection();
      this.relateAnnotationToVideo(localAnn);
      return;
    }

    this.savingAnnotation.set(true);
    this.errorMessage.set(null);

    this.annotationApi
      .createAnnotation(this.block.id, {
        annotationType,
        colorHex: this.activeColor(),
        pageNumber: pending.pageNumber,
        rectsJson: pending.rects,
        selectedText: pending.selectedText,
        noteText: hasNote ? rawNote : null,
        groupTitle,
        noteFormatJson,
      })
      .subscribe({
        next: (created) => {
          this.pushPdfUndo({ kind: 'create', annotation: this.cloneAnn(created), label: 'resaltado vinculado a video' });
          this.setAnnotationsAndBroadcast([...this.annotations(), created]);
          this.selectedAnnotationId.set(created.id);
          this.unsavedPdfChanges.update((c) => c + 1);
          this.savingAnnotation.set(false);
          this.clearPendingSelection();
          this.relateAnnotationToVideo(created);
        },
        error: () => {
          this.savingAnnotation.set(false);
          this.errorMessage.set('No se pudo guardar la selección para relacionarla con el video.');
        },
      });
  }

  saveAndCreateNode(): void {
    const pending = this.pendingSelection();
    if (!pending) return;

    const kind = this.pendingKind();
    const rawNote = this.pendingNoteText().trim();
    const hasNote = this.hasPlainContent(rawNote);
    const annotationType: AnnotationType = hasNote || kind !== 'selection' ? 'note' : 'highlight';
    const groupTitle = this.pendingGroupTitle().trim() || null;
    const noteFormatJson = this.buildPendingNoteFormat(annotationType, kind, pending.rects);

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      const localAnn = this.createLocalOnlyAnnotation(
        annotationType,
        pending.pageNumber,
        pending.rects,
        pending.selectedText,
        hasNote ? rawNote : null,
        null,
        groupTitle,
        noteFormatJson,
      );
      this.setAnnotationsAndBroadcast([...this.annotations(), localAnn]);
      this.selectedAnnotationId.set(localAnn.id);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.clearPendingSelection();
      if (this.toolMode() === 'free_note' || this.toolMode() === 'free_text') {
        this.toolMode.set('text');
      }
      this.emitNodeFromExistingAnnotation(localAnn);
      return;
    }

    this.savingAnnotation.set(true);
    this.errorMessage.set(null);

    this.annotationApi
      .createAnnotation(this.block.id, {
        annotationType,
        colorHex: this.activeColor(),
        pageNumber: pending.pageNumber,
        rectsJson: pending.rects,
        selectedText: pending.selectedText,
        noteText: hasNote ? rawNote : null,
        groupTitle,
        noteFormatJson,
      })
      .subscribe({
        next: (created) => {
          this.pushPdfUndo({ kind: 'create', annotation: this.cloneAnn(created), label: `nuevo ${this.formatAnnotationKind(created).toLowerCase()}` });
          const updated = this.mergeAnnotationIntoList(this.annotations(), created);
          this.setAnnotationsAndBroadcast(updated);
          this.selectedAnnotationId.set(created.id);
          this.unsavedPdfChanges.update((c) => c + 1);
          this.clearPendingSelection();
          if (this.toolMode() === 'free_note' || this.toolMode() === 'free_text') {
            this.toolMode.set('text');
          }
          this.savingAnnotation.set(false);
          this.emitNodeFromExistingAnnotation(created);
        },
        error: (err) => {
          this.errorMessage.set(
            err?.error?.error ?? 'No se pudo crear la anotación para el nodo conceptual.',
          );
          this.savingAnnotation.set(false);
        },
      });
  }

  private buildPendingNoteFormat(
    type: AnnotationType,
    kind: 'selection' | 'free_note' | 'free_text',
    rects: PdfAnnotationRect[],
  ): NoteFormatConfig | null {
    if (type !== 'note') return null;

    const first = rects[0];
    if (kind === 'free_text') {
      const bg = this.pendingFreeTextBg();
      return {
        kind: 'free_text',
        isFreeNote: true,
        fontSize: this.pendingNoteFontSize(),
        ...(bg ? { bgColorHex: bg } : {}),
        notePos: first ? { x: first.x, y: first.y } : undefined,
      };
    }
    if (kind === 'free_note') {
      return {
        kind: 'note',
        isFreeNote: true,
        fontSize: this.pendingNoteFontSize(),
        notePos: first ? { x: first.x, y: first.y } : undefined,
      };
    }

    // Anchored note attached to selected text: position card beside the text so it doesn't cover it!
    let notePos: { x: number; y: number } | undefined;
    if (first) {
      const rightEdge = first.x + first.width + 0.02;
      const nx = rightEdge <= 0.7 ? rightEdge : Math.min(0.7, Math.max(0.02, first.x));
      const ny = rightEdge <= 0.7 ? first.y : Math.min(0.86, first.y + first.height + 0.014);
      notePos = { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) };
    }
    return {
      kind: 'note',
      isFreeNote: false,
      fontSize: this.pendingNoteFontSize(),
      ...(notePos ? { notePos } : {}),
    };
  }

  emitNodeFromExistingAnnotation(ann: TextAnnotation): void {
    const pageNum = ann.pageNumber ?? this.currentPage();
    const plainNote = stripNoteFormatting(ann.noteText);
    const raw = (ann.selectedText ?? plainNote ?? `Concepto p.${pageNum}`).trim();
    const firstLine = raw.split(/\r?\n/)[0] || raw;
    const suggestedLabel = firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine;
    const suggestedSummary = plainNote || ann.selectedText || '';
    const isLocalOnly = ann.id.startsWith('local-');

    this.createNodeRequested.emit({
      sourceBlockId: this.block.id,
      sourceAnnotationId: isLocalOnly ? null : ann.id,
      sourcePageNumber: pageNum,
      sourceRectsJson: ann.rectsJson ?? null,
      suggestedLabel,
      suggestedSummary,
    });
  }

  selectAnnotation(ann: TextAnnotation, openTray = false): void {
    this.ghostOrigin.set(null);
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);
    if (openTray) {
      this.showAnnotationsTray.set(true);
    }
  }

  startEditAnnotation(ann: TextAnnotation): void {
    this.editingAnnotationId.set(ann.id);
    this.editingNoteText.set(ann.noteText ?? '');
    this.editingGroupTitle.set(ann.groupTitle ?? '');
    this.editingColorHex.set(ann.colorHex);
    this.editingNoteFormat.set({ ...(ann.noteFormatJson ?? {}) });
  }

  cancelEditAnnotation(): void {
    this.editingAnnotationId.set(null);
  }

  saveEditedAnnotation(ann: TextAnnotation): void {
    const htmlValue = this.editingNoteText().trim();
    const hasText = this.hasPlainContent(htmlValue);
    const nextType: AnnotationType = hasText
      ? 'note'
      : ann.annotationType === 'note'
        ? 'highlight'
        : ann.annotationType;

    if (ann.externalUid?.startsWith('pdfext:')) {
      this.registerExternalDeletionIfNeeded(ann);
    }
    const nextExternalUid = ann.externalUid?.startsWith('pdfext:') ? null : ann.externalUid;
    const nextGroupTitle = this.editingGroupTitle().trim() || null;
    const nextColor = this.editingColorHex() || ann.colorHex;
    const nextFormat: NoteFormatConfig | null =
      nextType === 'note' ? this.editingNoteFormat() : null;

    const prevPlainNote = stripNoteFormatting(ann.noteText);
    const before = this.cloneAnn(ann);

    if (ann.id.startsWith('local-')) {
      const updatedAnn: TextAnnotation = {
        ...ann,
        annotationType: nextType,
        colorHex: nextColor,
        noteText: hasText ? htmlValue : null,
        groupTitle: nextGroupTitle,
        noteFormatJson: nextFormat,
        externalUid: nextExternalUid,
      };
      this.pushPdfUndo({ kind: 'update', before, label: 'edición de anotación' });
      const nextList = this.annotations().map((item) =>
        item.id === updatedAnn.id ? updatedAnn : item,
      );
      this.setAnnotationsAndBroadcast(nextList);
      this.editingAnnotationId.set(null);
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi
      .updateAnnotation(ann.id, {
        annotationType: nextType,
        colorHex: nextColor,
        noteText: hasText ? htmlValue : null,
        groupTitle: nextGroupTitle,
        noteFormatJson: nextFormat,
        externalUid: nextExternalUid ?? null,
      })
      .subscribe({
        next: (updatedAnn) => {
          this.pushPdfUndo({ kind: 'update', before, label: 'edición de anotación' });
          const nextList = this.annotations().map((item) =>
            item.id === updatedAnn.id ? updatedAnn : item,
          );
          this.setAnnotationsAndBroadcast(nextList);
          this.editingAnnotationId.set(null);
          this.unsavedPdfChanges.update((c) => c + 1);
          this.syncLinkedNodesFromAnnotation(updatedAnn, prevPlainNote);
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo actualizar la anotación.');
        },
      });
  }

  private syncLinkedNodesFromAnnotation(
    updatedAnn: TextAnnotation,
    prevPlainNote: string,
  ): void {
    const linkedNodes = this.studyLink.findNodesForAnnotation(updatedAnn.id);
    if (linkedNodes.length === 0) return;

    const nextPlain = stripNoteFormatting(updatedAnn.noteText);
    const nextFirstLine = nextPlain.split(/\r?\n/)[0]?.trim() ?? '';

    for (const node of linkedNodes) {
      const isFreeNote = Boolean(updatedAnn.noteFormatJson?.isFreeNote || !updatedAnn.selectedText);
      const labelMatchedOldNote =
        prevPlainNote.length > 0 &&
        (node.label.trim() === prevPlainNote ||
          node.label.trim() === prevPlainNote.split(/\r?\n/)[0]?.trim());

      const nextLabel =
        (isFreeNote || labelMatchedOldNote) && nextFirstLine.length > 0
          ? nextFirstLine.slice(0, 120)
          : node.label;
      const nextSummary = nextPlain || updatedAnn.selectedText || node.summary;

      if (nextLabel === node.label && nextSummary === node.summary) continue;

      this.graphApi
        .updateNode(node.id, {
          label: nextLabel,
          summary: nextSummary,
        })
        .subscribe({
          next: (updatedNode) => this.studyLink.notifyNodeUpdated(updatedNode),
        });
    }
  }

  // --- Undo History (Ctrl+Z until saved to PDF!) ---
  private cloneAnn(ann: TextAnnotation): TextAnnotation {
    return JSON.parse(JSON.stringify(ann)) as TextAnnotation;
  }

  private pushPdfUndo(action: PdfUndoAction): void {
    const next = [...this.undoStack(), action];
    if (next.length > 50) {
      next.shift();
    }
    this.undoStack.set(next);
    this.studyLink.pushUndoOwner('pdf');
  }

  private clearPdfUndoStack(): void {
    this.undoStack.set([]);
    this.studyLink.clearUndoOwner('pdf');
  }

  private formatPdfUndoDetail(action: PdfUndoAction): string | undefined {
    if (action.kind === 'create') {
      const a = action.annotation;
      const snippet = this.plainPreview(a.noteText || a.selectedText, 30);
      const pg = a.pageNumber ? `p. ${a.pageNumber}` : '';
      return [pg, snippet ? `«${snippet}»` : ''].filter(Boolean).join(' · ') || undefined;
    }
    if (action.kind === 'update') {
      const a = action.before;
      const snippet = this.plainPreview(a.noteText || a.selectedText, 30);
      const pg = a.pageNumber ? `p. ${a.pageNumber}` : '';
      return [pg, snippet ? `«${snippet}»` : ''].filter(Boolean).join(' · ') || undefined;
    }
    if (action.kind === 'batch_update') {
      return `${action.beforeList.length} anotaciones`;
    }
    if (action.kind === 'delete') {
      if (action.deleted.length === 1) {
        const a = action.deleted[0];
        const snippet = this.plainPreview(a.noteText || a.selectedText, 30);
        const pg = a.pageNumber ? `p. ${a.pageNumber}` : '';
        return [pg, snippet ? `«${snippet}»` : ''].filter(Boolean).join(' · ') || undefined;
      }
      return `${action.deleted.length} anotaciones`;
    }
    if (action.kind === 'summary_layout') {
      return 'Tablero de resumen';
    }
    if (action.kind === 'tray_order') {
      return 'Orden de anotaciones';
    }
    return undefined;
  }

  async undoLastPdfAction(): Promise<void> {
    const len = this.undoStack().length;
    if (len === 0) return;
    await this.undoPdfActionAt(len - 1);
  }

  async undoAllPdfActions(): Promise<void> {
    if (this.undoBusy() || this.undoStack().length === 0) return;
    this.undoBusy.set(true);
    this.errorMessage.set(null);
    let count = 0;

    try {
      while (this.undoStack().length > 0) {
        const stack = this.undoStack();
        const action = stack[stack.length - 1];
        this.undoStack.set(stack.slice(0, -1));
        this.studyLink.popUndoOwner('pdf');
        await this.executeSinglePdfUndo(action);
        count += 1;
      }
      this.infoMessage.set(`Se deshicieron ${count} cambio(s).`);
    } catch {
      this.errorMessage.set('No se pudieron deshacer todos los cambios.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  async undoPdfActionAt(index: number): Promise<void> {
    const stack = this.undoStack();
    if (this.undoBusy() || index < 0 || index >= stack.length) return;

    const action = stack[index];
    this.undoStack.set(stack.filter((_, i) => i !== index));
    this.studyLink.popUndoOwner('pdf');
    this.undoBusy.set(true);
    this.errorMessage.set(null);

    try {
      await this.executeSinglePdfUndo(action);
      this.infoMessage.set(`Se deshizo: ${action.label}.`);
    } catch {
      this.errorMessage.set('No se pudo deshacer el cambio seleccionado.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  private async executeSinglePdfUndo(action: PdfUndoAction): Promise<void> {
    if (action.kind === 'tray_order') {
      this.customTrayOrder.set(action.prevOrder);
      this.persistCustomTrayOrderForBlock(this.block.id, action.prevOrder);
      this.traySortMode.set(action.prevSortMode);
      this.saveCurrentViewPrefs();
      return;
    }

    if (action.kind === 'summary_layout') {
      const allManual = { ...this.summaryManualByScope() };
      if (Object.keys(action.prevManual).length === 0) {
        delete allManual[action.scopeKey];
      } else {
        allManual[action.scopeKey] = action.prevManual;
      }
      this.summaryManualByScope.set(allManual);
      if (action.prevCustomOrder) {
        this.customTrayOrder.set(action.prevCustomOrder);
        this.persistCustomTrayOrderForBlock(this.block.id, action.prevCustomOrder);
      }
      if (action.prevSortMode) {
        this.traySortMode.set(action.prevSortMode);
      }
      this.seedSummaryFreePositionsFromFlow(false);
      this.scheduleSummaryDomPack(0);
      this.saveCurrentViewPrefs();
      return;
    }

    if (action.kind === 'create') {
      const ann = action.annotation;
      if (!ann.id.startsWith('local-')) {
        try {
          await firstValueFrom(this.annotationApi.deleteAnnotation(ann.id));
        } catch {
          // Annotation may already have been deleted earlier
        }
      }
      this.setAnnotationsAndBroadcast(this.annotations().filter((a) => a.id !== ann.id));
      if (this.selectedAnnotationId() === ann.id) {
        this.selectedAnnotationId.set(null);
      }
      if (this.selectedTrayIds().has(ann.id)) {
        const nextSel = new Set(this.selectedTrayIds());
        nextSel.delete(ann.id);
        this.selectedTrayIds.set(nextSel);
      }
      this.unsavedPdfChanges.update((c) => Math.max(0, c - 1));
      return;
    }

    if (action.kind === 'update' || action.kind === 'batch_update') {
      const itemsToRestore = action.kind === 'update' ? [action.before] : action.beforeList;
      let currentList = [...this.annotations()];
      for (const before of itemsToRestore) {
        if (!currentList.some((a) => a.id === before.id)) continue;
        if (before.id.startsWith('local-')) {
          currentList = currentList.map((a) => (a.id === before.id ? before : a));
        } else {
          const restored = await firstValueFrom(
            this.annotationApi.updateAnnotation(before.id, {
              annotationType: before.annotationType,
              colorHex: before.colorHex,
              noteText: before.noteText,
              selectedText: before.selectedText,
              externalUid: before.externalUid ?? null,
              rectsJson: before.rectsJson ?? undefined,
              groupTitle: before.groupTitle ?? null,
              noteFormatJson: before.noteFormatJson ?? null,
            }),
          );
          currentList = currentList.map((a) => (a.id === restored.id ? restored : a));
        }
      }
      this.setAnnotationsAndBroadcast(currentList);
      this.editingAnnotationId.set(null);
      this.unsavedPdfChanges.update((c) => Math.max(0, c - 1));
      return;
    }

    if (action.kind === 'delete') {
      this.deletedExternalUids.set(action.prevDeletedUids);
      this.saveCurrentViewPrefs();
      this.persistBlockMetadata(this.totalPages(), this.currentPage());

      let currentList = [...this.annotations()];
      for (const old of action.deleted) {
        if (old.id.startsWith('local-') || this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
          currentList = this.mergeAnnotationIntoList(currentList, old);
        } else if (old.pageNumber !== null && old.rectsJson && old.rectsJson.length > 0) {
          const recreated = await firstValueFrom(
            this.annotationApi.createAnnotation(this.block.id, {
              annotationType: old.annotationType,
              colorHex: old.colorHex,
              pageNumber: old.pageNumber,
              rectsJson: old.rectsJson,
              selectedText: old.selectedText,
              externalUid: old.externalUid ?? null,
              noteText: old.noteText,
              groupTitle: old.groupTitle ?? null,
              noteFormatJson: old.noteFormatJson ?? null,
            }),
          );
          currentList = this.mergeAnnotationIntoList(currentList, recreated);
        }
      }
      this.setAnnotationsAndBroadcast(currentList);
      this.unsavedPdfChanges.update((c) => Math.max(0, c - 1));
    }
  }

  clearPendingSelection(): void {
    this.pendingSelection.set(null);
    this.pendingKind.set('selection');
    this.showNoteComposer.set(false);
    this.pendingNoteText.set('');
    window.getSelection()?.removeAllRanges();
  }

  // --- Geometry & Private Utilities ---
  private setAnnotationsAndBroadcast(nextList: TextAnnotation[]): void {
    this.annotations.set(nextList);
    if (this.block) {
      this.studyLink.setBlockAnnotations(this.block.id, nextList);
    }
    this.annotationsChanged.emit(nextList);
  }

  private hitTestAnnotations(
    pageNumber: number,
    nx: number,
    ny: number,
  ): TextAnnotation[] {
    const pageAnns = this.annotations().filter((a) => a.pageNumber === pageNumber);
    const hits: TextAnnotation[] = [];

    for (const ann of pageAnns) {
      const rects = ann.rectsJson ?? [];
      const padX = 0.004;
      const padY = ann.annotationType === 'underline' ? 0.01 : 0.004;
      const matched = rects.some(
        (r) =>
          nx >= r.x - padX &&
          nx <= r.x + r.width + padX &&
          ny >= r.y - padY &&
          ny <= r.y + r.height + padY,
      );
      if (matched) {
        hits.push(ann);
      }
    }

    return hits.reverse();
  }

  private hitTestExternalAnnotations(
    pageNumber: number,
    nx: number,
    ny: number,
  ): ExternalPdfAnnotation[] {
    const extList = this.externalAnnotationsForPage(pageNumber);
    const hits: ExternalPdfAnnotation[] = [];
    for (const ext of extList) {
      const matched = ext.rectsJson.some(
        (r) =>
          nx >= r.x - 0.006 &&
          nx <= r.x + r.width + 0.006 &&
          ny >= r.y - 0.01 &&
          ny <= r.y + r.height + 0.01,
      );
      if (matched) hits.push(ext);
    }
    return hits.reverse();
  }

  private clientToNormalized(
    clientX: number,
    clientY: number,
    pageNumber: number,
  ): { nx: number; ny: number } | null {
    const stageEl = this.findStageElement(pageNumber);
    if (!stageEl) return null;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      nx: this.clamp01((clientX - rect.left) / rect.width),
      ny: this.clamp01((clientY - rect.top) / rect.height),
    };
  }

  private clampMenuPosition(
    x: number,
    y: number,
    menuWidth: number,
    menuHeight: number,
  ): { x: number; y: number } {
    return {
      x: Math.max(8, Math.min(x, window.innerWidth - menuWidth - 12)),
      y: Math.max(8, Math.min(y, window.innerHeight - menuHeight - 12)),
    };
  }

  private scrollAnnotationIntoView(annotationId: string): void {
    setTimeout(() => {
      const el = this.pagesHostRef?.nativeElement.querySelector<HTMLElement>(
        `[data-ann-id="${annotationId}"]`,
      );
      // Use inline: 'nearest' so horizontal scroll & zoom stay untouched unless the target is off-screen
      el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }, 80);
  }

  private scrollGhostIntoView(nodeId: string): void {
    setTimeout(() => {
      const el = this.pagesHostRef?.nativeElement.querySelector<HTMLElement>(
        `[data-ghost-node="${nodeId}"]`,
      );
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      }
    }, 80);
  }

  private getPdfPrefKeys(): Array<string | undefined> {
    const content = this.pdfContent();
    return [content.pdfFingerprint, content.fileKey, content.fileName];
  }

  private saveCurrentViewPrefs(): void {
    this.pdfViewPrefs.savePrefs(this.getPdfPrefKeys(), {
      lastPage: this.currentPage(),
      scale: this.scale(),
      fitWidth: this.fitWidth(),
      pageLayout: this.pageLayout(),
      deletedExternalUids: this.deletedExternalUids(),
      showAnnotationsTray: this.showAnnotationsTray(),
      trayBodyHeightPx: this.trayBodyHeightPx(),
      trayScope: this.trayScope(),
      rangeStartPage: this.rangeStartPage(),
      rangeEndPage: this.rangeEndPage(),
      trayGroupBy: this.trayGroupBy(),
      activeGroupFilter: this.activeGroupFilter(),
      trayViewMode: this.trayViewMode(),
      traySortMode: this.traySortMode(),
      showTrayMetadata: this.showTrayMetadata(),
      summaryFontSize: this.summaryFontSize(),
      summaryFreeLayout: this.summaryFreeLayout(),
      summaryManualByScope: this.summaryManualByScope(),
      cardSizes: this.cardSizes(),
      showBookmarksPanel: this.hasExplicitBookmarksPanelPref
        ? this.showBookmarksPanel()
        : undefined,
      bookmarksDock: this.bookmarksDock(),
      bookmarksPanelWidth: this.bookmarksPanelWidth(),
      bookmarksPanelHeight: this.bookmarksPanelHeight(),
      bookmarksFontSizePx: this.bookmarksFontSizePx(),
      customBookmarks: this.bookmarksDirty() ? this.bookmarks() : undefined,
      bookmarksModified: this.bookmarksDirty(),
    });
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
  }

  private loadSavedGroupsForBlock(blockId: string): void {
    try {
      const raw = localStorage.getItem(`nodaria_ann_groups_${blockId}`);
      if (!raw) {
        this.savedEmptyGroups.set([]);
        return;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.savedEmptyGroups.set(parsed.filter((s): s is string => typeof s === 'string'));
      }
    } catch {
      this.savedEmptyGroups.set([]);
    }
  }

  private persistSavedGroupsForBlock(blockId: string, groups: string[]): void {
    try {
      localStorage.setItem(`nodaria_ann_groups_${blockId}`, JSON.stringify(groups));
    } catch {
      // Ignore storage errors
    }
  }

  private createLocalOnlyAnnotation(
    type: AnnotationType,
    pageNumber: number,
    rectsJson: PdfAnnotationRect[],
    selectedText: string | null,
    noteText: string | null,
    externalUid: string | null = null,
    groupTitle: string | null = null,
    noteFormatJson: NoteFormatConfig | null = null,
  ): TextAnnotation {
    return {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      blockId: this.block.id,
      annotationType: type,
      colorHex: this.activeColor(),
      startOffset: null,
      endOffset: null,
      pageNumber,
      rectsJson,
      selectedText,
      externalUid,
      noteText,
      groupTitle,
      noteFormatJson,
    };
  }

  private async persistExternalAnnotation(
    ext: ExternalPdfAnnotation,
  ): Promise<TextAnnotation> {
    const hasNoteText = Boolean(ext.noteText && ext.noteText.trim().length > 0);
    const isDrawing = Boolean(ext.drawingData);
    const annotationType: AnnotationType = isDrawing
      ? 'highlight'
      : ext.annotationType === 'note' && !hasNoteText
        ? 'highlight'
        : ext.annotationType;
    const isFreeText = !isDrawing && ext.isFreeText;
    const isFreeNote = !isDrawing && (ext.subtype === 'Text' || ext.subtype === 'FreeText');
    const primary = ext.rectsJson[0];
    const noteFormatJson: NoteFormatConfig | null = isDrawing
      ? {
          kind: 'drawing',
          drawing: ext.drawingData ?? null,
        }
      : annotationType === 'note'
        ? {
            kind: isFreeText ? 'free_text' : 'note',
            isFreeNote,
            ...(primary ? { notePos: { x: primary.x, y: primary.y } } : {}),
          }
        : null;

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      return {
        id: `local-ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        blockId: this.block.id,
        annotationType,
        colorHex: ext.colorHex,
        startOffset: null,
        endOffset: null,
        pageNumber: ext.pageNumber,
        rectsJson: ext.rectsJson,
        selectedText: ext.selectedText,
        externalUid: ext.isFromNodaria ? null : ext.externalUid,
        noteText: hasNoteText ? ext.noteText : null,
        noteFormatJson,
      };
    }

    return firstValueFrom(
      this.annotationApi.createAnnotation(this.block.id, {
        annotationType,
        colorHex: ext.colorHex,
        pageNumber: ext.pageNumber,
        rectsJson: ext.rectsJson,
        selectedText: ext.selectedText,
        externalUid: ext.isFromNodaria ? null : ext.externalUid,
        noteText: hasNoteText ? ext.noteText : null,
        noteFormatJson,
      }),
    );
  }

  private mergeAnnotationIntoList(
    list: TextAnnotation[],
    item: TextAnnotation,
  ): TextAnnotation[] {
    if (list.some((existing) => existing.id === item.id)) {
      return list.map((existing) => (existing.id === item.id ? item : existing));
    }
    return [...list, item];
  }

  private async getLiveSourceBlob(): Promise<Blob | null> {
    if (this.activeFileHandle) {
      try {
        return await this.activeFileHandle.getFile();
      } catch {
        // Fallback to cached activeBlob
      }
    }
    if (this.activeBlob) return this.activeBlob;
    const content = this.pdfContent();
    const resolved = await this.pdfStorage.resolveLocalPdf({
      fileKey: content.fileKey,
      pdfFingerprint: content.pdfFingerprint,
    });
    return resolved.status === 'ready' ? resolved.blob : null;
  }

  canOfferCloudPdfDownload(): boolean {
    return (
      this.syncSettings.settings().storageMode === 'google_drive' ||
      this.driveSync.state().connected ||
      Boolean(this.driveSync.getConfiguredClientId())
    );
  }

  async downloadPdfFromPersonalCloud(): Promise<void> {
    if (this.downloadingFromCloud()) return;
    this.downloadingFromCloud.set(true);
    this.errorMessage.set(null);
    this.infoMessage.set(null);
    try {
      const res = await this.driveSync.downloadPdfForBlock(this.pdfContent());
      if (res.ok) {
        await this.loadStoredPdf();
        this.infoMessage.set('Documento PDF descargado desde Google Drive y listo para estudiar.');
      } else if (res.error) {
        this.errorMessage.set(res.error);
      }
    } finally {
      this.downloadingFromCloud.set(false);
    }
  }

  /**
   * Seamlessly replaces the in-memory PDF.js document with the freshly saved PDF blob,
   * preserving exact current page, zoom, and layout so navigating pages in Nodaria
   * never reads stale annotations from the pre-save PDF.
   */
  private async reloadInMemoryPdfAfterSave(updatedBlob: Blob): Promise<void> {
    this.cleanupPdfInstance();
    this.activeBlob = updatedBlob;
    this.objectUrl = URL.createObjectURL(updatedBlob);
    try {
      const doc = await pdfjsLib.getDocument({ url: this.objectUrl }).promise;
      this.pdfDoc = doc;
      this.pageSearchTextCache.clear();
      await this.renderVisiblePages();
    } catch {
      // Non-blocking fallback
    }
  }

  private async loadStoredPdf(): Promise<void> {
    this.cleanupPdfInstance();
    this.errorMessage.set(null);
    this.loadingPdf.set(true);
    this.needsPermissionHandle.set(null);
    this.activeFileHandle = null;
    this.canWriteDirect.set(false);

    try {
      const content = this.pdfContent();
      const resolved = await this.pdfStorage.resolveLocalPdf({
        fileKey: content.fileKey,
        pdfFingerprint: content.pdfFingerprint,
      });

      if (resolved.status === 'missing') {
        this.pdfLoaded.set(false);
        this.loadingPdf.set(false);
        return;
      }

      if (resolved.status === 'needs_permission') {
        this.needsPermissionHandle.set(resolved.handle);
        this.pdfLoaded.set(false);
        this.loadingPdf.set(false);
        return;
      }

      this.activeFileHandle = resolved.handle ?? null;
      this.canWriteDirect.set(resolved.canWriteDirect);
      await this.openPdfBlob(resolved.blob, false);
    } catch {
      this.errorMessage.set('No se pudo abrir el documento PDF guardado.');
      this.pdfLoaded.set(false);
      this.loadingPdf.set(false);
    }
  }

  private async openPdfBlob(
    blob: Blob,
    syncMetadata: boolean,
  ): Promise<string | undefined> {
    this.cleanupPdfInstance();
    this.activeBlob = blob;
    this.objectUrl = URL.createObjectURL(blob);

    const loadingTask = pdfjsLib.getDocument({ url: this.objectUrl });
    const doc = await loadingTask.promise;

    this.pdfDoc = doc;
    this.totalPages.set(doc.numPages);
    this.rangeEndPage.set(Math.min(doc.numPages, Math.max(this.rangeEndPage(), 1)));
    const detectedFingerprint = this.interop.getDocumentFingerprint(doc);

    const content = this.pdfContent();
    const clampedPage = Math.max(1, Math.min(this.currentPage(), doc.numPages));
    this.currentPage.set(clampedPage);
    this.pageInput.set(clampedPage);
    this.pdfLoaded.set(true);
    this.loadingPdf.set(false);

    const needsFpSync = Boolean(
      detectedFingerprint && content.pdfFingerprint !== detectedFingerprint,
    );
    if ((syncMetadata && content.totalPages !== doc.numPages) || needsFpSync) {
      this.persistBlockMetadata(doc.numPages, clampedPage, detectedFingerprint);
    }

    // Load embedded PDF bookmarks (ISO 32000 /Outlines) if user doesn't have unsaved modified bookmarks
    if (!this.bookmarksDirty()) {
      void this.interop.extractDocumentBookmarks(doc).then((extracted) => {
        if (this.pdfDoc !== doc || this.bookmarksDirty()) return;
        this.bookmarks.set(extracted);
        if (extracted.length > 0 && !this.hasExplicitBookmarksPanelPref) {
          this.showBookmarksPanel.set(true);
        }
      });
    }

    setTimeout(() => {
      void this.renderVisiblePages();
      if (this.trayScope() === 'all') {
        void this.scanDocumentPagesProgressively(
          1,
          doc.numPages,
          'Cargando anotaciones de todo el PDF…',
        );
      } else if (this.trayScope() === 'range') {
        const lo = Math.min(this.rangeStartPage(), this.rangeEndPage());
        const hi = Math.max(this.rangeStartPage(), this.rangeEndPage());
        void this.scanDocumentPagesProgressively(
          lo,
          hi,
          `Cargando anotaciones de págs. ${lo}–${hi}…`,
        );
      }
    }, 0);

    return detectedFingerprint;
  }

  private getTargetPageNumbers(): number[] {
    const first = this.currentPage();
    if (this.pageLayout() === 'double' && first + 1 <= this.totalPages()) {
      return [first, first + 1];
    }
    return [first];
  }

  private async renderVisiblePages(): Promise<void> {
    if (!this.pdfDoc || !this.canvasScrollRef) return;

    const token = ++this.renderVersion;
    this.cancelActiveRenders();

    const preservedScrollLeft = this.canvasScrollRef.nativeElement.scrollLeft;
    const pageNumbers = this.getTargetPageNumbers();

    try {
      const pages = await Promise.all(
        pageNumbers.map((num) => this.pdfDoc!.getPage(num)),
      );
      if (token !== this.renderVersion) return;

      const externalByPage = await Promise.all(
        pages.map((page, idx) =>
          this.interop.extractPageExternalAnnotations(page, pageNumbers[idx], this.activeBlob),
        ),
      );
      if (token !== this.renderVersion) return;

      const flatExternal = externalByPage.flat();
      this.rawExternalVisibleAnnotations.set(flatExternal);

      // Reconcile previously imported DB annotations (upgrade FreeText -> free_text, drawings -> vectorOps, fix Highlight misclassified as note, backfill missing selectedText!)
      const reconcilePromise = this.reconcileExistingExternalAnnotations(
        flatExternal,
        pages,
        pageNumbers,
      );

      let autoImportPromise: Promise<void> | null = null;
      if (this.pdfSettings.settings().autoImportExternal && flatExternal.length > 0) {
        const pagesToAutoImport = pageNumbers.filter((p) => !this.autoImportedPages.has(p));
        if (pagesToAutoImport.length > 0) {
          for (const p of pagesToAutoImport) {
            this.autoImportedPages.add(p);
          }
          const candidates = this.interop.filterUnimportedExternal(
            flatExternal.filter((ext) => pagesToAutoImport.includes(ext.pageNumber)),
            this.annotations(),
            this.deletedExternalUids(),
          );
          if (candidates.length > 0) {
            autoImportPromise = this.autoImportExternalList(candidates);
          }
        }
      }

      const baseViewports = pages.map((p) => p.getViewport({ scale: 1 }));
      const containerWidth = Math.max(
        300,
        this.canvasScrollRef.nativeElement.clientWidth - 28,
      );

      let effectiveScale = this.scale();
      if (this.fitWidth()) {
        const isSideBySide = pages.length === 2 && containerWidth >= 720;
        const gap = isSideBySide ? 16 : 0;
        const totalBaseWidth = isSideBySide
          ? baseViewports.reduce((sum, vp) => sum + vp.width, 0)
          : baseViewports[0].width;

        effectiveScale = Math.max(
          0.45,
          Math.min(3.0, Math.floor(((containerWidth - gap) / totalBaseWidth) * 100) / 100),
        );
        this.scale.set(effectiveScale);
        this.zoomInput.set(Math.round(effectiveScale * 100));
      }

      const viewports = pages.map((p) => p.getViewport({ scale: effectiveScale }));
      const slots: PageSlot[] = pageNumbers.map((pageNumber, idx) => ({
        pageNumber,
        width: Math.floor(viewports[idx].width),
        height: Math.floor(viewports[idx].height),
      }));

      this.visiblePageSlots.set(slots);

      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (token !== this.renderVersion) return;

      const dpr = window.devicePixelRatio || 1;

      for (let i = 0; i < pages.length; i += 1) {
        if (token !== this.renderVersion) return;

        const pageNumber = pageNumbers[i];
        const page = pages[i];
        const viewport = viewports[i];
        const stageEl = this.findStageElement(pageNumber);
        if (!stageEl) continue;

        const canvas = stageEl.querySelector<HTMLCanvasElement>('.pdf-canvas');
        const textLayerEl = stageEl.querySelector<HTMLDivElement>('.pdf-text-layer');
        if (!canvas || !textLayerEl) continue;

        const context = canvas.getContext('2d');
        if (!context) continue;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        context.setTransform(dpr, 0, 0, dpr, 0, 0);

        const renderTask = page.render({
          canvasContext: context,
          viewport,
          // Disable baked-in canvas annotations so Nodaria renders, moves, edits, and deletes ALL marks cleanly!
          annotationMode: pdfjsLib.AnnotationMode.DISABLE,
        });
        this.activeRenderTasks.push(renderTask);
        await renderTask.promise;

        if (token !== this.renderVersion) return;

        textLayerEl.innerHTML = '';
        textLayerEl.style.setProperty('--scale-factor', String(viewport.scale));

        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: page.streamTextContent(),
          container: textLayerEl,
          viewport,
        });
        await textLayer.render();

        // Backfill pixel-exact transparent raster fallback for any drawings that lacked /AP vectorOps
        void Promise.all([reconcilePromise, autoImportPromise ?? Promise.resolve()]).then(() => {
          if (token === this.renderVersion) {
            void this.backfillDrawingRasterFallbacksForPage(page, pageNumber, canvas);
          }
        });
      }

      if (preservedScrollLeft > 0 && this.canvasScrollRef) {
        this.canvasScrollRef.nativeElement.scrollLeft = preservedScrollLeft;
      }

      if (this.pendingScrollToSearchMatchId) {
        const smId = this.pendingScrollToSearchMatchId;
        this.pendingScrollToSearchMatchId = null;
        this.scrollSearchMatchIntoView(smId);
      } else if (this.pendingScrollToBookmark && this.bookmarkHighlight()) {
        const bmPage = this.bookmarkHighlight()!.pageNumber;
        this.pendingScrollToBookmark = false;
        this.scrollBookmarkHighlightIntoView(bmPage);
      } else if (this.pendingScrollToAnnId) {
        const annId = this.pendingScrollToAnnId;
        this.pendingScrollToAnnId = null;
        this.scrollAnnotationIntoView(annId);
      } else if (this.pendingScrollToGhostNodeId) {
        const nodeId = this.pendingScrollToGhostNodeId;
        this.pendingScrollToGhostNodeId = null;
        this.scrollGhostIntoView(nodeId);
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name !== 'RenderingCancelledException' && token === this.renderVersion) {
        this.errorMessage.set('No se pudo mostrar esta página del documento PDF.');
      }
    }
  }

  private async backfillDrawingRasterFallbacksForPage(
    page: import('pdfjs-dist/types/src/display/api').PDFPageProxy,
    pageNumber: number,
    cleanCanvas: HTMLCanvasElement,
  ): Promise<void> {
    const candidates = this.annotations().filter((ann) => {
      if (ann.pageNumber !== pageNumber) return false;
      if (ann.noteFormatJson?.kind !== 'drawing' || !ann.noteFormatJson.drawing) return false;
      const d = ann.noteFormatJson.drawing;
      if ((d.vectorOps && d.vectorOps.length > 0) || d.rasterDataUrl) return false;
      if ((d.shapeType === 'circle' || d.shapeType === 'square') && !d.strokes?.length) {
        return false;
      }
      return Boolean(ann.rectsJson?.[0]);
    });

    if (candidates.length === 0) return;

    const rasterMap = await this.interop.extractDrawingRasterFallbacksFromPage(
      page,
      cleanCanvas,
      candidates.map((ann) => ({ id: ann.id, rect: ann.rectsJson![0] })),
    );
    if (rasterMap.size === 0) return;

    const updatedMap = new Map<string, TextAnnotation>();
    for (const ann of candidates) {
      const dataUrl = rasterMap.get(ann.id);
      if (!dataUrl || !ann.noteFormatJson?.drawing) continue;
      const nextFormat: NoteFormatConfig = {
        ...ann.noteFormatJson,
        kind: 'drawing',
        drawing: {
          ...ann.noteFormatJson.drawing,
          rasterDataUrl: dataUrl,
        },
      };
      if (ann.id.startsWith('local-')) {
        updatedMap.set(ann.id, { ...ann, noteFormatJson: nextFormat });
      } else {
        try {
          const saved = await firstValueFrom(
            this.annotationApi.updateAnnotation(ann.id, { noteFormatJson: nextFormat }),
          );
          updatedMap.set(ann.id, saved);
        } catch {
          updatedMap.set(ann.id, { ...ann, noteFormatJson: nextFormat });
        }
      }
    }

    if (updatedMap.size > 0) {
      const merged = this.annotations().map((a) => updatedMap.get(a.id) ?? a);
      this.setAnnotationsAndBroadcast(merged);
    }
  }

  private async autoImportExternalList(
    candidates: ExternalPdfAnnotation[],
  ): Promise<void> {
    const createdBatch: TextAnnotation[] = [];
    for (const ext of candidates) {
      try {
        const created = await this.persistExternalAnnotation(ext);
        createdBatch.push(created);
      } catch {
        // Non-blocking auto-import
      }
    }
    if (createdBatch.length > 0) {
      // Merge into LIVE annotations() so concurrent scans / reconciles are NEVER overwritten!
      let merged = [...this.annotations()];
      for (const created of createdBatch) {
        merged = this.mergeAnnotationIntoList(merged, created);
      }
      this.setAnnotationsAndBroadcast(merged);
    }
  }

  /**
   * Automatically repairs previously imported external annotations in PostgreSQL:
   * - External /FreeText rows -> ensures `noteFormatJson.kind = 'free_text'` so they display as free text, not sticky note cards.
   * - External /Highlight rows mistakenly saved as `note` when /Contents duplicated the highlight text -> restores to `highlight`.
   * - External /Highlight or /Underline rows missing `selectedText` -> extracts exact text from the PDF page!
   */
  private async reconcileExistingExternalAnnotations(
    externalOnPages: ExternalPdfAnnotation[],
    pages: Array<import('pdfjs-dist/types/src/display/api').PDFPageProxy>,
    pageNumbers: number[],
  ): Promise<void> {
    const current = this.annotations();
    const pageProxyByNum = new Map<number, import('pdfjs-dist/types/src/display/api').PDFPageProxy>();
    pageNumbers.forEach((num, idx) => pageProxyByNum.set(num, pages[idx]));

    const updates: TextAnnotation[] = [];

    for (const ann of current) {
      if (ann.pageNumber === null || !pageProxyByNum.has(ann.pageNumber)) {
        continue;
      }

      const matchingExt = externalOnPages.find((ext) => {
        if (ext.pageNumber !== ann.pageNumber) return false;
        if (ann.externalUid && ann.externalUid === ext.externalUid) return true;
        if (this.rectsApproxMatch(ext.rectsJson[0], ann.rectsJson?.[0])) return true;
        // Also match FreeText / external text items by same text on same page (even if slightly moved/resized)
        if (ext.isFreeText && ann.annotationType === 'note' && ext.noteText && ann.noteText) {
          const aText = stripNoteFormatting(ann.noteText).toLowerCase().replace(/\s+/g, ' ').trim();
          const eText = stripNoteFormatting(ext.noteText).toLowerCase().replace(/\s+/g, ' ').trim();
          if (aText.length > 0 && aText === eText) return true;
        }
        return false;
      });

      let nextType = ann.annotationType;
      let nextSelectedText = ann.selectedText;
      let nextNoteText = ann.noteText;
      let nextFormat: NoteFormatConfig | null | undefined = ann.noteFormatJson;
      let nextRects = ann.rectsJson;
      let nextColorHex = ann.colorHex;
      let changed = false;

      if (matchingExt) {
        const isExistingDrawing = ann.noteFormatJson?.kind === 'drawing';
        const hasSameExternalId =
          Boolean(ann.externalUid) && ann.externalUid === matchingExt.externalUid;
        if (
          matchingExt.drawingData &&
          ((hasSameExternalId && !isExistingDrawing) ||
            (isExistingDrawing &&
              !ann.noteFormatJson?.drawing?.vectorOps?.length &&
              Boolean(matchingExt.drawingData.vectorOps?.length)))
        ) {
          nextType = 'highlight';
          nextFormat = {
            ...(ann.noteFormatJson ?? {}),
            kind: 'drawing',
            drawing: matchingExt.drawingData,
          };
          nextRects = matchingExt.rectsJson;
          nextColorHex = matchingExt.colorHex;
          changed = true;
        }
        if (
          matchingExt.isFreeText &&
          ann.annotationType === 'note' &&
          ann.noteFormatJson?.kind !== 'free_text'
        ) {
          const primary = ann.rectsJson?.[0];
          nextFormat = {
            ...(ann.noteFormatJson ?? {}),
            kind: 'free_text',
            isFreeNote: true,
            ...(primary && !ann.noteFormatJson?.notePos
              ? { notePos: { x: primary.x, y: primary.y } }
              : {}),
          };
          changed = true;
        }

        if (
          matchingExt.subtype === 'Highlight' &&
          ann.annotationType === 'note' &&
          !ann.noteFormatJson?.isFreeNote &&
          matchingExt.noteText === null
        ) {
          nextType = 'highlight';
          nextSelectedText = matchingExt.selectedText || ann.selectedText || stripNoteFormatting(ann.noteText);
          nextNoteText = null;
          nextFormat = null;
          changed = true;
        }

        if (
          (nextType === 'highlight' || nextType === 'underline') &&
          matchingExt.selectedText
        ) {
          const curClean = (nextSelectedText ?? '').replace(/\s+/g, ' ').trim();
          const extClean = matchingExt.selectedText.replace(/\s+/g, ' ').trim();
          const wasOverCaptured =
            curClean.length > extClean.length + 3 &&
            curClean.toLowerCase().includes(extClean.toLowerCase());
          const hasStrayPrefix =
            curClean.length > extClean.length &&
            /^[a-z]{1,2}\.\s+/i.test(curClean) &&
            !curClean.toLowerCase().startsWith(extClean.toLowerCase());

          if (!curClean || wasOverCaptured || hasStrayPrefix) {
            nextSelectedText = extClean;
            changed = true;
          }
        }
      }

      if (
        (nextType === 'highlight' || nextType === 'underline') &&
        nextFormat?.kind !== 'drawing' &&
        !nextSelectedText &&
        ann.rectsJson &&
        ann.rectsJson.length > 0
      ) {
        const pageProxy = pageProxyByNum.get(ann.pageNumber);
        if (pageProxy) {
          const extracted = await this.interop.extractTextForRectsOnPage(pageProxy, ann.rectsJson);
          if (extracted) {
            nextSelectedText = extracted;
            changed = true;
          }
        }
      }

      if (!changed) continue;

      if (ann.id.startsWith('local-')) {
        updates.push({
          ...ann,
          annotationType: nextType,
          colorHex: nextColorHex,
          rectsJson: nextRects,
          selectedText: nextSelectedText,
          noteText: nextNoteText,
          noteFormatJson: nextFormat ?? null,
        });
      } else {
        try {
          const saved = await firstValueFrom(
            this.annotationApi.updateAnnotation(ann.id, {
              annotationType: nextType,
              colorHex: nextColorHex,
              ...(nextRects ? { rectsJson: nextRects } : {}),
              selectedText: nextSelectedText,
              noteText: nextNoteText,
              noteFormatJson: nextFormat ?? null,
            }),
          );
          updates.push(saved);
        } catch {
          // Non-blocking reconciliation
        }
      }
    }

    if (updates.length > 0) {
      const updateMap = new Map(updates.map((u) => [u.id, u]));
      const merged = this.annotations().map((a) => updateMap.get(a.id) ?? a);
      this.setAnnotationsAndBroadcast(merged);
    }
  }

  private findMatchingAnnotationForNode(
    pageNumber: number,
    sourceRects: PdfAnnotationRect[] | null,
    nodeLabel: string | null,
  ): TextAnnotation | null {
    const onPage = this.annotations().filter((a) => a.pageNumber === pageNumber);
    if (onPage.length === 0) return null;

    if (sourceRects && sourceRects.length > 0) {
      const byRect = onPage.find((a) => this.rectsApproxMatch(sourceRects[0], a.rectsJson?.[0]));
      if (byRect) return byRect;
    }

    if (nodeLabel && nodeLabel.trim().length >= 3) {
      const cleanLabel = nodeLabel.toLowerCase().replace(/\.+$/, '').trim();
      const byText = onPage.find((a) => {
        const hay = `${a.selectedText ?? ''} ${stripNoteFormatting(a.noteText)}`.toLowerCase();
        return hay.includes(cleanLabel) || (hay.trim().length >= 4 && cleanLabel.includes(hay.trim()));
      });
      if (byText) return byText;
    }

    return null;
  }

  private rectsApproxMatch(
    a: PdfAnnotationRect | undefined,
    b: PdfAnnotationRect | undefined,
  ): boolean {
    if (!a || !b) return false;
    return (
      Math.abs(a.x - b.x) <= 0.035 &&
      Math.abs(a.y - b.y) <= 0.035 &&
      Math.abs(a.width - b.width) <= 0.05 &&
      Math.abs(a.height - b.height) <= 0.05
    );
  }

  private sortAnnotationsForTray(list: TextAnnotation[]): TextAnnotation[] {
    const mode = this.traySortMode();

    if (mode === 'alpha_asc' || mode === 'alpha_desc') {
      const dir = mode === 'alpha_desc' ? -1 : 1;
      return [...list].sort((a, b) => {
        const cmp = this.compareAnnotationsAlphabetical(a, b);
        if (cmp !== 0) return cmp * dir;
        return this.compareAnnotationsReadingOrder(a, b);
      });
    }

    if (mode === 'custom') {
      const order = this.customTrayOrder();
      if (order.length > 0) {
        const rank = new Map<string, number>();
        order.forEach((id, idx) => rank.set(id, idx));
        return [...list].sort((a, b) => {
          const ra = rank.get(a.id);
          const rb = rank.get(b.id);
          if (ra !== undefined && rb !== undefined) return ra - rb;
          if (ra !== undefined) return -1;
          if (rb !== undefined) return 1;
          return this.compareAnnotationsReadingOrder(a, b);
        });
      }
    }

    return [...list].sort((a, b) => this.compareAnnotationsReadingOrder(a, b));
  }

  private getAnnotationSortText(ann: TextAnnotation): string {
    const notePlain = stripNoteFormatting(ann.noteText).replace(/\s+/g, ' ').trim();
    const selectedPlain = (ann.selectedText ?? '').replace(/\s+/g, ' ').trim();
    const raw =
      this.trayViewMode() === 'summary'
        ? notePlain || selectedPlain
        : ann.annotationType === 'note'
          ? notePlain || selectedPlain
          : selectedPlain || notePlain;
    const cleaned = raw.replace(/^[\s"'«»“”‘’¿¡:;.,!?()\[\]{}•·\-–—]+/, '').trim();
    return cleaned || raw;
  }

  private compareAnnotationsAlphabetical(a: TextAnnotation, b: TextAnnotation): number {
    const ta = this.getAnnotationSortText(a);
    const tb = this.getAnnotationSortText(b);
    if (!ta && !tb) return 0;
    if (!ta) return 1;
    if (!tb) return -1;
    return ta.localeCompare(tb, 'es', { sensitivity: 'base', numeric: true });
  }

  private compareAnnotationsReadingOrder(a: TextAnnotation, b: TextAnnotation): number {
    const pa = a.pageNumber ?? 0;
    const pb = b.pageNumber ?? 0;
    if (pa !== pb) return pa - pb;

    const ra = a.rectsJson?.[0];
    const rb = b.rectsJson?.[0];
    const ya = ra?.y ?? 0;
    const yb = rb?.y ?? 0;
    // Same visual line if within ~1.4% of page height: sort left-to-right by x
    if (Math.abs(ya - yb) > 0.014) {
      return ya - yb;
    }

    const xa = ra?.x ?? 0;
    const xb = rb?.x ?? 0;
    if (Math.abs(xa - xb) > 0.004) {
      return xa - xb;
    }

    return a.id.localeCompare(b.id, undefined, { numeric: true });
  }

  private shouldBreakSummaryParagraph(prev: TextAnnotation, next: TextAnnotation): boolean {
    if (this.traySortMode() !== 'pdf') {
      return true;
    }
    if (prev.pageNumber !== next.pageNumber) {
      return true;
    }
    if (prev.annotationType === 'note' || next.annotationType === 'note') {
      return true;
    }

    const prevRects = prev.rectsJson ?? [];
    const nextRects = next.rectsJson ?? [];
    if (prevRects.length === 0 || nextRects.length === 0) {
      return true;
    }

    const prevLast = prevRects[prevRects.length - 1];
    const nextFirst = nextRects[0];
    const prevBottom = prevLast.y + prevLast.height;
    const verticalGap = nextFirst.y - prevBottom;

    // Distinct vertical paragraph spacing in PDF -> paragraph break
    if (verticalGap > 0.022) {
      return true;
    }

    // If previous text ended a sentence with a period/colon/etc. AND next starts on a new line below
    const prevText = (prev.selectedText ?? stripNoteFormatting(prev.noteText)).trim();
    const nextStartsNewLine = nextFirst.y > prevLast.y + prevLast.height * 0.65;
    if (nextStartsNewLine && /[.!?:]$/.test(prevText) && nextFirst.x <= prevLast.x + 0.08) {
      return true;
    }

    return false;
  }

  private readTrayViewModePref(): TrayViewMode {
    try {
      return localStorage.getItem('nodaria_tray_view_mode') === 'summary' ? 'summary' : 'cards';
    } catch {
      return 'cards';
    }
  }

  private readShowTrayMetadataPref(): boolean {
    try {
      return localStorage.getItem('nodaria_tray_show_meta') !== '0';
    } catch {
      return true;
    }
  }

  private loadCustomTrayOrderForBlock(blockId: string): void {
    try {
      const raw = localStorage.getItem(`nodaria_ann_order_${blockId}`);
      if (!raw) {
        this.customTrayOrder.set([]);
        return;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.customTrayOrder.set(parsed.filter((s): s is string => typeof s === 'string'));
      }
    } catch {
      this.customTrayOrder.set([]);
    }
  }

  private persistCustomTrayOrderForBlock(blockId: string, order: string[]): void {
    try {
      if (order.length === 0) {
        localStorage.removeItem(`nodaria_ann_order_${blockId}`);
      } else {
        localStorage.setItem(`nodaria_ann_order_${blockId}`, JSON.stringify(order));
      }
    } catch {
      // Ignore
    }
  }

  private getTypeColorInfo(ann: TextAnnotation): {
    key: string;
    label: string;
    dotColor?: string;
    sortRank: number;
  } {
    if (ann.noteFormatJson?.kind === 'drawing' && ann.noteFormatJson.drawing) {
      const col = this.normalizeColorGroupKey(ann.colorHex);
      const shape = ann.noteFormatJson.drawing.shapeType;
      const baseLabel =
        shape === 'circle'
          ? 'Óvalo'
          : shape === 'square'
            ? 'Rectángulo'
            : shape === 'line'
              ? 'Línea'
              : shape === 'polygon'
                ? 'Polígono'
                : 'Dibujo';
      const adj = shape === 'line' ? col.adjFem : col.adjMasc;
      return {
        key: `tc:drawing:${shape}:${col.key}`,
        label: `${baseLabel} ${adj}`,
        dotColor: ann.colorHex,
        sortRank: 50,
      };
    }

    if (ann.annotationType === 'note' && ann.noteFormatJson?.kind === 'free_text') {
      const bg = ann.noteFormatJson?.bgColorHex;
      if (bg) {
        const col = this.normalizeColorGroupKey(bg);
        return {
          key: `tc:free_text:${col.key}`,
          label: `Texto libre ${col.adjMasc}`,
          dotColor: col.dotColor,
          sortRank: 41,
        };
      }
      return {
        key: 'tc:free_text',
        label: 'Texto libre',
        sortRank: 40,
      };
    }

    const col = this.normalizeColorGroupKey(ann.colorHex);

    if (ann.annotationType === 'highlight') {
      return {
        key: `tc:highlight:${col.key}`,
        label: `Resaltado ${col.adjMasc}`,
        dotColor: col.dotColor,
        sortRank: 10,
      };
    }

    if (ann.annotationType === 'underline') {
      return {
        key: `tc:underline:${col.key}`,
        label: `Subrayado ${col.adjMasc}`,
        dotColor: this.resolveUnderlineColor(col.dotColor),
        sortRank: 20,
      };
    }

    return {
      key: `tc:note:${col.key}`,
      label: `Nota ${col.adjFem}`,
      dotColor: col.dotColor,
      sortRank: 30,
    };
  }

  private normalizeColorGroupKey(hex: string): {
    key: string;
    label: string;
    adjMasc: string;
    adjFem: string;
    dotColor: string;
  } {
    const clean = (hex || '#FEF08A').replace('#', '').trim();
    const pr = parseInt(clean.slice(0, 2), 16);
    const pg = parseInt(clean.slice(2, 4), 16);
    const pb = parseInt(clean.slice(4, 6), 16);
    const r = Number.isNaN(pr) ? 250 : pr;
    const g = Number.isNaN(pg) ? 240 : pg;
    const b = Number.isNaN(pb) ? 138 : pb;

    if (r >= 245 && g >= 242 && b >= 235) {
      return { key: 'color:white', label: 'Blanco', adjMasc: 'blanco', adjFem: 'blanca', dotColor: '#FFFCF5' };
    }
    if (Math.max(r, g, b) < 70) {
      return { key: 'color:black', label: 'Negro', adjMasc: 'negro', adjFem: 'negra', dotColor: '#1F2937' };
    }
    if (Math.max(r, g, b) - Math.min(r, g, b) < 22 && Math.max(r, g, b) < 190) {
      return { key: 'color:gray', label: 'Gris', adjMasc: 'gris', adjFem: 'gris', dotColor: '#6B7280' };
    }
    if (r < 110 && g > 170 && b > 170) {
      return { key: 'color:cyan', label: 'Cian', adjMasc: 'cian', adjFem: 'cian', dotColor: '#06B6D4' };
    }
    if (r > 210 && g > 190 && b < 175) {
      return { key: 'color:yellow', label: 'Amarillo', adjMasc: 'amarillo', adjFem: 'amarilla', dotColor: '#FEF08A' };
    }
    if (g > r + 12 && g >= b) {
      return { key: 'color:green', label: 'Verde', adjMasc: 'verde', adjFem: 'verde', dotColor: '#22C55E' };
    }
    if (b > r + 20 && b >= g && r < 205) {
      return { key: 'color:blue', label: 'Azul', adjMasc: 'azul', adjFem: 'azul', dotColor: '#3B82F6' };
    }
    if (r > 210 && g > 120 && g <= 218 && b < 185 && r - g >= 20) {
      return { key: 'color:orange', label: 'Naranja', adjMasc: 'naranja', adjFem: 'naranja', dotColor: '#F97316' };
    }
    if (b >= 170 && r >= 120 && r < b) {
      return { key: 'color:violet', label: 'Violeta', adjMasc: 'violeta', adjFem: 'violeta', dotColor: '#8B5CF6' };
    }
    if (r > 200 && b > 160 && g < 220 && r >= b) {
      return { key: 'color:pink', label: 'Rosa', adjMasc: 'rosa', adjFem: 'rosa', dotColor: '#EC4899' };
    }
    if (r > g + 30 && r > b + 30) {
      return { key: 'color:red', label: 'Rojo', adjMasc: 'rojo', adjFem: 'roja', dotColor: '#EF4444' };
    }
    return {
      key: `color:${hex.toUpperCase()}`,
      label: 'Otro color',
      adjMasc: 'de otro color',
      adjFem: 'de otro color',
      dotColor: hex,
    };
  }

  private findStageElement(pageNumber: number): HTMLDivElement | null {
    return (
      this.pagesHostRef?.nativeElement.querySelector<HTMLDivElement>(
        `[data-slot-page="${pageNumber}"]`,
      ) ?? null
    );
  }

  private cancelActiveRenders(): void {
    for (const task of this.activeRenderTasks) {
      try {
        task.cancel();
      } catch {
        // Ignore
      }
    }
    this.activeRenderTasks = [];
  }

  private schedulePersistLastPage(pageNumber: number): void {
    if (this.lastPageTimer) {
      clearTimeout(this.lastPageTimer);
    }
    this.lastPageTimer = setTimeout(() => {
      this.persistBlockMetadata(this.totalPages(), pageNumber);
    }, 500);
  }

  private persistBlockMetadata(
    totalPages: number,
    lastPage: number,
    pdfFingerprint?: string,
    fileName?: string,
    fileKey?: string,
  ): void {
    const content = this.pdfContent();
    const nextFingerprint = pdfFingerprint ?? content.pdfFingerprint;
    const nextFileName = fileName ?? content.fileName;
    const nextFileKey = fileKey ?? content.fileKey;
    const nextDeleted = this.deletedExternalUids();

    const sameDeleted =
      (content.deletedExternalUids ?? []).length === nextDeleted.length &&
      nextDeleted.every((u, i) => (content.deletedExternalUids ?? [])[i] === u);

    if (
      content.totalPages === totalPages &&
      content.lastPage === lastPage &&
      content.pdfFingerprint === nextFingerprint &&
      content.fileName === nextFileName &&
      content.fileKey === nextFileKey &&
      sameDeleted
    ) {
      return;
    }

    const updatedContent: PdfDocumentContent = {
      ...content,
      fileName: nextFileName,
      fileKey: nextFileKey,
      ...(nextFingerprint ? { pdfFingerprint: nextFingerprint } : {}),
      totalPages,
      lastPage,
      ...(nextDeleted.length > 0 ? { deletedExternalUids: nextDeleted } : {}),
    };

    this.lessonApi
      .updateBlock(this.block.id, { contentJson: updatedContent })
      .subscribe({
        next: (updatedBlock) => {
          this.blockUpdated.emit(updatedBlock);
        },
        error: () => {
          // Non-blocking persistence error
        },
      });
  }

  private normalizeClientRect(
    clientRect: DOMRect,
    stageRect: DOMRect,
  ): PdfAnnotationRect | null {
    const left = this.clamp01((clientRect.left - stageRect.left) / stageRect.width);
    const top = this.clamp01((clientRect.top - stageRect.top) / stageRect.height);
    const right = this.clamp01((clientRect.right - stageRect.left) / stageRect.width);
    const bottom = this.clamp01((clientRect.bottom - stageRect.top) / stageRect.height);

    const width = Number((right - left).toFixed(4));
    const height = Number((bottom - top).toFixed(4));
    if (width <= 0.002 || height <= 0.002) return null;

    return {
      x: Number(left.toFixed(4)),
      y: Number(top.toFixed(4)),
      width,
      height,
    };
  }

  private clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
  }

  private cleanupPdfInstance(): void {
    this.cancelActiveRenders();
    if (this.pdfDoc) {
      void this.pdfDoc.destroy();
      this.pdfDoc = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
