import { Prisma } from '@prisma/client';
import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';
import { serializeCheckpoint } from '../../common/serializers';
import {
  CHECKPOINT_QUESTION_TYPES,
  CheckpointQuestionType,
  isPlainObject,
  parseBigIntId,
  parseOptionalNullableString,
  parseRequiredInt,
  parseRequiredString,
} from '../../common/validators';
import { getOwnerUser } from '../../db/owner';
import { prisma } from '../../db/prisma';

export const blockCheckpointsRouter = Router();
export const checkpointsRouter = Router();

interface ValidatedCheckpointFields {
  timestampSec: number;
  questionType: CheckpointQuestionType;
  prompt: string;
  optionsJson: Prisma.InputJsonValue | typeof Prisma.DbNull;
  correctOptionIndex: number | null;
  referenceAnswer: string | null;
  explanation: string | null;
}

function parseOptions(rawOptions: unknown): string[] {
  if (!Array.isArray(rawOptions) || rawOptions.length < 2) {
    throw new HttpError(
      400,
      'options debe ser un arreglo con al menos 2 opciones para multiple_choice.',
    );
  }

  return rawOptions.map((item, idx) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new HttpError(400, `options[${idx}] debe ser un texto no vacío.`);
    }
    return item.trim();
  });
}

function validateCheckpointFields(input: {
  timestampSec: unknown;
  questionType: unknown;
  prompt: unknown;
  options: unknown;
  correctOptionIndex: unknown;
  referenceAnswer: unknown;
  explanation: unknown;
}): ValidatedCheckpointFields {
  const timestampSec = parseRequiredInt(input.timestampSec, 'timestampSec', 0);

  if (
    typeof input.questionType !== 'string' ||
    !CHECKPOINT_QUESTION_TYPES.includes(input.questionType as CheckpointQuestionType)
  ) {
    throw new HttpError(
      400,
      'questionType debe ser "multiple_choice" o "text_input".',
    );
  }
  const questionType = input.questionType as CheckpointQuestionType;

  const prompt = parseRequiredString(input.prompt, 'prompt');
  const explanation =
    parseOptionalNullableString(input.explanation, 'explanation') ?? null;

  if (questionType === 'multiple_choice') {
    const options = parseOptions(input.options);
    const correctOptionIndex = parseRequiredInt(
      input.correctOptionIndex,
      'correctOptionIndex',
      0,
    );

    if (correctOptionIndex >= options.length) {
      throw new HttpError(
        400,
        `correctOptionIndex debe estar entre 0 y ${options.length - 1}.`,
      );
    }

    const referenceAnswer =
      parseOptionalNullableString(input.referenceAnswer, 'referenceAnswer') ?? null;

    return {
      timestampSec,
      questionType,
      prompt,
      optionsJson: options,
      correctOptionIndex,
      referenceAnswer,
      explanation,
    };
  }

  const referenceAnswer =
    parseOptionalNullableString(input.referenceAnswer, 'referenceAnswer') ?? null;

  return {
    timestampSec,
    questionType,
    prompt,
    optionsJson: Prisma.DbNull,
    correctOptionIndex: null,
    referenceAnswer,
    explanation,
  };
}

blockCheckpointsRouter.get(
  '/:blockId/checkpoints',
  asyncHandler(async (req: Request, res: Response) => {
    const blockId = parseBigIntId(req.params.blockId, 'blockId');
    const block = await prisma.lessonBlock.findUnique({
      where: { id: blockId },
      select: { id: true, type: true },
    });

    if (!block) {
      throw new HttpError(404, 'Bloque no encontrado.');
    }
    if (block.type !== 'video_interactive') {
      throw new HttpError(
        400,
        'Solo los bloques de tipo "video_interactive" pueden tener checkpoints.',
      );
    }

    const checkpoints = await prisma.videoCheckpoint.findMany({
      where: { blockId },
      orderBy: [{ timestampSec: 'asc' }, { id: 'asc' }],
    });

    res.status(200).json(checkpoints.map(serializeCheckpoint));
  }),
);

blockCheckpointsRouter.post(
  '/:blockId/checkpoints',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const blockId = parseBigIntId(req.params.blockId, 'blockId');
    const block = await prisma.lessonBlock.findUnique({
      where: { id: blockId },
      select: { id: true, type: true },
    });

    if (!block) {
      throw new HttpError(404, 'Bloque no encontrado.');
    }
    if (block.type !== 'video_interactive') {
      throw new HttpError(
        400,
        'No se puede crear un checkpoint sobre un bloque que no sea "video_interactive".',
      );
    }

    const validated = validateCheckpointFields({
      timestampSec: req.body.timestampSec,
      questionType: req.body.questionType,
      prompt: req.body.prompt,
      options: req.body.options ?? req.body.optionsJson,
      correctOptionIndex: req.body.correctOptionIndex,
      referenceAnswer: req.body.referenceAnswer,
      explanation: req.body.explanation,
    });

    const created = await prisma.videoCheckpoint.create({
      data: {
        blockId,
        ...validated,
      },
    });

    res.status(201).json(serializeCheckpoint(created));
  }),
);

checkpointsRouter.patch(
  '/:checkpointId',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const checkpointId = parseBigIntId(req.params.checkpointId, 'checkpointId');
    const existing = await prisma.videoCheckpoint.findUnique({
      where: { id: checkpointId },
    });

    if (!existing) {
      throw new HttpError(404, 'Checkpoint no encontrado.');
    }

    const merged = validateCheckpointFields({
      timestampSec:
        req.body.timestampSec !== undefined
          ? req.body.timestampSec
          : existing.timestampSec,
      questionType:
        req.body.questionType !== undefined
          ? req.body.questionType
          : existing.questionType,
      prompt: req.body.prompt !== undefined ? req.body.prompt : existing.prompt,
      options:
        req.body.options !== undefined
          ? req.body.options
          : req.body.optionsJson !== undefined
            ? req.body.optionsJson
            : existing.optionsJson,
      correctOptionIndex:
        req.body.correctOptionIndex !== undefined
          ? req.body.correctOptionIndex
          : existing.correctOptionIndex,
      referenceAnswer:
        req.body.referenceAnswer !== undefined
          ? req.body.referenceAnswer
          : existing.referenceAnswer,
      explanation:
        req.body.explanation !== undefined
          ? req.body.explanation
          : existing.explanation,
    });

    const updated = await prisma.videoCheckpoint.update({
      where: { id: checkpointId },
      data: merged,
    });

    res.status(200).json(serializeCheckpoint(updated));
  }),
);

checkpointsRouter.delete(
  '/:checkpointId',
  asyncHandler(async (req: Request, res: Response) => {
    const checkpointId = parseBigIntId(req.params.checkpointId, 'checkpointId');
    const existing = await prisma.videoCheckpoint.findUnique({
      where: { id: checkpointId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Checkpoint no encontrado.');
    }

    await prisma.videoCheckpoint.delete({
      where: { id: checkpointId },
    });

    res.status(204).send();
  }),
);

checkpointsRouter.post(
  '/:checkpointId/attempt',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const checkpointId = parseBigIntId(req.params.checkpointId, 'checkpointId');
    const checkpoint = await prisma.videoCheckpoint.findUnique({
      where: { id: checkpointId },
    });

    if (!checkpoint) {
      throw new HttpError(404, 'Checkpoint no encontrado.');
    }

    const owner = await getOwnerUser();

    if (checkpoint.questionType === 'multiple_choice') {
      const options = Array.isArray(checkpoint.optionsJson)
        ? checkpoint.optionsJson
        : [];
      const selectedOptionIndex = parseRequiredInt(
        req.body.selectedOptionIndex,
        'selectedOptionIndex',
        0,
      );

      if (options.length > 0 && selectedOptionIndex >= options.length) {
        throw new HttpError(
          400,
          `selectedOptionIndex debe estar entre 0 y ${options.length - 1}.`,
        );
      }

      const isCorrect =
        checkpoint.correctOptionIndex !== null
          ? selectedOptionIndex === checkpoint.correctOptionIndex
          : false;

      const attempt = await prisma.checkpointAttempt.create({
        data: {
          checkpointId,
          userId: owner.id,
          selectedOptionIndex,
          answerText: null,
          isCorrect,
        },
      });

      res.status(201).json({
        attemptId: attempt.id.toString(),
        isCorrect,
        correctOptionIndex: checkpoint.correctOptionIndex,
        explanation: checkpoint.explanation,
      });
      return;
    }

    const answerText = parseRequiredString(req.body.answerText, 'answerText');
    const attempt = await prisma.checkpointAttempt.create({
      data: {
        checkpointId,
        userId: owner.id,
        answerText,
        selectedOptionIndex: null,
        isCorrect: null,
      },
    });

    res.status(201).json({
      attemptId: attempt.id.toString(),
      isCorrect: null,
      referenceAnswer: checkpoint.referenceAnswer,
      explanation: checkpoint.explanation,
    });
  }),
);
