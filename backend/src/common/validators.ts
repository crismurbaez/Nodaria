import { HttpError } from './http-error';

export type MascotMode = 'active' | 'muted' | 'hidden';
export type BlockType = 'rich_text' | 'video_interactive' | 'pdf_document';
export type CheckpointQuestionType = 'multiple_choice' | 'text_input';
export type AnnotationType = 'highlight' | 'underline' | 'note';

export interface RichTextContent {
  title?: string;
  plainText: string;
}

export interface VideoChapterItem {
  id: string;
  title: string;
  startSec: number;
  source?: 'youtube' | 'user';
}

export interface VideoInteractiveContent {
  title?: string;
  sourceType?: 'youtube' | 'local_file' | 'google_drive';
  youtubeUrl?: string;
  youtubeVideoId?: string;
  localFileKey?: string;
  localFileName?: string;
  localMimeType?: string;
  driveUrl?: string;
  driveFileId?: string;
  driveFileName?: string;
  drivePlayMode?: 'interactive_html5' | 'simple_embed';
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

export interface PdfAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MASCOT_MODES: readonly MascotMode[] = ['active', 'muted', 'hidden'];
export const BLOCK_TYPES: readonly BlockType[] = [
  'rich_text',
  'video_interactive',
  'pdf_document',
];
export const CHECKPOINT_QUESTION_TYPES: readonly CheckpointQuestionType[] = [
  'multiple_choice',
  'text_input',
];
export const ANNOTATION_TYPES: readonly AnnotationType[] = [
  'highlight',
  'underline',
  'note',
];

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{3,8}$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseBigIntId(raw: string, fieldName: string): bigint {
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, `${fieldName} debe ser un identificador numérico válido.`);
  }

  const parsed = BigInt(raw);
  if (parsed <= 0n) {
    throw new HttpError(400, `${fieldName} debe ser un entero positivo.`);
  }

  return parsed;
}

export function parseOptionalNullableBigIntId(
  value: unknown,
  fieldName: string,
): bigint | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new HttpError(400, `${fieldName} debe ser un identificador numérico o null.`);
  }
  return parseBigIntId(String(value).trim(), fieldName);
}

export function parseRequiredBigIntIdField(value: unknown, fieldName: string): bigint {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new HttpError(400, `${fieldName} es obligatorio y debe ser un identificador numérico.`);
  }
  return parseBigIntId(String(value).trim(), fieldName);
}

export function parseRequiredString(
  value: unknown,
  fieldName: string,
  maxLength?: number,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpError(400, `${fieldName} es obligatorio y debe ser un texto no vacío.`);
  }

  const trimmed = value.trim();
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new HttpError(400, `${fieldName} no puede superar ${maxLength} caracteres.`);
  }

  return trimmed;
}

export function parseOptionalNullableString(
  value: unknown,
  fieldName: string,
  maxLength?: number,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new HttpError(400, `${fieldName} debe ser texto o null.`);
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new HttpError(400, `${fieldName} no puede superar ${maxLength} caracteres.`);
  }

  return trimmed;
}

export function parseRequiredInt(value: unknown, fieldName: string, min?: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new HttpError(400, `${fieldName} debe ser un número entero.`);
  }

  if (min !== undefined && value < min) {
    throw new HttpError(400, `${fieldName} debe ser mayor o igual a ${min}.`);
  }

  return value;
}

export function parseOptionalNullableInt(
  value: unknown,
  fieldName: string,
  min?: number,
): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return parseRequiredInt(value, fieldName, min);
}

export function parseOptionalNullableFloat(
  value: unknown,
  fieldName: string,
): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, `${fieldName} debe ser un número finito o null.`);
  }
  return value;
}

export function parseColorHex(value: unknown, defaultColor = '#FEF08A'): string {
  if (value === undefined || value === null || value === '') {
    return defaultColor;
  }
  if (typeof value !== 'string' || !HEX_COLOR_REGEX.test(value.trim())) {
    throw new HttpError(400, 'colorHex debe ser un color hexadecimal válido (ej. #FEF08A).');
  }
  return value.trim();
}

export function validatePdfRects(value: unknown): PdfAnnotationRect[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HttpError(
      400,
      'rectsJson es obligatorio y debe ser un arreglo no vacío de rectángulos { x, y, width, height }.',
    );
  }

  return value.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new HttpError(400, `rectsJson[${idx}] debe ser un objeto { x, y, width, height }.`);
    }

    const { x, y, width, height } = item;
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y) ||
      typeof width !== 'number' ||
      !Number.isFinite(width) ||
      typeof height !== 'number' ||
      !Number.isFinite(height)
    ) {
      throw new HttpError(
        400,
        `rectsJson[${idx}] debe contener números finitos para x, y, width y height.`,
      );
    }

    if (x < 0 || x > 1 || y < 0 || y > 1) {
      throw new HttpError(
        400,
        `rectsJson[${idx}]: x e y deben estar normalizados en el rango [0, 1].`,
      );
    }

    if (width <= 0 || width > 1 || height <= 0 || height > 1) {
      throw new HttpError(
        400,
        `rectsJson[${idx}]: width y height deben estar en el rango (0, 1].`,
      );
    }

    if (x + width > 1.001 || y + height > 1.001) {
      throw new HttpError(
        400,
        `rectsJson[${idx}]: el rectángulo excede los límites normalizados [0, 1] de la página.`,
      );
    }

    return { x, y, width, height };
  });
}

export function extractYoutubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (YOUTUBE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsedUrl.hostname.replace(/^www\./, '').toLowerCase();
  let candidate: string | null = null;

  if (host === 'youtu.be') {
    candidate = parsedUrl.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    const segments = parsedUrl.pathname.split('/').filter(Boolean);
    if (segments[0] === 'watch') {
      candidate = parsedUrl.searchParams.get('v');
    } else if (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live') {
      candidate = segments[1] ?? null;
    }
  }

  return candidate && YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
}

export function validateBlockType(value: unknown): BlockType {
  if (typeof value !== 'string' || !BLOCK_TYPES.includes(value as BlockType)) {
    throw new HttpError(
      400,
      'type debe ser "rich_text", "video_interactive" o "pdf_document".',
    );
  }
  return value as BlockType;
}

export function validateBlockContent(
  type: BlockType,
  contentJson: unknown,
): RichTextContent | VideoInteractiveContent | PdfDocumentContent {
  if (!isPlainObject(contentJson)) {
    throw new HttpError(400, 'contentJson debe ser un objeto JSON válido.');
  }

  let title: string | undefined;
  if (contentJson.title !== undefined && contentJson.title !== null) {
    if (typeof contentJson.title !== 'string') {
      throw new HttpError(400, 'contentJson.title debe ser texto.');
    }
    const trimmedTitle = contentJson.title.trim();
    if (trimmedTitle.length > 0) {
      title = trimmedTitle;
    }
  }

  if (type === 'rich_text') {
    if (typeof contentJson.plainText !== 'string') {
      throw new HttpError(400, 'contentJson.plainText es obligatorio y debe ser texto.');
    }

    return {
      ...(title !== undefined ? { title } : {}),
      plainText: contentJson.plainText,
    };
  }

  if (type === 'pdf_document') {
    const fileName = parseRequiredString(contentJson.fileName, 'contentJson.fileName', 255);
    const fileKey = parseRequiredString(contentJson.fileKey, 'contentJson.fileKey', 500);

    if (fileKey.toLowerCase().startsWith('data:')) {
      throw new HttpError(
        400,
        'contentJson.fileKey no debe contener datos base64/data URL; guardá solo la clave o referencia del archivo.',
      );
    }

    const totalPages = parseRequiredInt(contentJson.totalPages, 'contentJson.totalPages', 1);
    const lastPage =
      contentJson.lastPage === undefined || contentJson.lastPage === null
        ? 1
        : parseRequiredInt(contentJson.lastPage, 'contentJson.lastPage', 1);

    if (lastPage > totalPages) {
      throw new HttpError(
        400,
        `contentJson.lastPage (${lastPage}) no puede ser mayor que contentJson.totalPages (${totalPages}).`,
      );
    }

    const pdfFingerprint =
      parseOptionalNullableString(
        contentJson.pdfFingerprint,
        'contentJson.pdfFingerprint',
        120,
      ) ?? undefined;

    const deletedExternalUids = Array.isArray(contentJson.deletedExternalUids)
      ? contentJson.deletedExternalUids
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 140))
      : undefined;

    return {
      ...(title !== undefined ? { title } : {}),
      fileName,
      fileKey,
      ...(pdfFingerprint !== undefined ? { pdfFingerprint } : {}),
      totalPages,
      lastPage,
      ...(deletedExternalUids && deletedExternalUids.length > 0 ? { deletedExternalUids } : {}),
    };
  }

  const chapters: VideoChapterItem[] | undefined = Array.isArray(contentJson.chapters)
    ? contentJson.chapters
        .filter((item): item is Record<string, unknown> => isPlainObject(item))
        .map((item, idx) => {
          const chTitle =
            typeof item.title === 'string' ? item.title.trim().slice(0, 160) : '';
          const startSec =
            typeof item.startSec === 'number' && Number.isFinite(item.startSec)
              ? Math.max(0, Math.floor(item.startSec))
              : -1;
          const id =
            typeof item.id === 'string' && item.id.trim().length > 0
              ? item.id.trim().slice(0, 80)
              : `ch-${idx}-${startSec}`;
          const source: 'youtube' | 'user' | undefined =
            item.source === 'youtube' || item.source === 'user' ? item.source : undefined;
          return { id, title: chTitle, startSec, ...(source ? { source } : {}) };
        })
        .filter((ch) => ch.title.length > 0 && ch.startSec >= 0)
        .sort((a, b) => a.startSec - b.startSec)
    : undefined;
  const chaptersCustomized =
    typeof contentJson.chaptersCustomized === 'boolean'
      ? contentJson.chaptersCustomized
      : undefined;
  const chaptersExtra = {
    ...(chapters !== undefined ? { chapters } : {}),
    ...(chaptersCustomized !== undefined ? { chaptersCustomized } : {}),
  };

  const sourceType =
    contentJson.sourceType === 'local_file' || contentJson.sourceType === 'google_drive'
      ? contentJson.sourceType
      : 'youtube';

  if (sourceType === 'local_file') {
    const localFileKey = parseRequiredString(
      contentJson.localFileKey,
      'contentJson.localFileKey',
      500,
    );
    if (localFileKey.toLowerCase().startsWith('data:')) {
      throw new HttpError(
        400,
        'contentJson.localFileKey no debe contener datos base64/data URL.',
      );
    }
    const localFileName = parseRequiredString(
      contentJson.localFileName,
      'contentJson.localFileName',
      255,
    );
    const localMimeType =
      parseOptionalNullableString(
        contentJson.localMimeType,
        'contentJson.localMimeType',
        120,
      ) ?? undefined;

    return {
      ...(title !== undefined ? { title } : {}),
      sourceType: 'local_file',
      localFileKey,
      localFileName,
      ...(localMimeType ? { localMimeType } : {}),
      ...chaptersExtra,
    };
  }

  if (sourceType === 'google_drive') {
    const rawDriveUrl =
      typeof contentJson.driveUrl === 'string' ? contentJson.driveUrl.trim() : '';
    const rawDriveId =
      typeof contentJson.driveFileId === 'string' ? contentJson.driveFileId.trim() : '';

    let driveFileId = rawDriveId;
    if (!driveFileId && rawDriveUrl) {
      const dMatch = /\/d\/([a-zA-Z0-9_-]{15,80})/.exec(rawDriveUrl);
      const qMatch = /[?&]id=([a-zA-Z0-9_-]{15,80})/.exec(rawDriveUrl);
      driveFileId = dMatch?.[1] ?? qMatch?.[1] ?? '';
    }

    if (!driveFileId || !/^[a-zA-Z0-9_-]{15,80}$/.test(driveFileId)) {
      throw new HttpError(
        400,
        'contentJson requiere un driveFileId o enlace válido para videos en la nube.',
      );
    }

    const drivePlayMode =
      contentJson.drivePlayMode === 'simple_embed' ? 'simple_embed' : 'interactive_html5';
    const driveFileName =
      parseOptionalNullableString(
        contentJson.driveFileName,
        'contentJson.driveFileName',
        255,
      ) ?? undefined;

    return {
      ...(title !== undefined ? { title } : {}),
      sourceType: 'google_drive',
      driveFileId,
      driveUrl: rawDriveUrl || `https://drive.google.com/file/d/${driveFileId}/view`,
      drivePlayMode,
      ...(driveFileName ? { driveFileName } : {}),
      ...chaptersExtra,
    };
  }

  const rawUrl =
    typeof contentJson.youtubeUrl === 'string' ? contentJson.youtubeUrl.trim() : '';
  const rawVideoId =
    typeof contentJson.youtubeVideoId === 'string' ? contentJson.youtubeVideoId.trim() : '';

  if (!rawUrl && !rawVideoId) {
    throw new HttpError(
      400,
      'contentJson requiere youtubeUrl o youtubeVideoId para bloques video_interactive.',
    );
  }

  let youtubeVideoId: string | null = null;

  if (rawVideoId) {
    if (!YOUTUBE_ID_REGEX.test(rawVideoId)) {
      throw new HttpError(
        400,
        'contentJson.youtubeVideoId no tiene un formato válido de 11 caracteres.',
      );
    }
    youtubeVideoId = rawVideoId;
  }

  if (rawUrl) {
    const extractedFromUrl = extractYoutubeVideoId(rawUrl);
    if (!extractedFromUrl) {
      throw new HttpError(400, 'contentJson.youtubeUrl no es una URL o ID de YouTube válido.');
    }
    if (youtubeVideoId && youtubeVideoId !== extractedFromUrl) {
      throw new HttpError(400, 'contentJson.youtubeVideoId no coincide con contentJson.youtubeUrl.');
    }
    youtubeVideoId = extractedFromUrl;
  }

  const finalVideoId = youtubeVideoId as string;
  const finalYoutubeUrl =
    rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
      ? rawUrl
      : `https://www.youtube.com/watch?v=${finalVideoId}`;

  return {
    ...(title !== undefined ? { title } : {}),
    sourceType: 'youtube',
    youtubeUrl: finalYoutubeUrl,
    youtubeVideoId: finalVideoId,
    ...chaptersExtra,
  };
}

export function slugify(input: string): string {
  const base = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);

  return base || 'leccion';
}
