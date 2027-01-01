import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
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

export type SettingsTab = 'pdf' | 'sync' | 'scope' | 'backup';

interface KnownPdfItem {
  syncKey: string;
  fileName: string;
  lessonIds: string[];
  lessonTitlesById: Record<string, string>;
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
        <!-- Fixed Header -->
        <header class="settings-header">
          <div>
            <h2 id="pdf-settings-title">Ajustes de Nodaria</h2>
            <p class="settings-subtitle">
              Pulsa <strong>?</strong> en cualquier opción si deseas ver su explicación detallada.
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

        <!-- Fixed Tabs -->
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
            Google Drive
          </button>
          @if (syncSettings.settings().storageMode !== 'local_only') {
            <button
              type="button"
              class="settings-tab-btn"
              role="tab"
              [class.active]="activeTab() === 'scope'"
              [attr.aria-selected]="activeTab() === 'scope'"
              (click)="activeTab.set('scope')"
            >
              Qué sincronizar
            </button>
          }
          <button
            type="button"
            class="settings-tab-btn"
            role="tab"
            [class.active]="activeTab() === 'backup'"
            [attr.aria-selected]="activeTab() === 'backup'"
            (click)="activeTab.set('backup')"
          >
            Respaldo y app
          </button>
        </div>

        <!-- Scrollable Body (fits desktop screen cleanly without scroll) -->
        <div class="settings-body">
          <!-- ========================================================= -->
          <!-- TAB 1: DOCUMENTOS PDF                                     -->
          <!-- ========================================================= -->
          @if (activeTab() === 'pdf') {
            <div
              class="compact-status-strip"
              [class.is-emerald]="pdfSettings.supportsDirectFileAccess"
            >
              <div class="strip-left">
                <span
                  class="badge"
                  [class.badge-emerald]="pdfSettings.supportsDirectFileAccess"
                  [class.badge-primary]="!pdfSettings.supportsDirectFileAccess"
                >
                  {{
                    pdfSettings.supportsDirectFileAccess
                      ? 'Guardado directo disponible'
                      : 'Modo copia descargable'
                  }}
                </span>
                <span class="strip-hint">
                  {{
                    pdfSettings.supportsDirectFileAccess
                      ? 'Puedes guardar cambios sobre tu PDF original.'
                      : 'Las marcas se exportan en una copia descargable.'
                  }}
                </span>
              </div>
              <button
                type="button"
                class="help-dot-btn"
                [class.is-open]="isHelpOpen('pdf-browser')"
                [attr.aria-expanded]="isHelpOpen('pdf-browser')"
                title="Ver explicación"
                (click)="toggleHelp('pdf-browser', $event)"
              >
                ?
              </button>
            </div>
            @if (isHelpOpen('pdf-browser')) {
              <p class="help-callout">{{ pdfSettings.browserSummary() }}</p>
            }

            <section class="setting-group">
              <div class="group-title-row">
                <h3>1. Guardado en el archivo PDF</h3>
                <button
                  type="button"
                  class="help-dot-btn"
                  [class.is-open]="isHelpOpen('pdf-write')"
                  [attr.aria-expanded]="isHelpOpen('pdf-write')"
                  title="Ver explicación"
                  (click)="toggleHelp('pdf-write', $event)"
                >
                  ?
                </button>
              </div>
              @if (isHelpOpen('pdf-write')) {
                <p class="help-callout">
                  <strong>Sobre el mismo archivo:</strong> al pulsar «Guardar en PDF» (o
                  <code>Ctrl+S</code>), los cambios se escriben directo en tu PDF original sin
                  duplicar archivos. <strong>Descargar copia:</strong> deja tu archivo original
                  intacto y descarga una versión actualizada cuando pulses «Exportar copia PDF».
                </p>
              }
              <div class="option-grid-2">
                <label
                  class="option-card compact"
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
                      <strong>Guardar sobre el mismo archivo</strong>
                      @if (pdfSettings.supportsDirectFileAccess) {
                        <span class="badge badge-emerald">Recomendado</span>
                      } @else {
                        <span class="badge">No disponible</span>
                      }
                    </div>
                  </div>
                </label>

                <label
                  class="option-card compact"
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
                      <strong>No modificar el original; descargar copia</strong>
                      @if (!pdfSettings.supportsDirectFileAccess) {
                        <span class="badge badge-emerald">Activo</span>
                      }
                    </div>
                  </div>
                </label>
              </div>
            </section>

            <section class="setting-group">
              <div class="group-title-row">
                <h3>2. Anotaciones hechas en otros lectores</h3>
                <button
                  type="button"
                  class="help-dot-btn"
                  [class.is-open]="isHelpOpen('pdf-import')"
                  [attr.aria-expanded]="isHelpOpen('pdf-import')"
                  title="Ver explicación"
                  (click)="toggleHelp('pdf-import', $event)"
                >
                  ?
                </button>
              </div>
              @if (isHelpOpen('pdf-import')) {
                <p class="help-callout">
                  <strong>Integrar automáticamente:</strong> reconoce e importa resaltados,
                  subrayados, notas, textos libres y dibujos hechos en otros lectores al abrir cada
                  página sin duplicarlos. <strong>Preguntar antes:</strong> los muestra con borde
                  punteado para elegir cuáles integrar.
                </p>
              }
              <div class="option-grid-2">
                <label
                  class="option-card compact"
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
                      <strong>Detectar e integrar automáticamente</strong>
                      <span class="badge badge-emerald">Recomendado</span>
                    </div>
                  </div>
                </label>

                <label
                  class="option-card compact"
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
                      <strong>Mostrarlos y preguntarme antes</strong>
                    </div>
                  </div>
                </label>
              </div>
            </section>

            <section class="setting-group">
              <div class="group-title-row">
                <h3>3. Dónde conservar anotaciones y resaltados</h3>
                <button
                  type="button"
                  class="help-dot-btn"
                  [class.is-open]="isHelpOpen('pdf-policy')"
                  [attr.aria-expanded]="isHelpOpen('pdf-policy')"
                  title="Ver explicación"
                  (click)="toggleHelp('pdf-policy', $event)"
                >
                  ?
                </button>
              </div>
              @if (isHelpOpen('pdf-policy')) {
                <p class="help-callout">
                  <strong>En Nodaria y PDF:</strong> cada marca se guarda al instante y puedes
                  verla incluso sin el PDF abierto, además de poder guardarla en el PDF.
                  <strong>Solo dentro del PDF:</strong> las marcas nuevas solo persisten al guardar
                  o exportar el PDF (los nodos conceptuales siempre se guardan en Nodaria).
                </p>
              }
              <div class="option-grid-2">
                <label
                  class="option-card compact"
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
                      <strong>En Nodaria y sincronizable con el PDF</strong>
                      <span class="badge badge-emerald">Recomendado</span>
                    </div>
                  </div>
                </label>

                <label
                  class="option-card compact"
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
                      <strong>Solo dentro del archivo PDF</strong>
                    </div>
                  </div>
                </label>
              </div>
            </section>
          }

          <!-- ========================================================= -->
          <!-- TAB 2: GOOGLE DRIVE Y MODO DE GUARDADO                    -->
          <!-- ========================================================= -->
          @if (activeTab() === 'sync') {
            <div
              class="compact-status-strip"
              [class.is-emerald]="storage.syncState().status === 'idle'"
            >
              <div class="strip-left">
                <span
                  class="badge"
                  [class.badge-emerald]="storage.syncState().pendingCount === 0 && storage.syncState().status === 'idle'"
                  [class.badge-primary]="storage.syncState().pendingCount > 0 || storage.syncState().status !== 'idle'"
                >
                  {{ syncStatusSummary() }}
                </span>
                <span class="strip-hint">
                  Tus cambios siempre se guardan primero en este equipo para funcionar sin cortes.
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
            @if (storage.syncState().lastError) {
              <p class="sync-warn-text">{{ storage.syncState().lastError }}</p>
            }

            <section class="setting-group">
              <div class="group-title-row">
                <h3>Modo de guardado</h3>
                <button
                  type="button"
                  class="help-dot-btn"
                  [class.is-open]="isHelpOpen('sync-mode')"
                  [attr.aria-expanded]="isHelpOpen('sync-mode')"
                  title="Ver explicación"
                  (click)="toggleHelp('sync-mode', $event)"
                >
                  ?
                </button>
              </div>
              @if (isHelpOpen('sync-mode')) {
                <p class="help-callout">
                  <strong>Google Drive:</strong> guarda tus lecciones y los PDF que elijas en una
                  carpeta propia <strong>Nodaria</strong> dentro de tu Google Drive para abrirlos
                  en varios dispositivos (Nodaria solo accede a sus propios archivos, nunca al
                  resto de tu Drive). <strong>Solo en este equipo:</strong> todo permanece en este
                  dispositivo sin conexión remota.
                </p>
              }
              <div class="option-grid-2">
                <label
                  class="option-card compact"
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
                      <strong>Sincronizar con Google Drive</strong>
                      <span class="badge badge-emerald">Varios dispositivos</span>
                    </div>
                  </div>
                </label>

                <label
                  class="option-card compact"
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
                      <strong>Solo en este equipo</strong>
                    </div>
                  </div>
                </label>

                @if (hasBackendApi) {
                  <label
                    class="option-card compact"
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
                        <strong>Sincronizar con servidor local</strong>
                      </div>
                    </div>
                  </label>
                }
              </div>
            </section>

            @if (syncSettings.settings().storageMode === 'google_drive') {
              <section class="setting-group">
                <div class="group-title-row">
                  <h3>Cuenta de Google Drive</h3>
                  <button
                    type="button"
                    class="btn btn-xs"
                    (click)="activeTab.set('scope')"
                  >
                    Elegir qué sincronizar →
                  </button>
                </div>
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
                          Clave opcional (Client ID) guardada únicamente en este equipo.
                        </span>
                      </div>
                    }
                  </div>
                </div>
              </section>
            } @else if (syncSettings.settings().storageMode === 'local_only') {
              <p class="help-callout">
                Tus lecciones, anotaciones, mapas conceptuales y pausas de video se guardan
                únicamente en este equipo. Si deseas llevar una copia a otro dispositivo, usa la
                pestaña <strong>Respaldo y app</strong>.
              </p>
            }
          }

          <!-- ========================================================= -->
          <!-- TAB 3: QUÉ SINCRONIZAR (2 COLUMNAS: LECCIONES | PDFs)     -->
          <!-- ========================================================= -->
          @if (activeTab() === 'scope' && syncSettings.settings().storageMode !== 'local_only') {
            <div class="scope-two-col">
              <!-- Column A: Lessons -->
              <section class="scope-panel">
                <div class="group-title-row">
                  <h3>Lecciones</h3>
                  <button
                    type="button"
                    class="help-dot-btn"
                    [class.is-open]="isHelpOpen('scope-lessons')"
                    [attr.aria-expanded]="isHelpOpen('scope-lessons')"
                    title="Ver explicación"
                    (click)="toggleHelp('scope-lessons', $event)"
                  >
                    ?
                  </button>
                </div>
                @if (isHelpOpen('scope-lessons')) {
                  <p class="help-callout">
                    <strong>Todas:</strong> sincroniza todas tus lecciones actuales y nuevas.
                    <strong>Elegir:</strong> marca solo las que quieras llevar a Google Drive. El
                    botón <strong>Quitar de Drive</strong> borra la copia en Drive y conserva la
                    lección intacta solo en este equipo.
                  </p>
                }

                <div class="seg-toggle" role="group" aria-label="Sincronización de lecciones">
                  <button
                    type="button"
                    class="seg-toggle-btn"
                    [class.active]="syncSettings.settings().syncSelectionMode === 'auto_all'"
                    (click)="setSyncSelectionMode('auto_all')"
                  >
                    Todas automáticamente
                  </button>
                  <button
                    type="button"
                    class="seg-toggle-btn"
                    [class.active]="syncSettings.settings().syncSelectionMode === 'selective'"
                    (click)="setSyncSelectionMode('selective')"
                  >
                    Elegir manualmente
                  </button>
                </div>

                @if (workspace.lessons().length === 0) {
                  <p class="empty-sync-hint">Todavía no has creado ninguna lección.</p>
                } @else if (syncSettings.settings().syncSelectionMode === 'selective') {
                  <div class="selective-header">
                    <span>
                      {{ selectedSyncCount() }} de {{ workspace.lessons().length }} sincronizadas
                    </span>
                    <div class="selective-actions">
                      <button type="button" class="btn btn-xs" (click)="selectAllLessons()">
                        Todas
                      </button>
                      <button type="button" class="btn btn-xs" (click)="clearAllLessons()">
                        Ninguna
                      </button>
                    </div>
                  </div>
                  <div class="selective-list scope-list">
                    @for (item of workspace.lessons(); track item.id) {
                      <div class="selective-row">
                        <label class="selective-check-label">
                          <input
                            type="checkbox"
                            [checked]="isLessonSelectedForSync(item.id)"
                            (change)="toggleLessonSync(item.id)"
                          />
                          <span class="selective-title">{{ item.title }}</span>
                        </label>
                        @if (syncSettings.settings().storageMode === 'google_drive') {
                          <button
                            type="button"
                            class="btn btn-xs btn-danger selective-remove-drive-btn"
                            [disabled]="driveSync.state().syncing"
                            title="Eliminar esta lección de Google Drive y conservarla solo en este equipo"
                            (click)="removeLessonFromDriveOnly(item.id, item.title)"
                          >
                            Quitar de Drive
                          </button>
                        }
                      </div>
                    }
                  </div>
                } @else {
                  <div class="selective-header">
                    <span>Todas ({{ workspace.lessons().length }}) sincronizadas</span>
                  </div>
                  <div class="selective-list scope-list">
                    @for (item of workspace.lessons(); track item.id) {
                      <div class="selective-row">
                        <div class="selective-check-label">
                          <span class="sync-active-dot" aria-hidden="true"></span>
                          <span class="selective-title">{{ item.title }}</span>
                        </div>
                        @if (syncSettings.settings().storageMode === 'google_drive') {
                          <button
                            type="button"
                            class="btn btn-xs btn-danger selective-remove-drive-btn"
                            [disabled]="driveSync.state().syncing"
                            title="Eliminar esta lección de Google Drive y conservarla solo en este equipo"
                            (click)="removeLessonFromDriveOnly(item.id, item.title)"
                          >
                            Quitar de Drive
                          </button>
                        }
                      </div>
                    }
                  </div>
                }
              </section>

              <!-- Column B: PDFs (STRICTLY filtered to synced lessons!) -->
              <section class="scope-panel">
                <div class="group-title-row">
                  <h3>Documentos PDF</h3>
                  <button
                    type="button"
                    class="help-dot-btn"
                    [class.is-open]="isHelpOpen('scope-pdfs')"
                    [attr.aria-expanded]="isHelpOpen('scope-pdfs')"
                    title="Ver explicación"
                    (click)="toggleHelp('scope-pdfs', $event)"
                  >
                    ?
                  </button>
                </div>
                @if (isHelpOpen('scope-pdfs')) {
                  <p class="help-callout">
                    Solo puedes sincronizar PDFs pertenecientes a <strong>lecciones sincronizadas</strong>.
                    <strong>Todos:</strong> sube automáticamente sus PDFs. <strong>Elegir:</strong>
                    marca cuáles llevar a otros dispositivos. <strong>Solo local:</strong> los PDFs
                    quedan únicamente en tu equipo.
                  </p>
                }

                <div class="seg-toggle" role="group" aria-label="Sincronización de documentos PDF">
                  <button
                    type="button"
                    class="seg-toggle-btn"
                    [class.active]="syncSettings.settings().pdfSyncPolicy === 'auto_all'"
                    (click)="setPdfSyncPolicy('auto_all')"
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    class="seg-toggle-btn"
                    [class.active]="syncSettings.settings().pdfSyncPolicy === 'selective'"
                    (click)="setPdfSyncPolicy('selective')"
                  >
                    Elegir
                  </button>
                  <button
                    type="button"
                    class="seg-toggle-btn"
                    [class.active]="syncSettings.settings().pdfSyncPolicy === 'never'"
                    (click)="setPdfSyncPolicy('never')"
                  >
                    Solo local
                  </button>
                </div>

                @if (syncSettings.settings().pdfSyncPolicy === 'never') {
                  <p class="empty-sync-hint">
                    Solo se sincronizan anotaciones, lecciones y mapas; los archivos PDF permanecen
                    únicamente en este equipo.
                  </p>
                } @else if (eligibleKnownPdfs().length === 0) {
                  <p class="empty-sync-hint">
                    @if (hiddenUnsyncedPdfCount() > 0) {
                      No hay PDFs en las lecciones sincronizadas actualmente (hay
                      {{ hiddenUnsyncedPdfCount() }} PDF(s) en lecciones solo locales).
                    } @else {
                      Todavía no hay documentos PDF en las lecciones sincronizadas.
                    }
                  </p>
                } @else if (syncSettings.settings().pdfSyncPolicy === 'selective') {
                  <div class="selective-header">
                    <span>
                      {{ selectedPdfSyncCount() }} de {{ eligibleKnownPdfs().length }} elegidos
                    </span>
                    @if (
                      syncSettings.settings().storageMode === 'google_drive' &&
                      driveSync.state().connected
                    ) {
                      <button
                        type="button"
                        class="btn btn-xs btn-primary"
                        [disabled]="driveSync.state().syncing"
                        (click)="syncDriveAndReload()"
                      >
                        {{ driveSync.state().syncing ? 'Sincronizando…' : 'Sincronizar PDFs' }}
                      </button>
                    }
                  </div>
                  <div class="selective-list scope-list">
                    @for (pdf of eligibleKnownPdfs(); track pdf.syncKey) {
                      <div class="selective-row">
                        <label class="selective-check-label">
                          <input
                            type="checkbox"
                            [checked]="isPdfSelectedForSync(pdf.syncKey)"
                            (change)="togglePdfSync(pdf.syncKey)"
                          />
                          <span class="selective-title">{{ pdf.fileName }}</span>
                          <span class="selective-sub">{{ formatSyncedLessonNames(pdf) }}</span>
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
                } @else {
                  <div class="selective-header">
                    <span>Todos ({{ eligibleKnownPdfs().length }}) sincronizados</span>
                  </div>
                  <div class="selective-list scope-list">
                    @for (pdf of eligibleKnownPdfs(); track pdf.syncKey) {
                      <div class="selective-row">
                        <div class="selective-check-label">
                          <span class="sync-active-dot" aria-hidden="true"></span>
                          <span class="selective-title">{{ pdf.fileName }}</span>
                          <span class="selective-sub">{{ formatSyncedLessonNames(pdf) }}</span>
                        </div>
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

                @if (
                  syncSettings.settings().pdfSyncPolicy !== 'never' &&
                  hiddenUnsyncedPdfCount() > 0 &&
                  eligibleKnownPdfs().length > 0
                ) {
                  <p class="scope-footnote">
                    {{ hiddenUnsyncedPdfCount() }} PDF(s) de lecciones solo locales no se muestran
                    aquí.
                  </p>
                }
              </section>
            </div>

            @if (driveManageFeedback()) {
              <p class="backup-feedback">{{ driveManageFeedback() }}</p>
            }
          }

          <!-- ========================================================= -->
          <!-- TAB 4: RESPALDO PORTÁTIL E INSTALACIÓN                    -->
          <!-- ========================================================= -->
          @if (activeTab() === 'backup') {
            <div class="option-grid-2">
              <section class="scope-panel">
                <div class="group-title-row">
                  <h3>Respaldo portátil</h3>
                  <button
                    type="button"
                    class="help-dot-btn"
                    [class.is-open]="isHelpOpen('backup-file')"
                    [attr.aria-expanded]="isHelpOpen('backup-file')"
                    title="Ver explicación"
                    (click)="toggleHelp('backup-file', $event)"
                  >
                    ?
                  </button>
                </div>
                @if (isHelpOpen('backup-file')) {
                  <p class="help-callout">
                    Descarga un archivo <code>.nodaria.json</code> con todas tus lecciones,
                    anotaciones y mapas de conceptos para guardar una copia de seguridad o llevarla
                    a otro equipo sin depender de internet.
                  </p>
                }
                <div class="backup-row">
                  <button
                    type="button"
                    class="btn btn-sm btn-emerald"
                    [disabled]="backupBusy()"
                    (click)="exportBackupFile()"
                  >
                    {{ backupBusy() ? 'Preparando…' : 'Exportar respaldo' }}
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
                </div>
                @if (backupFeedback()) {
                  <p class="backup-feedback">{{ backupFeedback() }}</p>
                }
              </section>

              <section class="scope-panel">
                <div class="group-title-row">
                  <h3>Aplicación sin conexión</h3>
                  <button
                    type="button"
                    class="help-dot-btn"
                    [class.is-open]="isHelpOpen('backup-pwa')"
                    [attr.aria-expanded]="isHelpOpen('backup-pwa')"
                    title="Ver explicación"
                    (click)="toggleHelp('backup-pwa', $event)"
                  >
                    ?
                  </button>
                </div>
                @if (isHelpOpen('backup-pwa')) {
                  <p class="help-callout">
                    Instala Nodaria como aplicación de escritorio o móvil para abrirla con su
                    propio ícono y estudiar incluso cuando no tengas conexión a internet.
                  </p>
                }
                <div class="backup-row">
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
                  } @else {
                    <span class="empty-sync-hint">
                      Puedes instalarla desde el ícono o menú de instalación de tu navegador.
                    </span>
                  }
                </div>
              </section>
            </div>
          }
        </div>

        <!-- Fixed Footer -->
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
  readonly openHelpIds = signal<Set<string>>(new Set());
  readonly knownPdfs = signal<KnownPdfItem[]>([]);

  /**
   * PDFs eligible for Drive sync: STRICTLY those belonging to at least one currently synced lesson.
   */
  readonly eligibleKnownPdfs = computed<KnownPdfItem[]>(() => {
    const s = this.syncSettings.settings();
    if (s.storageMode === 'local_only') return [];
    const selectedSet = new Set(s.selectedLessonIds);
    return this.knownPdfs().filter((pdf) =>
      s.syncSelectionMode === 'auto_all'
        ? pdf.lessonIds.length > 0
        : pdf.lessonIds.some((id) => selectedSet.has(id)),
    );
  });

  readonly hiddenUnsyncedPdfCount = computed<number>(() => {
    return Math.max(0, this.knownPdfs().length - this.eligibleKnownPdfs().length);
  });

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['initialTab']) {
      this.activeTab.set(this.initialTab);
    }
    void this.loadKnownPdfs();
  }

  isHelpOpen(id: string): boolean {
    return this.openHelpIds().has(id);
  }

  toggleHelp(id: string, event?: Event): void {
    event?.stopPropagation();
    const next = new Set(this.openHelpIds());
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    this.openHelpIds.set(next);
  }

  formatSyncedLessonNames(pdf: KnownPdfItem): string {
    const s = this.syncSettings.settings();
    const selectedSet = new Set(s.selectedLessonIds);
    const activeIds =
      s.syncSelectionMode === 'auto_all'
        ? pdf.lessonIds
        : pdf.lessonIds.filter((id) => selectedSet.has(id));
    return activeIds
      .map((id) => pdf.lessonTitlesById[id])
      .filter(Boolean)
      .join(', ');
  }

  private async loadKnownPdfs(): Promise<void> {
    const lessons = await this.localDb.getAllLessons();
    const byKey = new Map<string, KnownPdfItem>();
    for (const lesson of lessons) {
      for (const block of lesson.blocks) {
        if (block.type !== 'pdf_document') continue;
        const c = block.contentJson as PdfDocumentContent;
        const syncKey = c.pdfFingerprint || c.fileKey;
        if (!syncKey) continue;
        const existing = byKey.get(syncKey);
        if (existing) {
          if (!existing.lessonIds.includes(lesson.id)) {
            existing.lessonIds.push(lesson.id);
          }
          existing.lessonTitlesById[lesson.id] = lesson.title;
          for (const name of buildDrivePdfCandidateNames(c)) {
            if (!existing.candidateNames.includes(name)) {
              existing.candidateNames.push(name);
            }
          }
        } else {
          byKey.set(syncKey, {
            syncKey,
            fileName: c.title || c.fileName || 'Documento PDF',
            lessonIds: [lesson.id],
            lessonTitlesById: { [lesson.id]: lesson.title },
            candidateNames: buildDrivePdfCandidateNames(c),
          });
        }
      }
    }
    this.knownPdfs.set(Array.from(byKey.values()));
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
    const allKeys = this.eligibleKnownPdfs().map((p) => p.syncKey);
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
    return this.eligibleKnownPdfs().filter((p) => sel.has(p.syncKey)).length;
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
    if (mode === 'local_only' && this.activeTab() === 'scope') {
      this.activeTab.set('sync');
    }
    void this.storage.refreshPendingCount();
    this.workspace.loadLessons();
  }

  setSyncSelectionMode(mode: SyncSelectionMode): void {
    if (mode === 'selective' && this.syncSettings.settings().selectedLessonIds.length === 0) {
      this.syncSettings.selectAllLessonsForSync(this.workspace.lessons().map((l) => l.id));
    }
    this.syncSettings.setSyncSelectionMode(mode);
    this.pruneUnsyncedPdfSelections();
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
    this.pruneUnsyncedPdfSelections();
    this.triggerDriveAutoSyncIfConnected();
  }

  selectAllLessons(): void {
    this.syncSettings.selectAllLessonsForSync(this.workspace.lessons().map((l) => l.id));
    this.triggerDriveAutoSyncIfConnected();
  }

  clearAllLessons(): void {
    this.syncSettings.clearAllLessonsForSync();
    this.pruneUnsyncedPdfSelections();
  }

  private pruneUnsyncedPdfSelections(): void {
    const eligibleKeys = new Set(this.eligibleKnownPdfs().map((p) => p.syncKey));
    const currentSelected = this.syncSettings.settings().selectedPdfKeys;
    const toRemove = currentSelected.filter((k) => !eligibleKeys.has(k));
    if (toRemove.length > 0) {
      this.syncSettings.removePdfKeysFromSelectedSync(toRemove);
    }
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
      await this.loadKnownPdfs();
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
