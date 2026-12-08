import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH, openSqliteDatabase, runInTransaction } from '../server/db/database.ts';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from '../server/db/migrations.ts';
import { ensurePhase3BaselineSeeded } from '../server/db/phase3SeedAndMigration.ts';
import { getDepartmentPlanningConfig } from '../src/lib/planningEngine.ts';
import type { AnyPlanRecord } from '../server/services/activityAndPlanningService.ts';

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

export interface Phase4PlanningMigrationReport {
  mode: 'dry-run' | 'apply' | 'rollback' | 'verify';
  dbPath: string;
  schemaVersionBefore: number;
  schemaVersionAfter: number;
  appliedVersions: number[];
  rolledBackVersions: number[];
  plansBackfilled: number;
  revisionsBackfilled: number;
  backupSnapshotPath: string | null;
  verifiedColumns: string[];
}

function captureBackupSnapshot(db: DatabaseSync, dbPath: string): string | null {
  if (dbPath === ':memory:') return null;
  const plans = tableExists(db, 'plans') ? db.prepare('SELECT * FROM plans').all() : [];
  const revisions = tableExists(db, 'plan_revisions') ? db.prepare('SELECT * FROM plan_revisions').all() : [];
  const backupDir = path.resolve(path.dirname(dbPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `phase4-plans-backup-${Date.now()}.json`);
  fs.writeFileSync(
    backupFile,
    JSON.stringify({ capturedAt: new Date().toISOString(), plansCount: plans.length, plans, revisions }, null, 2),
    'utf8'
  );
  return backupFile;
}

export function backfillPhase4PlanColumns(db: DatabaseSync): {
  plansBackfilled: number;
  revisionsBackfilled: number;
} {
  if (!tableExists(db, 'plans')) {
    return { plansBackfilled: 0, revisionsBackfilled: 0 };
  }

  let plansBackfilled = 0;
  let revisionsBackfilled = 0;

  const rows = db.prepare('SELECT id, tier, department_name, payload_json FROM plans').all() as Array<{
    id: string;
    tier: string;
    department_name: string;
    payload_json: string;
  }>;

  const updatePlanStmt = db.prepare(`
    UPDATE plans SET
      quarter = COALESCE(quarter, ?),
      month_label = COALESCE(month_label, ?),
      week_start_date = COALESCE(week_start_date, ?),
      week_end_date = COALESCE(week_end_date, ?),
      target_total = COALESCE(target_total, ?),
      actual_total = COALESCE(actual_total, ?),
      target_unit = CASE WHEN target_unit = '' THEN ? ELSE target_unit END,
      total_budget_etb = COALESCE(total_budget_etb, ?),
      budget_source = COALESCE(budget_source, ?),
      department_code = COALESCE(department_code, ?),
      org_unit_id = COALESCE(org_unit_id, ?),
      canonical_activity_id = COALESCE(canonical_activity_id, ?),
      subactivity_id = COALESCE(subactivity_id, ?),
      responsible_officer_id = COALESCE(responsible_officer_id, ?),
      budget_reference_code = COALESCE(budget_reference_code, ?),
      revision_of_plan_id = COALESCE(revision_of_plan_id, ?)
    WHERE id = ?
  `);

  runInTransaction(db, () => {
    for (const r of rows) {
      const p = JSON.parse(r.payload_json) as AnyPlanRecord & {
        quarter?: string;
        monthLabel?: string;
        weekStartDate?: string;
        weekEndDate?: string;
        annualTargetTotal?: number | null;
        quarterlyTarget?: number | null;
        monthlyTarget?: number | null;
        weeklyTarget?: number | null;
        quarterlyActual?: number | null;
        monthlyActual?: number | null;
        weeklyActual?: number | null;
        targetUnit?: string;
        totalBudgetEtb?: number | null;
        allocatedBudgetEtb?: number | null;
        budgetSource?: string;
      };
      const deptCfg = getDepartmentPlanningConfig(p.departmentCode || p.department || r.department_name);
      const deptCode = p.departmentCode || deptCfg?.code || null;
      const orgUnitId = p.orgUnitId || deptCfg?.orgUnitId || null;
      const targetTotal =
        p.annualTargetTotal ?? p.quarterlyTarget ?? p.monthlyTarget ?? p.weeklyTarget ?? null;
      const actualTotal = p.quarterlyActual ?? p.monthlyActual ?? p.weeklyActual ?? null;
      const budgetTotal = p.totalBudgetEtb ?? p.allocatedBudgetEtb ?? null;

      const res = updatePlanStmt.run(
        p.quarter ?? null,
        p.monthLabel ?? null,
        p.weekStartDate ?? null,
        p.weekEndDate ?? null,
        targetTotal,
        actualTotal,
        p.targetUnit ?? '',
        budgetTotal,
        p.budgetSource ?? null,
        deptCode,
        orgUnitId,
        p.canonicalActivityId ?? null,
        p.subactivityId ?? null,
        p.responsibleOfficerId ?? null,
        p.budgetReferenceCode ?? null,
        p.revisionOfPlanId ?? null,
        r.id
      );
      if (Number(res.changes) > 0) plansBackfilled += 1;
    }

    // Backfill payload_snapshot_json where plan_revisions matches plans payload
    const revRes = db
      .prepare(
        `UPDATE plan_revisions
         SET payload_snapshot_json = (SELECT p.payload_json FROM plans p WHERE p.id = plan_revisions.plan_id)
         WHERE payload_snapshot_json IS NULL`
      )
      .run();
    revisionsBackfilled = Number(revRes.changes);
  });

  return { plansBackfilled, revisionsBackfilled };
}

export function runPhase4PlanningMigration(
  dbPath: string,
  mode: 'dry-run' | 'apply' | 'rollback' | 'verify'
): Phase4PlanningMigrationReport {
  const db = openSqliteDatabase({ dbPath });
  try {
    const hasMig = tableExists(db, 'schema_migrations');
    const beforeVer = hasMig
      ? ((db.prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations').get() as { ver: number }).ver ?? 0)
      : 0;

    if (mode === 'dry-run') {
      return {
        mode,
        dbPath,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: Math.max(beforeVer, 4),
        appliedVersions: beforeVer < 4 ? [4] : [],
        rolledBackVersions: [],
        plansBackfilled: 0,
        revisionsBackfilled: 0,
        backupSnapshotPath: null,
        verifiedColumns: [],
      };
    }

    if (mode === 'rollback') {
      const backupPath = captureBackupSnapshot(db, dbPath);
      const target = Math.min(3, beforeVer);
      const rb = rollbackMigrationsToVersion(db, target);
      const cols = (db.prepare('PRAGMA table_info(plans)').all() as Array<{ name: string }>).map((c) => c.name);
      return {
        mode,
        dbPath,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: rb.currentVersion,
        appliedVersions: [],
        rolledBackVersions: rb.rolledBackVersions,
        plansBackfilled: 0,
        revisionsBackfilled: 0,
        backupSnapshotPath: backupPath,
        verifiedColumns: cols,
      };
    }

    if (mode === 'verify') {
      const cols = tableExists(db, 'plans')
        ? (db.prepare('PRAGMA table_info(plans)').all() as Array<{ name: string }>).map((c) => c.name)
        : [];
      return {
        mode,
        dbPath,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: beforeVer,
        appliedVersions: [],
        rolledBackVersions: [],
        plansBackfilled: 0,
        revisionsBackfilled: 0,
        backupSnapshotPath: null,
        verifiedColumns: cols,
      };
    }

    // apply mode
    const backupPath = beforeVer < 4 ? captureBackupSnapshot(db, dbPath) : null;
    const report = runDatabaseMigrations(db, 4);
    ensurePhase3BaselineSeeded(db);
    const { plansBackfilled, revisionsBackfilled } = backfillPhase4PlanColumns(db);
    const cols = (db.prepare('PRAGMA table_info(plans)').all() as Array<{ name: string }>).map((c) => c.name);
    return {
      mode,
      dbPath,
      schemaVersionBefore: beforeVer,
      schemaVersionAfter: report.currentVersion,
      appliedVersions: report.appliedVersions,
      rolledBackVersions: [],
      plansBackfilled,
      revisionsBackfilled,
      backupSnapshotPath: backupPath,
      verifiedColumns: cols,
    };
  } finally {
    db.close();
  }
}

const invokedDirectly =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('migrate_phase4_planning');

if (invokedDirectly) {
  const argMode =
    process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) ||
    (process.argv.includes('--verify')
      ? 'verify'
      : process.argv.includes('--rollback')
        ? 'rollback'
        : process.argv.includes('--apply')
          ? 'apply'
          : 'dry-run');

  if (!['dry-run', 'apply', 'rollback', 'verify'].includes(argMode)) {
    console.error(`Unsupported mode "${argMode}". Use --mode=dry-run | --mode=apply | --mode=rollback | --mode=verify.`);
    process.exit(1);
  }

  const dbArg = process.argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  const resolvedDbPath = path.resolve(dbArg || process.env.BQQU_DB_PATH || DEFAULT_DB_PATH);
  const result = runPhase4PlanningMigration(
    resolvedDbPath,
    argMode as 'dry-run' | 'apply' | 'rollback' | 'verify'
  );
  console.log(JSON.stringify(result, null, 2));
}
