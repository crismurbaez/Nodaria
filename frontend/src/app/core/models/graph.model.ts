export interface ConceptNode {
  id: string;
  lessonId: string;
  label: string;
  summary: string | null;
  sourceBlockId: string | null;
  sourceAnnotationId: string | null;
  sourcePageNumber: number | null;
  sourcePdfFingerprint?: string | null;
  posX: number | null;
  posY: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ConceptEdge {
  id: string;
  lessonId: string;
  fromNodeId: string;
  toNodeId: string;
  relationLabel: string | null;
  createdAt?: string;
}

export interface LessonGraph {
  nodes: ConceptNode[];
  edges: ConceptEdge[];
}

export interface CreateNodePayload {
  label: string;
  summary?: string | null;
  sourceBlockId?: string | null;
  sourceAnnotationId?: string | null;
  sourcePageNumber?: number | null;
  sourcePdfFingerprint?: string | null;
  posX?: number | null;
  posY?: number | null;
}

export interface UpdateNodePayload {
  label?: string;
  summary?: string | null;
  posX?: number | null;
  posY?: number | null;
  sourcePageNumber?: number | null;
}

export interface CreateEdgePayload {
  fromNodeId: string;
  toNodeId: string;
  relationLabel?: string | null;
}
