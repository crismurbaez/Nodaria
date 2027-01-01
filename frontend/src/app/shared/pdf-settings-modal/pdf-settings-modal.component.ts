import { CommonModule } from '@angular/common';
import {
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  Output,
  signal,
  SimpleChanges,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../environments/environment';
import { PdfDocumentContent } from '../../core/models/block.model';
import { NodariaDialogService } from '../../core/services/nodaria-dialog.service';
import {
  PdfSettingsService,
  PdfStoragePolicy,
  PdfWriteMode,
} from '../../core/services/pdf-settings.service';
import { PwaInstallService } from '../../core/services/pwa-install.service';
import { WorkspaceStateService } from '../../core/services/workspace-state.service';
import {
  buildDrivePdfCandidateNames,
  GoogleDriveSyncService,
} from '../../core/storage/google-drive-sync.service';
import { HybridStorageRepository } from '../../core/storage/hybrid-storage.repository';
import { LocalNodariaDbService } from '../../core/storage/local-nodaria-db.service';
import {
  NodariaBackupBundle,
  PdfCloudSyncPolicy,
  StorageMode,
  SyncSelectionMode,
} from '../../core/storage/nodaria-storage.repository';
import { SyncSettingsService } from '../../core/storage/sync-settings.service';

export type SettingsTab = 'pdf' | 'sync';

interface KnownPdfItem {
  syncKey: string;
  fileName: string;
  lessonTitle: string;
  candidateNames: string[];
}

@Component({
  selector: 'app-pdf-settings-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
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
            <h2 id="pdf-settings-title">Ajustes de Nodaria</h2>
            <p class="settings-subtitle">
              Configura cómo se guardan tus anotaciones en PDF y cómo se almacenan y sincronizan tus
              lecciones.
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

        <div class="settings-tabs" role="tablist" aria-label="Secciones de ajustes">
          <button
            type="button"
            class="settings-tab-btn"
            role="tab"
            [class.active]="activeTab() === 'pdf'"
            [attr.aria-selected]="activeTab() === 'pdf'"
            (click)="activeTab.set('pdf')"
          >
            Documentos PDF
          </button>
          <button
            type="button"
            class="settings-tab-btn"
            role="tab"
            [class.active]="activeTab() === 'sync'"
            [attr.aria-selected]="activeTab() === 'sync'"
            (click)="activeTab.set('sync')"
          >
            Almacenamiento y sincronización
          </button>
        </div>

        @if (activeTab() === 'pdf') {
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
            <h3>
              3. Dónde conservar tus anotaciones y resaltados (los nodos siempre se guardan en
              Nodaria)
            </h3>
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
        } @else {
          <!-- Storage & Sync Tab -->
          <div class="browser-banner" [class.supports-direct]="storage.syncState().status === 'idle'">
            <div class="sync-status-row">
              <div class="browser-badge-row">
                <span
                  class="badge"
                  [class.badge-emerald]="storage.syncState().pendingCount === 0"
                  [class.badge-primary]="storage.syncState().pendingCount > 0"
                >
                  {{ syncStatusSummary() }}
                </span>
              </div>
              @if (
                (hasBackendApi && syncSettings.settings().storageMode === 'cloud_sync') ||
                (syncSettings.settings().storageMode === 'google_drive' && driveSync.state().connected)
              ) {
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  [disabled]="storage.syncState().status === 'syncing' || driveSync.state().syncing"
                  (click)="syncNow()"
                >
                  {{
                    storage.syncState().status === 'syncing' || driveSync.state().syncing
                      ? 'Sincronizando…'
                      : 'Sincronizar ahora'
                  }}
                </button>
              }
            </div>
            <p>
              Nodaria guarda primero cada cambio en este equipo para que puedas estudiar sin pausas
              ni cortes incluso si te quedas sin conexión. Puedes usarla solo en este equipo o
              sincronizar tus datos con tu cuenta de Google Drive.
            </p>
            @if (storage.syncState().lastError) {
              <p class="sync-warn-text">{{ storage.syncState().lastError }}</p>
            }
          </div>

          <!-- 1. Storage mode -->
          <section class="setting-group">
            <h3>1. Modo de guardado de tus lecciones</h3>
            <div class="option-cards">
              <label
                class="option-card"
                [class.selected]="syncSettings.settings().storageMode === 'google_drive'"
              >
                <input
                  type="radio"
                  name="storageMode"
                  [checked]="syncSettings.settings().storageMode === 'google_drive'"
                  (change)="setStorageMode('google_drive')"
                />
                <div class="option-content">
                  <div class="option-title">
                    <strong>Guardar en este equipo y sincronizar con Google Drive</strong>
                    <span class="badge badge-emerald">Varios dispositivos</span>
                  </div>
                  <p>
                    Tus lecciones, anotaciones, mapas de conceptos y los PDF que elijas se guardan
                    en una carpeta propia llamada <strong>Nodaria</strong> dentro de tu Google
                    Drive, para abrirlos en tu PC, tablet o celular. Nodaria solo puede acceder a
                    sus propios archivos y nunca al resto de tu Google Drive.
                  </p>
                </div>
              </label>

              @if (hasBackendApi) {
                <label
                  class="option-card"
                  [class.selected]="syncSettings.settings().storageMode === 'cloud_sync'"
                >
                  <input
                    type="radio"
                    name="storageMode"
                    [checked]="syncSettings.settings().storageMode === 'cloud_sync'"
                    (change)="setStorageMode('cloud_sync')"
                  />
                  <div class="option-content">
                    <div class="option-title">
                      <strong>Guardar en este equipo y sincronizar con el servidor local</strong>
                    </div>
                    <p>
                      Tus cambios se guardan al instante en este equipo y se agrupan antes de
                      sincronizarse con el servidor local conectado.
                    </p>
                  </div>
                </label>
              }

              <label
                class="option-card"
                [class.selected]="syncSettings.settings().storageMode === 'local_only'"
              >
                <input
                  type="radio"
                  name="storageMode"
                  [checked]="syncSettings.settings().storageMode === 'local_only'"
                  (change)="setStorageMode('local_only')"
                />
                <div class="option-content">
                  <div class="option-title">
                    <strong>Solo en este equipo (sin conexión remota)</strong>
                  </div>
                  <p>
                    Todas tus lecciones, anotaciones, conceptos y pausas de video se guardan
                    únicamente en este dispositivo sin enviar nada a internet. Puedes llevar una
                    copia a otro equipo usando el respaldo portátil de abajo.
                  </p>
                </div>
              </label>
            </div>
          </section>

          <!-- Google Drive Connection Panel -->
          @if (syncSettings.settings().storageMode === 'google_drive') {
            <section class="setting-group">
              <h3>Conexión con Google Drive</h3>
              <div class="drive-connect-box">
                <div class="drive-account-row">
                  <div>
                    @if (driveSync.state().connected) {
                      <strong>
                        Conectada
                        @if (driveSync.state().email) {
                          ({{ driveSync.state().email }})
                        }
                      </strong>
                    } @else {
                      <strong>Cuenta de Google Drive sin conectar</strong>
                      @if (driveSync.state().email) {
                        <span class="drive-sub-note">
                          · Última sesión: {{ driveSync.state().email }}
                        </span>
                      }
                    }
                    @if (driveSync.state().lastSummary) {
                      <p class="drive-summary-text">{{ driveSync.state().lastSummary }}</p>
                    }
                    @if (driveSync.state().error) {
                      <p class="sync-warn-text">{{ driveSync.state().error }}</p>
                    }
                  </div>

                  <div class="drive-btn-group">
                    @if (!driveSync.state().connected) {
                      <button
                        type="button"
                        class="btn btn-sm btn-emerald"
                        [disabled]="driveSync.state().syncing"
                        (click)="connectDriveAccount()"
                      >
                        Conectar Google Drive
                      </button>
                    } @else {
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        [disabled]="driveSync.state().syncing"
                        (click)="syncDriveAndReload()"
                      >
                        {{ driveSync.state().syncing ? 'Sincronizando…' : 'Sincronizar ahora' }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="disconnectDriveAccount()"
                      >
                        Desconectar
                      </button>
                    }
                  </div>
                </div>

                <div class="drive-client-config">
                  <button
                    type="button"
                    class="link-toggle-btn"
                    (click)="showDriveClientConfig.set(!showDriveClientConfig())"
                  >
                    {{
                      showDriveClientConfig()
                        ? '▾ Ocultar clave de acceso'
                        : '▸ Configurar clave de acceso de Google Drive (avanzado)'
                    }}
                  </button>
                  @if (showDriveClientConfig() || !driveSync.getConfiguredClientId()) {
                    <div class="drive-client-input-row">
                      <input
                        type="text"
                        class="input"
                        placeholder="Pega aquí tu clave de acceso de Google Drive (Client ID)"
                        [ngModel]="syncSettings.settings().googleDriveClientId || ''"
                        (ngModelChange)="setDriveClientId($event)"
                      />
                      <span class="drive-sub-note">
                        Clave opcional de acceso (Client ID) para conectar Google Drive. Se guarda
                        únicamente en este equipo.
                      </span>
                    </div>
                  }
                </div>
              </div>
            </section>
          }

          <!-- 2. Automatic vs Selective sync -->
          @if (syncSettings.settings().storageMode !== 'local_only') {
            <section class="setting-group">
              <h3>2. Qué lecciones deseas sincronizar</h3>
              <div class="option-cards">
                <label
                  class="option-card"
                  [class.selected]="syncSettings.settings().syncSelectionMode === 'auto_all'"
                >
                  <input
                    type="radio"
                    name="syncSelectionMode"
                    [checked]="syncSettings.settings().syncSelectionMode === 'auto_all'"
                    (change)="setSyncSelectionMode('auto_all')"
                  />
                  <div class="option-content">
                    <div class="option-title">
                      <strong>Sincronizar todo automáticamente</strong>
                      <span class="badge badge-emerald">Recomendado</span>
                    </div>
                    <p>
                      Todas tus lecciones actuales y las nuevas que crees se sincronizan de forma
                      automática.
                    </p>
                  </div>
                </label>

                <label
                  class="option-card"
                  [class.selected]="syncSettings.settings().syncSelectionMode === 'selective'"
                >
                  <input
                    type="radio"
                    name="syncSelectionMode"
                    [checked]="syncSettings.settings().syncSelectionMode === 'selective'"
                    (change)="setSyncSelectionMode('selective')"
                  />
                  <div class="option-content">
                    <div class="option-title">
                      <strong>Elegir manualmente qué lecciones sincronizar</strong>
                    </div>
                    <p>
                      Marca solo las lecciones que quieres mantener sincronizadas; el resto se
                      conservará únicamente en este equipo.
                    </p>
                  </div>
                </label>
              </div>

              @if (syncSettings.settings().syncSelectionMode === 'selective') {
                <div class="selective-lessons-box">
                  <div class="selective-header">
                    <span>
                      Lecciones elegidas ({{ selectedSyncCount() }} de
                      {{ workspace.lessons().length }})
                    </span>
                    <div class="selective-actions">
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="selectAllLessons()"
                      >
                        Marcar todas
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        (click)="clearAllLessons()"
                      >
                        Desmarcar todas
                      </button>
                    </div>
                  </div>
                  @if (workspace.lessons().length === 0) {
                    <p class="empty-sync-hint">Todavía no has creado ninguna lección.</p>
                  } @else {
                    <div class="selective-list">
                      @for (item of workspace.lessons(); track item.id) {
                        <div class="selective-row">
                          <label class="selective-check-label">
                            <input
                              type="checkbox"
                              [checked]="isLessonSelectedForSync(item.id)"
                              (change)="toggleLessonSync(item.id)"
                            />
                            <span class="selective-title">{{ item.title }}</span>
                            @if (item.bookTitle) {
                              <span class="selective-sub">{{ item.bookTitle }}</span>
                            }
                          </label>
                          @if (syncSettings.settings().storageMode === 'google_drive') {
                            <button
                              type="button"
                              class="btn btn-xs btn-danger selective-remove-drive-btn"
                              [disabled]="driveSync.state().syncing"
                              title="Eliminar la copia de esta lección en Google Drive y conservarla solo en este equipo"
                              (click)="removeLessonFromDriveOnly(item.id, item.title)"
                            >
                              Quitar de Drive
                            </button>
                          }
                        </div>
                      }
                    </div>
                  }
                </div>
              } @else if (
                syncSettings.settings().storageMode === 'google_drive' &&
                workspace.lessons().length > 0
              ) {
                <div class="drive-local-only-manager">
                  <button
                    type="button"
                    class="link-toggle-btn"
                    (click)="showDriveLocalOnlyList.set(!showDriveLocalOnlyList())"
                  >
                    {{
                      showDriveLocalOnlyList()
                        ? '▾ Ocultar lista para dejar lecciones solo en este equipo'
                        : '▸ ¿Quieres quitar alguna lección de Google Drive y dejarla solo en este equipo?'
                    }}
                  </button>
                  @if (showDriveLocalOnlyList()) {
                    <div class="selective-lessons-box">
                      <p class="empty-sync-hint">
                        Al pulsar <strong>Quitar de Drive</strong>, la lección se borra de Google
                        Drive pero permanece intacta en Nodaria en este equipo (el resto seguirá
                        sincronizándose).
                      </p>
                      <div class="selective-list">
                        @for (item of workspace.lessons(); track item.id) {
                          <div class="selective-row">
                            <div class="selective-check-label">
                              <span class="selective-title">{{ item.title }}</span>
                              @if (item.bookTitle) {
                                <span class="selective-sub">{{ item.bookTitle }}</span>
                              }
                            </div>
                            <button
                              type="button"
                              class="btn btn-xs btn-danger selective-remove-drive-btn"
                              [disabled]="driveSync.state().syncing"
                              title="Eliminar esta lección de Google Drive y conservarla solo en este equipo"
                              (click)="removeLessonFromDriveOnly(item.id, item.title)"
                            >
                              Quitar de Drive
                            </button>
                          </div>
                        }
                      </div>
                    </div>
                  }
                </div>
              }
              @if (driveManageFeedback()) {
                <p class="backup-feedback">{{ driveManageFeedback() }}</p>
              }
            </section>

            <!-- 3. PDF Google Drive Sync Preference -->
            <section class="setting-group">
              <h3>3. Preferencia para documentos PDF al sincronizar con Google Drive</h3>
              <div class="option-cards">
                <label
                  class="option-card"
                  [class.selected]="syncSettings.settings().pdfSyncPolicy === 'auto_all'"
                >
                  <input
                    type="radio"
                    name="pdfSyncPolicy"
                    [checked]="syncSettings.settings().pdfSyncPolicy === 'auto_all'"
                    (change)="setPdfSyncPolicy('auto_all')"
                  />
                  <div class="option-content">
                    <div class="option-title">
                      <strong>Sincronizar todos mis documentos PDF automáticamente</strong>
                    </div>
                    <p>
                      Cuando conectes tu cuenta de Google Drive, tus libros y apuntes PDF se
                      sincronizarán automáticamente para abrirlos desde cualquier dispositivo.
                    </p>
                  </div>
                </label>

                <label
                  class="option-card"
                  [class.selected]="syncSettings.settings().pdfSyncPolicy === 'selective'"
                >
                  <input
                    type="radio"
                    name="pdfSyncPolicy"
                    [checked]="syncSettings.settings().pdfSyncPolicy === 'selective'"
                    (change)="setPdfSyncPolicy('selective')"
                  />
                  <div class="option-content">
                    <div class="option-title">
                      <strong>Elegir manualmente qué documentos PDF sincronizar</strong>
                      <span class="badge badge-emerald">Recomendado</span>
                    </div>
                    <p>
                      Te permite decidir qué documentos llevar a otros dispositivos y cuáles dejar
                      solo en este equipo para ahorrar espacio.
                    </p>
                  </div>
                </label>

                <label
                  class="option-card"
                  [class.selected]="syncSettings.settings().pdfSyncPolicy === 'never'"
                >
                  <input
                    type="radio"
                    name="pdfSyncPolicy"
                    [checked]="syncSettings.settings().pdfSyncPolicy === 'never'"
                    (change)="setPdfSyncPolicy('never')"
                  />
                  <div class="option-content">
                    <div class="option-title">
                      <strong>Mantener los archivos PDF siempre solo en este equipo</strong>
                    </div>
                    <p>
                      Solo se sincronizan tus lecciones, anotaciones y mapas conceptuales; los
                      archivos PDF permanecen únicamente en tu dispositivo.
                    </p>
                  </div>
                </label>
              </div>

              @if (syncSettings.settings().pdfSyncPolicy === 'selective') {
                <div class="selective-lessons-box">
                  <div class="selective-header">
                    <span>
                      Documentos PDF elegidos ({{ selectedPdfSyncCount() }} de
                      {{ knownPdfs().length }})
                    </span>
                    @if (
                      syncSettings.settings().storageMode === 'google_drive' &&
                      driveSync.state().connected &&
                      knownPdfs().length > 0
                    ) {
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        [disabled]="driveSync.state().syncing"
                        (click)="syncDriveAndReload()"
                      >
                        {{ driveSync.state().syncing ? 'Sincronizando…' : 'Sincronizar PDFs ahora' }}
                      </button>
                    }
                  </div>
                  @if (knownPdfs().length === 0) {
                    <p class="empty-sync-hint">
                      Todavía no has agregado documentos PDF en tus lecciones.
                    </p>
                  } @else {
                    <div class="selective-list">
                      @for (pdf of knownPdfs(); track pdf.syncKey) {
                        <div class="selective-row">
                          <label class="selective-check-label">
                            <input
                              type="checkbox"
                              [checked]="isPdfSelectedForSync(pdf.syncKey)"
                              (change)="togglePdfSync(pdf.syncKey)"
                            />
                            <span class="selective-title">{{ pdf.fileName }}</span>
                            <span class="selective-sub">{{ pdf.lessonTitle }}</span>
                          </label>
                          @if (syncSettings.settings().storageMode === 'google_drive') {
                            <button
                              type="button"
                              class="btn btn-xs btn-danger selective-remove-drive-btn"
                              [disabled]="driveSync.state().syncing"
                              title="Quitar la copia de este PDF en Google Drive y conservarlo en este equipo"
                              (click)="removePdfFromDriveOnly(pdf)"
                            >
                              Quitar de Drive
                            </button>
                          }
                        </div>
                      }
                    </div>
                  }
                </div>
              }
            </section>
          }

          <!-- 4. Portable Backup & Offline App Install -->
          <section class="setting-group">
            <h3>4. Respaldo portátil e instalación sin conexión</h3>
            <div class="backup-row">
              <button
                type="button"
                class="btn btn-sm btn-emerald"
                [disabled]="backupBusy()"
                (click)="exportBackupFile()"
              >
                {{ backupBusy() ? 'Preparando respaldo…' : 'Exportar respaldo completo' }}
              </button>
              <label class="btn btn-sm backup-import-label">
                Importar respaldo
                <input
                  type="file"
                  accept=".json,.nodaria.json,application/json"
                  (change)="importBackupFile($event)"
                  hidden
                />
              </label>
              @if (pwaInstall.canInstall() && !pwaInstall.isStandalone()) {
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  (click)="pwaInstall.promptInstall()"
                >
                  ⬇ Instalar Nodaria en este dispositivo
                </button>
              } @else if (pwaInstall.isStandalone()) {
                <span class="badge badge-emerald">✓ Instalada en este dispositivo</span>
              }
            </div>
            <p class="backup-help">
              Descarga un archivo con todas tus lecciones, anotaciones y mapas de conceptos para
              guardar una copia de seguridad o llevarlos a otro dispositivo sin depender de internet.
              @if (!pwaInstall.isStandalone() && !pwaInstall.canInstall()) {
                También puedes instalar Nodaria como aplicación desde el menú o el ícono de
                instalación de tu navegador para abrirla en tu escritorio o celular incluso sin
                conexión.
              }
            </p>
            @if (backupFeedback()) {
              <p class="backup-feedback">{{ backupFeedback() }}</p>
            }
          </section>
        }

        <footer class="settings-footer">
          <span class="saved-note">Tus preferencias se guardan automáticamente.</span>
          <button type="button" class="btn btn-primary" (click)="close.emit()">Listo</button>
        </footer>
      </div>
    </div>
  `,
  styleUrl: './pdf-settings-modal.component.css',
})
export class PdfSettingsModalComponent implements OnChanges {
  readonly pdfSettings = inject(PdfSettingsService);
  readonly syncSettings = inject(SyncSettingsService);
  readonly storage = inject(HybridStorageRepository);
  readonly driveSync = inject(GoogleDriveSyncService);
  readonly pwaInstall = inject(PwaInstallService);
  readonly workspace = inject(WorkspaceStateService);
  private readonly localDb = inject(LocalNodariaDbService);
  private readonly dialog = inject(NodariaDialogService);

  @Input() initialTab: SettingsTab = 'pdf';
  @Output() close = new EventEmitter<void>();

  readonly hasBackendApi = Boolean(environment.apiUrl.trim());
  readonly activeTab = signal<SettingsTab>('pdf');
  readonly backupBusy = signal(false);
  readonly backupFeedback = signal<string | null>(null);
  readonly driveManageFeedback = signal<string | null>(null);
  readonly showDriveClientConfig = signal(false);
  readonly showDriveLocalOnlyList = signal(false);
  readonly knownPdfs = signal<KnownPdfItem[]>([]);

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['initialTab']) {
      this.activeTab.set(this.initialTab);
    }
    void this.loadKnownPdfs();
  }

  private async loadKnownPdfs(): Promise<void> {
    const lessons = await this.localDb.getAllLessons();
    const seen = new Set<string>();
    const out: KnownPdfItem[] = [];
    for (const lesson of lessons) {
      for (const block of lesson.blocks) {
        if (block.type !== 'pdf_document') continue;
        const c = block.contentJson as PdfDocumentContent;
        const syncKey = c.pdfFingerprint || c.fileKey;
        if (!syncKey || seen.has(syncKey)) continue;
        seen.add(syncKey);
        out.push({
          syncKey,
          fileName: c.title || c.fileName || 'Documento PDF',
          lessonTitle: lesson.title,
          candidateNames: buildDrivePdfCandidateNames(c),
        });
      }
    }
    this.knownPdfs.set(out);
  }

  setDriveClientId(value: string): void {
    this.syncSettings.updateSettings({ googleDriveClientId: value.trim() });
  }

  async connectDriveAccount(): Promise<void> {
    const ok = await this.driveSync.connect(true);
    if (ok) {
      await this.syncDriveAndReload();
    }
  }

  async syncDriveAndReload(): Promise<void> {
    const res = await this.driveSync.syncNow();
    await this.storage.refreshPendingCount();
    if (res.ok && (res.downloadedLessons > 0 || res.downloadedPdfs > 0)) {
      this.workspace.loadLessons();
    }
    await this.loadKnownPdfs();
  }

  disconnectDriveAccount(): void {
    this.driveSync.disconnect();
    void this.storage.refreshPendingCount();
  }

  async removeLessonFromDriveOnly(lessonId: string, lessonTitle: string): Promise<void> {
    const lesson = await this.localDb.getLessonByIdOrSlug(lessonId);
    const pdfCount = lesson
      ? lesson.blocks.filter((b) => b.type === 'pdf_document').length
      : 0;
    const wasAutoAll = this.syncSettings.settings().syncSelectionMode === 'auto_all';

    let alsoRemovePdfs = true;
    if (pdfCount > 0) {
      const res = await this.dialog.checklist({
        title: 'Quitar lección de Google Drive (dejar solo local)',
        message: `La lección «${lessonTitle}» se borrará de Google Drive, pero permanecerá intacta en este equipo y dejará de sincronizarse.`,
        items: [
          {
            id: 'remove_pdfs',
            label: 'Quitar también de Google Drive los PDF exclusivos de esta lección',
            subtitle:
              'Nunca borra archivos de tu equipo ni PDFs usados por otras lecciones sincronizadas',
            checked: true,
          },
        ],
        onlyPrimaryLabel: 'Solo quitar el archivo de la lección',
        confirmLabel: 'Quitar de Google Drive',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!res.confirmed) return;
      alsoRemovePdfs = res.selectedIds.includes('remove_pdfs');
    } else {
      const ok = await this.dialog.confirm({
        title: 'Quitar lección de Google Drive (dejar solo local)',
        message: `¿Seguro que quieres eliminar «${lessonTitle}» de Google Drive y conservarla solo en este equipo?`,
        details: [
          'La lección, sus anotaciones y su mapa de conceptos seguirán intactos en Nodaria en este equipo.',
          ...(wasAutoAll
            ? [
                'Se activará la selección manual dejando el resto de tus lecciones sincronizadas y esta desmarcada.',
              ]
            : ['Se desmarcará automáticamente para que no vuelva a subirse a Google Drive.']),
        ],
        confirmLabel: 'Quitar de Google Drive',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!ok) return;
    }

    this.driveManageFeedback.set(null);
    const result = await this.driveSync.removeLessonFromDriveOnly(lessonId, alsoRemovePdfs);
    await this.storage.refreshPendingCount();

    if (!result.ok) {
      this.driveManageFeedback.set(
        result.error || 'No se pudo quitar la lección de Google Drive.',
      );
      return;
    }

    const detail =
      result.deletedJson || result.deletedPdfs > 0
        ? `Se quitó «${lessonTitle}» de Google Drive${result.deletedPdfs > 0 ? ` junto con ${result.deletedPdfs} PDF(s)` : ''} y ahora permanece solo en este equipo.`
        : `«${lessonTitle}» quedó solo en este equipo (no tenía copia en Google Drive).`;
    this.driveManageFeedback.set(detail);
  }

  async removePdfFromDriveOnly(pdf: KnownPdfItem): Promise<void> {
    const ok = await this.dialog.confirm({
      title: 'Quitar PDF de Google Drive (dejar solo local)',
      message: `¿Seguro que quieres borrar la copia de «${pdf.fileName}» en Google Drive?`,
      details: [
        'Tu archivo PDF en este equipo, tus anotaciones y tus conceptos no se borrarán.',
        'Este PDF dejará de sincronizarse automáticamente con Google Drive.',
      ],
      confirmLabel: 'Quitar de Google Drive',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!ok) return;

    this.driveManageFeedback.set(null);
    const allKeys = this.knownPdfs().map((p) => p.syncKey);
    const res = await this.driveSync.removePdfFromDriveOnly(
      pdf.syncKey,
      pdf.candidateNames,
      allKeys,
    );
    await this.storage.refreshPendingCount();
    this.driveManageFeedback.set(
      res.ok
        ? res.deleted
          ? `Se quitó «${pdf.fileName}» de Google Drive y se conserva en este equipo.`
          : `«${pdf.fileName}» quedó solo en este equipo (no tenía copia en Google Drive).`
        : res.error || 'No se pudo quitar el PDF de Google Drive.',
    );
  }

  isPdfSelectedForSync(syncKey: string): boolean {
    return this.syncSettings.settings().selectedPdfKeys.includes(syncKey);
  }

  selectedPdfSyncCount(): number {
    const sel = new Set(this.syncSettings.settings().selectedPdfKeys);
    return this.knownPdfs().filter((p) => sel.has(p.syncKey)).length;
  }

  togglePdfSync(syncKey: string): void {
    this.syncSettings.togglePdfSync(syncKey);
    this.triggerDriveAutoSyncIfConnected();
  }

  setWriteMode(mode: PdfWriteMode): void {
    this.pdfSettings.updateSettings({ writeMode: mode });
  }

  setAutoImport(enabled: boolean): void {
    this.pdfSettings.updateSettings({ autoImportExternal: enabled });
  }

  setStoragePolicy(policy: PdfStoragePolicy): void {
    this.pdfSettings.updateSettings({ storagePolicy: policy });
  }

  setStorageMode(mode: StorageMode): void {
    this.syncSettings.setStorageMode(mode);
    void this.storage.refreshPendingCount();
    this.workspace.loadLessons();
  }

  setSyncSelectionMode(mode: SyncSelectionMode): void {
    if (mode === 'selective' && this.syncSettings.settings().selectedLessonIds.length === 0) {
      // Pre-select current lessons when switching to selective so the user starts cleanly
      this.syncSettings.selectAllLessonsForSync(this.workspace.lessons().map((l) => l.id));
    }
    this.syncSettings.setSyncSelectionMode(mode);
    this.triggerDriveAutoSyncIfConnected();
  }

  setPdfSyncPolicy(policy: PdfCloudSyncPolicy): void {
    this.syncSettings.setPdfSyncPolicy(policy);
    this.triggerDriveAutoSyncIfConnected();
  }

  isLessonSelectedForSync(lessonId: string): boolean {
    return this.syncSettings.settings().selectedLessonIds.includes(lessonId);
  }

  selectedSyncCount(): number {
    const selected = new Set(this.syncSettings.settings().selectedLessonIds);
    return this.workspace.lessons().filter((l) => selected.has(l.id)).length;
  }

  toggleLessonSync(lessonId: string): void {
    this.syncSettings.toggleLessonSync(lessonId);
    this.triggerDriveAutoSyncIfConnected();
  }

  selectAllLessons(): void {
    this.syncSettings.selectAllLessonsForSync(this.workspace.lessons().map((l) => l.id));
    this.triggerDriveAutoSyncIfConnected();
  }

  clearAllLessons(): void {
    this.syncSettings.clearAllLessonsForSync();
  }

  private triggerDriveAutoSyncIfConnected(): void {
    if (
      this.syncSettings.settings().storageMode === 'google_drive' &&
      this.driveSync.hasValidToken()
    ) {
      this.storage.scheduleFlush();
    }
  }

  syncNow(): void {
    if (this.syncSettings.settings().storageMode === 'google_drive') {
      void this.syncDriveAndReload();
      return;
    }
    void this.storage.flushPendingChanges();
  }

  syncStatusSummary(): string {
    const mode = this.syncSettings.settings().storageMode;
    if (mode === 'local_only') return 'Solo en este equipo';
    if (mode === 'google_drive') {
      const ds = this.driveSync.state();
      if (ds.syncing) return 'Sincronizando con Google Drive…';
      if (ds.connected) return 'Conectado a Google Drive';
      return 'Google Drive sin conectar';
    }
    const st = this.storage.syncState();
    if (st.status === 'syncing') return 'Sincronizando…';
    if (st.status === 'offline') return 'Sin conexión (guardado en este equipo)';
    if (st.pendingCount > 0) return `${st.pendingCount} cambio(s) por sincronizar`;
    if (st.status === 'error') return 'Pendiente de reintento';
    return 'Todo sincronizado';
  }

  async exportBackupFile(): Promise<void> {
    this.backupBusy.set(true);
    this.backupFeedback.set(null);
    try {
      const bundle = await this.storage.exportBackup();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `nodaria-respaldo-${dateStr}.nodaria.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.backupFeedback.set(
        `Respaldo descargado con ${bundle.lessons.length} lección(es).`,
      );
    } catch {
      this.backupFeedback.set('No se pudo generar el archivo de respaldo.');
    } finally {
      this.backupBusy.set(false);
    }
  }

  async importBackupFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    this.backupBusy.set(true);
    this.backupFeedback.set(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as NodariaBackupBundle;
      const importedCount = await this.storage.importBackup(parsed);
      this.workspace.loadLessons();
      this.backupFeedback.set(
        `Se importaron ${importedCount} lección(es) correctamente en este equipo.`,
      );
    } catch {
      this.backupFeedback.set(
        'El archivo elegido no es un respaldo válido de Nodaria.',
      );
    } finally {
      this.backupBusy.set(false);
    }
  }
}
