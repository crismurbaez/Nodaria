import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  NgZone,
  OnDestroy,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import { MascotService } from '../../core/services/mascot.service';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import { NodariaToastService } from '../../core/services/nodaria-toast.service';

type MascotFlightTarget = 'rest' | 'toast' | 'dialog';

interface FlightSparkle {
  id: number;
  x: number;
  y: number;
  size: number;
  gold: boolean;
}

const MOTH_BOX_WIDTH = 112;
const MOTH_BOX_HEIGHT = 140;

@Component({
  selector: 'app-mascot-widget',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (mascot.mode() !== 'hidden') {
      @if (sparkles().length > 0) {
        <div
          class="mascot-sparkle-layer no-print"
          [class.is-above-dialog]="flightTarget() === 'dialog'"
          aria-hidden="true"
        >
          @for (sp of sparkles(); track sp.id) {
            <span
              class="mascot-sparkle"
              [class.is-gold]="sp.gold"
              [style.left.px]="sp.x"
              [style.top.px]="sp.y"
              [style.width.px]="sp.size"
              [style.height.px]="sp.size"
            ></span>
          }
        </div>
      }

      <aside
        #dockEl
        class="mascot-dock no-print"
        [class.is-flying]="isFlying()"
        [class.at-toast]="flightTarget() === 'toast'"
        [class.at-dialog]="flightTarget() === 'dialog'"
        [class.is-muted]="mascot.mode() === 'muted'"
        aria-label="Mascota motivadora Nodaria"
      >
        @if (showStandaloneBubble()) {
          <div class="mascot-bubble" role="status" aria-live="polite">
            <p>{{ mascot.message() }}</p>
            <button
              type="button"
              class="bubble-close"
              (click)="mascot.clearMessage()"
              aria-label="Cerrar mensaje"
            >
              ×
            </button>
          </div>
        }

        <div
          class="mascot-figure"
          (mouseenter)="hovered.set(true)"
          (mouseleave)="hovered.set(false)"
        >
          <img
            #avatarEl
            class="mascot-avatar"
            [class.is-flying-avatar]="isFlying()"
            [class.is-presenting]="flightTarget() !== 'rest' && !isFlying()"
            [class.is-mood-happy]="flightTarget() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'happy'"
            [class.is-mood-curious]="flightTarget() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'curious'"
            [class.is-mood-encourage]="flightTarget() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'encourage'"
            [class.is-hover-flutter]="flightTarget() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'idle' && hovered()"
            [class.is-pulse-alt]="mascot.reactionTick() % 2 === 1"
            [src]="avatarSrc()"
            alt="Mascota polilla Nodaria"
            width="108"
            height="108"
          />

          <div
            class="mascot-actions"
            [class.is-hidden-controls]="isFlying() || flightTarget() === 'dialog'"
          >
            <button
              type="button"
              class="mascot-icon-btn"
              [class.is-muted-btn]="mascot.mode() === 'muted'"
              (click)="mascot.setMode(mascot.mode() === 'active' ? 'muted' : 'active')"
              [title]="mascot.mode() === 'active' ? 'Silenciar mascota' : 'Activar mascota'"
              [attr.aria-label]="mascot.mode() === 'active' ? 'Silenciar mascota' : 'Activar mascota'"
            >
              @if (mascot.mode() === 'active') {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <polygon stroke-linecap="round" stroke-linejoin="round" points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                  <path stroke-linecap="round" d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
                  <path stroke-linecap="round" d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
                </svg>
              } @else {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <polygon stroke-linecap="round" stroke-linejoin="round" points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                  <line stroke-linecap="round" x1="23" y1="9" x2="17" y2="15"/>
                  <line stroke-linecap="round" x1="17" y1="9" x2="23" y2="15"/>
                </svg>
              }
            </button>
            <button
              type="button"
              class="mascot-icon-btn"
              (click)="mascot.setMode('hidden')"
              title="Ocultar mascota"
              aria-label="Ocultar mascota"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                <path stroke-linecap="round" stroke-linejoin="round" d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                <line stroke-linecap="round" x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            </button>
          </div>
        </div>
      </aside>
    }
  `,
  styleUrl: './mascot-widget.component.css',
})
export class MascotWidgetComponent implements AfterViewInit, OnDestroy {
  readonly mascot = inject(MascotService);
  private readonly toastService = inject(NodariaToastService);
  private readonly dialogService = inject(NodariaDialogService);
  private readonly ngZone = inject(NgZone);

  @ViewChild('dockEl') dockElRef?: ElementRef<HTMLElement>;
  @ViewChild('avatarEl') avatarElRef?: ElementRef<HTMLImageElement>;

  readonly hovered = signal(false);
  readonly isFlying = signal(false);
  readonly sparkles = signal<FlightSparkle[]>([]);
  readonly viewportSize = signal<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  });

  private currentPos: { x: number; y: number } = { x: 0, y: 0 };
  private hasInitializedPos = false;
  private lastTarget: MascotFlightTarget = 'rest';
  private flightRafId: number | null = null;
  private measureRafId: number | null = null;
  private sparkleSeq = 0;

  readonly flightTarget = computed<MascotFlightTarget>(() => {
    if (this.mascot.mode() !== 'active') {
      return 'rest';
    }
    if (this.dialogService.activeDialog()) {
      return 'dialog';
    }
    if (this.toastService.toasts().length > 0) {
      return 'toast';
    }
    return 'rest';
  });

  readonly showStandaloneBubble = computed(
    () =>
      this.mascot.mode() === 'active' &&
      this.flightTarget() === 'rest' &&
      !this.isFlying() &&
      Boolean(this.mascot.message()),
  );

  readonly avatarSrc = computed(() => {
    if (this.mascot.mode() !== 'active') {
      return 'assets/mascot-nodaria.png';
    }
    if (
      this.isFlying() ||
      this.flightTarget() !== 'rest' ||
      this.mascot.mood() !== 'idle' ||
      this.hovered()
    ) {
      return 'assets/Nodaria.gif';
    }
    return 'assets/mascot-nodaria.png';
  });

  constructor() {
    effect(
      () => {
        const mode = this.mascot.mode();
        const target = this.flightTarget();
        const activeDialog = this.dialogService.activeDialog();
        untracked(() => {
          if (mode === 'hidden') {
            this.stopFlight();
            this.hasInitializedPos = false;
            this.lastTarget = 'rest';
            return;
          }

          if (!this.hasInitializedPos) {
            // Wait for DOM element to appear (e.g. after unhiding mascot)
            requestAnimationFrame(() => {
              if (this.hasInitializedPos || this.mascot.mode() === 'hidden') return;
              const currentTarget = this.flightTarget();
              const initial = this.computeTargetPos(currentTarget);
              this.snapTo(initial);
              this.hasInitializedPos = true;
              this.lastTarget = currentTarget;
            });
            return;
          }

          if (target === 'dialog' && activeDialog) {
            this.lastTarget = 'dialog';
            this.flyToMeasuredDialog();
            return;
          }

          if (target !== this.lastTarget) {
            this.lastTarget = target;
            const dest = this.computeTargetPos(target);
            this.flyTo(dest);
          }
        });
      },
      { allowSignalWrites: true },
    );
  }

  ngAfterViewInit(): void {
    if (this.mascot.mode() !== 'hidden') {
      const initial = this.computeTargetPos(this.flightTarget());
      this.snapTo(initial);
      this.hasInitializedPos = true;
      this.lastTarget = this.flightTarget();
    }
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.viewportSize.set({
      w: window.innerWidth,
      h: window.innerHeight,
    });
    if (!this.hasInitializedPos || this.mascot.mode() === 'hidden') return;
    const target = this.flightTarget();
    if (target === 'dialog') {
      const measured = this.measureDialogPos();
      this.snapTo(measured ?? this.computeTargetPos('dialog'));
    } else {
      this.snapTo(this.computeTargetPos(target));
    }
  }

  ngOnDestroy(): void {
    this.stopFlight();
    if (this.measureRafId !== null) {
      cancelAnimationFrame(this.measureRafId);
      this.measureRafId = null;
    }
  }

  private computeTargetPos(target: MascotFlightTarget): { x: number; y: number } {
    const { w, h } = this.viewportSize();

    if (target === 'dialog') {
      const measured = this.measureDialogPos();
      if (measured) return measured;
      const cardW = Math.min(480, w - 24);
      const cardRight = (w + cardW) / 2;
      const approxTop = Math.max(72, h * 0.28);
      if (cardRight + MOTH_BOX_WIDTH + 8 <= w) {
        return {
          x: Math.round(cardRight - 6),
          y: Math.round(Math.max(12, approxTop - 22)),
        };
      }
      return {
        x: Math.round(Math.max(12, (w - cardW) / 2 + 8)),
        y: Math.round(Math.max(8, approxTop - 98)),
      };
    }

    if (target === 'toast') {
      if (w <= 640) {
        return {
          x: Math.round(Math.max(10, w - MOTH_BOX_WIDTH - 12)),
          y: Math.round(Math.max(12, h - MOTH_BOX_HEIGHT - 12)),
        };
      }
      return {
        x: Math.round(Math.max(12, w - MOTH_BOX_WIDTH - 12)),
        y: 54,
      };
    }

    return {
      x: Math.round(Math.max(12, w - MOTH_BOX_WIDTH - 16)),
      y: Math.round(Math.max(12, h - MOTH_BOX_HEIGHT - 14)),
    };
  }

  private measureDialogPos(): { x: number; y: number } | null {
    if (typeof document === 'undefined') return null;
    const card = document.querySelector('.nodaria-dialog-card');
    if (!card) return null;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const { w, h } = this.viewportSize();
    if (rect.right + MOTH_BOX_WIDTH + 6 <= w) {
      return {
        x: Math.round(rect.right - 6),
        y: Math.round(Math.max(10, Math.min(h - MOTH_BOX_HEIGHT - 10, rect.top - 22))),
      };
    }
    return {
      x: Math.round(Math.max(10, Math.min(w - MOTH_BOX_WIDTH - 10, rect.left + 8))),
      y: Math.round(Math.max(8, rect.top - 96)),
    };
  }

  private flyToMeasuredDialog(): void {
    if (typeof window === 'undefined') return;
    if (this.measureRafId !== null) {
      cancelAnimationFrame(this.measureRafId);
    }
    this.measureRafId = requestAnimationFrame(() => {
      this.measureRafId = null;
      const dest = this.measureDialogPos() ?? this.computeTargetPos('dialog');
      this.flyTo(dest);
    });
  }

  private snapTo(pos: { x: number; y: number }): void {
    this.stopFlight();
    this.currentPos = { x: pos.x, y: pos.y };
    const dockEl = this.dockElRef?.nativeElement;
    if (dockEl) {
      dockEl.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
    }
    const avatarEl = this.avatarElRef?.nativeElement;
    if (avatarEl) {
      avatarEl.style.transform = '';
    }
  }

  private stopFlight(): void {
    if (this.flightRafId !== null) {
      cancelAnimationFrame(this.flightRafId);
      this.flightRafId = null;
    }
    if (this.isFlying()) {
      this.isFlying.set(false);
    }
  }

  /**
   * 60 FPS quadratic-Bézier curved flight arc with gentle wing flutter, banking tilt,
   * and moth-dust sparkles so the user clearly sees Nodaria take off, swoop, and land.
   */
  private flyTo(dest: { x: number; y: number }): void {
    const dockEl = this.dockElRef?.nativeElement;
    if (!dockEl) {
      this.currentPos = { ...dest };
      return;
    }

    const fromX = this.currentPos.x;
    const fromY = this.currentPos.y;
    const dxTotal = dest.x - fromX;
    const dyTotal = dest.y - fromY;
    const dist = Math.hypot(dxTotal, dyTotal);

    if (dist < 24) {
      this.snapTo(dest);
      return;
    }

    if (this.flightRafId !== null) {
      cancelAnimationFrame(this.flightRafId);
      this.flightRafId = null;
    }

    // Bow the flight path smoothly inward toward the center of the screen so the swoop is unmistakable
    const { w } = this.viewportSize();
    const midX = (fromX + dest.x) / 2;
    const midY = (fromY + dest.y) / 2;
    const bowAmount = Math.min(200, Math.max(105, dist * 0.3));
    const bowDir = midX > w * 0.45 ? -1 : 1;
    const ctrlX = Math.max(24, Math.min(w - MOTH_BOX_WIDTH - 24, midX + bowDir * bowAmount));
    const ctrlY = Math.max(28, midY - Math.min(70, dist * 0.1));

    const durationMs = Math.min(1050, Math.max(780, 620 + dist * 0.42));
    const startTime = performance.now();
    let lastSparkleAt = 0;

    this.isFlying.set(true);

    this.ngZone.runOutsideAngular(() => {
      const step = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / durationMs);
        // Smooth ease-in-out cubic: gentle takeoff, expressive mid-flight swoop, soft landing
        const e =
          rawT < 0.5
            ? 4 * rawT * rawT * rawT
            : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
        const oe = 1 - e;

        const x = oe * oe * fromX + 2 * oe * e * ctrlX + e * e * dest.x;
        const y = oe * oe * fromY + 2 * oe * e * ctrlY + e * e * dest.y;

        // Instantaneous tangent for natural wing banking
        const tx = 2 * oe * (ctrlX - fromX) + 2 * e * (dest.x - ctrlX);
        const envelope = Math.sin(rawT * Math.PI);
        const bankDeg = Math.max(-16, Math.min(16, (tx / Math.max(120, dist)) * 18)) * envelope;
        const flutterY = Math.sin(rawT * Math.PI * 6) * 6.5 * envelope;
        const scale = 1 + 0.09 * envelope;

        this.currentPos = { x, y };
        dockEl.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + flutterY).toFixed(1)}px, 0)`;

        const avatarEl = this.avatarElRef?.nativeElement;
        if (avatarEl) {
          avatarEl.style.transform = `rotate(${bankDeg.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
        }

        // Emit soft moth-dust sparkles along the flight path
        if (rawT > 0.08 && rawT < 0.9 && now - lastSparkleAt > 115) {
          lastSparkleAt = now;
          this.spawnSparkle(
            x + MOTH_BOX_WIDTH * 0.5 + (Math.random() - 0.5) * 26,
            y + 58 + (Math.random() - 0.5) * 22,
          );
        }

        if (rawT < 1) {
          this.flightRafId = requestAnimationFrame(step);
        } else {
          this.flightRafId = null;
          this.currentPos = { x: dest.x, y: dest.y };
          dockEl.style.transform = `translate3d(${dest.x}px, ${dest.y}px, 0)`;
          if (avatarEl) {
            avatarEl.style.transform = '';
          }
          this.ngZone.run(() => {
            this.isFlying.set(false);
          });
        }
      };

      this.flightRafId = requestAnimationFrame(step);
    });
  }

  private spawnSparkle(x: number, y: number): void {
    const id = ++this.sparkleSeq;
    const item: FlightSparkle = {
      id,
      x: Math.round(x),
      y: Math.round(y),
      size: 6 + Math.round(Math.random() * 5),
      gold: id % 2 === 0,
    };
    this.ngZone.run(() => {
      this.sparkles.update((list) => [...list.slice(-7), item]);
    });
    setTimeout(() => {
      this.ngZone.run(() => {
        this.sparkles.update((list) => list.filter((s) => s.id !== id));
      });
    }, 620);
  }
}
