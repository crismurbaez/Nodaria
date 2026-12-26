import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import {
  renderFormattedNoteHtml,
  sanitizeRichHtml,
} from '../../core/utils/note-format.util';

@Component({
  selector: 'app-rich-note-editor',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="rich-editor-shell"
      [class.is-compact]="compact"
      (mousedown)="$event.stopPropagation()"
      (click)="$event.stopPropagation()"
    >
      <div class="rich-toolbar" (mousedown)="$event.preventDefault(); $event.stopPropagation()">
        <button
          type="button"
          class="rich-btn"
          title="Negrita (Ctrl+B)"
          (mousedown)="$event.preventDefault()"
          (click)="exec('bold')"
        >
          <strong>N</strong>
        </button>
        <button
          type="button"
          class="rich-btn"
          title="Cursiva (Ctrl+I)"
          (mousedown)="$event.preventDefault()"
          (click)="exec('italic')"
        >
          <em>K</em>
        </button>
        <button
          type="button"
          class="rich-btn"
          title="Subrayado (Ctrl+U)"
          (mousedown)="$event.preventDefault()"
          (click)="exec('underline')"
        >
          <u>S</u>
        </button>

        @if (showList) {
          <button
            type="button"
            class="rich-btn"
            title="Lista con viñetas"
            (mousedown)="$event.preventDefault()"
            (click)="exec('insertUnorderedList')"
          >
            •
          </button>
        }

        <span class="rich-sep"></span>

        @for (color of textColors; track color) {
          <button
            type="button"
            class="rich-color-swatch"
            [style.backgroundColor]="color"
            [title]="'Color de texto'"
            (mousedown)="$event.preventDefault()"
            (click)="applyTextColor(color)"
          ></button>
        }

        @if (showFontSize) {
          <span class="rich-sep"></span>
          <button
            type="button"
            class="rich-btn"
            [class.active]="fontSize === 'sm'"
            (mousedown)="$event.preventDefault()"
            (click)="fontSizeChange.emit('sm')"
            title="Letra pequeña"
          >
            A-
          </button>
          <button
            type="button"
            class="rich-btn"
            [class.active]="fontSize === 'md'"
            (mousedown)="$event.preventDefault()"
            (click)="fontSizeChange.emit('md')"
            title="Letra normal"
          >
            A
          </button>
          <button
            type="button"
            class="rich-btn"
            [class.active]="fontSize === 'lg'"
            (mousedown)="$event.preventDefault()"
            (click)="fontSizeChange.emit('lg')"
            title="Letra grande"
          >
            A+
          </button>
        }
      </div>

      <div
        #editable
        class="rich-surface"
        contenteditable="true"
        [class.font-sm]="fontSize === 'sm'"
        [class.font-lg]="fontSize === 'lg'"
        [class.is-single-line]="singleLine"
        [attr.data-placeholder]="placeholder"
        (input)="onInput()"
        (keydown)="onKeyDown($event)"
      ></div>
    </div>
  `,
  styles: [
    `
      .rich-editor-shell {
        display: flex;
        flex-direction: column;
        gap: 0.32rem;
        width: 100%;
      }

      .rich-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.22rem;
      }

      .rich-btn {
        min-width: 24px;
        height: 24px;
        padding: 0 0.3rem;
        border-radius: 4px;
        border: 1px solid var(--border-color);
        background-color: var(--bg-page);
        color: var(--text-primary);
        font-size: 0.76rem;
        line-height: 1;
      }

      .rich-btn:hover,
      .rich-btn.active {
        border-color: var(--accent-primary);
        background-color: var(--accent-primary-soft);
      }

      .rich-sep {
        width: 1px;
        height: 15px;
        background-color: var(--border-color);
        margin: 0 0.08rem;
      }

      .rich-color-swatch {
        width: 16px;
        height: 16px;
        border-radius: 50%;
        border: 1.5px solid var(--border-strong);
        padding: 0;
      }

      .rich-color-swatch:hover {
        transform: scale(1.12);
      }

      .rich-surface {
        min-height: 64px;
        max-height: 200px;
        overflow-y: auto;
        padding: 0.45rem 0.55rem;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-strong);
        background-color: var(--bg-surface);
        color: var(--text-primary);
        font-size: 0.86rem;
        line-height: 1.42;
        outline: none;
        word-break: break-word;
      }

      .rich-surface:focus {
        border-color: var(--accent-primary);
        box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.16);
      }

      .rich-surface.is-single-line {
        min-height: 32px;
        max-height: 76px;
        padding: 0.3rem 0.48rem;
      }

      .rich-surface.font-sm {
        font-size: 0.76rem;
      }

      .rich-surface.font-lg {
        font-size: 0.98rem;
      }

      .rich-surface:empty::before {
        content: attr(data-placeholder);
        color: var(--text-muted);
        pointer-events: none;
      }

      .rich-surface ul {
        margin: 0.2rem 0 0.2rem 1.15rem;
        padding: 0;
      }
    `,
  ],
})
export class RichNoteEditorComponent implements AfterViewInit, OnChanges {
  @Input() value = '';
  @Input() placeholder = 'Escribe aquí…';
  @Input() fontSize: 'sm' | 'md' | 'lg' = 'md';
  @Input() showList = true;
  @Input() showFontSize = true;
  @Input() compact = false;
  @Input() singleLine = false;
  @Input() autoFocus = true;

  @Output() valueChange = new EventEmitter<string>();
  @Output() fontSizeChange = new EventEmitter<'sm' | 'md' | 'lg'>();
  @Output() commit = new EventEmitter<void>();
  @Output() cancel = new EventEmitter<void>();

  @ViewChild('editable') editableRef?: ElementRef<HTMLDivElement>;

  readonly textColors = ['#1F2937', '#2563EB', '#059669', '#DC2626', '#7C3AED', '#B45309'];

  private lastEmittedHtml = '';

  ngAfterViewInit(): void {
    this.syncDomFromInput();
    if (this.autoFocus) {
      setTimeout(() => {
        const el = this.editableRef?.nativeElement;
        if (!el) return;
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }, 0);
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['value'] && !changes['value'].firstChange) {
      const incoming = this.value ?? '';
      if (incoming !== this.lastEmittedHtml) {
        this.syncDomFromInput();
      }
    }
  }

  exec(command: string): void {
    const el = this.editableRef?.nativeElement;
    if (!el) return;
    el.focus();
    this.ensureSelectionInsideEditor(el, command !== 'insertUnorderedList');
    document.execCommand(command, false);
    this.onInput();
  }

  applyTextColor(color: string): void {
    const el = this.editableRef?.nativeElement;
    if (!el) return;
    el.focus();
    this.ensureSelectionInsideEditor(el, true);
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand('foreColor', false, color);
    this.onInput();
  }

  onInput(): void {
    const el = this.editableRef?.nativeElement;
    if (!el) return;
    const clean = sanitizeRichHtml(el.innerHTML);
    this.lastEmittedHtml = clean;
    this.valueChange.emit(clean);
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancel.emit();
      return;
    }
    if (event.key === 'Enter' && (this.singleLine || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      this.onInput();
      this.commit.emit();
    }
  }

  /**
   * If the user clicked a formatting button without highlighting a specific word,
   * automatically apply formatting to all text inside this box (standard Miro/Figma UX).
   */
  private ensureSelectionInsideEditor(el: HTMLDivElement, selectAllWhenCollapsed: boolean): void {
    const sel = window.getSelection();
    if (!sel) return;
    const hasSelectionInside =
      sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer);

    if (!hasSelectionInside || (selectAllWhenCollapsed && sel.isCollapsed && (el.textContent ?? '').trim().length > 0)) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  private syncDomFromInput(): void {
    const el = this.editableRef?.nativeElement;
    if (!el) return;
    const html = renderFormattedNoteHtml(this.value);
    el.innerHTML = html;
    this.lastEmittedHtml = html;
  }
}
