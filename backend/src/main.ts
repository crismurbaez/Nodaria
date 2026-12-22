import { app } from './app';
import { env } from './config/env';
import { closeDatabaseConnections } from './db/database';

const server = app.listen(env.port, () => {
  console.log(`Nodaria backend listening on http://localhost:${env.port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  server.close(async () => {
    await closeDatabaseConnections();
    process.exit(0);
  });
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
