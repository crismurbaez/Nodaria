import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  computed,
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
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import {
  AnnotationType,
  PdfAnnotationRect,
  TextAnnotation,
} from '../../core/models/annotation.model';
import { LessonBlock, PdfDocumentContent } from '../../core/models/block.model';
import { AnnotationApiService } from '../../core/services/annotation-api.service';
import { LessonApiService } from '../../core/services/lesson-api.service';
import { MascotService } from '../../core/services/mascot.service';
import {
  ExternalPdfAnnotation,
  PdfAnnotationInteropService,
} from '../../core/services/pdf-annotation-interop.service';
import { PdfRepairService } from '../../core/services/pdf-repair.service';
import { PdfSettingsService } from '../../core/services/pdf-settings.service';
import {
  NodariaFileSystemFileHandle,
  PdfStorageService,
} from '../../core/services/pdf-storage.service';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/pdfjs/pdf.worker.min.mjs';

export interface NodeFromPdfRequest {
  sourceBlockId: string;
  sourceAnnotationId: string | null;
  sourcePageNumber: number;
  suggestedLabel: string;
  suggestedSummary: string;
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

@Component({
  selector: 'app-pdf-viewer',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section class="pdf-viewer card">
      <header class="pdf-toolbar no-print">
        <div class="pdf-title-group">
          <span class="badge badge-primary">PDF</span>
          <div>
            <h3 class="pdf-title">{{ pdfContent().title || pdfContent().fileName }}</h3>
            <div class="pdf-meta-line">
              <span class="pdf-filename">{{ pdfContent().fileName }}</span>
              @if (canWriteDirect()) {
                <span class="badge badge-emerald" title="Archivo conectado directamente desde tu equipo sin duplicar espacio">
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

        <div class="pdf-controls">
          <!-- 1 page vs 2 pages spread toggle -->
          <div class="control-group" role="group" aria-label="Disposición de páginas">
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="pageLayout() === 'single'"
              (click)="setPageLayout('single')"
              title="Ver 1 página a ancho completo"
            >
              1 página
            </button>
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="pageLayout() === 'double'"
              (click)="setPageLayout('double')"
              [disabled]="totalPages() < 2"
              title="Ver 2 páginas lado a lado"
            >
              2 páginas
            </button>
          </div>

          <!-- Selection mode -->
          <div class="control-group" role="group" aria-label="Modo de selección">
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="selectionMode() === 'text'"
              (click)="setSelectionMode('text')"
              title="Seleccionar texto del PDF"
            >
              Texto
            </button>
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="selectionMode() === 'box'"
              (click)="setSelectionMode('box')"
              title="Arrastrar caja sobre diagramas o ilustraciones"
            >
              Caja / Diagrama
            </button>
          </div>

          <!-- Navigation -->
          <div class="control-group" role="group" aria-label="Navegación de página">
            <button
              type="button"
              class="btn btn-sm"
              (click)="stepPages(-1)"
              [disabled]="!pdfLoaded() || currentPage() <= 1"
            >
              ← Anterior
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
              class="btn btn-sm"
              (click)="stepPages(1)"
              [disabled]="!pdfLoaded() || !canGoNext()"
            >
              Siguiente →
            </button>
          </div>

          <!-- Zoom & Fit Width -->
          <div class="control-group" role="group" aria-label="Zoom">
            <button
              type="button"
              class="btn btn-sm"
              (click)="changeZoom(-0.15)"
              [disabled]="!pdfLoaded() || scale() <= 0.45"
              title="Alejar"
            >
              −
            </button>
            <span class="zoom-label">{{ (scale() * 100) | number: '1.0-0' }}%</span>
            <button
              type="button"
              class="btn btn-sm"
              (click)="changeZoom(0.15)"
              [disabled]="!pdfLoaded() || scale() >= 2.8"
              title="Acercar"
            >
              +
            </button>
            <button
              type="button"
              class="btn btn-sm"
              [class.btn-emerald]="fitWidth()"
              (click)="enableFitWidth()"
              [disabled]="!pdfLoaded()"
              title="Ajustar al ancho completo disponible"
            >
              Ajustar ancho
            </button>
          </div>

          <!-- Interop & Relink (separate from deleting the block!) -->
          <div class="control-group" role="group" aria-label="Sincronización PDF">
            <button
              type="button"
              class="btn btn-sm"
              (click)="relinkPdfFile()"
              [disabled]="loadingPdf() || interopBusy()"
              title="Cambiar o volver a seleccionar el archivo PDF sin borrar tus anotaciones ni nodos"
            >
              Revincular archivo
            </button>
            <button
              type="button"
              class="btn btn-sm"
              (click)="importAllExternalAnnotations()"
              [disabled]="!pdfLoaded() || interopBusy()"
              title="Buscar e integrar anotaciones y resaltados creados en otros lectores de PDF"
            >
              Traer anotaciones del PDF
            </button>
            <button
              type="button"
              class="btn btn-sm"
              (click)="repairPdfCopy()"
              [disabled]="!pdfLoaded() || interopBusy() || repairBusy()"
              title="Crear una copia reparada de este PDF conservando el texto seleccionable y tus anotaciones"
            >
              {{ repairBusy() ? 'Reparando PDF…' : 'Reparar copia' }}
            </button>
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
              @if (interopBusy()) {
                Guardando PDF…
              } @else if (shouldWriteDirectToDisk()) {
                Guardar en PDF{{ unsavedPdfChanges() > 0 ? ' (' + unsavedPdfChanges() + ')' : '' }}
              } @else {
                Exportar copia PDF ({{ annotations().length }})
              }
            </button>
          </div>
        </div>
      </header>

      <!-- Hidden fallback input for Firefox / browsers without File System Access API -->
      <input
        #fallbackFileInput
        type="file"
        accept="application/pdf"
        (change)="onFallbackRelinkSelected($event)"
        hidden
      />

      @if (errorMessage()) {
        <div class="pdf-alert pdf-alert-error">
          <span>{{ errorMessage() }}</span>
          <div class="alert-actions">
            @if (offerDownloadFallback()) {
              <button
                type="button"
                class="btn btn-sm btn-primary"
                [disabled]="interopBusy()"
                (click)="saveOrExportPdf(true)"
              >
                Descargar copia PDF
              </button>
            }
            <button
              type="button"
              class="alert-close"
              (click)="errorMessage.set(null); offerDownloadFallback.set(false)"
            >
              ×
            </button>
          </div>
        </div>
      }

      @if (infoMessage()) {
        <div class="pdf-alert pdf-alert-info">
          <span>{{ infoMessage() }}</span>
          <button type="button" class="alert-close" (click)="infoMessage.set(null)">×</button>
        </div>
      }

      @if (needsRepairNotice()) {
        <div class="pdf-alert pdf-alert-warning no-print">
          <span>
            Detectamos un daño en la estructura original de este archivo PDF. Tus anotaciones en
            Nodaria están a salvo, pero otros lectores de PDF podrían tener problemas al editarlo
            o guardarlo. Puedes crear una copia reparada sin perder tus apuntes ni tus nodos.
          </span>
          <div class="alert-actions">
            <button
              type="button"
              class="btn btn-sm btn-primary"
              [disabled]="repairBusy() || interopBusy()"
              (click)="repairPdfCopy()"
            >
              {{ repairBusy() ? 'Reparando PDF…' : 'Crear copia reparada' }}
            </button>
            <button
              type="button"
              class="alert-close"
              (click)="needsRepairNotice.set(false)"
              aria-label="Cerrar aviso"
            >
              ×
            </button>
          </div>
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
            <button
              type="button"
              class="btn btn-emerald"
              (click)="authorizeStoredHandle()"
            >
              Autorizar y abrir {{ pdfContent().fileName }}
            </button>
            <button type="button" class="btn" (click)="relinkPdfFile()">
              Elegir otro archivo
            </button>
          </div>
        </div>
      } @else if (!pdfLoaded() && !loadingPdf()) {
        <div class="pdf-relink-box">
          <h4>Conectar archivo PDF desde tu equipo</h4>
          <p>
            Tu archivo <strong>{{ pdfContent().fileName }}</strong> permanece siempre en tu equipo.
            @if (pdfSettings.supportsDirectFileAccess) {
              En tu navegador actual puedes conectarlo directamente para leerlo y guardar tus
              anotaciones y resaltados sobre el mismo documento.
            } @else {
              En tu navegador actual puedes abrirlo aquí y luego descargar una copia actualizada
              con todas tus anotaciones y resaltados.
            }
          </p>
          <button type="button" class="btn btn-primary" (click)="relinkPdfFile()">
            Elegir archivo PDF desde tu equipo
          </button>
        </div>
      }

      @if (loadingPdf()) {
        <div class="pdf-loading">Cargando documento PDF…</div>
      }

      <!-- Full-width responsive PDF pages viewport -->
      <div
        #canvasScroll
        class="pdf-canvas-scroll"
        [class.hidden-stage]="!pdfLoaded()"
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
              [class.box-mode]="selectionMode() === 'box'"
              [style.width.px]="slot.width"
              [style.height.px]="slot.height"
              (mousedown)="onStageMouseDown($event, slot.pageNumber)"
              (mousemove)="onStageMouseMove($event, slot.pageNumber)"
              (mouseup)="onStageMouseUp($event, slot.pageNumber)"
            >
              <span class="page-corner-badge no-print">Pág. {{ slot.pageNumber }}</span>

              <canvas class="pdf-canvas"></canvas>

              <div
                class="pdf-text-layer"
                [class.disable-text]="selectionMode() === 'box'"
                (mouseup)="onTextSelectionEnd(slot.pageNumber)"
              ></div>

              <!-- Annotations Overlay Layer (Nodaria + External PDF annotations) -->
              <div class="pdf-annotation-layer">
                @for (ext of externalAnnotationsForPage(slot.pageNumber); track ext.externalId) {
                  @for (rect of ext.rectsJson; track $index) {
                    <button
                      type="button"
                      class="pdf-ann-rect is-external"
                      [class.is-highlight]="ext.annotationType === 'highlight'"
                      [class.is-underline]="ext.annotationType === 'underline'"
                      [class.is-note]="ext.annotationType === 'note'"
                      [style.left.%]="rect.x * 100"
                      [style.top.%]="rect.y * 100"
                      [style.width.%]="rect.width * 100"
                      [style.height.%]="rect.height * 100"
                      [style.--ann-color]="ext.colorHex"
                      (click)="showAnnotationsTray.set(true); $event.stopPropagation()"
                      [title]="
                        'Anotación de otro lector' +
                        (ext.noteText ? ': ' + ext.noteText : '')
                      "
                    ></button>
                  }
                }

                @for (ann of annotationsForPage(slot.pageNumber); track ann.id) {
                  @for (rect of ann.rectsJson ?? []; track $index) {
                    <button
                      type="button"
                      class="pdf-ann-rect"
                      [class.is-highlight]="ann.annotationType === 'highlight'"
                      [class.is-underline]="ann.annotationType === 'underline'"
                      [class.is-note]="ann.annotationType === 'note'"
                      [class.is-selected]="selectedAnnotationId() === ann.id"
                      [style.left.%]="rect.x * 100"
                      [style.top.%]="rect.y * 100"
                      [style.width.%]="rect.width * 100"
                      [style.height.%]="rect.height * 100"
                      [style.--ann-color]="ann.colorHex"
                      (click)="selectAnnotation(ann); $event.stopPropagation()"
                      [title]="ann.noteText || ann.selectedText || 'Anotación'"
                    ></button>
                  }
                }

                @if (draftBox() && draftBoxPage() === slot.pageNumber) {
                  <div
                    class="pdf-draft-box"
                    [style.left.%]="draftBox()!.x * 100"
                    [style.top.%]="draftBox()!.y * 100"
                    [style.width.%]="draftBox()!.width * 100"
                    [style.height.%]="draftBox()!.height * 100"
                  ></div>
                }
              </div>

              <!-- Floating Annotation Toolbar anchored on the exact selected page -->
              @if (pendingSelection() && pendingSelection()!.pageNumber === slot.pageNumber) {
                <div
                  class="floating-toolbar no-print"
                  [style.left.%]="pendingSelection()!.anchorXPercent"
                  [style.top.%]="pendingSelection()!.anchorYPercent"
                  (mousedown)="$event.stopPropagation()"
                  (mouseup)="$event.stopPropagation()"
                >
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
                      (click)="clearPendingSelection()"
                      aria-label="Cancelar selección"
                    >
                      ✕
                    </button>
                  </div>

                  @if (showNoteComposer()) {
                    <div class="floating-note-box">
                      <textarea
                        class="textarea"
                        rows="2"
                        placeholder="Escribe tu anotación sobre esta selección…"
                        [ngModel]="pendingNoteText()"
                        (ngModelChange)="pendingNoteText.set($event)"
                      ></textarea>
                      <div class="floating-note-footer">
                        <button
                          type="button"
                          class="btn btn-sm btn-primary"
                          [disabled]="savingAnnotation() || !pendingNoteText().trim()"
                          (click)="savePendingAnnotation('note')"
                        >
                          Guardar anotación
                        </button>
                      </div>
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>
      </div>

      <!-- Compact Annotations Tray Below PDF (never squeezes PDF width) -->
      @if (pdfLoaded()) {
        <section class="pdf-annotations-tray no-print">
          <div class="tray-header">
            <div class="tray-title-group">
              <h4>Anotaciones y resaltados ({{ visiblePageRangeLabel() }})</h4>
              <span class="badge">{{ visiblePageAnnotations().length }}</span>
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
            <button
              type="button"
              class="btn btn-sm"
              (click)="showAnnotationsTray.set(!showAnnotationsTray())"
            >
              {{ showAnnotationsTray() ? 'Ocultar lista' : 'Mostrar lista' }}
            </button>
          </div>

          @if (showAnnotationsTray()) {
            @if (
              visiblePageAnnotations().length === 0 &&
              unimportedExternalOnVisiblePages().length === 0
            ) {
              <p class="empty-hint">
                Selecciona texto en el documento o cambia al modo <strong>Caja / Diagrama</strong>
                para resaltar, subrayar, anotar o crear un nodo conceptual.
              </p>
            } @else {
              <div class="annotation-grid">
                <!-- External PDF Annotations (when auto-import is disabled or pending) -->
                @for (ext of unimportedExternalOnVisiblePages(); track ext.externalId) {
                  <article class="annotation-item is-external-card">
                    <div class="annotation-meta">
                      <span class="ann-dot" [style.backgroundColor]="ext.colorHex"></span>
                      <span class="ann-type">De otro lector de PDF</span>
                      <span class="ann-page">p. {{ ext.pageNumber }}</span>
                    </div>

                    @if (ext.noteText) {
                      <p class="ann-note-text">{{ ext.noteText }}</p>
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
                    </div>
                  </article>
                }

                <!-- Saved / Active Annotations -->
                @for (ann of visiblePageAnnotations(); track ann.id) {
                  <article
                    class="annotation-item"
                    [class.is-selected]="selectedAnnotationId() === ann.id"
                    (click)="selectAnnotation(ann)"
                  >
                    <div class="annotation-meta">
                      <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
                      <span class="ann-type">{{ formatAnnotationType(ann.annotationType) }}</span>
                      @if (ann.externalUid?.startsWith('pdfext:')) {
                        <span class="badge">Desde PDF</span>
                      }
                      <span class="ann-page">p. {{ ann.pageNumber }}</span>
                    </div>

                    @if (ann.selectedText) {
                      <blockquote class="ann-quote">“{{ ann.selectedText }}”</blockquote>
                    }

                    @if (editingAnnotationId() === ann.id) {
                      <div class="ann-edit-box" (click)="$event.stopPropagation()">
                        <textarea
                          class="textarea"
                          rows="2"
                          [ngModel]="editingNoteText()"
                          (ngModelChange)="editingNoteText.set($event)"
                          placeholder="Editar texto de nota..."
                        ></textarea>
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
                            (click)="editingAnnotationId.set(null)"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    } @else {
                      @if (ann.noteText) {
                        <p class="ann-note-text">{{ ann.noteText }}</p>
                      }
                      <div class="ann-item-actions" (click)="$event.stopPropagation()">
                        <button
                          type="button"
                          class="btn btn-sm btn-emerald"
                          (click)="emitNodeFromExistingAnnotation(ann)"
                          title="Crear nodo conceptual vinculado a esta anotación"
                        >
                          + Nodo
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          (click)="startEditAnnotation(ann)"
                        >
                          {{ ann.noteText ? 'Editar nota' : 'Agregar nota' }}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm btn-danger"
                          (click)="deleteAnnotation(ann)"
                        >
                          Eliminar
                        </button>
                      </div>
                    }
                  </article>
                }
              </div>
            }
          }
        </section>
      }
    </section>
  `,
  styleUrl: './pdf-viewer.component.css',
})
export class PdfViewerComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly pdfStorage = inject(PdfStorageService);
  private readonly annotationApi = inject(AnnotationApiService);
  private readonly lessonApi = inject(LessonApiService);
  private readonly mascot = inject(MascotService);
  private readonly interop = inject(PdfAnnotationInteropService);
  private readonly pdfRepair = inject(PdfRepairService);
  readonly pdfSettings = inject(PdfSettingsService);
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

  readonly palette = ['#FEF08A', '#BFDBFE', '#BBF7D0', '#FBCFE8'];

  readonly pdfLoaded = signal(false);
  readonly loadingPdf = signal(false);
  readonly interopBusy = signal(false);
  readonly repairBusy = signal(false);
  readonly needsRepairNotice = signal(false);
  readonly canWriteDirect = signal(false);
  readonly needsPermissionHandle = signal<NodariaFileSystemFileHandle | null>(null);
  readonly unsavedPdfChanges = signal(0);

  readonly errorMessage = signal<string | null>(null);
  readonly offerDownloadFallback = signal(false);
  readonly infoMessage = signal<string | null>(null);
  readonly currentPage = signal(1);
  readonly pageInput = signal(1);
  readonly totalPages = signal(1);
  readonly pageLayout = signal<'single' | 'double'>('single');
  readonly fitWidth = signal(true);
  readonly scale = signal(1.0);
  readonly selectionMode = signal<'text' | 'box'>('text');
  readonly showAnnotationsTray = signal(true);

  readonly visiblePageSlots = signal<PageSlot[]>([]);
  readonly annotations = signal<TextAnnotation[]>([]);
  readonly rawExternalVisibleAnnotations = signal<ExternalPdfAnnotation[]>([]);

  readonly shouldWriteDirectToDisk = computed(
    () =>
      this.pdfSettings.effectiveWriteMode() === 'direct_manual' &&
      this.canWriteDirect() &&
      this.activeFileHandle !== null,
  );

  readonly visiblePageAnnotations = computed(() => {
    const visibleNums = new Set(this.visiblePageSlots().map((s) => s.pageNumber));
    return this.annotations().filter(
      (ann) => ann.pageNumber !== null && visibleNums.has(ann.pageNumber),
    );
  });

  readonly unimportedExternalOnVisiblePages = computed(() =>
    this.interop.filterUnimportedExternal(
      this.rawExternalVisibleAnnotations(),
      this.annotations(),
    ),
  );

  readonly visiblePageRangeLabel = computed(() => {
    const slots = this.visiblePageSlots();
    if (slots.length === 0) return `pág. ${this.currentPage()}`;
    if (slots.length === 1) return `pág. ${slots[0].pageNumber}`;
    return `págs. ${slots[0].pageNumber}–${slots[1].pageNumber}`;
  });

  readonly activeColor = signal('#FEF08A');
  readonly pendingSelection = signal<PendingSelection | null>(null);
  readonly showNoteComposer = signal(false);
  readonly pendingNoteText = signal('');
  readonly savingAnnotation = signal(false);

  readonly selectedAnnotationId = signal<string | null>(null);
  readonly editingAnnotationId = signal<string | null>(null);
  readonly editingNoteText = signal('');

  readonly draftBox = signal<PdfAnnotationRect | null>(null);
  readonly draftBoxPage = signal<number | null>(null);

  private pdfDoc: PDFDocumentProxy | null = null;
  private activeBlob: Blob | null = null;
  private activeFileHandle: NodariaFileSystemFileHandle | null = null;
  private objectUrl: string | null = null;
  private activeRenderTasks: RenderTask[] = [];
  private lastPageTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private renderVersion = 0;
  private loadedBlockId: string | null = null;
  private lastHandledJumpToken = 0;
  private boxStartPoint: { pageNumber: number; x: number; y: number } | null = null;
  private autoImportedPages = new Set<number>();
  private touchedPages = new Set<number>();

  @HostListener('window:keydown', ['$event'])
  onWindowKeyDown(event: KeyboardEvent): void {
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 's' &&
      this.pdfLoaded() &&
      !this.interopBusy()
    ) {
      event.preventDefault();
      void this.saveOrExportPdf();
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
      this.annotations.set(this.block.annotations ?? []);
      this.totalPages.set(content.totalPages || 1);

      if (this.loadedBlockId !== this.block.id) {
        this.loadedBlockId = this.block.id;
        this.autoImportedPages.clear();
        this.touchedPages.clear();
        this.needsRepairNotice.set(false);
        this.unsavedPdfChanges.set(0);
        const initialPage = Math.max(
          1,
          Math.min(content.lastPage || 1, content.totalPages || 1),
        );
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
      this.goToPage(this.targetPage);
    }
  }

  ngOnDestroy(): void {
    if (this.lastPageTimer) {
      clearTimeout(this.lastPageTimer);
    }
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
    }
    this.resizeObserver?.disconnect();
    this.cleanupPdfInstance();
  }

  annotationsForPage(pageNumber: number): TextAnnotation[] {
    return this.annotations().filter((ann) => ann.pageNumber === pageNumber);
  }

  externalAnnotationsForPage(pageNumber: number): ExternalPdfAnnotation[] {
    return this.unimportedExternalOnVisiblePages().filter(
      (ext) => ext.pageNumber === pageNumber,
    );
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
    this.clearPendingSelection();
    if (this.pdfDoc) {
      void this.renderVisiblePages();
    }
  }

  setSelectionMode(mode: 'text' | 'box'): void {
    this.selectionMode.set(mode);
    this.clearPendingSelection();
    this.draftBox.set(null);
    this.draftBoxPage.set(null);
    this.boxStartPoint = null;
  }

  async authorizeStoredHandle(): Promise<void> {
    const handle = this.needsPermissionHandle();
    if (!handle) {
      return;
    }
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
        if (!picked) {
          return;
        }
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
    if (!file) {
      return;
    }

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
      this.annotations.set(updated);
      this.annotationsChanged.emit(updated);
      this.selectedAnnotationId.set(created.id);
      this.infoMessage.set(
        `Anotación de la página ${ext.pageNumber} integrada en Nodaria.`,
      );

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
    if (!this.pdfDoc) {
      return;
    }

    this.interopBusy.set(true);
    this.errorMessage.set(null);
    this.infoMessage.set(null);

    try {
      const allExternal = await this.interop.extractAllDocumentExternalAnnotations(
        this.pdfDoc,
      );
      const pending = this.interop.filterUnimportedExternal(
        allExternal,
        this.annotations(),
      );

      if (pending.length === 0) {
        this.infoMessage.set(
          'No se encontraron anotaciones ni resaltados nuevos en este PDF.',
        );
        return;
      }

      let currentList = [...this.annotations()];
      let importedCount = 0;
      for (const ext of pending) {
        const created = await this.persistExternalAnnotation(ext);
        currentList = this.mergeAnnotationIntoList(currentList, created);
        importedCount += 1;
      }

      this.annotations.set(currentList);
      this.annotationsChanged.emit(currentList);
      this.infoMessage.set(
        `Se integraron ${importedCount} anotación(es) y resaltado(s) desde el PDF.`,
      );
      this.mascot.showMessage(
        `¡Se integraron ${importedCount} anotaciones desde tu PDF!`,
        'happy',
      );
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

    const writeDirect = !forceDownloadCopy && this.shouldWriteDirectToDisk() && this.activeFileHandle !== null;

    try {
      // IMPORTANT: Request write permission IMMEDIATELY inside the user click gesture,
      // before running pdf-lib on large PDFs (which can take several seconds and expire user activation).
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
        );

      if (usedFallback) {
        this.needsRepairNotice.set(true);
      }

      if (writeDirect && this.activeFileHandle) {
        await this.pdfStorage.writeBlobToHandle(this.activeFileHandle, updatedBlob);
        this.activeBlob = updatedBlob;
        this.unsavedPdfChanges.set(0);
        this.touchedPages.clear();
        this.infoMessage.set(
          `Cambios guardados directamente en "${this.pdfContent().fileName}". Al abrirlo en otros lectores de PDF verás tus anotaciones y resaltados actualizados.`,
        );
        this.mascot.showMessage('¡PDF actualizado con tus anotaciones y resaltados!', 'happy');
        return;
      }

      const baseName = this.pdfContent().fileName.replace(/\.pdf$/i, '');
      const downloadUrl = URL.createObjectURL(updatedBlob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = `${baseName}-nodaria.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);

      this.unsavedPdfChanges.set(0);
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

    // Ask where to save FIRST (inside the user click gesture) when the browser supports Save File Picker
    let saveHandle: NodariaFileSystemFileHandle | null = null;
    if (this.pdfStorage.supportsSaveFilePicker()) {
      try {
        saveHandle = await this.pdfStorage.pickSavePdfHandle(suggestedName);
        if (!saveHandle) {
          return; // User cancelled save dialog
        }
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

      // 1. Structural repair in browser (rebuilds clean xref & fixes damaged objects, keeps OCR text)
      const structurallyRepaired = await this.pdfRepair.repairPdfBlob(sourceBlob);

      // 2. Re-embed all current Nodaria annotations cleanly onto the repaired PDF
      const { blob: finalRepairedBlob } = await this.interop.exportPdfWithAnnotations(
        structurallyRepaired,
        this.annotations(),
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

      // Fallback for browsers without Save File Picker: download repaired copy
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

  stepPages(direction: -1 | 1): void {
    const step = this.pageLayout() === 'double' ? 2 : 1;
    this.goToPage(this.currentPage() + direction * step);
  }

  goToPage(page: number): void {
    const clamped = Math.max(1, Math.min(Math.floor(page), this.totalPages()));
    this.currentPage.set(clamped);
    this.pageInput.set(clamped);
    this.clearPendingSelection();
    this.selectedAnnotationId.set(null);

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
    this.fitWidth.set(false);
    const next = Math.round(Math.max(0.45, Math.min(2.8, this.scale() + delta)) * 100) / 100;
    this.scale.set(next);
    this.clearPendingSelection();
    if (this.pdfDoc) {
      void this.renderVisiblePages();
    }
  }

  enableFitWidth(): void {
    this.fitWidth.set(true);
    this.clearPendingSelection();
    if (this.pdfDoc) {
      void this.renderVisiblePages();
    }
  }

  onTextSelectionEnd(pageNumber: number): void {
    if (this.selectionMode() !== 'text') {
      return;
    }

    const stageEl = this.findStageElement(pageNumber);
    const textLayerEl = stageEl?.querySelector<HTMLDivElement>('.pdf-text-layer');
    if (!stageEl || !textLayerEl) {
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return;
    }

    const range = selection.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) {
      return;
    }

    const selectedText = selection.toString().replace(/\s+/g, ' ').trim();
    if (!selectedText) {
      return;
    }

    const stageRect = stageEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) {
      return;
    }

    const rawRects = Array.from(range.getClientRects()).filter(
      (r) => r.width >= 2 && r.height >= 2,
    );
    const rects: PdfAnnotationRect[] = rawRects
      .map((r) => this.normalizeClientRect(r, stageRect))
      .filter((r): r is PdfAnnotationRect => r !== null);

    if (rects.length === 0) {
      return;
    }

    const first = rects[0];
    this.pendingSelection.set({
      pageNumber,
      rects,
      selectedText,
      anchorXPercent: Math.min(62, Math.max(3, first.x * 100)),
      anchorYPercent: Math.max(2, first.y * 100 - 2),
    });
    this.showNoteComposer.set(false);
    this.pendingNoteText.set('');
  }

  onStageMouseDown(event: MouseEvent, pageNumber: number): void {
    if (this.selectionMode() !== 'box' || event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('.floating-toolbar') || target.closest('.pdf-ann-rect')) {
      return;
    }

    const stageEl = this.findStageElement(pageNumber);
    if (!stageEl) {
      return;
    }

    const rect = stageEl.getBoundingClientRect();
    const x = this.clamp01((event.clientX - rect.left) / rect.width);
    const y = this.clamp01((event.clientY - rect.top) / rect.height);
    this.boxStartPoint = { pageNumber, x, y };
    this.draftBoxPage.set(pageNumber);
    this.draftBox.set({ x, y, width: 0.001, height: 0.001 });
    this.clearPendingSelection();
  }

  onStageMouseMove(event: MouseEvent, pageNumber: number): void {
    if (
      this.selectionMode() !== 'box' ||
      !this.boxStartPoint ||
      this.boxStartPoint.pageNumber !== pageNumber
    ) {
      return;
    }

    const stageEl = this.findStageElement(pageNumber);
    if (!stageEl) {
      return;
    }

    const rect = stageEl.getBoundingClientRect();
    const curX = this.clamp01((event.clientX - rect.left) / rect.width);
    const curY = this.clamp01((event.clientY - rect.top) / rect.height);

    const x = Math.min(this.boxStartPoint.x, curX);
    const y = Math.min(this.boxStartPoint.y, curY);
    const width = Math.max(0.001, Math.abs(curX - this.boxStartPoint.x));
    const height = Math.max(0.001, Math.abs(curY - this.boxStartPoint.y));

    this.draftBox.set({ x, y, width, height });
  }

  onStageMouseUp(_event: MouseEvent, pageNumber: number): void {
    if (
      this.selectionMode() !== 'box' ||
      !this.boxStartPoint ||
      this.boxStartPoint.pageNumber !== pageNumber
    ) {
      return;
    }

    const box = this.draftBox();
    this.boxStartPoint = null;
    this.draftBox.set(null);
    this.draftBoxPage.set(null);

    if (!box || box.width < 0.015 || box.height < 0.01) {
      return;
    }

    this.pendingSelection.set({
      pageNumber,
      rects: [box],
      selectedText: null,
      anchorXPercent: Math.min(62, Math.max(3, box.x * 100)),
      anchorYPercent: Math.max(2, box.y * 100 - 2),
    });
    this.showNoteComposer.set(false);
    this.pendingNoteText.set('');
  }

  savePendingAnnotation(type: AnnotationType): void {
    const pending = this.pendingSelection();
    if (!pending) {
      return;
    }

    const noteText = type === 'note' ? this.pendingNoteText().trim() : null;
    if (type === 'note' && !noteText) {
      return;
    }

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      const localAnn = this.createLocalOnlyAnnotation(
        type,
        pending.pageNumber,
        pending.rects,
        pending.selectedText,
        noteText,
      );
      const updated = [...this.annotations(), localAnn];
      this.annotations.set(updated);
      this.annotationsChanged.emit(updated);
      this.selectedAnnotationId.set(localAnn.id);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.clearPendingSelection();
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
      })
      .subscribe({
        next: (created) => {
          const updated = this.mergeAnnotationIntoList(this.annotations(), created);
          this.annotations.set(updated);
          this.annotationsChanged.emit(updated);
          this.selectedAnnotationId.set(created.id);
          this.unsavedPdfChanges.update((c) => c + 1);
          this.clearPendingSelection();
          this.savingAnnotation.set(false);
          this.mascot.onAnnotationSaved(type);
        },
        error: () => {
          this.errorMessage.set('No se pudo guardar la anotación. Intenta nuevamente.');
          this.savingAnnotation.set(false);
        },
      });
  }

  saveAndCreateNode(): void {
    const pending = this.pendingSelection();
    if (!pending) {
      return;
    }

    const noteText = this.pendingNoteText().trim();
    const annotationType: AnnotationType = noteText ? 'note' : 'highlight';

    if (this.pdfSettings.settings().storagePolicy === 'pdf_priority') {
      const localAnn = this.createLocalOnlyAnnotation(
        annotationType,
        pending.pageNumber,
        pending.rects,
        pending.selectedText,
        noteText || null,
      );
      const updated = [...this.annotations(), localAnn];
      this.annotations.set(updated);
      this.annotationsChanged.emit(updated);
      this.selectedAnnotationId.set(localAnn.id);
      this.unsavedPdfChanges.update((c) => c + 1);
      this.clearPendingSelection();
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
        noteText: noteText || null,
      })
      .subscribe({
        next: (created) => {
          const updated = this.mergeAnnotationIntoList(this.annotations(), created);
          this.annotations.set(updated);
          this.annotationsChanged.emit(updated);
          this.selectedAnnotationId.set(created.id);
          this.unsavedPdfChanges.update((c) => c + 1);
          this.clearPendingSelection();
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

  emitNodeFromExistingAnnotation(ann: TextAnnotation): void {
    const pageNum = ann.pageNumber ?? this.currentPage();
    const raw = (ann.selectedText ?? ann.noteText ?? `Concepto p.${pageNum}`).trim();
    const suggestedLabel = raw.length > 60 ? `${raw.slice(0, 57)}...` : raw;
    const suggestedSummary = ann.noteText ?? ann.selectedText ?? '';

    const isLocalOnly = ann.id.startsWith('local-');

    this.createNodeRequested.emit({
      sourceBlockId: this.block.id,
      sourceAnnotationId: isLocalOnly ? null : ann.id,
      sourcePageNumber: pageNum,
      suggestedLabel,
      suggestedSummary,
    });
  }

  selectAnnotation(ann: TextAnnotation): void {
    this.selectedAnnotationId.set(ann.id);
    this.showAnnotationsTray.set(true);
  }

  startEditAnnotation(ann: TextAnnotation): void {
    this.editingAnnotationId.set(ann.id);
    this.editingNoteText.set(ann.noteText ?? '');
  }

  saveEditedAnnotation(ann: TextAnnotation): void {
    const text = this.editingNoteText().trim();
    const nextType: AnnotationType = text
      ? 'note'
      : ann.annotationType === 'note'
        ? 'highlight'
        : ann.annotationType;

    // If edited in Nodaria, clear pdfext: prefix so export writes the edited version cleanly
    const nextExternalUid = ann.externalUid?.startsWith('pdfext:') ? null : ann.externalUid;

    if (ann.id.startsWith('local-')) {
      const updatedAnn: TextAnnotation = {
        ...ann,
        annotationType: nextType,
        noteText: text || null,
        externalUid: nextExternalUid,
      };
      const nextList = this.annotations().map((item) =>
        item.id === updatedAnn.id ? updatedAnn : item,
      );
      this.annotations.set(nextList);
      this.annotationsChanged.emit(nextList);
      this.editingAnnotationId.set(null);
      this.unsavedPdfChanges.update((c) => c + 1);
      return;
    }

    this.annotationApi
      .updateAnnotation(ann.id, {
        annotationType: nextType,
        noteText: text || null,
        externalUid: nextExternalUid ?? null,
      })
      .subscribe({
        next: (updatedAnn) => {
          const nextList = this.annotations().map((item) =>
            item.id === updatedAnn.id ? updatedAnn : item,
          );
          this.annotations.set(nextList);
          this.annotationsChanged.emit(nextList);
          this.editingAnnotationId.set(null);
          this.unsavedPdfChanges.update((c) => c + 1);
        },
        error: (err) => {
          this.errorMessage.set(err?.error?.error ?? 'No se pudo actualizar la anotación.');
        },
      });
  }

  deleteAnnotation(ann: TextAnnotation): void {
    if (ann.id.startsWith('local-')) {
      const nextList = this.annotations().filter((item) => item.id !== ann.id);
      this.annotations.set(nextList);
      this.annotationsChanged.emit(nextList);
      if (ann.pageNumber !== null) {
        this.touchedPages.add(ann.pageNumber);
      }
      this.unsavedPdfChanges.update((c) => c + 1);
      if (this.selectedAnnotationId() === ann.id) {
        this.selectedAnnotationId.set(null);
      }
      return;
    }

    this.annotationApi.deleteAnnotation(ann.id).subscribe({
      next: () => {
        const nextList = this.annotations().filter((item) => item.id !== ann.id);
        this.annotations.set(nextList);
        this.annotationsChanged.emit(nextList);
        if (ann.pageNumber !== null) {
          this.touchedPages.add(ann.pageNumber);
        }
        this.unsavedPdfChanges.update((c) => c + 1);
        if (this.selectedAnnotationId() === ann.id) {
          this.selectedAnnotationId.set(null);
        }
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.error ?? 'No se pudo eliminar la anotación.');
      },
    });
  }

  clearPendingSelection(): void {
    this.pendingSelection.set(null);
    this.showNoteComposer.set(false);
    this.pendingNoteText.set('');
    window.getSelection()?.removeAllRanges();
  }

  formatAnnotationType(type: AnnotationType): string {
    if (type === 'highlight') return 'Resaltado';
    if (type === 'underline') return 'Subrayado';
    return 'Nota';
  }

  private createLocalOnlyAnnotation(
    type: AnnotationType,
    pageNumber: number,
    rectsJson: PdfAnnotationRect[],
    selectedText: string | null,
    noteText: string | null,
    externalUid: string | null = null,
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
    };
  }

  private async persistExternalAnnotation(
    ext: ExternalPdfAnnotation,
  ): Promise<TextAnnotation> {
    const hasNoteText = Boolean(ext.noteText && ext.noteText.trim().length > 0);
    const annotationType: AnnotationType =
      ext.annotationType === 'note' && !hasNoteText ? 'highlight' : ext.annotationType;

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
        selectedText: null,
        externalUid: ext.isFromNodaria ? null : ext.externalUid,
        noteText: hasNoteText ? ext.noteText : null,
      };
    }

    return firstValueFrom(
      this.annotationApi.createAnnotation(this.block.id, {
        annotationType,
        colorHex: ext.colorHex,
        pageNumber: ext.pageNumber,
        rectsJson: ext.rectsJson,
        selectedText: null,
        externalUid: ext.isFromNodaria ? null : ext.externalUid,
        noteText: hasNoteText ? ext.noteText : null,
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
    if (this.activeBlob) {
      return this.activeBlob;
    }
    const content = this.pdfContent();
    const resolved = await this.pdfStorage.resolveLocalPdf({
      fileKey: content.fileKey,
      pdfFingerprint: content.pdfFingerprint,
    });
    return resolved.status === 'ready' ? resolved.blob : null;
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

    setTimeout(() => {
      void this.renderVisiblePages();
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
    if (!this.pdfDoc || !this.canvasScrollRef) {
      return;
    }

    const token = ++this.renderVersion;
    this.cancelActiveRenders();

    const pageNumbers = this.getTargetPageNumbers();

    try {
      const pages = await Promise.all(
        pageNumbers.map((num) => this.pdfDoc!.getPage(num)),
      );
      if (token !== this.renderVersion) {
        return;
      }

      const externalByPage = await Promise.all(
        pages.map((page, idx) =>
          this.interop.extractPageExternalAnnotations(page, pageNumbers[idx]),
        ),
      );
      if (token !== this.renderVersion) {
        return;
      }

      const flatExternal = externalByPage.flat();
      this.rawExternalVisibleAnnotations.set(flatExternal);

      // Automatic import of external PDF annotations when enabled in user settings
      if (this.pdfSettings.settings().autoImportExternal && flatExternal.length > 0) {
        const pagesToAutoImport = pageNumbers.filter((p) => !this.autoImportedPages.has(p));
        if (pagesToAutoImport.length > 0) {
          for (const p of pagesToAutoImport) {
            this.autoImportedPages.add(p);
          }
          const candidates = this.interop.filterUnimportedExternal(
            flatExternal.filter((ext) => pagesToAutoImport.includes(ext.pageNumber)),
            this.annotations(),
          );
          if (candidates.length > 0) {
            void this.autoImportExternalList(candidates);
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
          Math.min(2.8, Math.floor(((containerWidth - gap) / totalBaseWidth) * 100) / 100),
        );
        this.scale.set(effectiveScale);
      }

      const viewports = pages.map((p) => p.getViewport({ scale: effectiveScale }));
      const slots: PageSlot[] = pageNumbers.map((pageNumber, idx) => ({
        pageNumber,
        width: Math.floor(viewports[idx].width),
        height: Math.floor(viewports[idx].height),
      }));

      this.visiblePageSlots.set(slots);

      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (token !== this.renderVersion) {
        return;
      }

      const dpr = window.devicePixelRatio || 1;

      for (let i = 0; i < pages.length; i += 1) {
        if (token !== this.renderVersion) {
          return;
        }

        const pageNumber = pageNumbers[i];
        const page = pages[i];
        const viewport = viewports[i];
        const stageEl = this.findStageElement(pageNumber);
        if (!stageEl) {
          continue;
        }

        const canvas = stageEl.querySelector<HTMLCanvasElement>('.pdf-canvas');
        const textLayerEl = stageEl.querySelector<HTMLDivElement>('.pdf-text-layer');
        if (!canvas || !textLayerEl) {
          continue;
        }

        const context = canvas.getContext('2d');
        if (!context) {
          continue;
        }

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        context.setTransform(dpr, 0, 0, dpr, 0, 0);

        const renderTask = page.render({
          canvasContext: context,
          viewport,
        });
        this.activeRenderTasks.push(renderTask);
        await renderTask.promise;

        if (token !== this.renderVersion) {
          return;
        }

        textLayerEl.innerHTML = '';
        textLayerEl.style.setProperty('--scale-factor', String(viewport.scale));

        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: page.streamTextContent(),
          container: textLayerEl,
          viewport,
        });
        await textLayer.render();
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name !== 'RenderingCancelledException' && token === this.renderVersion) {
        this.errorMessage.set('No se pudo mostrar esta página del documento PDF.');
      }
    }
  }

  private async autoImportExternalList(
    candidates: ExternalPdfAnnotation[],
  ): Promise<void> {
    let nextList = [...this.annotations()];
    let count = 0;
    for (const ext of candidates) {
      try {
        const created = await this.persistExternalAnnotation(ext);
        nextList = this.mergeAnnotationIntoList(nextList, created);
        count += 1;
      } catch {
        // Non-blocking auto-import
      }
    }
    if (count > 0) {
      this.annotations.set(nextList);
      this.annotationsChanged.emit(nextList);
    }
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
    if (
      content.totalPages === totalPages &&
      content.lastPage === lastPage &&
      content.pdfFingerprint === nextFingerprint &&
      content.fileName === nextFileName &&
      content.fileKey === nextFileKey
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
    };

    this.lessonApi
      .updateBlock(this.block.id, { contentJson: updatedContent })
      .subscribe({
        next: (updatedBlock) => {
          this.blockUpdated.emit(updatedBlock);
        },
        error: () => {
          // Non-blocking persistence error for lastPage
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
    if (width <= 0.002 || height <= 0.002) {
      return null;
    }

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
