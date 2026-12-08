import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  DashboardReportingReconciliation,
  DashboardSummaryReadModel,
  ReportRevisionDto,
} from '../../src/lib/apiContracts.ts';
import {
  canAccessModule,
  canDeleteOperationalRecord,
  canMutateIndicatorRecord,
  canMutateOperationalRecord,
  canMutateStandardizedReport,
  canPerformReportingAction,
  canReadConfidential,
  canTransitionIndicatorRecord,
  canTransitionOperationalRecord,
  canTransitionReportStatus,
  getRoleProfile,
  isWithinUserScope,
} from '../../src/lib/permissions.ts';
import { getCanonicalActivityById } from '../../src/lib/planningEngine.ts';
import {
  DEPARTMENT_REPORTING_CONFIGS,
  REPORTING_FIELD_CONTRACT_GAPS,
  REPORTING_FIELD_CONTRACT_REGISTRY,
  buildReportingDashboardReconciliation,
  createAuthorizedReportRevisionDraft,
  createInstitutionalReportRevisionDraft,
  evaluateReportEvidenceCompleteness,
  getDepartmentReportingConfig,
} from '../../src/lib/reportingEngine.ts';
import type {
  AnnualPlan,
  ConfidentialityTier,
  IndicatorRecord,
  ModuleCode,
  MonitoringRecord,
  MonthlyPlan,
  O4Report,
  OperationalRecord,
  PerformanceIndicator,
  QuarterlyPlan,
  RecordVerificationStatus,
  Report,
  ReportLifecycleStatus,
  ReportReview,
  ReportingPeriod,
  StandardizedReportInstance,
  StrategicPlan,
  UserAccount,
  WeeklyPlan,
} from '../../src/types/bqqu';
import type { ReportingTier } from '../../src/types/standardizedReporting.ts';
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
  listAttachments,
  listAuditEvents,
  listUnifiedApprovals,
  recordUnifiedApproval,
  type WorkflowExecutionContext,
} from './evidenceAndGovernanceService.ts';
import {
  assertPeriodOpenForSubmission,
  listAssignments,
  listFiscalPeriods,
  listPlans,
} from './activityAndPlanningService.ts';

function mapPermissionsCode(reason?: string): 'SOD_VIOLATION' | 'SCOPE_VIOLATION' | 'CONFIDENTIALITY_VIOLATION' | 'FORBIDDEN' {
  if (!reason) return 'FORBIDDEN';
  if (reason.includes('Segregation of Duties') || reason.includes('creator') || reason.includes('preparer')) {
    return 'SOD_VIOLATION';
  }
  if (reason.includes('Geographic') || reason.includes('jurisdiction')) {
    return 'SCOPE_VIOLATION';
  }
  if (reason.includes('Confidentiality')) {
    return 'CONFIDENTIALITY_VIOLATION';
  }
  return 'FORBIDDEN';
}

// ---------- Implementation Records M01–M15 (SVC-08) ----------

export function listOperationalRecords(
  db: DatabaseSync,
  caller: UserAccount,
  filter?: { module?: string; status?: string; reportingPeriod?: string; locationId?: string }
): OperationalRecord[] {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filter?.module) {
    clauses.push('module = ?');
    params.push(filter.module);
  }
  if (filter?.status) {
    clauses.push('status = ?');
    params.push(filter.status);
  }
  if (filter?.reportingPeriod && filter.reportingPeriod !== 'ALL') {
    clauses.push('reporting_period = ?');
    params.push(filter.reportingPeriod);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT id, payload_json, module, confidentiality, location_id, organization_unit_id, department_id, created_by_user_id
       FROM implementation_records ${where} ORDER BY updated_at DESC`
    )
    .all(...params) as Array<{
    id: string;
    payload_json: string;
    module: ModuleCode;
    confidentiality: ConfidentialityTier;
    location_id: string;
    organization_unit_id: string;
    department_id: string | null;
    created_by_user_id: string;
  }>;

  const canM15 = getRoleProfile(caller.roleCode).canAccessM15Confidential;
  return rows
    .filter((r) => {
      if (!canReadConfidential(caller, r.confidentiality)) return false;
      if (r.module === 'M15' && !canM15) return false;
      if (filter?.locationId && r.location_id !== filter.locationId) return false;
      const parsed = JSON.parse(r.payload_json) as OperationalRecord & { departmentId?: string; orgUnitId?: string; activityId?: string; assigneeUserId?: string };
      return isEntityWithinScope(
        db,
        caller,
        {
          locationId: r.location_id,
          organizationUnitId: r.organization_unit_id,
          departmentId: parsed.departmentId ?? r.department_id,
          orgUnitId: parsed.orgUnitId ?? r.department_id,
          createdByUserId: r.created_by_user_id,
          assigneeUserId: parsed.assigneeUserId,
          entityId: r.id,
          activityId: parsed.activityId,
        },
        scopeCtx
      );
    })
    .map((r) => JSON.parse(r.payload_json) as OperationalRecord);
}

export function upsertOperationalRecord(
  db: DatabaseSync,
  caller: UserAccount,
  rec: OperationalRecord & {
    departmentId?: string;
    orgUnitId?: string;
    activityId?: string;
    periodOverrideReason?: string;
  },
  requestId?: string,
  idempotencyKey?: string
): OperationalRecord {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const normalized =
    rec.module === 'M15' ? { ...rec, confidentiality: 'CONFIDENTIAL_M15' as const } : rec;

  const existingRow = db
    .prepare('SELECT payload_json, department_id, organization_unit_id FROM implementation_records WHERE id = ?')
    .get(normalized.id) as
    | { payload_json: string; department_id: string | null; organization_unit_id: string }
    | undefined;
  const existing = existingRow
    ? (JSON.parse(existingRow.payload_json) as OperationalRecord & { departmentId?: string; orgUnitId?: string })
    : undefined;
  const isNew = !existing;

  const guard = canMutateOperationalRecord(
    caller,
    normalized,
    isNew,
    existing,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: isNew ? `PERMISSION_DENIED_CREATE_${normalized.module}` : `PERMISSION_DENIED_UPDATE_${normalized.module}`,
      entityType: 'RECORD',
      entityId: normalized.id,
      confidentiality: normalized.confidentiality,
      summary: guard.reason || 'Record mutation denied.',
      requestId,
      idempotencyKey,
    });
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Operational record mutation denied.');
  }

  const resolvedDeptId =
    normalized.departmentId !== undefined
      ? normalized.departmentId
      : existing?.departmentId ?? existingRow?.department_id ?? caller.departmentId ?? null;
  const resolvedOrgUnitId = normalized.orgUnitId ?? existing?.orgUnitId ?? caller.orgUnitId ?? resolvedDeptId;
  const fkDepartmentId = resolveLegacyDepartmentFk(db, resolvedDeptId);

  assertEntityScope(db, caller, {
    locationId: normalized.locationId,
    organizationUnitId: normalized.organizationUnitId || caller.organizationUnitId,
    departmentId: resolvedDeptId,
    orgUnitId: resolvedOrgUnitId,
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    entityId: normalized.id,
    activityId: normalized.activityId,
  });

  if (existing && existingRow) {
    assertEntityScope(db, caller, {
      locationId: existing.locationId,
      organizationUnitId: existingRow.organization_unit_id,
      departmentId: existing.departmentId ?? existingRow.department_id,
      orgUnitId: existing.orgUnitId ?? existingRow.department_id,
      createdByUserId: existing.createdByUserId,
      entityId: existing.id,
    });
  }

  assertPeriodOpenForSubmission(
    db,
    caller,
    normalized.reportingPeriod || '2026-Q4',
    normalized.periodOverrideReason
  );

  const now = Date.now();
  const stored: OperationalRecord & { departmentId?: string; orgUnitId?: string } = {
    ...normalized,
    ...(resolvedDeptId ? { departmentId: resolvedDeptId } : {}),
    ...(resolvedOrgUnitId ? { orgUnitId: resolvedOrgUnitId } : {}),
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    createdAt: existing ? existing.createdAt : normalized.createdAt || now,
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO implementation_records (
        id, module, reference_code, title, summary, status, confidentiality,
        location_id, region_id, zone_id, woreda_id, kebele_id, latitude, longitude,
        coordinate_source, quantity, unit, financial_amount_etb, reporting_period,
        department_id, encrypted_payload, is_sealed, payload_json, organization_unit_id,
        created_by_user_id, verified_by_user_id, approved_by_user_id, return_reason, version_number, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, summary = excluded.summary, status = excluded.status,
        location_id = excluded.location_id, quantity = excluded.quantity, unit = excluded.unit,
        financial_amount_etb = excluded.financial_amount_etb, reporting_period = excluded.reporting_period,
        department_id = COALESCE(excluded.department_id, implementation_records.department_id),
        encrypted_payload = excluded.encrypted_payload, payload_json = excluded.payload_json,
        verified_by_user_id = excluded.verified_by_user_id, approved_by_user_id = excluded.approved_by_user_id,
        return_reason = excluded.return_reason, version_number = implementation_records.version_number + 1, updated_at = excluded.updated_at`
    ).run(
      stored.id,
      stored.module,
      stored.referenceCode,
      stored.title,
      stored.summary,
      stored.status,
      stored.confidentiality,
      stored.locationId,
      stored.regionId ?? null,
      stored.zoneId ?? null,
      stored.woredaId ?? null,
      stored.kebeleId ?? null,
      stored.latitude ?? null,
      stored.longitude ?? null,
      stored.coordinateSource ?? null,
      stored.quantity ?? null,
      stored.unit ?? null,
      stored.financialAmountEtb ?? null,
      stored.reportingPeriod || '2026-Q4',
      fkDepartmentId,
      stored.encryptedPayload ?? null,
      0,
      JSON.stringify(stored),
      stored.organizationUnitId || caller.organizationUnitId,
      stored.createdByUserId,
      stored.verifiedByUserId ?? null,
      stored.approvedByUserId ?? null,
      stored.returnReason ?? null,
      stored.createdAt,
      stored.updatedAt
    );

    const currentVerRow = db.prepare('SELECT version_number FROM implementation_records WHERE id = ?').get(stored.id) as
      | { version_number: number }
      | undefined;
    const revNum = Number(currentVerRow?.version_number || 1);
    const prevRecStatus = existing ? existing.status : 'NEW';
    const recDecision = existing && existing.status !== stored.status
      ? classifyWorkflowActionName(existing.status, stored.status)
      : isNew
        ? 'CREATE'
        : 'UPDATE';

    if (existing && existing.status !== stored.status) {
      recordUnifiedApproval(db, {
        entityType: 'RECORD',
        entityId: stored.id,
        entityRevision: revNum,
        fromStatus: existing.status,
        toStatus: stored.status,
        action: stored.status,
        decision: recDecision,
        justification: stored.returnReason || '',
        workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
        workflowVersion: ACTIVE_WORKFLOW_VERSION,
        actorUserId: caller.id,
        actorName: caller.name,
        actorRole: caller.roleCode,
        comment: stored.returnReason || `Record ${existing.status} -> ${stored.status}`,
        createdByUserId: stored.createdByUserId,
      });
      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: stored.module === 'M15' ? 'M15_CASE' : 'RECORD',
        entityId: stored.id,
        entityCode: stored.referenceCode,
        entityTitle: stored.title,
        module: stored.module,
        confidentiality: stored.confidentiality,
        fromStatus: existing.status,
        toStatus: stored.status,
        comment: stored.returnReason,
      });
    } else if (isNew && stored.status === 'SUBMITTED') {
      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: stored.module === 'M15' ? 'M15_CASE' : 'RECORD',
        entityId: stored.id,
        entityCode: stored.referenceCode,
        entityTitle: stored.title,
        module: stored.module,
        confidentiality: stored.confidentiality,
        fromStatus: 'DRAFT',
        toStatus: 'SUBMITTED',
      });
    }

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: isNew ? `CREATE_${stored.module}` : existing && existing.status !== stored.status ? `TRANSITION_${stored.module}_${stored.status}` : `UPDATE_${stored.module}`,
      entityType: 'RECORD',
      entityId: stored.id,
      confidentiality: stored.confidentiality,
      summary: `${isNew ? 'Created' : 'Updated'} ${stored.referenceCode} (${stored.module === 'M15' ? 'Confidential M15 Case' : stored.title}).`,
      previousState: prevRecStatus,
      newState: stored.status,
      revisionNumber: revNum,
      decision: recDecision,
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

export function transitionOperationalRecord(
  db: DatabaseSync,
  caller: UserAccount,
  recordId: string,
  nextStatus: RecordVerificationStatus,
  reason = '',
  workflowCtx?: WorkflowExecutionContext
): OperationalRecord {
  const permActor = workflowCtx?.effectiveActor ?? caller;
  const row = db
    .prepare('SELECT payload_json, department_id, organization_unit_id, version_number FROM implementation_records WHERE id = ?')
    .get(recordId) as
    | { payload_json: string; department_id: string | null; organization_unit_id: string; version_number?: number }
    | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Operational record "${recordId}" not found.`);
  }
  const existing = JSON.parse(row.payload_json) as OperationalRecord & { departmentId?: string; orgUnitId?: string };
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);

  const guard = canTransitionOperationalRecord(
    permActor,
    existing,
    nextStatus,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Record transition denied.');
  }
  assertEntityScope(db, permActor, {
    locationId: existing.locationId,
    organizationUnitId: row.organization_unit_id,
    departmentId: existing.departmentId ?? row.department_id,
    orgUnitId: existing.orgUnitId ?? row.department_id,
    createdByUserId: existing.createdByUserId,
    entityId: recordId,
  });
  if ((nextStatus === 'RETURNED' || nextStatus === 'REJECTED') && !reason.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Returning or rejecting a record requires a reason.');
  }

  const now = Date.now();
  const nextVer = Number(row.version_number || 1) + 1;
  const updated: OperationalRecord = {
    ...existing,
    status: nextStatus,
    verifiedByUserId: nextStatus === 'VERIFIED' ? caller.id : existing.verifiedByUserId,
    approvedByUserId: nextStatus === 'APPROVED' ? caller.id : existing.approvedByUserId,
    returnReason: nextStatus === 'RETURNED' || nextStatus === 'REJECTED' ? reason.trim() : existing.returnReason,
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE implementation_records SET
        status = ?, verified_by_user_id = ?, approved_by_user_id = ?, return_reason = ?, payload_json = ?, version_number = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      updated.status,
      updated.verifiedByUserId ?? null,
      updated.approvedByUserId ?? null,
      updated.returnReason ?? null,
      JSON.stringify(updated),
      nextVer,
      now,
      recordId
    );

    const decision = classifyWorkflowActionName(existing.status, nextStatus);
    recordUnifiedApproval(db, {
      entityType: 'RECORD',
      entityId: recordId,
      entityRevision: nextVer,
      fromStatus: existing.status,
      toStatus: nextStatus,
      action: nextStatus,
      decision,
      justification: reason.trim(),
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      onBehalfOfUserId: workflowCtx?.onBehalfOfUserId ?? null,
      delegationId: workflowCtx?.delegationId ?? null,
      scopeType: workflowCtx?.scopeType ?? caller.scopeType ?? null,
      actorUserId: caller.id,
      actorName: caller.name,
      actorRole: caller.roleCode,
      comment: reason || `Record ${existing.status} -> ${nextStatus}`,
      createdByUserId: existing.createdByUserId,
    });

    emitWorkflowNotification(db, {
      actor: caller,
      entityKind: existing.module === 'M15' ? 'M15_CASE' : 'RECORD',
      entityId: recordId,
      entityCode: existing.referenceCode,
      entityTitle: existing.title,
      module: existing.module,
      confidentiality: existing.confidentiality,
      fromStatus: existing.status,
      toStatus: nextStatus,
      comment: reason.trim() || undefined,
    });

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: `TRANSITION_${existing.module}_${nextStatus}`,
      entityType: 'RECORD',
      entityId: recordId,
      confidentiality: existing.confidentiality,
      summary: `${existing.referenceCode} transitioned ${existing.status} -> ${nextStatus}${workflowCtx?.delegationId ? ` [delegated via ${workflowCtx.delegationId} for ${workflowCtx.onBehalfOfUserName || workflowCtx.onBehalfOfUserId}]` : ''}.`,
      previousState: existing.status,
      newState: nextStatus,
      revisionNumber: nextVer,
      decision,
      justification: reason.trim() || undefined,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      requestId: workflowCtx?.requestId,
      idempotencyKey: workflowCtx?.idempotencyKey,
    });
    bumpServerRevision(db);
  });

  return updated;
}

export function deleteOperationalRecord(db: DatabaseSync, caller: UserAccount, recordId: string): { deletedId: string } {
  const row = db
    .prepare('SELECT payload_json, department_id, organization_unit_id FROM implementation_records WHERE id = ?')
    .get(recordId) as
    | { payload_json: string; department_id: string | null; organization_unit_id: string }
    | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Operational record "${recordId}" not found.`);
  }
  const existing = JSON.parse(row.payload_json) as OperationalRecord & { departmentId?: string; orgUnitId?: string };
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const guard = canDeleteOperationalRecord(caller, existing, locations, enforceStrictLocationScope);
  if (!guard.allowed) {
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Record deletion denied.');
  }
  assertEntityScope(db, caller, {
    locationId: existing.locationId,
    organizationUnitId: row.organization_unit_id,
    departmentId: existing.departmentId ?? row.department_id,
    orgUnitId: existing.orgUnitId ?? row.department_id,
    createdByUserId: existing.createdByUserId,
    entityId: recordId,
  });
  runInTransaction(db, () => {
    db.prepare('DELETE FROM implementation_records WHERE id = ?').run(recordId);
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: `DELETE_${existing.module}`,
      entityType: 'RECORD',
      entityId: recordId,
      confidentiality: existing.confidentiality,
      summary: `Deleted record ${existing.referenceCode}.`,
    });
    bumpServerRevision(db);
  });
  return { deletedId: recordId };
}

// ---------- M14 Indicators & Monitoring Observations ----------

export function listIndicators(db: DatabaseSync, caller: UserAccount): IndicatorRecord[] {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const rows = db
    .prepare(
      'SELECT id, payload_json, module, location_id, organization_unit_id, department_id, created_by_user_id FROM indicators ORDER BY updated_at DESC'
    )
    .all() as Array<{
    id: string;
    payload_json: string;
    module: ModuleCode;
    location_id: string;
    organization_unit_id: string;
    department_id: string | null;
    created_by_user_id: string;
  }>;
  return rows
    .filter((r) => {
      const parsed = JSON.parse(r.payload_json) as IndicatorRecord & { departmentId?: string; orgUnitId?: string };
      return (
        canAccessModule(caller, r.module) &&
        isEntityWithinScope(
          db,
          caller,
          {
            locationId: r.location_id,
            organizationUnitId: r.organization_unit_id,
            departmentId: parsed.departmentId ?? r.department_id,
            orgUnitId: parsed.orgUnitId ?? r.department_id,
            createdByUserId: r.created_by_user_id,
            entityId: r.id,
          },
          scopeCtx
        )
      );
    })
    .map((r) => JSON.parse(r.payload_json) as IndicatorRecord);
}

export function upsertIndicator(
  db: DatabaseSync,
  caller: UserAccount,
  ind: IndicatorRecord & { departmentId?: string; orgUnitId?: string }
): IndicatorRecord {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const guard = canMutateIndicatorRecord(caller, ind, locations, enforceStrictLocationScope);
  if (!guard.allowed) {
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Indicator mutation denied.');
  }

  assertEntityScope(db, caller, {
    locationId: ind.locationId,
    organizationUnitId: ind.organizationUnitId || caller.organizationUnitId,
    departmentId: ind.departmentId ?? caller.departmentId ?? null,
    orgUnitId: ind.orgUnitId ?? caller.orgUnitId ?? null,
    createdByUserId: caller.id,
    entityId: ind.id,
  });

  const existingRow = db.prepare('SELECT payload_json FROM indicators WHERE id = ?').get(ind.id) as
    | { payload_json: string }
    | undefined;
  const existing = existingRow ? (JSON.parse(existingRow.payload_json) as IndicatorRecord) : undefined;
  if (existing?.formulaLocked && existing.formula !== ind.formula && caller.roleCode !== 'ADMIN') {
    throw new AppError(403, 'FORBIDDEN', 'KPI formula is locked post-verification; only ADMIN may modify.');
  }

  const now = Date.now();
  const stored: IndicatorRecord = {
    ...ind,
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    createdAt: existing ? existing.createdAt : ind.createdAt || now,
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO indicators (
        id, code, name, module, location_id, reporting_period, unit,
        baseline, target, actual, formula, formula_locked, evidence_ref, status, return_reason,
        payload_json, organization_unit_id, created_by_user_id, verified_by_user_id, approved_by_user_id, version_number, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, target = excluded.target, actual = excluded.actual,
        formula = excluded.formula, formula_locked = excluded.formula_locked, status = excluded.status,
        payload_json = excluded.payload_json, version_number = indicators.version_number + 1, updated_at = excluded.updated_at`
    ).run(
      stored.id, stored.code, stored.name, stored.module, stored.locationId, stored.reportingPeriod, stored.unit,
      stored.baseline, stored.target, stored.actual, stored.formula, stored.formulaLocked ? 1 : 0,
      stored.evidenceRef ?? null, stored.status, stored.returnReason ?? null, JSON.stringify(stored),
      stored.organizationUnitId || caller.organizationUnitId, stored.createdByUserId,
      stored.verifiedByUserId ?? null, stored.approvedByUserId ?? null, stored.createdAt, stored.updatedAt
    );

    const indVerRow = db.prepare('SELECT version_number FROM indicators WHERE id = ?').get(stored.id) as
      | { version_number?: number }
      | undefined;
    const indRev = Number(indVerRow?.version_number || 1);

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: existing ? 'INDICATOR_UPDATED' : 'INDICATOR_CREATED',
      entityType: 'INDICATOR',
      entityId: stored.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `${existing ? 'Updated' : 'Created'} indicator ${stored.code} (${stored.actual}/${stored.target} ${stored.unit}).`,
      previousState: existing ? existing.status : 'NEW',
      newState: stored.status,
      revisionNumber: indRev,
      decision: existing ? 'UPDATE' : 'CREATE',
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
    });
    bumpServerRevision(db);
  });

  return stored;
}

export function transitionIndicator(
  db: DatabaseSync,
  caller: UserAccount,
  indicatorId: string,
  nextStatus: RecordVerificationStatus,
  reason = '',
  workflowCtx?: WorkflowExecutionContext
): IndicatorRecord {
  const permActor = workflowCtx?.effectiveActor ?? caller;
  const row = db.prepare('SELECT payload_json, version_number FROM indicators WHERE id = ?').get(indicatorId) as
    | { payload_json: string; version_number?: number }
    | undefined;
  if (!row) throw new AppError(404, 'NOT_FOUND', `Indicator "${indicatorId}" not found.`);

  const existing = JSON.parse(row.payload_json) as IndicatorRecord & {
    departmentId?: string;
    orgUnitId?: string;
  };
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const guard = canTransitionIndicatorRecord(permActor, existing, nextStatus, locations, enforceStrictLocationScope);
  if (!guard.allowed) {
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Indicator transition denied.');
  }
  assertEntityScope(db, permActor, {
    locationId: existing.locationId,
    organizationUnitId: existing.organizationUnitId,
    departmentId: existing.departmentId,
    orgUnitId: existing.orgUnitId ?? existing.departmentId,
    createdByUserId: existing.createdByUserId,
    entityId: indicatorId,
  });

  if ((nextStatus === 'RETURNED' || nextStatus === 'REJECTED') && !reason.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Returning or rejecting an indicator requires a reason.');
  }

  const now = Date.now();
  const nextVer = Number(row.version_number || 1) + 1;
  const updated: IndicatorRecord = {
    ...existing,
    status: nextStatus,
    formulaLocked: nextStatus === 'VERIFIED' || nextStatus === 'APPROVED' ? true : existing.formulaLocked,
    verifiedByUserId: nextStatus === 'VERIFIED' ? caller.id : existing.verifiedByUserId,
    approvedByUserId: nextStatus === 'APPROVED' ? caller.id : existing.approvedByUserId,
    returnReason: nextStatus === 'RETURNED' || nextStatus === 'REJECTED' ? reason.trim() : existing.returnReason,
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE indicators SET status = ?, formula_locked = ?, verified_by_user_id = ?, approved_by_user_id = ?, return_reason = ?, payload_json = ?, version_number = ?, updated_at = ? WHERE id = ?`
    ).run(
      updated.status, updated.formulaLocked ? 1 : 0, updated.verifiedByUserId ?? null,
      updated.approvedByUserId ?? null, updated.returnReason ?? null, JSON.stringify(updated), nextVer, now, indicatorId
    );
    const decision = classifyWorkflowActionName(existing.status, nextStatus);
    recordUnifiedApproval(db, {
      entityType: 'INDICATOR',
      entityId: indicatorId,
      entityRevision: nextVer,
      fromStatus: existing.status,
      toStatus: nextStatus,
      action: nextStatus,
      decision,
      justification: reason.trim(),
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      onBehalfOfUserId: workflowCtx?.onBehalfOfUserId ?? null,
      delegationId: workflowCtx?.delegationId ?? null,
      scopeType: workflowCtx?.scopeType ?? caller.scopeType ?? null,
      actorUserId: caller.id,
      actorName: caller.name,
      actorRole: caller.roleCode,
      comment: reason || `Indicator ${existing.status} -> ${nextStatus}`,
      createdByUserId: existing.createdByUserId,
    });
    emitWorkflowNotification(db, {
      actor: caller,
      entityKind: 'INDICATOR',
      entityId: indicatorId,
      entityCode: existing.code,
      entityTitle: existing.name,
      module: existing.module,
      confidentiality: 'PUBLIC_INTERNAL',
      fromStatus: existing.status,
      toStatus: nextStatus,
      comment: reason.trim() || undefined,
      targetRoute: 'm14',
    });
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: `INDICATOR_TRANSITION_${nextStatus}`,
      entityType: 'INDICATOR',
      entityId: indicatorId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Indicator ${existing.code} transitioned ${existing.status} -> ${nextStatus}${workflowCtx?.delegationId ? ` [delegated via ${workflowCtx.delegationId} for ${workflowCtx.onBehalfOfUserName || workflowCtx.onBehalfOfUserId}]` : ''}.`,
      previousState: existing.status,
      newState: nextStatus,
      revisionNumber: nextVer,
      decision,
      justification: reason.trim() || undefined,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      requestId: workflowCtx?.requestId,
      idempotencyKey: workflowCtx?.idempotencyKey,
    });
    bumpServerRevision(db);
  });

  return updated;
}

export function listMonitoringObservations(db: DatabaseSync, caller: UserAccount): MonitoringRecord[] {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const rows = db
    .prepare('SELECT id, location_id, monitored_by_user_id, payload_json FROM monitoring_observations ORDER BY updated_at DESC')
    .all() as Array<{ id: string; location_id: string; monitored_by_user_id: string; payload_json: string }>;
  return rows
    .filter((r) => {
      const parsed = JSON.parse(r.payload_json) as MonitoringRecord & { departmentId?: string; orgUnitId?: string };
      return isEntityWithinScope(
        db,
        caller,
        {
          locationId: r.location_id,
          departmentId: parsed.departmentId,
          orgUnitId: parsed.orgUnitId ?? parsed.departmentId,
          createdByUserId: r.monitored_by_user_id,
          entityId: parsed.planId || r.id,
        },
        scopeCtx
      );
    })
    .map((r) => JSON.parse(r.payload_json) as MonitoringRecord);
}

export function upsertMonitoringObservation(
  db: DatabaseSync,
  caller: UserAccount,
  obs: MonitoringRecord & { departmentId?: string; orgUnitId?: string }
): MonitoringRecord {
  assertLocationScope(db, caller, obs.locationId);
  assertEntityScope(db, caller, {
    locationId: obs.locationId,
    departmentId: obs.departmentId ?? caller.departmentId ?? null,
    orgUnitId: obs.orgUnitId ?? caller.orgUnitId ?? null,
    createdByUserId: caller.id,
    entityId: obs.planId || obs.id,
  });
  if (!getRoleProfile(caller.roleCode).planningReporting.update_implementation_progress) {
    throw new AppError(403, 'FORBIDDEN', 'Role cannot record implementation monitoring observations.');
  }
  const now = Date.now();
  const stored: MonitoringRecord = {
    ...obs,
    monitoredByUserId: caller.id,
    updatedAt: now,
    createdAt: obs.createdAt || now,
  };
  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO monitoring_observations (
        id, plan_id, plan_level, activity_id, location_id, module, monitoring_date, reporting_period,
        planned_qty, actual_qty, unit, planned_budget_etb, actual_expenditure_etb, expenditure_ledger_available,
        field_observations, bottlenecks, verification_status, monitored_by_user_id, verified_by_user_id,
        payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        actual_qty = excluded.actual_qty, actual_expenditure_etb = excluded.actual_expenditure_etb,
        field_observations = excluded.field_observations, bottlenecks = excluded.bottlenecks,
        verification_status = excluded.verification_status, payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`
    ).run(
      stored.id, stored.planId, stored.planLevel, stored.activityId ?? null, stored.locationId,
      stored.module, stored.monitoringDate, stored.reportingPeriod, stored.plannedQty ?? null,
      stored.actualQty ?? null, stored.unit, stored.plannedBudgetEtb ?? null,
      stored.actualExpenditureEtb ?? null, stored.expenditureLedgerAvailable ? 1 : 0,
      stored.fieldObservations, stored.bottlenecks, stored.verificationStatus, stored.monitoredByUserId,
      stored.verifiedByUserId ?? null, JSON.stringify(stored), stored.createdAt, stored.updatedAt
    );
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'MONITORING_OBSERVATION_SAVED',
      entityType: 'PLAN',
      entityId: stored.planId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Logged monitoring checkpoint ${stored.id} for plan ${stored.planId}.`,
    });
    bumpServerRevision(db);
  });
  return stored;
}

// ---------- Reports (Standardized, Institutional, O4) & Conflict Guard (SVC-09) ----------

export type ReportKind = 'STANDARDIZED' | 'INSTITUTIONAL' | 'O4';

export interface ReportFilterOptions {
  departmentCode?: string;
  reportingTier?: string;
  reportingPeriodId?: string;
}

function summarizeReportForRevision(kind: ReportKind, obj: StandardizedReportInstance | Report | O4Report): string {
  if (kind === 'STANDARDIZED') {
    const sr = obj as StandardizedReportInstance;
    return `${sr.reportCode} [${sr.category}] (${sr.status}) · Dept ${sr.departmentCode || sr.header?.departmentOrProcess || 'N/A'} · Entries ${(sr.contextualEntries || []).length}`;
  }
  if (kind === 'O4') {
    const o4 = obj as O4Report;
    return `${o4.o4ReportCode} [O4] (${o4.status}) · ${o4.title}`;
  }
  const inst = obj as Report;
  return `${inst.reportCode} [${inst.category}] (${inst.status}) · ${inst.title}`;
}

export function listReportsByKind<T = StandardizedReportInstance | Report | O4Report>(
  db: DatabaseSync,
  caller: UserAccount,
  kind?: ReportKind,
  filters?: ReportFilterOptions
): T[] {
  const profile = getRoleProfile(caller.roleCode);
  if (!profile.planningReporting.view_reports) {
    throw new AppError(403, 'FORBIDDEN', `Role ${profile.label} lacks report viewing permission.`);
  }
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const rows = (
    kind
      ? db
          .prepare(
            `SELECT id, body_json, confidentiality, module_scope, location_id, organization_unit_id, created_by_user_id,
                    department_code, reporting_tier, reporting_period_id
             FROM reports WHERE report_kind = ? ORDER BY updated_at DESC`
          )
          .all(kind)
      : db
          .prepare(
            `SELECT id, body_json, confidentiality, module_scope, location_id, organization_unit_id, created_by_user_id,
                    department_code, reporting_tier, reporting_period_id
             FROM reports ORDER BY updated_at DESC`
          )
          .all()
  ) as Array<{
    id: string;
    body_json: string;
    confidentiality: ConfidentialityTier;
    module_scope: string;
    location_id: string;
    organization_unit_id: string;
    created_by_user_id: string;
    department_code?: string | null;
    reporting_tier?: string | null;
    reporting_period_id: string;
  }>;

  const filterDept = filters?.departmentCode && filters.departmentCode !== 'ALL' ? filters.departmentCode.trim().toUpperCase() : null;
  const filterTier = filters?.reportingTier && filters.reportingTier !== 'ALL' ? filters.reportingTier.trim().toUpperCase() : null;
  const filterPeriod = filters?.reportingPeriodId && filters.reportingPeriodId !== 'ALL' ? filters.reportingPeriodId.trim() : null;

  return rows
    .filter((r) => {
      if (!canReadConfidential(caller, r.confidentiality)) return false;
      if (r.module_scope === 'M15' && !profile.canAccessM15Confidential) return false;
      const parsed = JSON.parse(r.body_json) as {
        departmentId?: string;
        orgUnitId?: string;
        departmentCode?: string;
        reportingTier?: string;
        reportingPeriodId?: string;
      };
      if (filterPeriod && (parsed.reportingPeriodId || r.reporting_period_id) !== filterPeriod) return false;
      if (filterTier && (parsed.reportingTier || r.reporting_tier || '').toUpperCase() !== filterTier) return false;
      if (filterDept && (parsed.departmentCode || r.department_code || '').toUpperCase() !== filterDept) return false;
      return isEntityWithinScope(
        db,
        caller,
        {
          locationId: r.location_id,
          organizationUnitId: r.organization_unit_id,
          departmentId: parsed.departmentId,
          orgUnitId: parsed.orgUnitId ?? parsed.departmentId,
          createdByUserId: r.created_by_user_id,
          entityId: r.id,
        },
        scopeCtx
      );
    })
    .map((r) => JSON.parse(r.body_json) as T);
}

export function saveReportServer(
  db: DatabaseSync,
  caller: UserAccount,
  kind: ReportKind,
  payload: (StandardizedReportInstance | Report | O4Report) & {
    departmentId?: string;
    orgUnitId?: string;
    departmentCode?: string;
    canonicalActivityId?: string;
    subactivityId?: string;
    approvedPlanId?: string;
    reportingTier?: ReportingTier;
    revisionOfReportId?: string;
    periodOverrideReason?: string;
  }
): StandardizedReportInstance | Report | O4Report {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const id = payload.id;
  const existingRow = db.prepare('SELECT * FROM reports WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  const isNew = !existingRow;

  const repLocation = payload.locationId;
  const repConf = payload.confidentiality;
  const repStatus = payload.status;
  const existingMeta = existingRow
    ? {
        id,
        locationId: String(existingRow.location_id),
        confidentiality: existingRow.confidentiality as ConfidentialityTier,
        status: existingRow.status as ReportLifecycleStatus,
        createdByUserId: String(existingRow.created_by_user_id),
      }
    : undefined;

  if (
    existingMeta &&
    (existingMeta.status === 'APPROVED' || existingMeta.status === 'ARCHIVED')
  ) {
    throw new AppError(
      409,
      'REPORT_IMMUTABLE',
      `Approved/Archived report "${id}" is locked and immutable. Create an authorized revision draft instead.`
    );
  }

  const guard = canMutateStandardizedReport(
    caller,
    {
      id,
      locationId: repLocation,
      confidentiality: repConf,
      status: repStatus,
      createdByUserId: existingMeta?.createdByUserId || caller.id,
    },
    isNew,
    existingMeta,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Report mutation denied.');
  }

  if (payload.departmentCode && !getDepartmentReportingConfig(payload.departmentCode)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Unknown institutional department code "${payload.departmentCode}". Expected D01–D18.`
    );
  }
  if (payload.canonicalActivityId && !getCanonicalActivityById(payload.canonicalActivityId)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Unknown canonical activity ID "${payload.canonicalActivityId}".`
    );
  }
  if (payload.approvedPlanId) {
    const planExists = db.prepare('SELECT id FROM plans WHERE id = ?').get(payload.approvedPlanId) as
      | { id: string }
      | undefined;
    if (!planExists) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Linked approvedPlanId "${payload.approvedPlanId}" was not found in the authoritative plan registry.`
      );
    }
  }

  const resolvedDeptName =
    kind === 'STANDARDIZED'
      ? (payload as StandardizedReportInstance).header?.departmentOrProcess || 'Regional Reporting'
      : (payload as Report | O4Report).department || 'Regional Reporting';
  const matchedDeptCfg = getDepartmentReportingConfig(payload.departmentCode || resolvedDeptName);
  const resolvedDeptCode = payload.departmentCode || matchedDeptCfg?.code || (existingRow?.department_code as string | null) || null;
  const resolvedOrgUnitId =
    payload.orgUnitId ?? matchedDeptCfg?.orgUnitId ?? caller.orgUnitId ?? (existingRow?.org_unit_id as string | null) ?? null;
  const resolvedTier: ReportingTier =
    payload.reportingTier ||
    (kind === 'STANDARDIZED' && (payload as StandardizedReportInstance).header?.reportingMonth ? 'MONTHLY' : 'QUARTERLY');

  assertEntityScope(db, caller, {
    locationId: repLocation,
    organizationUnitId: payload.organizationUnitId || caller.organizationUnitId,
    departmentId: payload.departmentId ?? caller.departmentId ?? null,
    orgUnitId: resolvedOrgUnitId,
    createdByUserId: existingMeta?.createdByUserId || caller.id,
    entityId: id,
  });

  assertPeriodOpenForSubmission(
    db,
    caller,
    payload.reportingPeriodId,
    payload.periodOverrideReason
  );

  const category =
    kind === 'STANDARDIZED'
      ? (payload as StandardizedReportInstance).category
      : kind === 'O4'
        ? 'O4_DYNAMIC'
        : (payload as Report).category;

  const periodId = payload.reportingPeriodId;

  // Duplicate approved conflict check (even before DB partial unique index triggers)
  if (repStatus === 'APPROVED') {
    const dup = db
      .prepare(
        `SELECT id, report_code FROM reports
         WHERE report_kind = ? AND category = ? AND location_id = ? AND reporting_period_id = ? AND status = 'APPROVED' AND id != ?`
      )
      .get(kind, category, repLocation, periodId, id) as { id: string; report_code: string } | undefined;

    if (dup) {
      throw new AppError(
        409,
        'DUPLICATE_REPORT_CONFLICT',
        `An APPROVED ${kind}/${category} report (${dup.report_code}) already exists for location "${repLocation}" and period "${periodId}".`
      );
    }
  }

  // Quality gate block if trying to approve an explicitly blocked integrity audit or incomplete draft
  if (repStatus === 'APPROVED' && kind === 'STANDARDIZED') {
    const sr = payload as StandardizedReportInstance & {
      integrityAudit?: { blockedFromApproval?: boolean; summary?: string };
    };
    const blockedErrors = (sr.lastIntegrityAudit?.errorCount ?? 0) > 0;
    if (blockedErrors || sr.integrityAudit?.blockedFromApproval) {
      throw new AppError(
        422,
        'QUALITY_GATE_BLOCKED',
        `Report integrity gate blocked approval: ${sr.integrityAudit?.summary || 'Resolve critical data quality flags first.'}`
      );
    }
  }

  const now = Date.now();
  const reportCode =
    kind === 'STANDARDIZED'
      ? (payload as StandardizedReportInstance).reportCode ||
        (payload as StandardizedReportInstance).header?.referenceNumber ||
        id
      : kind === 'O4'
        ? (payload as O4Report).o4ReportCode
        : (payload as Report).reportCode;
  const title =
    kind === 'STANDARDIZED'
      ? (payload as StandardizedReportInstance).header?.reportTitle || reportCode
      : (payload as Report | O4Report).title;
  const templateId =
    kind === 'STANDARDIZED'
      ? (payload as StandardizedReportInstance).templateId
      : kind === 'O4'
        ? (payload as O4Report).o4TemplateId
        : (payload as Report).templateId;
  const templateVersion =
    kind === 'STANDARDIZED'
      ? (payload as StandardizedReportInstance).templateVersion
      : kind === 'O4'
        ? (payload as O4Report).o4TemplateVersion
        : (payload as Report).templateVersion;
  const moduleScope =
    kind === 'INSTITUTIONAL' ? (payload as Report).moduleScope : 'ALL';

  const linkedAtts = listAttachments(db, caller, { entityId: id });
  const srExtras = payload as Partial<StandardizedReportInstance>;
  const evidenceCompleteness = evaluateReportEvidenceCompleteness(
    {
      id,
      status: repStatus,
      attachments: srExtras.attachments,
      reviews: srExtras.reviews,
      contextualEntries: srExtras.contextualEntries,
    },
    linkedAtts
  );

  const nextVersionNumber = existingRow ? Number(existingRow.version_number) + 1 : 1;
  const resolvedRevisionNumber =
    typeof (payload as Partial<StandardizedReportInstance>).revisionNumber === 'number'
      ? (payload as Partial<StandardizedReportInstance>).revisionNumber!
      : nextVersionNumber;
  const stored = {
    ...payload,
    ...(resolvedDeptCode ? { departmentCode: resolvedDeptCode } : {}),
    ...(resolvedOrgUnitId ? { orgUnitId: resolvedOrgUnitId } : {}),
    reportingTier: resolvedTier,
    ...(kind === 'STANDARDIZED'
      ? { evidenceCompletenessSummary: evidenceCompleteness, revisionNumber: resolvedRevisionNumber }
      : {}),
    createdByUserId: existingMeta ? existingMeta.createdByUserId : caller.id,
    createdAt: existingRow ? Number(existingRow.created_at) : payload.createdAt || now,
    updatedAt: now,
  };

  const candidateOrgId = stored.organizationUnitId || caller.organizationUnitId || 'org-oromia-bqqu';
  const orgRowExists = db.prepare('SELECT id FROM organizations WHERE id = ?').get(candidateOrgId) as
    | { id: string }
    | undefined;
  const fallbackOrgRow = !orgRowExists
    ? (db.prepare('SELECT id FROM organizations LIMIT 1').get() as { id: string } | undefined)
    : undefined;
  const fkOrganizationUnitId = orgRowExists?.id || fallbackOrgRow?.id || caller.organizationUnitId;

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO reports (
        id, report_kind, report_code, category, title, template_id, template_version, module_scope,
        reporting_period_id, reporting_period_label, location_id, department_name, confidentiality, status,
        version_number, header_json, body_json, integrity_audit_json, organization_unit_id,
        created_by_user_id, reviewed_by_user_id, approved_by_user_id, return_reason,
        department_code, org_unit_id, canonical_activity_id, subactivity_id, approved_plan_id,
        reporting_tier, revision_of_report_id, evidence_completeness_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, status = excluded.status, version_number = reports.version_number + 1,
        header_json = excluded.header_json, body_json = excluded.body_json,
        integrity_audit_json = excluded.integrity_audit_json,
        approved_by_user_id = excluded.approved_by_user_id, return_reason = excluded.return_reason,
        department_code = COALESCE(excluded.department_code, reports.department_code),
        org_unit_id = COALESCE(excluded.org_unit_id, reports.org_unit_id),
        canonical_activity_id = COALESCE(excluded.canonical_activity_id, reports.canonical_activity_id),
        subactivity_id = COALESCE(excluded.subactivity_id, reports.subactivity_id),
        approved_plan_id = COALESCE(excluded.approved_plan_id, reports.approved_plan_id),
        reporting_tier = COALESCE(excluded.reporting_tier, reports.reporting_tier),
        revision_of_report_id = COALESCE(excluded.revision_of_report_id, reports.revision_of_report_id),
        evidence_completeness_json = excluded.evidence_completeness_json,
        updated_at = excluded.updated_at`
    ).run(
      stored.id,
      kind,
      reportCode,
      category,
      title,
      templateId,
      templateVersion,
      moduleScope,
      periodId,
      kind === 'STANDARDIZED'
        ? (stored as StandardizedReportInstance).header?.reportingQuarter || periodId
        : (stored as Report | O4Report).reportingPeriodLabel || periodId,
      repLocation,
      resolvedDeptName,
      repConf,
      repStatus,
      nextVersionNumber,
      kind === 'STANDARDIZED' ? JSON.stringify((stored as StandardizedReportInstance).header || {}) : '{}',
      JSON.stringify(stored),
      kind === 'STANDARDIZED' && (stored as StandardizedReportInstance).lastIntegrityAudit
        ? JSON.stringify((stored as StandardizedReportInstance).lastIntegrityAudit)
        : null,
      fkOrganizationUnitId,
      stored.createdByUserId,
      repStatus === 'VERIFIED' || repStatus === 'UNDER_REVIEW' ? caller.id : null,
      repStatus === 'APPROVED' ? caller.id : null,
      stored.returnReason ?? null,
      resolvedDeptCode,
      resolvedOrgUnitId,
      payload.canonicalActivityId ?? null,
      payload.subactivityId ?? null,
      payload.approvedPlanId ?? null,
      resolvedTier,
      payload.revisionOfReportId ?? null,
      JSON.stringify(evidenceCompleteness),
      stored.createdAt,
      stored.updatedAt
    );

    const revNum =
      typeof (stored as Partial<StandardizedReportInstance>).revisionNumber === 'number'
        ? (stored as Partial<StandardizedReportInstance>).revisionNumber!
        : nextVersionNumber;
    db.prepare(
      `INSERT INTO report_revisions (
        id, report_id, version_number, revision_number, status_at_snapshot,
        changed_by_user_id, change_reason, payload_snapshot_json, changed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `rrev-${stored.id}-v${nextVersionNumber}-${crypto.randomBytes(3).toString('hex')}`,
      stored.id,
      nextVersionNumber,
      revNum,
      repStatus,
      caller.id,
      isNew
        ? 'Initial report save'
        : payload.revisionOfReportId
          ? `Revision draft from ${payload.revisionOfReportId}`
          : 'Report update',
      JSON.stringify(stored),
      now
    );

    const prevRepStatus = existingMeta ? existingMeta.status : 'NEW';
    const repDecision = existingMeta && existingMeta.status !== repStatus
      ? classifyWorkflowActionName(existingMeta.status, repStatus)
      : isNew
        ? 'CREATE'
        : 'UPDATE';

    if (existingMeta && existingMeta.status !== repStatus) {
      recordUnifiedApproval(db, {
        entityType: kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'REPORT',
        entityId: stored.id,
        entityRevision: nextVersionNumber,
        fromStatus: existingMeta.status,
        toStatus: repStatus,
        action: repStatus,
        decision: repDecision,
        justification: stored.returnReason || '',
        workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
        workflowVersion: ACTIVE_WORKFLOW_VERSION,
        actorUserId: caller.id,
        actorName: caller.name,
        actorRole: caller.roleCode,
        comment: stored.returnReason || `Report ${existingMeta.status} -> ${repStatus}`,
        createdByUserId: stored.createdByUserId,
      });
      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'LEGACY_REPORT',
        entityId: stored.id,
        entityCode: reportCode,
        entityTitle: title,
        module: moduleScope,
        confidentiality: repConf,
        fromStatus: existingMeta.status,
        toStatus: repStatus,
        comment: stored.returnReason,
        targetRoute: 'reports',
      });
    } else if (isNew && repStatus === 'SUBMITTED') {
      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'LEGACY_REPORT',
        entityId: stored.id,
        entityCode: reportCode,
        entityTitle: title,
        module: moduleScope,
        confidentiality: repConf,
        fromStatus: 'DRAFT',
        toStatus: 'SUBMITTED',
        targetRoute: 'reports',
      });
    }

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: isNew ? `REPORT_CREATED_${kind}` : existingMeta && existingMeta.status !== repStatus ? `REPORT_TRANSITION_${repStatus}` : `REPORT_UPDATED_${kind}`,
      entityType: 'REPORT',
      entityId: stored.id,
      confidentiality: repConf,
      summary: `${isNew ? 'Created' : 'Updated'} ${kind} report ${reportCode} (${repStatus}).`,
      previousState: prevRepStatus,
      newState: repStatus,
      revisionNumber: nextVersionNumber,
      decision: repDecision,
      justification: stored.returnReason,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
    });
    bumpServerRevision(db);
  });

  return stored;
}

export function transitionReportStatusServer(
  db: DatabaseSync,
  caller: UserAccount,
  reportId: string,
  nextStatus: ReportLifecycleStatus,
  comment = '',
  workflowCtx?: WorkflowExecutionContext
): StandardizedReportInstance | Report | O4Report {
  const permActor = workflowCtx?.effectiveActor ?? caller;
  const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Report "${reportId}" not found.`);
  }
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const existingObj = JSON.parse(String(row.body_json)) as StandardizedReportInstance | Report | O4Report;
  const kind = row.report_kind as ReportKind;

  const guard = canTransitionReportStatus(
    permActor,
    {
      status: row.status as ReportLifecycleStatus,
      createdByUserId: String(row.created_by_user_id),
      locationId: String(row.location_id),
      confidentiality: row.confidentiality as ConfidentialityTier,
      moduleScope: row.module_scope as ModuleCode | 'ALL',
    },
    nextStatus,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    throw new AppError(403, mapPermissionsCode(guard.reason), guard.reason || 'Report lifecycle transition denied.');
  }
  const existingScoped = existingObj as { departmentId?: string; orgUnitId?: string };
  assertEntityScope(db, permActor, {
    locationId: String(row.location_id),
    organizationUnitId: String(row.organization_unit_id),
    departmentId: existingScoped.departmentId,
    orgUnitId: existingScoped.orgUnitId ?? existingScoped.departmentId,
    createdByUserId: String(row.created_by_user_id),
    entityId: reportId,
  });

  if (nextStatus === 'RETURNED_FOR_CORRECTION' && !comment.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Returning a report requires an explicit correction comment.');
  }

  if (nextStatus === 'APPROVED') {
    const dup = db
      .prepare(
        `SELECT id, report_code FROM reports
         WHERE report_kind = ? AND category = ? AND location_id = ? AND reporting_period_id = ? AND status = 'APPROVED' AND id != ?`
      )
      .get(
        kind,
        String(row.category),
        String(row.location_id),
        String(row.reporting_period_id),
        reportId
      ) as { id: string; report_code: string } | undefined;
    if (dup) {
      throw new AppError(
        409,
        'DUPLICATE_REPORT_CONFLICT',
        `Duplicate APPROVED report conflict with "${dup.report_code}".`
      );
    }
    const existingSr = existingObj as StandardizedReportInstance & {
      integrityAudit?: { blockedFromApproval?: boolean };
    };
    if (
      kind === 'STANDARDIZED' &&
      ((existingSr.lastIntegrityAudit?.errorCount ?? 0) > 0 || existingSr.integrityAudit?.blockedFromApproval)
    ) {
      throw new AppError(
        422,
        'QUALITY_GATE_BLOCKED',
        'Standardized report integrity audit is currently blocking approval.'
      );
    }
  }

  const now = Date.now();
  const linkedAtts = listAttachments(db, caller, { entityId: reportId });
  const srExtras = existingObj as Partial<StandardizedReportInstance>;
  const existingReviews = [...(srExtras.reviews || [])];
  if (nextStatus === 'VERIFIED' || nextStatus === 'UNDER_REVIEW') {
    const revEntry: ReportReview = {
      id: `rev-att-${now}`,
      reviewerUserId: caller.id,
      reviewerName: caller.name,
      reviewerRole: caller.roleCode,
      decision: 'VERIFIED',
      comment: comment || `Transitioned to ${nextStatus}`,
      reviewedAt: now,
    };
    existingReviews.push(revEntry);
  }
  const evidenceCompleteness = evaluateReportEvidenceCompleteness(
    {
      id: reportId,
      status: nextStatus,
      attachments: srExtras.attachments,
      reviews: existingReviews,
      contextualEntries: srExtras.contextualEntries,
    },
    linkedAtts
  );

  const nextVersionNumber = Number(row.version_number || 1) + 1;
  const updated = {
    ...existingObj,
    status: nextStatus,
    ...(kind === 'STANDARDIZED'
      ? {
          reviews: existingReviews,
          revisionNumber: nextVersionNumber,
          evidenceCompletenessSummary: evidenceCompleteness,
        }
      : {}),
    returnReason: nextStatus === 'RETURNED_FOR_CORRECTION' ? comment.trim() : existingObj.returnReason,
    updatedAt: now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE reports SET
        status = ?, version_number = ?,
        reviewed_by_user_id = COALESCE(?, reviewed_by_user_id),
        approved_by_user_id = COALESCE(?, approved_by_user_id),
        return_reason = ?, body_json = ?, evidence_completeness_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextStatus,
      nextVersionNumber,
      nextStatus === 'UNDER_REVIEW' || nextStatus === 'VERIFIED' ? caller.id : null,
      nextStatus === 'APPROVED' ? caller.id : null,
      updated.returnReason ?? null,
      JSON.stringify(updated),
      JSON.stringify(evidenceCompleteness),
      now,
      reportId
    );

    db.prepare(
      `INSERT INTO report_revisions (
        id, report_id, version_number, revision_number, status_at_snapshot,
        changed_by_user_id, change_reason, payload_snapshot_json, changed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `rrev-${reportId}-v${nextVersionNumber}-${crypto.randomBytes(3).toString('hex')}`,
      reportId,
      nextVersionNumber,
      nextVersionNumber,
      nextStatus,
      caller.id,
      comment || `Lifecycle transition ${row.status} -> ${nextStatus}`,
      JSON.stringify(updated),
      now
    );

    const decision = classifyWorkflowActionName(String(row.status), nextStatus);
    recordUnifiedApproval(db, {
      entityType: kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'REPORT',
      entityId: reportId,
      entityRevision: nextVersionNumber,
      fromStatus: String(row.status),
      toStatus: nextStatus,
      action: nextStatus,
      decision,
      justification: comment.trim(),
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      onBehalfOfUserId: workflowCtx?.onBehalfOfUserId ?? null,
      delegationId: workflowCtx?.delegationId ?? null,
      scopeType: workflowCtx?.scopeType ?? caller.scopeType ?? null,
      actorUserId: caller.id,
      actorName: caller.name,
      actorRole: caller.roleCode,
      comment: comment || `Report ${row.status} -> ${nextStatus}`,
      createdByUserId: String(row.created_by_user_id),
    });

    emitWorkflowNotification(db, {
      actor: caller,
      entityKind: kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'LEGACY_REPORT',
      entityId: reportId,
      entityCode: String(row.report_code),
      entityTitle: String(row.title),
      module: row.module_scope as ModuleCode | 'ALL',
      confidentiality: row.confidentiality as ConfidentialityTier,
      fromStatus: String(row.status),
      toStatus: nextStatus,
      comment: comment.trim() || undefined,
      targetRoute: 'reports',
    });

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: `REPORT_TRANSITION_${nextStatus}`,
      entityType: 'REPORT',
      entityId: reportId,
      confidentiality: row.confidentiality as ConfidentialityTier,
      summary: `Report ${row.report_code} transitioned ${row.status} -> ${nextStatus}${workflowCtx?.delegationId ? ` [delegated via ${workflowCtx.delegationId} for ${workflowCtx.onBehalfOfUserName || workflowCtx.onBehalfOfUserId}]` : ''}.`,
      previousState: String(row.status),
      newState: nextStatus,
      revisionNumber: nextVersionNumber,
      decision,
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

export function listReportRevisions(
  db: DatabaseSync,
  caller: UserAccount,
  reportId: string
): ReportRevisionDto[] {
  const row = db
    .prepare('SELECT id, location_id, organization_unit_id, org_unit_id, created_by_user_id, confidentiality, body_json FROM reports WHERE id = ?')
    .get(reportId) as
    | {
        id: string;
        location_id: string;
        organization_unit_id: string;
        org_unit_id?: string | null;
        created_by_user_id: string;
        confidentiality: ConfidentialityTier;
        body_json: string;
      }
    | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Report "${reportId}" not found.`);
  }
  if (!canReadConfidential(caller, row.confidentiality)) {
    throw new AppError(403, 'CONFIDENTIALITY_VIOLATION', 'Confidentiality clearance denied for report revisions.');
  }
  const parsed = JSON.parse(row.body_json) as { departmentId?: string; orgUnitId?: string };
  assertEntityScope(db, caller, {
    locationId: row.location_id,
    organizationUnitId: row.organization_unit_id,
    departmentId: parsed.departmentId,
    orgUnitId: parsed.orgUnitId ?? row.org_unit_id ?? parsed.departmentId,
    createdByUserId: row.created_by_user_id,
    entityId: reportId,
  });

  const revs = db
    .prepare('SELECT * FROM report_revisions WHERE report_id = ? ORDER BY version_number DESC, changed_at DESC')
    .all(reportId) as Array<Record<string, unknown>>;

  return revs.map((r) => {
    const snap = r.payload_snapshot_json ? (JSON.parse(String(r.payload_snapshot_json)) as Record<string, unknown>) : null;
    return {
      id: String(r.id),
      reportId: String(r.report_id),
      versionNumber: Number(r.version_number),
      revisionNumber: Number(r.revision_number),
      statusAtSnapshot: String(r.status_at_snapshot) as ReportLifecycleStatus,
      changedByUserId: String(r.changed_by_user_id),
      changeReason: String(r.change_reason),
      summarySnapshot: snap
        ? summarizeReportForRevision(
            ('o4ReportCode' in snap ? 'O4' : 'agLandRowEdits' in snap ? 'STANDARDIZED' : 'INSTITUTIONAL') as ReportKind,
            snap as unknown as StandardizedReportInstance | Report | O4Report
          )
        : undefined,
      changedAt: Number(r.changed_at),
      payloadSnapshot: snap,
    };
  });
}

export function createReportRevisionDraftServer(
  db: DatabaseSync,
  caller: UserAccount,
  sourceReportId: string,
  reason = ''
): { kind: ReportKind; draftReport: StandardizedReportInstance | Report | O4Report } {
  const row = db
    .prepare('SELECT * FROM reports WHERE id = ?')
    .get(sourceReportId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Source report "${sourceReportId}" not found.`);
  }

  const kind = row.report_kind as ReportKind;
  const parsed = JSON.parse(String(row.body_json)) as StandardizedReportInstance | Report | O4Report;
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const permGuard = canPerformReportingAction(
    caller,
    'create_report',
    row.confidentiality as ConfidentialityTier,
    String(row.location_id),
    locations,
    enforceStrictLocationScope
  );
  if (!permGuard.allowed) {
    throw new AppError(403, mapPermissionsCode(permGuard.reason), permGuard.reason || 'Revision creation denied.');
  }

  let draft: StandardizedReportInstance | Report | O4Report;
  if (kind === 'STANDARDIZED') {
    draft = createAuthorizedReportRevisionDraft(parsed as StandardizedReportInstance, caller, reason);
  } else if (kind === 'INSTITUTIONAL') {
    draft = createInstitutionalReportRevisionDraft(parsed as Report, caller, reason);
  } else {
    const o4 = parsed as O4Report;
    const now = Date.now();
    draft = {
      ...o4,
      id: `${o4.id}-rev-${now.toString().slice(-4)}`,
      o4ReportCode: `${o4.o4ReportCode}-R${now.toString().slice(-3)}`,
      revisionOfReportId: o4.id,
      status: 'DRAFT',
      returnReason: undefined,
      approvedByUserId: undefined,
      createdByUserId: caller.id,
      createdAt: now,
      updatedAt: now,
    };
  }

  const saved = saveReportServer(db, caller, kind, draft);
  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'REPORT_REVISION_DRAFT_CREATED',
    entityType: 'REPORT',
    entityId: saved.id,
    confidentiality: row.confidentiality as ConfidentialityTier,
    summary: `Branched revision draft ${saved.id} from ${sourceReportId}: ${reason.trim() || 'Authorized revision'}.`,
  });
  return { kind, draftReport: saved };
}

export function getReportingConfigurationSummary(
  db: DatabaseSync,
  caller: UserAccount,
  departmentCode?: string
) {
  const filterCode = departmentCode && departmentCode !== 'ALL' ? departmentCode.trim().toUpperCase() : null;
  const stdReports = listReportsByKind<StandardizedReportInstance>(db, caller, 'STANDARDIZED', {
    departmentCode: filterCode || undefined,
  });
  const instReports = listReportsByKind<Report>(db, caller, 'INSTITUTIONAL', {
    departmentCode: filterCode || undefined,
  });
  const o4Reports = listReportsByKind<O4Report>(db, caller, 'O4', {
    departmentCode: filterCode || undefined,
  });

  const countsByTier: Record<ReportingTier, number> = {
    ANNUAL: 0,
    QUARTERLY: 0,
    MONTHLY: 0,
    WEEKLY: 0,
  };
  for (const r of stdReports) {
    const tier = r.reportingTier || 'QUARTERLY';
    countsByTier[tier] = (countsByTier[tier] || 0) + 1;
  }

  const countsByCategory: Record<string, number> = {
    A_AG_LAND: 0,
    B_CHU_EMPLOYMENT: 0,
    C_BUDGET_EXPENDITURE: 0,
    D_CONSOLIDATED: 0,
    E_OPERATIONAL_M01_M15: 0,
    INSTITUTIONAL: instReports.length,
    O4_DYNAMIC: o4Reports.length,
  };
  for (const r of stdReports) {
    countsByCategory[r.category] = (countsByCategory[r.category] || 0) + 1;
  }

  return {
    departments: filterCode
      ? DEPARTMENT_REPORTING_CONFIGS.filter((d) => d.code === filterCode)
      : DEPARTMENT_REPORTING_CONFIGS,
    departmentsCount: filterCode ? 1 : DEPARTMENT_REPORTING_CONFIGS.length,
    master294FieldContractCount: REPORTING_FIELD_CONTRACT_GAPS.verifiedMaster294ColumnsCount,
    fieldContractCount: REPORTING_FIELD_CONTRACT_REGISTRY.length,
    fieldContract: REPORTING_FIELD_CONTRACT_REGISTRY,
    fieldContractGaps: REPORTING_FIELD_CONTRACT_GAPS,
    countsByTier,
    countsByCategory,
    totalReportsScoped: stdReports.length + instReports.length + o4Reports.length,
  };
}

export function buildDashboardReconciliationServer(
  db: DatabaseSync,
  caller: UserAccount,
  filters?: { departmentCode?: string; locationId?: string; reportingPeriodId?: string; reportingTier?: string }
): DashboardReportingReconciliation {
  const validTiers = new Set<ReportingTier>(['ANNUAL', 'QUARTERLY', 'MONTHLY', 'WEEKLY']);
  const normalizedTier =
    filters?.reportingTier && validTiers.has(filters.reportingTier.toUpperCase() as ReportingTier)
      ? (filters.reportingTier.toUpperCase() as ReportingTier)
      : undefined;
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const allPlans = listPlans(db, caller);
  const annualPlans = allPlans.filter((p) => p.tier === 'ANNUAL').map((p) => p.plan as AnnualPlan);
  const quarterlyPlans = allPlans.filter((p) => p.tier === 'QUARTERLY').map((p) => p.plan as QuarterlyPlan);
  const monthlyPlans = allPlans.filter((p) => p.tier === 'MONTHLY').map((p) => p.plan as MonthlyPlan);
  const weeklyPlans = allPlans.filter((p) => p.tier === 'WEEKLY').map((p) => p.plan as WeeklyPlan);
  const scopedIndicators = listIndicators(db, caller);
  const mappedPerfIndicators: PerformanceIndicator[] = scopedIndicators.map((ind) => ({
    id: ind.id,
    code: ind.code,
    name: ind.name,
    description: ind.name,
    indicatorType: 'OUTPUT',
    directionOfImprovement: 'HIGHER_IS_BETTER',
    module: ind.module,
    department:
      Object.entries(DEPARTMENT_REPORTING_CONFIGS).find(([, cfg]) => cfg.allowedModules.includes(ind.module))?.[1]
        .code || 'D01',
    locationId: ind.locationId,
    reportingPeriod: ind.reportingPeriod,
    unit: ind.unit,
    baseline: ind.baseline,
    target: ind.target,
    actual: ind.actual,
    previousActual: ind.previousActual ?? null,
    formula: ind.formula,
    formulaLocked: ind.formulaLocked,
    dataSource: 'SQLite indicators',
    collectionFrequency: 'QUARTERLY',
    responsiblePersonId: ind.createdByUserId,
    verificationMethod: 'System verification',
    status: ind.status,
    targets: [],
    achievements: [],
    createdByUserId: ind.createdByUserId,
    verifiedByUserId: ind.verifiedByUserId,
    approvedByUserId: ind.approvedByUserId,
    createdAt: ind.createdAt,
    updatedAt: ind.updatedAt,
  }));

  return buildReportingDashboardReconciliation(
    {
      locations,
      organizationUnitId: caller.organizationUnitId || 'org-oromia-bqqu',
      enforceStrictLocationScope,
      reportingPeriods: listFiscalPeriods(db),
      standardizedReports: listReportsByKind<StandardizedReportInstance>(db, caller, 'STANDARDIZED'),
      standardizedTemplates: [],
      reports: listReportsByKind<Report>(db, caller, 'INSTITUTIONAL'),
      o4Reports: listReportsByKind<O4Report>(db, caller, 'O4'),
      annualPlans,
      quarterlyPlans,
      monthlyPlans,
      weeklyPlans,
      plannedActivities: [],
      performanceIndicators: mappedPerfIndicators,
      evidenceAttachments: listAttachments(db, caller),
    },
    caller,
    {
      departmentCode: filters?.departmentCode,
      locationId: filters?.locationId,
      reportingPeriodId: filters?.reportingPeriodId,
      reportingTier: normalizedTier,
    }
  );
}

// ---------- Dashboards Read Model (SVC-16) & Exports (SVC-17) ----------

export function buildDashboardSummary(db: DatabaseSync, caller: UserAccount): DashboardSummaryReadModel {
  const records = listOperationalRecords(db, caller);
  const plans = listPlans(db, caller);
  const tasks = listAssignments(db, caller);
  const indicators = listIndicators(db, caller);
  const reports = listReportsByKind(db, caller);
  const attachments = listAttachments(db, caller);
  const profile = getRoleProfile(caller.roleCode);
  const reconciliation = buildDashboardReconciliationServer(db, caller);

  const operationalByStatus: Record<RecordVerificationStatus, number> = {
    DRAFT: 0,
    SUBMITTED: 0,
    UNDER_REVIEW: 0,
    VERIFIED: 0,
    APPROVED: 0,
    RETURNED: 0,
    REJECTED: 0,
  };
  const operationalByModule: Record<string, number> = {};

  for (const r of records) {
    operationalByStatus[r.status] = (operationalByStatus[r.status] || 0) + 1;
    operationalByModule[r.module] = (operationalByModule[r.module] || 0) + 1;
  }

  const orgCfg = db.prepare('SELECT minimum_stock_threshold FROM organizations LIMIT 1').get() as
    | { minimum_stock_threshold?: number }
    | undefined;
  const threshold = orgCfg?.minimum_stock_threshold ?? 200;

  // M04 stock balance compute cleanly from scoped records
  const stockBySku = new Map<string, number>();
  for (const r of records) {
    if (r.module !== 'M04' || !r.itemSku || typeof r.quantity !== 'number') continue;
    const prev = stockBySku.get(r.itemSku) || 0;
    const delta = r.movementType === 'ISSUE' || r.movementType === 'TRANSFER' ? -r.quantity : r.quantity;
    stockBySku.set(r.itemSku, prev + delta);
  }
  const lowStockAlertCount = Array.from(stockBySku.values()).filter((bal) => bal < threshold).length;

  const pendingApprovalsCount =
    records.filter((r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW' || r.status === 'VERIFIED').length +
    plans.filter((p) => ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(p.plan.status)).length +
    reports.filter((r) => ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED'].includes((r as Report).status)).length;

  return {
    generatedAt: Date.now(),
    scopeUserId: caller.id,
    scopeLocationId: caller.assignedLocationId,
    scopeRole: caller.roleCode,
    operationalRecordsTotal: records.length,
    operationalByStatus,
    operationalByModule,
    plansTotal: plans.length,
    plansApproved: plans.filter((p) => p.plan.status === 'APPROVED' || p.plan.status === 'ACTIVE').length,
    tasksOpen: tasks.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS' || t.status === 'SUBMITTED').length,
    reportsTotal: reports.length,
    reportsApproved: reports.filter((r) => (r as Report).status === 'APPROVED').length,
    indicatorsTotal: indicators.length,
    attachmentsTotal: attachments.length,
    pendingApprovalsCount,
    m15ConfidentialCountIncluded: profile.canAccessM15Confidential,
    lowStockAlertCount,
    reconciliation,
  };
}

export function generateAuthorizedRecordsExport(
  db: DatabaseSync,
  caller: UserAccount
): { exportedAt: number; exportedBy: string; count: number; records: OperationalRecord[] } {
  const profile = getRoleProfile(caller.roleCode);
  if (!profile.canExportData) {
    throw new AppError(403, 'FORBIDDEN', `Role ${profile.label} lacks data export authorization.`);
  }
  const records = listOperationalRecords(db, caller);
  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'EXPORT_RECORDS_JSON',
    entityType: 'RECORD',
    entityId: 'export-records',
    confidentiality: profile.canAccessM15Confidential ? 'RESTRICTED_OPERATIONAL' : 'PUBLIC_INTERNAL',
    summary: `Exported ${records.length} scoped operational records.`,
  });
  return {
    exportedAt: Date.now(),
    exportedBy: caller.id,
    count: records.length,
    records,
  };
}

export function generateAuthorizedAuditExport(
  db: DatabaseSync,
  caller: UserAccount
): { exportedAt: number; exportedBy: string; events: ReturnType<typeof listAuditEvents>; approvalsCount: number } {
  const events = listAuditEvents(db, caller, 500);
  const approvals = listUnifiedApprovals(db, caller);
  return {
    exportedAt: Date.now(),
    exportedBy: caller.id,
    events,
    approvalsCount: approvals.length,
  };
}
