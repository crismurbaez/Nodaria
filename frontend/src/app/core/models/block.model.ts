import { TextAnnotation } from './annotation.model';
import { VideoCheckpoint } from './checkpoint.model';

export type BlockType = 'rich_text' | 'video_interactive' | 'pdf_document';

export interface RichTextContent {
  title?: string;
  plainText: string;
}

export interface VideoInteractiveContent {
  title?: string;
  youtubeUrl: string;
  youtubeVideoId: string;
}

export interface PdfDocumentContent {
  title?: string;
  fileName: string;
  fileKey: string;
  pdfFingerprint?: string;
  totalPages: number;
  lastPage: number;
  deletedExternalUids?: string[];
}

export type BlockContent =
  | RichTextContent
  | VideoInteractiveContent
  | PdfDocumentContent;

export interface LessonBlock {
  id: string;
  lessonId: string;
  position: number;
  type: BlockType;
  contentJson: BlockContent;
  checkpoints?: VideoCheckpoint[];
  annotations?: TextAnnotation[];
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateBlockPayload {
  type: BlockType;
  position?: number;
  contentJson: BlockContent;
}

export interface UpdateBlockPayload {
  position?: number;
  contentJson?: BlockContent;
}
