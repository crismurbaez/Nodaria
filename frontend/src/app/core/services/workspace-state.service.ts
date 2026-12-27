import { inject, Injectable, signal } from '@angular/core';
import { Lesson, LessonSummary } from '../models/lesson.model';
import { LessonApiService } from './lesson-api.service';
import { MascotService } from './mascot.service';

export type AddBlockMode = 'pdf_document' | 'video_interactive' | 'rich_text' | null;

const ACTIVE_LESSON_STORAGE_KEY = 'nodaria_active_lesson_id';

@Injectable({ providedIn: 'root' })
export class WorkspaceStateService {
  private readonly lessonApi = inject(LessonApiService);
  private readonly mascot = inject(MascotService);

  readonly lessons = signal<LessonSummary[]>([]);
  readonly activeLesson = signal<Lesson | null>(null);
  readonly loadingList = signal(false);
  readonly loadingLesson = signal(false);
  readonly errorBanner = signal<string | null>(null);

  readonly showCreateLesson = signal(false);
  readonly addBlockMode = signal<AddBlockMode>(null);

  loadLessons(): void {
    this.loadingList.set(true);
    this.errorBanner.set(null);

    this.lessonApi.listLessons().subscribe({
      next: (list) => {
        this.lessons.set(list);
        this.loadingList.set(false);
        if (!this.activeLesson() && list.length > 0) {
          const savedId = this.readSavedLessonId();
          const target = savedId ? list.find((l) => l.id === savedId) : null;
          this.openLesson(target ? target.id : list[0].id);
        }
      },
      error: () => {
        this.errorBanner.set(
          'No se pudieron cargar tus lecciones en este momento. Verifica que la aplicación esté conectada e intenta nuevamente.',
        );
        this.loadingList.set(false);
      },
    });
  }

  openLesson(idOrSlug: string): void {
    this.loadingLesson.set(true);
    this.errorBanner.set(null);
    this.addBlockMode.set(null);
    this.showCreateLesson.set(false);

    this.lessonApi.getLesson(idOrSlug).subscribe({
      next: (lesson) => {
        this.activeLesson.set(lesson);
        this.saveActiveLessonId(lesson.id);
        this.loadingLesson.set(false);
        this.mascot.onLessonLoaded(lesson.title);
      },
      error: () => {
        this.errorBanner.set('No se pudo abrir la lección seleccionada.');
        this.loadingLesson.set(false);
      },
    });
  }

  toggleCreateLesson(): void {
    this.errorBanner.set(null);
    const next = !this.showCreateLesson();
    this.showCreateLesson.set(next);
    if (next) {
      this.addBlockMode.set(null);
    }
  }

  toggleAddBlock(mode: Exclude<AddBlockMode, null>): void {
    if (!this.activeLesson()) {
      return;
    }
    this.errorBanner.set(null);
    this.showCreateLesson.set(false);
    this.addBlockMode.set(this.addBlockMode() === mode ? null : mode);
  }

  setLessons(list: LessonSummary[]): void {
    this.lessons.set(list);
  }

  setActiveLesson(lesson: Lesson | null): void {
    this.activeLesson.set(lesson);
    this.saveActiveLessonId(lesson?.id ?? null);
  }

  private readSavedLessonId(): string | null {
    try {
      return localStorage.getItem(ACTIVE_LESSON_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private saveActiveLessonId(id: string | null): void {
    try {
      if (id) {
        localStorage.setItem(ACTIVE_LESSON_STORAGE_KEY, id);
      } else {
        localStorage.removeItem(ACTIVE_LESSON_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }
}
