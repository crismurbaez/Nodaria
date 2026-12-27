import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import {
  ConceptEdge,
  ConceptNode,
  CreateEdgePayload,
  CreateNodePayload,
  LessonGraph,
  UpdateEdgePayload,
  UpdateNodePayload,
} from '../models/graph.model';
import { HybridStorageRepository } from '../storage/hybrid-storage.repository';

@Injectable({ providedIn: 'root' })
export class GraphApiService {
  private readonly storage = inject(HybridStorageRepository);

  getLessonGraph(lessonId: string): Observable<LessonGraph> {
    return this.storage.getLessonGraph(lessonId);
  }

  createNode(lessonId: string, payload: CreateNodePayload): Observable<ConceptNode> {
    return this.storage.createNode(lessonId, payload);
  }

  updateNode(nodeId: string, payload: UpdateNodePayload): Observable<ConceptNode> {
    return this.storage.updateNode(nodeId, payload);
  }

  deleteNode(nodeId: string): Observable<void> {
    return this.storage.deleteNode(nodeId);
  }

  createEdge(lessonId: string, payload: CreateEdgePayload): Observable<ConceptEdge> {
    return this.storage.createEdge(lessonId, payload);
  }

  updateEdge(edgeId: string, payload: UpdateEdgePayload): Observable<ConceptEdge> {
    return this.storage.updateEdge(edgeId, payload);
  }

  deleteEdge(edgeId: string): Observable<void> {
    return this.storage.deleteEdge(edgeId);
  }
}
