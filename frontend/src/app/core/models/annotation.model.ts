export type AnnotationType = 'highlight' | 'underline' | 'note';

export interface PdfAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NoteFormatConfig {
  fontSize?: 'sm' | 'md' | 'lg';
  fontSizePx?: number;
  bgColorHex?: string | null;
  boxWidth?: number;
  boxHeight?: number;
  isFreeNote?: boolean;
  kind?: 'note' | 'free_text';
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
