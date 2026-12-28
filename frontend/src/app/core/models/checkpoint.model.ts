export type CheckpointQuestionType = 'multiple_choice' | 'text_input';

export interface VideoCheckpoint {
  id: string;
  blockId: string;
  timestampSec: number;
  questionType: CheckpointQuestionType;
  prompt: string;
  options?: string[];
  correctOptionIndex?: number;
  referenceAnswer?: string;
  explanation?: string;
  createdAt?: string;
}

export interface CreateCheckpointPayload {
  timestampSec: number;
  questionType: CheckpointQuestionType;
  prompt: string;
  options?: string[];
  correctOptionIndex?: number;
  referenceAnswer?: string | null;
  explanation?: string | null;
}

export type UpdateCheckpointPayload = Partial<CreateCheckpointPayload>;

export interface YoutubeTranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface YoutubeTranscriptChapter {
  title: string;
  startSec: number;
}

export interface YoutubeTranscriptResponse {
  videoId: string;
  available: boolean;
  language: string | null;
  segments: YoutubeTranscriptSegment[];
  chapters?: YoutubeTranscriptChapter[];
}

export interface CheckpointAttemptPayload {
  selectedOptionIndex?: number;
  answerText?: string;
}

export interface CheckpointAttemptResponse {
  attemptId: string;
  isCorrect: boolean | null;
  correctOptionIndex?: number | null;
  referenceAnswer?: string | null;
  explanation?: string | null;
}
