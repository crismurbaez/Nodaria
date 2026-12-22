import { env } from '../config/env';
import { prisma } from './prisma';

export async function checkDatabaseConnection(): Promise<boolean> {
  if (!env.databaseUrl) {
    console.error('Database healthcheck failed: DATABASE_URL is not configured');
    return false;
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Database healthcheck failed: ${message}`);
    return false;
  }
}

export async function closeDatabaseConnections(): Promise<void> {
  await prisma.$disconnect();
}
