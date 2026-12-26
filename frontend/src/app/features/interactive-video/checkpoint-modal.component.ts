import { CommonModule } from '@angular/common';
import {
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  Output,
  signal,
  SimpleChanges,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VideoCheckpoint } from '../../core/models/checkpoint.model';
import { LessonApiService } from '../../core/services/lesson-api.service';
import { MascotService } from '../../core/services/mascot.service';
import { formatTimestamp } from './youtube.util';

interface AttemptFeedback {
  isCorrect: boolean | null;
  correctOptionIndex?: number | null;
  referenceAnswer?: string | null;
  explanation?: string | null;
  offlineFallback: boolean;
}

@Component({
  selector: 'app-checkpoint-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="modal-backdrop no-print" role="dialog" aria-modal="true" aria-labelledby="cp-title">
      <div class="modal-card card">
        <header class="modal-header">
          <div class="modal-badges">
            <span class="badge badge-primary">
              Pausa interactiva · {{ formatTime(checkpoint.timestampSec) }}
            </span>
            @if (reviewMode) {
              <span class="badge badge-emerald">Modo repaso</span>
            }
          </div>
          <h3 id="cp-title">{{ checkpoint.prompt }}</h3>
        </header>

        <div class="modal-body">
          @if (checkpoint.questionType === 'multiple_choice') {
            <div class="options-list">
              @for (opt of checkpoint.options ?? []; track $index) {
                <button
                  type="button"
                  class="option-btn"
                  [class.selected]="selectedOptionIndex() === $index"
                  [class.correct]="
                    feedback() !== null && feedback()!.correctOptionIndex === $index
                  "
                  [class.incorrect]="
                    feedback() !== null &&
                    selectedOptionIndex() === $index &&
                    feedback()!.isCorrect === false
                  "
                  [disabled]="feedback() !== null"
                  (click)="selectedOptionIndex.set($index)"
                >
                  <span class="option-letter">{{ getLetter($index) }}</span>
                  <span>{{ opt }}</span>
                </button>
              }
            </div>
          } @else {
            <div class="text-answer-box">
              <label for="cp-answer">Tu respuesta:</label>
              <textarea
                id="cp-answer"
                class="textarea"
                rows="3"
                placeholder="Escribe tu respuesta con tus palabras…"
                [disabled]="feedback() !== null"
                [ngModel]="answerText()"
                (ngModelChange)="answerText.set($event)"
              ></textarea>
            </div>
          }

          @if (feedback(); as fb) {
            <div
              class="feedback-box"
              [class.is-correct]="fb.isCorrect === true"
              [class.is-incorrect]="fb.isCorrect === false"
              [class.is-neutral]="fb.isCorrect === null"
            >
              <strong class="feedback-title">
                @if (fb.isCorrect === true) {
                  ¡Respuesta correcta!
                } @else if (fb.isCorrect === false) {
                  Respuesta incorrecta
                } @else {
                  Respuesta registrada
                }
              </strong>

              @if (fb.referenceAnswer) {
                <p class="feedback-detail">
                  <strong>Referencia:</strong> {{ fb.referenceAnswer }}
                </p>
              }

              @if (fb.explanation) {
                <p class="feedback-detail">
                  <strong>Explicación:</strong> {{ fb.explanation }}
                </p>
              }

              @if (fb.offlineFallback) {
                <p class="offline-note">
                  Aviso: no se pudo guardar tu respuesta por falta de conexión, pero puedes
                  continuar estudiando.
                </p>
              }
            </div>
          }
        </div>

        <footer class="modal-footer">
          @if (feedback() === null) {
            @if (reviewMode) {
              <button type="button" class="btn" (click)="closeReview.emit()">Cerrar</button>
            }
            <button
              type="button"
              class="btn btn-primary"
              [disabled]="submitting() || !canSubmit()"
              (click)="submitAnswer()"
            >
              {{ submitting() ? 'Verificando...' : 'Enviar respuesta' }}
            </button>
          } @else {
            <button
              type="button"
              class="btn btn-emerald"
              (click)="reviewMode ? closeReview.emit() : continuePlayback.emit(checkpoint)"
            >
              {{ reviewMode ? 'Cerrar repaso' : 'Continuar video' }}
            </button>
          }
        </footer>
      </div>
    </div>
  `,
  styleUrl: './checkpoint-modal.component.css',
})
export class CheckpointModalComponent implements OnChanges {
  private readonly lessonApi = inject(LessonApiService);
  private readonly mascot = inject(MascotService);

  @Input({ required: true }) checkpoint!: VideoCheckpoint;
  @Input() reviewMode = false;

  @Output() continuePlayback = new EventEmitter<VideoCheckpoint>();
  @Output() closeReview = new EventEmitter<void>();

  readonly selectedOptionIndex = signal<number | null>(null);
  readonly answerText = signal('');
  readonly submitting = signal(false);
  readonly feedback = signal<AttemptFeedback | null>(null);

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['checkpoint']) {
      this.selectedOptionIndex.set(null);
      this.answerText.set('');
      this.submitting.set(false);
      this.feedback.set(null);
    }
  }

  canSubmit(): boolean {
    if (this.checkpoint.questionType === 'multiple_choice') {
      return this.selectedOptionIndex() !== null;
    }
    return this.answerText().trim().length > 0;
  }

  submitAnswer(): void {
    if (!this.canSubmit() || this.submitting()) {
      return;
    }

    const payload =
      this.checkpoint.questionType === 'multiple_choice'
        ? { selectedOptionIndex: this.selectedOptionIndex()! }
        : { answerText: this.answerText().trim() };

    this.submitting.set(true);

    this.lessonApi.submitCheckpointAttempt(this.checkpoint.id, payload).subscribe({
      next: (res) => {
        this.feedback.set({
          isCorrect: res.isCorrect,
          correctOptionIndex: res.correctOptionIndex ?? this.checkpoint.correctOptionIndex ?? null,
          referenceAnswer: res.referenceAnswer ?? this.checkpoint.referenceAnswer ?? null,
          explanation: res.explanation ?? this.checkpoint.explanation ?? null,
          offlineFallback: false,
        });
        this.submitting.set(false);
        this.mascot.onCheckpointAnswered(res.isCorrect);
      },
      error: () => {
        // Fallback local evaluation so a transient network failure never blocks studying
        const localCorrect =
          this.checkpoint.questionType === 'multiple_choice'
            ? this.selectedOptionIndex() === this.checkpoint.correctOptionIndex
            : null;

        this.feedback.set({
          isCorrect: localCorrect,
          correctOptionIndex: this.checkpoint.correctOptionIndex ?? null,
          referenceAnswer: this.checkpoint.referenceAnswer ?? null,
          explanation: this.checkpoint.explanation ?? null,
          offlineFallback: true,
        });
        this.submitting.set(false);
        this.mascot.onCheckpointAnswered(localCorrect);
      },
    });
  }

  formatTime(sec: number): string {
    return formatTimestamp(sec);
  }

  getLetter(index: number): string {
    return String.fromCharCode(65 + index);
  }
}
