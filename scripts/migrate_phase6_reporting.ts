import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH, openSqliteDatabase, runInTransaction } from '../server/db/database.ts';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from '../server/db/migrations.ts';
import { ensurePhase3BaselineSeeded } from '../server/db/phase3SeedAndMigration.ts';
import {
  evaluateReportEvidenceCompleteness,
  getDepartmentReportingConfig,
} from '../src/lib/reportingEngine.ts';
import type { EvidenceAttachmentRecord } from '../src/lib/apiContracts.ts';
import type { O4Report, Report } from '../src/types/bqqu';
import type { StandardizedReportInstance } from '../src/types/standardizedReporting.ts';

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

export interface Phase6ReportingMigrationReport {
  mode: 'dry-run' | 'apply' | 'rollback' | 'verify';
  dbPath: string;
  schemaVersionBefore: number;
  schemaVersionAfter: number;
  appliedVersions: number[];
  rolledBackVersions: number[];
  reportsBackfilled: number;
  revisionsBackfilled: number;
  backupSnapshotPath: string | null;
  verifiedColumns: string[];
  reportRevisionsTablePresent: boolean;
}

function captureBackupSnapshot(db: DatabaseSync, dbPath: string): string | null {
  if (dbPath === ':memory:') return null;
  const reports = tableExists(db, 'reports') ? db.prepare('SELECT * FROM reports').all() : [];
  const revisions = tableExists(db, 'report_revisions')
    ? db.prepare('SELECT * FROM report_revisions').all()
    : [];
  const fiscalPeriods = tableExists(db, 'fiscal_periods')
    ? db.prepare('SELECT * FROM fiscal_periods').all()
    : [];
  const backupDir = path.resolve(path.dirname(dbPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `phase6-reports-backup-${Date.now()}.json`);
  fs.writeFileSync(
    backupFile,
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        reportsCount: reports.length,
        reports,
        revisions,
        fiscalPeriods,
      },
      null,
      2
    ),
    'utf8'
  );
  return backupFile;
}

export function backfillPhase6ReportColumns(db: DatabaseSync): {
  reportsBackfilled: number;
  revisionsBackfilled: number;
} {
  if (!tableExists(db, 'reports')) {
    return { reportsBackfilled: 0, revisionsBackfilled: 0 };
  }

  let reportsBackfilled = 0;
  let revisionsBackfilled = 0;

  const rows = db
    .prepare(
      'SELECT id, report_kind, category, department_name, status, version_number, created_by_user_id, body_json, updated_at FROM reports'
    )
    .all() as Array<{
    id: string;
    report_kind: string;
    category: string;
    department_name: string;
    status: string;
    version_number: number;
    created_by_user_id: string;
    body_json: string;
    updated_at: number;
  }>;

  const attachments = tableExists(db, 'evidence_attachments')
    ? (db.prepare('SELECT * FROM evidence_attachments').all() as Array<{
        id: string;
        entity_type: string;
        entity_id: string;
        module: string;
        location_id: string;
        file_name: string;
        mime_type: string;
        size_bytes: number;
        sha256_checksum: string;
        confidentiality: string;
        source: string;
        version_number: number;
        verified_integrity: number;
        uploaded_by_user_id: string;
        uploaded_at: number;
      }>).map((a) => ({
        id: a.id,
        entityType: a.entity_type as EvidenceAttachmentRecord['entityType'],
        entityId: a.entity_id,
        module: a.module as EvidenceAttachmentRecord['module'],
        locationId: a.location_id,
        fileName: a.file_name,
        mimeType: a.mime_type,
        sizeBytes: a.size_bytes,
        sha256Checksum: a.sha256_checksum,
        confidentiality: a.confidentiality as EvidenceAttachmentRecord['confidentiality'],
        source: a.source as EvidenceAttachmentRecord['source'],
        versionNumber: a.version_number,
        verifiedIntegrity: Boolean(a.verified_integrity),
        uploadedByUserId: a.uploaded_by_user_id,
        uploadedAt: a.uploaded_at,
      }))
    : [];

  const updateReportStmt = db.prepare(`
    UPDATE reports SET
      department_code = COALESCE(department_code, ?),
      org_unit_id = COALESCE(org_unit_id, ?),
      canonical_activity_id = COALESCE(canonical_activity_id, ?),
      subactivity_id = COALESCE(subactivity_id, ?),
      approved_plan_id = COALESCE(approved_plan_id, ?),
      reporting_tier = COALESCE(reporting_tier, ?),
      revision_of_report_id = COALESCE(revision_of_report_id, ?),
      evidence_completeness_json = COALESCE(evidence_completeness_json, ?)
    WHERE id = ?
  `);

  const insertRevStmt = db.prepare(`
    INSERT OR IGNORE INTO report_revisions (
      id, report_id, version_number, revision_number, status_at_snapshot,
      changed_by_user_id, change_reason, payload_snapshot_json, changed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  runInTransaction(db, () => {
    for (const r of rows) {
      const parsed = JSON.parse(r.body_json) as Partial<StandardizedReportInstance> &
        Partial<Report> &
        Partial<O4Report>;
      const fallbackDept =
        r.category === 'B_CHU_EMPLOYMENT'
          ? 'D05'
          : r.category === 'C_BUDGET_EXPENDITURE'
            ? 'D15'
            : r.category === 'D_CONSOLIDATED'
              ? 'D17'
              : getDepartmentReportingConfig(parsed.departmentCode || parsed.department || r.department_name)?.code ||
                'D01';
      const deptCfg = getDepartmentReportingConfig(parsed.departmentCode || fallbackDept);
      const deptCode = parsed.departmentCode || deptCfg?.code || 'D01';
      const orgUnitId = parsed.orgUnitId || deptCfg?.orgUnitId || `org-dept-${deptCode.toLowerCase()}`;
      const tier = parsed.reportingTier || 'MONTHLY';
      const evidenceSummary = evaluateReportEvidenceCompleteness(
        {
          id: r.id,
          status: (parsed.status || r.status) as Report['status'],
          attachments: parsed.attachments || [],
          reviews: parsed.reviews || [],
          contextualEntries: parsed.contextualEntries,
        },
        attachments
      );

      const upd = updateReportStmt.run(
        deptCode,
        orgUnitId,
        parsed.canonicalActivityId ?? null,
        parsed.subactivityId ?? null,
        parsed.approvedPlanId ?? null,
        tier,
        parsed.revisionOfReportId ?? null,
        JSON.stringify(evidenceSummary),
        r.id
      );
      if (Number(upd.changes) > 0) reportsBackfilled += 1;

      if (tableExists(db, 'report_revisions')) {
        const revNum = typeof parsed.revisionNumber === 'number' ? parsed.revisionNumber : 1;
        const ins = insertRevStmt.run(
          `rrev-base-${r.id}-v${r.version_number}`,
          r.id,
          r.version_number,
          revNum,
          r.status,
          r.created_by_user_id,
          'Phase 6 baseline report snapshot',
          r.body_json,
          r.updated_at || Date.now()
        );
        if (Number(ins.changes) > 0) revisionsBackfilled += 1;
      }
    }
  });

  return { reportsBackfilled, revisionsBackfilled };
}

export function runPhase6ReportingMigration(
  dbPath: string,
  mode: 'dry-run' | 'apply' | 'rollback' | 'verify'
): Phase6ReportingMigrationReport {
  const db = openSqliteDatabase({ dbPath });
  try {
    const hasMig = tableExists(db, 'schema_migrations');
    const beforeVer = hasMig
      ? ((db.prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations').get() as { ver: number })
          .ver ?? 0)
      : 0;

    if (mode === 'dry-run') {
      return {
        mode,
        dbPath,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: Math.max(beforeVer, 5),
        appliedVersions: beforeVer < 5 ? [5] : [],
        rolledBackVersions: [],
        reportsBackfilled: 0,
        revisionsBackfilled: 0,
        backupSnapshotPath: null,
        verifiedColumns: [],
        reportRevisionsTablePresent: tableExists(db, 'report_revisions'),
      };
    }

    if (mode === 'rollback') {
      const backupPath = captureBackupSnapshot(db, dbPath);
      const target = Math.min(4, beforeVer);
      const rb = rollbackMigrationsToVersion(db, target);
      const cols = tableExists(db, 'reports')
        ? (db.prepare('PRAGMA table_info(reports)').all() as Array<{ name: string }>).map((c) => c.name)
        : [];
      return {
        mode,
        dbPath,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: rb.currentVersion,
        appliedVersions: [],
        rolledBackVersions: rb.rolledBackVersions,
        reportsBackfilled: 0,
        revisionsBackfilled: 0,
        backupSnapshotPath: backupPath,
        verifiedColumns: cols,
        reportRevisionsTablePresent: tableExists(db, 'report_revisions'),
      };
    }

    if (mode === 'verify') {
      const cols = tableExists(db, 'reports')
        ? (db.prepare('PRAGMA table_info(reports)').all() as Array<{ name: string }>).map((c) => c.name)
        : [];
      return {
        mode,
        dbPath,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: beforeVer,
        appliedVersions: [],
        rolledBackVersions: [],
        reportsBackfilled: 0,
        revisionsBackfilled: 0,
        backupSnapshotPath: null,
        verifiedColumns: cols,
        reportRevisionsTablePresent: tableExists(db, 'report_revisions'),
      };
    }

    // apply mode
    const backupPath = beforeVer < 5 ? captureBackupSnapshot(db, dbPath) : null;
    const report = runDatabaseMigrations(db, 5);
    ensurePhase3BaselineSeeded(db);
    const { reportsBackfilled, revisionsBackfilled } = backfillPhase6ReportColumns(db);
    const cols = tableExists(db, 'reports')
      ? (db.prepare('PRAGMA table_info(reports)').all() as Array<{ name: string }>).map((c) => c.name)
      : [];
    return {
      mode,
      dbPath,
      schemaVersionBefore: beforeVer,
      schemaVersionAfter: report.currentVersion,
      appliedVersions: report.appliedVersions,
      rolledBackVersions: [],
      reportsBackfilled,
      revisionsBackfilled,
      backupSnapshotPath: backupPath,
      verifiedColumns: cols,
      reportRevisionsTablePresent: tableExists(db, 'report_revisions'),
    };
  } finally {
    db.close();
  }
}

const invokedDirectly =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('migrate_phase6_reporting');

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
    console.error(
      `Unsupported mode "${argMode}". Use --mode=dry-run | --mode=apply | --mode=rollback | --mode=verify.`
    );
    process.exit(1);
  }

  const dbArg = process.argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  const resolvedDbPath = path.resolve(dbArg || process.env.BQQU_DB_PATH || DEFAULT_DB_PATH);
  const result = runPhase6ReportingMigration(
    resolvedDbPath,
    argMode as 'dry-run' | 'apply' | 'rollback' | 'verify'
  );
  console.log(JSON.stringify(result, null, 2));
}
