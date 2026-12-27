import { CommonModule } from '@angular/common';
import { Component, effect, HostListener, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';

@Component({
  selector: 'app-nodaria-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    @if (dialogService.activeDialog(); as dialog) {
      <div
        class="nodaria-dialog-backdrop no-print"
        (click)="dialogService.dismissActive()"
        role="dialog"
        aria-modal="true"
      >
        <div class="nodaria-dialog-card card" (click)="$event.stopPropagation()">
          <header class="nodaria-dialog-header">
            <h3>{{ dialog.options.title }}</h3>
            <button
              type="button"
              class="dialog-close-btn"
              (click)="dialogService.dismissActive()"
              aria-label="Cerrar ventana"
            >
              ×
            </button>
          </header>

          @if (dialog.kind === 'confirm') {
            <div class="nodaria-dialog-body">
              <p class="dialog-message">{{ dialog.options.message }}</p>
              @if (dialog.options.details && dialog.options.details.length > 0) {
                <ul class="dialog-details">
                  @for (line of dialog.options.details; track $index) {
                    <li>{{ line }}</li>
                  }
                </ul>
              }
            </div>
            <footer class="nodaria-dialog-footer">
              <button
                type="button"
                class="btn btn-sm"
                (click)="dialogService.resolveConfirm(false)"
              >
                {{ dialog.options.cancelLabel || 'Cancelar' }}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-danger]="dialog.options.danger"
                [class.btn-primary]="!dialog.options.danger"
                (click)="dialogService.resolveConfirm(true)"
              >
                {{ dialog.options.confirmLabel || 'Confirmar' }}
              </button>
            </footer>
          }

          @if (dialog.kind === 'prompt') {
            <form (ngSubmit)="submitPrompt()">
              <div class="nodaria-dialog-body">
                @if (dialog.options.message) {
                  <p class="dialog-message">{{ dialog.options.message }}</p>
                }
                <input
                  type="text"
                  class="input"
                  name="promptInput"
                  [placeholder]="dialog.options.placeholder || ''"
                  [ngModel]="promptValue()"
                  (ngModelChange)="promptValue.set($event)"
                  autofocus
                />
              </div>
              <footer class="nodaria-dialog-footer">
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="dialogService.resolvePrompt(null)"
                >
                  {{ dialog.options.cancelLabel || 'Cancelar' }}
                </button>
                <button
                  type="submit"
                  class="btn btn-sm btn-primary"
                  [disabled]="!promptValue().trim()"
                >
                  {{ dialog.options.confirmLabel || 'Aceptar' }}
                </button>
              </footer>
            </form>
          }

          @if (dialog.kind === 'checklist') {
            <div class="nodaria-dialog-body">
              <p class="dialog-message">{{ dialog.options.message }}</p>

              <div class="checklist-quick-row">
                <button type="button" class="btn btn-sm" (click)="setAllChecklist(true)">
                  Marcar todos
                </button>
                <button type="button" class="btn btn-sm" (click)="setAllChecklist(false)">
                  Desmarcar todos
                </button>
              </div>

              <div class="dialog-checklist">
                @for (item of checklistItems(); track item.id) {
                  <label class="checklist-row">
                    <input
                      type="checkbox"
                      [checked]="item.checked"
                      (change)="toggleChecklistItem(item.id)"
                    />
                    <div class="checklist-text">
                      <strong>{{ item.label }}</strong>
                      @if (item.subtitle) {
                        <span>{{ item.subtitle }}</span>
                      }
                    </div>
                  </label>
                }
              </div>
            </div>

            <footer class="nodaria-dialog-footer">
              <button
                type="button"
                class="btn btn-sm"
                (click)="dialogService.dismissActive()"
              >
                {{ dialog.options.cancelLabel || 'Cancelar' }}
              </button>
              @if (dialog.options.onlyPrimaryLabel) {
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="confirmChecklistOnlyPrimary()"
                >
                  {{ dialog.options.onlyPrimaryLabel }}
                </button>
              }
              <button
                type="button"
                class="btn btn-sm"
                [class.btn-danger]="dialog.options.danger"
                [class.btn-primary]="!dialog.options.danger"
                (click)="confirmChecklist()"
              >
                {{ dialog.options.confirmLabel || 'Eliminar selección' }}
              </button>
            </footer>
          }
        </div>
      </div>
    }
  `,
  styles: [
    `
      .nodaria-dialog-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2200;
        background-color: rgba(15, 23, 42, 0.56);
        backdrop-filter: blur(2px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1rem;
      }

      .nodaria-dialog-card {
        width: min(480px, calc(100vw - 24px));
        max-height: calc(100vh - 24px);
        background-color: var(--bg-surface);
        border: 1px solid var(--border-strong);
        box-shadow: var(--shadow-lg);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .nodaria-dialog-body {
        overflow-y: auto;
        min-height: 0;
      }

      .nodaria-dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.85rem 1rem;
        border-bottom: 1px solid var(--border-color);
        background-color: var(--bg-subtle);
      }

      .nodaria-dialog-header h3 {
        margin: 0;
        font-size: 1rem;
        color: var(--text-primary);
      }

      .dialog-close-btn {
        border: none;
        background: transparent;
        color: var(--text-muted);
        font-size: 1.25rem;
        line-height: 1;
        padding: 0.1rem 0.35rem;
      }

      .dialog-close-btn:hover {
        color: var(--text-primary);
      }

      .nodaria-dialog-body {
        padding: 1rem;
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
      }

      .dialog-message {
        margin: 0;
        font-size: 0.9rem;
        color: var(--text-primary);
        line-height: 1.45;
      }

      .dialog-details {
        margin: 0;
        padding-left: 1.15rem;
        font-size: 0.84rem;
        color: var(--text-secondary);
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
      }

      .checklist-quick-row {
        display: flex;
        gap: 0.4rem;
      }

      .dialog-checklist {
        display: flex;
        flex-direction: column;
        gap: 0.45rem;
        max-height: 240px;
        overflow-y: auto;
      }

      .checklist-row {
        display: flex;
        align-items: flex-start;
        gap: 0.55rem;
        padding: 0.5rem 0.65rem;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-color);
        background-color: var(--bg-page);
        cursor: pointer;
      }

      .checklist-row input {
        margin-top: 0.2rem;
      }

      .checklist-text {
        display: flex;
        flex-direction: column;
        gap: 0.12rem;
        font-size: 0.86rem;
      }

      .checklist-text span {
        font-size: 0.78rem;
        color: var(--text-muted);
      }

      .nodaria-dialog-footer {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 0.45rem;
        padding: 0.75rem 1rem;
        border-top: 1px solid var(--border-color);
        background-color: var(--bg-subtle);
      }
    `,
  ],
})
export class NodariaDialogComponent {
  readonly dialogService = inject(NodariaDialogService);
  readonly promptValue = signal('');
  readonly checklistItems = signal<
    Array<{ id: string; label: string; subtitle?: string; checked: boolean }>
  >([]);

  constructor() {
    effect(
      () => {
        const dialog = this.dialogService.activeDialog();
        if (dialog?.kind === 'prompt') {
          this.promptValue.set(dialog.options.defaultValue ?? '');
        } else if (dialog?.kind === 'checklist') {
          this.checklistItems.set(dialog.options.items.map((i) => ({ ...i })));
        }
      },
      { allowSignalWrites: true },
    );
  }

  @HostListener('window:keydown.escape')
  onEscape(): void {
    if (this.dialogService.activeDialog()) {
      this.dialogService.dismissActive();
    }
  }

  submitPrompt(): void {
    const trimmed = this.promptValue().trim();
    if (!trimmed) {
      return;
    }
    this.dialogService.resolvePrompt(trimmed);
  }

  toggleChecklistItem(id: string): void {
    this.checklistItems.set(
      this.checklistItems().map((item) =>
        item.id === id ? { ...item, checked: !item.checked } : item,
      ),
    );
  }

  setAllChecklist(checked: boolean): void {
    this.checklistItems.set(this.checklistItems().map((item) => ({ ...item, checked })));
  }

  confirmChecklistOnlyPrimary(): void {
    this.dialogService.resolveChecklist({ confirmed: true, selectedIds: [] });
  }

  confirmChecklist(): void {
    const selectedIds = this.checklistItems()
      .filter((i) => i.checked)
      .map((i) => i.id);
    this.dialogService.resolveChecklist({ confirmed: true, selectedIds });
  }
}
