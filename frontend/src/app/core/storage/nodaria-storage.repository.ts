import { Observable } from 'rxjs';
import {
  CreatePdfAnnotationPayload,
  CreateRichTextAnnotationPayload,
  CreateVideoAnnotationPayload,
  TextAnnotation,
  UpdateAnnotationPayload,
} from '../models/annotation.model';
import { CreateBlockPayload, LessonBlock, UpdateBlockPayload } from '../models/block.model';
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

export type StorageMode = 'cloud_sync' | 'google_drive' | 'local_only';
export type SyncSelectionMode = 'auto_all' | 'selective';
export type PdfCloudSyncPolicy = 'auto_all' | 'selective' | 'never';

export type SyncStatusKind =
  | 'idle'
  | 'syncing'
  | 'pending'
  | 'offline'
  | 'local_only'
  | 'error';

export interface SyncState {
  status: SyncStatusKind;
  pendingCount: number;
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface SyncUserSettings {
  storageMode: StorageMode;
  syncSelectionMode: SyncSelectionMode;
  selectedLessonIds: string[];
  pdfSyncPolicy: PdfCloudSyncPolicy;
  selectedPdfKeys: string[];
  batchDelayMs: number;
  googleDriveClientId?: string;
}

export interface NodariaBackupBundle {
  format: 'nodaria-backup-v1';
  exportedAt: string;
  preferences: UserPreference | null;
  lessons: Lesson[];
  graphs: Record<string, LessonGraph>;
}

/**
 * Unified data contract decoupling Nodaria's UI from the persistence engine.
 * Phase 1 implements HybridStorageRepository (IndexedDB local-first + coalesced batch sync).
 * Phase 2 adds Google Drive BYOS sync for Free ($0) multi-device users.
 * Phase 3 adds Nodaria Plus cloud sync (PostgreSQL + Cloudflare R2 with quotas).
 */
export interface NodariaStorageRepository {
  // Lessons
  listLessons(): Observable<LessonSummary[]>;
  getLesson(idOrSlug: string): Observable<Lesson>;
  createLesson(payload: CreateLessonPayload): Observable<Lesson>;
  updateLesson(id: string, payload: UpdateLessonPayload): Observable<LessonSummary>;
  deleteLesson(id: string): Observable<void>;

  // Blocks
  createBlock(lessonId: string, payload: CreateBlockPayload): Observable<LessonBlock>;
  updateBlock(blockId: string, payload: UpdateBlockPayload): Observable<LessonBlock>;
  reorderBlocks(lessonId: string, orderedBlockIds: string[]): Observable<LessonBlock[]>;
  deleteBlock(blockId: string): Observable<void>;

  // Checkpoints
  listCheckpoints(blockId: string): Observable<VideoCheckpoint[]>;
  createCheckpoint(blockId: string, payload: CreateCheckpointPayload): Observable<VideoCheckpoint>;
  updateCheckpoint(
    checkpointId: string,
    payload: UpdateCheckpointPayload,
  ): Observable<VideoCheckpoint>;
  deleteCheckpoint(checkpointId: string): Observable<void>;
  submitCheckpointAttempt(
    checkpointId: string,
    payload: CheckpointAttemptPayload,
  ): Observable<CheckpointAttemptResponse>;

  // Annotations
  listAnnotations(blockId: string, pageNumber?: number): Observable<TextAnnotation[]>;
  createAnnotation(
    blockId: string,
    payload:
      | CreateRichTextAnnotationPayload
      | CreatePdfAnnotationPayload
      | CreateVideoAnnotationPayload,
  ): Observable<TextAnnotation>;
  updateAnnotation(annotationId: string, payload: UpdateAnnotationPayload): Observable<TextAnnotation>;
  deleteAnnotation(annotationId: string): Observable<void>;

  // Concept Graph
  getLessonGraph(lessonId: string): Observable<LessonGraph>;
  createNode(lessonId: string, payload: CreateNodePayload): Observable<ConceptNode>;
  updateNode(nodeId: string, payload: UpdateNodePayload): Observable<ConceptNode>;
  deleteNode(nodeId: string): Observable<void>;
  createEdge(lessonId: string, payload: CreateEdgePayload): Observable<ConceptEdge>;
  updateEdge(edgeId: string, payload: UpdateEdgePayload): Observable<ConceptEdge>;
  deleteEdge(edgeId: string): Observable<void>;

  // Preferences
  getPreferences(): Observable<UserPreference>;
  updateMascotMode(mascotMode: MascotMode): Observable<UserPreference>;
}
