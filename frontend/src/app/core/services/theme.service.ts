import { Injectable, NgZone, signal } from '@angular/core';
import { ThemeMode } from '../models/user-preference.model';

const THEME_STORAGE_KEY = 'nodaria_theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<ThemeMode>('light');

  constructor(private readonly ngZone: NgZone) {
    const saved = this.readSavedTheme();
    this.applyTheme(saved, false);

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event: StorageEvent) => {
        if (event.key === THEME_STORAGE_KEY && (event.newValue === 'light' || event.newValue === 'dark')) {
          this.ngZone.run(() => this.applyTheme(event.newValue as ThemeMode, false));
        }
      });
    }
  }

  toggleTheme(): void {
    const next: ThemeMode = this.theme() === 'light' ? 'dark' : 'light';
    this.applyTheme(next, true);
  }

  setTheme(mode: ThemeMode): void {
    this.applyTheme(mode, true);
  }

  private readSavedTheme(): ThemeMode {
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === 'dark' || stored === 'light') {
        return stored;
      }
    } catch {
      // Ignore storage restrictions
    }
    return 'light';
  }

  private applyTheme(mode: ThemeMode, persist: boolean): void {
    this.theme.set(mode);
    document.documentElement.setAttribute('data-theme', mode);
    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, mode);
      } catch {
        // Ignore storage restrictions
      }
    }
  }
}
