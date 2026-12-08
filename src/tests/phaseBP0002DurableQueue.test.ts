import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInitialSeedState } from '../data/seedData';
import { OfflineStatusIndicator } from '../components/ui/PersistenceStatus';
import { decryptConfidentialText, setNativeVaultMasterKey } from '../lib/cryptoVault';
import {
  STORE_APP_STATE,
  STORE_ATTACHMENTS,
  STORE_SYNC_QUEUE,
  atomicCommitStateAndQueueToIdb,
  clearPersistenceDiagnosticsForTests,
  commitQueueSnapshotToIdb,
  createInMemoryIdbFactory,
  getRedactedPersistenceDiagnostics,
  readAppStateFromIdb,
  resetIndexedDbConnectionCache,
  saveAppStateToIdb,
  setIndexedDbFactoryForTests,
} from '../lib/indexedDbRepository';
import {
  LKG_STORAGE_KEY,
  STATE_STORAGE_KEY,
  deleteAttachmentBlob,
  getBridgeDiagnostics,
  handleNativeBridgeEventPayload,
  loadAttachmentBlob,
  loadStateDurableAsync,
  resetBridgeDiagnosticsForTests,
  saveAttachmentBlob,
  saveStateDurableAsync,
} from '../lib/offlineStorage';
import {
  SYNC_QUEUE_V2_KEY,
  commitEntityAndSyncMutationDurable,
  enqueueAttachmentUploadDurable,
  enqueueSyncMutation,
  enqueueSyncMutationDurable,
  getSyncDiagnostics,
  hydrateSyncEngineFromIndexedDb,
  readSyncQueueV2,
  rebaseAndRetryMutationDurable,
  recoverInterruptedSyncItemsDurable,
  resetSyncEngineForTests,
  resolveConflictAcceptServerDurable,
  restoreSyncQueueFromNativeSnapshot,
} from '../lib/syncEngine';
import type { DocumentRecord, OperationalRecord } from '../types/bqqu';

// Ensure localStorage exists in Vitest Node environment
const memStore = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return memStore.size;
    },
    clear() {
      memStore.clear();
    },
    getItem(k: string) {
      return memStore.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(memStore.keys())[i] ?? null;
    },
    removeItem(k: string) {
      memStore.delete(k);
    },
    setItem(k: string, v: string) {
      memStore.set(k, v);
    },
  };
}

function makeSampleRecord(id: string, title: string, confidential = false): OperationalRecord {
  const now = Date.now();
  return {
    id,
    referenceCode: `REC-${id.toUpperCase()}`,
    module: confidential ? 'M15' : 'M01',
    title,
    summary: confidential ? 'Sensitive beneficiary complaint details' : 'Field demonstration progress',
    locationId: 'loc-wr-adaa',
    reportingPeriod: '2026-Q4',
    status: 'DRAFT',
    confidentiality: confidential ? 'CONFIDENTIAL_M15' : 'PUBLIC_INTERNAL',
    quantity: 45,
    unit: 'farmers',
    gpsAccuracyM: 12,
    coordinateSource: 'VERIFIED_GPS',
    latitude: 8.75,
    longitude: 38.98,
    organizationUnitId: 'org-bqqu-hq',
    createdByUserId: confidential ? 'usr-case-officer' : 'usr-staff-1',
    createdAt: now,
    updatedAt: now,
  };
}

describe('Phase B — P0-002 Durable Offline Queue & IndexedDB Persistence Verification', () => {
  const origWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    memStore.clear();
    localStorage.clear();
    clearPersistenceDiagnosticsForTests();
    resetBridgeDiagnosticsForTests();
    resetSyncEngineForTests();
    resetIndexedDbConnectionCache();
    setIndexedDbFactoryForTests(null);
  });

  afterEach(() => {
    resetIndexedDbConnectionCache();
    setIndexedDbFactoryForTests(null);
    resetBridgeDiagnosticsForTests();
    resetSyncEngineForTests();
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('Scenario 1: Successful IDB queue & state write resolves durableConfirmed: true strictly inside tx.oncomplete', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const seed = createInitialSeedState();
    const rec = makeSampleRecord('rec-b-01', 'Durable Maize Extension Plot');
    const nextState = { ...seed, records: [rec, ...seed.records] };

    const res = await commitEntityAndSyncMutationDurable({
      nextState,
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
    });

    expect(res.ok).toBe(true);
    expect(res.durableConfirmed).toBe(true);
    expect(res.phase).toBe('QUEUED_FOR_SYNC');
    expect(res.storageLayer).toBe('INDEXED_DB');
    expect(res.txCommittedAt).toBeTypeOf('number');
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(1);
    expect(mockIdb.getStoreSnapshot(STORE_APP_STATE)).toHaveLength(2); // primary + lkg
  });

  it('Scenario 2: IDB open or transaction error fails closed without mutating committed IDB queue or state', async () => {
    const mockIdb = createInMemoryIdbFactory({
      failTxError: new Error('Disk I/O write error during IndexedDB commit'),
    });
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const res = await enqueueSyncMutationDurable({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-b-02-fail',
      payload: makeSampleRecord('rec-b-02-fail', 'Should Not Commit') as unknown as Record<string, unknown>,
    });

    expect(res.ok).toBe(false);
    expect(res.durableConfirmed).toBe(false);
    expect(res.phase).toBe('PERSISTENCE_FAILED');
    expect(res.errorCode).toBe('IDB_TX_ERROR');
    expect(readSyncQueueV2()).toHaveLength(0);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(0);

    // Also verify IDB open failure fails closed cleanly
    resetIndexedDbConnectionCache();
    const openFailIdb = createInMemoryIdbFactory({
      failOpenError: new Error('IndexedDB database locked/corrupt on open'),
    });
    setIndexedDbFactoryForTests(openFailIdb.factory, { strict: true });
    const stateFail = await saveStateDurableAsync(createInitialSeedState());
    expect(stateFail.ok).toBe(false);
    expect(stateFail.durableConfirmed).toBe(false);
    expect(stateFail.errorMessage).toContain('locked/corrupt');
  });

  it('Scenario 3: IDB transaction abort returns IDB_TX_ABORTED and leaves prior IDB records rolled back', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const baseline = await enqueueSyncMutationDurable({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-b-03-base',
      payload: makeSampleRecord('rec-b-03-base', 'Committed Baseline') as unknown as Record<string, unknown>,
    });
    expect(baseline.ok).toBe(true);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(1);

    mockIdb.faults.abortTxOnStore = STORE_SYNC_QUEUE;
    const aborted = await enqueueSyncMutationDurable({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-b-03-abort',
      payload: makeSampleRecord('rec-b-03-abort', 'Aborted Write') as unknown as Record<string, unknown>,
    });

    expect(aborted.ok).toBe(false);
    expect(aborted.durableConfirmed).toBe(false);
    expect(aborted.errorCode).toBe('IDB_TX_ABORTED');
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(1);
    expect(readSyncQueueV2().map((e) => e.entityId)).toEqual(['rec-b-03-base']);
  });

  it('Scenario 4: Storage quota exhaustion returns QUOTA_EXCEEDED and preserves prior valid data', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const seed = createInitialSeedState();
    const firstSave = await saveStateDurableAsync(seed);
    expect(firstSave.ok).toBe(true);

    mockIdb.faults.quotaExceededOnStore = STORE_APP_STATE;
    const expanded = {
      ...seed,
      records: [makeSampleRecord('rec-b-04-quota', 'Quota Overflow Record'), ...seed.records],
    };
    const quotaRes = await saveStateDurableAsync(expanded);

    expect(quotaRes.ok).toBe(false);
    expect(quotaRes.durableConfirmed).toBe(false);
    expect(quotaRes.errorCode).toBe('QUOTA_EXCEEDED');
    expect(quotaRes.errorMessage?.toLowerCase()).toContain('quota');

    const persistedPrimary = await readAppStateFromIdb('primary');
    expect(persistedPrimary.ok).toBe(true);
    expect(persistedPrimary.record?.revision).toBe(firstSave.data?.revision);
  });

  it('Scenario 5: Immediate reload after save recovers exact state and queue from IndexedDB even if localStorage was wiped', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const seed = createInitialSeedState();
    const rec = makeSampleRecord('rec-b-05-reload', 'Survived Immediate Reload');
    const nextState = { ...seed, records: [rec, ...seed.records] };

    const committed = await commitEntityAndSyncMutationDurable({
      nextState,
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
    });
    expect(committed.ok).toBe(true);

    // Simulate reload where browser localStorage mirror was cleared & IDB handle closed
    localStorage.clear();
    resetSyncEngineForTests();
    resetIndexedDbConnectionCache();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const reloadedState = await loadStateDurableAsync(seed);
    const reloadedQueue = await hydrateSyncEngineFromIndexedDb();

    expect(reloadedState.records.some((r) => r.id === rec.id && r.title === 'Survived Immediate Reload')).toBe(true);
    expect(reloadedQueue.some((q) => q.entityId === rec.id && q.status === 'QUEUED')).toBe(true);
  });

  it('Scenario 6: App termination mid-persistence leaves uncommitted write out & recovers interrupted SYNCING -> QUEUED safely', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    // Pre-commit one entry and mark it SYNCING (simulating process death mid-upload)
    const inFlightMut = {
      clientMutationId: 'mut-inflight-06',
      idempotencyKey: 'idem-inflight-06',
      entityType: 'RECORD' as const,
      operation: 'UPSERT' as const,
      entityId: 'rec-inflight-06',
      status: 'SYNCING' as const,
      payload: makeSampleRecord('rec-inflight-06', 'In-Flight Before Crash') as unknown as Record<string, unknown>,
      confidential: false,
      payloadVersion: 6,
      createdAt: Date.now(),
      retryCount: 1,
    };
    const seededQueue = await commitQueueSnapshotToIdb([inFlightMut]);
    expect(seededQueue.ok).toBe(true);

    // Crash mid-persistence on a new mutation write
    mockIdb.faults.simulateCrashBeforeCompleteOnStore = STORE_SYNC_QUEUE;
    const crashedWrite = await enqueueSyncMutationDurable({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-crashed-06',
      payload: makeSampleRecord('rec-crashed-06', 'Uncommitted Write') as unknown as Record<string, unknown>,
    });
    expect(crashedWrite.ok).toBe(false);
    expect(crashedWrite.durableConfirmed).toBe(false);

    // Reboot with fault cleared
    mockIdb.faults.simulateCrashBeforeCompleteOnStore = null;
    resetSyncEngineForTests();
    resetIndexedDbConnectionCache();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const hydrated = await hydrateSyncEngineFromIndexedDb();
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0].clientMutationId).toBe('mut-inflight-06');
    expect(hydrated[0].idempotencyKey).toBe('idem-inflight-06');
    expect(hydrated[0].status).toBe('QUEUED');

    const extraRecovery = await recoverInterruptedSyncItemsDurable();
    expect(extraRecovery.ok).toBe(true);
  });

  it('Scenario 7: Duplicate submission protection deduplicates identical clientMutationId / idempotencyKey', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const first = await enqueueSyncMutationDurable({
      entityType: 'DOCUMENT',
      operation: 'UPSERT',
      entityId: 'doc-dup-07',
      payload: { id: 'doc-dup-07', docCode: 'DOC-07' },
      clientMutationIdOverride: 'mut-fixed-07',
      idempotencyKeyOverride: 'idem-fixed-07',
    });
    const second = await enqueueSyncMutationDurable({
      entityType: 'DOCUMENT',
      operation: 'UPSERT',
      entityId: 'doc-dup-07',
      payload: { id: 'doc-dup-07', docCode: 'DOC-07' },
      clientMutationIdOverride: 'mut-fixed-07',
      idempotencyKeyOverride: 'idem-fixed-07',
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.data?.clientMutationId).toBe('mut-fixed-07');
    expect(readSyncQueueV2()).toHaveLength(1);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(1);
  });

  it('Scenario 8: Concurrent mutation queue updates serialize cleanly through atomic IDB mutex without lost writes', async () => {
    const mockIdb = createInMemoryIdbFactory({ writeDelayMs: 5 });
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        enqueueSyncMutationDurable({
          entityType: 'TASK',
          operation: 'UPSERT',
          entityId: `tsk-conc-${i}`,
          payload: { id: `tsk-conc-${i}`, title: `Concurrent Task #${i}` },
        })
      )
    );

    expect(results.every((r) => r.ok && r.durableConfirmed)).toBe(true);
    const idbEntries = mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE);
    expect(idbEntries).toHaveLength(6);
    expect(readSyncQueueV2()).toHaveLength(6);
  });

  it('Scenario 9: Retry after failed persistence succeeds cleanly once fault clears without creating duplicates', async () => {
    const mockIdb = createInMemoryIdbFactory({ abortTxOnStore: STORE_SYNC_QUEUE });
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const seed = createInitialSeedState();
    const rec = makeSampleRecord('rec-retry-09', 'Draft Preserved For Retry');

    const failAttempt = await commitEntityAndSyncMutationDurable({
      nextState: { ...seed, records: [rec, ...seed.records] },
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
      clientMutationIdOverride: 'mut-retry-09',
    });
    expect(failAttempt.ok).toBe(false);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(0);

    // Retry same clientMutationId after clearing fault
    mockIdb.faults.abortTxOnStore = null;
    const retryAttempt = await commitEntityAndSyncMutationDurable({
      nextState: { ...seed, records: [rec, ...seed.records] },
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
      clientMutationIdOverride: 'mut-retry-09',
    });

    expect(retryAttempt.ok).toBe(true);
    expect(retryAttempt.durableConfirmed).toBe(true);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(1);
  });

  it('Scenario 10: Attachment binary & metadata persistence failure aborts cleanly without orphan queue entries', async () => {
    const mockIdb = createInMemoryIdbFactory({ abortTxOnStore: STORE_ATTACHMENTS });
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const doc: DocumentRecord = {
      id: 'doc-att-10',
      docCode: 'DOC-ATT-10',
      module: 'M01',
      title: 'Field Inspection Photo Dossier',
      summary: 'Summary',
      content: 'Body',
      templateType: 'FIELD_REPORT',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      confidentiality: 'PUBLIC_INTERNAL',
      status: 'DRAFT',
      currentVersion: 1,
      versions: [],
      attachments: [],
      recipients: [],
      organizationUnitId: 'org-bqqu-hq',
      createdByUserId: 'usr-staff-1',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await expect(
      saveAttachmentBlob({
        id: 'att-fail-10',
        docId: doc.id,
        fileName: 'evidence.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 128,
        dataUrl: 'data:image/jpeg;base64,aGVsbG8=',
        confidential: false,
      })
    ).rejects.toThrow();
    expect(mockIdb.getStoreSnapshot(STORE_ATTACHMENTS)).toHaveLength(0);

    // Clear attachment fault, succeed binary write, then test attachment upload queue failure
    mockIdb.faults.abortTxOnStore = null;
    const savedBlob = await saveAttachmentBlob({
      id: 'att-ok-10',
      docId: doc.id,
      fileName: 'evidence.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 128,
      dataUrl: 'data:image/jpeg;base64,aGVsbG8=',
      confidential: false,
    });
    expect(savedBlob.storageLayer).toBe('INDEXED_DB');
    expect(await loadAttachmentBlob('att-ok-10', savedBlob.checksum)).toBe('data:image/jpeg;base64,aGVsbG8=');

    mockIdb.faults.abortTxOnStore = STORE_SYNC_QUEUE;
    const queueAttFail = await enqueueAttachmentUploadDurable({
      id: 'att-ok-10',
      entityType: 'DOCUMENT',
      entityId: doc.id,
      module: doc.module,
      locationId: doc.locationId,
      fileName: 'evidence.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 128,
      checksum: savedBlob.checksum,
      confidentiality: doc.confidentiality,
      source: 'UPLOAD',
    });
    expect(queueAttFail.ok).toBe(false);
    expect(queueAttFail.durableConfirmed).toBe(false);

    mockIdb.faults.abortTxOnStore = null;
    await deleteAttachmentBlob('att-ok-10');
    expect(mockIdb.getStoreSnapshot(STORE_ATTACHMENTS)).toHaveLength(0);
  });

  it('Scenario 11: Multi-store entity + queue atomicity rolls back app_state when sync_queue_v2 aborts', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const baselineSave = await saveAppStateToIdb({
      schemaVersion: 6,
      revision: 1,
      stateJson: JSON.stringify({ sentinel: 'BASELINE_REV_1' }),
      savedAt: Date.now(),
    });
    expect(baselineSave.ok).toBe(true);

    // Inject abort specifically on sync_queue_v2 during multi-store transaction
    mockIdb.faults.abortTxOnStore = STORE_SYNC_QUEUE;
    const atomicFail = await atomicCommitStateAndQueueToIdb({
      schemaVersion: 6,
      revision: 2,
      stateJson: JSON.stringify({ sentinel: 'PARTIAL_SHOULD_ROLLBACK' }),
      savedAt: Date.now(),
      buildQueueEntries: () => [
        {
          clientMutationId: 'mut-atomic-11',
          idempotencyKey: 'idem-atomic-11',
          entityType: 'RECORD',
          operation: 'UPSERT',
          entityId: 'rec-atomic-11',
          status: 'QUEUED',
          createdAt: Date.now(),
        },
      ],
    });

    expect(atomicFail.ok).toBe(false);
    expect(atomicFail.errorCode).toBe('IDB_TX_ABORTED');
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(0);
    const primaryAfter = await readAppStateFromIdb('primary');
    expect(primaryAfter.record?.revision).toBe(1);
    expect(primaryAfter.record?.stateJson).toContain('BASELINE_REV_1');
  });

  it('Scenario 12: Expo WebView BQQU_BRIDGE_RECEIVED updates receipt diagnostics ONLY and does NOT resolve pending ACK', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const seed = createInitialSeedState();
    const postedMessages: string[] = [];
    let markBridgeReceived!: () => void;
    const bridgeReceivedPromise = new Promise<void>((resolve) => {
      markBridgeReceived = resolve;
    });

    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      ReactNativeWebView: {
        postMessage(raw: string) {
          postedMessages.push(raw);
          const parsed = JSON.parse(raw) as { type: string; revision?: number };
          if (parsed.type === 'persist') {
            // Send ONLY BQQU_BRIDGE_RECEIVED — deliberately withhold BQQU_SAVE_ACK
            setTimeout(() => {
              handleNativeBridgeEventPayload(
                JSON.stringify({ type: 'BQQU_BRIDGE_RECEIVED', revision: parsed.revision }),
                () => null,
                () => {},
                seed
              );
              markBridgeReceived();
            }, 5);
          }
        },
      },
    };

    const savePromise = saveStateDurableAsync(seed, {
      nativeAckTimeoutMs: 120,
    });

    // Wait deterministically for BQQU_BRIDGE_RECEIVED to be processed while ACK is still pending
    await bridgeReceivedPromise;
    const midDiag = getBridgeDiagnostics();
    expect(midDiag.isExpoWebView).toBe(true);
    expect(midDiag.lastBridgeReceivedRevision).toBeGreaterThan(0);
    expect(midDiag.pendingWrites).toBeGreaterThan(0);
    expect(midDiag.lastAckRevision).toBe(0);

    // OfflineStatusIndicator should visibly distinguish in-flight native disk write
    const html = renderToStaticMarkup(
      React.createElement(OfflineStatusIndicator, { isOnline: true, lastSavedAt: Date.now() })
    );
    expect(html).toContain('Bridge Received');

    // Without BQQU_SAVE_ACK, durable save must reject/fail on timeout rather than falsely confirming
    const outcome = await savePromise;
    expect(outcome.ok).toBe(false);
    expect(outcome.durableConfirmed).toBe(false);
    expect(outcome.errorCode).toBe('NATIVE_BRIDGE_ACK_TIMEOUT');
    expect(postedMessages.some((m) => m.includes('"type":"persist"'))).toBe(true);
  });

  it('Scenario 13: Native BQQU_SAVE_ACK resolves durable write while BQQU_STORAGE_ERROR rejects explicitly', async () => {
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    let mode: 'ACK' | 'ERROR' = 'ACK';
    const seed = createInitialSeedState();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      ReactNativeWebView: {
        postMessage(raw: string) {
          const parsed = JSON.parse(raw) as { type: string; revision?: number };
          if (parsed.type === 'persist') {
            setTimeout(() => {
              if (mode === 'ACK') {
                handleNativeBridgeEventPayload(
                  JSON.stringify({
                    type: 'BQQU_SAVE_ACK',
                    revision: parsed.revision,
                    savedAt: Date.now(),
                    nativePersisted: true,
                  }),
                  () => seed,
                  () => {},
                  seed
                );
              } else {
                handleNativeBridgeEventPayload(
                  JSON.stringify({
                    type: 'BQQU_STORAGE_ERROR',
                    revision: parsed.revision,
                    error: 'Android disk full during native atomic commit',
                  }),
                  () => seed,
                  () => {},
                  seed
                );
              }
            }, 5);
          }
        },
      },
    };

    const acked = await saveStateDurableAsync(seed, { nativeAckTimeoutMs: 500 });
    expect(acked.ok).toBe(true);
    expect(acked.durableConfirmed).toBe(true);
    expect(acked.phase).toBe('NATIVE_STORAGE_ACKED');
    expect(acked.storageLayer).toBe('INDEXED_DB_AND_NATIVE');
    expect(getBridgeDiagnostics().pendingWrites).toBe(0);

    mode = 'ERROR';
    const errored = await saveStateDurableAsync(seed, { nativeAckTimeoutMs: 500 });
    expect(errored.ok).toBe(false);
    expect(errored.durableConfirmed).toBe(false);
    expect(errored.errorCode).toBe('NATIVE_PERSISTENCE_FAILED');
    expect(errored.errorMessage).toContain('Android disk full');
  });

  it('Scenario 14: Confidential M15 mutations encrypt before commit, zero plaintext leaked, fail closed on vault error, and restore native syncQueue cleanly', async () => {
    setNativeVaultMasterKey('bqqu-test-master-vault-key-32bytes-len', 1);
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const secretText = 'ULTRA-SECRET-SURVIVOR-NAME-AND-GRIEVANCE';
    const m15Rec = makeSampleRecord('rec-m15-14', secretText, true);

    const encRes = await enqueueSyncMutationDurable({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: m15Rec.id,
      payload: { ...m15Rec, summary: secretText },
      confidential: true,
    });

    expect(encRes.ok).toBe(true);
    expect(encRes.durableConfirmed).toBe(true);
    expect(encRes.data?.encryptedPayload).toBeTruthy();

    // Verify zero plaintext exists in IDB, localStorage, or redacted diagnostics
    const rawIdbDump = JSON.stringify(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE));
    const rawLsDump = localStorage.getItem(SYNC_QUEUE_V2_KEY) || '';
    const diagDump = JSON.stringify(getRedactedPersistenceDiagnostics());
    expect(rawIdbDump).not.toContain(secretText);
    expect(rawLsDump).not.toContain(secretText);
    expect(diagDump).not.toContain(secretText);

    // Ciphertext must decrypt cleanly using vault
    const decrypted = await decryptConfidentialText(encRes.data!.encryptedPayload!);
    expect(decrypted).toContain(secretText);

    // Native BQQU_NATIVE_INIT syncQueue restoration check
    await restoreSyncQueueFromNativeSnapshot([
      {
        clientMutationId: 'mut-native-restored-14',
        idempotencyKey: 'idem-native-restored-14',
        entityType: 'RECORD',
        operation: 'UPSERT',
        entityId: 'rec-native-14',
        status: 'SYNCING',
        payload: { id: 'rec-native-14', title: 'Restored From Native' },
        confidential: false,
        payloadVersion: 6,
        createdAt: Date.now(),
        retryCount: 0,
      },
    ]);
    const restoredIds = readSyncQueueV2().map((e) => `${e.clientMutationId}:${e.status}`);
    expect(restoredIds).toContain('mut-native-restored-14:QUEUED');

    // Fail-closed test: corrupt crypto.subtle.encrypt temporarily so vault encryption throws
    const origSubtle = globalThis.crypto.subtle;
    const origEncrypt = origSubtle.encrypt.bind(origSubtle);
    Object.defineProperty(origSubtle, 'encrypt', {
      configurable: true,
      value: async () => {
        throw new Error('Injected WebCrypto seal failure');
      },
    });
    try {
      const failClosed = await enqueueSyncMutationDurable({
        entityType: 'RECORD',
        operation: 'UPSERT',
        entityId: 'rec-m15-fail-14',
        payload: { ...makeSampleRecord('rec-m15-fail-14', 'MUST_NOT_LEAK_PLAINTEXT', true), summary: 'MUST_NOT_LEAK_PLAINTEXT' },
        confidential: true,
      });
      expect(failClosed.ok).toBe(false);
      expect(failClosed.errorCode).toBe('VAULT_ENCRYPTION_FAILED');
      expect(JSON.stringify(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE))).not.toContain('MUST_NOT_LEAK_PLAINTEXT');
    } finally {
      Object.defineProperty(origSubtle, 'encrypt', {
        configurable: true,
        value: origEncrypt,
      });
    }
  });

  it('Scenario 15: Conflict resolution durable helpers, browser IDB_UNAVAILABLE fail-closed guard, and legacy sync enqueue compatibility', async () => {
    // 1) Browser mode with NO IndexedDB available must fail closed (never fake durable success)
    (globalThis as unknown as { window: Record<string, unknown> }).window = {};
    setIndexedDbFactoryForTests(null, { strict: false });

    const browserNoIdb = await enqueueSyncMutationDurable({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-no-idb-15',
      payload: makeSampleRecord('rec-no-idb-15', 'Browser Missing IDB') as unknown as Record<string, unknown>,
    });
    expect(browserNoIdb.ok).toBe(false);
    expect(browserNoIdb.durableConfirmed).toBe(false);
    expect(browserNoIdb.errorCode).toBe('IDB_UNAVAILABLE');
    delete (globalThis as unknown as { window?: unknown }).window;

    // 2) With IDB active, durable conflict rebase & accept-server update IDB deterministically
    const mockIdb = createInMemoryIdbFactory();
    setIndexedDbFactoryForTests(mockIdb.factory, { strict: true });

    const conflictEntry = {
      clientMutationId: 'mut-conf-15',
      idempotencyKey: 'idem-conf-15',
      entityType: 'RECORD' as const,
      operation: 'UPSERT' as const,
      entityId: 'rec-conf-15',
      status: 'CONFLICT' as const,
      payload: { id: 'rec-conf-15', title: 'Local Version' },
      confidential: false,
      payloadVersion: 6,
      serverVersion: 4,
      serverUpdatedAt: Date.now(),
      conflictKind: 'VERSION_CONFLICT' as const,
      serverSnapshot: { id: 'rec-conf-15', title: 'Server Version' },
      createdAt: Date.now(),
      retryCount: 1,
    };
    await commitQueueSnapshotToIdb([conflictEntry]);
    await hydrateSyncEngineFromIndexedDb();

    const rebased = await rebaseAndRetryMutationDurable('mut-conf-15');
    expect(rebased.ok).toBe(true);
    expect(rebased.durableConfirmed).toBe(true);
    expect(rebased.data?.status).toBe('QUEUED');
    expect(rebased.data?.baseVersion).toBe(4);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(1);

    const newMutId = rebased.data!.clientMutationId;
    const accepted = await resolveConflictAcceptServerDurable(newMutId);
    expect(accepted.ok).toBe(true);
    expect(accepted.durableConfirmed).toBe(true);
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE)).toHaveLength(0);
    expect(getSyncDiagnostics().pendingCount).toBe(0);

    // 3) Legacy synchronous wrapper preserves Node backward compatibility
    const legacy = enqueueSyncMutation({
      entityType: 'TASK',
      operation: 'UPSERT',
      entityId: 'tsk-legacy-15',
      payload: { id: 'tsk-legacy-15', title: 'Legacy Compat' },
    });
    expect(legacy.clientMutationId).toBeTruthy();
    await new Promise((r) => setTimeout(r, 25));
    expect(mockIdb.getStoreSnapshot(STORE_SYNC_QUEUE).some((e) => e.entityId === 'tsk-legacy-15')).toBe(true);
    expect(localStorage.getItem(STATE_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(LKG_STORAGE_KEY)).toBeNull();
  });
});
