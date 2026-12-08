import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  WorkflowQueueItemDto,
  WorkflowTransitionRequestDto,
} from '../../src/lib/apiContracts.ts';
import {
  canMutateDocumentRecord,
  canReadConfidential,
  canTransitionIndicatorRecord,
  canTransitionOperationalRecord,
  canTransitionPlanStatus,
  canTransitionReportStatus,
  canTransitionTask,
  getRoleProfile,
  isWithinUserScope,
} from '../../src/lib/permissions.ts';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  CANONICAL_WORKFLOW_INVENTORY,
  INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER,
  WORKFLOW_POLICY_REGISTER,
  WORKFLOW_SOD_MATRIX,
  classifyWorkflowActionName,
  computeWorkflowOverdueDays,
  evaluateSegregationOfDuties,
  isDelegationEffectiveAt,
  isExplicitTransitionValid,
  requiresJustificationForTargetStatus,
  validateDelegationCreation,
  type WorkflowDelegationRecord,
  type WorkflowEntityKind,
  type WorkflowEscalationRecord,
} from '../../src/lib/workflowEngine.ts';
import type {
  ConfidentialityTier,
  DocumentRecord,
  IndicatorRecord,
  ModuleCode,
  O4Report,
  OperationalRecord,
  PlanningLifecycleStatus,
  RecordVerificationStatus,
  Report,
  ReportLifecycleStatus,
  RoleCode,
  StandardizedReportInstance,
  TaskRecord,
  UserAccount,
} from '../../src/types/bqqu';
import { bumpServerRevision, runInTransaction } from '../db/database.ts';
import {
  isEntityWithinScope,
  loadLocationsForScope,
  loadOrgUnitParentMap,
} from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import {
  assertPeriodOpenForSubmission,
  transitionPlanStatusServer,
  upsertAssignment,
  type AnyPlanRecord,
} from './activityAndPlanningService.ts';
import {
  appendAuditEvent,
  emitEscalationNotification,
  upsertDocument,
  type WorkflowExecutionContext,
} from './evidenceAndGovernanceService.ts';
import {
  transitionIndicator,
  transitionOperationalRecord,
  transitionReportStatusServer,
} from './monitoringAndReportingService.ts';

export function listWorkflowDefinitionsServer(db: DatabaseSync) {
  const rows = db
    .prepare('SELECT * FROM workflow_definitions ORDER BY is_active DESC, id ASC')
    .all() as Array<Record<string, unknown>>;

  const dbDefinitions = rows.map((r) => ({
    id: String(r.id),
    policyCode: String(r.policy_code),
    name: String(r.name),
    version: String(r.version),
    status: String(r.status),
    isActive: Number(r.is_active) === 1,
    productionActivationAllowed: Number(r.production_activation_allowed) === 1,
    autoApproveAllowed: false as const,
    authorizationRef: String(r.authorization_ref),
    blockingDecisions: JSON.parse(String(r.blocking_decisions_json || '[]')) as string[],
    updatedAt: Number(r.updated_at),
  }));

  return {
    activeDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
    activeVersion: ACTIVE_WORKFLOW_VERSION,
    definitions: dbDefinitions,
    policyRegister: WORKFLOW_POLICY_REGISTER,
    institutionalAuthorizationRegister: INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER,
  };
}

export function getWorkflowMatrixServer() {
  return {
    activeDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
    activeVersion: ACTIVE_WORKFLOW_VERSION,
    workflows: CANONICAL_WORKFLOW_INVENTORY,
    sodMatrix: WORKFLOW_SOD_MATRIX,
    authorizationRegister: INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER,
  };
}

interface EntityWorkflowSnapshot {
  normalizedEntityType: WorkflowTransitionRequestDto['entityType'];
  engineKind: WorkflowEntityKind;
  entityId: string;
  code: string;
  title: string;
  module: string;
  locationId: string;
  organizationUnitId: string;
  departmentId?: string | null;
  orgUnitId?: string | null;
  confidentiality: ConfidentialityTier;
  status: string;
  revision: number;
  createdByUserId: string;
  submittedByUserId?: string;
  verifiedByUserId?: string;
  reportingPeriod?: string | null;
  updatedAt: number;
  rawPayload: unknown;
}

function getLatestSubmitterId(db: DatabaseSync, entityId: string, fallbackCreator: string): string {
  const row = db
    .prepare(
      `SELECT actor_user_id FROM approvals
       WHERE entity_id = ? AND (decision IN ('SUBMIT', 'RESUBMIT') OR to_status = 'SUBMITTED')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(entityId) as { actor_user_id?: string } | undefined;
  return row?.actor_user_id || fallbackCreator;
}

function loadEntityWorkflowSnapshot(
  db: DatabaseSync,
  entityType: WorkflowTransitionRequestDto['entityType'],
  entityId: string
): EntityWorkflowSnapshot {
  if (entityType === 'RECORD') {
    const row = db
      .prepare('SELECT * FROM implementation_records WHERE id = ?')
      .get(entityId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', `Operational record "${entityId}" not found.`);
    const payload = JSON.parse(String(row.payload_json)) as OperationalRecord & { departmentId?: string; orgUnitId?: string };
    const createdBy = String(row.created_by_user_id);
    return {
      normalizedEntityType: 'RECORD',
      engineKind: 'RECORD',
      entityId,
      code: String(row.reference_code),
      title: String(row.title),
      module: String(row.module),
      locationId: String(row.location_id),
      organizationUnitId: String(row.organization_unit_id),
      departmentId: payload.departmentId ?? (row.department_id as string | null),
      orgUnitId: payload.orgUnitId ?? (row.department_id as string | null),
      confidentiality: row.confidentiality as ConfidentialityTier,
      status: String(row.status),
      revision: Number(row.version_number || 1),
      createdByUserId: createdBy,
      submittedByUserId: getLatestSubmitterId(db, entityId, createdBy),
      verifiedByUserId: (row.verified_by_user_id as string | null) ?? payload.verifiedByUserId,
      reportingPeriod: (row.reporting_period as string | null) ?? payload.reportingPeriod,
      updatedAt: Number(row.updated_at),
      rawPayload: payload,
    };
  }

  if (entityType === 'PLAN') {
    const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(entityId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', `Plan "${entityId}" not found.`);
    const payload = JSON.parse(String(row.payload_json)) as AnyPlanRecord & {
      departmentId?: string;
      orgUnitId?: string;
      reportingPeriodId?: string;
    };
    const createdBy = String(row.created_by_user_id);
    return {
      normalizedEntityType: 'PLAN',
      engineKind: 'PLAN',
      entityId,
      code: String(row.plan_code),
      title: String(row.title),
      module: String(row.module),
      locationId: String(row.location_id),
      organizationUnitId: String(row.organization_unit_id),
      departmentId: payload.departmentId ?? (row.department_id as string | null),
      orgUnitId: payload.orgUnitId ?? (row.org_unit_id as string | null) ?? (row.department_id as string | null),
      confidentiality: 'PUBLIC_INTERNAL',
      status: String(row.status),
      revision: Number(row.version_number || 1),
      createdByUserId: createdBy,
      submittedByUserId: getLatestSubmitterId(db, entityId, createdBy),
      reportingPeriod: payload.reportingPeriodId ?? null,
      updatedAt: Number(row.updated_at),
      rawPayload: payload,
    };
  }

  if (
    entityType === 'STANDARDIZED_REPORT' ||
    entityType === 'O4_REPORT' ||
    entityType === 'LEGACY_REPORT' ||
    entityType === 'REPORT'
  ) {
    const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(entityId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', `Report "${entityId}" not found.`);
    const kind = String(row.report_kind);
    const normType: WorkflowTransitionRequestDto['entityType'] =
      kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'LEGACY_REPORT';
    const payload = JSON.parse(String(row.body_json)) as (StandardizedReportInstance | Report | O4Report) & {
      departmentId?: string;
      orgUnitId?: string;
    };
    const createdBy = String(row.created_by_user_id);
    return {
      normalizedEntityType: normType,
      engineKind: normType === 'O4_REPORT' ? 'O4_REPORT' : normType === 'LEGACY_REPORT' ? 'LEGACY_REPORT' : 'STANDARDIZED_REPORT',
      entityId,
      code: String(row.report_code),
      title: String(row.title),
      module: String(row.module_scope),
      locationId: String(row.location_id),
      organizationUnitId: String(row.organization_unit_id),
      departmentId: payload.departmentId ?? null,
      orgUnitId: payload.orgUnitId ?? (row.org_unit_id as string | null) ?? payload.departmentId ?? null,
      confidentiality: row.confidentiality as ConfidentialityTier,
      status: String(row.status),
      revision: Number(row.version_number || 1),
      createdByUserId: createdBy,
      submittedByUserId: getLatestSubmitterId(db, entityId, createdBy),
      verifiedByUserId: (row.reviewed_by_user_id as string | null) ?? undefined,
      reportingPeriod: String(row.reporting_period_id),
      updatedAt: Number(row.updated_at),
      rawPayload: payload,
    };
  }

  if (entityType === 'DOCUMENT') {
    const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(entityId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', `Document "${entityId}" not found.`);
    const payload = JSON.parse(String(row.payload_json)) as DocumentRecord & { departmentId?: string; orgUnitId?: string };
    const createdBy = String(row.created_by_user_id);
    return {
      normalizedEntityType: 'DOCUMENT',
      engineKind: 'DOCUMENT',
      entityId,
      code: String(row.doc_code),
      title: String(row.title),
      module: String(row.module),
      locationId: String(row.location_id),
      organizationUnitId: String(row.organization_unit_id),
      departmentId: payload.departmentId ?? null,
      orgUnitId: payload.orgUnitId ?? payload.departmentId ?? null,
      confidentiality: row.confidentiality as ConfidentialityTier,
      status: String(row.status),
      revision: Number(row.current_version || 1),
      createdByUserId: createdBy,
      submittedByUserId: getLatestSubmitterId(db, entityId, createdBy),
      reportingPeriod: String(row.reporting_period),
      updatedAt: Number(row.updated_at),
      rawPayload: payload,
    };
  }

  if (entityType === 'TASK') {
    const row = db.prepare('SELECT * FROM assignments WHERE id = ?').get(entityId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', `Task "${entityId}" not found.`);
    const payload = JSON.parse(String(row.payload_json)) as TaskRecord & { departmentId?: string; orgUnitId?: string };
    const createdBy = String(row.created_by_user_id);
    return {
      normalizedEntityType: 'TASK',
      engineKind: 'TASK',
      entityId,
      code: payload.horizon || 'TASK',
      title: String(row.title),
      module: String(row.module),
      locationId: String(row.location_id),
      organizationUnitId: String(row.organization_unit_id),
      departmentId: payload.departmentId ?? null,
      orgUnitId: payload.orgUnitId ?? null,
      confidentiality: 'PUBLIC_INTERNAL',
      status: String(row.status),
      revision: Number(row.version_number || 1),
      createdByUserId: createdBy,
      submittedByUserId: getLatestSubmitterId(db, entityId, createdBy),
      updatedAt: Number(row.updated_at),
      rawPayload: payload,
    };
  }

  if (entityType === 'INDICATOR') {
    const row = db.prepare('SELECT * FROM indicators WHERE id = ?').get(entityId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', `Indicator "${entityId}" not found.`);
    const payload = JSON.parse(String(row.payload_json)) as IndicatorRecord & { departmentId?: string; orgUnitId?: string };
    const createdBy = String(row.created_by_user_id);
    return {
      normalizedEntityType: 'INDICATOR',
      engineKind: 'INDICATOR',
      entityId,
      code: String(row.code),
      title: String(row.name),
      module: String(row.module),
      locationId: String(row.location_id),
      organizationUnitId: String(row.organization_unit_id),
      departmentId: payload.departmentId ?? (row.department_id as string | null),
      orgUnitId: payload.orgUnitId ?? (row.department_id as string | null),
      confidentiality: 'PUBLIC_INTERNAL',
      status: String(row.status),
      revision: Number(row.version_number || 1),
      createdByUserId: createdBy,
      submittedByUserId: getLatestSubmitterId(db, entityId, createdBy),
      verifiedByUserId: (row.verified_by_user_id as string | null) ?? payload.verifiedByUserId,
      reportingPeriod: String(row.reporting_period),
      updatedAt: Number(row.updated_at),
      rawPayload: payload,
    };
  }

  throw new AppError(400, 'VALIDATION_ERROR', `Unsupported workflow entityType "${entityType}".`);
}

function mapDelegationRow(r: Record<string, unknown>): WorkflowDelegationRecord {
  const now = Date.now();
  const rawStatus = String(r.status) as WorkflowDelegationRecord['status'];
  const effectiveTo = Number(r.effective_to);
  const derivedStatus: WorkflowDelegationRecord['status'] =
    rawStatus === 'ACTIVE' && now > effectiveTo ? 'EXPIRED' : rawStatus;

  return {
    id: String(r.id),
    delegatorUserId: String(r.delegator_user_id),
    delegatorName: r.delegator_name ? String(r.delegator_name) : undefined,
    delegateUserId: String(r.delegate_user_id),
    delegateName: r.delegate_name ? String(r.delegate_name) : undefined,
    delegateRoleCode: String(r.delegate_role) as RoleCode,
    scopeType: String(r.scope_type) as WorkflowDelegationRecord['scopeType'],
    scopeLocationId: String(r.scope_location_id),
    scopeDepartmentId: (r.scope_department_id as string | null) ?? null,
    reason: String(r.reason),
    effectiveFrom: Number(r.effective_from),
    effectiveTo,
    authorizedByAdminId: String(r.authorized_by_admin_id),
    status: derivedStatus,
    createdAt: Number(r.created_at),
    revokedAt: typeof r.revoked_at === 'number' ? r.revoked_at : null,
    revokeReason: (r.revoke_reason as string | null) ?? null,
  };
}

function resolveDelegationContext(
  db: DatabaseSync,
  caller: UserAccount,
  delegationId: string,
  snap: EntityWorkflowSnapshot
): { delegation: WorkflowDelegationRecord; ctx: WorkflowExecutionContext } {
  const row = db
    .prepare(
      `SELECT d.*,
              delegator.name AS delegator_name,
              delegator.role_code AS delegator_role,
              delegator.active AS delegator_active,
              delegate.name AS delegate_name
       FROM workflow_delegations d
       JOIN users delegator ON delegator.id = d.delegator_user_id
       JOIN users delegate ON delegate.id = d.delegate_user_id
       WHERE d.id = ?`
    )
    .get(delegationId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Workflow delegation "${delegationId}" not found.`);
  }

  const delegation = mapDelegationRow(row);
  if (delegation.delegateUserId !== caller.id) {
    throw new AppError(403, 'FORBIDDEN', 'You cannot invoke a workflow delegation granted to another operator.');
  }
  if (!isDelegationEffectiveAt(delegation)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Workflow delegation "${delegationId}" is ${delegation.status} or outside its authorized effective window.`
    );
  }
  if (Number(row.delegator_active) !== 1) {
    throw new AppError(403, 'FORBIDDEN', 'Delegator account is inactive; bounded delegation cannot be exercised.');
  }

  // Confidentiality clearance is NEVER inherited via delegation
  const callerProf = getRoleProfile(caller.roleCode);
  if (
    !canReadConfidential(caller, snap.confidentiality) ||
    (snap.module === 'M15' && !callerProf.canAccessM15Confidential)
  ) {
    throw new AppError(
      403,
      'CONFIDENTIALITY_VIOLATION',
      'Bounded delegation never elevates M15/HR confidentiality clearance.'
    );
  }

  // Check delegation geographic & departmental scope bounds against the target entity
  const { locations } = loadLocationsForScope(db);
  const delegationScopeUser: UserAccount = {
    ...caller,
    roleCode: delegation.delegateRoleCode,
    assignedLocationId: delegation.scopeLocationId,
    scopeType: delegation.scopeType,
    departmentId: delegation.scopeDepartmentId ?? caller.departmentId,
  };
  if (
    delegation.scopeType !== 'INSTITUTION' &&
    !isWithinUserScope(delegationScopeUser, snap.locationId, locations, true)
  ) {
    throw new AppError(
      403,
      'SCOPE_VIOLATION',
      `Target entity location "${snap.locationId}" lies outside delegation geographic scope "${delegation.scopeLocationId}".`
    );
  }
  if (
    delegation.scopeDepartmentId &&
    snap.departmentId &&
    snap.departmentId !== delegation.scopeDepartmentId
  ) {
    throw new AppError(
      403,
      'SCOPE_VIOLATION',
      `Target entity department "${snap.departmentId}" lies outside delegation department scope "${delegation.scopeDepartmentId}".`
    );
  }

  return {
    delegation,
    ctx: {
      delegationId: delegation.id,
      onBehalfOfUserId: delegation.delegatorUserId,
      onBehalfOfUserName: delegation.delegatorName,
      scopeType: delegation.scopeType,
      effectiveActor: {
        ...caller,
        roleCode: delegation.delegateRoleCode,
        assignedLocationId: delegation.scopeLocationId,
        scopeType: delegation.scopeType,
        departmentId: delegation.scopeDepartmentId ?? caller.departmentId ?? null,
      },
    },
  };
}

function classifySodActionForStatus(targetStatus: string): 'VERIFY' | 'APPROVE' | 'RETURN' | 'REJECT' | null {
  if (
    targetStatus === 'VERIFIED' ||
    targetStatus === 'UNDER_REVIEW' ||
    targetStatus === 'SUPERVISOR_REVIEW' ||
    targetStatus === 'BUDGET_REVIEW'
  ) {
    return 'VERIFY';
  }
  if (targetStatus === 'APPROVED' || targetStatus === 'ACTIVE' || targetStatus === 'COMPLETED' || targetStatus === 'CLOSED') {
    return 'APPROVE';
  }
  if (
    targetStatus === 'RETURNED' ||
    targetStatus === 'RETURNED_FOR_CORRECTION' ||
    targetStatus === 'RETURNED_FOR_REVISION'
  ) {
    return 'RETURN';
  }
  if (targetStatus === 'REJECTED') {
    return 'REJECT';
  }
  return null;
}

export function executeWorkflowTransitionServer(
  db: DatabaseSync,
  caller: UserAccount,
  req: WorkflowTransitionRequestDto,
  requestId?: string,
  idempotencyKey?: string
) {
  if (!req?.entityType || !req?.entityId || !req?.nextStatus) {
    throw new AppError(400, 'VALIDATION_ERROR', 'entityType, entityId, and nextStatus are required.');
  }

  const snap = loadEntityWorkflowSnapshot(db, req.entityType, req.entityId);

  if (typeof req.expectedRevision === 'number' && req.expectedRevision > 0 && req.expectedRevision !== snap.revision) {
    throw new AppError(
      409,
      'CONFLICT',
      `Stale revision on ${snap.normalizedEntityType} "${snap.entityId}": expected v${req.expectedRevision}, current server revision is v${snap.revision}. Refresh before acting.`
    );
  }

  if (!isExplicitTransitionValid(snap.engineKind, snap.status, req.nextStatus)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Invalid explicit workflow transition on ${snap.normalizedEntityType} (${snap.code}): ${snap.status} -> ${req.nextStatus}.`
    );
  }

  const comment = (req.justification ?? req.comment ?? '').trim();
  if (requiresJustificationForTargetStatus(req.nextStatus) && comment.length < 4) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Transition to ${req.nextStatus} requires an explicit justification/comment of at least 4 characters.`
    );
  }

  let delegationRec: WorkflowDelegationRecord | undefined;
  let workflowCtx: WorkflowExecutionContext = {
    requestId,
    idempotencyKey,
    periodOverrideReason: req.periodOverrideReason,
  };

  if (req.delegationId?.trim()) {
    const resolved = resolveDelegationContext(db, caller, req.delegationId.trim(), snap);
    delegationRec = resolved.delegation;
    workflowCtx = { ...workflowCtx, ...resolved.ctx };
  }

  const sodAction = classifySodActionForStatus(req.nextStatus);
  if (sodAction) {
    const sod = evaluateSegregationOfDuties(
      caller,
      {
        createdByUserId: snap.createdByUserId,
        submittedByUserId: snap.submittedByUserId,
        verifiedByUserId: snap.verifiedByUserId,
      },
      sodAction,
      { delegation: delegationRec }
    );
    if (!sod.allowed) {
      throw new AppError(403, 'SOD_VIOLATION', sod.reason || 'Segregation of Duties violation.');
    }
  }

  if (req.nextStatus === 'SUBMITTED' && snap.reportingPeriod) {
    assertPeriodOpenForSubmission(db, caller, snap.reportingPeriod, req.periodOverrideReason);
  }

  let updatedEntity: unknown;
  if (snap.normalizedEntityType === 'RECORD') {
    updatedEntity = transitionOperationalRecord(
      db,
      caller,
      snap.entityId,
      req.nextStatus as RecordVerificationStatus,
      comment,
      workflowCtx
    );
  } else if (snap.normalizedEntityType === 'PLAN') {
    updatedEntity = transitionPlanStatusServer(
      db,
      caller,
      snap.entityId,
      req.nextStatus as PlanningLifecycleStatus,
      comment,
      workflowCtx
    );
  } else if (
    snap.normalizedEntityType === 'STANDARDIZED_REPORT' ||
    snap.normalizedEntityType === 'O4_REPORT' ||
    snap.normalizedEntityType === 'LEGACY_REPORT'
  ) {
    updatedEntity = transitionReportStatusServer(
      db,
      caller,
      snap.entityId,
      req.nextStatus as ReportLifecycleStatus,
      comment,
      workflowCtx
    );
  } else if (snap.normalizedEntityType === 'INDICATOR') {
    updatedEntity = transitionIndicator(
      db,
      caller,
      snap.entityId,
      req.nextStatus as RecordVerificationStatus,
      comment,
      workflowCtx
    );
  } else if (snap.normalizedEntityType === 'TASK') {
    const existingTask = snap.rawPayload as TaskRecord;
    const nextTask: TaskRecord = {
      ...existingTask,
      status: req.nextStatus as TaskRecord['status'],
      completionPct: req.nextStatus === 'COMPLETED' ? 100 : existingTask.completionPct,
      verificationStatus:
        req.nextStatus === 'APPROVED'
          ? 'VERIFIED'
          : req.nextStatus === 'RETURNED'
            ? 'NEEDS_CORRECTION'
            : existingTask.verificationStatus,
      approvedByUserId: req.nextStatus === 'APPROVED' ? caller.id : existingTask.approvedByUserId,
      returnReason: req.nextStatus === 'RETURNED' ? comment : existingTask.returnReason,
      supervisorComments: comment || existingTask.supervisorComments,
    };
    updatedEntity = upsertAssignment(db, caller, nextTask, workflowCtx);
  } else if (snap.normalizedEntityType === 'DOCUMENT') {
    const existingDoc = snap.rawPayload as DocumentRecord;
    const nextDoc: DocumentRecord = {
      ...existingDoc,
      status: req.nextStatus as DocumentRecord['status'],
      approvedByUserId: req.nextStatus === 'APPROVED' ? caller.id : existingDoc.approvedByUserId,
      returnReason:
        req.nextStatus === 'RETURNED' || req.nextStatus === 'REJECTED' ? comment : existingDoc.returnReason,
    };
    updatedEntity = upsertDocument(db, caller, nextDoc, requestId, idempotencyKey, workflowCtx);
  }

  return {
    entityType: snap.normalizedEntityType,
    entityId: snap.entityId,
    previousStatus: snap.status,
    status: req.nextStatus,
    revisionNumber: snap.revision + 1,
    decision: classifyWorkflowActionName(snap.status, req.nextStatus),
    delegationId: workflowCtx.delegationId ?? null,
    onBehalfOfUserId: workflowCtx.onBehalfOfUserId ?? null,
    workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
    workflowVersion: ACTIVE_WORKFLOW_VERSION,
    entity: updatedEntity,
  };
}

export function listUnifiedWorkflowQueueServer(
  db: DatabaseSync,
  caller: UserAccount,
  options?: { includeClosed?: boolean }
): WorkflowQueueItemDto[] {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const profile = getRoleProfile(caller.roleCode);
  const canM15 = profile.canAccessM15Confidential;

  const attCounts = new Map<string, { total: number; verified: number }>();
  const attRows = db
    .prepare(
      `SELECT entity_id, COUNT(*) AS total, COALESCE(SUM(verified_integrity), 0) AS verified
       FROM evidence_attachments
       WHERE deleted_at IS NULL
       GROUP BY entity_id`
    )
    .all() as Array<{ entity_id: string; total: number; verified: number }>;
  for (const r of attRows) {
    attCounts.set(r.entity_id, { total: Number(r.total), verified: Number(r.verified) });
  }

  const activeQueueStatuses = new Set([
    'SUBMITTED',
    'UNDER_REVIEW',
    'VERIFIED',
    'DEPARTMENT_REVIEW',
    'SUPERVISOR_REVIEW',
    'BUDGET_REVIEW',
    'RETURNED',
    'RETURNED_FOR_CORRECTION',
    'RETURNED_FOR_REVISION',
    'REJECTED',
    'OPEN',
    'IN_PROGRESS',
  ]);

  const includeStatus = (st: string) => (options?.includeClosed ? true : activeQueueStatuses.has(st));
  const queue: WorkflowQueueItemDto[] = [];

  // 1. Operational Records
  const recRows = db
    .prepare('SELECT * FROM implementation_records ORDER BY updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  for (const r of recRows) {
    const status = String(r.status);
    if (!includeStatus(status)) continue;
    const conf = r.confidentiality as ConfidentialityTier;
    const mod = String(r.module) as ModuleCode;
    if (!canReadConfidential(caller, conf) || (mod === 'M15' && !canM15)) continue;
    const parsed = JSON.parse(String(r.payload_json)) as OperationalRecord & { departmentId?: string; orgUnitId?: string };
    if (
      !isEntityWithinScope(
        db,
        caller,
        {
          locationId: String(r.location_id),
          organizationUnitId: String(r.organization_unit_id),
          departmentId: parsed.departmentId ?? (r.department_id as string | null),
          orgUnitId: parsed.orgUnitId ?? (r.department_id as string | null),
          createdByUserId: String(r.created_by_user_id),
          entityId: String(r.id),
        },
        scopeCtx
      )
    ) {
      continue;
    }
    const candidates = ['UNDER_REVIEW', 'VERIFIED', 'APPROVED', 'RETURNED', 'REJECTED', 'DRAFT', 'SUBMITTED'] as const;
    const permittedNextStatuses: string[] = [];
    let sodBlockedReason: string | undefined;
    for (const next of candidates) {
      const chk = canTransitionOperationalRecord(caller, parsed, next, scopeCtx.locations, scopeCtx.enforceStrictLocationScope);
      if (chk.allowed) permittedNextStatuses.push(next);
      else if (!sodBlockedReason && chk.reason?.includes('Segregation')) sodBlockedReason = chk.reason;
    }
    const att = attCounts.get(String(r.id)) || { total: 0, verified: 0 };
    const sla = computeWorkflowOverdueDays(Number(r.updated_at), status);
    queue.push({
      key: `RECORD:${r.id}`,
      entityType: 'RECORD',
      entityId: String(r.id),
      code: String(r.reference_code),
      title: String(r.title),
      module: mod,
      locationId: String(r.location_id),
      confidentiality: conf,
      status,
      entityRevision: Number(r.version_number || 1),
      createdByUserId: String(r.created_by_user_id),
      updatedAt: Number(r.updated_at),
      overdueDays: sla.overdueDays,
      isOverdue: sla.isOverdue,
      autoApproveAllowed: false,
      permittedNextStatuses,
      ...(sodBlockedReason ? { sodBlockedReason } : {}),
      attachmentsCount: att.total,
      verifiedAttachmentsCount: att.verified,
      returnReason: (r.return_reason as string | null) ?? undefined,
    });
  }

  // 2. Plans
  const planRows = db.prepare('SELECT * FROM plans ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  for (const r of planRows) {
    const status = String(r.status) as PlanningLifecycleStatus;
    if (!includeStatus(status)) continue;
    const parsed = JSON.parse(String(r.payload_json)) as AnyPlanRecord & {
      departmentId?: string;
      orgUnitId?: string;
      responsibleOfficerId?: string;
    };
    if (
      !isEntityWithinScope(
        db,
        caller,
        {
          locationId: String(r.location_id),
          organizationUnitId: String(r.organization_unit_id),
          departmentId: parsed.departmentId ?? (r.department_id as string | null),
          orgUnitId: parsed.orgUnitId ?? (r.org_unit_id as string | null) ?? (r.department_id as string | null),
          assigneeUserId: parsed.responsibleOfficerId ?? null,
          createdByUserId: String(r.created_by_user_id),
          entityId: String(r.id),
        },
        scopeCtx
      )
    ) {
      continue;
    }
    const candidates: PlanningLifecycleStatus[] = [
      'VALIDATED',
      'DEPARTMENT_REVIEW',
      'SUPERVISOR_REVIEW',
      'BUDGET_REVIEW',
      'APPROVED',
      'ACTIVE',
      'RETURNED_FOR_REVISION',
      'CLOSED',
      'ARCHIVED',
    ];
    const permittedNextStatuses: string[] = [];
    let sodBlockedReason: string | undefined;
    for (const next of candidates) {
      const chk = canTransitionPlanStatus(
        caller,
        { status, createdByUserId: String(r.created_by_user_id), locationId: String(r.location_id) },
        next,
        scopeCtx.locations,
        scopeCtx.enforceStrictLocationScope
      );
      if (chk.allowed) permittedNextStatuses.push(next);
      else if (!sodBlockedReason && chk.reason?.includes('Segregation')) sodBlockedReason = chk.reason;
    }
    const att = attCounts.get(String(r.id)) || { total: 0, verified: 0 };
    const sla = computeWorkflowOverdueDays(Number(r.updated_at), status);
    queue.push({
      key: `PLAN:${r.id}`,
      entityType: 'PLAN',
      entityId: String(r.id),
      code: String(r.plan_code),
      title: String(r.title),
      module: String(r.module),
      locationId: String(r.location_id),
      confidentiality: 'PUBLIC_INTERNAL',
      status,
      entityRevision: Number(r.version_number || 1),
      createdByUserId: String(r.created_by_user_id),
      updatedAt: Number(r.updated_at),
      overdueDays: sla.overdueDays,
      isOverdue: sla.isOverdue,
      autoApproveAllowed: false,
      permittedNextStatuses,
      ...(sodBlockedReason ? { sodBlockedReason } : {}),
      attachmentsCount: att.total,
      verifiedAttachmentsCount: att.verified,
      returnReason: (r.return_reason as string | null) ?? undefined,
    });
  }

  // 3. Reports (Standardized, O4, Institutional)
  if (profile.planningReporting.view_reports) {
    const repRows = db.prepare('SELECT * FROM reports ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
    for (const r of repRows) {
      const status = String(r.status) as ReportLifecycleStatus;
      if (!includeStatus(status)) continue;
      const conf = r.confidentiality as ConfidentialityTier;
      const modScope = String(r.module_scope) as ModuleCode | 'ALL';
      if (!canReadConfidential(caller, conf) || (modScope === 'M15' && !canM15)) continue;
      const parsed = JSON.parse(String(r.body_json)) as { departmentId?: string; orgUnitId?: string };
      if (
        !isEntityWithinScope(
          db,
          caller,
          {
            locationId: String(r.location_id),
            organizationUnitId: String(r.organization_unit_id),
            departmentId: parsed.departmentId ?? null,
            orgUnitId: parsed.orgUnitId ?? (r.org_unit_id as string | null) ?? parsed.departmentId ?? null,
            createdByUserId: String(r.created_by_user_id),
            entityId: String(r.id),
          },
          scopeCtx
        )
      ) {
        continue;
      }
      const kind = String(r.report_kind);
      const qType: WorkflowQueueItemDto['entityType'] =
        kind === 'STANDARDIZED' ? 'STANDARDIZED_REPORT' : kind === 'O4' ? 'O4_REPORT' : 'LEGACY_REPORT';
      const candidates: ReportLifecycleStatus[] = [
        'VALIDATED',
        'SUBMITTED',
        'UNDER_REVIEW',
        'VERIFIED',
        'APPROVED',
        'RETURNED_FOR_CORRECTION',
        'ARCHIVED',
      ];
      const permittedNextStatuses: string[] = [];
      let sodBlockedReason: string | undefined;
      for (const next of candidates) {
        const chk = canTransitionReportStatus(
          caller,
          {
            status,
            createdByUserId: String(r.created_by_user_id),
            locationId: String(r.location_id),
            confidentiality: conf,
            moduleScope: modScope,
          },
          next,
          scopeCtx.locations,
          scopeCtx.enforceStrictLocationScope
        );
        if (chk.allowed) permittedNextStatuses.push(next);
        else if (!sodBlockedReason && chk.reason?.includes('Segregation')) sodBlockedReason = chk.reason;
      }
      const att = attCounts.get(String(r.id)) || { total: 0, verified: 0 };
      const sla = computeWorkflowOverdueDays(Number(r.updated_at), status);
      queue.push({
        key: `${qType}:${r.id}`,
        entityType: qType,
        entityId: String(r.id),
        code: String(r.report_code),
        title: String(r.title),
        module: modScope,
        locationId: String(r.location_id),
        confidentiality: conf,
        status,
        entityRevision: Number(r.version_number || 1),
        createdByUserId: String(r.created_by_user_id),
        updatedAt: Number(r.updated_at),
        overdueDays: sla.overdueDays,
        isOverdue: sla.isOverdue,
        autoApproveAllowed: false,
        permittedNextStatuses,
        ...(sodBlockedReason ? { sodBlockedReason } : {}),
        attachmentsCount: att.total,
        verifiedAttachmentsCount: att.verified,
        returnReason: (r.return_reason as string | null) ?? undefined,
      });
    }
  }

  // 4. Documents
  const docRows = db.prepare('SELECT * FROM documents ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  for (const r of docRows) {
    const status = String(r.status) as DocumentRecord['status'];
    if (!includeStatus(status)) continue;
    const conf = r.confidentiality as ConfidentialityTier;
    const mod = String(r.module) as ModuleCode;
    if (!canReadConfidential(caller, conf) || (mod === 'M15' && !canM15)) continue;
    const parsed = JSON.parse(String(r.payload_json)) as DocumentRecord & { departmentId?: string; orgUnitId?: string };
    if (
      !isEntityWithinScope(
        db,
        caller,
        {
          locationId: String(r.location_id),
          organizationUnitId: String(r.organization_unit_id),
          departmentId: parsed.departmentId ?? null,
          orgUnitId: parsed.orgUnitId ?? parsed.departmentId ?? null,
          createdByUserId: String(r.created_by_user_id),
          entityId: String(r.id),
        },
        scopeCtx
      )
    ) {
      continue;
    }
    const candidates: DocumentRecord['status'][] = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'DISTRIBUTED', 'RETURNED', 'REJECTED'];
    const permittedNextStatuses: string[] = [];
    let sodBlockedReason: string | undefined;
    for (const next of candidates) {
      const chk = canMutateDocumentRecord(
        caller,
        { ...parsed, status: next },
        false,
        parsed,
        scopeCtx.locations,
        scopeCtx.enforceStrictLocationScope
      );
      if (chk.allowed) permittedNextStatuses.push(next);
      else if (!sodBlockedReason && chk.reason?.includes('Segregation')) sodBlockedReason = chk.reason;
    }
    const att = attCounts.get(String(r.id)) || { total: 0, verified: 0 };
    const sla = computeWorkflowOverdueDays(Number(r.updated_at), status);
    queue.push({
      key: `DOCUMENT:${r.id}`,
      entityType: 'DOCUMENT',
      entityId: String(r.id),
      code: String(r.doc_code),
      title: String(r.title),
      module: mod,
      locationId: String(r.location_id),
      confidentiality: conf,
      status,
      entityRevision: Number(r.current_version || 1),
      createdByUserId: String(r.created_by_user_id),
      updatedAt: Number(r.updated_at),
      overdueDays: sla.overdueDays,
      isOverdue: sla.isOverdue,
      autoApproveAllowed: false,
      permittedNextStatuses,
      ...(sodBlockedReason ? { sodBlockedReason } : {}),
      attachmentsCount: att.total,
      verifiedAttachmentsCount: att.verified,
      returnReason: (r.return_reason as string | null) ?? undefined,
    });
  }

  // 5. Tasks
  const taskRows = db.prepare('SELECT * FROM assignments ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  for (const r of taskRows) {
    const status = String(r.status) as TaskRecord['status'];
    if (!includeStatus(status)) continue;
    const parsed = JSON.parse(String(r.payload_json)) as TaskRecord & { departmentId?: string; orgUnitId?: string };
    if (
      !isEntityWithinScope(
        db,
        caller,
        {
          locationId: String(r.location_id),
          organizationUnitId: String(r.organization_unit_id),
          departmentId: parsed.departmentId ?? null,
          orgUnitId: parsed.orgUnitId ?? null,
          assigneeUserId: String(r.assignee_user_id),
          createdByUserId: String(r.created_by_user_id),
          entityId: String(r.id),
        },
        scopeCtx
      )
    ) {
      continue;
    }
    const candidates: TaskRecord['status'][] = ['IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'RETURNED', 'COMPLETED'];
    const permittedNextStatuses: string[] = [];
    let sodBlockedReason: string | undefined;
    for (const next of candidates) {
      const chk = canTransitionTask(caller, parsed, next);
      if (chk.allowed) permittedNextStatuses.push(next);
      else if (!sodBlockedReason && chk.reason?.includes('Segregation')) sodBlockedReason = chk.reason;
    }
    const att = attCounts.get(String(r.id)) || { total: 0, verified: 0 };
    const sla = computeWorkflowOverdueDays(Number(r.updated_at), status);
    queue.push({
      key: `TASK:${r.id}`,
      entityType: 'TASK',
      entityId: String(r.id),
      code: parsed.horizon || 'TASK',
      title: String(r.title),
      module: String(r.module),
      locationId: String(r.location_id),
      confidentiality: 'PUBLIC_INTERNAL',
      status,
      entityRevision: Number(r.version_number || 1),
      createdByUserId: String(r.created_by_user_id),
      updatedAt: Number(r.updated_at),
      overdueDays: sla.overdueDays,
      isOverdue: sla.isOverdue,
      autoApproveAllowed: false,
      permittedNextStatuses,
      ...(sodBlockedReason ? { sodBlockedReason } : {}),
      attachmentsCount: att.total,
      verifiedAttachmentsCount: att.verified,
      returnReason: (r.return_reason as string | null) ?? undefined,
    });
  }

  // 6. Indicators
  const indRows = db.prepare('SELECT * FROM indicators ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  for (const r of indRows) {
    const status = String(r.status) as IndicatorRecord['status'];
    if (!includeStatus(status)) continue;
    const mod = String(r.module) as ModuleCode;
    const parsed = JSON.parse(String(r.payload_json)) as IndicatorRecord & { departmentId?: string; orgUnitId?: string };
    if (
      !isEntityWithinScope(
        db,
        caller,
        {
          locationId: String(r.location_id),
          organizationUnitId: String(r.organization_unit_id),
          departmentId: parsed.departmentId ?? (r.department_id as string | null),
          orgUnitId: parsed.orgUnitId ?? (r.department_id as string | null),
          createdByUserId: String(r.created_by_user_id),
          entityId: String(r.id),
        },
        scopeCtx
      )
    ) {
      continue;
    }
    const candidates: IndicatorRecord['status'][] = ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'APPROVED', 'RETURNED', 'REJECTED'];
    const permittedNextStatuses: string[] = [];
    let sodBlockedReason: string | undefined;
    for (const next of candidates) {
      const chk = canTransitionIndicatorRecord(caller, parsed, next, scopeCtx.locations, scopeCtx.enforceStrictLocationScope);
      if (chk.allowed) permittedNextStatuses.push(next);
      else if (!sodBlockedReason && chk.reason?.includes('Segregation')) sodBlockedReason = chk.reason;
    }
    const att = attCounts.get(String(r.id)) || { total: 0, verified: 0 };
    const sla = computeWorkflowOverdueDays(Number(r.updated_at), status);
    queue.push({
      key: `INDICATOR:${r.id}`,
      entityType: 'INDICATOR',
      entityId: String(r.id),
      code: String(r.code),
      title: String(r.name),
      module: mod,
      locationId: String(r.location_id),
      confidentiality: 'PUBLIC_INTERNAL',
      status,
      entityRevision: Number(r.version_number || 1),
      createdByUserId: String(r.created_by_user_id),
      updatedAt: Number(r.updated_at),
      overdueDays: sla.overdueDays,
      isOverdue: sla.isOverdue,
      autoApproveAllowed: false,
      permittedNextStatuses,
      ...(sodBlockedReason ? { sodBlockedReason } : {}),
      attachmentsCount: att.total,
      verifiedAttachmentsCount: att.verified,
      returnReason: (r.return_reason as string | null) ?? undefined,
    });
  }

  return queue.sort((a, b) => {
    if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
    if (a.overdueDays !== b.overdueDays) return b.overdueDays - a.overdueDays;
    return b.updatedAt - a.updatedAt;
  });
}

// ---------- Bounded Admin-Authorized Delegations ----------

export function listDelegationsServer(db: DatabaseSync, caller: UserAccount): WorkflowDelegationRecord[] {
  const isAdmin = caller.roleCode === 'ADMIN';
  const rows = (
    isAdmin
      ? db
          .prepare(
            `SELECT d.*, delegator.name AS delegator_name, delegate.name AS delegate_name
             FROM workflow_delegations d
             LEFT JOIN users delegator ON delegator.id = d.delegator_user_id
             LEFT JOIN users delegate ON delegate.id = d.delegate_user_id
             ORDER BY d.created_at DESC`
          )
          .all()
      : db
          .prepare(
            `SELECT d.*, delegator.name AS delegator_name, delegate.name AS delegate_name
             FROM workflow_delegations d
             LEFT JOIN users delegator ON delegator.id = d.delegator_user_id
             LEFT JOIN users delegate ON delegate.id = d.delegate_user_id
             WHERE d.delegator_user_id = ? OR d.delegate_user_id = ?
             ORDER BY d.created_at DESC`
          )
          .all(caller.id, caller.id)
  ) as Array<Record<string, unknown>>;

  return rows.map(mapDelegationRow);
}

export function createDelegationServer(
  db: DatabaseSync,
  caller: UserAccount,
  input: {
    delegatorUserId: string;
    delegateUserId: string;
    scopeType?: WorkflowDelegationRecord['scopeType'];
    scopeLocationId: string;
    scopeDepartmentId?: string | null;
    reason: string;
    effectiveFrom: number;
    effectiveTo: number;
  }
): WorkflowDelegationRecord {
  const loadUser = (uid: string): UserAccount | undefined => {
    const r = db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      roleCode: String(r.role_code) as RoleCode,
      organizationUnitId: String(r.organization_unit_id),
      departmentId: (r.department_id as string | null) ?? undefined,
      assignedLocationId: String(r.assigned_location_id),
      active: Number(r.active) === 1,
      lastActiveAt: Number(r.last_active_at || 0),
    };
  };

  const delegator = loadUser(input.delegatorUserId);
  const delegate = loadUser(input.delegateUserId);
  const guard = validateDelegationCreation({
    actor: caller,
    delegator,
    delegate,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo,
    reason: input.reason,
    scopeLocationId: input.scopeLocationId,
  });
  if (!guard.allowed || !delegator || !delegate) {
    throw new AppError(403, 'FORBIDDEN', guard.reason || 'Delegation authorization denied.');
  }

  const id = `del-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const createdAt = Date.now();
  const scopeType = input.scopeType || 'GEOGRAPHIC';

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO workflow_delegations (
        id, delegator_user_id, delegate_user_id, delegate_role, scope_type,
        scope_location_id, scope_department_id, reason, effective_from, effective_to,
        authorized_by_admin_id, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`
    ).run(
      id,
      delegator.id,
      delegate.id,
      delegator.roleCode,
      scopeType,
      input.scopeLocationId,
      input.scopeDepartmentId ?? null,
      input.reason.trim(),
      input.effectiveFrom,
      input.effectiveTo,
      caller.id,
      createdAt
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'WORKFLOW_DELEGATION_GRANTED',
      entityType: 'WORKFLOW',
      entityId: id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `ADMIN authorized bounded delegation "${id}" from ${delegator.name} (${delegator.roleCode}) to ${delegate.name} for scope ${scopeType}:${input.scopeLocationId}.`,
      decision: 'DELEGATE',
      justification: input.reason.trim(),
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
    });
    bumpServerRevision(db);
  });

  const saved = db
    .prepare(
      `SELECT d.*, delegator.name AS delegator_name, delegate.name AS delegate_name
       FROM workflow_delegations d
       LEFT JOIN users delegator ON delegator.id = d.delegator_user_id
       LEFT JOIN users delegate ON delegate.id = d.delegate_user_id
       WHERE d.id = ?`
    )
    .get(id) as Record<string, unknown>;
  return mapDelegationRow(saved);
}

export function revokeDelegationServer(
  db: DatabaseSync,
  caller: UserAccount,
  delegationId: string,
  reason = 'Revoked by administrator'
): WorkflowDelegationRecord {
  const row = db
    .prepare('SELECT * FROM workflow_delegations WHERE id = ?')
    .get(delegationId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Workflow delegation "${delegationId}" not found.`);
  }
  if (caller.roleCode !== 'ADMIN' && String(row.delegator_user_id) !== caller.id) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN or the delegator may revoke a bounded delegation.');
  }

  const now = Date.now();
  runInTransaction(db, () => {
    db.prepare(
      `UPDATE workflow_delegations SET status = 'REVOKED', revoked_at = ?, revoke_reason = ? WHERE id = ?`
    ).run(now, reason.trim() || 'Revoked', delegationId);

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'WORKFLOW_DELEGATION_REVOKED',
      entityType: 'WORKFLOW',
      entityId: delegationId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Revoked workflow delegation "${delegationId}": ${reason.trim() || 'Revoked'}.`,
      decision: 'REVOKE_DELEGATION',
      justification: reason.trim() || 'Revoked',
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
    });
    bumpServerRevision(db);
  });

  const updated = db
    .prepare(
      `SELECT d.*, delegator.name AS delegator_name, delegate.name AS delegate_name
       FROM workflow_delegations d
       LEFT JOIN users delegator ON delegator.id = d.delegator_user_id
       LEFT JOIN users delegate ON delegate.id = d.delegate_user_id
       WHERE d.id = ?`
    )
    .get(delegationId) as Record<string, unknown>;
  return mapDelegationRow(updated);
}

// ---------- Manual Workflow Escalation (Zero Auto-Approval) ----------

export function listEscalationsServer(db: DatabaseSync, caller: UserAccount): WorkflowEscalationRecord[] {
  const canM15 = getRoleProfile(caller.roleCode).canAccessM15Confidential;
  const rows = db
    .prepare(
      `SELECT e.*, u.name AS escalated_by_name
       FROM workflow_escalations e
       LEFT JOIN users u ON u.id = e.escalated_by_user_id
       ORDER BY e.created_at DESC LIMIT 200`
    )
    .all() as Array<Record<string, unknown>>;

  return rows
    .filter((r) => canM15 || !String(r.entity_id).toLowerCase().includes('m15'))
    .map((r) => ({
      id: String(r.id),
      entityType: String(r.entity_type),
      entityId: String(r.entity_id),
      entityRevision: Number(r.entity_revision || 1),
      workflowDefinitionId: String(r.workflow_definition_id),
      escalatedByUserId: String(r.escalated_by_user_id),
      escalatedByName: r.escalated_by_name ? String(r.escalated_by_name) : undefined,
      escalatedToRole: String(r.escalated_to_role) as RoleCode,
      reason: String(r.reason),
      overdueDays: Number(r.overdue_days || 0),
      status: String(r.status) as WorkflowEscalationRecord['status'],
      createdAt: Number(r.created_at),
      resolvedAt: typeof r.resolved_at === 'number' ? r.resolved_at : null,
    }));
}

export function escalateWorkflowItemServer(
  db: DatabaseSync,
  caller: UserAccount,
  input: {
    entityType: WorkflowTransitionRequestDto['entityType'];
    entityId: string;
    escalatedToRole?: RoleCode;
    reason: string;
  }
): { escalation: WorkflowEscalationRecord; autoApproved: false; statusUnchanged: string } {
  if (!input.reason || input.reason.trim().length < 4) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Escalation requires an explicit reason of at least 4 characters.');
  }
  const snap = loadEntityWorkflowSnapshot(db, input.entityType, input.entityId);
  const profile = getRoleProfile(caller.roleCode);
  if (!canReadConfidential(caller, snap.confidentiality) || (snap.module === 'M15' && !profile.canAccessM15Confidential)) {
    throw new AppError(403, 'CONFIDENTIALITY_VIOLATION', 'Insufficient confidentiality clearance to escalate this item.');
  }

  const sla = computeWorkflowOverdueDays(snap.updatedAt, snap.status);
  const targetRole: RoleCode =
    input.escalatedToRole ||
    (snap.confidentiality === 'CONFIDENTIAL_M15'
      ? 'CASE_OFFICER'
      : snap.confidentiality === 'CONFIDENTIAL_HR'
        ? 'HR_MANAGER'
        : 'ADMIN');

  const id = `esc-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const createdAt = Date.now();

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO workflow_escalations (
        id, entity_type, entity_id, entity_revision, workflow_definition_id,
        escalated_by_user_id, escalated_to_role, reason, overdue_days, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`
    ).run(
      id,
      snap.normalizedEntityType,
      snap.entityId,
      snap.revision,
      ACTIVE_WORKFLOW_DEFINITION_ID,
      caller.id,
      targetRole,
      input.reason.trim(),
      sla.overdueDays,
      createdAt
    );

    emitEscalationNotification(db, {
      actor: caller,
      entityId: snap.entityId,
      entityCode: snap.code,
      entityTitle: snap.title,
      confidentiality: snap.confidentiality,
      module: snap.module as ModuleCode | 'ALL',
      escalatedToRole: targetRole,
      overdueDays: sla.overdueDays,
      reason: input.reason.trim(),
    });

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'WORKFLOW_ESCALATION_RAISED',
      entityType: 'WORKFLOW',
      entityId: snap.entityId,
      confidentiality: snap.confidentiality,
      summary: `Manual escalation raised for ${snap.code} (${snap.status}) to ${targetRole} (overdue ${sla.overdueDays}d). Status unchanged; auto-approval disabled.`,
      previousState: snap.status,
      newState: snap.status,
      revisionNumber: snap.revision,
      decision: 'ESCALATE',
      justification: input.reason.trim(),
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
    });
    bumpServerRevision(db);
  });

  return {
    escalation: {
      id,
      entityType: snap.normalizedEntityType,
      entityId: snap.entityId,
      entityRevision: snap.revision,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      escalatedByUserId: caller.id,
      escalatedByName: caller.name,
      escalatedToRole: targetRole,
      reason: input.reason.trim(),
      overdueDays: sla.overdueDays,
      status: 'OPEN',
      createdAt,
      resolvedAt: null,
    },
    autoApproved: false,
    statusUnchanged: snap.status,
  };
}
