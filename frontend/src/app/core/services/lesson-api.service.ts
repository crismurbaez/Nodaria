import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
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

@Injectable({ providedIn: 'root' })
export class LessonApiService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

  listLessons(): Observable<LessonSummary[]> {
    return this.http.get<LessonSummary[]>(`${this.apiUrl}/lessons`);
  }

  getLesson(idOrSlug: string): Observable<Lesson> {
    return this.http.get<Lesson>(`${this.apiUrl}/lessons/${encodeURIComponent(idOrSlug)}`);
  }

  createLesson(payload: CreateLessonPayload): Observable<Lesson> {
    return this.http.post<Lesson>(`${this.apiUrl}/lessons`, payload);
  }

  updateLesson(id: string, payload: UpdateLessonPayload): Observable<LessonSummary> {
    return this.http.patch<LessonSummary>(`${this.apiUrl}/lessons/${id}`, payload);
  }

  deleteLesson(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/lessons/${id}`);
  }

  createBlock(lessonId: string, payload: CreateBlockPayload): Observable<LessonBlock> {
    return this.http.post<LessonBlock>(`${this.apiUrl}/lessons/${lessonId}/blocks`, payload);
  }

  updateBlock(blockId: string, payload: UpdateBlockPayload): Observable<LessonBlock> {
    return this.http.patch<LessonBlock>(`${this.apiUrl}/blocks/${blockId}`, payload);
  }

  reorderBlocks(lessonId: string, orderedBlockIds: string[]): Observable<LessonBlock[]> {
    return this.http.patch<LessonBlock[]>(`${this.apiUrl}/lessons/${lessonId}/blocks/reorder`, {
      orderedBlockIds,
    });
  }

  deleteBlock(blockId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/blocks/${blockId}`);
  }

  listCheckpoints(blockId: string): Observable<VideoCheckpoint[]> {
    return this.http.get<VideoCheckpoint[]>(`${this.apiUrl}/blocks/${blockId}/checkpoints`);
  }

  createCheckpoint(
    blockId: string,
    payload: CreateCheckpointPayload,
  ): Observable<VideoCheckpoint> {
    return this.http.post<VideoCheckpoint>(
      `${this.apiUrl}/blocks/${blockId}/checkpoints`,
      payload,
    );
  }

  deleteCheckpoint(checkpointId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/checkpoints/${checkpointId}`);
  }

  submitCheckpointAttempt(
    checkpointId: string,
    payload: CheckpointAttemptPayload,
  ): Observable<CheckpointAttemptResponse> {
    return this.http.post<CheckpointAttemptResponse>(
      `${this.apiUrl}/checkpoints/${checkpointId}/attempt`,
      payload,
    );
  }
}
