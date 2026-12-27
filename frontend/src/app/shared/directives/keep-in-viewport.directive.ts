import {
  AfterViewInit,
  Directive,
  ElementRef,
  inject,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  SimpleChanges,
} from '@angular/core';

/**
 * Ensures any floating popup, context menu, popover, or inline editor always remains
 * 100% visible within the browser viewport without clipping any edges.
 * Uses the standalone CSS `translate` property so it never conflicts with `transform`.
 */
@Directive({
  selector: '[appKeepInViewport]',
  standalone: true,
})
export class KeepInViewportDirective implements AfterViewInit, OnChanges, OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly ngZone = inject(NgZone);

  /** Change this value whenever the popup moves to a new anchor position or changes content. */
  @Input('appKeepInViewport') refreshKey: unknown;
  @Input() viewportMargin = 10;

  private offsetX = 0;
  private offsetY = 0;
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private readonly boundReposition = () => this.scheduleAdjust();

  ngAfterViewInit(): void {
    this.ngZone.runOutsideAngular(() => {
      const el = this.host.nativeElement;

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.scheduleAdjust());
        this.resizeObserver.observe(el);
      }

      if (typeof MutationObserver !== 'undefined') {
        this.mutationObserver = new MutationObserver(() => this.scheduleAdjust());
        this.mutationObserver.observe(el, {
          childList: true,
          subtree: true,
        });
      }

      window.addEventListener('resize', this.boundReposition, { passive: true });
      window.addEventListener('scroll', this.boundReposition, { passive: true, capture: true });
      this.scheduleAdjust();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['refreshKey'] || changes['viewportMargin']) {
      this.scheduleAdjust();
    }
  }

  ngOnDestroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.mutationObserver?.disconnect();
    window.removeEventListener('resize', this.boundReposition);
    window.removeEventListener('scroll', this.boundReposition, true);
  }

  private scheduleAdjust(): void {
    if (typeof requestAnimationFrame === 'undefined') return;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.adjustNow();
    });
  }

  private adjustNow(): void {
    const el = this.host.nativeElement;
    if (!el || !el.isConnected) return;

    const margin = Math.max(4, this.viewportMargin);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxW = Math.max(180, vw - margin * 2);
    const maxH = Math.max(160, vh - margin * 2);

    el.style.maxWidth = `${maxW}px`;
    el.style.maxHeight = `${maxH}px`;

    // Allow internal scrolling only if the popup content is genuinely taller than the viewport
    if (el.scrollHeight > maxH + 2) {
      el.style.overflowY = 'auto';
    } else if (el.style.overflowY === 'auto') {
      el.style.overflowY = '';
    }

    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const baseLeft = rect.left - this.offsetX;
    const baseTop = rect.top - this.offsetY;

    let targetLeft = baseLeft;
    let targetTop = baseTop;

    if (targetLeft + rect.width > vw - margin) {
      targetLeft = vw - margin - rect.width;
    }
    if (targetLeft < margin) {
      targetLeft = margin;
    }

    if (targetTop + rect.height > vh - margin) {
      targetTop = vh - margin - rect.height;
    }
    if (targetTop < margin) {
      targetTop = margin;
    }

    const nextX = Math.round(targetLeft - baseLeft);
    const nextY = Math.round(targetTop - baseTop);

    if (nextX !== this.offsetX || nextY !== this.offsetY) {
      this.offsetX = nextX;
      this.offsetY = nextY;
      el.style.translate = nextX === 0 && nextY === 0 ? '' : `${nextX}px ${nextY}px`;
    }
  }
}
