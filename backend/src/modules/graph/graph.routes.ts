import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';
import {
  serializeConceptEdge,
  serializeConceptNode,
} from '../../common/serializers';
import {
  isPlainObject,
  parseBigIntId,
  parseOptionalNullableBigIntId,
  parseOptionalNullableFloat,
  parseOptionalNullableInt,
  parseOptionalNullableString,
  parseRequiredBigIntIdField,
  parseRequiredString,
} from '../../common/validators';
import { prisma } from '../../db/prisma';

export const lessonGraphRouter = Router();
export const nodesRouter = Router();
export const edgesRouter = Router();

lessonGraphRouter.get(
  '/:lessonId/graph',
  asyncHandler(async (req: Request, res: Response) => {
    const lessonId = parseBigIntId(req.params.lessonId, 'lessonId');
    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: { id: true },
    });

    if (!lesson) {
      throw new HttpError(404, 'Lección no encontrada.');
    }

    const [nodes, edges] = await Promise.all([
      prisma.conceptNode.findMany({
        where: { lessonId },
        orderBy: { id: 'asc' },
      }),
      prisma.conceptEdge.findMany({
        where: { lessonId },
        orderBy: { id: 'asc' },
      }),
    ]);

    res.status(200).json({
      nodes: nodes.map(serializeConceptNode),
      edges: edges.map(serializeConceptEdge),
    });
  }),
);

lessonGraphRouter.post(
  '/:lessonId/nodes',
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

    const label = parseRequiredString(req.body.label, 'label', 200);
    const summary = parseOptionalNullableString(req.body.summary, 'summary') ?? null;
    let sourceBlockId =
      parseOptionalNullableBigIntId(req.body.sourceBlockId, 'sourceBlockId') ?? null;
    const sourceAnnotationId =
      parseOptionalNullableBigIntId(req.body.sourceAnnotationId, 'sourceAnnotationId') ??
      null;
    let sourcePageNumber =
      parseOptionalNullableInt(req.body.sourcePageNumber, 'sourcePageNumber', 1) ?? null;
    let sourcePdfFingerprint =
      parseOptionalNullableString(
        req.body.sourcePdfFingerprint,
        'sourcePdfFingerprint',
        120,
      ) ?? null;
    const posX = parseOptionalNullableFloat(req.body.posX, 'posX') ?? null;
    const posY = parseOptionalNullableFloat(req.body.posY, 'posY') ?? null;

    if (sourceBlockId !== null) {
      const block = await prisma.lessonBlock.findUnique({
        where: { id: sourceBlockId },
        select: { id: true, lessonId: true, type: true, contentJson: true },
      });
      if (!block) {
        throw new HttpError(404, 'sourceBlockId no encontrado.');
      }
      if (block.lessonId !== lessonId) {
        throw new HttpError(
          400,
          'sourceBlockId no pertenece a la lección indicada.',
        );
      }
      if (
        sourcePdfFingerprint === null &&
        block.type === 'pdf_document' &&
        isPlainObject(block.contentJson) &&
        typeof block.contentJson.pdfFingerprint === 'string' &&
        block.contentJson.pdfFingerprint.trim().length > 0
      ) {
        sourcePdfFingerprint = block.contentJson.pdfFingerprint.trim();
      }
    }

    if (sourceAnnotationId !== null) {
      const annotation = await prisma.textAnnotation.findUnique({
        where: { id: sourceAnnotationId },
        include: {
          block: {
            select: { id: true, lessonId: true, type: true, contentJson: true },
          },
        },
      });
      if (!annotation) {
        throw new HttpError(404, 'sourceAnnotationId no encontrado.');
      }
      if (annotation.block.lessonId !== lessonId) {
        throw new HttpError(
          400,
          'sourceAnnotationId no pertenece a la lección indicada.',
        );
      }
      if (sourceBlockId !== null && sourceBlockId !== annotation.blockId) {
        throw new HttpError(
          400,
          'sourceBlockId no coincide con el bloque de sourceAnnotationId.',
        );
      }
      if (sourceBlockId === null) {
        sourceBlockId = annotation.blockId;
      }
      if (sourcePageNumber === null && annotation.pageNumber !== null) {
        sourcePageNumber = annotation.pageNumber;
      }
      if (
        sourcePdfFingerprint === null &&
        annotation.block.type === 'pdf_document' &&
        isPlainObject(annotation.block.contentJson) &&
        typeof annotation.block.contentJson.pdfFingerprint === 'string' &&
        annotation.block.contentJson.pdfFingerprint.trim().length > 0
      ) {
        sourcePdfFingerprint = annotation.block.contentJson.pdfFingerprint.trim();
      }
    }

    const created = await prisma.conceptNode.create({
      data: {
        lessonId,
        label,
        summary,
        sourceBlockId,
        sourceAnnotationId,
        sourcePageNumber,
        sourcePdfFingerprint,
        posX,
        posY,
      },
    });

    res.status(201).json(serializeConceptNode(created));
  }),
);

nodesRouter.patch(
  '/:nodeId',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const nodeId = parseBigIntId(req.params.nodeId, 'nodeId');
    const existing = await prisma.conceptNode.findUnique({
      where: { id: nodeId },
    });

    if (!existing) {
      throw new HttpError(404, 'Nodo conceptual no encontrado.');
    }

    const data: {
      label?: string;
      summary?: string | null;
      posX?: number | null;
      posY?: number | null;
      sourcePageNumber?: number | null;
    } = {};

    if (req.body.label !== undefined) {
      data.label = parseRequiredString(req.body.label, 'label', 200);
    }
    if (req.body.summary !== undefined) {
      data.summary = parseOptionalNullableString(req.body.summary, 'summary') ?? null;
    }
    if (req.body.posX !== undefined) {
      data.posX = parseOptionalNullableFloat(req.body.posX, 'posX') ?? null;
    }
    if (req.body.posY !== undefined) {
      data.posY = parseOptionalNullableFloat(req.body.posY, 'posY') ?? null;
    }
    if (req.body.sourcePageNumber !== undefined) {
      data.sourcePageNumber =
        parseOptionalNullableInt(req.body.sourcePageNumber, 'sourcePageNumber', 1) ?? null;
    }

    const updated = await prisma.conceptNode.update({
      where: { id: nodeId },
      data,
    });

    res.status(200).json(serializeConceptNode(updated));
  }),
);

nodesRouter.delete(
  '/:nodeId',
  asyncHandler(async (req: Request, res: Response) => {
    const nodeId = parseBigIntId(req.params.nodeId, 'nodeId');
    const existing = await prisma.conceptNode.findUnique({
      where: { id: nodeId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Nodo conceptual no encontrado.');
    }

    await prisma.conceptNode.delete({
      where: { id: nodeId },
    });

    res.status(204).send();
  }),
);

lessonGraphRouter.post(
  '/:lessonId/edges',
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

    const fromNodeId = parseRequiredBigIntIdField(req.body.fromNodeId, 'fromNodeId');
    const toNodeId = parseRequiredBigIntIdField(req.body.toNodeId, 'toNodeId');

    if (fromNodeId === toNodeId) {
      throw new HttpError(400, 'fromNodeId y toNodeId no pueden ser el mismo nodo.');
    }

    const relationLabel =
      parseOptionalNullableString(req.body.relationLabel, 'relationLabel', 120) ?? null;

    const [fromNode, toNode] = await Promise.all([
      prisma.conceptNode.findUnique({
        where: { id: fromNodeId },
        select: { id: true, lessonId: true },
      }),
      prisma.conceptNode.findUnique({
        where: { id: toNodeId },
        select: { id: true, lessonId: true },
      }),
    ]);

    if (!fromNode || !toNode) {
      throw new HttpError(404, 'Alguno de los nodos indicados (fromNodeId o toNodeId) no existe.');
    }

    if (fromNode.lessonId !== lessonId || toNode.lessonId !== lessonId) {
      throw new HttpError(
        400,
        'Ambos nodos (fromNodeId y toNodeId) deben pertenecer a la misma lección.',
      );
    }

    const created = await prisma.conceptEdge.create({
      data: {
        lessonId,
        fromNodeId,
        toNodeId,
        relationLabel,
      },
    });

    res.status(201).json(serializeConceptEdge(created));
  }),
);

edgesRouter.delete(
  '/:edgeId',
  asyncHandler(async (req: Request, res: Response) => {
    const edgeId = parseBigIntId(req.params.edgeId, 'edgeId');
    const existing = await prisma.conceptEdge.findUnique({
      where: { id: edgeId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Conexión conceptual no encontrada.');
    }

    await prisma.conceptEdge.delete({
      where: { id: edgeId },
    });

    res.status(204).send();
  }),
);
