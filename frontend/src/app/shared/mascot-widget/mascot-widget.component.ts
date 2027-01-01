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
import { MascotScreenEdge, MascotService } from '../../core/services/mascot.service';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import { NodariaToastService } from '../../core/services/nodaria-toast.service';

type MascotFlightMode = 'rest' | 'toast' | 'popup';

interface FlightSparkle {
  id: number;
  x: number;
  y: number;
  size: number;
  gold: boolean;
}

interface DetectedPopupTarget {
  mode: MascotFlightMode;
  el: HTMLElement | null;
  key: string;
}

const MOTH_BOX_WIDTH = 112;
const MOTH_BOX_HEIGHT = 140;

/**
 * Ordered by visual stacking priority (topmost popup window wins):
 * 1. Nodaria confirm/prompt/checklist dialogs (z-index 2200)
 * 2. Cross-link modal PDF <-> Video <-> Nodes (z-index 2150)
 * 3. Floating toast notifications (z-index 1500)
 * 4. Concept-graph floating editors & edge style popover (z-index 1200)
 * 5. Settings modal (z-index 110)
 * 6. Interactive video checkpoint quiz modal (z-index 100)
 */
const POPUP_SELECTORS: Array<{ selector: string; mode: 'toast' | 'popup'; key: string }> = [
  { selector: '.nodaria-dialog-card', mode: 'popup', key: 'dialog' },
  { selector: '.cl-card', mode: 'popup', key: 'cross-link' },
  { selector: '.nodaria-toast-card', mode: 'toast', key: 'toast' },
  { selector: '.inline-canvas-editor', mode: 'popup', key: 'graph-node-editor' },
  { selector: '.inline-edge-editor', mode: 'popup', key: 'graph-edge-editor' },
  { selector: '.inline-edge-style-popover', mode: 'popup', key: 'graph-edge-style' },
  { selector: '.create-lesson-modal-card', mode: 'popup', key: 'create-lesson' },
  { selector: '.settings-card', mode: 'popup', key: 'settings' },
  { selector: '.modal-card', mode: 'popup', key: 'checkpoint' },
];

@Component({
  selector: 'app-mascot-widget',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (mascot.mode() !== 'hidden' && mascot.isHostWindow()) {
      @if (sparkles().length > 0) {
        <div
          class="mascot-sparkle-layer no-print"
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
        [class.at-toast]="flightMode() === 'toast'"
        [class.at-popup]="flightMode() === 'popup'"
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
            [class.is-presenting]="flightMode() !== 'rest' && !isFlying()"
            [class.is-mood-happy]="flightMode() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'happy'"
            [class.is-mood-curious]="flightMode() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'curious'"
            [class.is-mood-encourage]="flightMode() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'encourage'"
            [class.is-hover-flutter]="flightMode() === 'rest' && !isFlying() && mascot.mode() === 'active' && mascot.mood() === 'idle' && hovered()"
            [class.is-pulse-alt]="mascot.reactionTick() % 2 === 1"
            [src]="avatarSrc()"
            alt="Mascota polilla Nodaria"
            width="108"
            height="108"
          />

          <div
            class="mascot-actions"
            [class.is-hidden-controls]="isFlying() || flightMode() === 'popup'"
          >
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
  readonly flightMode = signal<MascotFlightMode>('rest');
  readonly sparkles = signal<FlightSparkle[]>([]);
  readonly viewportSize = signal<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  });

  private currentPos: { x: number; y: number } = { x: 0, y: 0 };
  private hasInitializedPos = false;
  private activeTargetKey = 'rest';
  private activeTargetEl: HTMLElement | null = null;
  private flightRafId: number | null = null;
  private scanRafId: number | null = null;
  private domObserver: MutationObserver | null = null;
  private sparkleSeq = 0;
  private lastLapToken = 0;
  private lastCrossToken = 0;
  private isDoingVictoryLap = false;
  private isDepartingWindow = false;

  readonly showStandaloneBubble = computed(
    () =>
      this.mascot.mode() === 'active' &&
      this.flightMode() === 'rest' &&
      !this.isFlying() &&
      Boolean(this.mascot.message()),
  );

  readonly avatarSrc = computed(() => {
    if (this.mascot.mode() !== 'active') {
      return 'assets/mascot-nodaria.png';
    }
    if (
      this.isFlying() ||
      this.flightMode() !== 'rest' ||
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
        const ev = this.mascot.crossWindowEvent();
        if (!ev || ev.token === this.lastCrossToken) return;
        this.lastCrossToken = ev.token;
        untracked(() => {
          if (this.mascot.mode() !== 'active') return;
          if (ev.kind === 'depart' && ev.targetWindowId) {
            this.flyOutToEdge(ev.edge, ev.targetWindowId);
          } else if (ev.kind === 'arrive') {
            this.flyInFromEdge(ev.edge);
          }
        });
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const req = this.mascot.celebrationLapRequest();
        if (!req || req.token === this.lastLapToken) return;
        this.lastLapToken = req.token;
        untracked(() => {
          if (this.mascot.mode() === 'active' && this.hasInitializedPos) {
            this.flyVictoryLapAround(req.selector);
          }
        });
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const mode = this.mascot.mode();
        const isHost = this.mascot.isHostWindow();
        // Also subscribe to reactive dialog & toast signals for instant response
        this.dialogService.activeDialog();
        this.toastService.toasts();

        untracked(() => {
          if (mode === 'hidden') {
            this.stopFlight();
            this.hasInitializedPos = false;
            this.activeTargetKey = 'rest';
            this.activeTargetEl = null;
            this.flightMode.set('rest');
            return;
          }

          if (!isHost) {
            this.hasInitializedPos = false;
            if (mode === 'active') {
              this.schedulePopupScan();
            }
            return;
          }

          if (mode === 'muted') {
            this.activeTargetKey = 'rest';
            this.activeTargetEl = null;
            this.flightMode.set('rest');
            if (this.hasInitializedPos) {
              this.snapTo(this.computeRestPos());
            } else {
              this.scheduleInitPosition();
            }
            return;
          }

          if (!this.hasInitializedPos) {
            this.scheduleInitPosition();
            return;
          }

          this.schedulePopupScan();
        });
      },
      { allowSignalWrites: true },
    );
  }

  ngAfterViewInit(): void {
    if (this.mascot.mode() !== 'hidden' && this.mascot.isHostWindow()) {
      const target = this.mascot.mode() === 'active' ? this.detectTopmostPopup() : null;
      const initialPos = target
        ? this.computeTargetPos(target)
        : this.computeRestPos();
      this.activeTargetKey = target?.key ?? 'rest';
      this.activeTargetEl = target?.el ?? null;
      this.flightMode.set(target?.mode ?? 'rest');
      this.snapTo(initialPos);
      this.hasInitializedPos = true;
    }

    this.startPopupObserver();
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.viewportSize.set({
      w: window.innerWidth,
      h: window.innerHeight,
    });
    if (!this.hasInitializedPos || this.mascot.mode() === 'hidden') return;
    const target = this.mascot.mode() === 'active' ? this.detectTopmostPopup() : null;
    this.snapTo(target ? this.computeTargetPos(target) : this.computeRestPos());
  }

  ngOnDestroy(): void {
    this.stopFlight();
    if (this.scanRafId !== null) {
      cancelAnimationFrame(this.scanRafId);
      this.scanRafId = null;
    }
    this.domObserver?.disconnect();
    this.domObserver = null;
  }

  private startPopupObserver(): void {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    this.ngZone.runOutsideAngular(() => {
      this.domObserver = new MutationObserver((mutations) => {
        if (this.mascot.mode() !== 'active') return;
        // Ignore mutations inside our own mascot dock or sparkle layer
        const relevant = mutations.some((m) => {
          const node = m.target as HTMLElement | null;
          if (!node || typeof node.closest !== 'function') return true;
          return !node.closest('.mascot-dock') && !node.closest('.mascot-sparkle-layer');
        });
        if (relevant) {
          this.schedulePopupScan();
        }
      });
      this.domObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    });
  }

  private scheduleInitPosition(): void {
    if (typeof window === 'undefined') return;
    requestAnimationFrame(() => {
      if (this.hasInitializedPos || this.mascot.mode() === 'hidden') return;
      const target = this.mascot.mode() === 'active' ? this.detectTopmostPopup() : null;
      this.activeTargetKey = target?.key ?? 'rest';
      this.activeTargetEl = target?.el ?? null;
      this.flightMode.set(target?.mode ?? 'rest');
      this.snapTo(target ? this.computeTargetPos(target) : this.computeRestPos());
      this.hasInitializedPos = true;
    });
  }

  private schedulePopupScan(): void {
    if (typeof window === 'undefined') return;
    if (this.scanRafId !== null) {
      cancelAnimationFrame(this.scanRafId);
    }
    this.scanRafId = requestAnimationFrame(() => {
      this.scanRafId = null;
      this.syncToTopmostPopup();
    });
  }

  private syncToTopmostPopup(): void {
    if (this.mascot.mode() !== 'active') return;
    if (this.isDoingVictoryLap || this.isDepartingWindow) return;

    const detected = this.detectTopmostPopup();

    // If a popup opens in THIS window while Nodaria is currently in another window, summon her here!
    if (!this.mascot.isHostWindow()) {
      if (detected) {
        this.ngZone.run(() => {
          this.mascot.claimHostHere();
        });
      }
      return;
    }

    if (!this.hasInitializedPos) return;
    const nextMode: MascotFlightMode = detected?.mode ?? 'rest';
    const nextKey = detected?.key ?? 'rest';
    const nextEl = detected?.el ?? null;
    const dest = detected ? this.computeTargetPos(detected) : this.computeRestPos();

    const targetChanged =
      nextKey !== this.activeTargetKey ||
      (nextMode === 'popup' && nextEl !== this.activeTargetEl);

    this.activeTargetKey = nextKey;
    this.activeTargetEl = nextEl;

    if (this.flightMode() !== nextMode) {
      this.ngZone.run(() => {
        this.flightMode.set(nextMode);
      });
    }

    const dist = Math.hypot(dest.x - this.currentPos.x, dest.y - this.currentPos.y);
    if (targetChanged && dist >= 24) {
      this.flyTo(dest);
    } else if (!this.isFlying() && dist >= 28) {
      // Same popup moved significantly (e.g. repositioned by KeepInViewport or different node opened)
      this.flyTo(dest);
    } else if (!this.isFlying() && dist > 2) {
      this.snapTo(dest);
    }
  }

  private detectTopmostPopup(): DetectedPopupTarget | null {
    if (typeof document === 'undefined') return null;
    for (const entry of POPUP_SELECTORS) {
      const el = document.querySelector<HTMLElement>(entry.selector);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        return { mode: entry.mode, el, key: entry.key };
      }
    }
    return null;
  }

  private computeRestPos(): { x: number; y: number } {
    const { w, h } = this.viewportSize();
    return {
      x: Math.round(Math.max(12, w - MOTH_BOX_WIDTH - 16)),
      y: Math.round(Math.max(12, h - MOTH_BOX_HEIGHT - 14)),
    };
  }

  private computeTargetPos(target: DetectedPopupTarget): { x: number; y: number } {
    const { w, h } = this.viewportSize();

    if (target.mode === 'toast') {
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

    if (target.el) {
      const rect = target.el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        // 1. Prefer perching right beside the top-right outer shoulder (never covers close button!)
        if (rect.right + MOTH_BOX_WIDTH + 6 <= w) {
          return {
            x: Math.round(rect.right - 6),
            y: Math.round(Math.max(10, Math.min(h - MOTH_BOX_HEIGHT - 10, rect.top - 20))),
          };
        }
        // 2. Otherwise try the top-left outer shoulder
        if (rect.left - MOTH_BOX_WIDTH - 6 >= 4) {
          return {
            x: Math.round(rect.left - MOTH_BOX_WIDTH + 6),
            y: Math.round(Math.max(10, Math.min(h - MOTH_BOX_HEIGHT - 10, rect.top - 20))),
          };
        }
        // 3. On very narrow screens, perch right above the top-left of the popup
        return {
          x: Math.round(Math.max(10, Math.min(w - MOTH_BOX_WIDTH - 10, rect.left + 8))),
          y: Math.round(Math.max(8, rect.top - 96)),
        };
      }
    }

    return this.computeRestPos();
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
    this.isDoingVictoryLap = false;
    this.isDepartingWindow = false;
    if (this.isFlying()) {
      this.ngZone.run(() => {
        this.isFlying.set(false);
      });
    }
  }

  private computeOffscreenEdgePos(edge: MascotScreenEdge, refY?: number, refX?: number): { x: number; y: number } {
    const { w, h } = this.viewportSize();
    const clampedY = Math.round(Math.max(48, Math.min(h - MOTH_BOX_HEIGHT - 24, refY ?? h * 0.42)));
    const clampedX = Math.round(Math.max(24, Math.min(w - MOTH_BOX_WIDTH - 24, refX ?? w * 0.5)));
    switch (edge) {
      case 'left':
        return { x: -MOTH_BOX_WIDTH - 16, y: clampedY };
      case 'right':
        return { x: w + 16, y: clampedY };
      case 'top':
        return { x: clampedX, y: -MOTH_BOX_HEIGHT - 16 };
      case 'bottom':
        return { x: clampedX, y: h + 16 };
    }
  }

  private flyOutToEdge(edge: MascotScreenEdge, targetWindowId: string): void {
    const dockEl = this.dockElRef?.nativeElement;
    if (!dockEl || !this.hasInitializedPos) {
      this.mascot.notifyDepartureComplete(targetWindowId);
      return;
    }

    if (this.flightRafId !== null) {
      cancelAnimationFrame(this.flightRafId);
      this.flightRafId = null;
    }
    this.isDoingVictoryLap = false;
    this.isDepartingWindow = true;

    const fromX = this.currentPos.x;
    const fromY = this.currentPos.y;
    const dest = this.computeOffscreenEdgePos(edge, fromY, fromX);
    const durationMs = 340;
    const startTime = performance.now();
    let lastSparkleAt = 0;

    this.ngZone.run(() => {
      this.isFlying.set(true);
    });

    this.ngZone.runOutsideAngular(() => {
      const step = (now: number) => {
        if (!this.isDepartingWindow) return;
        const rawT = Math.min(1, (now - startTime) / durationMs);
        // Accelerate smoothly off-edge
        const e = rawT * rawT;
        const x = fromX + (dest.x - fromX) * e;
        const y = fromY + (dest.y - fromY) * e - Math.sin(rawT * Math.PI) * 18;
        const bankDeg = edge === 'left' ? -18 : edge === 'right' ? 18 : 0;

        this.currentPos = { x, y };
        dockEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        const avatarEl = this.avatarElRef?.nativeElement;
        if (avatarEl) {
          avatarEl.style.transform = `rotate(${(bankDeg * rawT).toFixed(1)}deg) scale(${(1 + 0.08 * rawT).toFixed(3)})`;
        }

        if (rawT < 0.85 && now - lastSparkleAt > 70) {
          lastSparkleAt = now;
          this.spawnSparkle(x + MOTH_BOX_WIDTH * 0.5, y + 56);
        }

        if (rawT < 1) {
          this.flightRafId = requestAnimationFrame(step);
        } else {
          this.flightRafId = null;
          this.isDepartingWindow = false;
          this.hasInitializedPos = false;
          if (avatarEl) {
            avatarEl.style.transform = '';
          }
          this.ngZone.run(() => {
            this.isFlying.set(false);
            this.mascot.notifyDepartureComplete(targetWindowId);
          });
        }
      };
      this.flightRafId = requestAnimationFrame(step);
    });
  }

  private flyInFromEdge(edge: MascotScreenEdge): void {
    if (typeof window === 'undefined') return;
    // Wait one frame for Angular to mount <aside #dockEl> now that isHostWindow() is true
    requestAnimationFrame(() => {
      if (!this.mascot.isHostWindow() || this.mascot.mode() !== 'active') return;
      const detected = this.detectTopmostPopup();
      const dest = detected ? this.computeTargetPos(detected) : this.computeRestPos();
      const start = this.computeOffscreenEdgePos(edge, dest.y, dest.x);

      this.activeTargetKey = detected?.key ?? 'rest';
      this.activeTargetEl = detected?.el ?? null;
      this.flightMode.set(detected?.mode ?? 'rest');
      this.snapTo(start);
      this.hasInitializedPos = true;

      requestAnimationFrame(() => {
        if (!this.mascot.isHostWindow() || this.mascot.mode() !== 'active') return;
        const freshTarget = this.detectTopmostPopup();
        const freshDest = freshTarget ? this.computeTargetPos(freshTarget) : this.computeRestPos();
        this.activeTargetKey = freshTarget?.key ?? 'rest';
        this.activeTargetEl = freshTarget?.el ?? null;
        this.flightMode.set(freshTarget?.mode ?? 'rest');
        this.flyTo(freshDest);
      });
    });
  }

  /**
   * Celebratory victory lap: Nodaria takes off, flies smoothly around the visible perimeter
   * of the newly created section leaving emerald/gold sparkles, and returns gracefully home.
   */
  private flyVictoryLapAround(selector: string): void {
    const dockEl = this.dockElRef?.nativeElement;
    if (!dockEl || typeof document === 'undefined') return;

    const targetEl = document.querySelector<HTMLElement>(selector);
    if (!targetEl) return;

    const rect = targetEl.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    if (this.flightRafId !== null) {
      cancelAnimationFrame(this.flightRafId);
      this.flightRafId = null;
    }

    const { w, h } = this.viewportSize();
    const header =
      document.querySelector<HTMLElement>('.topbar') ??
      document.querySelector<HTMLElement>('.popout-topbar');
    const safeTop = header ? Math.max(12, Math.round(header.getBoundingClientRect().bottom + 6)) : 12;

    // Clamp the lap perimeter cleanly inside the visible viewport around the new section
    const left = Math.round(Math.max(10, Math.min(w - MOTH_BOX_WIDTH - 40, rect.left - 12)));
    const right = Math.round(
      Math.max(left + 120, Math.min(w - MOTH_BOX_WIDTH - 10, rect.right - MOTH_BOX_WIDTH + 12)),
    );
    const top = Math.round(Math.max(safeTop, Math.min(h - MOTH_BOX_HEIGHT - 90, rect.top - 16)));
    const bottom = Math.round(
      Math.max(top + 90, Math.min(h - MOTH_BOX_HEIGHT - 12, rect.bottom - MOTH_BOX_HEIGHT + 16)),
    );

    const home = this.computeRestPos();
    const waypoints: Array<{ x: number; y: number }> = [
      { x: this.currentPos.x, y: this.currentPos.y },
      { x: right, y: top },
      { x: left, y: top },
      { x: left, y: bottom },
      { x: right, y: bottom },
      { x: right, y: top + Math.round((bottom - top) * 0.25) },
      { x: home.x, y: home.y },
    ];

    // Precompute cumulative arc lengths for constant, natural flight speed around the whole loop
    const segLens: number[] = [];
    let totalLen = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      const len = Math.max(
        1,
        Math.hypot(waypoints[i + 1].x - waypoints[i].x, waypoints[i + 1].y - waypoints[i].y),
      );
      segLens.push(len);
      totalLen += len;
    }

    const durationMs = Math.min(3400, Math.max(2400, 1500 + totalLen * 0.45));
    const startTime = performance.now();
    let lastSparkleAt = 0;

    this.isDoingVictoryLap = true;
    this.ngZone.run(() => {
      this.isFlying.set(true);
    });

    const sampleCatmullRom = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
      const t2 = t * t;
      const t3 = t2 * t;
      return (
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
      );
    };

    this.ngZone.runOutsideAngular(() => {
      const step = (now: number) => {
        if (!this.isDoingVictoryLap) return;
        const rawT = Math.min(1, (now - startTime) / durationMs);
        // Smooth ease-in-out at start & landing while cruising smoothly around the perimeter
        const easedT =
          rawT < 0.12
            ? (rawT / 0.12) * (rawT / 0.12) * 0.12
            : rawT > 0.88
              ? 1 - Math.pow((1 - rawT) / 0.12, 2) * 0.12
              : rawT;

        const targetDist = easedT * totalLen;
        let acc = 0;
        let segIdx = 0;
        while (segIdx < segLens.length - 1 && acc + segLens[segIdx] < targetDist) {
          acc += segLens[segIdx];
          segIdx++;
        }
        const localT = Math.max(0, Math.min(1, (targetDist - acc) / segLens[segIdx]));

        const p0 = waypoints[Math.max(0, segIdx - 1)];
        const p1 = waypoints[segIdx];
        const p2 = waypoints[Math.min(waypoints.length - 1, segIdx + 1)];
        const p3 = waypoints[Math.min(waypoints.length - 1, segIdx + 2)];

        const x = Math.max(
          4,
          Math.min(w - MOTH_BOX_WIDTH - 4, sampleCatmullRom(p0.x, p1.x, p2.x, p3.x, localT)),
        );
        const y = Math.max(
          4,
          Math.min(h - MOTH_BOX_HEIGHT - 4, sampleCatmullRom(p0.y, p1.y, p2.y, p3.y, localT)),
        );

        const vx = x - this.currentPos.x;
        const envelope = Math.sin(rawT * Math.PI);
        const bankDeg = Math.max(-18, Math.min(18, vx * 1.4)) * Math.min(1, envelope * 2.2);
        const flutterY = Math.sin(rawT * Math.PI * 16) * 5.5 * Math.min(1, envelope * 2.5);
        const scale = 1 + 0.08 * Math.sin(rawT * Math.PI);

        this.currentPos = { x, y };
        dockEl.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + flutterY).toFixed(1)}px, 0)`;

        const avatarEl = this.avatarElRef?.nativeElement;
        if (avatarEl) {
          avatarEl.style.transform = `rotate(${bankDeg.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
        }

        if (rawT > 0.03 && rawT < 0.96 && now - lastSparkleAt > 85) {
          lastSparkleAt = now;
          this.spawnSparkle(
            x + MOTH_BOX_WIDTH * 0.5 + (Math.random() - 0.5) * 24,
            y + 56 + (Math.random() - 0.5) * 20,
          );
        }

        if (rawT < 1) {
          this.flightRafId = requestAnimationFrame(step);
        } else {
          this.flightRafId = null;
          this.isDoingVictoryLap = false;
          const finalHome = this.computeRestPos();
          this.currentPos = { x: finalHome.x, y: finalHome.y };
          dockEl.style.transform = `translate3d(${finalHome.x}px, ${finalHome.y}px, 0)`;
          if (avatarEl) {
            avatarEl.style.transform = '';
          }
          this.ngZone.run(() => {
            this.isFlying.set(false);
          });
          this.schedulePopupScan();
        }
      };

      this.flightRafId = requestAnimationFrame(step);
    });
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

    this.ngZone.run(() => {
      this.isFlying.set(true);
    });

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
