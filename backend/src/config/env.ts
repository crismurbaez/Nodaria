import 'dotenv/config';

const parsedPort = Number(process.env.PORT ?? 3000);

export const env = {
  port: Number.isNaN(parsedPort) ? 3000 : parsedPort,
  nodeEnv: process.env.NODE_ENV ?? 'development',
  databaseUrl: (process.env.DATABASE_URL ?? '').trim(),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:4200',
} as const;
