import { Injectable, signal } from '@angular/core';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface PromptDialogOptions {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ChecklistItem {
  id: string;
  label: string;
  subtitle?: string;
  checked: boolean;
}

export interface ChecklistDialogOptions {
  title: string;
  message: string;
  items: ChecklistItem[];
  confirmLabel?: string;
  onlyPrimaryLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface ChecklistDialogResult {
  confirmed: boolean;
  selectedIds: string[];
}

export type ActiveDialogState =
  | {
      kind: 'confirm';
      options: ConfirmDialogOptions;
      resolve: (value: boolean) => void;
    }
  | {
      kind: 'prompt';
      options: PromptDialogOptions;
      resolve: (value: string | null) => void;
    }
  | {
      kind: 'checklist';
      options: ChecklistDialogOptions;
      resolve: (value: ChecklistDialogResult) => void;
    };

@Injectable({ providedIn: 'root' })
export class NodariaDialogService {
  readonly activeDialog = signal<ActiveDialogState | null>(null);

  confirm(options: ConfirmDialogOptions): Promise<boolean> {
    this.dismissActive();
    return new Promise<boolean>((resolve) => {
      this.activeDialog.set({ kind: 'confirm', options, resolve });
    });
  }

  prompt(options: PromptDialogOptions): Promise<string | null> {
    this.dismissActive();
    return new Promise<string | null>((resolve) => {
      this.activeDialog.set({ kind: 'prompt', options, resolve });
    });
  }

  checklist(options: ChecklistDialogOptions): Promise<ChecklistDialogResult> {
    this.dismissActive();
    return new Promise<ChecklistDialogResult>((resolve) => {
      this.activeDialog.set({ kind: 'checklist', options, resolve });
    });
  }

  resolveConfirm(result: boolean): void {
    const current = this.activeDialog();
    if (current?.kind === 'confirm') {
      this.activeDialog.set(null);
      current.resolve(result);
    }
  }

  resolvePrompt(value: string | null): void {
    const current = this.activeDialog();
    if (current?.kind === 'prompt') {
      this.activeDialog.set(null);
      current.resolve(value);
    }
  }

  resolveChecklist(result: ChecklistDialogResult): void {
    const current = this.activeDialog();
    if (current?.kind === 'checklist') {
      this.activeDialog.set(null);
      current.resolve(result);
    }
  }

  dismissActive(): void {
    const current = this.activeDialog();
    if (!current) {
      return;
    }
    this.activeDialog.set(null);
    if (current.kind === 'confirm') {
      current.resolve(false);
    } else if (current.kind === 'prompt') {
      current.resolve(null);
    } else {
      current.resolve({ confirmed: false, selectedIds: [] });
    }
  }
}
