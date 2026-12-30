import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SelectionToolbarState } from '../../core/services/selection-toolbar.service';

@Component({
  selector: 'app-selection-ribbon',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div
      class="selection-ribbon no-print"
      [class.is-active]="!!state"
      role="toolbar"
      aria-label="Herramientas de la acción o selección activa"
      (click)="$event.stopPropagation()"
    >
      @if (state; as sel) {
        <div class="ribbon-scroll">
          <span class="ribbon-badge">
            @if (sel.badgeColor) {
              <span
                class="ribbon-badge-dot"
                [style.backgroundColor]="sel.badgeColor"
                aria-hidden="true"
              ></span>
            }
            <strong>{{ sel.badge }}</strong>
          </span>

          <span class="ribbon-divider" aria-hidden="true"></span>

          @for (item of sel.items; track item.id) {
            @if (item.kind === 'divider') {
              <span class="ribbon-divider" aria-hidden="true"></span>
            } @else if (item.kind === 'hint') {
              <span class="ribbon-hint-text">{{ item.text }}</span>
            } @else if (item.kind === 'color-dots') {
              <div class="ribbon-group">
                @if (item.label) {
                  <span class="ribbon-label">{{ item.label }}</span>
                }
                @if (item.allowTransparent) {
                  <button
                    type="button"
                    class="ribbon-dot is-transparent"
                    [class.is-selected]="!item.activeColor"
                    (click)="item.onSelect(null)"
                    title="Sin fondo (transparente)"
                    aria-label="Sin fondo"
                  >
                    ∅
                  </button>
                }
                @for (c of item.colors; track c) {
                  <button
                    type="button"
                    class="ribbon-dot"
                    [style.backgroundColor]="c"
                    [class.is-selected]="(item.activeColor || '').toUpperCase() === c.toUpperCase()"
                    (click)="item.onSelect(c)"
                    [title]="'Color ' + c"
                    [attr.aria-label]="'Color ' + c"
                  ></button>
                }
                @if (item.allowCustom) {
                  <label class="ribbon-custom-color" title="Elegir otro color">
                    <input
                      type="color"
                      [ngModel]="item.activeColor || '#16A34A'"
                      (ngModelChange)="item.onSelect($event)"
                    />
                  </label>
                }
              </div>
            } @else if (item.kind === 'segmented') {
              <div class="ribbon-group">
                @if (item.label) {
                  <span class="ribbon-label">{{ item.label }}</span>
                }
                <div class="ribbon-seg">
                  @for (opt of item.options; track opt.label) {
                    <button
                      type="button"
                      class="ribbon-seg-btn"
                      [class.is-active]="opt.active"
                      [class.is-danger]="opt.danger"
                      [title]="opt.title || opt.label"
                      (click)="opt.onClick()"
                    >
                      {{ opt.label }}
                    </button>
                  }
                </div>
              </div>
            } @else if (item.kind === 'select') {
              <label class="ribbon-group">
                @if (item.label) {
                  <span class="ribbon-label">{{ item.label }}</span>
                }
                <select
                  class="select ribbon-select"
                  [ngModel]="item.value"
                  (ngModelChange)="item.onChange($event)"
                >
                  @if (item.placeholder) {
                    <option value="" disabled>{{ item.placeholder }}</option>
                  }
                  @for (opt of item.options; track opt.value) {
                    <option [value]="opt.value">{{ opt.label }}</option>
                  }
                </select>
              </label>
            } @else if (item.kind === 'button') {
              <button
                type="button"
                class="ribbon-btn"
                [class.is-active]="item.active"
                [class.is-primary]="item.primary"
                [class.is-danger]="item.danger"
                [title]="item.title || item.label"
                (click)="item.onClick()"
              >
                {{ item.label }}
              </button>
            }
          }
        </div>

        @if (!sel.hideClear && sel.onClear) {
          <button
            type="button"
            class="ribbon-clear-btn"
            (click)="sel.onClear!()"
            title="Quitar selección"
            aria-label="Quitar selección"
          >
            ×
          </button>
        }
      } @else {
        <div class="ribbon-empty">
          <svg class="ribbon-empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2.5"/>
          </svg>
          <span>{{ emptyText }}</span>
        </div>
      }
    </div>
  `,
  styles: [
    `
      .selection-ribbon {
        height: 42px;
        min-height: 42px;
        max-height: 42px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0 0.85rem;
        background-color: color-mix(in srgb, var(--bg-subtle) 88%, var(--bg-surface));
        border-bottom: 1px solid var(--border-color);
        transition: background-color 0.16s ease, border-color 0.16s ease;
        overflow: hidden;
      }

      .selection-ribbon.is-active {
        background-color: color-mix(in srgb, var(--accent-primary-soft) 36%, var(--bg-surface));
        border-bottom-color: color-mix(in srgb, var(--accent-primary) 42%, var(--border-color));
      }

      .ribbon-scroll {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 0.42rem;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: thin;
        padding-block: 2px;
      }

      .ribbon-empty {
        display: flex;
        align-items: center;
        gap: 0.45rem;
        font-size: 0.77rem;
        color: var(--text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .ribbon-empty-icon {
        width: 14px;
        height: 14px;
        flex-shrink: 0;
        opacity: 0.75;
      }

      .ribbon-hint-text {
        font-size: 0.77rem;
        color: var(--text-secondary);
        white-space: nowrap;
        flex-shrink: 0;
      }

      .ribbon-badge {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        padding: 0.16rem 0.52rem;
        border-radius: 999px;
        background-color: var(--bg-surface);
        border: 1px solid var(--border-strong);
        font-size: 0.75rem;
        color: var(--text-primary);
        white-space: nowrap;
        flex-shrink: 0;
      }

      .ribbon-badge-dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        border: 1px solid rgba(15, 23, 42, 0.25);
        flex-shrink: 0;
      }

      .ribbon-divider {
        width: 1px;
        height: 20px;
        background-color: var(--border-strong);
        opacity: 0.65;
        flex-shrink: 0;
      }

      .ribbon-group {
        display: inline-flex;
        align-items: center;
        gap: 0.26rem;
        flex-shrink: 0;
      }

      .ribbon-label {
        font-size: 0.72rem;
        color: var(--text-secondary);
        white-space: nowrap;
      }

      .ribbon-dot {
        width: 18px;
        height: 18px;
        padding: 0;
        border-radius: 50%;
        border: 1.5px solid var(--border-strong);
        cursor: pointer;
        flex-shrink: 0;
        transition: transform 0.12s ease, border-color 0.12s ease;
      }

      .ribbon-dot:hover {
        transform: scale(1.12);
      }

      .ribbon-dot.is-selected {
        border-color: var(--text-primary);
        box-shadow: 0 0 0 2px var(--bg-surface), 0 0 0 3.5px var(--accent-primary);
      }

      .ribbon-dot.is-transparent {
        background-color: var(--bg-surface);
        color: var(--text-secondary);
        font-size: 0.68rem;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        line-height: 1;
      }

      .ribbon-custom-color {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 19px;
        height: 19px;
        border-radius: 50%;
        border: 1.5px solid var(--border-strong);
        overflow: hidden;
        cursor: pointer;
        flex-shrink: 0;
      }

      .ribbon-custom-color input[type='color'] {
        width: 26px;
        height: 26px;
        padding: 0;
        border: none;
        background: transparent;
        cursor: pointer;
      }

      .ribbon-seg {
        display: inline-flex;
        align-items: center;
        padding: 2px;
        border-radius: 8px;
        background-color: var(--bg-surface);
        border: 1px solid var(--border-color);
        gap: 1px;
      }

      .ribbon-seg-btn {
        border: none;
        background: transparent;
        color: var(--text-secondary);
        font-size: 0.74rem;
        font-weight: 600;
        padding: 0.16rem 0.44rem;
        border-radius: 6px;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 0.12s ease, color 0.12s ease;
      }

      .ribbon-seg-btn:hover {
        background-color: var(--bg-hover);
        color: var(--text-primary);
      }

      .ribbon-seg-btn.is-active {
        background-color: var(--accent-primary);
        color: #ffffff;
      }

      .ribbon-seg-btn.is-active.is-danger {
        background-color: #ef4444;
        color: #ffffff;
      }

      .ribbon-select {
        height: 26px;
        padding: 0 0.45rem;
        font-size: 0.75rem;
        max-width: 135px;
      }

      .ribbon-btn {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        height: 26px;
        padding: 0 0.52rem;
        border-radius: 7px;
        border: 1px solid var(--border-color);
        background-color: var(--bg-surface);
        color: var(--text-primary);
        font-size: 0.75rem;
        font-weight: 600;
        white-space: nowrap;
        flex-shrink: 0;
        cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }

      .ribbon-btn:hover {
        background-color: var(--bg-hover);
        border-color: var(--border-strong);
      }

      .ribbon-btn.is-active,
      .ribbon-btn.is-primary {
        background-color: var(--accent-primary);
        border-color: var(--accent-primary);
        color: #ffffff;
      }

      .ribbon-btn.is-danger {
        color: var(--danger);
        border-color: color-mix(in srgb, var(--danger) 40%, var(--border-color));
      }

      .ribbon-btn.is-danger:hover {
        background-color: var(--danger-soft);
        border-color: var(--danger);
      }

      .ribbon-clear-btn {
        flex-shrink: 0;
        width: 26px;
        height: 26px;
        border-radius: 999px;
        border: 1px solid var(--border-color);
        background-color: var(--bg-surface);
        color: var(--text-secondary);
        font-size: 1rem;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }

      .ribbon-clear-btn:hover {
        background-color: var(--bg-hover);
        color: var(--text-primary);
      }
    `,
  ],
})
export class SelectionRibbonComponent {
  @Input() state: SelectionToolbarState | null = null;
  @Input() emptyText = 'Selecciona un objeto o activa una herramienta para ver aquí sus opciones';
}
