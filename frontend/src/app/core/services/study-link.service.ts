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

export interface VideoFocusRequest {
  blockId: string | null;
  timestampSec: number;
  annotationId: string | null;
  nodeId: string | null;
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

export interface CrossLinkRequest {
  sourceKind: 'pdf' | 'video';
  sourceBlockId: string;
  sourceAnnotationId?: string | null;
  sourcePageNumber?: number | null;
  sourceRectsJson?: PdfAnnotationRect[] | null;
  sourceTimestampSec?: number | null;
  sourceEndSec?: number | null;
  suggestedLabel: string;
  suggestedSummary?: string;
  token: number;
}

export interface CrossLinkTarget {
  kind: 'pdf' | 'video';
  blockId: string | null;
  nodeId: string;
  annotationId: string | null;
  label: string;
  relationLabel: string | null;
  pageNumber: number | null;
  timestampSec: number | null;
  sourceRectsJson?: PdfAnnotationRect[] | null;
}

@Injectable({ providedIn: 'root' })
export class StudyLinkService {
  readonly nodes = signal<ConceptNode[]>([]);
  readonly edges = signal<ConceptEdge[]>([]);
  private readonly annotationsByBlock = signal<Record<string, TextAnnotation[]>>({});

  readonly annotations = computed<TextAnnotation[]>(() => {
    const map = this.annotationsByBlock();
    const out: TextAnnotation[] = [];
    for (const list of Object.values(map)) {
      out.push(...list);
    }
    return out;
  });

  readonly activeVideoTimeByBlock = signal<Record<string, number>>({});
  readonly activePdfPageByBlock = signal<Record<string, number>>({});

  readonly focusedAnnotationId = signal<string | null>(null);
  readonly focusedNodeId = signal<string | null>(null);

  readonly pdfFocusRequest = signal<PdfFocusRequest | null>(null);
  readonly videoFocusRequest = signal<VideoFocusRequest | null>(null);
  readonly graphFocusRequest = signal<GraphFocusRequest | null>(null);
  readonly crossLinkRequest = signal<CrossLinkRequest | null>(null);
  readonly graphRefreshNeeded = signal<number>(0);

  readonly annotationSynced = signal<AnnotationExternalSync | null>(null);
  readonly annotationDeleted = signal<AnnotationExternalDelete | null>(null);
  readonly nodeSynced = signal<NodeExternalSync | null>(null);
  readonly nodeDeleted = signal<NodeExternalDelete | null>(null);

  private seq = 0;
  private undoOwners: Array<'pdf' | 'graph' | 'video'> = [];

  pushUndoOwner(owner: 'pdf' | 'graph' | 'video'): void {
    this.undoOwners.push(owner);
    if (this.undoOwners.length > 100) {
      this.undoOwners.shift();
    }
  }

  peekUndoOwner(): 'pdf' | 'graph' | 'video' | null {
    return this.undoOwners.length > 0 ? this.undoOwners[this.undoOwners.length - 1] : null;
  }

  popUndoOwner(expected: 'pdf' | 'graph' | 'video'): void {
    for (let i = this.undoOwners.length - 1; i >= 0; i -= 1) {
      if (this.undoOwners[i] === expected) {
        this.undoOwners.splice(i, 1);
        return;
      }
    }
  }

  clearUndoOwner(owner: 'pdf' | 'graph' | 'video'): void {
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

  /** Merges annotations for a specific block so PDF & Video annotations coexist cleanly. */
  setBlockAnnotations(blockId: string, annotations: TextAnnotation[]): void {
    this.annotationsByBlock.update((cur) => ({
      ...cur,
      [blockId]: annotations,
    }));
  }

  /** Backward-compatible helper used when blockId is inferred from annotations array. */
  setAnnotationsSnapshot(annotations: TextAnnotation[], blockId?: string): void {
    const resolvedBlockId = blockId ?? annotations[0]?.blockId;
    if (resolvedBlockId) {
      this.setBlockAnnotations(resolvedBlockId, annotations);
      return;
    }
    // If called with empty array and no blockId, keep other blocks intact
  }

  reportVideoTime(blockId: string, seconds: number): void {
    const rounded = Math.max(0, Math.floor(seconds));
    if (this.activeVideoTimeByBlock()[blockId] === rounded) return;
    this.activeVideoTimeByBlock.update((cur) => ({ ...cur, [blockId]: rounded }));
  }

  reportPdfPage(blockId: string, pageNumber: number): void {
    if (this.activePdfPageByBlock()[blockId] === pageNumber) return;
    this.activePdfPageByBlock.update((cur) => ({ ...cur, [blockId]: pageNumber }));
  }

  findNodesForAnnotation(annotationId: string): ConceptNode[] {
    return this.nodes().filter((n) => n.sourceAnnotationId === annotationId);
  }

  findNodesForBlock(blockId: string): ConceptNode[] {
    return this.nodes().filter((n) => n.sourceBlockId === blockId);
  }

  findAnnotationById(annotationId: string | null): TextAnnotation | null {
    if (!annotationId) return null;
    return this.annotations().find((a) => a.id === annotationId) ?? null;
  }

  /**
   * Returns all cross-media targets (PDF <-> Video) directly connected via Concept Graph edges
   * to any node linked with the given annotationId.
   */
  getCrossTargetsForAnnotation(
    annotationId: string,
    targetKind: 'pdf' | 'video',
  ): CrossLinkTarget[] {
    const seedNodes = this.findNodesForAnnotation(annotationId);
    if (seedNodes.length === 0) return [];
    return this.collectCrossTargetsFromSeedNodes(
      seedNodes.map((n) => n.id),
      targetKind,
    );
  }

  getCrossTargetsForNode(nodeId: string, targetKind: 'pdf' | 'video'): CrossLinkTarget[] {
    return this.collectCrossTargetsFromSeedNodes([nodeId], targetKind);
  }

  private collectCrossTargetsFromSeedNodes(
    seedNodeIds: string[],
    targetKind: 'pdf' | 'video',
  ): CrossLinkTarget[] {
    const allNodes = this.nodes();
    const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
    const allEdges = this.edges();
    const seen = new Set<string>();
    const results: CrossLinkTarget[] = [];

    for (const seedId of seedNodeIds) {
      for (const edge of allEdges) {
        const neighborId =
          edge.fromNodeId === seedId
            ? edge.toNodeId
            : edge.toNodeId === seedId
              ? edge.fromNodeId
              : null;
        if (!neighborId || seen.has(neighborId)) continue;
        const neighbor = nodeMap.get(neighborId);
        if (!neighbor) continue;

        const isVideo =
          neighbor.styleJson?.sourceKind === 'video' ||
          typeof neighbor.styleJson?.sourceTimestampSec === 'number';
        const isPdf = !isVideo && neighbor.sourcePageNumber !== null;

        if (targetKind === 'video' && isVideo) {
          seen.add(neighborId);
          results.push({
            kind: 'video',
            blockId: neighbor.sourceBlockId,
            nodeId: neighbor.id,
            annotationId: neighbor.sourceAnnotationId,
            label: neighbor.label,
            relationLabel: edge.relationLabel,
            pageNumber: null,
            timestampSec: neighbor.styleJson?.sourceTimestampSec ?? 0,
          });
        } else if (targetKind === 'pdf' && isPdf) {
          seen.add(neighborId);
          results.push({
            kind: 'pdf',
            blockId: neighbor.sourceBlockId,
            nodeId: neighbor.id,
            annotationId: neighbor.sourceAnnotationId,
            label: neighbor.label,
            relationLabel: edge.relationLabel,
            pageNumber: neighbor.sourcePageNumber,
            timestampSec: null,
            sourceRectsJson: neighbor.sourceRectsJson ?? null,
          });
        }
      }
    }

    return results;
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

  requestJumpToVideoMoment(
    blockId: string | null,
    timestampSec: number,
    annotationId: string | null,
    nodeId: string | null,
  ): void {
    this.focusedNodeId.set(nodeId);
    this.focusedAnnotationId.set(annotationId);
    this.videoFocusRequest.set({
      blockId,
      timestampSec: Math.max(0, Math.floor(timestampSec)),
      annotationId,
      nodeId,
      token: ++this.seq,
    });
  }

  openCrossLinkDialog(req: Omit<CrossLinkRequest, 'token'>): void {
    this.crossLinkRequest.set({
      ...req,
      token: ++this.seq,
    });
  }

  closeCrossLinkDialog(): void {
    this.crossLinkRequest.set(null);
  }

  triggerGraphRefresh(): void {
    this.graphRefreshNeeded.set(++this.seq);
  }

  notifyAnnotationUpdated(annotation: TextAnnotation): void {
    this.annotationsByBlock.update((cur) => {
      const existing = cur[annotation.blockId] ?? [];
      return {
        ...cur,
        [annotation.blockId]: existing.map((a) => (a.id === annotation.id ? annotation : a)),
      };
    });
    this.annotationSynced.set({ annotation, token: ++this.seq });
  }

  notifyAnnotationDeleted(annotationId: string): void {
    this.annotationsByBlock.update((cur) => {
      const next: Record<string, TextAnnotation[]> = {};
      for (const [bId, list] of Object.entries(cur)) {
        next[bId] = list.filter((a) => a.id !== annotationId);
      }
      return next;
    });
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
