import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { API_V1_PREFIX, API_VERSION } from '../src/lib/apiContracts.ts';
import type { CentralAppState } from '../src/types/bqqu';
import { DEFAULT_UPLOAD_DIR, openSqliteDatabase } from './db/database.ts';
import { runDatabaseMigrations } from './db/migrations.ts';
import { ensureDatabaseSeeded } from './db/seed.ts';
import { attachRequestIdMiddleware, errorMiddleware, sendSuccess } from './middleware/errorHandler.ts';
import { createApiV1Router } from './routes/apiV1.ts';
import { seedWorkflowDefinitions } from '../scripts/migrate_phase7_workflow.ts';

export interface BackendAppOptions {
  dbPath?: string;
  uploadDir?: string;
  seedState?: CentralAppState;
  skipSeed?: boolean;
}

export interface BackendAppInstance {
  app: Express;
  db: DatabaseSync;
  uploadDir: string;
  close: () => void;
}

export function createBackendApp(options: BackendAppOptions = {}): BackendAppInstance {
  const db = openSqliteDatabase({ dbPath: options.dbPath });
  const migrationReport = runDatabaseMigrations(db);
  if (!options.skipSeed) {
    ensureDatabaseSeeded(db, options.seedState);
  }
  seedWorkflowDefinitions(db);

  const uploadDir = options.uploadDir
    ? path.resolve(options.uploadDir)
    : process.env.BQQU_UPLOAD_DIR
      ? path.resolve(process.env.BQQU_UPLOAD_DIR)
      : DEFAULT_UPLOAD_DIR;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Strict non-wildcard CORS & security headers
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const origin = req.header('origin');
    const host = req.header('x-forwarded-host') || req.header('host');
    if (origin && host) {
      const normalizedHost = host.split(',')[0].trim();
      const isSameHost = origin.includes(normalizedHost) || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:') || origin === 'null';
      if (isSameHost) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key, X-Request-Id, X-Requested-With');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(attachRequestIdMiddleware);
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (req: Request, res: Response) => {
    sendSuccess(req, res, {
      status: 'HEALTHY',
      service: 'bqqu-smart-modular-monolith',
      apiVersion: API_VERSION,
      schemaVersion: migrationReport.currentVersion,
    });
  });

  app.use(API_V1_PREFIX, createApiV1Router(db, uploadDir));
  app.use(errorMiddleware);

  return {
    app,
    db,
    uploadDir,
    close: () => {
      db.close();
    },
  };
}
