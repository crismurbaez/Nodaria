import { CommonModule } from '@angular/common';
import { Component, HostListener, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { LessonSummary } from './core/models/lesson.model';
import { LessonApiService } from './core/services/lesson-api.service';
import { MascotService } from './core/services/mascot.service';
import { NodariaDialogService } from './core/services/nodaria-dialog.service';
import { PwaInstallService } from './core/services/pwa-install.service';
import { ThemeService } from './core/services/theme.service';
import { WindowSyncService } from './core/services/window-sync.service';
import {
  AddBlockMode,
  WorkspaceStateService,
} from './core/services/workspace-state.service';
import { GoogleDriveSyncService } from './core/storage/google-drive-sync.service';
import { HybridStorageRepository } from './core/storage/hybrid-storage.repository';
import { SyncSettingsService } from './core/storage/sync-settings.service';
import { KeepInViewportDirective } from './shared/directives/keep-in-viewport.directive';
import { MascotWidgetComponent } from './shared/mascot-widget/mascot-widget.component';
import { NodariaDialogComponent } from './shared/nodaria-dialog/nodaria-dialog.component';
import { NodariaToastHostComponent } from './shared/nodaria-toast-host/nodaria-toast-host.component';
import {
  PdfSettingsModalComponent,
  SettingsTab,
} from './shared/pdf-settings-modal/pdf-settings-modal.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    RouterOutlet,
    KeepInViewportDirective,
    MascotWidgetComponent,
    PdfSettingsModalComponent,
    NodariaDialogComponent,
    NodariaToastHostComponent,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  readonly title = 'Nodaria';
  readonly themeService = inject(ThemeService);
  readonly mascotService = inject(MascotService);
  readonly workspace = inject(WorkspaceStateService);
  readonly storage = inject(HybridStorageRepository);
  readonly syncSettings = inject(SyncSettingsService);
  readonly driveSync = inject(GoogleDriveSyncService);
  readonly pwaInstall = inject(PwaInstallService);
  readonly windowSync = inject(WindowSyncService);
  private readonly lessonApi = inject(LessonApiService);
  private readonly dialog = inject(NodariaDialogService);

  readonly showPdfSettings = signal(false);
  readonly settingsInitialTab = signal<SettingsTab>('pdf');
  readonly showLessonsMenu = signal(false);
  readonly mobileMenuOpen = signal(false);

  @HostListener('document:click')
  onDocumentClick(): void {
    if (this.showLessonsMenu()) {
      this.showLessonsMenu.set(false);
    }
  }

  toggleLessonsMenu(event: Event): void {
    event.stopPropagation();
    this.showLessonsMenu.set(!this.showLessonsMenu());
  }

  selectLesson(id: string): void {
    this.workspace.openLesson(id);
    this.showLessonsMenu.set(false);
    this.mobileMenuOpen.set(false);
  }

  onToggleCreateLesson(): void {
    this.workspace.toggleCreateLesson();
    this.showLessonsMenu.set(false);
    this.mobileMenuOpen.set(false);
  }

  onToggleAddBlock(mode: Exclude<AddBlockMode, null>): void {
    this.workspace.toggleAddBlock(mode);
    this.showLessonsMenu.set(false);
    this.mobileMenuOpen.set(false);
  }

  openSettings(tab: SettingsTab = 'pdf'): void {
    this.settingsInitialTab.set(tab);
    this.showPdfSettings.set(true);
    this.showLessonsMenu.set(false);
    this.mobileMenuOpen.set(false);
  }

  syncPillLabel(): string {
    const mode = this.syncSettings.settings().storageMode;
    const st = this.storage.syncState();
    if (mode === 'local_only') return 'Solo local';
    if (mode === 'google_drive') {
      const ds = this.driveSync.state();
      if (ds.syncing) return 'Sincronizando Drive…';
      if (ds.connected && this.storage.drivePendingSync()) return 'Guardando en Drive…';
      if (ds.connected) return 'Google Drive';
      return 'Conectar Google Drive';
    }
    if (st.status === 'syncing') return 'Sincronizando…';
    if (st.status === 'offline') return 'Sin conexión';
    if (st.pendingCount > 0) return `Pendiente (${st.pendingCount})`;
    if (st.status === 'error') return 'Reintentar sync';
    return 'Guardado';
  }

  async deleteLessonFromMenu(item: LessonSummary, event: Event): Promise<void> {
    event.stopPropagation();
    const isDriveSync = this.syncSettings.settings().storageMode === 'google_drive';
    const confirmed = await this.dialog.confirm({
      title: 'Eliminar lección',
      message: `¿Seguro que quieres eliminar la lección “${item.title}” y todo su contenido?`,
      details: isDriveSync
        ? [
            'Se eliminarán sus secciones, anotaciones y mapa de conceptos en Nodaria.',
            'También se eliminará la lección (archivo JSON y los PDF exclusivos de esta lección) de tu carpeta Nodaria en Google Drive.',
            'Los archivos originales guardados en las carpetas de tu equipo nunca se borran.',
          ]
        : [
            'Se eliminarán sus secciones, anotaciones y mapa de conceptos en Nodaria.',
            'Los archivos originales guardados en las carpetas de tu equipo nunca se borran.',
          ],
      confirmLabel: 'Eliminar lección',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!confirmed) {
      return;
    }

    this.lessonApi.deleteLesson(item.id).subscribe({
      next: () => {
        const remaining = this.workspace.lessons().filter((l) => l.id !== item.id);
        this.workspace.setLessons(remaining);
        if (this.workspace.activeLesson()?.id === item.id) {
          this.workspace.setActiveLesson(null);
          if (remaining.length > 0) {
            this.workspace.openLesson(remaining[0].id);
          }
        }
      },
      error: () => {
        this.workspace.errorBanner.set('No se pudo eliminar la lección.');
      },
    });
  }
}
