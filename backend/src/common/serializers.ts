import {
  ConceptEdge,
  ConceptNode,
  Lesson,
  LessonBlock,
  TextAnnotation,
  VideoCheckpoint,
} from '@prisma/client';
import { PdfAnnotationRect } from './validators';

export interface SerializedCheckpoint {
  id: string;
  blockId: string;
  timestampSec: number;
  questionType: string;
  prompt: string;
  options?: string[];
  correctOptionIndex?: number;
  referenceAnswer?: string;
  explanation?: string;
  createdAt: string;
}

export interface NoteFormatConfig {
  fontSize?: 'sm' | 'md' | 'lg';
  isFreeNote?: boolean;
  kind?: 'note' | 'free_text';
  notePos?: { x: number; y: number };
}

export interface SerializedAnnotation {
  id: string;
  blockId: string;
  annotationType: string;
  colorHex: string;
  startOffset: number | null;
  endOffset: number | null;
  pageNumber: number | null;
  rectsJson: PdfAnnotationRect[] | null;
  selectedText: string | null;
  externalUid: string | null;
  noteText: string | null;
  groupTitle: string | null;
  noteFormatJson: NoteFormatConfig | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedConceptNode {
  id: string;
  lessonId: string;
  label: string;
  summary: string | null;
  sourceBlockId: string | null;
  sourceAnnotationId: string | null;
  sourcePageNumber: number | null;
  sourcePdfFingerprint: string | null;
  sourceRectsJson: PdfAnnotationRect[] | null;
  styleJson: Record<string, unknown> | null;
  posX: number | null;
  posY: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedConceptEdge {
  id: string;
  lessonId: string;
  fromNodeId: string;
  toNodeId: string;
  relationLabel: string | null;
  styleJson: Record<string, unknown> | null;
  createdAt: string;
}

export interface SerializedBlock {
  id: string;
  lessonId: string;
  position: number;
  type: string;
  contentJson: unknown;
  createdAt: string;
  updatedAt: string;
  checkpoints?: SerializedCheckpoint[];
  annotations?: SerializedAnnotation[];
}

export interface SerializedLessonSummary {
  id: string;
  bookTitle: string | null;
  chapterOrder: number | null;
  title: string;
  slug: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedLessonDetail extends SerializedLessonSummary {
  blocks: SerializedBlock[];
}

export function serializeCheckpoint(checkpoint: VideoCheckpoint): SerializedCheckpoint {
  const options = Array.isArray(checkpoint.optionsJson)
    ? checkpoint.optionsJson.filter((item): item is string => typeof item === 'string')
    : undefined;

  return {
    id: checkpoint.id.toString(),
    blockId: checkpoint.blockId.toString(),
    timestampSec: checkpoint.timestampSec,
    questionType: checkpoint.questionType,
    prompt: checkpoint.prompt,
    ...(options !== undefined ? { options } : {}),
    ...(checkpoint.correctOptionIndex !== null
      ? { correctOptionIndex: checkpoint.correctOptionIndex }
      : {}),
    ...(checkpoint.referenceAnswer !== null
      ? { referenceAnswer: checkpoint.referenceAnswer }
      : {}),
    ...(checkpoint.explanation !== null
      ? { explanation: checkpoint.explanation }
      : {}),
    createdAt: checkpoint.createdAt.toISOString(),
  };
}

export function serializeAnnotation(annotation: TextAnnotation): SerializedAnnotation {
  const rectsJson = Array.isArray(annotation.rectsJson)
    ? (annotation.rectsJson as unknown as PdfAnnotationRect[])
    : null;
  const noteFormatJson =
    annotation.noteFormatJson &&
    typeof annotation.noteFormatJson === 'object' &&
    !Array.isArray(annotation.noteFormatJson)
      ? (annotation.noteFormatJson as unknown as NoteFormatConfig)
      : null;

  return {
    id: annotation.id.toString(),
    blockId: annotation.blockId.toString(),
    annotationType: annotation.annotationType,
    colorHex: annotation.colorHex,
    startOffset: annotation.startOffset,
    endOffset: annotation.endOffset,
    pageNumber: annotation.pageNumber,
    rectsJson,
    selectedText: annotation.selectedText,
    externalUid: annotation.externalUid,
    noteText: annotation.noteText,
    groupTitle: annotation.groupTitle,
    noteFormatJson,
    createdAt: annotation.createdAt.toISOString(),
    updatedAt: annotation.updatedAt.toISOString(),
  };
}

export function serializeConceptNode(node: ConceptNode): SerializedConceptNode {
  const sourceRectsJson = Array.isArray(node.sourceRectsJson)
    ? (node.sourceRectsJson as unknown as PdfAnnotationRect[])
    : null;
  const styleJson =
    node.styleJson && typeof node.styleJson === 'object' && !Array.isArray(node.styleJson)
      ? (node.styleJson as Record<string, unknown>)
      : null;

  return {
    id: node.id.toString(),
    lessonId: node.lessonId.toString(),
    label: node.label,
    summary: node.summary,
    sourceBlockId: node.sourceBlockId !== null ? node.sourceBlockId.toString() : null,
    sourceAnnotationId:
      node.sourceAnnotationId !== null ? node.sourceAnnotationId.toString() : null,
    sourcePageNumber: node.sourcePageNumber,
    sourcePdfFingerprint: node.sourcePdfFingerprint,
    sourceRectsJson,
    styleJson,
    posX: node.posX,
    posY: node.posY,
    createdAt: node.createdAt.toISOString(),
    updatedAt: node.updatedAt.toISOString(),
  };
}

export function serializeConceptEdge(edge: ConceptEdge): SerializedConceptEdge {
  const styleJson =
    edge.styleJson && typeof edge.styleJson === 'object' && !Array.isArray(edge.styleJson)
      ? (edge.styleJson as Record<string, unknown>)
      : null;

  return {
    id: edge.id.toString(),
    lessonId: edge.lessonId.toString(),
    fromNodeId: edge.fromNodeId.toString(),
    toNodeId: edge.toNodeId.toString(),
    relationLabel: edge.relationLabel,
    styleJson,
    createdAt: edge.createdAt.toISOString(),
  };
}

type BlockWithOptionalChildren = LessonBlock & {
  checkpoints?: VideoCheckpoint[];
  annotations?: TextAnnotation[];
};

export function serializeBlock(block: BlockWithOptionalChildren): SerializedBlock {
  return {
    id: block.id.toString(),
    lessonId: block.lessonId.toString(),
    position: block.position,
    type: block.type,
    contentJson: block.contentJson,
    createdAt: block.createdAt.toISOString(),
    updatedAt: block.updatedAt.toISOString(),
    ...(block.checkpoints !== undefined
      ? { checkpoints: block.checkpoints.map(serializeCheckpoint) }
      : {}),
    ...(block.annotations !== undefined
      ? { annotations: block.annotations.map(serializeAnnotation) }
      : {}),
  };
}

export function serializeLessonSummary(lesson: Lesson): SerializedLessonSummary {
  return {
    id: lesson.id.toString(),
    bookTitle: lesson.bookTitle,
    chapterOrder: lesson.chapterOrder,
    title: lesson.title,
    slug: lesson.slug,
    description: lesson.description,
    createdAt: lesson.createdAt.toISOString(),
    updatedAt: lesson.updatedAt.toISOString(),
  };
}

type LessonWithBlocks = Lesson & {
  blocks: BlockWithOptionalChildren[];
};

export function serializeLessonDetail(lesson: LessonWithBlocks): SerializedLessonDetail {
  return {
    ...serializeLessonSummary(lesson),
    blocks: lesson.blocks.map(serializeBlock),
  };
}
