import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createApiRouter } from './routes/api.js';

export function createApp(db: DatabaseSync, options?: { serveClient?: boolean }): express.Express {
  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createApiRouter(db));

  if (options?.serveClient) {
    const clientDist = path.resolve(process.cwd(), 'client', 'dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(path.join(clientDist, 'index.html'));
      });
    }
  }

  return app;
}
