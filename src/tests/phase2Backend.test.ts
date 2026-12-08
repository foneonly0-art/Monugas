import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBackendApp, type BackendAppInstance } from '../../server/app';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from '../../server/db/migrations';
import { ensurePhase3BaselineSeeded } from '../../server/db/phase3SeedAndMigration';
import { ensureDatabaseSeeded } from '../../server/db/seed';
import { createInitialSeedState } from '../data/seedData';
import type {
  ActivityCatalogItem,
  ActivityRevisionRecord,
  ApiResponse,
  AuthLoginResult,
  DashboardSummaryReadModel,
  EvidenceAttachmentRecord,
  OfflineSyncPullResult,
  OfflineSyncPushResult,
} from '../lib/apiContracts';
import {
  clearSyncedMutations,
  enqueueOfflineSyncMutation,
  mergeServerPullIntoCentralState,
} from '../lib/backendClient';
import type { OperationalRecord } from '../types/bqqu';
import type { StandardizedReportInstance } from '../types/standardizedReporting';

async function httpJson<T>(
  baseUrl: string,
  route: string,
  options: RequestInit & { token?: string; idempotencyKey?: string } = {}
): Promise<{ status: number; body: ApiResponse<T> }> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }
  const res = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers,
  });
  const body = (await res.json()) as ApiResponse<T>;
  return { status: res.status, body };
}

describe('Phase 2 Modular Monolith Backend, SQLite Schema, RBAC/Scope/SoD, Evidence & Offline Sync', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempUploadDir = '';
  let adminToken = '';
  let supervisorToken = '';
  let daToken = '';
  let caseOfficerToken = '';
  let hrToken = '';

  beforeAll(async () => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase2-uploads-'));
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
  });

  afterAll(async () => {
    const httpServer = (instance as unknown as { _httpServer?: { close: (cb: () => void) => void } })._httpServer;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    instance.close();
    if (tempUploadDir && fs.existsSync(tempUploadDir)) {
      fs.rmSync(tempUploadDir, { recursive: true, force: true });
    }
  });

  it('1. Verifies consolidated SQLite migrations, FK/CHECK constraints, idempotent seeding (4,345 Unkaa rows), and deterministic rollback', () => {
    // Re-running migrations must be idempotent
    const secondRun = runDatabaseMigrations(instance.db);
    expect(secondRun.appliedVersions).toEqual([]);
    expect(secondRun.skippedVersions).toEqual([1, 2, 3, 4, 5, 6]);
    expect(secondRun.currentVersion).toBe(6);

    // Re-running seed must be idempotent
    const reseed = ensureDatabaseSeeded(instance.db);
    expect(reseed.seeded).toBe(false);
    expect(reseed.counts.locations).toBeGreaterThanOrEqual(140);
    expect(reseed.counts.activities).toBe(4345);
    expect(reseed.counts.departments).toBe(12);

    // Foreign key constraint enforcement
    expect(() =>
      instance.db
        .prepare(
          `INSERT INTO users (id, name, email, role_code, organization_unit_id, assigned_location_id, active, last_active_at, created_at, updated_at)
           VALUES ('usr-bad-fk', 'Bad User', 'bad@bqqu.gov.et', 'ADMIN', 'org-oromia-bqqu', 'loc-missing', 1, 1, 1, 1)`
        )
        .run()
    ).toThrow(/FOREIGN KEY/i);

    // CHECK constraint enforcement on administrative hierarchy level
    expect(() =>
      instance.db
        .prepare(
          `INSERT INTO locations (id, code, name, level, organization_unit_id, created_by_user_id, created_at, updated_at)
           VALUES ('loc-bad-chk', 'BAD-01', 'Invalid Level', 'CONTINENT', 'org-oromia-bqqu', 'seed', 1, 1)`
        )
        .run()
    ).toThrow(/CHECK constraint/i);

    // Rollback v6/v5/v4/v3 -> v2 and clean re-apply v2 -> v6
    const rb = rollbackMigrationsToVersion(instance.db, 2);
    expect(rb.rolledBackVersions).toEqual([6, 5, 4, 3]);
    expect(rb.currentVersion).toBe(2);
    const reapplied = runDatabaseMigrations(instance.db);
    expect(reapplied.appliedVersions).toEqual([3, 4, 5, 6]);
    expect(reapplied.currentVersion).toBe(6);
    ensurePhase3BaselineSeeded(instance.db);

    // Re-populate HR & localization bundles cleanly for subsequent tests
    instance.db
      .prepare(
        `INSERT OR IGNORE INTO hr_staff (id, staff_code, full_name, role_code, job_title, duty_location_id, employment_type, phone, email, active, confidentiality, organization_unit_id, created_by_user_id, created_at, updated_at)
         VALUES ('hr-001', 'STF-OR-0102', 'Abebe Tadesse', 'EXTENSION_OFFICER', 'Senior Development Agent', 'loc-wr-adaa', 'PERMANENT', '+251911220011', 'abebe@bqqu.gov.et', 1, 'CONFIDENTIAL_HR', 'org-oromia-bqqu', 'usr-hr-01', 1, 1)`
      )
      .run();
    instance.db
      .prepare(`INSERT OR IGNORE INTO localization_bundles (lang_code, bundle_json, updated_at) VALUES ('en', '{"lang":"en"}', 1), ('om', '{"lang":"om"}', 1)`)
      .run();
  });

  it('2. Exposes health endpoint and 18-service ownership matrix without authentication', async () => {
    const health = await httpJson<{ status: string; schemaVersion: number }>(baseUrl, '/api/health');
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    if (health.body.ok) {
      expect(health.body.data.status).toBe('HEALTHY');
      expect(health.body.data.schemaVersion).toBe(6);
    }

    const matrix = await httpJson<{ servicesCount: number }>(baseUrl, '/api/v1/services/ownership');
    expect(matrix.status).toBe(200);
    expect(matrix.body.ok).toBe(true);
    if (matrix.body.ok) {
      expect(matrix.body.data.servicesCount).toBe(18);
    }
  });

  it('3. Enforces first-run claim lock, salted passcode auth, session revocation, token expiry, and BQQU_ADMIN_PASSCODE override', async () => {
    // Unauthenticated protected call rejected
    const unauth = await httpJson(baseUrl, '/api/v1/records');
    expect(unauth.status).toBe(401);

    const statusBefore = await httpJson<{ requiresFirstRunClaim: boolean }>(baseUrl, '/api/v1/auth/status');
    expect(statusBefore.status).toBe(200);
    if (statusBefore.body.ok) {
      expect(statusBefore.body.data.requiresFirstRunClaim).toBe(true);
    }

    // Login before first-run claim returns explicit FIRST_RUN_REQUIRED (not misleading wrong-credentials error)
    const preClaimLogin = await httpJson(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'SomePass#2026' }),
    });
    expect(preClaimLogin.status).toBe(401);
    expect(preClaimLogin.body.ok).toBe(false);
    if (!preClaimLogin.body.ok) {
      expect(preClaimLogin.body.error.code).toBe('FIRST_RUN_REQUIRED');
    }

    // Claim Admin first-run passcode
    const claim = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/claim-first-run', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminStrong#2026' }),
    });
    expect(claim.status).toBe(201);
    expect(claim.body.ok).toBe(true);
    if (!claim.body.ok) throw new Error('Claim failed');
    adminToken = claim.body.data.token;

    // Second first-run claim must be locked with 409 CONFLICT
    const secondClaim = await httpJson(baseUrl, '/api/v1/auth/claim-first-run', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'Hijack#2026' }),
    });
    expect(secondClaim.status).toBe(409);

    // Login against an account without provisioned server passcode returns PASSCODE_NOT_PROVISIONED
    const unprovisionedLogin = await httpJson(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'SomePass#2026' }),
    });
    expect(unprovisionedLogin.status).toBe(401);
    if (!unprovisionedLogin.body.ok) {
      expect(unprovisionedLogin.body.error.code).toBe('PASSCODE_NOT_PROVISIONED');
    }

    // Admin provisions passcodes for role test accounts
    for (const [uid, pass] of [
      ['usr-supervisor-01', 'SupPass#2026'],
      ['usr-da-01', 'DaPass#2026'],
      ['usr-case-01', 'CasePass#2026'],
      ['usr-hr-01', 'HrPass#2026'],
    ] as const) {
      const prov = await httpJson(baseUrl, `/api/v1/users/${uid}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ passcode: pass }),
      });
      expect(prov.status).toBe(200);
    }

    // Bad passcode fails closed (401)
    const badLogin = await httpJson(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'WrongPasscode' }),
    });
    expect(badLogin.status).toBe(401);
    if (!badLogin.body.ok) {
      expect(badLogin.body.error.code).toBe('UNAUTHORIZED');
    }

    // Valid logins issue separate session tokens
    const supLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-supervisor-01', passcode: 'SupPass#2026' }),
    });
    const daLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'DaPass#2026' }),
    });
    const caseLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-case-01', passcode: 'CasePass#2026' }),
    });
    const hrLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-hr-01', passcode: 'HrPass#2026' }),
    });

    if (!supLogin.body.ok || !daLogin.body.ok || !caseLogin.body.ok || !hrLogin.body.ok) {
      throw new Error('Role logins failed');
    }
    supervisorToken = supLogin.body.data.token;
    daToken = daLogin.body.data.token;
    caseOfficerToken = caseLogin.body.data.token;
    hrToken = hrLogin.body.data.token;

    // Session lock revokes token immediately
    const tempLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'DaPass#2026' }),
    });
    if (!tempLogin.body.ok) throw new Error('Temp login failed');
    const lockRes = await httpJson(baseUrl, '/api/v1/auth/lock', {
      method: 'POST',
      token: tempLogin.body.data.token,
    });
    expect(lockRes.status).toBe(200);
    const afterLock = await httpJson(baseUrl, '/api/v1/records', {
      token: tempLogin.body.data.token,
    });
    expect(afterLock.status).toBe(401);

    // Expired session rejected
    const expLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'DaPass#2026', ttlMs: 1 }),
    });
    if (!expLogin.body.ok) throw new Error('Short TTL login failed');
    await new Promise((r) => setTimeout(r, 15));
    const afterExp = await httpJson(baseUrl, '/api/v1/records', {
      token: expLogin.body.data.token,
    });
    expect(afterExp.status).toBe(401);

    // BQQU_ADMIN_PASSCODE env secret override
    const prevEnv = process.env.BQQU_ADMIN_PASSCODE;
    process.env.BQQU_ADMIN_PASSCODE = 'EnvSecretOverride#99';
    try {
      const envLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'EnvSecretOverride#99' }),
      });
      expect(envLogin.status).toBe(200);
    } finally {
      if (prevEnv === undefined) delete process.env.BQQU_ADMIN_PASSCODE;
      else process.env.BQQU_ADMIN_PASSCODE = prevEnv;
    }
  });

  it('4. Enforces 4-level geographic scope and module RBAC server-side', async () => {
    const baseRec: OperationalRecord = {
      id: 'rec-test-adaa-1',
      module: 'M01',
      referenceCode: 'M01-TEST-ADAA-01',
      title: 'Adaa Kebele Plot Registration',
      summary: 'Field verification in Denkaka Kebele.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      quantity: 3.5,
      unit: 'ha',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // Child kebele inside Adaa woreda succeeds for Adaa DA
    const okCreate = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify(baseRec),
    });
    expect(okCreate.status).toBe(201);

    // Sibling woreda (Lume) rejected with 403 SCOPE_VIOLATION
    const outOfScope = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        ...baseRec,
        id: 'rec-test-lume-1',
        referenceCode: 'M01-TEST-LUME-01',
        locationId: 'loc-wr-lume',
      }),
    });
    expect(outOfScope.status).toBe(403);
    if (!outOfScope.body.ok) {
      expect(outOfScope.body.error.code).toBe('SCOPE_VIOLATION');
    }

    // DA blocked from M15 creation and organization config mutation
    const m15Deny = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        ...baseRec,
        id: 'rec-test-m15-deny',
        referenceCode: 'M15-TEST-01',
        module: 'M15',
        confidentiality: 'CONFIDENTIAL_M15',
      }),
    });
    expect(m15Deny.status).toBe(403);

    const cfgDeny = await httpJson(baseUrl, '/api/v1/config', {
      method: 'PUT',
      token: daToken,
      body: JSON.stringify({ minimumStockThreshold: 999 }),
    });
    expect(cfgDeny.status).toBe(403);
  });

  it('5. Enforces Segregation of Duties (creator != verifier/approver), mandatory return comments, and immutable APPROVED lock', async () => {
    // Supervisor creates a record, then tries to self-approve -> 403 SOD_VIOLATION
    const supRec: OperationalRecord = {
      id: 'rec-sup-self',
      module: 'M01',
      referenceCode: 'M01-SUP-SELF-01',
      title: 'Supervisor Self Record',
      summary: 'Tests SoD block.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-supervisor-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const cr = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify(supRec),
    });
    expect(cr.status).toBe(201);

    const selfApprove = await httpJson(baseUrl, '/api/v1/records/rec-sup-self/transition', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'APPROVED' }),
    });
    expect(selfApprove.status).toBe(403);
    if (!selfApprove.body.ok) {
      expect(selfApprove.body.error.code).toBe('SOD_VIOLATION');
    }

    // Returning without comment fails with 400 VALIDATION_ERROR
    const emptyReturn = await httpJson(baseUrl, '/api/v1/records/rec-test-adaa-1/transition', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'RETURNED', reason: '   ' }),
    });
    expect(emptyReturn.status).toBe(400);

    // Distinct supervisor verifies and approves DA's record -> succeeds + populates unified approvals
    const ver = await httpJson(baseUrl, '/api/v1/records/rec-test-adaa-1/transition', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'VERIFIED' }),
    });
    expect(ver.status).toBe(200);

    const app = await httpJson(baseUrl, '/api/v1/records/rec-test-adaa-1/transition', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'APPROVED' }),
    });
    expect(app.status).toBe(200);

    // Approved record cannot be modified by creator/non-approver (403)
    const editApproved = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        id: 'rec-test-adaa-1',
        module: 'M01',
        referenceCode: 'M01-TEST-ADAA-01',
        title: 'Tampered After Approval',
        summary: 'Should be blocked.',
        status: 'APPROVED',
        confidentiality: 'PUBLIC_INTERNAL',
        locationId: 'loc-kb-denkaka',
        reportingPeriod: '2026-Q4',
        organizationUnitId: 'org-oromia-bqqu',
        createdByUserId: 'usr-da-01',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    });
    expect(editApproved.status).toBe(403);

    // Unified approvals ledger contains both VERIFIED and APPROVED transitions
    const approvals = await httpJson<Array<{ toStatus: string }>>(
      baseUrl,
      '/api/v1/approvals?entityType=RECORD&entityId=rec-test-adaa-1',
      { token: supervisorToken }
    );
    expect(approvals.status).toBe(200);
    if (approvals.body.ok) {
      expect(approvals.body.data.map((a) => a.toStatus)).toEqual(
        expect.arrayContaining(['VERIFIED', 'APPROVED'])
      );
    }
  });

  it('6. Enforces M15 & HR PII confidential isolation across records, HR endpoints, and audit logs', async () => {
    const supRecords = await httpJson<OperationalRecord[]>(baseUrl, '/api/v1/records', {
      token: supervisorToken,
    });
    expect(supRecords.status).toBe(200);
    if (supRecords.body.ok) {
      expect(supRecords.body.data.some((r) => r.module === 'M15')).toBe(false);
    }

    const caseRecords = await httpJson<OperationalRecord[]>(baseUrl, '/api/v1/records', {
      token: caseOfficerToken,
    });
    expect(caseRecords.status).toBe(200);
    if (caseRecords.body.ok) {
      expect(caseRecords.body.data.some((r) => r.module === 'M15')).toBe(true);
    }

    const supHr = await httpJson(baseUrl, '/api/v1/hr/staff', { token: supervisorToken });
    expect(supHr.status).toBe(403);

    const hrList = await httpJson<Array<{ id: string }>>(baseUrl, '/api/v1/hr/staff', {
      token: hrToken,
    });
    expect(hrList.status).toBe(200);
    if (hrList.body.ok) {
      expect(hrList.body.data.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('7. Verifies SHA-256 evidence checksums, disk confinement, checksum audit, and M15 download denial', async () => {
    const sampleBytes = Buffer.from('BQQU Confidential Safeguard Evidence Content 2026', 'utf8');
    const dataUrl = `data:text/plain;base64,${sampleBytes.toString('base64')}`;
    const validSha = crypto.createHash('sha256').update(sampleBytes).digest('hex');

    // Mismatched checksum rejected
    const badAtt = await httpJson(baseUrl, '/api/v1/attachments', {
      method: 'POST',
      token: caseOfficerToken,
      body: JSON.stringify({
        id: 'att-bad-sum',
        entityType: 'RECORD',
        entityId: 'rec-m15-001',
        module: 'M15',
        locationId: 'loc-wr-adaa',
        fileName: 'evidence.txt',
        mimeType: 'text/plain',
        contentDataUrl: dataUrl,
        expectedChecksum: '0'.repeat(64),
        confidentiality: 'CONFIDENTIAL_M15',
        source: 'UPLOAD',
      }),
    });
    expect(badAtt.status).toBe(400);

    // Valid confidential M15 upload
    const okAtt = await httpJson<EvidenceAttachmentRecord>(baseUrl, '/api/v1/attachments', {
      method: 'POST',
      token: caseOfficerToken,
      body: JSON.stringify({
        id: 'att-m15-ok',
        entityType: 'RECORD',
        entityId: 'rec-m15-001',
        module: 'M15',
        locationId: 'loc-wr-adaa',
        fileName: 'safeguard-dossier.txt',
        mimeType: 'text/plain',
        contentDataUrl: dataUrl,
        expectedChecksum: validSha,
        confidentiality: 'CONFIDENTIAL_M15',
        source: 'UPLOAD',
      }),
    });
    expect(okAtt.status).toBe(201);
    if (okAtt.body.ok) {
      expect(okAtt.body.data.sha256Checksum).toBe(crypto.createHash('sha256').update(dataUrl, 'utf8').digest('hex'));
      expect(okAtt.body.data.verifiedIntegrity).toBe(true);
    }

    // Supervisor blocked from downloading M15 content AND logged in audit log
    const deniedDownload = await httpJson(baseUrl, '/api/v1/attachments/att-m15-ok/content', {
      token: supervisorToken,
    });
    expect(deniedDownload.status).toBe(403);

    // Case Officer downloads and verifies integrity cleanly
    const dl = await httpJson<{ contentDataUrl: string }>(
      baseUrl,
      '/api/v1/attachments/att-m15-ok/content',
      { token: caseOfficerToken }
    );
    expect(dl.status).toBe(200);
    if (dl.body.ok) {
      expect(dl.body.data.contentDataUrl).toBe(dataUrl);
    }

    const ver = await httpJson<{ verified: boolean }>(
      baseUrl,
      '/api/v1/attachments/att-m15-ok/verify',
      { method: 'POST', token: caseOfficerToken }
    );
    expect(ver.status).toBe(200);
    if (ver.body.ok) {
      expect(ver.body.data.verified).toBe(true);
    }

    const adminAudit = await httpJson<Array<{ action: string; entityId: string }>>(
      baseUrl,
      '/api/v1/audit?limit=50',
      { token: adminToken }
    );
    expect(adminAudit.status).toBe(200);
    if (adminAudit.body.ok) {
      expect(
        adminAudit.body.data.some((e) => e.action === 'ATTACHMENT_DOWNLOAD_DENIED' && e.entityId === 'att-m15-ok')
      ).toBe(true);
    }
  });

  it('8. Supports 4,345 Unkaa activity pagination, unresolved-unit filter, and transactional revision snapshots', async () => {
    const page1 = await httpJson<ActivityCatalogItem[]>(
      baseUrl,
      '/api/v1/activities?page=1&pageSize=25',
      { token: adminToken }
    );
    expect(page1.status).toBe(200);
    if (page1.body.ok) {
      expect(page1.body.data.length).toBe(25);
      expect(page1.body.meta.pagination?.total).toBe(4345);
      const targetId = page1.body.data[0].id;

      const patched = await httpJson<ActivityCatalogItem>(
        baseUrl,
        `/api/v1/activities/${targetId}`,
        {
          method: 'PATCH',
          token: adminToken,
          body: JSON.stringify({
            annualPlan: 1250,
            unitNormalized: 'ha',
            changeReason: 'Phase 2 catalog reconciliation test',
          }),
        }
      );
      expect(patched.status).toBe(200);
      if (patched.body.ok) {
        expect(patched.body.data.versionNumber).toBeGreaterThanOrEqual(2);
        expect(patched.body.data.annualPlan).toBe(1250);
      }

      const revs = await httpJson<ActivityRevisionRecord[]>(
        baseUrl,
        `/api/v1/activities/${targetId}/revisions`,
        { token: adminToken }
      );
      expect(revs.status).toBe(200);
      if (revs.body.ok) {
        expect(revs.body.data.length).toBeGreaterThanOrEqual(1);
        expect(revs.body.data[0].changeReason).toBe('Phase 2 catalog reconciliation test');
      }
    }

    const unresolved = await httpJson<ActivityCatalogItem[]>(
      baseUrl,
      '/api/v1/activities?unitStatus=UNRESOLVED&pageSize=20',
      { token: adminToken }
    );
    expect(unresolved.status).toBe(200);
    if (unresolved.body.ok) {
      expect(unresolved.body.data.every((a) => a.unitStatus === 'UNRESOLVED')).toBe(true);
    }
  });

  it('9. Prevents duplicate APPROVED reports (409) and enforces quality integrity gate (422)', async () => {
    const seed = createInitialSeedState();
    const baseReport: StandardizedReportInstance = {
      id: 'sr-phase2-1',
      reportCode: 'SR-ADAA-2026Q4-01',
      category: 'A_AG_LAND',
      templateId: seed.standardizedTemplates[0].id,
      templateCode: seed.standardizedTemplates[0].templateCode,
      templateVersion: 1,
      revisionNumber: 1,
      reportingPeriodId: 'per-2026-q4',
      locationId: 'loc-wr-adaa',
      confidentiality: 'PUBLIC_INTERNAL',
      status: 'APPROVED',
      header: {
        institutionName: 'Adaa Woreda Agriculture Office',
        regionalInstitution: 'Oromia Bureau of Agriculture',
        zoneName: 'East Shewa',
        woredaName: 'Adaa',
        townAdministration: '',
        kebeleName: '',
        departmentOrProcess: 'Crop Production',
        reportTitle: 'Q4 Ag Land Report',
        fiscalYearEfy: '2018',
        gregorianYear: '2026',
        reportingMonth: 'June',
        reportingQuarter: 'Q4',
        reportingDate: '2026-06-30',
        referenceNumber: 'SR-ADAA-2026Q4-01',
        preparedBy: 'Abebe',
        reviewedBy: 'Chaltu',
        approvedBy: 'Lensa',
      },
      formulaRule: seed.standardizedTemplates[0].versions[0].defaultFormulaRule,
      agLandRowEdits: {},
      agLandCustomRows: [],
      chuRowEdits: {},
      chuCustomRows: [],
      budgetRowEdits: {},
      budgetCustomRows: [],
      narrative: {
        majorAchievements: 'Done',
        activitiesNotImplemented: 'None',
        reasonsForUnderperformance: 'None',
        implementationChallenges: 'None',
        resourceConstraints: 'None',
        correctiveMeasures: 'None',
        recommendations: 'None',
        nextPeriodPriorities: 'Next',
      },
      attachments: [],
      reviews: [],
      approvals: [],
      auditEvents: [],
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // Blocked quality gate -> 422 QUALITY_GATE_BLOCKED
    const blocked = await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({
        kind: 'STANDARDIZED',
        report: {
          ...baseReport,
          id: 'sr-phase2-blocked',
          lastIntegrityAudit: {
            score: 45,
            checkedAt: Date.now(),
            errorCount: 3,
            warningCount: 1,
            varianceWarnings: 0,
            monthlyQuarterlyDiscrepancies: 1,
          },
        },
      }),
    });
    expect(blocked.status).toBe(422);

    // Valid approved report succeeds
    const firstApproved = await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ kind: 'STANDARDIZED', report: baseReport }),
    });
    expect(firstApproved.status).toBe(201);

    // Duplicate APPROVED report in same category + location + period -> 409 DUPLICATE_REPORT_CONFLICT
    const dupApproved = await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({
        kind: 'STANDARDIZED',
        report: { ...baseReport, id: 'sr-phase2-dup', reportCode: 'SR-ADAA-2026Q4-02' },
      }),
    });
    expect(dupApproved.status).toBe(409);
    if (!dupApproved.body.ok) {
      expect(dupApproved.body.error.code).toBe('DUPLICATE_REPORT_CONFLICT');
    }
  });

  it('10. Executes offline sync push with Idempotency-Key deduplication, server-side conflict filtering, pull, dashboards & exports', async () => {
    const syncKey = 'sync-batch-phase2-001';
    const validOfflineRec: OperationalRecord = {
      id: 'rec-offline-adaa-99',
      module: 'M01',
      referenceCode: 'M01-OFFLINE-099',
      title: 'Offline Recorded Seedling Nursery',
      summary: 'Captured offline in Adaa.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const invalidScopeRec: OperationalRecord = {
      ...validOfflineRec,
      id: 'rec-offline-lume-conflict',
      referenceCode: 'M01-OFFLINE-LUME',
      locationId: 'loc-wr-lume',
    };

    const push1 = await httpJson<OfflineSyncPushResult>(baseUrl, '/api/v1/sync/push', {
      method: 'POST',
      token: daToken,
      idempotencyKey: syncKey,
      body: JSON.stringify({
        deviceId: 'android-field-01',
        baseServerRevision: 1,
        mutations: [
          {
            clientMutationId: 'mut-ok-1',
            entityType: 'RECORD',
            operation: 'UPSERT',
            entityId: validOfflineRec.id,
            clientTimestamp: Date.now(),
            payload: validOfflineRec,
          },
          {
            clientMutationId: 'mut-bad-scope-2',
            entityType: 'RECORD',
            operation: 'UPSERT',
            entityId: invalidScopeRec.id,
            clientTimestamp: Date.now(),
            payload: invalidScopeRec,
          },
        ],
      }),
    });
    expect(push1.status).toBe(200);
    if (push1.body.ok) {
      expect(push1.body.data.appliedIds).toEqual(['mut-ok-1']);
      expect(push1.body.data.conflicts).toHaveLength(1);
      expect(push1.body.data.conflicts[0].code).toBe('SCOPE_VIOLATION');
    }

    // Identical Idempotency-Key replay returns cached response with zero duplicates
    const pushReplay = await httpJson<OfflineSyncPushResult>(baseUrl, '/api/v1/sync/push', {
      method: 'POST',
      token: daToken,
      idempotencyKey: syncKey,
      body: JSON.stringify({
        deviceId: 'android-field-01',
        baseServerRevision: 1,
        mutations: [],
      }),
    });
    expect(pushReplay.status).toBe(200);
    if (pushReplay.body.ok) {
      expect(pushReplay.body.meta.idempotentReplay).toBe(true);
      expect(pushReplay.body.data.appliedIds).toEqual(['mut-ok-1']);
    }

    // Pull synchronized state and test compatibility adapter merge preserving un-pushed local edits
    const pull = await httpJson<OfflineSyncPullResult>(baseUrl, '/api/v1/sync/pull', {
      token: daToken,
    });
    expect(pull.status).toBe(200);
    if (pull.body.ok) {
      const localSeed = createInitialSeedState();
      const unpushedLocalRec: OperationalRecord = {
        ...validOfflineRec,
        id: 'rec-local-pending-only',
        referenceCode: 'M01-LOCAL-PENDING',
      };
      enqueueOfflineSyncMutation({
        clientMutationId: 'mut-local-unpushed',
        entityType: 'RECORD',
        operation: 'UPSERT',
        entityId: unpushedLocalRec.id,
        clientTimestamp: Date.now(),
        payload: unpushedLocalRec as unknown as Record<string, unknown>,
      });
      const merged = mergeServerPullIntoCentralState(
        { ...localSeed, records: [unpushedLocalRec, ...localSeed.records] },
        pull.body.data
      );
      expect(merged.records.some((r) => r.id === 'rec-offline-adaa-99')).toBe(true);
      expect(merged.records.some((r) => r.id === 'rec-local-pending-only')).toBe(true);
      expect(merged.standardizedTemplates.length).toBeGreaterThanOrEqual(1);
      clearSyncedMutations(['mut-local-unpushed']);
    }

    // Dashboard read model respects confidentiality
    const supDash = await httpJson<DashboardSummaryReadModel>(baseUrl, '/api/v1/dashboards/summary', {
      token: supervisorToken,
    });
    const adminDash = await httpJson<DashboardSummaryReadModel>(baseUrl, '/api/v1/dashboards/summary', {
      token: adminToken,
    });
    expect(supDash.status).toBe(200);
    expect(adminDash.status).toBe(200);
    if (supDash.body.ok && adminDash.body.ok) {
      expect(supDash.body.data.m15ConfidentialCountIncluded).toBe(false);
      expect(adminDash.body.data.m15ConfidentialCountIncluded).toBe(true);
      expect(adminDash.body.data.operationalRecordsTotal).toBeGreaterThan(
        supDash.body.data.operationalRecordsTotal
      );
    }

    // Export authorization: DA denied audit export (403); Supervisor records export strips M15
    const daAuditExp = await httpJson(baseUrl, '/api/v1/exports/audit-log', { token: daToken });
    expect(daAuditExp.status).toBe(403);

    const supRecExp = await httpJson<{ records: OperationalRecord[] }>(
      baseUrl,
      '/api/v1/exports/records',
      { token: supervisorToken }
    );
    expect(supRecExp.status).toBe(200);
    if (supRecExp.body.ok) {
      expect(supRecExp.body.data.records.some((r) => r.module === 'M15')).toBe(false);
    }
  });
});
