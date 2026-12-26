import { CommonModule } from '@angular/common';
import { Component, EventEmitter, inject, Output } from '@angular/core';
import {
  PdfSettingsService,
  PdfStoragePolicy,
  PdfWriteMode,
} from '../../core/services/pdf-settings.service';

@Component({
  selector: 'app-pdf-settings-modal',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="settings-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-settings-title"
      (click)="close.emit()"
    >
      <div class="settings-card card" (click)="$event.stopPropagation()">
        <header class="settings-header">
          <div>
            <h2 id="pdf-settings-title">Ajustes de documentos PDF</h2>
            <p class="settings-subtitle">
              Elige cómo Nodaria lee y guarda tus anotaciones, resaltados y subrayados en archivos
              PDF.
            </p>
          </div>
          <button
            type="button"
            class="close-btn"
            (click)="close.emit()"
            aria-label="Cerrar ajustes"
          >
            ×
          </button>
        </header>

        <!-- Plain-language browser capability summary (no browser brand names) -->
        <div
          class="browser-banner"
          [class.supports-direct]="pdfSettings.supportsDirectFileAccess"
        >
          <div class="browser-badge-row">
            <span
              class="badge"
              [class.badge-emerald]="pdfSettings.supportsDirectFileAccess"
              [class.badge-primary]="!pdfSettings.supportsDirectFileAccess"
            >
              {{
                pdfSettings.supportsDirectFileAccess
                  ? 'Guardado directo disponible en este navegador'
                  : 'Modo copia descargable en este navegador'
              }}
            </span>
          </div>
          <p>{{ pdfSettings.browserSummary() }}</p>
        </div>

        <!-- Setting 1: Write mode -->
        <section class="setting-group">
          <h3>1. Cómo guardar tus anotaciones y resaltados en el archivo PDF</h3>
          <div class="option-cards">
            <label
              class="option-card"
              [class.selected]="pdfSettings.effectiveWriteMode() === 'direct_manual'"
              [class.disabled]="!pdfSettings.supportsDirectFileAccess"
            >
              <input
                type="radio"
                name="writeMode"
                [checked]="pdfSettings.effectiveWriteMode() === 'direct_manual'"
                [disabled]="!pdfSettings.supportsDirectFileAccess"
                (change)="setWriteMode('direct_manual')"
              />
              <div class="option-content">
                <div class="option-title">
                  <strong>Guardar sobre el mismo archivo PDF (al pulsar "Guardar en PDF")</strong>
                  @if (pdfSettings.supportsDirectFileAccess) {
                    <span class="badge badge-emerald">Recomendado</span>
                  } @else {
                    <span class="badge">No disponible en este navegador</span>
                  }
                </div>
                <p>
                  Tus anotaciones y resaltados se aplican al instante mientras estudias. Cuando
                  pulses <strong>Guardar en PDF</strong> (o <code>Ctrl+S</code>), los cambios se
                  escriben directamente en tu archivo original sin crear copias repetidas. Así
                  podrás abrir el mismo documento en otros lectores de PDF y ver todo igual.
                </p>
              </div>
            </label>

            <label
              class="option-card"
              [class.selected]="pdfSettings.effectiveWriteMode() === 'copy_download'"
            >
              <input
                type="radio"
                name="writeMode"
                [checked]="pdfSettings.effectiveWriteMode() === 'copy_download'"
                (change)="setWriteMode('copy_download')"
              />
              <div class="option-content">
                <div class="option-title">
                  <strong>No modificar el archivo original; descargar una copia al exportar</strong>
                  @if (!pdfSettings.supportsDirectFileAccess) {
                    <span class="badge badge-emerald">Activo en este navegador</span>
                  }
                </div>
                <p>
                  Tu documento original queda intacto. Cuando quieras ver tus anotaciones,
                  resaltados y subrayados en otros lectores de PDF, pulsa
                  <strong>Exportar copia PDF</strong> y se descargará una versión actualizada.
                </p>
              </div>
            </label>
          </div>
        </section>

        <!-- Setting 2: External annotations reading -->
        <section class="setting-group">
          <h3>2. Anotaciones y resaltados hechos en otros lectores de PDF</h3>
          <div class="option-cards">
            <label
              class="option-card"
              [class.selected]="pdfSettings.settings().autoImportExternal"
            >
              <input
                type="radio"
                name="autoImportExternal"
                [checked]="pdfSettings.settings().autoImportExternal"
                (change)="setAutoImport(true)"
              />
              <div class="option-content">
                <div class="option-title">
                  <strong>Detectar e integrar automáticamente al abrir cada página</strong>
                  <span class="badge badge-emerald">Recomendado</span>
                </div>
                <p>
                  Si ya hiciste resaltados, subrayados o notas en otro lector de PDF, Nodaria los
                  reconoce automáticamente al pasar por la página y los integra sin duplicarlos
                  para que puedas editarlos o crear nodos conceptuales al instante.
                </p>
              </div>
            </label>

            <label
              class="option-card"
              [class.selected]="!pdfSettings.settings().autoImportExternal"
            >
              <input
                type="radio"
                name="autoImportExternal"
                [checked]="!pdfSettings.settings().autoImportExternal"
                (change)="setAutoImport(false)"
              />
              <div class="option-content">
                <div class="option-title">
                  <strong>Solo mostrarlos y preguntarme antes de integrarlos</strong>
                </div>
                <p>
                  Verás los resaltados y notas traídos de otros lectores con un borde punteado y
                  podrás elegir cuáles integrar a Nodaria.
                </p>
              </div>
            </label>
          </div>
        </section>

        <!-- Setting 3: Where highlights & notes live -->
        <section class="setting-group">
          <h3>3. Dónde conservar tus anotaciones y resaltados (los nodos siempre se guardan en Nodaria)</h3>
          <div class="option-cards">
            <label
              class="option-card"
              [class.selected]="pdfSettings.settings().storagePolicy === 'hybrid_db'"
            >
              <input
                type="radio"
                name="storagePolicy"
                [checked]="pdfSettings.settings().storagePolicy === 'hybrid_db'"
                (change)="setStoragePolicy('hybrid_db')"
              />
              <div class="option-content">
                <div class="option-title">
                  <strong>Guardar en Nodaria y también poder sincronizar con el PDF</strong>
                  <span class="badge badge-emerald">Recomendado</span>
                </div>
                <p>
                  Cada resaltado, subrayado o nota se guarda al instante (ideal para libros
                  extensos) y podrás consultar tus apuntes aunque no tengas el archivo PDF abierto
                  en ese momento. Además, podrás guardarlos en tu PDF cuando lo desees.
                </p>
              </div>
            </label>

            <label
              class="option-card"
              [class.selected]="pdfSettings.settings().storagePolicy === 'pdf_priority'"
            >
              <input
                type="radio"
                name="storagePolicy"
                [checked]="pdfSettings.settings().storagePolicy === 'pdf_priority'"
                (change)="setStoragePolicy('pdf_priority')"
              />
              <div class="option-content">
                <div class="option-title">
                  <strong>Guardar anotaciones solo dentro del archivo PDF</strong>
                </div>
                <p>
                  Tus anotaciones y resaltados nuevos se conservan únicamente en el archivo PDF
                  (recuerda pulsar <strong>Guardar en PDF</strong> o
                  <strong>Exportar copia PDF</strong> antes de cerrar). En Nodaria solo quedarán
                  guardados tus nodos conceptuales y la última página leída.
                </p>
              </div>
            </label>
          </div>
        </section>

        <footer class="settings-footer">
          <span class="saved-note">Tus preferencias se guardan automáticamente.</span>
          <button type="button" class="btn btn-primary" (click)="close.emit()">Listo</button>
        </footer>
      </div>
    </div>
  `,
  styleUrl: './pdf-settings-modal.component.css',
})
export class PdfSettingsModalComponent {
  readonly pdfSettings = inject(PdfSettingsService);
  @Output() close = new EventEmitter<void>();

  setWriteMode(mode: PdfWriteMode): void {
    this.pdfSettings.updateSettings({ writeMode: mode });
  }

  setAutoImport(enabled: boolean): void {
    this.pdfSettings.updateSettings({ autoImportExternal: enabled });
  }

  setStoragePolicy(policy: PdfStoragePolicy): void {
    this.pdfSettings.updateSettings({ storagePolicy: policy });
  }
}
