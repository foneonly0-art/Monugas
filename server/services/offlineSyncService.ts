import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ApiErrorCode,
  OfflineSyncConflictItem,
  OfflineSyncMutation,
  OfflineSyncPullResult,
  OfflineSyncPushRequest,
  OfflineSyncPushResult,
  OfflineSyncReceipt,
  SyncConflictKind,
} from '../../src/lib/apiContracts.ts';
import type {
  AnnualPlan,
  DocumentRecord,
  LocationUnit,
  MonitoringRecord,
  MonthlyPlan,
  O4Report,
  OperationalRecord,
  QuarterlyPlan,
  Report,
  StandardizedReportInstance,
  StrategicPlan,
  TaskRecord,
  UserAccount,
  WeeklyPlan,
} from '../../src/types/bqqu';
import { CALENDAR_RULE_VERSION } from '../../src/lib/institutionalConfig.ts';
import { getServerRevision, runInTransaction } from '../db/database.ts';
import { AppError } from '../middleware/errorHandler.ts';
import {
  listAssignments,
  listFiscalPeriods,
  listPlans,
  upsertAssignment,
  upsertPlan,
} from './activityAndPlanningService.ts';
import {
  appendAuditEvent,
  listAttachments,
  listDocuments,
  listNotificationsForUser,
  listUnifiedApprovals,
  upsertDocument,
} from './evidenceAndGovernanceService.ts';
import {
  getActiveConfigurationVersion,
  listInstitutionalDepartments,
} from './institutionalConfigService.ts';
import {
  deleteOperationalRecord,
  listIndicators,
  listOperationalRecords,
  listReportsByKind,
  saveReportServer,
  transitionOperationalRecord,
  upsertIndicator,
  upsertMonitoringObservation,
  upsertOperationalRecord,
} from './monitoringAndReportingService.ts';
import {
  getOrganizationConfig,
  listDepartments,
  listScopedLocations,
  upsertLocationUnit,
} from './organizationAndGeoService.ts';
import { executeWorkflowTransitionServer } from './workflowGovernanceService.ts';

export function checkIdempotencyCache(
  db: DatabaseSync,
  idempotencyKey: string | undefined,
  method: string,
  route: string,
  actorUserId: string
): { hit: boolean; statusCode?: number; responseObj?: unknown } {
  if (!idempotencyKey || !idempotencyKey.trim()) return { hit: false };
  const row = db
    .prepare('SELECT method, route, actor_user_id, status_code, response_json FROM idempotency_keys WHERE idempotency_key = ?')
    .get(idempotencyKey.trim()) as
    | { method: string; route: string; actor_user_id: string; status_code: number; response_json: string }
    | undefined;

  if (!row) return { hit: false };
  if (row.actor_user_id !== actorUserId || row.route !== route || row.method !== method) {
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      `Idempotency-Key "${idempotencyKey}" was already used for a different route or operator.`
    );
  }
  return {
    hit: true,
    statusCode: row.status_code,
    responseObj: JSON.parse(row.response_json),
  };
}

export function storeIdempotencyResult(
  db: DatabaseSync,
  idempotencyKey: string | undefined,
  method: string,
  route: string,
  actorUserId: string,
  statusCode: number,
  responseObj: unknown
): void {
  if (!idempotencyKey || !idempotencyKey.trim()) return;
  db.prepare(
    `INSERT OR IGNORE INTO idempotency_keys (
      idempotency_key, method, route, actor_user_id, status_code, response_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    idempotencyKey.trim(),
    method,
    route,
    actorUserId,
    statusCode,
    JSON.stringify(responseObj),
    Date.now()
  );
}

function classifyAppErrorConflict(code: ApiErrorCode): SyncConflictKind {
  switch (code) {
    case 'SCOPE_VIOLATION':
      return 'SCOPE_VIOLATION';
    case 'FORBIDDEN':
    case 'SOD_VIOLATION':
    case 'CONFIDENTIALITY_VIOLATION':
      return 'PERMISSION_REVOKED';
    case 'UNAUTHORIZED':
      return 'AUTH_EXPIRED';
    case 'NOT_FOUND':
      return 'SERVER_DELETED';
    case 'PERIOD_CLOSED':
      return 'PERIOD_CLOSED';
    case 'DUPLICATE_REPORT_CONFLICT':
      return 'DUPLICATE_CONFLICT';
    case 'PLAN_IMMUTABLE':
    case 'REPORT_IMMUTABLE':
      return 'VERSION_CONFLICT';
    case 'VALIDATION_ERROR':
    case 'QUALITY_GATE_BLOCKED':
    case 'CHECKSUM_MISMATCH':
      return 'VALIDATION_ERROR';
    default:
      return 'VERSION_CONFLICT';
  }
}

interface ServerEntityState {
  exists: boolean;
  versionNumber: number;
  updatedAt: number;
  snapshot?: Record<string, unknown>;
}

function inspectServerEntityState(
  db: DatabaseSync,
  entityType: OfflineSyncMutation['entityType'],
  entityId: string
): ServerEntityState {
  if (entityType === 'RECORD') {
    const row = db
      .prepare('SELECT payload_json, version_number, updated_at FROM implementation_records WHERE id = ?')
      .get(entityId) as { payload_json: string; version_number?: number; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: Number(row.version_number || 1),
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.payload_json) as Record<string, unknown>,
    };
  }
  if (entityType === 'PLAN') {
    const row = db
      .prepare('SELECT payload_json, version_number, updated_at FROM plans WHERE id = ?')
      .get(entityId) as { payload_json: string; version_number: number; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: Number(row.version_number || 1),
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.payload_json) as Record<string, unknown>,
    };
  }
  if (entityType === 'TASK') {
    const row = db
      .prepare('SELECT payload_json, version_number, updated_at FROM assignments WHERE id = ?')
      .get(entityId) as { payload_json: string; version_number?: number; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: Number(row.version_number || 1),
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.payload_json) as Record<string, unknown>,
    };
  }
  if (entityType === 'INDICATOR') {
    const row = db
      .prepare('SELECT payload_json, version_number, updated_at FROM indicators WHERE id = ?')
      .get(entityId) as { payload_json: string; version_number?: number; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: Number(row.version_number || 1),
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.payload_json) as Record<string, unknown>,
    };
  }
  if (entityType === 'DOCUMENT') {
    const row = db
      .prepare('SELECT payload_json, current_version, updated_at FROM documents WHERE id = ?')
      .get(entityId) as { payload_json: string; current_version: number; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: Number(row.current_version || 1),
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.payload_json) as Record<string, unknown>,
    };
  }
  if (entityType === 'STANDARDIZED_REPORT') {
    const row = db
      .prepare('SELECT body_json, version_number, updated_at FROM reports WHERE id = ?')
      .get(entityId) as { body_json: string; version_number: number; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: Number(row.version_number || 1),
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.body_json) as Record<string, unknown>,
    };
  }
  if (entityType === 'LOCATION') {
    const row = db
      .prepare('SELECT id, code, name, level, parent_id, updated_at FROM locations WHERE id = ?')
      .get(entityId) as Record<string, unknown> | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: 1,
      updatedAt: Number(row.updated_at),
      snapshot: row,
    };
  }
  if (entityType === 'MONITORING') {
    const row = db
      .prepare('SELECT payload_json, updated_at FROM monitoring_observations WHERE id = ?')
      .get(entityId) as { payload_json: string; updated_at: number } | undefined;
    if (!row) return { exists: false, versionNumber: 0, updatedAt: 0 };
    return {
      exists: true,
      versionNumber: 1,
      updatedAt: Number(row.updated_at),
      snapshot: JSON.parse(row.payload_json) as Record<string, unknown>,
    };
  }
  return { exists: false, versionNumber: 0, updatedAt: 0 };
}

function assertRevisionMatchIfProvided(
  db: DatabaseSync,
  mut: OfflineSyncMutation
): OfflineSyncConflictItem | null {
  const hasBaseUpdatedAt = typeof mut.baseUpdatedAt === 'number' && mut.baseUpdatedAt > 0;
  const hasBaseVersion = typeof mut.baseVersion === 'number' && mut.baseVersion > 0;
  if (!hasBaseUpdatedAt && !hasBaseVersion) return null;

  const current = inspectServerEntityState(db, mut.entityType, mut.entityId);
  if (!current.exists) {
    if (mut.operation === 'TRANSITION' || mut.operation === 'DELETE') {
      return {
        clientMutationId: mut.clientMutationId,
        entityId: mut.entityId,
        code: 'NOT_FOUND',
        conflictKind: 'SERVER_DELETED',
        reason: `${mut.entityType} "${mut.entityId}" no longer exists on the server (deleted or never created).`,
      };
    }
    return null;
  }

  const versionStale = hasBaseVersion && current.versionNumber > (mut.baseVersion as number);
  const timestampStale = hasBaseUpdatedAt && current.updatedAt > (mut.baseUpdatedAt as number);
  if (versionStale || timestampStale) {
    return {
      clientMutationId: mut.clientMutationId,
      entityId: mut.entityId,
      code: 'CONFLICT',
      conflictKind: 'VERSION_CONFLICT',
      reason: `Server record for ${mut.entityType} "${mut.entityId}" changed since offline edit (server rev v${current.versionNumber} @ ${current.updatedAt}, client base ${hasBaseVersion ? `v${mut.baseVersion}` : ''} @ ${mut.baseUpdatedAt ?? 'unknown'}).`,
      serverVersion: current.versionNumber,
      serverUpdatedAt: current.updatedAt,
      serverSnapshot: current.snapshot,
    };
  }
  return null;
}

export function pushOfflineMutations(
  db: DatabaseSync,
  caller: UserAccount,
  reqBody: OfflineSyncPushRequest,
  idempotencyKey: string,
  requestId?: string
): OfflineSyncPushResult {
  if (!idempotencyKey?.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required for /sync/push.');
  }
  if (!reqBody || !Array.isArray(reqBody.mutations)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Sync push body must contain a mutations array.');
  }

  const existingBatch = db
    .prepare('SELECT result_json FROM offline_sync_batches WHERE idempotency_key = ?')
    .get(idempotencyKey.trim()) as { result_json: string } | undefined;
  if (existingBatch) {
    return JSON.parse(existingBatch.result_json) as OfflineSyncPushResult;
  }

  const appliedIds: string[] = [];
  const receipts: OfflineSyncReceipt[] = [];
  const conflicts: OfflineSyncConflictItem[] = [];

  for (const mut of reqBody.mutations) {
    try {
      const conflictCheck = assertRevisionMatchIfProvided(db, mut);
      if (conflictCheck) {
        conflicts.push(conflictCheck);
        continue;
      }

      let serverVersion = 1;
      let serverUpdatedAt = Date.now();

      if (
        mut.operation === 'TRANSITION' &&
        (mut.entityType === 'RECORD' ||
          mut.entityType === 'PLAN' ||
          mut.entityType === 'TASK' ||
          mut.entityType === 'INDICATOR' ||
          mut.entityType === 'DOCUMENT' ||
          mut.entityType === 'STANDARDIZED_REPORT')
      ) {
        const nextStatus = String(mut.payload.nextStatus || mut.payload.status || '');
        const reason = typeof mut.payload.justification === 'string'
          ? mut.payload.justification
          : typeof mut.payload.comment === 'string'
            ? mut.payload.comment
            : typeof mut.payload.reason === 'string'
              ? mut.payload.reason
              : '';
        const delegationId = typeof mut.payload.delegationId === 'string' ? mut.payload.delegationId : undefined;
        const result = executeWorkflowTransitionServer(
          db,
          caller,
          {
            entityType: mut.entityType,
            entityId: mut.entityId,
            nextStatus,
            comment: reason,
            justification: reason,
            expectedRevision: mut.baseVersion,
            delegationId,
          },
          requestId,
          idempotencyKey
        );
        serverVersion = result.revisionNumber;
        serverUpdatedAt = Date.now();
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'RECORD') {
        if (mut.operation === 'DELETE') {
          deleteOperationalRecord(db, caller, mut.entityId);
          appliedIds.push(mut.clientMutationId);
        } else if (mut.operation === 'UPSERT') {
          const saved = upsertOperationalRecord(
            db,
            caller,
            mut.payload as unknown as OperationalRecord,
            requestId,
            idempotencyKey
          );
          serverUpdatedAt = saved.updatedAt;
          appliedIds.push(mut.clientMutationId);
        }
      } else if (mut.entityType === 'PLAN' && mut.operation === 'UPSERT') {
        const tier = (mut.payload.tier as 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY') || 'ANNUAL';
        const saved = upsertPlan(db, caller, tier, mut.payload as unknown as StrategicPlan, requestId, idempotencyKey);
        serverVersion = saved.versionNumber || 1;
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'TASK' && mut.operation === 'UPSERT') {
        const saved = upsertAssignment(db, caller, mut.payload as unknown as TaskRecord);
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'INDICATOR' && mut.operation === 'UPSERT') {
        const saved = upsertIndicator(db, caller, mut.payload as unknown as Parameters<typeof upsertIndicator>[2]);
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'DOCUMENT' && mut.operation === 'UPSERT') {
        const saved = upsertDocument(db, caller, mut.payload as unknown as DocumentRecord, requestId, idempotencyKey);
        serverVersion = saved.currentVersion || 1;
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'STANDARDIZED_REPORT' && mut.operation === 'UPSERT') {
        const saved = saveReportServer(db, caller, 'STANDARDIZED', mut.payload as unknown as StandardizedReportInstance) as StandardizedReportInstance;
        serverVersion = saved.revisionNumber || 1;
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'LOCATION' && mut.operation === 'UPSERT') {
        const saved = upsertLocationUnit(db, caller, mut.payload as unknown as LocationUnit);
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else if (mut.entityType === 'MONITORING' && mut.operation === 'UPSERT') {
        const saved = upsertMonitoringObservation(db, caller, mut.payload as unknown as MonitoringRecord);
        serverUpdatedAt = saved.updatedAt;
        appliedIds.push(mut.clientMutationId);
      } else {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Unsupported sync entityType/operation: ${mut.entityType}/${mut.operation}.`
        );
      }

      receipts.push({
        clientMutationId: mut.clientMutationId,
        entityType: mut.entityType,
        entityId: mut.entityId,
        serverRevision: getServerRevision(db),
        serverVersion,
        serverUpdatedAt,
        acceptedAt: Date.now(),
      });
    } catch (err) {
      const appErr =
        err instanceof AppError
          ? err
          : new AppError(409, 'CONFLICT', err instanceof Error ? err.message : 'Sync mutation rejected.');
      const current = inspectServerEntityState(db, mut.entityType, mut.entityId);
      conflicts.push({
        clientMutationId: mut.clientMutationId,
        entityId: mut.entityId,
        code: appErr.code,
        conflictKind: classifyAppErrorConflict(appErr.code),
        reason: appErr.message,
        ...(current.exists
          ? {
              serverVersion: current.versionNumber,
              serverUpdatedAt: current.updatedAt,
            }
          : {}),
      });
    }
  }

  const batchId = `syn-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const serverRevision = getServerRevision(db);
  const result: OfflineSyncPushResult = {
    batchId,
    serverRevision,
    appliedIds,
    receipts,
    conflicts,
    rejectedCount: conflicts.length,
  };

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO offline_sync_batches (
        id, device_id, user_id, idempotency_key, client_revision, server_revision,
        mutation_count, applied_count, conflict_count, status, result_json, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      batchId,
      reqBody.deviceId || 'unknown-device',
      caller.id,
      idempotencyKey.trim(),
      reqBody.baseServerRevision || 0,
      serverRevision,
      reqBody.mutations.length,
      appliedIds.length,
      conflicts.length,
      conflicts.length === 0 ? 'COMPLETED' : 'PARTIAL_CONFLICTS',
      JSON.stringify(result),
      Date.now()
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'OFFLINE_SYNC_PUSH',
      entityType: 'BACKUP',
      entityId: batchId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Synchronized offline batch ${batchId}: ${appliedIds.length} applied, ${conflicts.length} conflicts.`,
      requestId,
      idempotencyKey,
    });
  });

  return result;
}

export function pullSynchronizedState(db: DatabaseSync, caller: UserAccount): OfflineSyncPullResult {
  const allPlans = listPlans(db, caller);
  const strategicPlans = allPlans.filter((p) => p.tier === 'STRATEGIC').map((p) => p.plan as StrategicPlan);
  const annualPlans = allPlans.filter((p) => p.tier === 'ANNUAL').map((p) => p.plan as AnnualPlan);
  const quarterlyPlans = allPlans.filter((p) => p.tier === 'QUARTERLY').map((p) => p.plan as QuarterlyPlan);
  const monthlyPlans = allPlans.filter((p) => p.tier === 'MONTHLY').map((p) => p.plan as MonthlyPlan);
  const weeklyPlans = allPlans.filter((p) => p.tier === 'WEEKLY').map((p) => p.plan as WeeklyPlan);
  const activeCfgVer = getActiveConfigurationVersion(db);

  return {
    serverRevision: getServerRevision(db),
    pulledAt: Date.now(),
    configurationVersion: String(activeCfgVer?.versionNumber ?? 1),
    configHashSha256: activeCfgVer?.sha256Checksum ?? '',
    calendarRuleVersion: activeCfgVer?.calendarRuleVersion ?? CALENDAR_RULE_VERSION,
    policyActivation: 'DRAFT_NOT_ACTIVATED',
    config: getOrganizationConfig(db),
    departments: listDepartments(db),
    institutionalDepartments: listInstitutionalDepartments(db),
    locations: listScopedLocations(db, caller),
    fiscalPeriods: listFiscalPeriods(db),
    records: listOperationalRecords(db, caller),
    tasks: listAssignments(db, caller),
    indicators: listIndicators(db, caller),
    documents: listDocuments(db, caller),
    strategicPlans,
    annualPlans,
    quarterlyPlans,
    monthlyPlans,
    weeklyPlans,
    reports: listReportsByKind<Report>(db, caller, 'INSTITUTIONAL'),
    o4Reports: listReportsByKind<O4Report>(db, caller, 'O4'),
    standardizedReports: listReportsByKind<StandardizedReportInstance>(db, caller, 'STANDARDIZED'),
    notifications: listNotificationsForUser(db, caller),
    approvals: listUnifiedApprovals(db, caller),
    attachmentsMeta: listAttachments(db, caller),
  };
}
