import { Router, Request, Response } from 'express';
import { asyncHandler, HttpError } from '../../common/http-error';
import { isPlainObject, MASCOT_MODES, MascotMode } from '../../common/validators';
import { getOwnerUser } from '../../db/owner';
import { prisma } from '../../db/prisma';

export const preferencesRouter = Router();

preferencesRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    const owner = await getOwnerUser();
    res.status(200).json({ mascotMode: owner.mascotMode });
  }),
);

preferencesRouter.patch(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      throw new HttpError(400, 'El cuerpo de la solicitud debe ser un objeto JSON.');
    }

    const { mascotMode } = req.body;
    if (
      typeof mascotMode !== 'string' ||
      !MASCOT_MODES.includes(mascotMode as MascotMode)
    ) {
      throw new HttpError(
        400,
        'mascotMode debe ser uno de: "active", "muted" o "hidden".',
      );
    }

    const owner = await getOwnerUser();
    const updated = await prisma.user.update({
      where: { id: owner.id },
      data: { mascotMode },
    });

    res.status(200).json({ mascotMode: updated.mascotMode });
  }),
);
