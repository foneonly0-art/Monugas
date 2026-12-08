import type {
  AgLandActivityRow,
  AnnualPlan,
  AuditEntry,
  CentralAppState,
  ConfidentialityTier,
  DocumentAttachmentMeta,
  DocumentRecord,
  IndicatorRecord,
  LocationUnit,
  ModuleCode,
  MonitoringRecord,
  MonthlyPlan,
  NotificationAlert,
  O4Report,
  OperationalRecord,
  OrganizationConfig,
  PerformanceIndicator,
  PlanApproval,
  PlannedActivity,
  PlanningLifecycleStatus,
  QuarterlyPlan,
  RecordVerificationStatus,
  Report,
  ReportLifecycleStatus,
  ReportingPeriod,
  RoleCode,
  StandardizedReportInstance,
  StrategicPlan,
  TaskRecord,
  UserAccount,
  WeeklyPlan,
} from '../types/bqqu';

export const API_V1_PREFIX = '/api/v1';
export const API_VERSION = '1.0.0';

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FIRST_RUN_REQUIRED'
  | 'PASSCODE_NOT_PROVISIONED'
  | 'FORBIDDEN'
  | 'SOD_VIOLATION'
  | 'SCOPE_VIOLATION'
  | 'CONFIDENTIALITY_VIOLATION'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PLAN_IMMUTABLE'
  | 'REPORT_IMMUTABLE'
  | 'DUPLICATE_REPORT_CONFLICT'
  | 'QUALITY_GATE_BLOCKED'
  | 'PERIOD_CLOSED'
  | 'POLICY_ACTIVATION_BLOCKED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'CHECKSUM_MISMATCH'
  | 'INTERNAL_ERROR';

export interface ApiPaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ApiResponseMeta {
  apiVersion: string;
  requestId: string;
  timestamp: number;
  pagination?: ApiPaginationMeta;
  idempotentReplay?: boolean;
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
  meta: ApiResponseMeta;
}

export interface ApiErrorEnvelope {
  ok: false;
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
  meta: ApiResponseMeta;
}

export type ApiResponse<T> = ApiSuccessEnvelope<T> | ApiErrorEnvelope;

export interface DepartmentRecord {
  id: string;
  organizationUnitId: string;
  code: string;
  name: string;
  functionalAreaId: string;
  sourceStatus: 'SEED_VERIFIED' | 'OFFICIAL_MASTER' | 'PROVISIONAL';
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityCatalogItem {
  id: string;
  sourceRowId: string | null;
  canonicalActivityId: string | null;
  duplicateGroupId: string | null;
  isRedundant: boolean;
  excelRow: number | null;
  parentId: string | null;
  depth: number;
  rowKind: string;
  tlCode: string;
  activityOromo: string;
  activityEnglish: string;
  unitOriginal: string;
  unitNormalized: string;
  unitStatus: 'RESOLVED' | 'UNRESOLVED' | 'PROVISIONAL';
  nonNumericMarker: string | null;
  functionalCategory: string;
  bqquModule: ModuleCode;
  disaggregation: string;
  departmentId: string | null;
  sortOrder: number;
  annualPlan: number | null;
  monthlyPlan: number | null;
  monthlyActual: number | null;
  quarterlyPlan: number | null;
  quarterlyActual: number | null;
  cumulativePlan: number | null;
  cumulativeActual: number | null;
  sourceFormulas: Record<string, string> | null;
  versionNumber: number;
  updatedBy: string | null;
  updatedAt: number;
}

export interface ActivityRevisionRecord {
  id: string;
  activityId: string;
  versionNumber: number;
  changedByUserId: string;
  changeReason: string;
  snapshot: Partial<ActivityCatalogItem>;
  changedAt: number;
}

export interface EvidenceAttachmentRecord {
  id: string;
  entityType: 'DOCUMENT' | 'RECORD' | 'PLAN' | 'REPORT' | 'O4_REPORT' | 'MONITORING' | 'CORRECTIVE_ACTION';
  entityId: string;
  module: ModuleCode | 'ALL';
  locationId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  confidentiality: ConfidentialityTier;
  source: 'UPLOAD' | 'CAMERA_CAPTURE' | 'QR_SCAN' | 'OFFLINE_SYNC';
  versionNumber: number;
  verifiedIntegrity: boolean;
  uploadedByUserId: string;
  uploadedAt: number;
}

export interface UnifiedApprovalRecord {
  id: string;
  entityType: 'RECORD' | 'PLAN' | 'TASK' | 'INDICATOR' | 'DOCUMENT' | 'REPORT' | 'O4_REPORT' | 'STANDARDIZED_REPORT';
  entityId: string;
  entityRevision?: number;
  fromStatus: string;
  toStatus: string;
  action: string;
  decision?: string;
  justification?: string;
  workflowDefinitionId?: string;
  workflowVersion?: string;
  onBehalfOfUserId?: string | null;
  delegationId?: string | null;
  scopeType?: string | null;
  actorUserId: string;
  actorName: string;
  actorRole: RoleCode;
  comment: string;
  createdByUserId: string;
  createdAt: number;
}

export interface WorkflowTransitionRequestDto {
  entityType: 'RECORD' | 'PLAN' | 'STANDARDIZED_REPORT' | 'O4_REPORT' | 'LEGACY_REPORT' | 'REPORT' | 'DOCUMENT' | 'TASK' | 'INDICATOR';
  entityId: string;
  nextStatus: string;
  comment?: string;
  justification?: string;
  expectedRevision?: number;
  delegationId?: string;
  periodOverrideReason?: string;
}

export interface WorkflowQueueItemDto {
  key: string;
  entityType: 'RECORD' | 'PLAN' | 'STANDARDIZED_REPORT' | 'O4_REPORT' | 'LEGACY_REPORT' | 'DOCUMENT' | 'TASK' | 'INDICATOR';
  entityId: string;
  code: string;
  title: string;
  module: string;
  locationId: string;
  confidentiality: ConfidentialityTier;
  status: string;
  entityRevision: number;
  createdByUserId: string;
  updatedAt: number;
  overdueDays: number;
  isOverdue: boolean;
  autoApproveAllowed: false;
  permittedNextStatuses: string[];
  sodBlockedReason?: string;
  attachmentsCount: number;
  verifiedAttachmentsCount: number;
  returnReason?: string;
}

export interface AuthSessionSummary {
  sessionId: string;
  userId: string;
  name: string;
  email: string;
  roleCode: RoleCode;
  departmentId: string | null;
  orgUnitId?: string | null;
  scopeType?: 'INSTITUTION' | 'DEPARTMENT' | 'ORG_UNIT' | 'GEOGRAPHIC' | 'ASSIGNMENT';
  assignedLocationId: string;
  organizationUnitId: string;
  expiresAt: number;
  configurationVersion?: string;
  policyActivation?: 'DRAFT_NOT_ACTIVATED';
  permissions: {
    canAccessM15Confidential: boolean;
    canAccessHrPii: boolean;
    canVerify: boolean;
    canApprove: boolean;
    canManageUsers: boolean;
    canManageConfig: boolean;
    canViewAudit: boolean;
  };
}

export interface AuthLoginResult {
  token: string;
  session: AuthSessionSummary;
}

export interface AuthBootstrapUserSummary {
  id: string;
  name: string;
  email: string;
  roleCode: RoleCode;
  assignedLocationId: string;
  hasPasscode: boolean;
}

export interface AuthBootstrapStatus {
  requiresFirstRunClaim: boolean;
  envAdminConfigured: boolean;
  configuredAccountsCount: number;
  activeUsers: AuthBootstrapUserSummary[];
}

export interface ReportRevisionDto {
  id: string;
  reportId: string;
  versionNumber: number;
  revisionNumber: number;
  statusAtSnapshot: ReportLifecycleStatus;
  changedByUserId: string;
  changedByName?: string;
  changeReason: string;
  summarySnapshot?: string;
  evidenceCompleteness?: import('../types/standardizedReporting').ReportEvidenceCompleteness | null;
  changedAt: number;
  payloadSnapshot: Record<string, unknown> | null;
}

export interface DepartmentalPerformanceSummaryDto {
  departmentCode: string;
  departmentName: string;
  canonicalActivitiesCount: number;
  unresolvedUnitsCount: number;
  totalReports: number;
  validatedReportsCount: number;
  draftOrReturnedReportsCount: number;
  totalPlannedTarget: number | null;
  totalValidatedActual: number | null;
  achievementPct: number | null;
  variance: number | null;
  meanDataQualityScore: number | null;
  evidenceVerifiedCount: number;
  evidenceAttachedCount: number;
}

export interface ReportingConfigurationSummaryDto {
  departments: Array<{
    code: string;
    name: string;
    sourceWorksheetName: string;
    orgUnitId: string;
    primaryModule: ModuleCode;
    allowedModules: ModuleCode[];
    primaryReportCategory: string;
    supportedTiers: Array<'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY'>;
    canonicalActivitiesCount: number;
    unitsRequiringConfirmation: number;
    nonNumericMarkersCount: number;
    headValidationStatus: string;
    workflowPolicyStatus: 'DRAFT_NOT_ACTIVATED';
  }>;
  departmentsCount: number;
  master294FieldContractCount: number;
  fieldContractCount: number;
  fieldContract: Array<Record<string, unknown>>;
  fieldContractGaps: Record<string, unknown>;
  countsByTier: Record<'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY', number>;
  countsByCategory: Record<string, number>;
  totalReportsScoped: number;
}

export interface MissingReportGapDto {
  reportingPeriodId: string;
  periodCode: string;
  periodLabel: string;
  frequency: string;
  periodStatus: string;
  submissionDeadline: string;
  departmentCode: string;
  departmentName: string;
  reason: string;
}

export interface DashboardReportingReconciliation {
  generatedAt: number;
  scopeUserId: string;
  scopeLocationId: string;
  scopeRole: RoleCode;
  filterDepartmentCode?: string | null;
  filterReportingPeriodId?: string | null;
  filterReportingTier?: string | null;
  validatedReportsCount: number;
  totalReportsCount: number;
  pendingReviewReportsCount: number;
  returnedReportsCount: number;
  overallAchievementPct: number | null;
  overallTargetTotal: number | null;
  overallActualTotal: number | null;
  overallVariance: number | null;
  periodComparison: {
    currentPeriodLabel: string;
    previousPeriodLabel: string;
    currentValidatedActual: number | null;
    previousValidatedActual: number | null;
    deltaAbsolute: number | null;
    deltaPct: number | null;
  };
  evidenceSummary: {
    reportsWithEvidence: number;
    totalAttachmentsLinked: number;
    checksumVerifiedAttachments: number;
    reviewerVerifiedReports: number;
    completenessPct: number | null;
  };
  meanDataQualityScore: number | null;
  blockedQualityReportsCount: number;
  missingReportsCount: number;
  missingReports: MissingReportGapDto[];
  departmentalPerformance: DepartmentalPerformanceSummaryDto[];
  exceptions: Array<{
    severity: 'ERROR' | 'WARNING';
    code: string;
    entityId: string;
    message: string;
  }>;
}

export interface DashboardSummaryReadModel {
  generatedAt: number;
  scopeUserId: string;
  scopeLocationId: string;
  scopeRole: RoleCode;
  operationalRecordsTotal: number;
  operationalByStatus: Record<RecordVerificationStatus, number>;
  operationalByModule: Record<string, number>;
  plansTotal: number;
  plansApproved: number;
  tasksOpen: number;
  reportsTotal: number;
  reportsApproved: number;
  indicatorsTotal: number;
  attachmentsTotal: number;
  pendingApprovalsCount: number;
  m15ConfidentialCountIncluded: boolean;
  lowStockAlertCount: number;
  reconciliation?: DashboardReportingReconciliation;
}

export type SyncItemStatus =
  | 'LOCAL_SAVED'
  | 'QUEUED'
  | 'SYNCING'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'CONFLICT'
  | 'RETRY_REQUIRED';

export type SyncConflictKind =
  | 'VERSION_CONFLICT'
  | 'SERVER_DELETED'
  | 'SCOPE_VIOLATION'
  | 'PERMISSION_REVOKED'
  | 'AUTH_EXPIRED'
  | 'VALIDATION_ERROR'
  | 'PERIOD_CLOSED'
  | 'DUPLICATE_CONFLICT'
  | 'REFERENCE_INVALID';

export interface OfflineSyncMutation {
  clientMutationId: string;
  entityType:
    | 'RECORD'
    | 'PLAN'
    | 'TASK'
    | 'INDICATOR'
    | 'DOCUMENT'
    | 'STANDARDIZED_REPORT'
    | 'LOCATION'
    | 'MONITORING'
    | 'ATTACHMENT';
  operation: 'UPSERT' | 'TRANSITION' | 'DELETE' | 'UPLOAD_ATTACHMENT';
  entityId: string;
  payload: Record<string, unknown>;
  clientTimestamp: number;
  baseVersion?: number;
  baseUpdatedAt?: number;
  payloadVersion?: number;
  dependsOnMutationId?: string;
  idempotencyKey?: string;
}

export interface OfflineSyncPushRequest {
  deviceId: string;
  baseServerRevision: number;
  mutations: OfflineSyncMutation[];
}

export interface OfflineSyncReceipt {
  clientMutationId: string;
  entityType: string;
  entityId: string;
  serverRevision: number;
  serverVersion: number;
  serverUpdatedAt: number;
  acceptedAt: number;
}

export interface OfflineSyncConflictItem {
  clientMutationId: string;
  entityId: string;
  code: ApiErrorCode;
  reason: string;
  conflictKind?: SyncConflictKind;
  serverVersion?: number;
  serverUpdatedAt?: number;
  serverSnapshot?: Record<string, unknown>;
}

export interface OfflineSyncPushResult {
  batchId: string;
  serverRevision: number;
  appliedIds: string[];
  receipts?: OfflineSyncReceipt[];
  conflicts: OfflineSyncConflictItem[];
  rejectedCount: number;
}

export interface InstitutionalDepartmentDto {
  code: string;
  name: string;
  sourceWorksheetName: string;
  sourceRegisterRows: number;
  canonicalActivitiesCount: number;
  duplicateGroupsConfirmed: number;
  redundantRecordsConsolidated: number;
  unitsRequiringConfirmation: number;
  headValidationStatus: string;
  headValidationNote: string;
  mappedLegacyDepartmentId: string | null;
  primaryModule: ModuleCode;
  modules: ModuleCode[];
  orgUnitId: string | null;
  active: boolean;
}

export interface CanonicalActivityDto {
  canonicalActivityId: string;
  departmentCode: string;
  departmentName: string;
  parentActivityId: string | null;
  hierarchyLevel: number;
  recordType: string;
  sourceWording: string;
  measurementUnit: string | null;
  measurementUnitSourceValue: string | null;
  unitValidationStatus: string;
  historicalAnnualTargetRef: number | null;
  historicalAnnualTargetSourceValue: string | null;
  isNonNumericHistoricalMarker: boolean;
  primarySourceWorkbook: string;
  primarySourceRow: number;
  consolidationStatus: string;
  hierarchyMethod: string;
  headValidationStatus: string;
  sortOrder: number;
}

export interface UnresolvedValidationSummaryDto {
  departmentsCount: number;
  sourceRegisterRows: number;
  canonicalActivitiesCount: number;
  duplicateGroupsConfirmed: number;
  redundantRecordsConsolidated: number;
  unresolvedMeasurementUnitsCount: number;
  historicalNonNumericMarkersCount: number;
  unresolvedDecisionsCount: number;
  perDepartment: Array<{
    departmentCode: string;
    departmentName: string;
    canonicalCount: number;
    unresolvedUnitsCount: number;
    nonNumericMarkersCount: number;
    duplicateGroupsConfirmed: number;
    headValidationStatus: string;
  }>;
  authoritativeBaselineTotals: {
    departmentsCount: number;
    sourceRegisterRows: number;
    canonicalActivitiesCount: number;
    duplicateGroupsConfirmed: number;
    redundantRecordsConsolidated: number;
    unresolvedMeasurementUnits: number;
    historicalNonNumericMarkers: number;
  };
}

export interface OfflineSyncPullResult {
  serverRevision: number;
  pulledAt: number;
  configurationVersion?: string;
  configHashSha256?: string;
  calendarRuleVersion?: string;
  policyActivation?: 'DRAFT_NOT_ACTIVATED';
  config: OrganizationConfig;
  departments: DepartmentRecord[];
  institutionalDepartments?: InstitutionalDepartmentDto[];
  locations: LocationUnit[];
  fiscalPeriods: ReportingPeriod[];
  records: OperationalRecord[];
  tasks: TaskRecord[];
  indicators: IndicatorRecord[];
  documents: DocumentRecord[];
  strategicPlans: StrategicPlan[];
  annualPlans: AnnualPlan[];
  quarterlyPlans: QuarterlyPlan[];
  monthlyPlans: MonthlyPlan[];
  weeklyPlans: WeeklyPlan[];
  reports: Report[];
  o4Reports: O4Report[];
  standardizedReports: StandardizedReportInstance[];
  notifications: NotificationAlert[];
  approvals: UnifiedApprovalRecord[];
  attachmentsMeta: EvidenceAttachmentRecord[];
}

export interface SharedServiceOwnershipSpec {
  serviceId: string;
  name: string;
  ownerModule: string;
  publicInterface: string;
  dataEntities: string[];
  apiEndpoints: string[];
  validationAndAuthRules: string;
  primaryConsumers: string[];
  emittedEvents: string[];
}

/**
 * Authoritative Phase 2 Domain Ownership Matrix across all 18 Institutional Responsibilities
 */
export const SHARED_SERVICE_OWNERSHIP_MATRIX: SharedServiceOwnershipSpec[] = [
  {
    serviceId: 'SVC-01',
    name: 'Identity & Authentication',
    ownerModule: 'server/services/identityAndAuthService.ts',
    publicInterface: 'authenticateUser(), claimFirstRunAdmin(), verifyPasscodeCredential()',
    dataEntities: ['users', 'roles', 'server_metadata'],
    apiEndpoints: ['POST /api/v1/auth/login', 'POST /api/v1/auth/claim-first-run', 'GET /api/v1/auth/status'],
    validationAndAuthRules: 'PBKDF2-SHA256 / scrypt constant-time verification; optional BQQU_ADMIN_PASSCODE env override; locks claim route once any admin credential is claimed.',
    primaryConsumers: ['AuthGateScreen', 'backendClient', 'all protected API routes'],
    emittedEvents: ['AUTH_LOGIN_SUCCESS', 'AUTH_LOGIN_FAILED', 'AUTH_FIRST_RUN_CLAIM'],
  },
  {
    serviceId: 'SVC-02',
    name: 'Sessions & Security',
    ownerModule: 'server/middleware/auth.ts + server/services/identityAndAuthService.ts',
    publicInterface: 'issueSessionToken(), resolveBearerSession(), revokeSession(), enforceSecurityHeaders()',
    dataEntities: ['sessions', 'server_metadata'],
    apiEndpoints: ['GET /api/v1/auth/session', 'POST /api/v1/auth/logout', 'POST /api/v1/auth/lock'],
    validationAndAuthRules: '256-bit CSPRNG Bearer token hashed with SHA-256 in SQLite sessions table; configurable TTL & idle expiration; zero wildcard CORS on authenticated endpoints.',
    primaryConsumers: ['All /api/v1/* protected routes', 'App.tsx idle session manager'],
    emittedEvents: ['AUTH_SESSION_ISSUED', 'AUTH_SESSION_LOCKED', 'AUTH_SESSION_REVOKED'],
  },
  {
    serviceId: 'SVC-03',
    name: 'Authorization & Organizational Scope',
    ownerModule: 'server/middleware/auth.ts + src/lib/permissions.ts',
    publicInterface: 'authorizeModuleAccess(), authorizeLocationScope(), enforceSegregationOfDuties(), filterReadableEntities()',
    dataEntities: ['roles', 'users', 'locations', 'departments'],
    apiEndpoints: ['GET /api/v1/users', 'PUT /api/v1/config', 'Enforced middleware across all routes'],
    validationAndAuthRules: 'Server-side RBAC + 4-level geographic ancestor walk (enforceStrictLocationScope) + creator != verifier/approver SoD + M15/HR confidentiality isolation.',
    primaryConsumers: ['All API handlers', 'ApprovalsWorkspace', 'GovernanceAndCommandCentre'],
    emittedEvents: ['PERMISSION_DENIED_*'],
  },
  {
    serviceId: 'SVC-04',
    name: 'Organization Hierarchy',
    ownerModule: 'server/services/organizationAndGeoService.ts',
    publicInterface: 'getOrganizationConfig(), updateOrganizationConfig(), listDepartments(), upsertDepartment()',
    dataEntities: ['organizations', 'departments'],
    apiEndpoints: ['GET /api/v1/organizations/current', 'PUT /api/v1/config', 'GET /api/v1/departments', 'POST /api/v1/departments'],
    validationAndAuthRules: 'ADMIN-only mutation for organization config & department master registry; marks sourceStatus clearly (SEED_VERIFIED vs OFFICIAL_MASTER).',
    primaryConsumers: ['GovernanceAndCommandCentre', 'PlanningManagementWorkspace', 'StandardizedReportingWorkspace'],
    emittedEvents: ['ORG_CONFIG_UPDATED', 'DEPARTMENT_UPSERTED'],
  },
  {
    serviceId: 'SVC-05',
    name: 'Geographic Reference Data',
    ownerModule: 'server/services/organizationAndGeoService.ts',
    publicInterface: 'listLocations(), getLocationAncestors(), getBoundaryCollection(), upsertLocation()',
    dataEntities: ['locations', 'location_boundaries'],
    apiEndpoints: ['GET /api/v1/locations', 'POST /api/v1/locations', 'GET /api/v1/locations/boundaries'],
    validationAndAuthRules: 'Strict parentId FK integrity across Region -> Zone -> Woreda -> Kebele; Admin/Supervisor manage locations.',
    primaryConsumers: ['LocationAdministrationView', 'isWithinUserScope()', 'StandardizedReportingWorkspace'],
    emittedEvents: ['LOCATION_CREATED', 'LOCATION_UPDATED'],
  },
  {
    serviceId: 'SVC-06',
    name: 'Activity Hierarchy',
    ownerModule: 'server/services/activityAndPlanningService.ts',
    publicInterface: 'listActivities(), getActivityById(), updateActivityWithRevision(), listActivityRevisions()',
    dataEntities: ['activities', 'activity_revisions'],
    apiEndpoints: ['GET /api/v1/activities', 'PATCH /api/v1/activities/:id', 'GET /api/v1/activities/:id/revisions'],
    validationAndAuthRules: 'Preserves 4,345 Unkaa catalog rows + unit_status + duplicate_group_id + non_numeric_marker; every edit creates transactional revision snapshot.',
    primaryConsumers: ['StandardizedReportingWorkspace', 'PlanningManagementWorkspace', 'standardizedCalculations'],
    emittedEvents: ['ACTIVITY_UPDATED', 'ACTIVITY_REVISION_CREATED'],
  },
  {
    serviceId: 'SVC-07',
    name: 'Planning & Allocation',
    ownerModule: 'server/services/activityAndPlanningService.ts',
    publicInterface: 'listPlans(), upsertPlan(), transitionPlanStatus(), listAssignments(), upsertAssignment()',
    dataEntities: ['plans', 'plan_revisions', 'assignments'],
    apiEndpoints: ['GET /api/v1/plans', 'POST /api/v1/plans', 'POST /api/v1/plans/:id/transition', 'GET /api/v1/assignments', 'POST /api/v1/assignments'],
    validationAndAuthRules: '5-tier cascade validation (Strategic -> Annual -> Quarterly -> Monthly -> Weekly), SoD transition checks, revision snapshot on approve/edit.',
    primaryConsumers: ['PlanningManagementWorkspace', 'ApprovalsWorkspace', 'HomeScreen'],
    emittedEvents: ['PLAN_SAVED', 'PLAN_STATUS_TRANSITIONED', 'TASK_SAVED'],
  },
  {
    serviceId: 'SVC-08',
    name: 'Implementation Monitoring',
    ownerModule: 'server/services/monitoringAndReportingService.ts',
    publicInterface: 'listOperationalRecords(), upsertOperationalRecord(), transitionOperationalRecord(), listMonitoringObservations(), upsertMonitoringObservation()',
    dataEntities: ['implementation_records', 'monitoring_observations'],
    apiEndpoints: ['GET /api/v1/records', 'POST /api/v1/records', 'POST /api/v1/records/:id/transition', 'DELETE /api/v1/records/:id', 'GET /api/v1/monitoring', 'POST /api/v1/monitoring'],
    validationAndAuthRules: 'Module access + strict location scope + immutable APPROVED lock + M15 confidentiality enforcement + SoD verification/approval.',
    primaryConsumers: ['ActivityViews', 'ApprovalsWorkspace', 'DashboardView'],
    emittedEvents: ['RECORD_CREATED', 'RECORD_UPDATED', 'RECORD_TRANSITIONED'],
  },
  {
    serviceId: 'SVC-09',
    name: 'Reporting & Indicators',
    ownerModule: 'server/services/monitoringAndReportingService.ts',
    publicInterface: 'listIndicators(), upsertIndicator(), transitionIndicator(), listReports(), saveReport(), transitionReport()',
    dataEntities: ['indicators', 'reports'],
    apiEndpoints: ['GET /api/v1/indicators', 'POST /api/v1/indicators', 'POST /api/v1/indicators/:id/transition', 'GET /api/v1/reports', 'POST /api/v1/reports', 'POST /api/v1/reports/:id/transition'],
    validationAndAuthRules: 'Blocks duplicate APPROVED reports for same category+location+period (DUPLICATE_REPORT_CONFLICT); enforces formulaLock on verified KPIs & integrity audit gate.',
    primaryConsumers: ['StandardizedReportingWorkspace', 'ReportingManagementWorkspace', 'MeIndicatorsView'],
    emittedEvents: ['INDICATOR_UPDATED', 'REPORT_SAVED', 'REPORT_APPROVED'],
  },
  {
    serviceId: 'SVC-10',
    name: 'Evidence & Attachments',
    ownerModule: 'server/services/evidenceAndGovernanceService.ts',
    publicInterface: 'uploadAttachment(), getAttachmentMeta(), getAuthorizedAttachmentContent(), verifyAttachmentChecksum()',
    dataEntities: ['evidence_attachments'],
    apiEndpoints: ['GET /api/v1/attachments', 'POST /api/v1/attachments', 'GET /api/v1/attachments/:id', 'GET /api/v1/attachments/:id/content', 'POST /api/v1/attachments/:id/verify'],
    validationAndAuthRules: 'Server-computed SHA-256 verification; path-confined binary blob storage; denies M15 confidential downloads unless role has canAccessM15Confidential.',
    primaryConsumers: ['DocumentManagerView', 'ActivityViews', 'ReportingManagementWorkspace'],
    emittedEvents: ['ATTACHMENT_UPLOADED', 'ATTACHMENT_VERIFIED', 'ATTACHMENT_DOWNLOAD_DENIED'],
  },
  {
    serviceId: 'SVC-11',
    name: 'Workflow & Governance',
    ownerModule: 'server/services/workflowGovernanceService.ts + server/services/evidenceAndGovernanceService.ts + src/lib/workflowEngine.ts',
    publicInterface: 'executeWorkflowTransitionServer(), listUnifiedWorkflowQueueServer(), listDelegationsServer(), createDelegationServer(), revokeDelegationServer(), escalateWorkflowItemServer()',
    dataEntities: ['approvals', 'documents', 'document_versions', 'workflow_definitions', 'workflow_delegations', 'workflow_escalations'],
    apiEndpoints: ['GET /api/v1/approvals', 'POST /api/v1/approvals/decision', 'GET /api/v1/workflows/definitions', 'GET /api/v1/workflows/matrix', 'GET /api/v1/workflows/queue', 'POST /api/v1/workflows/transition', 'GET /api/v1/workflows/delegations', 'POST /api/v1/workflows/delegations', 'POST /api/v1/workflows/delegations/:id/revoke', 'POST /api/v1/workflows/escalate', 'GET /api/v1/documents', 'POST /api/v1/documents'],
    validationAndAuthRules: 'Single canonical workflow engine enforcing explicit state transitions, SoD, stale-revision lock, bounded Admin delegations, immutable SQLite approval/audit triggers, and zero silent deadline auto-approval.',
    primaryConsumers: ['ApprovalsWorkspace', 'DocumentManagerView', 'GovernanceAndCommandCentre'],
    emittedEvents: ['APPROVAL_RECORDED', 'WORKFLOW_SUBMITTED', 'WORKFLOW_RETURNED', 'WORKFLOW_APPROVED', 'WORKFLOW_REJECTED', 'WORKFLOW_ESCALATED', 'DOCUMENT_SAVED', 'DOCUMENT_VERSIONED'],
  },
  {
    serviceId: 'SVC-12',
    name: 'Fiscal Calendar',
    ownerModule: 'server/services/activityAndPlanningService.ts',
    publicInterface: 'listFiscalPeriods(), upsertFiscalPeriod()',
    dataEntities: ['fiscal_periods'],
    apiEndpoints: ['GET /api/v1/fiscal-periods', 'POST /api/v1/fiscal-periods'],
    validationAndAuthRules: 'Supports Ethiopian Fiscal Year (EFY) and Gregorian year/quarter alignment + open/grace/closed submission gating.',
    primaryConsumers: ['PlanningManagementWorkspace', 'ReportingManagementWorkspace', 'StandardizedReportingWorkspace'],
    emittedEvents: ['FISCAL_PERIOD_UPDATED'],
  },
  {
    serviceId: 'SVC-13',
    name: 'Offline Synchronization',
    ownerModule: 'server/services/offlineSyncService.ts + src/lib/backendClient.ts',
    publicInterface: 'pushOfflineMutations(), pullSynchronizedState(), exportCentralStateSnapshot()',
    dataEntities: ['offline_sync_batches', 'idempotency_keys', 'server_metadata'],
    apiEndpoints: ['POST /api/v1/sync/push', 'GET /api/v1/sync/pull'],
    validationAndAuthRules: 'Mandatory Idempotency-Key deduplication, server-side RBAC/scope/SoD re-validation on every pushed mutation, deterministic conflict reporting without overwriting local work.',
    primaryConsumers: ['offlineStorage.ts', 'App.tsx sync adapter', 'android-expo WebView'],
    emittedEvents: ['OFFLINE_SYNC_PUSH', 'OFFLINE_SYNC_PULL'],
  },
  {
    serviceId: 'SVC-14',
    name: 'Audit Events',
    ownerModule: 'server/services/evidenceAndGovernanceService.ts',
    publicInterface: 'appendAuditEvent(), listAuditEvents()',
    dataEntities: ['audit_events'],
    apiEndpoints: ['GET /api/v1/audit'],
    validationAndAuthRules: 'Append-only immutable audit log; redacts/excludes M15 & HR confidential entries unless caller holds explicit clearance; requires canViewAudit.',
    primaryConsumers: ['GovernanceAndCommandCentre', 'All mutation services'],
    emittedEvents: ['AUDIT_RECORDED'],
  },
  {
    serviceId: 'SVC-15',
    name: 'Notifications',
    ownerModule: 'server/services/evidenceAndGovernanceService.ts',
    publicInterface: 'listNotificationsForUser(), dismissOrSnoozeNotification()',
    dataEntities: ['notifications'],
    apiEndpoints: ['GET /api/v1/notifications', 'PATCH /api/v1/notifications/:id'],
    validationAndAuthRules: 'Filters role-targeted notifications (never leaks M15/HR alerts to unauthorized roles).',
    primaryConsumers: ['HomeScreen', 'AppHeader', 'GovernanceAndCommandCentre'],
    emittedEvents: ['NOTIFICATION_UPDATED'],
  },
  {
    serviceId: 'SVC-16',
    name: 'Dashboards & Read Models',
    ownerModule: 'server/services/monitoringAndReportingService.ts',
    publicInterface: 'buildDashboardSummary()',
    dataEntities: ['implementation_records', 'plans', 'assignments', 'reports', 'indicators', 'evidence_attachments'],
    apiEndpoints: ['GET /api/v1/dashboards/summary'],
    validationAndAuthRules: 'Computes real SQLite aggregates strictly filtered by caller geographic scope and M15 clearance; never fabricates numbers.',
    primaryConsumers: ['DashboardView', 'HomeScreen'],
    emittedEvents: [],
  },
  {
    serviceId: 'SVC-17',
    name: 'Export Infrastructure',
    ownerModule: 'server/services/monitoringAndReportingService.ts',
    publicInterface: 'generateAuthorizedAuditExport(), generateAuthorizedRecordsExport()',
    dataEntities: ['implementation_records', 'reports', 'audit_events'],
    apiEndpoints: ['GET /api/v1/exports/audit-log', 'GET /api/v1/exports/records'],
    validationAndAuthRules: 'Server-enforced export authorization & confidential scrubbing; strips M15/HR PII before export serialization for non-cleared users.',
    primaryConsumers: ['StandardizedReportingWorkspace', 'GovernanceAndCommandCentre'],
    emittedEvents: ['EXPORT_GENERATED'],
  },
  {
    serviceId: 'SVC-18',
    name: 'Localization',
    ownerModule: 'server/services/organizationAndGeoService.ts',
    publicInterface: 'getLocalizationBundle(), resolveLocalizedField()',
    dataEntities: ['organizations', 'activities', 'locations'],
    apiEndpoints: ['GET /api/v1/localization/:lang'],
    validationAndAuthRules: 'Supports Afaan Oromo (om) & English (en) bilingual domain headers, EFY labels, and dual activity/location naming.',
    primaryConsumers: ['AppHeader', 'StandardizedReportingWorkspace', 'LocationAdministrationView'],
    emittedEvents: [],
  },
];

// Re-export commonly adapted client types cleanly
export type SyncAdaptedCollections = Pick<
  CentralAppState,
  | 'records'
  | 'tasks'
  | 'indicators'
  | 'documents'
  | 'locations'
  | 'strategicPlans'
  | 'annualPlans'
  | 'quarterlyPlans'
  | 'monthlyPlans'
  | 'weeklyPlans'
  | 'plannedActivities'
  | 'performanceIndicators'
  | 'monitoringRecords'
  | 'reports'
  | 'o4Reports'
  | 'standardizedReports'
  | 'reportingPeriods'
  | 'notifications'
  | 'auditLog'
>;

export type {
  AgLandActivityRow,
  DocumentAttachmentMeta,
  PlanningLifecycleStatus,
  RecordVerificationStatus,
  ReportLifecycleStatus,
  UserAccount,
};
