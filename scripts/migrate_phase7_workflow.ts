import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH, openSqliteDatabase, runInTransaction } from '../server/db/database.ts';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from '../server/db/migrations.ts';
import { ensurePhase3BaselineSeeded } from '../server/db/phase3SeedAndMigration.ts';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  CANONICAL_WORKFLOW_INVENTORY,
  WORKFLOW_POLICY_REGISTER,
} from '../src/lib/workflowEngine.ts';

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

export function seedWorkflowDefinitions(db: DatabaseSync): number {
  if (!tableExists(db, 'workflow_definitions')) return 0;
  const now = Date.now();
  let count = 0;
  const stmt = db.prepare(`
    INSERT INTO workflow_definitions (
      id, policy_code, name, version, status, is_active,
      production_activation_allowed, auto_approve_allowed, authorization_ref,
      blocking_decisions_json, definition_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      version = excluded.version,
      status = excluded.status,
      is_active = excluded.is_active,
      production_activation_allowed = excluded.production_activation_allowed,
      authorization_ref = excluded.authorization_ref,
      blocking_decisions_json = excluded.blocking_decisions_json,
      definition_json = excluded.definition_json,
      updated_at = excluded.updated_at
  `);

  runInTransaction(db, () => {
    for (const pol of WORKFLOW_POLICY_REGISTER) {
      const defPayload =
        pol.id === ACTIVE_WORKFLOW_DEFINITION_ID
          ? { policy: pol, workflows: CANONICAL_WORKFLOW_INVENTORY }
          : { policy: pol, note: 'Draft specification retained inactive pending formal institutional decision sign-off.' };
      stmt.run(
        pol.id,
        pol.policyCode,
        pol.name,
        pol.version,
        pol.status,
        pol.isActive ? 1 : 0,
        pol.productionActivationAllowed ? 1 : 0,
        pol.authorizationRef,
        JSON.stringify(pol.blockingDecisionIds),
        JSON.stringify(defPayload),
        now
      );
      count += 1;
    }
  });
  return count;
}

export interface Phase7WorkflowMigrationReport {
  mode: 'dry-run' | 'apply' | 'rollback' | 'verify';
  dbPath: string;
  schemaVersionBefore: number;
  schemaVersionAfter: number;
  appliedVersions: number[];
  rolledBackVersions: number[];
  definitionsSeeded: number;
  backupSnapshotPath: string | null;
  verifiedTables: string[];
  verifiedTriggers: string[];
  activePolicyId: string | null;
  draftPolicyActiveFlag: number | null;
}

function captureBackupSnapshot(db: DatabaseSync, dbPath: string): string | null {
  if (dbPath === ':memory:') return null;
  const approvals = tableExists(db, 'approvals') ? db.prepare('SELECT * FROM approvals').all() : [];
  const auditCount = tableExists(db, 'audit_events')
    ? (db.prepare('SELECT COUNT(*) AS cnt FROM audit_events').get() as { cnt: number }).cnt
    : 0;
  const backupDir = path.resolve(path.dirname(dbPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `phase7-workflow-backup-${Date.now()}.json`);
  fs.writeFileSync(
    backupFile,
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        approvalsCount: approvals.length,
        auditEventsCount: auditCount,
        approvals,
      },
      null,
      2
    ),
    'utf8'
  );
  return backupFile;
}

export function runPhase7WorkflowMigration(
  db: DatabaseSync,
  options: { mode: 'dry-run' | 'apply' | 'rollback' | 'verify'; dbPath?: string }
): Phase7WorkflowMigrationReport {
  const dbPath = options.dbPath || DEFAULT_DB_PATH;
  const hasMigrations = tableExists(db, 'schema_migrations');
  const beforeRow = hasMigrations
    ? (db.prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations').get() as { ver: number })
    : { ver: 0 };

  if (options.mode === 'rollback') {
    const backup = captureBackupSnapshot(db, dbPath);
    const rb = rollbackMigrationsToVersion(db, 5);
    const afterRow = db
      .prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations')
      .get() as { ver: number };
    return {
      mode: 'rollback',
      dbPath,
      schemaVersionBefore: beforeRow.ver,
      schemaVersionAfter: afterRow.ver,
      appliedVersions: [],
      rolledBackVersions: rb.rolledBackVersions,
      definitionsSeeded: 0,
      backupSnapshotPath: backup,
      verifiedTables: [],
      verifiedTriggers: [],
      activePolicyId: null,
      draftPolicyActiveFlag: null,
    };
  }

  let appliedVersions: number[] = [];
  let definitionsSeeded = 0;
  let backupSnapshotPath: string | null = null;

  if (options.mode === 'dry-run') {
    if (beforeRow.ver < 6) {
      appliedVersions = [6];
    }
  } else if (options.mode === 'apply') {
    backupSnapshotPath = captureBackupSnapshot(db, dbPath);
    const exec = runDatabaseMigrations(db);
    appliedVersions = exec.appliedVersions;
    ensurePhase3BaselineSeeded(db);
    definitionsSeeded = seedWorkflowDefinitions(db);
  } else if (options.mode === 'verify') {
    if (beforeRow.ver < 6) {
      const exec = runDatabaseMigrations(db);
      appliedVersions = exec.appliedVersions;
    }
    if (tableExists(db, 'workflow_definitions')) {
      definitionsSeeded = seedWorkflowDefinitions(db);
    }
  }

  const afterRow = tableExists(db, 'schema_migrations')
    ? (db.prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations').get() as { ver: number })
    : { ver: beforeRow.ver };

  const expectedTables = ['workflow_definitions', 'workflow_delegations', 'workflow_escalations'];
  const verifiedTables = expectedTables.filter((t) => tableExists(db, t));

  const triggers = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
    .all() as Array<{ name: string }>;
  const verifiedTriggers = triggers.map((t) => t.name).sort();

  const activePol = tableExists(db, 'workflow_definitions')
    ? (db
        .prepare('SELECT id FROM workflow_definitions WHERE is_active = 1 LIMIT 1')
        .get() as { id?: string } | undefined)
    : undefined;
  const draftPol = tableExists(db, 'workflow_definitions')
    ? (db
        .prepare("SELECT is_active FROM workflow_definitions WHERE id = 'BQQU-5-TIER-DEFAULT-2026-12'")
        .get() as { is_active?: number } | undefined)
    : undefined;

  return {
    mode: options.mode,
    dbPath,
    schemaVersionBefore: beforeRow.ver,
    schemaVersionAfter: afterRow.ver,
    appliedVersions,
    rolledBackVersions: [],
    definitionsSeeded,
    backupSnapshotPath,
    verifiedTables,
    verifiedTriggers,
    activePolicyId: activePol?.id ?? null,
    draftPolicyActiveFlag: typeof draftPol?.is_active === 'number' ? draftPol.is_active : null,
  };
}

const isCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].endsWith('migrate_phase7_workflow.ts');

if (isCli) {
  const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'verify';
  const dbPathArg = process.argv.find((a) => a.startsWith('--db='))?.split('=')[1] || DEFAULT_DB_PATH;
  const mode = (['dry-run', 'apply', 'rollback', 'verify'].includes(modeArg)
    ? modeArg
    : 'verify') as 'dry-run' | 'apply' | 'rollback' | 'verify';
  const db = openSqliteDatabase({ dbPath: dbPathArg });
  try {
    const report = runPhase7WorkflowMigration(db, { mode, dbPath: dbPathArg });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    db.close();
  }
}
