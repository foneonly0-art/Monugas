import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ActivityCatalogItem,
  ActivityRevisionRecord,
} from '../../src/lib/apiContracts.ts';
import {
  isPeriodClosedStatus,
  validateFiscalPeriodDefinition,
} from '../../src/lib/ethiopianCalendar.ts';
import {
  canMutateTaskRecord,
  canPerformPlanningAction,
  canTransitionPlanStatus,
  getRoleProfile,
  hasPlanningReportingPermission,
} from '../../src/lib/permissions.ts';
import {
  createRevisionDraftFromApprovedPlan,
  DEPARTMENT_PLANNING_CONFIGS,
  getCanonicalActivityById,
  getDepartmentPlanningConfig,
  isPlanImmutableStatus,
  PLANNING_FIELD_CONTRACT_GAPS,
  PLANNING_FIELD_CONTRACT_REGISTRY,
  reconcileFullPlanningHierarchy,
} from '../../src/lib/planningEngine.ts';
import type {
  AnnualPlan,
  ModuleCode,
  MonthlyPlan,
  PlanScopeLevel,
  PlanningLifecycleStatus,
  QuarterlyPlan,
  ReportingPeriod,
  StrategicPlan,
  TaskRecord,
  UserAccount,
  WeeklyPlan,
} from '../../src/types/bqqu';
import { bumpServerRevision, runInTransaction } from '../db/database.ts';
import {
  assertEntityScope,
  assertLocationScope,
  isEntityWithinScope,
  loadLocationsForScope,
  loadOrgUnitParentMap,
  resolveLegacyDepartmentFk,
} from '../middleware/auth.ts';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  classifyWorkflowActionName,
} from '../../src/lib/workflowEngine.ts';
import { AppError } from '../middleware/errorHandler.ts';
import {
  appendAuditEvent,
  emitWorkflowNotification,
  recordUnifiedApproval,
  type WorkflowExecutionContext,
} from './evidenceAndGovernanceService.ts';

export type AnyPlanRecord = StrategicPlan | AnnualPlan | QuarterlyPlan | MonthlyPlan | WeeklyPlan;

export function assertPeriodOpenForSubmission(
  db: DatabaseSync,
  caller: UserAccount,
  periodIdentifier?: string | null,
  overrideReason?: string
): void {
  if (!periodIdentifier || !periodIdentifier.trim()) return;
  const trimmed = periodIdentifier.trim();
  const row = db
    .prepare('SELECT id, period_code, status FROM fiscal_periods WHERE id = ? OR period_code = ? LIMIT 1')
    .get(trimmed, trimmed) as { id: string; period_code: string; status: string } | undefined;

  if (!row || !isPeriodClosedStatus(row.status)) return;

  if (caller.roleCode === 'ADMIN' && overrideReason && overrideReason.trim().length >= 5) {
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'PERIOD_CLOSURE_ADMIN_OVERRIDE',
      entityType: 'CONFIG',
      entityId: row.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `ADMIN override on ${row.status} period ${row.period_code}: ${overrideReason.trim()}`,
    });
    return;
  }

  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'PERIOD_CLOSURE_MUTATION_BLOCKED',
    entityType: 'CONFIG',
    entityId: row.id,
    confidentiality: 'PUBLIC_INTERNAL',
    summary: `Blocked submission/mutation into ${row.status} fiscal period ${row.period_code}.`,
  });

  throw new AppError(
    409,
    'PERIOD_CLOSED',
    `Fiscal period "${row.period_code}" is ${row.status}. New submissions or edits are locked unless reopened with an authorized override.`
  );
}

function mapActivityRow(r: Record<string, unknown>): ActivityCatalogItem {
  return {
    id: String(r.id),
    sourceRowId: (r.source_row_id as string | null) ?? null,
    canonicalActivityId: (r.canonical_activity_id as string | null) ?? null,
    duplicateGroupId: (r.duplicate_group_id as string | null) ?? null,
    isRedundant: Number(r.is_redundant) === 1,
    excelRow: typeof r.excel_row === 'number' ? r.excel_row : null,
    parentId: (r.parent_id as string | null) ?? null,
    depth: Number(r.depth),
    rowKind: String(r.row_kind),
    tlCode: String(r.tl_code),
    activityOromo: String(r.activity_oromo),
    activityEnglish: String(r.activity_english),
    unitOriginal: String(r.unit_original),
    unitNormalized: String(r.unit_normalized),
    unitStatus: r.unit_status as ActivityCatalogItem['unitStatus'],
    nonNumericMarker: (r.non_numeric_marker as string | null) ?? null,
    functionalCategory: String(r.functional_category),
    bqquModule: r.bqqu_module as ModuleCode,
    disaggregation: String(r.disaggregation),
    departmentId: (r.department_id as string | null) ?? null,
    sortOrder: Number(r.sort_order),
    annualPlan: typeof r.annual_plan === 'number' ? r.annual_plan : null,
    monthlyPlan: typeof r.monthly_plan === 'number' ? r.monthly_plan : null,
    monthlyActual: typeof r.monthly_actual === 'number' ? r.monthly_actual : null,
    quarterlyPlan: typeof r.quarterly_plan === 'number' ? r.quarterly_plan : null,
    quarterlyActual: typeof r.quarterly_actual === 'number' ? r.quarterly_actual : null,
    cumulativePlan: typeof r.cumulative_plan === 'number' ? r.cumulative_plan : null,
    cumulativeActual: typeof r.cumulative_actual === 'number' ? r.cumulative_actual : null,
    sourceFormulas: r.source_formulas_json
      ? (JSON.parse(String(r.source_formulas_json)) as Record<string, string>)
      : null,
    versionNumber: Number(r.version_number),
    updatedBy: (r.updated_by as string | null) ?? null,
    updatedAt: Number(r.updated_at),
  };
}

export function listActivities(
  db: DatabaseSync,
  filter?: { module?: string; category?: string; unitStatus?: string; search?: string; page?: number; pageSize?: number }
): { items: ActivityCatalogItem[]; total: number; page: number; pageSize: number; totalPages: number } {
  const page = Math.max(1, filter?.page || 1);
  const pageSize = Math.max(1, Math.min(250, filter?.pageSize || 50));
  const offset = (page - 1) * pageSize;

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filter?.module) {
    clauses.push('bqqu_module = ?');
    params.push(filter.module);
  }
  if (filter?.category) {
    clauses.push('functional_category = ?');
    params.push(filter.category);
  }
  if (filter?.unitStatus) {
    clauses.push('unit_status = ?');
    params.push(filter.unitStatus);
  }
  if (filter?.search && filter.search.trim()) {
    clauses.push('(activity_oromo LIKE ? OR activity_english LIKE ? OR id LIKE ?)');
    const q = `%${filter.search.trim()}%`;
    params.push(q, q, q);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM activities ${where}`)
    .get(...params) as { cnt: number };

  const rows = db
    .prepare(`SELECT * FROM activities ${where} ORDER BY sort_order ASC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

  return {
    items: rows.map(mapActivityRow),
    total: totalRow.cnt,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(totalRow.cnt / pageSize)),
  };
}

export function updateActivityWithRevision(
  db: DatabaseSync,
  caller: UserAccount,
  activityId: string,
  patch: {
    activityEnglish?: string;
    unitNormalized?: string;
    unitStatus?: 'RESOLVED' | 'UNRESOLVED' | 'PROVISIONAL';
    annualPlan?: number | null;
    quarterlyPlan?: number | null;
    monthlyPlan?: number | null;
    monthlyActual?: number | null;
    quarterlyActual?: number | null;
    cumulativePlan?: number | null;
    cumulativeActual?: number | null;
    changeReason?: string;
  }
): ActivityCatalogItem {
  if (!hasPlanningReportingPermission(caller, 'manage_report_templates') && !getRoleProfile(caller.roleCode).canEditOperational) {
    throw new AppError(403, 'FORBIDDEN', 'Role lacks authority to update canonical activities.');
  }

  const existing = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', `Activity "${activityId}" not found.`);
  }

  const mappedPrev = mapActivityRow(existing);
  const now = Date.now();
  const nextVer = mappedPrev.versionNumber + 1;

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO activity_revisions (id, activity_id, version_number, changed_by_user_id, change_reason, snapshot_json, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `${activityId}-v${mappedPrev.versionNumber}-${crypto.randomBytes(3).toString('hex')}`,
      activityId,
      mappedPrev.versionNumber,
      caller.id,
      patch.changeReason || 'Activity metrics/metadata update',
      JSON.stringify(mappedPrev),
      now
    );

    db.prepare(
      `UPDATE activities SET
        activity_english = COALESCE(?, activity_english),
        unit_normalized = COALESCE(?, unit_normalized),
        unit_status = COALESCE(?, unit_status),
        annual_plan = COALESCE(?, annual_plan),
        quarterly_plan = COALESCE(?, quarterly_plan),
        monthly_plan = COALESCE(?, monthly_plan),
        monthly_actual = COALESCE(?, monthly_actual),
        quarterly_actual = COALESCE(?, quarterly_actual),
        cumulative_plan = COALESCE(?, cumulative_plan),
        cumulative_actual = COALESCE(?, cumulative_actual),
        version_number = ?,
        updated_by = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      patch.activityEnglish ?? null,
      patch.unitNormalized ?? null,
      patch.unitStatus ?? null,
      patch.annualPlan === undefined ? null : patch.annualPlan,
      patch.quarterlyPlan === undefined ? null : patch.quarterlyPlan,
      patch.monthlyPlan === undefined ? null : patch.monthlyPlan,
      patch.monthlyActual === undefined ? null : patch.monthlyActual,
      patch.quarterlyActual === undefined ? null : patch.quarterlyActual,
      patch.cumulativePlan === undefined ? null : patch.cumulativePlan,
      patch.cumulativeActual === undefined ? null : patch.cumulativeActual,
      nextVer,
      caller.id,
      now,
      activityId
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'ACTIVITY_REVISION_CREATED',
      entityType: 'REPORT',
      entityId: activityId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Updated activity ${activityId} to v${nextVer}: ${patch.changeReason || 'catalog update'}.`,
    });
    bumpServerRevision(db);
  });

  const updated = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId) as Record<string, unknown>;
  return mapActivityRow(updated);
}

export function listActivityRevisions(db: DatabaseSync, activityId: string): ActivityRevisionRecord[] {
  const rows = db
    .prepare('SELECT * FROM activity_revisions WHERE activity_id = ? ORDER BY version_number DESC')
    .all(activityId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    activityId: String(r.activity_id),
    versionNumber: Number(r.version_number),
    changedByUserId: String(r.changed_by_user_id),
    changeReason: String(r.change_reason),
    snapshot: JSON.parse(String(r.snapshot_json)) as Partial<ActivityCatalogItem>,
    changedAt: Number(r.changed_at),
  }));
}

// ---------- Fiscal Calendar (SVC-12) ----------

export function listFiscalPeriods(db: DatabaseSync): ReportingPeriod[] {
  const rows = db.prepare('SELECT * FROM fiscal_periods ORDER BY start_date DESC').all() as Array<
    Record<string, unknown>
  >;
  return rows.map((r) => ({
    id: String(r.id),
    periodCode: String(r.period_code),
    label: String(r.label),
    frequency: r.frequency as ReportingPeriod['frequency'],
    gregorianYear: String(r.gregorian_year),
    ethiopianFiscalYear: String(r.ethiopian_fiscal_year),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    submissionDeadline: String(r.submission_deadline),
    approvalDeadline: String(r.approval_deadline),
    status: r.status as ReportingPeriod['status'],
    allowIncompleteSubmission: Number(r.allow_incomplete_submission) === 1,
    responsibleUnit: String(r.responsible_unit),
  }));
}

export function upsertFiscalPeriod(
  db: DatabaseSync,
  caller: UserAccount,
  period: ReportingPeriod
): ReportingPeriod {
  if (!getRoleProfile(caller.roleCode).canManageConfig && caller.roleCode !== 'SUPERVISOR') {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN or SUPERVISOR can manage fiscal calendar periods.');
  }
  const validation = validateFiscalPeriodDefinition(period);
  if (!validation.valid) {
    throw new AppError(400, 'VALIDATION_ERROR', `Fiscal period validation failed: ${validation.errors.join(' ')}`);
  }

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO fiscal_periods (
        id, period_code, label, frequency, gregorian_year, ethiopian_fiscal_year,
        start_date, end_date, submission_deadline, approval_deadline, status,
        allow_incomplete_submission, responsible_unit
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        label = excluded.label, status = excluded.status, submission_deadline = excluded.submission_deadline,
        approval_deadline = excluded.approval_deadline, allow_incomplete_submission = excluded.allow_incomplete_submission`
    ).run(
      period.id,
      period.periodCode,
      period.label || period.periodCode,
      period.frequency || 'QUARTERLY',
      period.gregorianYear || period.startDate.slice(0, 4),
      period.ethiopianFiscalYear || 'EFY 2019',
      period.startDate,
      period.endDate,
      period.submissionDeadline,
      period.approvalDeadline,
      period.status || 'OPEN',
      period.allowIncompleteSubmission ? 1 : 0,
      period.responsibleUnit || 'Regional Planning & M&E Directorate'
    );
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'FISCAL_PERIOD_UPSERTED',
      entityType: 'CONFIG',
      entityId: period.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Saved fiscal period ${period.periodCode} (${period.status}).`,
    });
    bumpServerRevision(db);
  });
  return listFiscalPeriods(db).find((p) => p.id === period.id)!;
}

// ---------- Five-Tier Planning & Allocation (SVC-07) ----------

function resolvePlanParentId(tier: PlanScopeLevel, plan: AnyPlanRecord): string | null {
  if (tier === 'ANNUAL') return (plan as AnnualPlan).strategicPlanId ?? null;
  if (tier === 'QUARTERLY') return (plan as QuarterlyPlan).annualPlanId ?? null;
  if (tier === 'MONTHLY') return (plan as MonthlyPlan).quarterlyPlanId ?? null;
  if (tier === 'WEEKLY') return (plan as WeeklyPlan).monthlyPlanId ?? null;
  return null;
}

function extractPlanMetricsForSql(tier: PlanScopeLevel, plan: AnyPlanRecord) {
  const targetTotal =
    tier === 'ANNUAL'
      ? (plan as AnnualPlan).annualTargetTotal ?? null
      : tier === 'QUARTERLY'
        ? (plan as QuarterlyPlan).quarterlyTarget ?? null
        : tier === 'MONTHLY'
          ? (plan as MonthlyPlan).monthlyTarget ?? null
          : tier === 'WEEKLY'
            ? (plan as WeeklyPlan).weeklyTarget ?? null
            : null;
  const actualTotal =
    tier === 'ANNUAL'
      ? (plan as AnnualPlan).annualActualTotal ?? null
      : tier === 'QUARTERLY'
        ? (plan as QuarterlyPlan).quarterlyActual ?? null
        : tier === 'MONTHLY'
          ? (plan as MonthlyPlan).monthlyActual ?? null
          : tier === 'WEEKLY'
            ? (plan as WeeklyPlan).weeklyActual ?? null
            : null;
  const totalBudgetEtb =
    tier === 'ANNUAL'
      ? (plan as AnnualPlan).totalBudgetEtb ?? null
      : tier === 'QUARTERLY'
        ? (plan as QuarterlyPlan).allocatedBudgetEtb ?? null
        : tier === 'MONTHLY'
          ? (plan as MonthlyPlan).allocatedBudgetEtb ?? null
          : tier === 'WEEKLY'
            ? (plan as WeeklyPlan).allocatedBudgetEtb ?? null
            : null;
  const targetUnit = 'targetUnit' in plan ? plan.targetUnit ?? '' : '';
  const budgetSource = 'budgetSource' in plan ? plan.budgetSource ?? null : null;
  const quarter = tier === 'QUARTERLY' ? (plan as QuarterlyPlan).quarter ?? null : null;
  const monthLabel = tier === 'MONTHLY' ? (plan as MonthlyPlan).monthLabel ?? null : null;
  const weekStartDate = tier === 'WEEKLY' ? (plan as WeeklyPlan).weekStartDate ?? null : null;
  const weekEndDate = tier === 'WEEKLY' ? (plan as WeeklyPlan).weekEndDate ?? null : null;
  return {
    targetTotal,
    actualTotal,
    targetUnit,
    totalBudgetEtb,
    budgetSource,
    quarter,
    monthLabel,
    weekStartDate,
    weekEndDate,
  };
}

export function listPlans(
  db: DatabaseSync,
  caller: UserAccount,
  tier?: PlanScopeLevel
): Array<{ tier: PlanScopeLevel; plan: AnyPlanRecord }> {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const rows = (
    tier
      ? db
          .prepare(
            'SELECT id, tier, location_id, organization_unit_id, department_id, org_unit_id, payload_json, created_by_user_id FROM plans WHERE tier = ? ORDER BY updated_at DESC'
          )
          .all(tier)
      : db
          .prepare(
            'SELECT id, tier, location_id, organization_unit_id, department_id, org_unit_id, payload_json, created_by_user_id FROM plans ORDER BY updated_at DESC'
          )
          .all()
  ) as Array<{
    id: string;
    tier: PlanScopeLevel;
    location_id: string;
    organization_unit_id: string;
    department_id: string | null;
    org_unit_id?: string | null;
    created_by_user_id: string;
    payload_json: string;
  }>;

  return rows
    .filter((r) => {
      const parsed = JSON.parse(r.payload_json) as AnyPlanRecord & {
        departmentId?: string;
        orgUnitId?: string;
        responsibleOfficerId?: string;
      };
      return isEntityWithinScope(
        db,
        caller,
        {
          locationId: r.location_id,
          organizationUnitId: r.organization_unit_id,
          departmentId: parsed.departmentId ?? r.department_id,
          orgUnitId: parsed.orgUnitId ?? r.org_unit_id ?? r.department_id,
          assigneeUserId: parsed.responsibleOfficerId ?? null,
          createdByUserId: r.created_by_user_id,
          entityId: r.id,
        },
        scopeCtx
      );
    })
    .map((r) => ({
      tier: r.tier,
      plan: JSON.parse(r.payload_json) as AnyPlanRecord,
    }));
}

export function upsertPlan(
  db: DatabaseSync,
  caller: UserAccount,
  tier: 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY',
  plan: AnyPlanRecord & { reportingPeriodId?: string; departmentId?: string; orgUnitId?: string; periodOverrideReason?: string },
  requestId?: string,
  idempotencyKey?: string
): AnyPlanRecord {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const existingRow = db
    .prepare(
      'SELECT payload_json, status, created_by_user_id, location_id, organization_unit_id, department_id, org_unit_id, version_number FROM plans WHERE id = ?'
    )
    .get(plan.id) as
    | {
        payload_json: string;
        status: PlanningLifecycleStatus;
        created_by_user_id: string;
        location_id: string;
        organization_unit_id: string;
        department_id: string | null;
        org_unit_id?: string | null;
        version_number: number;
      }
    | undefined;

  const isNew = !existingRow;
  const actionPerm = isNew ? 'create_plan' : 'edit_plan';
  const guard = canPerformPlanningAction(
    caller,
    actionPerm,
    plan.locationId,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    throw new AppError(
      403,
      guard.reason?.includes('Geographic') ? 'SCOPE_VIOLATION' : 'FORBIDDEN',
      guard.reason || 'Planning permission denied.'
    );
  }

  assertEntityScope(db, caller, {
    locationId: plan.locationId,
    organizationUnitId: plan.organizationUnitId || caller.organizationUnitId,
    departmentId: plan.departmentId ?? caller.departmentId ?? null,
    orgUnitId: plan.orgUnitId ?? caller.orgUnitId ?? null,
    createdByUserId: existingRow ? existingRow.created_by_user_id : caller.id,
    entityId: plan.id,
  });

  const existingParsed = existingRow
    ? (JSON.parse(existingRow.payload_json) as AnyPlanRecord & { departmentId?: string; orgUnitId?: string })
    : undefined;

  if (existingRow) {
    assertEntityScope(db, caller, {
      locationId: existingRow.location_id,
      organizationUnitId: existingRow.organization_unit_id,
      departmentId: existingParsed?.departmentId ?? existingRow.department_id,
      orgUnitId: existingParsed?.orgUnitId ?? existingRow.org_unit_id ?? existingRow.department_id,
      createdByUserId: existingRow.created_by_user_id,
      entityId: plan.id,
    });
    if (isPlanImmutableStatus(existingRow.status) && existingRow.status === plan.status) {
      throw new AppError(
        409,
        'PLAN_IMMUTABLE',
        `Plan "${plan.planCode}" is ${existingRow.status} and immutable to direct edits. Create a Revision Draft instead.`
      );
    }
    if (existingRow.status !== plan.status) {
      const transGuard = canTransitionPlanStatus(
        caller,
        {
          status: existingRow.status,
          createdByUserId: existingRow.created_by_user_id,
          locationId: existingRow.location_id,
        },
        plan.status,
        locations,
        enforceStrictLocationScope
      );
      if (!transGuard.allowed) {
        throw new AppError(
          403,
          transGuard.reason?.includes('Segregation') ? 'SOD_VIOLATION' : 'FORBIDDEN',
          transGuard.reason || 'Plan lifecycle transition denied.'
        );
      }
    }
  }

  if (plan.reportingPeriodId) {
    assertPeriodOpenForSubmission(db, caller, plan.reportingPeriodId, plan.periodOverrideReason);
  }

  // Resolve and validate Phase 4 18-Department + Canonical Activity linkage
  const deptConfig = getDepartmentPlanningConfig(plan.departmentCode || plan.department);
  const resolvedDeptCode = plan.departmentCode ? plan.departmentCode.trim().toUpperCase() : deptConfig?.code ?? null;
  if (plan.departmentCode && !deptConfig) {
    throw new AppError(400, 'VALIDATION_ERROR', `Invalid institutional department code "${plan.departmentCode}". Expected D01-D18.`);
  }

  if (plan.canonicalActivityId) {
    const canonAct = getCanonicalActivityById(plan.canonicalActivityId);
    if (!canonAct) {
      throw new AppError(400, 'VALIDATION_ERROR', `Canonical activity "${plan.canonicalActivityId}" not found.`);
    }
    if (resolvedDeptCode && canonAct.departmentCode !== resolvedDeptCode) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Canonical activity "${plan.canonicalActivityId}" belongs to department ${canonAct.departmentCode}, not ${resolvedDeptCode}.`
      );
    }
  }

  if (plan.subactivityId) {
    const subAct = getCanonicalActivityById(plan.subactivityId);
    if (!subAct) {
      throw new AppError(400, 'VALIDATION_ERROR', `Subactivity "${plan.subactivityId}" not found.`);
    }
    if (resolvedDeptCode && subAct.departmentCode !== resolvedDeptCode) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Subactivity "${plan.subactivityId}" belongs to department ${subAct.departmentCode}, not ${resolvedDeptCode}.`
      );
    }
  }

  const parentPlanId = resolvePlanParentId(tier, plan);
  if (parentPlanId) {
    const parentRow = db.prepare('SELECT id FROM plans WHERE id = ?').get(parentPlanId) as { id: string } | undefined;
    if (!parentRow) {
      throw new AppError(400, 'VALIDATION_ERROR', `Parent plan "${parentPlanId}" does not exist.`);
    }
  }

  const now = Date.now();
  const nextVersion = isNew ? plan.versionNumber || 1 : (existingRow?.version_number || 1) + 1;
  const resolvedOrgUnitId = plan.orgUnitId ?? deptConfig?.orgUnitId ?? caller.orgUnitId ?? null;
  const stored: AnyPlanRecord = {
    ...plan,
    ...(resolvedDeptCode ? { departmentCode: resolvedDeptCode } : {}),
    ...(resolvedOrgUnitId ? { orgUnitId: resolvedOrgUnitId } : {}),
    versionNumber: nextVersion,
    createdByUserId: existingRow ? existingRow.created_by_user_id : caller.id,
    updatedAt: now,
    createdAt: existingRow ? (JSON.parse(existingRow.payload_json) as AnyPlanRecord).createdAt : plan.createdAt || now,
  };

  const mod = 'module' in stored ? stored.module : deptConfig?.primaryModule || 'M14';
  const fy =
    'fiscalYearLabel' in stored
      ? stored.fiscalYearLabel
      : 'horizonStartYear' in stored
        ? stored.horizonStartYear
        : '2026';
  const efy =
    'ethiopianFiscalYear' in stored
      ? stored.ethiopianFiscalYear
      : 'ethiopianHorizonLabel' in stored
        ? stored.ethiopianHorizonLabel
        : 'EFY 2019';
  const resolvedDeptId =
    plan.departmentId !== undefined
      ? plan.departmentId
      : deptConfig?.mappedLegacyDepartmentId ?? existingParsed?.departmentId ?? existingRow?.department_id ?? caller.departmentId ?? null;
  const fkDepartmentId = resolveLegacyDepartmentFk(db, resolvedDeptId);
  const storedWithScope = {
    ...stored,
    ...(resolvedDeptId ? { departmentId: resolvedDeptId } : {}),
    ...(resolvedOrgUnitId ? { orgUnitId: resolvedOrgUnitId } : {}),
  };
  const sqlMetrics = extractPlanMetricsForSql(tier, stored);

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO plans (
        id, plan_code, tier, title, parent_plan_id, fiscal_year_label, ethiopian_fiscal_year,
        quarter, month_label, week_start_date, week_end_date,
        module, department_id, department_name, location_id, organization_unit_id, status, version_number,
        target_total, actual_total, target_unit, total_budget_etb, budget_source,
        department_code, org_unit_id, canonical_activity_id, subactivity_id, responsible_officer_id,
        budget_reference_code, revision_of_plan_id,
        payload_json, created_by_user_id, approved_by_user_id, return_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, status = excluded.status, version_number = excluded.version_number,
        quarter = excluded.quarter, month_label = excluded.month_label,
        week_start_date = excluded.week_start_date, week_end_date = excluded.week_end_date,
        target_total = excluded.target_total, actual_total = excluded.actual_total,
        target_unit = excluded.target_unit, total_budget_etb = excluded.total_budget_etb,
        budget_source = excluded.budget_source,
        department_id = COALESCE(excluded.department_id, plans.department_id),
        department_code = COALESCE(excluded.department_code, plans.department_code),
        org_unit_id = COALESCE(excluded.org_unit_id, plans.org_unit_id),
        canonical_activity_id = excluded.canonical_activity_id,
        subactivity_id = excluded.subactivity_id,
        responsible_officer_id = excluded.responsible_officer_id,
        budget_reference_code = excluded.budget_reference_code,
        revision_of_plan_id = COALESCE(excluded.revision_of_plan_id, plans.revision_of_plan_id),
        payload_json = excluded.payload_json, approved_by_user_id = excluded.approved_by_user_id,
        return_reason = excluded.return_reason, updated_at = excluded.updated_at`
    ).run(
      stored.id,
      stored.planCode,
      tier,
      stored.title,
      parentPlanId,
      fy,
      efy,
      sqlMetrics.quarter,
      sqlMetrics.monthLabel,
      sqlMetrics.weekStartDate,
      sqlMetrics.weekEndDate,
      mod,
      fkDepartmentId,
      stored.department || deptConfig?.name || 'Regional Planning',
      stored.locationId,
      stored.organizationUnitId || caller.organizationUnitId,
      stored.status,
      stored.versionNumber,
      sqlMetrics.targetTotal,
      sqlMetrics.actualTotal,
      sqlMetrics.targetUnit,
      sqlMetrics.totalBudgetEtb,
      sqlMetrics.budgetSource,
      resolvedDeptCode,
      resolvedOrgUnitId,
      stored.canonicalActivityId ?? null,
      stored.subactivityId ?? null,
      stored.responsibleOfficerId ?? null,
      stored.budgetReferenceCode ?? null,
      stored.revisionOfPlanId ?? null,
      JSON.stringify(storedWithScope),
      stored.createdByUserId,
      stored.approvedByUserId ?? null,
      stored.returnReason ?? null,
      stored.createdAt,
      stored.updatedAt
    );

    const targetSnapshot = `Target: ${sqlMetrics.targetTotal ?? 'Blank'} ${sqlMetrics.targetUnit || ''} | Budget: ${sqlMetrics.totalBudgetEtb ?? 'Blank'} | Status: ${stored.status}`;
    db.prepare(
      `INSERT INTO plan_revisions (
        id, plan_id, version_number, saved_by_user_id, saved_by_name, reason, summary_snapshot, target_snapshot, payload_snapshot_json, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(plan_id, version_number) DO UPDATE SET
        saved_by_user_id = excluded.saved_by_user_id,
        saved_by_name = excluded.saved_by_name,
        reason = excluded.reason,
        summary_snapshot = excluded.summary_snapshot,
        target_snapshot = excluded.target_snapshot,
        payload_snapshot_json = excluded.payload_snapshot_json,
        saved_at = excluded.saved_at`
    ).run(
      `${stored.id}-v${stored.versionNumber}`,
      stored.id,
      stored.versionNumber,
      caller.id,
      caller.name,
      isNew ? 'Created plan' : stored.notes || stored.justification || `Updated plan (${stored.status})`,
      stored.title,
      targetSnapshot,
      JSON.stringify(storedWithScope),
      now
    );

    const prevPlanStatus = existingRow ? existingRow.status : 'NEW';
    const planDecision = existingRow && existingRow.status !== stored.status
      ? classifyWorkflowActionName(existingRow.status, stored.status)
      : isNew
        ? 'CREATE'
        : 'UPDATE';

    if (existingRow && existingRow.status !== stored.status) {
      recordUnifiedApproval(db, {
        entityType: 'PLAN',
        entityId: stored.id,
        entityRevision: stored.versionNumber,
        fromStatus: existingRow.status,
        toStatus: stored.status,
        action: stored.status,
        decision: planDecision,
        justification: stored.returnReason || '',
        workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
        workflowVersion: ACTIVE_WORKFLOW_VERSION,
        actorUserId: caller.id,
        actorName: caller.name,
        actorRole: caller.roleCode,
        comment: stored.returnReason || `Plan ${existingRow.status} -> ${stored.status}`,
        createdByUserId: stored.createdByUserId,
      });

      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: 'PLAN',
        entityId: stored.id,
        entityCode: stored.planCode,
        entityTitle: stored.title,
        module: mod,
        confidentiality: 'PUBLIC_INTERNAL',
        fromStatus: existingRow.status,
        toStatus: stored.status,
        comment: stored.returnReason,
        targetRoute: 'planning',
      });
    }

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: isNew ? `PLAN_CREATED_${tier}` : existingRow && existingRow.status !== stored.status ? `PLAN_TRANSITION_${stored.status}` : `PLAN_UPDATED_${tier}`,
      entityType: 'PLAN',
      entityId: stored.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `${isNew ? 'Created' : 'Updated'} ${tier} plan ${stored.planCode} (v${stored.versionNumber}, dept=${resolvedDeptCode || 'UNSPECIFIED'}, status=${stored.status}).`,
      previousState: prevPlanStatus,
      newState: stored.status,
      revisionNumber: stored.versionNumber,
      decision: planDecision,
      justification: stored.returnReason,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      requestId,
      idempotencyKey,
    });
    bumpServerRevision(db);
  });

  return stored;
}

export function transitionPlanStatusServer(
  db: DatabaseSync,
  caller: UserAccount,
  planId: string,
  nextStatus: PlanningLifecycleStatus,
  comment = '',
  workflowCtx?: WorkflowExecutionContext
): AnyPlanRecord {
  const permActor = workflowCtx?.effectiveActor ?? caller;
  const row = db
    .prepare(
      'SELECT tier, payload_json, status, created_by_user_id, location_id, organization_unit_id, department_id, org_unit_id, version_number FROM plans WHERE id = ?'
    )
    .get(planId) as
    | {
        tier: 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
        payload_json: string;
        status: PlanningLifecycleStatus;
        created_by_user_id: string;
        location_id: string;
        organization_unit_id: string;
        department_id: string | null;
        org_unit_id?: string | null;
        version_number: number;
      }
    | undefined;

  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Plan "${planId}" not found.`);
  }

  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const guard = canTransitionPlanStatus(
    permActor,
    { status: row.status, createdByUserId: row.created_by_user_id, locationId: row.location_id },
    nextStatus,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    const code = guard.reason?.includes('Segregation')
      ? 'SOD_VIOLATION'
      : guard.reason?.includes('Geographic')
        ? 'SCOPE_VIOLATION'
        : 'FORBIDDEN';
    throw new AppError(403, code, guard.reason || 'Plan status transition denied.');
  }

  const parsed = JSON.parse(row.payload_json) as AnyPlanRecord & { departmentId?: string; orgUnitId?: string };

  assertEntityScope(db, permActor, {
    locationId: row.location_id,
    organizationUnitId: row.organization_unit_id,
    departmentId: parsed.departmentId ?? row.department_id,
    orgUnitId: parsed.orgUnitId ?? row.org_unit_id ?? row.department_id,
    createdByUserId: row.created_by_user_id,
    entityId: planId,
  });

  if (nextStatus === 'RETURNED_FOR_REVISION' && !comment.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Returning a plan requires an explicit explanation comment.');
  }

  const now = Date.now();
  const updated: AnyPlanRecord = {
    ...parsed,
    status: nextStatus,
    versionNumber: row.version_number + 1,
    ...(nextStatus === 'APPROVED' || nextStatus === 'ACTIVE' ? { approvedByUserId: caller.id } : {}),
    ...(nextStatus === 'RETURNED_FOR_REVISION' ? { returnReason: comment.trim() } : {}),
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE plans SET status = ?, version_number = ?, approved_by_user_id = ?, return_reason = ?, payload_json = ?, updated_at = ? WHERE id = ?`
    ).run(
      updated.status,
      updated.versionNumber,
      updated.approvedByUserId ?? null,
      updated.returnReason ?? null,
      JSON.stringify(updated),
      now,
      planId
    );

    const metrics = extractPlanMetricsForSql(row.tier, updated);
    db.prepare(
      `INSERT INTO plan_revisions (
        id, plan_id, version_number, saved_by_user_id, saved_by_name, reason, summary_snapshot, target_snapshot, payload_snapshot_json, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(plan_id, version_number) DO UPDATE SET
        saved_by_user_id = excluded.saved_by_user_id,
        saved_by_name = excluded.saved_by_name,
        reason = excluded.reason,
        payload_snapshot_json = excluded.payload_snapshot_json,
        saved_at = excluded.saved_at`
    ).run(
      `${planId}-v${updated.versionNumber}`,
      planId,
      updated.versionNumber,
      caller.id,
      caller.name,
      comment || `Transitioned ${row.status} -> ${nextStatus}`,
      updated.title,
      `Target: ${metrics.targetTotal ?? 'Blank'} ${metrics.targetUnit || ''} | Status: ${updated.status}`,
      JSON.stringify(updated),
      now
    );

    const planDecision = classifyWorkflowActionName(row.status, nextStatus);
    recordUnifiedApproval(db, {
      entityType: 'PLAN',
      entityId: planId,
      entityRevision: updated.versionNumber,
      fromStatus: row.status,
      toStatus: nextStatus,
      action: nextStatus,
      decision: planDecision,
      justification: comment.trim(),
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      onBehalfOfUserId: workflowCtx?.onBehalfOfUserId ?? null,
      delegationId: workflowCtx?.delegationId ?? null,
      scopeType: workflowCtx?.scopeType ?? caller.scopeType ?? null,
      actorUserId: caller.id,
      actorName: caller.name,
      actorRole: caller.roleCode,
      comment: comment || `Transitioned plan ${row.status} -> ${nextStatus}`,
      createdByUserId: row.created_by_user_id,
    });

    emitWorkflowNotification(db, {
      actor: caller,
      entityKind: 'PLAN',
      entityId: planId,
      entityCode: parsed.planCode,
      entityTitle: parsed.title,
      module: ('module' in parsed ? parsed.module : 'M14') || 'M14',
      confidentiality: 'PUBLIC_INTERNAL',
      fromStatus: row.status,
      toStatus: nextStatus,
      comment: comment.trim() || undefined,
      targetRoute: 'planning',
    });

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: `PLAN_TRANSITION_${nextStatus}`,
      entityType: 'PLAN',
      entityId: planId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Plan ${parsed.planCode} transitioned ${row.status} -> ${nextStatus}${workflowCtx?.delegationId ? ` [delegated via ${workflowCtx.delegationId} for ${workflowCtx.onBehalfOfUserName || workflowCtx.onBehalfOfUserId}]` : ''}.`,
      previousState: row.status,
      newState: nextStatus,
      revisionNumber: updated.versionNumber,
      decision: planDecision,
      justification: comment.trim() || undefined,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      requestId: workflowCtx?.requestId,
      idempotencyKey: workflowCtx?.idempotencyKey,
    });
    bumpServerRevision(db);
  });

  return updated;
}

export function listPlanRevisions(
  db: DatabaseSync,
  caller: UserAccount,
  planId: string
): Array<{
  id: string;
  planId: string;
  versionNumber: number;
  savedByUserId: string;
  savedByName: string;
  reason: string;
  summarySnapshot: string;
  targetSnapshot: string;
  payloadSnapshot: AnyPlanRecord | null;
  savedAt: number;
}> {
  const planRow = db
    .prepare('SELECT id, location_id, organization_unit_id, department_id, org_unit_id, created_by_user_id, payload_json FROM plans WHERE id = ?')
    .get(planId) as
    | {
        id: string;
        location_id: string;
        organization_unit_id: string;
        department_id: string | null;
        org_unit_id?: string | null;
        created_by_user_id: string;
        payload_json: string;
      }
    | undefined;
  if (!planRow) {
    throw new AppError(404, 'NOT_FOUND', `Plan "${planId}" not found.`);
  }
  const parsed = JSON.parse(planRow.payload_json) as AnyPlanRecord & { departmentId?: string; orgUnitId?: string };
  assertEntityScope(db, caller, {
    locationId: planRow.location_id,
    organizationUnitId: planRow.organization_unit_id,
    departmentId: parsed.departmentId ?? planRow.department_id,
    orgUnitId: parsed.orgUnitId ?? planRow.org_unit_id ?? planRow.department_id,
    createdByUserId: planRow.created_by_user_id,
    entityId: planId,
  });

  const rows = db
    .prepare('SELECT * FROM plan_revisions WHERE plan_id = ? ORDER BY version_number DESC')
    .all(planId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    planId: String(r.plan_id),
    versionNumber: Number(r.version_number),
    savedByUserId: String(r.saved_by_user_id),
    savedByName: String(r.saved_by_name),
    reason: String(r.reason),
    summarySnapshot: String(r.summary_snapshot),
    targetSnapshot: String(r.target_snapshot),
    payloadSnapshot: r.payload_snapshot_json ? (JSON.parse(String(r.payload_snapshot_json)) as AnyPlanRecord) : null,
    savedAt: Number(r.saved_at),
  }));
}

export function createPlanRevisionDraftServer(
  db: DatabaseSync,
  caller: UserAccount,
  sourcePlanId: string,
  reason = ''
): { tier: PlanScopeLevel; draftPlan: AnyPlanRecord } {
  const row = db
    .prepare('SELECT tier, payload_json, status, location_id, organization_unit_id, department_id, org_unit_id, created_by_user_id FROM plans WHERE id = ?')
    .get(sourcePlanId) as
    | {
        tier: 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
        payload_json: string;
        status: PlanningLifecycleStatus;
        location_id: string;
        organization_unit_id: string;
        department_id: string | null;
        org_unit_id?: string | null;
        created_by_user_id: string;
      }
    | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Source plan "${sourcePlanId}" not found.`);
  }

  const parsed = JSON.parse(row.payload_json) as AnyPlanRecord;
  const draft = createRevisionDraftFromApprovedPlan(parsed, caller, reason);
  const existingTarget = db.prepare('SELECT id FROM plans WHERE id = ?').get(draft.id) as { id: string } | undefined;
  if (existingTarget) {
    draft.id = `${draft.id}-${crypto.randomBytes(2).toString('hex')}`;
    draft.planCode = `${draft.planCode}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  }
  const saved = upsertPlan(db, caller, row.tier, draft);
  return { tier: row.tier, draftPlan: saved };
}

export function getPlanningConsolidationSummary(
  db: DatabaseSync,
  caller: UserAccount,
  departmentCode?: string
) {
  const allPlans = listPlans(db, caller);
  const filterCode = departmentCode && departmentCode !== 'ALL' ? departmentCode.trim().toUpperCase() : null;
  const scopedPlans = filterCode
    ? allPlans.filter((entry) => {
        const pDept = entry.plan.departmentCode || getDepartmentPlanningConfig(entry.plan.department)?.code;
        return pDept === filterCode;
      })
    : allPlans;

  const annualPlans = scopedPlans.filter((p) => p.tier === 'ANNUAL').map((p) => p.plan as AnnualPlan);
  const quarterlyPlans = scopedPlans.filter((p) => p.tier === 'QUARTERLY').map((p) => p.plan as QuarterlyPlan);
  const monthlyPlans = scopedPlans.filter((p) => p.tier === 'MONTHLY').map((p) => p.plan as MonthlyPlan);
  const weeklyPlans = scopedPlans.filter((p) => p.tier === 'WEEKLY').map((p) => p.plan as WeeklyPlan);
  const strategicPlans = scopedPlans.filter((p) => p.tier === 'STRATEGIC').map((p) => p.plan as StrategicPlan);

  return {
    departments: filterCode
      ? DEPARTMENT_PLANNING_CONFIGS.filter((d) => d.code === filterCode)
      : DEPARTMENT_PLANNING_CONFIGS,
    fieldContractCount: PLANNING_FIELD_CONTRACT_REGISTRY.length,
    fieldContract: PLANNING_FIELD_CONTRACT_REGISTRY,
    fieldContractGaps: PLANNING_FIELD_CONTRACT_GAPS,
    countsByTier: {
      STRATEGIC: strategicPlans.length,
      ANNUAL: annualPlans.length,
      QUARTERLY: quarterlyPlans.length,
      MONTHLY: monthlyPlans.length,
      WEEKLY: weeklyPlans.length,
    },
    reconciliation: reconcileFullPlanningHierarchy({
      annualPlans,
      quarterlyPlans,
      monthlyPlans,
      weeklyPlans,
    }),
  };
}

// ---------- Assignments / Tasks ----------

export function listAssignments(db: DatabaseSync, caller: UserAccount): TaskRecord[] {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const rows = db
    .prepare(
      'SELECT id, location_id, organization_unit_id, assignee_user_id, created_by_user_id, parent_activity_id, payload_json FROM assignments ORDER BY updated_at DESC'
    )
    .all() as Array<{
    id: string;
    location_id: string;
    organization_unit_id: string;
    assignee_user_id: string;
    created_by_user_id: string;
    parent_activity_id: string | null;
    payload_json: string;
  }>;
  return rows
    .filter((r) => {
      const parsed = JSON.parse(r.payload_json) as TaskRecord & { departmentId?: string; orgUnitId?: string };
      return isEntityWithinScope(
        db,
        caller,
        {
          locationId: r.location_id,
          organizationUnitId: r.organization_unit_id,
          departmentId: parsed.departmentId,
          orgUnitId: parsed.orgUnitId,
          assigneeUserId: r.assignee_user_id,
          createdByUserId: r.created_by_user_id,
          entityId: r.id,
          activityId: r.parent_activity_id,
        },
        scopeCtx
      );
    })
    .map((r) => JSON.parse(r.payload_json) as TaskRecord);
}

export function upsertAssignment(
  db: DatabaseSync,
  caller: UserAccount,
  task: TaskRecord,
  workflowCtx?: WorkflowExecutionContext
): TaskRecord {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const permActor = workflowCtx?.effectiveActor ?? caller;
  const existingRow = db.prepare('SELECT payload_json, version_number FROM assignments WHERE id = ?').get(task.id) as
    | { payload_json: string; version_number?: number }
    | undefined;
  const existing = existingRow ? (JSON.parse(existingRow.payload_json) as TaskRecord) : undefined;
  const isNew = !existing;
  const nextTaskVersion = isNew ? 1 : Number(existingRow?.version_number || 1) + 1;

  const guard = canMutateTaskRecord(permActor, task, isNew, existing, locations, enforceStrictLocationScope);
  if (!guard.allowed) {
    const code = guard.reason?.includes('Segregation')
      ? 'SOD_VIOLATION'
      : guard.reason?.includes('Geographic')
        ? 'SCOPE_VIOLATION'
        : 'FORBIDDEN';
    throw new AppError(403, code, guard.reason || 'Task operation denied.');
  }

  assertEntityScope(db, permActor, {
    locationId: task.locationId,
    organizationUnitId: task.organizationUnitId || permActor.organizationUnitId,
    assigneeUserId: task.assigneeUserId,
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    entityId: task.id,
    activityId: task.parentActivityId ?? null,
  });

  const now = Date.now();
  const stored: TaskRecord = {
    ...task,
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    createdAt: existing ? existing.createdAt : task.createdAt || now,
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO assignments (
        id, title, description, horizon, module, location_id, assignee_user_id,
        parent_plan_id, parent_activity_id, linked_record_id, due_date, priority, status,
        completion_pct, verification_status, return_reason, supervisor_comments, payload_json,
        organization_unit_id, created_by_user_id, approved_by_user_id, version_number, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, status = excluded.status, completion_pct = excluded.completion_pct,
        verification_status = excluded.verification_status, return_reason = excluded.return_reason,
        payload_json = excluded.payload_json, approved_by_user_id = excluded.approved_by_user_id,
        version_number = excluded.version_number, updated_at = excluded.updated_at`
    ).run(
      stored.id,
      stored.title,
      stored.description,
      stored.horizon,
      stored.module,
      stored.locationId,
      stored.assigneeUserId,
      stored.parentPlanId ?? null,
      stored.parentActivityId ?? null,
      stored.linkedRecordId ?? null,
      stored.dueDate,
      stored.priority,
      stored.status,
      stored.completionPct ?? null,
      stored.verificationStatus ?? null,
      stored.returnReason ?? null,
      stored.supervisorComments ?? null,
      JSON.stringify(stored),
      stored.organizationUnitId || caller.organizationUnitId,
      stored.createdByUserId,
      stored.approvedByUserId ?? null,
      nextTaskVersion,
      stored.createdAt,
      stored.updatedAt
    );

    const prevStatus = existing ? existing.status : 'NEW';
    const decisionName = existing && existing.status !== stored.status
      ? classifyWorkflowActionName(existing.status, stored.status)
      : isNew
        ? 'CREATE'
        : 'UPDATE';

    if (existing && existing.status !== stored.status) {
      recordUnifiedApproval(db, {
        entityType: 'TASK',
        entityId: stored.id,
        entityRevision: nextTaskVersion,
        fromStatus: existing.status,
        toStatus: stored.status,
        action: stored.status,
        decision: decisionName,
        justification: stored.returnReason || stored.supervisorComments || '',
        workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
        workflowVersion: ACTIVE_WORKFLOW_VERSION,
        onBehalfOfUserId: workflowCtx?.onBehalfOfUserId ?? null,
        delegationId: workflowCtx?.delegationId ?? null,
        scopeType: workflowCtx?.scopeType ?? caller.scopeType ?? null,
        actorUserId: caller.id,
        actorName: caller.name,
        actorRole: caller.roleCode,
        comment: stored.returnReason || stored.supervisorComments || `Task ${existing.status} -> ${stored.status}`,
        createdByUserId: stored.createdByUserId,
      });

      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: 'TASK',
        entityId: stored.id,
        entityCode: stored.horizon,
        entityTitle: stored.title,
        module: stored.module,
        confidentiality: 'PUBLIC_INTERNAL',
        fromStatus: existing.status,
        toStatus: stored.status,
        comment: stored.returnReason || stored.supervisorComments,
        targetRoute: 'tasks',
      });
    }

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: isNew ? 'TASK_CREATED' : existing && existing.status !== stored.status ? `TASK_TRANSITION_${stored.status}` : 'TASK_UPDATED',
      entityType: 'TASK',
      entityId: stored.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `${isNew ? 'Created' : 'Updated'} task "${stored.title}" (${stored.status})${workflowCtx?.delegationId ? ` [delegated via ${workflowCtx.delegationId} for ${workflowCtx.onBehalfOfUserName || workflowCtx.onBehalfOfUserId}]` : ''}.`,
      previousState: prevStatus,
      newState: stored.status,
      revisionNumber: nextTaskVersion,
      decision: decisionName,
      justification: stored.returnReason || stored.supervisorComments,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      requestId: workflowCtx?.requestId,
      idempotencyKey: workflowCtx?.idempotencyKey,
    });
    bumpServerRevision(db);
  });

  return stored;
}
