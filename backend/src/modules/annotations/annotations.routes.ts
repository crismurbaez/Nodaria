import { Prisma } from '@prisma/client';
import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';
import { serializeAnnotation } from '../../common/serializers';
import {
  ANNOTATION_TYPES,
  AnnotationType,
  isPlainObject,
  parseBigIntId,
  parseColorHex,
  parseOptionalNullableString,
  parseRequiredInt,
  validatePdfRects,
} from '../../common/validators';
import { getOwnerUser } from '../../db/owner';
import { prisma } from '../../db/prisma';

export const blockAnnotationsRouter = Router();
export const annotationsRouter = Router();

const ANNOTATABLE_BLOCK_TYPES = new Set(['rich_text', 'pdf_document', 'video_interactive']);

function validateAnnotationType(value: unknown): AnnotationType {
  if (
    typeof value !== 'string' ||
    !ANNOTATION_TYPES.includes(value as AnnotationType)
  ) {
    throw new HttpError(
      400,
      'annotationType debe ser "highlight", "underline" o "note".',
    );
  }
  return value as AnnotationType;
}

function parseOptionalNoteFormat(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return Prisma.DbNull;
  }
  if (!isPlainObject(value)) {
    throw new HttpError(400, 'noteFormatJson debe ser un objeto JSON válido o null.');
  }
  const clean: Record<string, unknown> = {};
  if (value.fontSize !== undefined) {
    if (value.fontSize !== 'sm' && value.fontSize !== 'md' && value.fontSize !== 'lg') {
      throw new HttpError(400, 'noteFormatJson.fontSize debe ser "sm", "md" o "lg".');
    }
    clean.fontSize = value.fontSize;
  }
  if (value.fontSizePx !== undefined && value.fontSizePx !== null) {
    if (typeof value.fontSizePx !== 'number' || !Number.isFinite(value.fontSizePx)) {
      throw new HttpError(400, 'noteFormatJson.fontSizePx debe ser un número válido.');
    }
    clean.fontSizePx = Math.max(8, Math.min(48, Math.round(value.fontSizePx)));
  }
  if (value.bgColorHex !== undefined && value.bgColorHex !== null && value.bgColorHex !== '') {
    clean.bgColorHex = parseColorHex(value.bgColorHex, '#FEF08A');
  }
  if (value.boxWidth !== undefined && value.boxWidth !== null) {
    if (typeof value.boxWidth !== 'number' || !Number.isFinite(value.boxWidth)) {
      throw new HttpError(400, 'noteFormatJson.boxWidth debe ser un número válido.');
    }
    clean.boxWidth = Math.max(0.05, Math.min(0.95, Number(value.boxWidth.toFixed(4))));
  }
  if (value.boxHeight !== undefined && value.boxHeight !== null) {
    if (typeof value.boxHeight !== 'number' || !Number.isFinite(value.boxHeight)) {
      throw new HttpError(400, 'noteFormatJson.boxHeight debe ser un número válido.');
    }
    clean.boxHeight = Math.max(0.015, Math.min(0.9, Number(value.boxHeight.toFixed(4))));
  }
  if (value.isFreeNote !== undefined) {
    if (typeof value.isFreeNote !== 'boolean') {
      throw new HttpError(400, 'noteFormatJson.isFreeNote debe ser booleano.');
    }
    clean.isFreeNote = value.isFreeNote;
  }
  if (value.kind !== undefined) {
    if (value.kind !== 'note' && value.kind !== 'free_text' && value.kind !== 'drawing') {
      throw new HttpError(400, 'noteFormatJson.kind debe ser "note", "free_text" o "drawing".');
    }
    clean.kind = value.kind;
  }
  if (value.drawing !== undefined) {
    if (value.drawing === null) {
      clean.drawing = null;
    } else if (isPlainObject(value.drawing)) {
      clean.drawing = value.drawing;
    } else {
      throw new HttpError(400, 'noteFormatJson.drawing debe ser un objeto JSON válido o null.');
    }
  }
  if (value.notePos !== undefined) {
    if (
      isPlainObject(value.notePos) &&
      typeof value.notePos.x === 'number' &&
      typeof value.notePos.y === 'number' &&
      Number.isFinite(value.notePos.x) &&
      Number.isFinite(value.notePos.y)
    ) {
      clean.notePos = {
        x: Math.max(0, Math.min(1, Number(value.notePos.x.toFixed(4)))),
        y: Math.max(0, Math.min(1, Number(value.notePos.y.toFixed(4)))),
      };
    } else if (value.notePos !== null) {
      throw new HttpError(400, 'noteFormatJson.notePos debe contener coordenadas x e y válidas.');
    }
  }
  if (value.videoStartSec !== undefined && value.videoStartSec !== null) {
    if (typeof value.videoStartSec !== 'number' || !Number.isFinite(value.videoStartSec) || value.videoStartSec < 0) {
      throw new HttpError(400, 'noteFormatJson.videoStartSec debe ser un número mayor o igual a 0.');
    }
    clean.videoStartSec = Math.floor(value.videoStartSec);
  }
  if (value.videoEndSec !== undefined && value.videoEndSec !== null) {
    if (typeof value.videoEndSec !== 'number' || !Number.isFinite(value.videoEndSec) || value.videoEndSec < 0) {
      throw new HttpError(400, 'noteFormatJson.videoEndSec debe ser un número mayor o igual a 0.');
    }
    clean.videoEndSec = Math.floor(value.videoEndSec);
  }
  return Object.keys(clean).length > 0 ? (clean as Prisma.InputJsonValue) : Prisma.DbNull;
}

function getPdfTotalPages(contentJson: unknown): number | null {
  if (
    isPlainObject(contentJson) &&
    typeof contentJson.totalPages === 'number' &&
    Number.isInteger(contentJson.totalPages) &&
    contentJson.totalPages >= 1
  ) {
    return contentJson.totalPages;
  }
  return null;
}

blockAnnotationsRouter.get(
  '/:blockId/annotations',
  asyncHandler(async (req: Request, res: Response) => {
    const blockId = parseBigIntId(req.params.blockId, 'blockId');
    const block = await prisma.lessonBlock.findUnique({
      where: { id: blockId },
      select: { id: true, type: true },
    });

    if (!block) {
      throw new HttpError(404, 'Bloque no encontrado.');
    }
    if (!ANNOTATABLE_BLOCK_TYPES.has(block.type)) {
      throw new HttpError(
        400,
        'Solo los bloques "rich_text", "pdf_document" o "video_interactive" pueden tener anotaciones.',
      );
    }

    let pageFilter: number | undefined;
    if (req.query.pageNumber !== undefined) {
      const rawPage = String(req.query.pageNumber).trim();
      if (!/^\d+$/.test(rawPage) || Number(rawPage) < 1) {
        throw new HttpError(400, 'pageNumber debe ser un entero positivo.');
      }
      pageFilter = Number(rawPage);
    }

    const annotations = await prisma.textAnnotation.findMany({
      where: {
        blockId,
        ...(pageFilter !== undefined ? { pageNumber: pageFilter } : {}),
      },
      orderBy: [
        { pageNumber: 'asc' },
        { startOffset: 'asc' },
        { endOffset: 'asc' },
        { id: 'asc' },
      ],
    });

    res.status(200).json(annotations.map(serializeAnnotation));
  }),
);

blockAnnotationsRouter.post(
  '/:blockId/annotations',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const blockId = parseBigIntId(req.params.blockId, 'blockId');
    const block = await prisma.lessonBlock.findUnique({
      where: { id: blockId },
      select: { id: true, type: true, contentJson: true },
    });

    if (!block) {
      throw new HttpError(404, 'Bloque no encontrado.');
    }
    if (!ANNOTATABLE_BLOCK_TYPES.has(block.type)) {
      throw new HttpError(
        400,
        'No se puede crear una anotación sobre un bloque que no sea "rich_text", "pdf_document" o "video_interactive".',
      );
    }

    const annotationType = validateAnnotationType(req.body.annotationType);
    const colorHex = parseColorHex(req.body.colorHex, '#FEF08A');
    const noteText = parseOptionalNullableString(req.body.noteText, 'noteText') ?? null;
    const selectedText =
      parseOptionalNullableString(req.body.selectedText, 'selectedText') ?? null;
    const externalUid =
      parseOptionalNullableString(req.body.externalUid, 'externalUid', 120) ?? null;
    const groupTitle =
      parseOptionalNullableString(req.body.groupTitle, 'groupTitle', 120) ?? null;
    const noteFormatJson = parseOptionalNoteFormat(req.body.noteFormatJson);

    if (annotationType === 'note' && !noteText) {
      throw new HttpError(
        400,
        'noteText es obligatorio cuando annotationType es "note".',
      );
    }

    // Idempotent deduplication by externalUid (/NM) within the same block
    if (externalUid) {
      const existingByUid = await prisma.textAnnotation.findFirst({
        where: { blockId, externalUid },
      });
      if (existingByUid) {
        res.status(200).json(serializeAnnotation(existingByUid));
        return;
      }
    }

    const owner = await getOwnerUser();

    if (block.type === 'rich_text') {
      const startOffset = parseRequiredInt(req.body.startOffset, 'startOffset', 0);
      const endOffset = parseRequiredInt(req.body.endOffset, 'endOffset', 0);

      if (endOffset <= startOffset) {
        throw new HttpError(400, 'endOffset debe ser estrictamente mayor que startOffset.');
      }

      if (
        isPlainObject(block.contentJson) &&
        typeof block.contentJson.plainText === 'string' &&
        endOffset > block.contentJson.plainText.length
      ) {
        throw new HttpError(
          400,
          `endOffset (${endOffset}) supera la longitud del texto base (${block.contentJson.plainText.length}).`,
        );
      }

      const created = await prisma.textAnnotation.create({
        data: {
          blockId,
          userId: owner.id,
          annotationType,
          colorHex,
          startOffset,
          endOffset,
          pageNumber: null,
          rectsJson: Prisma.DbNull,
          selectedText,
          noteText,
          groupTitle,
          ...(noteFormatJson !== undefined ? { noteFormatJson } : {}),
        },
      });

      res.status(201).json(serializeAnnotation(created));
      return;
    }

    if (block.type === 'video_interactive') {
      const rects =
        req.body.rectsJson !== undefined && req.body.rectsJson !== null
          ? validatePdfRects(req.body.rectsJson)
          : [{ x: 0.08, y: 0.14, width: 0.32, height: 0.14 }];

      const created = await prisma.textAnnotation.create({
        data: {
          blockId,
          userId: owner.id,
          annotationType,
          colorHex,
          startOffset: null,
          endOffset: null,
          pageNumber: null,
          rectsJson: rects as unknown as Prisma.InputJsonValue,
          selectedText,
          externalUid,
          noteText,
          groupTitle,
          ...(noteFormatJson !== undefined ? { noteFormatJson } : {}),
        },
      });

      res.status(201).json(serializeAnnotation(created));
      return;
    }

    // pdf_document annotation
    const pageNumber = parseRequiredInt(req.body.pageNumber, 'pageNumber', 1);
    const totalPages = getPdfTotalPages(block.contentJson);
    if (totalPages !== null && pageNumber > totalPages) {
      throw new HttpError(
        400,
        `pageNumber (${pageNumber}) supera el total de páginas del documento (${totalPages}).`,
      );
    }

    const rects = validatePdfRects(req.body.rectsJson);

    const created = await prisma.textAnnotation.create({
      data: {
        blockId,
        userId: owner.id,
        annotationType,
        colorHex,
        startOffset: null,
        endOffset: null,
        pageNumber,
        rectsJson: rects as unknown as Prisma.InputJsonValue,
        selectedText,
        externalUid,
        noteText,
        groupTitle,
        ...(noteFormatJson !== undefined ? { noteFormatJson } : {}),
      },
    });

    res.status(201).json(serializeAnnotation(created));
  }),
);

annotationsRouter.patch(
  '/:annotationId',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const annotationId = parseBigIntId(req.params.annotationId, 'annotationId');
    const existing = await prisma.textAnnotation.findUnique({
      where: { id: annotationId },
      include: {
        block: {
          select: { id: true, type: true, contentJson: true },
        },
      },
    });

    if (!existing) {
      throw new HttpError(404, 'Anotación no encontrada.');
    }

    const nextType =
      req.body.annotationType !== undefined
        ? validateAnnotationType(req.body.annotationType)
        : (existing.annotationType as AnnotationType);

    const nextColor =
      req.body.colorHex !== undefined
        ? parseColorHex(req.body.colorHex, existing.colorHex)
        : existing.colorHex;

    const nextNoteText =
      req.body.noteText !== undefined
        ? (parseOptionalNullableString(req.body.noteText, 'noteText') ?? null)
        : existing.noteText;

    const nextSelectedText =
      req.body.selectedText !== undefined
        ? (parseOptionalNullableString(req.body.selectedText, 'selectedText') ?? null)
        : existing.selectedText;

    const nextExternalUid =
      req.body.externalUid !== undefined
        ? (parseOptionalNullableString(req.body.externalUid, 'externalUid', 120) ?? null)
        : existing.externalUid;

    const nextGroupTitle =
      req.body.groupTitle !== undefined
        ? (parseOptionalNullableString(req.body.groupTitle, 'groupTitle', 120) ?? null)
        : existing.groupTitle;

    const nextNoteFormatJson = parseOptionalNoteFormat(req.body.noteFormatJson);

    if (nextType === 'note' && !nextNoteText) {
      throw new HttpError(
        400,
        'noteText es obligatorio cuando annotationType es "note".',
      );
    }

    const data: Prisma.TextAnnotationUpdateInput = {
      annotationType: nextType,
      colorHex: nextColor,
      noteText: nextNoteText,
      selectedText: nextSelectedText,
      externalUid: nextExternalUid,
      groupTitle: nextGroupTitle,
      ...(nextNoteFormatJson !== undefined ? { noteFormatJson: nextNoteFormatJson } : {}),
    };

    if (existing.block.type === 'pdf_document') {
      if (req.body.startOffset !== undefined || req.body.endOffset !== undefined) {
        throw new HttpError(
          400,
          'Las anotaciones de bloques "pdf_document" usan pageNumber y rectsJson en lugar de startOffset/endOffset.',
        );
      }
      if (req.body.pageNumber !== undefined) {
        const nextPage = parseRequiredInt(req.body.pageNumber, 'pageNumber', 1);
        const totalPages = getPdfTotalPages(existing.block.contentJson);
        if (totalPages !== null && nextPage > totalPages) {
          throw new HttpError(
            400,
            `pageNumber (${nextPage}) supera el total de páginas del documento (${totalPages}).`,
          );
        }
        data.pageNumber = nextPage;
      }
      if (req.body.rectsJson !== undefined) {
        const rects = validatePdfRects(req.body.rectsJson);
        data.rectsJson = rects as unknown as Prisma.InputJsonValue;
      }
    } else if (existing.block.type === 'video_interactive') {
      if (req.body.rectsJson !== undefined && req.body.rectsJson !== null) {
        const rects = validatePdfRects(req.body.rectsJson);
        data.rectsJson = rects as unknown as Prisma.InputJsonValue;
      }
    } else if (existing.block.type === 'rich_text') {
      if (req.body.pageNumber !== undefined || req.body.rectsJson !== undefined) {
        throw new HttpError(
          400,
          'Las anotaciones de bloques "rich_text" no admiten pageNumber ni rectsJson.',
        );
      }
    }

    const updated = await prisma.textAnnotation.update({
      where: { id: annotationId },
      data,
    });

    res.status(200).json(serializeAnnotation(updated));
  }),
);

annotationsRouter.delete(
  '/:annotationId',
  asyncHandler(async (req: Request, res: Response) => {
    const annotationId = parseBigIntId(req.params.annotationId, 'annotationId');
    const existing = await prisma.textAnnotation.findUnique({
      where: { id: annotationId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Anotación no encontrada.');
    }

    await prisma.textAnnotation.delete({
      where: { id: annotationId },
    });

    res.status(204).send();
  }),
);
