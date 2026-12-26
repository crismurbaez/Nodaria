import { Prisma } from '@prisma/client';
import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';
import { serializeBlock } from '../../common/serializers';
import {
  BlockType,
  isPlainObject,
  parseBigIntId,
  parseRequiredInt,
  validateBlockContent,
  validateBlockType,
} from '../../common/validators';
import { prisma } from '../../db/prisma';

export const lessonBlocksRouter = Router();
export const blocksRouter = Router();

lessonBlocksRouter.post(
  '/:lessonId/blocks',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const lessonId = parseBigIntId(req.params.lessonId, 'lessonId');
    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: { id: true },
    });

    if (!lesson) {
      throw new HttpError(404, 'Lección no encontrada.');
    }

    const type = validateBlockType(req.body.type);
    const contentJson = validateBlockContent(type, req.body.contentJson);

    let position: number;
    if (req.body.position !== undefined && req.body.position !== null) {
      position = parseRequiredInt(req.body.position, 'position', 0);
      const duplicate = await prisma.lessonBlock.findUnique({
        where: {
          lessonId_position: {
            lessonId,
            position,
          },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new HttpError(
          409,
          `Ya existe un bloque en la posición ${position} dentro de esta lección.`,
        );
      }
    } else {
      const lastBlock = await prisma.lessonBlock.findFirst({
        where: { lessonId },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      position = (lastBlock?.position ?? 0) + 10;
    }

    const created = await prisma.lessonBlock.create({
      data: {
        lessonId,
        position,
        type,
        contentJson: contentJson as unknown as Prisma.InputJsonValue,
      },
    });

    // Reconnect orphaned concept nodes in this lesson that match this PDF fingerprint (or page-linked nodes without fingerprint)
    if (type === 'pdf_document' && 'pdfFingerprint' in contentJson && contentJson.pdfFingerprint) {
      await prisma.conceptNode.updateMany({
        where: {
          lessonId,
          sourceBlockId: null,
          OR: [
            { sourcePdfFingerprint: contentJson.pdfFingerprint },
            {
              sourcePdfFingerprint: null,
              sourcePageNumber: { not: null },
            },
          ],
        },
        data: {
          sourceBlockId: created.id,
          sourcePdfFingerprint: contentJson.pdfFingerprint,
        },
      });
    }

    res.status(201).json(
      serializeBlock({
        ...created,
        checkpoints: [],
        annotations: [],
      }),
    );
  }),
);

lessonBlocksRouter.patch(
  '/:lessonId/blocks/reorder',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const lessonId = parseBigIntId(req.params.lessonId, 'lessonId');
    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: { id: true },
    });

    if (!lesson) {
      throw new HttpError(404, 'Lección no encontrada.');
    }

    const { orderedBlockIds } = req.body;
    if (!Array.isArray(orderedBlockIds) || orderedBlockIds.length === 0) {
      throw new HttpError(
        400,
        'orderedBlockIds debe ser un arreglo no vacío de IDs de bloques.',
      );
    }

    const parsedIds: bigint[] = orderedBlockIds.map((rawId, idx) => {
      if (typeof rawId !== 'string' && typeof rawId !== 'number') {
        throw new HttpError(400, `orderedBlockIds[${idx}] debe ser un ID numérico en string.`);
      }
      return parseBigIntId(String(rawId), `orderedBlockIds[${idx}]`);
    });

    const uniqueIds = new Set(parsedIds.map((id) => id.toString()));
    if (uniqueIds.size !== parsedIds.length) {
      throw new HttpError(400, 'orderedBlockIds contiene IDs duplicados.');
    }

    const existingBlocks = await prisma.lessonBlock.findMany({
      where: { lessonId },
      select: { id: true },
    });

    const existingSet = new Set(existingBlocks.map((b) => b.id.toString()));
    if (
      existingBlocks.length !== parsedIds.length ||
      parsedIds.some((id) => !existingSet.has(id.toString()))
    ) {
      throw new HttpError(
        400,
        'orderedBlockIds debe incluir exactamente todos los bloques pertenecientes a la lección.',
      );
    }

    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < parsedIds.length; i += 1) {
        await tx.lessonBlock.update({
          where: { id: parsedIds[i] },
          data: { position: -(i + 1) },
        });
      }

      for (let i = 0; i < parsedIds.length; i += 1) {
        await tx.lessonBlock.update({
          where: { id: parsedIds[i] },
          data: { position: (i + 1) * 10 },
        });
      }
    });

    const reordered = await prisma.lessonBlock.findMany({
      where: { lessonId },
      orderBy: { position: 'asc' },
      include: {
        checkpoints: {
          orderBy: [{ timestampSec: 'asc' }, { id: 'asc' }],
        },
        annotations: {
          orderBy: [
            { pageNumber: 'asc' },
            { startOffset: 'asc' },
            { endOffset: 'asc' },
            { id: 'asc' },
          ],
        },
      },
    });

    res.status(200).json(reordered.map(serializeBlock));
  }),
);

blocksRouter.patch(
  '/:blockId',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const blockId = parseBigIntId(req.params.blockId, 'blockId');
    const existing = await prisma.lessonBlock.findUnique({
      where: { id: blockId },
    });

    if (!existing) {
      throw new HttpError(404, 'Bloque no encontrado.');
    }

    if (req.body.type !== undefined && req.body.type !== existing.type) {
      throw new HttpError(400, 'No se puede cambiar el tipo de un bloque existente.');
    }

    const data: {
      contentJson?: Prisma.InputJsonValue;
      position?: number;
    } = {};

    if (req.body.contentJson !== undefined) {
      const validatedContent = validateBlockContent(
        existing.type as BlockType,
        req.body.contentJson,
      );
      data.contentJson = validatedContent as unknown as Prisma.InputJsonValue;
    }

    if (req.body.position !== undefined) {
      const newPosition = parseRequiredInt(req.body.position, 'position', 0);
      if (newPosition !== existing.position) {
        const collision = await prisma.lessonBlock.findUnique({
          where: {
            lessonId_position: {
              lessonId: existing.lessonId,
              position: newPosition,
            },
          },
          select: { id: true },
        });
        if (collision) {
          throw new HttpError(
            409,
            `Ya existe otro bloque en la posición ${newPosition} dentro de esta lección.`,
          );
        }
        data.position = newPosition;
      }
    }

    const updated = await prisma.lessonBlock.update({
      where: { id: blockId },
      data,
      include: {
        checkpoints: {
          orderBy: [{ timestampSec: 'asc' }, { id: 'asc' }],
        },
        annotations: {
          orderBy: [
            { pageNumber: 'asc' },
            { startOffset: 'asc' },
            { endOffset: 'asc' },
            { id: 'asc' },
          ],
        },
      },
    });

    if (
      updated.type === 'pdf_document' &&
      isPlainObject(updated.contentJson) &&
      typeof updated.contentJson.pdfFingerprint === 'string' &&
      updated.contentJson.pdfFingerprint.trim().length > 0
    ) {
      const fp = updated.contentJson.pdfFingerprint.trim();
      await prisma.conceptNode.updateMany({
        where: {
          lessonId: updated.lessonId,
          sourceBlockId: null,
          OR: [
            { sourcePdfFingerprint: fp },
            {
              sourcePdfFingerprint: null,
              sourcePageNumber: { not: null },
            },
          ],
        },
        data: {
          sourceBlockId: updated.id,
          sourcePdfFingerprint: fp,
        },
      });
    }

    res.status(200).json(serializeBlock(updated));
  }),
);

blocksRouter.delete(
  '/:blockId',
  asyncHandler(async (req: Request, res: Response) => {
    const blockId = parseBigIntId(req.params.blockId, 'blockId');
    const existing = await prisma.lessonBlock.findUnique({
      where: { id: blockId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Bloque no encontrado.');
    }

    await prisma.lessonBlock.delete({
      where: { id: blockId },
    });

    res.status(204).send();
  }),
);
