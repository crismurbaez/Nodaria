import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';
import {
  serializeLessonDetail,
  serializeLessonSummary,
} from '../../common/serializers';
import {
  isPlainObject,
  parseBigIntId,
  parseOptionalNullableInt,
  parseOptionalNullableString,
  parseRequiredString,
  slugify,
} from '../../common/validators';
import { getOwnerUser } from '../../db/owner';
import { prisma } from '../../db/prisma';

export const lessonsRouter = Router();

async function generateUniqueSlug(title: string): Promise<string> {
  const baseSlug = slugify(title);
  let candidate = baseSlug;
  let suffix = 2;

  while (suffix <= 100) {
    const existing = await prisma.lesson.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing) {
      return candidate;
    }
    candidate = `${baseSlug.slice(0, 200)}-${suffix}`;
    suffix += 1;
  }

  return `${baseSlug.slice(0, 190)}-${Date.now()}`;
}

lessonsRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    const owner = await getOwnerUser();
    const lessons = await prisma.lesson.findMany({
      where: { ownerId: owner.id },
      orderBy: { updatedAt: 'desc' },
    });

    res.status(200).json(lessons.map(serializeLessonSummary));
  }),
);

lessonsRouter.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const owner = await getOwnerUser();
    const title = parseRequiredString(req.body.title, 'title', 200);
    const description = parseOptionalNullableString(req.body.description, 'description');
    const bookTitle = parseOptionalNullableString(req.body.bookTitle, 'bookTitle', 200);
    const chapterOrder = parseOptionalNullableInt(
      req.body.chapterOrder,
      'chapterOrder',
      0,
    );

    let slug: string;
    if (req.body.slug !== undefined && req.body.slug !== null && req.body.slug !== '') {
      const requestedSlug = slugify(parseRequiredString(req.body.slug, 'slug', 220));
      const existing = await prisma.lesson.findUnique({
        where: { slug: requestedSlug },
        select: { id: true },
      });
      if (existing) {
        throw new HttpError(409, `Ya existe una lección con el slug "${requestedSlug}".`);
      }
      slug = requestedSlug;
    } else {
      slug = await generateUniqueSlug(title);
    }

    const created = await prisma.lesson.create({
      data: {
        ownerId: owner.id,
        title,
        slug,
        description: description ?? null,
        bookTitle: bookTitle ?? null,
        chapterOrder: chapterOrder ?? null,
      },
    });

    res.status(201).json({
      ...serializeLessonSummary(created),
      blocks: [],
    });
  }),
);

lessonsRouter.get(
  '/:idOrSlug',
  asyncHandler(async (req: Request, res: Response) => {
    const { idOrSlug } = req.params;
    const includeBlocks = {
      blocks: {
        orderBy: { position: 'asc' as const },
        include: {
          checkpoints: {
            orderBy: [{ timestampSec: 'asc' as const }, { id: 'asc' as const }],
          },
          annotations: {
            orderBy: [
              { pageNumber: 'asc' as const },
              { startOffset: 'asc' as const },
              { endOffset: 'asc' as const },
              { id: 'asc' as const },
            ],
          },
        },
      },
    };

    let lesson = null;

    if (/^\d+$/.test(idOrSlug)) {
      const parsedId = BigInt(idOrSlug);
      if (parsedId > 0n) {
        lesson = await prisma.lesson.findUnique({
          where: { id: parsedId },
          include: includeBlocks,
        });
      }
    }

    if (!lesson) {
      lesson = await prisma.lesson.findUnique({
        where: { slug: idOrSlug },
        include: includeBlocks,
      });
    }

    if (!lesson) {
      throw new HttpError(404, 'Lección no encontrada.');
    }

    res.status(200).json(serializeLessonDetail(lesson));
  }),
);

lessonsRouter.patch(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const lessonId = parseBigIntId(req.params.id, 'id');
    const existing = await prisma.lesson.findUnique({
      where: { id: lessonId },
    });

    if (!existing) {
      throw new HttpError(404, 'Lección no encontrada.');
    }

    const data: {
      title?: string;
      description?: string | null;
      bookTitle?: string | null;
      chapterOrder?: number | null;
      slug?: string;
    } = {};

    if (req.body.title !== undefined) {
      data.title = parseRequiredString(req.body.title, 'title', 200);
    }
    if (req.body.description !== undefined) {
      data.description = parseOptionalNullableString(req.body.description, 'description') ?? null;
    }
    if (req.body.bookTitle !== undefined) {
      data.bookTitle = parseOptionalNullableString(req.body.bookTitle, 'bookTitle', 200) ?? null;
    }
    if (req.body.chapterOrder !== undefined) {
      data.chapterOrder =
        parseOptionalNullableInt(req.body.chapterOrder, 'chapterOrder', 0) ?? null;
    }
    if (req.body.slug !== undefined) {
      const requestedSlug = slugify(parseRequiredString(req.body.slug, 'slug', 220));
      if (requestedSlug !== existing.slug) {
        const collision = await prisma.lesson.findUnique({
          where: { slug: requestedSlug },
          select: { id: true },
        });
        if (collision) {
          throw new HttpError(409, `Ya existe una lección con el slug "${requestedSlug}".`);
        }
        data.slug = requestedSlug;
      }
    }

    const updated = await prisma.lesson.update({
      where: { id: lessonId },
      data,
    });

    res.status(200).json(serializeLessonSummary(updated));
  }),
);

lessonsRouter.delete(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const lessonId = parseBigIntId(req.params.id, 'id');
    const existing = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Lección no encontrada.');
    }

    await prisma.lesson.delete({
      where: { id: lessonId },
    });

    res.status(204).send();
  }),
);
