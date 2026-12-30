export type AnnotationType = 'highlight' | 'underline' | 'note';

export interface PdfAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PdfDrawingShapeType =
  | 'ink'
  | 'circle'
  | 'square'
  | 'line'
  | 'polyline'
  | 'polygon'
  | 'stamp';

export interface PdfDrawingVectorOp {
  /** SVG path commands in normalized 0..1000 page coordinates */
  d: string;
  /** Stroke color hex or null when not stroked */
  stroke?: string | null;
  /** Fill color hex or null when not filled */
  fill?: string | null;
  /** SVG fill-rule */
  fillRule?: 'nonzero' | 'evenodd';
  /** Stroke width normalized relative to page width (0..1) */
  strokeWidthNorm?: number;
  /** Opacity (0..1) */
  opacity?: number;
  /** Dashed stroke flag */
  dashed?: boolean;
}

export interface PdfDrawingData {
  shapeType: PdfDrawingShapeType;
  /** Stroke width normalized relative to page width (0..1) */
  strokeWidthNorm: number;
  /** Optional stroke opacity (0..1) */
  opacity?: number;
  /** Optional dashed stroke style */
  dashed?: boolean;
  /** Optional fill color (hex) for closed shapes */
  fillColorHex?: string | null;
  /**
   * Pixel-faithful vector path operations extracted directly from the PDF annotation's
   * /AP appearance stream (handles calligraphic ink, Bézier arrows, curves, ovals & shapes).
   */
  vectorOps?: PdfDrawingVectorOp[];
  /** Transparent PNG fallback extracted via PDF.js canvas diff when /AP cannot be vectorized */
  rasterDataUrl?: string;
  /** Normalized translation delta applied when user drags the drawing in Nodaria */
  offsetX?: number;
  offsetY?: number;
  /** Original normalized bounding box captured before first resize/move of /AP vectorOps */
  origBox?: PdfAnnotationRect;
  /** Set true when user explicitly recolors the drawing in Nodaria */
  colorOverridden?: boolean;
  /** Set true when user explicitly changes stroke width or dash style in Nodaria */
  styleOverridden?: boolean;
  /**
   * Normalized 0..1 page points (fallback & /InkList export):
   * - ink: array of freehand strokes, each stroke is [x, y][]
   * - line / polyline / polygon: single point list in strokes[0]
   * - circle / square: geometry comes from rectsJson[0]
   */
  strokes?: Array<Array<[number, number]>>;
  /** Optional ISO 32000 line endings [start, end] (e.g. 'None', 'OpenArrow', 'ClosedArrow') */
  lineEndings?: [string, string];
}

export interface NoteFormatConfig {
  fontSize?: 'sm' | 'md' | 'lg';
  fontSizePx?: number;
  bgColorHex?: string | null;
  boxWidth?: number;
  boxHeight?: number;
  isFreeNote?: boolean;
  kind?: 'note' | 'free_text' | 'drawing';
  drawing?: PdfDrawingData | null;
  notePos?: { x: number; y: number };
  videoStartSec?: number | null;
  videoEndSec?: number | null;
}

export interface TextAnnotation {
  id: string;
  blockId: string;
  annotationType: AnnotationType;
  colorHex: string;
  startOffset: number | null;
  endOffset: number | null;
  pageNumber: number | null;
  rectsJson: PdfAnnotationRect[] | null;
  selectedText: string | null;
  externalUid?: string | null;
  noteText: string | null;
  groupTitle?: string | null;
  noteFormatJson?: NoteFormatConfig | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateRichTextAnnotationPayload {
  annotationType: AnnotationType;
  colorHex?: string;
  startOffset: number;
  endOffset: number;
  selectedText?: string | null;
  noteText?: string | null;
  groupTitle?: string | null;
  noteFormatJson?: NoteFormatConfig | null;
}

export interface CreatePdfAnnotationPayload {
  annotationType: AnnotationType;
  colorHex?: string;
  pageNumber: number;
  rectsJson: PdfAnnotationRect[];
  selectedText?: string | null;
  externalUid?: string | null;
  noteText?: string | null;
  groupTitle?: string | null;
  noteFormatJson?: NoteFormatConfig | null;
}

export interface CreateVideoAnnotationPayload {
  annotationType: AnnotationType;
  colorHex?: string;
  rectsJson?: PdfAnnotationRect[];
  selectedText?: string | null;
  noteText?: string | null;
  groupTitle?: string | null;
  noteFormatJson?: NoteFormatConfig | null;
}

export interface UpdateAnnotationPayload {
  annotationType?: AnnotationType;
  colorHex?: string;
  noteText?: string | null;
  selectedText?: string | null;
  externalUid?: string | null;
  pageNumber?: number;
  rectsJson?: PdfAnnotationRect[];
  groupTitle?: string | null;
  noteFormatJson?: NoteFormatConfig | null;
}
