import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import * as pdfjsLib from 'pdfjs-dist';
import { TextAnnotation } from '../../core/models/annotation.model';
import {
  LessonBlock,
  PdfDocumentContent,
  RichTextContent,
} from '../../core/models/block.model';
import { VideoCheckpoint } from '../../core/models/checkpoint.model';
import { Lesson, LessonSummary } from '../../core/models/lesson.model';
import { LessonApiService } from '../../core/services/lesson-api.service';
import { MascotService } from '../../core/services/mascot.service';
import { PdfStorageService } from '../../core/services/pdf-storage.service';
import { ConceptGraphComponent } from '../concept-graph/concept-graph.component';
import { YoutubePlayerComponent } from '../interactive-video/youtube-player.component';
import { extractYoutubeVideoId } from '../interactive-video/youtube.util';
import {
  NodeFromPdfRequest,
  PdfViewerComponent,
} from '../pdf-viewer/pdf-viewer.component';

@Component({
  selector: 'app-lesson-workspace',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    PdfViewerComponent,
    ConceptGraphComponent,
    YoutubePlayerComponent,
  ],
  template: `
    <div class="workspace-shell">
      <!-- Top Bar: Lessons Navigation & Creation (Full Width) -->
      <section class="lessons-topbar card no-print">
        <div class="lessons-topbar-row">
          <div class="lessons-picker">
            <span class="lessons-label">Lecciones</span>

            @if (loadingList()) {
              <span class="topbar-hint">Cargando lecciones…</span>
            } @else if (lessons().length === 0) {
              <span class="topbar-hint">Todavía no hay lecciones creadas.</span>
            } @else {
              <div class="lesson-pills">
                @for (item of lessons(); track item.id) {
                  <div
                    class="lesson-pill"
                    [class.active]="activeLesson()?.id === item.id"
                    (click)="openLesson(item.id)"
                  >
                    <span class="lesson-pill-title">{{ item.title }}</span>
                    @if (item.bookTitle) {
                      <span class="lesson-pill-meta">
                        {{ item.bookTitle }}
                        @if (item.chapterOrder !== null && item.chapterOrder !== undefined) {
                          · Cap. {{ item.chapterOrder }}
                        }
                      </span>
                    }
                    <button
                      type="button"
                      class="pill-delete-btn"
                      title="Eliminar lección"
                      (click)="deleteLesson(item); $event.stopPropagation()"
                    >
                      ×
                    </button>
                  </div>
                }
              </div>
            }
          </div>

          <button
            type="button"
            class="btn btn-sm btn-primary create-toggle-btn"
            (click)="showCreateLesson.set(!showCreateLesson())"
          >
            {{ showCreateLesson() ? 'Cerrar formulario' : '+ Nueva lección' }}
          </button>
        </div>

        @if (showCreateLesson()) {
          <form class="create-lesson-form" (ngSubmit)="createLesson()">
            <input
              type="text"
              class="input"
              name="lessonTitle"
              placeholder="Título de la lección o capítulo *"
              [ngModel]="newLessonTitle()"
              (ngModelChange)="newLessonTitle.set($event)"
              required
            />
            <input
              type="text"
              class="input"
              name="bookTitle"
              placeholder="Libro (opcional, ej. Grokking Algorithms)"
              [ngModel]="newBookTitle()"
              (ngModelChange)="newBookTitle.set($event)"
            />
            <input
              type="number"
              class="input chapter-input"
              name="chapterOrder"
              min="0"
              placeholder="Cap. N.º"
              [ngModel]="newChapterOrder()"
              (ngModelChange)="newChapterOrder.set($event)"
            />
            <input
              type="text"
              class="input"
              name="lessonDescription"
              placeholder="Descripción breve (opcional)"
              [ngModel]="newLessonDesc()"
              (ngModelChange)="newLessonDesc.set($event)"
            />
            <button
              type="submit"
              class="btn btn-sm btn-emerald"
              [disabled]="busy() || !newLessonTitle().trim()"
            >
              Crear lección
            </button>
          </form>
        }
      </section>

      <!-- Main Full-Width Study Area -->
      <section class="study-main">
        @if (errorBanner()) {
          <div class="error-banner">{{ errorBanner() }}</div>
        }

        @if (loadingLesson()) {
          <div class="card empty-state">Cargando lección…</div>
        } @else if (!activeLesson()) {
          <div class="card empty-state">
            <h2>Bienvenido a Nodaria</h2>
            <p>
              Creá o seleccioná una lección en la barra superior para cargar un PDF anotable a
              ancho completo, construir tu red conceptual debajo o practicar con videos de YouTube.
            </p>
            <button
              type="button"
              class="btn btn-primary"
              (click)="showCreateLesson.set(true)"
            >
              Crear mi primera lección
            </button>
          </div>
        } @else {
          @let lesson = activeLesson()!;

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

            <div class="lesson-header-tools no-print">
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="addBlockMode() === 'pdf_document'"
                (click)="toggleAddBlock('pdf_document')"
              >
                + PDF local
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="addBlockMode() === 'video_interactive'"
                (click)="toggleAddBlock('video_interactive')"
              >
                + Video YouTube
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-primary]="addBlockMode() === 'rich_text'"
                (click)="toggleAddBlock('rich_text')"
              >
                + Texto
              </button>
            </div>
          </header>

          <!-- Add Block Inline Forms -->
          @if (addBlockMode() === 'pdf_document') {
            <form class="card add-block-card no-print" (ngSubmit)="submitPdfBlock()">
              <h3>Agregar documento PDF (IndexedDB local)</h3>
              <p class="form-help">
                El archivo se almacena únicamente en tu navegador (IndexedDB). A PostgreSQL solo se
                envían los metadatos (<code>fileName</code>, <code>fileKey</code>,
                <code>totalPages</code>, <code>lastPage</code>).
              </p>
              <div class="add-block-grid">
                <input
                  type="text"
                  class="input"
                  name="pdfTitle"
                  placeholder="Título del bloque (opcional)"
                  [ngModel]="newBlockTitle()"
                  (ngModelChange)="newBlockTitle.set($event)"
                />
                <label class="btn file-upload-label">
                  {{ selectedPdfFile() ? selectedPdfFile()!.name : 'Elegir archivo PDF...' }}
                  <input
                    type="file"
                    accept="application/pdf"
                    (change)="onPdfFileChosen($event)"
                    hidden
                  />
                </label>
              </div>
              <div class="add-block-actions">
                <button
                  type="submit"
                  class="btn btn-sm btn-emerald"
                  [disabled]="busy() || !selectedPdfFile()"
                >
                  {{ busy() ? 'Procesando PDF...' : 'Agregar bloque PDF' }}
                </button>
                <button type="button" class="btn btn-sm" (click)="addBlockMode.set(null)">
                  Cancelar
                </button>
              </div>
            </form>
          }

          @if (addBlockMode() === 'video_interactive') {
            <form class="card add-block-card no-print" (ngSubmit)="submitVideoBlock()">
              <h3>Agregar video interactivo de YouTube</h3>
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
                  placeholder="URL de YouTube (watch?v=, youtu.be/, /embed/, /shorts/) o ID *"
                  [ngModel]="newYoutubeUrl()"
                  (ngModelChange)="newYoutubeUrl.set($event)"
                  required
                />
              </div>
              <div class="add-block-actions">
                <button
                  type="submit"
                  class="btn btn-sm btn-primary"
                  [disabled]="busy() || !newYoutubeUrl().trim()"
                >
                  Agregar video
                </button>
                <button type="button" class="btn btn-sm" (click)="addBlockMode.set(null)">
                  Cancelar
                </button>
              </div>
            </form>
          }

          @if (addBlockMode() === 'rich_text') {
            <form class="card add-block-card no-print" (ngSubmit)="submitRichTextBlock()">
              <h3>Agregar bloque de texto</h3>
              <input
                type="text"
                class="input"
                name="textTitle"
                placeholder="Título del bloque (opcional)"
                [ngModel]="newBlockTitle()"
                (ngModelChange)="newBlockTitle.set($event)"
              />
              <textarea
                class="textarea"
                name="plainText"
                rows="4"
                placeholder="Pegá o escribí el contenido de estudio..."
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
                <button type="button" class="btn btn-sm" (click)="addBlockMode.set(null)">
                  Cancelar
                </button>
              </div>
            </form>
          }

          <!-- Full-width Blocks (PDF, Video, Rich Text) -->
          <div class="blocks-column">
            @if (lesson.blocks.length === 0) {
              <div class="card empty-blocks">
                <p>
                  Esta lección todavía no tiene bloques. Usá los botones
                  <strong>+ PDF local</strong>, <strong>+ Video YouTube</strong> o
                  <strong>+ Texto</strong> arriba para empezar.
                </p>
              </div>
            } @else {
              @for (block of lesson.blocks; track block.id) {
                <div class="block-wrapper" [attr.data-block-id]="block.id">
                  <div class="block-bar no-print">
                    <span class="block-order">#{{ $index + 1 }} · {{ block.type }}</span>
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      (click)="deleteBlock(block)"
                    >
                      Eliminar bloque
                    </button>
                  </div>

                  @if (block.type === 'pdf_document') {
                    <app-pdf-viewer
                      [block]="block"
                      [lessonId]="lesson.id"
                      [targetPage]="
                        jumpTargetBlockId() === null || jumpTargetBlockId() === block.id
                          ? jumpTargetPage()
                          : null
                      "
                      [jumpToken]="jumpToken()"
                      (annotationsChanged)="onBlockAnnotationsChanged(block.id, $event)"
                      (blockUpdated)="onBlockUpdated($event)"
                      (createNodeRequested)="onNodeRequestedFromPdf($event)"
                    />
                  } @else if (block.type === 'video_interactive') {
                    <app-youtube-player
                      [block]="block"
                      (checkpointsChanged)="onBlockCheckpointsChanged(block.id, $event)"
                    />
                  } @else {
                    <article class="card rich-text-card">
                      @if (asRichText(block).title) {
                        <h3>{{ asRichText(block).title }}</h3>
                      }
                      <p class="rich-text-body">{{ asRichText(block).plainText }}</p>
                    </article>
                  }
                </div>
              }
            }
          </div>

          <!-- Concept Graph Always Positioned Below the PDF / Blocks -->
          <div class="graph-section" id="concept-graph-section">
            <app-concept-graph
              [lessonId]="lesson.id"
              [pendingNodeDraft]="pendingNodeDraft()"
              (draftConsumed)="pendingNodeDraft.set(null)"
              (jumpToPdfPage)="onJumpToPdfPage($event)"
            />
          </div>
        }
      </section>
    </div>
  `,
  styleUrl: './lesson-workspace.component.css',
})
export class LessonWorkspaceComponent implements OnInit {
  private readonly lessonApi = inject(LessonApiService);
  private readonly pdfStorage = inject(PdfStorageService);
  private readonly mascot = inject(MascotService);

  readonly lessons = signal<LessonSummary[]>([]);
  readonly activeLesson = signal<Lesson | null>(null);
  readonly loadingList = signal(false);
  readonly loadingLesson = signal(false);
  readonly busy = signal(false);
  readonly errorBanner = signal<string | null>(null);

  readonly showCreateLesson = signal(false);
  readonly newLessonTitle = signal('');
  readonly newBookTitle = signal('');
  readonly newChapterOrder = signal<number | null>(null);
  readonly newLessonDesc = signal('');

  readonly addBlockMode = signal<'pdf_document' | 'video_interactive' | 'rich_text' | null>(null);
  readonly newBlockTitle = signal('');
  readonly selectedPdfFile = signal<File | null>(null);
  readonly newYoutubeUrl = signal('');
  readonly newPlainText = signal('');

  readonly pendingNodeDraft = signal<NodeFromPdfRequest | null>(null);
  readonly jumpTargetBlockId = signal<string | null>(null);
  readonly jumpTargetPage = signal<number | null>(null);
  readonly jumpToken = signal(0);

  ngOnInit(): void {
    this.loadLessons();
  }

  loadLessons(): void {
    this.loadingList.set(true);
    this.errorBanner.set(null);

    this.lessonApi.listLessons().subscribe({
      next: (list) => {
        this.lessons.set(list);
        this.loadingList.set(false);
        if (!this.activeLesson() && list.length > 0) {
          this.openLesson(list[0].id);
        }
      },
      error: () => {
        this.errorBanner.set(
          'No se pudo conectar con el backend (/api/lessons). Verificá que el servidor Express esté encendido.',
        );
        this.loadingList.set(false);
      },
    });
  }

  openLesson(idOrSlug: string): void {
    this.loadingLesson.set(true);
    this.errorBanner.set(null);
    this.addBlockMode.set(null);
    this.pendingNodeDraft.set(null);

    this.lessonApi.getLesson(idOrSlug).subscribe({
      next: (lesson) => {
        this.activeLesson.set(lesson);
        this.loadingLesson.set(false);
        this.mascot.onLessonLoaded(lesson.title);
      },
      error: (err) => {
        this.errorBanner.set(err?.error?.error ?? 'No se pudo cargar la lección.');
        this.loadingLesson.set(false);
      },
    });
  }

  createLesson(): void {
    const title = this.newLessonTitle().trim();
    if (!title) {
      return;
    }

    this.busy.set(true);
    this.errorBanner.set(null);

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
          this.lessons.set([created, ...this.lessons()]);
          this.activeLesson.set(created);
          this.newLessonTitle.set('');
          this.newBookTitle.set('');
          this.newChapterOrder.set(null);
          this.newLessonDesc.set('');
          this.showCreateLesson.set(false);
          this.busy.set(false);
          this.mascot.onLessonLoaded(created.title);
        },
        error: (err) => {
          this.errorBanner.set(err?.error?.error ?? 'No se pudo crear la lección.');
          this.busy.set(false);
        },
      });
  }

  deleteLesson(item: LessonSummary): void {
    this.lessonApi.deleteLesson(item.id).subscribe({
      next: () => {
        const remaining = this.lessons().filter((l) => l.id !== item.id);
        this.lessons.set(remaining);
        if (this.activeLesson()?.id === item.id) {
          this.activeLesson.set(null);
          if (remaining.length > 0) {
            this.openLesson(remaining[0].id);
          }
        }
      },
      error: (err) => {
        this.errorBanner.set(err?.error?.error ?? 'No se pudo eliminar la lección.');
      },
    });
  }

  toggleAddBlock(mode: 'pdf_document' | 'video_interactive' | 'rich_text'): void {
    this.errorBanner.set(null);
    if (this.addBlockMode() === mode) {
      this.addBlockMode.set(null);
      return;
    }
    this.addBlockMode.set(mode);
    this.newBlockTitle.set('');
    this.selectedPdfFile.set(null);
    this.newYoutubeUrl.set('');
    this.newPlainText.set('');
  }

  onPdfFileChosen(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.selectedPdfFile.set(input.files?.[0] ?? null);
  }

  async submitPdfBlock(): Promise<void> {
    const lesson = this.activeLesson();
    const file = this.selectedPdfFile();
    if (!lesson || !file) {
      return;
    }

    this.busy.set(true);
    this.errorBanner.set(null);

    try {
      const fileKey = this.pdfStorage.buildFileKey(file);
      await this.pdfStorage.saveFile(fileKey, file);

      const tempUrl = URL.createObjectURL(file);
      let totalPages = 1;
      try {
        const doc = await pdfjsLib.getDocument({ url: tempUrl }).promise;
        totalPages = doc.numPages;
        await doc.destroy();
      } finally {
        URL.revokeObjectURL(tempUrl);
      }

      const contentJson: PdfDocumentContent = {
        ...(this.newBlockTitle().trim() ? { title: this.newBlockTitle().trim() } : {}),
        fileName: file.name,
        fileKey,
        totalPages,
        lastPage: 1,
      };

      this.lessonApi
        .createBlock(lesson.id, {
          type: 'pdf_document',
          contentJson,
        })
        .subscribe({
          next: (createdBlock) => {
            this.appendBlockToActiveLesson(createdBlock);
            this.addBlockMode.set(null);
            this.selectedPdfFile.set(null);
            this.busy.set(false);
            this.mascot.onPdfLinked(file.name);
          },
          error: (err) => {
            this.errorBanner.set(err?.error?.error ?? 'No se pudo guardar el bloque PDF.');
            this.busy.set(false);
          },
        });
    } catch (err) {
      this.errorBanner.set(
        err instanceof Error ? err.message : 'No se pudo leer el archivo PDF seleccionado.',
      );
      this.busy.set(false);
    }
  }

  submitVideoBlock(): void {
    const lesson = this.activeLesson();
    const rawUrl = this.newYoutubeUrl().trim();
    if (!lesson || !rawUrl) {
      return;
    }

    const videoId = extractYoutubeVideoId(rawUrl);
    if (!videoId) {
      this.errorBanner.set(
        'URL o ID de YouTube inválido. Usá un enlace de YouTube o un ID de 11 caracteres.',
      );
      return;
    }

    this.busy.set(true);
    this.errorBanner.set(null);

    this.lessonApi
      .createBlock(lesson.id, {
        type: 'video_interactive',
        contentJson: {
          ...(this.newBlockTitle().trim() ? { title: this.newBlockTitle().trim() } : {}),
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
          this.addBlockMode.set(null);
          this.newYoutubeUrl.set('');
          this.busy.set(false);
        },
        error: (err) => {
          this.errorBanner.set(err?.error?.error ?? 'No se pudo agregar el bloque de video.');
          this.busy.set(false);
        },
      });
  }

  submitRichTextBlock(): void {
    const lesson = this.activeLesson();
    const plainText = this.newPlainText().trim();
    if (!lesson || !plainText) {
      return;
    }

    this.busy.set(true);
    this.errorBanner.set(null);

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
          this.addBlockMode.set(null);
          this.newPlainText.set('');
          this.busy.set(false);
        },
        error: (err) => {
          this.errorBanner.set(err?.error?.error ?? 'No se pudo agregar el bloque de texto.');
          this.busy.set(false);
        },
      });
  }

  deleteBlock(block: LessonBlock): void {
    this.lessonApi.deleteBlock(block.id).subscribe({
      next: () => {
        const current = this.activeLesson();
        if (!current) return;
        this.activeLesson.set({
          ...current,
          blocks: current.blocks.filter((b) => b.id !== block.id),
        });
      },
      error: (err) => {
        this.errorBanner.set(err?.error?.error ?? 'No se pudo eliminar el bloque.');
      },
    });
  }

  onBlockAnnotationsChanged(blockId: string, annotations: TextAnnotation[]): void {
    const current = this.activeLesson();
    if (!current) return;
    this.activeLesson.set({
      ...current,
      blocks: current.blocks.map((b) => (b.id === blockId ? { ...b, annotations } : b)),
    });
  }

  onBlockCheckpointsChanged(blockId: string, checkpoints: VideoCheckpoint[]): void {
    const current = this.activeLesson();
    if (!current) return;
    this.activeLesson.set({
      ...current,
      blocks: current.blocks.map((b) => (b.id === blockId ? { ...b, checkpoints } : b)),
    });
  }

  onBlockUpdated(updatedBlock: LessonBlock): void {
    const current = this.activeLesson();
    if (!current) return;
    this.activeLesson.set({
      ...current,
      blocks: current.blocks.map((b) => (b.id === updatedBlock.id ? updatedBlock : b)),
    });
  }

  onNodeRequestedFromPdf(request: NodeFromPdfRequest): void {
    this.pendingNodeDraft.set(request);
    setTimeout(() => {
      document
        .getElementById('concept-graph-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }

  onJumpToPdfPage(event: { blockId: string | null; pageNumber: number }): void {
    this.jumpTargetBlockId.set(event.blockId);
    this.jumpTargetPage.set(event.pageNumber);
    this.jumpToken.update((t) => t + 1);

    if (event.blockId) {
      const el = document.querySelector(`[data-block-id="${event.blockId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  asRichText(block: LessonBlock): RichTextContent {
    return block.contentJson as RichTextContent;
  }

  private appendBlockToActiveLesson(block: LessonBlock): void {
    const current = this.activeLesson();
    if (!current) return;
    this.activeLesson.set({
      ...current,
      blocks: [...current.blocks, block],
    });
  }
}
