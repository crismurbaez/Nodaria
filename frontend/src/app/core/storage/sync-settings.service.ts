import { Injectable, signal } from '@angular/core';
import { environment } from '../../../environments/environment';
import {
  PdfCloudSyncPolicy,
  StorageMode,
  SyncSelectionMode,
  SyncUserSettings,
} from './nodaria-storage.repository';

const SYNC_SETTINGS_KEY = 'nodaria_sync_settings_v1';
const TOMBSTONES_KEY = 'nodaria_deleted_lesson_tombstones_v1';
const PDF_TOMBSTONES_KEY = 'nodaria_deleted_drive_pdfs_v1';

@Injectable({ providedIn: 'root' })
export class SyncSettingsService {
  readonly settings = signal<SyncUserSettings>(this.loadInitial());

  recordLessonTombstone(lessonId: string): void {
    const map = this.getLessonTombstones();
    map[lessonId] = new Date().toISOString();
    this.saveLessonTombstones(map);
  }

  getLessonTombstones(): Record<string, string> {
    try {
      const raw = localStorage.getItem(TOMBSTONES_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  saveLessonTombstones(map: Record<string, string>): void {
    try {
      localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(map));
    } catch {
      // Ignore storage quota errors
    }
  }

  recordDrivePdfTombstones(fileNames: string[]): void {
    if (fileNames.length === 0) return;
    const map = this.getDrivePdfTombstones();
    const now = new Date().toISOString();
    for (const name of fileNames) {
      if (name) map[name] = now;
    }
    this.saveDrivePdfTombstones(map);
  }

  getDrivePdfTombstones(): Record<string, string> {
    try {
      const raw = localStorage.getItem(PDF_TOMBSTONES_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  saveDrivePdfTombstones(map: Record<string, string>): void {
    try {
      localStorage.setItem(PDF_TOMBSTONES_KEY, JSON.stringify(map));
    } catch {
      // Ignore storage quota errors
    }
  }

  clearDrivePdfTombstones(fileNames: string[]): void {
    if (fileNames.length === 0) return;
    const map = this.getDrivePdfTombstones();
    let changed = false;
    for (const name of fileNames) {
      if (name in map) {
        delete map[name];
        changed = true;
      }
    }
    if (changed) {
      this.saveDrivePdfTombstones(map);
    }
  }

  removeLessonFromSelectedSync(lessonId: string): void {
    const cur = this.settings().selectedLessonIds;
    if (!cur.includes(lessonId)) return;
    this.updateSettings({ selectedLessonIds: cur.filter((id) => id !== lessonId) });
  }

  removePdfKeysFromSelectedSync(syncKeys: string[]): void {
    if (syncKeys.length === 0) return;
    const toRemove = new Set(syncKeys);
    const cur = this.settings().selectedPdfKeys;
    const next = cur.filter((k) => !toRemove.has(k));
    if (next.length !== cur.length) {
      this.updateSettings({ selectedPdfKeys: next });
    }
  }

  updateSettings(patch: Partial<SyncUserSettings>): void {
    const next: SyncUserSettings = {
      ...this.settings(),
      ...patch,
    };
    this.settings.set(next);
    this.persist(next);
  }

  setStorageMode(storageMode: StorageMode): void {
    this.updateSettings({ storageMode });
  }

  setSyncSelectionMode(syncSelectionMode: SyncSelectionMode): void {
    this.updateSettings({ syncSelectionMode });
  }

  setPdfSyncPolicy(pdfSyncPolicy: PdfCloudSyncPolicy): void {
    this.updateSettings({ pdfSyncPolicy });
  }

  shouldSyncLesson(lessonId: string | null | undefined): boolean {
    const s = this.settings();
    if (s.storageMode === 'local_only') {
      return false;
    }
    if (s.syncSelectionMode === 'auto_all' || !lessonId) {
      return true;
    }
    return s.selectedLessonIds.includes(lessonId);
  }

  toggleLessonSync(lessonId: string): void {
    const cur = this.settings().selectedLessonIds;
    const exists = cur.includes(lessonId);
    const nextIds = exists ? cur.filter((id) => id !== lessonId) : [...cur, lessonId];
    this.updateSettings({ selectedLessonIds: nextIds });
  }

  ensureLessonIncludedIfAuto(lessonId: string): void {
    const s = this.settings();
    if (s.syncSelectionMode === 'auto_all' && !s.selectedLessonIds.includes(lessonId)) {
      this.updateSettings({ selectedLessonIds: [...s.selectedLessonIds, lessonId] });
    }
  }

  selectAllLessonsForSync(lessonIds: string[]): void {
    this.updateSettings({ selectedLessonIds: Array.from(new Set(lessonIds)) });
  }

  clearAllLessonsForSync(): void {
    this.updateSettings({ selectedLessonIds: [] });
  }

  shouldSyncPdf(pdfKey: string | null | undefined): boolean {
    const s = this.settings();
    if (s.storageMode === 'local_only' || s.pdfSyncPolicy === 'never' || !pdfKey) {
      return false;
    }
    if (s.pdfSyncPolicy === 'auto_all') {
      return true;
    }
    return s.selectedPdfKeys.includes(pdfKey);
  }

  togglePdfSync(pdfKey: string): void {
    const cur = this.settings().selectedPdfKeys;
    const exists = cur.includes(pdfKey);
    const nextKeys = exists ? cur.filter((k) => k !== pdfKey) : [...cur, pdfKey];
    this.updateSettings({ selectedPdfKeys: nextKeys });
  }

  ensurePdfIncluded(pdfKey: string | null | undefined): void {
    if (!pdfKey) return;
    const cur = this.settings().selectedPdfKeys;
    if (!cur.includes(pdfKey)) {
      this.updateSettings({ selectedPdfKeys: [...cur, pdfKey] });
    }
  }

  private loadInitial(): SyncUserSettings {
    const defaultMode: StorageMode = environment.defaultStorageMode || 'cloud_sync';
    const defaults: SyncUserSettings = {
      storageMode: defaultMode,
      syncSelectionMode: 'auto_all',
      selectedLessonIds: [],
      pdfSyncPolicy: 'selective',
      selectedPdfKeys: [],
      batchDelayMs: 1800,
      googleDriveClientId: '',
    };

    try {
      const raw = localStorage.getItem(SYNC_SETTINGS_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw) as Partial<SyncUserSettings>;
      const hasBackendApi = Boolean(environment.apiUrl.trim());
      return {
        storageMode:
          parsed.storageMode === 'local_only' ||
          parsed.storageMode === 'google_drive' ||
          (parsed.storageMode === 'cloud_sync' && hasBackendApi)
            ? parsed.storageMode
            : defaultMode,
        syncSelectionMode:
          parsed.syncSelectionMode === 'selective' ? 'selective' : 'auto_all',
        selectedLessonIds: Array.isArray(parsed.selectedLessonIds)
          ? parsed.selectedLessonIds.filter((x): x is string => typeof x === 'string')
          : [],
        pdfSyncPolicy:
          parsed.pdfSyncPolicy === 'auto_all' ||
          parsed.pdfSyncPolicy === 'selective' ||
          parsed.pdfSyncPolicy === 'never'
            ? parsed.pdfSyncPolicy
            : defaults.pdfSyncPolicy,
        selectedPdfKeys: Array.isArray(parsed.selectedPdfKeys)
          ? parsed.selectedPdfKeys.filter((x): x is string => typeof x === 'string')
          : [],
        batchDelayMs:
          typeof parsed.batchDelayMs === 'number' && parsed.batchDelayMs >= 300
            ? Math.min(10000, parsed.batchDelayMs)
            : defaults.batchDelayMs,
        googleDriveClientId:
          typeof parsed.googleDriveClientId === 'string'
            ? parsed.googleDriveClientId.trim()
            : '',
      };
    } catch {
      return defaults;
    }
  }

  private persist(value: SyncUserSettings): void {
    try {
      localStorage.setItem(SYNC_SETTINGS_KEY, JSON.stringify(value));
    } catch {
      // Ignore storage quota errors
    }
  }
}
