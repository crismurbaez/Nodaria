import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import {
  CreatePdfAnnotationPayload,
  CreateRichTextAnnotationPayload,
  CreateVideoAnnotationPayload,
  TextAnnotation,
  UpdateAnnotationPayload,
} from '../models/annotation.model';
import { HybridStorageRepository } from '../storage/hybrid-storage.repository';

@Injectable({ providedIn: 'root' })
export class AnnotationApiService {
  private readonly storage = inject(HybridStorageRepository);

  listAnnotations(blockId: string, pageNumber?: number): Observable<TextAnnotation[]> {
    return this.storage.listAnnotations(blockId, pageNumber);
  }

  createAnnotation(
    blockId: string,
    payload:
      | CreateRichTextAnnotationPayload
      | CreatePdfAnnotationPayload
      | CreateVideoAnnotationPayload,
  ): Observable<TextAnnotation> {
    return this.storage.createAnnotation(blockId, payload);
  }

  updateAnnotation(
    annotationId: string,
    payload: UpdateAnnotationPayload,
  ): Observable<TextAnnotation> {
    return this.storage.updateAnnotation(annotationId, payload);
  }

  deleteAnnotation(annotationId: string): Observable<void> {
    return this.storage.deleteAnnotation(annotationId);
  }

  deleteAnnotationsBatch(blockId: string, annotationIds: string[]): Observable<void> {
    return this.storage.deleteAnnotationsBatch(blockId, annotationIds);
  }
}
