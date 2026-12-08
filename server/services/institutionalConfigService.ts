import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AUTHORITATIVE_BASELINE_TOTALS,
  type CanonicalActivityBaseline,
  type DuplicateGroupBaseline,
  type InstitutionalDecisionEntry,
  type ReferenceRegisterItem,
  type RoleReconciliationEntry,
} from '../../src/data/approvedBaseline/referenceRegisters.ts';
import type {
  CanonicalActivityDto,
  InstitutionalDepartmentDto,
  UnresolvedValidationSummaryDto,
} from '../../src/lib/apiContracts.ts';
import {
  CALENDAR_RULE_VERSION,
  canActivateWorkflowPolicy,
  type ConfigurationVersionSnapshot,
  type OrgAuthorityStatus,
  type OrgUnitNode,
  type OrgUnitType,
  validateConfigurationPayload,
  validateOrgUnitCreation,
  validateWorkflowPolicyDraft,
  type WorkflowPolicyValidationResult,
} from '../../src/lib/institutionalConfig.ts';
import { getRoleProfile } from '../../src/lib/permissions.ts';
import type { ModuleCode, OrganizationConfig, RoleCode, UserAccount } from '../../src/types/bqqu';
import { bumpServerRevision, runInTransaction } from '../db/database.ts';
import { buildBaselineConfigSnapshot } from '../db/phase3SeedAndMigration.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { appendAuditEvent } from './evidenceAndGovernanceService.ts';
import { getOrganizationConfig, listDepartments } from './organizationAndGeoService.ts';

function assertConfigAdmin(caller: UserAccount, actionDesc: string): void {
  if (!getRoleProfile(caller.roleCode).canManageConfig) {
    throw new AppError(403, 'FORBIDDEN', `Administrative authority is required to ${actionDesc}.`);
  }
}

export function listOrgUnits(db: DatabaseSync): OrgUnitNode[] {
  const rows = db
    .prepare('SELECT * FROM org_units ORDER BY code ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    code: String(r.code),
    name: String(r.name),
    unitType: r.unit_type as OrgUnitType,
    parentId: (r.parent_id as string | null) ?? null,
    departmentCode: (r.department_code as string | null) ?? null,
    authorityStatus: r.authority_status as OrgAuthorityStatus,
    decisionRef: String(r.decision_ref),
    responsibleRoleLabel: (r.responsible_role_label as string | null) ?? null,
    active: Number(r.active) === 1,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));
}

export function createOrgUnit(
  db: DatabaseSync,
  caller: UserAccount,
  input: {
    id?: string;
    code: string;
    name: string;
    unitType: OrgUnitType;
    parentId: string | null;
    departmentCode?: string | null;
    authorityStatus?: OrgAuthorityStatus;
    decisionRef?: string;
    responsibleRoleLabel?: string | null;
  }
): OrgUnitNode {
  assertConfigAdmin(caller, 'create organizational units');
  if (!input.code?.trim() || !input.name?.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Org unit code and name are required.');
  }

  const decisions = listInstitutionalDecisions(db);
  const decCheck = validateOrgUnitCreation({
    unitType: input.unitType,
    authorityStatus: input.authorityStatus || 'PROVISIONAL_PENDING_DEC_007',
    decisions,
  });
  if (!decCheck.allowed) {
    throw new AppError(403, 'POLICY_ACTIVATION_BLOCKED', decCheck.reason || 'Blocked by DEC-007.');
  }

  if (input.parentId) {
    const parent = db.prepare('SELECT id FROM org_units WHERE id = ?').get(input.parentId) as
      | { id?: string }
      | undefined;
    if (!parent) {
      throw new AppError(400, 'VALIDATION_ERROR', `Parent org unit "${input.parentId}" does not exist.`);
    }
  }

  const now = Date.now();
  const id = input.id?.trim() || `org-${input.code.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`;
  const authorityStatus: OrgAuthorityStatus =
    input.authorityStatus ||
    (input.unitType === 'DIRECTORATE' ? 'PROVISIONAL_PENDING_DEC_007' : 'ADMIN_CONFIGURED');

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO org_units (
        id, code, name, unit_type, parent_id, department_code, authority_status,
        decision_ref, responsible_role_label, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      input.code.trim(),
      input.name.trim(),
      input.unitType,
      input.parentId ?? null,
      input.departmentCode ?? null,
      authorityStatus,
      input.decisionRef || (input.unitType === 'DIRECTORATE' ? 'DEC-007' : 'ADMIN-MANAGED'),
      input.responsibleRoleLabel ?? null,
      now,
      now
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'ORG_UNIT_CREATED',
      entityType: 'CONFIG',
      entityId: id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Created org unit ${input.code.trim()} (${input.unitType}, authority=${authorityStatus}).`,
    });
    bumpServerRevision(db);
  });

  return listOrgUnits(db).find((u) => u.id === id)!;
}

export function listInstitutionalDepartments(db: DatabaseSync): InstitutionalDepartmentDto[] {
  const rows = db
    .prepare('SELECT * FROM institutional_departments ORDER BY code ASC')
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    code: String(r.code),
    name: String(r.name),
    sourceWorksheetName: String(r.source_worksheet_name),
    sourceRegisterRows: Number(r.source_register_rows),
    canonicalActivitiesCount: Number(r.canonical_activities_count),
    duplicateGroupsConfirmed: Number(r.duplicate_groups_confirmed),
    redundantRecordsConsolidated: Number(r.redundant_records_consolidated),
    unitsRequiringConfirmation: Number(r.units_requiring_confirmation),
    headValidationStatus: String(r.head_validation_status),
    headValidationNote: String(r.head_validation_note),
    mappedLegacyDepartmentId: (r.mapped_legacy_department_id as string | null) ?? null,
    primaryModule: String(r.primary_module) as ModuleCode,
    modules: JSON.parse(String(r.modules_json || '[]')) as ModuleCode[],
    orgUnitId: (r.org_unit_id as string | null) ?? null,
    active: Number(r.active) === 1,
  }));
}

export function listRoleReconciliation(db: DatabaseSync): RoleReconciliationEntry[] {
  const rows = db
    .prepare('SELECT * FROM institutional_role_reconciliation ORDER BY source_layer ASC, code ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    code: String(r.code),
    sourceLayer: r.source_layer as RoleReconciliationEntry['sourceLayer'],
    label: String(r.label),
    mappedRuntimeRole: (r.mapped_runtime_role as RoleCode | null) ?? null,
    approvalStatus: r.approval_status as RoleReconciliationEntry['approvalStatus'],
    decisionRef: String(r.decision_ref),
    permissionsSummary: String(r.permissions_summary),
  }));
}

export function listInstitutionalDecisions(db: DatabaseSync): InstitutionalDecisionEntry[] {
  const rows = db
    .prepare('SELECT * FROM institutional_decisions ORDER BY decision_id ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    decision_id: String(r.decision_id),
    topic: String(r.topic),
    status: String(r.status),
    evidence_required: String(r.evidence_required),
    affected_feature: String(r.affected_feature),
    implementation_constraint: String(r.implementation_constraint),
    approval_attachment: String(r.approval_attachment),
  }));
}

export function listCanonicalActivities(
  db: DatabaseSync,
  filter?: {
    departmentCode?: string;
    unitStatus?: string;
    nonNumericOnly?: boolean;
    search?: string;
    page?: number;
    pageSize?: number;
  }
): { items: CanonicalActivityDto[]; total: number; page: number; pageSize: number; totalPages: number } {
  const page = Math.max(1, filter?.page || 1);
  const pageSize = Math.max(1, Math.min(500, filter?.pageSize || 50));
  const offset = (page - 1) * pageSize;

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filter?.departmentCode) {
    clauses.push('department_code = ?');
    params.push(filter.departmentCode);
  }
  if (filter?.unitStatus) {
    clauses.push('unit_validation_status = ?');
    params.push(filter.unitStatus);
  }
  if (filter?.nonNumericOnly) {
    clauses.push('is_non_numeric_historical_marker = 1');
  }
  if (filter?.search && filter.search.trim()) {
    clauses.push('(source_wording LIKE ? OR canonical_activity_id LIKE ?)');
    const q = `%${filter.search.trim()}%`;
    params.push(q, q);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM canonical_activities ${where}`).get(...params) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(`SELECT * FROM canonical_activities ${where} ORDER BY sort_order ASC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

  return {
    items: rows.map((r) => ({
      canonicalActivityId: String(r.canonical_activity_id),
      departmentCode: String(r.department_code),
      departmentName: String(r.department_name),
      parentActivityId: (r.parent_activity_id as string | null) ?? null,
      hierarchyLevel: Number(r.hierarchy_level),
      recordType: String(r.record_type),
      sourceWording: String(r.source_wording),
      measurementUnit: (r.measurement_unit as string | null) ?? null,
      measurementUnitSourceValue: (r.measurement_unit_source_value as string | null) ?? null,
      unitValidationStatus: r.unit_validation_status as CanonicalActivityDto['unitValidationStatus'],
      historicalAnnualTargetRef:
        typeof r.historical_annual_target_ref === 'number' ? r.historical_annual_target_ref : null,
      historicalAnnualTargetSourceValue: (r.historical_annual_target_source_value as string | null) ?? null,
      isNonNumericHistoricalMarker: Number(r.is_non_numeric_historical_marker) === 1,
      primarySourceWorkbook: String(r.primary_source_workbook),
      primarySourceRow: Number(r.primary_source_row),
      consolidationStatus: String(r.consolidation_status),
      hierarchyMethod: String(r.hierarchy_method),
      headValidationStatus: String(r.head_validation_status),
      sortOrder: Number(r.sort_order),
    })),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export function listDuplicateGroups(
  db: DatabaseSync,
  departmentCode?: string
): DuplicateGroupBaseline[] {
  const rows = (
    departmentCode
      ? db
          .prepare('SELECT * FROM activity_duplicate_groups WHERE department_code = ? ORDER BY id ASC')
          .all(departmentCode)
      : db.prepare('SELECT * FROM activity_duplicate_groups ORDER BY id ASC').all()
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    departmentCode: String(r.department_code),
    departmentName: String(r.department_name),
    normalizedWording: String(r.normalized_wording),
    candidateActivityIds: String(r.candidate_activity_ids),
    canonicalActivityId: String(r.canonical_activity_id),
    consolidatedDuplicateIds: String(r.consolidated_duplicate_ids),
    sourceReferences: String(r.source_references),
    unitConsistency: String(r.unit_consistency),
    historicalTargetConsistency: String(r.historical_target_consistency),
    decision: String(r.decision),
  }));
}

export function getUnresolvedValidationSummary(db: DatabaseSync): UnresolvedValidationSummaryDto {
  const depts = listInstitutionalDepartments(db);
  const canonCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM canonical_activities').get() as { cnt: number }
  ).cnt;
  const unresolvedUnitsCount = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM canonical_activities WHERE measurement_unit_source_value IS NULL')
      .get() as { cnt: number }
  ).cnt;
  const nonNumericCount = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM canonical_activities WHERE is_non_numeric_historical_marker = 1')
      .get() as { cnt: number }
  ).cnt;
  const dupGroupCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM activity_duplicate_groups').get() as { cnt: number }
  ).cnt;
  const unresolvedDecisionsCount = (
    db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM institutional_decisions WHERE status = 'REQUIRES_INSTITUTIONAL_DECISION'"
      )
      .get() as { cnt: number }
  ).cnt;

  const nonNumericRowsByDept = db
    .prepare(
      `SELECT department_code, COUNT(*) AS cnt FROM canonical_activities WHERE is_non_numeric_historical_marker = 1 GROUP BY department_code`
    )
    .all() as Array<{ department_code: string; cnt: number }>;
  const nonNumericMap = new Map(nonNumericRowsByDept.map((r) => [r.department_code, r.cnt]));

  return {
    departmentsCount: depts.length,
    sourceRegisterRows: depts.reduce((acc, d) => acc + d.sourceRegisterRows, 0),
    canonicalActivitiesCount: canonCount,
    duplicateGroupsConfirmed: dupGroupCount,
    redundantRecordsConsolidated: depts.reduce((acc, d) => acc + d.redundantRecordsConsolidated, 0),
    unresolvedMeasurementUnitsCount: unresolvedUnitsCount,
    historicalNonNumericMarkersCount: nonNumericCount,
    unresolvedDecisionsCount,
    perDepartment: depts.map((d) => ({
      departmentCode: d.code,
      departmentName: d.name,
      canonicalCount: d.canonicalActivitiesCount,
      unresolvedUnitsCount: d.unitsRequiringConfirmation,
      nonNumericMarkersCount: nonNumericMap.get(d.code) ?? 0,
      duplicateGroupsConfirmed: d.duplicateGroupsConfirmed,
      headValidationStatus: d.headValidationStatus,
    })),
    authoritativeBaselineTotals: {
      departmentsCount: AUTHORITATIVE_BASELINE_TOTALS.departmentsCount,
      sourceRegisterRows: AUTHORITATIVE_BASELINE_TOTALS.sourceRegisterRows,
      canonicalActivitiesCount: AUTHORITATIVE_BASELINE_TOTALS.canonicalActivitiesCount,
      duplicateGroupsConfirmed: AUTHORITATIVE_BASELINE_TOTALS.duplicateGroupsConfirmed,
      redundantRecordsConsolidated: AUTHORITATIVE_BASELINE_TOTALS.redundantRecordsConsolidated,
      unresolvedMeasurementUnits: AUTHORITATIVE_BASELINE_TOTALS.unresolvedMeasurementUnits,
      historicalNonNumericMarkers: AUTHORITATIVE_BASELINE_TOTALS.historicalNonNumericMarkers,
    },
  };
}

export function getReferenceDataBundle(
  db: DatabaseSync,
  registerType?: string
): ReferenceRegisterItem[] {
  const rows = (
    registerType
      ? db
          .prepare('SELECT * FROM reference_registers WHERE register_type = ? ORDER BY code ASC')
          .all(registerType)
      : db.prepare('SELECT * FROM reference_registers ORDER BY register_type ASC, code ASC').all()
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    registerType: r.register_type as ReferenceRegisterItem['registerType'],
    code: String(r.code),
    label: String(r.label),
    status: r.status as ReferenceRegisterItem['status'],
    decisionRef: String(r.decision_ref),
    metadata: JSON.parse(String(r.metadata_json || '{}')) as Record<string, unknown>,
  }));
}

// ---------- Versioned Configuration Snapshots & Rollback ----------

function mapConfigVersionRow(r: Record<string, unknown>): ConfigurationVersionSnapshot {
  return {
    id: String(r.id),
    versionNumber: Number(r.version_number),
    versionTag: String(r.version_tag),
    status: r.status as ConfigurationVersionSnapshot['status'],
    effectiveFrom: String(r.effective_from),
    effectiveTo: (r.effective_to as string | null) ?? null,
    sha256Checksum: String(r.sha256_checksum),
    calendarRuleVersion: String(r.calendar_rule_version),
    policyActivation: 'DRAFT_NOT_ACTIVATED',
    snapshot: JSON.parse(String(r.snapshot_json)) as ConfigurationVersionSnapshot['snapshot'],
    changeReason: String(r.change_reason),
    actorUserId: String(r.actor_user_id),
    createdAt: Number(r.created_at),
  };
}

export function listConfigurationVersions(db: DatabaseSync): ConfigurationVersionSnapshot[] {
  const rows = db
    .prepare('SELECT * FROM configuration_versions ORDER BY version_number DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapConfigVersionRow);
}

export function getActiveConfigurationVersion(db: DatabaseSync): ConfigurationVersionSnapshot | null {
  const row = db
    .prepare("SELECT * FROM configuration_versions WHERE status = 'ACTIVE' ORDER BY version_number DESC LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  return row ? mapConfigVersionRow(row) : null;
}

export function publishConfigurationVersion(
  db: DatabaseSync,
  caller: UserAccount,
  input: {
    config: Partial<OrganizationConfig>;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    changeReason?: string;
  }
): ConfigurationVersionSnapshot {
  assertConfigAdmin(caller, 'publish configuration versions');

  const currentCfg = getOrganizationConfig(db);
  const merged: OrganizationConfig = {
    ...currentCfg,
    ...input.config,
    organizationUnitId: currentCfg.organizationUnitId,
  };

  const effectiveFrom = input.effectiveFrom?.trim() || new Date().toISOString().slice(0, 10);
  const effectiveTo = input.effectiveTo?.trim() || null;

  const val = validateConfigurationPayload(merged, { effectiveFrom, effectiveTo });
  if (!val.valid) {
    throw new AppError(400, 'VALIDATION_ERROR', `Configuration validation failed: ${val.errors.join(' ')}`);
  }

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(version_number), 0) AS ver FROM configuration_versions')
    .get() as { ver: number };
  const nextVer = (maxRow?.ver ?? 0) + 1;
  const nextSnap = buildBaselineConfigSnapshot(
    merged,
    nextVer,
    effectiveFrom,
    input.changeReason?.trim() || `Published institutional configuration v${nextVer}`,
    caller.id
  );
  nextSnap.effectiveTo = effectiveTo;

  const now = Date.now();
  runInTransaction(db, () => {
    db.prepare("UPDATE configuration_versions SET status = 'SUPERSEDED' WHERE status = 'ACTIVE'").run();
    db.prepare(
      `INSERT INTO configuration_versions (
        id, version_number, version_tag, status, effective_from, effective_to,
        sha256_checksum, calendar_rule_version, policy_activation, snapshot_json,
        change_reason, actor_user_id, created_at
      ) VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?, 'DRAFT_NOT_ACTIVATED', ?, ?, ?, ?)`
    ).run(
      nextSnap.id,
      nextSnap.versionNumber,
      nextSnap.versionTag,
      nextSnap.effectiveFrom,
      nextSnap.effectiveTo,
      nextSnap.sha256Checksum,
      nextSnap.calendarRuleVersion,
      JSON.stringify(nextSnap.snapshot),
      nextSnap.changeReason,
      caller.id,
      now
    );

    db.prepare(
      `UPDATE organizations SET
        name = ?, regional_headquarters = ?, active_reporting_period = ?,
        minimum_stock_threshold = ?, require_dual_approval_for_financials = ?,
        enforce_strict_location_scope = ?, geo_dataset_version = ?, crop_calendar_region_note = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      merged.organizationName,
      merged.regionalHeadquarters,
      merged.activeReportingPeriod,
      merged.minimumStockThreshold,
      merged.requireDualApprovalForFinancials ? 1 : 0,
      merged.enforceStrictLocationScope ? 1 : 0,
      merged.geoDatasetVersion,
      merged.cropCalendarRegionNote,
      now,
      merged.organizationUnitId
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'CONFIG_VERSION_PUBLISHED',
      entityType: 'CONFIG',
      entityId: nextSnap.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Published config v${nextSnap.versionNumber} (${nextSnap.sha256Checksum.slice(0, 12)}): ${nextSnap.changeReason}`,
    });
    bumpServerRevision(db);
  });

  return nextSnap;
}

export function rollbackConfigurationVersion(
  db: DatabaseSync,
  caller: UserAccount,
  targetVersionNumber: number,
  reason = 'Administrative configuration rollback'
): { rolledBackFromVersion: number | null; restoredVersion: ConfigurationVersionSnapshot } {
  assertConfigAdmin(caller, 'rollback configuration versions');

  const targetRow = db
    .prepare('SELECT * FROM configuration_versions WHERE version_number = ?')
    .get(targetVersionNumber) as Record<string, unknown> | undefined;
  if (!targetRow) {
    throw new AppError(404, 'NOT_FOUND', `Configuration version v${targetVersionNumber} not found.`);
  }

  const targetSnap = mapConfigVersionRow(targetRow);
  const currentActive = getActiveConfigurationVersion(db);
  const now = Date.now();

  runInTransaction(db, () => {
    if (currentActive && currentActive.versionNumber !== targetVersionNumber) {
      db.prepare("UPDATE configuration_versions SET status = 'ROLLED_BACK' WHERE version_number = ?").run(
        currentActive.versionNumber
      );
    }
    db.prepare("UPDATE configuration_versions SET status = 'ACTIVE' WHERE version_number = ?").run(
      targetVersionNumber
    );

    const orgCfg = targetSnap.snapshot.organizationConfig;
    db.prepare(
      `UPDATE organizations SET
        name = ?, regional_headquarters = ?, active_reporting_period = ?,
        minimum_stock_threshold = ?, require_dual_approval_for_financials = ?,
        enforce_strict_location_scope = ?, geo_dataset_version = ?, crop_calendar_region_note = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      orgCfg.organizationName,
      orgCfg.regionalHeadquarters,
      orgCfg.activeReportingPeriod,
      orgCfg.minimumStockThreshold,
      orgCfg.requireDualApprovalForFinancials ? 1 : 0,
      orgCfg.enforceStrictLocationScope ? 1 : 0,
      orgCfg.geoDatasetVersion,
      orgCfg.cropCalendarRegionNote,
      now,
      orgCfg.organizationUnitId
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'CONFIG_VERSION_ROLLED_BACK',
      entityType: 'CONFIG',
      entityId: targetSnap.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Rolled back active configuration from v${currentActive?.versionNumber ?? 'none'} to v${targetVersionNumber}: ${reason}`,
    });
    bumpServerRevision(db);
  });

  return {
    rolledBackFromVersion: currentActive?.versionNumber ?? null,
    restoredVersion: getActiveConfigurationVersion(db)!,
  };
}

export interface ConfigurationExportBundle {
  bundleFormatVersion: 'bqqu-config-bundle-v1';
  exportedAt: number;
  exportedByUserId: string;
  activeVersion: ConfigurationVersionSnapshot | null;
  organizationConfig: OrganizationConfig;
  orgUnits: OrgUnitNode[];
  institutionalDepartments: InstitutionalDepartmentDto[];
  legacyDepartmentsCount: number;
  roleReconciliation: RoleReconciliationEntry[];
  decisions: InstitutionalDecisionEntry[];
  workflowPolicyStatus: WorkflowPolicyValidationResult;
  calendarRuleVersion: string;
  sha256Checksum: string;
}

export function exportConfigurationBundle(
  db: DatabaseSync,
  caller: UserAccount
): ConfigurationExportBundle {
  assertConfigAdmin(caller, 'export configuration bundles');

  const body = {
    bundleFormatVersion: 'bqqu-config-bundle-v1' as const,
    activeVersion: getActiveConfigurationVersion(db),
    organizationConfig: getOrganizationConfig(db),
    orgUnits: listOrgUnits(db),
    institutionalDepartments: listInstitutionalDepartments(db),
    legacyDepartmentsCount: listDepartments(db).length,
    roleReconciliation: listRoleReconciliation(db),
    decisions: listInstitutionalDecisions(db),
    workflowPolicyStatus: validateWorkflowPolicyServer(db),
    calendarRuleVersion: CALENDAR_RULE_VERSION,
  };

  const sha256Checksum = crypto
    .createHash('sha256')
    .update(JSON.stringify(body))
    .digest('hex');

  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'CONFIG_BUNDLE_EXPORTED',
    entityType: 'CONFIG',
    entityId: body.organizationConfig.organizationUnitId,
    confidentiality: 'PUBLIC_INTERNAL',
    summary: `Exported configuration bundle (${sha256Checksum.slice(0, 12)}).`,
  });

  return {
    ...body,
    exportedAt: Date.now(),
    exportedByUserId: caller.id,
    sha256Checksum,
  };
}

export function importConfigurationBundle(
  db: DatabaseSync,
  caller: UserAccount,
  bundle: {
    organizationConfig?: Partial<OrganizationConfig>;
    effectiveFrom?: string;
    changeReason?: string;
    sha256Checksum?: string;
  }
): ConfigurationVersionSnapshot {
  assertConfigAdmin(caller, 'import configuration bundles');
  if (!bundle?.organizationConfig) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Bundle payload must include organizationConfig.');
  }

  return publishConfigurationVersion(db, caller, {
    config: bundle.organizationConfig,
    effectiveFrom: bundle.effectiveFrom,
    changeReason: bundle.changeReason || 'Imported institutional configuration bundle',
  });
}

// ---------- Draft Workflow Policy Guard ----------

export function getWorkflowPolicyState(db: DatabaseSync): {
  configVersion: string;
  activationStatus: 'DRAFT_NOT_ACTIVATED';
  productionActivationAllowed: false;
  manifestSha256: string;
  blockingDecisions: string[];
  validation: WorkflowPolicyValidationResult;
  policy: Record<string, unknown>;
} {
  const row = db
    .prepare('SELECT * FROM workflow_policy_configs LIMIT 1')
    .get() as Record<string, unknown> | undefined;
  const decisions = listInstitutionalDecisions(db);
  const policyObj = row ? JSON.parse(String(row.policy_json)) : undefined;
  const validation = validateWorkflowPolicyDraft(policyObj, decisions);

  return {
    configVersion: row ? String(row.config_version) : '0.4',
    activationStatus: 'DRAFT_NOT_ACTIVATED',
    productionActivationAllowed: false,
    manifestSha256: row ? String(row.manifest_sha256) : validation.manifestSha256,
    blockingDecisions: validation.blockingDecisions,
    validation,
    policy: policyObj || {},
  };
}

export function validateWorkflowPolicyServer(
  db: DatabaseSync,
  candidatePolicy?: unknown
): WorkflowPolicyValidationResult {
  const decisions = listInstitutionalDecisions(db);
  const current = candidatePolicy
    ? (candidatePolicy as Parameters<typeof validateWorkflowPolicyDraft>[0])
    : (getWorkflowPolicyState(db).policy as Parameters<typeof validateWorkflowPolicyDraft>[0]);
  return validateWorkflowPolicyDraft(current, decisions);
}

export function attemptWorkflowPolicyActivation(
  db: DatabaseSync,
  caller: UserAccount,
  activationEvidenceRef?: string | null
): never {
  assertConfigAdmin(caller, 'manage workflow policy activation');
  const decisions = listInstitutionalDecisions(db);
  const check = canActivateWorkflowPolicy(decisions, activationEvidenceRef);

  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'WORKFLOW_POLICY_ACTIVATION_BLOCKED',
    entityType: 'CONFIG',
    entityId: 'wf-policy-v0.4',
    confidentiality: 'PUBLIC_INTERNAL',
    summary: `Blocked activation of draft workflow policy v0.4: ${check.reason}`,
  });

  throw new AppError(403, 'POLICY_ACTIVATION_BLOCKED', check.reason);
}
