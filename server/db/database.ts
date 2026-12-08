import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface OpenDatabaseOptions {
  dbPath?: string;
}

export const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'bqqu_smart.sqlite');
export const DEFAULT_UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'attachments');

/**
 * Confinement guard ensuring filesystem reads/writes remain strictly inside the allowed base directory.
 */
export function resolveConfinedPath(baseDir: string, unsafeRelative: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, unsafeRelative);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error(`Security error: path traversal blocked outside ${normalizedBase}`);
  }
  return resolved;
}

export function openSqliteDatabase(options: OpenDatabaseOptions = {}): DatabaseSync {
  const targetPath = options.dbPath ?? process.env.BQQU_DB_PATH ?? DEFAULT_DB_PATH;
  const isMemory = targetPath === ':memory:' || targetPath.startsWith('file::memory:');

  if (!isMemory) {
    const resolvedDb = path.resolve(targetPath);
    fs.mkdirSync(path.dirname(resolvedDb), { recursive: true });
    const db = new DatabaseSync(resolvedDb);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    return db;
  }

  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback error if transaction already rolled back
    }
    throw err;
  }
}

export function getServerRevision(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT meta_value FROM server_metadata WHERE meta_key = 'system_revision'")
    .get() as { meta_value?: string } | undefined;
  return row?.meta_value ? Number(row.meta_value) || 0 : 0;
}

export function bumpServerRevision(db: DatabaseSync): number {
  const current = getServerRevision(db);
  const next = current + 1;
  db.prepare(
    `INSERT INTO server_metadata (meta_key, meta_value, updated_at)
     VALUES ('system_revision', ?, ?)
     ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at`
  ).run(String(next), Date.now());
  return next;
}
