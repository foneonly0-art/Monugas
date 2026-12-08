import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH, openSqliteDatabase, runInTransaction } from '../server/db/database.ts';
import { runDatabaseMigrations } from '../server/db/migrations.ts';
import { createInitialSeedState } from '../src/data/seedData.ts';
import { OROMIA_DATASET_VINTAGE } from '../src/data/oromiaData.ts';
import { redactPlaintextConfidentialFields } from '../src/lib/cryptoVault.ts';
import type {
  ConfigurationVersionSnapshot,
  ScopeType,
  UserRoleGrantRecord,
} from '../src/lib/institutionalConfig.ts';
import type {
  InstitutionalDecisionEntry,
  RoleReconciliationEntry,
} from '../src/data/approvedBaseline/referenceRegisters.ts';
import type { WorkflowDelegationRecord, WorkflowEscalationRecord } from '../src/lib/workflowEngine.ts';
import type {
  AnnualPlan,
  AuditEntry,
  CentralAppState,
  HrStaffRecord,
  LocationUnit,
  MonthlyPlan,
  O4Report,
  OperationalRecord,
  OrganizationConfig,
  QuarterlyPlan,
  Report,
  ReportingPeriod,
  StandardizedReportInstance,
  StrategicPlan,
  UserAccount,
  WeeklyPlan,
} from '../src/types/bqqu.ts';

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function mergeByIdAuthoritative<T extends { id: string }>(base: T[], authoritative: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of base) {
    byId.set(item.id, item);
  }
  for (const item of authoritative) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values());
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface ConsolidationResult {
  sourceDbSha256: string;
  consolidatedDbSha256: string;
  bundledAssetDbSha256: string;
  walCheckpointPagesBefore: number;
  walCheckpointPagesCheckpointed: number;
  staleSessionsCleared: number;
  tableCounts: Record<string, number>;
  reconciledStateBytes: number;
  reconciledCounts: {
    locations: number;
    geoFeatures: number;
    fiscalPeriods: number;
    records: number;
    users: number;
    hrStaff: number;
    plans: number;
    reports: number;
    auditLog: number;
    configurationVersions: number;
  };
}

export function runOfflineSqliteConsolidation(): ConsolidationResult {
  const repoRoot = process.cwd();
  const backupDir = path.join(repoRoot, 'backups', 'original_db');
  const backupSqlite = path.join(backupDir, 'bqqu_smart.sqlite');
  const backupWal = path.join(backupDir, 'bqqu_smart.sqlite-wal');
  const backupShm = path.join(backupDir, 'bqqu_smart.sqlite-shm');

  if (!fs.existsSync(backupSqlite) || !fs.existsSync(backupWal) || !fs.existsSync(backupShm)) {
    throw new Error(
      'Original database backup verification failed: backups/original_db/bqqu_smart.sqlite{,-wal,-shm} must exist before consolidation.'
    );
  }

  const baselineShaFile = path.join(repoRoot, 'backups', 'baseline_sha256.txt');
  const backupSqliteSha = sha256File(backupSqlite);
  if (fs.existsSync(baselineShaFile)) {
    const baselineLines = fs.readFileSync(baselineShaFile, 'utf8').split(/\r?\n/);
    const expectedLine = baselineLines.find((l) => l.endsWith('./data/bqqu_smart.sqlite'));
    if (expectedLine) {
      const expectedSha = expectedLine.trim().split(/\s+/)[0];
      if (expectedSha && expectedSha !== backupSqliteSha) {
        throw new Error(
          `Backup checksum mismatch for bqqu_smart.sqlite: expected ${expectedSha}, got ${backupSqliteSha}`
        );
      }
    }
  }

  const dbPath = DEFAULT_DB_PATH;
  const walSizeBefore = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0;
  const db = openSqliteDatabase({ dbPath });

  let walCheckpointed = [0, 0, 0] as [number, number, number];
  let staleSessionsCleared = 0;
  let tableCounts: Record<string, number> = {};
  let reconciledStateBytes = 0;
  let reconciledCounts: ConsolidationResult['reconciledCounts'];

  try {
    // 1. Flush WAL into main SQLite file and verify pre-migration integrity
    const walRow = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get() as {
      busy?: number;
      log?: number;
      checkpointed?: number;
    };
    walCheckpointed = [walRow?.busy || 0, walRow?.log || 0, walRow?.checkpointed || 0];

    const preIntegrity = db.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string };
    if (preIntegrity?.integrity_check !== 'ok') {
      throw new Error(`Pre-consolidation SQLite integrity_check failed: ${JSON.stringify(preIntegrity)}`);
    }

    const preFk = db.prepare('PRAGMA foreign_key_check;').all();
    if (preFk.length > 0) {
      throw new Error(`Pre-consolidation foreign_key_check failed with ${preFk.length} violation(s).`);
    }

    // Verify migrations v1..v6
    runDatabaseMigrations(db);

    // 2. Create offline consolidation metadata & local state storage tables
    // (Preserves schema_migrations at v6 for compatibility with Phase 2–7 schema invariants)
    runInTransaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS local_app_state (
          state_key TEXT PRIMARY KEY,
          schema_version INTEGER NOT NULL,
          save_revision INTEGER NOT NULL,
          saved_at INTEGER NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          state_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS local_attachments_meta (
          id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          file_name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          confidential INTEGER NOT NULL DEFAULT 0 CHECK (confidential IN (0, 1)),
          local_file_path TEXT,
          saved_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS local_migration_ledger (
          id TEXT PRIMARY KEY,
          migrated_at INTEGER NOT NULL,
          source_db_sha256 TEXT NOT NULL,
          consolidated_db_sha256 TEXT,
          wal_bytes_before INTEGER NOT NULL,
          stale_sessions_cleared INTEGER NOT NULL,
          integrity_check TEXT NOT NULL,
          foreign_key_violations INTEGER NOT NULL,
          row_counts_json TEXT NOT NULL,
          notes TEXT NOT NULL
        );
      `);

      // Clear transient HTTP session tokens from server runtime so offline container boots locked cleanly
      const sesCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get() as { cnt: number };
      staleSessionsCleared = sesCountRow?.cnt || 0;
      if (staleSessionsCleared > 0) {
        db.prepare('DELETE FROM sessions').run();
      }
    });

    // 3. Extract and reconcile all live SQLite records against Seed Baseline
    const baseSeed = createInitialSeedState();

    const orgRow = db.prepare('SELECT * FROM organizations LIMIT 1').get() as
      | {
          id: string;
          name: string;
          regional_headquarters: string;
          active_reporting_period: string;
          minimum_stock_threshold: number;
          require_dual_approval_for_financials: number;
          enforce_strict_location_scope: number;
          geo_dataset_version: string;
          crop_calendar_region_note: string;
        }
      | undefined;

    const reconciledConfig: OrganizationConfig = orgRow
      ? {
          organizationUnitId: orgRow.id,
          organizationName: orgRow.name,
          regionalHeadquarters: orgRow.regional_headquarters,
          activeReportingPeriod: orgRow.active_reporting_period,
          minimumStockThreshold: orgRow.minimum_stock_threshold,
          requireDualApprovalForFinancials: Boolean(orgRow.require_dual_approval_for_financials),
          enforceStrictLocationScope: Boolean(orgRow.enforce_strict_location_scope),
          geoDatasetVersion: OROMIA_DATASET_VINTAGE.version,
          cropCalendarRegionNote: orgRow.crop_calendar_region_note,
        }
      : { ...baseSeed.config, geoDatasetVersion: OROMIA_DATASET_VINTAGE.version };

    const periodRows = db
      .prepare('SELECT * FROM fiscal_periods ORDER BY start_date ASC, id ASC')
      .all() as Array<{
      id: string;
      period_code: string;
      label: string;
      frequency: ReportingPeriod['frequency'];
      gregorian_year: string;
      ethiopian_fiscal_year: string;
      start_date: string;
      end_date: string;
      submission_deadline: string;
      approval_deadline: string;
      status: ReportingPeriod['status'];
      allow_incomplete_submission: number;
      responsible_unit: string;
    }>;

    const reconciledPeriods: ReportingPeriod[] =
      periodRows.length > 0
        ? periodRows.map((p) => ({
            id: p.id,
            periodCode: p.period_code,
            label: p.label,
            frequency: p.frequency,
            gregorianYear: p.gregorian_year,
            ethiopianFiscalYear: p.ethiopian_fiscal_year,
            startDate: p.start_date,
            endDate: p.end_date,
            submissionDeadline: p.submission_deadline,
            approvalDeadline: p.approval_deadline,
            status: p.status,
            allowIncompleteSubmission: Boolean(p.allow_incomplete_submission),
            responsibleUnit: p.responsible_unit,
          }))
        : baseSeed.reportingPeriods;

    const userRows = db.prepare('SELECT * FROM users ORDER BY created_at ASC, id ASC').all() as Array<{
      id: string;
      name: string;
      email: string;
      role_code: UserAccount['roleCode'];
      organization_unit_id: string;
      department_id: string | null;
      org_unit_id: string | null;
      scope_type: ScopeType | null;
      assigned_activity_ids_json: string | null;
      assigned_location_id: string;
      active: number;
      passcode_hash: string | null;
      passcode_salt: string | null;
      passcode_updated_at: number | null;
      last_active_at: number;
    }>;

    const sqliteUsers: UserAccount[] = userRows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      roleCode: u.role_code,
      organizationUnitId: u.organization_unit_id,
      departmentId: u.department_id,
      orgUnitId: u.org_unit_id,
      scopeType: u.scope_type || 'GEOGRAPHIC',
      assignedActivityIds: parseJsonSafe<string[]>(u.assigned_activity_ids_json) || [],
      assignedLocationId: u.assigned_location_id,
      active: Boolean(u.active),
      lastActiveAt: u.last_active_at,
      ...(u.passcode_hash ? { passcodeHash: u.passcode_hash } : {}),
      ...(u.passcode_salt ? { passcodeSalt: u.passcode_salt } : {}),
      ...(u.passcode_updated_at ? { passcodeUpdatedAt: u.passcode_updated_at } : {}),
    }));
    const reconciledUsers = mergeByIdAuthoritative(baseSeed.users, sqliteUsers);

    const hrRows = db.prepare('SELECT * FROM hr_staff ORDER BY created_at ASC, id ASC').all() as Array<{
      id: string;
      staff_code: string;
      full_name: string;
      role_code: HrStaffRecord['roleCode'];
      job_title: string;
      duty_location_id: string;
      employment_type: HrStaffRecord['employmentType'];
      phone: string | null;
      email: string | null;
      active: number;
      encrypted_notes: string | null;
      organization_unit_id: string;
      created_by_user_id: string;
      created_at: number;
      updated_at: number;
    }>;
    const sqliteHr: HrStaffRecord[] = hrRows.map((h) => ({
      id: h.id,
      staffCode: h.staff_code,
      fullName: h.full_name,
      roleCode: h.role_code,
      jobTitle: h.job_title,
      dutyLocationId: h.duty_location_id,
      employmentType: h.employment_type,
      phone: h.phone || undefined,
      email: h.email || undefined,
      active: Boolean(h.active),
      confidentiality: 'CONFIDENTIAL_HR',
      encryptedNotes: h.encrypted_notes || undefined,
      organizationUnitId: h.organization_unit_id,
      createdByUserId: h.created_by_user_id,
      createdAt: h.created_at,
      updatedAt: h.updated_at,
    }));
    const reconciledHrStaff = mergeByIdAuthoritative(baseSeed.hrStaff, sqliteHr);

    const locRows = db.prepare('SELECT * FROM locations ORDER BY depth ASC, code ASC').all() as Array<{
      id: string;
      code: string;
      official_code: string | null;
      name: string;
      english_name: string | null;
      afaan_oromo_name: string | null;
      level: LocationUnit['level'];
      administrative_type: LocationUnit['administrativeType'] | null;
      parent_id: string | null;
      region_id: string | null;
      zone_id: string | null;
      woreda_id: string | null;
      kebele_id: string | null;
      path_json: string;
      depth: 0 | 1 | 2 | 3;
      latitude: number | null;
      longitude: number | null;
      verification_status: LocationUnit['verificationStatus'];
      coordinate_quality: LocationUnit['coordinateQuality'];
      boundary_quality: LocationUnit['boundaryQuality'];
      active: number;
      organization_unit_id: string;
      created_by_user_id: string;
      created_at: number;
      updated_at: number;
    }>;

    const baseLocMap = new Map(baseSeed.locations.map((l) => [l.id, l]));
    const sqliteLocations: LocationUnit[] = locRows.map((l) => {
      const existing = baseLocMap.get(l.id);
      const isUpgradeableSystemSeed =
        existing &&
        l.created_by_user_id === 'system-seed' &&
        (l.verification_status === 'UNVERIFIED' ||
          ((!l.official_code || l.official_code === existing.officialCode) &&
            (l.verification_status || 'VERIFIED') === (existing.verificationStatus || 'VERIFIED')));
      if (isUpgradeableSystemSeed && existing) {
        return existing;
      }
      return {
        ...(existing || {}),
        id: l.id,
        code: l.code,
        officialCode: l.official_code || existing?.officialCode,
        name: l.name,
        englishName: l.english_name || existing?.englishName,
        afaanOromoName: l.afaan_oromo_name || existing?.afaanOromoName,
        level: l.level,
        administrativeType: l.administrative_type || existing?.administrativeType,
        parentId: l.parent_id || undefined,
        regionId: l.region_id || undefined,
        zoneId: l.zone_id || undefined,
        woredaId: l.woreda_id || undefined,
        kebeleId: l.kebele_id || undefined,
        path: parseJsonSafe<string[]>(l.path_json) || existing?.path || [],
        depth: l.depth,
        latitude: l.latitude ?? existing?.latitude,
        longitude: l.longitude ?? existing?.longitude,
        verificationStatus: l.verification_status || existing?.verificationStatus || 'VERIFIED',
        coordinateQuality: l.coordinate_quality || existing?.coordinateQuality || 'CENTROID_ESTIMATED',
        boundaryQuality: l.boundary_quality || existing?.boundaryQuality || 'NONE',
        active: Boolean(l.active),
        organizationUnitId: l.organization_unit_id,
        createdByUserId: l.created_by_user_id,
        createdAt: l.created_at,
        updatedAt: l.updated_at,
      };
    });
    const reconciledLocations = mergeByIdAuthoritative(baseSeed.locations, sqliteLocations);

    const recordRows = db
      .prepare('SELECT payload_json FROM implementation_records ORDER BY created_at DESC')
      .all() as Array<{ payload_json: string }>;
    const sqliteRecords = recordRows
      .map((r) => parseJsonSafe<OperationalRecord>(r.payload_json))
      .filter((r): r is OperationalRecord => Boolean(r?.id));
    const reconciledRecords = mergeByIdAuthoritative(baseSeed.records, sqliteRecords);

    const planRows = db.prepare('SELECT tier, payload_json FROM plans ORDER BY created_at ASC').all() as Array<{
      tier: 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
      payload_json: string;
    }>;
    const sqliteStrategic: StrategicPlan[] = [];
    const sqliteAnnual: AnnualPlan[] = [];
    const sqliteQuarterly: QuarterlyPlan[] = [];
    const sqliteMonthly: MonthlyPlan[] = [];
    const sqliteWeekly: WeeklyPlan[] = [];
    for (const p of planRows) {
      const parsed = parseJsonSafe<Record<string, unknown>>(p.payload_json);
      if (!parsed || typeof parsed.id !== 'string') continue;
      if (p.tier === 'STRATEGIC') sqliteStrategic.push(parsed as unknown as StrategicPlan);
      else if (p.tier === 'ANNUAL') sqliteAnnual.push(parsed as unknown as AnnualPlan);
      else if (p.tier === 'QUARTERLY') sqliteQuarterly.push(parsed as unknown as QuarterlyPlan);
      else if (p.tier === 'MONTHLY') sqliteMonthly.push(parsed as unknown as MonthlyPlan);
      else if (p.tier === 'WEEKLY') sqliteWeekly.push(parsed as unknown as WeeklyPlan);
    }

    const reportRows = db
      .prepare('SELECT report_kind, body_json FROM reports ORDER BY created_at DESC')
      .all() as Array<{ report_kind: 'STANDARDIZED' | 'INSTITUTIONAL' | 'O4'; body_json: string }>;
    const sqliteInstReports: Report[] = [];
    const sqliteO4Reports: O4Report[] = [];
    const sqliteStdReports: StandardizedReportInstance[] = [];
    for (const r of reportRows) {
      const parsed = parseJsonSafe<Record<string, unknown>>(r.body_json);
      if (!parsed || typeof parsed.id !== 'string') continue;
      if (r.report_kind === 'INSTITUTIONAL') sqliteInstReports.push(parsed as unknown as Report);
      else if (r.report_kind === 'O4') sqliteO4Reports.push(parsed as unknown as O4Report);
      else if (r.report_kind === 'STANDARDIZED')
        sqliteStdReports.push(parsed as unknown as StandardizedReportInstance);
    }

    const configVersionRows = db
      .prepare('SELECT * FROM configuration_versions ORDER BY version_number DESC')
      .all() as Array<{
      id: string;
      version_number: number;
      version_tag: string;
      status: ConfigurationVersionSnapshot['status'];
      effective_from: string;
      effective_to: string | null;
      sha256_checksum: string;
      calendar_rule_version: string;
      policy_activation: 'DRAFT_NOT_ACTIVATED';
      snapshot_json: string;
      change_reason: string;
      actor_user_id: string;
      created_at: number;
    }>;

    const sqliteConfigVersions: ConfigurationVersionSnapshot[] = configVersionRows
      .map((cv) => {
        const snap = parseJsonSafe<ConfigurationVersionSnapshot['snapshot']>(cv.snapshot_json);
        if (!snap) return null;
        return {
          id: cv.id,
          versionNumber: cv.version_number,
          versionTag: cv.version_tag,
          status: cv.status,
          effectiveFrom: cv.effective_from,
          effectiveTo: cv.effective_to,
          sha256Checksum: cv.sha256_checksum,
          calendarRuleVersion: cv.calendar_rule_version,
          policyActivation: cv.policy_activation,
          snapshot: snap,
          changeReason: cv.change_reason,
          actorUserId: cv.actor_user_id,
          createdAt: cv.created_at,
        };
      })
      .filter((cv): cv is ConfigurationVersionSnapshot => Boolean(cv));

    const auditRows = db
      .prepare('SELECT * FROM audit_events ORDER BY timestamp DESC')
      .all() as Array<{
      id: string;
      timestamp: number;
      user_id: string;
      user_name: string;
      role_code: AuditEntry['roleCode'];
      action: string;
      entity_type: AuditEntry['entityType'];
      entity_id: string;
      confidentiality: AuditEntry['confidentiality'];
      summary: string;
      previous_state: string | null;
      new_state: string | null;
      revision_number: number | null;
      decision: string | null;
      justification: string | null;
      workflow_definition_id: string | null;
      workflow_version: string | null;
    }>;
    const sqliteAuditLog: AuditEntry[] = auditRows.map((a) => ({
      id: a.id,
      timestamp: a.timestamp,
      userId: a.user_id,
      userName: a.user_name,
      roleCode: a.role_code,
      action: a.action,
      entityType: a.entity_type,
      entityId: a.entity_id,
      confidentiality: a.confidentiality,
      summary: a.summary,
      ...(a.previous_state ? { previousState: a.previous_state } : {}),
      ...(a.new_state ? { newState: a.new_state } : {}),
      ...(typeof a.revision_number === 'number' ? { revisionNumber: a.revision_number } : {}),
      ...(a.decision ? { decision: a.decision } : {}),
      ...(a.justification ? { justification: a.justification } : {}),
      ...(a.workflow_definition_id ? { workflowDefinitionId: a.workflow_definition_id } : {}),
      ...(a.workflow_version ? { workflowVersion: a.workflow_version } : {}),
    }));
    const reconciledAuditLog = mergeByIdAuthoritative(sqliteAuditLog, baseSeed.auditLog).sort(
      (a, b) => b.timestamp - a.timestamp
    );

    const delegationRows = db
      .prepare('SELECT * FROM workflow_delegations ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    const sqliteDelegations: WorkflowDelegationRecord[] = delegationRows.map((d) => ({
      id: String(d.id),
      delegatorUserId: String(d.delegator_user_id),
      delegateUserId: String(d.delegate_user_id),
      delegateRoleCode: String(d.delegate_role) as WorkflowDelegationRecord['delegateRoleCode'],
      scopeType: String(d.scope_type) as WorkflowDelegationRecord['scopeType'],
      scopeLocationId: String(d.scope_location_id),
      scopeDepartmentId: d.scope_department_id ? String(d.scope_department_id) : null,
      reason: String(d.reason),
      effectiveFrom: Number(d.effective_from),
      effectiveTo: Number(d.effective_to),
      authorizedByAdminId: String(d.authorized_by_admin_id),
      status: String(d.status) as WorkflowDelegationRecord['status'],
      createdAt: Number(d.created_at),
      revokedAt: typeof d.revoked_at === 'number' ? d.revoked_at : null,
      revokeReason: d.revoke_reason ? String(d.revoke_reason) : null,
    }));

    const escalationRows = db
      .prepare('SELECT * FROM workflow_escalations ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    const sqliteEscalations: WorkflowEscalationRecord[] = escalationRows.map((e) => ({
      id: String(e.id),
      entityType: String(e.entity_type) as WorkflowEscalationRecord['entityType'],
      entityId: String(e.entity_id),
      entityRevision: Number(e.entity_revision || 1),
      workflowDefinitionId: String(e.workflow_definition_id),
      escalatedByUserId: String(e.escalated_by_user_id),
      escalatedToRole: String(e.escalated_to_role) as WorkflowEscalationRecord['escalatedToRole'],
      reason: String(e.reason),
      overdueDays: Number(e.overdue_days || 0),
      status: String(e.status) as WorkflowEscalationRecord['status'],
      createdAt: Number(e.created_at),
      resolvedAt: typeof e.resolved_at === 'number' ? e.resolved_at : null,
    }));

    const grantRows = db
      .prepare('SELECT * FROM user_role_grants ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    const sqliteUserRoleGrants: UserRoleGrantRecord[] = grantRows.map((g) => ({
      id: String(g.id),
      userId: String(g.user_id),
      roleCode: String(g.role_code) as UserRoleGrantRecord['roleCode'],
      scopeType: String(g.scope_type) as ScopeType,
      scopeDepartmentId: g.scope_department_id ? String(g.scope_department_id) : null,
      scopeOrgUnitId: g.scope_org_unit_id ? String(g.scope_org_unit_id) : null,
      scopeLocationId: String(g.scope_location_id),
      assignedEntityIds: parseJsonSafe<string[]>(String(g.assigned_entity_ids_json || '[]')) || [],
      effectiveFrom: Number(g.effective_from),
      effectiveTo: typeof g.effective_to === 'number' ? g.effective_to : null,
      grantedByUserId: String(g.granted_by_user_id),
      grantReason: String(g.grant_reason || ''),
      revokedAt: typeof g.revoked_at === 'number' ? g.revoked_at : null,
      revokedByUserId: g.revoked_by_user_id ? String(g.revoked_by_user_id) : null,
      revokeReason: g.revoke_reason ? String(g.revoke_reason) : null,
      active: Number(g.active) === 1,
      createdAt: Number(g.created_at),
    }));

    const reconRows = db
      .prepare('SELECT * FROM institutional_role_reconciliation ORDER BY source_layer DESC, code ASC')
      .all() as Array<Record<string, unknown>>;
    const sqliteRoleReconciliation: RoleReconciliationEntry[] = reconRows.map((r) => ({
      code: String(r.code),
      sourceLayer: String(r.source_layer) as RoleReconciliationEntry['sourceLayer'],
      label: String(r.label),
      mappedRuntimeRole: (r.mapped_runtime_role as RoleReconciliationEntry['mappedRuntimeRole']) ?? null,
      approvalStatus: String(r.approval_status) as RoleReconciliationEntry['approvalStatus'],
      decisionRef: String(r.decision_ref),
      permissionsSummary: String(r.permissions_summary),
    }));

    const decisionRows = db
      .prepare('SELECT * FROM institutional_decisions ORDER BY decision_id ASC')
      .all() as Array<Record<string, unknown>>;
    const sqliteInstitutionalDecisions: InstitutionalDecisionEntry[] = decisionRows.map((d) => ({
      decision_id: String(d.decision_id),
      topic: String(d.topic),
      status: String(d.status),
      evidence_required: String(d.evidence_required),
      affected_feature: String(d.affected_feature),
      implementation_constraint: String(d.implementation_constraint),
      approval_attachment: String(d.approval_attachment),
    }));

    const nowTs = Date.now();
    const reconciledStateRaw: CentralAppState = {
      ...baseSeed,
      schemaVersion: 6,
      saveRevision: 1,
      lastAckRevision: 1,
      lastSavedAt: nowTs,
      config: reconciledConfig,
      reportingPeriods: reconciledPeriods,
      users: reconciledUsers,
      hrStaff: reconciledHrStaff,
      locations: reconciledLocations,
      records: reconciledRecords,
      strategicPlans: mergeByIdAuthoritative(baseSeed.strategicPlans, sqliteStrategic),
      annualPlans: mergeByIdAuthoritative(baseSeed.annualPlans, sqliteAnnual),
      quarterlyPlans: mergeByIdAuthoritative(baseSeed.quarterlyPlans, sqliteQuarterly),
      monthlyPlans: mergeByIdAuthoritative(baseSeed.monthlyPlans, sqliteMonthly),
      weeklyPlans: mergeByIdAuthoritative(baseSeed.weeklyPlans, sqliteWeekly),
      reports: mergeByIdAuthoritative(baseSeed.reports, sqliteInstReports),
      o4Reports: mergeByIdAuthoritative(baseSeed.o4Reports, sqliteO4Reports),
      standardizedReports: mergeByIdAuthoritative(baseSeed.standardizedReports, sqliteStdReports),
      auditLog: reconciledAuditLog,
      configurationVersions: sqliteConfigVersions,
      delegations: sqliteDelegations,
      escalations: sqliteEscalations,
      userRoleGrants: sqliteUserRoleGrants,
      roleReconciliation: sqliteRoleReconciliation,
      institutionalDecisions: sqliteInstitutionalDecisions,
    };

    const redactedState = redactPlaintextConfidentialFields(reconciledStateRaw);
    const stateJson = JSON.stringify(redactedState);
    const stateSha256 = sha256Text(stateJson);
    reconciledStateBytes = Buffer.byteLength(stateJson, 'utf8');

    reconciledCounts = {
      locations: redactedState.locations.length,
      geoFeatures: redactedState.geoJsonBoundaries.features.length,
      fiscalPeriods: redactedState.reportingPeriods.length,
      records: redactedState.records.length,
      users: redactedState.users.length,
      hrStaff: redactedState.hrStaff.length,
      plans:
        redactedState.strategicPlans.length +
        redactedState.annualPlans.length +
        redactedState.quarterlyPlans.length +
        redactedState.monthlyPlans.length +
        redactedState.weeklyPlans.length,
      reports:
        redactedState.reports.length +
        redactedState.o4Reports.length +
        redactedState.standardizedReports.length,
      auditLog: redactedState.auditLog.length,
      configurationVersions: sqliteConfigVersions.length,
    };

    // 4. Sync expanded locations, dataset version, and primary/LKG snapshots into SQLite
    runInTransaction(db, () => {
      db.prepare('UPDATE organizations SET geo_dataset_version = ? WHERE id = ?').run(
        OROMIA_DATASET_VINTAGE.version,
        reconciledConfig.organizationUnitId
      );

      const upsertLoc = db.prepare(`
        INSERT INTO locations (
          id, code, official_code, name, english_name, afaan_oromo_name,
          level, administrative_type, parent_id, region_id, zone_id, woreda_id, kebele_id,
          path_json, depth, latitude, longitude,
          verification_status, coordinate_quality, boundary_quality, active,
          organization_unit_id, created_by_user_id, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          code = excluded.code,
          official_code = CASE
            WHEN locations.created_by_user_id = 'system-seed' AND locations.verification_status = 'UNVERIFIED'
              THEN excluded.official_code
            ELSE COALESCE(locations.official_code, excluded.official_code)
          END,
          name = excluded.name,
          english_name = excluded.english_name,
          afaan_oromo_name = excluded.afaan_oromo_name,
          level = excluded.level,
          administrative_type = excluded.administrative_type,
          parent_id = excluded.parent_id,
          region_id = excluded.region_id,
          zone_id = excluded.zone_id,
          woreda_id = excluded.woreda_id,
          kebele_id = excluded.kebele_id,
          path_json = excluded.path_json,
          depth = excluded.depth,
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          verification_status = CASE
            WHEN locations.created_by_user_id = 'system-seed' AND locations.verification_status = 'UNVERIFIED'
              THEN excluded.verification_status
            ELSE locations.verification_status
          END,
          active = excluded.active,
          updated_at = excluded.updated_at
      `);

      const sortedLocs = [...reconciledLocations].sort(
        (a, b) => (a.depth ?? 0) - (b.depth ?? 0) || a.id.localeCompare(b.id)
      );
      for (const loc of sortedLocs) {
        upsertLoc.run(
          loc.id,
          loc.code,
          loc.officialCode ?? null,
          loc.name,
          loc.englishName ?? loc.name,
          loc.afaanOromoName ?? loc.name,
          loc.level,
          loc.administrativeType ?? null,
          loc.parentId ?? null,
          loc.regionId ?? null,
          loc.zoneId ?? null,
          loc.woredaId ?? null,
          loc.kebeleId ?? null,
          JSON.stringify(loc.path ?? []),
          loc.depth ?? (loc.level === 'REGION' ? 0 : loc.level === 'ZONE' ? 1 : loc.level === 'WOREDA' ? 2 : 3),
          loc.latitude ?? null,
          loc.longitude ?? null,
          loc.verificationStatus ?? 'VERIFIED',
          loc.coordinateQuality ?? 'CENTROID_ESTIMATED',
          loc.boundaryQuality ?? 'NONE',
          loc.active ? 1 : 0,
          loc.organizationUnitId,
          loc.createdByUserId,
          loc.createdAt,
          loc.updatedAt
        );
      }

      const upsertState = db.prepare(`
        INSERT INTO local_app_state (state_key, schema_version, save_revision, saved_at, checksum_sha256, state_json)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(state_key) DO UPDATE SET
          schema_version = excluded.schema_version,
          save_revision = excluded.save_revision,
          saved_at = excluded.saved_at,
          checksum_sha256 = excluded.checksum_sha256,
          state_json = excluded.state_json
      `);
      upsertState.run('primary', 6, 1, nowTs, stateSha256, stateJson);
      upsertState.run('lkg', 6, 1, nowTs, stateSha256, stateJson);
    });

    // 5. Gather exact table counts across all SQLite tables
    const allTables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all() as Array<{ name: string }>;
    tableCounts = {};
    for (const row of allTables) {
      const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM "${row.name}"`).get() as { cnt: number };
      tableCounts[row.name] = cntRow?.cnt || 0;
    }

    // Check integrity & FK again before writing ledger
    const postIntegrity = db.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string };
    const postFk = db.prepare('PRAGMA foreign_key_check;').all();
    if (postIntegrity?.integrity_check !== 'ok' || postFk.length > 0) {
      throw new Error(
        `Post-consolidation verification failed: integrity=${postIntegrity?.integrity_check}, fk_violations=${postFk.length}`
      );
    }

    // Export reconciled delta seed for browser/IndexedDB first-boot alignment
    const deltaSeedPath = path.join(repoRoot, 'src', 'data', 'consolidatedSqliteSeed.ts');
    const deltaSeedContent = `// Auto-generated by scripts/consolidate_offline_sqlite.ts from data/bqqu_smart.sqlite
// Preserves real SQLite production rows, 15 fiscal periods, configuration versions, role grants, reconciliation, decisions, and audit events.
import type { AuditEntry, OrganizationConfig, ReportingPeriod } from '../types/bqqu';
import type { ConfigurationVersionSnapshot, ScopeType, UserRoleGrantRecord } from '../lib/institutionalConfig';
import type { InstitutionalDecisionEntry, RoleReconciliationEntry } from './approvedBaseline/referenceRegisters';

export const SQLITE_RECONCILED_ORGANIZATION_CONFIG: OrganizationConfig = ${JSON.stringify(
      reconciledConfig,
      null,
      2
    )};

export const SQLITE_RECONCILED_FISCAL_PERIODS: ReportingPeriod[] = ${JSON.stringify(
      reconciledPeriods,
      null,
      2
    )};

export const SQLITE_RECONCILED_USERS_META: Record<
  string,
  {
    departmentId: string | null;
    orgUnitId: string | null;
    scopeType: ScopeType;
    assignedActivityIds: string[];
    lastActiveAt: number;
  }
> = ${JSON.stringify(
      Object.fromEntries(
        sqliteUsers.map((u) => [
          u.id,
          {
            departmentId: u.departmentId ?? null,
            orgUnitId: u.orgUnitId ?? null,
            scopeType: (u.scopeType || 'GEOGRAPHIC') as ScopeType,
            assignedActivityIds: u.assignedActivityIds || [],
            lastActiveAt: u.lastActiveAt,
          },
        ])
      ),
      null,
      2
    )};

export const SQLITE_RECONCILED_CONFIGURATION_VERSIONS: ConfigurationVersionSnapshot[] = ${JSON.stringify(
      sqliteConfigVersions,
      null,
      2
    )};

export const SQLITE_RECONCILED_AUDIT_EVENTS: AuditEntry[] = ${JSON.stringify(
      sqliteAuditLog,
      null,
      2
    )};

export const SQLITE_RECONCILED_USER_ROLE_GRANTS: UserRoleGrantRecord[] = ${JSON.stringify(
      sqliteUserRoleGrants,
      null,
      2
    )};

export const SQLITE_RECONCILED_ROLE_RECONCILIATION: RoleReconciliationEntry[] = ${JSON.stringify(
      sqliteRoleReconciliation,
      null,
      2
    )};

export const SQLITE_RECONCILED_INSTITUTIONAL_DECISIONS: InstitutionalDecisionEntry[] = ${JSON.stringify(
      sqliteInstitutionalDecisions,
      null,
      2
    )};

export const SQLITE_CONSOLIDATION_STATS = ${JSON.stringify(
      {
        sourceDbSha256: backupSqliteSha,
        walBytesBefore: walSizeBefore,
        staleSessionsCleared,
        tableCounts,
        reconciledCounts,
      },
      null,
      2
    )};
`;
    fs.writeFileSync(deltaSeedPath, deltaSeedContent, 'utf8');

    // Final WAL truncate checkpoint before building standalone bundled APK database asset
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').run();

    // Write ledger entry into data/bqqu_smart.sqlite
    db.prepare(
      `INSERT INTO local_migration_ledger (
        id, migrated_at, source_db_sha256, consolidated_db_sha256,
        wal_bytes_before, stale_sessions_cleared, integrity_check,
        foreign_key_violations, row_counts_json, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `mig-offline-${nowTs}`,
      nowTs,
      backupSqliteSha,
      null,
      walSizeBefore,
      staleSessionsCleared,
      'ok',
      0,
      JSON.stringify(tableCounts),
      'Checkpointed WAL, cleared stale HTTP server session, reconciled full CentralAppState into local_app_state, generated zero-WAL Android bundled SQLite database.'
    );

    db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').run();
  } finally {
    db.close();
  }

  const consolidatedDbSha256 = sha256File(dbPath);

  // 6. Export clean zero-WAL bundled copy for Android Expo container (android-expo/assets/db/bqqu_smart.sqlite)
  const assetDbDir = path.join(repoRoot, 'android-expo', 'assets', 'db');
  const assetDbPath = path.join(assetDbDir, 'bqqu_smart.sqlite');
  fs.mkdirSync(assetDbDir, { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${assetDbPath}${suffix}`;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  fs.copyFileSync(dbPath, assetDbPath);

  const assetDb = new DatabaseSync(assetDbPath);
  try {
    assetDb.exec('PRAGMA foreign_keys = ON;');
    assetDb.exec('PRAGMA journal_mode = DELETE;');
    assetDb.exec('VACUUM;');
    const assetIntegrity = assetDb.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string };
    const assetFk = assetDb.prepare('PRAGMA foreign_key_check;').all();
    if (assetIntegrity?.integrity_check !== 'ok' || assetFk.length > 0) {
      throw new Error(
        `Bundled Android SQLite verification failed: integrity=${assetIntegrity?.integrity_check}, fk=${assetFk.length}`
      );
    }
    const assetCount = (
      assetDb.prepare('SELECT COUNT(*) AS cnt FROM activities').get() as { cnt: number }
    ).cnt;
    if (assetCount !== tableCounts.activities) {
      throw new Error(`Bundled DB activity count mismatch: expected ${tableCounts.activities}, got ${assetCount}`);
    }
  } finally {
    assetDb.close();
  }

  for (const suffix of ['-wal', '-shm']) {
    const p = `${assetDbPath}${suffix}`;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  const bundledAssetDbSha256 = sha256File(assetDbPath);

  return {
    sourceDbSha256: backupSqliteSha,
    consolidatedDbSha256,
    bundledAssetDbSha256,
    walCheckpointPagesBefore: walCheckpointed[1],
    walCheckpointPagesCheckpointed: walCheckpointed[2],
    staleSessionsCleared,
    tableCounts,
    reconciledStateBytes,
    reconciledCounts,
  };
}

const isCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].endsWith('consolidate_offline_sqlite.ts');

if (isCli) {
  const result = runOfflineSqliteConsolidation();
  console.log(JSON.stringify(result, null, 2));
}
