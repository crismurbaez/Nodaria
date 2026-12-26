import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  ConceptEdge,
  ConceptNode,
  CreateEdgePayload,
  CreateNodePayload,
  LessonGraph,
  UpdateEdgePayload,
  UpdateNodePayload,
} from '../models/graph.model';

@Injectable({ providedIn: 'root' })
export class GraphApiService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

  getLessonGraph(lessonId: string): Observable<LessonGraph> {
    return this.http.get<LessonGraph>(`${this.apiUrl}/lessons/${lessonId}/graph`);
  }

  createNode(lessonId: string, payload: CreateNodePayload): Observable<ConceptNode> {
    return this.http.post<ConceptNode>(`${this.apiUrl}/lessons/${lessonId}/nodes`, payload);
  }

  updateNode(nodeId: string, payload: UpdateNodePayload): Observable<ConceptNode> {
    return this.http.patch<ConceptNode>(`${this.apiUrl}/nodes/${nodeId}`, payload);
  }

  deleteNode(nodeId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/nodes/${nodeId}`);
  }

  createEdge(lessonId: string, payload: CreateEdgePayload): Observable<ConceptEdge> {
    return this.http.post<ConceptEdge>(`${this.apiUrl}/lessons/${lessonId}/edges`, payload);
  }

  updateEdge(edgeId: string, payload: UpdateEdgePayload): Observable<ConceptEdge> {
    return this.http.patch<ConceptEdge>(`${this.apiUrl}/edges/${edgeId}`, payload);
  }

  deleteEdge(edgeId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/edges/${edgeId}`);
  }
}
