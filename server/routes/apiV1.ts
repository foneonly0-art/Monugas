import type { DatabaseSync } from 'node:sqlite';
import express, { type Request, type Response, type Router } from 'express';
import {
  API_VERSION,
  SHARED_SERVICE_OWNERSHIP_MATRIX,
  type OfflineSyncPushRequest,
} from '../../src/lib/apiContracts.ts';
import type {
  DocumentRecord,
  IndicatorRecord,
  LocationUnit,
  MonitoringRecord,
  O4Report,
  OperationalRecord,
  OrganizationConfig,
  PlanScopeLevel,
  PlanningLifecycleStatus,
  RecordVerificationStatus,
  Report,
  ReportLifecycleStatus,
  ReportingPeriod,
  RoleCode,
  StandardizedReportInstance,
  TaskRecord,
} from '../../src/types/bqqu';
import { getServerRevision } from '../db/database.ts';
import {
  type AuthenticatedRequest,
  assertAuthenticated,
  requireAuth,
} from '../middleware/auth.ts';
import { AppError, getRequestId, sendSuccess } from '../middleware/errorHandler.ts';
import {
  createPlanRevisionDraftServer,
  getPlanningConsolidationSummary,
  listActivities,
  listActivityRevisions,
  listAssignments,
  listFiscalPeriods,
  listPlanRevisions,
  listPlans,
  transitionPlanStatusServer,
  updateActivityWithRevision,
  upsertAssignment,
  upsertFiscalPeriod,
  upsertPlan,
  type AnyPlanRecord,
} from '../services/activityAndPlanningService.ts';
import {
  getAttachmentMetadata,
  getAuthorizedAttachmentContent,
  listAttachments,
  listAuditEvents,
  listDocuments,
  listNotificationsForUser,
  listUnifiedApprovals,
  updateNotificationState,
  uploadEvidenceAttachment,
  upsertDocument,
  verifyAttachmentChecksum,
} from '../services/evidenceAndGovernanceService.ts';
import {
  ethiopianToIsoDate,
  fiscalPeriodForEthiopianDate,
  fiscalPeriodForIsoDate,
  fiscalYearRange,
  generateEfyFixtureSchedule,
  isoDateToEthiopian,
} from '../../src/lib/ethiopianCalendar.ts';
import {
  assignUserRoleGrant,
  claimFirstRunAccount,
  createUserAccount,
  getAuthBootstrapStatus,
  listUserRoleGrants,
  listUsersSafe,
  loginWithPasscode,
  provisionUserPasscodeOrRole,
  revokeSession,
  revokeUserRoleGrant,
} from '../services/identityAndAuthService.ts';
import {
  attemptWorkflowPolicyActivation,
  createOrgUnit,
  exportConfigurationBundle,
  getActiveConfigurationVersion,
  getReferenceDataBundle,
  getUnresolvedValidationSummary,
  getWorkflowPolicyState,
  importConfigurationBundle,
  listCanonicalActivities,
  listConfigurationVersions,
  listDuplicateGroups,
  listInstitutionalDecisions,
  listInstitutionalDepartments,
  listOrgUnits,
  listRoleReconciliation,
  publishConfigurationVersion,
  rollbackConfigurationVersion,
  validateWorkflowPolicyServer,
} from '../services/institutionalConfigService.ts';
import {
  buildDashboardReconciliationServer,
  buildDashboardSummary,
  createReportRevisionDraftServer,
  deleteOperationalRecord,
  generateAuthorizedAuditExport,
  generateAuthorizedRecordsExport,
  getReportingConfigurationSummary,
  listIndicators,
  listMonitoringObservations,
  listOperationalRecords,
  listReportRevisions,
  listReportsByKind,
  saveReportServer,
  transitionIndicator,
  transitionOperationalRecord,
  transitionReportStatusServer,
  upsertIndicator,
  upsertMonitoringObservation,
  upsertOperationalRecord,
  type ReportKind,
} from '../services/monitoringAndReportingService.ts';
import {
  checkIdempotencyCache,
  pullSynchronizedState,
  pushOfflineMutations,
  storeIdempotencyResult,
} from '../services/offlineSyncService.ts';
import {
  getGeoBoundaries,
  getLocalizationBundle,
  getOrganizationConfig,
  listDepartments,
  listHrStaffRestricted,
  listScopedLocations,
  updateOrganizationConfig,
  upsertDepartment,
  upsertLocationUnit,
} from '../services/organizationAndGeoService.ts';
import {
  createDelegationServer,
  escalateWorkflowItemServer,
  executeWorkflowTransitionServer,
  getWorkflowMatrixServer,
  listDelegationsServer,
  listEscalationsServer,
  listUnifiedWorkflowQueueServer,
  listWorkflowDefinitionsServer,
  revokeDelegationServer,
} from '../services/workflowGovernanceService.ts';
import type { WorkflowTransitionRequestDto } from '../../src/lib/apiContracts.ts';

function wrapIdempotent(
  db: DatabaseSync,
  req: AuthenticatedRequest,
  res: Response,
  statusCode: number,
  execute: () => unknown
): void {
  const ctx = assertAuthenticated(req);
  const idemKey = req.header('idempotency-key');
  const routeKey = `${req.baseUrl}${req.path}`;
  const cached = checkIdempotencyCache(db, idemKey, req.method, routeKey, ctx.user.id);
  if (cached.hit) {
    sendSuccess(req, res, cached.responseObj, cached.statusCode || 200, { idempotentReplay: true });
    return;
  }
  const result = execute();
  storeIdempotencyResult(db, idemKey, req.method, routeKey, ctx.user.id, statusCode, result);
  sendSuccess(req, res, result, statusCode);
}

export function createApiV1Router(db: DatabaseSync, uploadDir: string): Router {
  const router = express.Router();
  const authMiddleware = requireAuth(db);

  // ---------- Public Auth Bootstrap & Service Ownership Metadata ----------

  router.get('/services/ownership', (req: Request, res: Response) => {
    sendSuccess(req, res, {
      apiVersion: API_VERSION,
      architecture: 'MODULAR_MONOLITH',
      database: 'SQLite_WAL_Consolidated',
      servicesCount: SHARED_SERVICE_OWNERSHIP_MATRIX.length,
      services: SHARED_SERVICE_OWNERSHIP_MATRIX,
    });
  });

  router.get('/auth/status', (req: Request, res: Response) => {
    sendSuccess(req, res, getAuthBootstrapStatus(db));
  });

  router.post('/auth/claim-first-run', (req: Request, res: Response) => {
    const { userId, passcode, deviceLabel } = (req.body || {}) as {
      userId?: string;
      passcode?: string;
      deviceLabel?: string;
    };
    if (!userId || !passcode) {
      throw new AppError(400, 'VALIDATION_ERROR', 'userId and passcode are required.');
    }
    const result = claimFirstRunAccount(db, userId, passcode, deviceLabel);
    sendSuccess(req, res, result, 201);
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    const { userId, passcode, deviceLabel, ttlMs } = (req.body || {}) as {
      userId?: string;
      passcode?: string;
      deviceLabel?: string;
      ttlMs?: number;
    };
    if (!userId || !passcode) {
      throw new AppError(400, 'VALIDATION_ERROR', 'userId and passcode are required.');
    }
    const safeTtl = typeof ttlMs === 'number' && ttlMs > 0 ? Math.min(ttlMs, 7 * 24 * 3600 * 1000) : undefined;
    const result = loginWithPasscode(db, userId, passcode, deviceLabel, safeTtl);
    sendSuccess(req, res, result);
  });

  router.get('/localization/:lang', (req: Request, res: Response) => {
    sendSuccess(req, res, getLocalizationBundle(db, String(req.params.lang || 'en')));
  });

  // ---------- Authenticated Routes Below ----------
  router.use(authMiddleware);

  router.get('/auth/session', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, {
      sessionId: ctx.sessionId,
      user: ctx.user,
      expiresAt: ctx.expiresAt,
      serverRevision: getServerRevision(db),
    });
  });

  router.post('/auth/logout', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    revokeSession(db, ctx.sessionId, ctx.user, 'Explicit sign-out');
    sendSuccess(req, res, { revoked: true });
  });

  router.post('/auth/lock', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    revokeSession(db, ctx.sessionId, ctx.user, 'Operator locked session');
    sendSuccess(req, res, { locked: true });
  });

  router.get('/users', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listUsersSafe(db, ctx.user));
  });

  router.post('/users', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const created = createUserAccount(
      db,
      ctx.user,
      (req.body || {}) as Parameters<typeof createUserAccount>[2]
    );
    sendSuccess(req, res, created, 201);
  });

  router.patch('/users/:id', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const out = provisionUserPasscodeOrRole(
      db,
      ctx.user,
      String(req.params.id),
      (req.body || {}) as Parameters<typeof provisionUserPasscodeOrRole>[3]
    );
    sendSuccess(req, res, out);
  });

  router.get('/users/:id/grants', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listUserRoleGrants(db, ctx.user, String(req.params.id)));
  });

  router.post('/users/:id/grants', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const grant = assignUserRoleGrant(db, ctx.user, {
      ...(req.body || {}),
      userId: String(req.params.id),
    } as Parameters<typeof assignUserRoleGrant>[2]);
    sendSuccess(req, res, grant, 201);
  });

  router.post('/users/:id/grants/:grantId/revoke', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as { reason?: string };
    const revoked = revokeUserRoleGrant(
      db,
      ctx.user,
      String(req.params.id),
      String(req.params.grantId),
      body.reason
    );
    sendSuccess(req, res, revoked);
  });

  // ---------- Organization, Departments & Geography (SVC-04, SVC-05) ----------

  router.get('/organizations/current', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, getOrganizationConfig(db));
  });

  router.put('/config', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const updated = updateOrganizationConfig(db, ctx.user, (req.body || {}) as Partial<OrganizationConfig>);
    sendSuccess(req, res, updated);
  });

  router.get('/departments', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listDepartments(db));
  });

  router.post('/departments', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = req.body as Parameters<typeof upsertDepartment>[2];
    if (!body?.id || !body?.code || !body?.name) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Department id, code, and name are required.');
    }
    sendSuccess(req, res, upsertDepartment(db, ctx.user, body), 201);
  });

  // ---------- Phase 3: Institutional Hierarchy, Baseline, Config Versioning & Workflow Guard ----------

  router.get('/org-units', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listOrgUnits(db));
  });

  router.post('/org-units', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const unit = createOrgUnit(
      db,
      ctx.user,
      (req.body || {}) as Parameters<typeof createOrgUnit>[2]
    );
    sendSuccess(req, res, unit, 201);
  });

  router.get('/institutional-departments', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listInstitutionalDepartments(db));
  });

  router.get('/roles/reconciliation', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listRoleReconciliation(db));
  });

  router.get('/decisions', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listInstitutionalDecisions(db));
  });

  router.get('/canonical-activities', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    const result = listCanonicalActivities(db, {
      departmentCode: typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined,
      unitStatus: typeof req.query.unitStatus === 'string' ? req.query.unitStatus : undefined,
      nonNumericOnly: req.query.nonNumericOnly === 'true',
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 50,
    });
    sendSuccess(req, res, result.items, 200, {
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages: result.totalPages,
      },
    });
  });

  router.get('/canonical-activities/duplicates', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    const departmentCode =
      typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined;
    sendSuccess(req, res, listDuplicateGroups(db, departmentCode));
  });

  router.get('/unresolved-validation', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, getUnresolvedValidationSummary(db));
  });

  router.get('/reference-data', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    const registerType =
      typeof req.query.registerType === 'string' ? req.query.registerType : undefined;
    sendSuccess(req, res, getReferenceDataBundle(db, registerType));
  });

  router.get('/config/versions', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, {
      activeVersion: getActiveConfigurationVersion(db),
      versions: listConfigurationVersions(db),
    });
  });

  router.post('/config/versions', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as Parameters<typeof publishConfigurationVersion>[2];
    if (!body?.config) {
      throw new AppError(400, 'VALIDATION_ERROR', 'config payload is required to publish a configuration version.');
    }
    sendSuccess(req, res, publishConfigurationVersion(db, ctx.user, body), 201);
  });

  router.post('/config/rollback/:version', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const verNum = Number(req.params.version);
    if (!Number.isInteger(verNum) || verNum < 1) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Target configuration version must be a positive integer.');
    }
    const body = (req.body || {}) as { reason?: string };
    sendSuccess(req, res, rollbackConfigurationVersion(db, ctx.user, verNum, body.reason));
  });

  router.get('/config/export', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, exportConfigurationBundle(db, ctx.user));
  });

  router.post('/config/import', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(
      req,
      res,
      importConfigurationBundle(db, ctx.user, (req.body || {}) as Parameters<typeof importConfigurationBundle>[2]),
      201
    );
  });

  router.get('/workflow-policies', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, getWorkflowPolicyState(db));
  });

  router.post('/workflow-policies/validate', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, validateWorkflowPolicyServer(db, req.body?.policy));
  });

  router.post('/workflow-policies/activate', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as { activationEvidenceRef?: string };
    attemptWorkflowPolicyActivation(db, ctx.user, body.activationEvidenceRef);
  });

  router.get('/calendar/convert', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    const iso = typeof req.query.iso === 'string' ? req.query.iso : undefined;
    const ecYear = req.query.ecYear ? Number(req.query.ecYear) : undefined;
    const ecMonth = req.query.ecMonth ? Number(req.query.ecMonth) : undefined;
    const ecDay = req.query.ecDay ? Number(req.query.ecDay) : undefined;

    try {
      if (iso) {
        const ethiopian = isoDateToEthiopian(iso);
        const fiscalPeriod = fiscalPeriodForIsoDate(iso);
        sendSuccess(req, res, {
          gregorianIso: iso,
          ethiopian,
          fiscalPeriod,
          timezone: 'Africa/Addis_Ababa',
          boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
        });
        return;
      }
      if (ecYear && ecMonth && ecDay) {
        const ethiopian = { year: ecYear, month: ecMonth, day: ecDay };
        const gregorianIso = ethiopianToIsoDate(ethiopian);
        const fiscalPeriod = fiscalPeriodForEthiopianDate(ethiopian);
        sendSuccess(req, res, {
          gregorianIso,
          ethiopian,
          fiscalPeriod,
          timezone: 'Africa/Addis_Ababa',
          boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
        });
        return;
      }
    } catch (err) {
      throw new AppError(400, 'VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid calendar date.');
    }

    throw new AppError(400, 'VALIDATION_ERROR', 'Provide either ?iso=YYYY-MM-DD or ?ecYear=&ecMonth=&ecDay=.');
  });

  router.get('/calendar/efy/:year', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    const efyYear = Number(req.params.year);
    if (!Number.isInteger(efyYear) || efyYear < 1900 || efyYear > 2200) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Valid 4-digit Ethiopian fiscal year is required.');
    }
    sendSuccess(req, res, {
      range: fiscalYearRange(efyYear),
      schedule: generateEfyFixtureSchedule(efyYear),
      holidaysPopulated: false,
      holidaysStatus: 'BLOCKED_PENDING_DEC_006',
    });
  });

  router.get('/locations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const level = typeof req.query.level === 'string' ? req.query.level : undefined;
    const parentId = typeof req.query.parentId === 'string' ? req.query.parentId : undefined;
    sendSuccess(req, res, listScopedLocations(db, ctx.user, { level, parentId }));
  });

  router.post('/locations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const loc = req.body as LocationUnit;
    if (!loc?.id || !loc?.code || !loc?.name || !loc?.level) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Location id, code, name, and level are required.');
    }
    wrapIdempotent(db, req, res, 201, () => upsertLocationUnit(db, ctx.user, loc));
  });

  router.get('/locations/boundaries', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, getGeoBoundaries(db));
  });

  router.get('/hr/staff', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listHrStaffRestricted(db, ctx.user));
  });

  // ---------- Activity Hierarchy & Fiscal Calendar (SVC-06, SVC-12) ----------

  router.get('/activities', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    const result = listActivities(db, {
      module: typeof req.query.module === 'string' ? req.query.module : undefined,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      unitStatus: typeof req.query.unitStatus === 'string' ? req.query.unitStatus : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 50,
    });
    sendSuccess(req, res, result.items, 200, {
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages: result.totalPages,
      },
    });
  });

  router.patch('/activities/:id', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const updated = updateActivityWithRevision(
      db,
      ctx.user,
      String(req.params.id),
      (req.body || {}) as Parameters<typeof updateActivityWithRevision>[3]
    );
    sendSuccess(req, res, updated);
  });

  router.get('/activities/:id/revisions', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listActivityRevisions(db, String(req.params.id)));
  });

  router.get('/fiscal-periods', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listFiscalPeriods(db));
  });

  router.post('/fiscal-periods', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = req.body as ReportingPeriod;
    if (!body?.id || !body?.periodCode) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Fiscal period id and periodCode are required.');
    }
    sendSuccess(req, res, upsertFiscalPeriod(db, ctx.user, body), 201);
  });

  // ---------- Five-Tier Planning & Assignments (SVC-07) ----------

  router.get('/plans', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const tier = typeof req.query.tier === 'string' ? (req.query.tier as PlanScopeLevel) : undefined;
    sendSuccess(req, res, listPlans(db, ctx.user, tier));
  });

  router.post('/plans', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { tier, plan } = (req.body || {}) as {
      tier?: 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
      plan?: AnyPlanRecord;
    };
    if (!tier || !plan?.id || !plan?.locationId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'tier, plan.id, and plan.locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () =>
      upsertPlan(db, ctx.user, tier, plan, getRequestId(req), req.header('idempotency-key'))
    );
  });

  router.post('/plans/:id/transition', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { nextStatus, comment } = (req.body || {}) as {
      nextStatus?: PlanningLifecycleStatus;
      comment?: string;
    };
    if (!nextStatus) {
      throw new AppError(400, 'VALIDATION_ERROR', 'nextStatus is required.');
    }
    const updated = transitionPlanStatusServer(db, ctx.user, String(req.params.id), nextStatus, comment || '');
    sendSuccess(req, res, updated);
  });

  router.get('/plans/:id/revisions', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listPlanRevisions(db, ctx.user, String(req.params.id)));
  });

  router.post('/plans/:id/revision-draft', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { reason } = (req.body || {}) as { reason?: string };
    const created = createPlanRevisionDraftServer(db, ctx.user, String(req.params.id), reason || '');
    sendSuccess(req, res, created, 201);
  });

  router.get('/planning/configurations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const deptCode = typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined;
    sendSuccess(req, res, getPlanningConsolidationSummary(db, ctx.user, deptCode));
  });

  router.get('/planning/reconcile', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const deptCode = typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined;
    const summary = getPlanningConsolidationSummary(db, ctx.user, deptCode);
    sendSuccess(req, res, {
      countsByTier: summary.countsByTier,
      reconciliation: summary.reconciliation,
    });
  });

  router.get('/assignments', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listAssignments(db, ctx.user));
  });

  router.post('/assignments', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const task = req.body as TaskRecord;
    if (!task?.id || !task?.locationId || !task?.module) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Task id, module, and locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () => upsertAssignment(db, ctx.user, task));
  });

  // ---------- Implementation Monitoring & Indicators (SVC-08, SVC-09) ----------

  router.get('/records', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(
      req,
      res,
      listOperationalRecords(db, ctx.user, {
        module: typeof req.query.module === 'string' ? req.query.module : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        reportingPeriod: typeof req.query.reportingPeriod === 'string' ? req.query.reportingPeriod : undefined,
        locationId: typeof req.query.locationId === 'string' ? req.query.locationId : undefined,
      })
    );
  });

  router.post('/records', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const rec = req.body as OperationalRecord;
    if (!rec?.id || !rec?.module || !rec?.locationId || !rec?.referenceCode) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Record id, module, referenceCode, and locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () =>
      upsertOperationalRecord(db, ctx.user, rec, getRequestId(req), req.header('idempotency-key'))
    );
  });

  router.post('/records/:id/transition', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { nextStatus, reason } = (req.body || {}) as {
      nextStatus?: RecordVerificationStatus;
      reason?: string;
    };
    if (!nextStatus) {
      throw new AppError(400, 'VALIDATION_ERROR', 'nextStatus is required.');
    }
    const updated = transitionOperationalRecord(db, ctx.user, String(req.params.id), nextStatus, reason || '');
    sendSuccess(req, res, updated);
  });

  router.delete('/records/:id', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, deleteOperationalRecord(db, ctx.user, String(req.params.id)));
  });

  router.get('/indicators', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listIndicators(db, ctx.user));
  });

  router.post('/indicators', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const ind = req.body as IndicatorRecord;
    if (!ind?.id || !ind?.code || !ind?.module || !ind?.locationId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Indicator id, code, module, and locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () => upsertIndicator(db, ctx.user, ind));
  });

  router.post('/indicators/:id/transition', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { nextStatus, reason } = (req.body || {}) as {
      nextStatus?: RecordVerificationStatus;
      reason?: string;
    };
    if (!nextStatus) throw new AppError(400, 'VALIDATION_ERROR', 'nextStatus is required.');
    sendSuccess(req, res, transitionIndicator(db, ctx.user, String(req.params.id), nextStatus, reason || ''));
  });

  router.get('/monitoring', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listMonitoringObservations(db, ctx.user));
  });

  router.post('/monitoring', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const obs = req.body as MonitoringRecord;
    if (!obs?.id || !obs?.planId || !obs?.locationId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Monitoring id, planId, and locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () => upsertMonitoringObservation(db, ctx.user, obs));
  });

  // ---------- Reports & Evidence Attachments & Documents (SVC-09, SVC-10, SVC-11) ----------

  router.get('/reporting/configurations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const deptCode = typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined;
    sendSuccess(req, res, getReportingConfigurationSummary(db, ctx.user, deptCode));
  });

  router.get('/reports', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const kind = typeof req.query.kind === 'string' ? (req.query.kind as ReportKind) : undefined;
    const filters = {
      departmentCode: typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined,
      reportingTier: typeof req.query.reportingTier === 'string' ? req.query.reportingTier : undefined,
      reportingPeriodId: typeof req.query.reportingPeriodId === 'string' ? req.query.reportingPeriodId : undefined,
    };
    sendSuccess(req, res, listReportsByKind(db, ctx.user, kind, filters));
  });

  router.post('/reports', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { kind, report } = (req.body || {}) as {
      kind?: ReportKind;
      report?: StandardizedReportInstance | Report | O4Report;
    };
    if (!kind || !report?.id || !report?.locationId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'kind, report.id, and report.locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () => saveReportServer(db, ctx.user, kind, report));
  });

  router.post('/reports/:id/transition', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { nextStatus, comment } = (req.body || {}) as {
      nextStatus?: ReportLifecycleStatus;
      comment?: string;
    };
    if (!nextStatus) throw new AppError(400, 'VALIDATION_ERROR', 'nextStatus is required.');
    sendSuccess(req, res, transitionReportStatusServer(db, ctx.user, String(req.params.id), nextStatus, comment || ''));
  });

  router.get('/reports/:id/revisions', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listReportRevisions(db, ctx.user, String(req.params.id)));
  });

  router.post('/reports/:id/revision-draft', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const { reason } = (req.body || {}) as { reason?: string };
    const created = createReportRevisionDraftServer(db, ctx.user, String(req.params.id), reason || '');
    sendSuccess(req, res, created, 201);
  });

  router.get('/documents', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listDocuments(db, ctx.user));
  });

  router.post('/documents', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const doc = req.body as DocumentRecord;
    if (!doc?.id || !doc?.docCode || !doc?.locationId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Document id, docCode, and locationId are required.');
    }
    wrapIdempotent(db, req, res, 201, () =>
      upsertDocument(db, ctx.user, doc, getRequestId(req), req.header('idempotency-key'))
    );
  });

  router.get('/attachments', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(
      req,
      res,
      listAttachments(db, ctx.user, {
        entityType: typeof req.query.entityType === 'string' ? req.query.entityType : undefined,
        entityId: typeof req.query.entityId === 'string' ? req.query.entityId : undefined,
      })
    );
  });

  router.post('/attachments', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = req.body as Parameters<typeof uploadEvidenceAttachment>[2];
    wrapIdempotent(db, req, res, 201, () => uploadEvidenceAttachment(db, ctx.user, body, uploadDir));
  });

  router.get('/attachments/:id', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, getAttachmentMetadata(db, ctx.user, String(req.params.id)));
  });

  router.get('/attachments/:id/content', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, getAuthorizedAttachmentContent(db, ctx.user, String(req.params.id), uploadDir));
  });

  router.post('/attachments/:id/verify', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, verifyAttachmentChecksum(db, ctx.user, String(req.params.id), uploadDir));
  });

  router.get('/approvals', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(
      req,
      res,
      listUnifiedApprovals(db, ctx.user, {
        entityType: typeof req.query.entityType === 'string' ? req.query.entityType : undefined,
        entityId: typeof req.query.entityId === 'string' ? req.query.entityId : undefined,
      })
    );
  });

  // ---------- Phase 7 Canonical Workflow Governance Routes (SVC-11) ----------

  router.get('/workflows/definitions', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, listWorkflowDefinitionsServer(db));
  });

  router.get('/workflows/matrix', (req: AuthenticatedRequest, res: Response) => {
    assertAuthenticated(req);
    sendSuccess(req, res, getWorkflowMatrixServer());
  });

  router.get('/workflows/queue', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const includeClosed = req.query.includeAll === 'true' || req.query.includeClosed === 'true';
    sendSuccess(req, res, listUnifiedWorkflowQueueServer(db, ctx.user, { includeClosed }));
  });

  router.post('/workflows/transition', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as WorkflowTransitionRequestDto;
    wrapIdempotent(db, req, res, 200, () =>
      executeWorkflowTransitionServer(db, ctx.user, body, getRequestId(req), req.header('idempotency-key'))
    );
  });

  router.post('/approvals/decision', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as WorkflowTransitionRequestDto;
    wrapIdempotent(db, req, res, 200, () =>
      executeWorkflowTransitionServer(db, ctx.user, body, getRequestId(req), req.header('idempotency-key'))
    );
  });

  router.get('/workflows/delegations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listDelegationsServer(db, ctx.user));
  });

  router.post('/workflows/delegations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as Parameters<typeof createDelegationServer>[2];
    sendSuccess(req, res, createDelegationServer(db, ctx.user, body), 201);
  });

  router.post('/workflows/delegations/:id/revoke', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as { reason?: string };
    sendSuccess(req, res, revokeDelegationServer(db, ctx.user, String(req.params.id), body.reason));
  });

  router.get('/workflows/escalations', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listEscalationsServer(db, ctx.user));
  });

  router.post('/workflows/escalate', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const body = (req.body || {}) as Parameters<typeof escalateWorkflowItemServer>[2];
    sendSuccess(req, res, escalateWorkflowItemServer(db, ctx.user, body), 201);
  });

  // ---------- Governance, Notifications, Sync, Dashboards & Exports ----------

  router.get('/audit', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    sendSuccess(req, res, listAuditEvents(db, ctx.user, limit));
  });

  router.get('/notifications', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, listNotificationsForUser(db, ctx.user));
  });

  router.patch('/notifications/:id', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(
      req,
      res,
      updateNotificationState(db, ctx.user, String(req.params.id), (req.body || {}) as { dismissed?: boolean; snoozedUntil?: number | null })
    );
  });

  router.get('/dashboards/summary', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, buildDashboardSummary(db, ctx.user));
  });

  router.get('/dashboards/reconciliation', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(
      req,
      res,
      buildDashboardReconciliationServer(db, ctx.user, {
        departmentCode: typeof req.query.departmentCode === 'string' ? req.query.departmentCode : undefined,
        locationId: typeof req.query.locationId === 'string' ? req.query.locationId : undefined,
        reportingPeriodId: typeof req.query.reportingPeriodId === 'string' ? req.query.reportingPeriodId : undefined,
        reportingTier: typeof req.query.reportingTier === 'string' ? req.query.reportingTier : undefined,
      })
    );
  });

  router.get('/exports/records', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, generateAuthorizedRecordsExport(db, ctx.user));
  });

  router.get('/exports/audit-log', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, generateAuthorizedAuditExport(db, ctx.user));
  });

  router.post('/sync/push', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    const idemKey = req.header('idempotency-key') || '';
    const cached = checkIdempotencyCache(db, idemKey, req.method, `${req.baseUrl}${req.path}`, ctx.user.id);
    if (cached.hit) {
      sendSuccess(req, res, cached.responseObj, cached.statusCode || 200, { idempotentReplay: true });
      return;
    }
    const result = pushOfflineMutations(
      db,
      ctx.user,
      (req.body || {}) as OfflineSyncPushRequest,
      idemKey,
      getRequestId(req)
    );
    storeIdempotencyResult(db, idemKey, req.method, `${req.baseUrl}${req.path}`, ctx.user.id, 200, result);
    sendSuccess(req, res, result, 200);
  });

  router.get('/sync/pull', (req: AuthenticatedRequest, res: Response) => {
    const ctx = assertAuthenticated(req);
    sendSuccess(req, res, pullSynchronizedState(db, ctx.user));
  });

  return router;
}

export type { RoleCode };
