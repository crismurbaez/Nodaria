import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  computed,
  ElementRef,
  EventEmitter,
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
import { LessonBlock, VideoInteractiveContent } from '../../core/models/block.model';
import {
  CheckpointQuestionType,
  VideoCheckpoint,
} from '../../core/models/checkpoint.model';
import { LessonApiService } from '../../core/services/lesson-api.service';
import {
  UndoHistoryDisplayItem,
  UndoSplitButtonComponent,
} from '../../shared/undo-split-button/undo-split-button.component';
import { CheckpointModalComponent } from './checkpoint-modal.component';
import {
  extractYoutubeVideoId,
  formatTimestamp,
  loadYouTubeIframeApi,
  YTPlayerInstance,
} from './youtube.util';

type VideoUndoAction =
  | { kind: 'create_checkpoint'; checkpoint: VideoCheckpoint; label: string }
  | { kind: 'delete_checkpoint'; checkpoint: VideoCheckpoint; label: string };

@Component({
  selector: 'app-youtube-player',
  standalone: true,
  imports: [CommonModule, FormsModule, CheckpointModalComponent, UndoSplitButtonComponent],
  template: `
    <section class="yt-block card">
      <header class="yt-header">
        <div class="yt-title-wrap">
          <span class="badge badge-primary">Video Interactivo</span>
          <h3>{{ videoContent().title || 'Video de YouTube' }}</h3>
        </div>
        <a
          class="yt-external-link no-print"
          [href]="watchUrl()"
          target="_blank"
          rel="noopener noreferrer"
        >
          Abrir en YouTube ↗
        </a>
      </header>

      <!-- Print fallback reference card -->
      <div class="print-video-card">
        <strong>Video: {{ videoContent().title || 'Video de YouTube' }}</strong>
        <p>URL: {{ watchUrl() }}</p>
      </div>

      <div class="yt-stage no-print">
        @if (playerError()) {
          <div class="yt-error-card">
            <h4>No se pudo reproducir el video integrado</h4>
            <p>{{ playerError() }}</p>
            <a
              class="btn btn-primary"
              [href]="watchUrl()"
              target="_blank"
              rel="noopener noreferrer"
            >
              Ver directamente en YouTube ↗
            </a>
          </div>
        } @else {
          <div class="yt-aspect">
            <div #ytContainer class="yt-iframe-host"></div>
          </div>
        }
      </div>

      <!-- Checkpoints List & Quick Creator -->
      <div class="cp-section no-print">
        <div class="cp-section-header">
          <h4>Pausas interactivas ({{ sortedCheckpoints().length }})</h4>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <app-undo-split-button
              [items]="undoDisplayItems()"
              [busy]="undoBusy()"
              tooltip="Deshacer último cambio en pausas del video"
              (undoOne)="undoLastVideoAction()"
              (undoItem)="undoVideoActionAt($event)"
              (undoAll)="undoAllVideoActions()"
            />
            <button
              type="button"
              class="btn btn-sm btn-primary"
              (click)="toggleCreator()"
            >
              {{ showCreator() ? 'Cerrar formulario' : '+ Agregar pausa' }}
            </button>
          </div>
        </div>

        @if (creatorError()) {
          <div class="cp-error">{{ creatorError() }}</div>
        }

        @if (showCreator()) {
          <form class="cp-form" (ngSubmit)="createCheckpoint()">
            <div class="cp-time-row">
              <label>
                Segundo exacto:
                <input
                  type="number"
                  class="input time-input"
                  name="timestampSec"
                  min="0"
                  [ngModel]="newTimestampSec()"
                  (ngModelChange)="newTimestampSec.set($event)"
                  required
                />
              </label>

              <button
                type="button"
                class="btn btn-sm btn-emerald"
                (click)="captureCurrentSecond()"
                [disabled]="!playerReady()"
              >
                Capturar segundo actual
              </button>

              <select
                class="select type-select"
                name="questionType"
                [ngModel]="newQuestionType()"
                (ngModelChange)="newQuestionType.set($event)"
              >
                <option value="multiple_choice">Opción múltiple</option>
                <option value="text_input">Respuesta abierta</option>
              </select>
            </div>

            <input
              type="text"
              class="input"
              name="prompt"
              placeholder="Consigna o pregunta para esta pausa..."
              [ngModel]="newPrompt()"
              (ngModelChange)="newPrompt.set($event)"
              required
            />

            @if (newQuestionType() === 'multiple_choice') {
              <div class="mc-options-editor">
                @for (opt of newOptions(); track $index) {
                  <div class="mc-option-row">
                    <input
                      type="radio"
                      name="correctOpt"
                      [checked]="newCorrectIndex() === $index"
                      (change)="newCorrectIndex.set($index)"
                      [title]="'Marcar opción ' + ($index + 1) + ' como correcta'"
                    />
                    <input
                      type="text"
                      class="input"
                      [name]="'opt-' + $index"
                      [placeholder]="'Opción ' + ($index + 1)"
                      [ngModel]="opt"
                      (ngModelChange)="updateOption($index, $event)"
                      required
                    />
                  </div>
                }
                <button type="button" class="btn btn-sm" (click)="addOptionRow()">
                  + Añadir opción
                </button>
              </div>
            } @else {
              <input
                type="text"
                class="input"
                name="referenceAnswer"
                placeholder="Respuesta orientativa de referencia (opcional)"
                [ngModel]="newReferenceAnswer()"
                (ngModelChange)="newReferenceAnswer.set($event)"
              />
            }

            <input
              type="text"
              class="input"
              name="explanation"
              placeholder="Explicación breve que se muestra al responder (opcional)"
              [ngModel]="newExplanation()"
              (ngModelChange)="newExplanation.set($event)"
            />

            <div class="cp-form-actions">
              <button
                type="submit"
                class="btn btn-sm btn-primary"
                [disabled]="savingCheckpoint()"
              >
                Guardar pausa
              </button>
            </div>
          </form>
        }

        @if (sortedCheckpoints().length === 0) {
          <p class="cp-empty">
            Este video aún no tiene pausas interactivas. Agrega una para detener la reproducción
            en un segundo exacto.
          </p>
        } @else {
          <ul class="cp-list">
            @for (cp of sortedCheckpoints(); track cp.id) {
              <li class="cp-item" [class.resolved]="isResolved(cp.id)">
                <div class="cp-info">
                  <span class="badge">{{ formatTime(cp.timestampSec) }}</span>
                  <span class="cp-prompt">{{ cp.prompt }}</span>
                  @if (isResolved(cp.id)) {
                    <span class="badge badge-emerald">Resuelta</span>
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
  private readonly ngZone = inject(NgZone);

  @Input({ required: true }) block!: LessonBlock;
  @Output() checkpointsChanged = new EventEmitter<VideoCheckpoint[]>();

  @ViewChild('ytContainer') ytContainerRef?: ElementRef<HTMLDivElement>;

  readonly checkpoints = signal<VideoCheckpoint[]>([]);
  readonly sortedCheckpoints = computed(() =>
    [...this.checkpoints()].sort((a, b) => a.timestampSec - b.timestampSec),
  );

  readonly playerReady = signal(false);
  readonly playerError = signal<string | null>(null);
  readonly activeCheckpoint = signal<VideoCheckpoint | null>(null);
  readonly isReviewModal = signal(false);
  readonly resolvedVersion = signal(0);

  readonly showCreator = signal(false);
  readonly creatorError = signal<string | null>(null);
  readonly savingCheckpoint = signal(false);
  readonly undoStack = signal<VideoUndoAction[]>([]);
  readonly undoBusy = signal(false);

  readonly undoDisplayItems = computed<UndoHistoryDisplayItem[]>(() =>
    this.undoStack().map((a) => ({
      label: a.label,
      detail: `${formatTimestamp(a.checkpoint.timestampSec)} · ${a.checkpoint.prompt.slice(0, 34)}`,
    })),
  );
  readonly newTimestampSec = signal(0);
  readonly newQuestionType = signal<CheckpointQuestionType>('multiple_choice');
  readonly newPrompt = signal('');
  readonly newOptions = signal<string[]>(['', '']);
  readonly newCorrectIndex = signal(0);
  readonly newReferenceAnswer = signal('');
  readonly newExplanation = signal('');

  private readonly resolvedCheckpointIds = new Set<string>();
  private player: YTPlayerInstance | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private mountedVideoId: string | null = null;
  private viewReady = false;

  videoContent(): VideoInteractiveContent {
    return this.block.contentJson as VideoInteractiveContent;
  }

  watchUrl(): string {
    const content = this.videoContent();
    const id =
      content.youtubeVideoId || extractYoutubeVideoId(content.youtubeUrl || '') || '';
    return id ? `https://www.youtube.com/watch?v=${id}` : content.youtubeUrl;
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    void this.initPlayerIfNeeded();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['block'] && this.block) {
      this.checkpoints.set(this.block.checkpoints ?? []);
      if (this.viewReady) {
        void this.initPlayerIfNeeded();
      }
    }
  }

  ngOnDestroy(): void {
    this.stopPolling();
    this.destroyPlayer();
  }

  isResolved(checkpointId: string): boolean {
    this.resolvedVersion();
    return this.resolvedCheckpointIds.has(checkpointId);
  }

  formatTime(sec: number): string {
    return formatTimestamp(sec);
  }

  captureCurrentSecond(): void {
    if (!this.player) {
      return;
    }
    const sec = Math.max(0, Math.floor(this.player.getCurrentTime()));
    this.newTimestampSec.set(sec);
  }

  toggleCreator(): void {
    this.showCreator.set(!this.showCreator());
    this.creatorError.set(null);
  }

  updateOption(index: number, value: string): void {
    const next = [...this.newOptions()];
    next[index] = value;
    this.newOptions.set(next);
  }

  addOptionRow(): void {
    this.newOptions.set([...this.newOptions(), '']);
  }

  createCheckpoint(): void {
    const prompt = this.newPrompt().trim();
    const timestampSec = Math.max(0, Math.floor(Number(this.newTimestampSec())));
    if (!prompt || !Number.isFinite(timestampSec)) {
      this.creatorError.set('Completa el segundo y la pregunta.');
      return;
    }

    const questionType = this.newQuestionType();
    let options: string[] | undefined;
    let correctOptionIndex: number | undefined;

    if (questionType === 'multiple_choice') {
      options = this.newOptions()
        .map((o) => o.trim())
        .filter((o) => o.length > 0);
      if (options.length < 2) {
        this.creatorError.set('Ingresa al menos 2 opciones válidas.');
        return;
      }
      correctOptionIndex = Math.min(this.newCorrectIndex(), options.length - 1);
    }

    this.savingCheckpoint.set(true);
    this.creatorError.set(null);

    this.lessonApi
      .createCheckpoint(this.block.id, {
        timestampSec,
        questionType,
        prompt,
        ...(questionType === 'multiple_choice' ? { options, correctOptionIndex } : {}),
        ...(questionType === 'text_input'
          ? { referenceAnswer: this.newReferenceAnswer().trim() || null }
          : {}),
        explanation: this.newExplanation().trim() || null,
      })
      .subscribe({
        next: (created) => {
          const nextList = [...this.checkpoints(), created];
          this.checkpoints.set(nextList);
          this.checkpointsChanged.emit(nextList);
          this.pushVideoUndo({
            kind: 'create_checkpoint',
            checkpoint: JSON.parse(JSON.stringify(created)) as VideoCheckpoint,
            label: 'agregar pausa interactiva',
          });
          this.newPrompt.set('');
          this.newOptions.set(['', '']);
          this.newCorrectIndex.set(0);
          this.newReferenceAnswer.set('');
          this.newExplanation.set('');
          this.showCreator.set(false);
          this.savingCheckpoint.set(false);
        },
        error: () => {
          this.creatorError.set('No se pudo guardar la pausa interactiva.');
          this.savingCheckpoint.set(false);
        },
      });
  }

  deleteCheckpoint(cp: VideoCheckpoint): void {
    const snapshot = JSON.parse(JSON.stringify(cp)) as VideoCheckpoint;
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

  private pushVideoUndo(action: VideoUndoAction): void {
    const next = [...this.undoStack(), action];
    if (next.length > 50) next.shift();
    this.undoStack.set(next);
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
        await this.executeVideoUndo(action);
      }
    } catch {
      this.creatorError.set('No se pudieron deshacer todos los cambios de las pausas.');
    } finally {
      this.undoBusy.set(false);
    }
  }

  async undoVideoActionAt(index: number): Promise<void> {
    const stack = this.undoStack();
    if (this.undoBusy() || index < 0 || index >= stack.length) return;
    const action = stack[index];
    this.undoStack.set(stack.filter((_, i) => i !== index));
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
    if (action.kind === 'create_checkpoint') {
      try {
        await firstValueFrom(this.lessonApi.deleteCheckpoint(action.checkpoint.id));
      } catch {
        // Already deleted
      }
      this.resolvedCheckpointIds.delete(action.checkpoint.id);
      this.resolvedVersion.update((v) => v + 1);
      const nextList = this.checkpoints().filter((c) => c.id !== action.checkpoint.id);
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
    }
  }

  openReviewModal(cp: VideoCheckpoint): void {
    this.stopPolling();
    try {
      this.player?.pauseVideo();
    } catch {
      // Ignore if player not ready
    }
    this.isReviewModal.set(true);
    this.activeCheckpoint.set(cp);
  }

  onContinuePlayback(cp: VideoCheckpoint): void {
    this.resolvedCheckpointIds.add(cp.id);
    this.resolvedVersion.update((v) => v + 1);
    this.activeCheckpoint.set(null);
    this.isReviewModal.set(false);

    try {
      this.player?.playVideo();
    } catch {
      // Ignore
    }
  }

  onCloseReview(): void {
    this.activeCheckpoint.set(null);
    this.isReviewModal.set(false);
  }

  private async initPlayerIfNeeded(): Promise<void> {
    const content = this.videoContent();
    const videoId =
      content.youtubeVideoId || extractYoutubeVideoId(content.youtubeUrl || '') || null;

    if (!videoId) {
      this.playerError.set('El enlace del video no es válido.');
      return;
    }

    if (this.mountedVideoId === videoId && this.player) {
      return;
    }

    this.stopPolling();
    this.destroyPlayer();
    this.resolvedCheckpointIds.clear();
    this.resolvedVersion.update((v) => v + 1);
    this.playerError.set(null);
    this.playerReady.set(false);

    try {
      const YT = await loadYouTubeIframeApi();
      const host = this.ytContainerRef?.nativeElement;
      if (!host) {
        return;
      }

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
            });
          },
          onStateChange: (event) => {
            this.ngZone.run(() => {
              if (event.data === YT.PlayerState.PLAYING) {
                this.startPolling();
              } else {
                this.stopPolling();
              }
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

  private startPolling(): void {
    if (this.pollTimer) {
      return;
    }

    this.pollTimer = setInterval(() => {
      if (!this.player || this.activeCheckpoint()) {
        return;
      }

      const currentSec = Math.floor(this.player.getCurrentTime());
      const due = this.sortedCheckpoints().find(
        (cp) =>
          cp.timestampSec <= currentSec &&
          !this.resolvedCheckpointIds.has(cp.id) &&
          cp.id !== this.activeCheckpoint()?.id,
      );

      if (due) {
        this.player.pauseVideo();
        this.stopPolling();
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
    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // Ignore
      }
      this.player = null;
    }
    this.mountedVideoId = null;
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
