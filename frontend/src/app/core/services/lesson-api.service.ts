import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { CreateBlockPayload, LessonBlock, UpdateBlockPayload } from '../models/block.model';
import {
  CheckpointAttemptPayload,
  CheckpointAttemptResponse,
  CreateCheckpointPayload,
  VideoCheckpoint,
} from '../models/checkpoint.model';
import {
  CreateLessonPayload,
  Lesson,
  LessonSummary,
  UpdateLessonPayload,
} from '../models/lesson.model';
import { HybridStorageRepository } from '../storage/hybrid-storage.repository';

@Injectable({ providedIn: 'root' })
export class LessonApiService {
  private readonly storage = inject(HybridStorageRepository);

  listLessons(): Observable<LessonSummary[]> {
    return this.storage.listLessons();
  }

  getLesson(idOrSlug: string): Observable<Lesson> {
    return this.storage.getLesson(idOrSlug);
  }

  createLesson(payload: CreateLessonPayload): Observable<Lesson> {
    return this.storage.createLesson(payload);
  }

  updateLesson(id: string, payload: UpdateLessonPayload): Observable<LessonSummary> {
    return this.storage.updateLesson(id, payload);
  }

  deleteLesson(id: string): Observable<void> {
    return this.storage.deleteLesson(id);
  }

  createBlock(lessonId: string, payload: CreateBlockPayload): Observable<LessonBlock> {
    return this.storage.createBlock(lessonId, payload);
  }

  updateBlock(blockId: string, payload: UpdateBlockPayload): Observable<LessonBlock> {
    return this.storage.updateBlock(blockId, payload);
  }

  reorderBlocks(lessonId: string, orderedBlockIds: string[]): Observable<LessonBlock[]> {
    return this.storage.reorderBlocks(lessonId, orderedBlockIds);
  }

  deleteBlock(blockId: string): Observable<void> {
    return this.storage.deleteBlock(blockId);
  }

  listCheckpoints(blockId: string): Observable<VideoCheckpoint[]> {
    return this.storage.listCheckpoints(blockId);
  }

  createCheckpoint(
    blockId: string,
    payload: CreateCheckpointPayload,
  ): Observable<VideoCheckpoint> {
    return this.storage.createCheckpoint(blockId, payload);
  }

  deleteCheckpoint(checkpointId: string): Observable<void> {
    return this.storage.deleteCheckpoint(checkpointId);
  }

  submitCheckpointAttempt(
    checkpointId: string,
    payload: CheckpointAttemptPayload,
  ): Observable<CheckpointAttemptResponse> {
    return this.storage.submitCheckpointAttempt(checkpointId, payload);
  }
}
