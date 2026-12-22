import { User } from '@prisma/client';
import { HttpError } from '../common/http-error';
import { prisma } from './prisma';

export async function getOwnerUser(): Promise<User> {
  const user = await prisma.user.findFirst({
    orderBy: { id: 'asc' },
  });

  if (!user) {
    throw new HttpError(
      500,
      'Usuario inicial no encontrado. Ejecutá "npm run prisma:seed" en backend/ primero.',
    );
  }

  return user;
}
