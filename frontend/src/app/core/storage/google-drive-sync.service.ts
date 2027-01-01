import { inject, Injectable, NgZone, signal } from '@angular/core';
import { environment } from '../../../environments/environment';
import { PdfDocumentContent } from '../models/block.model';
import { LessonGraph } from '../models/graph.model';
import { Lesson } from '../models/lesson.model';
import { PdfStorageService } from '../services/pdf-storage.service';
import { StudyLinkService, StudyRelation } from '../services/study-link.service';
import { LocalNodariaDbService } from './local-nodaria-db.service';
import { SyncSettingsService } from './sync-settings.service';

export interface DriveAccountState {
  connected: boolean;
  email: string | null;
  displayName: string | null;
  syncing: boolean;
  lastSyncedAt: number | null;
  lastSummary: string | null;
  error: string | null;
}

interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  modifiedTime?: string;
}

interface DriveLessonPayload {
  format: 'nodaria-drive-lesson-v1';
  lessonId: string;
  updatedAt: string;
  lesson: Lesson;
  graph: LessonGraph;
  relations: StudyRelation[];
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken(options?: { prompt?: string }): void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (resp: GoogleTokenResponse) => void;
            error_callback?: (err: { message?: string; type?: string }) => void;
          }): GoogleTokenClient;
          revoke?(token: string, done?: () => void): void;
        };
      };
    };
  }
}

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_SESSION_KEY = 'nodaria_drive_session_v1';
const DRIVE_TOKEN_SESSION_KEY = 'nodaria_drive_token_session_v1';
const DIRTY_PDFS_KEY = 'nodaria_dirty_drive_pdfs_v1';
const NODARIA_FOLDER_NAME = 'Nodaria';
const NODARIA_PDFS_FOLDER_NAME = 'pdfs';
const TOMBSTONES_FILE_NAME = 'tombstones.json';
const DELETED_PDFS_KEY = '__deletedPdfs';

export function buildDrivePdfCandidateNames(content: PdfDocumentContent): string[] {
  const names: string[] = [];
  const addKey = (key: string | undefined): void => {
    if (!key) return;
    const safe = `${key.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    if (!names.includes(safe)) {
      names.push(safe);
    }
  };
  addKey(content.pdfFingerprint);
  addKey(content.fileKey);
  return names;
}

/**
 * Phase 2 Free ($0 Server Cost) Multi-Device Sync via User's Own Personal Cloud (Google Drive BYOS).
 * - Uses narrow `drive.file` scope (accesses ONLY files created or explicitly opened by Nodaria).
 * - Syncs each lesson independently (`lesson-<id>.json`) with `updatedAt` conflict resolution + tombstones.
 * - Syncs PDFs into `/Nodaria/pdfs/` honoring the user's policy (`auto_all` | `selective` | `never`).
 * - Streams Drive-hosted videos for interactive HTML5 playback with pauses and notes.
 */
@Injectable({ providedIn: 'root' })
export class GoogleDriveSyncService {
  private readonly localDb = inject(LocalNodariaDbService);
  private readonly syncSettings = inject(SyncSettingsService);
  private readonly pdfStorage = inject(PdfStorageService);
  private readonly studyLink = inject(StudyLinkService);
  private readonly ngZone = inject(NgZone);

  readonly state = signal<DriveAccountState>({
    connected: false,
    email: null,
    displayName: null,
    syncing: false,
    lastSyncedAt: null,
    lastSummary: null,
    error: null,
  });

  /** Incremented whenever one or more PDFs are downloaded from Drive into local storage. */
  readonly pdfsUpdatedTick = signal(0);

  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private gisLoadedPromise: Promise<void> | null = null;
  private nodariaFolderId: string | null = null;
  private pdfsFolderId: string | null = null;

  constructor() {
    this.restoreSessionMeta();
  }

  getConfiguredClientId(): string {
    const fromSettings = (this.syncSettings.settings().googleDriveClientId ?? '').trim();
    if (fromSettings) return fromSettings;
    return (environment.googleClientId ?? '').trim();
  }

  hasValidToken(): boolean {
    return !!this.accessToken && Date.now() < this.tokenExpiresAt - 15_000;
  }

  markPdfDirty(syncKey: string | null | undefined): void {
    if (!syncKey) return;
    const set = this.getDirtyPdfKeys();
    set.add(syncKey);
    this.saveDirtyPdfKeys(set);
  }

  private clearPdfDirty(syncKey: string): void {
    const set = this.getDirtyPdfKeys();
    if (set.delete(syncKey)) {
      this.saveDirtyPdfKeys(set);
    }
  }

  private getDirtyPdfKeys(): Set<string> {
    try {
      const raw = localStorage.getItem(DIRTY_PDFS_KEY);
      if (!raw) return new Set<string>();
      const arr = JSON.parse(raw);
      return new Set<string>(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set<string>();
    }
  }

  private saveDirtyPdfKeys(keys: Set<string>): void {
    try {
      localStorage.setItem(DIRTY_PDFS_KEY, JSON.stringify(Array.from(keys)));
    } catch {
      // Ignore
    }
  }

  async connect(interactive = true): Promise<boolean> {
    const clientId = this.getConfiguredClientId();
    if (!clientId) {
      this.state.update((s) => ({
        ...s,
        error:
          'Antes de conectar Google Drive, pega el identificador de acceso (Client ID) en el campo de configuración de abajo.',
      }));
      return false;
    }

    this.state.update((s) => ({ ...s, error: null }));

    try {
      await this.ensureGisLoaded();
      const token = await this.requestOAuthToken(clientId, interactive ? 'consent' : '');
      if (!token) return false;

      const userInfo = await this.fetchDriveUserAbout(token);
      this.state.update((s) => ({
        ...s,
        connected: true,
        email: userInfo.email,
        displayName: userInfo.displayName,
        error: null,
      }));
      this.persistSessionMeta();
      this.persistTokenInSession();
      return true;
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo completar el inicio de sesión con Google Drive.';
      this.state.update((s) => ({ ...s, error: msg }));
      return false;
    }
  }

  disconnect(): void {
    const token = this.accessToken;
    this.accessToken = null;
    this.tokenExpiresAt = 0;
    this.nodariaFolderId = null;
    this.pdfsFolderId = null;

    if (token && window.google?.accounts?.oauth2?.revoke) {
      try {
        window.google.accounts.oauth2.revoke(token);
      } catch {
        // Ignore
      }
    }

    this.state.set({
      connected: false,
      email: null,
      displayName: null,
      syncing: false,
      lastSyncedAt: null,
      lastSummary: null,
      error: null,
    });
    try {
      localStorage.removeItem(DRIVE_SESSION_KEY);
      sessionStorage.removeItem(DRIVE_TOKEN_SESSION_KEY);
    } catch {
      // Ignore
    }
  }

  async syncNow(interactive = true): Promise<{
    ok: boolean;
    uploadedLessons: number;
    downloadedLessons: number;
    uploadedPdfs: number;
    downloadedPdfs: number;
  }> {
    const empty = {
      ok: false,
      uploadedLessons: 0,
      downloadedLessons: 0,
      uploadedPdfs: 0,
      downloadedPdfs: 0,
    };

    if (this.state().syncing) return empty;
    if (!this.hasValidToken()) {
      if (!interactive) {
        if (this.state().connected) {
          this.state.update((s) => ({ ...s, connected: false }));
        }
        return empty;
      }
      const connected = await this.connect(true);
      if (!connected) return empty;
    }

    this.state.update((s) => ({ ...s, syncing: true, error: null }));
    let uploadedLessons = 0;
    let downloadedLessons = 0;
    let uploadedPdfs = 0;
    let downloadedPdfs = 0;
    let deletedLessons = 0;
    let deletedPdfs = 0;

    try {
      const rootId = await this.ensureNodariaFolder();
      const pdfsId = await this.ensurePdfsFolder(rootId);

      // 1. Merge tombstones (deleted lessons + deleted Drive PDFs)
      const localTombstones = this.syncSettings.getLessonTombstones();
      const localPdfTombstones = this.syncSettings.getDrivePdfTombstones();
      const remoteTombFile = await this.findFileInFolder(rootId, TOMBSTONES_FILE_NAME);
      const remoteTombRaw = remoteTombFile
        ? await this.downloadJsonFile<Record<string, unknown>>(remoteTombFile.id)
        : null;
      const remoteParsed = this.parseTombstonesPayload(remoteTombRaw);

      const mergedTombstones: Record<string, string> = { ...localTombstones };
      for (const [lid, ts] of Object.entries(remoteParsed.lessons)) {
        if (!mergedTombstones[lid] || ts > mergedTombstones[lid]) {
          mergedTombstones[lid] = ts;
        }
      }
      this.syncSettings.saveLessonTombstones(mergedTombstones);

      const mergedPdfTombstones: Record<string, string> = { ...localPdfTombstones };
      for (const [pdfName, ts] of Object.entries(remoteParsed.pdfs)) {
        if (!mergedPdfTombstones[pdfName] || ts > mergedPdfTombstones[pdfName]) {
          mergedPdfTombstones[pdfName] = ts;
        }
      }

      // 2. Gather local lessons & remote lesson files
      const localLessons = await this.localDb.getAllLessons();
      const localMap = new Map<string, Lesson>(localLessons.map((l) => [l.id, l]));
      const remoteFiles = await this.listFilesInFolder(rootId);
      const remoteLessonFiles = new Map<string, DriveFileMeta>();
      for (const f of remoteFiles) {
        const match = /^lesson-(.+)\.json$/.exec(f.name);
        if (match?.[1]) {
          remoteLessonFiles.set(match[1], f);
        }
      }

      const allLessonIds = new Set<string>([
        ...localMap.keys(),
        ...remoteLessonFiles.keys(),
      ]);

      for (const lessonId of allLessonIds) {
        const localLesson = localMap.get(lessonId);
        const remoteFile = remoteLessonFiles.get(lessonId);
        const deletedAt = mergedTombstones[lessonId];

        const localTs = localLesson?.updatedAt ?? localLesson?.createdAt ?? '';

        // Check tombstone deletion first
        if (deletedAt && (!localTs || deletedAt >= localTs)) {
          if (localLesson) {
            for (const b of localLesson.blocks) {
              if (b.type !== 'pdf_document') continue;
              const c = b.contentJson as PdfDocumentContent;
              for (const name of buildDrivePdfCandidateNames(c)) {
                if (!mergedPdfTombstones[name] || deletedAt > mergedPdfTombstones[name]) {
                  mergedPdfTombstones[name] = deletedAt;
                }
              }
            }
            await this.localDb.deleteLesson(lessonId);
          }
          if (remoteFile && (!remoteFile.modifiedTime || deletedAt >= remoteFile.modifiedTime)) {
            await this.deleteDriveFile(remoteFile.id);
            deletedLessons += 1;
          }
          continue;
        }

        // Respect selective sync preference for local lessons
        const shouldPushLocal =
          !!localLesson && this.syncSettings.shouldSyncLesson(lessonId);

        if (remoteFile) {
          const remoteData = await this.downloadJsonFile<DriveLessonPayload>(remoteFile.id);
          const remoteTs = remoteData?.updatedAt ?? remoteFile.modifiedTime ?? '';

          if (remoteData?.lesson && (!localLesson || remoteTs > localTs)) {
            // Remote wins -> pull into local DB + StudyLink relations
            await this.localDb.putLesson(remoteData.lesson);
            if (remoteData.graph) {
              await this.localDb.putGraph(lessonId, remoteData.graph);
            }
            if (Array.isArray(remoteData.relations) && remoteData.relations.length > 0) {
              this.mergeRelations(lessonId, remoteData.relations);
            }
            downloadedLessons += 1;
            continue;
          }

          if (shouldPushLocal && localLesson && (!remoteTs || localTs > remoteTs)) {
            const payload = await this.buildDriveLessonPayload(localLesson);
            await this.uploadJsonFile(rootId, `lesson-${lessonId}.json`, payload, remoteFile.id);
            uploadedLessons += 1;
          }
        } else if (shouldPushLocal && localLesson) {
          const payload = await this.buildDriveLessonPayload(localLesson);
          await this.uploadJsonFile(rootId, `lesson-${lessonId}.json`, payload);
          uploadedLessons += 1;
        }
      }

      // 3. Collect PDFs still referenced by surviving lessons and purge orphaned deleted PDFs from Google Drive
      const refreshedLessons = await this.localDb.getAllLessons();
      const activePdfNames = this.collectActivePdfNames(refreshedLessons);
      for (const activeName of activePdfNames) {
        if (activeName in mergedPdfTombstones) {
          delete mergedPdfTombstones[activeName];
        }
      }
      this.syncSettings.saveDrivePdfTombstones(mergedPdfTombstones);

      // Persist merged tombstones (lessons + deleted PDFs) back to Drive
      if (
        Object.keys(mergedTombstones).length > 0 ||
        Object.keys(mergedPdfTombstones).length > 0
      ) {
        await this.uploadJsonFile(
          rootId,
          TOMBSTONES_FILE_NAME,
          this.serializeTombstonesPayload(mergedTombstones, mergedPdfTombstones),
          remoteTombFile?.id,
        );
      }

      const pdfPolicy = this.syncSettings.settings().pdfSyncPolicy;
      const needsPermissionPdfs: string[] = [];
      const hasPdfDeletions = Object.keys(mergedPdfTombstones).length > 0;

      if (pdfPolicy !== 'never' || hasPdfDeletions) {
        const remotePdfFiles = await this.listFilesInFolder(pdfsId);
        const remotePdfByName = new Map<string, DriveFileMeta>(
          remotePdfFiles.map((f) => [f.name, f]),
        );

        // 3a. Delete orphaned PDFs from /Nodaria/pdfs on Google Drive (never touches local PC files)
        for (const [pdfName, deletedAt] of Object.entries(mergedPdfTombstones)) {
          const remotePdf = remotePdfByName.get(pdfName);
          if (remotePdf && (!remotePdf.modifiedTime || deletedAt >= remotePdf.modifiedTime)) {
            await this.deleteDriveFile(remotePdf.id);
            remotePdfByName.delete(pdfName);
            deletedPdfs += 1;
          }
        }

        // 3b. Sync active PDFs respecting user's pdfSyncPolicy (auto_all | selective | never)
        if (pdfPolicy !== 'never') {
          const seenPdfKeys = new Set<string>();
          for (const lesson of refreshedLessons) {
            if (!this.syncSettings.shouldSyncLesson(lesson.id)) continue;
            for (const block of lesson.blocks) {
              if (block.type !== 'pdf_document') continue;
              const content = block.contentJson as PdfDocumentContent;
              const syncKey = content.pdfFingerprint || content.fileKey;
              if (!syncKey || seenPdfKeys.has(syncKey)) continue;
              seenPdfKeys.add(syncKey);

              const candidateNames = buildDrivePdfCandidateNames(content);
              const primaryDrivePdfName = candidateNames[0];
              const remotePdf = candidateNames
                .map((name) => remotePdfByName.get(name))
                .find((hit): hit is DriveFileMeta => !!hit);

              const localPdf = await this.pdfStorage.resolveLocalPdf({
                fileKey: content.fileKey,
                pdfFingerprint: content.pdfFingerprint,
              });

              if (localPdf.status === 'missing' && remotePdf) {
                // Auto-download PDF that already lives in the user's Drive
                this.state.update((s) => ({
                  ...s,
                  lastSummary: `Descargando ${content.title || content.fileName || 'PDF'} desde Google Drive…`,
                }));
                const blob = await this.downloadBinaryFile(remotePdf.id);
                if (blob) {
                  const file = new File([blob], content.fileName || primaryDrivePdfName, {
                    type: 'application/pdf',
                  });
                  await this.pdfStorage.saveFile(
                    content.fileKey,
                    file,
                    content.pdfFingerprint,
                  );
                  this.syncSettings.ensurePdfIncluded(syncKey);
                  downloadedPdfs += 1;
                }
                continue;
              }

              // If this PDF is already in Drive and already on this device:
              // re-upload (PATCH) if the user modified & saved the PDF locally, otherwise keep checkbox aligned!
              if (remotePdf) {
                this.syncSettings.ensurePdfIncluded(syncKey);
                const dirtyPdfs = this.getDirtyPdfKeys();
                if (dirtyPdfs.has(syncKey) && this.syncSettings.shouldSyncPdf(syncKey)) {
                  if (localPdf.status === 'ready') {
                    this.state.update((s) => ({
                      ...s,
                      lastSummary: `Actualizando ${content.title || content.fileName || 'PDF'} en Google Drive…`,
                    }));
                    await this.uploadBinaryFile(
                      pdfsId,
                      remotePdf.name,
                      localPdf.blob,
                      'application/pdf',
                      remotePdf.id,
                    );
                    this.clearPdfDirty(syncKey);
                    uploadedPdfs += 1;
                  } else if (localPdf.status === 'needs_permission') {
                    needsPermissionPdfs.push(content.title || content.fileName || 'Documento PDF');
                  }
                }
                continue;
              }

              // Upload only when enabled by user policy (auto_all or checked in selective)
              if (!this.syncSettings.shouldSyncPdf(syncKey)) continue;

              if (localPdf.status === 'ready') {
                this.state.update((s) => ({
                  ...s,
                  lastSummary: `Subiendo ${content.title || content.fileName || 'PDF'} a Google Drive…`,
                }));
                await this.uploadBinaryFile(
                  pdfsId,
                  primaryDrivePdfName,
                  localPdf.blob,
                  'application/pdf',
                );
                this.clearPdfDirty(syncKey);
                uploadedPdfs += 1;
              } else if (localPdf.status === 'needs_permission') {
                needsPermissionPdfs.push(content.title || content.fileName || 'Documento PDF');
              }
            }
          }
        }
      }

      if (downloadedPdfs > 0) {
        this.pdfsUpdatedTick.update((v) => v + 1);
      }

      const summaryParts: string[] = [];
      if (uploadedLessons > 0) summaryParts.push(`${uploadedLessons} lección(es) subida(s)`);
      if (downloadedLessons > 0) summaryParts.push(`${downloadedLessons} lección(es) traída(s)`);
      if (deletedLessons > 0) summaryParts.push(`${deletedLessons} lección(es) eliminada(s)`);
      if (uploadedPdfs > 0) summaryParts.push(`${uploadedPdfs} PDF(s) subido(s)`);
      if (downloadedPdfs > 0) summaryParts.push(`${downloadedPdfs} PDF(s) traído(s)`);
      if (deletedPdfs > 0) summaryParts.push(`${deletedPdfs} PDF(s) eliminado(s)`);

      const permissionWarning =
        needsPermissionPdfs.length > 0
          ? `Para subir ${needsPermissionPdfs.join(', ')} a Google Drive, primero pulsa «Autorizar y abrir» sobre el documento en este equipo y vuelve a sincronizar.`
          : null;

      this.state.update((s) => ({
        ...s,
        syncing: false,
        lastSyncedAt: Date.now(),
        lastSummary:
          summaryParts.length > 0
            ? `Sincronizado: ${summaryParts.join(', ')}.`
            : 'Todo al día con Google Drive.',
        error: permissionWarning,
      }));
      this.persistSessionMeta();

      return {
        ok: true,
        uploadedLessons,
        downloadedLessons,
        uploadedPdfs,
        downloadedPdfs,
      };
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Ocurrió un problema al sincronizar con Google Drive.';
      this.state.update((s) => ({ ...s, syncing: false, error: msg }));
      return empty;
    }
  }

  /**
   * Downloads a Drive-hosted video file (.mp4 / .webm) using the user's OAuth token
   * so Nodaria's unified HTML5 video player can drive interactive pauses, notes & cross-links.
   */
  async fetchDriveVideoBlobUrl(driveFileId: string): Promise<{
    ok: boolean;
    objectUrl?: string;
    needsAuth?: boolean;
    error?: string;
  }> {
    if (!this.hasValidToken()) {
      return {
        ok: false,
        needsAuth: true,
        error: 'Conecta Google Drive para reproducir este video con pausas interactivas.',
      };
    }

    try {
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
        {
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
          },
        },
      );
      if (res.status === 401) {
        this.accessToken = null;
        return {
          ok: false,
          needsAuth: true,
          error: 'Tu sesión expiró. Vuelve a conectar Google Drive para reproducir el video.',
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          error:
            'No se pudo abrir este video en modo interactivo. Verifica permisos del archivo o cambia a «Vista simple».',
        };
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      return { ok: true, objectUrl };
    } catch {
      return {
        ok: false,
        error:
          'No se pudo descargar el video desde Google Drive. Puedes probar en «Vista simple».',
      };
    }
  }

  private async buildDriveLessonPayload(lesson: Lesson): Promise<DriveLessonPayload> {
    const graph = (await this.localDb.getGraph(lesson.id)) ?? { nodes: [], edges: [] };
    const relations = this.studyLink.getRelationsForLesson(lesson.id);
    return {
      format: 'nodaria-drive-lesson-v1',
      lessonId: lesson.id,
      updatedAt: lesson.updatedAt ?? new Date().toISOString(),
      lesson,
      graph,
      relations,
    };
  }

  private mergeRelations(lessonId: string, incoming: StudyRelation[]): void {
    const existing = this.studyLink.relations();
    const map = new Map<string, StudyRelation>(existing.map((r) => [r.id, r]));
    for (const rel of incoming) {
      if (rel.lessonId === lessonId) {
        map.set(rel.id, rel);
      }
    }
    this.studyLink.replaceAllRelations(Array.from(map.values()));
  }

  private async ensureGisLoaded(): Promise<void> {
    if (window.google?.accounts?.oauth2) return;
    if (this.gisLoadedPromise) return this.gisLoadedPromise;

    this.gisLoadedPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        this.gisLoadedPromise = null;
        reject(new Error('No se pudo cargar el servicio de inicio de sesión. Revisa tu conexión.'));
      };
      document.head.appendChild(script);
    });
    return this.gisLoadedPromise;
  }

  private requestOAuthToken(clientId: string, prompt: string): Promise<string | null> {
    return new Promise<string | null>((resolve, reject) => {
      const oauth2 = window.google?.accounts?.oauth2;
      if (!oauth2) {
        reject(new Error('El servicio de acceso a Google Drive no está disponible en este momento.'));
        return;
      }

      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: (resp: GoogleTokenResponse) => {
          this.ngZone.run(() => {
            if (resp.error || !resp.access_token) {
              reject(new Error(resp.error_description || 'Inicio de sesión cancelado.'));
              return;
            }
            this.accessToken = resp.access_token;
            const ttlSec = typeof resp.expires_in === 'number' ? resp.expires_in : 3500;
            this.tokenExpiresAt = Date.now() + ttlSec * 1000;
            resolve(resp.access_token);
          });
        },
        error_callback: (err) => {
          this.ngZone.run(() => {
            reject(
              new Error(
                err?.message || 'No se pudo abrir la ventana de inicio de sesión.',
              ),
            );
          });
        },
      });
      client.requestAccessToken({ prompt });
    });
  }

  private async fetchDriveUserAbout(
    token: string,
  ): Promise<{ email: string | null; displayName: string | null }> {
    try {
      const res = await fetch(
        'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)',
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) return { email: null, displayName: null };
      const data = (await res.json()) as {
        user?: { displayName?: string; emailAddress?: string };
      };
      return {
        email: data.user?.emailAddress ?? null,
        displayName: data.user?.displayName ?? null,
      };
    } catch {
      return { email: null, displayName: null };
    }
  }

  private async ensureNodariaFolder(): Promise<string> {
    if (this.nodariaFolderId) return this.nodariaFolderId;
    const q = `mimeType='application/vnd.google-apps.folder' and name='${NODARIA_FOLDER_NAME}' and trashed=false`;
    const found = await this.queryFiles(q);
    if (found.length > 0) {
      this.nodariaFolderId = found[0].id;
      return found[0].id;
    }
    const created = await this.createFolder(NODARIA_FOLDER_NAME);
    this.nodariaFolderId = created.id;
    return created.id;
  }

  private async ensurePdfsFolder(parentId: string): Promise<string> {
    if (this.pdfsFolderId) return this.pdfsFolderId;
    const q = `mimeType='application/vnd.google-apps.folder' and name='${NODARIA_PDFS_FOLDER_NAME}' and '${parentId}' in parents and trashed=false`;
    const found = await this.queryFiles(q);
    if (found.length > 0) {
      this.pdfsFolderId = found[0].id;
      return found[0].id;
    }
    const created = await this.createFolder(NODARIA_PDFS_FOLDER_NAME, parentId);
    this.pdfsFolderId = created.id;
    return created.id;
  }

  private async createFolder(name: string, parentId?: string): Promise<DriveFileMeta> {
    const res = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    if (!res.ok) throw new Error(`No se pudo crear la carpeta ${name} en Google Drive.`);
    return (await res.json()) as DriveFileMeta;
  }

  private async queryFiles(q: string): Promise<DriveFileMeta[]> {
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,modifiedTime)&pageSize=200`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!res.ok) throw new Error('No se pudo consultar la lista de archivos en Google Drive.');
    const data = (await res.json()) as { files?: DriveFileMeta[] };
    return data.files ?? [];
  }

  private async listFilesInFolder(folderId: string): Promise<DriveFileMeta[]> {
    return this.queryFiles(`'${folderId}' in parents and trashed=false`);
  }

  private async findFileInFolder(
    folderId: string,
    name: string,
  ): Promise<DriveFileMeta | null> {
    const safeName = name.replace(/'/g, "\\'");
    const list = await this.queryFiles(
      `'${folderId}' in parents and name='${safeName}' and trashed=false`,
    );
    return list[0] ?? null;
  }

  private async downloadJsonFile<T>(fileId: string): Promise<T | null> {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } },
    );
    if (!res.ok) return null;
    try {
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  private async downloadBinaryFile(fileId: string): Promise<Blob | null> {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } },
    );
    if (!res.ok) return null;
    return res.blob();
  }

  private async uploadJsonFile(
    folderId: string,
    fileName: string,
    data: unknown,
    existingFileId?: string,
  ): Promise<void> {
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    await this.uploadBinaryFile(folderId, fileName, blob, 'application/json', existingFileId);
  }

  /**
   * Direct on-demand download of a specific PDF from /Nodaria/pdfs into local storage.
   * Connects the user's personal cloud first if not signed in yet.
   */
  async downloadPdfForBlock(
    content: PdfDocumentContent,
  ): Promise<{ ok: boolean; error?: string }> {
    if (!this.hasValidToken()) {
      const connected = await this.connect(true);
      if (!connected) {
        return {
          ok: false,
          error:
            this.state().error ||
            'Conecta Google Drive para traer este documento PDF.',
        };
      }
    }

    try {
      const rootId = await this.ensureNodariaFolder();
      const pdfsId = await this.ensurePdfsFolder(rootId);
      const remotePdfFiles = await this.listFilesInFolder(pdfsId);
      const remotePdfByName = new Map<string, DriveFileMeta>(
        remotePdfFiles.map((f) => [f.name, f]),
      );

      const candidateNames = buildDrivePdfCandidateNames(content);
      const remotePdf = candidateNames
        .map((name) => remotePdfByName.get(name))
        .find((hit): hit is DriveFileMeta => !!hit);

      if (!remotePdf) {
        return {
          ok: false,
          error:
            'Este PDF todavía no se encuentra en Google Drive. En el equipo donde tienes el archivo, marca el PDF en Ajustes → Almacenamiento y sincronización y pulsa «Sincronizar ahora».',
        };
      }

      const blob = await this.downloadBinaryFile(remotePdf.id);
      if (!blob) {
        return {
          ok: false,
          error: 'No se pudo descargar el documento PDF desde Google Drive.',
        };
      }

      const file = new File([blob], content.fileName || candidateNames[0], {
        type: 'application/pdf',
      });
      await this.pdfStorage.saveFile(content.fileKey, file, content.pdfFingerprint);
      const syncKey = content.pdfFingerprint || content.fileKey;
      if (syncKey) {
        this.syncSettings.ensurePdfIncluded(syncKey);
      }
      this.pdfsUpdatedTick.update((v) => v + 1);
      return { ok: true };
    } catch {
      return {
        ok: false,
        error: 'Ocurrió un problema al descargar el PDF desde Google Drive.',
      };
    }
  }

  /**
   * Removes a lesson (and optionally its exclusive PDFs) ONLY from Google Drive,
   * keeping the lesson 100% intact locally in Nodaria and switching it to local-only
   * (NEVER records a lesson tombstone, so it won't be deleted locally!).
   */
  async removeLessonFromDriveOnly(
    lessonId: string,
    alsoRemoveExclusivePdfs = true,
  ): Promise<{ ok: boolean; deletedJson: boolean; deletedPdfs: number; error?: string }> {
    if (this.state().syncing) {
      return {
        ok: false,
        deletedJson: false,
        deletedPdfs: 0,
        error: 'Espera a que finalice la sincronización en curso.',
      };
    }

    if (!this.hasValidToken()) {
      const connected = await this.connect(true);
      if (!connected) {
        return {
          ok: false,
          deletedJson: false,
          deletedPdfs: 0,
          error: this.state().error || 'Conecta Google Drive para quitar esta lección de Drive.',
        };
      }
    }

    this.state.update((s) => ({ ...s, syncing: true, error: null }));
    let deletedJson = false;
    let deletedPdfs = 0;

    try {
      const allLessons = await this.localDb.getAllLessons();
      const targetLesson = allLessons.find((l) => l.id === lessonId) ?? null;

      // 1. Exclude this lesson from future Google Drive sync (keeping all other synced lessons intact)
      const curSettings = this.syncSettings.settings();
      if (curSettings.syncSelectionMode === 'auto_all') {
        const otherIds = allLessons.filter((l) => l.id !== lessonId).map((l) => l.id);
        this.syncSettings.updateSettings({
          syncSelectionMode: 'selective',
          selectedLessonIds: otherIds,
        });
      } else {
        this.syncSettings.removeLessonFromSelectedSync(lessonId);
      }

      // 2. Delete lesson-<id>.json in /Nodaria on Google Drive (NO tombstone!)
      const rootId = await this.ensureNodariaFolder();
      const remoteLesson = await this.findFileInFolder(rootId, `lesson-${lessonId}.json`);
      if (remoteLesson) {
        await this.deleteDriveFile(remoteLesson.id);
        deletedJson = true;
      }

      // 3. Optionally delete exclusive PDFs of this lesson from /Nodaria/pdfs on Google Drive
      if (alsoRemoveExclusivePdfs && targetLesson) {
        const otherSyncedLessons = allLessons.filter(
          (l) => l.id !== lessonId && this.syncSettings.shouldSyncLesson(l.id),
        );
        const sharedPdfNames = this.collectActivePdfNames(otherSyncedLessons);

        const pdfNamesToRemove: string[] = [];
        const syncKeysToUncheck: string[] = [];
        for (const block of targetLesson.blocks) {
          if (block.type !== 'pdf_document') continue;
          const c = block.contentJson as PdfDocumentContent;
          const candidates = buildDrivePdfCandidateNames(c);
          const stillUsedBySynced = candidates.some((name) => sharedPdfNames.has(name));
          if (!stillUsedBySynced) {
            for (const name of candidates) {
              if (!pdfNamesToRemove.includes(name)) pdfNamesToRemove.push(name);
            }
            const syncKey = c.pdfFingerprint || c.fileKey;
            if (syncKey && !syncKeysToUncheck.includes(syncKey)) {
              syncKeysToUncheck.push(syncKey);
            }
          }
        }

        if (syncKeysToUncheck.length > 0) {
          this.syncSettings.removePdfKeysFromSelectedSync(syncKeysToUncheck);
          for (const key of syncKeysToUncheck) {
            this.clearPdfDirty(key);
          }
        }

        if (pdfNamesToRemove.length > 0) {
          const pdfsId = await this.ensurePdfsFolder(rootId);
          const remotePdfFiles = await this.listFilesInFolder(pdfsId);
          const remotePdfByName = new Map<string, DriveFileMeta>(
            remotePdfFiles.map((f) => [f.name, f]),
          );
          for (const name of pdfNamesToRemove) {
            const hit = remotePdfByName.get(name);
            if (hit) {
              await this.deleteDriveFile(hit.id);
              deletedPdfs += 1;
            }
          }
        }
      }

      const parts: string[] = [];
      if (deletedJson) parts.push('lección quitada de Google Drive');
      if (deletedPdfs > 0) parts.push(`${deletedPdfs} PDF(s) quitado(s) de Drive`);

      this.state.update((s) => ({
        ...s,
        syncing: false,
        lastSyncedAt: Date.now(),
        lastSummary:
          parts.length > 0
            ? `${parts.join(' y ')} (conservada solo en este equipo).`
            : 'La lección quedó configurada solo en este equipo (no tenía copia en Drive).',
      }));
      this.persistSessionMeta();
      return { ok: true, deletedJson, deletedPdfs };
    } catch {
      const msg = 'No se pudo quitar la lección de Google Drive.';
      this.state.update((s) => ({ ...s, syncing: false, error: msg }));
      return { ok: false, deletedJson, deletedPdfs, error: msg };
    }
  }

  /**
   * Removes a single PDF copy from /Nodaria/pdfs on Google Drive while keeping it locally.
   */
  async removePdfFromDriveOnly(
    syncKey: string,
    candidateNames: string[],
    allKnownSyncKeys: string[],
  ): Promise<{ ok: boolean; deleted: boolean; error?: string }> {
    if (this.state().syncing) {
      return { ok: false, deleted: false, error: 'Espera a que finalice la sincronización en curso.' };
    }
    if (!this.hasValidToken()) {
      const connected = await this.connect(true);
      if (!connected) {
        return {
          ok: false,
          deleted: false,
          error: this.state().error || 'Conecta Google Drive para quitar este PDF de Drive.',
        };
      }
    }

    this.state.update((s) => ({ ...s, syncing: true, error: null }));
    let deleted = false;
    try {
      const cur = this.syncSettings.settings();
      if (cur.pdfSyncPolicy === 'auto_all') {
        this.syncSettings.updateSettings({
          pdfSyncPolicy: 'selective',
          selectedPdfKeys: allKnownSyncKeys.filter((k) => k !== syncKey),
        });
      } else {
        this.syncSettings.removePdfKeysFromSelectedSync([syncKey]);
      }
      this.clearPdfDirty(syncKey);

      const rootId = await this.ensureNodariaFolder();
      const pdfsId = await this.ensurePdfsFolder(rootId);
      const remotePdfFiles = await this.listFilesInFolder(pdfsId);
      const remotePdfByName = new Map<string, DriveFileMeta>(
        remotePdfFiles.map((f) => [f.name, f]),
      );
      for (const name of candidateNames) {
        const hit = remotePdfByName.get(name);
        if (hit) {
          await this.deleteDriveFile(hit.id);
          deleted = true;
        }
      }

      this.state.update((s) => ({
        ...s,
        syncing: false,
        lastSyncedAt: Date.now(),
        lastSummary: deleted
          ? 'PDF quitado de Google Drive (conservado en este equipo).'
          : 'PDF dejado solo en este equipo (no tenía copia en Drive).',
      }));
      this.persistSessionMeta();
      return { ok: true, deleted };
    } catch {
      const msg = 'No se pudo quitar el PDF de Google Drive.';
      this.state.update((s) => ({ ...s, syncing: false, error: msg }));
      return { ok: false, deleted, error: msg };
    }
  }

  /**
   * Immediately deletes a deleted lesson's JSON and orphaned PDFs from Google Drive
   * when Drive is already connected (never touches any file in the user's local folders).
   */
  async purgeDeletedLessonArtifactsNow(
    lessonId: string,
    orphanPdfFileNames: string[],
  ): Promise<{ deletedJson: boolean; deletedPdfs: number }> {
    if (!this.hasValidToken() || this.state().syncing) {
      return { deletedJson: false, deletedPdfs: 0 };
    }

    this.state.update((s) => ({ ...s, syncing: true, error: null }));
    let deletedJson = false;
    let deletedPdfs = 0;

    try {
      const rootId = await this.ensureNodariaFolder();
      const pdfsId = await this.ensurePdfsFolder(rootId);

      // 1. Delete lesson-<id>.json in /Nodaria
      const remoteLesson = await this.findFileInFolder(rootId, `lesson-${lessonId}.json`);
      if (remoteLesson) {
        await this.deleteDriveFile(remoteLesson.id);
        deletedJson = true;
      }

      // 2. Delete orphaned PDFs in /Nodaria/pdfs (only those NOT referenced by any remaining lesson)
      const remainingLessons = await this.localDb.getAllLessons();
      const activePdfNames = this.collectActivePdfNames(remainingLessons);
      const safeToDeletePdfs = orphanPdfFileNames.filter((name) => !activePdfNames.has(name));

      if (safeToDeletePdfs.length > 0) {
        const remotePdfFiles = await this.listFilesInFolder(pdfsId);
        const remotePdfByName = new Map<string, DriveFileMeta>(
          remotePdfFiles.map((f) => [f.name, f]),
        );
        for (const name of safeToDeletePdfs) {
          const hit = remotePdfByName.get(name);
          if (hit) {
            await this.deleteDriveFile(hit.id);
            deletedPdfs += 1;
          }
        }
      }

      // 3. Persist tombstones (lessons + deleted PDFs) to /Nodaria/tombstones.json
      const remoteTombFile = await this.findFileInFolder(rootId, TOMBSTONES_FILE_NAME);
      const remoteTombRaw = remoteTombFile
        ? await this.downloadJsonFile<Record<string, unknown>>(remoteTombFile.id)
        : null;
      const remoteParsed = this.parseTombstonesPayload(remoteTombRaw);

      const mergedLessons: Record<string, string> = {
        ...remoteParsed.lessons,
        ...this.syncSettings.getLessonTombstones(),
      };
      const mergedPdfs: Record<string, string> = {
        ...remoteParsed.pdfs,
        ...this.syncSettings.getDrivePdfTombstones(),
      };
      for (const activeName of activePdfNames) {
        delete mergedPdfs[activeName];
      }
      this.syncSettings.saveLessonTombstones(mergedLessons);
      this.syncSettings.saveDrivePdfTombstones(mergedPdfs);

      await this.uploadJsonFile(
        rootId,
        TOMBSTONES_FILE_NAME,
        this.serializeTombstonesPayload(mergedLessons, mergedPdfs),
        remoteTombFile?.id,
      );

      const summaryParts: string[] = [];
      if (deletedJson) summaryParts.push('lección eliminada');
      if (deletedPdfs > 0) summaryParts.push(`${deletedPdfs} PDF(s) eliminado(s)`);

      this.state.update((s) => ({
        ...s,
        syncing: false,
        lastSyncedAt: Date.now(),
        lastSummary:
          summaryParts.length > 0
            ? `Google Drive actualizado: ${summaryParts.join(' y ')}.`
            : 'Lección eliminada en Google Drive.',
      }));
      this.persistSessionMeta();
      return { deletedJson, deletedPdfs };
    } catch {
      this.state.update((s) => ({
        ...s,
        syncing: false,
        error:
          'Se eliminó en este equipo; los archivos de Google Drive se limpiarán en la próxima sincronización.',
      }));
      return { deletedJson, deletedPdfs };
    }
  }

  private collectActivePdfNames(lessons: Lesson[]): Set<string> {
    const names = new Set<string>();
    for (const lesson of lessons) {
      for (const block of lesson.blocks) {
        if (block.type !== 'pdf_document') continue;
        const c = block.contentJson as PdfDocumentContent;
        for (const name of buildDrivePdfCandidateNames(c)) {
          names.add(name);
        }
      }
    }
    return names;
  }

  private parseTombstonesPayload(raw: Record<string, unknown> | null): {
    lessons: Record<string, string>;
    pdfs: Record<string, string>;
  } {
    const lessons: Record<string, string> = {};
    const pdfs: Record<string, string> = {};
    if (!raw || typeof raw !== 'object') return { lessons, pdfs };

    for (const [k, v] of Object.entries(raw)) {
      if (k === DELETED_PDFS_KEY && v && typeof v === 'object') {
        for (const [pdfName, ts] of Object.entries(v as Record<string, unknown>)) {
          if (typeof ts === 'string') {
            pdfs[pdfName] = ts;
          }
        }
      } else if (typeof v === 'string') {
        lessons[k] = v;
      }
    }
    return { lessons, pdfs };
  }

  private serializeTombstonesPayload(
    lessons: Record<string, string>,
    pdfs: Record<string, string>,
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = { ...lessons };
    if (Object.keys(pdfs).length > 0) {
      payload[DELETED_PDFS_KEY] = pdfs;
    }
    return payload;
  }

  private async uploadBinaryFile(
    folderId: string,
    fileName: string,
    blob: Blob,
    mimeType: string,
    existingFileId?: string,
  ): Promise<void> {
    const metadata = existingFileId
      ? { name: fileName, mimeType }
      : { name: fileName, mimeType, parents: [folderId] };

    // Google Drive multipart upload is officially intended for files <= 5 MB.
    // Use resumable upload for larger files (e.g., 48 MB–200 MB PDFs) for reliability.
    const FOUR_MB = 4 * 1024 * 1024;
    if (blob.size > FOUR_MB) {
      const initUrl = existingFileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=resumable`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';

      const initRes = await fetch(initUrl, {
        method: existingFileId ? 'PATCH' : 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(blob.size),
        },
        body: JSON.stringify(metadata),
      });

      const uploadUrl = initRes.headers.get('Location');
      if (!initRes.ok || !uploadUrl) {
        throw new Error(`No se pudo iniciar la subida de ${fileName} a Google Drive.`);
      }

      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
        },
        body: blob,
      });

      if (!putRes.ok) {
        throw new Error(`No se pudo subir ${fileName} a Google Drive.`);
      }
      return;
    }

    const form = new FormData();
    form.append(
      'metadata',
      new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
    );
    form.append('file', blob);

    const url = existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    const res = await fetch(url, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: { Authorization: `Bearer ${this.accessToken}` },
      body: form,
    });
    if (!res.ok) {
      throw new Error(`No se pudo subir ${fileName} a Google Drive.`);
    }
  }

  private async deleteDriveFile(fileId: string): Promise<void> {
    await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
  }

  private persistSessionMeta(): void {
    const s = this.state();
    try {
      localStorage.setItem(
        DRIVE_SESSION_KEY,
        JSON.stringify({
          email: s.email,
          displayName: s.displayName,
          lastSyncedAt: s.lastSyncedAt,
        }),
      );
    } catch {
      // Ignore
    }
  }

  private persistTokenInSession(): void {
    try {
      if (this.accessToken && this.tokenExpiresAt > Date.now()) {
        sessionStorage.setItem(
          DRIVE_TOKEN_SESSION_KEY,
          JSON.stringify({
            accessToken: this.accessToken,
            tokenExpiresAt: this.tokenExpiresAt,
          }),
        );
      }
    } catch {
      // Ignore
    }
  }

  private restoreSessionMeta(): void {
    try {
      const raw = localStorage.getItem(DRIVE_SESSION_KEY);
      const parsed = raw
        ? (JSON.parse(raw) as {
            email?: string | null;
            displayName?: string | null;
            lastSyncedAt?: number | null;
          })
        : null;

      let restoredConnected = false;
      try {
        const tokenRaw = sessionStorage.getItem(DRIVE_TOKEN_SESSION_KEY);
        if (tokenRaw) {
          const t = JSON.parse(tokenRaw) as {
            accessToken?: string;
            tokenExpiresAt?: number;
          };
          if (
            typeof t.accessToken === 'string' &&
            typeof t.tokenExpiresAt === 'number' &&
            Date.now() < t.tokenExpiresAt - 15_000
          ) {
            this.accessToken = t.accessToken;
            this.tokenExpiresAt = t.tokenExpiresAt;
            restoredConnected = true;
          } else {
            sessionStorage.removeItem(DRIVE_TOKEN_SESSION_KEY);
          }
        }
      } catch {
        // Ignore sessionStorage errors
      }

      if (parsed || restoredConnected) {
        this.state.update((s) => ({
          ...s,
          connected: restoredConnected,
          email: parsed?.email ?? s.email,
          displayName: parsed?.displayName ?? s.displayName,
          lastSyncedAt: parsed?.lastSyncedAt ?? s.lastSyncedAt,
        }));
      }
    } catch {
      // Ignore
    }
  }
}
