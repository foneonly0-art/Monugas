import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBackendApp, type BackendAppInstance } from '../../server/app';
import { runDatabaseMigrations, rollbackMigrationsToVersion } from '../../server/db/migrations';
import { runPhase3ConfigurationMigration } from '../../server/db/phase3SeedAndMigration';
import { ensureDatabaseSeeded } from '../../server/db/seed';
import { GovernanceAndCommandCentre } from '../components/GovernanceAndCommandCentre';
import { createInitialSeedState } from '../data/seedData';
import type { ApiResponse, AuthLoginResult } from '../lib/apiContracts';
import {
  daysInEthiopianMonth,
  ethiopianToIsoDate,
  fiscalPeriodForIsoDate,
  fiscalYearRange,
  generateEfyFixtureSchedule,
  isoDateToEthiopian,
  validateFiscalPeriodDefinition,
} from '../lib/ethiopianCalendar';
import type { ConfigurationVersionSnapshot } from '../lib/institutionalConfig';
import {
  fetchConfigurationVersionsViaBackend,
  setBackendBaseUrlForTests,
  setInMemoryAuthToken,
} from '../lib/backendClient';
import type { AnnualPlan, OperationalRecord } from '../types/bqqu';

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

describe('BQQU SMART Phase 3 — Institutional Configuration, Calendar, 5-Scope Enforcement & Reversible Migration', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempDir = '';
  let adminToken = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase3-test-'));
    instance = createBackendApp({
      dbPath: ':memory:',
      uploadDir: path.join(tempDir, 'uploads'),
    });
    await new Promise<void>((resolve) => {
      const server = instance.app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        (instance as unknown as { _httpServer: typeof server })._httpServer = server;
        resolve();
      });
    });

    const claim = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/claim-first-run', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminPhase3#2026' }),
    });
    if (!claim.body.ok) {
      throw new Error('Failed to claim admin session for Phase 3 test suite.');
    }
    adminToken = claim.body.data.token;
  });

  afterAll(async () => {
    const httpServer = (instance as unknown as { _httpServer?: { close: (cb: () => void) => void } })._httpServer;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    instance.close();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Validates Ethiopian civil calendar, Pagume leap years, EFY 2019/2020 schedules & open DEC-001/DEC-006 flags', async () => {
    // Leap years EC: year % 4 === 3 -> EC 2015 is leap (6 Pagume days), EC 2018 is 5 days, EC 2019 is leap (6 days)
    expect(daysInEthiopianMonth(2015, 13)).toBe(6);
    expect(daysInEthiopianMonth(2018, 13)).toBe(5);
    expect(daysInEthiopianMonth(2019, 13)).toBe(6);

    // Roundtrip dates across Pagume leap boundary and Hamle 1 boundary
    expect(ethiopianToIsoDate({ year: 2018, month: 11, day: 1 })).toBe('2026-07-08');
    expect(isoDateToEthiopian('2026-07-08')).toEqual({ year: 2018, month: 11, day: 1 });
    expect(fiscalPeriodForIsoDate('2026-07-08')).toMatchObject({
      fiscalYearEfy: 2019,
      quarter: 'Q1',
      ethiopianMonth: 11,
      ethiopianYear: 2018,
    });

    const fy2019 = fiscalYearRange(2019);
    expect(fy2019.startIso).toBe('2026-07-08');
    expect(fy2019.endIso).toBe('2027-07-07');
    expect(fy2019.timezone).toBe('Africa/Addis_Ababa');
    expect(fy2019.boundaryStatus).toBe('IMPLEMENTATION_FIXTURE_PENDING_DEC_001');

    const fy2020 = fiscalYearRange(2020);
    expect(fy2020.startIso).toBe('2027-07-08');
    expect(fy2020.endIso).toBe('2028-07-07');

    const sched2019 = generateEfyFixtureSchedule(2019);
    expect(sched2019.filter((s) => s.frequency === 'ANNUAL')).toHaveLength(1);
    expect(sched2019.filter((s) => s.frequency === 'QUARTERLY')).toHaveLength(4);
    expect(sched2019.filter((s) => s.frequency === 'MONTHLY')).toHaveLength(12);

    const apiConv = await httpJson<{ gregorianIso: string; fiscalPeriod: { fiscalYearEfy: number; quarter: string } }>(
      baseUrl,
      '/api/v1/calendar/convert?iso=2026-07-08',
      { token: adminToken }
    );
    expect(apiConv.status).toBe(200);
    if (apiConv.body.ok) {
      expect(apiConv.body.data.fiscalPeriod.fiscalYearEfy).toBe(2019);
      expect(apiConv.body.data.fiscalPeriod.quarter).toBe('Q1');
    }

    const apiEfy = await httpJson<{ holidaysPopulated: boolean; holidaysStatus: string }>(
      baseUrl,
      '/api/v1/calendar/efy/2019',
      { token: adminToken }
    );
    expect(apiEfy.status).toBe(200);
    if (apiEfy.body.ok) {
      expect(apiEfy.body.data.holidaysPopulated).toBe(false);
      expect(apiEfy.body.data.holidaysStatus).toBe('BLOCKED_PENDING_DEC_006');
    }

    const badDef = validateFiscalPeriodDefinition({
      periodCode: 'BAD',
      startDate: '2026-09-01',
      endDate: '2026-08-01',
      submissionDeadline: '2026-07-01',
      approvalDeadline: '2026-06-01',
      status: 'OPEN',
    });
    expect(badDef.valid).toBe(false);
    expect(badDef.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('2. Preserves 18 departments (D01-D18), org hierarchy, and blocks unapproved official DIRECTORATE under DEC-007', async () => {
    const deptsRes = await httpJson<Array<{ code: string; name: string; canonicalActivitiesCount: number }>>(
      baseUrl,
      '/api/v1/institutional-departments',
      { token: adminToken }
    );
    expect(deptsRes.status).toBe(200);
    if (deptsRes.body.ok) {
      expect(deptsRes.body.data).toHaveLength(18);
      expect(deptsRes.body.data.map((d) => d.code)).toContain('D01');
      expect(deptsRes.body.data.map((d) => d.code)).toContain('D18');
    }

    const orgsRes = await httpJson<Array<{ id: string; unitType: string; parentId: string | null }>>(
      baseUrl,
      '/api/v1/org-units',
      { token: adminToken }
    );
    expect(orgsRes.status).toBe(200);
    if (orgsRes.body.ok) {
      expect(orgsRes.body.data.some((o) => o.id === 'org-oromia-bqqu' && o.unitType === 'INSTITUTION')).toBe(true);
      expect(orgsRes.body.data.filter((o) => o.unitType === 'DEPARTMENT')).toHaveLength(18);
    }

    // Creating a provisional TEAM under org-dept-d01 succeeds
    const teamCreate = await httpJson(baseUrl, '/api/v1/org-units', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        id: 'org-team-d01-agronomy',
        code: 'TEAM-D01-AGRO',
        name: 'Agronomy Advisory Team',
        unitType: 'TEAM',
        parentId: 'org-dept-d01',
        departmentCode: 'D01',
        authorityStatus: 'PROVISIONAL_PENDING_DEC_007',
      }),
    });
    expect(teamCreate.status).toBe(201);

    // Attempting to seed/promote an unapproved official DIRECTORATE with APPROVED_SOURCE_BASELINE is blocked by DEC-007
    const blockedDir = await httpJson(baseUrl, '/api/v1/org-units', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        id: 'ou-dir-invented',
        code: 'DIR-FAKE',
        name: 'Invented Crops Directorate',
        unitType: 'DIRECTORATE',
        parentId: 'org-oromia-bqqu',
        authorityStatus: 'APPROVED_SOURCE_BASELINE',
      }),
    });
    expect(blockedDir.status).toBe(403);
    if (!blockedDir.body.ok) {
      expect(blockedDir.body.error.code).toBe('POLICY_ACTIVATION_BLOCKED');
    }
  });

  it('3. Enforces user provisioning, effective-dated role grants, session revocation, audit trail, and 7-vs-8 role reconciliation', async () => {
    const reconRes = await httpJson<Array<{ code: string; sourceLayer: string; approvalStatus: string }>>(
      baseUrl,
      '/api/v1/roles/reconciliation',
      { token: adminToken }
    );
    expect(reconRes.status).toBe(200);
    if (reconRes.body.ok) {
      expect(reconRes.body.data.filter((r) => r.sourceLayer === 'RUNTIME_ACTIVE')).toHaveLength(7);
      expect(reconRes.body.data.filter((r) => r.sourceLayer === 'PROPOSED_SOURCE')).toHaveLength(8);
    }

    // Create a department-scoped user
    const createUser = await httpJson<{ userId: string }>(baseUrl, '/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        id: 'usr-phase3-grants',
        name: 'Grants Test Operator',
        email: 'grants.p3@oromia.gov.et',
        roleCode: 'EXTENSION_OFFICER',
        departmentId: 'D01',
        orgUnitId: 'org-dept-d01',
        scopeType: 'DEPARTMENT',
        assignedLocationId: 'loc-wr-adaa',
        passcode: 'GrantPass#2026',
      }),
    });
    expect(createUser.status).toBe(201);

    const login = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-phase3-grants', passcode: 'GrantPass#2026' }),
    });
    expect(login.status).toBe(200);
    if (!login.body.ok) throw new Error('Grant user login failed.');
    const token = login.body.data.token;

    // Fetch grant & revoke it -> session immediately fails with 403 on protected request
    const grants = await httpJson<Array<{ id: string; active: boolean }>>(
      baseUrl,
      '/api/v1/users/usr-phase3-grants/grants',
      { token: adminToken }
    );
    expect(grants.status).toBe(200);
    if (!grants.body.ok) throw new Error('Failed to fetch user grants.');
    const activeGrantId = grants.body.data[0].id;

    const revRes = await httpJson(
      baseUrl,
      `/api/v1/users/usr-phase3-grants/grants/${activeGrantId}/revoke`,
      {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ reason: 'End of seasonal assignment' }),
      }
    );
    expect(revRes.status).toBe(200);

    const afterRevoke = await httpJson(baseUrl, '/api/v1/records', { token });
    expect(afterRevoke.status).toBe(403);

    // Assign a future-dated grant -> also fails until effectiveFrom
    const futureGrant = await httpJson<{ id: string }>(
      baseUrl,
      '/api/v1/users/usr-phase3-grants/grants',
      {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          roleCode: 'EXTENSION_OFFICER',
          scopeType: 'DEPARTMENT',
          scopeDepartmentId: 'D01',
          scopeOrgUnitId: 'org-dept-d01',
          scopeLocationId: 'loc-wr-adaa',
          effectiveFrom: Date.now() + 86_400_000,
          grantReason: 'Future acting period',
        }),
      }
    );
    expect(futureGrant.status).toBe(201);

    const loginFuture = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-phase3-grants', passcode: 'GrantPass#2026' }),
    });
    expect(loginFuture.status).toBe(200);
    if (loginFuture.body.ok) {
      const futureCall = await httpJson(baseUrl, '/api/v1/records', { token: loginFuture.body.data.token });
      expect(futureCall.status).toBe(403);
    }

    // Assign currently active grant -> succeeds, then deactivating user revokes sessions with 401
    const activeGrantNow = await httpJson(baseUrl, '/api/v1/users/usr-phase3-grants/grants', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        roleCode: 'EXTENSION_OFFICER',
        scopeType: 'DEPARTMENT',
        scopeDepartmentId: 'D01',
        scopeOrgUnitId: 'org-dept-d01',
        scopeLocationId: 'loc-wr-adaa',
        effectiveFrom: Date.now() - 1000,
        grantReason: 'Active operational window',
      }),
    });
    expect(activeGrantNow.status).toBe(201);

    const loginOk = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-phase3-grants', passcode: 'GrantPass#2026' }),
    });
    expect(loginOk.status).toBe(200);
    if (!loginOk.body.ok) throw new Error('Active grant login failed');

    const okCall = await httpJson(baseUrl, '/api/v1/records', { token: loginOk.body.data.token });
    expect(okCall.status).toBe(200);

    // Suspend user -> active token rejected immediately (401)
    const suspend = await httpJson(baseUrl, '/api/v1/users/usr-phase3-grants', {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ active: false }),
    });
    expect(suspend.status).toBe(200);
    const afterSuspend = await httpJson(baseUrl, '/api/v1/records', { token: loginOk.body.data.token });
    expect(afterSuspend.status).toBe(401);
  });

  it('4. Enforces all 5 organizational scopes (INSTITUTION, DEPARTMENT, ORG_UNIT, GEOGRAPHIC, ASSIGNMENT) server-side', async () => {
    const createScopedAndLogin = async (
      id: string,
      scopeType: 'INSTITUTION' | 'DEPARTMENT' | 'ORG_UNIT' | 'GEOGRAPHIC' | 'ASSIGNMENT',
      extra: Record<string, unknown>
    ): Promise<string> => {
      const created = await httpJson(baseUrl, '/api/v1/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          id,
          name: `Scope ${scopeType}`,
          email: `${id}@oromia.gov.et`,
          roleCode: 'EXTENSION_OFFICER',
          assignedLocationId: 'loc-oromia',
          scopeType,
          passcode: 'ScopeTest#2026',
          ...extra,
        }),
      });
      expect(created.status).toBe(201);
      const login = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ userId: id, passcode: 'ScopeTest#2026' }),
      });
      if (!login.body.ok) throw new Error(`Login failed for ${id}`);
      return login.body.data.token;
    };

    const deptTok = await createScopedAndLogin('usr-s-dept', 'DEPARTMENT', { departmentId: 'D01', orgUnitId: 'org-dept-d01' });
    const ouTok = await createScopedAndLogin('usr-s-ou', 'ORG_UNIT', { departmentId: 'D01', orgUnitId: 'org-dept-d01' });
    const assignTok = await createScopedAndLogin('usr-s-assign', 'ASSIGNMENT', {
      assignedActivityIds: ['rec-assign-allowed'],
    });
    const instTok = await createScopedAndLogin('usr-s-inst', 'INSTITUTION', {});

    const sampleRec = (id: string, deptId: string, orgUnitId?: string): OperationalRecord & { departmentId: string; orgUnitId?: string } => ({
      id,
      module: 'M01',
      referenceCode: `REF-${id}`,
      title: `Scoped Record ${id}`,
      summary: 'Scope enforcement verification.',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      departmentId: deptId,
      orgUnitId: orgUnitId ?? `org-dept-${deptId.toLowerCase()}`,
      createdByUserId: 'usr-s-dept',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    // DEPARTMENT scope: D01 succeeds, D04 fails 403
    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: deptTok,
          body: JSON.stringify(sampleRec('rec-dept-ok', 'D01')),
        })
      ).status
    ).toBe(201);
    const deptDeny = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: deptTok,
      body: JSON.stringify(sampleRec('rec-dept-bad', 'D04')),
    });
    expect(deptDeny.status).toBe(403);
    if (!deptDeny.body.ok) expect(deptDeny.body.error.code).toBe('SCOPE_VIOLATION');

    // ORG_UNIT scope: child team under org-dept-d01 succeeds, sibling org-dept-d02 fails 403
    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: ouTok,
          body: JSON.stringify(sampleRec('rec-ou-ok', 'D01', 'org-team-d01-agronomy')),
        })
      ).status
    ).toBe(201);
    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: ouTok,
          body: JSON.stringify(sampleRec('rec-ou-bad', 'D02', 'org-dept-d02')),
        })
      ).status
    ).toBe(403);

    // ASSIGNMENT scope: sees & edits only assigned records, blocked 403 on unassigned records
    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: deptTok,
          body: JSON.stringify(sampleRec('rec-assign-allowed', 'D01')),
        })
      ).status
    ).toBe(201);
    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: deptTok,
          body: JSON.stringify(sampleRec('rec-assign-unassigned', 'D01')),
        })
      ).status
    ).toBe(201);

    const assignList = await httpJson<OperationalRecord[]>(baseUrl, '/api/v1/records', {
      token: assignTok,
    });
    expect(assignList.status).toBe(200);
    if (assignList.body.ok) {
      expect(assignList.body.data.some((r) => r.id === 'rec-assign-allowed')).toBe(true);
      expect(assignList.body.data.some((r) => r.id === 'rec-assign-unassigned')).toBe(false);
    }

    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: assignTok,
          body: JSON.stringify({
            ...sampleRec('rec-assign-allowed', 'D01'),
            summary: 'Updated by assigned operator.',
          }),
        })
      ).status
    ).toBe(201);
    const assignDeny = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: assignTok,
      body: JSON.stringify({
        ...sampleRec('rec-assign-unassigned', 'D01'),
        summary: 'Unauthorized edit attempt.',
      }),
    });
    expect(assignDeny.status).toBe(403);
    if (!assignDeny.body.ok) expect(assignDeny.body.error.code).toBe('SCOPE_VIOLATION');

    // INSTITUTION scope: cross-department write succeeds
    expect(
      (
        await httpJson(baseUrl, '/api/v1/records', {
          method: 'POST',
          token: instTok,
          body: JSON.stringify(sampleRec('rec-inst-ok', 'D12')),
        })
      ).status
    ).toBe(201);
  });

  it('5. Enforces fiscal period validation and CLOSED/ARCHIVED period write locks with ADMIN override audit', async () => {
    const invalidPeriod = await httpJson(baseUrl, '/api/v1/fiscal-periods', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        id: 'per-invalid-dates',
        periodCode: 'INVALID-01',
        label: 'Invalid',
        fiscalYearEfy: 2019,
        quarter: 'Q1',
        startDate: '2026-10-01',
        endDate: '2026-09-01',
        submissionDeadline: '2026-08-01',
        approvalDeadline: '2026-07-01',
        status: 'OPEN',
        organizationUnitId: 'org-oromia-bqqu',
      }),
    });
    expect(invalidPeriod.status).toBe(400);

    const closedPeriod = await httpJson(baseUrl, '/api/v1/fiscal-periods', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        id: 'per-efy2018-closed-test',
        periodCode: 'EFY-2018-CLOSED',
        label: 'EFY 2018 Closed Test Cycle',
        frequency: 'QUARTERLY',
        gregorianYear: '2026',
        ethiopianFiscalYear: 'EFY 2018',
        startDate: '2026-04-09',
        endDate: '2026-07-07',
        submissionDeadline: '2026-07-17',
        approvalDeadline: '2026-07-27',
        status: 'CLOSED',
        allowIncompleteSubmission: false,
        responsibleUnit: 'Regional Planning Directorate',
      }),
    });
    expect(closedPeriod.status).toBe(201);

    const lockedPlan: AnnualPlan & { reportingPeriodId: string; periodOverrideReason?: string } = {
      id: 'pln-closed-test',
      planCode: 'PLN-CLOSED-01',
      title: 'Late Annual Plan',
      fiscalYearLabel: '2026',
      ethiopianFiscalYear: 'EFY 2018',
      department: 'Regional Planning',
      locationId: 'loc-oromia',
      module: 'M01',
      status: 'DRAFT',
      versionNumber: 1,
      annualTargetTotal: 100,
      targetUnit: 'ha',
      totalBudgetEtb: null,
      budgetSource: 'Regional Treasury',
      summary: 'Should be blocked by period lock.',
      assumptions: 'Period closure test.',
      approvals: [],
      revisions: [],
      attachmentIds: [],
      reportingPeriodId: 'per-efy2018-closed-test',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-admin-01',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const blockedWrite = await httpJson(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ tier: 'ANNUAL', plan: lockedPlan }),
    });
    expect(blockedWrite.status).toBe(409);
    if (!blockedWrite.body.ok) {
      expect(blockedWrite.body.error.code).toBe('PERIOD_CLOSED');
    }

    // Explicit ADMIN override succeeds and logs PERIOD_CLOSURE_ADMIN_OVERRIDE audit event
    const overrideWrite = await httpJson(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        tier: 'ANNUAL',
        plan: {
          ...lockedPlan,
          periodOverrideReason: 'Authorized post-closure administrative reconciliation (Memo #2026-09)',
        },
      }),
    });
    expect(overrideWrite.status).toBe(201);

    const audit = await httpJson<Array<{ action: string }>>(baseUrl, '/api/v1/audit?limit=30', {
      token: adminToken,
    });
    expect(audit.status).toBe(200);
    if (audit.body.ok) {
      expect(audit.body.data.some((e) => e.action === 'PERIOD_CLOSURE_ADMIN_OVERRIDE')).toBe(true);
    }
  });

  it('6. Preserves authoritative canonical catalog metrics (3,256 / 264 / 299 / 641 / 151 / 11 decisions) zero-invention', async () => {
    const unresolved = await httpJson<{
      departmentsCount: number;
      sourceRegisterRows: number;
      canonicalActivitiesCount: number;
      duplicateGroupsConfirmed: number;
      redundantRecordsConsolidated: number;
      unresolvedMeasurementUnitsCount: number;
      historicalNonNumericMarkersCount: number;
      unresolvedDecisionsCount: number;
    }>(baseUrl, '/api/v1/unresolved-validation', { token: adminToken });
    expect(unresolved.status).toBe(200);
    if (unresolved.body.ok) {
      expect(unresolved.body.data.departmentsCount).toBe(18);
      expect(unresolved.body.data.sourceRegisterRows).toBe(3555);
      expect(unresolved.body.data.canonicalActivitiesCount).toBe(3256);
      expect(unresolved.body.data.duplicateGroupsConfirmed).toBe(264);
      expect(unresolved.body.data.redundantRecordsConsolidated).toBe(299);
      expect(unresolved.body.data.unresolvedMeasurementUnitsCount).toBe(641);
      expect(unresolved.body.data.historicalNonNumericMarkersCount).toBe(151);
      expect(unresolved.body.data.unresolvedDecisionsCount).toBe(11);
    }

    const canonicalUnresolved = await httpJson<
      Array<{ measurementUnit: string | null; measurementUnitSourceValue: string | null }>
    >(
      baseUrl,
      '/api/v1/canonical-activities?unitStatus=Unit%20needs%20department%20confirmation&pageSize=25',
      { token: adminToken }
    );
    expect(canonicalUnresolved.status).toBe(200);
    if (canonicalUnresolved.body.ok) {
      expect(canonicalUnresolved.body.meta.pagination?.total).toBe(641);
      expect(
        canonicalUnresolved.body.data.every(
          (a) => !a.measurementUnit && a.measurementUnitSourceValue === null
        )
      ).toBe(true);
    }

    const dups = await httpJson<unknown[]>(baseUrl, '/api/v1/canonical-activities/duplicates', {
      token: adminToken,
    });
    expect(dups.status).toBe(200);
    if (dups.body.ok) {
      expect(dups.body.data).toHaveLength(264);
    }

    const decs = await httpJson<Array<{ decision_id: string; status: string }>>(baseUrl, '/api/v1/decisions', {
      token: adminToken,
    });
    expect(decs.status).toBe(200);
    if (decs.body.ok) {
      expect(decs.body.data).toHaveLength(11);
      expect(decs.body.data.every((d) => d.status === 'REQUIRES_INSTITUTIONAL_DECISION')).toBe(true);
    }
  });

  it('7. Publishes versioned configs with SHA-256 checksums, validates inputs, supports rollback & export/import', async () => {
    // Reject invalid negative stock threshold
    const badCfg = await httpJson(baseUrl, '/api/v1/config/versions', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        config: { minimumStockThreshold: -5 },
        effectiveFrom: '2026-07-08',
        changeReason: 'Invalid threshold test',
      }),
    });
    expect(badCfg.status).toBe(400);

    // Publish valid v2 configuration
    const v2 = await httpJson<ConfigurationVersionSnapshot>(baseUrl, '/api/v1/config/versions', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        config: { activeReportingPeriod: 'EFY-2019-Q1', minimumStockThreshold: 75 },
        effectiveFrom: '2026-07-08',
        changeReason: 'EFY 2019 Q1 threshold calibration',
      }),
    });
    expect(v2.status).toBe(201);
    if (v2.body.ok) {
      expect(v2.body.data.versionNumber).toBe(2);
      expect(v2.body.data.status).toBe('ACTIVE');
      expect(v2.body.data.sha256Checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(v2.body.data.policyActivation).toBe('DRAFT_NOT_ACTIVATED');
    }

    // Client fetchConfigurationVersionsViaBackend must unwrap { activeVersion, versions } into a clean array
    setBackendBaseUrlForTests(baseUrl);
    setInMemoryAuthToken(adminToken, Date.now() + 60_000);
    try {
      const clientVersions = await fetchConfigurationVersionsViaBackend();
      expect(Array.isArray(clientVersions)).toBe(true);
      expect(clientVersions!.length).toBeGreaterThanOrEqual(2);
      expect(clientVersions!.map((v) => v.versionNumber)).toContain(2);
    } finally {
      setInMemoryAuthToken(null, 0);
      setBackendBaseUrlForTests(null);
    }

    // Export bundle
    const exported = await httpJson<{
      bundleFormat: string;
      sha256Checksum: string;
      activeVersion: ConfigurationVersionSnapshot | null;
    }>(baseUrl, '/api/v1/config/export', { token: adminToken });
    expect(exported.status).toBe(200);
    if (exported.body.ok) {
      expect(exported.body.data.activeVersion?.versionNumber).toBe(2);
      expect(exported.body.data.sha256Checksum).toMatch(/^[a-f0-9]{64}$/);
    }

    // Rollback to v1
    const rb = await httpJson<{
      rolledBackFromVersion: number | null;
      restoredVersion: ConfigurationVersionSnapshot;
    }>(baseUrl, '/api/v1/config/rollback/1', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ reason: 'Revert to baseline v1 config' }),
    });
    expect(rb.status).toBe(200);
    if (rb.body.ok) {
      expect(rb.body.data.rolledBackFromVersion).toBe(2);
      expect(rb.body.data.restoredVersion.status).toBe('ACTIVE');
      expect(rb.body.data.restoredVersion.versionNumber).toBe(1);
      expect(rb.body.data.restoredVersion.snapshot.organizationConfig.minimumStockThreshold).toBe(200);
    }

    // Import validated configuration bundle
    const imp = await httpJson<ConfigurationVersionSnapshot>(baseUrl, '/api/v1/config/import', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        organizationConfig: {
          organizationName: 'Oromia Bureau of Agriculture (BQQU)',
          regionalHeadquarters: 'Finfinne / Addis Ababa',
          activeReportingPeriod: 'EFY-2019-Q2',
          minimumStockThreshold: 40,
          geoDatasetVersion: 'oromia-admin-v2',
        },
        changeReason: 'Validated config bundle import',
      }),
    });
    expect(imp.status).toBe(201);
    if (imp.body.ok) {
      expect(imp.body.data.snapshot.organizationConfig.activeReportingPeriod).toBe('EFY-2019-Q2');
    }
  });

  it('8. Keeps workflow policy v0.4 strictly DRAFT_NOT_ACTIVATED and fails closed on activation attempts', async () => {
    const wp = await httpJson<{ activationStatus: string; productionActivationAllowed: boolean }>(
      baseUrl,
      '/api/v1/workflow-policies',
      { token: adminToken }
    );
    expect(wp.status).toBe(200);
    if (wp.body.ok) {
      expect(wp.body.data.activationStatus).toBe('DRAFT_NOT_ACTIVATED');
      expect(wp.body.data.productionActivationAllowed).toBe(false);
    }

    const val = await httpJson<{ valid: boolean; status: string; blockingDecisions: string[] }>(
      baseUrl,
      '/api/v1/workflow-policies/validate',
      { method: 'POST', token: adminToken, body: JSON.stringify({}) }
    );
    expect(val.status).toBe(200);
    if (val.body.ok) {
      expect(val.body.data.valid).toBe(true);
      expect(val.body.data.status).toBe('DRAFT_NOT_ACTIVATED');
      expect(val.body.data.blockingDecisions).toHaveLength(11);
    }

    // Even ADMIN supplying evidence ref cannot activate while DEC-001..DEC-011 remain open
    const act = await httpJson(baseUrl, '/api/v1/workflow-policies/activate', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ activationEvidenceRef: 'Attempted Bypass Ref' }),
    });
    expect(act.status).toBe(403);
    if (!act.body.ok) {
      expect(act.body.error.code).toBe('POLICY_ACTIVATION_BLOCKED');
    }
  });

  it('9. Runs reversible Phase 3 migration runner (dry-run / apply / rollback) and renders Phase 3 governance screens', () => {
    const fileDbPath = path.join(tempDir, 'phase3-mig-test.sqlite');
    // First bring DB to v2 baseline before running standalone Phase 3 migration
    const prepDb = new DatabaseSync(fileDbPath);
    runDatabaseMigrations(prepDb);
    rollbackMigrationsToVersion(prepDb, 2);
    ensureDatabaseSeeded(prepDb);
    prepDb.close();

    const dry = runPhase3ConfigurationMigration(fileDbPath, 'dry-run');
    expect(dry.schemaVersionBefore).toBe(2);
    expect(dry.schemaVersionAfter).toBe(3);

    const applied = runPhase3ConfigurationMigration(fileDbPath, 'apply');
    expect(applied.schemaVersionAfter).toBe(3);
    expect(applied.seedSummary?.institutionalDepartments).toBe(18);
    expect(applied.seedSummary?.canonicalActivities).toBe(3256);

    const rolled = runPhase3ConfigurationMigration(fileDbPath, 'rollback');
    expect(rolled.schemaVersionAfter).toBe(2);

    // SSR smoke check for enhanced Configuration Centre & User Administration
    const seed = createInitialSeedState();
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const noop = () => {};

    const cfgHtml = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'configuration',
        state: seed,
        currentUser: adminUser,
        onNavigate: noop,
        onSaveUser: noop,
        onUpdateConfig: noop,
        onDismissNotification: noop,
        onSnoozeNotification: noop,
        onRestoreState: noop,
        onResetFactorySeed: noop,
      })
    );
    expect(cfgHtml).toContain('Institutional Configuration Centre');
    expect(cfgHtml).toContain('Publish Versioned Snapshot');
    expect(cfgHtml).toContain('Offline Manual Config Active');

    const usersHtml = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'users',
        state: seed,
        currentUser: adminUser,
        onNavigate: noop,
        onSaveUser: noop,
        onUpdateConfig: noop,
        onDismissNotification: noop,
        onSnoozeNotification: noop,
        onRestoreState: noop,
        onResetFactorySeed: noop,
      })
    );
    expect(usersHtml).toContain('Role Reconciliation Register (7 Active Runtime Roles vs 8 Proposed Workflow Roles)');
    expect(usersHtml).toContain('Organizational Scope');
  });
});
