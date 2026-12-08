import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackendApp, type BackendAppInstance } from '../../server/app';
import type { ApiResponse, AuthLoginResult, OfflineSyncPullResult } from '../lib/apiContracts';
import {
  clearEphemeralVaultMemoryOnLock,
  getVaultKeyStatus,
  setNativeVaultMasterKey,
} from '../lib/cryptoVault';
import {
  enqueueOfflineSyncMutation,
  getInMemoryAuthToken,
  loginViaBackend,
  mergeServerPullIntoCentralState,
  setBackendBaseUrlForTests,
  setInMemoryAuthToken,
} from '../lib/backendClient';
import {
  LKG_STORAGE_KEY,
  STATE_STORAGE_KEY,
  getBridgeDiagnostics,
  handleNativeBridgeEventPayload,
  loadStateFromLocalStorage,
  requestNativeKeystoreRehydration,
  requestNativeLogoutCleanup,
  requestNativeStorageInfo,
  resetBridgeDiagnosticsForTests,
  saveAttachmentBlob,
  saveStateImmediately,
} from '../lib/offlineStorage';
import {
  SYNC_QUEUE_V2_KEY,
  computeBackoffDelayMs,
  enqueueAttachmentUpload,
  enqueueSyncMutation,
  getSyncDiagnostics,
  readSyncQueueV2,
  rebaseAndRetryMutation,
  recoverInterruptedSyncItems,
  resetSyncEngineForTests,
  resolveConflictAcceptServer,
  runCanonicalSyncCycle,
  clearSyncMemoryOnLogout,
} from '../lib/syncEngine';
import { createInitialSeedState } from '../data/seedData';
import type { DocumentRecord, OperationalRecord } from '../types/bqqu';
import { OfflineStatusIndicator, SaveStatusIndicator } from '../components/ui/PersistenceStatus';

// Minimal localStorage + window bridge shim for Node Vitest environment
const memoryStorage = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return memoryStorage.size;
    },
    clear() {
      memoryStorage.clear();
    },
    getItem(k: string) {
      return memoryStorage.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(memoryStorage.keys())[i] ?? null;
    },
    removeItem(k: string) {
      memoryStorage.delete(k);
    },
    setItem(k: string, v: string) {
      memoryStorage.set(k, v);
    },
  };
}

async function rawHttp<T>(
  baseUrl: string,
  route: string,
  options: RequestInit & { token?: string } = {}
): Promise<{ status: number; body: ApiResponse<T> }> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const body = (await res.json()) as ApiResponse<T>;
  return { status: res.status, body };
}

describe('Phase 5 — Android Container Hardening & Canonical Offline Synchronization Engine', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempUploadDir = '';
  let adminToken = '';
  let daToken = '';
  let supervisorToken = '';
  let caseOfficerToken = '';

  beforeAll(async () => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase5-uploads-'));
    instance = createBackendApp({
      dbPath: ':memory:',
      uploadDir: tempUploadDir,
    });
    await new Promise<void>((resolve) => {
      const server = instance.app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        (instance as unknown as { _httpServer: typeof server })._httpServer = server;
        resolve();
      });
    });

    setBackendBaseUrlForTests(baseUrl);

    // Claim admin + provision role passcodes
    const claim = await rawHttp<AuthLoginResult>(baseUrl, '/api/v1/auth/claim-first-run', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminPhase5#2026' }),
    });
    if (!claim.body.ok) throw new Error('Failed to claim admin for Phase 5 tests');
    adminToken = claim.body.data.token;

    for (const [uid, pass] of [
      ['usr-da-01', 'DaPhase5#2026'],
      ['usr-supervisor-01', 'SupPhase5#2026'],
      ['usr-case-01', 'CasePhase5#2026'],
    ] as const) {
      await rawHttp(baseUrl, `/api/v1/users/${uid}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ passcode: pass }),
      });
    }

    const daLogin = await rawHttp<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'DaPhase5#2026' }),
    });
    const supLogin = await rawHttp<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-supervisor-01', passcode: 'SupPhase5#2026' }),
    });
    const caseLogin = await rawHttp<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-case-01', passcode: 'CasePhase5#2026' }),
    });
    if (!daLogin.body.ok || !supLogin.body.ok || !caseLogin.body.ok) {
      throw new Error('Failed to authenticate test roles');
    }
    daToken = daLogin.body.data.token;
    supervisorToken = supLogin.body.data.token;
    caseOfficerToken = caseLogin.body.data.token;
  });

  afterAll(async () => {
    setBackendBaseUrlForTests(null);
    setInMemoryAuthToken(null, 0);
    const httpServer = (instance as unknown as { _httpServer?: { close: (cb: () => void) => void } })._httpServer;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    instance.close();
    if (tempUploadDir && fs.existsSync(tempUploadDir)) {
      fs.rmSync(tempUploadDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    localStorage.clear();
    resetSyncEngineForTests();
    resetBridgeDiagnosticsForTests();
    setBackendBaseUrlForTests(baseUrl);
    setInMemoryAuthToken(daToken, Date.now() + 3600_000);
  });

  it('1. Scenario: Airplane mode offline capture stays explicitly QUEUED (never server-accepted) and syncs cleanly on reconnect', async () => {
    const rec: OperationalRecord = {
      id: 'rec-p5-airplane-1',
      module: 'M01',
      referenceCode: 'M01-P5-AIR-01',
      title: 'Denkaka Nursery Irrigation Check',
      summary: 'Captured in airplane mode.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      quantity: 12,
      unit: 'plots',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const queued = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
    });
    expect(queued.status).toBe('QUEUED');

    // Sync attempt while offline must NOT discard or mark ACCEPTED
    const offlineRun = await runCanonicalSyncCycle({ isOnlineOverride: false });
    expect(offlineRun.executed).toBe(false);
    expect(offlineRun.skippedReason).toBe('OFFLINE');

    const diagOffline = getSyncDiagnostics();
    expect(diagOffline.queuedCount).toBe(1);
    expect(diagOffline.acceptedCount).toBe(0);

    // UI status badge must communicate Offline · Queued honestly, never "Accepted"
    const badgeHtml = renderToStaticMarkup(
      React.createElement(OfflineStatusIndicator, { isOnline: false, lastSavedAt: Date.now() })
    );
    expect(badgeHtml).toContain('Offline · Queued (1)');
    expect(badgeHtml).not.toContain('Accepted');

    // Reconnect and sync
    const onlineRun = await runCanonicalSyncCycle({ isOnlineOverride: true, includePull: false });
    expect(onlineRun.executed).toBe(true);
    expect(onlineRun.acceptedMutationIds).toContain(queued.clientMutationId);

    const diagOnline = getSyncDiagnostics();
    expect(diagOnline.queuedCount).toBe(0);
    expect(diagOnline.acceptedCount).toBe(1);
    expect(diagOnline.lastAcceptedAt).toBeTruthy();

    const saveCardHtml = renderToStaticMarkup(
      React.createElement(SaveStatusIndicator, { lastSavedAt: Date.now(), saveRevision: 2, isOnline: true })
    );
    expect(saveCardHtml).toContain('Server Accepted');
  });

  it('2. Scenario: Intermittent/slow timeout transitions entries to RETRY_REQUIRED with exponential backoff and recovers', async () => {
    expect(computeBackoffDelayMs(1)).toBe(2000);
    expect(computeBackoffDelayMs(2)).toBe(5000);
    expect(computeBackoffDelayMs(3)).toBe(15000);
    expect(computeBackoffDelayMs(4)).toBe(45000);
    expect(computeBackoffDelayMs(5)).toBe(120000);

    const rec: OperationalRecord = {
      id: 'rec-p5-timeout-1',
      module: 'M01',
      referenceCode: 'M01-P5-TMO-01',
      title: 'Slow Edge Network Test',
      summary: 'Simulates abort timeout.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const mut = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
    });

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockRejectedValueOnce(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));

      const failedCycle = await runCanonicalSyncCycle({ includePull: false, timeoutMs: 25 });
      expect(failedCycle.retryRequiredMutationIds).toEqual([mut.clientMutationId]);

      const entry = readSyncQueueV2().find((e) => e.clientMutationId === mut.clientMutationId)!;
      expect(entry.status).toBe('RETRY_REQUIRED');
      expect(entry.retryCount).toBe(1);
      expect(entry.nextRetryAt).toBeGreaterThan(Date.now());
      expect(entry.errorCode).toBe('TIMEOUT');

      // Non-forced cycle inside backoff cooldown respects nextRetryAt
      globalThis.fetch = originalFetch;
      const skippedCooldown = await runCanonicalSyncCycle({ forceRetry: false, includePull: false });
      expect(skippedCooldown.acceptedMutationIds).toEqual([]);

      // Forced manual retry ("Sync Now") bypasses cooldown and succeeds cleanly
      const recovered = await runCanonicalSyncCycle({ forceRetry: true, includePull: false });
      expect(recovered.acceptedMutationIds).toEqual([mut.clientMutationId]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('3. Scenario: App termination mid-sync (crash recovery from SYNCING) & single-flight idempotency', async () => {
    const crashedId = 'mut-crashed-inflight-1';
    const crashedRec: OperationalRecord = {
      id: 'rec-p5-crash-1',
      module: 'M01',
      referenceCode: 'M01-P5-CRASH-01',
      title: 'Interrupted Mid-Flight Record',
      summary: 'Simulates OS kill during SYNCING.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now() - 5000,
      updatedAt: Date.now() - 5000,
    };

    localStorage.setItem(
      SYNC_QUEUE_V2_KEY,
      JSON.stringify([
        {
          clientMutationId: crashedId,
          idempotencyKey: `idem-${crashedId}`,
          entityType: 'RECORD',
          operation: 'UPSERT',
          entityId: crashedRec.id,
          status: 'SYNCING',
          payload: crashedRec,
          confidential: false,
          payloadVersion: 6,
          createdAt: crashedRec.createdAt,
          retryCount: 0,
        },
      ])
    );

    const recoveredCount = recoverInterruptedSyncItems();
    expect(recoveredCount).toBe(1);
    const recoveredEntry = readSyncQueueV2().find((e) => e.clientMutationId === crashedId)!;
    expect(recoveredEntry.status).toBe('QUEUED');
    expect(recoveredEntry.idempotencyKey).toBe(`idem-${crashedId}`);

    // Invoke two overlapping sync calls simultaneously; single-flight mutex returns identical result with 0 duplicates
    const [r1, r2] = await Promise.all([
      runCanonicalSyncCycle({ includePull: false }),
      runCanonicalSyncCycle({ includePull: false }),
    ]);
    expect(r1.acceptedMutationIds).toEqual([crashedId]);
    expect(r2.acceptedMutationIds).toEqual([crashedId]);

    const dbCount = instance.db
      .prepare(`SELECT COUNT(*) AS cnt FROM implementation_records WHERE id = ?`)
      .get(crashedRec.id) as { cnt: number };
    expect(dbCount.cnt).toBe(1);
  });

  it('4. Scenario: Revision conflict (VERSION_CONFLICT) detection & Accept Server / Rebase & Retry resolution', async () => {
    const sharedId = 'rec-p5-conflict-1';
    const t0 = Date.now();
    const initialRec: OperationalRecord = {
      id: sharedId,
      module: 'M01',
      referenceCode: 'M01-P5-CONF-01',
      title: 'Initial Shared Observation',
      summary: 'v1 server baseline',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      quantity: 10,
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: t0,
      updatedAt: t0,
    };

    // Initial upload by DA -> capture authoritative server updatedAt
    const initRes = await rawHttp<OperationalRecord>(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify(initialRec),
    });
    if (!initRes.body.ok) throw new Error('Initial record create failed');
    const initialServerUpdatedAt = initRes.body.data.updatedAt;

    // Ensure distinct millisecond timestamp for Supervisor remote edit
    await new Promise((r) => setTimeout(r, 15));

    // Supervisor updates the same record remotely -> server timestamp advances
    const supRes = await rawHttp<OperationalRecord>(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({
        ...initialRec,
        title: 'Supervisor Authoritative Edit',
        quantity: 25,
      }),
    });
    if (!supRes.body.ok) throw new Error('Supervisor update failed');
    const supervisorServerUpdatedAt = supRes.body.data.updatedAt;
    expect(supervisorServerUpdatedAt).toBeGreaterThan(initialServerUpdatedAt);

    // Offline DA queues an edit carrying stale baseUpdatedAt = initialServerUpdatedAt
    const staleMut = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: sharedId,
      baseVersion: 1,
      baseUpdatedAt: initialServerUpdatedAt,
      payload: {
        ...initialRec,
        title: 'Offline DA Stale Overwrite',
        quantity: 14,
        updatedAt: initialServerUpdatedAt + 5,
      },
    });

    const conflictRun = await runCanonicalSyncCycle({ includePull: false });
    expect(conflictRun.conflictedMutationIds).toEqual([staleMut.clientMutationId]);

    const item = readSyncQueueV2().find((e) => e.clientMutationId === staleMut.clientMutationId)!;
    expect(item.status).toBe('CONFLICT');
    expect(item.conflictKind).toBe('VERSION_CONFLICT');
    expect(item.serverSnapshot).toBeTruthy();
    expect((item.serverSnapshot as { title?: string }).title).toBe('Supervisor Authoritative Edit');

    // Resolution Path A: Rebase & Retry against latest server version/updatedAt succeeds cleanly
    const rebased = rebaseAndRetryMutation(staleMut.clientMutationId)!;
    expect(rebased.status).toBe('QUEUED');
    expect(rebased.baseUpdatedAt).toBe(supervisorServerUpdatedAt);
    const retryRun = await runCanonicalSyncCycle({ includePull: false });
    expect(retryRun.acceptedMutationIds).toEqual([rebased.clientMutationId]);

    // Resolution Path B: Accept Server Snapshot removes conflict cleanly and returns authoritative snapshot
    const conflict2 = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: sharedId,
      baseUpdatedAt: t0, // deliberately stale again
      payload: { ...initialRec, title: 'Another Stale Edit', updatedAt: t0 + 6000 },
    });
    await runCanonicalSyncCycle({ includePull: false });
    const acceptedSnap = resolveConflictAcceptServer(conflict2.clientMutationId);
    expect(acceptedSnap?.serverSnapshot).toBeTruthy();
    expect(readSyncQueueV2().some((e) => e.clientMutationId === conflict2.clientMutationId)).toBe(false);
  });

  it('5. Scenario: Server-deleted record transition triggers SERVER_DELETED conflict cleanly', async () => {
    const delId = 'rec-p5-deleted-server';
    const rec: OperationalRecord = {
      id: delId,
      module: 'M01',
      referenceCode: 'M01-P5-DEL-01',
      title: 'Record Deleted Remotely',
      summary: 'To be deleted on server',
      status: 'DRAFT',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await rawHttp(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify(rec),
    });
    await rawHttp(baseUrl, `/api/v1/records/${delId}`, {
      method: 'DELETE',
      token: adminToken,
    });

    const staleTrans = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'TRANSITION',
      entityId: delId,
      baseUpdatedAt: rec.updatedAt,
      payload: { status: 'SUBMITTED' },
    });

    const res = await runCanonicalSyncCycle({ includePull: false });
    expect(res.conflictedMutationIds).toEqual([staleTrans.clientMutationId]);
    const entry = readSyncQueueV2().find((e) => e.clientMutationId === staleTrans.clientMutationId)!;
    expect(entry.status).toBe('CONFLICT');
    expect(entry.conflictKind).toBe('SERVER_DELETED');
  });

  it('6. Scenario: Expired session credentials (401) & permission revocation / out-of-scope (403) preserve local data', async () => {
    // Issue short-lived token that expires immediately
    const shortLogin = await rawHttp<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'DaPhase5#2026', ttlMs: 1 }),
    });
    if (!shortLogin.body.ok) throw new Error('Short TTL login failed');
    await new Promise((r) => setTimeout(r, 15));

    setInMemoryAuthToken(shortLogin.body.data.token, Date.now() + 60_000);
    const validRec: OperationalRecord = {
      id: 'rec-p5-authexp-1',
      module: 'M01',
      referenceCode: 'M01-P5-AUTH-01',
      title: 'Survives 401 Session Expiry',
      summary: 'Should remain queued safely.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const authMut = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: validRec.id,
      payload: validRec as unknown as Record<string, unknown>,
    });

    const expRes = await runCanonicalSyncCycle({ includePull: false });
    expect(expRes.authExpired).toBe(true);
    expect(getInMemoryAuthToken()).toBeNull();
    const after401 = readSyncQueueV2().find((e) => e.clientMutationId === authMut.clientMutationId)!;
    expect(after401.status).toBe('RETRY_REQUIRED');
    expect(after401.conflictKind).toBe('AUTH_EXPIRED');

    // Re-authenticate via backendClient login -> sync finishes cleanly
    const reAuth = await loginViaBackend('usr-da-01', 'DaPhase5#2026');
    expect(reAuth?.ok).toBe(true);
    const recovered = await runCanonicalSyncCycle({ forceRetry: true, includePull: false });
    expect(recovered.acceptedMutationIds).toEqual([authMut.clientMutationId]);

    // Permission / scope violation -> REJECTED with actionable SCOPE_VIOLATION error
    const lumeMut = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-p5-lume-denied',
      payload: {
        ...validRec,
        id: 'rec-p5-lume-denied',
        referenceCode: 'M01-P5-LUME-01',
        locationId: 'loc-wr-lume',
      },
    });
    const scopeRes = await runCanonicalSyncCycle({ includePull: false });
    expect(scopeRes.rejectedMutationIds).toEqual([lumeMut.clientMutationId]);
    const rejEntry = readSyncQueueV2().find((e) => e.clientMutationId === lumeMut.clientMutationId)!;
    expect(rejEntry.status).toBe('REJECTED');
    expect(rejEntry.conflictKind).toBe('SCOPE_VIOLATION');
  });

  it('7. Scenario: Ordered dependency chain & evidence attachment deduplication + tampered checksum rejection', async () => {
    const docId = 'doc-p5-parent-1';
    const doc: DocumentRecord = {
      id: docId,
      docCode: 'BQQU-P5-DOC-01',
      title: 'Field Verification Dossier',
      summary: 'Offline dossier with photo evidence.',
      templateType: 'FIELD_REPORT',
      module: 'M01',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      confidentiality: 'PUBLIC_INTERNAL',
      status: 'SAVED',
      content: 'Verified plot boundary offline.',
      currentVersion: 1,
      versions: [],
      attachments: [],
      recipients: [],
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const docMut = enqueueSyncMutation({
      entityType: 'DOCUMENT',
      operation: 'UPSERT',
      entityId: docId,
      payload: doc as unknown as Record<string, unknown>,
    });

    const dataUrl = `data:text/plain;base64,${Buffer.from('BQQU Phase 5 Verified Field Evidence', 'utf8').toString('base64')}`;
    const attId = 'att-p5-dedup-01';
    const savedBlob = await saveAttachmentBlob({
      id: attId,
      docId,
      fileName: 'field-evidence.txt',
      mimeType: 'text/plain',
      sizeBytes: 36,
      dataUrl,
      confidential: false,
    });

    const attMut = enqueueAttachmentUpload(
      {
        id: attId,
        entityType: 'DOCUMENT',
        entityId: docId,
        module: 'M01',
        locationId: 'loc-kb-denkaka',
        fileName: 'field-evidence.txt',
        mimeType: 'text/plain',
        sizeBytes: 36,
        checksum: savedBlob.checksum,
        confidentiality: 'PUBLIC_INTERNAL',
        source: 'CAMERA_CAPTURE',
      },
      docMut.clientMutationId
    );

    const run1 = await runCanonicalSyncCycle({ includePull: false });
    expect(run1.acceptedMutationIds).toEqual(
      expect.arrayContaining([docMut.clientMutationId, attMut.clientMutationId])
    );

    // Repeating attachment upload with same id & checksum must NOT duplicate rows
    const dupRes = await rawHttp<{ id: string }>(baseUrl, '/api/v1/attachments', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        id: attId,
        entityType: 'DOCUMENT',
        entityId: docId,
        module: 'M01',
        locationId: 'loc-kb-denkaka',
        fileName: 'field-evidence.txt',
        mimeType: 'text/plain',
        contentDataUrl: dataUrl,
        expectedChecksum: savedBlob.checksum,
        confidentiality: 'PUBLIC_INTERNAL',
        source: 'CAMERA_CAPTURE',
      }),
    });
    expect(dupRes.status).toBe(201);
    const attRows = instance.db
      .prepare(`SELECT COUNT(*) AS cnt FROM evidence_attachments WHERE entity_id = ?`)
      .get(docId) as { cnt: number };
    expect(attRows.cnt).toBe(1);

    // Different attachment ID with identical checksum/content for same entity ALSO deduplicates
    await rawHttp<{ id: string }>(baseUrl, '/api/v1/attachments', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        id: 'att-p5-dedup-02-diff-id',
        entityType: 'DOCUMENT',
        entityId: docId,
        module: 'M01',
        locationId: 'loc-kb-denkaka',
        fileName: 'field-evidence-copy.txt',
        mimeType: 'text/plain',
        contentDataUrl: dataUrl,
        confidentiality: 'PUBLIC_INTERNAL',
        source: 'UPLOAD',
      }),
    });
    const attRowsAfter = instance.db
      .prepare(`SELECT COUNT(*) AS cnt FROM evidence_attachments WHERE entity_id = ?`)
      .get(docId) as { cnt: number };
    expect(attRowsAfter.cnt).toBe(1);

    // Corrupt/tampered local attachment checksum rejected locally before upload
    const corruptAtt = enqueueAttachmentUpload({
      id: attId,
      entityType: 'DOCUMENT',
      entityId: docId,
      module: 'M01',
      locationId: 'loc-kb-denkaka',
      fileName: 'corrupt.txt',
      mimeType: 'text/plain',
      sizeBytes: 36,
      checksum: 'f'.repeat(64),
      confidentiality: 'PUBLIC_INTERNAL',
      source: 'UPLOAD',
    });
    const corruptRun = await runCanonicalSyncCycle({ includePull: false });
    expect(corruptRun.rejectedMutationIds).toContain(corruptAtt.clientMutationId);
  });

  it('8. Scenario: Storage pressure pruning + device restart native LKG recovery + mergeServerPull protection', async () => {
    const seed = createInitialSeedState();
    const saved = saveStateImmediately(seed);
    expect(saved.ok).toBe(true);

    // Corrupt primary state key -> loadStateFromLocalStorage recovers from LKG
    localStorage.setItem(STATE_STORAGE_KEY, '{corrupted_json_truncated');
    const recovered = loadStateFromLocalStorage(seed);
    expect(recovered.locations.length).toBeGreaterThanOrEqual(seed.locations.length);
    expect(getBridgeDiagnostics().recoveredFromLkg).toBe(true);

    // Simulate Expo device restart reconciliation where native revision is higher than WebView local revision
    const newerNativeState = { ...seed, saveRevision: saved.revision + 5, lastSavedAt: Date.now() + 5000 };
    let restoredRev = 0;
    handleNativeBridgeEventPayload(
      {
        type: 'BQQU_NATIVE_INIT',
        state: JSON.stringify(newerNativeState),
        vaultMasterKey: 'ExpoKeystoreSecretMaterial#2026!',
        vaultKeyEpoch: 3,
      },
      () => recovered,
      (st) => {
        restoredRev = st.saveRevision || 0;
      },
      seed
    );
    expect(restoredRev).toBe(saved.revision + 5);
    expect(getVaultKeyStatus().backing).toBe('ANDROID_KEYSTORE_SECURESTORE');

    // Protect unaccepted pending local V2 edits during server pull merge
    const localPendingRec: OperationalRecord = {
      id: 'rec-p5-unpushed-local',
      module: 'M01',
      referenceCode: 'M01-UNPUSHED-99',
      title: 'Unpushed Local Field Record',
      summary: 'Must not be overwritten on server pull.',
      status: 'DRAFT',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: localPendingRec.id,
      payload: localPendingRec as unknown as Record<string, unknown>,
    });

    const pullRes = await rawHttp<OfflineSyncPullResult>(baseUrl, '/api/v1/sync/pull', {
      token: daToken,
    });
    if (!pullRes.body.ok) throw new Error('Pull failed');
    const merged = mergeServerPullIntoCentralState(
      { ...seed, records: [localPendingRec, ...seed.records] },
      pullRes.body.data
    );
    expect(merged.records.some((r) => r.id === localPendingRec.id)).toBe(true);

    // Verify storage pressure pruning: simulate QuotaExceededError on first write preserving pending unaccepted items
    const origSetItem = localStorage.setItem.bind(localStorage);
    let threwOnce = false;
    localStorage.setItem = ((k: string, v: string) => {
      if (k === SYNC_QUEUE_V2_KEY && !threwOnce) {
        threwOnce = true;
        throw new Error('QuotaExceededError');
      }
      origSetItem(k, v);
    }) as typeof localStorage.setItem;

    try {
      const m2 = enqueueSyncMutation({
        entityType: 'RECORD',
        operation: 'UPSERT',
        entityId: 'rec-p5-quota-survive',
        payload: { ...localPendingRec, id: 'rec-p5-quota-survive' },
      });
      expect(readSyncQueueV2().some((e) => e.clientMutationId === m2.clientMutationId)).toBe(true);
    } finally {
      localStorage.setItem = origSetItem;
      enqueueOfflineSyncMutation({
        clientMutationId: 'compat-check',
        entityType: 'RECORD',
        operation: 'UPSERT',
        entityId: 'compat-check',
        clientTimestamp: Date.now(),
        payload: {},
      });
    }
  });

  it('9. Scenario: Confidential M15 queue zero-plaintext storage + logout cleanup + Expo native security invariants', async () => {
    setNativeVaultMasterKey('Phase5TestKeystoreSecret#2026!!', 4);
    setInMemoryAuthToken(caseOfficerToken, Date.now() + 3600_000);

    const secretTitle = 'TOP SECRET GRIEVANCE WITNESS NAME ABC-999';
    const secretSummary = 'Protected confidential complaint details for Phase 5';
    const m15Mut = enqueueSyncMutation({
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: 'rec-p5-m15-secret',
      payload: {
        id: 'rec-p5-m15-secret',
        module: 'M15',
        referenceCode: 'M15-P5-001',
        title: secretTitle,
        summary: secretSummary,
        status: 'SUBMITTED',
        confidentiality: 'CONFIDENTIAL_M15',
        locationId: 'loc-wr-adaa',
        reportingPeriod: '2026-Q4',
        organizationUnitId: 'org-oromia-bqqu',
        createdByUserId: 'usr-case-01',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    });

    // Wait briefly for async AES-GCM encryption to seal encryptedPayload on disk
    await new Promise((r) => setTimeout(r, 80));

    const rawQueue = localStorage.getItem(SYNC_QUEUE_V2_KEY) || '';
    expect(rawQueue).not.toContain(secretTitle);
    expect(rawQueue).not.toContain(secretSummary);
    const storedItem = readSyncQueueV2().find((e) => e.clientMutationId === m15Mut.clientMutationId)!;
    expect(storedItem.confidential).toBe(true);
    expect(storedItem.encryptedPayload).toContain('AES-GCM-256');

    // Sync delivers decrypted confidential record server-side cleanly
    const syncRes = await runCanonicalSyncCycle({ includePull: false });
    expect(syncRes.acceptedMutationIds).toContain(m15Mut.clientMutationId);

    // Lock / Logout cleanup scrubs in-memory Keystore key & sync buffers cleanly
    clearEphemeralVaultMemoryOnLock();
    clearSyncMemoryOnLogout();
    setInMemoryAuthToken(null, 0);
    expect(getVaultKeyStatus().backing).not.toBe('ANDROID_KEYSTORE_SECURESTORE');

    // Non-Expo environment defaults safely on native RPC helpers
    expect(await requestNativeKeystoreRehydration()).toBe(false);
    expect(await requestNativeLogoutCleanup()).toEqual({ ok: false, clearedCacheFiles: 0 });
    expect((await requestNativeStorageInfo()).available).toBe(false);

    // Static verification of Android Expo container security hardening
    const repoRoot = path.resolve(process.cwd());
    const expoAppJson = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'android-expo', 'app.json'), 'utf8')
    ) as { expo: { android: { allowBackup?: boolean } } };
    expect(expoAppJson.expo.android.allowBackup).toBe(false);

    const expoAppTsx = fs.readFileSync(path.join(repoRoot, 'android-expo', 'App.tsx'), 'utf8');
    expect(expoAppTsx).toContain('isAllowedWebViewUrl');
    expect(expoAppTsx).toContain('mixedContentMode="never"');
    expect(expoAppTsx).toContain('allowFileAccess={false}');
    expect(expoAppTsx).toContain('allowUniversalAccessFromFileURLs={false}');
    expect(expoAppTsx).toContain("originWhitelist={['https://bqqu.local', 'about:blank']}");
    expect(expoAppTsx).toContain("from 'expo-sqlite'");
    expect(expoAppTsx).toContain('BQQU_LOGOUT_CLEANUP');
    expect(expoAppTsx).toContain('BQQU_KEYSTORE_GET');
    expect(expoAppTsx).toContain('BQQU_STORAGE_INFO');
  });
});
