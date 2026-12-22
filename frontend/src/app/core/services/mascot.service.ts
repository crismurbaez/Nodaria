import { inject, Injectable, signal } from '@angular/core';
import { AnnotationType } from '../models/annotation.model';
import { MascotMode } from '../models/user-preference.model';
import { PreferenceApiService } from './preference-api.service';

const MASCOT_STORAGE_KEY = 'nodaria_mascot_mode';

export type MascotMood = 'idle' | 'curious' | 'happy' | 'encourage';

@Injectable({ providedIn: 'root' })
export class MascotService {
  private readonly preferenceApi = inject(PreferenceApiService);
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

  readonly mode = signal<MascotMode>(this.readLocalMode());
  readonly message = signal<string | null>(null);
  readonly mood = signal<MascotMood>('idle');

  constructor() {
    this.syncFromBackend();
  }

  syncFromBackend(): void {
    this.preferenceApi.getPreferences().subscribe({
      next: (pref) => {
        if (pref.mascotMode === 'active' || pref.mascotMode === 'muted' || pref.mascotMode === 'hidden') {
          this.mode.set(pref.mascotMode);
          this.saveLocalMode(pref.mascotMode);
          if (pref.mascotMode !== 'active') {
            this.clearMessage();
          }
        }
      },
      error: () => {
        // Fallback silently to localStorage value
      },
    });
  }

  setMode(nextMode: MascotMode): void {
    this.mode.set(nextMode);
    this.saveLocalMode(nextMode);

    if (nextMode !== 'active') {
      this.clearMessage();
    }

    this.preferenceApi.updateMascotMode(nextMode).subscribe({
      error: () => {
        // Local persistence still holds chosen mode
      },
    });
  }

  showMessage(text: string, mood: MascotMood = 'curious', durationMs = 4500): void {
    if (this.mode() !== 'active') {
      return;
    }

    this.message.set(text);
    this.mood.set(mood);

    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
    }

    this.hideTimer = setTimeout(() => {
      this.message.set(null);
      this.mood.set('idle');
      this.hideTimer = null;
    }, durationMs);
  }

  clearMessage(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.message.set(null);
    this.mood.set('idle');
  }

  onLessonLoaded(title: string): void {
    this.showMessage(`Enfocate en "${title}". ¡Buen ritmo de estudio!`, 'curious');
  }

  onPdfLinked(fileName: string): void {
    this.showMessage(`PDF "${fileName}" listo para anotar página por página.`, 'happy');
  }

  onAnnotationSaved(type: AnnotationType): void {
    const label =
      type === 'highlight'
        ? 'Resaltado guardado.'
        : type === 'underline'
          ? 'Subrayado guardado.'
          : 'Nota guardada.';
    this.showMessage(`${label} Excelente síntesis.`, 'happy');
  }

  onNodeCreated(label: string): void {
    this.showMessage(`Nuevo nodo "${label}" añadido a tu red conceptual.`, 'happy');
  }

  onEdgeCreated(): void {
    this.showMessage('¡Conexión conceptual creada! Unir ideas fija el aprendizaje.', 'happy');
  }

  onCheckpointAnswered(isCorrect: boolean | null): void {
    if (isCorrect === true) {
      this.showMessage('¡Respuesta correcta! Seguí así.', 'happy');
    } else if (isCorrect === false) {
      this.showMessage('Buen intento: revisá la explicación y seguí adelante.', 'encourage');
    } else {
      this.showMessage('Respuesta registrada. ¡Buena reflexión!', 'curious');
    }
  }

  onPrintTriggered(): void {
    this.showMessage('Preparando versión limpia para impresión o PDF.', 'curious');
  }

  private readLocalMode(): MascotMode {
    try {
      const value = localStorage.getItem(MASCOT_STORAGE_KEY);
      if (value === 'active' || value === 'muted' || value === 'hidden') {
        return value;
      }
    } catch {
      // Ignore storage errors
    }
    return 'active';
  }

  private saveLocalMode(mode: MascotMode): void {
    try {
      localStorage.setItem(MASCOT_STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  }
}
