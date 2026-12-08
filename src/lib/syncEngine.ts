import type { CentralAppState, ConfidentialityTier, ModuleCode } from '../types/bqqu';
import type {
  ApiErrorCode,
  EvidenceAttachmentRecord,
  OfflineSyncConflictItem,
  OfflineSyncMutation,
  OfflineSyncPullResult,
  SyncConflictKind,
  SyncItemStatus,
} from './apiContracts';
import {
  apiRequestWithStatus,
  getInMemoryAuthToken,
  isHttpApiAvailable,
  mergeServerPullIntoCentralState,
  pullSyncStateWithStatus,
  pushSyncMutationsWithStatus,
  setInMemoryAuthToken,
  uploadEvidenceViaBackendWithStatus,
} from './backendClient';
import { decryptConfidentialText, encryptConfidentialText } from './cryptoVault';
import {
  type DurableWriteResult,
  atomicCommitStateAndQueueToIdb,
  atomicUpdateQueueInIdb,
  commitQueueSnapshotToIdb,
  isIndexedDbActive,
  readAllSyncQueueEntriesFromIdb,
  readSyncMetaFromIdb,
  recordRedactedPersistenceDiagnostic,
  resolveIndexedDbFactory,
  writeSyncMetaToIdb,
} from './indexedDbRepository';
import {
  CURRENT_SCHEMA_VERSION,
  getBridgeDiagnostics,
  loadAttachmentBlob,
  mirrorSerializedStateToLocalStorage,
  postAndAwaitNativePersist,
  stampCentralStateForSave,
} from './offlineStorage';

export const SYNC_QUEUE_V2_KEY = 'BQQU_SYNC_QUEUE_V2';
export const SYNC_META_V2_KEY = 'BQQU_SYNC_META_V2';

const BACKOFF_SCHEDULE_MS = [2000, 5000, 15000, 45000, 120000];
const MAX_ACCEPTED_HISTORY = 50;
const MAX_TOTAL_QUEUE_ENTRIES = 400;

export interface AttachmentSyncMetadata {
  id: string;
  entityType: EvidenceAttachmentRecord['entityType'];
  entityId: string;
  module: ModuleCode;
  locationId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  confidentiality: ConfidentialityTier;
  source: EvidenceAttachmentRecord['source'];
}

export interface SyncQueueEntry {
  clientMutationId: string;
  idempotencyKey: string;
  entityType: OfflineSyncMutation['entityType'];
  operation: OfflineSyncMutation['operation'];
  entityId: string;
  status: SyncItemStatus;
  payload: Record<string, unknown> | null;
  confidential: boolean;
  encryptedPayload?: string;
  payloadVersion: number;
  baseVersion?: number;
  baseUpdatedAt?: number;
  dependsOnMutationId?: string;
  attachmentMeta?: AttachmentSyncMetadata;
  createdAt: number;
  queuedAt?: number;
  lastAttemptAt?: number;
  acceptedAt?: number;
  retryCount: number;
  nextRetryAt?: number;
  serverRevision?: number;
  serverVersion?: number;
  serverUpdatedAt?: number;
  conflictKind?: SyncConflictKind;
  serverSnapshot?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
}

export interface SyncMetaSnapshot {
  lastSyncAttemptAt: number | null;
  lastSuccessfulSyncAt: number | null;
  lastPulledServerRevision: number;
  lastPullAt: number | null;
  lastTransportError: string | null;
  authExpired: boolean;
  syncingNow: boolean;
}

export interface SyncDiagnosticsSummary {
  totalEntries: number;
  localSavedCount: number;
  queuedCount: number;
  syncingCount: number;
  acceptedCount: number;
  rejectedCount: number;
  conflictCount: number;
  retryRequiredCount: number;
  pendingCount: number;
  attachmentPendingCount: number;
  lastSyncAttemptAt: number | null;
  lastSuccessfulSyncAt: number | null;
  lastAcceptedAt: number | null;
  lastPulledServerRevision: number;
  lastTransportError: string | null;
  authExpired: boolean;
  syncingNow: boolean;
  latestActionableError: string | null;
}

export interface RunCanonicalSyncResult {
  executed: boolean;
  skippedReason?: 'OFFLINE' | 'UNAUTHENTICATED' | 'HTTP_UNAVAILABLE' | 'ALREADY_SYNCING' | 'QUEUE_EMPTY';
  acceptedMutationIds: string[];
  conflictedMutationIds: string[];
  rejectedMutationIds: string[];
  retryRequiredMutationIds: string[];
  pulledSnapshot: OfflineSyncPullResult | null;
  authExpired: boolean;
  serverRevision: number;
}

const pendingConfidentialMemoryPayloads = new Map<string, Record<string, unknown>>();
const listeners = new Set<() => void>();
let inFlightSyncPromise: Promise<RunCanonicalSyncResult> | null = null;
let cachedMeta: SyncMetaSnapshot = loadMetaFromStorage();
let hydratedQueueCache: SyncQueueEntry[] | null = null;

function generateSyncId(prefix: string): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const buf = new Uint8Array(6);
    globalThis.crypto.getRandomValues(buf);
    const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${prefix}-${Date.now()}-${hex}`;
  }
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

export function computeBackoffDelayMs(retryCount: number): number {
  const idx = Math.min(Math.max(0, retryCount - 1), BACKOFF_SCHEDULE_MS.length - 1);
  return BACKOFF_SCHEDULE_MS[idx];
}

function loadMetaFromStorage(): SyncMetaSnapshot {
  const fallback: SyncMetaSnapshot = {
    lastSyncAttemptAt: null,
    lastSuccessfulSyncAt: null,
    lastPulledServerRevision: 0,
    lastPullAt: null,
    lastTransportError: null,
    authExpired: false,
    syncingNow: false,
  };
  try {
    const raw = localStorage.getItem(SYNC_META_V2_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SyncMetaSnapshot>;
    return {
      ...fallback,
      ...parsed,
      syncingNow: false,
    };
  } catch {
    return fallback;
  }
}

function saveMetaToStorage(meta: SyncMetaSnapshot): void {
  cachedMeta = meta;
  try {
    localStorage.setItem(SYNC_META_V2_KEY, JSON.stringify({ ...meta, syncingNow: false }));
  } catch {
    // Non-fatal in memory-constrained storage
  }
  if (resolveIndexedDbFactory()) {
    void writeSyncMetaToIdb({ ...meta, syncingNow: false });
  }
}

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function boundQueueEntries(entries: SyncQueueEntry[]): SyncQueueEntry[] {
  const nonAccepted = entries.filter((e) => e.status !== 'ACCEPTED');
  const accepted = entries
    .filter((e) => e.status === 'ACCEPTED')
    .sort((a, b) => (b.acceptedAt || b.createdAt) - (a.acceptedAt || a.createdAt))
    .slice(0, MAX_ACCEPTED_HISTORY);
  return [...nonAccepted, ...accepted]
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-MAX_TOTAL_QUEUE_ENTRIES);
}

export function readSyncQueueV2(): SyncQueueEntry[] {
  if (hydratedQueueCache !== null) {
    return [...hydratedQueueCache];
  }
  try {
    const raw = localStorage.getItem(SYNC_QUEUE_V2_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SyncQueueEntry[]) : [];
  } catch {
    return [];
  }
}

function pruneAndPersistQueue(entries: SyncQueueEntry[]): { ok: boolean; bounded: SyncQueueEntry[]; error?: string } {
  const bounded = boundQueueEntries(entries);
  const nonAccepted = bounded.filter((e) => e.status !== 'ACCEPTED');

  try {
    localStorage.setItem(SYNC_QUEUE_V2_KEY, JSON.stringify(bounded));
    return { ok: true, bounded };
  } catch (err) {
    // Under storage pressure, trim accepted history aggressively first so unaccepted mutations remain durable
    try {
      const compact = nonAccepted.slice(-MAX_TOTAL_QUEUE_ENTRIES);
      localStorage.setItem(SYNC_QUEUE_V2_KEY, JSON.stringify(compact));
      return { ok: true, bounded: compact };
    } catch {
      return {
        ok: false,
        bounded,
        error: err instanceof Error ? err.message : 'Sync queue persistence failed (storage quota full).',
      };
    }
  }
}

/**
 * Persists updated queue snapshot durably through IndexedDB when active, returning explicit confirmation.
 * Mirrors to localStorage only AFTER IndexedDB commit confirms cleanly.
 */
async function persistQueueDurableInternal(
  entries: SyncQueueEntry[],
  metaUpdate?: SyncMetaSnapshot
): Promise<DurableWriteResult<SyncQueueEntry[]>> {
  const bounded = boundQueueEntries(entries);

  if (isIndexedDbActive()) {
    const res = await commitQueueSnapshotToIdb<SyncQueueEntry>(
      bounded,
      metaUpdate ? ({ ...metaUpdate, syncingNow: false } as unknown as Record<string, unknown>) : undefined
    );
    if (!res.ok || !res.durableConfirmed) {
      const msg = res.errorMessage || 'IndexedDB durable queue commit failed.';
      cachedMeta = { ...cachedMeta, lastTransportError: msg };
      notifyListeners();
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: res.errorCode || 'IDB_TX_ERROR',
        errorMessage: msg,
      };
    }
    hydratedQueueCache = bounded;
    pruneAndPersistQueue(bounded);
    if (metaUpdate) {
      cachedMeta = metaUpdate;
    }
    notifyListeners();
    return res;
  }

  if (typeof window !== 'undefined') {
    const msg = 'IndexedDB is unavailable in browser runtime; queue mutation is not durably persisted.';
    recordRedactedPersistenceDiagnostic({
      operation: 'PERSIST_QUEUE_BROWSER',
      phase: 'PERSISTENCE_FAILED',
      errorCode: 'IDB_UNAVAILABLE',
      summary: msg,
    });
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: msg,
    };
  }

  // Non-browser Node compatibility mode (legacy synchronous tests without IDB injected)
  const localRes = pruneAndPersistQueue(bounded);
  if (!localRes.ok) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'QUOTA_EXCEEDED',
      errorMessage: localRes.error || 'Queue localStorage mirror failed.',
    };
  }
  hydratedQueueCache = localRes.bounded;
  notifyListeners();
  return {
    ok: true,
    phase: 'QUEUED_FOR_SYNC',
    storageLayer: 'MEMORY_COMPAT',
    durableConfirmed: false,
    txCommittedAt: Date.now(),
    data: localRes.bounded,
  };
}

/**
 * Hydrates in-memory sync queue and metadata directly from IndexedDB on boot/reload.
 * Reverts any interrupted SYNCING entries cleanly back to QUEUED without dropping keys.
 */
export async function hydrateSyncEngineFromIndexedDb(): Promise<SyncQueueEntry[]> {
  if (!resolveIndexedDbFactory()) {
    hydratedQueueCache = null;
    return readSyncQueueV2();
  }

  const [queueRes, idbMeta] = await Promise.all([
    readAllSyncQueueEntriesFromIdb<SyncQueueEntry>(),
    readSyncMetaFromIdb<SyncMetaSnapshot>(),
  ]);

  if (idbMeta) {
    cachedMeta = { ...cachedMeta, ...idbMeta, syncingNow: false };
    try {
      localStorage.setItem(SYNC_META_V2_KEY, JSON.stringify(cachedMeta));
    } catch {
      // Ignore mirror quota failure
    }
  }

  if (queueRes.ok) {
    let entries = queueRes.entries.sort((a, b) => a.createdAt - b.createdAt);
    if (entries.length === 0) {
      // One-time upgrade recovery from pre-IDB localStorage queue if non-empty
      try {
        const raw = localStorage.getItem(SYNC_QUEUE_V2_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const migrated = boundQueueEntries(parsed as SyncQueueEntry[]);
            const migratedWrite = await commitQueueSnapshotToIdb<SyncQueueEntry>(migrated);
            if (migratedWrite.ok) {
              entries = migrated;
            }
          }
        }
      } catch {
        // Ignore corrupt legacy localStorage queue here (quarantined in Phase C)
      }
    }

    // Revert any interrupted in-flight SYNCING items cleanly upon boot hydration
    let hadSyncing = false;
    entries = entries.map((item) => {
      if (item.status === 'SYNCING') {
        hadSyncing = true;
        return {
          ...item,
          status: 'QUEUED' as SyncItemStatus,
          errorMessage: 'Recovered after interrupted sync; ready for idempotent retry.',
        };
      }
      return item;
    });
    if (hadSyncing) {
      await commitQueueSnapshotToIdb<SyncQueueEntry>(entries);
    }

    hydratedQueueCache = entries;
    pruneAndPersistQueue(entries);
    notifyListeners();
    return [...entries];
  }

  return readSyncQueueV2();
}

function isConfidentialPayload(
  payload: Record<string, unknown> | null | undefined,
  confidentialFlag?: boolean
): boolean {
  if (confidentialFlag) return true;
  if (!payload) return false;
  const mod = payload.module;
  const tier = payload.confidentiality;
  return (
    mod === 'M15' ||
    tier === 'CONFIDENTIAL_M15' ||
    tier === 'CONFIDENTIAL_HR'
  );
}

function redactQueueStubPayload(payload: Record<string, unknown>): Record<string, unknown> {
  return {
    id: payload.id,
    module: payload.module,
    confidentiality: payload.confidentiality,
    status: payload.status,
    locationId: payload.locationId,
    sealedInQueueVault: true,
  };
}

function applyQueueMutationSupersede(
  existing: SyncQueueEntry[],
  newEntry: SyncQueueEntry
): { entries: SyncQueueEntry[]; duplicateExisting?: SyncQueueEntry } {
  const dup = existing.find(
    (e) =>
      e.clientMutationId === newEntry.clientMutationId ||
      e.idempotencyKey === newEntry.idempotencyKey
  );
  if (dup) {
    return { entries: existing, duplicateExisting: dup };
  }

  const dependedIds = new Set(
    existing.map((e) => e.dependsOnMutationId).filter((v): v is string => Boolean(v))
  );

  const filtered = existing.filter((e) => {
    if (e.entityType !== newEntry.entityType || e.entityId !== newEntry.entityId) return true;
    if (e.operation !== newEntry.operation) return true;
    if (dependedIds.has(e.clientMutationId)) return true;
    return e.status === 'SYNCING' || e.status === 'ACCEPTED' || e.status === 'CONFLICT';
  });

  return { entries: boundQueueEntries([...filtered, newEntry]) };
}

/**
 * Recovers items left in SYNCING if the app terminated mid-flight.
 * Preserves clientMutationId & idempotencyKey so replay on server is deduplicated.
 */
export function recoverInterruptedSyncItems(): number {
  const list = readSyncQueueV2();
  let recoveredCount = 0;
  const updated = list.map((item) => {
    if (item.status === 'SYNCING') {
      recoveredCount += 1;
      return {
        ...item,
        status: 'QUEUED' as SyncItemStatus,
        errorMessage: 'Recovered after interrupted sync; ready for idempotent retry.',
      };
    }
    return item;
  });
  if (recoveredCount > 0) {
    const res = pruneAndPersistQueue(updated);
    if (res.ok) {
      hydratedQueueCache = res.bounded;
    }
    if (resolveIndexedDbFactory()) {
      void persistQueueDurableInternal(updated);
    }
  }
  if (cachedMeta.syncingNow) {
    saveMetaToStorage({ ...cachedMeta, syncingNow: false });
  }
  notifyListeners();
  return recoveredCount;
}

export async function recoverInterruptedSyncItemsDurable(): Promise<{
  ok: boolean;
  recoveredCount: number;
  errorMessage?: string;
}> {
  if (!isIndexedDbActive()) {
    return { ok: true, recoveredCount: recoverInterruptedSyncItems() };
  }

  let recoveredCount = 0;
  const txRes = await atomicUpdateQueueInIdb<SyncQueueEntry>((existing) => {
    const updated = existing.map((item) => {
      if (item.status === 'SYNCING') {
        recoveredCount += 1;
        return {
          ...item,
          status: 'QUEUED' as SyncItemStatus,
          errorMessage: 'Recovered after interrupted sync; ready for idempotent retry.',
        };
      }
      return item;
    });
    const bounded = boundQueueEntries(updated);
    return { entries: bounded, resultData: recoveredCount };
  });

  if (!txRes.ok || !txRes.durableConfirmed) {
    return { ok: false, recoveredCount: 0, errorMessage: txRes.errorMessage };
  }
  const finalEntries = txRes.data?.entries || [];
  hydratedQueueCache = finalEntries;
  pruneAndPersistQueue(finalEntries);
  if (cachedMeta.syncingNow) {
    saveMetaToStorage({ ...cachedMeta, syncingNow: false });
  }
  notifyListeners();
  return { ok: true, recoveredCount };
}

/**
 * Authoritative async durable queue enqueue (P0-002):
 * - Awaits confidential AES-GCM sealing BEFORE persistence.
 * - Executes inside serialized atomic IndexedDB transaction (`tx.oncomplete` required).
 * - Never returns ok:true or updates queue cache on transaction error, abort, or quota failure.
 * - Deduplicates repeated clientMutationId / idempotencyKey safely.
 */
export async function enqueueSyncMutationDurable(params: {
  entityType: OfflineSyncMutation['entityType'];
  operation: OfflineSyncMutation['operation'];
  entityId: string;
  payload: Record<string, unknown>;
  baseVersion?: number;
  baseUpdatedAt?: number;
  dependsOnMutationId?: string;
  confidential?: boolean;
  initialStatus?: 'LOCAL_SAVED' | 'QUEUED';
  clientMutationIdOverride?: string;
  idempotencyKeyOverride?: string;
}): Promise<DurableWriteResult<SyncQueueEntry>> {
  const now = Date.now();
  const clientMutationId = params.clientMutationIdOverride || generateSyncId('mut');
  const idempotencyKey = params.idempotencyKeyOverride || `idem-${clientMutationId}`;
  const confidential = isConfidentialPayload(params.payload, params.confidential);
  const diskPayload = confidential ? redactQueueStubPayload(params.payload) : params.payload;
  const status: SyncItemStatus = params.initialStatus || 'QUEUED';

  let encryptedPayload: string | undefined;
  if (confidential) {
    try {
      encryptedPayload = await encryptConfidentialText(JSON.stringify(params.payload));
    } catch (encErr) {
      const msg =
        encErr instanceof Error
          ? `Confidential vault encryption failed before offline queue write: ${encErr.message}`
          : 'Confidential vault encryption failed before offline queue write.';
      recordRedactedPersistenceDiagnostic({
        operation: 'ENQUEUE_MUTATION_ENCRYPT',
        phase: 'PERSISTENCE_FAILED',
        errorCode: 'VAULT_ENCRYPTION_FAILED',
        entityType: params.entityType,
        entityId: params.entityId,
        clientMutationId,
        summary: msg,
      });
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'VAULT_ENCRYPTION_FAILED',
        errorMessage: msg,
      };
    }
  }

  const candidateEntry: SyncQueueEntry = {
    clientMutationId,
    idempotencyKey,
    entityType: params.entityType,
    operation: params.operation,
    entityId: params.entityId,
    status,
    payload: diskPayload,
    confidential,
    ...(encryptedPayload ? { encryptedPayload } : {}),
    payloadVersion: CURRENT_SCHEMA_VERSION,
    baseVersion: params.baseVersion,
    baseUpdatedAt: params.baseUpdatedAt,
    dependsOnMutationId: params.dependsOnMutationId,
    createdAt: now,
    queuedAt: status === 'QUEUED' ? now : undefined,
    retryCount: 0,
  };

  if (isIndexedDbActive()) {
    let returnedEntry = candidateEntry;
    const txRes = await atomicUpdateQueueInIdb<SyncQueueEntry>((existing) => {
      const merged = applyQueueMutationSupersede(existing, candidateEntry);
      if (merged.duplicateExisting) {
        returnedEntry = merged.duplicateExisting;
        return { entries: existing, resultData: { duplicate: true } };
      }
      return { entries: merged.entries, resultData: { duplicate: false } };
    });

    if (!txRes.ok || !txRes.durableConfirmed) {
      const errMsg = txRes.errorMessage || 'Offline queue write was not committed durably to IndexedDB.';
      saveMetaToStorage({ ...cachedMeta, lastTransportError: errMsg });
      notifyListeners();
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: txRes.errorCode || 'IDB_TX_ERROR',
        errorMessage: errMsg,
      };
    }

    if (confidential) {
      pendingConfidentialMemoryPayloads.set(returnedEntry.clientMutationId, params.payload);
    }
    const committedEntries = txRes.data?.entries || [];
    hydratedQueueCache = committedEntries;
    pruneAndPersistQueue(committedEntries);
    notifyListeners();
    return {
      ok: true,
      phase: status === 'LOCAL_SAVED' ? 'LOCAL_INDEXEDDB_DURABLE' : 'QUEUED_FOR_SYNC',
      storageLayer: 'INDEXED_DB',
      durableConfirmed: true,
      txCommittedAt: txRes.txCommittedAt,
      data: returnedEntry,
    };
  }

  if (typeof window !== 'undefined') {
    const errMsg = 'IndexedDB is unavailable in browser runtime; mutation cannot be durably queued.';
    recordRedactedPersistenceDiagnostic({
      operation: 'ENQUEUE_MUTATION_DURABLE',
      phase: 'PERSISTENCE_FAILED',
      errorCode: 'IDB_UNAVAILABLE',
      entityType: params.entityType,
      entityId: params.entityId,
      clientMutationId,
      summary: errMsg,
    });
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: errMsg,
    };
  }

  // Non-DOM Node legacy compatibility fallback
  const existing = readSyncQueueV2();
  const merged = applyQueueMutationSupersede(existing, candidateEntry);
  const persist = pruneAndPersistQueue(merged.entries);
  if (!persist.ok) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'QUOTA_EXCEEDED',
      errorMessage: persist.error || 'Failed to enqueue sync mutation.',
    };
  }
  if (confidential) {
    pendingConfidentialMemoryPayloads.set(candidateEntry.clientMutationId, params.payload);
  }
  hydratedQueueCache = persist.bounded;
  notifyListeners();
  return {
    ok: true,
    phase: 'QUEUED_FOR_SYNC',
    storageLayer: 'MEMORY_COMPAT',
    durableConfirmed: false,
    txCommittedAt: Date.now(),
    data: merged.duplicateExisting || candidateEntry,
  };
}

/**
 * Atomically commits BOTH CentralAppState (primary + LKG snapshot) AND SyncQueueEntry
 * inside ONE single multi-store IndexedDB transaction (plus genuine native Expo ACK if inside WebView).
 * Guarantees zero divergence between UI/entity persistence and sync queue persistence.
 */
export async function commitEntityAndSyncMutationDurable(params: {
  nextState: CentralAppState;
  entityType: OfflineSyncMutation['entityType'];
  operation: OfflineSyncMutation['operation'];
  entityId: string;
  payload: Record<string, unknown>;
  baseVersion?: number;
  baseUpdatedAt?: number;
  dependsOnMutationId?: string;
  confidential?: boolean;
  clientMutationIdOverride?: string;
  idempotencyKeyOverride?: string;
  requireNativeAckIfExpo?: boolean;
  nativeAckTimeoutMs?: number;
}): Promise<
  DurableWriteResult<{
    entry: SyncQueueEntry;
    stampedState: CentralAppState;
    revision: number;
  }>
> {
  const prep = stampCentralStateForSave(params.nextState);
  if (!prep.ok) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'SERIALIZATION_FAILED',
      errorMessage: prep.error || 'Failed to serialize application state.',
    };
  }

  const now = Date.now();
  const clientMutationId = params.clientMutationIdOverride || generateSyncId('mut');
  const idempotencyKey = params.idempotencyKeyOverride || `idem-${clientMutationId}`;
  const confidential = isConfidentialPayload(params.payload, params.confidential);
  const diskPayload = confidential ? redactQueueStubPayload(params.payload) : params.payload;

  let encryptedPayload: string | undefined;
  if (confidential) {
    try {
      encryptedPayload = await encryptConfidentialText(JSON.stringify(params.payload));
    } catch (encErr) {
      const msg =
        encErr instanceof Error
          ? `Confidential vault encryption failed before atomic commit: ${encErr.message}`
          : 'Confidential vault encryption failed before atomic commit.';
      recordRedactedPersistenceDiagnostic({
        operation: 'ATOMIC_ENTITY_QUEUE_ENCRYPT',
        phase: 'PERSISTENCE_FAILED',
        errorCode: 'VAULT_ENCRYPTION_FAILED',
        entityType: params.entityType,
        entityId: params.entityId,
        clientMutationId,
        summary: msg,
      });
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'VAULT_ENCRYPTION_FAILED',
        errorMessage: msg,
      };
    }
  }

  const candidateEntry: SyncQueueEntry = {
    clientMutationId,
    idempotencyKey,
    entityType: params.entityType,
    operation: params.operation,
    entityId: params.entityId,
    status: 'QUEUED',
    payload: diskPayload,
    confidential,
    ...(encryptedPayload ? { encryptedPayload } : {}),
    payloadVersion: CURRENT_SCHEMA_VERSION,
    baseVersion: params.baseVersion,
    baseUpdatedAt: params.baseUpdatedAt,
    dependsOnMutationId: params.dependsOnMutationId,
    createdAt: now,
    queuedAt: now,
    retryCount: 0,
  };

  const diag = getBridgeDiagnostics();
  const idbActive = isIndexedDbActive();

  let committedEntry = candidateEntry;
  let committedQueue: SyncQueueEntry[] = [];

  if (idbActive) {
    const txRes = await atomicCommitStateAndQueueToIdb<SyncQueueEntry>({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      revision: prep.revision,
      stateJson: prep.serialized,
      savedAt: prep.stampedState.lastSavedAt,
      metaUpdate: { ...cachedMeta, lastTransportError: null, syncingNow: false } as unknown as Record<
        string,
        unknown
      >,
      buildQueueEntries: (existing) => {
        const merged = applyQueueMutationSupersede(existing, candidateEntry);
        if (merged.duplicateExisting) {
          committedEntry = merged.duplicateExisting;
          return existing;
        }
        return merged.entries;
      },
    });

    if (!txRes.ok || !txRes.durableConfirmed || !txRes.data) {
      const msg = txRes.errorMessage || 'Atomic entity + queue IndexedDB commit failed.';
      saveMetaToStorage({ ...cachedMeta, lastTransportError: msg });
      notifyListeners();
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: txRes.errorCode || 'IDB_TX_ERROR',
        errorMessage: msg,
      };
    }
    committedQueue = txRes.data.queueEntries;
  } else if (typeof window !== 'undefined' && !diag.isExpoWebView) {
    const msg = 'IndexedDB is unavailable in browser runtime; entity and sync mutation were not durably persisted.';
    recordRedactedPersistenceDiagnostic({
      operation: 'ATOMIC_ENTITY_QUEUE_COMMIT',
      phase: 'PERSISTENCE_FAILED',
      errorCode: 'IDB_UNAVAILABLE',
      entityType: params.entityType,
      entityId: params.entityId,
      clientMutationId,
      summary: msg,
    });
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: msg,
    };
  } else {
    // Non-browser Node fallback
    const merged = applyQueueMutationSupersede(readSyncQueueV2(), candidateEntry);
    committedEntry = merged.duplicateExisting || candidateEntry;
    committedQueue = merged.entries;
  }

  // In Expo WebView host, wait for genuine BQQU_SAVE_ACK before confirming native durability
  if (diag.isExpoWebView && params.requireNativeAckIfExpo !== false) {
    try {
      const ack = await postAndAwaitNativePersist({
        revision: prep.revision,
        timestamp: prep.stampedState.lastSavedAt,
        stateSerialized: prep.serialized,
        syncQueueSerialized: JSON.stringify(committedQueue),
        timeoutMs: params.nativeAckTimeoutMs ?? 6000,
      });
      if (confidential) {
        pendingConfidentialMemoryPayloads.set(committedEntry.clientMutationId, params.payload);
      }
      hydratedQueueCache = committedQueue;
      mirrorSerializedStateToLocalStorage(prep.serialized, prep.revision);
      pruneAndPersistQueue(committedQueue);
      saveMetaToStorage({ ...cachedMeta, lastTransportError: null });
      notifyListeners();
      return {
        ok: true,
        phase: 'NATIVE_STORAGE_ACKED',
        storageLayer: 'INDEXED_DB_AND_NATIVE',
        durableConfirmed: true,
        txCommittedAt: ack.savedAt,
        data: {
          entry: committedEntry,
          stampedState: { ...prep.stampedState, lastAckRevision: Math.max(prep.stampedState.lastAckRevision || 0, ack.revision) },
          revision: prep.revision,
        },
      };
    } catch (nativeErr) {
      const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
      const isTimeout = msg.toLowerCase().includes('timed out');
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: idbActive ? 'INDEXED_DB' : 'NONE',
        durableConfirmed: false,
        errorCode: isTimeout ? 'NATIVE_BRIDGE_ACK_TIMEOUT' : 'NATIVE_PERSISTENCE_FAILED',
        errorMessage: msg,
      };
    }
  }

  if (!idbActive) {
    const mirrorQueue = pruneAndPersistQueue(committedQueue);
    const mirrorState = mirrorSerializedStateToLocalStorage(prep.serialized, prep.revision);
    if (!mirrorQueue.ok || !mirrorState.webOk) {
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'QUOTA_EXCEEDED',
        errorMessage: mirrorQueue.error || mirrorState.error || 'Local storage quota full.',
      };
    }
  } else {
    mirrorSerializedStateToLocalStorage(prep.serialized, prep.revision);
    pruneAndPersistQueue(committedQueue);
  }

  if (confidential) {
    pendingConfidentialMemoryPayloads.set(committedEntry.clientMutationId, params.payload);
  }
  hydratedQueueCache = committedQueue;
  saveMetaToStorage({ ...cachedMeta, lastTransportError: null });
  notifyListeners();

  return {
    ok: true,
    phase: 'QUEUED_FOR_SYNC',
    storageLayer: idbActive ? 'INDEXED_DB' : 'MEMORY_COMPAT',
    durableConfirmed: idbActive,
    txCommittedAt: Date.now(),
    data: {
      entry: committedEntry,
      stampedState: prep.stampedState,
      revision: prep.revision,
    },
  };
}

/**
 * Synchronous enqueue preserved for backward compatibility with existing Phase 5 tests.
 * Production UI callers use `commitEntityAndSyncMutationDurable` / `enqueueSyncMutationDurable`.
 */
export function enqueueSyncMutation(params: {
  entityType: OfflineSyncMutation['entityType'];
  operation: OfflineSyncMutation['operation'];
  entityId: string;
  payload: Record<string, unknown>;
  baseVersion?: number;
  baseUpdatedAt?: number;
  dependsOnMutationId?: string;
  confidential?: boolean;
  initialStatus?: 'LOCAL_SAVED' | 'QUEUED';
}): SyncQueueEntry {
  const now = Date.now();
  const clientMutationId = generateSyncId('mut');
  const confidential = isConfidentialPayload(params.payload, params.confidential);
  const existing = readSyncQueueV2();

  const diskPayload = confidential ? redactQueueStubPayload(params.payload) : params.payload;
  const status: SyncItemStatus = params.initialStatus || 'QUEUED';

  const entry: SyncQueueEntry = {
    clientMutationId,
    idempotencyKey: `idem-${clientMutationId}`,
    entityType: params.entityType,
    operation: params.operation,
    entityId: params.entityId,
    status,
    payload: diskPayload,
    confidential,
    payloadVersion: CURRENT_SCHEMA_VERSION,
    baseVersion: params.baseVersion,
    baseUpdatedAt: params.baseUpdatedAt,
    dependsOnMutationId: params.dependsOnMutationId,
    createdAt: now,
    queuedAt: status === 'QUEUED' ? now : undefined,
    retryCount: 0,
  };

  if (confidential) {
    pendingConfidentialMemoryPayloads.set(clientMutationId, params.payload);
    const plainJson = JSON.stringify(params.payload);
    void encryptConfidentialText(plainJson)
      .then((cipher) => {
        const latest = readSyncQueueV2();
        const patched = latest.map((item) =>
          item.clientMutationId === clientMutationId
            ? { ...item, encryptedPayload: cipher }
            : item
        );
        const persistCipher = pruneAndPersistQueue(patched);
        if (persistCipher.ok) {
          hydratedQueueCache = persistCipher.bounded;
        }
        if (resolveIndexedDbFactory()) {
          void persistQueueDurableInternal(patched);
        }
        notifyListeners();
      })
      .catch(() => {
        // Recorded cleanly if WebCrypto unavailable
      });
  }

  const next = applyQueueMutationSupersede(existing, entry).entries;
  const persist = pruneAndPersistQueue(next);
  if (!persist.ok) {
    saveMetaToStorage({ ...cachedMeta, lastTransportError: persist.error || null });
  } else {
    hydratedQueueCache = persist.bounded;
    if (resolveIndexedDbFactory()) {
      void persistQueueDurableInternal(persist.bounded);
    }
  }
  notifyListeners();
  return entry;
}

export async function enqueueAttachmentUploadDurable(
  meta: AttachmentSyncMetadata,
  dependsOnMutationId?: string
): Promise<DurableWriteResult<SyncQueueEntry>> {
  const now = Date.now();
  const clientMutationId = generateSyncId('attmut');

  const entry: SyncQueueEntry = {
    clientMutationId,
    idempotencyKey: `att-${meta.id}-${meta.checksum}`,
    entityType: 'ATTACHMENT',
    operation: 'UPLOAD_ATTACHMENT',
    entityId: meta.id,
    status: 'QUEUED',
    payload: null,
    confidential:
      meta.confidentiality === 'CONFIDENTIAL_M15' || meta.confidentiality === 'CONFIDENTIAL_HR',
    payloadVersion: CURRENT_SCHEMA_VERSION,
    dependsOnMutationId,
    attachmentMeta: meta,
    createdAt: now,
    queuedAt: now,
    retryCount: 0,
  };

  if (isIndexedDbActive()) {
    let returnedEntry = entry;
    const txRes = await atomicUpdateQueueInIdb<SyncQueueEntry>((existing) => {
      const alreadyQueued = existing.find(
        (e) =>
          e.entityType === 'ATTACHMENT' &&
          e.entityId === meta.id &&
          e.attachmentMeta?.checksum === meta.checksum &&
          (e.status === 'QUEUED' || e.status === 'SYNCING' || e.status === 'ACCEPTED')
      );
      if (alreadyQueued) {
        returnedEntry = alreadyQueued;
        return { entries: existing };
      }
      return { entries: boundQueueEntries([...existing, entry]) };
    });

    if (!txRes.ok || !txRes.durableConfirmed) {
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: txRes.errorCode || 'IDB_TX_ERROR',
        errorMessage: txRes.errorMessage || 'Attachment upload queue commit failed.',
      };
    }

    const finalEntries = txRes.data?.entries || [];
    hydratedQueueCache = finalEntries;
    pruneAndPersistQueue(finalEntries);
    notifyListeners();
    return {
      ok: true,
      phase: 'QUEUED_FOR_SYNC',
      storageLayer: 'INDEXED_DB',
      durableConfirmed: true,
      txCommittedAt: txRes.txCommittedAt,
      data: returnedEntry,
    };
  }

  if (typeof window !== 'undefined') {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: 'IndexedDB unavailable for attachment sync queue write.',
    };
  }

  const existing = readSyncQueueV2();
  const alreadyQueued = existing.find(
    (e) =>
      e.entityType === 'ATTACHMENT' &&
      e.entityId === meta.id &&
      e.attachmentMeta?.checksum === meta.checksum &&
      (e.status === 'QUEUED' || e.status === 'SYNCING' || e.status === 'ACCEPTED')
  );
  if (alreadyQueued) {
    return {
      ok: true,
      phase: 'QUEUED_FOR_SYNC',
      storageLayer: 'MEMORY_COMPAT',
      durableConfirmed: false,
      txCommittedAt: Date.now(),
      data: alreadyQueued,
    };
  }
  const persist = pruneAndPersistQueue([...existing, entry]);
  if (!persist.ok) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'QUOTA_EXCEEDED',
      errorMessage: persist.error || 'Failed to persist attachment sync queue item.',
    };
  }
  hydratedQueueCache = persist.bounded;
  notifyListeners();
  return {
    ok: true,
    phase: 'QUEUED_FOR_SYNC',
    storageLayer: 'MEMORY_COMPAT',
    durableConfirmed: false,
    txCommittedAt: Date.now(),
    data: entry,
  };
}

export function enqueueAttachmentUpload(
  meta: AttachmentSyncMetadata,
  dependsOnMutationId?: string
): SyncQueueEntry {
  const now = Date.now();
  const clientMutationId = generateSyncId('attmut');
  const existing = readSyncQueueV2();
  const alreadyQueued = existing.find(
    (e) =>
      e.entityType === 'ATTACHMENT' &&
      e.entityId === meta.id &&
      e.attachmentMeta?.checksum === meta.checksum &&
      (e.status === 'QUEUED' || e.status === 'SYNCING' || e.status === 'ACCEPTED')
  );
  if (alreadyQueued) return alreadyQueued;

  const entry: SyncQueueEntry = {
    clientMutationId,
    idempotencyKey: `att-${meta.id}-${meta.checksum}`,
    entityType: 'ATTACHMENT',
    operation: 'UPLOAD_ATTACHMENT',
    entityId: meta.id,
    status: 'QUEUED',
    payload: null,
    confidential:
      meta.confidentiality === 'CONFIDENTIAL_M15' || meta.confidentiality === 'CONFIDENTIAL_HR',
    payloadVersion: CURRENT_SCHEMA_VERSION,
    dependsOnMutationId,
    attachmentMeta: meta,
    createdAt: now,
    queuedAt: now,
    retryCount: 0,
  };

  const persist = pruneAndPersistQueue([...existing, entry]);
  if (!persist.ok) {
    saveMetaToStorage({ ...cachedMeta, lastTransportError: persist.error || null });
  } else {
    hydratedQueueCache = persist.bounded;
    if (resolveIndexedDbFactory()) {
      void persistQueueDurableInternal(persist.bounded);
    }
  }
  notifyListeners();
  return entry;
}

export function promoteLocalSavedToQueued(clientMutationIds?: string[]): number {
  const targetSet = clientMutationIds ? new Set(clientMutationIds) : null;
  const now = Date.now();
  let count = 0;
  const next = readSyncQueueV2().map((item) => {
    if (item.status === 'LOCAL_SAVED' && (!targetSet || targetSet.has(item.clientMutationId))) {
      count += 1;
      return { ...item, status: 'QUEUED' as SyncItemStatus, queuedAt: now };
    }
    return item;
  });
  if (count > 0) {
    const res = pruneAndPersistQueue(next);
    if (res.ok) {
      hydratedQueueCache = res.bounded;
    }
    if (resolveIndexedDbFactory()) {
      void persistQueueDurableInternal(next);
    }
    notifyListeners();
  }
  return count;
}

function classifyConflictStatus(conflict: OfflineSyncConflictItem): {
  status: SyncItemStatus;
  kind: SyncConflictKind;
} {
  const kind: SyncConflictKind =
    conflict.conflictKind ||
    (conflict.code === 'SCOPE_VIOLATION'
      ? 'SCOPE_VIOLATION'
      : conflict.code === 'DUPLICATE_REPORT_CONFLICT'
        ? 'DUPLICATE_CONFLICT'
        : conflict.code === 'VALIDATION_ERROR'
          ? 'VALIDATION_ERROR'
          : conflict.code === 'UNAUTHORIZED'
            ? 'AUTH_EXPIRED'
            : 'PERMISSION_REVOKED');

  if (kind === 'AUTH_EXPIRED') {
    return { status: 'RETRY_REQUIRED', kind };
  }
  if (
    kind === 'VERSION_CONFLICT' ||
    kind === 'SERVER_DELETED' ||
    kind === 'DUPLICATE_CONFLICT'
  ) {
    return { status: 'CONFLICT', kind };
  }
  return { status: 'REJECTED', kind };
}

async function resolveMutationPayload(
  entry: SyncQueueEntry
): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; error: string }> {
  if (!entry.confidential) {
    return { ok: true, payload: entry.payload || {} };
  }
  const inMem = pendingConfidentialMemoryPayloads.get(entry.clientMutationId);
  if (inMem) {
    return { ok: true, payload: inMem };
  }
  if (entry.encryptedPayload) {
    try {
      const plain = await decryptConfidentialText(entry.encryptedPayload);
      return { ok: true, payload: JSON.parse(plain) as Record<string, unknown> };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Failed to decrypt confidential offline payload: ${err.message}`
            : 'Failed to decrypt confidential offline payload.',
      };
    }
  }
  return {
    ok: false,
    error: 'Confidential offline payload unavailable (re-open item while authenticated to re-queue).',
  };
}

function isDependencyBlocked(
  entry: SyncQueueEntry,
  allEntries: Map<string, SyncQueueEntry>
): { blocked: boolean; reason?: string } {
  if (!entry.dependsOnMutationId) return { blocked: false };
  const parent = allEntries.get(entry.dependsOnMutationId);
  if (!parent) return { blocked: false };
  if (parent.status === 'ACCEPTED') return { blocked: false };
  return {
    blocked: true,
    reason: `Waiting for dependency ${parent.entityType}:${parent.entityId} (${parent.status}).`,
  };
}

export async function runCanonicalSyncCycle(opts?: {
  forceRetry?: boolean;
  includePull?: boolean;
  isOnlineOverride?: boolean;
  baseServerRevision?: number;
  deviceId?: string;
  timeoutMs?: number;
}): Promise<RunCanonicalSyncResult> {
  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  const execute = async (): Promise<RunCanonicalSyncResult> => {
    if (!isHttpApiAvailable()) {
      return {
        executed: false,
        skippedReason: 'HTTP_UNAVAILABLE',
        acceptedMutationIds: [],
        conflictedMutationIds: [],
        rejectedMutationIds: [],
        retryRequiredMutationIds: [],
        pulledSnapshot: null,
        authExpired: false,
        serverRevision: cachedMeta.lastPulledServerRevision,
      };
    }

    const now = Date.now();
    const online =
      opts?.isOnlineOverride !== undefined
        ? opts.isOnlineOverride
        : typeof navigator === 'undefined' || navigator.onLine !== false;

    if (!online) {
      return {
        executed: false,
        skippedReason: 'OFFLINE',
        acceptedMutationIds: [],
        conflictedMutationIds: [],
        rejectedMutationIds: [],
        retryRequiredMutationIds: [],
        pulledSnapshot: null,
        authExpired: cachedMeta.authExpired,
        serverRevision: cachedMeta.lastPulledServerRevision,
      };
    }

    const token = getInMemoryAuthToken();
    if (!token) {
      return {
        executed: false,
        skippedReason: 'UNAUTHENTICATED',
        acceptedMutationIds: [],
        conflictedMutationIds: [],
        rejectedMutationIds: [],
        retryRequiredMutationIds: [],
        pulledSnapshot: null,
        authExpired: cachedMeta.authExpired,
        serverRevision: cachedMeta.lastPulledServerRevision,
      };
    }

    saveMetaToStorage({
      ...cachedMeta,
      lastSyncAttemptAt: now,
      syncingNow: true,
      lastTransportError: null,
    });
    notifyListeners();

    const acceptedMutationIds: string[] = [];
    const conflictedMutationIds: string[] = [];
    const rejectedMutationIds: string[] = [];
    const retryRequiredMutationIds: string[] = [];
    let authExpired = false;
    let latestServerRevision = opts?.baseServerRevision ?? cachedMeta.lastPulledServerRevision;
    let pulledSnapshot: OfflineSyncPullResult | null = null;

    const persistCycleUpdate = async (nextEntries: SyncQueueEntry[], meta?: SyncMetaSnapshot) => {
      if (resolveIndexedDbFactory()) {
        await persistQueueDurableInternal(nextEntries, meta);
      } else {
        const res = pruneAndPersistQueue(nextEntries);
        if (res.ok) {
          hydratedQueueCache = res.bounded;
        }
      }
      notifyListeners();
    };

    try {
      let entries = readSyncQueueV2();
      const byId = new Map(entries.map((e) => [e.clientMutationId, e]));

      const isEligible = (e: SyncQueueEntry): boolean => {
        if (e.status === 'QUEUED') return true;
        if (e.status === 'RETRY_REQUIRED') {
          if (opts?.forceRetry) return true;
          return !e.nextRetryAt || e.nextRetryAt <= Date.now();
        }
        return false;
      };

      // Phase A: Ordered Entity Mutations (non-attachment)
      const entityCandidates = entries
        .filter((e) => e.entityType !== 'ATTACHMENT' && isEligible(e))
        .sort((a, b) => a.createdAt - b.createdAt);

      const readyEntities: SyncQueueEntry[] = [];
      for (const candidate of entityCandidates) {
        const dep = isDependencyBlocked(candidate, byId);
        if (!dep.blocked) {
          readyEntities.push(candidate);
        }
      }

      if (readyEntities.length > 0) {
        // Transition to SYNCING durably before network dispatch
        const readyIds = new Set(readyEntities.map((e) => e.clientMutationId));
        entries = entries.map((e) =>
          readyIds.has(e.clientMutationId)
            ? { ...e, status: 'SYNCING' as SyncItemStatus, lastAttemptAt: Date.now() }
            : e
        );
        await persistCycleUpdate(entries);

        const resolvedMutations: OfflineSyncMutation[] = [];
        const localDecryptFailures = new Map<string, string>();
        for (const entry of readyEntities) {
          const dec = await resolveMutationPayload(entry);
          if (!dec.ok) {
            localDecryptFailures.set(entry.clientMutationId, (dec as { ok: false; error: string }).error);
            continue;
          }
          resolvedMutations.push({
            clientMutationId: entry.clientMutationId,
            entityType: entry.entityType,
            operation: entry.operation,
            entityId: entry.entityId,
            payload: dec.payload,
            clientTimestamp: entry.createdAt,
            baseVersion: entry.baseVersion,
            baseUpdatedAt: entry.baseUpdatedAt,
            payloadVersion: entry.payloadVersion,
            dependsOnMutationId: entry.dependsOnMutationId,
            idempotencyKey: entry.idempotencyKey,
          });
        }

        if (localDecryptFailures.size > 0) {
          entries = entries.map((e) => {
            const err = localDecryptFailures.get(e.clientMutationId);
            if (!err) return e;
            rejectedMutationIds.push(e.clientMutationId);
            return {
              ...e,
              status: 'REJECTED' as SyncItemStatus,
              errorCode: 'VAULT_DECRYPT_FAILED',
              errorMessage: err,
            };
          });
          await persistCycleUpdate(entries);
        }

        if (resolvedMutations.length > 0) {
          const batchKey = `batch-${resolvedMutations.map((m) => m.idempotencyKey || m.clientMutationId).join('|').slice(0, 96)}`;
          const res = await pushSyncMutationsWithStatus(
            resolvedMutations,
            latestServerRevision,
            batchKey,
            opts?.timeoutMs ?? 8000,
            opts?.deviceId ?? 'bqqu-client'
          );

          if (!res.reachable || res.failureKind === 'TIMEOUT' || res.failureKind === 'NETWORK') {
            const failMsg = res.errorMessage || 'Network unreachable during sync push.';
            entries = entries.map((e) => {
              if (!readyIds.has(e.clientMutationId) || localDecryptFailures.has(e.clientMutationId)) return e;
              const nextRetry = e.retryCount + 1;
              retryRequiredMutationIds.push(e.clientMutationId);
              return {
                ...e,
                status: 'RETRY_REQUIRED' as SyncItemStatus,
                retryCount: nextRetry,
                nextRetryAt: Date.now() + computeBackoffDelayMs(nextRetry),
                errorCode: res.failureKind || 'NETWORK',
                errorMessage: failMsg,
              };
            });
            saveMetaToStorage({ ...cachedMeta, lastTransportError: failMsg });
          } else if (res.httpStatus === 401) {
            authExpired = true;
            setInMemoryAuthToken(null, 0);
            const msg =
              res.body && !res.body.ok
                ? res.body.error.message
                : 'Authentication session expired. Sign in again to resume sync.';
            entries = entries.map((e) => {
              if (!readyIds.has(e.clientMutationId) || localDecryptFailures.has(e.clientMutationId)) return e;
              retryRequiredMutationIds.push(e.clientMutationId);
              return {
                ...e,
                status: 'RETRY_REQUIRED' as SyncItemStatus,
                conflictKind: 'AUTH_EXPIRED',
                errorCode: 'UNAUTHORIZED',
                errorMessage: msg,
                nextRetryAt: undefined,
              };
            });
            saveMetaToStorage({ ...cachedMeta, authExpired: true, lastTransportError: msg });
          } else if (res.httpStatus === 403 || res.httpStatus >= 500 || (res.body && !res.body.ok)) {
            const errCode: ApiErrorCode | string =
              res.body && !res.body.ok ? res.body.error.code : `HTTP_${res.httpStatus}`;
            const errMsg =
              res.body && !res.body.ok
                ? res.body.error.message
                : `Server returned HTTP ${res.httpStatus} during sync push.`;
            const isPermanentAuth = res.httpStatus === 403;
            entries = entries.map((e) => {
              if (!readyIds.has(e.clientMutationId) || localDecryptFailures.has(e.clientMutationId)) return e;
              if (isPermanentAuth) {
                rejectedMutationIds.push(e.clientMutationId);
                return {
                  ...e,
                  status: 'REJECTED' as SyncItemStatus,
                  conflictKind: errCode === 'SCOPE_VIOLATION' ? 'SCOPE_VIOLATION' : 'PERMISSION_REVOKED',
                  errorCode: errCode,
                  errorMessage: errMsg,
                };
              }
              const nextRetry = e.retryCount + 1;
              retryRequiredMutationIds.push(e.clientMutationId);
              return {
                ...e,
                status: 'RETRY_REQUIRED' as SyncItemStatus,
                retryCount: nextRetry,
                nextRetryAt: Date.now() + computeBackoffDelayMs(nextRetry),
                errorCode: errCode,
                errorMessage: errMsg,
              };
            });
            saveMetaToStorage({ ...cachedMeta, lastTransportError: errMsg });
          } else if (res.body && res.body.ok) {
            const pushData = res.body.data;
            latestServerRevision = Math.max(latestServerRevision, pushData.serverRevision);
            const appliedSet = new Set(pushData.appliedIds);
            const receiptById = new Map(
              (pushData.receipts || []).map((r) => [r.clientMutationId, r])
            );
            const conflictById = new Map(
              pushData.conflicts.map((c) => [c.clientMutationId, c])
            );

            entries = entries.map((e) => {
              if (!readyIds.has(e.clientMutationId) || localDecryptFailures.has(e.clientMutationId)) return e;
              if (appliedSet.has(e.clientMutationId)) {
                const rcpt = receiptById.get(e.clientMutationId);
                acceptedMutationIds.push(e.clientMutationId);
                pendingConfidentialMemoryPayloads.delete(e.clientMutationId);
                return {
                  ...e,
                  status: 'ACCEPTED' as SyncItemStatus,
                  acceptedAt: rcpt?.acceptedAt || Date.now(),
                  serverRevision: rcpt?.serverRevision || pushData.serverRevision,
                  serverVersion: rcpt?.serverVersion,
                  serverUpdatedAt: rcpt?.serverUpdatedAt,
                  conflictKind: undefined,
                  serverSnapshot: undefined,
                  errorCode: undefined,
                  errorMessage: undefined,
                };
              }
              const conflict = conflictById.get(e.clientMutationId);
              if (conflict) {
                const classified = classifyConflictStatus(conflict);
                if (classified.status === 'CONFLICT') conflictedMutationIds.push(e.clientMutationId);
                else if (classified.status === 'REJECTED') rejectedMutationIds.push(e.clientMutationId);
                else retryRequiredMutationIds.push(e.clientMutationId);
                return {
                  ...e,
                  status: classified.status,
                  conflictKind: classified.kind,
                  serverVersion: conflict.serverVersion,
                  serverUpdatedAt: conflict.serverUpdatedAt,
                  serverSnapshot: conflict.serverSnapshot,
                  errorCode: conflict.code,
                  errorMessage: conflict.reason,
                };
              }
              return {
                ...e,
                status: 'RETRY_REQUIRED' as SyncItemStatus,
                retryCount: e.retryCount + 1,
                nextRetryAt: Date.now() + computeBackoffDelayMs(e.retryCount + 1),
                errorCode: 'MISSING_RECEIPT',
                errorMessage: 'Server response omitted confirmation for mutation; scheduled safe retry.',
              };
            });

            saveMetaToStorage({
              ...cachedMeta,
              lastSuccessfulSyncAt: Date.now(),
              lastPulledServerRevision: latestServerRevision,
              authExpired: false,
              lastTransportError: null,
            });
          }
          await persistCycleUpdate(entries, cachedMeta);
        }
      }

      // Phase B: Offline Evidence / Attachment Upload Queue
      if (!authExpired && getInMemoryAuthToken()) {
        entries = readSyncQueueV2();
        const refreshedMap = new Map(entries.map((e) => [e.clientMutationId, e]));
        const attCandidates = entries
          .filter((e) => e.entityType === 'ATTACHMENT' && isEligible(e))
          .sort((a, b) => a.createdAt - b.createdAt);

        for (const attEntry of attCandidates) {
          const dep = isDependencyBlocked(attEntry, refreshedMap);
          if (dep.blocked) continue;
          const meta = attEntry.attachmentMeta;
          if (!meta) {
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: 'REJECTED' as SyncItemStatus,
                    errorCode: 'VALIDATION_ERROR',
                    errorMessage: 'Attachment metadata missing from queue entry.',
                  }
                : e
            );
            rejectedMutationIds.push(attEntry.clientMutationId);
            await persistCycleUpdate(entries);
            continue;
          }

          entries = entries.map((e) =>
            e.clientMutationId === attEntry.clientMutationId
              ? { ...e, status: 'SYNCING' as SyncItemStatus, lastAttemptAt: Date.now() }
              : e
          );
          await persistCycleUpdate(entries);

          let dataUrl: string | null = null;
          try {
            dataUrl = await loadAttachmentBlob(meta.id, meta.checksum);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Local attachment SHA-256 verification failed.';
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: 'REJECTED' as SyncItemStatus,
                    conflictKind: 'VALIDATION_ERROR',
                    errorCode: 'CHECKSUM_INTEGRITY_ERROR',
                    errorMessage: msg,
                  }
                : e
            );
            rejectedMutationIds.push(attEntry.clientMutationId);
            await persistCycleUpdate(entries);
            continue;
          }

          if (!dataUrl) {
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: 'REJECTED' as SyncItemStatus,
                    conflictKind: 'VALIDATION_ERROR',
                    errorCode: 'ATTACHMENT_BLOB_MISSING',
                    errorMessage: `Local binary for "${meta.fileName}" is no longer available in offline storage.`,
                  }
                : e
            );
            rejectedMutationIds.push(attEntry.clientMutationId);
            await persistCycleUpdate(entries);
            continue;
          }

          const uploadRes = await uploadEvidenceViaBackendWithStatus(
            {
              id: meta.id,
              entityType: meta.entityType,
              entityId: meta.entityId,
              module: meta.module,
              locationId: meta.locationId,
              fileName: meta.fileName,
              mimeType: meta.mimeType,
              contentDataUrl: dataUrl,
              expectedChecksum: meta.checksum,
              confidentiality: meta.confidentiality,
              source: meta.source,
            },
            attEntry.idempotencyKey,
            opts?.timeoutMs ?? 8000
          );

          if (!uploadRes.reachable || uploadRes.failureKind === 'TIMEOUT' || uploadRes.failureKind === 'NETWORK') {
            const nextRetry = attEntry.retryCount + 1;
            const msg = uploadRes.errorMessage || 'Attachment upload timed out or offline.';
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: 'RETRY_REQUIRED' as SyncItemStatus,
                    retryCount: nextRetry,
                    nextRetryAt: Date.now() + computeBackoffDelayMs(nextRetry),
                    errorCode: uploadRes.failureKind || 'NETWORK',
                    errorMessage: msg,
                  }
                : e
            );
            retryRequiredMutationIds.push(attEntry.clientMutationId);
          } else if (uploadRes.httpStatus === 401) {
            authExpired = true;
            setInMemoryAuthToken(null, 0);
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: 'RETRY_REQUIRED' as SyncItemStatus,
                    conflictKind: 'AUTH_EXPIRED',
                    errorCode: 'UNAUTHORIZED',
                    errorMessage: 'Session expired before attachment upload completed.',
                  }
                : e
            );
            retryRequiredMutationIds.push(attEntry.clientMutationId);
            saveMetaToStorage({ ...cachedMeta, authExpired: true });
            await persistCycleUpdate(entries, cachedMeta);
            break;
          } else if (uploadRes.body && uploadRes.body.ok) {
            acceptedMutationIds.push(attEntry.clientMutationId);
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: 'ACCEPTED' as SyncItemStatus,
                    acceptedAt: Date.now(),
                    serverVersion: uploadRes.body && uploadRes.body.ok ? uploadRes.body.data.versionNumber : 1,
                    serverUpdatedAt: uploadRes.body && uploadRes.body.ok ? uploadRes.body.data.uploadedAt : Date.now(),
                    errorCode: undefined,
                    errorMessage: undefined,
                  }
                : e
            );
            saveMetaToStorage({ ...cachedMeta, lastSuccessfulSyncAt: Date.now(), authExpired: false });
          } else {
            const errCode =
              uploadRes.body && !uploadRes.body.ok ? uploadRes.body.error.code : `HTTP_${uploadRes.httpStatus}`;
            const errMsg =
              uploadRes.body && !uploadRes.body.ok
                ? uploadRes.body.error.message
                : `Attachment upload rejected (HTTP ${uploadRes.httpStatus}).`;
            const isPermanent = uploadRes.httpStatus === 400 || uploadRes.httpStatus === 403 || uploadRes.httpStatus === 409;
            if (isPermanent) {
              rejectedMutationIds.push(attEntry.clientMutationId);
            } else {
              retryRequiredMutationIds.push(attEntry.clientMutationId);
            }
            entries = entries.map((e) =>
              e.clientMutationId === attEntry.clientMutationId
                ? {
                    ...e,
                    status: (isPermanent ? 'REJECTED' : 'RETRY_REQUIRED') as SyncItemStatus,
                    conflictKind:
                      uploadRes.httpStatus === 409
                        ? 'VERSION_CONFLICT'
                        : uploadRes.httpStatus === 403
                          ? 'PERMISSION_REVOKED'
                          : 'VALIDATION_ERROR',
                    retryCount: isPermanent ? e.retryCount : e.retryCount + 1,
                    nextRetryAt: isPermanent ? undefined : Date.now() + computeBackoffDelayMs(e.retryCount + 1),
                    errorCode: errCode,
                    errorMessage: errMsg,
                  }
                : e
            );
          }
          await persistCycleUpdate(entries, cachedMeta);
        }
      }

      // Phase C: Pull Server State Snapshot if requested and authenticated
      if (!authExpired && opts?.includePull !== false && getInMemoryAuthToken()) {
        const pullRes = await pullSyncStateWithStatus(opts?.timeoutMs ?? 8000);
        if (pullRes.httpStatus === 401) {
          authExpired = true;
          setInMemoryAuthToken(null, 0);
          saveMetaToStorage({
            ...cachedMeta,
            authExpired: true,
            lastTransportError: 'Session expired while pulling updates.',
          });
        } else if (pullRes.body && pullRes.body.ok) {
          pulledSnapshot = pullRes.body.data;
          latestServerRevision = Math.max(latestServerRevision, pulledSnapshot.serverRevision);
          saveMetaToStorage({
            ...cachedMeta,
            lastPulledServerRevision: latestServerRevision,
            lastPullAt: Date.now(),
            lastSuccessfulSyncAt: Date.now(),
            authExpired: false,
            lastTransportError: null,
          });
        }
      }

      saveMetaToStorage({ ...cachedMeta, syncingNow: false });
      notifyListeners();

      return {
        executed: true,
        acceptedMutationIds,
        conflictedMutationIds,
        rejectedMutationIds,
        retryRequiredMutationIds,
        pulledSnapshot,
        authExpired,
        serverRevision: latestServerRevision,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected synchronization failure.';
      saveMetaToStorage({ ...cachedMeta, syncingNow: false, lastTransportError: msg });
      notifyListeners();
      return {
        executed: true,
        acceptedMutationIds,
        conflictedMutationIds,
        rejectedMutationIds,
        retryRequiredMutationIds,
        pulledSnapshot: null,
        authExpired,
        serverRevision: latestServerRevision,
      };
    }
  };

  inFlightSyncPromise = execute().finally(() => {
    inFlightSyncPromise = null;
  });
  return inFlightSyncPromise;
}

export function resolveConflictAcceptServer(clientMutationId: string): SyncQueueEntry | null {
  const list = readSyncQueueV2();
  const target = list.find((e) => e.clientMutationId === clientMutationId) || null;
  if (!target) return null;
  pendingConfidentialMemoryPayloads.delete(clientMutationId);
  const next = list.filter((e) => e.clientMutationId !== clientMutationId);
  const res = pruneAndPersistQueue(next);
  if (res.ok) hydratedQueueCache = res.bounded;
  if (resolveIndexedDbFactory()) {
    void persistQueueDurableInternal(next);
  }
  notifyListeners();
  return target;
}

export async function resolveConflictAcceptServerDurable(
  clientMutationId: string
): Promise<DurableWriteResult<SyncQueueEntry | null>> {
  const list = readSyncQueueV2();
  const target = list.find((e) => e.clientMutationId === clientMutationId) || null;
  if (!target) {
    return {
      ok: true,
      phase: 'LOCAL_INDEXEDDB_DURABLE',
      durableConfirmed: true,
      storageLayer: isIndexedDbActive() ? 'INDEXED_DB' : 'MEMORY_COMPAT',
      data: null,
    };
  }
  const next = list.filter((e) => e.clientMutationId !== clientMutationId);
  const persisted = await persistQueueDurableInternal(next);
  if (!persisted.ok || !persisted.durableConfirmed) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      durableConfirmed: false,
      storageLayer: persisted.storageLayer,
      errorCode: persisted.errorCode || 'IDB_TX_ERROR',
      errorMessage: persisted.errorMessage || 'Failed to durably persist conflict acceptance.',
    };
  }
  pendingConfidentialMemoryPayloads.delete(clientMutationId);
  notifyListeners();
  return {
    ok: true,
    phase: persisted.phase,
    durableConfirmed: true,
    storageLayer: persisted.storageLayer,
    txCommittedAt: persisted.txCommittedAt,
    data: target,
  };
}

export function rebaseAndRetryMutation(
  clientMutationId: string,
  overridePayload?: Record<string, unknown>
): SyncQueueEntry | null {
  const list = readSyncQueueV2();
  const target = list.find((e) => e.clientMutationId === clientMutationId);
  if (!target) return null;
  const newMutId = generateSyncId('mut');
  const nextPayload = overridePayload || target.payload;
  if (target.confidential && overridePayload) {
    pendingConfidentialMemoryPayloads.set(newMutId, overridePayload);
  } else if (target.confidential && pendingConfidentialMemoryPayloads.has(clientMutationId)) {
    const existingMem = pendingConfidentialMemoryPayloads.get(clientMutationId);
    if (existingMem) {
      pendingConfidentialMemoryPayloads.set(newMutId, existingMem);
    }
  }
  pendingConfidentialMemoryPayloads.delete(clientMutationId);

  const rebased: SyncQueueEntry = {
    ...target,
    clientMutationId: newMutId,
    idempotencyKey: `idem-${newMutId}`,
    payload: target.confidential && nextPayload ? redactQueueStubPayload(nextPayload) : nextPayload,
    status: 'QUEUED',
    baseVersion: target.serverVersion ?? target.baseVersion,
    baseUpdatedAt: target.serverUpdatedAt ?? target.baseUpdatedAt,
    conflictKind: undefined,
    serverSnapshot: undefined,
    errorCode: undefined,
    errorMessage: undefined,
    nextRetryAt: undefined,
    retryCount: 0,
    queuedAt: Date.now(),
  };

  const next = list.map((e) => (e.clientMutationId === clientMutationId ? rebased : e));
  const res = pruneAndPersistQueue(next);
  if (res.ok) hydratedQueueCache = res.bounded;
  if (resolveIndexedDbFactory()) {
    void persistQueueDurableInternal(next);
  }
  notifyListeners();
  return rebased;
}

export async function rebaseAndRetryMutationDurable(
  clientMutationId: string,
  overridePayload?: Record<string, unknown>
): Promise<DurableWriteResult<SyncQueueEntry | null>> {
  const list = readSyncQueueV2();
  const target = list.find((e) => e.clientMutationId === clientMutationId);
  if (!target) {
    return {
      ok: true,
      phase: 'LOCAL_INDEXEDDB_DURABLE',
      durableConfirmed: true,
      storageLayer: isIndexedDbActive() ? 'INDEXED_DB' : 'MEMORY_COMPAT',
      data: null,
    };
  }
  const newMutId = generateSyncId('mut');
  const nextPayload = overridePayload || target.payload;
  let encryptedPayload = target.encryptedPayload;
  if (target.confidential) {
    const confidentialSource =
      overridePayload || pendingConfidentialMemoryPayloads.get(clientMutationId) || null;
    if (confidentialSource) {
      try {
        encryptedPayload = await encryptConfidentialText(JSON.stringify(confidentialSource));
      } catch (err) {
        return {
          ok: false,
          phase: 'PERSISTENCE_FAILED',
          durableConfirmed: false,
          storageLayer: 'NONE',
          errorCode: 'VAULT_ENCRYPTION_FAILED',
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Refusing to rebase confidential sync mutation without AES-GCM encryption.',
        };
      }
    }
  }

  const rebased: SyncQueueEntry = {
    ...target,
    clientMutationId: newMutId,
    idempotencyKey: `idem-${newMutId}`,
    payload: target.confidential && nextPayload ? redactQueueStubPayload(nextPayload) : nextPayload,
    encryptedPayload,
    status: 'QUEUED',
    baseVersion: target.serverVersion ?? target.baseVersion,
    baseUpdatedAt: target.serverUpdatedAt ?? target.baseUpdatedAt,
    conflictKind: undefined,
    serverSnapshot: undefined,
    errorCode: undefined,
    errorMessage: undefined,
    nextRetryAt: undefined,
    retryCount: 0,
    queuedAt: Date.now(),
  };

  const next = list.map((e) => (e.clientMutationId === clientMutationId ? rebased : e));
  const persisted = await persistQueueDurableInternal(next);
  if (!persisted.ok || !persisted.durableConfirmed) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      durableConfirmed: false,
      storageLayer: persisted.storageLayer,
      errorCode: persisted.errorCode || 'IDB_TX_ERROR',
      errorMessage: persisted.errorMessage || 'Failed to durably persist rebased sync mutation.',
    };
  }

  if (target.confidential) {
    const memPayload = overridePayload || pendingConfidentialMemoryPayloads.get(clientMutationId);
    if (memPayload) pendingConfidentialMemoryPayloads.set(newMutId, memPayload);
  }
  pendingConfidentialMemoryPayloads.delete(clientMutationId);
  notifyListeners();
  return {
    ok: true,
    phase: persisted.phase,
    durableConfirmed: true,
    storageLayer: persisted.storageLayer,
    txCommittedAt: persisted.txCommittedAt,
    data: rebased,
  };
}

export async function restoreSyncQueueFromNativeSnapshot(
  nativeEntries: unknown[]
): Promise<SyncQueueEntry[]> {
  if (!Array.isArray(nativeEntries) || nativeEntries.length === 0) {
    return readSyncQueueV2();
  }
  const current = await hydrateSyncEngineFromIndexedDb();
  const byId = new Map<string, SyncQueueEntry>(current.map((e) => [e.clientMutationId, e]));
  let changed = false;

  for (const raw of nativeEntries) {
    if (!raw || typeof raw !== 'object') continue;
    const candidate = raw as Partial<SyncQueueEntry>;
    if (
      typeof candidate.clientMutationId !== 'string' ||
      !candidate.clientMutationId ||
      typeof candidate.entityType !== 'string' ||
      typeof candidate.operation !== 'string' ||
      typeof candidate.entityId !== 'string'
    ) {
      continue;
    }
    if (!byId.has(candidate.clientMutationId)) {
      const normalizedStatus: SyncItemStatus =
        candidate.status === 'SYNCING' || !candidate.status ? 'QUEUED' : candidate.status;
      byId.set(candidate.clientMutationId, {
        ...(candidate as SyncQueueEntry),
        status: normalizedStatus,
        payload:
          candidate.confidential && candidate.payload
            ? redactQueueStubPayload(candidate.payload)
            : candidate.payload ?? null,
        retryCount: typeof candidate.retryCount === 'number' ? candidate.retryCount : 0,
        payloadVersion: typeof candidate.payloadVersion === 'number' ? candidate.payloadVersion : 2,
        createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now(),
      });
      changed = true;
    }
  }

  if (!changed) return current;
  const merged = Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt);
  await persistQueueDurableInternal(merged);
  notifyListeners();
  return readSyncQueueV2();
}

export function dismissSyncEntry(clientMutationId: string): boolean {
  const list = readSyncQueueV2();
  const next = list.filter((e) => e.clientMutationId !== clientMutationId);
  if (next.length === list.length) return false;
  pendingConfidentialMemoryPayloads.delete(clientMutationId);
  const res = pruneAndPersistQueue(next);
  if (res.ok) hydratedQueueCache = res.bounded;
  if (resolveIndexedDbFactory()) {
    void persistQueueDurableInternal(next);
  }
  notifyListeners();
  return true;
}

export function clearAcceptedSyncHistory(): number {
  const list = readSyncQueueV2();
  const remaining = list.filter((e) => e.status !== 'ACCEPTED');
  const cleared = list.length - remaining.length;
  if (cleared > 0) {
    const res = pruneAndPersistQueue(remaining);
    if (res.ok) hydratedQueueCache = res.bounded;
    if (resolveIndexedDbFactory()) {
      void persistQueueDurableInternal(remaining);
    }
    notifyListeners();
  }
  return cleared;
}

export function clearSyncMemoryOnLogout(): void {
  pendingConfidentialMemoryPayloads.clear();
  cachedMeta = { ...cachedMeta, syncingNow: false };
  saveMetaToStorage(cachedMeta);
  notifyListeners();
}

export function resetSyncEngineForTests(): void {
  pendingConfidentialMemoryPayloads.clear();
  inFlightSyncPromise = null;
  hydratedQueueCache = null;
  try {
    localStorage.removeItem(SYNC_QUEUE_V2_KEY);
    localStorage.removeItem(SYNC_META_V2_KEY);
  } catch {
    // Ignore
  }
  cachedMeta = loadMetaFromStorage();
  notifyListeners();
}

export function getSyncDiagnostics(): SyncDiagnosticsSummary {
  const entries = readSyncQueueV2();
  let localSavedCount = 0;
  let queuedCount = 0;
  let syncingCount = 0;
  let acceptedCount = 0;
  let rejectedCount = 0;
  let conflictCount = 0;
  let retryRequiredCount = 0;
  let attachmentPendingCount = 0;
  let lastAcceptedAt: number | null = cachedMeta.lastSuccessfulSyncAt;
  let latestActionableError: string | null = cachedMeta.lastTransportError;

  for (const e of entries) {
    switch (e.status) {
      case 'LOCAL_SAVED':
        localSavedCount += 1;
        break;
      case 'QUEUED':
        queuedCount += 1;
        if (e.entityType === 'ATTACHMENT') attachmentPendingCount += 1;
        break;
      case 'SYNCING':
        syncingCount += 1;
        if (e.entityType === 'ATTACHMENT') attachmentPendingCount += 1;
        break;
      case 'ACCEPTED':
        acceptedCount += 1;
        if (e.acceptedAt && (!lastAcceptedAt || e.acceptedAt > lastAcceptedAt)) {
          lastAcceptedAt = e.acceptedAt;
        }
        break;
      case 'REJECTED':
        rejectedCount += 1;
        if (e.errorMessage) latestActionableError = e.errorMessage;
        break;
      case 'CONFLICT':
        conflictCount += 1;
        if (e.errorMessage) latestActionableError = e.errorMessage;
        break;
      case 'RETRY_REQUIRED':
        retryRequiredCount += 1;
        if (e.entityType === 'ATTACHMENT') attachmentPendingCount += 1;
        if (e.errorMessage) latestActionableError = e.errorMessage;
        break;
    }
  }

  return {
    totalEntries: entries.length,
    localSavedCount,
    queuedCount,
    syncingCount,
    acceptedCount,
    rejectedCount,
    conflictCount,
    retryRequiredCount,
    pendingCount: localSavedCount + queuedCount + syncingCount + retryRequiredCount,
    attachmentPendingCount,
    lastSyncAttemptAt: cachedMeta.lastSyncAttemptAt,
    lastSuccessfulSyncAt: cachedMeta.lastSuccessfulSyncAt,
    lastAcceptedAt,
    lastPulledServerRevision: cachedMeta.lastPulledServerRevision,
    lastTransportError: cachedMeta.lastTransportError,
    authExpired: cachedMeta.authExpired,
    syncingNow: cachedMeta.syncingNow || Boolean(inFlightSyncPromise),
    latestActionableError,
  };
}

/**
 * Helper to fetch single authoritative entity snapshot from server when manual server inspection is needed.
 */
export async function fetchServerHealthCheck(): Promise<boolean> {
  const res = await apiRequestWithStatus<{ status: string }>('/api/v1/auth/status', {}, 3000);
  return Boolean(res.reachable && res.httpStatus > 0 && res.httpStatus < 500);
}

export { mergeServerPullIntoCentralState };
