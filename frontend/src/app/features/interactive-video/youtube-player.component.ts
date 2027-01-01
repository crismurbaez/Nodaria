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
import { DomSanitizer, SafeHtml, SafeResourceUrl } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import {
  NoteFormatConfig,
  TextAnnotation,
} from '../../core/models/annotation.model';
import {
  DriveVideoPlayMode,
  LessonBlock,
  VideoChapterItem,
  VideoInteractiveContent,
  VideoSourceType,
} from '../../core/models/block.model';
import {
  CheckpointQuestionType,
  VideoCheckpoint,
  YoutubeTranscriptSegment,
} from '../../core/models/checkpoint.model';
import { ConceptNode } from '../../core/models/graph.model';
import { AnnotationApiService } from '../../core/services/annotation-api.service';
import { GraphApiService } from '../../core/services/graph-api.service';
import { LessonApiService } from '../../core/services/lesson-api.service';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import { NodariaToastService } from '../../core/services/nodaria-toast.service';
import {
  SelectionRibbonItem,
  SelectionToolbarState,
} from '../../core/services/selection-toolbar.service';
import { NodariaFileSystemFileHandle } from '../../core/services/pdf-storage.service';
import {
  classifyAnnotationEndpointKind,
  CrossLinkTarget,
  formatEndpointKindLabel,
  ResolvedRelationTarget,
  StudyLinkService,
  StudyRelation,
} from '../../core/services/study-link.service';
import { VideoStorageService } from '../../core/services/video-storage.service';
import { GoogleDriveSyncService } from '../../core/storage/google-drive-sync.service';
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
import { CheckpointModalComponent } from './checkpoint-modal.component';
import {
  extractGoogleDriveFileId,
  extractYoutubeVideoId,
  formatTimestamp,
  loadYouTubeIframeApi,
  YTPlayerInstance,
} from './youtube.util';

export interface NodeFromVideoRequest {
  sourceBlockId: string;
  sourceAnnotationId: string | null;
  sourceTimestampSec: number;
  sourceEndSec?: number | null;
  suggestedLabel: string;
  suggestedSummary: string;
}

type VideoUndoAction =
  | { kind: 'create_checkpoint'; checkpoint: VideoCheckpoint; label: string }
  | { kind: 'update_checkpoint'; before: VideoCheckpoint; label: string }
  | { kind: 'delete_checkpoint'; checkpoint: VideoCheckpoint; label: string }
  | { kind: 'create_annotation'; annotation: TextAnnotation; label: string }
  | { kind: 'update_annotation'; before: TextAnnotation; label: string }
  | { kind: 'batch_update_annotations'; beforeList: TextAnnotation[]; label: string }
  | { kind: 'delete_annotations'; deleted: TextAnnotation[]; label: string }
  | { kind: 'update_chapters'; prevChapters: VideoChapterItem[]; prevCustomized: boolean; label: string };

type VideoTrayGroupBy = 'custom' | 'type' | 'color';
type VideoTrayViewMode = 'summary' | 'cards';

interface VideoContextMenuState {
  x: number;
  y: number;
  annotations: TextAnnotation[];
  node?: ConceptNode | null;
  bulkSelection?: boolean;
}

function parseTimeStringToSeconds(raw: string | number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.floor(raw));
  }
  const str = String(raw ?? '').trim();
  if (!str) return 0;
  if (/^\d+$/.test(str)) {
    return Math.max(0, Number(str));
  }
  const parts = str.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return 0;
  }
  if (parts.length === 2) {
    return Math.floor(parts[0] * 60 + parts[1]);
  }
  if (parts.length === 3) {
    return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  return 0;
}

@Component({
  selector: 'app-youtube-player',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    CheckpointModalComponent,
    KeepInViewportDirective,
    RichNoteEditorComponent,
    UndoSplitButtonComponent,
    SelectionRibbonComponent,
  ],
  template: `
    <section #videoRoot class="yt-block card">
      <header class="yt-header">
        <div class="yt-title-wrap">
          <span class="badge badge-primary">{{ sourceBadgeLabel() }}</span>
          <h3>{{ videoContent().title || defaultVideoTitle() }}</h3>
          @if (!isDriveSimpleEmbed()) {
            <span class="badge yt-time-badge" title="Minuto y segundo actual del video">
              ⏱ {{ formatTime(currentTimeSec()) }}
            </span>
          } @else {
            <span
              class="badge"
              title="En vista simple las pausas automáticas no están activas; cambia a Modo interactivo para usarlas"
            >
              Vista simple (sin pausas)
            </span>
          }
          @if (transcriptSegments().length > 0) {
            <span
              class="badge badge-emerald"
              title="Nodaria detectó subtítulos para sugerir texto al crear conceptos o notas"
            >
              💬 Subtítulos listos
            </span>
          }
        </div>
        <div class="yt-header-actions no-print">
          @if (videoSourceType() === 'google_drive') {
            <div class="control-group" role="group" aria-label="Modo de reproducción">
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="!isDriveSimpleEmbed()"
                (click)="switchDrivePlayMode('interactive_html5')"
                title="Reproduce con pausas interactivas, notas y textos libres sobre el video (para archivos MP4 o WebM)"
              >
                Interactivo (pausas)
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="isDriveSimpleEmbed()"
                (click)="switchDrivePlayMode('simple_embed')"
                title="Reproduce en visor simple compatible con cualquier formato (sin pausas automáticas)"
              >
                Vista simple
              </button>
            </div>
          }
          @if (videoSourceType() === 'local_file') {
            <button
              type="button"
              class="btn btn-sm"
              (click)="relinkLocalVideo()"
              title="Elegir nuevamente el archivo de video en tu equipo sin perder tus pausas ni notas"
            >
              Revincular video
            </button>
          }
          <app-undo-split-button
            [items]="undoDisplayItems()"
            [busy]="undoBusy()"
            tooltip="Deshacer último cambio en este video (Ctrl+Z)"
            (undoOne)="undoLastVideoAction()"
            (undoItem)="undoVideoActionAt($event)"
            (undoAll)="undoAllVideoActions()"
          />
          @if (videoSourceType() !== 'local_file' && watchUrl()) {
            <a
              class="yt-external-link"
              [href]="watchUrl()"
              target="_blank"
              rel="noopener noreferrer"
            >
              {{ videoSourceType() === 'google_drive' ? 'Abrir en Google Drive ↗' : 'Abrir en YouTube ↗' }}
            </a>
          }
        </div>
      </header>

      <!-- Action bar right above the video (Create Node, Note, Free Text, Cross-Link to PDF) -->
      <div class="yt-study-bar no-print">
        <button
          type="button"
          class="btn btn-sm btn-emerald"
          (click)="createNodeAtCurrentTime()"
          title="Crear un concepto en el mapa vinculado al minuto y segundo exacto actual (con sugerencia de subtítulos si están disponibles)"
        >
          + Nodo en {{ formatTime(currentTimeSec()) }}
        </button>
        <button
          type="button"
          class="btn btn-sm"
          [class.btn-primary]="composerKind() === 'note'"
          (click)="openOverlayComposer('note')"
          title="Agregar una nota sobre el video desde el segundo actual eligiendo hasta cuándo se muestra"
        >
          + Nota aquí
        </button>
        <button
          type="button"
          class="btn btn-sm"
          [class.btn-primary]="composerKind() === 'free_text'"
          (click)="openOverlayComposer('free_text')"
          title="Escribir texto libre sobre el video desde el segundo actual eligiendo hasta cuándo se muestra"
        >
          + Texto libre aquí
        </button>
        <button
          type="button"
          class="btn btn-sm"
          [class.btn-primary]="showCreator()"
          (click)="toggleCreator()"
          title="Agregar una pregunta interactiva que pausará el video en el segundo actual"
        >
          + Pausa interactiva
        </button>
        <button
          type="button"
          class="btn btn-sm"
          (click)="relateCurrentTimeToPdf()"
          title="Relacionar el segundo actual del video con un texto, página o anotación de un PDF"
        >
          🔗 Relacionar con PDF
        </button>
        <button
          type="button"
          class="btn btn-sm"
          [class.btn-primary]="showChaptersIndex()"
          (click)="toggleChaptersIndex()"
          title="Mostrar u ocultar el índice de capítulos o cortes del video"
        >
          📑 Índice ({{ sortedChapters().length }})
        </button>
        <button
          type="button"
          class="btn btn-sm"
          [class.btn-primary]="showAllOverlaysAlways()"
          (click)="showAllOverlaysAlways.set(!showAllOverlaysAlways())"
          title="Ver siempre todas las notas y textos libres sobre el video o solo los del segundo actual"
        >
          {{ showAllOverlaysAlways() ? '👁 Mostrando todas sobre el video' : '👁 Solo en su tiempo' }}
        </button>
      </div>

      <!-- Dedicated Fixed Contextual Bar for the Video section (zero layout shift!) -->
      <app-selection-ribbon
        [state]="videoContextRibbon()"
        emptyText="Selecciona una nota o texto libre del video para ver aquí sus herramientas"
      />

      <!-- Print fallback reference card -->
      <div class="print-video-card">
        <strong>Video: {{ videoContent().title || defaultVideoTitle() }}</strong>
        @if (watchUrl()) {
          <p>Enlace: {{ watchUrl() }}</p>
        } @else if (videoContent().localFileName) {
          <p>Archivo local: {{ videoContent().localFileName }}</p>
        }
      </div>

      <!-- Video Stage + Interactive Draggable/Resizable Overlays -->
      <div class="yt-stage no-print">
        @if (loadingVideoMedia()) {
          <div class="yt-error-card">
            <h4>Preparando video…</h4>
            <p>Cargando el video para reproducirlo en modo interactivo con tus pausas y notas.</p>
          </div>
        } @else if (localVideoNeedsPermission()) {
          <div class="yt-error-card">
            <h4>Confirmar acceso al video local</h4>
            <p>
              El archivo <strong>{{ videoContent().localFileName || 'de video' }}</strong>
              permanece en tu equipo sin duplicar espacio. Confirma con un clic para abrirlo.
            </p>
            <div class="yt-card-btn-row">
              <button type="button" class="btn btn-primary" (click)="authorizePendingLocalVideo()">
                Autorizar y abrir video
              </button>
              <button type="button" class="btn" (click)="relinkLocalVideo()">
                Elegir otro archivo…
              </button>
            </div>
          </div>
        } @else if (localVideoMissing()) {
          <div class="yt-error-card">
            <h4>Video local no encontrado en este dispositivo</h4>
            <p>
              Selecciona nuevamente el archivo
              <strong>{{ videoContent().localFileName || 'de video' }}</strong> en tu equipo para
              continuar estudiando con todas tus pausas, notas y nodos intactos.
            </p>
            <button type="button" class="btn btn-primary" (click)="relinkLocalVideo()">
              Elegir archivo de video…
            </button>
          </div>
        } @else if (driveNeedsAuth()) {
          <div class="yt-error-card">
            <h4>Conecta Google Drive para usar pausas interactivas</h4>
            <p>
              Para reproducir este video con pausas automáticas, notas y saltos exactos por
              minuto y segundo, inicia sesión en Google Drive. También puedes verlo en vista
              simple sin pausas.
            </p>
            <div class="yt-card-btn-row">
              <button type="button" class="btn btn-primary" (click)="connectDriveAndLoadVideo()">
                Conectar Google Drive
              </button>
              <button
                type="button"
                class="btn"
                (click)="switchDrivePlayMode('simple_embed')"
              >
                Usar vista simple (sin pausas)
              </button>
            </div>
          </div>
        } @else if (playerError()) {
          <div class="yt-error-card">
            <h4>No se pudo reproducir el video integrado</h4>
            <p>{{ playerError() }}</p>
            <div class="yt-card-btn-row">
              @if (videoSourceType() === 'google_drive' && !isDriveSimpleEmbed()) {
                <button
                  type="button"
                  class="btn btn-emerald"
                  (click)="switchDrivePlayMode('simple_embed')"
                >
                  Probar en vista simple
                </button>
              }
              @if (videoSourceType() === 'local_file') {
                <button type="button" class="btn btn-primary" (click)="relinkLocalVideo()">
                  Elegir archivo de video…
                </button>
              } @else if (watchUrl()) {
                <a
                  class="btn btn-primary"
                  [href]="watchUrl()"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {{
                    videoSourceType() === 'google_drive'
                      ? 'Abrir en Google Drive ↗'
                      : 'Ver directamente en YouTube ↗'
                  }}
                </a>
              }
            </div>
          </div>
        } @else {
          <div #videoStage class="yt-aspect">
            @if (isHtml5VideoMode()) {
              <video
                #html5Video
                class="yt-html5-video"
                controls
                playsinline
                [src]="html5VideoUrl()"
                (loadedmetadata)="onHtml5VideoReady()"
                (play)="onHtml5VideoPlay()"
                (pause)="onHtml5VideoPause()"
                (ended)="onHtml5VideoPause()"
                (seeked)="onHtml5VideoSeeked()"
                (timeupdate)="onHtml5VideoTimeUpdate()"
                (error)="onHtml5VideoError()"
              ></video>
            } @else if (isDriveSimpleEmbed() && driveEmbedSafeUrl()) {
              <iframe
                class="yt-drive-iframe"
                [src]="driveEmbedSafeUrl()!"
                allow="autoplay; fullscreen"
                allowfullscreen
                title="Reproductor de video en vista simple"
              ></iframe>
            } @else {
              <div #ytContainer class="yt-iframe-host"></div>
            }

            <!-- Interactive Overlays Layer (Draggable & Resizable Notes & Free Texts!) -->
            <div class="yt-overlay-layer">
              @for (ann of visibleOverlayAnnotations(); track ann.id) {
                @let pos = getOverlayPos(ann);
                @let isFreeText = ann.noteFormatJson?.kind === 'free_text';

                @if (isFreeText) {
                  <div
                    class="yt-free-text-box"
                    [class.is-selected]="selectedAnnotationId() === ann.id || selectedTrayIds().has(ann.id)"
                    [class.is-related]="isAnnotationRelated(ann.id)"
                    [class.is-editing]="editingAnnotationId() === ann.id"
                    [class.has-bg]="!!ann.noteFormatJson?.bgColorHex"
                    [style.left.%]="pos.x * 100"
                    [style.top.%]="pos.y * 100"
                    [style.width.%]="ann.noteFormatJson?.boxWidth ? ann.noteFormatJson!.boxWidth! * 100 : null"
                    [style.height.%]="ann.noteFormatJson?.boxHeight ? ann.noteFormatJson!.boxHeight! * 100 : null"
                    [style.fontSize.px]="ann.noteFormatJson?.fontSizePx || null"
                    [style.--ft-bg]="ann.noteFormatJson?.bgColorHex || null"
                    (mousedown)="editingAnnotationId() !== ann.id ? startDraggingOverlay($event, ann) : $event.stopPropagation()"
                    (click)="onOverlayClick($event, ann)"
                    (dblclick)="onOverlayDblClick($event, ann)"
                    (contextmenu)="onAnnotationContextMenu($event, ann)"
                  >
                    @if (editingAnnotationId() === ann.id) {
                      <div
                        class="yt-inline-editor-card"
                        [appKeepInViewport]="ann.id"
                        [escapeOverflow]="true"
                        (mousedown)="$event.stopPropagation()"
                        (click)="$event.stopPropagation()"
                      >
                        <div class="yt-editor-time-row">
                          <label>
                            Inicio:
                            <input
                              type="text"
                              class="input yt-mmss-input"
                              [ngModel]="editingStartText()"
                              (ngModelChange)="editingStartText.set($event)"
                              placeholder="00:00"
                            />
                          </label>
                          <label>
                            Hasta:
                            <input
                              type="text"
                              class="input yt-mmss-input"
                              [ngModel]="editingEndText()"
                              (ngModelChange)="editingEndText.set($event)"
                              placeholder="00:10"
                            />
                          </label>
                          <button type="button" class="btn btn-sm" (click)="setEditingEndFromCurrent()">
                            Hasta ahora
                          </button>
                        </div>

                        <div class="yt-color-row">
                          <span class="yt-mini-label">Fondo:</span>
                          <button
                            type="button"
                            class="color-dot is-transparent-dot"
                            [class.active]="!editingFreeTextBg()"
                            (click)="editingFreeTextBg.set(null)"
                            title="Sin fondo"
                          >
                            ∅
                          </button>
                          @for (color of palette; track color) {
                            <button
                              type="button"
                              class="color-dot"
                              [style.backgroundColor]="color"
                              [class.active]="(editingFreeTextBg() || '').toUpperCase() === color"
                              (click)="editingFreeTextBg.set(color)"
                            ></button>
                          }
                          <button
                            type="button"
                            class="color-dot"
                            style="background-color: #FFFCF5"
                            [class.active]="(editingFreeTextBg() || '').toUpperCase() === '#FFFCF5'"
                            (click)="editingFreeTextBg.set('#FFFCF5')"
                          ></button>
                        </div>

                        <app-rich-note-editor
                          [value]="editingNoteText()"
                          [fontSize]="editingFontSize()"
                          placeholder="Escribe tu texto libre…"
                          (valueChange)="editingNoteText.set($event)"
                          (fontSizeChange)="editingFontSize.set($event)"
                          (commit)="saveEditedAnnotation(ann)"
                          (cancel)="cancelEditAnnotation()"
                        />
                        <div class="yt-editor-actions">
                          <button type="button" class="btn btn-sm btn-primary" (click)="saveEditedAnnotation(ann)">
                            Guardar
                          </button>
                          <button type="button" class="btn btn-sm" (click)="cancelEditAnnotation()">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    } @else {
                      <div class="yt-ft-controls" (mousedown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
                        <span
                          class="yt-ft-grip"
                          title="Arrastra para mover este texto libre sobre el video"
                          (mousedown)="startDraggingOverlay($event, ann)"
                        >
                          ⋮⋮ {{ formatAnnRange(ann) }}
                        </span>
                        <button type="button" class="yt-size-btn" (click)="adjustFontSize(ann, -2)">A−</button>
                        <button type="button" class="yt-size-btn" (click)="adjustFontSize(ann, 2)">A+</button>
                      </div>
                      <div class="yt-ft-body" [innerHTML]="formatNoteHtml(ann.noteText)"></div>
                      <div
                        class="yt-resize-handle"
                        title="Arrastra para cambiar el tamaño"
                        (mousedown)="startResizingOverlay($event, ann)"
                        (click)="$event.stopPropagation()"
                      ></div>
                    }
                  </div>
                } @else {
                  <div
                    class="yt-floating-note"
                    [class.is-expanded]="expandedNoteId() === ann.id || editingAnnotationId() === ann.id"
                    [class.is-selected]="selectedAnnotationId() === ann.id || selectedTrayIds().has(ann.id)"
                    [class.is-related]="isAnnotationRelated(ann.id)"
                    [class.has-custom-size]="!!(ann.noteFormatJson?.boxWidth || ann.noteFormatJson?.boxHeight)"
                    [style.left.%]="pos.x * 100"
                    [style.top.%]="pos.y * 100"
                    [style.width.%]="ann.noteFormatJson?.boxWidth ? ann.noteFormatJson!.boxWidth! * 100 : null"
                    [style.height.%]="ann.noteFormatJson?.boxHeight ? ann.noteFormatJson!.boxHeight! * 100 : null"
                    [style.--note-bg]="ann.colorHex"
                    (mousedown)="$event.stopPropagation()"
                    (click)="onOverlayClick($event, ann)"
                    (dblclick)="onOverlayDblClick($event, ann)"
                    (contextmenu)="onAnnotationContextMenu($event, ann)"
                  >
                    <div
                      class="yt-note-bar"
                      (mousedown)="startDraggingOverlay($event, ann)"
                      title="Arrastra para mover esta nota sobre el video"
                    >
                      <span>⋮⋮ Nota · {{ formatAnnRange(ann) }}</span>
                      @if (hasLinkedNode(ann.id)) {
                        <span class="yt-node-dot" title="Vinculada a un concepto en el mapa">●</span>
                      }
                      <button
                        type="button"
                        class="yt-note-toggle"
                        (mousedown)="$event.stopPropagation()"
                        (click)="toggleNoteExpanded(ann, $event)"
                      >
                        {{ expandedNoteId() === ann.id || editingAnnotationId() === ann.id ? '−' : '+' }}
                      </button>
                    </div>

                    @if (editingAnnotationId() === ann.id) {
                      <div
                        class="yt-note-editor"
                        [appKeepInViewport]="ann.id"
                        [escapeOverflow]="true"
                        (click)="$event.stopPropagation()"
                        (mousedown)="$event.stopPropagation()"
                      >
                        <div class="yt-editor-time-row">
                          <label>
                            Inicio:
                            <input
                              type="text"
                              class="input yt-mmss-input"
                              [ngModel]="editingStartText()"
                              (ngModelChange)="editingStartText.set($event)"
                            />
                          </label>
                          <label>
                            Hasta:
                            <input
                              type="text"
                              class="input yt-mmss-input"
                              [ngModel]="editingEndText()"
                              (ngModelChange)="editingEndText.set($event)"
                            />
                          </label>
                          <button type="button" class="btn btn-sm" (click)="setEditingEndFromCurrent()">
                            Hasta ahora
                          </button>
                        </div>
                        <div class="yt-color-row">
                          @for (color of notePalette; track color) {
                            <button
                              type="button"
                              class="color-dot"
                              [style.backgroundColor]="color"
                              [class.active]="editingColorHex() === color"
                              (click)="editingColorHex.set(color)"
                            ></button>
                          }
                        </div>
                        <app-rich-note-editor
                          [value]="editingNoteText()"
                          [fontSize]="editingFontSize()"
                          placeholder="Escribe tu nota…"
                          (valueChange)="editingNoteText.set($event)"
                          (fontSizeChange)="editingFontSize.set($event)"
                          (commit)="saveEditedAnnotation(ann)"
                          (cancel)="cancelEditAnnotation()"
                        />
                        <div class="yt-editor-actions">
                          <button type="button" class="btn btn-sm btn-primary" (click)="saveEditedAnnotation(ann)">
                            Guardar
                          </button>
                          <button type="button" class="btn btn-sm" (click)="cancelEditAnnotation()">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    } @else if (expandedNoteId() === ann.id) {
                      <div class="yt-note-body" [innerHTML]="formatNoteHtml(ann.noteText)"></div>
                    } @else {
                      <div class="yt-note-preview">{{ plainPreview(ann.noteText, 48) }}</div>
                    }

                    @if (editingAnnotationId() !== ann.id) {
                      <div
                        class="yt-resize-handle"
                        title="Arrastra para cambiar el tamaño de esta nota"
                        (mousedown)="startResizingOverlay($event, ann)"
                        (click)="$event.stopPropagation()"
                      ></div>
                    }
                  </div>
                }
              }
            </div>
          </div>
        }

        <!-- New Video Note / Free Text Composer -->
        @if (composerKind(); as cKind) {
          <div class="yt-composer card">
            <div class="yt-composer-header">
              <strong>
                {{ cKind === 'free_text' ? 'Nuevo texto libre sobre el video' : 'Nueva nota sobre el video' }}
              </strong>
              <button type="button" class="btn btn-sm" (click)="composerKind.set(null)">✕</button>
            </div>

            <div class="yt-editor-time-row">
              <label>
                Desde (min:seg):
                <input
                  type="text"
                  class="input yt-mmss-input"
                  [ngModel]="composerStartText()"
                  (ngModelChange)="composerStartText.set($event)"
                />
              </label>
              <label>
                Hasta (min:seg):
                <input
                  type="text"
                  class="input yt-mmss-input"
                  [ngModel]="composerEndText()"
                  (ngModelChange)="composerEndText.set($event)"
                />
              </label>
              <div class="control-group" role="group" aria-label="Duración sugerida">
                <button type="button" class="btn btn-sm" (click)="applySuggestedDuration(5)">+5 s</button>
                <button type="button" class="btn btn-sm" (click)="applySuggestedDuration(10)">+10 s</button>
                <button type="button" class="btn btn-sm" (click)="applySuggestedDuration(30)">+30 s</button>
                <button type="button" class="btn btn-sm" (click)="applySuggestedDuration(60)">+1 min</button>
              </div>
              @if (subtitleSuggestionAtComposer()) {
                <button
                  type="button"
                  class="btn btn-sm btn-emerald"
                  (click)="applySubtitleSuggestionToComposer()"
                  title="Completar con el texto del subtítulo en este momento"
                >
                  💬 Usar subtítulo
                </button>
              }
            </div>

            <div class="yt-color-row">
              @if (cKind === 'free_text') {
                <span class="yt-mini-label">Fondo:</span>
                <button
                  type="button"
                  class="color-dot is-transparent-dot"
                  [class.active]="!composerFreeTextBg()"
                  (click)="composerFreeTextBg.set(null)"
                  title="Sin fondo"
                >
                  ∅
                </button>
                @for (color of palette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="composerFreeTextBg() === color"
                    (click)="composerFreeTextBg.set(color)"
                  ></button>
                }
                <button
                  type="button"
                  class="color-dot"
                  style="background-color: #FFFCF5"
                  [class.active]="composerFreeTextBg() === '#FFFCF5'"
                  (click)="composerFreeTextBg.set('#FFFCF5')"
                ></button>
              } @else {
                <span class="yt-mini-label">Color:</span>
                @for (color of notePalette; track color) {
                  <button
                    type="button"
                    class="color-dot"
                    [style.backgroundColor]="color"
                    [class.active]="composerColorHex() === color"
                    (click)="composerColorHex.set(color)"
                  ></button>
                }
              }

              @if (customGroups().length > 0) {
                <select
                  class="select yt-group-select"
                  [ngModel]="composerGroupTitle()"
                  (ngModelChange)="composerGroupTitle.set($event)"
                >
                  <option value="">Sin subgrupo</option>
                  @for (g of customGroups(); track g) {
                    <option [value]="g">{{ g }}</option>
                  }
                </select>
              }
            </div>

            <app-rich-note-editor
              [value]="composerText()"
              [fontSize]="composerFontSize()"
              [placeholder]="
                cKind === 'free_text'
                  ? 'Escribe el texto libre para este tramo del video…'
                  : 'Escribe tu nota con formato para este tramo del video…'
              "
              (valueChange)="composerText.set($event)"
              (fontSizeChange)="composerFontSize.set($event)"
              (commit)="saveComposerAnnotation(false)"
              (cancel)="composerKind.set(null)"
            />

            <div class="yt-editor-actions">
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                [disabled]="savingAnnotation() || !hasPlainContent(composerText())"
                (click)="saveComposerAnnotation(true)"
              >
                Guardar y + Nodo
              </button>
              <button
                type="button"
                class="btn btn-sm btn-primary"
                [disabled]="savingAnnotation() || !hasPlainContent(composerText())"
                (click)="saveComposerAnnotation(false)"
              >
                {{ cKind === 'free_text' ? 'Guardar texto libre' : 'Guardar nota' }}
              </button>
              <button type="button" class="btn btn-sm" (click)="composerKind.set(null)">
                Cancelar
              </button>
            </div>
          </div>
        }

        <!-- New / Edit Interactive Checkpoint Composer (same style & location as Note / Free Text) -->
        @if (showCreator()) {
          <form
            class="yt-composer card"
            #checkpointComposerForm
            (ngSubmit)="saveCheckpointForm()"
          >
            <div class="yt-composer-header">
              <strong>
                {{ editingCheckpointId() ? 'Editar pausa interactiva' : 'Nueva pausa interactiva' }}
              </strong>
              <button type="button" class="btn btn-sm" (click)="cancelCheckpointForm()">✕</button>
            </div>

            @if (creatorError()) {
              <div class="cp-error">{{ creatorError() }}</div>
            }

            <div class="cp-time-row">
              <label>
                Minuto y segundo (mm:ss):
                <input
                  type="text"
                  class="input time-input"
                  name="timestampText"
                  [ngModel]="newTimestampText()"
                  (ngModelChange)="newTimestampText.set($event)"
                  placeholder="01:30"
                  required
                />
              </label>

              <button
                type="button"
                class="btn btn-sm btn-emerald"
                (click)="captureCurrentSecond()"
                [disabled]="!playerReady()"
              >
                Capturar tiempo actual ({{ formatTime(currentTimeSec()) }})
              </button>

              <select
                class="select type-select"
                name="questionType"
                [ngModel]="newQuestionType()"
                (ngModelChange)="newQuestionType.set($event)"
              >
                <option value="multiple_choice">Opción múltiple</option>
                <option value="text_input">Respuesta corta</option>
              </select>
            </div>

            <textarea
              class="textarea"
              name="prompt"
              rows="2"
              placeholder="Escribe la pregunta que pausará el video…"
              [ngModel]="newPrompt()"
              (ngModelChange)="newPrompt.set($event)"
              required
            ></textarea>

            @if (newQuestionType() === 'multiple_choice') {
              <div class="mc-options-editor">
                @for (opt of newOptions(); track $index) {
                  <div class="mc-option-row">
                    <input
                      type="radio"
                      name="correctOpt"
                      [checked]="newCorrectIndex() === $index"
                      (change)="newCorrectIndex.set($index)"
                      title="Marcar como respuesta correcta"
                    />
                    <input
                      type="text"
                      class="input"
                      [name]="'opt-' + $index"
                      [placeholder]="'Opción ' + ($index + 1)"
                      [ngModel]="opt"
                      (ngModelChange)="updateOptionText($index, $event)"
                      required
                    />
                    @if (newOptions().length > 2) {
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="removeOption($index)"
                        aria-label="Quitar opción"
                      >
                        ×
                      </button>
                    }
                  </div>
                }
                <button type="button" class="btn btn-sm" (click)="addOption()">
                  + Agregar opción
                </button>
              </div>
            } @else {
              <textarea
                class="textarea"
                name="referenceAnswer"
                rows="2"
                placeholder="Respuesta de referencia (opcional)"
                [ngModel]="newReferenceAnswer()"
                (ngModelChange)="newReferenceAnswer.set($event)"
              ></textarea>
            }

            <input
              type="text"
              class="input"
              name="explanation"
              placeholder="Explicación breve tras responder (opcional)"
              [ngModel]="newExplanation()"
              (ngModelChange)="newExplanation.set($event)"
            />

            <div class="yt-editor-actions">
              <button
                type="submit"
                class="btn btn-sm btn-primary"
                [disabled]="savingCheckpoint()"
              >
                {{
                  savingCheckpoint()
                    ? 'Guardando…'
                    : editingCheckpointId()
                      ? 'Guardar cambios'
                      : 'Guardar pausa'
                }}
              </button>
              <button type="button" class="btn btn-sm" (click)="cancelCheckpointForm()">
                Cancelar
              </button>
            </div>
          </form>
        }
      </div>

      <!-- Interactive Video Chapters / Index Panel (Imported from YouTube + Add / Edit / Delete!) -->
      @if (showChaptersIndex()) {
        <section class="yt-chapters-section no-print">
          <div class="yt-chapters-header">
            <div class="yt-chapters-title-row">
              <h4>📑 Índice del video ({{ sortedChapters().length }})</h4>
              @if (youtubeDetectedChapters().length > 0) {
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="importChaptersFromYoutube()"
                  title="Traer los capítulos o cortes originales de YouTube"
                >
                  ↺ Traer cortes de YouTube
                </button>
              }
            </div>
            <div class="yt-chapters-actions">
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                (click)="openNewChapterForm()"
              >
                + Agregar corte
              </button>
              <button
                type="button"
                class="btn btn-sm"
                (click)="toggleChaptersIndex()"
              >
                Ocultar índice
              </button>
            </div>
          </div>

          @if (showChapterForm()) {
            <form class="yt-chapter-form" (ngSubmit)="saveChapterForm()">
              <input
                type="text"
                class="input yt-mmss-input"
                name="chapterTime"
                [ngModel]="chapterTimeInput()"
                (ngModelChange)="chapterTimeInput.set($event)"
                placeholder="00:00"
                required
              />
              <button
                type="button"
                class="btn btn-sm"
                (click)="chapterTimeInput.set(formatTime(currentTimeSec()))"
                title="Usar el minuto y segundo actual del video"
              >
                ⏱ {{ formatTime(currentTimeSec()) }}
              </button>
              <input
                type="text"
                class="input yt-chapter-title-input"
                name="chapterTitle"
                [ngModel]="chapterTitleInput()"
                (ngModelChange)="chapterTitleInput.set($event)"
                placeholder="Título del capítulo o corte…"
                required
              />
              <button
                type="submit"
                class="btn btn-sm btn-primary"
                [disabled]="!chapterTitleInput().trim()"
              >
                {{ editingChapterId() ? 'Guardar' : 'Agregar' }}
              </button>
              <button type="button" class="btn btn-sm" (click)="cancelChapterForm()">
                Cancelar
              </button>
            </form>
          }

          @if (sortedChapters().length === 0) {
            <p class="cp-empty">
              Este video no tiene capítulos aún. Pulsa <strong>+ Agregar corte</strong> para armar
              tu propio índice de repaso.
            </p>
          } @else {
            <ul class="yt-chapters-list">
              @for (ch of sortedChapters(); track ch.id) {
                <li
                  class="yt-chapter-item"
                  [class.is-active]="activeChapterId() === ch.id"
                  (click)="seekToSecond(ch.startSec)"
                  title="Ir al minuto {{ formatTime(ch.startSec) }}"
                >
                  <span class="badge badge-primary yt-ch-time">{{ formatTime(ch.startSec) }}</span>
                  <span class="yt-ch-title">{{ ch.title }}</span>
                  <div class="yt-ch-item-actions" (click)="$event.stopPropagation()">
                    <button
                      type="button"
                      class="yt-ch-icon-btn"
                      title="Editar título o tiempo de este corte"
                      (click)="startEditChapter(ch)"
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      class="yt-ch-icon-btn is-danger"
                      title="Eliminar este corte del índice"
                      (click)="deleteChapter(ch)"
                    >
                      ×
                    </button>
                  </div>
                </li>
              }
            </ul>
          }
        </section>
      }

      <!-- Checkpoints (Interactive Questions) Section with Full Create & Edit Support -->
      <div class="cp-section no-print">
        <div class="cp-section-header">
          <h4>Pausas interactivas ({{ sortedCheckpoints().length }})</h4>
        </div>

        @if (creatorError() && !showCreator()) {
          <div class="cp-error">{{ creatorError() }}</div>
        }

        @if (sortedCheckpoints().length === 0) {
          <p class="cp-empty">
            Aún no hay pausas interactivas en este video. Agrega una para practicar mientras lo ves.
          </p>
        } @else {
          <ul class="cp-list">
            @for (cp of sortedCheckpoints(); track cp.id) {
              <li class="cp-item" [class.resolved]="isResolved(cp.id)">
                <div class="cp-info">
                  <button
                    type="button"
                    class="badge badge-primary cp-time-btn"
                    (click)="seekToSecond(cp.timestampSec)"
                    title="Saltar a este segundo del video"
                  >
                    {{ formatTime(cp.timestampSec) }}
                  </button>
                  <span class="cp-prompt">{{ cp.prompt }}</span>
                  @if (isResolved(cp.id)) {
                    <span class="badge badge-emerald">Respondida</span>
                  }
                </div>
                <div class="cp-item-actions">
                  <button
                    type="button"
                    class="btn btn-sm"
                    (click)="openReviewModal(cp)"
                  >
                    Repasar pregunta
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    (click)="startEditCheckpoint(cp)"
                    title="Modificar pregunta, opciones o minuto/segundo"
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    (click)="relateCheckpointToPdf(cp)"
                    title="Relacionar esta pregunta y segundo del video con un PDF"
                  >
                    🔗 PDF
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm btn-danger"
                    (click)="deleteCheckpoint(cp)"
                  >
                    Eliminar
                  </button>
                </div>
              </li>
            }
          </ul>
        }
      </div>

      <!-- Video Notes, Free Texts & Linked Concepts Tray Below Video (Same Power as PDF!) -->
      <section class="video-annotations-tray no-print">
        <div class="tray-header">
          <div class="tray-title-group">
            <h4>Notas, textos libres y conceptos del video</h4>
            <span class="badge">{{ filteredTrayAnnotations().length }} notas</span>
            <span class="badge badge-emerald">{{ videoNodes().length }} conceptos</span>
          </div>

          <div class="tray-header-controls">
            <div class="control-group" role="group" aria-label="Formato de vista">
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="trayViewMode() === 'summary'"
                (click)="trayViewMode.set('summary')"
              >
                Resumen
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="trayViewMode() === 'cards'"
                (click)="trayViewMode.set('cards')"
              >
                Tarjetas
              </button>
            </div>

            <div class="control-group" role="group" aria-label="Orden de anotaciones">
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="traySortMode() === 'time'"
                (click)="setTraySortMode('time')"
                title="Ordenar según el minuto y segundo en el video"
              >
                Orden del video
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
                title="Orden propio: arrastra cualquier nota o texto libre para moverlo; se conserva al alternar entre órdenes"
              >
                Mi orden
              </button>
            </div>

            <button
              type="button"
              class="btn btn-sm"
              [class.btn-primary]="!showTrayMetadata()"
              (click)="showTrayMetadata.set(!showTrayMetadata())"
            >
              {{ showTrayMetadata() ? 'Ocultar tipo y tiempo' : 'Mostrar tipo y tiempo' }}
            </button>

            @if (trayBodyHeightPx() !== null || hasResizedCards()) {
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                (click)="fitAllTraySizes()"
                title="Ajusta automáticamente el alto y tamaño para mostrar todo completo"
              >
                ⇕ Ver todo completo
              </button>
            }

            <app-undo-split-button
              [items]="undoDisplayItems()"
              [busy]="undoBusy()"
              tooltip="Deshacer último cambio en este video (Ctrl+Z)"
              (undoOne)="undoLastVideoAction()"
              (undoItem)="undoVideoActionAt($event)"
              (undoAll)="undoAllVideoActions()"
            />

            <button
              type="button"
              class="btn btn-sm"
              (click)="showTray.set(!showTray())"
            >
              {{ showTray() ? 'Ocultar lista' : 'Mostrar lista' }}
            </button>
          </div>
        </div>

        @if (showTray()) {
          <!-- Subgroups & Type filter bar -->
          <div class="subgroups-index-bar">
            <div class="group-by-row">
              <span class="subgroups-index-label">Agrupar por:</span>
              <div class="control-group">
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
                  [class.btn-primary]="trayGroupBy() === 'type'"
                  (click)="setTrayGroupBy('type')"
                >
                  Tipo
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="trayGroupBy() === 'color'"
                  (click)="setTrayGroupBy('color')"
                >
                  Color
                </button>
              </div>
            </div>

            <div class="subgroups-chips">
              @if (trayGroupBy() === 'custom') {
                <button
                  type="button"
                  class="subgroup-chip"
                  [class.is-active]="activeGroupFilter() === '__all__'"
                  (click)="activeGroupFilter.set('__all__')"
                >
                  Todas ({{ annotations().length }})
                </button>
                @for (g of customGroups(); track g) {
                  <button
                    type="button"
                    class="subgroup-chip"
                    [class.is-active]="activeGroupFilter() === g"
                    (click)="activeGroupFilter.set(g)"
                  >
                    📁 {{ g }}
                  </button>
                }
                <button
                  type="button"
                  class="btn btn-sm btn-emerald"
                  (click)="promptNewSubgroup()"
                >
                  + Nuevo subgrupo
                </button>
              } @else if (trayGroupBy() === 'type') {
                <button
                  type="button"
                  class="subgroup-chip"
                  [class.is-active]="activeGroupFilter() === '__all__'"
                  (click)="activeGroupFilter.set('__all__')"
                >
                  Todos ({{ annotations().length }})
                </button>
                <button
                  type="button"
                  class="subgroup-chip"
                  [class.is-active]="activeGroupFilter() === 'type:note'"
                  (click)="activeGroupFilter.set('type:note')"
                >
                  Notas
                </button>
                <button
                  type="button"
                  class="subgroup-chip"
                  [class.is-active]="activeGroupFilter() === 'type:free_text'"
                  (click)="activeGroupFilter.set('type:free_text')"
                >
                  Textos libres
                </button>
              } @else {
                <button
                  type="button"
                  class="subgroup-chip"
                  [class.is-active]="activeGroupFilter() === '__all__'"
                  (click)="activeGroupFilter.set('__all__')"
                >
                  Todos los colores ({{ annotations().length }})
                </button>
                @for (c of usedColors(); track c) {
                  <button
                    type="button"
                    class="subgroup-chip"
                    [class.is-active]="activeGroupFilter() === 'color:' + c"
                    (click)="activeGroupFilter.set('color:' + c)"
                  >
                    <span class="ann-dot" [style.backgroundColor]="c"></span>
                    {{ colorName(c) }}
                  </button>
                }
              }
            </div>
          </div>

          <!-- Dedicated Fixed Contextual Bar inside Video Annotations Tray (zero layout shift!) -->
          <div class="tray-fixed-ribbon-wrap no-print">
            <app-selection-ribbon
              [state]="videoTrayContextRibbon()"
              emptyText="Un clic selecciona una nota o texto libre · Shift / Ctrl o arrastra para seleccionar varias"
            />
          </div>

          <div
            #trayScrollBody
            class="tray-scroll-body"
            [class.has-custom-height]="trayBodyHeightPx() !== null"
            [class.is-marquee-selecting]="!!trayMarqueeRect()"
            [style.height.px]="trayBodyHeightPx()"
            (mousedown)="onTrayMarqueeMouseDown($event)"
            (click)="clearTraySelection()"
          >
            <!-- Direct Video <-> PDF / Node Relations Strip -->
            @if (directVideoRelations().length > 0) {
              <div class="video-nodes-strip">
                <span class="subgroups-index-label">Relaciones directas con este video:</span>
                <div class="video-nodes-chips">
                  @for (rel of directVideoRelations(); track rel.id) {
                    @let vidEp = rel.from.media === 'video' && rel.from.blockId === block.id ? rel.from : rel.to;
                    @let otherEp = vidEp === rel.from ? rel.to : rel.from;
                    <div class="video-node-pill">
                      <button
                        type="button"
                        class="badge badge-primary cross-jump-chip"
                        (click)="seekToSecond(vidEp.timestampSec ?? 0); $event.stopPropagation()"
                        title="Ir a este momento del video"
                      >
                        🎬 {{ formatTime(vidEp.timestampSec ?? 0) }}
                      </button>
                      <button
                        type="button"
                        class="badge badge-emerald cross-jump-chip"
                        (click)="navigateToDirectEndpoint(otherEp, rel.relationLabel, rel.id, $event)"
                        [title]="'Ir a ' + formatEndpointLabel(otherEp.kind) + ': ' + otherEp.label"
                      >
                        → {{ formatEndpointLabel(otherEp.kind) }}
                        @if (otherEp.media === 'pdf' && otherEp.pageNumber) {
                          p. {{ otherEp.pageNumber }}
                        } @else if (otherEp.media === 'video') {
                          {{ formatTime(otherEp.timestampSec ?? 0) }}
                        }
                        · {{ otherEp.label.slice(0, 28) }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        style="padding:0 0.3rem;min-height:auto;"
                        title="Quitar esta relación"
                        (click)="studyLink.removeRelation(rel.id); $event.stopPropagation()"
                      >
                        ×
                      </button>
                    </div>
                  }
                </div>
              </div>
            }

            <!-- Linked Concepts of this Video -->
            @if (videoNodes().length > 0) {
              <div class="video-nodes-strip">
                <span class="subgroups-index-label">Conceptos vinculados a este video:</span>
                <div class="video-nodes-chips">
                  @for (vNode of videoNodes(); track vNode.id) {
                    <div
                      class="video-node-pill"
                      [class.is-related]="studyLink.relatedNodeIds().has(vNode.id)"
                      (click)="onVideoNodeClick($event, vNode)"
                      (dblclick)="onVideoNodeDblClick($event, vNode)"
                      (contextmenu)="onVideoNodeContextMenu($event, vNode)"
                      title="Clic para destacar relacionados · Doble clic para ir al segundo en el video · Clic derecho para opciones"
                    >
                      <span class="badge badge-primary">
                        {{ formatTime(vNode.styleJson?.sourceTimestampSec ?? 0) }}
                      </span>
                      <span class="video-node-label">{{ vNode.label }}</span>
                      @for (pLink of getPdfCrossLinksForNode(vNode.id); track pLink.nodeId) {
                        <span class="linked-chip-wrap">
                          <button
                            type="button"
                            class="badge badge-emerald cross-jump-chip"
                            (click)="jumpToPdfCrossLink(pLink, $event)"
                            [title]="'Ir al PDF (pág. ' + pLink.pageNumber + ')'"
                          >
                            📄 p. {{ pLink.pageNumber }}
                          </button>
                          <button
                            type="button"
                            class="chip-remove-btn"
                            title="Quitar vínculo con este elemento del PDF"
                            (click)="removeLinkedCrossTarget(pLink, { nodeId: vNode.id }, $event)"
                          >
                            ×
                          </button>
                        </span>
                      }
                      <button
                        type="button"
                        class="chip-remove-btn"
                        title="Eliminar este concepto vinculado"
                        (click)="deleteLinkedVideoNode(vNode, $event)"
                      >
                        ×
                      </button>
                    </div>
                  }
                </div>
              </div>
            }

            @if (filteredTrayAnnotations().length === 0) {
              <p class="empty-hint">
                Todavía no hay notas ni textos libres en este video. Usa
                <strong>+ Nota aquí</strong> o <strong>+ Texto libre aquí</strong> arriba del video.
              </p>
            } @else if (trayViewMode() === 'summary') {
              <div
                class="video-summary-sheet"
                (dragover)="onTrayContainerDragOver($event, true)"
                (drop)="onTrayContainerDrop($event, true)"
              >
                @for (ann of filteredTrayAnnotations(); track ann.id) {
                  <div
                    class="video-summary-row"
                    [attr.data-video-ann-id]="ann.id"
                    [class.is-selected]="selectedAnnotationId() === ann.id || selectedTrayIds().has(ann.id)"
                    [class.is-related]="isAnnotationRelated(ann.id)"
                    [class.is-dragging-card]="draggingTrayAnnId() === ann.id"
                    [class.is-drag-before]="dragOverTrayAnnId() === ann.id && dragOverTraySide() === 'before'"
                    [class.is-drag-after]="dragOverTrayAnnId() === ann.id && dragOverTraySide() === 'after'"
                    draggable="true"
                    (dragstart)="onTrayDragStart($event, ann.id)"
                    (dragover)="onTrayDragOver($event, ann.id, true)"
                    (dragleave)="onTrayDragLeave($event, ann.id)"
                    (drop)="onTrayDrop($event, ann.id, true)"
                    (dragend)="onTrayDragEnd()"
                    (click)="onTrayItemClick($event, ann)"
                    (dblclick)="onTrayItemDblClick($event, ann)"
                    (contextmenu)="onAnnotationContextMenu($event, ann)"
                  >
                    @if (showTrayMetadata()) {
                      <span class="summary-inline-meta">
                        <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
                        <span>{{ ann.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota' }}</span>
                        <span>· {{ formatAnnRange(ann) }}</span>
                      </span>
                    }
                    <span class="summary-text-body" [innerHTML]="formatNoteHtml(ann.noteText)"></span>
                    @for (pLink of getPdfCrossLinksForAnnotation(ann.id); track pLink.nodeId) {
                      <span class="linked-chip-wrap">
                        <button
                          type="button"
                          class="badge badge-emerald cross-jump-chip"
                          (click)="jumpToPdfCrossLink(pLink, $event)"
                          [title]="'Ir al PDF (pág. ' + pLink.pageNumber + ')'"
                        >
                          📄 PDF p. {{ pLink.pageNumber }}
                        </button>
                        <button
                          type="button"
                          class="chip-remove-btn"
                          title="Quitar este vínculo con el PDF"
                          (click)="removeLinkedCrossTarget(pLink, { annotationId: ann.id }, $event)"
                        >
                          ×
                        </button>
                      </span>
                    }
                  </div>
                }
              </div>
            } @else {
              <div
                class="video-cards-grid"
                (dragover)="onTrayContainerDragOver($event, false)"
                (drop)="onTrayContainerDrop($event, false)"
              >
                @for (ann of filteredTrayAnnotations(); track ann.id) {
                  @let cSize = cardSizes()[ann.id];
                  <article
                    class="video-ann-card"
                    [attr.data-video-ann-id]="ann.id"
                    [class.is-selected]="selectedAnnotationId() === ann.id || selectedTrayIds().has(ann.id)"
                    [class.is-related]="isAnnotationRelated(ann.id)"
                    [class.is-dragging-card]="draggingTrayAnnId() === ann.id"
                    [class.is-drag-before]="dragOverTrayAnnId() === ann.id && dragOverTraySide() === 'before'"
                    [class.is-drag-after]="dragOverTrayAnnId() === ann.id && dragOverTraySide() === 'after'"
                    draggable="true"
                    (dragstart)="onTrayDragStart($event, ann.id)"
                    (dragover)="onTrayDragOver($event, ann.id, false)"
                    (dragleave)="onTrayDragLeave($event, ann.id)"
                    (drop)="onTrayDrop($event, ann.id, false)"
                    (dragend)="onTrayDragEnd()"
                    [style.width.px]="cSize?.w ?? null"
                    [style.height.px]="cSize?.h ?? null"
                    (mouseup)="captureCardResize($event, ann.id)"
                    (click)="onTrayItemClick($event, ann)"
                    (dblclick)="onTrayItemDblClick($event, ann)"
                    (contextmenu)="onAnnotationContextMenu($event, ann)"
                  >
                    @if (showTrayMetadata()) {
                      <div class="video-card-meta">
                        <span class="ann-dot" [style.backgroundColor]="ann.colorHex"></span>
                        <strong>{{ ann.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota' }}</strong>
                        <span class="badge">{{ formatAnnRange(ann) }}</span>
                        @if (ann.groupTitle) {
                          <span class="badge">📁 {{ ann.groupTitle }}</span>
                        }
                        @if (hasLinkedNode(ann.id)) {
                          <span class="linked-chip-wrap">
                            <button
                              type="button"
                              class="badge badge-emerald cross-jump-chip"
                              (click)="jumpToLinkedNode(ann); $event.stopPropagation()"
                              title="Ir al concepto vinculado en el mapa"
                            >
                              Concepto
                            </button>
                            <button
                              type="button"
                              class="chip-remove-btn"
                              title="Eliminar concepto vinculado"
                              (click)="deleteLinkedNodesForAnnotation(ann, $event)"
                            >
                              ×
                            </button>
                          </span>
                        }
                        @for (pLink of getPdfCrossLinksForAnnotation(ann.id); track pLink.nodeId) {
                          <span class="linked-chip-wrap">
                            <button
                              type="button"
                              class="badge badge-primary cross-jump-chip"
                              (click)="jumpToPdfCrossLink(pLink, $event)"
                              [title]="'Ir al PDF (pág. ' + pLink.pageNumber + ')'"
                            >
                              📄 p. {{ pLink.pageNumber }}
                            </button>
                            <button
                              type="button"
                              class="chip-remove-btn"
                              title="Quitar este vínculo con el PDF"
                              (click)="removeLinkedCrossTarget(pLink, { annotationId: ann.id }, $event)"
                            >
                              ×
                            </button>
                          </span>
                        }
                      </div>
                    }
                    <div class="video-card-body" [innerHTML]="formatNoteHtml(ann.noteText)"></div>
                  </article>
                }
              </div>
            }
          </div>

          <div
            class="tray-resize-bar"
            title="Arrastra para cambiar el alto de esta sección (doble clic para ver todo completo)"
            (mousedown)="startResizingTrayHeight($event)"
            (dblclick)="fitAllTraySizes()"
          >
            <span class="tray-resize-pill" aria-hidden="true"></span>
          </div>
        }
      </section>

      <!-- Context Menu (always kept inside viewport!) -->
      @if (contextMenu(); as menu) {
        <div
          class="video-context-menu no-print"
          [appKeepInViewport]="menu.x + ',' + menu.y + ',' + menu.annotations.length"
          [style.left.px]="menu.x"
          [style.top.px]="menu.y"
          (click)="$event.stopPropagation()"
          (contextmenu)="$event.preventDefault()"
        >
          @if (menu.node; as vn) {
            <div class="ctx-header">
              <strong>{{ vn.label }}</strong>
              <span class="badge">{{ formatTime(vn.styleJson?.sourceTimestampSec ?? 0) }}</span>
            </div>
            <button
              type="button"
              class="ctx-item"
              (click)="seekToSecond(vn.styleJson?.sourceTimestampSec ?? 0); closeContextMenu()"
            >
              Ir a este segundo en el video
            </button>
            <button
              type="button"
              class="ctx-item"
              (click)="studyLink.requestJumpToGraphNode(vn.id, vn.sourceAnnotationId); closeContextMenu()"
            >
              Ver concepto en el mapa
            </button>
            <button
              type="button"
              class="ctx-item"
              (click)="relateVideoNodeToPdf(vn); closeContextMenu()"
            >
              🔗 Relacionar con PDF…
            </button>
            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="deleteLinkedVideoNode(vn); closeContextMenu()"
            >
              Eliminar concepto vinculado
            </button>
          } @else if (menu.bulkSelection && menu.annotations.length > 1) {
            <div class="ctx-header">
              <strong>{{ menu.annotations.length }} anotaciones seleccionadas</strong>
            </div>
            <button
              type="button"
              class="ctx-item"
              (click)="createSubgroupFromSelection(); closeContextMenu()"
            >
              + Nuevo subgrupo con seleccionadas
            </button>
            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="deleteSelectedTrayItems(); closeContextMenu()"
            >
              Eliminar seleccionadas ({{ menu.annotations.length }})
            </button>
          } @else if (menu.annotations.length === 1) {
            @let target = menu.annotations[0];
            <div class="ctx-header">
              <span class="ann-dot" [style.backgroundColor]="target.colorHex"></span>
              <strong>{{ target.noteFormatJson?.kind === 'free_text' ? 'Texto libre' : 'Nota' }}</strong>
              <span class="badge">{{ formatAnnRange(target) }}</span>
            </div>

            <button
              type="button"
              class="ctx-item"
              (click)="startEditAnnotation(target); closeContextMenu()"
            >
              Editar texto, formato y tiempos
            </button>
            <button
              type="button"
              class="ctx-item"
              (click)="jumpToVideoAnnotation(target); closeContextMenu()"
            >
              Ir a {{ formatTime(target.noteFormatJson?.videoStartSec ?? 0) }} en el video
            </button>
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
            @if (hasLinkedNode(target.id)) {
              <button
                type="button"
                class="ctx-item"
                (click)="jumpToLinkedNode(target); closeContextMenu()"
              >
                Ir al concepto en el mapa
              </button>
              <button
                type="button"
                class="ctx-item ctx-danger"
                (click)="deleteLinkedNodesForAnnotation(target); closeContextMenu()"
              >
                Eliminar concepto vinculado
              </button>
            } @else {
              <button
                type="button"
                class="ctx-item"
                (click)="emitNodeFromAnnotation(target); closeContextMenu()"
              >
                + Crear concepto en el mapa
              </button>
            }
            <button
              type="button"
              class="ctx-item"
              (click)="relateAnnotationToPdf(target); closeContextMenu()"
            >
              🔗 Relacionar con PDF / video / nodo…
            </button>

            @if (getResolvedRelationsForAnn(target); as relTargets) {
              @if (relTargets.length > 0) {
                <div class="ctx-divider"></div>
                <div class="yt-mini-label" style="padding: 0.15rem 0.45rem;">
                  Ir a relación ({{ relTargets.length }}):
                </div>
                @for (rt of relTargets; track $index) {
                  <div style="display:flex;align-items:center;gap:0.25rem;">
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
                        title="Quitar relación"
                        (click)="studyLink.removeRelation(rt.relationId); closeContextMenu()"
                      >
                        ×
                      </button>
                    }
                  </div>
                }
              }
            }

            <div class="ctx-submenu-group">
              <span class="yt-mini-label">Subgrupo:</span>
              <select
                class="select yt-group-select"
                [ngModel]="target.groupTitle || ''"
                (ngModelChange)="assignAnnotationGroup(target, $event); closeContextMenu()"
              >
                <option value="">Sin subgrupo</option>
                @for (g of customGroups(); track g) {
                  <option [value]="g">{{ g }}</option>
                }
              </select>
            </div>

            <div class="ctx-divider"></div>
            <button
              type="button"
              class="ctx-item ctx-danger"
              (click)="requestDeleteAnnotation(target); closeContextMenu()"
            >
              Eliminar
            </button>
          }
        </div>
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

      @if (activeCheckpoint(); as cp) {
        <app-checkpoint-modal
          [checkpoint]="cp"
          [reviewMode]="isReviewModal()"
          (continuePlayback)="onContinuePlayback($event)"
          (closeReview)="onCloseReview()"
        />
      }
    </section>
  `,
  styleUrl: './youtube-player.component.css',
})
export class YoutubePlayerComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly lessonApi = inject(LessonApiService);
  private readonly annotationApi = inject(AnnotationApiService);
  private readonly graphApi = inject(GraphApiService);
  private readonly dialog = inject(NodariaDialogService);
  private readonly toast = inject(NodariaToastService);
  private readonly videoStorage = inject(VideoStorageService);
  readonly driveSync = inject(GoogleDriveSyncService);
  readonly studyLink = inject(StudyLinkService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly ngZone = inject(NgZone);

  @Input({ required: true }) block!: LessonBlock;
  @Input({ required: true }) lessonId!: string;
  @Output() checkpointsChanged = new EventEmitter<VideoCheckpoint[]>();
  @Output() annotationsChanged = new EventEmitter<TextAnnotation[]>();
  @Output() blockUpdated = new EventEmitter<LessonBlock>();
  @Output() createNodeRequested = new EventEmitter<NodeFromVideoRequest>();

  @ViewChild('videoRoot') videoRootRef?: ElementRef<HTMLElement>;
  @ViewChild('videoStage') videoStageRef?: ElementRef<HTMLDivElement>;
  @ViewChild('ytContainer') ytContainerRef?: ElementRef<HTMLDivElement>;
  @ViewChild('html5Video') html5VideoRef?: ElementRef<HTMLVideoElement>;
  @ViewChild('trayScrollBody') trayScrollBodyRef?: ElementRef<HTMLDivElement>;
  @ViewChild('checkpointComposerForm') checkpointComposerRef?: ElementRef<HTMLFormElement>;

  readonly palette = [
    '#FEF08A',
    '#BFDBFE',
    '#BBF7D0',
    '#FBCFE8',
    '#FED7AA',
    '#DDD6FE',
    '#FECACA',
  ];
  readonly notePalette = ['#FEF08A', '#BFDBFE', '#BBF7D0', '#FBCFE8', '#FFFCF5'];

  readonly checkpoints = signal<VideoCheckpoint[]>([]);
  readonly annotations = signal<TextAnnotation[]>([]);
  readonly chapters = signal<VideoChapterItem[]>([]);
  readonly chaptersCustomized = signal(false);
  readonly youtubeDetectedChapters = signal<Array<{ title: string; startSec: number }>>([]);
  readonly showChaptersIndex = signal(false);
  readonly showChapterForm = signal(false);
  readonly editingChapterId = signal<string | null>(null);
  readonly chapterTimeInput = signal('00:00');
  readonly chapterTitleInput = signal('');
  readonly transcriptSegments = signal<YoutubeTranscriptSegment[]>([]);
  readonly currentTimeSec = signal(0);
  readonly currentTimeExact = signal(0);
  readonly isPlaying = signal(false);
  readonly playerReady = signal(false);
  readonly playerError = signal<string | null>(null);
  readonly activeCheckpoint = signal<VideoCheckpoint | null>(null);
  readonly isReviewModal = signal(false);
  readonly infoMessage = signal<string | null>(null);
  readonly loadingVideoMedia = signal(false);
  readonly html5VideoUrl = signal<string | null>(null);
  readonly localVideoNeedsPermission = signal(false);
  readonly localVideoMissing = signal(false);
  readonly driveNeedsAuth = signal(false);
  private pendingLocalVideoHandle: NodariaFileSystemFileHandle | null = null;
  private activeObjectUrl: string | null = null;
  private mountedSourceSignature: string | null = null;

  // Checkpoint create/edit state
  readonly showCreator = signal(false);
  readonly editingCheckpointId = signal<string | null>(null);
  readonly creatorError = signal<string | null>(null);
  readonly savingCheckpoint = signal(false);
  readonly newTimestampText = signal('00:00');
  readonly newQuestionType = signal<CheckpointQuestionType>('multiple_choice');
  readonly newPrompt = signal('');
  readonly newOptions = signal<string[]>(['', '']);
  readonly newCorrectIndex = signal(0);
  readonly newReferenceAnswer = signal('');
  readonly newExplanation = signal('');

  // Video Note / Free Text Composer
  readonly composerKind = signal<'note' | 'free_text' | null>(null);
  readonly composerStartText = signal('00:00');
  readonly composerEndText = signal('00:10');
  readonly composerText = signal('');
  readonly composerColorHex = signal('#FEF08A');
  readonly composerFreeTextBg = signal<string | null>(null);
  readonly composerFontSize = signal<'sm' | 'md' | 'lg'>('md');
  readonly composerGroupTitle = signal('');
  readonly savingAnnotation = signal(false);

  // Overlays & Editing
  readonly showAllOverlaysAlways = signal(false);
  readonly expandedNoteId = signal<string | null>(null);
  readonly selectedAnnotationId = signal<string | null>(null);
  readonly selectedTrayIds = signal<Set<string>>(new Set());
  readonly lastTrayAnchorId = signal<string | null>(null);
  readonly editingAnnotationId = signal<string | null>(null);
  readonly editingNoteText = signal('');
  readonly editingStartText = signal('00:00');
  readonly editingEndText = signal('00:10');
  readonly editingColorHex = signal('#FEF08A');
  readonly editingFreeTextBg = signal<string | null>(null);
  readonly editingFontSize = signal<'sm' | 'md' | 'lg'>('md');

  // Tray controls
  readonly showTray = signal(true);
  readonly trayViewMode = signal<VideoTrayViewMode>('cards');
  readonly traySortMode = signal<'time' | 'alpha_asc' | 'alpha_desc' | 'custom'>('time');
  readonly customTrayOrder = signal<string[]>([]);
  readonly draggingTrayAnnId = signal<string | null>(null);
  readonly dragOverTrayAnnId = signal<string | null>(null);
  readonly dragOverTraySide = signal<'before' | 'after'>('before');
  readonly showTrayMetadata = signal(true);
  readonly trayGroupBy = signal<VideoTrayGroupBy>('custom');
  readonly activeGroupFilter = signal<string>('__all__');
  readonly savedEmptyGroups = signal<string[]>([]);
  readonly trayBodyHeightPx = signal<number | null>(null);
  readonly cardSizes = signal<Record<string, { w: number; h: number }>>({});
  readonly trayMarqueeRect = signal<{ left: number; top: number; width: number; height: number } | null>(null);
  readonly contextMenu = signal<VideoContextMenuState | null>(null);

  // Undo History
  readonly undoStack = signal<VideoUndoAction[]>([]);
  readonly undoBusy = signal(false);

  readonly undoDisplayItems = computed<UndoHistoryDisplayItem[]>(() =>
    this.undoStack().map((a) => ({
      label: a.label,
      detail: this.formatUndoDetail(a),
    })),
  );

  private readonly resolvedCheckpointIds = new Set<string>();
  private readonly resolvedVersion = signal(0);
  private readonly safeHtmlCache = new Map<string, SafeHtml>();
  private player: YTPlayerInstance | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pendingSeekTarget: { sec: number; prevSec: number; until: number } | null = null;
  private pendingSeekOnReady: number | null = null;
  private mountedVideoId: string | null = null;
  private loadedBlockId: string | null = null;
  private lastHandledVideoFocusToken = 0;
  private lastHandledAnnSyncToken = 0;
  private lastHandledAnnDeleteToken = 0;
  private suppressNextTrayClear = false;

  private overlayDragState: {
    ann: TextAnnotation;
    startX: number;
    startY: number;
    origPos: { x: number; y: number };
    moved: boolean;
  } | null = null;

  private overlayResizeState: {
    ann: TextAnnotation;
    startX: number;
    startY: number;
    origW: number;
    origH: number;
    moved: boolean;
  } | null = null;

  private trayHeightResizeState: {
    startY: number;
    origH: number;
    moved: boolean;
  } | null = null;

  private trayMarqueeState: {
    startX: number;
    startY: number;
    additive: boolean;
    baseIds: Set<string>;
    active: boolean;
  } | null = null;

  readonly sortedCheckpoints = computed(() =>
    [...this.checkpoints()].sort((a, b) => a.timestampSec - b.timestampSec),
  );

  readonly sortedChapters = computed(() =>
    [...this.chapters()].sort((a, b) => a.startSec - b.startSec),
  );

  readonly activeChapterId = computed<string | null>(() => {
    const list = this.sortedChapters();
    if (list.length === 0) return null;
    const sec = this.currentTimeSec();
    let active: string | null = null;
    for (const ch of list) {
      if (ch.startSec <= sec) active = ch.id;
      else break;
    }
    return active;
  });

  readonly sortedAnnotations = computed(() =>
    [...this.annotations()].sort((a, b) => this.compareVideoAnnByTime(a, b)),
  );

  readonly traySortedAnnotations = computed(() => {
    const list = [...this.annotations()];
    const mode = this.traySortMode();

    if (mode === 'alpha_asc' || mode === 'alpha_desc') {
      const dir = mode === 'alpha_desc' ? -1 : 1;
      return list.sort((a, b) => {
        const cmp = this.compareVideoAnnAlpha(a, b);
        return cmp !== 0 ? cmp * dir : this.compareVideoAnnByTime(a, b);
      });
    }

    if (mode === 'custom') {
      const order = this.customTrayOrder();
      if (order.length > 0) {
        const rank = new Map<string, number>();
        order.forEach((id, idx) => rank.set(id, idx));
        return list.sort((a, b) => {
          const ra = rank.get(a.id);
          const rb = rank.get(b.id);
          if (ra !== undefined && rb !== undefined) return ra - rb;
          if (ra !== undefined) return -1;
          if (rb !== undefined) return 1;
          return this.compareVideoAnnByTime(a, b);
        });
      }
    }

    return list.sort((a, b) => this.compareVideoAnnByTime(a, b));
  });

  readonly directVideoRelations = computed<StudyRelation[]>(() => {
    if (!this.block) return [];
    return this.studyLink.getDirectRelationsForVideoBlock(this.block.id);
  });

  readonly videoNodes = computed<ConceptNode[]>(() => {
    if (!this.block) return [];
    return this.studyLink
      .findNodesForBlock(this.block.id)
      .sort(
        (a, b) =>
          (a.styleJson?.sourceTimestampSec ?? 0) - (b.styleJson?.sourceTimestampSec ?? 0),
      );
  });

  readonly visibleOverlayAnnotations = computed<TextAnnotation[]>(() => {
    const now = this.currentTimeExact();
    const showAll = this.showAllOverlaysAlways();
    const editId = this.editingAnnotationId();
    return this.sortedAnnotations().filter((ann) => {
      if (showAll || ann.id === editId) return true;
      const start = ann.noteFormatJson?.videoStartSec ?? 0;
      const rawEnd = ann.noteFormatJson?.videoEndSec;
      const end = typeof rawEnd === 'number' && rawEnd > start ? rawEnd : start + 1;
      return now >= start && now < end;
    });
  });

  readonly customGroups = computed<string[]>(() => {
    const set = new Set<string>(this.savedEmptyGroups());
    for (const a of this.annotations()) {
      if (a.groupTitle?.trim()) set.add(a.groupTitle.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  });

  readonly usedColors = computed<string[]>(() => {
    const set = new Set<string>();
    for (const a of this.annotations()) {
      set.add((a.noteFormatJson?.bgColorHex || a.colorHex || '#FEF08A').toUpperCase());
    }
    return Array.from(set);
  });

  readonly filteredTrayAnnotations = computed<TextAnnotation[]>(() => {
    const list = this.traySortedAnnotations();
    const filter = this.activeGroupFilter();
    if (filter === '__all__') return list;
    if (filter === 'type:note') {
      return list.filter((a) => a.noteFormatJson?.kind !== 'free_text');
    }
    if (filter === 'type:free_text') {
      return list.filter((a) => a.noteFormatJson?.kind === 'free_text');
    }
    if (filter.startsWith('color:')) {
      const hex = filter.slice(6).toUpperCase();
      return list.filter(
        (a) => (a.noteFormatJson?.bgColorHex || a.colorHex || '#FEF08A').toUpperCase() === hex,
      );
    }
    return list.filter((a) => (a.groupTitle ?? '').trim() === filter);
  });

  readonly subtitleSuggestionAtComposer = computed<string>(() => {
    const sec = parseTimeStringToSeconds(this.composerStartText());
    return this.getSubtitleAround(sec);
  });

  readonly videoSourceType = computed<VideoSourceType>(() => {
    const c = this.videoContent();
    if (c.sourceType === 'local_file' || c.sourceType === 'google_drive') {
      return c.sourceType;
    }
    return 'youtube';
  });

  readonly isDriveSimpleEmbed = computed(
    () =>
      this.videoSourceType() === 'google_drive' &&
      this.videoContent().drivePlayMode === 'simple_embed',
  );

  readonly isHtml5VideoMode = computed(
    () =>
      this.videoSourceType() === 'local_file' ||
      (this.videoSourceType() === 'google_drive' && !this.isDriveSimpleEmbed()),
  );

  readonly sourceBadgeLabel = computed(() => {
    const src = this.videoSourceType();
    if (src === 'local_file') return 'Video local';
    if (src === 'google_drive') return 'Video en Google Drive';
    return 'Video YouTube';
  });

  readonly defaultVideoTitle = computed(() => {
    const c = this.videoContent();
    if (this.videoSourceType() === 'local_file') {
      return c.localFileName || 'Video local';
    }
    if (this.videoSourceType() === 'google_drive') {
      return c.driveFileName || 'Video en Google Drive';
    }
    return 'Video de YouTube';
  });

  readonly driveEmbedSafeUrl = computed<SafeResourceUrl | null>(() => {
    if (!this.isDriveSimpleEmbed()) return null;
    const c = this.videoContent();
    const id = c.driveFileId || extractGoogleDriveFileId(c.driveUrl || '');
    if (!id) return null;
    return this.sanitizer.bypassSecurityTrustResourceUrl(
      `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`,
    );
  });

  readonly watchUrl = computed(() => {
    const content = this.videoContent();
    const src = this.videoSourceType();
    if (src === 'local_file') return '';
    if (src === 'google_drive') {
      const id = content.driveFileId || extractGoogleDriveFileId(content.driveUrl || '');
      return id ? `https://drive.google.com/file/d/${id}/view` : content.driveUrl || '';
    }
    const id =
      content.youtubeVideoId || extractYoutubeVideoId(content.youtubeUrl || '') || '';
    return id ? `https://www.youtube.com/watch?v=${id}` : content.youtubeUrl || 'https://www.youtube.com';
  });

  readonly videoContextRibbon = computed<SelectionToolbarState | null>(() => {
    const selId = this.selectedAnnotationId();
    const trayIds = this.selectedTrayIds();
    const anns = this.annotations();
    const groups = this.customGroups();
    const sourceId = `video:${this.block?.id ?? 'active'}`;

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
        badge: `${count} en video`,
        items: [
          {
            kind: 'button',
            id: 'vid-bulk-group',
            label: '+ Nuevo subgrupo',
            onClick: () => this.createSubgroupFromSelection(),
          },
          { kind: 'divider', id: 'vid-bulk-div' },
          {
            kind: 'button',
            id: 'vid-bulk-del',
            label: `Eliminar (${count})`,
            danger: true,
            onClick: () => void this.deleteSelectedTrayItems(),
          },
        ],
        onClear: () => {
          this.selectedAnnotationId.set(null);
          this.selectedTrayIds.set(new Set());
        },
      };
    }

    if (selectedList.length === 1) {
      const target = selectedList[0];
      const isFree = target.noteFormatJson?.kind === 'free_text';
      const items: SelectionRibbonItem[] = [
        {
          kind: 'button',
          id: 'vid-edit',
          label: 'Editar',
          onClick: () => this.startEditAnnotation(target),
        },
        {
          kind: 'button',
          id: 'vid-seek',
          label: `Ir a ${this.formatTime(target.noteFormatJson?.videoStartSec ?? 0)}`,
          primary: true,
          onClick: () => this.jumpToVideoAnnotation(target),
        },
        {
          kind: 'button',
          id: 'vid-convert',
          label: isFree ? 'A tarjeta de nota' : 'A texto libre',
          onClick: () => this.toggleNoteVsFreeText(target),
        },
      ];

      if (this.hasLinkedNode(target.id)) {
        items.push({
          kind: 'button',
          id: 'vid-jump-node',
          label: 'Ir al concepto',
          onClick: () => this.jumpToLinkedNode(target),
        });
      } else {
        items.push({
          kind: 'button',
          id: 'vid-create-node',
          label: '+ Concepto',
          onClick: () => this.emitNodeFromAnnotation(target),
        });
      }

      items.push({
        kind: 'button',
        id: 'vid-relate',
        label: 'Relacionar',
        onClick: () => this.relateAnnotationToPdf(target),
      });

      items.push({
        kind: 'select',
        id: 'vid-group',
        label: 'Subgrupo:',
        value: target.groupTitle || '',
        options: [
          { value: '', label: 'Sin subgrupo' },
          ...groups.map((g) => ({ value: g, label: g })),
        ],
        onChange: (val) => this.assignAnnotationGroup(target, val),
      });

      items.push({ kind: 'divider', id: 'vid-div-del' });
      items.push({
        kind: 'button',
        id: 'vid-delete',
        label: 'Eliminar',
        danger: true,
        onClick: () => void this.requestDeleteAnnotation(target),
      });

      return {
        sourceId,
        badge: `${isFree ? 'Texto libre' : 'Nota'} · ${this.formatAnnRange(target)}`,
        badgeColor: target.colorHex,
        items,
        onClear: () => {
          this.selectedAnnotationId.set(null);
          this.selectedTrayIds.set(new Set());
        },
      };
    }

    const compKind = this.composerKind();
    if (compKind === 'note' || compKind === 'free_text') {
      return {
        sourceId,
        badge: compKind === 'free_text' ? 'Nuevo texto libre' : 'Nueva nota',
        hideClear: true,
        items: [
          {
            kind: 'hint',
            id: 'vid-comp-hint',
            text: 'Completa el texto y los tiempos de inicio/fin en el panel inferior',
          },
          {
            kind: 'button',
            id: 'vid-comp-cancel',
            label: 'Cerrar editor',
            onClick: () => this.composerKind.set(null),
          },
        ],
      };
    }

    if (this.showCreator()) {
      return {
        sourceId,
        badge: 'Nueva pausa interactiva',
        hideClear: true,
        items: [
          {
            kind: 'hint',
            id: 'vid-cp-hint',
            text: 'Configura el minuto/segundo y la pregunta interactiva debajo del video',
          },
          {
            kind: 'button',
            id: 'vid-cp-cancel',
            label: 'Cerrar formulario',
            onClick: () => this.showCreator.set(false),
          },
        ],
      };
    }

    return null;
  });

  readonly videoTrayContextRibbon = computed<SelectionToolbarState | null>(() => {
    const trayIds = this.selectedTrayIds();
    const anns = this.annotations();
    const groups = this.customGroups();
    const sourceId = `video-tray:${this.block?.id ?? 'active'}`;

    const selected = anns.filter((a) => trayIds.has(a.id));
    if (selected.length === 0) return null;

    if (selected.length > 1) {
      const count = selected.length;
      return {
        sourceId,
        badge: `${count} seleccionadas`,
        items: [
          {
            kind: 'button',
            id: 'vtray-bulk-group',
            label: '+ Nuevo subgrupo',
            onClick: () => this.createSubgroupFromSelection(),
          },
          { kind: 'divider', id: 'vtray-bulk-div' },
          {
            kind: 'button',
            id: 'vtray-bulk-del',
            label: `Eliminar (${count})`,
            danger: true,
            onClick: () => void this.deleteSelectedTrayItems(),
          },
        ],
        onClear: () => this.clearTraySelection(),
      };
    }

    const target = selected[0];
    const isFree = target.noteFormatJson?.kind === 'free_text';
    const items: SelectionRibbonItem[] = [
      {
        kind: 'button',
        id: 'vtray-edit',
        label: 'Editar',
        onClick: () => this.startEditAnnotation(target),
      },
      {
        kind: 'button',
        id: 'vtray-seek',
        label: `Ir a ${this.formatTime(target.noteFormatJson?.videoStartSec ?? 0)}`,
        primary: true,
        onClick: () => this.jumpToVideoAnnotation(target),
      },
      {
        kind: 'button',
        id: 'vtray-convert',
        label: isFree ? 'A tarjeta de nota' : 'A texto libre',
        onClick: () => this.toggleNoteVsFreeText(target),
      },
    ];

    if (this.hasLinkedNode(target.id)) {
      items.push({
        kind: 'button',
        id: 'vtray-jump-node',
        label: 'Ir al concepto',
        onClick: () => this.jumpToLinkedNode(target),
      });
    } else {
      items.push({
        kind: 'button',
        id: 'vtray-create-node',
        label: '+ Concepto',
        onClick: () => this.emitNodeFromAnnotation(target),
      });
    }

    items.push({
      kind: 'button',
      id: 'vtray-relate',
      label: 'Relacionar',
      onClick: () => this.relateAnnotationToPdf(target),
    });

    items.push({
      kind: 'select',
      id: 'vtray-group',
      label: 'Subgrupo:',
      value: target.groupTitle || '',
      options: [
        { value: '', label: 'Sin subgrupo' },
        ...groups.map((g) => ({ value: g, label: g })),
      ],
      onChange: (val) => this.assignAnnotationGroup(target, val),
    });

    items.push({
      kind: 'button',
      id: 'vtray-new-group',
      label: '+ Nuevo subgrupo',
      onClick: () => this.createSubgroupFromSelection(),
    });

    items.push({ kind: 'divider', id: 'vtray-div-del' });
    items.push({
      kind: 'button',
      id: 'vtray-del',
      label: 'Eliminar',
      danger: true,
      onClick: () => void this.requestDeleteAnnotation(target),
    });

    return {
      sourceId,
      badge: `${isFree ? 'Texto libre' : 'Nota'} · ${this.formatAnnRange(target)}`,
      badgeColor: target.colorHex,
      items,
      onClear: () => this.clearTraySelection(),
    };
  });

  constructor() {
    effect(
      () => {
        const msg = this.infoMessage();
        const key = `yt-info-${this.block?.id ?? 'active'}`;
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

    // Jump directly to a video timestamp when requested from PDF cross-link or Concept Map!
    effect(
      () => {
        const req = this.studyLink.videoFocusRequest();
        if (!req || req.token === this.lastHandledVideoFocusToken) return;
        if (req.blockId && this.block && req.blockId !== this.block.id) return;
        this.lastHandledVideoFocusToken = req.token;

        if (req.annotationId) {
          this.selectedAnnotationId.set(req.annotationId);
          this.selectedTrayIds.set(new Set([req.annotationId]));
          this.expandedNoteId.set(req.annotationId);
        }
        this.seekToSecond(req.timestampSec);
        this.videoRootRef?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
      },
      { allowSignalWrites: true },
    );

    // Keep annotations synced if edited from Concept Graph
    effect(
      () => {
        const synced = this.studyLink.annotationSynced();
        if (!synced || synced.token === this.lastHandledAnnSyncToken) return;
        if (!this.block || synced.annotation.blockId !== this.block.id) return;
        this.lastHandledAnnSyncToken = synced.token;
        const cur = this.annotations();
        const exists = cur.some((a) => a.id === synced.annotation.id);
        this.setAnnotationsAndBroadcast(
          exists
            ? cur.map((a) => (a.id === synced.annotation.id ? synced.annotation : a))
            : [...cur, synced.annotation],
        );
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const del = this.studyLink.annotationDeleted();
        if (!del || del.token === this.lastHandledAnnDeleteToken) return;
        this.lastHandledAnnDeleteToken = del.token;
        if (this.annotations().some((a) => a.id === del.annotationId)) {
          this.setAnnotationsAndBroadcast(
            this.annotations().filter((a) => a.id !== del.annotationId),
          );
        }
      },
      { allowSignalWrites: true },
    );
  }

  videoContent(): VideoInteractiveContent {
    return this.block.contentJson as VideoInteractiveContent;
  }

  formatTime(sec: number): string {
    return formatTimestamp(sec);
  }

  formatAnnRange(ann: TextAnnotation): string {
    const start = ann.noteFormatJson?.videoStartSec ?? 0;
    const end = ann.noteFormatJson?.videoEndSec;
    if (typeof end === 'number' && end > start) {
      return `${formatTimestamp(start)}–${formatTimestamp(end)}`;
    }
    return formatTimestamp(start);
  }

  isResolved(checkpointId: string): boolean {
    this.resolvedVersion();
    return this.resolvedCheckpointIds.has(checkpointId);
  }

  hasLinkedNode(annId: string): boolean {
    return this.studyLink.findNodesForAnnotation(annId).length > 0;
  }

  isAnnotationRelated(annId: string): boolean {
    return this.studyLink.relatedAnnotationIds().has(annId);
  }

  getPdfCrossLinksForAnnotation(annId: string): CrossLinkTarget[] {
    return this.studyLink.getCrossTargetsForAnnotation(annId, 'pdf');
  }

  getPdfCrossLinksForNode(nodeId: string): CrossLinkTarget[] {
    return this.studyLink.getCrossTargetsForNode(nodeId, 'pdf');
  }

  jumpToPdfCrossLink(link: CrossLinkTarget, event: Event): void {
    event.stopPropagation();
    if (link.pageNumber === null) return;
    this.studyLink.requestJumpToPdfAnnotation(
      link.blockId,
      link.pageNumber,
      link.annotationId,
      link.nodeId,
      link.label,
      link.sourceRectsJson ?? null,
    );
  }

  formatNoteHtml(raw: string | null | undefined): SafeHtml {
    const key = raw ?? '';
    const cached = this.safeHtmlCache.get(key);
    if (cached) return cached;
    const safe = this.sanitizer.bypassSecurityTrustHtml(renderFormattedNoteHtml(key));
    this.safeHtmlCache.set(key, safe);
    return safe;
  }

  plainPreview(raw: string | null | undefined, max = 54): string {
    const plain = stripNoteFormatting(raw).trim();
    return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
  }

  hasPlainContent(raw: string): boolean {
    return stripNoteFormatting(raw).trim().length > 0;
  }

  colorName(hex: string): string {
    const map: Record<string, string> = {
      '#FEF08A': 'Amarillo',
      '#BFDBFE': 'Azul',
      '#BBF7D0': 'Verde',
      '#FBCFE8': 'Rosa',
      '#FED7AA': 'Naranja',
      '#DDD6FE': 'Violeta',
      '#FECACA': 'Rojo',
      '#FFFCF5': 'Claro',
    };
    return map[hex.toUpperCase()] ?? hex;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['block'] && this.block) {
      this.checkpoints.set(this.block.checkpoints ?? []);
      const anns = this.block.annotations ?? [];
      this.annotations.set(anns);
      this.studyLink.setBlockAnnotations(this.block.id, anns);
      const vc = this.videoContent();
      this.chapters.set(Array.isArray(vc.chapters) ? [...vc.chapters] : []);
      this.chaptersCustomized.set(Boolean(vc.chaptersCustomized));

      if (this.loadedBlockId !== this.block.id) {
        this.loadedBlockId = this.block.id;
        this.loadVideoTrayPrefs();
      }
      if (this.ytContainerRef) {
        void this.initPlayerIfNeeded();
      }
    }
  }

  ngAfterViewInit(): void {
    void this.initPlayerIfNeeded();
  }

  ngOnDestroy(): void {
    this.stopPolling();
    this.destroyPlayer();
  }

  // --- Global Listeners (Drag/Resize Overlays, Tray Height, Marquee, Shortcuts) ---
  @HostListener('document:click')
  onDocumentClick(): void {
    if (this.contextMenu()) {
      this.contextMenu.set(null);
    }
  }

  @HostListener('window:keydown', ['$event'])
  onWindowKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const isTyping =
      !!target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (event.key === 'Escape') {
      this.contextMenu.set(null);
      if (this.editingAnnotationId()) {
        this.cancelEditAnnotation();
      }
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z' &&
      !isTyping &&
      this.undoStack().length > 0 &&
      this.studyLink.peekUndoOwner() === 'video'
    ) {
      event.preventDefault();
      void this.undoLastVideoAction();
      return;
    }

    if ((event.key === 'Delete' || event.key === 'Backspace') && !isTyping) {
      if (this.selectedTrayIds().size > 1) {
        event.preventDefault();
        void this.deleteSelectedTrayItems();
        return;
      }
      const selId = this.selectedAnnotationId();
      if (selId) {
        const ann = this.annotations().find((a) => a.id === selId);
        if (ann) {
          event.preventDefault();
          void this.requestDeleteAnnotation(ann);
        }
      }
    }
  }

  @HostListener('window:mousemove', ['$event'])
  onWindowMouseMove(event: MouseEvent): void {
    if (this.trayMarqueeState) {
      const mq = this.trayMarqueeState;
      const dx = event.clientX - mq.startX;
      const dy = event.clientY - mq.startY;
      if (!mq.active && Math.hypot(dx, dy) > 5) {
        mq.active = true;
      }
      if (!mq.active) return;
      window.getSelection()?.removeAllRanges();
      const left = Math.min(mq.startX, event.clientX);
      const top = Math.min(mq.startY, event.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);
      this.trayMarqueeRect.set({ left, top, width, height });
      this.applyTrayMarqueeSelection(left, top, left + width, top + height, mq.additive, mq.baseIds);
      return;
    }

    if (this.trayHeightResizeState) {
      const rz = this.trayHeightResizeState;
      const dy = event.clientY - rz.startY;
      if (Math.abs(dy) > 2) rz.moved = true;
      if (!rz.moved) return;
      this.trayBodyHeightPx.set(Math.round(Math.max(120, Math.min(1200, rz.origH + dy))));
      return;
    }

    if (this.overlayDragState) {
      const drag = this.overlayDragState;
      const stage = this.videoStageRef?.nativeElement;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      if (!drag.moved) return;

      const nx = Number(Math.max(0.01, Math.min(0.88, drag.origPos.x + dx / rect.width)).toFixed(4));
      const ny = Number(Math.max(0.01, Math.min(0.86, drag.origPos.y + dy / rect.height)).toFixed(4));
      this.annotations.set(
        this.annotations().map((item) => {
          if (item.id !== drag.ann.id) return item;
          return {
            ...item,
            noteFormatJson: {
              ...(item.noteFormatJson ?? {}),
              notePos: { x: nx, y: ny },
            },
          };
        }),
      );
      return;
    }

    if (this.overlayResizeState) {
      const rz = this.overlayResizeState;
      const stage = this.videoStageRef?.nativeElement;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = event.clientX - rz.startX;
      const dy = event.clientY - rz.startY;
      if (Math.hypot(dx, dy) > 2) rz.moved = true;
      if (!rz.moved) return;

      const nextW = Number(Math.max(0.12, Math.min(0.92, rz.origW + dx / rect.width)).toFixed(4));
      const nextH = Number(Math.max(0.07, Math.min(0.85, rz.origH + dy / rect.height)).toFixed(4));
      this.annotations.set(
        this.annotations().map((item) => {
          if (item.id !== rz.ann.id) return item;
          return {
            ...item,
            noteFormatJson: {
              ...(item.noteFormatJson ?? {}),
              boxWidth: nextW,
              boxHeight: nextH,
            },
          };
        }),
      );
    }
  }

  @HostListener('window:mouseup')
  onWindowMouseUp(): void {
    if (this.trayMarqueeState) {
      const wasActive = this.trayMarqueeState.active;
      this.trayMarqueeState = null;
      this.trayMarqueeRect.set(null);
      if (wasActive) {
        this.suppressNextTrayClear = true;
        setTimeout(() => (this.suppressNextTrayClear = false), 80);
      }
      return;
    }

    if (this.trayHeightResizeState) {
      const moved = this.trayHeightResizeState.moved;
      this.trayHeightResizeState = null;
      if (moved) this.saveVideoTrayPrefs();
      return;
    }

    if (this.overlayDragState) {
      const drag = this.overlayDragState;
      this.overlayDragState = null;
      if (!drag.moved) return;
      const updated = this.annotations().find((a) => a.id === drag.ann.id);
      if (!updated) return;
      this.persistAnnotationPatch(drag.ann, { noteFormatJson: updated.noteFormatJson ?? null }, 'mover sobre el video');
      return;
    }

    if (this.overlayResizeState) {
      const rz = this.overlayResizeState;
      this.overlayResizeState = null;
      if (!rz.moved) return;
      const updated = this.annotations().find((a) => a.id === rz.ann.id);
      if (!updated) return;
      this.persistAnnotationPatch(rz.ann, { noteFormatJson: updated.noteFormatJson ?? null }, 'cambiar tamaño sobre el video');
    }
  }

  // --- Subtitles & YouTube Chapters Helper ---
  private loadTranscript(videoId: string): void {
    this.lessonApi.getYoutubeTranscript(videoId).subscribe((res) => {
      this.transcriptSegments.set(res.available ? res.segments : []);
      const ytChapters = Array.isArray(res.chapters) ? res.chapters : [];
      this.youtubeDetectedChapters.set(ytChapters);

      // Auto-populate YouTube chapters as index if user hasn't customized or added chapters yet
      if (ytChapters.length > 0 && !this.chaptersCustomized() && this.chapters().length === 0) {
        const mapped: VideoChapterItem[] = ytChapters.map((ch, idx) => ({
          id: `ytch-${ch.startSec}-${idx}`,
          title: ch.title,
          startSec: ch.startSec,
          source: 'youtube',
        }));
        this.chapters.set(mapped);
        if (!this.hasExplicitChaptersVisibilityPref) {
          this.showChaptersIndex.set(true);
        }
      }
    });
  }

  private hasExplicitChaptersVisibilityPref = false;

  toggleChaptersIndex(): void {
    this.hasExplicitChaptersVisibilityPref = true;
    this.showChaptersIndex.set(!this.showChaptersIndex());
    this.saveVideoTrayPrefs();
  }

  openNewChapterForm(): void {
    this.editingChapterId.set(null);
    this.chapterTimeInput.set(formatTimestamp(this.getLiveCurrentSec()));
    this.chapterTitleInput.set('');
    this.showChapterForm.set(true);
    this.showChaptersIndex.set(true);
  }

  startEditChapter(ch: VideoChapterItem): void {
    this.editingChapterId.set(ch.id);
    this.chapterTimeInput.set(formatTimestamp(ch.startSec));
    this.chapterTitleInput.set(ch.title);
    this.showChapterForm.set(true);
  }

  cancelChapterForm(): void {
    this.showChapterForm.set(false);
    this.editingChapterId.set(null);
    this.chapterTitleInput.set('');
  }

  saveChapterForm(): void {
    const title = this.chapterTitleInput().trim();
    if (!title) return;
    const startSec = parseTimeStringToSeconds(this.chapterTimeInput());
    const prevChapters = this.chapters().map((c) => ({ ...c }));
    const prevCustomized = this.chaptersCustomized();

    const editId = this.editingChapterId();
    let nextChapters: VideoChapterItem[];
    if (editId) {
      nextChapters = this.chapters().map((c) =>
        c.id === editId ? { ...c, title, startSec, source: 'user' as const } : c,
      );
    } else {
      const created: VideoChapterItem = {
        id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        startSec,
        source: 'user',
      };
      nextChapters = [...this.chapters(), created];
    }

    this.pushVideoUndo({
      kind: 'update_chapters',
      prevChapters,
      prevCustomized,
      label: editId ? 'editar corte del índice' : 'agregar corte al índice',
    });
    this.persistChapters(nextChapters, true);
    this.cancelChapterForm();
  }

  async deleteChapter(ch: VideoChapterItem): Promise<void> {
    const ok = await this.dialog.confirm({
      title: 'Eliminar corte del índice',
      message: `¿Seguro que quieres eliminar el corte «${ch.title}» (${formatTimestamp(ch.startSec)}) del índice?`,
      confirmLabel: 'Eliminar corte',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;

    const prevChapters = this.chapters().map((c) => ({ ...c }));
    const prevCustomized = this.chaptersCustomized();
    const nextChapters = this.chapters().filter((c) => c.id !== ch.id);
    this.pushVideoUndo({
      kind: 'update_chapters',
      prevChapters,
      prevCustomized,
      label: 'eliminar corte del índice',
    });
    this.persistChapters(nextChapters, true);
  }

  importChaptersFromYoutube(): void {
    const yt = this.youtubeDetectedChapters();
    if (yt.length === 0) return;
    const prevChapters = this.chapters().map((c) => ({ ...c }));
    const prevCustomized = this.chaptersCustomized();
    const mapped: VideoChapterItem[] = yt.map((ch, idx) => ({
      id: `ytch-${ch.startSec}-${idx}`,
      title: ch.title,
      startSec: ch.startSec,
      source: 'youtube',
    }));
    this.pushVideoUndo({
      kind: 'update_chapters',
      prevChapters,
      prevCustomized,
      label: 'traer cortes de YouTube',
    });
    this.persistChapters(mapped, false);
    this.showChaptersIndex.set(true);
  }

  private persistChapters(nextChapters: VideoChapterItem[], customized: boolean): void {
    const sorted = [...nextChapters].sort((a, b) => a.startSec - b.startSec);
    this.chapters.set(sorted);
    this.chaptersCustomized.set(customized);
    const nextContent: VideoInteractiveContent = {
      ...this.videoContent(),
      chapters: sorted,
      chaptersCustomized: customized,
    };
    this.block = { ...this.block, contentJson: nextContent };
    this.lessonApi.updateBlock(this.block.id, { contentJson: nextContent }).subscribe({
      next: (saved) => this.blockUpdated.emit(saved),
    });
  }

  // --- Delete ANY Linked Element Directly from the Video ---
  async deleteLinkedVideoNode(node: ConceptNode, event?: Event): Promise<void> {
    event?.stopPropagation();
    const ok = await this.dialog.confirm({
      title: 'Eliminar concepto vinculado',
      message: `¿Seguro que quieres eliminar el concepto «${node.label}» y sus conexiones del mapa?`,
      confirmLabel: 'Eliminar concepto',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;
    this.graphApi.deleteNode(node.id).subscribe({
      next: () => {
        this.studyLink.notifyNodeDeleted(node.id);
        this.studyLink.triggerGraphRefresh();
      },
      error: () => {
        this.creatorError.set('No se pudo eliminar el concepto vinculado.');
      },
    });
  }

  async deleteLinkedNodesForAnnotation(ann: TextAnnotation, event?: Event): Promise<void> {
    event?.stopPropagation();
    const linked = this.studyLink.findNodesForAnnotation(ann.id);
    if (linked.length === 0) return;
    const ok = await this.dialog.confirm({
      title: 'Eliminar concepto vinculado',
      message:
        linked.length === 1
          ? `¿Seguro que quieres eliminar el concepto «${linked[0].label}» vinculado a esta nota? La nota en el video se conservará.`
          : `¿Seguro que quieres eliminar los ${linked.length} conceptos vinculados a esta nota?`,
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;
    for (const node of linked) {
      try {
        await firstValueFrom(this.graphApi.deleteNode(node.id));
        this.studyLink.notifyNodeDeleted(node.id);
      } catch {
        // Continue
      }
    }
    this.studyLink.triggerGraphRefresh();
  }

  async removeLinkedCrossTarget(
    link: CrossLinkTarget,
    source: { annotationId?: string; nodeId?: string },
    event: Event,
  ): Promise<void> {
    event.stopPropagation();

    // 1. Try removing any matching direct StudyRelation first
    const directMatches = this.studyLink.relations().filter((rel) => {
      if (rel.id === link.nodeId) return true;
      const matchesSource =
        (source.annotationId &&
          (rel.from.annotationId === source.annotationId ||
            rel.to.annotationId === source.annotationId)) ||
        (source.nodeId &&
          (rel.from.nodeId === source.nodeId || rel.to.nodeId === source.nodeId));
      if (!matchesSource) return false;
      const other =
        (source.annotationId && rel.from.annotationId === source.annotationId) ||
        (source.nodeId && rel.from.nodeId === source.nodeId)
          ? rel.to
          : rel.from;
      return (
        other.media === link.kind &&
        ((link.annotationId && other.annotationId === link.annotationId) ||
          (link.pageNumber !== null && other.pageNumber === link.pageNumber))
      );
    });

    if (directMatches.length > 0) {
      for (const rel of directMatches) {
        this.studyLink.removeRelation(rel.id);
      }
      return;
    }

    // 2. Otherwise remove the connecting graph edge between video node and PDF node
    const seedNodeIds = source.nodeId
      ? [source.nodeId]
      : source.annotationId
        ? this.studyLink.findNodesForAnnotation(source.annotationId).map((n) => n.id)
        : [];
    const matchingEdges = this.studyLink.edges().filter(
      (e) =>
        (seedNodeIds.includes(e.fromNodeId) && e.toNodeId === link.nodeId) ||
        (seedNodeIds.includes(e.toNodeId) && e.fromNodeId === link.nodeId),
    );
    if (matchingEdges.length > 0) {
      for (const edge of matchingEdges) {
        try {
          await firstValueFrom(this.graphApi.deleteEdge(edge.id));
        } catch {
          // Ignore
        }
      }
      const removedIds = new Set(matchingEdges.map((e) => e.id));
      this.studyLink.setGraphSnapshot(
        this.studyLink.nodes(),
        this.studyLink.edges().filter((e) => !removedIds.has(e.id)),
      );
      this.studyLink.triggerGraphRefresh();
    }
  }

  getSubtitleAround(sec: number): string {
    const segs = this.transcriptSegments();
    if (segs.length === 0) return '';
    const matching = segs.filter(
      (s) => s.endSec >= Math.max(0, sec - 3) && s.startSec <= sec + 5,
    );
    if (matching.length === 0) return '';
    const joined = matching
      .map((s) => s.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return joined.length > 160 ? `${joined.slice(0, 157)}…` : joined;
  }

  // --- Video Concept Nodes & Cross-Links ---
  createNodeAtCurrentTime(): void {
    const sec = this.getLiveCurrentSec();
    this.pauseActiveVideo();
    const sub = this.getSubtitleAround(sec);
    const label = sub
      ? sub.slice(0, 68)
      : `${this.videoContent().title || 'Video'} (${formatTimestamp(sec)})`;

    this.createNodeRequested.emit({
      sourceBlockId: this.block.id,
      sourceAnnotationId: null,
      sourceTimestampSec: sec,
      suggestedLabel: label,
      suggestedSummary: sub || `Momento ${formatTimestamp(sec)} del video`,
    });
  }

  emitNodeFromAnnotation(ann: TextAnnotation): void {
    const startSec = ann.noteFormatJson?.videoStartSec ?? this.getLiveCurrentSec();
    const endSec = ann.noteFormatJson?.videoEndSec ?? null;
    const plain = stripNoteFormatting(ann.noteText).trim();
    this.createNodeRequested.emit({
      sourceBlockId: this.block.id,
      sourceAnnotationId: ann.id,
      sourceTimestampSec: startSec,
      sourceEndSec: endSec,
      suggestedLabel: plain.slice(0, 72) || `Video ${formatTimestamp(startSec)}`,
      suggestedSummary: plain,
    });
  }

  formatEndpointLabel(kind: ResolvedRelationTarget['endpoint']['kind']): string {
    return formatEndpointKindLabel(kind);
  }

  getResolvedRelationsForAnn(ann: TextAnnotation): ResolvedRelationTarget[] {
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

  navigateToDirectEndpoint(
    endpoint: ResolvedRelationTarget['endpoint'],
    relationLabel: string | null,
    relationId: string,
    event: Event,
  ): void {
    event.stopPropagation();
    this.studyLink.navigateToTarget({
      relationId,
      endpoint,
      relationLabel,
      priority: 1,
    });
  }

  relateCurrentTimeToPdf(): void {
    const sec = this.getLiveCurrentSec();
    const sub = this.getSubtitleAround(sec);
    this.studyLink.openCrossLinkDialog({
      sourceKind: 'video',
      sourceEndpointKind: 'video_moment',
      sourceBlockId: this.block.id,
      sourceAnnotationId: null,
      sourceTimestampSec: sec,
      suggestedLabel: sub ? sub.slice(0, 72) : `Video ${formatTimestamp(sec)}`,
      suggestedSummary: sub,
    });
  }

  relateAnnotationToPdf(ann: TextAnnotation): void {
    const startSec = ann.noteFormatJson?.videoStartSec ?? 0;
    const endSec = ann.noteFormatJson?.videoEndSec ?? null;
    const plain = stripNoteFormatting(ann.noteText).trim();
    this.studyLink.openCrossLinkDialog({
      sourceKind: 'video',
      sourceEndpointKind: classifyAnnotationEndpointKind(ann),
      sourceBlockId: this.block.id,
      sourceAnnotationId: ann.id,
      sourceTimestampSec: startSec,
      sourceEndSec: endSec,
      suggestedLabel: plain.slice(0, 72) || `Video ${formatTimestamp(startSec)}`,
      suggestedSummary: plain,
    });
  }

  relateCheckpointToPdf(cp: VideoCheckpoint): void {
    this.studyLink.openCrossLinkDialog({
      sourceKind: 'video',
      sourceBlockId: this.block.id,
      sourceAnnotationId: null,
      sourceTimestampSec: cp.timestampSec,
      suggestedLabel: cp.prompt.slice(0, 72),
      suggestedSummary: cp.prompt,
    });
  }

  relateVideoNodeToPdf(node: ConceptNode): void {
    this.studyLink.openCrossLinkDialog({
      sourceKind: 'video',
      sourceBlockId: this.block.id,
      sourceAnnotationId: node.sourceAnnotationId,
      sourceTimestampSec: node.styleJson?.sourceTimestampSec ?? 0,
      suggestedLabel: node.label,
      suggestedSummary: node.summary ?? '',
    });
  }

  // --- Video Notes & Free Texts Composer / Editor ---
  openOverlayComposer(kind: 'note' | 'free_text'): void {
    if (this.showCreator()) {
      this.cancelCheckpointForm();
    }
    const sec = this.getLiveCurrentSec();
    this.pauseActiveVideo();
    this.composerKind.set(kind);
    this.composerStartText.set(formatTimestamp(sec));
    this.composerEndText.set(formatTimestamp(sec + 10));
    const sub = this.getSubtitleAround(sec);
    this.composerText.set(sub || '');
  }

  applySuggestedDuration(seconds: number): void {
    const start = parseTimeStringToSeconds(this.composerStartText());
    this.composerEndText.set(formatTimestamp(start + seconds));
  }

  applySubtitleSuggestionToComposer(): void {
    const sub = this.subtitleSuggestionAtComposer();
    if (sub) {
      this.composerText.set(sub);
    }
  }

  saveComposerAnnotation(andCreateNode: boolean): void {
    const kind = this.composerKind();
    const raw = this.composerText().trim();
    if (!kind || !this.hasPlainContent(raw)) return;

    const startSec = parseTimeStringToSeconds(this.composerStartText());
    const rawEnd = parseTimeStringToSeconds(this.composerEndText());
    const endSec = rawEnd >= startSec ? rawEnd : startSec + 10;

    const countOffset = (this.annotations().length % 5) * 0.05;
    const noteFormatJson: NoteFormatConfig = {
      kind,
      isFreeNote: true,
      fontSize: this.composerFontSize(),
      ...(kind === 'free_text' ? { bgColorHex: this.composerFreeTextBg() } : {}),
      notePos: { x: Number((0.06 + countOffset).toFixed(3)), y: Number((0.1 + countOffset).toFixed(3)) },
      videoStartSec: startSec,
      videoEndSec: endSec,
    };

    this.savingAnnotation.set(true);
    this.annotationApi
      .createAnnotation(this.block.id, {
        annotationType: 'note',
        colorHex: kind === 'free_text' ? (this.composerFreeTextBg() ?? '#FEF08A') : this.composerColorHex(),
        noteText: raw,
        groupTitle: this.composerGroupTitle().trim() || null,
        noteFormatJson,
      })
      .subscribe({
        next: (created) => {
          this.pushVideoUndo({
            kind: 'create_annotation',
            annotation: this.cloneObj(created),
            label: kind === 'free_text' ? 'crear texto libre en video' : 'crear nota en video',
          });
          this.setAnnotationsAndBroadcast([...this.annotations(), created]);
          this.selectedAnnotationId.set(created.id);
          this.selectedTrayIds.set(new Set([created.id]));
          this.expandedNoteId.set(created.id);
          this.composerKind.set(null);
          this.composerText.set('');
          this.savingAnnotation.set(false);
          if (andCreateNode) {
            this.emitNodeFromAnnotation(created);
          }
        },
        error: () => {
          this.savingAnnotation.set(false);
          this.creatorError.set('No se pudo guardar la anotación del video.');
        },
      });
  }

  getOverlayPos(ann: TextAnnotation): { x: number; y: number } {
    if (ann.noteFormatJson?.notePos) {
      return ann.noteFormatJson.notePos;
    }
    const r = ann.rectsJson?.[0];
    return { x: r?.x ?? 0.08, y: r?.y ?? 0.14 };
  }

  startDraggingOverlay(event: MouseEvent, ann: TextAnnotation): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.overlayDragState = {
      ann: this.cloneObj(ann),
      startX: event.clientX,
      startY: event.clientY,
      origPos: { ...this.getOverlayPos(ann) },
      moved: false,
    };
  }

  startResizingOverlay(event: MouseEvent, ann: TextAnnotation): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const el = (event.currentTarget as HTMLElement).closest('.yt-free-text-box, .yt-floating-note') as HTMLElement | null;
    const stage = this.videoStageRef?.nativeElement;
    if (!el || !stage) return;
    const sr = stage.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    if (sr.width <= 0 || sr.height <= 0) return;

    this.expandedNoteId.set(ann.id);
    this.overlayResizeState = {
      ann: this.cloneObj(ann),
      startX: event.clientX,
      startY: event.clientY,
      origW: ann.noteFormatJson?.boxWidth ?? er.width / sr.width,
      origH: ann.noteFormatJson?.boxHeight ?? er.height / sr.height,
      moved: false,
    };
  }

  onOverlayClick(event: MouseEvent, ann: TextAnnotation): void {
    event.stopPropagation();
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.studyLink.focusAnnotation(ann.id);
  }

  onOverlayDblClick(event: MouseEvent, ann: TextAnnotation): void {
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const targets = this.studyLink.getResolvedTargetsForAnnotation(ann);
    if (targets.length > 0) {
      this.studyLink.navigateToTarget(targets[0]);
    } else {
      this.startEditAnnotation(ann);
    }
  }

  toggleNoteExpanded(ann: TextAnnotation, event: Event): void {
    event.stopPropagation();
    this.expandedNoteId.set(this.expandedNoteId() === ann.id ? null : ann.id);
  }

  startEditAnnotation(ann: TextAnnotation): void {
    this.editingAnnotationId.set(ann.id);
    this.expandedNoteId.set(ann.id);
    this.selectedAnnotationId.set(ann.id);
    this.editingNoteText.set(ann.noteText ?? '');
    const startSec = ann.noteFormatJson?.videoStartSec ?? 0;
    const endSec = ann.noteFormatJson?.videoEndSec ?? startSec + 10;
    this.editingStartText.set(formatTimestamp(startSec));
    this.editingEndText.set(formatTimestamp(endSec));
    this.editingColorHex.set(ann.colorHex || '#FEF08A');
    this.editingFreeTextBg.set(ann.noteFormatJson?.bgColorHex ?? null);
    this.editingFontSize.set(ann.noteFormatJson?.fontSize ?? 'md');
    this.seekToSecond(startSec);
  }

  cancelEditAnnotation(): void {
    this.editingAnnotationId.set(null);
  }

  setEditingEndFromCurrent(): void {
    this.editingEndText.set(formatTimestamp(this.getLiveCurrentSec()));
  }

  saveEditedAnnotation(ann: TextAnnotation): void {
    const nextText = this.editingNoteText().trim();
    if (!this.hasPlainContent(nextText)) return;
    const startSec = parseTimeStringToSeconds(this.editingStartText());
    const rawEnd = parseTimeStringToSeconds(this.editingEndText());
    const endSec = rawEnd >= startSec ? rawEnd : startSec + 10;
    const isFreeText = ann.noteFormatJson?.kind === 'free_text';

    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      fontSize: this.editingFontSize(),
      ...(isFreeText ? { bgColorHex: this.editingFreeTextBg() } : {}),
      videoStartSec: startSec,
      videoEndSec: endSec,
    };

    this.persistAnnotationPatch(
      ann,
      {
        noteText: nextText,
        colorHex: isFreeText ? (this.editingFreeTextBg() ?? ann.colorHex) : this.editingColorHex(),
        noteFormatJson: nextFormat,
      },
      'editar anotación del video',
      true,
    );
    this.editingAnnotationId.set(null);
  }

  adjustFontSize(ann: TextAnnotation, delta: number): void {
    const cur = ann.noteFormatJson?.fontSizePx ?? 14;
    const nextPx = Math.max(10, Math.min(36, cur + delta));
    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      fontSizePx: nextPx,
    };
    this.persistAnnotationPatch(ann, { noteFormatJson: nextFormat }, 'tamaño de letra en video');
  }

  toggleNoteVsFreeText(ann: TextAnnotation): void {
    const nextKind: 'note' | 'free_text' =
      ann.noteFormatJson?.kind === 'free_text' ? 'note' : 'free_text';
    const nextFormat: NoteFormatConfig = {
      ...(ann.noteFormatJson ?? {}),
      kind: nextKind,
    };
    this.persistAnnotationPatch(ann, { noteFormatJson: nextFormat }, 'cambiar tipo de anotación');
  }

  assignAnnotationGroup(ann: TextAnnotation, group: string): void {
    this.persistAnnotationPatch(ann, { groupTitle: group.trim() || null }, 'asignar subgrupo');
  }

  private persistAnnotationPatch(
    beforeAnn: TextAnnotation,
    patch: Parameters<AnnotationApiService['updateAnnotation']>[1],
    undoLabel: string,
    syncLinkedNodes = false,
  ): void {
    const before = this.cloneObj(beforeAnn);
    this.annotationApi.updateAnnotation(beforeAnn.id, patch).subscribe({
      next: (saved) => {
        this.pushVideoUndo({ kind: 'update_annotation', before, label: undoLabel });
        this.setAnnotationsAndBroadcast(
          this.annotations().map((a) => (a.id === saved.id ? saved : a)),
        );
        if (syncLinkedNodes && saved.noteText) {
          const linkedNodes = this.studyLink.findNodesForAnnotation(saved.id);
          const plain = stripNoteFormatting(saved.noteText).trim();
          for (const node of linkedNodes) {
            this.graphApi
              .updateNode(node.id, {
                summary: plain,
                styleJson: {
                  ...(node.styleJson ?? {}),
                  sourceKind: 'video',
                  sourceTimestampSec: saved.noteFormatJson?.videoStartSec ?? node.styleJson?.sourceTimestampSec ?? 0,
                  sourceEndSec: saved.noteFormatJson?.videoEndSec ?? null,
                },
              })
              .subscribe({
                next: (updatedNode) => this.studyLink.notifyNodeUpdated(updatedNode),
              });
          }
        }
      },
      error: () => {
        this.creatorError.set('No se pudo actualizar la anotación.');
      },
    });
  }

  async requestDeleteAnnotation(ann: TextAnnotation): Promise<void> {
    const linked = this.studyLink.findNodesForAnnotation(ann.id);
    let nodeIdsToDelete: string[] = [];
    if (linked.length > 0) {
      const res = await this.dialog.checklist({
        title: 'Esta anotación tiene conceptos vinculados',
        message: `Hay ${linked.length} concepto(s) en el mapa vinculados a esta anotación del video. Elige qué deseas eliminar:`,
        items: linked.map((n) => ({
          id: n.id,
          label: `Concepto «${n.label}»`,
          subtitle: 'En el mapa de conceptos',
          checked: false,
        })),
        confirmLabel: 'Eliminar selección',
        onlyPrimaryLabel: 'Solo esta anotación',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!res.confirmed) return;
      nodeIdsToDelete = res.selectedIds;
    }

    for (const nodeId of nodeIdsToDelete) {
      this.graphApi.deleteNode(nodeId).subscribe({
        next: () => this.studyLink.notifyNodeDeleted(nodeId),
      });
    }

    const snapshot = this.cloneObj(ann);
    this.annotationApi.deleteAnnotation(ann.id).subscribe({
      next: () => {
        this.pushVideoUndo({
          kind: 'delete_annotations',
          deleted: [snapshot],
          label: 'eliminar anotación del video',
        });
        this.setAnnotationsAndBroadcast(this.annotations().filter((a) => a.id !== ann.id));
        if (this.selectedAnnotationId() === ann.id) {
          this.selectedAnnotationId.set(null);
        }
        const nextSel = new Set(this.selectedTrayIds());
        nextSel.delete(ann.id);
        this.selectedTrayIds.set(nextSel);
      },
    });
  }

  // --- Video Tray Interaction (Same as PDF!) ---
  setTrayGroupBy(mode: VideoTrayGroupBy): void {
    this.trayGroupBy.set(mode);
    this.activeGroupFilter.set('__all__');
  }

  onTrayItemClick(event: MouseEvent, ann: TextAnnotation): void {
    event.stopPropagation();
    const list = this.filteredTrayAnnotations();
    if (event.shiftKey && this.lastTrayAnchorId()) {
      const a = list.findIndex((x) => x.id === this.lastTrayAnchorId());
      const b = list.findIndex((x) => x.id === ann.id);
      if (a >= 0 && b >= 0) {
        const [start, end] = a < b ? [a, b] : [b, a];
        const next = new Set(this.selectedTrayIds());
        for (let i = start; i <= end; i += 1) next.add(list[i].id);
        this.selectedTrayIds.set(next);
        this.selectedAnnotationId.set(ann.id);
        this.studyLink.focusAnnotation(ann.id);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(this.selectedTrayIds());
      if (next.has(ann.id)) next.delete(ann.id);
      else next.add(ann.id);
      this.selectedTrayIds.set(next);
      this.lastTrayAnchorId.set(ann.id);
      this.selectedAnnotationId.set(next.has(ann.id) ? ann.id : null);
      this.studyLink.focusAnnotation(next.has(ann.id) ? ann.id : null);
      return;
    }
    this.selectedTrayIds.set(new Set([ann.id]));
    this.lastTrayAnchorId.set(ann.id);
    this.selectedAnnotationId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);
  }

  onTrayItemDblClick(event: MouseEvent, ann: TextAnnotation): void {
    event.stopPropagation();
    this.jumpToVideoAnnotation(ann);
  }

  jumpToVideoAnnotation(ann: TextAnnotation): void {
    const startSec = ann.noteFormatJson?.videoStartSec ?? 0;
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.expandedNoteId.set(ann.id);
    this.studyLink.focusAnnotation(ann.id);
    this.seekToSecond(startSec);
    this.videoStageRef?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  jumpToLinkedNode(ann: TextAnnotation): void {
    const linked = this.studyLink.findNodesForAnnotation(ann.id);
    if (linked.length > 0) {
      this.studyLink.requestJumpToGraphNode(linked[0].id, ann.id);
    }
  }

  onVideoNodeClick(event: MouseEvent, node: ConceptNode): void {
    event.stopPropagation();
    this.studyLink.focusNode(node);
  }

  onVideoNodeDblClick(event: MouseEvent, node: ConceptNode): void {
    event.stopPropagation();
    this.studyLink.focusNode(node);
    this.seekToSecond(node.styleJson?.sourceTimestampSec ?? 0);
  }

  onVideoNodeContextMenu(event: MouseEvent, node: ConceptNode): void {
    event.preventDefault();
    event.stopPropagation();
    this.studyLink.focusNode(node);
    this.contextMenu.set({
      x: event.clientX,
      y: event.clientY,
      annotations: [],
      node,
    });
  }

  onAnnotationContextMenu(event: MouseEvent, ann: TextAnnotation): void {
    event.preventDefault();
    event.stopPropagation();
    const curSel = this.selectedTrayIds();
    if (curSel.size > 1 && curSel.has(ann.id)) {
      const bulk = this.annotations().filter((a) => curSel.has(a.id));
      this.contextMenu.set({
        x: event.clientX,
        y: event.clientY,
        annotations: bulk,
        bulkSelection: true,
      });
      return;
    }
    this.selectedAnnotationId.set(ann.id);
    this.selectedTrayIds.set(new Set([ann.id]));
    this.studyLink.focusAnnotation(ann.id);
    this.contextMenu.set({
      x: event.clientX,
      y: event.clientY,
      annotations: [ann],
    });
  }

  closeContextMenu(): void {
    this.contextMenu.set(null);
  }

  clearTraySelection(): void {
    if (this.suppressNextTrayClear) return;
    this.selectedTrayIds.set(new Set());
    this.selectedAnnotationId.set(null);
    this.lastTrayAnchorId.set(null);
  }

  onTrayMarqueeMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      !target ||
      target.closest(
        '.video-ann-card, .video-summary-row, .video-node-pill, button, input, select, textarea, a',
      )
    ) {
      return;
    }
    this.trayMarqueeState = {
      startX: event.clientX,
      startY: event.clientY,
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
    let lastHit: string | null = null;
    bodyEl.querySelectorAll<HTMLElement>('[data-video-ann-id]').forEach((el) => {
      const id = el.dataset['videoAnnId'];
      if (!id) return;
      const r = el.getBoundingClientRect();
      if (r.left <= right && r.right >= left && r.top <= bottom && r.bottom >= top) {
        nextIds.add(id);
        lastHit = id;
      }
    });
    this.selectedTrayIds.set(nextIds);
    this.selectedAnnotationId.set(lastHit);
    this.lastTrayAnchorId.set(lastHit);
  }

  async promptNewSubgroup(): Promise<void> {
    const name = await this.dialog.prompt({
      title: 'Nuevo subgrupo',
      message: 'Escribe un título para este subgrupo de anotaciones del video:',
      placeholder: 'Ej. Conceptos clave, Ejemplos, Dudas…',
      confirmLabel: 'Crear',
    });
    if (!name) return;
    if (!this.customGroups().includes(name)) {
      this.savedEmptyGroups.set([...this.savedEmptyGroups(), name]);
      this.saveVideoTrayPrefs();
    }
    this.activeGroupFilter.set(name);
  }

  async createSubgroupFromSelection(): Promise<void> {
    const ids = this.selectedTrayIds();
    const selected = this.annotations().filter((a) => ids.has(a.id));
    if (selected.length === 0) return;
    const name = await this.dialog.prompt({
      title: 'Crear subgrupo con seleccionadas',
      message: `Nombre para el nuevo subgrupo con ${selected.length} anotación(es):`,
      placeholder: 'Ej. Resumen, Ejemplos…',
      confirmLabel: 'Crear y agregar',
    });
    if (!name) return;
    if (!this.customGroups().includes(name)) {
      this.savedEmptyGroups.set([...this.savedEmptyGroups(), name]);
    }
    this.pushVideoUndo({
      kind: 'batch_update_annotations',
      beforeList: selected.map((a) => this.cloneObj(a)),
      label: `crear subgrupo "${name}"`,
    });
    for (const ann of selected) {
      this.annotationApi.updateAnnotation(ann.id, { groupTitle: name }).subscribe({
        next: (saved) => {
          this.setAnnotationsAndBroadcast(
            this.annotations().map((a) => (a.id === saved.id ? saved : a)),
          );
        },
      });
    }
    this.trayGroupBy.set('custom');
    this.activeGroupFilter.set(name);
    this.clearTraySelection();
    this.saveVideoTrayPrefs();
  }

  async deleteSelectedTrayItems(): Promise<void> {
    const ids = this.selectedTrayIds();
    const selected = this.annotations().filter((a) => ids.has(a.id));
    if (selected.length === 0) return;
    if (selected.length === 1) {
      await this.requestDeleteAnnotation(selected[0]);
      return;
    }
    const totalAnns = this.annotations().length;
    const deletingAll = totalAnns > 0 && selected.length >= totalAnns;
    const ok = await this.dialog.confirm({
      title: deletingAll
        ? `Eliminar todas las anotaciones del video (${selected.length})`
        : 'Eliminar anotaciones seleccionadas',
      message: deletingAll
        ? `¿Seguro que quieres eliminar todas las anotaciones (${selected.length}) de este video?`
        : `¿Seguro que quieres eliminar ${selected.length} anotaciones de este video?`,
      confirmLabel: deletingAll ? `Eliminar todas (${selected.length})` : `Eliminar (${selected.length})`,
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;

    this.pushVideoUndo({
      kind: 'delete_annotations',
      deleted: selected.map((a) => this.cloneObj(a)),
      label: `eliminar ${selected.length} anotaciones`,
    });
    for (const ann of selected) {
      this.annotationApi.deleteAnnotation(ann.id).subscribe({
        next: () => {
          this.setAnnotationsAndBroadcast(this.annotations().filter((a) => a.id !== ann.id));
        },
      });
    }
    this.clearTraySelection();
  }

  hasResizedCards(): boolean {
    return Object.keys(this.cardSizes()).length > 0;
  }

  captureCardResize(event: MouseEvent, annId: string): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el || (!el.style.width && !el.style.height)) return;
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    this.cardSizes.set({ ...this.cardSizes(), [annId]: { w, h } });
    this.saveVideoTrayPrefs();
  }

  startResizingTrayHeight(event: MouseEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const bodyEl = this.trayScrollBodyRef?.nativeElement;
    this.trayHeightResizeState = {
      startY: event.clientY,
      origH: this.trayBodyHeightPx() ?? Math.max(160, Math.round(bodyEl?.offsetHeight ?? 260)),
      moved: false,
    };
  }

  fitAllTraySizes(): void {
    this.trayBodyHeightPx.set(null);
    this.cardSizes.set({});
    this.trayScrollBodyRef?.nativeElement
      .querySelectorAll<HTMLElement>('.video-ann-card')
      .forEach((c) => {
        c.style.width = '';
        c.style.height = '';
      });
    this.saveVideoTrayPrefs();
  }

  setTraySortMode(mode: 'time' | 'alpha_asc' | 'alpha_desc' | 'custom'): void {
    if (mode === 'custom' && this.customTrayOrder().length === 0) {
      this.customTrayOrder.set(this.traySortedAnnotations().map((a) => a.id));
    }
    this.traySortMode.set(mode);
    this.saveVideoTrayPrefs();
  }

  toggleAlphabeticalSort(): void {
    const next = this.traySortMode() === 'alpha_asc' ? 'alpha_desc' : 'alpha_asc';
    this.setTraySortMode(next);
  }

  onTrayDragStart(event: DragEvent, annId: string): void {
    this.draggingTrayAnnId.set(annId);
    event.dataTransfer?.setData('text/plain', annId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  onTrayDragOver(event: DragEvent, targetId: string, vertical: boolean): void {
    const sourceId = this.draggingTrayAnnId();
    if (!sourceId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (sourceId === targetId) {
      this.dragOverTrayAnnId.set(null);
      return;
    }
    const el = event.currentTarget as HTMLElement | null;
    if (el) {
      const rect = el.getBoundingClientRect();
      const side: 'before' | 'after' = vertical
        ? event.clientY >= rect.top + rect.height / 2
          ? 'after'
          : 'before'
        : event.clientX >= rect.left + rect.width / 2
          ? 'after'
          : 'before';
      this.dragOverTraySide.set(side);
    }
    this.dragOverTrayAnnId.set(targetId);
  }

  onTrayDragLeave(event: DragEvent, targetId: string): void {
    const current = event.currentTarget as HTMLElement | null;
    const related = event.relatedTarget as Node | null;
    if (current && related && current.contains(related)) return;
    if (this.dragOverTrayAnnId() === targetId) {
      this.dragOverTrayAnnId.set(null);
    }
  }

  onTrayDrop(event: DragEvent, targetId: string, vertical: boolean): void {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = this.draggingTrayAnnId();
    let side = this.dragOverTraySide();
    const el = event.currentTarget as HTMLElement | null;
    if (el) {
      const rect = el.getBoundingClientRect();
      side = vertical
        ? event.clientY >= rect.top + rect.height / 2
          ? 'after'
          : 'before'
        : event.clientX >= rect.left + rect.width / 2
          ? 'after'
          : 'before';
    }
    this.draggingTrayAnnId.set(null);
    this.dragOverTrayAnnId.set(null);
    if (!sourceId || sourceId === targetId) return;
    this.applyVideoTrayReorder(sourceId, targetId, side);
  }

  onTrayContainerDragOver(event: DragEvent, vertical: boolean): void {
    const sourceId = this.draggingTrayAnnId();
    if (!sourceId) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    const container = event.currentTarget as HTMLElement | null;
    if (!container) return;
    const resolved = this.resolveVideoTrayDropFromPoint(
      container,
      event.clientX,
      event.clientY,
      sourceId,
      vertical,
    );
    if (!resolved) {
      this.dragOverTrayAnnId.set(null);
      return;
    }
    this.dragOverTrayAnnId.set(resolved.targetId);
    this.dragOverTraySide.set(resolved.side);
  }

  onTrayContainerDrop(event: DragEvent, vertical: boolean): void {
    const sourceId = this.draggingTrayAnnId();
    if (!sourceId) return;
    event.preventDefault();
    const container = event.currentTarget as HTMLElement | null;
    const resolved = container
      ? this.resolveVideoTrayDropFromPoint(
          container,
          event.clientX,
          event.clientY,
          sourceId,
          vertical,
        )
      : null;
    const fallbackTarget = this.dragOverTrayAnnId();
    const fallbackSide = this.dragOverTraySide();
    this.draggingTrayAnnId.set(null);
    this.dragOverTrayAnnId.set(null);

    const targetId = resolved?.targetId ?? fallbackTarget;
    const side = resolved?.side ?? fallbackSide;
    if (!targetId || targetId === sourceId) return;
    this.applyVideoTrayReorder(sourceId, targetId, side);
  }

  private resolveVideoTrayDropFromPoint(
    container: HTMLElement,
    clientX: number,
    clientY: number,
    sourceId: string,
    vertical: boolean,
  ): { targetId: string; side: 'before' | 'after' } | null {
    const items: Array<{ id: string; rect: DOMRect }> = [];
    container.querySelectorAll<HTMLElement>('[data-video-ann-id]').forEach((el) => {
      const id = el.dataset['videoAnnId'];
      if (!id) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      items.push({ id, rect });
    });
    if (items.length === 0) return null;

    if (vertical) {
      items.sort((a, b) => a.rect.top - b.rect.top);
      for (const it of items) {
        if (clientY < it.rect.top + it.rect.height / 2) {
          return it.id === sourceId ? null : { targetId: it.id, side: 'before' };
        }
      }
      const last = items[items.length - 1];
      return last.id === sourceId ? null : { targetId: last.id, side: 'after' };
    }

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
      if (clientX < it.rect.left + it.rect.width / 2) {
        return it.id === sourceId ? null : { targetId: it.id, side: 'before' };
      }
    }
    const last = rowItems[rowItems.length - 1];
    return last.id === sourceId ? null : { targetId: last.id, side: 'after' };
  }

  private applyVideoTrayReorder(
    sourceId: string,
    targetId: string,
    side: 'before' | 'after',
  ): void {
    const ids = this.traySortedAnnotations().map((a) => a.id);
    const fromIdx = ids.indexOf(sourceId);
    if (fromIdx < 0) return;
    ids.splice(fromIdx, 1);
    const targetIdx = ids.indexOf(targetId);
    if (targetIdx < 0) return;
    const insertIdx = side === 'after' ? targetIdx + 1 : targetIdx;
    ids.splice(insertIdx, 0, sourceId);
    this.customTrayOrder.set(ids);
    this.traySortMode.set('custom');
    this.saveVideoTrayPrefs();
  }

  onTrayDragEnd(): void {
    this.draggingTrayAnnId.set(null);
    this.dragOverTrayAnnId.set(null);
  }

  private compareVideoAnnByTime(a: TextAnnotation, b: TextAnnotation): number {
    const sa = a.noteFormatJson?.videoStartSec ?? 0;
    const sb = b.noteFormatJson?.videoStartSec ?? 0;
    return sa !== sb ? sa - sb : a.id.localeCompare(b.id, undefined, { numeric: true });
  }

  private compareVideoAnnAlpha(a: TextAnnotation, b: TextAnnotation): number {
    const rawA = stripNoteFormatting(a.noteText).replace(/\s+/g, ' ').trim();
    const rawB = stripNoteFormatting(b.noteText).replace(/\s+/g, ' ').trim();
    const ta = rawA.replace(/^[\s"'«»“”‘’¿¡:;.,!?()\[\]{}•·\-–—]+/, '').trim() || rawA;
    const tb = rawB.replace(/^[\s"'«»“”‘’¿¡:;.,!?()\[\]{}•·\-–—]+/, '').trim() || rawB;
    if (!ta && !tb) return 0;
    if (!ta) return 1;
    if (!tb) return -1;
    return ta.localeCompare(tb, 'es', { sensitivity: 'base', numeric: true });
  }

  private loadVideoTrayPrefs(): void {
    try {
      const raw = localStorage.getItem(`nodaria_video_prefs_${this.block.id}`);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (typeof p.trayBodyHeightPx === 'number') this.trayBodyHeightPx.set(p.trayBodyHeightPx);
      if (p.cardSizes && typeof p.cardSizes === 'object') this.cardSizes.set(p.cardSizes);
      if (Array.isArray(p.savedEmptyGroups)) this.savedEmptyGroups.set(p.savedEmptyGroups);
      if (Array.isArray(p.customTrayOrder)) {
        this.customTrayOrder.set(
          p.customTrayOrder.filter((s: unknown): s is string => typeof s === 'string'),
        );
      }
      if (typeof p.showChaptersIndex === 'boolean') {
        this.showChaptersIndex.set(p.showChaptersIndex);
        this.hasExplicitChaptersVisibilityPref = true;
      }
      if (
        p.traySortMode === 'time' ||
        p.traySortMode === 'alpha_asc' ||
        p.traySortMode === 'alpha_desc' ||
        p.traySortMode === 'custom'
      ) {
        this.traySortMode.set(p.traySortMode);
      }
    } catch {
      // Ignore
    }
  }

  private saveVideoTrayPrefs(): void {
    try {
      localStorage.setItem(
        `nodaria_video_prefs_${this.block.id}`,
        JSON.stringify({
          trayBodyHeightPx: this.trayBodyHeightPx(),
          cardSizes: this.cardSizes(),
          savedEmptyGroups: this.savedEmptyGroups(),
          traySortMode: this.traySortMode(),
          customTrayOrder: this.customTrayOrder(),
          showChaptersIndex: this.showChaptersIndex(),
        }),
      );
    } catch {
      // Ignore
    }
  }

  // --- Checkpoints Create, Edit & Delete ---
  toggleCreator(): void {
    if (this.showCreator() && !this.editingCheckpointId()) {
      this.cancelCheckpointForm();
      return;
    }
    this.composerKind.set(null);
    const sec = this.getLiveCurrentSec();
    this.pauseActiveVideo();
    this.editingCheckpointId.set(null);
    this.newTimestampText.set(formatTimestamp(sec));
    this.newQuestionType.set('multiple_choice');
    this.newPrompt.set('');
    this.newOptions.set(['', '']);
    this.newCorrectIndex.set(0);
    this.newReferenceAnswer.set('');
    this.newExplanation.set('');
    this.creatorError.set(null);
    this.showCreator.set(true);
    setTimeout(() => {
      this.checkpointComposerRef?.nativeElement.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }, 30);
  }

  startEditCheckpoint(cp: VideoCheckpoint): void {
    this.composerKind.set(null);
    this.pauseActiveVideo();
    this.editingCheckpointId.set(cp.id);
    this.newTimestampText.set(formatTimestamp(cp.timestampSec));
    this.newQuestionType.set(cp.questionType);
    this.newPrompt.set(cp.prompt);
    this.newOptions.set(cp.options && cp.options.length >= 2 ? [...cp.options] : ['', '']);
    this.newCorrectIndex.set(cp.correctOptionIndex ?? 0);
    this.newReferenceAnswer.set(cp.referenceAnswer ?? '');
    this.newExplanation.set(cp.explanation ?? '');
    this.creatorError.set(null);
    this.showCreator.set(true);
    setTimeout(() => {
      this.checkpointComposerRef?.nativeElement.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }, 30);
  }

  cancelCheckpointForm(): void {
    this.showCreator.set(false);
    this.editingCheckpointId.set(null);
    this.creatorError.set(null);
  }

  captureCurrentSecond(): void {
    this.newTimestampText.set(formatTimestamp(this.getLiveCurrentSec()));
  }

  addOption(): void {
    this.newOptions.set([...this.newOptions(), '']);
  }

  removeOption(idx: number): void {
    const next = this.newOptions().filter((_, i) => i !== idx);
    this.newOptions.set(next);
    if (this.newCorrectIndex() >= next.length) {
      this.newCorrectIndex.set(0);
    }
  }

  updateOptionText(idx: number, value: string): void {
    const next = [...this.newOptions()];
    next[idx] = value;
    this.newOptions.set(next);
  }

  saveCheckpointForm(): void {
    const prompt = this.newPrompt().trim();
    if (!prompt) {
      this.creatorError.set('Escribe una pregunta antes de guardar.');
      return;
    }

    const timestampSec = parseTimeStringToSeconds(this.newTimestampText());
    const questionType = this.newQuestionType();
    let options: string[] | undefined;
    let correctOptionIndex: number | undefined;

    if (questionType === 'multiple_choice') {
      options = this.newOptions()
        .map((o) => o.trim())
        .filter((o) => o.length > 0);
      if (options.length < 2) {
        this.creatorError.set('Agrega al menos 2 opciones válidas.');
        return;
      }
      correctOptionIndex = Math.min(this.newCorrectIndex(), options.length - 1);
    }

    const payload = {
      timestampSec,
      questionType,
      prompt,
      ...(questionType === 'multiple_choice' ? { options, correctOptionIndex } : {}),
      ...(questionType === 'text_input'
        ? { referenceAnswer: this.newReferenceAnswer().trim() || null }
        : {}),
      explanation: this.newExplanation().trim() || null,
    };

    this.savingCheckpoint.set(true);
    this.creatorError.set(null);

    const editId = this.editingCheckpointId();
    if (editId) {
      const existing = this.checkpoints().find((c) => c.id === editId);
      const before = existing ? this.cloneObj(existing) : null;
      this.lessonApi.updateCheckpoint(editId, payload).subscribe({
        next: (updated) => {
          if (before) {
            this.pushVideoUndo({
              kind: 'update_checkpoint',
              before,
              label: 'editar pausa interactiva',
            });
          }
          const nextList = this.checkpoints().map((c) => (c.id === updated.id ? updated : c));
          this.checkpoints.set(nextList);
          this.checkpointsChanged.emit(nextList);
          this.savingCheckpoint.set(false);
          this.cancelCheckpointForm();
        },
        error: () => {
          this.creatorError.set('No se pudo actualizar la pausa interactiva.');
          this.savingCheckpoint.set(false);
        },
      });
      return;
    }

    this.lessonApi.createCheckpoint(this.block.id, payload).subscribe({
      next: (created) => {
        const nextList = [...this.checkpoints(), created];
        this.checkpoints.set(nextList);
        this.checkpointsChanged.emit(nextList);
        this.pushVideoUndo({
          kind: 'create_checkpoint',
          checkpoint: this.cloneObj(created),
          label: 'agregar pausa interactiva',
        });
        this.savingCheckpoint.set(false);
        this.cancelCheckpointForm();
      },
      error: () => {
        this.creatorError.set('No se pudo guardar la pausa interactiva.');
        this.savingCheckpoint.set(false);
      },
    });
  }

  async deleteCheckpoint(cp: VideoCheckpoint): Promise<void> {
    const ok = await this.dialog.confirm({
      title: 'Eliminar pausa interactiva',
      message: `¿Seguro que quieres eliminar la pausa interactiva en ${formatTimestamp(cp.timestampSec)}?`,
      details: cp.prompt ? [`Pregunta: “${cp.prompt.slice(0, 90)}${cp.prompt.length > 90 ? '…' : ''}”`] : undefined,
      confirmLabel: 'Eliminar pausa',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;

    const snapshot = this.cloneObj(cp);
    this.lessonApi.deleteCheckpoint(cp.id).subscribe({
      next: () => {
        this.resolvedCheckpointIds.delete(cp.id);
        this.resolvedVersion.update((v) => v + 1);
        const nextList = this.checkpoints().filter((item) => item.id !== cp.id);
        this.checkpoints.set(nextList);
        this.checkpointsChanged.emit(nextList);
        this.pushVideoUndo({
          kind: 'delete_checkpoint',
          checkpoint: snapshot,
          label: 'eliminar pausa interactiva',
        });
      },
      error: () => {
        this.creatorError.set('No se pudo eliminar la pausa interactiva.');
      },
    });
  }

  // --- Undo History (1-by-1, Pick Specific Action, or Undo All!) ---
  private formatUndoDetail(a: VideoUndoAction): string | undefined {
    if (a.kind === 'create_checkpoint' || a.kind === 'delete_checkpoint') {
      return `${formatTimestamp(a.checkpoint.timestampSec)} · ${a.checkpoint.prompt.slice(0, 30)}`;
    }
    if (a.kind === 'update_checkpoint') {
      return `${formatTimestamp(a.before.timestampSec)} · ${a.before.prompt.slice(0, 30)}`;
    }
    if (a.kind === 'create_annotation') {
      return `${this.formatAnnRange(a.annotation)} · ${this.plainPreview(a.annotation.noteText, 26)}`;
    }
    if (a.kind === 'update_annotation') {
      return `${this.formatAnnRange(a.before)} · ${this.plainPreview(a.before.noteText, 26)}`;
    }
    if (a.kind === 'batch_update_annotations') {
      return `${a.beforeList.length} anotaciones`;
    }
    if (a.kind === 'delete_annotations') {
      return `${a.deleted.length} anotación(es)`;
    }
    if (a.kind === 'update_chapters') {
      return `${a.prevChapters.length} corte(s)`;
    }
    return undefined;
  }

  private pushVideoUndo(action: VideoUndoAction): void {
    const next = [...this.undoStack(), action];
    if (next.length > 50) next.shift();
    this.undoStack.set(next);
    this.studyLink.pushUndoOwner('video');
  }

  async undoLastVideoAction(): Promise<void> {
    const len = this.undoStack().length;
    if (len === 0) return;
    await this.undoVideoActionAt(len - 1);
  }

  async undoAllVideoActions(): Promise<void> {
    if (this.undoBusy() || this.undoStack().length === 0) return;
    this.undoBusy.set(true);
    this.creatorError.set(null);
    try {
      while (this.undoStack().length > 0) {
        const stack = this.undoStack();
        const action = stack[stack.length - 1];
        this.undoStack.set(stack.slice(0, -1));
        this.studyLink.popUndoOwner('video');
        await this.executeVideoUndo(action);
      }
    } catch {
      this.creatorError.set('No se pudieron deshacer todos los cambios del video.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  async undoVideoActionAt(index: number): Promise<void> {
    const stack = this.undoStack();
    if (this.undoBusy() || index < 0 || index >= stack.length) return;
    const action = stack[index];
    this.undoStack.set(stack.filter((_, i) => i !== index));
    this.studyLink.popUndoOwner('video');
    this.undoBusy.set(true);
    this.creatorError.set(null);
    try {
      await this.executeVideoUndo(action);
    } catch {
      this.creatorError.set('No se pudo deshacer el cambio seleccionado.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  private async executeVideoUndo(action: VideoUndoAction): Promise<void> {
    if (action.kind === 'update_chapters') {
      this.persistChapters(action.prevChapters, action.prevCustomized);
      return;
    }

    if (action.kind === 'create_checkpoint') {
      try {
        await firstValueFrom(this.lessonApi.deleteCheckpoint(action.checkpoint.id));
      } catch {
        // Ignore if already deleted
      }
      this.resolvedCheckpointIds.delete(action.checkpoint.id);
      this.resolvedVersion.update((v) => v + 1);
      const nextList = this.checkpoints().filter((c) => c.id !== action.checkpoint.id);
      this.checkpoints.set(nextList);
      this.checkpointsChanged.emit(nextList);
      return;
    }

    if (action.kind === 'update_checkpoint') {
      const cp = action.before;
      const restored = await firstValueFrom(
        this.lessonApi.updateCheckpoint(cp.id, {
          timestampSec: cp.timestampSec,
          questionType: cp.questionType,
          prompt: cp.prompt,
          ...(cp.questionType === 'multiple_choice' && cp.options
            ? { options: cp.options, correctOptionIndex: cp.correctOptionIndex ?? 0 }
            : {}),
          ...(cp.questionType === 'text_input'
            ? { referenceAnswer: cp.referenceAnswer ?? null }
            : {}),
          explanation: cp.explanation ?? null,
        }),
      );
      const nextList = this.checkpoints().map((c) => (c.id === restored.id ? restored : c));
      this.checkpoints.set(nextList);
      this.checkpointsChanged.emit(nextList);
      return;
    }

    if (action.kind === 'delete_checkpoint') {
      const cp = action.checkpoint;
      const recreated = await firstValueFrom(
        this.lessonApi.createCheckpoint(this.block.id, {
          timestampSec: cp.timestampSec,
          questionType: cp.questionType,
          prompt: cp.prompt,
          ...(cp.questionType === 'multiple_choice' && cp.options
            ? { options: cp.options, correctOptionIndex: cp.correctOptionIndex ?? 0 }
            : {}),
          ...(cp.questionType === 'text_input'
            ? { referenceAnswer: cp.referenceAnswer ?? null }
            : {}),
          explanation: cp.explanation ?? null,
        }),
      );
      const nextList = [...this.checkpoints(), recreated];
      this.checkpoints.set(nextList);
      this.checkpointsChanged.emit(nextList);
      return;
    }

    if (action.kind === 'create_annotation') {
      try {
        await firstValueFrom(this.annotationApi.deleteAnnotation(action.annotation.id));
      } catch {
        // Ignore
      }
      this.setAnnotationsAndBroadcast(
        this.annotations().filter((a) => a.id !== action.annotation.id),
      );
      return;
    }

    if (action.kind === 'update_annotation' || action.kind === 'batch_update_annotations') {
      const items = action.kind === 'update_annotation' ? [action.before] : action.beforeList;
      let list = [...this.annotations()];
      for (const b of items) {
        if (!list.some((a) => a.id === b.id)) continue;
        const restored = await firstValueFrom(
          this.annotationApi.updateAnnotation(b.id, {
            colorHex: b.colorHex,
            noteText: b.noteText,
            groupTitle: b.groupTitle ?? null,
            noteFormatJson: b.noteFormatJson ?? null,
          }),
        );
        list = list.map((a) => (a.id === restored.id ? restored : a));
      }
      this.setAnnotationsAndBroadcast(list);
      return;
    }

    if (action.kind === 'delete_annotations') {
      let list = [...this.annotations()];
      for (const old of action.deleted) {
        const recreated = await firstValueFrom(
          this.annotationApi.createAnnotation(this.block.id, {
            annotationType: old.annotationType,
            colorHex: old.colorHex,
            noteText: old.noteText,
            groupTitle: old.groupTitle ?? null,
            noteFormatJson: old.noteFormatJson ?? null,
          }),
        );
        list = [...list, recreated];
      }
      this.setAnnotationsAndBroadcast(list);
    }
  }

  // --- Playback & Unified Video Player Adapter (YouTube / Local File / Google Drive) ---
  openReviewModal(cp: VideoCheckpoint): void {
    this.isPlaying.set(false);
    this.pauseActiveVideo();
    this.isReviewModal.set(true);
    this.activeCheckpoint.set(cp);
  }

  onContinuePlayback(cp: VideoCheckpoint): void {
    this.resolvedCheckpointIds.add(cp.id);
    this.resolvedVersion.update((v) => v + 1);
    this.activeCheckpoint.set(null);
    this.isReviewModal.set(false);
    this.playActiveVideo();
  }

  onCloseReview(): void {
    this.activeCheckpoint.set(null);
    this.isReviewModal.set(false);
  }

  private playActiveVideo(): void {
    try {
      if (this.isHtml5VideoMode()) {
        void this.html5VideoRef?.nativeElement.play();
      } else {
        this.player?.playVideo();
      }
    } catch {
      // Ignore
    }
  }

  private pauseActiveVideo(): void {
    try {
      if (this.isHtml5VideoMode()) {
        this.html5VideoRef?.nativeElement.pause();
      } else {
        this.player?.pauseVideo();
      }
    } catch {
      // Ignore
    }
  }

  seekToSecond(seconds: number): void {
    const safe = Math.max(0, Math.floor(seconds));
    const prevSec = this.currentTimeExact();
    this.currentTimeExact.set(safe);
    this.currentTimeSec.set(safe);
    this.studyLink.reportVideoTime(this.block.id, safe);

    if (this.isHtml5VideoMode()) {
      const vid = this.html5VideoRef?.nativeElement;
      if (!vid || !this.playerReady()) {
        this.pendingSeekOnReady = safe;
        return;
      }
      try {
        vid.currentTime = safe;
      } catch {
        // Ignore
      }
      return;
    }

    if (this.isDriveSimpleEmbed()) {
      return;
    }

    if (!this.player || !this.playerReady()) {
      this.pendingSeekOnReady = safe;
      return;
    }

    this.pendingSeekTarget = { sec: safe, prevSec, until: Date.now() + 1200 };
    try {
      this.player.seekTo(safe, true);
    } catch {
      // Player may not be ready yet
    }
    this.startPolling();
  }

  private getLiveCurrentSec(): number {
    try {
      if (this.isHtml5VideoMode()) {
        const vid = this.html5VideoRef?.nativeElement;
        if (vid && Number.isFinite(vid.currentTime)) {
          const exact = Math.max(0, vid.currentTime);
          const sec = Math.floor(exact);
          this.currentTimeExact.set(exact);
          this.currentTimeSec.set(sec);
          this.studyLink.reportVideoTime(this.block.id, sec);
          return sec;
        }
      } else if (this.player) {
        const exact = Math.max(0, this.player.getCurrentTime());
        const sec = Math.floor(exact);
        this.currentTimeExact.set(exact);
        this.currentTimeSec.set(sec);
        this.studyLink.reportVideoTime(this.block.id, sec);
        return sec;
      }
    } catch {
      // Ignore
    }
    return this.currentTimeSec();
  }

  // --- HTML5 Video Event Handlers (Local File & Drive Interactive Mode) ---
  onHtml5VideoReady(): void {
    this.playerReady.set(true);
    if (this.pendingSeekOnReady !== null) {
      const target = this.pendingSeekOnReady;
      this.pendingSeekOnReady = null;
      this.seekToSecond(target);
    }
    this.startPolling();
  }

  onHtml5VideoPlay(): void {
    this.isPlaying.set(true);
    this.syncLiveTimeFromPlayer();
    this.startPolling();
  }

  onHtml5VideoPause(): void {
    this.isPlaying.set(false);
    this.syncLiveTimeFromPlayer();
  }

  onHtml5VideoSeeked(): void {
    this.syncLiveTimeFromPlayer();
  }

  onHtml5VideoTimeUpdate(): void {
    this.syncLiveTimeFromPlayer();
  }

  onHtml5VideoError(): void {
    this.isPlaying.set(false);
    this.playerError.set(
      this.videoSourceType() === 'google_drive'
        ? 'Tu navegador no pudo reproducir este formato en modo interactivo. Cambia a «Vista simple» para verlo sin pausas.'
        : 'Tu navegador no pudo reproducir este archivo de video. Asegúrate de que sea un formato compatible como MP4 o WebM.',
    );
  }

  async authorizePendingLocalVideo(): Promise<void> {
    if (!this.pendingLocalVideoHandle) {
      await this.relinkLocalVideo();
      return;
    }
    try {
      const file = await this.videoStorage.requestHandlePermissionAndRead(
        this.pendingLocalVideoHandle,
      );
      if (!file) return;
      this.pendingLocalVideoHandle = null;
      this.localVideoNeedsPermission.set(false);
      this.setHtml5BlobSource(file);
    } catch {
      this.playerError.set('No se pudo abrir el archivo de video seleccionado.');
    }
  }

  async relinkLocalVideo(): Promise<void> {
    try {
      let file: File | null = null;
      let handle: NodariaFileSystemFileHandle | null = null;

      if (this.videoStorage.supportsFileSystemAccess()) {
        const picked = await this.videoStorage.pickVideoWithFileSystemAccess();
        if (!picked) return;
        file = picked.file;
        handle = picked.handle;
      } else {
        file = await this.pickVideoViaFileInput();
        if (!file) return;
      }

      const content = this.videoContent();
      const key = content.localFileKey || this.videoStorage.buildVideoKey(file);
      if (handle) {
        await this.videoStorage.saveVideoHandle(key, handle, file);
      } else {
        await this.videoStorage.saveVideoBlob(key, file);
      }

      this.localVideoMissing.set(false);
      this.localVideoNeedsPermission.set(false);
      this.playerError.set(null);
      this.setHtml5BlobSource(file);

      if (key !== content.localFileKey || file.name !== content.localFileName) {
        const nextContent: VideoInteractiveContent = {
          ...content,
          sourceType: 'local_file',
          localFileKey: key,
          localFileName: file.name,
          localMimeType: file.type || 'video/mp4',
        };
        this.lessonApi.updateBlock(this.block.id, { contentJson: nextContent }).subscribe({
          next: (saved) => this.blockUpdated.emit(saved),
        });
      }
    } catch {
      this.playerError.set('No se pudo vincular el archivo de video seleccionado.');
    }
  }

  async connectDriveAndLoadVideo(): Promise<void> {
    const ok = await this.driveSync.connect(true);
    if (!ok) {
      this.playerError.set(
        this.driveSync.state().error ||
          'No se pudo conectar Google Drive. Configura el acceso en Ajustes → Almacenamiento y sincronización o usa «Vista simple».',
      );
      return;
    }
    this.driveNeedsAuth.set(false);
    this.mountedSourceSignature = null;
    await this.initPlayerIfNeeded();
  }

  switchDrivePlayMode(mode: DriveVideoPlayMode): void {
    const content = this.videoContent();
    if (content.drivePlayMode === mode) return;
    const nextContent: VideoInteractiveContent = {
      ...content,
      sourceType: 'google_drive',
      drivePlayMode: mode,
    };
    this.block = { ...this.block, contentJson: nextContent };
    this.lessonApi.updateBlock(this.block.id, { contentJson: nextContent }).subscribe({
      next: (saved) => this.blockUpdated.emit(saved),
    });
    this.mountedSourceSignature = null;
    void this.initPlayerIfNeeded();
  }

  private pickVideoViaFileInput(): Promise<File | null> {
    return new Promise<File | null>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/mp4,video/webm,video/ogg,video/*';
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.click();
    });
  }

  private setHtml5BlobSource(blob: Blob): void {
    this.revokeActiveObjectUrl();
    this.activeObjectUrl = URL.createObjectURL(blob);
    this.html5VideoUrl.set(this.activeObjectUrl);
  }

  private revokeActiveObjectUrl(): void {
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    this.html5VideoUrl.set(null);
  }

  private setAnnotationsAndBroadcast(nextList: TextAnnotation[]): void {
    this.annotations.set(nextList);
    if (this.block) {
      this.studyLink.setBlockAnnotations(this.block.id, nextList);
    }
    this.annotationsChanged.emit(nextList);
  }

  private cloneObj<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj)) as T;
  }

  private async initPlayerIfNeeded(): Promise<void> {
    const content = this.videoContent();
    const src = this.videoSourceType();
    const signature =
      src === 'local_file'
        ? `local:${content.localFileKey ?? ''}`
        : src === 'google_drive'
          ? `drive:${content.driveFileId ?? content.driveUrl ?? ''}:${content.drivePlayMode ?? 'interactive_html5'}`
          : `yt:${content.youtubeVideoId ?? content.youtubeUrl ?? ''}`;

    if (this.mountedSourceSignature === signature) {
      return;
    }

    this.destroyPlayer();
    this.mountedSourceSignature = signature;
    this.playerError.set(null);
    this.playerReady.set(false);
    this.localVideoNeedsPermission.set(false);
    this.localVideoMissing.set(false);
    this.driveNeedsAuth.set(false);
    this.loadingVideoMedia.set(false);

    // 1. Local video file (.mp4 / .webm) — 0 server traffic!
    if (src === 'local_file') {
      const key = content.localFileKey;
      if (!key) {
        this.localVideoMissing.set(true);
        return;
      }
      this.loadingVideoMedia.set(true);
      const resolved = await this.videoStorage.resolveLocalVideo(key);
      this.loadingVideoMedia.set(false);
      if (resolved.status === 'ready') {
        this.setHtml5BlobSource(resolved.file);
      } else if (resolved.status === 'needs_permission') {
        this.pendingLocalVideoHandle = resolved.handle;
        this.localVideoNeedsPermission.set(true);
      } else {
        this.localVideoMissing.set(true);
      }
      return;
    }

    // 2. Google Drive video (Mode A: interactive HTML5 with pauses | Mode B: simple embed preview)
    if (src === 'google_drive') {
      const driveId = content.driveFileId || extractGoogleDriveFileId(content.driveUrl || '');
      if (!driveId) {
        this.playerError.set('El enlace del video de Google Drive no es válido.');
        return;
      }

      if (content.drivePlayMode === 'simple_embed') {
        this.playerReady.set(true);
        return;
      }

      this.loadingVideoMedia.set(true);
      const res = await this.driveSync.fetchDriveVideoBlobUrl(driveId);
      this.loadingVideoMedia.set(false);
      if (res.ok && res.objectUrl) {
        this.revokeActiveObjectUrl();
        this.activeObjectUrl = res.objectUrl;
        this.html5VideoUrl.set(res.objectUrl);
      } else if (res.needsAuth) {
        this.driveNeedsAuth.set(true);
      } else {
        this.playerError.set(
          res.error ||
            'No se pudo abrir el video en modo interactivo. Prueba cambiar a «Vista simple».',
        );
      }
      return;
    }

    // 3. YouTube video (IFrame Player API)
    const videoId =
      content.youtubeVideoId || extractYoutubeVideoId(content.youtubeUrl || '') || null;

    if (!videoId) {
      this.playerError.set('El enlace del video no es válido.');
      return;
    }

    this.loadTranscript(videoId);

    try {
      const YT = await loadYouTubeIframeApi();
      const host = this.ytContainerRef?.nativeElement;
      if (!host) return;

      host.innerHTML = '';
      const targetDiv = document.createElement('div');
      host.appendChild(targetDiv);
      this.mountedVideoId = videoId;

      this.player = new YT.Player(targetDiv, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onReady: () => {
            this.ngZone.run(() => {
              this.playerReady.set(true);
              if (this.pendingSeekOnReady !== null) {
                const target = this.pendingSeekOnReady;
                this.pendingSeekOnReady = null;
                this.seekToSecond(target);
              }
              this.startPolling();
            });
          },
          onStateChange: (event) => {
            this.ngZone.run(() => {
              const playing = event.data === YT.PlayerState.PLAYING;
              this.isPlaying.set(playing);
              if (playing) {
                this.pendingSeekTarget = null;
              }
              this.syncLiveTimeFromPlayer();
              this.startPolling();
            });
          },
          onError: (event) => {
            this.ngZone.run(() => {
              this.stopPolling();
              this.playerError.set(this.mapYoutubeError(event.data));
            });
          },
        },
      });
    } catch {
      this.playerError.set(
        'No se pudo cargar el video en este momento. Verifica tu conexión o ábrelo directamente en YouTube.',
      );
    }
  }

  private syncLiveTimeFromPlayer(): number {
    let exact: number | null = null;
    if (this.isHtml5VideoMode()) {
      const vid = this.html5VideoRef?.nativeElement;
      if (vid && Number.isFinite(vid.currentTime)) {
        exact = Math.max(0, vid.currentTime);
      }
    } else if (this.player) {
      try {
        exact = Math.max(0, this.player.getCurrentTime());
      } catch {
        return this.currentTimeSec();
      }
    }

    if (exact === null) return this.currentTimeSec();

    // While YouTube is finishing a programmatic seek, avoid briefly snapping back to the pre-seek second
    if (this.pendingSeekTarget) {
      const { sec, prevSec, until } = this.pendingSeekTarget;
      const reachedTarget = Math.abs(exact - sec) <= 1.5;
      const movedAwayFromPrev = Math.abs(exact - prevSec) > 0.4;
      if (reachedTarget || movedAwayFromPrev || Date.now() >= until) {
        this.pendingSeekTarget = null;
      } else {
        return this.currentTimeSec();
      }
    }

    if (Math.abs(exact - this.currentTimeExact()) > 0.05) {
      this.currentTimeExact.set(exact);
    }
    const currentSec = Math.floor(exact);
    if (currentSec !== this.currentTimeSec()) {
      this.currentTimeSec.set(currentSec);
      this.studyLink.reportVideoTime(this.block.id, currentSec);
    }
    return currentSec;
  }

  private startPolling(): void {
    if (this.pollTimer) return;

    this.pollTimer = setInterval(() => {
      if (!this.isHtml5VideoMode() && !this.player) return;
      const currentSec = this.syncLiveTimeFromPlayer();

      if (!this.isPlaying() || this.activeCheckpoint()) return;

      const due = this.sortedCheckpoints().find(
        (cp) =>
          cp.timestampSec <= currentSec &&
          !this.resolvedCheckpointIds.has(cp.id) &&
          cp.id !== this.activeCheckpoint()?.id,
      );

      if (due) {
        this.pauseActiveVideo();
        this.isPlaying.set(false);
        this.isReviewModal.set(false);
        this.activeCheckpoint.set(due);
      }
    }, 250);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private destroyPlayer(): void {
    this.stopPolling();
    this.pendingSeekTarget = null;
    this.pendingSeekOnReady = null;
    this.pendingLocalVideoHandle = null;
    this.revokeActiveObjectUrl();
    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // Ignore
      }
      this.player = null;
    }
    this.mountedVideoId = null;
    this.mountedSourceSignature = null;
  }

  private mapYoutubeError(code: number): string {
    if (code === 101 || code === 150) {
      return 'El autor de este video no permite reproducirlo dentro de otras páginas.';
    }
    if (code === 100) {
      return 'El video no fue encontrado o es privado.';
    }
    if (code === 2) {
      return 'El enlace del video no es válido.';
    }
    if (code === 5) {
      return 'El navegador no pudo reproducir este video en este momento.';
    }
    return 'Ocurrió un problema al intentar reproducir el video.';
  }
}
