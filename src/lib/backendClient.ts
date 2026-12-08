import type {
  ApiResponse,
  AuthBootstrapStatus,
  AuthLoginResult,
  DashboardSummaryReadModel,
  EvidenceAttachmentRecord,
  OfflineSyncMutation,
  OfflineSyncPullResult,
  OfflineSyncPushResult,
  WorkflowQueueItemDto,
  WorkflowTransitionRequestDto,
} from './apiContracts';
import type { CentralAppState, NotificationAlert, OperationalRecord } from '../types/bqqu';
import type {
  WorkflowDelegationRecord,
  WorkflowEscalationRecord,
} from './workflowEngine';

const SYNC_QUEUE_STORAGE_KEY = 'BQQU_PENDING_SYNC_QUEUE';

// Security compliance: Bearer token stays strictly in JS memory (never localStorage/sessionStorage)
let inMemoryBearerToken: string | null = null;
let inMemorySessionExpiresAt = 0;

export function setInMemoryAuthToken(token: string | null, expiresAt = 0): void {
  inMemoryBearerToken = token;
  inMemorySessionExpiresAt = expiresAt;
}

export function getInMemoryAuthToken(): string | null {
  if (!inMemoryBearerToken) return null;
  if (inMemorySessionExpiresAt > 0 && Date.now() >= inMemorySessionExpiresAt) {
    inMemoryBearerToken = null;
    inMemorySessionExpiresAt = 0;
    return null;
  }
  return inMemoryBearerToken;
}

let backendBaseUrlOverride: string | null = null;

export function isNativeOfflineRuntimeHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = (window.location?.hostname || '').toLowerCase();
  const hasNativeBridge = Boolean(
    (window as unknown as { ReactNativeWebView?: { postMessage?: unknown } }).ReactNativeWebView
  );
  return host === 'bqqu.local' || hasNativeBridge;
}

/**
 * Allows automated Node/Vitest harnesses to target a local ephemeral loopback test server only.
 * External HTTP/HTTPS URLs and all native Android offline WebView hosts are rejected.
 */
export function setBackendBaseUrlForTests(baseUrl: string | null): void {
  if (!baseUrl) {
    backendBaseUrlOverride = null;
    return;
  }
  if (isNativeOfflineRuntimeHost()) {
    throw new Error('Remote backend overrides are forbidden inside the offline Android runtime.');
  }
  const normalized = baseUrl.replace(/\/+$/, '');
  if (
    normalized.startsWith('http://127.0.0.1:') ||
    normalized.startsWith('http://localhost:')
  ) {
    backendBaseUrlOverride = normalized;
  } else {
    throw new Error('Non-loopback backend URL rejected in strict offline runtime.');
  }
}

export function isHttpApiAvailable(): boolean {
  if (isNativeOfflineRuntimeHost()) return false;
  if (backendBaseUrlOverride) return typeof fetch === 'function';
  return false;
}

export function isOfflineOnlyRuntime(): boolean {
  return !isHttpApiAvailable();
}

export interface ApiTransportResult<T> {
  reachable: boolean;
  httpStatus: number;
  failureKind?: 'UNAVAILABLE' | 'NETWORK' | 'TIMEOUT' | 'INVALID_RESPONSE';
  errorMessage?: string;
  body: ApiResponse<T> | null;
}

export async function apiRequestWithStatus<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs = 5000
): Promise<ApiTransportResult<T>> {
  if (!isHttpApiAvailable()) {
    return {
      reachable: false,
      httpStatus: 0,
      failureKind: 'UNAVAILABLE',
      errorMessage: 'HTTP API transport unavailable in current offline runtime.',
      body: null,
    };
  }

  const targetUrl = backendBaseUrlOverride ? `${backendBaseUrlOverride}${path}` : path;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const token = getInMemoryAuthToken();
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && options.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    headers.set('X-Requested-With', 'BQQU-Smart-Client');

    const res = await fetch(targetUrl, {
      ...options,
      headers,
      signal: controller.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        reachable: true,
        httpStatus: res.status,
        failureKind: 'INVALID_RESPONSE',
        errorMessage: `Unexpected non-JSON response (HTTP ${res.status}).`,
        body: null,
      };
    }
    const body = (await res.json()) as ApiResponse<T>;
    return {
      reachable: true,
      httpStatus: res.status,
      body,
    };
  } catch (err) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
    return {
      reachable: false,
      httpStatus: 0,
      failureKind: isAbort ? 'TIMEOUT' : 'NETWORK',
      errorMessage: isAbort
        ? `Request timed out after ${timeoutMs}ms.`
        : err instanceof Error
          ? err.message
          : 'Network connection failed.',
      body: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs = 5000
): Promise<ApiResponse<T> | null> {
  const res = await apiRequestWithStatus<T>(path, options, timeoutMs);
  return res.body;
}

export async function fetchAuthBootstrapStatusViaBackend(): Promise<AuthBootstrapStatus | null> {
  const res = await apiRequest<AuthBootstrapStatus>('/api/v1/auth/status');
  return res && res.ok ? res.data : null;
}

export async function loginViaBackend(
  userId: string,
  passcode: string
): Promise<ApiResponse<AuthLoginResult> | null> {
  const res = await apiRequest<AuthLoginResult>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, passcode, deviceLabel: 'bqqu-web-client' }),
  });
  if (res && res.ok) {
    setInMemoryAuthToken(res.data.token, res.data.session.expiresAt);
  }
  return res;
}

export async function claimFirstRunViaBackend(
  userId: string,
  passcode: string
): Promise<ApiResponse<AuthLoginResult> | null> {
  const res = await apiRequest<AuthLoginResult>('/api/v1/auth/claim-first-run', {
    method: 'POST',
    body: JSON.stringify({ userId, passcode, deviceLabel: 'bqqu-web-client' }),
  });
  if (res && res.ok) {
    setInMemoryAuthToken(res.data.token, res.data.session.expiresAt);
  }
  return res;
}

export async function lockSessionViaBackend(): Promise<void> {
  const token = getInMemoryAuthToken();
  if (token) {
    await apiRequest('/api/v1/auth/lock', { method: 'POST' });
  }
  setInMemoryAuthToken(null, 0);
}

export async function fetchDashboardSummaryViaBackend(): Promise<DashboardSummaryReadModel | null> {
  const res = await apiRequest<DashboardSummaryReadModel>('/api/v1/dashboards/summary');
  return res && res.ok ? res.data : null;
}

export async function uploadEvidenceViaBackendWithStatus(
  payload: {
    id: string;
    entityType: EvidenceAttachmentRecord['entityType'];
    entityId: string;
    module: EvidenceAttachmentRecord['module'];
    locationId: string;
    fileName: string;
    mimeType: string;
    contentDataUrl: string;
    expectedChecksum?: string;
    confidentiality: EvidenceAttachmentRecord['confidentiality'];
    source: EvidenceAttachmentRecord['source'];
  },
  idempotencyKey?: string,
  timeoutMs = 8000
): Promise<ApiTransportResult<EvidenceAttachmentRecord>> {
  return apiRequestWithStatus<EvidenceAttachmentRecord>(
    '/api/v1/attachments',
    {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey || `att-${payload.id}-${payload.expectedChecksum || Date.now()}`,
      },
      body: JSON.stringify(payload),
    },
    timeoutMs
  );
}

export async function uploadEvidenceViaBackend(payload: {
  id: string;
  entityType: EvidenceAttachmentRecord['entityType'];
  entityId: string;
  module: EvidenceAttachmentRecord['module'];
  locationId: string;
  fileName: string;
  mimeType: string;
  contentDataUrl: string;
  expectedChecksum?: string;
  confidentiality: EvidenceAttachmentRecord['confidentiality'];
  source: EvidenceAttachmentRecord['source'];
}): Promise<ApiResponse<EvidenceAttachmentRecord> | null> {
  const res = await uploadEvidenceViaBackendWithStatus(payload);
  return res.body;
}

// ---------- Offline Sync Queue & State Compatibility Adapters ----------

export function enqueueOfflineSyncMutation(mut: OfflineSyncMutation): {
  ok: boolean;
  error?: string;
} {
  try {
    const raw = localStorage.getItem(SYNC_QUEUE_STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as OfflineSyncMutation[]) : [];
    const filtered = list.filter((m) => !(m.entityType === mut.entityType && m.entityId === mut.entityId));
    filtered.push(mut);
    localStorage.setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(filtered.slice(-200)));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to persist legacy offline sync queue entry.',
    };
  }
}

export function readPendingSyncQueue(): OfflineSyncMutation[] {
  try {
    const raw = localStorage.getItem(SYNC_QUEUE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as OfflineSyncMutation[]) : [];
  } catch {
    return [];
  }
}

export function clearSyncedMutations(appliedIds: string[]): {
  ok: boolean;
  error?: string;
} {
  if (appliedIds.length === 0) return { ok: true };
  const set = new Set(appliedIds);
  try {
    const remaining = readPendingSyncQueue().filter((m) => !set.has(m.clientMutationId));
    localStorage.setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(remaining));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to prune synced mutations from storage.',
    };
  }
}

export async function pushSyncMutationsWithStatus(
  mutations: OfflineSyncMutation[],
  baseServerRevision = 0,
  idempotencyKey?: string,
  timeoutMs = 8000,
  deviceId = 'bqqu-client'
): Promise<ApiTransportResult<OfflineSyncPushResult>> {
  const batchKey =
    idempotencyKey ||
    `sync-${mutations.map((m) => `${m.clientMutationId}:${m.clientTimestamp}`).join('|').slice(0, 96)}`;
  return apiRequestWithStatus<OfflineSyncPushResult>(
    '/api/v1/sync/push',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': batchKey },
      body: JSON.stringify({
        deviceId,
        baseServerRevision,
        mutations,
      }),
    },
    timeoutMs
  );
}

export async function flushPendingSyncMutations(
  baseServerRevision = 0
): Promise<OfflineSyncPushResult | null> {
  const token = getInMemoryAuthToken();
  const queue = readPendingSyncQueue();
  if (!token || queue.length === 0) return null;

  const res = await pushSyncMutationsWithStatus(queue, baseServerRevision);
  if (res.body && res.body.ok) {
    clearSyncedMutations(res.body.data.appliedIds);
    return res.body.data;
  }
  return null;
}

export async function pullSyncStateWithStatus(
  timeoutMs = 8000
): Promise<ApiTransportResult<OfflineSyncPullResult>> {
  return apiRequestWithStatus<OfflineSyncPullResult>('/api/v1/sync/pull', {}, timeoutMs);
}

export async function pullServerStateSnapshot(): Promise<OfflineSyncPullResult | null> {
  if (!getInMemoryAuthToken()) return null;
  const res = await pullSyncStateWithStatus();
  return res.body && res.body.ok ? res.body.data : null;
}

/**
 * Compatibility Adapter: merges server-canonical collections cleanly into client CentralAppState
 * without discarding local Unkaa/CHU/Budget templates or device preferences.
 */
export function mergeServerPullIntoCentralState(
  localState: CentralAppState,
  pulled: OfflineSyncPullResult
): CentralAppState {
  const pendingIds = new Set(readPendingSyncQueue().map((m) => m.entityId));
  try {
    const rawV2 = localStorage.getItem('BQQU_SYNC_QUEUE_V2');
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Array<{ entityId?: string; status?: string }>;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item?.entityId && item.status !== 'ACCEPTED' && item.status !== 'REJECTED') {
            pendingIds.add(item.entityId);
          }
        }
      }
    }
  } catch {
    // Ignore storage parse error
  }

  const mergeById = <T extends { id: string }>(localArr: T[], serverArr: T[]): T[] => {
    const map = new Map<string, T>();
    for (const sItem of serverArr) {
      map.set(sItem.id, sItem);
    }
    // Preserve un-pushed local edits first so offline field work is never overwritten silently
    for (const lItem of localArr) {
      if (pendingIds.has(lItem.id) || !map.has(lItem.id)) {
        map.set(lItem.id, lItem);
      }
    }
    return Array.from(map.values());
  };

  return {
    ...localState,
    config: pulled.config || localState.config,
    locations: pulled.locations.length > 0 ? pulled.locations : localState.locations,
    reportingPeriods: pulled.fiscalPeriods.length > 0 ? pulled.fiscalPeriods : localState.reportingPeriods,
    records: mergeById<OperationalRecord>(localState.records, pulled.records),
    tasks: mergeById(localState.tasks, pulled.tasks),
    indicators: mergeById(localState.indicators, pulled.indicators),
    documents: mergeById(localState.documents, pulled.documents),
    strategicPlans: mergeById(localState.strategicPlans, pulled.strategicPlans),
    annualPlans: mergeById(localState.annualPlans, pulled.annualPlans),
    quarterlyPlans: mergeById(localState.quarterlyPlans, pulled.quarterlyPlans),
    monthlyPlans: mergeById(localState.monthlyPlans, pulled.monthlyPlans),
    weeklyPlans: mergeById(localState.weeklyPlans, pulled.weeklyPlans),
    reports: mergeById(localState.reports, pulled.reports),
    o4Reports: mergeById(localState.o4Reports, pulled.o4Reports),
    standardizedReports: mergeById(localState.standardizedReports, pulled.standardizedReports),
    notifications: (() => {
      const localById = new Map(localState.notifications.map((n) => [n.id, n]));
      const merged = new Map<string, NotificationAlert>();
      for (const sItem of pulled.notifications || []) {
        const lMatch = localById.get(sItem.id);
        merged.set(sItem.id, {
          ...sItem,
          dismissed: Boolean(sItem.dismissed || lMatch?.dismissed),
          snoozedUntil: lMatch?.snoozedUntil ?? sItem.snoozedUntil,
        });
      }
      for (const lItem of localState.notifications) {
        if (!merged.has(lItem.id)) {
          merged.set(lItem.id, lItem);
        }
      }
      return Array.from(merged.values()).sort((a, b) => b.createdAt - a.createdAt);
    })(),
  };
}

// ---------- Phase 3 Institutional Configuration & Identity API Clients ----------

export async function updateConfigViaBackend(
  cfg: Partial<import('../types/bqqu').OrganizationConfig>
): Promise<ApiResponse<import('../types/bqqu').OrganizationConfig> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<import('../types/bqqu').OrganizationConfig>('/api/v1/config', {
    method: 'PUT',
    body: JSON.stringify(cfg),
  });
}

export async function createUserViaBackend(payload: {
  id?: string;
  name: string;
  email: string;
  roleCode: import('../types/bqqu').RoleCode;
  departmentId?: string | null;
  orgUnitId?: string | null;
  scopeType?: import('./institutionalConfig').ScopeType;
  assignedLocationId: string;
  assignedActivityIds?: string[];
  passcode: string;
}): Promise<ApiResponse<{ userId: string; updatedAt: number }> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<{ userId: string; updatedAt: number }>('/api/v1/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateUserViaBackend(
  userId: string,
  patch: {
    passcode?: string;
    roleCode?: import('../types/bqqu').RoleCode;
    assignedLocationId?: string;
    departmentId?: string | null;
    orgUnitId?: string | null;
    scopeType?: import('./institutionalConfig').ScopeType;
    assignedActivityIds?: string[];
    active?: boolean;
  }
): Promise<ApiResponse<{ userId: string; updatedAt: number }> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<{ userId: string; updatedAt: number }>(`/api/v1/users/${userId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function upsertFiscalPeriodViaBackend(
  period: import('../types/bqqu').ReportingPeriod
): Promise<ApiResponse<import('../types/bqqu').ReportingPeriod> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<import('../types/bqqu').ReportingPeriod>('/api/v1/fiscal-periods', {
    method: 'POST',
    body: JSON.stringify(period),
  });
}

export async function fetchConfigurationVersionsViaBackend(): Promise<
  import('./institutionalConfig').ConfigurationVersionSnapshot[] | null
> {
  if (!getInMemoryAuthToken()) return null;
  const res = await apiRequest<
    | import('./institutionalConfig').ConfigurationVersionSnapshot[]
    | {
        activeVersion?: import('./institutionalConfig').ConfigurationVersionSnapshot | null;
        versions?: import('./institutionalConfig').ConfigurationVersionSnapshot[];
      }
  >('/api/v1/config/versions');
  if (!res || !res.ok || !res.data) return null;
  if (Array.isArray(res.data)) return res.data;
  if (Array.isArray(res.data.versions)) return res.data.versions;
  return [];
}

export async function createConfigurationVersionViaBackend(payload: {
  config: Partial<import('../types/bqqu').OrganizationConfig>;
  effectiveFrom: string;
  effectiveTo?: string | null;
  changeReason: string;
}): Promise<ApiResponse<import('./institutionalConfig').ConfigurationVersionSnapshot> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<import('./institutionalConfig').ConfigurationVersionSnapshot>('/api/v1/config/versions', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function rollbackConfigVersionViaBackend(
  versionNumber: number,
  reason: string
): Promise<
  ApiResponse<
    | import('./institutionalConfig').ConfigurationVersionSnapshot
    | {
        rolledBackFromVersion: number | null;
        restoredVersion: import('./institutionalConfig').ConfigurationVersionSnapshot;
      }
  > | null
> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest(
    `/api/v1/config/rollback/${versionNumber}`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }
  );
}

export async function fetchUnresolvedValidationSummaryViaBackend(): Promise<
  import('./apiContracts').UnresolvedValidationSummaryDto | null
> {
  if (!getInMemoryAuthToken()) return null;
  const res = await apiRequest<import('./apiContracts').UnresolvedValidationSummaryDto>(
    '/api/v1/unresolved-validation'
  );
  return res && res.ok ? res.data : null;
}

// ---------- Phase 6 Reporting Consolidation API Clients ----------

export async function fetchReportingConfigurationsViaBackend(departmentCode?: string): Promise<
  import('./apiContracts').ReportingConfigurationSummaryDto | null
> {
  if (!getInMemoryAuthToken()) return null;
  const qs = departmentCode ? `?departmentCode=${encodeURIComponent(departmentCode)}` : '';
  const res = await apiRequest<import('./apiContracts').ReportingConfigurationSummaryDto>(
    `/api/v1/reporting/configurations${qs}`
  );
  return res && res.ok ? res.data : null;
}

export async function listReportRevisionsViaBackend(reportId: string): Promise<
  import('./apiContracts').ReportRevisionDto[] | null
> {
  if (!getInMemoryAuthToken()) return null;
  const res = await apiRequest<import('./apiContracts').ReportRevisionDto[]>(
    `/api/v1/reports/${encodeURIComponent(reportId)}/revisions`
  );
  return res && res.ok ? res.data : null;
}

export async function createReportRevisionDraftViaBackend(
  reportId: string,
  reason: string
): Promise<
  ApiResponse<
    | import('../types/standardizedReporting').StandardizedReportInstance
    | import('../types/bqqu').Report
    | import('../types/bqqu').O4Report
  > | null
> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest(`/api/v1/reports/${encodeURIComponent(reportId)}/revision-draft`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function fetchDashboardReconciliationViaBackend(filters?: {
  departmentCode?: string;
  locationId?: string;
  reportingPeriodId?: string;
  reportingTier?: string;
}): Promise<import('./apiContracts').DashboardReportingReconciliation | null> {
  if (!getInMemoryAuthToken()) return null;
  const params = new URLSearchParams();
  if (filters?.departmentCode) params.set('departmentCode', filters.departmentCode);
  if (filters?.locationId) params.set('locationId', filters.locationId);
  if (filters?.reportingPeriodId) params.set('reportingPeriodId', filters.reportingPeriodId);
  if (filters?.reportingTier) params.set('reportingTier', filters.reportingTier);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await apiRequest<import('./apiContracts').DashboardReportingReconciliation>(
    `/api/v1/dashboards/reconciliation${qs}`
  );
  return res && res.ok ? res.data : null;
}

// ---------- Phase 7 Workflow Governance API Clients ----------

export async function fetchWorkflowDefinitionsViaBackend() {
  if (!getInMemoryAuthToken()) return null;
  const res = await apiRequest<{
    activeDefinitionId: string;
    activeVersion: string;
    definitions: Array<Record<string, unknown>>;
    policyRegister: import('./workflowEngine').WorkflowPolicyRegisterEntry[];
    institutionalAuthorizationRegister: import('./workflowEngine').InstitutionalWorkflowAuthorizationEntry[];
  }>('/api/v1/workflows/definitions');
  return res && res.ok ? res.data : null;
}

export async function fetchWorkflowQueueViaBackend(includeAll = false): Promise<WorkflowQueueItemDto[] | null> {
  if (!getInMemoryAuthToken()) return null;
  const qs = includeAll ? '?includeAll=true' : '';
  const res = await apiRequest<WorkflowQueueItemDto[]>(`/api/v1/workflows/queue${qs}`);
  return res && res.ok ? res.data : null;
}

export async function executeWorkflowDecisionViaBackend(
  payload: WorkflowTransitionRequestDto,
  idempotencyKey?: string
): Promise<ApiResponse<Record<string, unknown>> | null> {
  if (!getInMemoryAuthToken()) return null;
  const key =
    idempotencyKey ||
    `wf-${payload.entityType}-${payload.entityId}-${payload.nextStatus}-${Date.now()}`;
  return apiRequest<Record<string, unknown>>('/api/v1/approvals/decision', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify(payload),
  });
}

export async function fetchDelegationsViaBackend(): Promise<WorkflowDelegationRecord[] | null> {
  if (!getInMemoryAuthToken()) return null;
  const res = await apiRequest<WorkflowDelegationRecord[]>('/api/v1/workflows/delegations');
  if (!res || !res.ok) return null;
  return Array.isArray(res.data) ? res.data : [];
}

export async function createDelegationViaBackend(payload: {
  delegatorUserId: string;
  delegateUserId: string;
  scopeType?: WorkflowDelegationRecord['scopeType'];
  scopeLocationId: string;
  scopeDepartmentId?: string | null;
  reason: string;
  effectiveFrom: number;
  effectiveTo: number;
}): Promise<ApiResponse<WorkflowDelegationRecord> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<WorkflowDelegationRecord>('/api/v1/workflows/delegations', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function revokeDelegationViaBackend(
  delegationId: string,
  reason: string
): Promise<ApiResponse<WorkflowDelegationRecord> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<WorkflowDelegationRecord>(`/api/v1/workflows/delegations/${encodeURIComponent(delegationId)}/revoke`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function fetchEscalationsViaBackend(): Promise<WorkflowEscalationRecord[] | null> {
  if (!getInMemoryAuthToken()) return null;
  const res = await apiRequest<WorkflowEscalationRecord[]>('/api/v1/workflows/escalations');
  if (!res || !res.ok) return null;
  return Array.isArray(res.data) ? res.data : [];
}

export async function escalateWorkflowItemViaBackend(payload: {
  entityType: WorkflowTransitionRequestDto['entityType'];
  entityId: string;
  escalatedToRole?: import('../types/bqqu').RoleCode;
  reason: string;
}): Promise<ApiResponse<{ escalation: WorkflowEscalationRecord; autoApproved: false; statusUnchanged: string }> | null> {
  if (!getInMemoryAuthToken()) return null;
  return apiRequest<{ escalation: WorkflowEscalationRecord; autoApproved: false; statusUnchanged: string }>(
    '/api/v1/workflows/escalate',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}



