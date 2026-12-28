import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { catchError, Observable, of } from 'rxjs';
import { environment } from '../../../environments/environment';
import { CreateBlockPayload, LessonBlock, UpdateBlockPayload } from '../models/block.model';
import {
  CheckpointAttemptPayload,
  CheckpointAttemptResponse,
  CreateCheckpointPayload,
  UpdateCheckpointPayload,
  VideoCheckpoint,
  YoutubeTranscriptResponse,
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
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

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

  updateCheckpoint(
    checkpointId: string,
    payload: UpdateCheckpointPayload,
  ): Observable<VideoCheckpoint> {
    return this.storage.updateCheckpoint(checkpointId, payload);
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

  getYoutubeTranscript(videoId: string): Observable<YoutubeTranscriptResponse> {
    if (!this.apiUrl) {
      return of<YoutubeTranscriptResponse>({
        videoId,
        available: false,
        language: null,
        segments: [],
        chapters: [],
      });
    }
    return this.http
      .get<YoutubeTranscriptResponse>(`${this.apiUrl}/youtube/transcript`, {
        params: { videoId },
      })
      .pipe(
        catchError(() =>
          of<YoutubeTranscriptResponse>({
            videoId,
            available: false,
            language: null,
            segments: [],
            chapters: [],
          }),
        ),
      );
  }
}
