/**
 * Authoritative IndexedDB Durable Persistence Repository for BQQU SMART (P0-002).
 *
 * Enforces an explicit persistence contract separating:
 *   IN_MEMORY_DRAFT -> SUBMITTED_PENDING_DURABLE_WRITE -> LOCAL_INDEXEDDB_DURABLE
 *   -> QUEUED_FOR_SYNC -> NATIVE_BRIDGE_POSTED -> NATIVE_STORAGE_ACKED -> SYNCING -> SERVER_ACCEPTED
 *
 * Never treats localStorage mirror writes, memory state, or unawaited Promises as proof
 * of durable IndexedDB commit. Only resolves `durableConfirmed: true` inside `tx.oncomplete`.
 */

import type { SyncItemStatus } from './apiContracts';

export const OFFLINE_DB_NAME = 'bqqu_smart_offline_v2';
export const OFFLINE_DB_VERSION = 1;

export const STORE_APP_STATE = 'app_state';
export const STORE_SYNC_QUEUE = 'sync_queue_v2';
export const STORE_SYNC_META = 'sync_meta';
export const STORE_ATTACHMENTS = 'attachments';
export const STORE_DIAGNOSTICS = 'diagnostics_log';

export type PersistencePhase =
  | 'IN_MEMORY_DRAFT'
  | 'SUBMITTED_PENDING_DURABLE_WRITE'
  | 'LOCAL_INDEXEDDB_DURABLE'
  | 'QUEUED_FOR_SYNC'
  | 'NATIVE_BRIDGE_POSTED'
  | 'NATIVE_STORAGE_ACKED'
  | 'SYNCING'
  | 'SERVER_ACCEPTED'
  | 'SERVER_REJECTED'
  | 'RETRY_REQUIRED'
  | 'CONFLICT'
  | 'PERSISTENCE_FAILED';

export type DurableWriteErrorCode =
  | 'IDB_UNAVAILABLE'
  | 'IDB_OPEN_FAILED'
  | 'IDB_TX_ERROR'
  | 'IDB_TX_ABORTED'
  | 'QUOTA_EXCEEDED'
  | 'SERIALIZATION_FAILED'
  | 'DUPLICATE_MUTATION'
  | 'VAULT_ENCRYPTION_FAILED'
  | 'WEBVIEW_BRIDGE_UNAVAILABLE'
  | 'NATIVE_BRIDGE_ACK_TIMEOUT'
  | 'NATIVE_PERSISTENCE_FAILED'
  | 'MISSING_ENTITY_OR_QUEUE';

export interface DurableWriteResult<T = void> {
  ok: boolean;
  phase: PersistencePhase;
  storageLayer: 'INDEXED_DB' | 'INDEXED_DB_AND_NATIVE' | 'MEMORY_COMPAT' | 'NONE';
  durableConfirmed: boolean;
  txCommittedAt?: number;
  data?: T;
  errorCode?: DurableWriteErrorCode;
  errorMessage?: string;
}

export interface PersistedStateRecord {
  id: 'primary' | 'lkg';
  schemaVersion: number;
  revision: number;
  stateJson: string;
  savedAt: number;
  updatedAt: number;
}

export interface PersistedAttachmentRecord {
  id: string;
  docId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  confidential: boolean;
  payload: string;
  savedAt: number;
}

export interface RedactedPersistenceDiagnostic {
  id: string;
  timestamp: number;
  operation: string;
  phase: PersistencePhase;
  errorCode?: DurableWriteErrorCode;
  entityType?: string;
  entityId?: string;
  clientMutationId?: string;
  summary: string;
}

let testIndexedDbFactoryOverride: IDBFactory | null = null;
let strictIndexedDbMode = false;
let cachedDbPromise: Promise<IDBDatabase> | null = null;
let cachedDbFactoryRef: IDBFactory | null = null;
let writeSerializationChain: Promise<unknown> = Promise.resolve();
const diagnosticRing: RedactedPersistenceDiagnostic[] = [];
const MAX_DIAGNOSTIC_ENTRIES = 60;

export function setIndexedDbFactoryForTests(
  factory: IDBFactory | null,
  options?: { strict?: boolean }
): void {
  testIndexedDbFactoryOverride = factory;
  strictIndexedDbMode = Boolean(options?.strict);
  cachedDbPromise = null;
  cachedDbFactoryRef = null;
}

export function resetIndexedDbConnectionCache(): void {
  if (cachedDbPromise) {
    void cachedDbPromise
      .then((db) => {
        try {
          db.close();
        } catch {
          // Ignore close error on closed DB
        }
      })
      .catch(() => {});
  }
  cachedDbPromise = null;
  cachedDbFactoryRef = null;
}

export function clearPersistenceDiagnosticsForTests(): void {
  diagnosticRing.length = 0;
}

export function recordRedactedPersistenceDiagnostic(entry: {
  operation: string;
  phase: PersistencePhase;
  errorCode?: DurableWriteErrorCode;
  entityType?: string;
  entityId?: string;
  clientMutationId?: string;
  summary: string;
}): RedactedPersistenceDiagnostic {
  // Explicitly scrub any accidental secret/token strings from summary
  const safeSummary = entry.summary
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, '[DATA_URL_REDACTED]')
    .slice(0, 320);

  const rec: RedactedPersistenceDiagnostic = {
    id: `pdiag-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    operation: entry.operation,
    phase: entry.phase,
    errorCode: entry.errorCode,
    entityType: entry.entityType,
    entityId: entry.entityId,
    clientMutationId: entry.clientMutationId,
    summary: safeSummary,
  };
  diagnosticRing.unshift(rec);
  if (diagnosticRing.length > MAX_DIAGNOSTIC_ENTRIES) {
    diagnosticRing.length = MAX_DIAGNOSTIC_ENTRIES;
  }
  return rec;
}

export function getRedactedPersistenceDiagnostics(): RedactedPersistenceDiagnostic[] {
  return [...diagnosticRing];
}

export function resolveIndexedDbFactory(): IDBFactory | null {
  if (testIndexedDbFactoryOverride) {
    return testIndexedDbFactoryOverride;
  }
  if (typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

export function isIndexedDbActive(): boolean {
  return Boolean(resolveIndexedDbFactory()) || strictIndexedDbMode;
}

function classifyIdbError(err: unknown, fallbackCode: DurableWriteErrorCode = 'IDB_TX_ERROR'): {
  code: DurableWriteErrorCode;
  message: string;
} {
  const errObj = err as { name?: string; message?: string } | null | undefined;
  const name = errObj?.name || '';
  const msg = errObj?.message || (typeof err === 'string' ? err : 'IndexedDB transaction failed.');

  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    msg.toLowerCase().includes('quota')
  ) {
    return {
      code: 'QUOTA_EXCEEDED',
      message: `Device storage quota exceeded while saving offline data (${msg}). Free storage space or archive old records and retry.`,
    };
  }
  if (name === 'AbortError' || fallbackCode === 'IDB_TX_ABORTED') {
    return {
      code: 'IDB_TX_ABORTED',
      message: `IndexedDB transaction was aborted before durable commit (${msg}).`,
    };
  }
  return {
    code: fallbackCode,
    message: msg,
  };
}

function ensureSchemaStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(STORE_APP_STATE)) {
    db.createObjectStore(STORE_APP_STATE, { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
    const queueStore = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'clientMutationId' });
    if (typeof queueStore.createIndex === 'function') {
      queueStore.createIndex('status', 'status', { unique: false });
      queueStore.createIndex('createdAt', 'createdAt', { unique: false });
    }
  }
  if (!db.objectStoreNames.contains(STORE_SYNC_META)) {
    db.createObjectStore(STORE_SYNC_META, { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
    db.createObjectStore(STORE_ATTACHMENTS, { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains(STORE_DIAGNOSTICS)) {
    db.createObjectStore(STORE_DIAGNOSTICS, { keyPath: 'id' });
  }
}

export async function openOfflineDurableDb(): Promise<IDBDatabase> {
  const factory = resolveIndexedDbFactory();
  if (!factory) {
    const e = new Error('IndexedDB is unavailable in the current runtime environment.');
    e.name = 'IDBUnavailableError';
    throw e;
  }

  if (cachedDbPromise && cachedDbFactoryRef === factory) {
    return cachedDbPromise;
  }

  cachedDbFactoryRef = factory;
  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    } catch (openErr) {
      cachedDbPromise = null;
      cachedDbFactoryRef = null;
      reject(openErr);
      return;
    }

    req.onupgradeneeded = () => {
      try {
        ensureSchemaStores(req.result);
      } catch (upgErr) {
        cachedDbPromise = null;
        cachedDbFactoryRef = null;
        reject(upgErr);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        if (cachedDbFactoryRef === factory) {
          cachedDbPromise = null;
        }
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      cachedDbFactoryRef = null;
      reject(req.error || new Error('Failed to open IndexedDB offline store.'));
    };
    req.onblocked = () => {
      cachedDbPromise = null;
      cachedDbFactoryRef = null;
      reject(new Error('IndexedDB connection blocked by another active version upgrade.'));
    };
  });

  return cachedDbPromise;
}

/**
 * Serializes all queue & state write transactions through a single promise chain so
 * concurrent mutations cannot clobber each other via overlapping read-modify-writes.
 */
export function runSerializedWriteTask<T>(task: () => Promise<T>): Promise<T> {
  const next = writeSerializationChain.then(task, task);
  writeSerializationChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function readAllSyncQueueEntriesFromIdb<T = Record<string, unknown>>(): Promise<{
  ok: boolean;
  entries: T[];
  errorCode?: DurableWriteErrorCode;
  errorMessage?: string;
}> {
  const factory = resolveIndexedDbFactory();
  if (!factory) {
    return {
      ok: false,
      entries: [],
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: 'IndexedDB unavailable.',
    };
  }
  try {
    const db = await openOfflineDurableDb();
    const entries = await new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_SYNC_QUEUE).getAll();
      req.onsuccess = () => resolve((req.result as T[]) || []);
      req.onerror = () => reject(req.error || new Error('Failed reading sync queue store.'));
      tx.onabort = () => reject(tx.error || new Error('Sync queue read transaction aborted.'));
    });
    return { ok: true, entries };
  } catch (err) {
    const classified = classifyIdbError(err, 'IDB_OPEN_FAILED');
    return {
      ok: false,
      entries: [],
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  }
}

export async function readAppStateFromIdb(
  key: 'primary' | 'lkg' = 'primary'
): Promise<{ ok: boolean; record: PersistedStateRecord | null; errorMessage?: string }> {
  const factory = resolveIndexedDbFactory();
  if (!factory) {
    return { ok: false, record: null, errorMessage: 'IndexedDB unavailable.' };
  }
  try {
    const db = await openOfflineDurableDb();
    const record = await new Promise<PersistedStateRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_APP_STATE, 'readonly');
      const req = tx.objectStore(STORE_APP_STATE).get(key);
      req.onsuccess = () => resolve((req.result as PersistedStateRecord | undefined) || null);
      req.onerror = () => reject(req.error || new Error('Failed reading app state store.'));
      tx.onabort = () => reject(tx.error || new Error('App state read aborted.'));
    });
    return { ok: true, record };
  } catch (err) {
    return {
      ok: false,
      record: null,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function readSyncMetaFromIdb<T = Record<string, unknown>>(): Promise<T | null> {
  const factory = resolveIndexedDbFactory();
  if (!factory) return null;
  try {
    const db = await openOfflineDurableDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_SYNC_META, 'readonly');
      const req = tx.objectStore(STORE_SYNC_META).get('canonical_meta');
      req.onsuccess = () => {
        const res = req.result as { id: string; meta: T } | undefined;
        resolve(res ? res.meta : null);
      };
      req.onerror = () => reject(req.error || new Error('Failed reading sync meta store.'));
      tx.onabort = () => reject(tx.error || new Error('Sync meta read aborted.'));
    });
  } catch {
    return null;
  }
}

export async function writeSyncMetaToIdb<T>(meta: T): Promise<DurableWriteResult<T>> {
  const factory = resolveIndexedDbFactory();
  if (!factory) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: 'IndexedDB unavailable for sync metadata write.',
    };
  }
  try {
    const db = await openOfflineDurableDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SYNC_META, 'readwrite');
      let settled = false;
      const fail = (err: unknown, fallback: DurableWriteErrorCode = 'IDB_TX_ERROR') => {
        if (settled) return;
        settled = true;
        const c = classifyIdbError(err, fallback);
        const e = new Error(c.message);
        (e as Error & { errorCode?: DurableWriteErrorCode }).errorCode = c.code;
        reject(e);
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error, 'IDB_TX_ERROR');
      tx.onabort = () => fail(tx.error || new Error('Transaction aborted'), 'IDB_TX_ABORTED');
      try {
        tx.objectStore(STORE_SYNC_META).put({ id: 'canonical_meta', meta, updatedAt: Date.now() });
      } catch (putErr) {
        fail(putErr, 'IDB_TX_ERROR');
      }
    });
    return {
      ok: true,
      phase: 'LOCAL_INDEXEDDB_DURABLE',
      storageLayer: 'INDEXED_DB',
      durableConfirmed: true,
      txCommittedAt: Date.now(),
      data: meta,
    };
  } catch (err) {
    const classified = classifyIdbError(
      err,
      (err as { errorCode?: DurableWriteErrorCode })?.errorCode || 'IDB_TX_ERROR'
    );
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  }
}

export async function saveAppStateToIdb(params: {
  schemaVersion: number;
  revision: number;
  stateJson: string;
  savedAt: number;
}): Promise<DurableWriteResult<PersistedStateRecord>> {
  return runSerializedWriteTask(async () => {
    const factory = resolveIndexedDbFactory();
    if (!factory) {
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'IDB_UNAVAILABLE',
        errorMessage: 'IndexedDB unavailable for state persistence.',
      };
    }
    try {
      const db = await openOfflineDurableDb();
      const record: PersistedStateRecord = {
        id: 'primary',
        schemaVersion: params.schemaVersion,
        revision: params.revision,
        stateJson: params.stateJson,
        savedAt: params.savedAt,
        updatedAt: Date.now(),
      };
      const lkg: PersistedStateRecord = { ...record, id: 'lkg' };

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_APP_STATE, 'readwrite');
        let settled = false;
        const fail = (err: unknown, fallback: DurableWriteErrorCode = 'IDB_TX_ERROR') => {
          if (settled) return;
          settled = true;
          const c = classifyIdbError(err, fallback);
          const e = new Error(c.message);
          (e as Error & { errorCode?: DurableWriteErrorCode }).errorCode = c.code;
          reject(e);
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        tx.onerror = () => fail(tx.error, 'IDB_TX_ERROR');
        tx.onabort = () => fail(tx.error || new Error('State transaction aborted'), 'IDB_TX_ABORTED');
        try {
          const store = tx.objectStore(STORE_APP_STATE);
          store.put(record);
          store.put(lkg);
        } catch (putErr) {
          fail(putErr, 'IDB_TX_ERROR');
        }
      });

      return {
        ok: true,
        phase: 'LOCAL_INDEXEDDB_DURABLE',
        storageLayer: 'INDEXED_DB',
        durableConfirmed: true,
        txCommittedAt: Date.now(),
        data: record,
      };
    } catch (err) {
      const classified = classifyIdbError(
        err,
        (err as { errorCode?: DurableWriteErrorCode })?.errorCode || 'IDB_OPEN_FAILED'
      );
      recordRedactedPersistenceDiagnostic({
        operation: 'SAVE_APP_STATE_IDB',
        phase: 'PERSISTENCE_FAILED',
        errorCode: classified.code,
        summary: classified.message,
      });
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  });
}

export interface QueueEntryLike {
  clientMutationId: string;
  idempotencyKey: string;
  entityType: string;
  operation: string;
  entityId: string;
  status: SyncItemStatus;
  createdAt: number;
}

/**
 * Atomically replaces/commits the canonical queue snapshot inside a single IndexedDB
 * readwrite transaction and awaits `tx.oncomplete` before returning durable confirmation.
 */
export async function commitQueueSnapshotToIdb<T extends QueueEntryLike>(
  entries: T[],
  metaUpdate?: Record<string, unknown>
): Promise<DurableWriteResult<T[]>> {
  return runSerializedWriteTask(async () => {
    const factory = resolveIndexedDbFactory();
    if (!factory) {
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'IDB_UNAVAILABLE',
        errorMessage: 'IndexedDB unavailable for queue persistence.',
      };
    }

    try {
      const db = await openOfflineDurableDb();
      const storeNames = metaUpdate ? [STORE_SYNC_QUEUE, STORE_SYNC_META] : [STORE_SYNC_QUEUE];
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeNames, 'readwrite');
        let settled = false;
        const fail = (err: unknown, fallback: DurableWriteErrorCode = 'IDB_TX_ERROR') => {
          if (settled) return;
          settled = true;
          const c = classifyIdbError(err, fallback);
          const e = new Error(c.message);
          (e as Error & { errorCode?: DurableWriteErrorCode }).errorCode = c.code;
          reject(e);
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        tx.onerror = () => fail(tx.error, 'IDB_TX_ERROR');
        tx.onabort = () => fail(tx.error || new Error('Queue transaction aborted'), 'IDB_TX_ABORTED');

        try {
          const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
          queueStore.clear();
          const seen = new Set<string>();
          for (const item of entries) {
            if (seen.has(item.clientMutationId)) continue;
            seen.add(item.clientMutationId);
            queueStore.put(item);
          }
          if (metaUpdate) {
            tx.objectStore(STORE_SYNC_META).put({
              id: 'canonical_meta',
              meta: metaUpdate,
              updatedAt: Date.now(),
            });
          }
        } catch (opErr) {
          fail(opErr, 'IDB_TX_ERROR');
        }
      });

      return {
        ok: true,
        phase: 'QUEUED_FOR_SYNC',
        storageLayer: 'INDEXED_DB',
        durableConfirmed: true,
        txCommittedAt: Date.now(),
        data: entries,
      };
    } catch (err) {
      const classified = classifyIdbError(
        err,
        (err as { errorCode?: DurableWriteErrorCode })?.errorCode || 'IDB_OPEN_FAILED'
      );
      recordRedactedPersistenceDiagnostic({
        operation: 'COMMIT_QUEUE_SNAPSHOT',
        phase: 'PERSISTENCE_FAILED',
        errorCode: classified.code,
        summary: classified.message,
      });
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  });
}

/**
 * Executes a sequential atomic read-modify-write inside ONE IndexedDB transaction for queue updates,
 * preventing concurrent callers from overwriting each other's newly inserted mutations.
 */
export async function atomicUpdateQueueInIdb<T extends QueueEntryLike>(
  mutator: (currentEntries: T[]) => Promise<{ entries: T[]; resultData?: unknown }> | { entries: T[]; resultData?: unknown }
): Promise<DurableWriteResult<{ entries: T[]; resultData?: unknown }>> {
  return runSerializedWriteTask(async () => {
    const factory = resolveIndexedDbFactory();
    if (!factory) {
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'IDB_UNAVAILABLE',
        errorMessage: 'IndexedDB unavailable for atomic queue update.',
      };
    }

    try {
      const db = await openOfflineDurableDb();
      const existing = await new Promise<T[]>((resolve, reject) => {
        const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
        const req = tx.objectStore(STORE_SYNC_QUEUE).getAll();
        req.onsuccess = () => resolve((req.result as T[]) || []);
        req.onerror = () => reject(req.error || new Error('Failed reading sync queue before write.'));
        tx.onabort = () => reject(tx.error || new Error('Pre-write read transaction aborted.'));
      });

      const computed = await mutator(existing);

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
        let settled = false;
        const fail = (err: unknown, fallback: DurableWriteErrorCode = 'IDB_TX_ERROR') => {
          if (settled) return;
          settled = true;
          const c = classifyIdbError(err, fallback);
          const e = new Error(c.message);
          (e as Error & { errorCode?: DurableWriteErrorCode }).errorCode = c.code;
          reject(e);
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        tx.onerror = () => fail(tx.error, 'IDB_TX_ERROR');
        tx.onabort = () => fail(tx.error || new Error('Queue transaction aborted'), 'IDB_TX_ABORTED');

        try {
          const store = tx.objectStore(STORE_SYNC_QUEUE);
          store.clear();
          const seen = new Set<string>();
          for (const item of computed.entries) {
            if (seen.has(item.clientMutationId)) continue;
            seen.add(item.clientMutationId);
            store.put(item);
          }
        } catch (opErr) {
          fail(opErr, 'IDB_TX_ERROR');
        }
      });

      return {
        ok: true,
        phase: 'QUEUED_FOR_SYNC',
        storageLayer: 'INDEXED_DB',
        durableConfirmed: true,
        txCommittedAt: Date.now(),
        data: computed,
      };
    } catch (err) {
      const classified = classifyIdbError(
        err,
        (err as { errorCode?: DurableWriteErrorCode })?.errorCode || 'IDB_TX_ERROR'
      );
      recordRedactedPersistenceDiagnostic({
        operation: 'ATOMIC_UPDATE_QUEUE_IDB',
        phase: 'PERSISTENCE_FAILED',
        errorCode: classified.code,
        summary: classified.message,
      });
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  });
}

/**
 * Multi-store atomic IndexedDB transaction committing BOTH app_state (primary + LKG) AND
 * sync_queue_v2 in ONE transaction. If either store fails or aborts, IndexedDB rolls back
 * the entire commit so entity state and sync queue cannot diverge.
 */
export async function atomicCommitStateAndQueueToIdb<T extends QueueEntryLike>(params: {
  schemaVersion: number;
  revision: number;
  stateJson: string;
  savedAt: number;
  buildQueueEntries: (existingEntries: T[]) => Promise<T[]> | T[];
  metaUpdate?: Record<string, unknown>;
}): Promise<DurableWriteResult<{ stateRecord: PersistedStateRecord; queueEntries: T[] }>> {
  return runSerializedWriteTask(async () => {
    const factory = resolveIndexedDbFactory();
    if (!factory) {
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: 'IDB_UNAVAILABLE',
        errorMessage: 'IndexedDB unavailable for atomic state + queue commit.',
      };
    }

    try {
      const db = await openOfflineDurableDb();
      const existingQueue = await new Promise<T[]>((resolve, reject) => {
        const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
        const req = tx.objectStore(STORE_SYNC_QUEUE).getAll();
        req.onsuccess = () => resolve((req.result as T[]) || []);
        req.onerror = () => reject(req.error || new Error('Failed reading sync queue prior to commit.'));
        tx.onabort = () => reject(tx.error || new Error('Pre-commit read aborted.'));
      });

      const nextQueue = await params.buildQueueEntries(existingQueue);
      const primaryRecord: PersistedStateRecord = {
        id: 'primary',
        schemaVersion: params.schemaVersion,
        revision: params.revision,
        stateJson: params.stateJson,
        savedAt: params.savedAt,
        updatedAt: Date.now(),
      };
      const lkgRecord: PersistedStateRecord = { ...primaryRecord, id: 'lkg' };

      const storeNames = params.metaUpdate
        ? [STORE_APP_STATE, STORE_SYNC_QUEUE, STORE_SYNC_META]
        : [STORE_APP_STATE, STORE_SYNC_QUEUE];

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeNames, 'readwrite');
        let settled = false;
        const fail = (err: unknown, fallback: DurableWriteErrorCode = 'IDB_TX_ERROR') => {
          if (settled) return;
          settled = true;
          const c = classifyIdbError(err, fallback);
          const e = new Error(c.message);
          (e as Error & { errorCode?: DurableWriteErrorCode }).errorCode = c.code;
          reject(e);
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        tx.onerror = () => fail(tx.error, 'IDB_TX_ERROR');
        tx.onabort = () =>
          fail(tx.error || new Error('Atomic entity+queue transaction aborted.'), 'IDB_TX_ABORTED');

        try {
          const stateStore = tx.objectStore(STORE_APP_STATE);
          stateStore.put(primaryRecord);
          stateStore.put(lkgRecord);

          const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
          queueStore.clear();
          const seen = new Set<string>();
          for (const item of nextQueue) {
            if (seen.has(item.clientMutationId)) continue;
            seen.add(item.clientMutationId);
            queueStore.put(item);
          }

          if (params.metaUpdate) {
            tx.objectStore(STORE_SYNC_META).put({
              id: 'canonical_meta',
              meta: params.metaUpdate,
              updatedAt: Date.now(),
            });
          }
        } catch (writeErr) {
          fail(writeErr, 'IDB_TX_ERROR');
        }
      });

      return {
        ok: true,
        phase: 'QUEUED_FOR_SYNC',
        storageLayer: 'INDEXED_DB',
        durableConfirmed: true,
        txCommittedAt: Date.now(),
        data: { stateRecord: primaryRecord, queueEntries: nextQueue },
      };
    } catch (err) {
      const classified = classifyIdbError(
        err,
        (err as { errorCode?: DurableWriteErrorCode })?.errorCode || 'IDB_TX_ERROR'
      );
      recordRedactedPersistenceDiagnostic({
        operation: 'ATOMIC_STATE_AND_QUEUE_COMMIT',
        phase: 'PERSISTENCE_FAILED',
        errorCode: classified.code,
        summary: classified.message,
      });
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  });
}

// ---------- In-Memory Standards-Faithful & Fault-Injectable IDBFactory for Tests ----------

export interface InMemoryIdbFaultConfig {
  failOpenError?: Error | null;
  failTxErrorOnStore?: string | null;
  failTxError?: Error | null;
  abortTxOnStore?: string | null;
  abortReason?: Error | null;
  quotaExceededOnStore?: string | null;
  writeDelayMs?: number;
  simulateCrashBeforeCompleteOnStore?: string | null;
}

/**
 * Provides a persistent, standards-compliant in-memory IDBFactory (multi-store rollback,
 * tx.oncomplete / tx.onerror / tx.onabort, version upgrade, persisted backing across
 * connection resets) plus deterministic fault injection for P0-002 testing in Node/Vitest.
 */
export function createInMemoryIdbFactory(faults: InMemoryIdbFaultConfig = {}): {
  factory: IDBFactory;
  faults: InMemoryIdbFaultConfig;
  getStoreSnapshot: (storeName: string) => Array<Record<string, unknown>>;
  seedStore: (storeName: string, records: Array<Record<string, unknown>>) => void;
} {
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, { keyPath: string; rows: Map<string, Record<string, unknown>> }>;
    }
  >();

  const cloneVal = <V>(val: V): V =>
    val === undefined ? val : (JSON.parse(JSON.stringify(val)) as V);

  const ensureDbRecord = (name: string) => {
    let rec = databases.get(name);
    if (!rec) {
      rec = { version: 0, stores: new Map() };
      databases.set(name, rec);
    }
    return rec;
  };

  const makeReq = <T>() => {
    const req: Record<string, unknown> = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    return req;
  };

  const factory = {
    open(name: string, version = 1): IDBOpenDBRequest {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };

      setTimeout(() => {
        if (faults.failOpenError) {
          req.error = faults.failOpenError;
          if (typeof req.onerror === 'function') {
            (req.onerror as (ev: unknown) => void)({ target: req });
          }
          return;
        }

        const dbRec = ensureDbRecord(name);
        const needsUpgrade = dbRec.version < version;

        const dbHandle: Record<string, unknown> = {
          name,
          version,
          closed: false,
          onversionchange: null,
          get objectStoreNames() {
            const list = Array.from(dbRec.stores.keys());
            return {
              contains: (s: string) => dbRec.stores.has(s),
              length: list.length,
              item: (idx: number) => list[idx] ?? null,
              [Symbol.iterator]: () => list[Symbol.iterator](),
            };
          },
          createObjectStore(storeName: string, options?: { keyPath?: string }) {
            if (!dbRec.stores.has(storeName)) {
              dbRec.stores.set(storeName, {
                keyPath: options?.keyPath || 'id',
                rows: new Map(),
              });
            }
            return {
              createIndex: () => ({}),
            };
          },
          close() {
            dbHandle.closed = true;
          },
          transaction(storeNames: string | string[], mode: IDBTransactionMode = 'readonly') {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            for (const s of names) {
              if (!dbRec.stores.has(s)) {
                throw new Error(`NotFoundError: Object store "${s}" does not exist.`);
              }
            }

            // Stage transactional buffer per store so errors/aborts roll back ALL stores atomically
            const staged = new Map<string, Map<string, Record<string, unknown>>>();
            for (const s of names) {
              const liveRows = dbRec.stores.get(s)!.rows;
              staged.set(s, new Map(Array.from(liveRows.entries()).map(([k, v]) => [k, cloneVal(v)])));
            }

            let finished = false;
            const pendingOps: Array<() => void> = [];
            let triggeredFault: { type: 'error' | 'abort' | 'crash'; err: Error } | null = null;

            const tx: Record<string, unknown> = {
              mode,
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              abort() {
                if (finished) return;
                finished = true;
                tx.error = faults.abortReason || Object.assign(new Error('Transaction aborted'), { name: 'AbortError' });
                if (typeof tx.onabort === 'function') {
                  (tx.onabort as (ev: unknown) => void)({ target: tx });
                }
              },
              objectStore(storeName: string) {
                const liveDef = dbRec.stores.get(storeName)!;
                const buf = staged.get(storeName)!;
                return {
                  get(key: string) {
                    const getReq = makeReq<unknown>();
                    pendingOps.push(() => {
                      const found = buf.get(String(key));
                      getReq.result = found ? cloneVal(found) : undefined;
                      if (typeof getReq.onsuccess === 'function') {
                        (getReq.onsuccess as (ev: unknown) => void)({ target: getReq });
                      }
                    });
                    return getReq as unknown as IDBRequest;
                  },
                  getAll() {
                    const allReq = makeReq<unknown[]>();
                    pendingOps.push(() => {
                      allReq.result = Array.from(buf.values()).map((v) => cloneVal(v));
                      if (typeof allReq.onsuccess === 'function') {
                        (allReq.onsuccess as (ev: unknown) => void)({ target: allReq });
                      }
                    });
                    return allReq as unknown as IDBRequest;
                  },
                  getAllKeys() {
                    const keysReq = makeReq<string[]>();
                    pendingOps.push(() => {
                      keysReq.result = Array.from(buf.keys());
                      if (typeof keysReq.onsuccess === 'function') {
                        (keysReq.onsuccess as (ev: unknown) => void)({ target: keysReq });
                      }
                    });
                    return keysReq as unknown as IDBRequest;
                  },
                  put(value: Record<string, unknown>) {
                    const putReq = makeReq<string>();
                    if (mode !== 'readwrite') {
                      throw new Error('ReadOnlyError: Cannot put in readonly transaction');
                    }
                    const key = String(value[liveDef.keyPath]);
                    if (faults.quotaExceededOnStore === storeName) {
                      triggeredFault = {
                        type: 'error',
                        err: Object.assign(new Error('QuotaExceededError: Storage limit reached'), {
                          name: 'QuotaExceededError',
                        }),
                      };
                    } else if (
                      faults.failTxErrorOnStore === storeName ||
                      (faults.failTxError && !faults.failTxErrorOnStore)
                    ) {
                      triggeredFault = {
                        type: 'error',
                        err: faults.failTxError || new Error(`IDB write error on ${storeName}`),
                      };
                    } else if (faults.abortTxOnStore === storeName) {
                      triggeredFault = {
                        type: 'abort',
                        err:
                          faults.abortReason ||
                          Object.assign(new Error(`IDB transaction aborted on ${storeName}`), {
                            name: 'AbortError',
                          }),
                      };
                    } else if (faults.simulateCrashBeforeCompleteOnStore === storeName) {
                      triggeredFault = {
                        type: 'crash',
                        err: Object.assign(new Error('Process terminated mid-persistence before commit'), {
                          name: 'AbortError',
                        }),
                      };
                    } else {
                      buf.set(key, cloneVal(value));
                    }
                    pendingOps.push(() => {
                      if (triggeredFault) {
                        putReq.error = triggeredFault.err;
                        if (typeof putReq.onerror === 'function') {
                          (putReq.onerror as (ev: unknown) => void)({ target: putReq });
                        }
                      } else {
                        putReq.result = key;
                        if (typeof putReq.onsuccess === 'function') {
                          (putReq.onsuccess as (ev: unknown) => void)({ target: putReq });
                        }
                      }
                    });
                    return putReq as unknown as IDBRequest;
                  },
                  delete(key: string) {
                    const delReq = makeReq<undefined>();
                    if (mode !== 'readwrite') {
                      throw new Error('ReadOnlyError: Cannot delete in readonly transaction');
                    }
                    buf.delete(String(key));
                    pendingOps.push(() => {
                      if (typeof delReq.onsuccess === 'function') {
                        (delReq.onsuccess as (ev: unknown) => void)({ target: delReq });
                      }
                    });
                    return delReq as unknown as IDBRequest;
                  },
                  clear() {
                    const clrReq = makeReq<undefined>();
                    if (mode !== 'readwrite') {
                      throw new Error('ReadOnlyError: Cannot clear in readonly transaction');
                    }
                    buf.clear();
                    pendingOps.push(() => {
                      if (typeof clrReq.onsuccess === 'function') {
                        (clrReq.onsuccess as (ev: unknown) => void)({ target: clrReq });
                      }
                    });
                    return clrReq as unknown as IDBRequest;
                  },
                };
              },
            };

            const delay = mode === 'readwrite' && faults.writeDelayMs ? faults.writeDelayMs : 0;
            setTimeout(() => {
              if (finished) return;
              for (const op of pendingOps) op();
              if (finished) return;

              if (triggeredFault) {
                finished = true;
                tx.error = triggeredFault.err;
                // Crucially: do NOT commit staged buffers into live dbRec.stores!
                if (triggeredFault.type === 'abort' || triggeredFault.type === 'crash') {
                  if (typeof tx.onabort === 'function') {
                    (tx.onabort as (ev: unknown) => void)({ target: tx });
                  }
                } else if (typeof tx.onerror === 'function') {
                  (tx.onerror as (ev: unknown) => void)({ target: tx });
                }
                return;
              }

              // Atomic commit across all participating stores
              if (mode === 'readwrite') {
                for (const s of names) {
                  dbRec.stores.get(s)!.rows = staged.get(s)!;
                }
              }
              finished = true;
              if (typeof tx.oncomplete === 'function') {
                (tx.oncomplete as (ev: unknown) => void)({ target: tx });
              }
            }, delay);

            return tx as unknown as IDBTransaction;
          },
        };

        req.result = dbHandle;
        if (needsUpgrade) {
          dbRec.version = version;
          if (typeof req.onupgradeneeded === 'function') {
            (req.onupgradeneeded as (ev: unknown) => void)({ target: req });
          }
        }
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as (ev: unknown) => void)({ target: req });
        }
      }, 0);

      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    faults,
    getStoreSnapshot: (storeName: string) => {
      const dbRec = databases.get(OFFLINE_DB_NAME);
      const store = dbRec?.stores.get(storeName);
      return store ? Array.from(store.rows.values()).map((v) => cloneVal(v)) : [];
    },
    seedStore: (storeName: string, records: Array<Record<string, unknown>>) => {
      const dbRec = ensureDbRecord(OFFLINE_DB_NAME);
      if (dbRec.version < OFFLINE_DB_VERSION) dbRec.version = OFFLINE_DB_VERSION;
      let store = dbRec.stores.get(storeName);
      if (!store) {
        const keyPath = storeName === STORE_SYNC_QUEUE ? 'clientMutationId' : 'id';
        store = { keyPath, rows: new Map() };
        dbRec.stores.set(storeName, store);
      }
      for (const rec of records) {
        store.rows.set(String(rec[store.keyPath]), cloneVal(rec));
      }
    },
  };
}
