import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { runPhase4PlanningMigration } from '../../scripts/migrate_phase4_planning';
import { createBackendApp, type BackendAppInstance } from '../../server/app';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from '../../server/db/migrations';
import { ensurePhase3BaselineSeeded } from '../../server/db/phase3SeedAndMigration';
import { ensureDatabaseSeeded } from '../../server/db/seed';
import { CanonicalActivitySelector } from '../components/CanonicalActivitySelector';
import { PlanningManagementWorkspace } from '../components/PlanningManagementWorkspace';
import { AUTHORITATIVE_BASELINE_TOTALS } from '../data/approvedBaseline/referenceRegisters';
import { createInitialSeedState } from '../data/seedData';
import type {
  ApiResponse,
  AuthLoginResult,
  OfflineSyncPushResult,
} from '../lib/apiContracts';
import {
  APPROVED_CANONICAL_ACTIVITIES,
  DEPARTMENT_PLANNING_CONFIGS,
  PLANNING_FIELD_CONTRACT_GAPS,
  PLANNING_FIELD_CONTRACT_REGISTRY,
  allocateAnnualEqualSplit,
  buildCanonicalPlanningExcelWorkbook,
  buildPlanPrefillFromCanonicalActivity,
  createRevisionDraftFromApprovedPlan,
  getCanonicalActivityById,
  getCanonicalActivityHierarchyContext,
  getDepartmentPlanningConfig,
  isPlanImmutableStatus,
  listDepartmentCanonicalActivities,
  reconcileFullPlanningHierarchy,
  reconcileMonthlyToQuarterly,
  reconcileQuarterlyToAnnual,
  reconcileWeeklyToMonthly,
  validateAnnualPlan,
  validateMonthlyPlan,
  validateQuarterlyPlan,
  validateWeeklyPlan,
} from '../lib/planningEngine';
import * as compatEngine from '../lib/planningReportingEngine';
import type {
  AnnualPlan,
  MonthlyPlan,
  QuarterlyPlan,
  WeeklyPlan,
} from '../types/bqqu';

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

describe('BQQU SMART Phase 4 — Canonical Planning Consolidation, 18 Depts, Immutability, Migration v4 & Excel Contract', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempDir = '';
  let adminToken = '';
  let supervisorToken = '';
  let daToken = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase4-test-'));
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
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminPhase4#2026' }),
    });
    if (!claim.body.ok) {
      throw new Error('Failed to claim admin session for Phase 4 test suite.');
    }
    adminToken = claim.body.data.token;

    // Issue supervisor and DA accounts with distinct credentials for SoD & immutable tests
    await httpJson(baseUrl, '/api/v1/users/usr-supervisor-01', {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ passcode: 'SupPhase4#2026' }),
    });
    const supLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-supervisor-01', passcode: 'SupPhase4#2026' }),
    });
    if (!supLogin.body.ok) {
      throw new Error('Failed to log in supervisor user for Phase 4 tests.');
    }
    supervisorToken = supLogin.body.data.token;

    await httpJson(baseUrl, '/api/v1/users/usr-da-01', {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ passcode: 'DaPhase4#2026' }),
    });
    const daLogin = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-da-01', passcode: 'DaPhase4#2026' }),
    });
    if (!daLogin.body.ok) {
      throw new Error('Failed to log in DA user for Phase 4 tests.');
    }
    daToken = daLogin.body.data.token;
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

  it('1. Enforces all 18 departments (D01-D18), 3,256 canonical activities, unresolved units, and non-numeric markers without invention', () => {
    expect(DEPARTMENT_PLANNING_CONFIGS).toHaveLength(18);
    expect(APPROVED_CANONICAL_ACTIVITIES).toHaveLength(AUTHORITATIVE_BASELINE_TOTALS.canonicalActivitiesCount);
    expect(APPROVED_CANONICAL_ACTIVITIES).toHaveLength(3256);

    const totalCanonAcrossDepts = DEPARTMENT_PLANNING_CONFIGS.reduce((s, d) => s + d.canonicalActivitiesCount, 0);
    const totalDupes = DEPARTMENT_PLANNING_CONFIGS.reduce((s, d) => s + d.duplicateGroupsConfirmed, 0);
    const totalRedundant = DEPARTMENT_PLANNING_CONFIGS.reduce((s, d) => s + d.redundantRecordsConsolidated, 0);
    const totalUnresolved = DEPARTMENT_PLANNING_CONFIGS.reduce((s, d) => s + d.unitsRequiringConfirmation, 0);
    const totalMarkers = DEPARTMENT_PLANNING_CONFIGS.reduce((s, d) => s + d.nonNumericMarkersCount, 0);

    expect(totalCanonAcrossDepts).toBe(3256);
    expect(totalDupes).toBe(264);
    expect(totalRedundant).toBe(299);
    expect(totalUnresolved).toBe(641);
    expect(totalMarkers).toBe(151);

    // Every department supports all 5 tiers and preserves DRAFT_NOT_ACTIVATED policy
    for (const cfg of DEPARTMENT_PLANNING_CONFIGS) {
      expect(cfg.supportsTiers).toEqual(['STRATEGIC', 'ANNUAL', 'QUARTERLY', 'MONTHLY', 'WEEKLY']);
      expect(cfg.workflowPolicyStatus).toBe('DRAFT_NOT_ACTIVATED');
      expect(cfg.orgUnitId).toBe(`org-dept-${cfg.code.toLowerCase()}`);
    }

    // Compatibility delegation check: planningReportingEngine delegates cleanly to planningEngine
    expect(compatEngine.reconcileQuarterlyToAnnual).toBe(reconcileQuarterlyToAnnual);
    expect(compatEngine.allocateAnnualEqualSplit).toBe(allocateAnnualEqualSplit);
    expect(compatEngine.validateAnnualPlan).toBe(validateAnnualPlan);

    // Hierarchy parent-subactivity check + unresolved unit / non-numeric marker preservation
    const subSample = APPROVED_CANONICAL_ACTIVITIES.find((a) => Boolean(a.parentActivityId))!;
    expect(subSample).toBeTruthy();
    const ctx = getCanonicalActivityHierarchyContext(subSample.canonicalActivityId);
    expect(ctx.activity?.canonicalActivityId).toBe(subSample.canonicalActivityId);
    expect(ctx.parentActivity?.canonicalActivityId).toBe(subSample.parentActivityId);

    const unresolvedSample = APPROVED_CANONICAL_ACTIVITIES.find(
      (a) => a.unitValidationStatus === 'Unit needs department confirmation'
    )!;
    const prefillUnresolved = buildPlanPrefillFromCanonicalActivity(unresolvedSample.canonicalActivityId);
    expect(prefillUnresolved).not.toBeNull();
    expect(prefillUnresolved!.measurementUnitSourceStatus).toBe('Unit needs department confirmation');
    expect(prefillUnresolved!.targetUnit).toBe(unresolvedSample.measurementUnit || '');

    const markerSample = APPROVED_CANONICAL_ACTIVITIES.find((a) => a.isNonNumericHistoricalMarker)!;
    const prefillMarker = buildPlanPrefillFromCanonicalActivity(markerSample.canonicalActivityId);
    expect(prefillMarker!.isNonNumericHistoricalRef).toBe(true);
    expect(prefillMarker!.historicalTargetMarker).toBeTruthy();

    // Unknown department lookup fails safely
    expect(getDepartmentPlanningConfig('D99')).toBeNull();
    expect(listDepartmentCanonicalActivities('D01', { limit: 10 }).length).toBeGreaterThan(0);
  });

  it('2. Publishes verified Planning Field Contract Registry (PF-01..PF-28) and explicit external 86-col dependency status', () => {
    expect(PLANNING_FIELD_CONTRACT_REGISTRY).toHaveLength(28);
    expect(PLANNING_FIELD_CONTRACT_REGISTRY.every((f) => f.verificationStatus === 'VERIFIED_IN_SOURCE')).toBe(true);
    expect(PLANNING_FIELD_CONTRACT_GAPS.status).toBe('BLOCKED_BY_MISSING_DEPENDENCY');
    expect(PLANNING_FIELD_CONTRACT_GAPS.external86ColumnMasterWorkbookPresent).toBe(false);
    expect(PLANNING_FIELD_CONTRACT_GAPS.note).toContain('86');
  });

  it('3. Performs 5-tier validation, equal-split math, blank-vs-zero fidelity, and hierarchy reconciliation', () => {
    const split = allocateAnnualEqualSplit(1001);
    expect(split).toEqual([250.25, 250.25, 250.25, 250.25]);
    expect(allocateAnnualEqualSplit(null)).toEqual([null, null, null, null]);

    const seed = createInitialSeedState();
    const baseAnn: AnnualPlan = {
      ...seed.annualPlans[0],
      id: 'ann-recon-test',
      planCode: 'ANN-RECON-01',
      departmentCode: 'D01',
      annualTargetTotal: 100,
      targetUnit: 'ha',
      measurementUnitSourceStatus: 'Unit present',
      totalBudgetEtb: 400000,
    };

    const qtrs: QuarterlyPlan[] = (['Q1', 'Q2', 'Q3', 'Q4'] as const).map((q, idx) => ({
      id: `q-recon-${idx + 1}`,
      planCode: `QTR-RECON-${idx + 1}`,
      annualPlanId: baseAnn.id,
      title: `Quarter ${q}`,
      quarter: q,
      ethiopianQuarterLabel: `EFY 2019 ${q}`,
      fiscalYearLabel: '2026/2027',
      module: 'M01',
      department: baseAnn.department,
      departmentCode: 'D01',
      locationId: baseAnn.locationId,
      organizationUnitId: baseAnn.organizationUnitId,
      quarterlyTarget: 25,
      quarterlyActual: idx === 0 ? 0 : null, // Preserves zero vs null!
      targetUnit: 'ha',
      allocationMethod: 'EQUAL_SPLIT',
      allocatedBudgetEtb: 100000,
      carryForwardNote: '',
      attachmentIds: [],
      status: 'DRAFT',
      versionNumber: 1,
      approvals: [],
      revisions: [],
      createdByUserId: 'usr-da-01',
      createdAt: 1,
      updatedAt: 1,
    }));

    const annRecon = reconcileQuarterlyToAnnual(baseAnn, qtrs);
    expect(annRecon.isReconciled).toBe(true);
    expect(annRecon.targetVariance).toBe(0);
    expect(annRecon.budgetVarianceEtb).toBe(0);

    // Mismatch unit blocks auto-conversion and flags conflict
    const badUnitQtrs: QuarterlyPlan[] = qtrs.map((q, i) => (i === 0 ? { ...q, targetUnit: 'Kuntaala' } : q));
    const conflictRecon = reconcileQuarterlyToAnnual(baseAnn, badUnitQtrs);
    expect(conflictRecon.isReconciled).toBe(false);
    expect(conflictRecon.unitConflictWarning).toContain('Unit mismatch');

    // Monthly -> Quarterly & Weekly -> Monthly reconciliation
    const months: MonthlyPlan[] = [
      {
        id: 'm-recon-1',
        planCode: 'MON-R1',
        quarterlyPlanId: qtrs[0].id,
        title: 'Hamle Month Plan',
        monthLabel: '2026-07',
        ethiopianMonthLabel: 'Hamle 2018',
        module: 'M01',
        department: baseAnn.department,
        departmentCode: 'D01',
        locationId: baseAnn.locationId,
        organizationUnitId: baseAnn.organizationUnitId,
        monthlyTarget: 15,
        monthlyActual: 0,
        targetUnit: 'ha',
        allocatedBudgetEtb: 50000,
        responsibleUnit: 'Crop Unit',
        attachmentIds: [],
        status: 'DRAFT',
        versionNumber: 1,
        approvals: [],
        revisions: [],
        createdByUserId: 'usr-da-01',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'm-recon-2',
        planCode: 'MON-R2',
        quarterlyPlanId: qtrs[0].id,
        title: 'Nehase Month Plan',
        monthLabel: '2026-08',
        ethiopianMonthLabel: 'Nehase 2018',
        module: 'M01',
        department: baseAnn.department,
        departmentCode: 'D01',
        locationId: baseAnn.locationId,
        organizationUnitId: baseAnn.organizationUnitId,
        monthlyTarget: 10,
        monthlyActual: null,
        targetUnit: 'ha',
        allocatedBudgetEtb: 50000,
        responsibleUnit: 'Crop Unit',
        attachmentIds: [],
        status: 'DRAFT',
        versionNumber: 1,
        approvals: [],
        revisions: [],
        createdByUserId: 'usr-da-01',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const mqRecon = reconcileMonthlyToQuarterly(qtrs[0], months);
    expect(mqRecon.isReconciled).toBe(true);
    expect(mqRecon.sumChildTarget).toBe(25);
    expect(mqRecon.sumChildActual).toBe(0); // Numeric 0 preserved, not treated as null

    const weeks: WeeklyPlan[] = [
      {
        id: 'w-recon-1',
        planCode: 'WK-R1',
        monthlyPlanId: months[0].id,
        title: 'Week 1 Field Allocation',
        weekStartDate: '2026-07-08',
        weekEndDate: '2026-07-14',
        module: 'M01',
        department: baseAnn.department,
        departmentCode: 'D01',
        locationId: baseAnn.locationId,
        organizationUnitId: baseAnn.organizationUnitId,
        weeklyTarget: 7,
        weeklyActual: null,
        targetUnit: 'ha',
        responsibleOfficerId: 'usr-da-01',
        attachmentIds: [],
        status: 'DRAFT',
        versionNumber: 1,
        approvals: [],
        revisions: [],
        createdByUserId: 'usr-da-01',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'w-recon-2',
        planCode: 'WK-R2',
        monthlyPlanId: months[0].id,
        title: 'Week 2 Field Allocation',
        weekStartDate: '2026-07-15',
        weekEndDate: '2026-07-21',
        module: 'M01',
        department: baseAnn.department,
        departmentCode: 'D01',
        locationId: baseAnn.locationId,
        organizationUnitId: baseAnn.organizationUnitId,
        weeklyTarget: 5, // Intentional sum = 12 vs monthly 15 -> variance -3
        weeklyActual: 0,
        targetUnit: 'ha',
        responsibleOfficerId: 'usr-da-01',
        attachmentIds: [],
        status: 'DRAFT',
        versionNumber: 1,
        approvals: [],
        revisions: [],
        createdByUserId: 'usr-da-01',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const wmRecon = reconcileWeeklyToMonthly(months[0], weeks);
    expect(wmRecon.isReconciled).toBe(false);
    expect(wmRecon.targetVariance).toBe(-3);

    const fullRecon = reconcileFullPlanningHierarchy({
      annualPlans: [baseAnn],
      quarterlyPlans: qtrs,
      monthlyPlans: months,
      weeklyPlans: weeks,
    });
    expect(fullRecon.mismatchCount).toBe(1);

    // Validation rejects bad department code or negative target
    const badMonthly = validateMonthlyPlan({ ...months[0], departmentCode: 'D99', monthlyTarget: -5 }, []);
    expect(badMonthly.valid).toBe(false);
    expect(badMonthly.errors.length).toBeGreaterThanOrEqual(2);

    const badWeekly = validateWeeklyPlan({ ...weeks[0], weekStartDate: '2026-07-22', weekEndDate: '2026-07-10' }, []);
    expect(badWeekly.valid).toBe(false);
    expect(validateQuarterlyPlan(qtrs[0], []).valid).toBe(true);
  });

  it('4. Enforces API persistence for 5 tiers, canonical linkage, 409 PLAN_IMMUTABLE, revision drafts & offline sync conflict mapping', async () => {
    const sampleAct = listDepartmentCanonicalActivities('D01', { limit: 1 })[0];
    expect(sampleAct).toBeTruthy();

    const seed = createInitialSeedState();
    const daUser = seed.users.find((u) => u.id === 'usr-da-01')!;

    // Create Annual Plan in DRAFT via DA user with canonical activity D01 linkage
    const annPlan: AnnualPlan = {
      id: 'ann-p4-api-01',
      planCode: 'ANN-P4-001',
      strategicPlanId: seed.strategicPlans[0]?.id || '',
      title: 'D01 Seed Multiplication Annual Plan',
      fiscalYearLabel: '2026/2027',
      ethiopianFiscalYear: 'EFY 2019',
      module: 'M01',
      department: 'Crop Development',
      departmentCode: 'D01',
      orgUnitId: 'org-dept-d01',
      canonicalActivityId: sampleAct.canonicalActivityId,
      locationId: daUser.assignedLocationId,
      organizationUnitId: daUser.organizationUnitId,
      annualTargetTotal: 200,
      annualActualTotal: null,
      targetUnit: sampleAct.measurementUnit || 'ha',
      measurementUnitSourceStatus:
        sampleAct.unitValidationStatus === 'Unit present' ? 'Unit present' : 'Unit needs department confirmation',
      totalBudgetEtb: 120000,
      budgetSource: 'Regional Treasury',
      budgetReferenceCode: '6213-D01',
      responsibleOfficerId: daUser.id,
      summary: 'Phase 4 API plan persistence check',
      assumptions: 'Verified regional seed availability',
      attachmentIds: [],
      status: 'DRAFT',
      versionNumber: 1,
      approvals: [],
      revisions: [],
      createdByUserId: daUser.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const createAnn = await httpJson<AnnualPlan>(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ tier: 'ANNUAL', plan: annPlan }),
    });
    expect(createAnn.status).toBe(201);
    expect(createAnn.body.ok).toBe(true);

    // Reject unknown canonical activity on API
    const badActRes = await httpJson(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        tier: 'ANNUAL',
        plan: { ...annPlan, id: 'ann-bad-act', planCode: 'ANN-BAD', canonicalActivityId: 'ACT-DOES-NOT-EXIST' },
      }),
    });
    expect(badActRes.status).toBe(400);

    // Submit DRAFT -> DEPARTMENT_REVIEW by author DA
    const submitRes = await httpJson<AnnualPlan>(baseUrl, `/api/v1/plans/${annPlan.id}/transition`, {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ nextStatus: 'DEPARTMENT_REVIEW', comment: 'Submitted by DA for review' }),
    });
    expect(submitRes.status).toBe(200);

    // Move DEPARTMENT_REVIEW -> SUPERVISOR_REVIEW by Supervisor
    const supReviewRes = await httpJson<AnnualPlan>(baseUrl, `/api/v1/plans/${annPlan.id}/transition`, {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'SUPERVISOR_REVIEW', comment: 'Supervisor review started' }),
    });
    expect(supReviewRes.status).toBe(200);

    // SoD blocks DA (author) from approving own plan
    const sodBlock = await httpJson(baseUrl, `/api/v1/plans/${annPlan.id}/transition`, {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ nextStatus: 'APPROVED', comment: 'Self-approval attempt' }),
    });
    expect(sodBlock.status).toBe(403);

    // Approve plan via Supervisor (enforcing SoD)
    const transRes = await httpJson<AnnualPlan>(baseUrl, `/api/v1/plans/${annPlan.id}/transition`, {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'APPROVED', comment: 'Approved by supervisor for EFY 2019' }),
    });
    expect(transRes.status).toBe(200);
    if (transRes.body.ok) {
      expect(transRes.body.data.status).toBe('APPROVED');
      expect(isPlanImmutableStatus(transRes.body.data.status)).toBe(true);
    }

    // Direct edit on APPROVED plan MUST fail with 409 PLAN_IMMUTABLE
    const immutableEditRes = await httpJson(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        tier: 'ANNUAL',
        plan: { ...annPlan, status: 'APPROVED', annualTargetTotal: 9999 },
      }),
    });
    expect(immutableEditRes.status).toBe(409);
    if (!immutableEditRes.body.ok) {
      expect(immutableEditRes.body.error.code).toBe('PLAN_IMMUTABLE');
    }

    // Offline sync push modifying an immutable APPROVED plan records VERSION_CONFLICT safely
    const offlineConflict = await httpJson<OfflineSyncPushResult>(baseUrl, '/api/v1/sync/push', {
      method: 'POST',
      token: adminToken,
      idempotencyKey: 'idem-p4-imm-sync-1',
      body: JSON.stringify({
        deviceId: 'test-device-p4',
        baseServerRevision: 1,
        mutations: [
          {
            clientMutationId: 'mut-imm-1',
            entityType: 'PLAN',
            entityId: annPlan.id,
            operation: 'UPSERT',
            clientTimestamp: Date.now(),
            payload: { ...annPlan, tier: 'ANNUAL', status: 'APPROVED', annualTargetTotal: 777 },
          },
        ],
      }),
    });
    expect(offlineConflict.status).toBe(200);
    if (offlineConflict.body.ok) {
      expect(offlineConflict.body.data.conflicts).toHaveLength(1);
      expect(offlineConflict.body.data.conflicts[0].conflictKind).toBe('VERSION_CONFLICT');
      expect(offlineConflict.body.data.conflicts[0].code).toBe('PLAN_IMMUTABLE');
    }

    // Creating Revision Draft clones immutable plan into mutable DRAFT with revisionOfPlanId link
    const revDraftRes = await httpJson<{ tier: string; draftPlan: AnnualPlan }>(
      baseUrl,
      `/api/v1/plans/${annPlan.id}/revision-draft`,
      {
        method: 'POST',
        token: daToken,
        body: JSON.stringify({ reason: 'Mid-year seed target adjustment' }),
      }
    );
    expect(revDraftRes.status).toBe(201);
    if (revDraftRes.body.ok) {
      expect(revDraftRes.body.data.draftPlan.status).toBe('DRAFT');
      expect(revDraftRes.body.data.draftPlan.revisionOfPlanId).toBe(annPlan.id);
    }

    // Verify revision history endpoint returns full JSON snapshots
    const revsRes = await httpJson<Array<{ versionNumber: number; payloadSnapshot: AnnualPlan | null }>>(
      baseUrl,
      `/api/v1/plans/${annPlan.id}/revisions`,
      { token: daToken }
    );
    expect(revsRes.status).toBe(200);
    if (revsRes.body.ok) {
      expect(revsRes.body.data.length).toBeGreaterThanOrEqual(2);
      expect(revsRes.body.data[0].payloadSnapshot?.id).toBe(annPlan.id);
    }

    // Verify Planning Configuration & Consolidation Reconciliation endpoints
    const cfgRes = await httpJson<{
      departments: Array<{ code: string }>;
      fieldContractCount: number;
    }>(baseUrl, '/api/v1/planning/configurations', { token: adminToken });
    expect(cfgRes.status).toBe(200);
    if (cfgRes.body.ok) {
      expect(cfgRes.body.data.departments).toHaveLength(18);
      expect(cfgRes.body.data.fieldContractCount).toBe(28);
    }

    const reconRes = await httpJson<{ countsByTier: { ANNUAL: number } }>(
      baseUrl,
      '/api/v1/planning/reconcile?departmentCode=D01',
      { token: adminToken }
    );
    expect(reconRes.status).toBe(200);
    if (reconRes.body.ok) {
      expect(reconRes.body.data.countsByTier.ANNUAL).toBeGreaterThanOrEqual(2);
    }
  });

  it('5. Executes Phase 4 SQLite schema migration v4 (dry-run / apply / verify / rollback / re-apply) with zero data loss', () => {
    const fileDbPath = path.join(tempDir, 'phase4-mig-test.sqlite');
    const prepDb = new DatabaseSync(fileDbPath);
    runDatabaseMigrations(prepDb, 3);
    ensureDatabaseSeeded(prepDb);
    ensurePhase3BaselineSeeded(prepDb);
    const planCountBefore = (prepDb.prepare('SELECT COUNT(*) AS cnt FROM plans').get() as { cnt: number }).cnt;
    prepDb.close();

    expect(planCountBefore).toBeGreaterThan(0);

    const dry = runPhase4PlanningMigration(fileDbPath, 'dry-run');
    expect(dry.schemaVersionBefore).toBe(3);
    expect(dry.schemaVersionAfter).toBe(4);
    expect(dry.appliedVersions).toEqual([4]);

    const applied = runPhase4PlanningMigration(fileDbPath, 'apply');
    expect(applied.schemaVersionBefore).toBe(3);
    expect(applied.schemaVersionAfter).toBe(4);
    expect(applied.appliedVersions).toEqual([4]);
    expect(applied.backupSnapshotPath).toBeTruthy();
    expect(fs.existsSync(applied.backupSnapshotPath!)).toBe(true);
    expect(applied.verifiedColumns).toContain('department_code');
    expect(applied.verifiedColumns).toContain('canonical_activity_id');
    expect(applied.verifiedColumns).toContain('revision_of_plan_id');

    const verified = runPhase4PlanningMigration(fileDbPath, 'verify');
    expect(verified.schemaVersionAfter).toBe(4);

    // Rollback to v3 preserves existing plan rows
    const rolled = runPhase4PlanningMigration(fileDbPath, 'rollback');
    expect(rolled.schemaVersionAfter).toBe(3);
    expect(rolled.rolledBackVersions).toEqual([4]);

    const checkDb = new DatabaseSync(fileDbPath);
    const planCountAfterRollback = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM plans').get() as { cnt: number }).cnt;
    expect(planCountAfterRollback).toBe(planCountBefore);
    rollbackMigrationsToVersion(checkDb, 3);
    checkDb.close();

    // Re-apply v4 cleanly
    const reapplied = runPhase4PlanningMigration(fileDbPath, 'apply');
    expect(reapplied.schemaVersionAfter).toBe(4);
  });

  it('6. Builds and round-trip verifies 5-sheet SheetJS (.xlsx) Planning Contract export preserving blank vs zero', () => {
    const seed = createInitialSeedState();
    const blankAndZeroAnnual: AnnualPlan = {
      ...seed.annualPlans[0],
      id: 'ann-xlsx-01',
      planCode: 'ANN-XLSX-01',
      departmentCode: 'D02',
      annualTargetTotal: 0, // Numeric zero MUST stay 0 in Excel cell
      annualActualTotal: null, // Blank null MUST stay empty cell in Excel
      targetUnit: 'Kuntaala',
      totalBudgetEtb: 50000,
    };

    const { workbook, rowsCount } = buildCanonicalPlanningExcelWorkbook({
      state: {
        strategicPlans: seed.strategicPlans,
        annualPlans: [blankAndZeroAnnual],
        quarterlyPlans: seed.quarterlyPlans,
        monthlyPlans: seed.monthlyPlans,
        weeklyPlans: seed.weeklyPlans,
      },
      actorName: 'QA Verifier',
    });

    expect(rowsCount).toBeGreaterThan(0);
    expect(workbook.SheetNames).toEqual([
      'Planning_Registry',
      'Dept_Configs_D01_D18',
      'Canonical_Activities',
      'Hierarchy_Reconciliation',
      'Field_Contract_Metadata',
    ]);

    // Round-trip binary XLSX write & readback
    const binary = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
    const parsedBook = XLSX.read(binary, { type: 'buffer' });

    expect(parsedBook.SheetNames).toEqual(workbook.SheetNames);

    const registryRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(parsedBook.Sheets['Planning_Registry'], {
      defval: '',
    });
    const zeroRow = registryRows.find((r) => r['Plan_Code'] === 'ANN-XLSX-01');
    expect(zeroRow).toBeTruthy();
    expect(zeroRow!['Planned_Target']).toBe(0);
    expect(zeroRow!['Actual_Achieved']).toBe('');
    expect(zeroRow!['Department_Code']).toBe('D02');

    const deptSheet = XLSX.utils.sheet_to_json<Record<string, unknown>>(parsedBook.Sheets['Dept_Configs_D01_D18']);
    expect(deptSheet).toHaveLength(18);
  });

  it('7. Renders CanonicalActivitySelector & upgraded PlanningManagementWorkspace cleanly in SSR', () => {
    const seed = createInitialSeedState();
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const noop = () => {};

    // Client revision draft helper check
    const revDraft = createRevisionDraftFromApprovedPlan(
      { ...seed.annualPlans[0], status: 'APPROVED' },
      adminUser,
      'Governance check revision'
    );
    expect(revDraft.status).toBe('DRAFT');
    expect(revDraft.revisionOfPlanId).toBe(seed.annualPlans[0].id);

    const selectorHtml = renderToStaticMarkup(
      React.createElement(CanonicalActivitySelector, {
        departmentCode: 'D01',
        onChangeDepartment: noop,
        onSelectPrefill: noop,
      })
    );
    expect(selectorHtml).toContain('Canonical Activity');
    expect(selectorHtml).toContain('D01');

    const dashboardHtml = renderToStaticMarkup(
      React.createElement(PlanningManagementWorkspace, {
        state: seed,
        currentUser: adminUser,
        initialSubTab: 'dashboard',
        onSaveStrategicPlan: noop,
        onSaveAnnualPlan: noop,
        onSaveQuarterlyPlan: noop,
        onBatchSaveQuarterlyPlans: noop,
        onSaveMonthlyPlan: noop,
        onSaveWeeklyPlan: noop,
        onSaveTask: noop,
        onSavePerformanceIndicator: noop,
        onSaveMonitoringRecord: noop,
        onSaveBudgetAllocation: noop,
        onSaveCorrectiveAction: noop,
        onTransitionRecord: noop,
        onTransitionIndicator: noop,
      })
    );

    const annualHtml = renderToStaticMarkup(
      React.createElement(PlanningManagementWorkspace, {
        state: seed,
        currentUser: adminUser,
        initialSubTab: 'annual',
        onSaveStrategicPlan: noop,
        onSaveAnnualPlan: noop,
        onSaveQuarterlyPlan: noop,
        onBatchSaveQuarterlyPlans: noop,
        onSaveMonthlyPlan: noop,
        onSaveWeeklyPlan: noop,
        onSaveTask: noop,
        onSavePerformanceIndicator: noop,
        onSaveMonitoringRecord: noop,
        onSaveBudgetAllocation: noop,
        onSaveCorrectiveAction: noop,
        onTransitionRecord: noop,
        onTransitionIndicator: noop,
      })
    );

    expect(dashboardHtml).toContain('Contract (.xlsx)');
    expect(dashboardHtml).toContain('All 18 Departments');
    expect(annualHtml).toContain('Immutable Historical Plan');
    expect(annualHtml).toContain('New Revision Draft');
  });
});
