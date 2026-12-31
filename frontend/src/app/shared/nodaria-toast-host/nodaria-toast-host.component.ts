import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { MascotService } from '../../core/services/mascot.service';
import {
  NodariaToastItem,
  NodariaToastService,
} from '../../core/services/nodaria-toast.service';
import { WindowSyncService } from '../../core/services/window-sync.service';

@Component({
  selector: 'app-nodaria-toast-host',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (toastService.toasts().length > 0) {
      <div
        class="nodaria-toast-stack no-print"
        [class.has-mascot-companion]="mascotService.mode() === 'active' && mascotService.isHostWindow()"
        role="region"
        aria-label="Notificaciones de Nodaria"
      >
        @for (item of toastService.toasts(); track item.id) {
          <div
            class="nodaria-toast-card"
            [class.is-info]="item.variant === 'info'"
            [class.is-hint]="item.variant === 'hint'"
            [class.is-warning]="item.variant === 'warning'"
            [class.is-error]="item.variant === 'error'"
            [class.is-paused]="item.paused"
            [attr.role]="item.variant === 'error' || item.variant === 'warning' ? 'alert' : 'status'"
            (mouseenter)="toastService.pauseTimer(item.id)"
            (mouseleave)="toastService.resumeTimer(item.id)"
          >
            <span class="toast-icon" aria-hidden="true">
              @if (item.variant === 'error') {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="8" x2="12" y2="12"/>
                  <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
              } @else if (item.variant === 'warning') {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                  <line x1="12" y1="9" x2="12" y2="13"/>
                  <line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
              } @else if (item.variant === 'hint') {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="16" x2="12" y2="12"/>
                  <line x1="12" y1="8" x2="12.01" y2="8"/>
                </svg>
              } @else {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5"/>
                </svg>
              }
            </span>

            <div class="toast-body">
              <span class="toast-message">{{ item.message }}</span>
              @if (item.action; as act) {
                <div class="toast-actions">
                  <button
                    type="button"
                    class="btn btn-sm"
                    [class.btn-primary]="act.primary"
                    [disabled]="act.disabled"
                    (click)="onActionClick(item)"
                  >
                    {{ act.label }}
                  </button>
                </div>
              }
            </div>

            <button
              type="button"
              class="toast-close"
              (click)="toastService.dismiss(item.id)"
              aria-label="Cerrar aviso"
              title="Cerrar aviso"
            >
              ×
            </button>

            @if (!item.persistent) {
              <div
                class="toast-progress"
                [style.animationDuration.ms]="item.durationMs"
              ></div>
            }
          </div>
        }
      </div>
    }
  `,
  styles: [
    `
      .nodaria-toast-stack {
        position: fixed;
        top: 68px;
        right: 16px;
        z-index: 1500;
        display: flex;
        flex-direction: column;
        gap: 0.55rem;
        width: min(440px, calc(100vw - 24px));
        pointer-events: none;
        transition: right 0.35s cubic-bezier(0.22, 1, 0.36, 1);
      }

      .nodaria-toast-stack.has-mascot-companion {
        right: 130px;
        width: min(420px, calc(100vw - 146px));
      }

      .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card:first-child {
        overflow: visible;
      }

      .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card:first-child::after {
        content: '';
        position: absolute;
        right: -7px;
        top: 22px;
        width: 11px;
        height: 11px;
        transform: rotate(45deg);
        background: inherit;
        border-top: 1px solid currentColor;
        border-right: 1px solid currentColor;
        opacity: 0.65;
        pointer-events: none;
      }

      .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card.is-info:first-child::after {
        border-color: var(--accent-emerald);
        opacity: 1;
      }

      .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card.is-hint:first-child::after {
        border-color: var(--accent-primary);
        opacity: 1;
      }

      .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card.is-warning:first-child::after {
        border-color: #d97706;
        opacity: 1;
      }

      .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card.is-error:first-child::after {
        border-color: var(--danger);
        opacity: 1;
      }

      .nodaria-toast-card {
        position: relative;
        overflow: hidden;
        pointer-events: auto;
        display: flex;
        align-items: flex-start;
        gap: 0.65rem;
        padding: 0.72rem 0.85rem;
        border-radius: 12px;
        font-size: 0.86rem;
        line-height: 1.42;
        box-shadow: 0 12px 30px rgba(15, 23, 42, 0.24);
        backdrop-filter: blur(8px);
        animation: nodariaToastIn 0.2s cubic-bezier(0.22, 1, 0.36, 1);
      }

      .nodaria-toast-card.is-info {
        background:
          linear-gradient(var(--accent-emerald-soft), var(--accent-emerald-soft)),
          var(--bg-surface);
        color: var(--text-primary);
        border: 1px solid var(--accent-emerald);
        border-left-width: 4px;
      }

      .nodaria-toast-card.is-hint {
        background:
          linear-gradient(var(--accent-primary-soft), var(--accent-primary-soft)),
          var(--bg-surface);
        color: var(--text-primary);
        border: 1px solid var(--accent-primary);
        border-left-width: 4px;
      }

      .nodaria-toast-card.is-warning {
        background:
          linear-gradient(var(--warning-bg), var(--warning-bg)),
          var(--bg-surface);
        color: var(--warning-text);
        border: 1px solid #d97706;
        border-left-width: 4px;
      }

      .nodaria-toast-card.is-error {
        background:
          linear-gradient(var(--danger-soft), var(--danger-soft)),
          var(--bg-surface);
        color: var(--danger);
        border: 1px solid var(--danger);
        border-left-width: 4px;
      }

      .toast-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 18px;
        height: 18px;
        margin-top: 2px;
      }

      .toast-icon svg {
        width: 18px;
        height: 18px;
      }

      .nodaria-toast-card.is-info .toast-icon {
        color: var(--accent-emerald);
      }

      .nodaria-toast-card.is-hint .toast-icon {
        color: var(--accent-primary);
      }

      .nodaria-toast-card.is-warning .toast-icon {
        color: #d97706;
      }

      .nodaria-toast-card.is-error .toast-icon {
        color: var(--danger);
      }

      .toast-body {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.45rem;
      }

      .toast-message {
        word-break: break-word;
      }

      .toast-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.4rem;
      }

      .toast-close {
        flex-shrink: 0;
        border: none;
        background: transparent;
        color: var(--text-secondary);
        font-size: 1.15rem;
        line-height: 1;
        padding: 0.1rem 0.28rem;
        border-radius: 6px;
        cursor: pointer;
        opacity: 0.85;
      }

      .toast-close:hover {
        opacity: 1;
        background-color: rgba(148, 163, 184, 0.18);
        color: var(--text-primary);
      }

      .toast-progress {
        position: absolute;
        left: 0;
        bottom: 0;
        height: 2.5px;
        width: 100%;
        border-radius: 0 0 12px 12px;
        transform-origin: left center;
        opacity: 0.65;
        animation-name: nodariaToastShrink;
        animation-timing-function: linear;
        animation-fill-mode: forwards;
      }

      .nodaria-toast-card.is-paused .toast-progress {
        animation-play-state: paused;
      }

      .nodaria-toast-card.is-info .toast-progress {
        background-color: var(--accent-emerald);
      }

      .nodaria-toast-card.is-hint .toast-progress {
        background-color: var(--accent-primary);
      }

      @keyframes nodariaToastIn {
        from {
          opacity: 0;
          transform: translateY(-10px) scale(0.98);
        }
        to {
          opacity: 1;
          transform: translateY(0) scale(1);
        }
      }

      @keyframes nodariaToastShrink {
        from {
          transform: scaleX(1);
        }
        to {
          transform: scaleX(0);
        }
      }

      @media (max-width: 640px) {
        .nodaria-toast-stack,
        .nodaria-toast-stack.has-mascot-companion {
          top: auto;
          bottom: 154px;
          right: 12px;
          left: 12px;
          width: auto;
        }

        .nodaria-toast-stack.has-mascot-companion .nodaria-toast-card:first-child::after {
          display: none;
        }
      }
    `,
  ],
})
export class NodariaToastHostComponent {
  readonly toastService = inject(NodariaToastService);
  readonly mascotService = inject(MascotService);
  readonly windowSync = inject(WindowSyncService);

  onActionClick(item: NodariaToastItem): void {
    item.action?.onClick();
  }
}
