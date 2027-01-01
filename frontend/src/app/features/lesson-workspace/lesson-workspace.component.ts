import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  OnDestroy,
  OnInit,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom, Subscription } from 'rxjs';
import * as pdfjsLib from 'pdfjs-dist';
import { TextAnnotation } from '../../core/models/annotation.model';
import {
  BlockType,
  DriveVideoPlayMode,
  LessonBlock,
  PdfDocumentContent,
  RichTextContent,
  VideoSourceType,
} from '../../core/models/block.model';
import { VideoCheckpoint } from '../../core/models/checkpoint.model';
import { LessonApiService } from '../../core/services/lesson-api.service';
import { MascotService } from '../../core/services/mascot.service';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import { NodariaToastService } from '../../core/services/nodaria-toast.service';
import { PdfAnnotationInteropService } from '../../core/services/pdf-annotation-interop.service';
import { PdfSettingsService } from '../../core/services/pdf-settings.service';
import {
  NodariaFileSystemFileHandle,
  PdfStorageService,
} from '../../core/services/pdf-storage.service';
import { PdfViewPrefsService } from '../../core/services/pdf-view-prefs.service';
import { StudyLinkService } from '../../core/services/study-link.service';
import { VideoStorageService } from '../../core/services/video-storage.service';
import {
  RemoteNodeDraftPayload,
  WindowSyncService,
} from '../../core/services/window-sync.service';
import { WorkspaceStateService } from '../../core/services/workspace-state.service';
import { CrossLinkModalComponent } from '../../shared/cross-link-modal/cross-link-modal.component';
import {
  UndoHistoryDisplayItem,
  UndoSplitButtonComponent,
} from '../../shared/undo-split-button/undo-split-button.component';
import {
  ConceptGraphComponent,
  PendingConceptDraft,
} from '../concept-graph/concept-graph.component';
import {
  NodeFromVideoRequest,
  YoutubePlayerComponent,
} from '../interactive-video/youtube-player.component';
import {
  extractGoogleDriveFileId,
  extractYoutubeVideoId,
} from '../interactive-video/youtube.util';
import {
  NodeFromPdfRequest,
  PdfViewerComponent,
} from '../pdf-viewer/pdf-viewer.component';

type LessonLayoutUndoAction =
  | { kind: 'rename_graph'; prevTitle: string; label: string; detail?: string }
  | {
      kind: 'rename_block';
      blockId: string;
      prevContent: LessonBlock['contentJson'];
      label: string;
      detail?: string;
    }
  | {
      kind: 'resize_width';
      key: string;
      prevWidth: number | undefined;
      label: string;
      detail?: string;
    }
  | {
      kind: 'resize_height';
      key: string;
      prevHeight: number | undefined;
      label: string;
      detail?: string;
    }
  | { kind: 'reorder_sections'; prevOrder: string[]; label: string; detail?: string }
  | {
      kind: 'reset_layout';
      prevOrder: string[];
      prevWidths: Record<string, number>;
      prevHeights: Record<string, number>;
      label: string;
      detail?: string;
    };

@Component({
  selector: 'app-lesson-workspace',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    PdfViewerComponent,
    ConceptGraphComponent,
    YoutubePlayerComponent,
    UndoSplitButtonComponent,
    CrossLinkModalComponent,
  ],
  template: `
    <div class="workspace-shell">
      <!-- Centered Create Lesson Modal (toggled from topbar "+ Nueva lección") -->
      @if (workspace.showCreateLesson()) {
        <div
          class="create-lesson-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-lesson-modal-title"
          (click)="workspace.showCreateLesson.set(false)"
        >
          <form
            class="card create-lesson-modal-card"
            (click)="$event.stopPropagation()"
            (ngSubmit)="createLesson()"
          >
            <div class="drawer-header">
              <div>
                <h3 id="create-lesson-modal-title">Crear nueva lección</h3>
                <p class="create-lesson-subtitle">
                  Asigna un título y comienza a estudiar con PDFs, videos o mapas de conceptos.
                </p>
              </div>
              <button
                type="button"
                class="close-modal-btn"
                aria-label="Cerrar ventana de nueva lección"
                (click)="workspace.showCreateLesson.set(false)"
              >
                ×
              </button>
            </div>
            <div class="create-lesson-form">
              <label class="create-lesson-field">
                <span>Título de la lección o capítulo *</span>
                <input
                  #newLessonTitleInput
                  type="text"
                  class="input"
                  name="lessonTitle"
                  placeholder="Ej.: Capítulo 1 · Introducción a algoritmos"
                  [ngModel]="newLessonTitle()"
                  (ngModelChange)="newLessonTitle.set($event)"
                  required
                />
              </label>
              <div class="create-lesson-row">
                <label class="create-lesson-field">
                  <span>Libro o materia (opcional)</span>
                  <input
                    type="text"
                    class="input"
                    name="bookTitle"
                    placeholder="Ej.: Estructuras de datos"
                    [ngModel]="newBookTitle()"
                    (ngModelChange)="newBookTitle.set($event)"
                  />
                </label>
                <label class="create-lesson-field chapter-field">
                  <span>Cap. N.º</span>
                  <input
                    type="number"
                    class="input chapter-input"
                    name="chapterOrder"
                    min="0"
                    placeholder="1"
                    [ngModel]="newChapterOrder()"
                    (ngModelChange)="newChapterOrder.set($event)"
                  />
                </label>
              </div>
              <label class="create-lesson-field">
                <span>Descripción breve (opcional)</span>
                <input
                  type="text"
                  class="input"
                  name="lessonDescription"
                  placeholder="Objetivo o tema principal de esta lección"
                  [ngModel]="newLessonDesc()"
                  (ngModelChange)="newLessonDesc.set($event)"
                />
              </label>
              <div class="create-lesson-actions">
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="workspace.showCreateLesson.set(false)"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  class="btn btn-sm btn-emerald"
                  [disabled]="busy() || !newLessonTitle().trim()"
                >
                  Guardar lección
                </button>
              </div>
            </div>
          </form>
        </div>
      }

      <!-- Main Full-Width Study Area -->
      <section class="study-main" [class.is-popout-stage]="windowSync.isPopoutMode()">
        @if (workspace.loadingLesson()) {
          <div class="card empty-state">Cargando lección…</div>
        } @else if (!workspace.activeLesson()) {
          <div class="card empty-state">
            <h2>Bienvenido a Nodaria</h2>
            <p>
              Crea o elige una lección en la barra superior para abrir un documento PDF, organizar
              tus ideas en la red conceptual o practicar con videos interactivos.
            </p>
            @if (!windowSync.isPopoutMode()) {
              <button
                type="button"
                class="btn btn-primary"
                (click)="workspace.toggleCreateLesson()"
              >
                Crear mi primera lección
              </button>
            }
          </div>
        } @else if (windowSync.isPopoutMode()) {
          @let lesson = workspace.activeLesson()!;
          @if (popoutTargetSection(); as section) {
            <div
              class="popout-section-shell"
              [attr.data-block-id]="section.block ? section.block.id : null"
              [attr.id]="section.kind === 'graph' ? 'concept-graph-section' : null"
            >
              <div
                class="section-body-frame popout-body-frame"
                [class.is-graph-frame]="section.kind === 'graph'"
              >
                @if (section.kind === 'graph') {
                  <app-concept-graph
                    [lessonId]="lesson.id"
                    [sectionTitle]="graphSectionTitle() || 'Mapa de conceptos'"
                    [pendingNodeDraft]="pendingNodeDraft()"
                    [refreshToken]="graphRefreshToken() + studyLink.graphRefreshNeeded()"
                    (draftConsumed)="pendingNodeDraft.set(null)"
                    (jumpToPdfPage)="onJumpToPdfPage($event)"
                  />
                } @else if (section.block!.type === 'pdf_document') {
                  <app-pdf-viewer
                    [block]="section.block!"
                    [lessonId]="lesson.id"
                    [targetPage]="
                      jumpTargetBlockId() === null || jumpTargetBlockId() === section.block!.id
                        ? jumpTargetPage()
                        : null
                    "
                    [jumpToken]="jumpToken()"
                    (annotationsChanged)="onBlockAnnotationsChanged(section.block!.id, $event)"
                    (blockUpdated)="onBlockUpdated($event)"
                    (createNodeRequested)="onNodeRequestedFromPdf($event)"
                  />
                } @else if (section.block!.type === 'video_interactive') {
                  <app-youtube-player
                    [block]="section.block!"
                    [lessonId]="lesson.id"
                    (checkpointsChanged)="onBlockCheckpointsChanged(section.block!.id, $event)"
                    (annotationsChanged)="onBlockAnnotationsChanged(section.block!.id, $event)"
                    (blockUpdated)="onBlockUpdated($event)"
                    (createNodeRequested)="onNodeRequestedFromVideo($event)"
                  />
                } @else {
                  <article class="card rich-text-card">
                    @if (asRichText(section.block!).title) {
                      <h3>{{ asRichText(section.block!).title }}</h3>
                    }
                    <p class="rich-text-body">{{ asRichText(section.block!).plainText }}</p>
                  </article>
                }
              </div>
            </div>
          } @else {
            <div class="card empty-state">
              <p>La sección solicitada ya no existe en esta lección.</p>
              <button
                type="button"
                class="btn btn-primary"
                (click)="windowSync.closeSelfPopout()"
              >
                Volver a la ventana principal
              </button>
            </div>
          }
        } @else {
          @let lesson = workspace.activeLesson()!;

          <!-- Compact Lesson Title Banner -->
          <header class="lesson-header card">
            <div class="lesson-header-info">
              @if (lesson.bookTitle) {
                <span class="badge badge-primary">
                  {{ lesson.bookTitle }}
                  @if (lesson.chapterOrder !== null && lesson.chapterOrder !== undefined) {
                    · Capítulo {{ lesson.chapterOrder }}
                  }
                </span>
              }
              <h1>{{ lesson.title }}</h1>
              @if (lesson.description) {
                <p class="lesson-desc">{{ lesson.description }}</p>
              }
            </div>
            <div class="lesson-header-actions no-print" style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
              @if (detachedCountForActiveLesson() > 0) {
                <button
                  type="button"
                  class="btn btn-sm btn-emerald"
                  (click)="windowSync.reattachAllSections(lesson.id)"
                  title="Cerrar todas las ventanas secundarias y reunir las secciones aquí"
                >
                  🖥 {{ detachedCountForActiveLesson() }} en otra pantalla · Reunir aquí
                </button>
              }
              <app-undo-split-button
                [items]="layoutUndoDisplayItems()"
                [busy]="layoutUndoBusy()"
                tooltip="Deshacer último cambio de secciones o diseño"
                (undoOne)="undoLastLayoutAction()"
                (undoItem)="undoLayoutActionAt($event)"
                (undoAll)="undoAllLayoutActions()"
              />
              @if (hasCustomLayout()) {
                <button
                  type="button"
                  class="btn btn-sm no-print"
                  (click)="resetLessonLayout()"
                  title="Volver todas las secciones al tamaño y orden por defecto"
                >
                  Restablecer diseño
                </button>
              }
            </div>
          </header>

          <!-- Add Block Inline Drawers (toggled from topbar "+ PDF local", "+ Video YouTube", "+ Texto") -->
          @if (workspace.addBlockMode() === 'pdf_document') {
            <form class="card add-block-card no-print" (ngSubmit)="submitPdfBlock()">
              <h3>Agregar documento PDF</h3>
              <p class="form-help">
                @if (pdfSettings.supportsDirectFileAccess) {
                  El archivo permanece en tu equipo sin duplicar espacio. Nodaria recordará tu
                  documento para conservar tus nodos y la última página que leíste.
                } @else {
                  El archivo se abrirá directamente desde tu navegador y Nodaria recordará tu
                  documento para conservar tus nodos y la última página que leíste.
                }
              </p>
              <div class="add-block-grid">
                <input
                  type="text"
                  class="input"
                  name="pdfTitle"
                  placeholder="Título para mostrar (opcional)"
                  [ngModel]="newBlockTitle()"
                  (ngModelChange)="newBlockTitle.set($event)"
                />
                @if (pdfStorage.supportsFileSystemAccess()) {
                  <button
                    type="button"
                    class="btn file-upload-label"
                    (click)="pickPdfDirect()"
                  >
                    {{
                      selectedPdfFile()
                        ? selectedPdfFile()!.name
                        : 'Elegir archivo PDF desde tu equipo…'
                    }}
                  </button>
                } @else {
                  <label class="btn file-upload-label">
                    {{ selectedPdfFile() ? selectedPdfFile()!.name : 'Elegir archivo PDF…' }}
                    <input
                      type="file"
                      accept="application/pdf"
                      (change)="onPdfFileChosen($event)"
                      hidden
                    />
                  </label>
                }
              </div>
              <div class="add-block-actions">
                <button
                  type="submit"
                  class="btn btn-sm btn-emerald"
                  [disabled]="busy() || !selectedPdfFile()"
                >
                  {{ busy() ? 'Abriendo documento…' : 'Agregar PDF' }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="workspace.addBlockMode.set(null)"
                >
                  Cancelar
                </button>
              </div>
            </form>
          }

          @if (workspace.addBlockMode() === 'video_interactive') {
            <form class="card add-block-card no-print" (ngSubmit)="submitVideoBlock()">
              <h3>Agregar video interactivo</h3>
              <div class="control-group video-source-tabs" role="group" aria-label="Origen del video">
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="newVideoSourceType() === 'youtube'"
                  (click)="newVideoSourceType.set('youtube')"
                >
                  YouTube
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="newVideoSourceType() === 'local_file'"
                  (click)="newVideoSourceType.set('local_file')"
                >
                  Video de este equipo
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  [class.btn-primary]="newVideoSourceType() === 'google_drive'"
                  (click)="newVideoSourceType.set('google_drive')"
                >
                  Video en Google Drive
                </button>
              </div>

              @if (newVideoSourceType() === 'youtube') {
                <div class="add-block-grid">
                  <input
                    type="text"
                    class="input"
                    name="videoTitle"
                    placeholder="Título del video (opcional)"
                    [ngModel]="newBlockTitle()"
                    (ngModelChange)="newBlockTitle.set($event)"
                  />
                  <input
                    type="text"
                    class="input"
                    name="youtubeUrl"
                    placeholder="Pega aquí el enlace del video de YouTube *"
                    [ngModel]="newYoutubeUrl()"
                    (ngModelChange)="newYoutubeUrl.set($event)"
                    required
                  />
                </div>
              } @else if (newVideoSourceType() === 'local_file') {
                <p class="form-help">
                  El archivo de video permanece en tu equipo sin consumos de red (compatible con
                  MP4 y WebM, con pausas interactivas, notas y enlaces al PDF).
                </p>
                <div class="add-block-grid">
                  <input
                    type="text"
                    class="input"
                    name="localVideoTitle"
                    placeholder="Título del video (opcional)"
                    [ngModel]="newBlockTitle()"
                    (ngModelChange)="newBlockTitle.set($event)"
                  />
                  @if (videoStorage.supportsFileSystemAccess()) {
                    <button
                      type="button"
                      class="btn file-upload-label"
                      (click)="pickLocalVideoDirect()"
                    >
                      {{
                        selectedVideoFile()
                          ? selectedVideoFile()!.name
                          : 'Elegir archivo de video desde tu equipo…'
                      }}
                    </button>
                  } @else {
                    <label class="btn file-upload-label">
                      {{
                        selectedVideoFile()
                          ? selectedVideoFile()!.name
                          : 'Elegir archivo de video (MP4 / WebM)…'
                      }}
                      <input
                        type="file"
                        accept="video/mp4,video/webm,video/ogg,video/*"
                        (change)="onLocalVideoFileChosen($event)"
                        hidden
                      />
                    </label>
                  }
                </div>
              } @else {
                <p class="form-help">
                  Pega el enlace compartido de tu video alojado en Google Drive y elige cómo
                  prefieres reproducirlo (puedes cambiar de modo cuando quieras):
                </p>
                <div class="add-block-grid">
                  <input
                    type="text"
                    class="input"
                    name="driveVideoTitle"
                    placeholder="Título del video (opcional)"
                    [ngModel]="newBlockTitle()"
                    (ngModelChange)="newBlockTitle.set($event)"
                  />
                  <input
                    type="text"
                    class="input"
                    name="driveVideoUrl"
                    placeholder="Pega aquí el enlace del video de Google Drive *"
                    [ngModel]="newDriveVideoUrl()"
                    (ngModelChange)="newDriveVideoUrl.set($event)"
                    required
                  />
                </div>
                <div class="drive-mode-choices">
                  <label class="drive-mode-pill" [class.active]="newDrivePlayMode() === 'interactive_html5'">
                    <input
                      type="radio"
                      name="drivePlayMode"
                      [checked]="newDrivePlayMode() === 'interactive_html5'"
                      (change)="newDrivePlayMode.set('interactive_html5')"
                    />
                    <span>
                      <strong>Modo interactivo con pausas</strong> (recomendado para MP4/WebM:
                      preguntas, notas y saltos por segundo)
                    </span>
                  </label>
                  <label class="drive-mode-pill" [class.active]="newDrivePlayMode() === 'simple_embed'">
                    <input
                      type="radio"
                      name="drivePlayMode"
                      [checked]="newDrivePlayMode() === 'simple_embed'"
                      (change)="newDrivePlayMode.set('simple_embed')"
                    />
                    <span>
                      <strong>Modo vista simple (sin pausas)</strong> (compatible con cualquier
                      formato que reproduzca Google Drive)
                    </span>
                  </label>
                </div>
              }

              <div class="add-block-actions">
                <button
                  type="submit"
                  class="btn btn-sm btn-primary"
                  [disabled]="busy() || !canSubmitVideoBlock()"
                >
                  {{ busy() ? 'Agregando video…' : 'Agregar video' }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="workspace.addBlockMode.set(null)"
                >
                  Cancelar
                </button>
              </div>
            </form>
          }

          @if (workspace.addBlockMode() === 'rich_text') {
            <form class="card add-block-card no-print" (ngSubmit)="submitRichTextBlock()">
              <h3>Agregar texto de estudio</h3>
              <input
                type="text"
                class="input"
                name="textTitle"
                placeholder="Título de la sección (opcional)"
                [ngModel]="newBlockTitle()"
                (ngModelChange)="newBlockTitle.set($event)"
              />
              <textarea
                class="textarea"
                name="plainText"
                rows="4"
                placeholder="Pega o escribe aquí el contenido que deseas estudiar…"
                [ngModel]="newPlainText()"
                (ngModelChange)="newPlainText.set($event)"
                required
              ></textarea>
              <div class="add-block-actions">
                <button
                  type="submit"
                  class="btn btn-sm btn-primary"
                  [disabled]="busy() || !newPlainText().trim()"
                >
                  Agregar texto
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="workspace.addBlockMode.set(null)"
                >
                  Cancelar
                </button>
              </div>
            </form>
          }

          <!-- Movable, Side-by-Side & Resizable Workspace Sections (PDF, Video, Text, Concept Map) -->
          @if (lesson.blocks.length === 0) {
            <div class="card empty-blocks">
              <p>
                Esta lección todavía no tiene contenido. Usa los botones
                <strong>+ PDF local</strong>, <strong>+ Video YouTube</strong> o
                <strong>+ Texto</strong> en la barra superior para comenzar.
              </p>
            </div>
          }

          <div #sectionsBoard class="sections-board">
            @for (section of orderedSections(); track section.key) {
              @let widthPct = getSectionWidthPct(section.key);
              @let heightPx = getSectionHeightPx(section.key);
              <div
                class="section-tile"
                tabindex="-1"
                [attr.data-block-id]="section.block ? section.block.id : null"
                [attr.id]="section.kind === 'graph' ? 'concept-graph-section' : null"
                [class.is-drag-over]="dragOverSectionKey() === section.key"
                [class.is-resizing]="resizingSectionKey() === section.key"
                [class.is-fullscreen]="fullscreenSectionKey() === section.key"
                [class.is-newly-created]="section.block ? newlyCreatedBlockId() === section.block.id : false"
                [style.flexBasis]="
                  fullscreenSectionKey() === section.key
                    ? '100%'
                    : widthPct >= 99
                      ? '100%'
                      : 'calc(' + widthPct + '% - 0.55rem)'
                "
                [style.maxWidth]="
                  fullscreenSectionKey() === section.key
                    ? '100%'
                    : widthPct >= 99
                      ? '100%'
                      : 'calc(' + widthPct + '% - 0.55rem)'
                "
                (dragover)="onSectionDragOver($event, section.key)"
                (dragleave)="onSectionDragLeave(section.key)"
                (drop)="onSectionDrop($event, section.key)"
              >
                <div
                  class="block-bar no-print"
                  [attr.draggable]="editingSectionKey() !== section.key"
                  (dragstart)="onSectionDragStart($event, section.key)"
                  (dragend)="onSectionDragEnd()"
                >
                  <div class="block-bar-left">
                    <span class="section-drag-grip" title="Arrastra esta barra para mover la sección donde quieras">
                      ⋮⋮
                    </span>
                    <span class="block-order-num">#{{ $index + 1 }} ·</span>
                    @if (editingSectionKey() === section.key) {
                      <form
                        class="section-rename-form"
                        (ngSubmit)="saveSectionRename(section)"
                        (click)="$event.stopPropagation()"
                        (mousedown)="$event.stopPropagation()"
                      >
                        <input
                          type="text"
                          class="input section-rename-input"
                          name="sectionRename"
                          [ngModel]="editingSectionTitle()"
                          (ngModelChange)="editingSectionTitle.set($event)"
                          (keydown.escape)="cancelSectionRename()"
                          placeholder="Nombre de la sección…"
                          autofocus
                        />
                        <button type="submit" class="mini-size-btn active" title="Guardar nombre">
                          ✓
                        </button>
                        <button
                          type="button"
                          class="mini-size-btn"
                          (click)="cancelSectionRename()"
                          title="Cancelar"
                        >
                          ✕
                        </button>
                      </form>
                    } @else {
                      <span
                        class="block-order"
                        (dblclick)="startSectionRename(section)"
                        title="Haz doble clic o pulsa ✎ para cambiar el nombre de esta sección"
                      >
                        {{ section.title }}
                      </span>
                      <button
                        type="button"
                        class="section-rename-btn"
                        (click)="startSectionRename(section)"
                        title="Cambiar nombre de la sección"
                        aria-label="Cambiar nombre de la sección"
                      >
                        <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M12 20h9"/>
                          <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
                        </svg>
                      </button>
                    }
                  </div>

                  <div class="block-bar-right">
                    <div class="section-size-presets" role="group" aria-label="Ancho de la sección">
                      <button
                        type="button"
                        class="mini-size-btn"
                        [class.active]="widthPct >= 95"
                        (click)="setSectionWidthPct(section.key, 100)"
                        title="Ancho completo (100%)"
                      >
                        100%
                      </button>
                      <button
                        type="button"
                        class="mini-size-btn"
                        [class.active]="widthPct >= 62 && widthPct <= 70"
                        (click)="setSectionWidthPct(section.key, 66)"
                        title="Dos tercios (66%)"
                      >
                        66%
                      </button>
                      <button
                        type="button"
                        class="mini-size-btn"
                        [class.active]="widthPct >= 46 && widthPct <= 54"
                        (click)="setSectionWidthPct(section.key, 50)"
                        title="Mitad (50% — ideal para poner dos secciones lado a lado)"
                      >
                        50%
                      </button>
                      <button
                        type="button"
                        class="mini-size-btn"
                        [class.active]="widthPct >= 30 && widthPct <= 37"
                        (click)="setSectionWidthPct(section.key, 33)"
                        title="Un tercio (33%)"
                      >
                        33%
                      </button>
                    </div>

                    <div class="section-order-group" role="group" aria-label="Orden de la sección">
                      <button
                        type="button"
                        class="mini-size-btn"
                        [disabled]="$index === 0"
                        (click)="moveSectionStep(section.key, -1)"
                        title="Mover sección antes"
                        aria-label="Mover sección antes"
                      >
                        <svg class="svg-icon mini-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="15 18 9 12 15 6"/>
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="mini-size-btn"
                        [disabled]="$index === orderedSections().length - 1"
                        (click)="moveSectionStep(section.key, 1)"
                        title="Mover sección después"
                        aria-label="Mover sección después"
                      >
                        <svg class="svg-icon mini-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="9 18 15 12 9 6"/>
                        </svg>
                      </button>
                    </div>

                    <button
                      type="button"
                      class="mini-size-btn section-act-btn"
                      [class.active]="windowSync.isSectionDetached(lesson.id, section.key)"
                      (click)="onDetachOrFocusSection(lesson.id, section.key)"
                      [title]="
                        windowSync.isSectionDetached(lesson.id, section.key)
                          ? 'Traer al frente la ventana donde está abierta esta sección'
                          : 'Abrir esta sección en una ventana aparte para llevarla a otra pantalla'
                      "
                    >
                      <svg class="svg-icon mini-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                        <polyline stroke-linecap="round" stroke-linejoin="round" points="15 3 21 3 21 9"/>
                        <line stroke-linecap="round" x1="10" y1="14" x2="21" y2="3"/>
                      </svg>
                      <span class="section-act-label">
                        {{
                          windowSync.isSectionDetached(lesson.id, section.key)
                            ? 'En otra pantalla'
                            : 'Otra ventana'
                        }}
                      </span>
                    </button>

                    <button
                      type="button"
                      class="mini-size-btn section-act-btn"
                      [class.active]="fullscreenSectionKey() === section.key"
                      (click)="toggleSectionFullscreen(section.key)"
                      [title]="
                        fullscreenSectionKey() === section.key
                          ? 'Volver al tamaño anterior (Esc)'
                          : 'Ver esta sección en pantalla completa'
                      "
                    >
                      @if (fullscreenSectionKey() === section.key) {
                        <svg class="svg-icon mini-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="4 14 10 14 10 20"/>
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="20 10 14 10 14 4"/>
                          <line stroke-linecap="round" x1="14" y1="10" x2="21" y2="3"/>
                          <line stroke-linecap="round" x1="3" y1="21" x2="10" y2="14"/>
                        </svg>
                        <span class="section-act-label">Salir</span>
                      } @else {
                        <svg class="svg-icon mini-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="15 3 21 3 21 9"/>
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="9 21 3 21 3 15"/>
                          <line stroke-linecap="round" x1="21" y1="3" x2="14" y2="10"/>
                          <line stroke-linecap="round" x1="3" y1="21" x2="10" y2="14"/>
                        </svg>
                        <span class="section-act-label">Pantalla completa</span>
                      }
                    </button>

                    @if (section.block) {
                      <button
                        type="button"
                        class="mini-size-btn section-act-btn is-danger-btn"
                        (click)="deleteBlock(section.block)"
                        title="Eliminar esta sección"
                        aria-label="Eliminar esta sección"
                      >
                        <svg class="svg-icon mini-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                          <polyline stroke-linecap="round" stroke-linejoin="round" points="3 6 5 6 21 6"/>
                          <path stroke-linecap="round" stroke-linejoin="round" d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                          <path stroke-linecap="round" stroke-linejoin="round" d="M10 11v6M14 11v6"/>
                        </svg>
                        <span class="section-act-label">Eliminar</span>
                      </button>
                    }
                  </div>
                </div>

                @if (windowSync.isSectionDetached(lesson.id, section.key)) {
                  <div class="card detached-section-placeholder no-print">
                    <div class="detached-placeholder-info">
                      <strong>🖥 {{ section.title }} está abierta en otra ventana</strong>
                      <p>
                        Puedes arrastrarla y maximizarla en otro monitor. Todos los cambios,
                        nodos, resaltados y saltos entre secciones se sincronizan en vivo.
                      </p>
                    </div>
                    <div class="detached-placeholder-actions">
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        (click)="windowSync.focusDetachedSection(lesson.id, section.key)"
                      >
                        Traer al frente
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="windowSync.reattachSection(lesson.id, section.key)"
                      >
                        ↙ Devolver aquí
                      </button>
                    </div>
                  </div>
                } @else {
                <div
                  class="section-body-frame"
                  [class.is-graph-frame]="section.kind === 'graph'"
                  [style.height.px]="
                    fullscreenSectionKey() === section.key
                      ? null
                      : section.kind === 'graph' && heightPx
                        ? heightPx
                        : null
                  "
                  [style.minHeight.px]="fullscreenSectionKey() === section.key ? null : heightPx"
                >
                  @if (section.kind === 'graph') {
                    <app-concept-graph
                      [lessonId]="lesson.id"
                      [sectionTitle]="graphSectionTitle() || 'Mapa de conceptos'"
                      [pendingNodeDraft]="pendingNodeDraft()"
                      [refreshToken]="graphRefreshToken() + studyLink.graphRefreshNeeded()"
                      (draftConsumed)="pendingNodeDraft.set(null)"
                      (jumpToPdfPage)="onJumpToPdfPage($event)"
                    />
                  } @else if (section.block!.type === 'pdf_document') {
                    <app-pdf-viewer
                      [block]="section.block!"
                      [lessonId]="lesson.id"
                      [targetPage]="
                        jumpTargetBlockId() === null || jumpTargetBlockId() === section.block!.id
                          ? jumpTargetPage()
                          : null
                      "
                      [jumpToken]="jumpToken()"
                      (annotationsChanged)="onBlockAnnotationsChanged(section.block!.id, $event)"
                      (blockUpdated)="onBlockUpdated($event)"
                      (createNodeRequested)="onNodeRequestedFromPdf($event)"
                    />
                  } @else if (section.block!.type === 'video_interactive') {
                    <app-youtube-player
                      [block]="section.block!"
                      [lessonId]="lesson.id"
                      (checkpointsChanged)="onBlockCheckpointsChanged(section.block!.id, $event)"
                      (annotationsChanged)="onBlockAnnotationsChanged(section.block!.id, $event)"
                      (createNodeRequested)="onNodeRequestedFromVideo($event)"
                    />
                  } @else {
                    <article class="card rich-text-card">
                      @if (asRichText(section.block!).title) {
                        <h3>{{ asRichText(section.block!).title }}</h3>
                      }
                      <p class="rich-text-body">{{ asRichText(section.block!).plainText }}</p>
                    </article>
                  }
                </div>
                }

                <!-- Right-edge width drag handle -->
                <div
                  class="section-resize-x no-print"
                  title="Arrastra hacia los lados para cambiar el ancho de esta sección"
                  (mousedown)="startSectionWidthResize($event, section.key)"
                ></div>

                <!-- Bottom-edge height drag handle -->
                <div
                  class="section-resize-y no-print"
                  title="Arrastra arriba o abajo para ajustar la altura mínima"
                  (mousedown)="startSectionHeightResize($event, section.key)"
                ></div>
              </div>
            }
          </div>
        }
      </section>

      @if (workspace.activeLesson(); as activeForLink) {
        <app-cross-link-modal
          [lesson]="activeForLink"
          (blockAnnotationsAdded)="onCrossLinkAnnotationAdded($event)"
        />
      }
    </div>
  `,
  styleUrl: './lesson-workspace.component.css',
})
export class LessonWorkspaceComponent implements OnInit, OnDestroy {
  private readonly lessonApi = inject(LessonApiService);
  readonly workspace = inject(WorkspaceStateService);
  readonly studyLink = inject(StudyLinkService);
  readonly windowSync = inject(WindowSyncService);
  readonly pdfStorage = inject(PdfStorageService);
  readonly videoStorage = inject(VideoStorageService);
  readonly pdfSettings = inject(PdfSettingsService);
  private readonly interop = inject(PdfAnnotationInteropService);
  private readonly mascot = inject(MascotService);
  private readonly dialog = inject(NodariaDialogService);
  private readonly toast = inject(NodariaToastService);
  private readonly pdfViewPrefs = inject(PdfViewPrefsService);

  @ViewChild('sectionsBoard') sectionsBoardRef?: ElementRef<HTMLDivElement>;
  @ViewChild('newLessonTitleInput') newLessonTitleInputRef?: ElementRef<HTMLInputElement>;

  readonly busy = signal(false);

  // Per-lesson flexible layout (order, widths, optional min-heights)
  readonly sectionOrder = signal<string[]>([]);
  readonly sectionWidths = signal<Record<string, number>>({});
  readonly sectionHeights = signal<Record<string, number>>({});
  readonly graphSectionTitle = signal<string>('');
  readonly editingSectionKey = signal<string | null>(null);
  readonly editingSectionTitle = signal<string>('');
  readonly draggingSectionKey = signal<string | null>(null);
  readonly dragOverSectionKey = signal<string | null>(null);
  readonly resizingSectionKey = signal<string | null>(null);
  readonly fullscreenSectionKey = signal<string | null>(null);
  readonly newlyCreatedBlockId = signal<string | null>(null);
  private newlyCreatedClearTimer: ReturnType<typeof setTimeout> | null = null;

  readonly orderedSections = computed<
    Array<{ key: string; kind: 'block' | 'graph'; title: string; block?: LessonBlock }>
  >(() => {
    const lesson = this.workspace.activeLesson();
    if (!lesson) return [];

    const items: Array<{ key: string; kind: 'block' | 'graph'; title: string; block?: LessonBlock }> =
      lesson.blocks.map((b) => {
        const customTitle = ((b.contentJson as { title?: string }).title ?? '').trim();
        return {
          key: `block:${b.id}`,
          kind: 'block',
          title: customTitle || this.formatBlockType(b.type),
          block: b,
        };
      });
    items.push({
      key: 'section:graph',
      kind: 'graph',
      title: this.graphSectionTitle().trim() || 'Mapa de conceptos',
    });

    const savedOrder = this.sectionOrder();
    if (savedOrder.length === 0) return items;

    const rank = new Map<string, number>();
    savedOrder.forEach((k, idx) => rank.set(k, idx));
    return [...items].sort((a, b) => {
      const ra = rank.get(a.key);
      const rb = rank.get(b.key);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  });

  readonly hasCustomLayout = computed(() => {
    const widths = Object.values(this.sectionWidths());
    const heights = Object.values(this.sectionHeights());
    return (
      this.sectionOrder().length > 0 ||
      widths.some((w) => w < 99) ||
      heights.length > 0
    );
  });

  readonly popoutTargetSection = computed(() => {
    const targetKey = this.windowSync.popoutSectionKey();
    if (!targetKey) return null;
    return this.orderedSections().find((s) => s.key === targetKey) ?? null;
  });

  readonly detachedCountForActiveLesson = computed(() => {
    const lesson = this.workspace.activeLesson();
    if (!lesson) return 0;
    return this.windowSync.getDetachedKeys(lesson.id).length;
  });

  readonly newLessonTitle = signal('');
  readonly newBookTitle = signal('');
  readonly newChapterOrder = signal<number | null>(null);
  readonly newLessonDesc = signal('');

  readonly newBlockTitle = signal('');
  readonly selectedPdfFile = signal<File | null>(null);
  readonly newVideoSourceType = signal<VideoSourceType>('youtube');
  readonly newYoutubeUrl = signal('');
  readonly selectedVideoFile = signal<File | null>(null);
  readonly newDriveVideoUrl = signal('');
  readonly newDrivePlayMode = signal<DriveVideoPlayMode>('interactive_html5');
  readonly newPlainText = signal('');

  readonly pendingNodeDraft = signal<PendingConceptDraft | null>(null);
  readonly jumpTargetBlockId = signal<string | null>(null);
  readonly jumpTargetPage = signal<number | null>(null);
  readonly jumpToken = signal(0);
  readonly graphRefreshToken = signal(0);
  readonly layoutUndoStack = signal<LessonLayoutUndoAction[]>([]);
  readonly layoutUndoBusy = signal(false);

  readonly layoutUndoDisplayItems = computed<UndoHistoryDisplayItem[]>(() =>
    this.layoutUndoStack().map((a) => ({ label: a.label, detail: a.detail })),
  );

  private selectedPdfHandle: NodariaFileSystemFileHandle | null = null;
  private selectedVideoHandle: NodariaFileSystemFileHandle | null = null;
  private loadedLayoutLessonId: string | null = null;
  private windowSyncSub: Subscription | null = null;
  private widthResizeState: {
    key: string;
    startX: number;
    origPct: number;
    prevSavedWidth: number | undefined;
    moved: boolean;
  } | null = null;
  private heightResizeState: {
    key: string;
    startY: number;
    origPx: number;
    prevSavedHeight: number | undefined;
    moved: boolean;
  } | null = null;

  constructor() {
    effect(() => {
      if (this.workspace.showCreateLesson()) {
        requestAnimationFrame(() => {
          this.newLessonTitleInputRef?.nativeElement.focus();
        });
      }
    });

    effect(
      () => {
        const err = this.workspace.errorBanner();
        const key = 'workspace-error';
        untracked(() => {
          if (err) {
            this.toast.error(err, {
              key,
              persistent: true,
              onDismiss: () => {
                if (this.workspace.errorBanner() === err) {
                  this.workspace.errorBanner.set(null);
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
        const lesson = this.workspace.activeLesson();
        if (lesson && lesson.id !== this.loadedLayoutLessonId) {
          this.loadedLayoutLessonId = lesson.id;
          this.layoutUndoStack.set([]);
          this.loadLessonLayout(lesson.id);
          this.studyLink.setActiveLessonId(lesson.id);
          // Seed initial annotations for every block so cross-links work even before opening a section
          for (const b of lesson.blocks) {
            if (b.annotations) {
              this.studyLink.setBlockAnnotations(b.id, b.annotations);
            }
          }
          if (!this.windowSync.isPopoutMode()) {
            this.windowSync.pingPopouts(lesson.id);
          }
        }
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        if (!this.windowSync.isPopoutMode()) return;
        const lesson = this.workspace.activeLesson();
        const section = this.popoutTargetSection();
        if (lesson && section) {
          this.windowSync.popoutLessonTitle.set(lesson.title);
          this.windowSync.popoutSectionTitle.set(section.title);
          if (typeof document !== 'undefined') {
            document.title = `${section.title} — ${lesson.title} · Nodaria`;
          }
        }
      },
      { allowSignalWrites: true },
    );

    this.windowSyncSub = this.windowSync.messages$.subscribe((msg) => {
      const lesson = this.workspace.activeLesson();
      if (!lesson || (msg.lessonId && msg.lessonId !== lesson.id)) return;

      if (msg.type === 'node_draft_request' && msg.payload) {
        const hostsGraph = this.windowSync.isPopoutMode()
          ? this.windowSync.popoutSectionKey() === 'section:graph'
          : !this.windowSync.isSectionDetached(lesson.id, 'section:graph');
        if (hostsGraph) {
          const draft = msg.payload as RemoteNodeDraftPayload;
          this.pendingNodeDraft.set(draft);
          if (this.windowSync.isPopoutMode()) {
            try {
              window.focus();
            } catch {
              // Ignore
            }
          } else {
            setTimeout(() => {
              document
                .getElementById('concept-graph-section')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 50);
          }
        }
      } else if (msg.type === 'lesson_updated') {
        this.lessonApi.getLesson(lesson.id).subscribe({
          next: (fresh) => {
            this.workspace.activeLesson.set(fresh);
            this.loadLessonLayout(fresh.id);
          },
        });
      }
    });
  }

  ngOnDestroy(): void {
    this.windowSyncSub?.unsubscribe();
    this.windowSyncSub = null;
  }

  @HostListener('window:keydown.escape')
  onEscapeFullscreen(): void {
    if (this.workspace.showCreateLesson()) {
      this.workspace.showCreateLesson.set(false);
      return;
    }
    if (this.fullscreenSectionKey()) {
      this.fullscreenSectionKey.set(null);
    }
  }

  toggleSectionFullscreen(key: string): void {
    this.fullscreenSectionKey.set(this.fullscreenSectionKey() === key ? null : key);
  }

  @HostListener('window:mousemove', ['$event'])
  onWindowMouseMove(event: MouseEvent): void {
    if (this.widthResizeState && this.sectionsBoardRef) {
      const boardW = this.sectionsBoardRef.nativeElement.clientWidth || 1000;
      const dx = event.clientX - this.widthResizeState.startX;
      if (Math.abs(dx) > 3) this.widthResizeState.moved = true;
      const deltaPct = (dx / boardW) * 100;
      const nextPct = Math.round(Math.max(25, Math.min(100, this.widthResizeState.origPct + deltaPct)));
      this.sectionWidths.set({
        ...this.sectionWidths(),
        [this.widthResizeState.key]: nextPct >= 97 ? 100 : nextPct,
      });
      return;
    }

    if (this.heightResizeState) {
      const dy = event.clientY - this.heightResizeState.startY;
      if (Math.abs(dy) > 3) this.heightResizeState.moved = true;
      const nextPx = Math.round(Math.max(220, Math.min(1600, this.heightResizeState.origPx + dy)));
      this.sectionHeights.set({
        ...this.sectionHeights(),
        [this.heightResizeState.key]: nextPx,
      });
    }
  }

  @HostListener('window:mouseup')
  onWindowMouseUp(): void {
    if (this.widthResizeState || this.heightResizeState) {
      if (this.widthResizeState?.moved) {
        this.pushLayoutUndo({
          kind: 'resize_width',
          key: this.widthResizeState.key,
          prevWidth: this.widthResizeState.prevSavedWidth,
          label: 'cambiar ancho de sección',
          detail: this.getSectionDisplayTitle(this.widthResizeState.key),
        });
      }
      if (this.heightResizeState?.moved) {
        this.pushLayoutUndo({
          kind: 'resize_height',
          key: this.heightResizeState.key,
          prevHeight: this.heightResizeState.prevSavedHeight,
          label: 'cambiar alto de sección',
          detail: this.getSectionDisplayTitle(this.heightResizeState.key),
        });
      }
      this.widthResizeState = null;
      this.heightResizeState = null;
      this.resizingSectionKey.set(null);
      this.persistLessonLayout();
    }
  }

  ngOnInit(): void {
    if (this.windowSync.isPopoutMode()) {
      const lessonId = this.windowSync.popoutLessonId();
      const sectionKey = this.windowSync.popoutSectionKey();
      if (lessonId && sectionKey) {
        this.workspace.loadingLesson.set(true);
        this.lessonApi.getLesson(lessonId).subscribe({
          next: (lesson) => {
            this.workspace.activeLesson.set(lesson);
            this.workspace.loadingLesson.set(false);
            this.studyLink.setActiveLessonId(lesson.id);
            this.windowSync.announcePopoutReady(lesson.id, sectionKey);
          },
          error: () => {
            this.workspace.errorBanner.set('No se pudo cargar la sección en esta ventana.');
            this.workspace.loadingLesson.set(false);
          },
        });
      }
      return;
    }
    this.workspace.loadLessons();
  }

  onDetachOrFocusSection(lessonId: string, sectionKey: string): void {
    if (this.windowSync.isSectionDetached(lessonId, sectionKey)) {
      this.windowSync.focusDetachedSection(lessonId, sectionKey);
      return;
    }
    if (this.fullscreenSectionKey() === sectionKey) {
      this.fullscreenSectionKey.set(null);
    }
    const res = this.windowSync.detachSection(lessonId, sectionKey);
    if (res.blocked) {
      this.workspace.errorBanner.set(
        'Tu navegador bloqueó la apertura de una nueva ventana. Permite ventanas emergentes para este sitio en la barra de dirección y vuelve a pulsar «Otra ventana».',
      );
    }
  }

  // --- Flexible Section Layout (Drag Reorder & Resize) ---
  getSectionWidthPct(key: string): number {
    return this.sectionWidths()[key] ?? 100;
  }

  getSectionHeightPx(key: string): number | null {
    return this.sectionHeights()[key] ?? null;
  }

  setSectionWidthPct(key: string, pct: number): void {
    const prev = this.sectionWidths()[key];
    if ((prev ?? 100) === pct) return;
    this.pushLayoutUndo({
      kind: 'resize_width',
      key,
      prevWidth: prev,
      label: `cambiar ancho a ${pct}%`,
      detail: this.getSectionDisplayTitle(key),
    });
    this.sectionWidths.set({ ...this.sectionWidths(), [key]: pct });
    this.persistLessonLayout();
  }

  startSectionWidthResize(event: MouseEvent, key: string): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.resizingSectionKey.set(key);
    this.widthResizeState = {
      key,
      startX: event.clientX,
      origPct: this.getSectionWidthPct(key),
      prevSavedWidth: this.sectionWidths()[key],
      moved: false,
    };
  }

  startSectionHeightResize(event: MouseEvent, key: string): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const tile = (event.currentTarget as HTMLElement).closest('.section-tile');
    const frame = tile?.querySelector<HTMLElement>('.section-body-frame');
    const currentH = frame?.offsetHeight ?? 480;
    this.resizingSectionKey.set(key);
    this.heightResizeState = {
      key,
      startY: event.clientY,
      origPx: currentH,
      prevSavedHeight: this.sectionHeights()[key],
      moved: false,
    };
  }

  onSectionDragStart(event: DragEvent, key: string): void {
    this.draggingSectionKey.set(key);
    event.dataTransfer?.setData('text/plain', key);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  onSectionDragOver(event: DragEvent, targetKey: string): void {
    const src = this.draggingSectionKey();
    if (!src || src === targetKey) return;
    event.preventDefault();
    this.dragOverSectionKey.set(targetKey);
  }

  onSectionDragLeave(targetKey: string): void {
    if (this.dragOverSectionKey() === targetKey) {
      this.dragOverSectionKey.set(null);
    }
  }

  onSectionDrop(event: DragEvent, targetKey: string): void {
    event.preventDefault();
    const src = this.draggingSectionKey();
    this.draggingSectionKey.set(null);
    this.dragOverSectionKey.set(null);
    if (!src || src === targetKey) return;

    const keys = this.orderedSections().map((s) => s.key);
    const fromIdx = keys.indexOf(src);
    const toIdx = keys.indexOf(targetKey);
    if (fromIdx < 0 || toIdx < 0) return;

    keys.splice(fromIdx, 1);
    keys.splice(toIdx, 0, src);
    this.applyNewSectionOrder(keys);
  }

  onSectionDragEnd(): void {
    this.draggingSectionKey.set(null);
    this.dragOverSectionKey.set(null);
  }

  moveSectionStep(key: string, delta: -1 | 1): void {
    const keys = this.orderedSections().map((s) => s.key);
    const idx = keys.indexOf(key);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= keys.length) return;
    [keys[idx], keys[target]] = [keys[target], keys[idx]];
    this.applyNewSectionOrder(keys);
  }

  startSectionRename(section: {
    key: string;
    kind: 'block' | 'graph';
    title: string;
    block?: LessonBlock;
  }): void {
    this.editingSectionKey.set(section.key);
    this.editingSectionTitle.set(section.title);
  }

  cancelSectionRename(): void {
    this.editingSectionKey.set(null);
    this.editingSectionTitle.set('');
  }

  saveSectionRename(section: {
    key: string;
    kind: 'block' | 'graph';
    title: string;
    block?: LessonBlock;
  }): void {
    const nextTitle = this.editingSectionTitle().trim();
    this.editingSectionKey.set(null);

    if (section.kind === 'graph') {
      const prevTitle = this.graphSectionTitle();
      if (prevTitle !== nextTitle) {
        this.pushLayoutUndo({
          kind: 'rename_graph',
          prevTitle,
          label: 'renombrar sección',
          detail: nextTitle || 'Mapa de conceptos',
        });
      }
      this.graphSectionTitle.set(nextTitle);
      this.persistLessonLayout();
      return;
    }

    const block = section.block;
    if (!block) return;

    const prevContent = JSON.parse(JSON.stringify(block.contentJson)) as LessonBlock['contentJson'];
    const updatedContent = {
      ...(block.contentJson as unknown as Record<string, unknown>),
      title: nextTitle || null,
    };

    this.lessonApi
      .updateBlock(block.id, {
        contentJson: updatedContent as unknown as LessonBlock['contentJson'],
      })
      .subscribe({
        next: (updatedBlock) => {
          this.pushLayoutUndo({
            kind: 'rename_block',
            blockId: block.id,
            prevContent,
            label: 'renombrar sección',
            detail: nextTitle || section.title,
          });
          const cur = this.workspace.activeLesson();
          if (cur) {
            this.workspace.setActiveLesson({
              ...cur,
              blocks: cur.blocks.map((b) => (b.id === updatedBlock.id ? updatedBlock : b)),
            });
          }
        },
        error: () => {
          this.workspace.errorBanner.set('No se pudo cambiar el nombre de la sección.');
        },
      });
  }

  resetLessonLayout(): void {
    this.pushLayoutUndo({
      kind: 'reset_layout',
      prevOrder: [...this.sectionOrder()],
      prevWidths: { ...this.sectionWidths() },
      prevHeights: { ...this.sectionHeights() },
      label: 'restablecer diseño de secciones',
    });
    this.sectionOrder.set([]);
    this.sectionWidths.set({});
    this.sectionHeights.set({});
    this.persistLessonLayout();
  }

  private getSectionDisplayTitle(key: string): string {
    return this.orderedSections().find((s) => s.key === key)?.title ?? 'Sección';
  }

  private pushLayoutUndo(action: LessonLayoutUndoAction): void {
    const next = [...this.layoutUndoStack(), action];
    if (next.length > 50) next.shift();
    this.layoutUndoStack.set(next);
  }

  async undoLastLayoutAction(): Promise<void> {
    const len = this.layoutUndoStack().length;
    if (len === 0) return;
    await this.undoLayoutActionAt(len - 1);
  }

  async undoAllLayoutActions(): Promise<void> {
    if (this.layoutUndoBusy() || this.layoutUndoStack().length === 0) return;
    this.layoutUndoBusy.set(true);
    try {
      while (this.layoutUndoStack().length > 0) {
        const stack = this.layoutUndoStack();
        const action = stack[stack.length - 1];
        this.layoutUndoStack.set(stack.slice(0, -1));
        await this.executeLayoutUndo(action);
      }
    } catch {
      this.workspace.errorBanner.set('No se pudieron deshacer todos los cambios de diseño.');
    } finally {
      this.layoutUndoBusy.set(false);
    }
  }

  async undoLayoutActionAt(index: number): Promise<void> {
    const stack = this.layoutUndoStack();
    if (this.layoutUndoBusy() || index < 0 || index >= stack.length) return;
    const action = stack[index];
    this.layoutUndoStack.set(stack.filter((_, i) => i !== index));
    this.layoutUndoBusy.set(true);
    try {
      await this.executeLayoutUndo(action);
    } catch {
      this.workspace.errorBanner.set('No se pudo deshacer el cambio de diseño seleccionado.');
    } finally {
      this.layoutUndoBusy.set(false);
    }
  }

  private async executeLayoutUndo(action: LessonLayoutUndoAction): Promise<void> {
    if (action.kind === 'rename_graph') {
      this.graphSectionTitle.set(action.prevTitle);
      this.persistLessonLayout();
      return;
    }

    if (action.kind === 'rename_block') {
      const updatedBlock = await firstValueFrom(
        this.lessonApi.updateBlock(action.blockId, { contentJson: action.prevContent }),
      );
      const cur = this.workspace.activeLesson();
      if (cur) {
        this.workspace.setActiveLesson({
          ...cur,
          blocks: cur.blocks.map((b) => (b.id === updatedBlock.id ? updatedBlock : b)),
        });
      }
      return;
    }

    if (action.kind === 'resize_width') {
      const next = { ...this.sectionWidths() };
      if (action.prevWidth === undefined) {
        delete next[action.key];
      } else {
        next[action.key] = action.prevWidth;
      }
      this.sectionWidths.set(next);
      this.persistLessonLayout();
      return;
    }

    if (action.kind === 'resize_height') {
      const next = { ...this.sectionHeights() };
      if (action.prevHeight === undefined) {
        delete next[action.key];
      } else {
        next[action.key] = action.prevHeight;
      }
      this.sectionHeights.set(next);
      this.persistLessonLayout();
      return;
    }

    if (action.kind === 'reorder_sections') {
      this.sectionOrder.set(action.prevOrder);
      this.persistLessonLayout();
      return;
    }

    if (action.kind === 'reset_layout') {
      this.sectionOrder.set(action.prevOrder);
      this.sectionWidths.set(action.prevWidths);
      this.sectionHeights.set(action.prevHeights);
      this.persistLessonLayout();
    }
  }

  private applyNewSectionOrder(keys: string[]): void {
    this.pushLayoutUndo({
      kind: 'reorder_sections',
      prevOrder: [...this.sectionOrder()],
      label: 'reordenar secciones',
    });
    this.sectionOrder.set(keys);
    this.persistLessonLayout();

    // Persist block ordering to backend as well when blocks were reordered
    const lesson = this.workspace.activeLesson();
    if (!lesson || lesson.blocks.length < 2) return;
    const orderedBlockIds = keys
      .filter((k) => k.startsWith('block:'))
      .map((k) => k.slice('block:'.length));
    if (orderedBlockIds.length === lesson.blocks.length) {
      this.lessonApi.reorderBlocks(lesson.id, orderedBlockIds).subscribe({
        next: (reorderedBlocks) => {
          const cur = this.workspace.activeLesson();
          if (cur && cur.id === lesson.id) {
            this.workspace.setActiveLesson({ ...cur, blocks: reorderedBlocks });
          }
        },
      });
    }
  }

  private loadLessonLayout(lessonId: string): void {
    try {
      const raw = localStorage.getItem(`nodaria_lesson_layout_${lessonId}`);
      if (!raw) {
        this.sectionOrder.set([]);
        this.sectionWidths.set({});
        this.sectionHeights.set({});
        this.graphSectionTitle.set('');
        return;
      }
      const parsed = JSON.parse(raw) as {
        order?: string[];
        widths?: Record<string, number>;
        heights?: Record<string, number>;
        graphTitle?: string;
      };
      this.sectionOrder.set(Array.isArray(parsed.order) ? parsed.order : []);
      this.sectionWidths.set(parsed.widths && typeof parsed.widths === 'object' ? parsed.widths : {});
      this.sectionHeights.set(parsed.heights && typeof parsed.heights === 'object' ? parsed.heights : {});
      this.graphSectionTitle.set(typeof parsed.graphTitle === 'string' ? parsed.graphTitle : '');
    } catch {
      this.sectionOrder.set([]);
      this.sectionWidths.set({});
      this.sectionHeights.set({});
      this.graphSectionTitle.set('');
    }
  }

  private persistLessonLayout(): void {
    const lesson = this.workspace.activeLesson();
    if (!lesson) return;
    try {
      localStorage.setItem(
        `nodaria_lesson_layout_${lesson.id}`,
        JSON.stringify({
          order: this.sectionOrder(),
          widths: this.sectionWidths(),
          heights: this.sectionHeights(),
          graphTitle: this.graphSectionTitle(),
        }),
      );
    } catch {
      // Ignore storage errors
    }
  }

  formatBlockType(type: BlockType): string {
    if (type === 'pdf_document') return 'Documento PDF';
    if (type === 'video_interactive') return 'Video interactivo';
    return 'Texto de estudio';
  }

  createLesson(): void {
    const title = this.newLessonTitle().trim();
    if (!title) {
      return;
    }

    this.busy.set(true);
    this.workspace.errorBanner.set(null);

    const rawOrder = this.newChapterOrder();
    const chapterOrder =
      rawOrder !== null && rawOrder !== undefined && String(rawOrder) !== ''
        ? Number(rawOrder)
        : null;

    this.lessonApi
      .createLesson({
        title,
        bookTitle: this.newBookTitle().trim() || null,
        chapterOrder: Number.isInteger(chapterOrder) ? chapterOrder : null,
        description: this.newLessonDesc().trim() || null,
      })
      .subscribe({
        next: (created) => {
          this.workspace.setLessons([created, ...this.workspace.lessons()]);
          this.workspace.setActiveLesson(created);
          this.newLessonTitle.set('');
          this.newBookTitle.set('');
          this.newChapterOrder.set(null);
          this.newLessonDesc.set('');
          this.workspace.showCreateLesson.set(false);
          this.busy.set(false);
          this.mascot.onLessonLoaded(created.title);
        },
        error: () => {
          this.workspace.errorBanner.set('No se pudo crear la lección. Intenta nuevamente.');
          this.busy.set(false);
        },
      });
  }

  async pickPdfDirect(): Promise<void> {
    try {
      const picked = await this.pdfStorage.pickPdfWithFileSystemAccess();
      if (!picked) {
        return;
      }
      this.selectedPdfFile.set(picked.file);
      this.selectedPdfHandle = picked.handle;
    } catch {
      this.workspace.errorBanner.set('No se pudo abrir el documento PDF seleccionado.');
    }
  }

  onPdfFileChosen(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.selectedPdfFile.set(input.files?.[0] ?? null);
    this.selectedPdfHandle = null;
  }

  async submitPdfBlock(): Promise<void> {
    const lesson = this.workspace.activeLesson();
    const file = this.selectedPdfFile();
    if (!lesson || !file) {
      return;
    }

    this.busy.set(true);
    this.workspace.errorBanner.set(null);

    try {
      const tempUrl = URL.createObjectURL(file);
      let totalPages = 1;
      let pdfFingerprint: string | undefined;
      try {
        const doc = await pdfjsLib.getDocument({ url: tempUrl }).promise;
        totalPages = doc.numPages;
        pdfFingerprint = this.interop.getDocumentFingerprint(doc);
        await doc.destroy();
      } finally {
        URL.revokeObjectURL(tempUrl);
      }

      const fileKey = this.pdfStorage.buildFileKey(file, pdfFingerprint);

      if (this.selectedPdfHandle) {
        await this.pdfStorage.saveFileHandle(
          fileKey,
          this.selectedPdfHandle,
          file,
          pdfFingerprint,
        );
      } else {
        await this.pdfStorage.saveFile(fileKey, file, pdfFingerprint);
      }

      const savedPrefs = this.pdfViewPrefs.getPrefs([pdfFingerprint, fileKey, file.name]);
      const restoredPage = Math.max(
        1,
        Math.min(savedPrefs?.lastPage ?? 1, totalPages),
      );
      const restoredDeletedUids = savedPrefs?.deletedExternalUids ?? [];

      const contentJson: PdfDocumentContent = {
        ...(this.newBlockTitle().trim() ? { title: this.newBlockTitle().trim() } : {}),
        fileName: file.name,
        fileKey,
        ...(pdfFingerprint ? { pdfFingerprint } : {}),
        totalPages,
        lastPage: restoredPage,
        ...(restoredDeletedUids.length > 0 ? { deletedExternalUids: restoredDeletedUids } : {}),
      };

      this.lessonApi
        .createBlock(lesson.id, {
          type: 'pdf_document',
          contentJson,
        })
        .subscribe({
          next: (createdBlock) => {
            this.appendBlockToActiveLesson(createdBlock);
            this.workspace.addBlockMode.set(null);
            this.newBlockTitle.set('');
            this.selectedPdfFile.set(null);
            this.selectedPdfHandle = null;
            this.busy.set(false);
            this.graphRefreshToken.update((t) => t + 1);
            this.mascot.onPdfLinked(file.name);
          },
          error: () => {
            this.workspace.errorBanner.set('No se pudo agregar el documento PDF a la lección.');
            this.busy.set(false);
          },
        });
    } catch {
      this.workspace.errorBanner.set('No se pudo leer el documento PDF seleccionado.');
      this.busy.set(false);
    }
  }

  canSubmitVideoBlock(): boolean {
    const src = this.newVideoSourceType();
    if (src === 'local_file') return this.selectedVideoFile() !== null;
    if (src === 'google_drive') return this.newDriveVideoUrl().trim().length > 0;
    return this.newYoutubeUrl().trim().length > 0;
  }

  async pickLocalVideoDirect(): Promise<void> {
    try {
      const picked = await this.videoStorage.pickVideoWithFileSystemAccess();
      if (!picked) return;
      this.selectedVideoFile.set(picked.file);
      this.selectedVideoHandle = picked.handle;
    } catch {
      this.workspace.errorBanner.set('No se pudo abrir el archivo de video seleccionado.');
    }
  }

  onLocalVideoFileChosen(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.selectedVideoFile.set(input.files?.[0] ?? null);
    this.selectedVideoHandle = null;
  }

  async submitVideoBlock(): Promise<void> {
    const lesson = this.workspace.activeLesson();
    if (!lesson) return;

    const src = this.newVideoSourceType();
    const cleanTitle = this.newBlockTitle().trim();

    if (src === 'local_file') {
      const file = this.selectedVideoFile();
      if (!file) return;

      this.busy.set(true);
      this.workspace.errorBanner.set(null);
      try {
        const localFileKey = this.videoStorage.buildVideoKey(file);
        if (this.selectedVideoHandle) {
          await this.videoStorage.saveVideoHandle(localFileKey, this.selectedVideoHandle, file);
        } else {
          await this.videoStorage.saveVideoBlob(localFileKey, file);
        }

        this.lessonApi
          .createBlock(lesson.id, {
            type: 'video_interactive',
            contentJson: {
              ...(cleanTitle ? { title: cleanTitle } : {}),
              sourceType: 'local_file',
              localFileKey,
              localFileName: file.name,
              localMimeType: file.type || 'video/mp4',
            },
          })
          .subscribe({
            next: (createdBlock) => {
              this.appendBlockToActiveLesson(createdBlock);
              this.workspace.addBlockMode.set(null);
              this.newBlockTitle.set('');
              this.selectedVideoFile.set(null);
              this.selectedVideoHandle = null;
              this.busy.set(false);
            },
            error: () => {
              this.workspace.errorBanner.set('No se pudo agregar el video local a la lección.');
              this.busy.set(false);
            },
          });
      } catch {
        this.workspace.errorBanner.set('No se pudo guardar la referencia del video local.');
        this.busy.set(false);
      }
      return;
    }

    if (src === 'google_drive') {
      const rawDrive = this.newDriveVideoUrl().trim();
      const driveFileId = extractGoogleDriveFileId(rawDrive);
      if (!driveFileId) {
        this.workspace.errorBanner.set(
          'El enlace del video de Google Drive no parece válido. Copia el enlace completo del archivo e intenta nuevamente.',
        );
        return;
      }

      this.busy.set(true);
      this.workspace.errorBanner.set(null);
      this.lessonApi
        .createBlock(lesson.id, {
          type: 'video_interactive',
          contentJson: {
            ...(cleanTitle ? { title: cleanTitle } : {}),
            sourceType: 'google_drive',
            driveFileId,
            driveUrl: rawDrive.startsWith('http')
              ? rawDrive
              : `https://drive.google.com/file/d/${driveFileId}/view`,
            drivePlayMode: this.newDrivePlayMode(),
          },
        })
        .subscribe({
          next: (createdBlock) => {
            this.appendBlockToActiveLesson(createdBlock);
            this.workspace.addBlockMode.set(null);
            this.newBlockTitle.set('');
            this.newDriveVideoUrl.set('');
            this.busy.set(false);
          },
          error: () => {
            this.workspace.errorBanner.set('No se pudo agregar el video de Google Drive a la lección.');
            this.busy.set(false);
          },
        });
      return;
    }

    const rawUrl = this.newYoutubeUrl().trim();
    if (!rawUrl) {
      return;
    }

    const videoId = extractYoutubeVideoId(rawUrl);
    if (!videoId) {
      this.workspace.errorBanner.set(
        'El enlace de YouTube no parece válido. Copia la dirección completa del video e intenta nuevamente.',
      );
      return;
    }

    this.busy.set(true);
    this.workspace.errorBanner.set(null);

    this.lessonApi
      .createBlock(lesson.id, {
        type: 'video_interactive',
        contentJson: {
          ...(cleanTitle ? { title: cleanTitle } : {}),
          sourceType: 'youtube',
          youtubeUrl:
            rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
              ? rawUrl
              : `https://www.youtube.com/watch?v=${videoId}`,
          youtubeVideoId: videoId,
        },
      })
      .subscribe({
        next: (createdBlock) => {
          this.appendBlockToActiveLesson(createdBlock);
          this.workspace.addBlockMode.set(null);
          this.newBlockTitle.set('');
          this.newYoutubeUrl.set('');
          this.busy.set(false);
        },
        error: () => {
          this.workspace.errorBanner.set('No se pudo agregar el video a la lección.');
          this.busy.set(false);
        },
      });
  }

  submitRichTextBlock(): void {
    const lesson = this.workspace.activeLesson();
    const plainText = this.newPlainText().trim();
    if (!lesson || !plainText) {
      return;
    }

    this.busy.set(true);
    this.workspace.errorBanner.set(null);

    this.lessonApi
      .createBlock(lesson.id, {
        type: 'rich_text',
        contentJson: {
          ...(this.newBlockTitle().trim() ? { title: this.newBlockTitle().trim() } : {}),
          plainText,
        },
      })
      .subscribe({
        next: (createdBlock) => {
          this.appendBlockToActiveLesson(createdBlock);
          this.workspace.addBlockMode.set(null);
          this.newBlockTitle.set('');
          this.newPlainText.set('');
          this.busy.set(false);
        },
        error: () => {
          this.workspace.errorBanner.set('No se pudo agregar el texto a la lección.');
          this.busy.set(false);
        },
      });
  }

  private getBlockTitle(block: LessonBlock): string {
    const content = block.contentJson as { title?: string; fileName?: string; localFileName?: string; driveFileName?: string };
    if (content?.title?.trim()) return content.title.trim();
    if (block.type === 'pdf_document') return content?.fileName || 'Documento PDF';
    if (block.type === 'video_interactive') {
      return content?.localFileName || content?.driveFileName || 'Video interactivo';
    }
    return 'Texto de estudio';
  }

  async deleteBlock(block: LessonBlock): Promise<void> {
    const titleText = this.getBlockTitle(block);
    if (block.type === 'pdf_document') {
      const ok = await this.dialog.confirm({
        title: 'Quitar documento PDF de la lección',
        message: `¿Seguro que quieres quitar el documento PDF “${titleText}” de la lección?`,
        details: [
          'Si solo deseas cambiar o volver a conectar el archivo sin perder tus anotaciones, usa "Revincular archivo" dentro del visor.',
          'Tus conceptos del mapa y tus preferencias de vista (página, zoom y disposición) se conservarán y volverán a conectarse cuando agregues el mismo PDF nuevamente.',
          'El archivo PDF original de tu equipo nunca se borra.',
        ],
        confirmLabel: 'Eliminar sección',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!ok) {
        return;
      }
    } else if (block.type === 'video_interactive') {
      const ok = await this.dialog.confirm({
        title: 'Eliminar sección de video',
        message: `¿Seguro que quieres eliminar el video “${titleText}” de esta lección?`,
        details: [
          'Se eliminarán sus pausas interactivas, notas, textos libres y capítulos asociados en esta lección.',
          'Si es un video local de tu equipo, el archivo original nunca se borra.',
        ],
        confirmLabel: 'Eliminar sección',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!ok) {
        return;
      }
    } else {
      const ok = await this.dialog.confirm({
        title: 'Eliminar sección de texto',
        message: `¿Seguro que quieres eliminar la sección “${titleText}” de esta lección?`,
        details: ['Esta acción quitará el bloque de texto y sus anotaciones de la lección.'],
        confirmLabel: 'Eliminar sección',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!ok) {
        return;
      }
    }

    this.lessonApi.deleteBlock(block.id).subscribe({
      next: () => {
        const current = this.workspace.activeLesson();
        if (!current) return;
        this.workspace.setActiveLesson({
          ...current,
          blocks: current.blocks.filter((b) => b.id !== block.id),
        });
        this.graphRefreshToken.update((t) => t + 1);
      },
      error: () => {
        this.workspace.errorBanner.set('No se pudo eliminar la sección.');
      },
    });
  }

  onBlockAnnotationsChanged(blockId: string, annotations: TextAnnotation[]): void {
    const current = this.workspace.activeLesson();
    if (!current) return;
    this.workspace.setActiveLesson({
      ...current,
      blocks: current.blocks.map((b) => (b.id === blockId ? { ...b, annotations } : b)),
    });
  }

  onCrossLinkAnnotationAdded(event: { blockId: string; annotation: TextAnnotation }): void {
    const current = this.workspace.activeLesson();
    if (!current) return;
    this.workspace.setActiveLesson({
      ...current,
      blocks: current.blocks.map((b) =>
        b.id === event.blockId
          ? { ...b, annotations: [...(b.annotations ?? []), event.annotation] }
          : b,
      ),
    });
    this.studyLink.notifyAnnotationUpdated(event.annotation);
  }

  onBlockCheckpointsChanged(blockId: string, checkpoints: VideoCheckpoint[]): void {
    const current = this.workspace.activeLesson();
    if (!current) return;
    this.workspace.setActiveLesson({
      ...current,
      blocks: current.blocks.map((b) => (b.id === blockId ? { ...b, checkpoints } : b)),
    });
  }

  onBlockUpdated(updatedBlock: LessonBlock): void {
    const current = this.workspace.activeLesson();
    if (!current) return;
    const prevBlock = current.blocks.find((b) => b.id === updatedBlock.id);
    const prevFp =
      prevBlock?.type === 'pdf_document'
        ? (prevBlock.contentJson as PdfDocumentContent).pdfFingerprint
        : undefined;
    const nextFp =
      updatedBlock.type === 'pdf_document'
        ? (updatedBlock.contentJson as PdfDocumentContent).pdfFingerprint
        : undefined;

    this.workspace.setActiveLesson({
      ...current,
      blocks: current.blocks.map((b) => (b.id === updatedBlock.id ? updatedBlock : b)),
    });

    // Only refresh graph when a PDF fingerprint was newly linked/changed (avoid resetting graph on routine lastPage saves!)
    if (updatedBlock.type === 'pdf_document' && nextFp && nextFp !== prevFp) {
      this.graphRefreshToken.update((t) => t + 1);
    }
  }

  onNodeRequestedFromPdf(request: NodeFromPdfRequest): void {
    const lesson = this.workspace.activeLesson();
    const graphIsRemote =
      this.windowSync.isPopoutMode() ||
      (lesson !== null && this.windowSync.isSectionDetached(lesson.id, 'section:graph'));

    if (graphIsRemote && lesson) {
      this.windowSync.post(lesson.id, 'node_draft_request', {
        sourceKind: 'pdf',
        ...request,
      } satisfies RemoteNodeDraftPayload);
      if (!this.windowSync.isPopoutMode()) {
        this.windowSync.focusDetachedSection(lesson.id, 'section:graph');
      }
      return;
    }

    this.pendingNodeDraft.set(request);
    setTimeout(() => {
      document
        .getElementById('concept-graph-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }

  onNodeRequestedFromVideo(request: NodeFromVideoRequest): void {
    const lesson = this.workspace.activeLesson();
    const graphIsRemote =
      this.windowSync.isPopoutMode() ||
      (lesson !== null && this.windowSync.isSectionDetached(lesson.id, 'section:graph'));

    if (graphIsRemote && lesson) {
      this.windowSync.post(lesson.id, 'node_draft_request', {
        sourceKind: 'video',
        ...request,
      } satisfies RemoteNodeDraftPayload);
      if (!this.windowSync.isPopoutMode()) {
        this.windowSync.focusDetachedSection(lesson.id, 'section:graph');
      }
      return;
    }

    this.pendingNodeDraft.set(request);
    setTimeout(() => {
      document
        .getElementById('concept-graph-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }

  onJumpToPdfPage(event: {
    blockId: string | null;
    pageNumber: number;
    annotationId?: string | null;
    nodeId?: string;
  }): void {
    // StudyLinkService.pdfFocusRequest already drives PdfViewerComponent cleanly preserving zoom & exact spread.
    // Only use legacy jumpToken fallback when no nodeId/annotationId focus request was issued.
    if (!event.nodeId && !event.annotationId) {
      this.jumpTargetBlockId.set(event.blockId);
      this.jumpTargetPage.set(event.pageNumber);
      this.jumpToken.update((t) => t + 1);
    }
  }

  asRichText(block: LessonBlock): RichTextContent {
    return block.contentJson as RichTextContent;
  }

  private appendBlockToActiveLesson(block: LessonBlock): void {
    const current = this.workspace.activeLesson();
    if (!current) return;
    this.workspace.setActiveLesson({
      ...current,
      blocks: [...current.blocks, block],
    });
    this.focusAndCelebrateNewSection(block);
  }

  private focusAndCelebrateNewSection(block: LessonBlock): void {
    this.newlyCreatedBlockId.set(block.id);
    if (this.newlyCreatedClearTimer) {
      clearTimeout(this.newlyCreatedClearTimer);
    }
    this.newlyCreatedClearTimer = setTimeout(() => {
      if (this.newlyCreatedBlockId() === block.id) {
        this.newlyCreatedBlockId.set(null);
      }
      this.newlyCreatedClearTimer = null;
    }, 4200);

    const selector = `.section-tile[data-block-id="${block.id}"]`;
    const title =
      (block.contentJson as { title?: string })?.title?.trim() ||
      (block.type === 'pdf_document'
        ? 'PDF'
        : block.type === 'video_interactive'
          ? 'Video'
          : 'Texto');

    setTimeout(() => {
      const tile = document.querySelector<HTMLElement>(selector);
      if (!tile) return;

      const header =
        document.querySelector<HTMLElement>('.topbar') ??
        document.querySelector<HTMLElement>('.popout-topbar');
      const offsetTop = header ? Math.round(header.getBoundingClientRect().height + 16) : 72;
      const targetY = Math.max(0, Math.round(tile.getBoundingClientRect().top + window.scrollY - offsetTop));

      window.scrollTo({ top: targetY, behavior: 'smooth' });
      try {
        tile.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors
      }

      // Let the smooth scroll land so the user sees the new section, then launch Nodaria's victory lap!
      setTimeout(() => {
        this.mascot.celebrateNewSection(selector, title);
      }, 480);
    }, 90);
  }
}
