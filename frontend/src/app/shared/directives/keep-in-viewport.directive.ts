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
 * 100% visible within the browser viewport without clipping any edges or sliding under
 * the sticky topbar.
 *
 * When `escapeOverflow` is true, promotes the element to `position: fixed` anchored to its
 * parent element's live viewport rectangle so ancestor `overflow: hidden` / `overflow-x: auto`
 * containers can NEVER chop off any part of the popup or inline editor.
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
  /** Promote to `position: fixed` anchored to parent rect to escape `overflow: hidden/auto` ancestors. */
  @Input() escapeOverflow = false;
  /** Keep clear of the sticky app topbar when possible. */
  @Input() avoidTopbar = true;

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
      // Adjust immediately AND on next animation frame to prevent any 1-frame clipping flash
      this.adjustNow();
      this.scheduleAdjust();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (
      changes['refreshKey'] ||
      changes['viewportMargin'] ||
      changes['escapeOverflow'] ||
      changes['avoidTopbar']
    ) {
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

  private getSafeTopInset(el: HTMLElement, margin: number): number {
    if (!this.avoidTopbar) return margin;
    // If popup lives inside the topbar itself (like the Lessons dropdown), let it open right below its button
    if (el.closest('.topbar') || el.closest('.popout-topbar')) {
      return margin;
    }
    const header =
      document.querySelector<HTMLElement>('.topbar') ??
      document.querySelector<HTMLElement>('.popout-topbar');
    if (!header) return margin;
    const hRect = header.getBoundingClientRect();
    if (hRect.height > 0 && hRect.bottom > 0 && hRect.bottom < window.innerHeight * 0.45) {
      return Math.max(margin, Math.round(hRect.bottom + 6));
    }
    return margin;
  }

  private adjustNow(): void {
    const el = this.host.nativeElement;
    if (!el || !el.isConnected) return;

    const margin = Math.max(4, this.viewportMargin);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const safeTop = this.getSafeTopInset(el, margin);
    const maxW = Math.max(180, vw - margin * 2);
    const maxH = Math.max(160, vh - safeTop - margin);

    el.style.maxWidth = `${maxW}px`;
    el.style.maxHeight = `${maxH}px`;

    // Escape any ancestor `overflow: hidden` / `overflow-x: auto` by promoting to viewport-fixed
    if (this.escapeOverflow) {
      const anchor = el.parentElement;
      if (anchor) {
        const aRect = anchor.getBoundingClientRect();
        el.style.position = 'fixed';
        el.style.zIndex = '1350';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.translate = '';
        this.offsetX = 0;
        this.offsetY = 0;

        // Place near anchor first, then measure actual rendered box
        el.style.left = `${Math.round(aRect.left)}px`;
        el.style.top = `${Math.round(aRect.top)}px`;

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;

        let targetLeft = aRect.left;
        let targetTop = aRect.top;

        if (targetLeft + rect.width > vw - margin) {
          targetLeft = vw - margin - rect.width;
        }
        if (targetLeft < margin) {
          targetLeft = margin;
        }

        if (targetTop + rect.height > vh - margin) {
          targetTop = vh - margin - rect.height;
        }
        if (targetTop < safeTop) {
          targetTop = safeTop;
        }

        el.style.left = `${Math.round(targetLeft)}px`;
        el.style.top = `${Math.round(targetTop)}px`;

        if (el.scrollHeight > maxH + 2) {
          el.style.overflowY = 'auto';
        } else if (el.style.overflowY === 'auto') {
          el.style.overflowY = '';
        }
        return;
      }
    }

    // Allow internal scrolling only if the popup content is genuinely taller than available height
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
    // Use safeTop unless the popup is taller than the area below the topbar
    const effectiveMinTop = rect.height <= vh - safeTop - margin ? safeTop : margin;
    if (targetTop < effectiveMinTop) {
      targetTop = effectiveMinTop;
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
