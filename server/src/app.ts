import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isDemoMode } from './config.js';
import { SqliteCompostRepository } from './db/repository.js';
import { createApiRouter } from './routes/api.js';

export function createApp(db: DatabaseSync, options?: { serveClient?: boolean }): express.Express {
  const app = express();
  const repo = new SqliteCompostRepository(db);

  // Trust reverse proxy headers (Render, Fly, Nginx) for HTTPS cookie & rate-limit IP handling
  app.set('trust proxy', 1);

  const allowedOrigins = process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : null;

  app.use(
    cors({
      origin: allowedOrigins && allowedOrigins.length > 0 ? allowedOrigins : true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/healthz', (_req, res) => {
    try {
      const ok = repo.ping();
      if (!ok) {
        res.status(503).json({ status: 'error', db: repo.driver });
        return;
      }
      res.json({
        status: 'ok',
        db: repo.driver,
        demoMode: isDemoMode(),
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ status: 'error', db: repo.driver });
    }
  });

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
