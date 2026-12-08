import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  APPROVED_DEPARTMENTS_18,
  CONFIRMED_DUPLICATE_GROUPS_264,
  DEPARTMENT_MODULE_RELATIONS,
  DRAFT_WORKFLOW_POLICY_MANIFEST,
  DRAFT_WORKFLOW_POLICY_V04,
  INSTITUTIONAL_DECISION_REGISTER,
  INSTITUTIONAL_REFERENCE_REGISTERS,
  INSTITUTIONAL_ROLE_RECONCILIATION,
  type CanonicalActivityBaseline,
} from '../../src/data/approvedBaseline/referenceRegisters.ts';
import { generateEfyFixtureSchedule } from '../../src/lib/ethiopianCalendar.ts';
import { CALENDAR_RULE_VERSION, type ConfigurationVersionSnapshot } from '../../src/lib/institutionalConfig.ts';
import type { OrganizationConfig, RoleCode } from '../../src/types/bqqu';
import { openSqliteDatabase, runInTransaction } from './database.ts';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from './migrations.ts';

const ORG_ID = 'org-oromia-bqqu';

export interface Phase3SeedSummary {
  applied: boolean;
  orgUnits: number;
  institutionalDepartments: number;
  canonicalActivities: number;
  duplicateGroups: number;
  roleReconciliation: number;
  decisions: number;
  referenceRegisters: number;
  userRoleGrants: number;
  configurationVersions: number;
  fiscalPeriodsAdded: number;
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function loadCanonicalActivitiesBaseline(): CanonicalActivityBaseline[] {
  const filePath = path.resolve(process.cwd(), 'src', 'data', 'approvedBaseline', 'activities.json');
  if (!fs.existsSync(filePath)) {
    return [];
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as CanonicalActivityBaseline[];
}

function readOrgConfigFromDb(db: DatabaseSync): OrganizationConfig {
  const row = db.prepare('SELECT * FROM organizations LIMIT 1').get() as Record<string, unknown> | undefined;
  if (!row) {
    return {
      organizationUnitId: ORG_ID,
      organizationName: 'Oromia Bureau of Agriculture — BQQU Smart Operations',
      regionalHeadquarters: 'Finfinne / Adama Coordination Desk',
      activeReportingPeriod: '2026-Q4',
      minimumStockThreshold: 200,
      requireDualApprovalForFinancials: true,
      enforceStrictLocationScope: true,
      geoDatasetVersion: '2026.11-oromia-eh-bedeno',
      cropCalendarRegionNote: 'Meher (Jun–Nov) and Belg (Feb–May) agricultural calendar windows.',
    };
  }
  return {
    organizationUnitId: String(row.id),
    organizationName: String(row.name),
    regionalHeadquarters: String(row.regional_headquarters),
    activeReportingPeriod: String(row.active_reporting_period),
    minimumStockThreshold: Number(row.minimum_stock_threshold),
    requireDualApprovalForFinancials: Number(row.require_dual_approval_for_financials) === 1,
    enforceStrictLocationScope: Number(row.enforce_strict_location_scope) === 1,
    geoDatasetVersion: String(row.geo_dataset_version),
    cropCalendarRegionNote: String(row.crop_calendar_region_note),
  };
}

export function buildBaselineConfigSnapshot(
  orgConfig: OrganizationConfig,
  versionNumber: number,
  effectiveFrom: string,
  changeReason: string,
  actorUserId: string
): ConfigurationVersionSnapshot {
  const snapshotBody: ConfigurationVersionSnapshot['snapshot'] = {
    organizationConfig: orgConfig,
    calendar: {
      timezone: 'Africa/Addis_Ababa',
      calendarVersion: 'ethiopian-civil-jdn-v1',
      fiscalRuleVersion: CALENDAR_RULE_VERSION,
      boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
      holidaysPopulated: false,
      holidaysStatus: 'BLOCKED_PENDING_DEC_006',
    },
    routing: {
      directorateMappingStatus: 'PENDING_DEC_007',
      officialDepartmentsCount: 18,
    },
    workflow: {
      policyVersion: '0.4',
      status: 'DRAFT_NOT_ACTIVATED',
      productionActivationAllowed: false,
    },
  };
  const sha256Checksum = crypto
    .createHash('sha256')
    .update(JSON.stringify(snapshotBody))
    .digest('hex');

  return {
    id: `cfg-v${versionNumber}-${crypto.randomBytes(3).toString('hex')}`,
    versionNumber,
    versionTag: `v${versionNumber}.0-institutional`,
    status: 'ACTIVE',
    effectiveFrom,
    effectiveTo: null,
    sha256Checksum,
    calendarRuleVersion: CALENDAR_RULE_VERSION,
    policyActivation: 'DRAFT_NOT_ACTIVATED',
    snapshot: snapshotBody,
    changeReason,
    actorUserId,
    createdAt: Date.now(),
  };
}

export function ensurePhase3BaselineSeeded(db: DatabaseSync): Phase3SeedSummary {
  if (!tableExists(db, 'institutional_departments') || !tableExists(db, 'org_units')) {
    return {
      applied: false,
      orgUnits: 0,
      institutionalDepartments: 0,
      canonicalActivities: 0,
      duplicateGroups: 0,
      roleReconciliation: 0,
      decisions: 0,
      referenceRegisters: 0,
      userRoleGrants: 0,
      configurationVersions: 0,
      fiscalPeriodsAdded: 0,
    };
  }

  const orgExists = (db.prepare('SELECT COUNT(*) AS cnt FROM organizations').get() as { cnt: number }).cnt > 0;
  if (!orgExists) {
    return {
      applied: false,
      orgUnits: 0,
      institutionalDepartments: 0,
      canonicalActivities: 0,
      duplicateGroups: 0,
      roleReconciliation: 0,
      decisions: 0,
      referenceRegisters: 0,
      userRoleGrants: 0,
      configurationVersions: 0,
      fiscalPeriodsAdded: 0,
    };
  }

  const existingDepts = (
    db.prepare('SELECT COUNT(*) AS cnt FROM institutional_departments').get() as { cnt: number }
  ).cnt;

  if (existingDepts > 0) {
    return {
      applied: false,
      orgUnits: (db.prepare('SELECT COUNT(*) AS cnt FROM org_units').get() as { cnt: number }).cnt,
      institutionalDepartments: existingDepts,
      canonicalActivities: (
        db.prepare('SELECT COUNT(*) AS cnt FROM canonical_activities').get() as { cnt: number }
      ).cnt,
      duplicateGroups: (
        db.prepare('SELECT COUNT(*) AS cnt FROM activity_duplicate_groups').get() as { cnt: number }
      ).cnt,
      roleReconciliation: (
        db.prepare('SELECT COUNT(*) AS cnt FROM institutional_role_reconciliation').get() as { cnt: number }
      ).cnt,
      decisions: (
        db.prepare('SELECT COUNT(*) AS cnt FROM institutional_decisions').get() as { cnt: number }
      ).cnt,
      referenceRegisters: (
        db.prepare('SELECT COUNT(*) AS cnt FROM reference_registers').get() as { cnt: number }
      ).cnt,
      userRoleGrants: (
        db.prepare('SELECT COUNT(*) AS cnt FROM user_role_grants').get() as { cnt: number }
      ).cnt,
      configurationVersions: (
        db.prepare('SELECT COUNT(*) AS cnt FROM configuration_versions').get() as { cnt: number }
      ).cnt,
      fiscalPeriodsAdded: 0,
    };
  }

  const now = Date.now();
  const canonicalRows = loadCanonicalActivitiesBaseline();
  let fiscalPeriodsAdded = 0;
  let grantsCount = 0;

  runInTransaction(db, () => {
    // 1. Seed Institutional Root & 18 Approved Department Org Units (Zero invented directorate nodes per DEC-007)
    const insertOrgUnit = db.prepare(
      `INSERT OR IGNORE INTO org_units (
        id, code, name, unit_type, parent_id, department_code, authority_status,
        decision_ref, responsible_role_label, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );

    insertOrgUnit.run(
      ORG_ID,
      'BQQU-INST',
      'Oromia Bureau of Agriculture (BQQU)',
      'INSTITUTION',
      null,
      null,
      'APPROVED_SOURCE_BASELINE',
      'BASELINE-V1.0',
      'Bureau Head / ADMIN',
      now,
      now
    );

    const insertInstDept = db.prepare(
      `INSERT OR IGNORE INTO institutional_departments (
        code, name, source_worksheet_name, source_register_rows, canonical_activities_count,
        duplicate_groups_confirmed, redundant_records_consolidated, units_requiring_confirmation,
        head_validation_status, head_validation_note, mapped_legacy_department_id, primary_module,
        modules_json, org_unit_id, active, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    );

    const legacyDeptCheck = db.prepare('SELECT id FROM departments WHERE id = ?');

    for (const d of APPROVED_DEPARTMENTS_18) {
      const orgUnitId = `org-dept-${d.code.toLowerCase()}`;
      insertOrgUnit.run(
        orgUnitId,
        d.code,
        d.name,
        'DEPARTMENT',
        ORG_ID,
        d.code,
        'APPROVED_SOURCE_BASELINE',
        'DEC-007',
        null,
        now,
        now
      );

      const legacyRow = legacyDeptCheck.get(d.mappedLegacyDepartmentId) as { id?: string } | undefined;
      const modules = DEPARTMENT_MODULE_RELATIONS[d.code] || [d.primaryModule];

      insertInstDept.run(
        d.code,
        d.name,
        d.sourceWorksheetName,
        d.sourceRegisterRows,
        d.canonicalActivitiesCount,
        d.duplicateGroupsConfirmed,
        d.redundantRecordsConsolidated,
        d.unitsRequiringConfirmation,
        d.headValidationStatus,
        d.headValidationNote,
        legacyRow?.id ?? null,
        d.primaryModule,
        JSON.stringify(modules),
        orgUnitId,
        now
      );
    }

    // 2. Role reconciliation table (7 active runtime roles + 8 proposed workflow roles, kept distinct)
    const insertRoleRec = db.prepare(
      `INSERT OR IGNORE INTO institutional_role_reconciliation (
        code, source_layer, label, mapped_runtime_role, approval_status, decision_ref, permissions_summary, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of INSTITUTIONAL_ROLE_RECONCILIATION) {
      insertRoleRec.run(
        r.code,
        r.sourceLayer,
        r.label,
        r.mappedRuntimeRole,
        r.approvalStatus,
        r.decisionRef,
        r.permissionsSummary,
        now
      );
    }

    // 3. Backfill Phase 3 scope columns on existing users & seed initial effective-dated role grants
    const users = db
      .prepare(
        'SELECT id, role_code, organization_unit_id, department_id, assigned_location_id, active FROM users'
      )
      .all() as Array<{
      id: string;
      role_code: RoleCode;
      organization_unit_id: string;
      department_id: string | null;
      assigned_location_id: string;
      active: number;
    }>;

    const updateUserScope = db.prepare(
      `UPDATE users SET org_unit_id = COALESCE(org_unit_id, ?), scope_type = ? WHERE id = ?`
    );
    const insertGrant = db.prepare(
      `INSERT OR IGNORE INTO user_role_grants (
        id, user_id, role_code, scope_type, scope_department_id, scope_org_unit_id,
        scope_location_id, assigned_entity_ids_json, effective_from, effective_to,
        granted_by_user_id, grant_reason, revoked_at, revoked_by_user_id, revoke_reason, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, NULL, 'system-seed', 'Initial Phase 3 baseline role grant', NULL, NULL, NULL, ?, ?)`
    );

    for (const u of users) {
      const defaultScope = u.role_code === 'ADMIN' ? 'INSTITUTION' : 'GEOGRAPHIC';
      updateUserScope.run(u.organization_unit_id || ORG_ID, defaultScope, u.id);
      insertGrant.run(
        `grant-seed-${u.id}`,
        u.id,
        u.role_code,
        defaultScope,
        u.department_id ?? null,
        u.organization_unit_id || ORG_ID,
        u.assigned_location_id,
        now - 365 * 24 * 60 * 60 * 1000,
        u.active === 1 ? 1 : 0,
        now
      );
      grantsCount += 1;
    }

    // 4. Seed 3,256 canonical baseline activities preserving nulls & 151 non-numeric markers verbatim
    const insertCanonAct = db.prepare(
      `INSERT OR IGNORE INTO canonical_activities (
        canonical_activity_id, department_code, department_name, parent_activity_id,
        hierarchy_level, record_type, source_wording, measurement_unit, measurement_unit_source_value,
        unit_validation_status, historical_annual_target_ref, historical_annual_target_source_value,
        is_non_numeric_historical_marker, primary_source_workbook, primary_source_row,
        consolidation_status, hierarchy_method, head_validation_status, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ca of canonicalRows) {
      insertCanonAct.run(
        ca.canonicalActivityId,
        ca.departmentCode,
        ca.departmentName,
        ca.parentActivityId ?? null,
        ca.hierarchyLevel,
        ca.recordType,
        ca.sourceWording,
        ca.measurementUnit ?? null,
        ca.measurementUnitSourceValue ?? null,
        ca.unitValidationStatus,
        ca.historicalAnnualTargetRef ?? null,
        ca.historicalAnnualTargetSourceValue === null || ca.historicalAnnualTargetSourceValue === undefined
          ? null
          : String(ca.historicalAnnualTargetSourceValue),
        ca.isNonNumericHistoricalMarker ? 1 : 0,
        ca.primarySourceWorkbook,
        ca.primarySourceRow,
        ca.consolidationStatus,
        ca.hierarchyMethod,
        ca.headValidationStatus,
        ca.sortOrder
      );
    }

    // 5. Seed 264 confirmed duplicate groups
    const insertDup = db.prepare(
      `INSERT OR IGNORE INTO activity_duplicate_groups (
        id, department_code, department_name, normalized_wording, candidate_activity_ids,
        canonical_activity_id, consolidated_duplicate_ids, source_references, unit_consistency,
        historical_target_consistency, decision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const dg of CONFIRMED_DUPLICATE_GROUPS_264) {
      insertDup.run(
        dg.id,
        dg.departmentCode,
        dg.departmentName,
        dg.normalizedWording,
        dg.candidateActivityIds,
        dg.canonicalActivityId,
        dg.consolidatedDuplicateIds,
        dg.sourceReferences,
        dg.unitConsistency,
        dg.historicalTargetConsistency,
        dg.decision
      );
    }

    // 6. Seed 11 institutional open decisions (DEC-001..DEC-011)
    const insertDec = db.prepare(
      `INSERT OR IGNORE INTO institutional_decisions (
        decision_id, topic, status, evidence_required, affected_feature,
        implementation_constraint, approval_attachment, resolved_at, resolved_by_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
    );
    for (const d of INSTITUTIONAL_DECISION_REGISTER) {
      insertDec.run(
        d.decision_id,
        d.topic,
        d.status,
        d.evidence_required,
        d.affected_feature,
        d.implementation_constraint,
        d.approval_attachment
      );
    }

    // 7. Seed Institutional Reference Registers
    const insertRef = db.prepare(
      `INSERT OR IGNORE INTO reference_registers (
        id, register_type, code, label, status, decision_ref, metadata_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const item of INSTITUTIONAL_REFERENCE_REGISTERS) {
      insertRef.run(
        item.id,
        item.registerType,
        item.code,
        item.label,
        item.status,
        item.decisionRef,
        JSON.stringify(item.metadata),
        now
      );
    }

    // 8. Seed initial Configuration Version v1
    const orgCfg = readOrgConfigFromDb(db);
    const v1 = buildBaselineConfigSnapshot(
      orgCfg,
      1,
      '2026-07-08',
      'Phase 3 Institutional Configuration Baseline v1 (18 departments, EFY fixture calendar, draft workflow policy v0.4).',
      'system-seed'
    );
    db.prepare(
      `INSERT OR IGNORE INTO configuration_versions (
        id, version_number, version_tag, status, effective_from, effective_to,
        sha256_checksum, calendar_rule_version, policy_activation, snapshot_json,
        change_reason, actor_user_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      v1.id,
      v1.versionNumber,
      v1.versionTag,
      v1.status,
      v1.effectiveFrom,
      v1.effectiveTo,
      v1.sha256Checksum,
      v1.calendarRuleVersion,
      v1.policyActivation,
      JSON.stringify(v1.snapshot),
      v1.changeReason,
      v1.actorUserId,
      v1.createdAt
    );

    // 9. Seed Draft Workflow Policy v0.4 (strictly DRAFT_NOT_ACTIVATED)
    const blockingIds = INSTITUTIONAL_DECISION_REGISTER.filter(
      (d) => d.status === 'REQUIRES_INSTITUTIONAL_DECISION'
    ).map((d) => d.decision_id);

    db.prepare(
      `INSERT OR IGNORE INTO workflow_policy_configs (
        id, config_version, activation_status, production_activation_allowed,
        manifest_sha256, policy_json, blocking_decisions_json, updated_at
      ) VALUES (?, ?, 'DRAFT_NOT_ACTIVATED', 0, ?, ?, ?, ?)`
    ).run(
      'wf-policy-v0.4',
      DRAFT_WORKFLOW_POLICY_V04.configVersion,
      DRAFT_WORKFLOW_POLICY_MANIFEST.sha256,
      JSON.stringify(DRAFT_WORKFLOW_POLICY_V04),
      JSON.stringify(blockingIds),
      now
    );

    // 10. Seed EFY 2019 & EFY 2020 Ethiopian Fiscal Calendar fixture periods (idempotent)
    const insertPeriod = db.prepare(
      `INSERT OR IGNORE INTO fiscal_periods (
        id, period_code, label, frequency, gregorian_year, ethiopian_fiscal_year,
        start_date, end_date, submission_deadline, approval_deadline, status,
        allow_incomplete_submission, responsible_unit
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    );
    for (const efyYear of [2019, 2020]) {
      const schedule = generateEfyFixtureSchedule(efyYear).filter((p) => p.frequency !== 'MONTHLY');
      for (const p of schedule) {
        const res = insertPeriod.run(
          p.id,
          p.periodCode,
          p.label,
          p.frequency,
          p.startIso.slice(0, 4),
          `EFY ${p.fiscalYearEfy}`,
          p.startIso,
          p.endIso,
          p.submissionDeadlineIso,
          p.approvalDeadlineIso,
          efyYear === 2019 ? 'OPEN' : 'UPCOMING',
          'Regional Planning & M&E Directorate (Fixture Pending DEC-001)'
        );
        if (Number(res.changes) > 0) fiscalPeriodsAdded += 1;
      }
    }
  });

  return {
    applied: true,
    orgUnits: APPROVED_DEPARTMENTS_18.length + 1,
    institutionalDepartments: APPROVED_DEPARTMENTS_18.length,
    canonicalActivities: canonicalRows.length,
    duplicateGroups: CONFIRMED_DUPLICATE_GROUPS_264.length,
    roleReconciliation: INSTITUTIONAL_ROLE_RECONCILIATION.length,
    decisions: INSTITUTIONAL_DECISION_REGISTER.length,
    referenceRegisters: INSTITUTIONAL_REFERENCE_REGISTERS.length,
    userRoleGrants: grantsCount,
    configurationVersions: 1,
    fiscalPeriodsAdded,
  };
}

export interface ConfigurationMigrationResult {
  mode: 'dry-run' | 'apply' | 'rollback';
  schemaVersionBefore: number;
  schemaVersionAfter: number;
  appliedVersions: number[];
  rolledBackVersions: number[];
  seedSummary: Phase3SeedSummary | null;
}

/**
 * Standalone idempotent Configuration Migration Script (supports dry-run, apply, rollback to v2).
 */
export function runPhase3ConfigurationMigration(
  dbPath: string,
  mode: 'dry-run' | 'apply' | 'rollback'
): ConfigurationMigrationResult {
  const db = openSqliteDatabase({ dbPath });
  try {
    const hasMigTable = tableExists(db, 'schema_migrations');
    const beforeVer = hasMigTable
      ? ((db.prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations').get() as { ver: number })
          .ver ?? 0)
      : 0;

    if (mode === 'dry-run') {
      return {
        mode,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: beforeVer < 3 ? 3 : beforeVer,
        appliedVersions: beforeVer < 3 ? [3] : [],
        rolledBackVersions: [],
        seedSummary: null,
      };
    }

    if (mode === 'rollback') {
      const target = Math.min(2, beforeVer);
      const rb = rollbackMigrationsToVersion(db, target);
      return {
        mode,
        schemaVersionBefore: beforeVer,
        schemaVersionAfter: rb.currentVersion,
        appliedVersions: [],
        rolledBackVersions: rb.rolledBackVersions,
        seedSummary: null,
      };
    }

    const report = runDatabaseMigrations(db, 3);
    const seedSummary = ensurePhase3BaselineSeeded(db);
    return {
      mode,
      schemaVersionBefore: beforeVer,
      schemaVersionAfter: report.currentVersion,
      appliedVersions: report.appliedVersions,
      rolledBackVersions: [],
      seedSummary,
    };
  } finally {
    db.close();
  }
}
