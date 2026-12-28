import { TextAnnotation } from './annotation.model';
import { VideoCheckpoint } from './checkpoint.model';

export type BlockType = 'rich_text' | 'video_interactive' | 'pdf_document';

export interface RichTextContent {
  title?: string;
  plainText: string;
}

export type VideoSourceType = 'youtube' | 'local_file' | 'google_drive';
export type DriveVideoPlayMode = 'interactive_html5' | 'simple_embed';

export interface VideoChapterItem {
  id: string;
  title: string;
  startSec: number;
  source?: 'youtube' | 'user';
}

export interface VideoInteractiveContent {
  title?: string;
  sourceType?: VideoSourceType;
  youtubeUrl?: string;
  youtubeVideoId?: string;
  localFileKey?: string;
  localFileName?: string;
  localMimeType?: string;
  driveUrl?: string;
  driveFileId?: string;
  driveFileName?: string;
  drivePlayMode?: DriveVideoPlayMode;
  chapters?: VideoChapterItem[];
  chaptersCustomized?: boolean;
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
