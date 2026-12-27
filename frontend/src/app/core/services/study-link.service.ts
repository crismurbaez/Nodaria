import { computed, Injectable, signal } from '@angular/core';
import { PdfAnnotationRect, TextAnnotation } from '../models/annotation.model';
import { ConceptEdge, ConceptNode } from '../models/graph.model';

export interface PdfFocusRequest {
  blockId: string | null;
  pageNumber: number;
  annotationId: string | null;
  nodeId: string | null;
  nodeLabel?: string | null;
  sourceRectsJson?: PdfAnnotationRect[] | null;
  token: number;
}

export interface GraphFocusRequest {
  nodeId: string;
  annotationId: string | null;
  token: number;
}

export interface AnnotationExternalSync {
  annotation: TextAnnotation;
  token: number;
}

export interface AnnotationExternalDelete {
  annotationId: string;
  token: number;
}

export interface NodeExternalSync {
  node: ConceptNode;
  token: number;
}

export interface NodeExternalDelete {
  nodeId: string;
  token: number;
}

@Injectable({ providedIn: 'root' })
export class StudyLinkService {
  readonly nodes = signal<ConceptNode[]>([]);
  readonly edges = signal<ConceptEdge[]>([]);
  readonly annotations = signal<TextAnnotation[]>([]);

  readonly focusedAnnotationId = signal<string | null>(null);
  readonly focusedNodeId = signal<string | null>(null);

  readonly pdfFocusRequest = signal<PdfFocusRequest | null>(null);
  readonly graphFocusRequest = signal<GraphFocusRequest | null>(null);
  readonly annotationSynced = signal<AnnotationExternalSync | null>(null);
  readonly annotationDeleted = signal<AnnotationExternalDelete | null>(null);
  readonly nodeSynced = signal<NodeExternalSync | null>(null);
  readonly nodeDeleted = signal<NodeExternalDelete | null>(null);

  private seq = 0;
  private undoOwners: Array<'pdf' | 'graph'> = [];

  pushUndoOwner(owner: 'pdf' | 'graph'): void {
    this.undoOwners.push(owner);
    if (this.undoOwners.length > 100) {
      this.undoOwners.shift();
    }
  }

  peekUndoOwner(): 'pdf' | 'graph' | null {
    return this.undoOwners.length > 0 ? this.undoOwners[this.undoOwners.length - 1] : null;
  }

  popUndoOwner(expected: 'pdf' | 'graph'): void {
    for (let i = this.undoOwners.length - 1; i >= 0; i -= 1) {
      if (this.undoOwners[i] === expected) {
        this.undoOwners.splice(i, 1);
        return;
      }
    }
  }

  clearUndoOwner(owner: 'pdf' | 'graph'): void {
    this.undoOwners = this.undoOwners.filter((o) => o !== owner);
  }

  readonly relatedNodeIds = computed<Set<string>>(() => {
    const result = new Set<string>();
    const allNodes = this.nodes();
    const allEdges = this.edges();

    const fNodeId = this.focusedNodeId();
    const fAnnId = this.focusedAnnotationId();

    const seedNodes: string[] = [];
    if (fNodeId) {
      seedNodes.push(fNodeId);
    }
    if (fAnnId) {
      for (const n of allNodes) {
        if (n.sourceAnnotationId === fAnnId) {
          seedNodes.push(n.id);
        }
      }
    }

    for (const seed of seedNodes) {
      result.add(seed);
      for (const e of allEdges) {
        if (e.fromNodeId === seed) {
          result.add(e.toNodeId);
        } else if (e.toNodeId === seed) {
          result.add(e.fromNodeId);
        }
      }
    }

    return result;
  });

  readonly relatedEdgeIds = computed<Set<string>>(() => {
    const result = new Set<string>();
    const allNodes = this.nodes();
    const allEdges = this.edges();

    const fNodeId = this.focusedNodeId();
    const fAnnId = this.focusedAnnotationId();

    const seedNodes = new Set<string>();
    if (fNodeId) {
      seedNodes.add(fNodeId);
    }
    if (fAnnId) {
      for (const n of allNodes) {
        if (n.sourceAnnotationId === fAnnId) {
          seedNodes.add(n.id);
        }
      }
    }

    for (const e of allEdges) {
      if (seedNodes.has(e.fromNodeId) || seedNodes.has(e.toNodeId)) {
        result.add(e.id);
      }
    }

    return result;
  });

  readonly relatedAnnotationIds = computed<Set<string>>(() => {
    const result = new Set<string>();
    const fAnnId = this.focusedAnnotationId();
    if (fAnnId) {
      result.add(fAnnId);
    }
    const relNodes = this.relatedNodeIds();
    for (const n of this.nodes()) {
      if (relNodes.has(n.id) && n.sourceAnnotationId) {
        result.add(n.sourceAnnotationId);
      }
    }
    return result;
  });

  setGraphSnapshot(nodes: ConceptNode[], edges: ConceptEdge[]): void {
    this.nodes.set(nodes);
    this.edges.set(edges);
  }

  setAnnotationsSnapshot(annotations: TextAnnotation[]): void {
    this.annotations.set(annotations);
  }

  findNodesForAnnotation(annotationId: string): ConceptNode[] {
    return this.nodes().filter((n) => n.sourceAnnotationId === annotationId);
  }

  findAnnotationById(annotationId: string | null): TextAnnotation | null {
    if (!annotationId) return null;
    return this.annotations().find((a) => a.id === annotationId) ?? null;
  }

  focusAnnotation(annotationId: string | null): void {
    this.focusedAnnotationId.set(annotationId);
    if (!annotationId) {
      this.focusedNodeId.set(null);
      return;
    }
    const linked = this.findNodesForAnnotation(annotationId);
    this.focusedNodeId.set(linked.length > 0 ? linked[0].id : null);
  }

  focusNode(node: ConceptNode | null): void {
    this.focusedNodeId.set(node?.id ?? null);
    this.focusedAnnotationId.set(node?.sourceAnnotationId ?? null);
  }

  clearFocus(): void {
    this.focusedAnnotationId.set(null);
    this.focusedNodeId.set(null);
  }

  requestJumpToGraphNode(nodeId: string, annotationId: string | null): void {
    this.focusedNodeId.set(nodeId);
    if (annotationId) {
      this.focusedAnnotationId.set(annotationId);
    }
    this.graphFocusRequest.set({
      nodeId,
      annotationId,
      token: ++this.seq,
    });
  }

  requestJumpToPdfAnnotation(
    blockId: string | null,
    pageNumber: number,
    annotationId: string | null,
    nodeId: string | null,
    nodeLabel?: string | null,
    sourceRectsJson?: PdfAnnotationRect[] | null,
  ): void {
    this.focusedNodeId.set(nodeId);
    this.focusedAnnotationId.set(annotationId);
    this.pdfFocusRequest.set({
      blockId,
      pageNumber,
      annotationId,
      nodeId,
      nodeLabel: nodeLabel ?? null,
      sourceRectsJson: sourceRectsJson ?? null,
      token: ++this.seq,
    });
  }

  notifyAnnotationUpdated(annotation: TextAnnotation): void {
    this.annotations.set(
      this.annotations().map((a) => (a.id === annotation.id ? annotation : a)),
    );
    this.annotationSynced.set({ annotation, token: ++this.seq });
  }

  notifyAnnotationDeleted(annotationId: string): void {
    this.annotations.set(this.annotations().filter((a) => a.id !== annotationId));
    this.annotationDeleted.set({ annotationId, token: ++this.seq });
  }

  notifyNodeUpdated(node: ConceptNode): void {
    this.nodes.set(this.nodes().map((n) => (n.id === node.id ? node : n)));
    this.nodeSynced.set({ node, token: ++this.seq });
  }

  notifyNodeDeleted(nodeId: string): void {
    this.nodes.set(this.nodes().filter((n) => n.id !== nodeId));
    this.edges.set(
      this.edges().filter((e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId),
    );
    this.nodeDeleted.set({ nodeId, token: ++this.seq });
  }
}
