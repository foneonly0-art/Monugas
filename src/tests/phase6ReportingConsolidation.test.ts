import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

vi.mock('leaflet', () => ({ default: {} }));
import { runPhase6ReportingMigration } from '../../scripts/migrate_phase6_reporting';
import { createBackendApp, type BackendAppInstance } from '../../server/app';
import { rollbackMigrationsToVersion, runDatabaseMigrations } from '../../server/db/migrations';
import { ensurePhase3BaselineSeeded } from '../../server/db/phase3SeedAndMigration';
import { ensureDatabaseSeeded } from '../../server/db/seed';
import { DashboardView } from '../components/DashboardView';
import { ReportingManagementWorkspace } from '../components/ReportingManagementWorkspace';
import { StandardizedReportingWorkspace } from '../components/StandardizedReportingWorkspace';
import {
  APPROVED_DEPARTMENTS_18,
  AUTHORITATIVE_BASELINE_TOTALS,
} from '../data/approvedBaseline/referenceRegisters';
import { createInitialSeedState } from '../data/seedData';
import type {
  ApiResponse,
  AuthLoginResult,
  DashboardReportingReconciliation,
  EvidenceAttachmentRecord,
  ReportRevisionDto,
  ReportingConfigurationSummaryDto,
} from '../lib/apiContracts';
import {
  buildMaster294DepartmentExcelWorkbook,
  buildStandardizedPdfDocument,
} from '../lib/excelAndPdfEngine';
import {
  APPROVED_294_MASTER_HEADERS,
  APPROVED_CANONICAL_ACTIVITIES,
  DEPARTMENT_REPORTING_CONFIGS,
  MASTER_294_REPORTING_FIELD_REGISTRY,
  REPORTING_FIELD_CONTRACT_GAPS,
  REPORTING_FIELD_CONTRACT_REGISTRY,
  aggregateContextualEntriesMetrics,
  buildContextualReportPrefillFromPlan,
  buildReportingDashboardReconciliation,
  checkReportingPeriodSubmissionWindow,
  compareReportingPeriods,
  computeMasterVarianceAndAchievement,
  evaluateReportEvidenceCompleteness,
  getDepartmentReportingConfig,
  listApprovedPlansForReporting,
  validateHierarchyRollupTotals,
} from '../lib/reportingEngine';
import * as compatPlanningReporting from '../lib/planningReportingEngine';
import * as compatStandardizedCalc from '../lib/standardizedCalculations';
import type { AnnualPlan, Report, ReportingPeriod } from '../types/bqqu';
import type { ContextualReportEntry, StandardizedReportInstance } from '../types/standardizedReporting';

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

describe('BQQU SMART Phase 6 — Reporting Consolidation, 18 Depts, 294-Col Contract, Evidence Truth & Reconciliation', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempDir = '';
  let adminToken = '';
  let supervisorToken = '';
  let daToken = '';
  let m15Token = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase6-test-'));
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
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminPhase6#2026' }),
    });
    if (!claim.body.ok) {
      throw new Error('Failed to claim admin session for Phase 6 test suite.');
    }
    adminToken = claim.body.data.token;

    const issueToken = async (userId: string, passcode: string) => {
      await httpJson(baseUrl, `/api/v1/users/${userId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ passcode }),
      });
      const login = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ userId, passcode }),
      });
      if (!login.body.ok) throw new Error(`Failed login for ${userId}`);
      return login.body.data.token;
    };

    supervisorToken = await issueToken('usr-supervisor-01', 'SupPhase6#2026');
    daToken = await issueToken('usr-da-01', 'DaPhase6#2026');
    m15Token = await issueToken('usr-case-01', 'M15Phase6#2026');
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

  it('1. Enforces all 18 department reporting configs (D01–D18) and preserves baseline invariants & adapters', () => {
    expect(DEPARTMENT_REPORTING_CONFIGS).toHaveLength(18);
    expect(APPROVED_CANONICAL_ACTIVITIES).toHaveLength(AUTHORITATIVE_BASELINE_TOTALS.canonicalActivitiesCount);
    expect(APPROVED_CANONICAL_ACTIVITIES).toHaveLength(3256);

    const totalCanon = DEPARTMENT_REPORTING_CONFIGS.reduce((s, d) => s + d.canonicalActivitiesCount, 0);
    const totalDupes = APPROVED_DEPARTMENTS_18.reduce((s, d) => s + d.duplicateGroupsConfirmed, 0);
    const totalRedundant = APPROVED_DEPARTMENTS_18.reduce((s, d) => s + d.redundantRecordsConsolidated, 0);
    const totalUnresolved = DEPARTMENT_REPORTING_CONFIGS.reduce((s, d) => s + d.unitsRequiringConfirmation, 0);
    const totalMarkers = DEPARTMENT_REPORTING_CONFIGS.reduce((s, d) => s + d.nonNumericMarkersCount, 0);

    expect(totalCanon).toBe(3256);
    expect(totalDupes).toBe(264);
    expect(totalRedundant).toBe(299);
    expect(totalUnresolved).toBe(641);
    expect(totalMarkers).toBe(151);

    for (const cfg of DEPARTMENT_REPORTING_CONFIGS) {
      expect(cfg.supportedTiers).toEqual(['ANNUAL', 'QUARTERLY', 'MONTHLY', 'WEEKLY']);
      expect(cfg.workflowPolicyStatus).toBe('DRAFT_NOT_ACTIVATED');
      expect(cfg.orgUnitId).toBe(`org-dept-${cfg.code.toLowerCase()}`);
    }

    expect(getDepartmentReportingConfig('D05')?.primaryReportCategory).toBe('B_CHU_EMPLOYMENT');
    expect(getDepartmentReportingConfig('D15')?.primaryReportCategory).toBe('C_BUDGET_EXPENDITURE');
    expect(getDepartmentReportingConfig('D99')).toBeNull();

    // Compatibility adapters remain wired cleanly
    expect(typeof compatPlanningReporting.exportExcelWorkbook).toBe('function');
    expect(typeof compatStandardizedCalc.computeSafePercentage).toBe('function');
  });

  it('2. Verifies exact 294-column Field Contract Registry cell-for-cell against BQQU_SMART_Approved_18_Department_Reporting_v1.0.xlsx', () => {
    const fixturePath = path.resolve(
      process.cwd(),
      'src/tests/fixtures/BQQU_SMART_Approved_18_Department_Reporting_v1.0.xlsx'
    );
    expect(fs.existsSync(fixturePath)).toBe(true);

    const wb = XLSX.read(fs.readFileSync(fixturePath), { type: 'buffer' });
    expect(wb.SheetNames[0]).toBe('Read Me');
    expect(wb.SheetNames).toHaveLength(19); // Read Me + 18 department sheets

    expect(APPROVED_294_MASTER_HEADERS).toHaveLength(294);
    expect(MASTER_294_REPORTING_FIELD_REGISTRY).toHaveLength(294);
    expect(REPORTING_FIELD_CONTRACT_GAPS.status).toBe('VERIFIED_COMPLETE');
    expect(REPORTING_FIELD_CONTRACT_GAPS.verifiedMaster294ColumnsCount).toBe(294);
    expect(REPORTING_FIELD_CONTRACT_GAPS.verifiedWorkbookColumnsCount).toBe(64);
    expect(REPORTING_FIELD_CONTRACT_GAPS.verifiedTotalFieldContractsCount).toBe(387);
    expect(REPORTING_FIELD_CONTRACT_REGISTRY).toHaveLength(387);
    expect(REPORTING_FIELD_CONTRACT_GAPS.missingExternalMasterColumnsCount).toBe(0);

    // Preserve literal duplicate 'Consolidation Status' header at columns 293 & 294
    expect(APPROVED_294_MASTER_HEADERS[292]).toBe('Consolidation Status');
    expect(APPROVED_294_MASTER_HEADERS[293]).toBe('Consolidation Status');

    for (const dept of DEPARTMENT_REPORTING_CONFIGS) {
      const sheetName = wb.SheetNames.find((s) => s.startsWith(`${dept.code} `));
      expect(sheetName).toBeTruthy();
      const ws = wb.Sheets[sheetName!];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
      const headerRow = rows[0].map((v) => String(v ?? '').trim());
      expect(headerRow).toHaveLength(294);
      expect(headerRow).toEqual(APPROVED_294_MASTER_HEADERS);
    }
  }, 20000);

  it('3. Computes canonical Variance, Achievement, Blank-vs-Zero semantics, Period Comparison, and Hierarchy Rollup', () => {
    // Numeric positive plan & actual
    const positive = computeMasterVarianceAndAchievement(200, 150, 1);
    expect(positive.variance).toBe(-50);
    expect(positive.achievementPct).toBe(75);
    expect(positive.achievementFraction).toBe(0.75);
    expect(positive.displayPct).toBe('75.0%');

    // Numeric zero actual over positive plan -> 0% (NOT blank!)
    const zeroActual = computeMasterVarianceAndAchievement(100, 0, 1);
    expect(zeroActual.variance).toBe(-100);
    expect(zeroActual.achievementPct).toBe(0);
    expect(zeroActual.displayPct).toBe('0.0%');

    // Zero or blank plan -> blank achievement (never divide by zero / NaN / Infinity)
    const zeroPlan = computeMasterVarianceAndAchievement(0, 50, 1);
    expect(zeroPlan.variance).toBe(50);
    expect(zeroPlan.achievementPct).toBeNull();
    expect(zeroPlan.displayPct).toBe('');

    const blankInputs = computeMasterVarianceAndAchievement(null, null, 1);
    expect(blankInputs.variance).toBeNull();
    expect(blankInputs.achievementPct).toBeNull();

    // Period comparison
    const pComp = compareReportingPeriods(120, 100, '2026-Q2', '2026-Q1');
    expect(pComp.deltaAbsolute).toBe(20);
    expect(pComp.deltaPct).toBe(20);
    expect(pComp.trend).toBe('UP');

    // Aggregate contextual entries
    const sampleEntries: ContextualReportEntry[] = [
      {
        id: 'ce-1',
        approvedPlanId: 'p1',
        planCode: 'ANN-01',
        planLevel: 'ANNUAL',
        activityTitle: 'Sub-activity A',
        departmentCode: 'D01',
        locationId: 'loc-oromia',
        plannedTarget: 80,
        actualAchieved: 60,
        previousPeriodActual: 50,
        unit: 'ha',
        unitStatus: 'Unit present',
        attachmentIds: [],
        recordedByUserId: 'usr-da-01',
        recordedAt: 1000,
      },
      {
        id: 'ce-2',
        approvedPlanId: 'p2',
        planCode: 'ANN-02',
        planLevel: 'ANNUAL',
        activityTitle: 'Sub-activity B',
        departmentCode: 'D01',
        locationId: 'loc-oromia',
        plannedTarget: 20,
        actualAchieved: 0,
        previousPeriodActual: 10,
        unit: 'ha',
        unitStatus: 'Unit present',
        attachmentIds: [],
        recordedByUserId: 'usr-da-01',
        recordedAt: 1000,
      },
    ];
    const agg = aggregateContextualEntriesMetrics(sampleEntries);
    expect(agg.totalPlan).toBe(100);
    expect(agg.totalActual).toBe(60);
    expect(agg.totalVariance).toBe(-40);
    expect(agg.achievementPct).toBe(60);
    expect(agg.periodComparison.deltaAbsolute).toBe(0);

    // Rollup check
    const goodRollup = validateHierarchyRollupTotals(
      [
        { plan: 60, actual: 45 },
        { plan: 40, actual: 15 },
      ],
      { plan: 100, actual: 60 }
    );
    expect(goodRollup.reconciled).toBe(true);
    const badRollup = validateHierarchyRollupTotals([{ plan: 60, actual: 45 }], { plan: 100, actual: 60 });
    expect(badRollup.reconciled).toBe(false);
    expect(badRollup.planDifference).toBe(40);
  });

  it('4. Integrates Approved 5-Tier Plans into Contextual Reports preserving unconfirmed DEC-002 units and non-numeric markers', () => {
    const seed = createInitialSeedState();
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const unresolvedAct = APPROVED_CANONICAL_ACTIVITIES.find(
      (a) => a.unitValidationStatus === 'Unit needs department confirmation' && a.departmentCode === 'D01'
    )!;
    const markerAct = APPROVED_CANONICAL_ACTIVITIES.find((a) => a.isNonNumericHistoricalMarker)!;

    const customAnnual: AnnualPlan = {
      ...seed.annualPlans[0],
      id: 'ann-dec002-1',
      planCode: 'ANN-D01-99',
      departmentCode: 'D01',
      canonicalActivityId: unresolvedAct.canonicalActivityId,
      annualTargetTotal: 500,
      targetUnit: unresolvedAct.measurementUnit || '',
      measurementUnitSourceStatus: 'Unit needs department confirmation',
      historicalTargetMarker: markerAct.historicalAnnualTargetSourceValue
        ? String(markerAct.historicalAnnualTargetSourceValue)
        : '>>',
      isNonNumericHistoricalRef: true,
      status: 'APPROVED',
    };

    const eligible = listApprovedPlansForReporting(
      {
        ...seed,
        annualPlans: [customAnnual, ...seed.annualPlans.map((p) => ({ ...p, status: 'APPROVED' as const }))],
      },
      adminUser,
      { departmentCode: 'D01', reportingTier: 'ANNUAL' }
    );
    const matched = eligible.find((p) => p.planId === 'ann-dec002-1');
    expect(matched).toBeTruthy();
    expect(matched!.unitStatus).toBe('Unit needs department confirmation');
    expect(matched!.isNonNumericHistoricalRef).toBe(true);

    const tpl = seed.standardizedTemplates[0];
    const period = seed.reportingPeriods.find((p) => p.status === 'OPEN') || seed.reportingPeriods[0];
    const prefilled = buildContextualReportPrefillFromPlan({
      plan: matched!,
      template: tpl,
      period,
      locations: seed.locations,
      currentUser: adminUser,
    });

    expect(prefilled.approvedPlanId).toBe('ann-dec002-1');
    expect(prefilled.departmentCode).toBe('D01');
    expect(prefilled.reportingTier).toBe('ANNUAL');
    expect(prefilled.contextualEntries).toHaveLength(1);
    expect(prefilled.contextualEntries![0].unitStatus).toBe('Unit needs department confirmation');
    expect(prefilled.contextualEntries![0].plannedTarget).toBe(500);
  });

  it('5. Enforces Server API Reporting Contracts, 409 Immutability, Revisions, Closed Period Locks, SoD & M15 Isolation', async () => {
    const cfgRes = await httpJson<ReportingConfigurationSummaryDto>(
      baseUrl,
      '/api/v1/reporting/configurations',
      { token: adminToken }
    );
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.ok).toBe(true);
    if (cfgRes.body.ok) {
      expect(cfgRes.body.data.departmentsCount).toBe(18);
      expect(cfgRes.body.data.master294FieldContractCount).toBe(294);
      expect(cfgRes.body.data.fieldContractCount).toBe(387);
    }

    const seed = createInitialSeedState();
    const daUser = seed.users.find((u) => u.id === 'usr-da-01')!;
    const periodOpen = seed.reportingPeriods.find((p) => p.status === 'OPEN') || seed.reportingPeriods[0];
    const validActivity = APPROVED_CANONICAL_ACTIVITIES.find((a) => a.departmentCode === 'D01')!;

    // Reject linking nonexistent approvedPlanId
    const badPlanRes = await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        kind: 'STANDARDIZED',
        report: {
          ...seed.standardizedReports[0],
          id: 'sr-bad-plan-link',
          reportCode: 'SR-BAD-PLAN',
          departmentCode: 'D01',
          canonicalActivityId: validActivity.canonicalActivityId,
          approvedPlanId: 'nonexistent-plan-999',
          reportingPeriodId: periodOpen.id,
          reportingTier: 'MONTHLY',
          locationId: daUser.assignedLocationId,
          createdByUserId: daUser.id,
          status: 'DRAFT',
        },
      }),
    });
    expect(badPlanRes.status).toBe(400);

    // Create valid plan-linked DRAFT contextual report as DA
    const reportId = 'sr-phase6-api-01';
    const validPlanId = seed.annualPlans[0].id;
    const baseReport: StandardizedReportInstance = {
      ...seed.standardizedReports[0],
      id: reportId,
      reportCode: 'SR-P6-API-01',
      departmentCode: 'D01',
      orgUnitId: 'org-dept-d01',
      approvedPlanId: validPlanId,
      canonicalActivityId: validActivity.canonicalActivityId,
      reportingPeriodId: periodOpen.id,
      reportingTier: 'QUARTERLY',
      locationId: daUser.assignedLocationId,
      createdByUserId: daUser.id,
      status: 'DRAFT',
      contextualEntries: [
        {
          id: 'ctx-api-1',
          approvedPlanId: validPlanId,
          planCode: seed.annualPlans[0].planCode,
          planLevel: 'ANNUAL',
          canonicalActivityId: validActivity.canonicalActivityId,
          activityTitle: validActivity.sourceWording,
          departmentCode: 'D01',
          locationId: daUser.assignedLocationId,
          plannedTarget: 250,
          actualAchieved: 225,
          previousPeriodActual: 180,
          unit: 'ha',
          unitStatus: 'Unit present',
          attachmentIds: [],
          recordedByUserId: daUser.id,
          recordedAt: Date.now(),
        },
      ],
    };

    const createRes = await httpJson<StandardizedReportInstance>(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ kind: 'STANDARDIZED', report: baseReport }),
    });
    expect(createRes.status).toBe(201);

    // Submit as DA -> VERIFIED as Supervisor (creator != reviewer) -> APPROVED as Admin
    const subRes = await httpJson(baseUrl, `/api/v1/reports/${reportId}/transition`, {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ nextStatus: 'SUBMITTED', comment: 'Submitted for Phase 6 review' }),
    });
    expect(subRes.status).toBe(200);

    // SoD enforcement: DA (creator) cannot verify own report
    const selfVerifyRes = await httpJson(baseUrl, `/api/v1/reports/${reportId}/transition`, {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ nextStatus: 'VERIFIED', comment: 'Self verify should fail' }),
    });
    expect(selfVerifyRes.status).toBe(403);

    const verifyRes = await httpJson(baseUrl, `/api/v1/reports/${reportId}/transition`, {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'VERIFIED', comment: 'Verified by supervisor' }),
    });
    expect(verifyRes.status).toBe(200);

    const approveRes = await httpJson(baseUrl, `/api/v1/reports/${reportId}/transition`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ nextStatus: 'APPROVED', comment: 'Approved by department director/admin' }),
    });
    expect(approveRes.status).toBe(200);

    // Immutability check: mutating APPROVED report must fail with 409 REPORT_IMMUTABLE
    const mutateApprovedRes = await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        kind: 'STANDARDIZED',
        report: {
          ...baseReport,
          narrative: { ...baseReport.narrative, majorAchievements: 'Illegal tamper' },
        },
      }),
    });
    expect(mutateApprovedRes.status).toBe(409);
    if (!mutateApprovedRes.body.ok) {
      expect(mutateApprovedRes.body.error.code).toBe('REPORT_IMMUTABLE');
    }

    // Duplicate APPROVED report conflict check for same category + location + period
    const dupDraftId = 'sr-phase6-dup-02';
    await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        kind: 'STANDARDIZED',
        report: { ...baseReport, id: dupDraftId, reportCode: 'SR-P6-DUP-02', status: 'DRAFT' },
      }),
    });
    await httpJson(baseUrl, `/api/v1/reports/${dupDraftId}/transition`, {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ nextStatus: 'SUBMITTED', comment: 'Submit duplicate test' }),
    });
    await httpJson(baseUrl, `/api/v1/reports/${dupDraftId}/transition`, {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ nextStatus: 'VERIFIED', comment: 'Verify duplicate test' }),
    });
    const dupApproveRes = await httpJson(baseUrl, `/api/v1/reports/${dupDraftId}/transition`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ nextStatus: 'APPROVED', comment: 'Should conflict' }),
    });
    expect(dupApproveRes.status).toBe(409);
    if (!dupApproveRes.body.ok) {
      expect(dupApproveRes.body.error.code).toBe('DUPLICATE_REPORT_CONFLICT');
    }

    // Authorized revision draft branching + history endpoint
    const revDraftRes = await httpJson<{ draftReport: StandardizedReportInstance }>(
      baseUrl,
      `/api/v1/reports/${reportId}/revision-draft`,
      {
        method: 'POST',
        token: daToken,
        body: JSON.stringify({ reason: 'Post-approval correction addendum' }),
      }
    );
    expect(revDraftRes.status).toBe(201);
    if (revDraftRes.body.ok) {
      expect(revDraftRes.body.data.draftReport.status).toBe('DRAFT');
      expect(revDraftRes.body.data.draftReport.revisionOfReportId).toBe(reportId);
      expect(revDraftRes.body.data.draftReport.revisionNumber).toBeGreaterThanOrEqual(2);
    }

    const revsRes = await httpJson<ReportRevisionDto[]>(
      baseUrl,
      `/api/v1/reports/${reportId}/revisions`,
      { token: adminToken }
    );
    expect(revsRes.status).toBe(200);
    if (revsRes.body.ok) {
      expect(revsRes.body.data.length).toBeGreaterThanOrEqual(4); // Draft + Submit + Verify + Approve
    }

    // Closed Reporting Period Lock & Admin Reopen Override
    const closedPeriod = seed.reportingPeriods.find((p) => p.status === 'CLOSED');
    if (closedPeriod) {
      const closedCheckDa = checkReportingPeriodSubmissionWindow(seed.reportingPeriods, closedPeriod.id, daUser);
      expect(closedCheckDa.allowed).toBe(false);
      expect(closedCheckDa.isClosed).toBe(true);

      const blockedClosedRes = await httpJson(baseUrl, '/api/v1/reports', {
        method: 'POST',
        token: daToken,
        body: JSON.stringify({
          kind: 'STANDARDIZED',
          report: {
            ...baseReport,
            id: 'sr-closed-blocked',
            reportCode: 'SR-CLOSED-01',
            reportingPeriodId: closedPeriod.id,
            status: 'DRAFT',
          },
        }),
      });
      expect(blockedClosedRes.status).toBe(409);

      const adminOverrideRes = await httpJson(baseUrl, '/api/v1/reports', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          kind: 'STANDARDIZED',
          report: {
            ...baseReport,
            id: 'sr-closed-override',
            reportCode: 'SR-CLOSED-OVR-01',
            reportingPeriodId: closedPeriod.id,
            status: 'DRAFT',
            periodOverrideReason: 'Authorized late district reconciliation window',
          },
        }),
      });
      expect(adminOverrideRes.status).toBe(201);
    }

    // M15 confidentiality isolation
    const m15RepId = 'rep-m15-conf-test';
    const m15Payload: Report = {
      ...seed.reports[0],
      id: m15RepId,
      reportCode: 'RPT-M15-CONF',
      title: 'Confidential Safeguard Report',
      moduleScope: 'M15',
      confidentiality: 'CONFIDENTIAL_M15',
      reportingPeriodId: periodOpen.id,
      locationId: 'loc-oromia',
      departmentCode: 'D18',
      status: 'DRAFT',
    };
    const m15Create = await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: m15Token,
      body: JSON.stringify({ kind: 'INSTITUTIONAL', report: m15Payload }),
    });
    expect(m15Create.status).toBe(201);

    const daRevsM15 = await httpJson(baseUrl, `/api/v1/reports/${m15RepId}/revisions`, { token: daToken });
    expect(daRevsM15.status).toBe(403);
  });

  it('6. Enforces Evidence Truth Rule (Uploaded != Verified until Checksum + Reviewer Attestation)', async () => {
    const seed = createInitialSeedState();
    const daUser = seed.users.find((u) => u.id === 'usr-da-01')!;
    const periodOpen = seed.reportingPeriods.find((p) => p.status === 'OPEN') || seed.reportingPeriods[0];

    const repId = 'sr-evidence-truth-01';
    const rep: StandardizedReportInstance = {
      ...seed.standardizedReports[0],
      id: repId,
      reportCode: 'SR-EV-TRUTH-01',
      departmentCode: 'D02',
      reportingPeriodId: periodOpen.id,
      reportingTier: 'MONTHLY',
      locationId: daUser.assignedLocationId,
      createdByUserId: daUser.id,
      status: 'SUBMITTED',
      reviews: [],
      attachments: [{ id: 'att-local-unverified', fileName: 'local-note.txt', mimeType: 'text/plain', sizeBytes: 12, checksum: 'unverified', addedAt: 1000, addedByUserId: daUser.id }],
    };

    await httpJson(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ kind: 'STANDARDIZED', report: rep }),
    });

    // Local metadata only -> UNVERIFIED_UPLOAD
    const localOnly = evaluateReportEvidenceCompleteness(rep, []);
    expect(localOnly.verificationState).toBe('UNVERIFIED_UPLOAD');
    expect(localOnly.resultsVerifiedByReviewer).toBe(false);

    // Upload SHA-256 verified attachment to server (WITHOUT reviewer sign-off)
    const contentDataUrl = 'data:text/plain;base64,' + Buffer.from('Field crop measurement log').toString('base64');
    const attUpload = await httpJson<EvidenceAttachmentRecord>(baseUrl, '/api/v1/attachments', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({
        entityType: 'REPORT',
        entityId: repId,
        module: 'M03',
        locationId: daUser.assignedLocationId,
        fileName: 'field-measurement-log.txt',
        mimeType: 'text/plain',
        contentDataUrl,
      }),
    });
    expect(attUpload.status).toBe(201);
    const serverAtt = attUpload.body.ok ? [attUpload.body.data] : [];

    // Uploaded + checksum verified, NOT YET reviewed -> CHECKSUM_VERIFIED_AWAITING_REVIEW
    const uploadedNotReviewed = evaluateReportEvidenceCompleteness(rep, serverAtt);
    expect(uploadedNotReviewed.verificationState).toBe('CHECKSUM_VERIFIED_AWAITING_REVIEW');
    expect(uploadedNotReviewed.checksumVerifiedCount).toBe(1);
    expect(uploadedNotReviewed.resultsVerifiedByReviewer).toBe(false);

    // Independent reviewer verifies report -> creates ReportReview attestation -> VERIFIED_WITH_REVIEWER_ATTESTATION
    const verifiedRes = await httpJson<StandardizedReportInstance>(
      baseUrl,
      `/api/v1/reports/${repId}/transition`,
      {
        method: 'POST',
        token: supervisorToken,
        body: JSON.stringify({ nextStatus: 'VERIFIED', comment: 'Field evidence attested' }),
      }
    );
    expect(verifiedRes.status).toBe(200);
    if (verifiedRes.body.ok) {
      const postReview = evaluateReportEvidenceCompleteness(verifiedRes.body.data, serverAtt);
      expect(postReview.verificationState).toBe('VERIFIED_WITH_REVIEWER_ATTESTATION');
      expect(postReview.resultsVerifiedByReviewer).toBe(true);
      expect(postReview.reviewerAttestedCount).toBeGreaterThanOrEqual(1);
    }
  });

  it('7. Builds 294-Column 18-Department Excel Workbook & Standardized PDF Export with exact headers and Blank-vs-Zero parity', () => {
    const seed = createInitialSeedState();
    const sampleActD01 = APPROVED_CANONICAL_ACTIVITIES.find((a) => a.departmentCode === 'D01')!;
    const sampleActD02 = APPROVED_CANONICAL_ACTIVITIES.find((a) => a.departmentCode === 'D02')!;

    const repWithZero: StandardizedReportInstance = {
      ...seed.standardizedReports[0],
      id: 'sr-export-294',
      departmentCode: 'D01',
      reportingTier: 'ANNUAL',
      contextualEntries: [
        {
          id: 'ce-zero',
          approvedPlanId: seed.annualPlans[0].id,
          planCode: seed.annualPlans[0].planCode,
          planLevel: 'ANNUAL',
          canonicalActivityId: sampleActD01.canonicalActivityId,
          activityTitle: sampleActD01.sourceWording,
          departmentCode: 'D01',
          locationId: 'loc-oromia',
          plannedTarget: 100,
          actualAchieved: 0, // Must export numeric 0
          previousPeriodActual: 50,
          unit: 'ha',
          unitStatus: 'Unit present',
          attachmentIds: [],
          recordedByUserId: 'usr-admin-01',
          recordedAt: 1000,
        },
        {
          id: 'ce-blank',
          approvedPlanId: '',
          planCode: 'DIRECT',
          planLevel: 'ANNUAL',
          canonicalActivityId: sampleActD02.canonicalActivityId,
          activityTitle: sampleActD02.sourceWording,
          departmentCode: 'D02',
          locationId: 'loc-oromia',
          plannedTarget: 50,
          actualAchieved: null, // Must remain empty cell ''
          previousPeriodActual: null,
          unit: 'Kuntaala',
          unitStatus: 'Unit present',
          attachmentIds: [],
          recordedByUserId: 'usr-admin-01',
          recordedAt: 1000,
        },
      ],
    };

    const fullWb = buildMaster294DepartmentExcelWorkbook({
      standardizedReports: [repWithZero],
      annualPlans: seed.annualPlans,
      quarterlyPlans: seed.quarterlyPlans,
      monthlyPlans: seed.monthlyPlans,
      weeklyPlans: seed.weeklyPlans,
      includeFormulas: true,
    });

    // Must contain 'Read Me' + all 18 department sheets
    expect(fullWb.SheetNames).toHaveLength(19);
    expect(fullWb.SheetNames[0]).toBe('Read Me');
    const binary = XLSX.write(fullWb, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
    const parsed = XLSX.read(binary, { type: 'buffer' });
    expect(parsed.SheetNames).toEqual(fullWb.SheetNames);

    const d01Name = `${DEPARTMENT_REPORTING_CONFIGS[0].code} ${DEPARTMENT_REPORTING_CONFIGS[0].name}`.slice(0, 31);
    const d01Rows = XLSX.utils.sheet_to_json<unknown[]>(parsed.Sheets[d01Name], { header: 1, defval: '' });
    expect(d01Rows[0].map((v) => String(v))).toEqual(APPROVED_294_MASTER_HEADERS);
    // Check activity row has numeric 0 preserved in Annual Actual column (index 10)
    const zeroRowIdx = d01Rows.findIndex((r) => r[1] === sampleActD01.canonicalActivityId);
    expect(zeroRowIdx).toBeGreaterThan(0);
    const zeroRow = d01Rows[zeroRowIdx];
    expect(zeroRow[9]).toBe(100);
    expect(zeroRow[10]).toBe(0);
    // Excel formula present on Variance (col L = index 11) and Achievement (col M = index 12)
    const wsCellVar = parsed.Sheets[d01Name][`L${zeroRowIdx + 1}`];
    expect(wsCellVar?.f).toContain('IF(OR(');

    const d02Name = `${DEPARTMENT_REPORTING_CONFIGS[1].code} ${DEPARTMENT_REPORTING_CONFIGS[1].name}`.slice(0, 31);
    const d02Rows = XLSX.utils.sheet_to_json<unknown[]>(parsed.Sheets[d02Name], { header: 1, defval: '' });
    const blankRow = d02Rows.find((r) => r[1] === sampleActD02.canonicalActivityId)!;
    expect(blankRow[9]).toBe(50);
    expect(blankRow[10]).toBe(''); // Blank preserved!

    // PDF build returns valid %PDF- bytes
    const pdfDoc = buildStandardizedPdfDocument({
      report: repWithZero,
      templates: seed.standardizedTemplates,
      includeEnglish: true,
    });
    const pdfBuffer = Buffer.from(pdfDoc.output('arraybuffer'));
    expect(pdfBuffer.toString('utf8', 0, 5)).toBe('%PDF-');
  }, 20000);

  it('8. Reconciles Dashboard Reporting Read Models (Server & Client Parity, 18 Depts, Period Delta, Missing Reports, M15 Isolation)', async () => {
    const reconAdminRes = await httpJson<DashboardReportingReconciliation>(
      baseUrl,
      '/api/v1/dashboards/reconciliation',
      { token: adminToken }
    );
    expect(reconAdminRes.status).toBe(200);
    expect(reconAdminRes.body.ok).toBe(true);
    if (reconAdminRes.body.ok) {
      expect(reconAdminRes.body.data.departmentalPerformance).toHaveLength(18);
      expect(reconAdminRes.body.data.totalReportsCount).toBeGreaterThanOrEqual(2);
      expect(reconAdminRes.body.data.evidenceSummary.checksumVerifiedAttachments).toBeGreaterThanOrEqual(1);
    }

    // Filtered by D01
    const reconD01Res = await httpJson<DashboardReportingReconciliation>(
      baseUrl,
      '/api/v1/dashboards/reconciliation?departmentCode=D01',
      { token: adminToken }
    );
    expect(reconD01Res.status).toBe(200);
    if (reconD01Res.body.ok) {
      expect(reconD01Res.body.data.departmentalPerformance).toHaveLength(1);
      expect(reconD01Res.body.data.departmentalPerformance[0].departmentCode).toBe('D01');
    }

    // Client read-model M15 isolation parity
    const seed = createInitialSeedState();
    const daUser = seed.users.find((u) => u.id === 'usr-da-01')!;
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const m15OnlyReport: Report = {
      ...seed.reports[0],
      id: 'rpt-m15-hidden',
      reportCode: 'RPT-M15-ISO',
      moduleScope: 'M15',
      confidentiality: 'CONFIDENTIAL_M15',
      locationId: daUser.assignedLocationId,
      createdByUserId: 'usr-case-01',
      status: 'APPROVED',
      dataSummarySnapshot: {
        recordsCount: 1,
        verifiedRecordsCount: 1,
        indicatorsCount: 0,
        linkedPlanIds: [],
        linkedCorrectiveActionIds: [],
        totalBudgetEtb: 1000,
        totalActualEtb: 900,
        missingDataWarnings: [],
      },
    };
    const reconAsDa = buildReportingDashboardReconciliation(
      {
        locations: seed.locations,
        organizationUnitId: seed.config.organizationUnitId,
        enforceStrictLocationScope: seed.config.enforceStrictLocationScope,
        reportingPeriods: seed.reportingPeriods,
        standardizedReports: [],
        standardizedTemplates: seed.standardizedTemplates,
        reports: [m15OnlyReport],
        o4Reports: [],
        annualPlans: seed.annualPlans,
        quarterlyPlans: seed.quarterlyPlans,
        monthlyPlans: seed.monthlyPlans,
        weeklyPlans: seed.weeklyPlans,
        plannedActivities: seed.plannedActivities,
        performanceIndicators: [],
      },
      daUser
    );
    const reconAsAdmin = buildReportingDashboardReconciliation(
      {
        locations: seed.locations,
        organizationUnitId: seed.config.organizationUnitId,
        enforceStrictLocationScope: seed.config.enforceStrictLocationScope,
        reportingPeriods: seed.reportingPeriods,
        standardizedReports: [],
        standardizedTemplates: seed.standardizedTemplates,
        reports: [m15OnlyReport],
        o4Reports: [],
        annualPlans: seed.annualPlans,
        quarterlyPlans: seed.quarterlyPlans,
        monthlyPlans: seed.monthlyPlans,
        weeklyPlans: seed.weeklyPlans,
        plannedActivities: seed.plannedActivities,
        performanceIndicators: [],
      },
      adminUser
    );
    expect(reconAsDa.totalReportsCount).toBe(0);
    expect(reconAsAdmin.totalReportsCount).toBe(1);
  });

  it('9. Executes Phase 6 SQLite schema migration v5 (dry-run / apply / verify / rollback / re-apply) with zero report loss', () => {
    const fileDbPath = path.join(tempDir, 'phase6-mig-test.sqlite');
    const prepDb = new DatabaseSync(fileDbPath);
    runDatabaseMigrations(prepDb, 4);
    ensureDatabaseSeeded(prepDb);
    ensurePhase3BaselineSeeded(prepDb);
    const repCountBefore = (prepDb.prepare('SELECT COUNT(*) AS cnt FROM reports').get() as { cnt: number }).cnt;
    prepDb.close();

    expect(repCountBefore).toBeGreaterThan(0);

    const dry = runPhase6ReportingMigration(fileDbPath, 'dry-run');
    expect(dry.schemaVersionBefore).toBe(4);
    expect(dry.schemaVersionAfter).toBe(5);
    expect(dry.appliedVersions).toEqual([5]);

    const applied = runPhase6ReportingMigration(fileDbPath, 'apply');
    expect(applied.schemaVersionAfter).toBe(5);
    expect(applied.appliedVersions).toEqual([5]);
    expect(applied.backupSnapshotPath).toBeTruthy();
    expect(fs.existsSync(applied.backupSnapshotPath!)).toBe(true);
    expect(applied.reportRevisionsTablePresent).toBe(true);
    expect(applied.verifiedColumns).toContain('department_code');
    expect(applied.verifiedColumns).toContain('canonical_activity_id');
    expect(applied.verifiedColumns).toContain('approved_plan_id');
    expect(applied.verifiedColumns).toContain('reporting_tier');
    expect(applied.verifiedColumns).toContain('evidence_completeness_json');
    expect(applied.revisionsBackfilled).toBeGreaterThanOrEqual(repCountBefore);

    const verified = runPhase6ReportingMigration(fileDbPath, 'verify');
    expect(verified.schemaVersionAfter).toBe(5);

    const rolled = runPhase6ReportingMigration(fileDbPath, 'rollback');
    expect(rolled.schemaVersionAfter).toBe(4);
    expect(rolled.rolledBackVersions).toEqual([5]);
    expect(rolled.reportRevisionsTablePresent).toBe(false);

    const checkDb = new DatabaseSync(fileDbPath);
    const repCountAfterRollback = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM reports').get() as { cnt: number }).cnt;
    expect(repCountAfterRollback).toBe(repCountBefore);
    rollbackMigrationsToVersion(checkDb, 4);
    checkDb.close();

    const reapplied = runPhase6ReportingMigration(fileDbPath, 'apply');
    expect(reapplied.schemaVersionAfter).toBe(5);
    expect(reapplied.reportRevisionsTablePresent).toBe(true);
  });

  it('10. Renders StandardizedReportingWorkspace, ReportingManagementWorkspace, and DashboardView cleanly in SSR', () => {
    const seed = createInitialSeedState();
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const noop = () => {};

    const stdHtml = renderToStaticMarkup(
      React.createElement(StandardizedReportingWorkspace, {
        state: seed,
        currentUser: adminUser,
        initialSubTab: 'departmental',
        onSaveReportingPeriod: noop,
        onSaveReportTemplate: noop,
        onSaveReport: noop,
        onSaveO4Template: noop,
        onSaveO4Report: noop,
        onSaveStandardizedTemplate: noop,
        onSaveStandardizedReport: noop,
      })
    );
    expect(stdHtml).toContain('Departmental &amp; Plan-Linked (18)');
    expect(stdHtml).toContain('Export 294-Col (.xlsx)');

    const rptMgmtHtml = renderToStaticMarkup(
      React.createElement(ReportingManagementWorkspace, {
        state: seed,
        currentUser: adminUser,
        onSaveReportingPeriod: noop,
        onSaveReportTemplate: noop,
        onSaveReport: noop,
        onSaveO4Template: noop,
        onSaveO4Report: noop,
      })
    );
    expect(rptMgmtHtml).toContain('Reporting');

    const dashHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        state: seed,
        currentUser: adminUser,
        onNavigate: noop,
      })
    );
    expect(dashHtml).toContain('Consolidated Reporting Reconciliation &amp; 18-Department Performance');
  });
});
