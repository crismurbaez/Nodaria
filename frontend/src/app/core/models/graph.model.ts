import { PdfAnnotationRect } from './annotation.model';

export type ConceptNodeShape = 'rounded' | 'rect' | 'pill' | 'diamond' | 'hexagon' | 'ellipse';
export type EdgePortSide = 'auto' | 'top' | 'right' | 'bottom' | 'left';
export type EdgeLineStyle = 'solid' | 'dashed' | 'dotted';
export type EdgeCurveType = 'curved' | 'straight' | 'orthogonal';
export type EdgeMarkerType = 'none' | 'arrow' | 'open_arrow' | 'dot' | 'diamond';

export interface ConceptNodeStyle {
  colorHex?: string;
  borderColorHex?: string;
  shape?: ConceptNodeShape;
  fontSize?: 'sm' | 'md' | 'lg';
  labelHtml?: string;
  width?: number;
  height?: number;
  sourceKind?: 'pdf' | 'video' | 'rich_text';
  sourceTimestampSec?: number | null;
  sourceEndSec?: number | null;
}

export interface ConceptEdgeStyle {
  fromPort?: EdgePortSide;
  toPort?: EdgePortSide;
  lineStyle?: EdgeLineStyle;
  curveType?: EdgeCurveType;
  startMarker?: EdgeMarkerType;
  endMarker?: EdgeMarkerType;
  colorHex?: string;
  controlOffsetX?: number;
  controlOffsetY?: number;
  labelT?: number;
  labelOffsetX?: number;
  labelOffsetY?: number;
  labelHtml?: string;
}

export interface ConceptNode {
  id: string;
  lessonId: string;
  label: string;
  summary: string | null;
  sourceBlockId: string | null;
  sourceAnnotationId: string | null;
  sourcePageNumber: number | null;
  sourcePdfFingerprint?: string | null;
  sourceRectsJson?: PdfAnnotationRect[] | null;
  styleJson?: ConceptNodeStyle | null;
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
  styleJson?: ConceptEdgeStyle | null;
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
  sourceRectsJson?: PdfAnnotationRect[] | null;
  styleJson?: ConceptNodeStyle | null;
  posX?: number | null;
  posY?: number | null;
}

export interface UpdateNodePayload {
  label?: string;
  summary?: string | null;
  posX?: number | null;
  posY?: number | null;
  sourcePageNumber?: number | null;
  sourceAnnotationId?: string | null;
  sourceRectsJson?: PdfAnnotationRect[] | null;
  styleJson?: ConceptNodeStyle | null;
}

export interface CreateEdgePayload {
  fromNodeId: string;
  toNodeId: string;
  relationLabel?: string | null;
  styleJson?: ConceptEdgeStyle | null;
}

export interface UpdateEdgePayload {
  fromNodeId?: string;
  toNodeId?: string;
  relationLabel?: string | null;
  styleJson?: ConceptEdgeStyle | null;
}
