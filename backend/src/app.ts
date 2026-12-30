import cors from 'cors';
import express, { Request, Response } from 'express';
import { errorMiddleware } from './common/http-error';
import { env } from './config/env';
import {
  annotationsRouter,
  blockAnnotationsRouter,
} from './modules/annotations/annotations.routes';
import { blocksRouter, lessonBlocksRouter } from './modules/blocks/blocks.routes';
import {
  blockCheckpointsRouter,
  checkpointsRouter,
} from './modules/checkpoints/checkpoints.routes';
import {
  edgesRouter,
  lessonGraphRouter,
  nodesRouter,
} from './modules/graph/graph.routes';
import { healthRouter } from './modules/health/health.routes';
import { lessonsRouter } from './modules/lessons/lessons.routes';
import { preferencesRouter } from './modules/preferences/preferences.routes';
import { youtubeRouter } from './modules/youtube/youtube.routes';

export const app = express();

app.use(
  cors({
    origin: env.corsOrigin,
  }),
);
app.use(express.json({ limit: '10mb' }));

app.use('/api/health', healthRouter);
app.use('/api/preferences', preferencesRouter);
app.use('/api/lessons', lessonBlocksRouter);
app.use('/api/lessons', lessonGraphRouter);
app.use('/api/lessons', lessonsRouter);
app.use('/api/blocks', blockCheckpointsRouter);
app.use('/api/blocks', blockAnnotationsRouter);
app.use('/api/blocks', blocksRouter);
app.use('/api/checkpoints', checkpointsRouter);
app.use('/api/annotations', annotationsRouter);
app.use('/api/nodes', nodesRouter);
app.use('/api/edges', edgesRouter);
app.use('/api/youtube', youtubeRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not Found' });
});

app.use(errorMiddleware);
