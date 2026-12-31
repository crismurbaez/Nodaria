import { inject, Injectable, OnDestroy, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { AnnotationType } from '../models/annotation.model';
import { MascotMode } from '../models/user-preference.model';
import { PreferenceApiService } from './preference-api.service';
import { WindowSyncService } from './window-sync.service';

const MASCOT_STORAGE_KEY = 'nodaria_mascot_mode';

export type MascotMood = 'idle' | 'curious' | 'happy' | 'encourage';
export type MascotScreenEdge = 'left' | 'right' | 'top' | 'bottom';

export interface MascotLapRequest {
  token: number;
  selector: string;
}

export interface MascotCrossWindowEvent {
  token: number;
  kind: 'depart' | 'arrive';
  edge: MascotScreenEdge;
  targetWindowId?: string;
}

@Injectable({ providedIn: 'root' })
export class MascotService implements OnDestroy {
  private readonly preferenceApi = inject(PreferenceApiService);
  private readonly windowSync = inject(WindowSyncService);
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private claimFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private syncSub: Subscription | null = null;
  private pendingClaimActive = false;

  readonly mode = signal<MascotMode>(this.readLocalMode());
  readonly message = signal<string | null>(null);
  readonly mood = signal<MascotMood>('idle');
  readonly reactionTick = signal(0);
  readonly celebrationLapRequest = signal<MascotLapRequest | null>(null);
  /** True only in the single browser window currently hosting Nodaria (never duplicated across screens). */
  readonly isHostWindow = signal<boolean>(!this.windowSync.isPopoutMode());
  readonly crossWindowEvent = signal<MascotCrossWindowEvent | null>(null);
  private lapSeq = 0;
  private crossSeq = 0;

  constructor() {
    this.syncFromBackend();
    this.initCrossWindowCoordination();
  }

  ngOnDestroy(): void {
    this.syncSub?.unsubscribe();
    this.syncSub = null;
    if (this.claimFallbackTimer) {
      clearTimeout(this.claimFallbackTimer);
      this.claimFallbackTimer = null;
    }
  }

  syncFromBackend(): void {
    this.preferenceApi.getPreferences().subscribe({
      next: (pref) => {
        if (
          pref.mascotMode === 'active' ||
          pref.mascotMode === 'muted' ||
          pref.mascotMode === 'hidden'
        ) {
          this.mode.set(pref.mascotMode);
          this.saveLocalMode(pref.mascotMode);
          if (pref.mascotMode !== 'active') {
            this.clearMessage();
          }
        }
      },
      error: () => {
        // Fallback silently to saved local preference
      },
    });
  }

  setMode(nextMode: MascotMode, broadcast = true): void {
    this.mode.set(nextMode);
    this.saveLocalMode(nextMode);

    if (nextMode !== 'active') {
      this.clearMessage();
    }

    if (broadcast) {
      this.windowSync.post(null, 'mascot_mode_changed', { mode: nextMode });
    }

    this.preferenceApi.updateMascotMode(nextMode).subscribe({
      error: () => {
        // Local persistence still holds chosen mode
      },
    });
  }

  /**
   * Requests Nodaria to travel from whichever window currently hosts her into THIS window.
   */
  claimHostHere(): void {
    if (this.mode() !== 'active' || this.isHostWindow() || this.pendingClaimActive) {
      return;
    }
    this.pendingClaimActive = true;
    const center = this.getWindowScreenCenter();
    this.windowSync.post(null, 'mascot_claim', {
      screenCenterX: center.x,
      screenCenterY: center.y,
    });

    // Fallback: if previous host window is no longer responding, fly in automatically
    if (this.claimFallbackTimer) {
      clearTimeout(this.claimFallbackTimer);
    }
    this.claimFallbackTimer = setTimeout(() => {
      this.claimFallbackTimer = null;
      if (!this.pendingClaimActive) return;
      this.pendingClaimActive = false;
      if (!this.isHostWindow() && this.mode() === 'active') {
        this.isHostWindow.set(true);
        this.crossWindowEvent.set({
          token: ++this.crossSeq,
          kind: 'arrive',
          edge: this.windowSync.isPopoutMode() ? 'left' : 'right',
        });
      }
    }, 420);
  }

  /** Called by MascotWidgetComponent right after the departure flight off-edge finishes. */
  notifyDepartureComplete(targetWindowId: string): void {
    this.isHostWindow.set(false);
    this.clearMessage();
    const center = this.getWindowScreenCenter();
    this.windowSync.post(null, 'mascot_departed', {
      targetWindowId,
      fromScreenCenterX: center.x,
      fromScreenCenterY: center.y,
    });
  }

  showMessage(text: string, mood: MascotMood = 'curious', durationMs = 4500): void {
    if (this.mode() !== 'active') {
      return;
    }

    if (!this.isHostWindow()) {
      this.claimHostHere();
    }

    this.message.set(text);
    this.mood.set(mood);
    this.reactionTick.update((n) => n + 1);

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
    this.showMessage(`Enfócate en "${title}". ¡Buen ritmo de estudio!`, 'curious');
  }

  onPdfLinked(fileName: string): void {
    this.showMessage(`Documento "${fileName}" listo para leer y anotar.`, 'happy');
  }

  onAnnotationSaved(type: AnnotationType): void {
    const label =
      type === 'highlight'
        ? 'Resaltado guardado.'
        : type === 'underline'
          ? 'Subrayado guardado.'
          : 'Anotación guardada.';
    this.showMessage(`${label} Excelente síntesis.`, 'happy');
  }

  onDrawingSaved(kindLabel = 'Dibujo'): void {
    this.showMessage(`${kindLabel} guardado. ¡Excelente aporte visual!`, 'happy');
  }

  celebrateNewSection(selector: string, sectionLabel?: string): void {
    if (this.mode() !== 'active') return;
    if (sectionLabel) {
      this.showMessage(`¡Nueva sección “${sectionLabel}” lista para estudiar!`, 'happy', 5200);
    }
    this.celebrationLapRequest.set({
      token: ++this.lapSeq,
      selector,
    });
  }

  onNodeCreated(label: string): void {
    this.showMessage(`Nuevo nodo "${label}" añadido a tu red conceptual.`, 'happy');
  }

  onEdgeCreated(): void {
    this.showMessage('¡Conexión conceptual creada! Unir ideas refuerza el aprendizaje.', 'happy');
  }

  onCheckpointAnswered(isCorrect: boolean | null): void {
    if (isCorrect === true) {
      this.showMessage('¡Respuesta correcta! Sigue así.', 'happy');
    } else if (isCorrect === false) {
      this.showMessage('Buen intento: revisa la explicación y continúa.', 'encourage');
    } else {
      this.showMessage('Respuesta registrada. ¡Buena reflexión!', 'curious');
    }
  }

  onPrintTriggered(): void {
    this.showMessage('Preparando tu documento actualizado.', 'curious');
  }

  private initCrossWindowCoordination(): void {
    this.syncSub = this.windowSync.messages$.subscribe((msg) => {
      if (msg.type === 'mascot_mode_changed') {
        const nextMode = (msg.payload as { mode?: MascotMode } | undefined)?.mode;
        if (nextMode === 'active' || nextMode === 'muted' || nextMode === 'hidden') {
          this.mode.set(nextMode);
          this.saveLocalMode(nextMode);
          if (nextMode !== 'active') {
            this.clearMessage();
          }
        }
        return;
      }

      if (msg.type === 'mascot_claim') {
        if (this.pendingClaimActive) {
          this.pendingClaimActive = false;
          if (this.claimFallbackTimer) {
            clearTimeout(this.claimFallbackTimer);
            this.claimFallbackTimer = null;
          }
        }
        if (!this.isHostWindow() || this.mode() !== 'active') return;
        const p = (msg.payload ?? {}) as {
          screenCenterX?: number;
          screenCenterY?: number;
        };
        const edge = this.computeDirectionEdge(p.screenCenterX, p.screenCenterY, true);
        this.crossWindowEvent.set({
          token: ++this.crossSeq,
          kind: 'depart',
          edge,
          targetWindowId: msg.senderId,
        });
        return;
      }

      if (msg.type === 'mascot_departed') {
        const p = (msg.payload ?? {}) as {
          targetWindowId?: string;
          fromScreenCenterX?: number;
          fromScreenCenterY?: number;
        };
        if (p.targetWindowId !== this.windowSync.windowId) return;
        this.pendingClaimActive = false;
        if (this.claimFallbackTimer) {
          clearTimeout(this.claimFallbackTimer);
          this.claimFallbackTimer = null;
        }
        if (this.mode() !== 'active') return;
        const entryEdge = this.computeDirectionEdge(
          p.fromScreenCenterX,
          p.fromScreenCenterY,
          false,
        );
        this.isHostWindow.set(true);
        this.crossWindowEvent.set({
          token: ++this.crossSeq,
          kind: 'arrive',
          edge: entryEdge,
        });
        return;
      }

      // If a detached popout window closes while hosting Nodaria, fly her back home to the main window!
      if (msg.type === 'popout_closed' && !this.windowSync.isPopoutMode()) {
        if (!this.isHostWindow() && this.mode() === 'active') {
          this.isHostWindow.set(true);
          this.crossWindowEvent.set({
            token: ++this.crossSeq,
            kind: 'arrive',
            edge: 'right',
          });
        }
      }
    });
  }

  private getWindowScreenCenter(): { x: number; y: number } {
    if (typeof window === 'undefined') return { x: 0, y: 0 };
    const sx = typeof window.screenX === 'number' ? window.screenX : 0;
    const sy = typeof window.screenY === 'number' ? window.screenY : 0;
    const ow = window.outerWidth || window.innerWidth || 1200;
    const oh = window.outerHeight || window.innerHeight || 800;
    return { x: sx + ow / 2, y: sy + oh / 2 };
  }

  private computeDirectionEdge(
    otherX: number | undefined,
    otherY: number | undefined,
    departing: boolean,
  ): MascotScreenEdge {
    if (typeof otherX !== 'number' || typeof otherY !== 'number') {
      return departing
        ? this.windowSync.isPopoutMode()
          ? 'left'
          : 'right'
        : this.windowSync.isPopoutMode()
          ? 'left'
          : 'right';
    }
    const mine = this.getWindowScreenCenter();
    const dx = otherX - mine.x;
    const dy = otherY - mine.y;
    if (Math.abs(dx) < 25 && Math.abs(dy) < 25) {
      return this.windowSync.isPopoutMode() ? 'left' : 'right';
    }
    if (Math.abs(dx) >= Math.abs(dy)) {
      return dx >= 0 ? 'right' : 'left';
    }
    return dy >= 0 ? 'bottom' : 'top';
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
