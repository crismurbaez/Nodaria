import { Injectable, signal } from '@angular/core';

export type NodariaToastVariant = 'info' | 'hint' | 'warning' | 'error';

export interface NodariaToastAction {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export interface NodariaToastItem {
  id: string;
  key?: string;
  variant: NodariaToastVariant;
  message: string;
  persistent: boolean;
  durationMs: number;
  action?: NodariaToastAction;
  onDismiss?: () => void;
  paused?: boolean;
}

export interface ShowToastOptions {
  key?: string;
  variant?: NodariaToastVariant;
  message: string;
  persistent?: boolean;
  durationMs?: number;
  action?: NodariaToastAction;
  onDismiss?: () => void;
}

@Injectable({ providedIn: 'root' })
export class NodariaToastService {
  readonly toasts = signal<NodariaToastItem[]>([]);

  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private remainingMs = new Map<string, number>();
  private startedAt = new Map<string, number>();
  private seq = 0;

  show(options: ShowToastOptions): string {
    const variant = options.variant ?? 'info';
    const persistent =
      options.persistent ?? (variant === 'error' || variant === 'warning');
    const durationMs = options.durationMs ?? (variant === 'hint' ? 4500 : 4000);

    const existing = options.key
      ? this.toasts().find((t) => t.key === options.key)
      : undefined;

    if (existing) {
      this.clearTimer(existing.id);
      const updated: NodariaToastItem = {
        ...existing,
        variant,
        message: options.message,
        persistent,
        durationMs,
        action: options.action,
        onDismiss: options.onDismiss,
        paused: false,
      };
      this.toasts.update((list) => list.map((t) => (t.id === existing.id ? updated : t)));
      if (!persistent) {
        this.scheduleDismiss(existing.id, durationMs);
      }
      return existing.id;
    }

    const id = `nodaria-toast-${++this.seq}-${Date.now()}`;
    const item: NodariaToastItem = {
      id,
      key: options.key,
      variant,
      message: options.message,
      persistent,
      durationMs,
      action: options.action,
      onDismiss: options.onDismiss,
      paused: false,
    };

    this.toasts.update((list) => {
      // Keep stack tidy (max 5 visible floating toasts)
      const next = [...list, item];
      if (next.length > 5) {
        const dropIdx = next.findIndex((t) => !t.persistent);
        const removeIdx = dropIdx >= 0 ? dropIdx : 0;
        const removed = next[removeIdx];
        if (removed) {
          this.clearTimer(removed.id);
          next.splice(removeIdx, 1);
        }
      }
      return next;
    });

    if (!persistent) {
      this.scheduleDismiss(id, durationMs);
    }

    return id;
  }

  info(
    message: string,
    opts?: Omit<ShowToastOptions, 'message' | 'variant'>,
  ): string {
    return this.show({
      ...opts,
      message,
      variant: 'info',
      persistent: opts?.persistent ?? false,
    });
  }

  hint(
    message: string,
    opts?: Omit<ShowToastOptions, 'message' | 'variant'>,
  ): string {
    return this.show({
      ...opts,
      message,
      variant: 'hint',
      persistent: opts?.persistent ?? false,
      durationMs: opts?.durationMs ?? 4500,
    });
  }

  warning(
    message: string,
    opts?: Omit<ShowToastOptions, 'message' | 'variant'>,
  ): string {
    return this.show({
      ...opts,
      message,
      variant: 'warning',
      persistent: opts?.persistent ?? true,
    });
  }

  error(
    message: string,
    opts?: Omit<ShowToastOptions, 'message' | 'variant'>,
  ): string {
    return this.show({
      ...opts,
      message,
      variant: 'error',
      persistent: opts?.persistent ?? true,
    });
  }

  dismiss(id: string): void {
    const target = this.toasts().find((t) => t.id === id);
    if (!target) return;
    this.clearTimer(id);
    this.toasts.update((list) => list.filter((t) => t.id !== id));
    target.onDismiss?.();
  }

  dismissByKey(key: string): void {
    const matches = this.toasts().filter((t) => t.key === key);
    if (matches.length === 0) return;
    for (const m of matches) {
      this.clearTimer(m.id);
    }
    this.toasts.update((list) => list.filter((t) => t.key !== key));
  }

  pauseTimer(id: string): void {
    const target = this.toasts().find((t) => t.id === id);
    if (!target || target.persistent || target.paused) return;
    const started = this.startedAt.get(id);
    const prevRem = this.remainingMs.get(id) ?? target.durationMs;
    const elapsed = started ? Date.now() - started : 0;
    const rem = Math.max(600, prevRem - elapsed);
    this.clearTimer(id);
    this.remainingMs.set(id, rem);
    this.toasts.update((list) =>
      list.map((t) => (t.id === id ? { ...t, paused: true } : t)),
    );
  }

  resumeTimer(id: string): void {
    const target = this.toasts().find((t) => t.id === id);
    if (!target || target.persistent || !target.paused) return;
    const rem = this.remainingMs.get(id) ?? target.durationMs;
    this.toasts.update((list) =>
      list.map((t) => (t.id === id ? { ...t, paused: false } : t)),
    );
    this.scheduleDismiss(id, rem);
  }

  private scheduleDismiss(id: string, ms: number): void {
    this.clearTimer(id);
    this.remainingMs.set(id, ms);
    this.startedAt.set(id, Date.now());
    const handle = setTimeout(() => {
      this.dismiss(id);
    }, ms);
    this.timers.set(id, handle);
  }

  private clearTimer(id: string): void {
    const handle = this.timers.get(id);
    if (handle !== undefined) {
      clearTimeout(handle);
      this.timers.delete(id);
    }
    this.startedAt.delete(id);
    this.remainingMs.delete(id);
  }
}
