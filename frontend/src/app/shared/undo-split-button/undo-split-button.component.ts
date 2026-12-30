import { CommonModule } from '@angular/common';
import {
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  inject,
  Input,
  Output,
  signal,
} from '@angular/core';
import { KeepInViewportDirective } from '../directives/keep-in-viewport.directive';

export interface UndoHistoryDisplayItem {
  label: string;
  detail?: string;
}

@Component({
  selector: 'app-undo-split-button',
  standalone: true,
  imports: [CommonModule, KeepInViewportDirective],
  template: `
    @if (items.length > 0) {
      <div class="undo-split-wrap no-print" (click)="$event.stopPropagation()">
        <div class="undo-split-group" role="group" aria-label="Deshacer cambios">
          <button
            type="button"
            class="btn btn-sm undo-main-btn"
            [disabled]="busy"
            [title]="tooltip"
            (click)="onUndoOne()"
          >
            ↶ Deshacer ({{ items.length }})
          </button>
          <button
            type="button"
            class="btn btn-sm undo-caret-btn"
            [class.is-open]="menuOpen()"
            [disabled]="busy"
            [attr.aria-expanded]="menuOpen()"
            aria-label="Ver lista de acciones para deshacer"
            title="Ver lista de acciones para elegir cuál deshacer o deshacer todos"
            (click)="toggleMenu($event)"
          >
            ▾
          </button>
        </div>

        @if (menuOpen() && dropdownPos(); as pos) {
          <div
            class="undo-dropdown card"
            [appKeepInViewport]="items.length + '-' + pos.x + '-' + pos.y"
            [style.left.px]="pos.x"
            [style.top.px]="pos.y"
            (click)="$event.stopPropagation()"
            (mousedown)="$event.stopPropagation()"
          >
            <div class="undo-dd-header">
              <strong>Acciones para deshacer</strong>
              <span class="undo-dd-count">{{ items.length }}</span>
            </div>
            <p class="undo-dd-hint">
              Haz clic en cualquier acción para deshacerla directamente.
            </p>

            <div class="undo-dd-list" role="menu">
              @for (entry of reversedEntries(); track entry.originalIndex) {
                <button
                  type="button"
                  class="undo-dd-item"
                  role="menuitem"
                  [disabled]="busy"
                  (click)="onSelectIndex(entry.originalIndex)"
                >
                  <span class="undo-dd-main">
                    <span class="undo-dd-label">{{ entry.label }}</span>
                    @if (entry.detail) {
                      <span class="undo-dd-detail">{{ entry.detail }}</span>
                    }
                  </span>
                  @if ($first) {
                    <span class="undo-dd-latest">Último</span>
                  }
                </button>
              }
            </div>

            <div class="undo-dd-footer">
              <button
                type="button"
                class="btn btn-sm btn-danger undo-all-btn"
                [disabled]="busy"
                (click)="onUndoAll()"
              >
                ↶ Deshacer todos ({{ items.length }})
              </button>
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: [
    `
      .undo-split-wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
      }

      .undo-split-group {
        display: inline-flex;
        align-items: stretch;
      }

      .undo-main-btn {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
        white-space: nowrap;
      }

      .undo-caret-btn {
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
        border-left: none;
        padding-left: 0.42rem;
        padding-right: 0.42rem;
        min-width: 24px;
      }

      .undo-caret-btn.is-open {
        background-color: var(--accent-primary-soft);
        border-color: var(--accent-primary);
        color: var(--accent-primary);
      }

      .undo-dropdown {
        position: fixed;
        z-index: 1350;
        width: 295px;
        max-width: calc(100vw - 20px);
        padding: 0.5rem;
        background-color: var(--bg-surface);
        border: 1px solid var(--border-strong);
        box-shadow: var(--shadow-lg);
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
      }

      .undo-dd-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.1rem 0.2rem;
        font-size: 0.82rem;
        color: var(--text-primary);
      }

      .undo-dd-count {
        font-size: 0.72rem;
        font-weight: 700;
        padding: 0.08rem 0.42rem;
        border-radius: 999px;
        background-color: var(--bg-subtle);
        color: var(--text-secondary);
      }

      .undo-dd-hint {
        margin: 0;
        padding: 0 0.2rem 0.15rem;
        font-size: 0.74rem;
        color: var(--text-muted);
      }

      .undo-dd-list {
        display: flex;
        flex-direction: column;
        gap: 0.18rem;
        max-height: 260px;
        overflow-y: auto;
        padding-right: 0.15rem;
      }

      .undo-dd-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        width: 100%;
        text-align: left;
        padding: 0.4rem 0.5rem;
        border-radius: var(--radius-sm);
        border: 1px solid transparent;
        background-color: transparent;
        color: var(--text-primary);
        font-size: 0.81rem;
        cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease;
      }

      .undo-dd-item:hover:not(:disabled) {
        background-color: var(--bg-subtle);
        border-color: var(--accent-primary);
      }

      .undo-dd-main {
        display: flex;
        flex-direction: column;
        gap: 0.08rem;
        min-width: 0;
        flex: 1;
      }

      .undo-dd-label {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        text-transform: capitalize;
      }

      .undo-dd-detail {
        font-size: 0.73rem;
        color: var(--text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .undo-dd-latest {
        flex-shrink: 0;
        font-size: 0.68rem;
        font-weight: 700;
        padding: 0.08rem 0.36rem;
        border-radius: 999px;
        background-color: var(--accent-primary-soft);
        color: var(--accent-primary);
      }

      .undo-dd-footer {
        border-top: 1px solid var(--border-color);
        padding-top: 0.4rem;
        margin-top: 0.1rem;
      }

      .undo-all-btn {
        width: 100%;
        justify-content: center;
      }
    `,
  ],
})
export class UndoSplitButtonComponent {
  private readonly host = inject(ElementRef<HTMLElement>);

  @Input() items: ReadonlyArray<UndoHistoryDisplayItem> = [];
  @Input() busy = false;
  @Input() tooltip = 'Deshacer último cambio (Ctrl+Z)';

  @Output() undoOne = new EventEmitter<void>();
  @Output() undoItem = new EventEmitter<number>();
  @Output() undoAll = new EventEmitter<void>();

  readonly menuOpen = signal(false);
  readonly dropdownPos = signal<{ x: number; y: number } | null>(null);

  reversedEntries(): Array<{ originalIndex: number; label: string; detail?: string }> {
    const out: Array<{ originalIndex: number; label: string; detail?: string }> = [];
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      out.push({
        originalIndex: i,
        label: this.items[i].label,
        detail: this.items[i].detail,
      });
    }
    return out;
  }

  toggleMenu(event: Event): void {
    event.stopPropagation();
    const nextOpen = !this.menuOpen();
    if (nextOpen) {
      const rect = this.host.nativeElement.getBoundingClientRect();
      this.dropdownPos.set({
        x: Math.round(Math.max(10, rect.right - 295)),
        y: Math.round(rect.bottom + 6),
      });
    }
    this.menuOpen.set(nextOpen);
  }

  @HostListener('window:scroll')
  @HostListener('window:resize')
  onViewportMove(): void {
    if (this.menuOpen()) {
      const rect = this.host.nativeElement.getBoundingClientRect();
      this.dropdownPos.set({
        x: Math.round(Math.max(10, rect.right - 295)),
        y: Math.round(rect.bottom + 6),
      });
    }
  }

  onUndoOne(): void {
    this.menuOpen.set(false);
    this.undoOne.emit();
  }

  onSelectIndex(originalIndex: number): void {
    this.menuOpen.set(false);
    this.undoItem.emit(originalIndex);
  }

  onUndoAll(): void {
    this.menuOpen.set(false);
    this.undoAll.emit();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.menuOpen()) return;
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.menuOpen.set(false);
    }
  }

  @HostListener('window:keydown.escape')
  onEscape(): void {
    if (this.menuOpen()) {
      this.menuOpen.set(false);
    }
  }
}
