import { computed, inject, Injectable, signal } from '@angular/core';
import { PdfAnnotationRect, TextAnnotation } from '../models/annotation.model';
import { ConceptEdge, ConceptNode } from '../models/graph.model';
import {
  StudyStateSnapshotPayload,
  WindowSyncEnvelope,
  WindowSyncService,
} from './window-sync.service';

export type RelationEndpointKind =
  | 'pdf_markup'
  | 'node'
  | 'video_moment'
  | 'note'
  | 'free_text';

/**
 * Strict navigation priority requested by user:
 * 1. PDF -> 2. Nodo -> 3. Video -> 4. Nota -> 5. Texto libre
 */
export const RELATION_PRIORITY: Record<RelationEndpointKind, number> = {
  pdf_markup: 1,
  node: 2,
  video_moment: 3,
  note: 4,
  free_text: 5,
};

export interface RelationEndpoint {
  kind: RelationEndpointKind;
  media: 'pdf' | 'video' | 'graph';
  blockId: string | null;
  annotationId?: string | null;
  nodeId?: string | null;
  pageNumber?: number | null;
  rectsJson?: PdfAnnotationRect[] | null;
  timestampSec?: number | null;
  endSec?: number | null;
  label: string;
}

export interface StudyRelation {
  id: string;
  lessonId: string;
  from: RelationEndpoint;
  to: RelationEndpoint;
  relationLabel: string | null;
  createdAt: string;
}

export interface ResolvedRelationTarget {
  relationId: string | null;
  endpoint: RelationEndpoint;
  relationLabel: string | null;
  priority: number;
}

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
  sourceKind: 'pdf' | 'video' | 'node';
  sourceEndpointKind?: RelationEndpointKind;
  sourceBlockId: string | null;
  sourceAnnotationId?: string | null;
  sourceNodeId?: string | null;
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

const RELATIONS_STORAGE_KEY = 'nodaria_direct_relations_v1';

export function classifyAnnotationEndpointKind(ann: TextAnnotation): RelationEndpointKind {
  if (ann.annotationType === 'note') {
    return ann.noteFormatJson?.kind === 'free_text' ? 'free_text' : 'note';
  }
  return 'pdf_markup';
}

export function formatEndpointKindLabel(kind: RelationEndpointKind): string {
  if (kind === 'pdf_markup') return 'PDF';
  if (kind === 'node') return 'Nodo';
  if (kind === 'video_moment') return 'Video';
  if (kind === 'note') return 'Nota';
  return 'Texto libre';
}

@Injectable({ providedIn: 'root' })
export class StudyLinkService {
  private readonly windowSync = inject(WindowSyncService);

  readonly activeLessonId = signal<string | null>(null);
  readonly nodes = signal<ConceptNode[]>([]);
  readonly edges = signal<ConceptEdge[]>([]);
  readonly relations = signal<StudyRelation[]>(this.readAllRelations());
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
  private applyingRemote = false;

  constructor() {
    this.windowSync.messages$.subscribe((msg) => this.handleRemoteSyncMessage(msg));
  }

  setActiveLessonId(lessonId: string | null): void {
    this.activeLessonId.set(lessonId);
  }

  private broadcastIfLocal(
    type: Parameters<WindowSyncService['post']>[1],
    payload?: unknown,
  ): void {
    if (this.applyingRemote) return;
    const lessonId = this.activeLessonId() ?? this.windowSync.popoutLessonId();
    if (!lessonId) return;
    this.windowSync.post(lessonId, type, payload);
  }

  private handleRemoteSyncMessage(msg: WindowSyncEnvelope): void {
    const currentLesson = this.activeLessonId() ?? this.windowSync.popoutLessonId();
    if (msg.lessonId && currentLesson && msg.lessonId !== currentLesson) {
      return;
    }

    if (msg.type === 'state_request') {
      if (!this.windowSync.isPopoutMode() && currentLesson) {
        const snapshot: StudyStateSnapshotPayload = {
          nodes: this.nodes(),
          edges: this.edges(),
          annotationsByBlock: this.annotationsByBlock(),
          relations: this.relations(),
          activeVideoTimeByBlock: this.activeVideoTimeByBlock(),
          activePdfPageByBlock: this.activePdfPageByBlock(),
          focusedAnnotationId: this.focusedAnnotationId(),
          focusedNodeId: this.focusedNodeId(),
        };
        this.windowSync.post(currentLesson, 'state_snapshot', snapshot);
      }
      return;
    }

    this.applyingRemote = true;
    try {
      switch (msg.type) {
        case 'state_snapshot': {
          const snap = msg.payload as StudyStateSnapshotPayload | undefined;
          if (!snap) break;
          if (Array.isArray(snap.nodes) && Array.isArray(snap.edges)) {
            this.nodes.set(snap.nodes);
            this.edges.set(snap.edges);
          }
          if (snap.annotationsByBlock && typeof snap.annotationsByBlock === 'object') {
            this.annotationsByBlock.update((cur) => ({ ...snap.annotationsByBlock, ...cur }));
          }
          if (Array.isArray(snap.relations)) {
            this.relations.set(snap.relations);
          }
          if (snap.activeVideoTimeByBlock) {
            this.activeVideoTimeByBlock.update((cur) => ({
              ...cur,
              ...snap.activeVideoTimeByBlock,
            }));
          }
          if (snap.activePdfPageByBlock) {
            this.activePdfPageByBlock.update((cur) => ({
              ...cur,
              ...snap.activePdfPageByBlock,
            }));
          }
          this.focusedAnnotationId.set(snap.focusedAnnotationId ?? null);
          this.focusedNodeId.set(snap.focusedNodeId ?? null);
          break;
        }
        case 'graph_snapshot': {
          const p = msg.payload as { nodes: ConceptNode[]; edges: ConceptEdge[] } | undefined;
          if (p) {
            this.nodes.set(p.nodes);
            this.edges.set(p.edges);
          }
          break;
        }
        case 'graph_refresh': {
          this.graphRefreshNeeded.set(++this.seq);
          break;
        }
        case 'block_annotations': {
          const p = msg.payload as { blockId: string; annotations: TextAnnotation[] } | undefined;
          if (p?.blockId && Array.isArray(p.annotations)) {
            this.annotationsByBlock.update((cur) => ({
              ...cur,
              [p.blockId]: p.annotations,
            }));
          }
          break;
        }
        case 'annotation_updated': {
          const ann = msg.payload as TextAnnotation | undefined;
          if (ann) this.notifyAnnotationUpdated(ann);
          break;
        }
        case 'annotation_deleted': {
          const p = msg.payload as { annotationId: string } | undefined;
          if (p?.annotationId) this.notifyAnnotationDeleted(p.annotationId);
          break;
        }
        case 'node_updated': {
          const node = msg.payload as ConceptNode | undefined;
          if (node) this.notifyNodeUpdated(node);
          break;
        }
        case 'node_deleted': {
          const p = msg.payload as { nodeId: string } | undefined;
          if (p?.nodeId) this.notifyNodeDeleted(p.nodeId);
          break;
        }
        case 'relations_updated': {
          const list = msg.payload as StudyRelation[] | undefined;
          if (Array.isArray(list)) {
            this.relations.set(list);
          }
          break;
        }
        case 'pdf_page_changed': {
          const p = msg.payload as { blockId: string; pageNumber: number } | undefined;
          if (p?.blockId) {
            this.activePdfPageByBlock.update((cur) => ({ ...cur, [p.blockId]: p.pageNumber }));
          }
          break;
        }
        case 'video_time_changed': {
          const p = msg.payload as { blockId: string; seconds: number } | undefined;
          if (p?.blockId) {
            this.activeVideoTimeByBlock.update((cur) => ({ ...cur, [p.blockId]: p.seconds }));
          }
          break;
        }
        case 'focus_annotation': {
          const p = msg.payload as { annotationId: string | null } | undefined;
          if (p) this.focusAnnotation(p.annotationId);
          break;
        }
        case 'focus_node': {
          const p = msg.payload as { node: ConceptNode | null } | undefined;
          if (p) this.focusNode(p.node);
          break;
        }
        case 'clear_focus': {
          this.clearFocus();
          break;
        }
        case 'jump_graph': {
          const p = msg.payload as { nodeId: string; annotationId: string | null } | undefined;
          if (p?.nodeId) this.requestJumpToGraphNode(p.nodeId, p.annotationId);
          break;
        }
        case 'jump_pdf': {
          const p = msg.payload as
            | {
                blockId: string | null;
                pageNumber: number;
                annotationId: string | null;
                nodeId: string | null;
                nodeLabel?: string | null;
                sourceRectsJson?: PdfAnnotationRect[] | null;
              }
            | undefined;
          if (p) {
            this.requestJumpToPdfAnnotation(
              p.blockId,
              p.pageNumber,
              p.annotationId,
              p.nodeId,
              p.nodeLabel,
              p.sourceRectsJson,
            );
          }
          break;
        }
        case 'jump_video': {
          const p = msg.payload as
            | {
                blockId: string | null;
                timestampSec: number;
                annotationId: string | null;
                nodeId: string | null;
              }
            | undefined;
          if (p) {
            this.requestJumpToVideoMoment(p.blockId, p.timestampSec, p.annotationId, p.nodeId);
          }
          break;
        }
        default:
          break;
      }
    } finally {
      this.applyingRemote = false;
    }
  }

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

  /** Emits whenever the user adds, updates, or deletes a direct cross-link relation (triggers auto-sync). */
  readonly relationsMutated = signal<{ lessonId: string; tick: number } | null>(null);
  private relationsMutatedSeq = 0;

  // --- Direct Relations CRUD (No Forced Concept Nodes!) ---
  addRelation(
    lessonId: string,
    from: RelationEndpoint,
    to: RelationEndpoint,
    relationLabel: string | null = null,
  ): StudyRelation {
    const cleanLabel = relationLabel?.trim() || null;
    const fromKey = this.endpointKey(from);
    const toKey = this.endpointKey(to);
    const existing = this.relations().find(
      (r) =>
        r.lessonId === lessonId &&
        ((this.endpointKey(r.from) === fromKey && this.endpointKey(r.to) === toKey) ||
          (this.endpointKey(r.from) === toKey && this.endpointKey(r.to) === fromKey)),
    );
    if (existing) {
      if (cleanLabel && existing.relationLabel !== cleanLabel) {
        const updated = { ...existing, relationLabel: cleanLabel };
        const next = this.relations().map((r) => (r.id === existing.id ? updated : r));
        this.relations.set(next);
        this.persistAllRelations(next);
        this.broadcastIfLocal('relations_updated', next);
        this.relationsMutated.set({ lessonId, tick: ++this.relationsMutatedSeq });
        return updated;
      }
      return existing;
    }

    const created: StudyRelation = {
      id: `rel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      lessonId,
      from,
      to,
      relationLabel: cleanLabel,
      createdAt: new Date().toISOString(),
    };
    const next = [...this.relations(), created];
    this.relations.set(next);
    this.persistAllRelations(next);
    this.broadcastIfLocal('relations_updated', next);
    this.relationsMutated.set({ lessonId, tick: ++this.relationsMutatedSeq });
    return created;
  }

  removeRelation(relationId: string): void {
    const removed = this.relations().find((r) => r.id === relationId);
    const next = this.relations().filter((r) => r.id !== relationId);
    this.relations.set(next);
    this.persistAllRelations(next);
    this.broadcastIfLocal('relations_updated', next);
    if (removed) {
      this.relationsMutated.set({ lessonId: removed.lessonId, tick: ++this.relationsMutatedSeq });
    }
  }

  replaceAllRelations(list: StudyRelation[]): void {
    this.relations.set(list);
    this.persistAllRelations(list);
    this.broadcastIfLocal('relations_updated', list);
  }

  getRelationsForLesson(lessonId: string): StudyRelation[] {
    return this.relations().filter((r) => r.lessonId === lessonId);
  }

  getDirectRelationsForVideoBlock(blockId: string): StudyRelation[] {
    return this.relations().filter(
      (r) =>
        (r.from.media === 'video' && r.from.blockId === blockId) ||
        (r.to.media === 'video' && r.to.blockId === blockId),
    );
  }

  /**
   * Returns ALL related targets for an annotation (direct relations + linked Concept Nodes + graph neighbors),
   * sorted strictly by:
   * - Direct targets first: 1. PDF -> 2. Nodo -> 3. Video -> 4. Nota -> 5. Texto libre
   * - Indirect (2-hop) graph neighbors after direct targets, so a neighbor node's PDF/Video origin
   *   NEVER hijacks jumping to the annotation's own linked Concept Node.
   */
  getResolvedTargetsForAnnotation(ann: TextAnnotation): ResolvedRelationTarget[] {
    const targets: ResolvedRelationTarget[] = [];
    const seen = new Set<string>();
    const pushTarget = (t: ResolvedRelationTarget) => {
      const k = this.endpointKey(t.endpoint);
      // Skip pointing back to the same annotation itself, EXCEPT when the target is its linked Concept Node!
      if (t.endpoint.kind !== 'node' && t.endpoint.annotationId === ann.id) return;
      if (seen.has(k)) return;
      seen.add(k);
      targets.push(t);
    };

    // 1. Direct StudyRelations touching this annotation
    for (const rel of this.relations()) {
      if (rel.from.annotationId === ann.id) {
        pushTarget({
          relationId: rel.id,
          endpoint: rel.to,
          relationLabel: rel.relationLabel,
          priority: RELATION_PRIORITY[rel.to.kind],
        });
      } else if (rel.to.annotationId === ann.id) {
        pushTarget({
          relationId: rel.id,
          endpoint: rel.from,
          relationLabel: rel.relationLabel,
          priority: RELATION_PRIORITY[rel.from.kind],
        });
      }
    }

    // 2. Linked Concept Nodes (Priority 2: Nodo) & their indirect graph neighbors (lower priority)
    const linkedNodes = this.findNodesForAnnotation(ann.id);
    for (const node of linkedNodes) {
      pushTarget({
        relationId: null,
        endpoint: {
          kind: 'node',
          media: 'graph',
          blockId: node.sourceBlockId,
          nodeId: node.id,
          annotationId: node.sourceAnnotationId,
          label: node.label,
        },
        relationLabel: null,
        priority: RELATION_PRIORITY.node,
      });

      // Graph neighbors of this node (2-hop indirect targets: kept available in right-click menu,
      // but ranked after direct targets so double-clicking the highlight opens its own Concept Node!)
      for (const edge of this.edges()) {
        const neighborId =
          edge.fromNodeId === node.id
            ? edge.toNodeId
            : edge.toNodeId === node.id
              ? edge.fromNodeId
              : null;
        if (!neighborId) continue;
        const nb = this.nodes().find((n) => n.id === neighborId);
        if (!nb) continue;
        const nbEndpoint = this.nodeToBestEndpoint(nb);
        pushTarget({
          relationId: null,
          endpoint: nbEndpoint,
          relationLabel: edge.relationLabel,
          priority: 10 + RELATION_PRIORITY[nbEndpoint.kind],
        });
      }
    }

    return targets.sort((a, b) => a.priority - b.priority);
  }

  /**
   * Returns ALL related targets for a Concept Node (its PDF/Video origin + direct StudyRelations + graph neighbors),
   * sorted strictly by: 1. PDF -> 2. Nodo -> 3. Video -> 4. Nota -> 5. Texto libre
   */
  getResolvedTargetsForNode(node: ConceptNode): ResolvedRelationTarget[] {
    const targets: ResolvedRelationTarget[] = [];
    const seen = new Set<string>();
    const pushTarget = (t: ResolvedRelationTarget) => {
      const k = this.endpointKey(t.endpoint);
      if (t.endpoint.nodeId === node.id && t.endpoint.kind === 'node') return;
      if (seen.has(k)) return;
      seen.add(k);
      targets.push(t);
    };

    // 1. Direct StudyRelations touching this node
    for (const rel of this.relations()) {
      if (rel.from.nodeId === node.id) {
        pushTarget({
          relationId: rel.id,
          endpoint: rel.to,
          relationLabel: rel.relationLabel,
          priority: RELATION_PRIORITY[rel.to.kind],
        });
      } else if (rel.to.nodeId === node.id) {
        pushTarget({
          relationId: rel.id,
          endpoint: rel.from,
          relationLabel: rel.relationLabel,
          priority: RELATION_PRIORITY[rel.from.kind],
        });
      }
    }

    // 2. Node's own source (PDF or Video or Note/FreeText)
    const ownAnn = this.findAnnotationById(node.sourceAnnotationId);
    const isVideo =
      node.styleJson?.sourceKind === 'video' ||
      typeof node.styleJson?.sourceTimestampSec === 'number';
    if (isVideo) {
      const kind: RelationEndpointKind = ownAnn
        ? classifyAnnotationEndpointKind(ownAnn)
        : 'video_moment';
      pushTarget({
        relationId: null,
        endpoint: {
          kind,
          media: 'video',
          blockId: node.sourceBlockId,
          annotationId: node.sourceAnnotationId,
          nodeId: node.id,
          timestampSec: node.styleJson?.sourceTimestampSec ?? ownAnn?.noteFormatJson?.videoStartSec ?? 0,
          endSec: node.styleJson?.sourceEndSec ?? ownAnn?.noteFormatJson?.videoEndSec ?? null,
          label: node.label,
        },
        relationLabel: 'Origen',
        priority: RELATION_PRIORITY[kind],
      });
    } else if (node.sourcePageNumber !== null) {
      const kind: RelationEndpointKind = ownAnn
        ? classifyAnnotationEndpointKind(ownAnn)
        : 'pdf_markup';
      pushTarget({
        relationId: null,
        endpoint: {
          kind,
          media: 'pdf',
          blockId: node.sourceBlockId,
          annotationId: node.sourceAnnotationId,
          nodeId: node.id,
          pageNumber: node.sourcePageNumber,
          rectsJson: node.sourceRectsJson ?? ownAnn?.rectsJson ?? null,
          label: node.label,
        },
        relationLabel: 'Origen',
        priority: RELATION_PRIORITY[kind],
      });
    }

    return targets.sort((a, b) => a.priority - b.priority);
  }

  /**
   * Navigates directly to ANY resolved target endpoint (PDF, Node, Video, Note, or Free Text).
   */
  navigateToTarget(target: ResolvedRelationTarget): void {
    const ep = target.endpoint;
    if (ep.kind === 'node' && ep.nodeId) {
      this.requestJumpToGraphNode(ep.nodeId, ep.annotationId ?? null);
      return;
    }
    if (ep.media === 'video') {
      this.requestJumpToVideoMoment(
        ep.blockId,
        ep.timestampSec ?? 0,
        ep.annotationId ?? null,
        ep.nodeId ?? null,
      );
      return;
    }
    if (ep.media === 'pdf') {
      this.requestJumpToPdfAnnotation(
        ep.blockId,
        ep.pageNumber ?? 1,
        ep.annotationId ?? null,
        ep.nodeId ?? null,
        ep.label,
        ep.rectsJson ?? null,
      );
    }
  }

  private nodeToBestEndpoint(node: ConceptNode): RelationEndpoint {
    const ownAnn = this.findAnnotationById(node.sourceAnnotationId);
    const isVideo =
      node.styleJson?.sourceKind === 'video' ||
      typeof node.styleJson?.sourceTimestampSec === 'number';
    if (isVideo) {
      const kind: RelationEndpointKind = ownAnn
        ? classifyAnnotationEndpointKind(ownAnn)
        : 'video_moment';
      return {
        kind,
        media: 'video',
        blockId: node.sourceBlockId,
        nodeId: node.id,
        annotationId: node.sourceAnnotationId,
        timestampSec: node.styleJson?.sourceTimestampSec ?? 0,
        endSec: node.styleJson?.sourceEndSec ?? null,
        label: node.label,
      };
    }
    if (node.sourcePageNumber !== null) {
      const kind: RelationEndpointKind = ownAnn
        ? classifyAnnotationEndpointKind(ownAnn)
        : 'pdf_markup';
      return {
        kind,
        media: 'pdf',
        blockId: node.sourceBlockId,
        nodeId: node.id,
        annotationId: node.sourceAnnotationId,
        pageNumber: node.sourcePageNumber,
        rectsJson: node.sourceRectsJson ?? null,
        label: node.label,
      };
    }
    return {
      kind: 'node',
      media: 'graph',
      blockId: node.sourceBlockId,
      nodeId: node.id,
      annotationId: node.sourceAnnotationId,
      label: node.label,
    };
  }

  private endpointKey(ep: RelationEndpoint): string {
    if (ep.kind === 'node' && ep.nodeId) return `node:${ep.nodeId}`;
    if (ep.annotationId) return `ann:${ep.annotationId}`;
    if (ep.media === 'video') return `vid:${ep.blockId ?? ''}:${ep.timestampSec ?? 0}`;
    if (ep.media === 'pdf') return `pdf:${ep.blockId ?? ''}:${ep.pageNumber ?? 1}`;
    return `${ep.kind}:${ep.label}`;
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
      // Also include nodes directly linked via StudyRelation
      for (const rel of this.relations()) {
        if (rel.from.annotationId === fAnnId && rel.to.nodeId) seedNodes.push(rel.to.nodeId);
        if (rel.to.annotationId === fAnnId && rel.from.nodeId) seedNodes.push(rel.from.nodeId);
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
    const fNodeId = this.focusedNodeId();
    if (fAnnId) {
      result.add(fAnnId);
      // Include direct StudyRelation partners
      for (const rel of this.relations()) {
        if (rel.from.annotationId === fAnnId && rel.to.annotationId) {
          result.add(rel.to.annotationId);
        } else if (rel.to.annotationId === fAnnId && rel.from.annotationId) {
          result.add(rel.from.annotationId);
        }
      }
    }
    if (fNodeId) {
      for (const rel of this.relations()) {
        if (rel.from.nodeId === fNodeId && rel.to.annotationId) {
          result.add(rel.to.annotationId);
        } else if (rel.to.nodeId === fNodeId && rel.from.annotationId) {
          result.add(rel.from.annotationId);
        }
      }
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
    this.broadcastIfLocal('graph_snapshot', { nodes, edges });
  }

  setBlockAnnotations(blockId: string, annotations: TextAnnotation[]): void {
    this.annotationsByBlock.update((cur) => ({
      ...cur,
      [blockId]: annotations,
    }));
    this.broadcastIfLocal('block_annotations', { blockId, annotations });
  }

  setAnnotationsSnapshot(annotations: TextAnnotation[], blockId?: string): void {
    const resolvedBlockId = blockId ?? annotations[0]?.blockId;
    if (resolvedBlockId) {
      this.setBlockAnnotations(resolvedBlockId, annotations);
    }
  }

  reportVideoTime(blockId: string, seconds: number): void {
    const rounded = Math.max(0, Math.floor(seconds));
    if (this.activeVideoTimeByBlock()[blockId] === rounded) return;
    this.activeVideoTimeByBlock.update((cur) => ({ ...cur, [blockId]: rounded }));
    this.broadcastIfLocal('video_time_changed', { blockId, seconds: rounded });
  }

  reportPdfPage(blockId: string, pageNumber: number): void {
    if (this.activePdfPageByBlock()[blockId] === pageNumber) return;
    this.activePdfPageByBlock.update((cur) => ({ ...cur, [blockId]: pageNumber }));
    this.broadcastIfLocal('pdf_page_changed', { blockId, pageNumber });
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

  getCrossTargetsForAnnotation(
    annotationId: string,
    targetKind: 'pdf' | 'video',
  ): CrossLinkTarget[] {
    const ann = this.findAnnotationById(annotationId);
    const out: CrossLinkTarget[] = [];
    const seen = new Set<string>();

    // Direct StudyRelations first
    for (const rel of this.relations()) {
      const other =
        rel.from.annotationId === annotationId
          ? rel.to
          : rel.to.annotationId === annotationId
            ? rel.from
            : null;
      if (!other || other.media !== targetKind) continue;
      const k = this.endpointKey(other);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        kind: targetKind,
        blockId: other.blockId,
        nodeId: other.nodeId ?? rel.id,
        annotationId: other.annotationId ?? null,
        label: other.label,
        relationLabel: rel.relationLabel,
        pageNumber: other.pageNumber ?? null,
        timestampSec: other.timestampSec ?? null,
        sourceRectsJson: other.rectsJson ?? null,
      });
    }

    // Plus any Concept Graph edges if linked to a node
    if (ann) {
      const seedNodes = this.findNodesForAnnotation(ann.id);
      const fromGraph = this.collectCrossTargetsFromSeedNodes(
        seedNodes.map((n) => n.id),
        targetKind,
      );
      for (const item of fromGraph) {
        const k = item.annotationId
          ? `ann:${item.annotationId}`
          : item.kind === 'video'
            ? `vid:${item.blockId ?? ''}:${item.timestampSec ?? 0}`
            : `pdf:${item.blockId ?? ''}:${item.pageNumber ?? 1}`;
        if (!seen.has(k)) {
          seen.add(k);
          out.push(item);
        }
      }
    }

    return out;
  }

  getCrossTargetsForNode(nodeId: string, targetKind: 'pdf' | 'video'): CrossLinkTarget[] {
    const out = this.collectCrossTargetsFromSeedNodes([nodeId], targetKind);
    const seen = new Set(out.map((o) => o.nodeId));
    for (const rel of this.relations()) {
      const other =
        rel.from.nodeId === nodeId ? rel.to : rel.to.nodeId === nodeId ? rel.from : null;
      if (!other || other.media !== targetKind) continue;
      const key = other.nodeId ?? rel.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: targetKind,
        blockId: other.blockId,
        nodeId: key,
        annotationId: other.annotationId ?? null,
        label: other.label,
        relationLabel: rel.relationLabel,
        pageNumber: other.pageNumber ?? null,
        timestampSec: other.timestampSec ?? null,
        sourceRectsJson: other.rectsJson ?? null,
      });
    }
    return out;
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
      this.broadcastIfLocal('focus_annotation', { annotationId: null });
      return;
    }
    const linked = this.findNodesForAnnotation(annotationId);
    this.focusedNodeId.set(linked.length > 0 ? linked[0].id : null);
    this.broadcastIfLocal('focus_annotation', { annotationId });
  }

  focusNode(node: ConceptNode | null): void {
    this.focusedNodeId.set(node?.id ?? null);
    this.focusedAnnotationId.set(node?.sourceAnnotationId ?? null);
    this.broadcastIfLocal('focus_node', { node });
  }

  clearFocus(): void {
    this.focusedAnnotationId.set(null);
    this.focusedNodeId.set(null);
    this.broadcastIfLocal('clear_focus');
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
    this.broadcastIfLocal('jump_graph', { nodeId, annotationId });
    const lessonId = this.activeLessonId();
    if (!this.applyingRemote && lessonId && this.windowSync.isSectionDetached(lessonId, 'section:graph')) {
      this.windowSync.focusDetachedSection(lessonId, 'section:graph');
    }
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
    this.broadcastIfLocal('jump_pdf', {
      blockId,
      pageNumber,
      annotationId,
      nodeId,
      nodeLabel: nodeLabel ?? null,
      sourceRectsJson: sourceRectsJson ?? null,
    });
    const lessonId = this.activeLessonId();
    if (
      !this.applyingRemote &&
      lessonId &&
      blockId &&
      this.windowSync.isSectionDetached(lessonId, `block:${blockId}`)
    ) {
      this.windowSync.focusDetachedSection(lessonId, `block:${blockId}`);
    }
  }

  requestJumpToVideoMoment(
    blockId: string | null,
    timestampSec: number,
    annotationId: string | null,
    nodeId: string | null,
  ): void {
    this.focusedNodeId.set(nodeId);
    this.focusedAnnotationId.set(annotationId);
    const safeSec = Math.max(0, Math.floor(timestampSec));
    this.videoFocusRequest.set({
      blockId,
      timestampSec: safeSec,
      annotationId,
      nodeId,
      token: ++this.seq,
    });
    this.broadcastIfLocal('jump_video', {
      blockId,
      timestampSec: safeSec,
      annotationId,
      nodeId,
    });
    const lessonId = this.activeLessonId();
    if (
      !this.applyingRemote &&
      lessonId &&
      blockId &&
      this.windowSync.isSectionDetached(lessonId, `block:${blockId}`)
    ) {
      this.windowSync.focusDetachedSection(lessonId, `block:${blockId}`);
    }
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
    this.broadcastIfLocal('graph_refresh');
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
    this.broadcastIfLocal('annotation_updated', annotation);
  }

  notifyAnnotationDeleted(annotationId: string): void {
    this.annotationsByBlock.update((cur) => {
      const next: Record<string, TextAnnotation[]> = {};
      for (const [bId, list] of Object.entries(cur)) {
        next[bId] = list.filter((a) => a.id !== annotationId);
      }
      return next;
    });
    // Also clean up direct relations pointing to this deleted annotation
    const nextRels = this.relations().filter(
      (r) => r.from.annotationId !== annotationId && r.to.annotationId !== annotationId,
    );
    if (nextRels.length !== this.relations().length) {
      this.relations.set(nextRels);
      this.persistAllRelations(nextRels);
    }
    this.annotationDeleted.set({ annotationId, token: ++this.seq });
    this.broadcastIfLocal('annotation_deleted', { annotationId });
  }

  notifyNodeUpdated(node: ConceptNode): void {
    this.nodes.set(this.nodes().map((n) => (n.id === node.id ? node : n)));
    this.nodeSynced.set({ node, token: ++this.seq });
    this.broadcastIfLocal('node_updated', node);
  }

  notifyNodeDeleted(nodeId: string): void {
    this.nodes.set(this.nodes().filter((n) => n.id !== nodeId));
    this.edges.set(
      this.edges().filter((e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId),
    );
    const nextRels = this.relations().filter(
      (r) => r.from.nodeId !== nodeId && r.to.nodeId !== nodeId,
    );
    if (nextRels.length !== this.relations().length) {
      this.relations.set(nextRels);
      this.persistAllRelations(nextRels);
    }
    this.nodeDeleted.set({ nodeId, token: ++this.seq });
    this.broadcastIfLocal('node_deleted', { nodeId });
  }

  private readAllRelations(): StudyRelation[] {
    try {
      const raw = localStorage.getItem(RELATIONS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as StudyRelation[]) : [];
    } catch {
      return [];
    }
  }

  private persistAllRelations(list: StudyRelation[]): void {
    try {
      localStorage.setItem(RELATIONS_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // Ignore quota errors
    }
  }
}
