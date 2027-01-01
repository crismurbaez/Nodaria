import { HttpClient, HttpParams } from '@angular/common/http';
import { effect, inject, Injectable, signal, untracked } from '@angular/core';
import { firstValueFrom, from, Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { StudyLinkService } from '../services/study-link.service';
import {
  CreatePdfAnnotationPayload,
  CreateRichTextAnnotationPayload,
  CreateVideoAnnotationPayload,
  TextAnnotation,
  UpdateAnnotationPayload,
} from '../models/annotation.model';
import {
  CreateBlockPayload,
  LessonBlock,
  PdfDocumentContent,
  UpdateBlockPayload,
} from '../models/block.model';
import {
  CheckpointAttemptPayload,
  CheckpointAttemptResponse,
  CreateCheckpointPayload,
  UpdateCheckpointPayload,
  VideoCheckpoint,
} from '../models/checkpoint.model';
import {
  ConceptEdge,
  ConceptNode,
  CreateEdgePayload,
  CreateNodePayload,
  LessonGraph,
  UpdateEdgePayload,
  UpdateNodePayload,
} from '../models/graph.model';
import {
  CreateLessonPayload,
  Lesson,
  LessonSummary,
  UpdateLessonPayload,
} from '../models/lesson.model';
import { MascotMode, UserPreference } from '../models/user-preference.model';
import {
  buildDrivePdfCandidateNames,
  GoogleDriveSyncService,
} from './google-drive-sync.service';
import { LocalNodariaDbService, OutboxEntry } from './local-nodaria-db.service';
import {
  NodariaBackupBundle,
  NodariaStorageRepository,
  SyncState,
} from './nodaria-storage.repository';
import { SyncSettingsService } from './sync-settings.service';

/**
 * Phase 1 Hybrid Local-First Storage Repository:
 * - Always caches lessons, annotations, concept graphs & preferences locally in IndexedDB.
 * - Supports 100% local zero-server mode (`local_only`) AND connected mode (`cloud_sync`).
 * - Coalesces rapid edits (drag nodes, resize free texts, color tweaks) into batched sync calls
 *   so server traffic drops dramatically while preserving instant 0ms responsiveness & offline continuity.
 * - Respects user sync scope (`auto_all` vs `selective` per lesson).
 */
@Injectable({ providedIn: 'root' })
export class HybridStorageRepository implements NodariaStorageRepository {
  private readonly http = inject(HttpClient);
  private readonly localDb = inject(LocalNodariaDbService);
  private readonly syncSettings = inject(SyncSettingsService);
  private readonly driveSync = inject(GoogleDriveSyncService);
  private readonly studyLink = inject(StudyLinkService);
  private readonly apiUrl = environment.apiUrl;

  readonly syncState = signal<SyncState>({
    status:
      this.syncSettings.settings().storageMode === 'local_only' ? 'local_only' : 'idle',
    pendingCount: 0,
    lastSyncedAt: null,
    lastError: null,
  });

  /** True while local edits are queued to auto-sync to Google Drive after the short debounce. */
  readonly drivePendingSync = signal(false);

  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private resyncRequestedWhileFlushing = false;
  private lastRelationsMutatedTick = 0;

  constructor() {
    void this.refreshPendingCount();

    // Auto-sync whenever direct cross-link relations (PDF <-> Video) are added/edited/removed
    effect(
      () => {
        const ev = this.studyLink.relationsMutated();
        if (!ev || ev.tick === this.lastRelationsMutatedTick) return;
        this.lastRelationsMutatedTick = ev.tick;
        untracked(() => {
          void this.touchLessonUpdatedAt(ev.lessonId).then(() => {
            this.notifyDriveChange(ev.lessonId);
          });
        });
      },
      { allowSignalWrites: true },
    );

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        const mode = this.syncSettings.settings().storageMode;
        if (mode === 'cloud_sync' || mode === 'google_drive') {
          void this.flushPendingChanges();
        }
      });
      window.addEventListener('offline', () => {
        const mode = this.syncSettings.settings().storageMode;
        if (mode === 'cloud_sync' || mode === 'google_drive') {
          this.syncState.update((s) => ({ ...s, status: 'offline' }));
        }
      });
    }
  }

  private isLocalOnly(): boolean {
    if (!this.apiUrl) return true;
    const mode = this.syncSettings.settings().storageMode;
    return mode === 'local_only' || mode === 'google_drive';
  }

  private isGoogleDriveMode(): boolean {
    return this.syncSettings.settings().storageMode === 'google_drive';
  }

  private makeLocalId(prefix: string): string {
    return `loc-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private isLocalId(id: string): boolean {
    return id.startsWith('loc-') || id.startsWith('local-');
  }

  // --- Public Sync Controls ---
  async refreshPendingCount(): Promise<void> {
    const outbox = await this.localDb.getAllOutbox();
    const mode = this.syncSettings.settings().storageMode;
    if (mode === 'google_drive') {
      const ds = this.driveSync.state();
      const hasPending = this.drivePendingSync();
      this.syncState.update((cur) => ({
        ...cur,
        pendingCount: hasPending ? 1 : 0,
        lastSyncedAt: ds.lastSyncedAt ?? cur.lastSyncedAt,
        lastError: ds.error,
        status: ds.syncing
          ? 'syncing'
          : typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline'
            : ds.error
              ? 'error'
              : hasPending
                ? 'pending'
                : ds.connected
                  ? 'idle'
                  : 'pending',
      }));
      return;
    }

    this.syncState.update((cur) => ({
      ...cur,
      pendingCount: outbox.length,
      status:
        mode === 'local_only'
          ? 'local_only'
          : typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline'
            : outbox.length > 0
              ? 'pending'
              : cur.status === 'error'
                ? 'error'
                : 'idle',
    }));
  }

  /**
   * Notifies that a PDF file was modified & saved locally so Google Drive auto-uploads the new version.
   */
  notifyPdfModifiedForDrive(lessonId: string | null | undefined, syncKey: string | null | undefined): void {
    if (syncKey) {
      this.driveSync.markPdfDirty(syncKey);
    }
    void this.touchLessonUpdatedAt(lessonId).then(() => {
      this.notifyDriveChange(lessonId);
    });
  }

  private async touchLessonUpdatedAt(lessonId: string | null | undefined): Promise<void> {
    if (!lessonId) return;
    const lesson = await this.localDb.getLessonByIdOrSlug(lessonId);
    if (!lesson) return;
    await this.localDb.putLesson({
      ...lesson,
      updatedAt: new Date().toISOString(),
    });
  }

  private notifyDriveChange(lessonId: string | null | undefined): void {
    if (!this.isGoogleDriveMode()) return;
    if (lessonId && !this.syncSettings.shouldSyncLesson(lessonId)) return;
    this.drivePendingSync.set(true);
    this.scheduleFlush();
  }

  scheduleFlush(): void {
    if (this.isGoogleDriveMode()) {
      if (!this.driveSync.hasValidToken()) {
        void this.refreshPendingCount();
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        this.drivePendingSync.set(true);
        void this.refreshPendingCount();
        return;
      }
      this.drivePendingSync.set(true);
      void this.refreshPendingCount();
      if (this.flushing || this.driveSync.state().syncing) {
        // Queue one more pass as soon as the current sync completes so zero edits are dropped!
        this.resyncRequestedWhileFlushing = true;
        return;
      }
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flushPendingChanges();
      }, 2500);
      return;
    }
    if (this.isLocalOnly()) {
      void this.refreshPendingCount();
      return;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }
    const delay = this.syncSettings.settings().batchDelayMs;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushPendingChanges();
    }, delay);
  }

  async flushPendingChanges(interactive = false): Promise<void> {
    if (this.isGoogleDriveMode()) {
      if (this.flushing) {
        this.resyncRequestedWhileFlushing = true;
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        this.syncState.update((s) => ({ ...s, status: 'offline' }));
        return;
      }
      this.flushing = true;
      this.resyncRequestedWhileFlushing = false;
      this.syncState.update((s) => ({ ...s, status: 'syncing', lastError: null }));
      try {
        const res = await this.driveSync.syncNow(interactive);
        if (res.ok) {
          this.drivePendingSync.set(false);
        }
      } finally {
        this.flushing = false;
        await this.refreshPendingCount();
        if (this.resyncRequestedWhileFlushing) {
          this.resyncRequestedWhileFlushing = false;
          this.scheduleFlush();
        }
      }
      return;
    }

    if (this.flushing || this.isLocalOnly()) {
      await this.refreshPendingCount();
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.syncState.update((s) => ({ ...s, status: 'offline' }));
      return;
    }

    const entries = await this.localDb.getAllOutbox();
    if (entries.length === 0) {
      this.syncState.update((s) => ({
        ...s,
        status: 'idle',
        pendingCount: 0,
        lastError: null,
      }));
      return;
    }

    this.flushing = true;
    this.syncState.update((s) => ({
      ...s,
      status: 'syncing',
      pendingCount: entries.length,
      lastError: null,
    }));

    let failed = 0;
    for (const entry of entries) {
      if (this.isLocalId(entry.targetId)) {
        await this.localDb.removeOutbox(entry.coalesceKey);
        continue;
      }
      if (entry.lessonId && !this.syncSettings.shouldSyncLesson(entry.lessonId)) {
        continue;
      }
      try {
        await this.dispatchOutboxEntry(entry);
        await this.localDb.removeOutbox(entry.coalesceKey);
      } catch {
        failed += 1;
      }
    }

    this.flushing = false;
    const remaining = await this.localDb.getAllOutbox();
    this.syncState.set({
      status:
        failed > 0
          ? typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline'
            : 'error'
          : remaining.length > 0
            ? 'pending'
            : 'idle',
      pendingCount: remaining.length,
      lastSyncedAt: failed === 0 ? Date.now() : this.syncState().lastSyncedAt,
      lastError:
        failed > 0
          ? 'Algunos cambios quedaron guardados en este equipo y se reintentarán al recuperar conexión.'
          : null,
    });
  }

  private async dispatchOutboxEntry(entry: OutboxEntry): Promise<void> {
    switch (entry.kind) {
      case 'update_lesson':
        await firstValueFrom(
          this.http.patch(`${this.apiUrl}/lessons/${entry.targetId}`, entry.payload),
        );
        return;
      case 'update_block':
        await firstValueFrom(
          this.http.patch(`${this.apiUrl}/blocks/${entry.targetId}`, entry.payload),
        );
        return;
      case 'reorder_blocks':
        await firstValueFrom(
          this.http.patch(`${this.apiUrl}/lessons/${entry.targetId}/blocks/reorder`, entry.payload),
        );
        return;
      case 'update_annotation':
        await firstValueFrom(
          this.http.patch(`${this.apiUrl}/annotations/${entry.targetId}`, entry.payload),
        );
        return;
      case 'update_node':
        await firstValueFrom(
          this.http.patch(`${this.apiUrl}/nodes/${entry.targetId}`, entry.payload),
        );
        return;
      case 'update_edge':
        await firstValueFrom(
          this.http.patch(`${this.apiUrl}/edges/${entry.targetId}`, entry.payload),
        );
        return;
      case 'update_mascot':
        await firstValueFrom(this.http.patch(`${this.apiUrl}/preferences`, entry.payload));
        return;
    }
  }

  async exportBackup(): Promise<NodariaBackupBundle> {
    return this.localDb.exportFullBackup();
  }

  async importBackup(bundle: NodariaBackupBundle): Promise<number> {
    const count = await this.localDb.importFullBackup(bundle);
    await this.refreshPendingCount();
    return count;
  }

  // --- Lessons ---
  listLessons(): Observable<LessonSummary[]> {
    return from(this.listLessonsAsync());
  }

  private async listLessonsAsync(): Promise<LessonSummary[]> {
    if (this.isLocalOnly()) {
      return this.localDb.listLessonSummaries();
    }
    try {
      const remote = await firstValueFrom(
        this.http.get<LessonSummary[]>(`${this.apiUrl}/lessons`),
      );
      await this.localDb.syncLessonSummariesCache(remote);
      // Include any purely local lessons created offline / in local mode
      const localAll = await this.localDb.listLessonSummaries();
      const remoteIds = new Set(remote.map((r) => r.id));
      const localOnlyExtras = localAll.filter((l) => this.isLocalId(l.id) && !remoteIds.has(l.id));
      this.markOnlineIdle();
      return [...localOnlyExtras, ...remote];
    } catch {
      this.markOffline();
      return this.localDb.listLessonSummaries();
    }
  }

  getLesson(idOrSlug: string): Observable<Lesson> {
    return from(this.getLessonAsync(idOrSlug));
  }

  private async getLessonAsync(idOrSlug: string): Promise<Lesson> {
    if (this.isLocalOnly() || this.isLocalId(idOrSlug)) {
      const cached = await this.localDb.getLessonByIdOrSlug(idOrSlug);
      if (cached) return cached;
      throw new Error('Lección no encontrada en el almacenamiento local.');
    }

    try {
      // Flush any pending local edits before fetching to avoid stale overwrite
      if (this.syncState().pendingCount > 0) {
        await this.flushPendingChanges();
      }
      const remote = await firstValueFrom(
        this.http.get<Lesson>(`${this.apiUrl}/lessons/${encodeURIComponent(idOrSlug)}`),
      );
      await this.localDb.putLesson(remote);
      this.markOnlineIdle();
      return remote;
    } catch (err) {
      const cached = await this.localDb.getLessonByIdOrSlug(idOrSlug);
      if (cached) {
        this.markOffline();
        return cached;
      }
      throw err;
    }
  }

  createLesson(payload: CreateLessonPayload): Observable<Lesson> {
    return from(this.createLessonAsync(payload));
  }

  private async createLessonAsync(payload: CreateLessonPayload): Promise<Lesson> {
    const createLocal = async (): Promise<Lesson> => {
      const now = new Date().toISOString();
      const id = this.makeLocalId('lesson');
      const slug =
        payload.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || id;
      const lesson: Lesson = {
        id,
        title: payload.title,
        slug: `${slug}-${Date.now().toString(36)}`,
        bookTitle: payload.bookTitle ?? null,
        chapterOrder: payload.chapterOrder ?? null,
        description: payload.description ?? null,
        createdAt: now,
        updatedAt: now,
        blocks: [],
      };
      await this.localDb.putLesson(lesson);
      await this.localDb.putGraph(id, { nodes: [], edges: [] });
      this.syncSettings.ensureLessonIncludedIfAuto(id);
      this.notifyDriveChange(id);
      return lesson;
    };

    if (this.isLocalOnly()) {
      return createLocal();
    }

    try {
      const created = await firstValueFrom(
        this.http.post<Lesson>(`${this.apiUrl}/lessons`, payload),
      );
      await this.localDb.putLesson(created);
      this.syncSettings.ensureLessonIncludedIfAuto(created.id);
      this.markOnlineIdle();
      return created;
    } catch {
      this.markOffline();
      return createLocal();
    }
  }

  updateLesson(id: string, payload: UpdateLessonPayload): Observable<LessonSummary> {
    return from(this.updateLessonAsync(id, payload));
  }

  private async updateLessonAsync(
    id: string,
    payload: UpdateLessonPayload,
  ): Promise<LessonSummary> {
    const existing = await this.localDb.getLessonByIdOrSlug(id);
    const now = new Date().toISOString();
    const updatedLesson: Lesson | null = existing
      ? {
          ...existing,
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.bookTitle !== undefined ? { bookTitle: payload.bookTitle } : {}),
          ...(payload.chapterOrder !== undefined ? { chapterOrder: payload.chapterOrder } : {}),
          ...(payload.description !== undefined ? { description: payload.description } : {}),
          updatedAt: now,
        }
      : null;

    if (updatedLesson) {
      await this.localDb.putLesson(updatedLesson);
      this.notifyDriveChange(id);
    }

    if (!this.isLocalOnly() && !this.isLocalId(id) && this.syncSettings.shouldSyncLesson(id)) {
      await this.localDb.enqueueOutbox({
        coalesceKey: `lesson:${id}`,
        kind: 'update_lesson',
        targetId: id,
        lessonId: id,
        payload: payload as unknown as Record<string, unknown>,
        updatedAt: Date.now(),
      });
      await this.refreshPendingCount();
      this.scheduleFlush();
    }

    if (updatedLesson) {
      return {
        id: updatedLesson.id,
        title: updatedLesson.title,
        slug: updatedLesson.slug,
        bookTitle: updatedLesson.bookTitle ?? null,
        chapterOrder: updatedLesson.chapterOrder ?? null,
        description: updatedLesson.description ?? null,
        createdAt: updatedLesson.createdAt,
        updatedAt: updatedLesson.updatedAt,
      };
    }

    return firstValueFrom(this.http.patch<LessonSummary>(`${this.apiUrl}/lessons/${id}`, payload));
  }

  deleteLesson(id: string): Observable<void> {
    return from(this.deleteLessonAsync(id));
  }

  private async deleteLessonAsync(id: string): Promise<void> {
    const lessonToDelete = await this.localDb.getLessonByIdOrSlug(id);
    const allLessons = await this.localDb.getAllLessons();

    // Collect PDF filenames still referenced by ANY other remaining lesson so shared PDFs are never purged from Drive
    const activePdfNamesInOtherLessons = new Set<string>();
    for (const other of allLessons) {
      if (other.id === id) continue;
      for (const block of other.blocks) {
        if (block.type !== 'pdf_document') continue;
        const c = block.contentJson as PdfDocumentContent;
        for (const name of buildDrivePdfCandidateNames(c)) {
          activePdfNamesInOtherLessons.add(name);
        }
      }
    }

    const orphanPdfNames: string[] = [];
    const orphanSyncKeys: string[] = [];
    if (lessonToDelete) {
      for (const block of lessonToDelete.blocks) {
        if (block.type !== 'pdf_document') continue;
        const c = block.contentJson as PdfDocumentContent;
        const candidates = buildDrivePdfCandidateNames(c);
        const stillUsedElsewhere = candidates.some((name) => activePdfNamesInOtherLessons.has(name));
        if (!stillUsedElsewhere) {
          for (const name of candidates) {
            if (!orphanPdfNames.includes(name)) orphanPdfNames.push(name);
          }
          const syncKey = c.pdfFingerprint || c.fileKey;
          if (syncKey && !orphanSyncKeys.includes(syncKey)) {
            orphanSyncKeys.push(syncKey);
          }
        }
      }
    }

    this.syncSettings.recordLessonTombstone(id);
    this.syncSettings.removeLessonFromSelectedSync(id);
    if (orphanPdfNames.length > 0) {
      this.syncSettings.recordDrivePdfTombstones(orphanPdfNames);
    }
    if (orphanSyncKeys.length > 0) {
      this.syncSettings.removePdfKeysFromSelectedSync(orphanSyncKeys);
    }

    await this.localDb.deleteLesson(id);
    await this.localDb.clearOutboxForLesson(id);

    if (this.isGoogleDriveMode()) {
      if (this.driveSync.hasValidToken()) {
        // Purge JSON + orphaned PDFs from Google Drive immediately (never touches user's local folder)
        void this.driveSync
          .purgeDeletedLessonArtifactsNow(id, orphanPdfNames)
          .finally(() => void this.refreshPendingCount());
      } else {
        this.scheduleFlush();
        await this.refreshPendingCount();
      }
      return;
    }
    if (this.isLocalOnly() || this.isLocalId(id) || !this.syncSettings.shouldSyncLesson(id)) {
      await this.refreshPendingCount();
      return;
    }
    try {
      await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/lessons/${id}`));
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
  }

  // --- Blocks ---
  createBlock(lessonId: string, payload: CreateBlockPayload): Observable<LessonBlock> {
    return from(this.createBlockAsync(lessonId, payload));
  }

  private async createBlockAsync(
    lessonId: string,
    payload: CreateBlockPayload,
  ): Promise<LessonBlock> {
    const createLocal = async (): Promise<LessonBlock> => {
      const lesson = await this.localDb.getLessonByIdOrSlug(lessonId);
      const maxPos = lesson
        ? lesson.blocks.reduce((m, b) => Math.max(m, b.position), 0)
        : 0;
      const now = new Date().toISOString();
      const block: LessonBlock = {
        id: this.makeLocalId('block'),
        lessonId,
        position: payload.position ?? maxPos + 10,
        type: payload.type,
        contentJson: payload.contentJson,
        createdAt: now,
        updatedAt: now,
        checkpoints: [],
        annotations: [],
      };
      if (lesson) {
        await this.localDb.putLesson({
          ...lesson,
          blocks: [...lesson.blocks, block],
          updatedAt: now,
        });
      }
      // Also reconnect orphaned concept nodes locally when matching PDF fingerprint
      if (payload.type === 'pdf_document') {
        const fp = (payload.contentJson as PdfDocumentContent).pdfFingerprint;
        if (fp) {
          const graph = await this.localDb.getGraph(lessonId);
          if (graph) {
            const nextNodes = graph.nodes.map((n) =>
              n.sourceBlockId === null &&
              (n.sourcePdfFingerprint === fp ||
                (n.sourcePdfFingerprint === null && n.sourcePageNumber !== null))
                ? { ...n, sourceBlockId: block.id, sourcePdfFingerprint: fp }
                : n,
            );
            await this.localDb.putGraph(lessonId, { ...graph, nodes: nextNodes });
          }
        }
      }
      this.notifyDriveChange(lessonId);
      return block;
    };

    if (
      this.isLocalOnly() ||
      this.isLocalId(lessonId) ||
      !this.syncSettings.shouldSyncLesson(lessonId)
    ) {
      return createLocal();
    }

    try {
      const created = await firstValueFrom(
        this.http.post<LessonBlock>(`${this.apiUrl}/lessons/${lessonId}/blocks`, payload),
      );
      const lesson = await this.localDb.getLessonByIdOrSlug(lessonId);
      if (lesson) {
        await this.localDb.putLesson({
          ...lesson,
          blocks: [...lesson.blocks.filter((b) => b.id !== created.id), created],
        });
      }
      this.markOnlineIdle();
      return created;
    } catch {
      this.markOffline();
      return createLocal();
    }
  }

  updateBlock(blockId: string, payload: UpdateBlockPayload): Observable<LessonBlock> {
    return from(this.updateBlockAsync(blockId, payload));
  }

  private async updateBlockAsync(
    blockId: string,
    payload: UpdateBlockPayload,
  ): Promise<LessonBlock> {
    const found = await this.findBlockInLocalLessons(blockId);
    const now = new Date().toISOString();

    if (found) {
      const updatedBlock: LessonBlock = {
        ...found.block,
        ...(payload.position !== undefined ? { position: payload.position } : {}),
        ...(payload.contentJson !== undefined ? { contentJson: payload.contentJson } : {}),
        updatedAt: now,
      };
      await this.localDb.putLesson({
        ...found.lesson,
        blocks: found.lesson.blocks.map((b) => (b.id === blockId ? updatedBlock : b)),
        updatedAt: now,
      });
      this.notifyDriveChange(found.lesson.id);

      if (
        !this.isLocalOnly() &&
        !this.isLocalId(blockId) &&
        this.syncSettings.shouldSyncLesson(found.lesson.id)
      ) {
        await this.localDb.enqueueOutbox({
          coalesceKey: `block:${blockId}`,
          kind: 'update_block',
          targetId: blockId,
          lessonId: found.lesson.id,
          payload: payload as unknown as Record<string, unknown>,
          updatedAt: Date.now(),
        });
        await this.refreshPendingCount();
        this.scheduleFlush();
      }
      return updatedBlock;
    }

    return firstValueFrom(this.http.patch<LessonBlock>(`${this.apiUrl}/blocks/${blockId}`, payload));
  }

  reorderBlocks(lessonId: string, orderedBlockIds: string[]): Observable<LessonBlock[]> {
    return from(this.reorderBlocksAsync(lessonId, orderedBlockIds));
  }

  private async reorderBlocksAsync(
    lessonId: string,
    orderedBlockIds: string[],
  ): Promise<LessonBlock[]> {
    const lesson = await this.localDb.getLessonByIdOrSlug(lessonId);
    if (lesson) {
      const byId = new Map(lesson.blocks.map((b) => [b.id, b]));
      const reordered: LessonBlock[] = orderedBlockIds
        .map((id, idx) => {
          const b = byId.get(id);
          return b ? { ...b, position: (idx + 1) * 10 } : null;
        })
        .filter((b): b is LessonBlock => b !== null);
      await this.localDb.putLesson({
        ...lesson,
        blocks: reordered,
        updatedAt: new Date().toISOString(),
      });
      this.notifyDriveChange(lessonId);

      if (
        !this.isLocalOnly() &&
        !this.isLocalId(lessonId) &&
        this.syncSettings.shouldSyncLesson(lessonId)
      ) {
        await this.localDb.enqueueOutbox({
          coalesceKey: `reorder:${lessonId}`,
          kind: 'reorder_blocks',
          targetId: lessonId,
          lessonId,
          payload: { orderedBlockIds },
          updatedAt: Date.now(),
        });
        await this.refreshPendingCount();
        this.scheduleFlush();
      }
      return reordered;
    }

    return firstValueFrom(
      this.http.patch<LessonBlock[]>(`${this.apiUrl}/lessons/${lessonId}/blocks/reorder`, {
        orderedBlockIds,
      }),
    );
  }

  deleteBlock(blockId: string): Observable<void> {
    return from(this.deleteBlockAsync(blockId));
  }

  private async deleteBlockAsync(blockId: string): Promise<void> {
    const found = await this.findBlockInLocalLessons(blockId);
    if (found) {
      await this.localDb.putLesson({
        ...found.lesson,
        blocks: found.lesson.blocks.filter((b) => b.id !== blockId),
        updatedAt: new Date().toISOString(),
      });
      // Detach nodes pointing to this block locally (keeping ghost origins!)
      const graph = await this.localDb.getGraph(found.lesson.id);
      if (graph) {
        const nextNodes = graph.nodes.map((n) =>
          n.sourceBlockId === blockId ? { ...n, sourceBlockId: null } : n,
        );
        await this.localDb.putGraph(found.lesson.id, { ...graph, nodes: nextNodes });
      }
      this.notifyDriveChange(found.lesson.id);
    }

    if (
      this.isLocalOnly() ||
      this.isLocalId(blockId) ||
      (found && !this.syncSettings.shouldSyncLesson(found.lesson.id))
    ) {
      return;
    }

    try {
      await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/blocks/${blockId}`));
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
  }

  // --- Checkpoints ---
  listCheckpoints(blockId: string): Observable<VideoCheckpoint[]> {
    return from(this.listCheckpointsAsync(blockId));
  }

  private async listCheckpointsAsync(blockId: string): Promise<VideoCheckpoint[]> {
    if (this.isLocalOnly() || this.isLocalId(blockId)) {
      const found = await this.findBlockInLocalLessons(blockId);
      return found?.block.checkpoints ?? [];
    }
    try {
      const remote = await firstValueFrom(
        this.http.get<VideoCheckpoint[]>(`${this.apiUrl}/blocks/${blockId}/checkpoints`),
      );
      this.markOnlineIdle();
      return remote;
    } catch {
      this.markOffline();
      const found = await this.findBlockInLocalLessons(blockId);
      return found?.block.checkpoints ?? [];
    }
  }

  createCheckpoint(
    blockId: string,
    payload: CreateCheckpointPayload,
  ): Observable<VideoCheckpoint> {
    return from(this.createCheckpointAsync(blockId, payload));
  }

  private async createCheckpointAsync(
    blockId: string,
    payload: CreateCheckpointPayload,
  ): Promise<VideoCheckpoint> {
    const found = await this.findBlockInLocalLessons(blockId);
    const createLocal = async (): Promise<VideoCheckpoint> => {
      const cp: VideoCheckpoint = {
        id: this.makeLocalId('cp'),
        blockId,
        timestampSec: payload.timestampSec,
        questionType: payload.questionType,
        prompt: payload.prompt,
        options: payload.options,
        correctOptionIndex: payload.correctOptionIndex,
        referenceAnswer: payload.referenceAnswer ?? undefined,
        explanation: payload.explanation ?? undefined,
        createdAt: new Date().toISOString(),
      };
      if (found) {
        const nextBlock: LessonBlock = {
          ...found.block,
          checkpoints: [...(found.block.checkpoints ?? []), cp],
        };
        await this.localDb.putLesson({
          ...found.lesson,
          blocks: found.lesson.blocks.map((b) => (b.id === blockId ? nextBlock : b)),
          updatedAt: new Date().toISOString(),
        });
        this.notifyDriveChange(found.lesson.id);
      }
      return cp;
    };

    if (
      this.isLocalOnly() ||
      this.isLocalId(blockId) ||
      (found && !this.syncSettings.shouldSyncLesson(found.lesson.id))
    ) {
      return createLocal();
    }

    try {
      const created = await firstValueFrom(
        this.http.post<VideoCheckpoint>(`${this.apiUrl}/blocks/${blockId}/checkpoints`, payload),
      );
      if (found) {
        const nextBlock: LessonBlock = {
          ...found.block,
          checkpoints: [...(found.block.checkpoints ?? []), created],
        };
        await this.localDb.putLesson({
          ...found.lesson,
          blocks: found.lesson.blocks.map((b) => (b.id === blockId ? nextBlock : b)),
        });
      }
      this.markOnlineIdle();
      return created;
    } catch {
      this.markOffline();
      return createLocal();
    }
  }

  updateCheckpoint(
    checkpointId: string,
    payload: UpdateCheckpointPayload,
  ): Observable<VideoCheckpoint> {
    return from(this.updateCheckpointAsync(checkpointId, payload));
  }

  private async updateCheckpointAsync(
    checkpointId: string,
    payload: UpdateCheckpointPayload,
  ): Promise<VideoCheckpoint> {
    const lessons = await this.localDb.getAllLessons();
    let ownerLesson: Lesson | null = null;
    let ownerBlock: LessonBlock | null = null;
    let existingCp: VideoCheckpoint | null = null;

    for (const lesson of lessons) {
      for (const block of lesson.blocks) {
        const cp = (block.checkpoints ?? []).find((c) => c.id === checkpointId);
        if (cp) {
          ownerLesson = lesson;
          ownerBlock = block;
          existingCp = cp;
          break;
        }
      }
      if (existingCp) break;
    }

    const applyLocal = async (saved?: VideoCheckpoint): Promise<VideoCheckpoint> => {
      const updated: VideoCheckpoint = saved ?? {
        ...(existingCp ?? {
          id: checkpointId,
          blockId: ownerBlock?.id ?? '',
          timestampSec: 0,
          questionType: 'multiple_choice',
          prompt: '',
        }),
        ...(payload.timestampSec !== undefined ? { timestampSec: payload.timestampSec } : {}),
        ...(payload.questionType !== undefined ? { questionType: payload.questionType } : {}),
        ...(payload.prompt !== undefined ? { prompt: payload.prompt } : {}),
        ...(payload.options !== undefined ? { options: payload.options } : {}),
        ...(payload.correctOptionIndex !== undefined
          ? { correctOptionIndex: payload.correctOptionIndex }
          : {}),
        ...(payload.referenceAnswer !== undefined
          ? { referenceAnswer: payload.referenceAnswer ?? undefined }
          : {}),
        ...(payload.explanation !== undefined
          ? { explanation: payload.explanation ?? undefined }
          : {}),
      };
      if (ownerLesson && ownerBlock) {
        const nextBlock: LessonBlock = {
          ...ownerBlock,
          checkpoints: (ownerBlock.checkpoints ?? []).map((c) =>
            c.id === checkpointId ? updated : c,
          ),
        };
        await this.localDb.putLesson({
          ...ownerLesson,
          blocks: ownerLesson.blocks.map((b) => (b.id === ownerBlock!.id ? nextBlock : b)),
          updatedAt: new Date().toISOString(),
        });
        this.notifyDriveChange(ownerLesson.id);
      }
      return updated;
    };

    if (
      this.isLocalOnly() ||
      this.isLocalId(checkpointId) ||
      (ownerLesson && !this.syncSettings.shouldSyncLesson(ownerLesson.id))
    ) {
      return applyLocal();
    }

    try {
      const saved = await firstValueFrom(
        this.http.patch<VideoCheckpoint>(`${this.apiUrl}/checkpoints/${checkpointId}`, payload),
      );
      this.markOnlineIdle();
      return applyLocal(saved);
    } catch {
      this.markOffline();
      return applyLocal();
    }
  }

  deleteCheckpoint(checkpointId: string): Observable<void> {
    return from(this.deleteCheckpointAsync(checkpointId));
  }

  private async deleteCheckpointAsync(checkpointId: string): Promise<void> {
    const lessons = await this.localDb.getAllLessons();
    let ownerLessonId: string | null = null;
    for (const lesson of lessons) {
      const hasCp = lesson.blocks.some((b) =>
        (b.checkpoints ?? []).some((c) => c.id === checkpointId),
      );
      if (hasCp) {
        ownerLessonId = lesson.id;
        await this.localDb.putLesson({
          ...lesson,
          blocks: lesson.blocks.map((b) => ({
            ...b,
            checkpoints: (b.checkpoints ?? []).filter((c) => c.id !== checkpointId),
          })),
          updatedAt: new Date().toISOString(),
        });
        this.notifyDriveChange(lesson.id);
        break;
      }
    }

    if (
      this.isLocalOnly() ||
      this.isLocalId(checkpointId) ||
      (ownerLessonId && !this.syncSettings.shouldSyncLesson(ownerLessonId))
    ) {
      return;
    }

    try {
      await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/checkpoints/${checkpointId}`));
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
  }

  submitCheckpointAttempt(
    checkpointId: string,
    payload: CheckpointAttemptPayload,
  ): Observable<CheckpointAttemptResponse> {
    return from(this.submitCheckpointAttemptAsync(checkpointId, payload));
  }

  private async submitCheckpointAttemptAsync(
    checkpointId: string,
    payload: CheckpointAttemptPayload,
  ): Promise<CheckpointAttemptResponse> {
    const evaluateLocally = async (): Promise<CheckpointAttemptResponse> => {
      const lessons = await this.localDb.getAllLessons();
      for (const lesson of lessons) {
        for (const block of lesson.blocks) {
          const cp = (block.checkpoints ?? []).find((c) => c.id === checkpointId);
          if (cp) {
            const isCorrect =
              cp.questionType === 'multiple_choice' && cp.correctOptionIndex !== undefined
                ? payload.selectedOptionIndex === cp.correctOptionIndex
                : null;
            return {
              attemptId: this.makeLocalId('att'),
              isCorrect,
              correctOptionIndex: cp.correctOptionIndex ?? null,
              referenceAnswer: cp.referenceAnswer ?? null,
              explanation: cp.explanation ?? null,
            };
          }
        }
      }
      return { attemptId: this.makeLocalId('att'), isCorrect: null };
    };

    if (this.isLocalOnly() || this.isLocalId(checkpointId)) {
      return evaluateLocally();
    }

    try {
      const res = await firstValueFrom(
        this.http.post<CheckpointAttemptResponse>(
          `${this.apiUrl}/checkpoints/${checkpointId}/attempt`,
          payload,
        ),
      );
      this.markOnlineIdle();
      return res;
    } catch {
      this.markOffline();
      return evaluateLocally();
    }
  }

  // --- Annotations ---
  listAnnotations(blockId: string, pageNumber?: number): Observable<TextAnnotation[]> {
    return from(this.listAnnotationsAsync(blockId, pageNumber));
  }

  private async listAnnotationsAsync(
    blockId: string,
    pageNumber?: number,
  ): Promise<TextAnnotation[]> {
    if (this.isLocalOnly() || this.isLocalId(blockId)) {
      const found = await this.findBlockInLocalLessons(blockId);
      const list = found?.block.annotations ?? [];
      return pageNumber !== undefined ? list.filter((a) => a.pageNumber === pageNumber) : list;
    }

    try {
      let params = new HttpParams();
      if (pageNumber !== undefined) {
        params = params.set('pageNumber', String(pageNumber));
      }
      const remote = await firstValueFrom(
        this.http.get<TextAnnotation[]>(`${this.apiUrl}/blocks/${blockId}/annotations`, {
          params,
        }),
      );
      this.markOnlineIdle();
      return remote;
    } catch {
      this.markOffline();
      const found = await this.findBlockInLocalLessons(blockId);
      const list = found?.block.annotations ?? [];
      return pageNumber !== undefined ? list.filter((a) => a.pageNumber === pageNumber) : list;
    }
  }

  createAnnotation(
    blockId: string,
    payload:
      | CreateRichTextAnnotationPayload
      | CreatePdfAnnotationPayload
      | CreateVideoAnnotationPayload,
  ): Observable<TextAnnotation> {
    return from(this.createAnnotationAsync(blockId, payload));
  }

  private async createAnnotationAsync(
    blockId: string,
    payload:
      | CreateRichTextAnnotationPayload
      | CreatePdfAnnotationPayload
      | CreateVideoAnnotationPayload,
  ): Promise<TextAnnotation> {
    const found = await this.findBlockInLocalLessons(blockId);
    const createLocal = async (): Promise<TextAnnotation> => {
      const now = new Date().toISOString();
      const isPdf = 'pageNumber' in payload;
      const isRich = 'startOffset' in payload;
      const ann: TextAnnotation = {
        id: this.makeLocalId('ann'),
        blockId,
        annotationType: payload.annotationType,
        colorHex: payload.colorHex ?? '#FEF08A',
        startOffset: isRich ? payload.startOffset : null,
        endOffset: isRich ? payload.endOffset : null,
        pageNumber: isPdf ? payload.pageNumber : null,
        rectsJson: isPdf
          ? payload.rectsJson
          : !isRich
            ? (payload.rectsJson ?? [{ x: 0.08, y: 0.14, width: 0.32, height: 0.14 }])
            : null,
        selectedText: 'selectedText' in payload ? (payload.selectedText ?? null) : null,
        externalUid: isPdf ? (payload.externalUid ?? null) : null,
        noteText: payload.noteText ?? null,
        groupTitle: payload.groupTitle ?? null,
        noteFormatJson: payload.noteFormatJson ?? null,
        createdAt: now,
        updatedAt: now,
      };
      if (found) {
        const nextBlock: LessonBlock = {
          ...found.block,
          annotations: [...(found.block.annotations ?? []), ann],
        };
        await this.localDb.putLesson({
          ...found.lesson,
          blocks: found.lesson.blocks.map((b) => (b.id === blockId ? nextBlock : b)),
          updatedAt: now,
        });
        this.notifyDriveChange(found.lesson.id);
      }
      return ann;
    };

    if (
      this.isLocalOnly() ||
      this.isLocalId(blockId) ||
      (found && !this.syncSettings.shouldSyncLesson(found.lesson.id))
    ) {
      return createLocal();
    }

    try {
      const created = await firstValueFrom(
        this.http.post<TextAnnotation>(`${this.apiUrl}/blocks/${blockId}/annotations`, payload),
      );
      if (found) {
        const nextBlock: LessonBlock = {
          ...found.block,
          annotations: [
            ...(found.block.annotations ?? []).filter((a) => a.id !== created.id),
            created,
          ],
        };
        await this.localDb.putLesson({
          ...found.lesson,
          blocks: found.lesson.blocks.map((b) => (b.id === blockId ? nextBlock : b)),
        });
      }
      this.markOnlineIdle();
      return created;
    } catch {
      this.markOffline();
      return createLocal();
    }
  }

  updateAnnotation(
    annotationId: string,
    payload: UpdateAnnotationPayload,
  ): Observable<TextAnnotation> {
    return from(this.updateAnnotationAsync(annotationId, payload));
  }

  private async updateAnnotationAsync(
    annotationId: string,
    payload: UpdateAnnotationPayload,
  ): Promise<TextAnnotation> {
    const found = await this.findAnnotationInLocalLessons(annotationId);
    const now = new Date().toISOString();

    if (found) {
      const updatedAnn: TextAnnotation = {
        ...found.annotation,
        ...(payload.annotationType !== undefined ? { annotationType: payload.annotationType } : {}),
        ...(payload.colorHex !== undefined ? { colorHex: payload.colorHex } : {}),
        ...(payload.pageNumber !== undefined ? { pageNumber: payload.pageNumber } : {}),
        ...(payload.rectsJson !== undefined ? { rectsJson: payload.rectsJson } : {}),
        ...(payload.selectedText !== undefined ? { selectedText: payload.selectedText } : {}),
        ...(payload.externalUid !== undefined ? { externalUid: payload.externalUid } : {}),
        ...(payload.noteText !== undefined ? { noteText: payload.noteText } : {}),
        ...(payload.groupTitle !== undefined ? { groupTitle: payload.groupTitle } : {}),
        ...(payload.noteFormatJson !== undefined ? { noteFormatJson: payload.noteFormatJson } : {}),
        updatedAt: now,
      };

      const nextBlock: LessonBlock = {
        ...found.block,
        annotations: (found.block.annotations ?? []).map((a) =>
          a.id === annotationId ? updatedAnn : a,
        ),
      };
      await this.localDb.putLesson({
        ...found.lesson,
        blocks: found.lesson.blocks.map((b) => (b.id === found.block.id ? nextBlock : b)),
        updatedAt: now,
      });
      this.notifyDriveChange(found.lesson.id);

      if (
        !this.isLocalOnly() &&
        !this.isLocalId(annotationId) &&
        this.syncSettings.shouldSyncLesson(found.lesson.id)
      ) {
        await this.localDb.enqueueOutbox({
          coalesceKey: `ann:${annotationId}`,
          kind: 'update_annotation',
          targetId: annotationId,
          lessonId: found.lesson.id,
          payload: payload as unknown as Record<string, unknown>,
          updatedAt: Date.now(),
        });
        await this.refreshPendingCount();
        this.scheduleFlush();
      }

      return updatedAnn;
    }

    return firstValueFrom(
      this.http.patch<TextAnnotation>(`${this.apiUrl}/annotations/${annotationId}`, payload),
    );
  }

  deleteAnnotation(annotationId: string): Observable<void> {
    return from(this.deleteAnnotationAsync(annotationId));
  }

  deleteAnnotationsBatch(blockId: string, annotationIds: string[]): Observable<void> {
    return from(this.deleteAnnotationsBatchAsync(blockId, annotationIds));
  }

  private async deleteAnnotationsBatchAsync(
    blockId: string,
    annotationIds: string[],
  ): Promise<void> {
    const uniqueIds = Array.from(new Set(annotationIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;

    const idSet = new Set(uniqueIds);
    const lessons = await this.localDb.getAllLessons();
    let targetLesson: Lesson | null = null;
    for (const lesson of lessons) {
      const idx = lesson.blocks.findIndex((b) => b.id === blockId);
      if (idx >= 0) {
        const block = lesson.blocks[idx];
        const nextBlock: LessonBlock = {
          ...block,
          annotations: (block.annotations ?? []).filter((a) => !idSet.has(a.id)),
        };
        targetLesson = {
          ...lesson,
          updatedAt: new Date().toISOString(),
          blocks: lesson.blocks.map((b) => (b.id === blockId ? nextBlock : b)),
        };
        await this.localDb.putLesson(targetLesson);
        this.notifyDriveChange(targetLesson.id);
        break;
      }
    }

    for (const id of uniqueIds) {
      await this.localDb.removeOutbox(`ann:${id}`);
    }

    if (
      this.isLocalOnly() ||
      (targetLesson && !this.syncSettings.shouldSyncLesson(targetLesson.id))
    ) {
      await this.refreshPendingCount();
      return;
    }

    const remoteIds = uniqueIds.filter((id) => !this.isLocalId(id));
    if (remoteIds.length === 0) {
      await this.refreshPendingCount();
      return;
    }

    try {
      for (const id of remoteIds) {
        await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/annotations/${id}`));
      }
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
    await this.refreshPendingCount();
  }

  private async deleteAnnotationAsync(annotationId: string): Promise<void> {
    const found = await this.findAnnotationInLocalLessons(annotationId);
    if (found) {
      const nextBlock: LessonBlock = {
        ...found.block,
        annotations: (found.block.annotations ?? []).filter((a) => a.id !== annotationId),
      };
      await this.localDb.putLesson({
        ...found.lesson,
        blocks: found.lesson.blocks.map((b) => (b.id === found.block.id ? nextBlock : b)),
        updatedAt: new Date().toISOString(),
      });
      await this.localDb.removeOutbox(`ann:${annotationId}`);
      this.notifyDriveChange(found.lesson.id);
    }

    if (
      this.isLocalOnly() ||
      this.isLocalId(annotationId) ||
      (found && !this.syncSettings.shouldSyncLesson(found.lesson.id))
    ) {
      await this.refreshPendingCount();
      return;
    }

    try {
      await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/annotations/${annotationId}`));
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
  }

  // --- Concept Graph ---
  getLessonGraph(lessonId: string): Observable<LessonGraph> {
    return from(this.getLessonGraphAsync(lessonId));
  }

  private async getLessonGraphAsync(lessonId: string): Promise<LessonGraph> {
    if (this.isLocalOnly() || this.isLocalId(lessonId)) {
      return (await this.localDb.getGraph(lessonId)) ?? { nodes: [], edges: [] };
    }

    try {
      if (this.syncState().pendingCount > 0) {
        await this.flushPendingChanges();
      }
      const remote = await firstValueFrom(
        this.http.get<LessonGraph>(`${this.apiUrl}/lessons/${lessonId}/graph`),
      );
      await this.localDb.putGraph(lessonId, remote);
      this.markOnlineIdle();
      return remote;
    } catch {
      this.markOffline();
      return (await this.localDb.getGraph(lessonId)) ?? { nodes: [], edges: [] };
    }
  }

  createNode(lessonId: string, payload: CreateNodePayload): Observable<ConceptNode> {
    return from(this.createNodeAsync(lessonId, payload));
  }

  private async createNodeAsync(
    lessonId: string,
    payload: CreateNodePayload,
  ): Promise<ConceptNode> {
    const createLocal = async (): Promise<ConceptNode> => {
      const now = new Date().toISOString();
      const node: ConceptNode = {
        id: this.makeLocalId('node'),
        lessonId,
        label: payload.label,
        summary: payload.summary ?? null,
        sourceBlockId: payload.sourceBlockId ?? null,
        sourceAnnotationId: payload.sourceAnnotationId ?? null,
        sourcePageNumber: payload.sourcePageNumber ?? null,
        sourcePdfFingerprint: payload.sourcePdfFingerprint ?? null,
        sourceRectsJson: payload.sourceRectsJson ?? null,
        styleJson: payload.styleJson ?? null,
        posX: payload.posX ?? null,
        posY: payload.posY ?? null,
        createdAt: now,
        updatedAt: now,
      };
      const g = (await this.localDb.getGraph(lessonId)) ?? { nodes: [], edges: [] };
      await this.localDb.putGraph(lessonId, { ...g, nodes: [...g.nodes, node] });
      await this.touchLessonUpdatedAt(lessonId);
      this.notifyDriveChange(lessonId);
      return node;
    };

    if (
      this.isLocalOnly() ||
      this.isLocalId(lessonId) ||
      !this.syncSettings.shouldSyncLesson(lessonId)
    ) {
      return createLocal();
    }

    try {
      const created = await firstValueFrom(
        this.http.post<ConceptNode>(`${this.apiUrl}/lessons/${lessonId}/nodes`, payload),
      );
      const g = (await this.localDb.getGraph(lessonId)) ?? { nodes: [], edges: [] };
      await this.localDb.putGraph(lessonId, {
        ...g,
        nodes: [...g.nodes.filter((n) => n.id !== created.id), created],
      });
      this.markOnlineIdle();
      return created;
    } catch {
      this.markOffline();
      return createLocal();
    }
  }

  updateNode(nodeId: string, payload: UpdateNodePayload): Observable<ConceptNode> {
    return from(this.updateNodeAsync(nodeId, payload));
  }

  private async updateNodeAsync(
    nodeId: string,
    payload: UpdateNodePayload,
  ): Promise<ConceptNode> {
    const found = await this.findNodeInLocalGraphs(nodeId);
    const now = new Date().toISOString();

    if (found) {
      const updatedNode: ConceptNode = {
        ...found.node,
        ...(payload.label !== undefined ? { label: payload.label } : {}),
        ...(payload.summary !== undefined ? { summary: payload.summary } : {}),
        ...(payload.sourceAnnotationId !== undefined
          ? { sourceAnnotationId: payload.sourceAnnotationId }
          : {}),
        ...(payload.sourcePageNumber !== undefined
          ? { sourcePageNumber: payload.sourcePageNumber }
          : {}),
        ...(payload.sourceRectsJson !== undefined ? { sourceRectsJson: payload.sourceRectsJson } : {}),
        ...(payload.styleJson !== undefined ? { styleJson: payload.styleJson } : {}),
        ...(payload.posX !== undefined ? { posX: payload.posX } : {}),
        ...(payload.posY !== undefined ? { posY: payload.posY } : {}),
        updatedAt: now,
      };
      await this.localDb.putGraph(found.lessonId, {
        ...found.graph,
        nodes: found.graph.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
      });
      await this.touchLessonUpdatedAt(found.lessonId);
      this.notifyDriveChange(found.lessonId);

      if (
        !this.isLocalOnly() &&
        !this.isLocalId(nodeId) &&
        this.syncSettings.shouldSyncLesson(found.lessonId)
      ) {
        await this.localDb.enqueueOutbox({
          coalesceKey: `node:${nodeId}`,
          kind: 'update_node',
          targetId: nodeId,
          lessonId: found.lessonId,
          payload: payload as unknown as Record<string, unknown>,
          updatedAt: Date.now(),
        });
        await this.refreshPendingCount();
        this.scheduleFlush();
      }

      return updatedNode;
    }

    return firstValueFrom(this.http.patch<ConceptNode>(`${this.apiUrl}/nodes/${nodeId}`, payload));
  }

  deleteNode(nodeId: string): Observable<void> {
    return from(this.deleteNodeAsync(nodeId));
  }

  private async deleteNodeAsync(nodeId: string): Promise<void> {
    const found = await this.findNodeInLocalGraphs(nodeId);
    if (found) {
      await this.localDb.putGraph(found.lessonId, {
        nodes: found.graph.nodes.filter((n) => n.id !== nodeId),
        edges: found.graph.edges.filter((e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId),
      });
      await this.localDb.removeOutbox(`node:${nodeId}`);
      await this.touchLessonUpdatedAt(found.lessonId);
      this.notifyDriveChange(found.lessonId);
    }

    if (
      this.isLocalOnly() ||
      this.isLocalId(nodeId) ||
      (found && !this.syncSettings.shouldSyncLesson(found.lessonId))
    ) {
      await this.refreshPendingCount();
      return;
    }

    try {
      await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/nodes/${nodeId}`));
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
  }

  createEdge(lessonId: string, payload: CreateEdgePayload): Observable<ConceptEdge> {
    return from(this.createEdgeAsync(lessonId, payload));
  }

  private async createEdgeAsync(
    lessonId: string,
    payload: CreateEdgePayload,
  ): Promise<ConceptEdge> {
    const createLocal = async (): Promise<ConceptEdge> => {
      const edge: ConceptEdge = {
        id: this.makeLocalId('edge'),
        lessonId,
        fromNodeId: payload.fromNodeId,
        toNodeId: payload.toNodeId,
        relationLabel: payload.relationLabel ?? null,
        styleJson: payload.styleJson ?? null,
        createdAt: new Date().toISOString(),
      };
      const g = (await this.localDb.getGraph(lessonId)) ?? { nodes: [], edges: [] };
      await this.localDb.putGraph(lessonId, { ...g, edges: [...g.edges, edge] });
      await this.touchLessonUpdatedAt(lessonId);
      this.notifyDriveChange(lessonId);
      return edge;
    };

    if (
      this.isLocalOnly() ||
      this.isLocalId(lessonId) ||
      this.isLocalId(payload.fromNodeId) ||
      this.isLocalId(payload.toNodeId) ||
      !this.syncSettings.shouldSyncLesson(lessonId)
    ) {
      return createLocal();
    }

    try {
      const created = await firstValueFrom(
        this.http.post<ConceptEdge>(`${this.apiUrl}/lessons/${lessonId}/edges`, payload),
      );
      const g = (await this.localDb.getGraph(lessonId)) ?? { nodes: [], edges: [] };
      await this.localDb.putGraph(lessonId, {
        ...g,
        edges: [...g.edges.filter((e) => e.id !== created.id), created],
      });
      this.markOnlineIdle();
      return created;
    } catch {
      this.markOffline();
      return createLocal();
    }
  }

  updateEdge(edgeId: string, payload: UpdateEdgePayload): Observable<ConceptEdge> {
    return from(this.updateEdgeAsync(edgeId, payload));
  }

  private async updateEdgeAsync(
    edgeId: string,
    payload: UpdateEdgePayload,
  ): Promise<ConceptEdge> {
    const found = await this.findEdgeInLocalGraphs(edgeId);

    if (found) {
      const updatedEdge: ConceptEdge = {
        ...found.edge,
        ...(payload.fromNodeId !== undefined ? { fromNodeId: payload.fromNodeId } : {}),
        ...(payload.toNodeId !== undefined ? { toNodeId: payload.toNodeId } : {}),
        ...(payload.relationLabel !== undefined ? { relationLabel: payload.relationLabel } : {}),
        ...(payload.styleJson !== undefined ? { styleJson: payload.styleJson } : {}),
      };
      await this.localDb.putGraph(found.lessonId, {
        ...found.graph,
        edges: found.graph.edges.map((e) => (e.id === edgeId ? updatedEdge : e)),
      });
      await this.touchLessonUpdatedAt(found.lessonId);
      this.notifyDriveChange(found.lessonId);

      if (
        !this.isLocalOnly() &&
        !this.isLocalId(edgeId) &&
        this.syncSettings.shouldSyncLesson(found.lessonId)
      ) {
        await this.localDb.enqueueOutbox({
          coalesceKey: `edge:${edgeId}`,
          kind: 'update_edge',
          targetId: edgeId,
          lessonId: found.lessonId,
          payload: payload as unknown as Record<string, unknown>,
          updatedAt: Date.now(),
        });
        await this.refreshPendingCount();
        this.scheduleFlush();
      }
      return updatedEdge;
    }

    return firstValueFrom(this.http.patch<ConceptEdge>(`${this.apiUrl}/edges/${edgeId}`, payload));
  }

  deleteEdge(edgeId: string): Observable<void> {
    return from(this.deleteEdgeAsync(edgeId));
  }

  private async deleteEdgeAsync(edgeId: string): Promise<void> {
    const found = await this.findEdgeInLocalGraphs(edgeId);
    if (found) {
      await this.localDb.putGraph(found.lessonId, {
        ...found.graph,
        edges: found.graph.edges.filter((e) => e.id !== edgeId),
      });
      await this.localDb.removeOutbox(`edge:${edgeId}`);
      await this.touchLessonUpdatedAt(found.lessonId);
      this.notifyDriveChange(found.lessonId);
    }

    if (
      this.isLocalOnly() ||
      this.isLocalId(edgeId) ||
      (found && !this.syncSettings.shouldSyncLesson(found.lessonId))
    ) {
      await this.refreshPendingCount();
      return;
    }

    try {
      await firstValueFrom(this.http.delete<void>(`${this.apiUrl}/edges/${edgeId}`));
      this.markOnlineIdle();
    } catch {
      this.markOffline();
    }
  }

  // --- Preferences ---
  getPreferences(): Observable<UserPreference> {
    return from(this.getPreferencesAsync());
  }

  private async getPreferencesAsync(): Promise<UserPreference> {
    const fallback: UserPreference = {
      mascotMode: 'active',
    };

    if (this.isLocalOnly()) {
      return (await this.localDb.getPreferences()) ?? fallback;
    }

    try {
      const remote = await firstValueFrom(
        this.http.get<UserPreference>(`${this.apiUrl}/preferences`),
      );
      await this.localDb.putPreferences(remote);
      return remote;
    } catch {
      return (await this.localDb.getPreferences()) ?? fallback;
    }
  }

  updateMascotMode(mascotMode: MascotMode): Observable<UserPreference> {
    return from(this.updateMascotModeAsync(mascotMode));
  }

  private async updateMascotModeAsync(mascotMode: MascotMode): Promise<UserPreference> {
    const cur = (await this.localDb.getPreferences()) ?? {
      mascotMode: 'active' as MascotMode,
    };
    const next: UserPreference = { ...cur, mascotMode };
    await this.localDb.putPreferences(next);

    if (!this.isLocalOnly()) {
      await this.localDb.enqueueOutbox({
        coalesceKey: 'pref:mascot',
        kind: 'update_mascot',
        targetId: 'preferences',
        lessonId: null,
        payload: { mascotMode },
        updatedAt: Date.now(),
      });
      await this.refreshPendingCount();
      this.scheduleFlush();
    }
    return next;
  }

  // --- Local Lookup Helpers ---
  private async findBlockInLocalLessons(
    blockId: string,
  ): Promise<{ lesson: Lesson; block: LessonBlock } | null> {
    const lessons = await this.localDb.getAllLessons();
    for (const lesson of lessons) {
      const block = lesson.blocks.find((b) => b.id === blockId);
      if (block) return { lesson, block };
    }
    return null;
  }

  private async findAnnotationInLocalLessons(
    annotationId: string,
  ): Promise<{ lesson: Lesson; block: LessonBlock; annotation: TextAnnotation } | null> {
    const lessons = await this.localDb.getAllLessons();
    for (const lesson of lessons) {
      for (const block of lesson.blocks) {
        const annotation = (block.annotations ?? []).find((a) => a.id === annotationId);
        if (annotation) return { lesson, block, annotation };
      }
    }
    return null;
  }

  private async findNodeInLocalGraphs(
    nodeId: string,
  ): Promise<{ lessonId: string; graph: LessonGraph; node: ConceptNode } | null> {
    const lessons = await this.localDb.getAllLessons();
    for (const lesson of lessons) {
      const graph = await this.localDb.getGraph(lesson.id);
      if (!graph) continue;
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (node) return { lessonId: lesson.id, graph, node };
    }
    return null;
  }

  private async findEdgeInLocalGraphs(
    edgeId: string,
  ): Promise<{ lessonId: string; graph: LessonGraph; edge: ConceptEdge } | null> {
    const lessons = await this.localDb.getAllLessons();
    for (const lesson of lessons) {
      const graph = await this.localDb.getGraph(lesson.id);
      if (!graph) continue;
      const edge = graph.edges.find((e) => e.id === edgeId);
      if (edge) return { lessonId: lesson.id, graph, edge };
    }
    return null;
  }

  private markOnlineIdle(): void {
    const cur = this.syncState();
    this.syncState.set({
      status: cur.pendingCount > 0 ? 'pending' : 'idle',
      pendingCount: cur.pendingCount,
      lastSyncedAt: Date.now(),
      lastError: null,
    });
  }

  private markOffline(): void {
    this.syncState.update((cur) => ({
      ...cur,
      status: this.isLocalOnly() ? 'local_only' : 'offline',
    }));
  }
}
