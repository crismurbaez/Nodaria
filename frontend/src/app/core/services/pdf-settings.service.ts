import { computed, Injectable, signal } from '@angular/core';

export type PdfWriteMode = 'direct_manual' | 'copy_download';
export type PdfStoragePolicy = 'hybrid_db' | 'pdf_priority';

export interface PdfUserSettings {
  writeMode: PdfWriteMode;
  autoImportExternal: boolean;
  storagePolicy: PdfStoragePolicy;
}

const PDF_SETTINGS_KEY = 'nodaria_pdf_settings';

@Injectable({ providedIn: 'root' })
export class PdfSettingsService {
  readonly supportsDirectFileAccess = this.detectFileSystemAccessSupport();

  readonly settings = signal<PdfUserSettings>(this.loadInitialSettings());

  readonly effectiveWriteMode = computed<PdfWriteMode>(() => {
    const chosen = this.settings().writeMode;
    if (chosen === 'direct_manual' && !this.supportsDirectFileAccess) {
      return 'copy_download';
    }
    return chosen;
  });

  readonly browserSummary = computed(() => {
    if (this.supportsDirectFileAccess) {
      return 'Tu navegador actual permite abrir el documento directamente desde tu equipo (sin ocupar espacio duplicado) y guardar tus anotaciones y resaltados sobre el mismo archivo cuando pulses "Guardar en PDF".';
    }
    return 'Por seguridad, tu navegador actual no permite modificar directamente archivos guardados en tu equipo. Nodaria mantendrá el documento disponible en el navegador y podrás descargar una copia actualizada con todas tus anotaciones y resaltados cuando quieras.';
  });

  updateSettings(partial: Partial<PdfUserSettings>): void {
    const current = this.settings();
    const next: PdfUserSettings = {
      ...current,
      ...partial,
    };

    if (next.writeMode === 'direct_manual' && !this.supportsDirectFileAccess) {
      next.writeMode = 'copy_download';
    }

    this.settings.set(next);
    this.persistSettings(next);
  }

  private loadInitialSettings(): PdfUserSettings {
    const defaults: PdfUserSettings = {
      writeMode: this.supportsDirectFileAccess ? 'direct_manual' : 'copy_download',
      autoImportExternal: true,
      storagePolicy: 'hybrid_db',
    };

    try {
      const raw = localStorage.getItem(PDF_SETTINGS_KEY);
      if (!raw) {
        return defaults;
      }
      const parsed = JSON.parse(raw) as Partial<PdfUserSettings>;
      const writeMode: PdfWriteMode =
        parsed.writeMode === 'direct_manual' && this.supportsDirectFileAccess
          ? 'direct_manual'
          : parsed.writeMode === 'copy_download'
            ? 'copy_download'
            : defaults.writeMode;

      const storagePolicy: PdfStoragePolicy =
        parsed.storagePolicy === 'pdf_priority' ? 'pdf_priority' : 'hybrid_db';

      return {
        writeMode,
        autoImportExternal:
          typeof parsed.autoImportExternal === 'boolean'
            ? parsed.autoImportExternal
            : true,
        storagePolicy,
      };
    } catch {
      return defaults;
    }
  }

  private persistSettings(value: PdfUserSettings): void {
    try {
      localStorage.setItem(PDF_SETTINGS_KEY, JSON.stringify(value));
    } catch {
      // Ignore storage restrictions
    }
  }

  private detectFileSystemAccessSupport(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker ===
        'function'
    );
  }
}
