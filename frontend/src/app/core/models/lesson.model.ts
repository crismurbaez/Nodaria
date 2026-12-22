import { LessonBlock } from './block.model';

export interface LessonSummary {
  id: string;
  bookTitle?: string | null;
  chapterOrder?: number | null;
  title: string;
  slug: string;
  description?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Lesson extends LessonSummary {
  blocks: LessonBlock[];
}

export interface CreateLessonPayload {
  title: string;
  description?: string | null;
  bookTitle?: string | null;
  chapterOrder?: number | null;
}

export interface UpdateLessonPayload {
  title?: string;
  description?: string | null;
  bookTitle?: string | null;
  chapterOrder?: number | null;
}
