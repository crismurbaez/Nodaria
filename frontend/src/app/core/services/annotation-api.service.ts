import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  CreatePdfAnnotationPayload,
  CreateRichTextAnnotationPayload,
  TextAnnotation,
  UpdateAnnotationPayload,
} from '../models/annotation.model';

@Injectable({ providedIn: 'root' })
export class AnnotationApiService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

  listAnnotations(blockId: string, pageNumber?: number): Observable<TextAnnotation[]> {
    let params = new HttpParams();
    if (pageNumber !== undefined) {
      params = params.set('pageNumber', String(pageNumber));
    }
    return this.http.get<TextAnnotation[]>(`${this.apiUrl}/blocks/${blockId}/annotations`, {
      params,
    });
  }

  createAnnotation(
    blockId: string,
    payload: CreateRichTextAnnotationPayload | CreatePdfAnnotationPayload,
  ): Observable<TextAnnotation> {
    return this.http.post<TextAnnotation>(
      `${this.apiUrl}/blocks/${blockId}/annotations`,
      payload,
    );
  }

  updateAnnotation(
    annotationId: string,
    payload: UpdateAnnotationPayload,
  ): Observable<TextAnnotation> {
    return this.http.patch<TextAnnotation>(
      `${this.apiUrl}/annotations/${annotationId}`,
      payload,
    );
  }

  deleteAnnotation(annotationId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/annotations/${annotationId}`);
  }
}
