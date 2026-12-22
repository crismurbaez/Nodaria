import { Router, Request, Response } from 'express';
import { checkDatabaseConnection } from '../../db/database';

export const healthRouter = Router();

healthRouter.get('/', async (_req: Request, res: Response) => {
  const isDbConnected = await checkDatabaseConnection();

  if (!isDbConnected) {
    res.status(503).json({
      status: 'error',
      database: 'unavailable',
    });
    return;
  }

  res.status(200).json({ status: 'ok' });
});
