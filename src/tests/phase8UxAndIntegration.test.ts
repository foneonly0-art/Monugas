import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('leaflet', () => ({ default: {} }));

import { createBackendApp, type BackendAppInstance } from '../../server/app';
import { createInitialSeedState } from '../data/seedData';
import type { ApiResponse, AuthLoginResult, DashboardReportingReconciliation } from '../lib/apiContracts';
import { DESIGN_TOKENS } from '../lib/designTokens';
import {
  PRIMARY_DESTINATIONS,
  SIX_FUNCTIONAL_AREAS,
  UX_PROFILES,
  resolveUxProfile,
} from '../lib/informationArchitecture';
import {
  TOP_BAR_LINKS,
  getPrimaryDestinationNavGroups,
  getRestrictedAdminNavItems,
  resolveActiveFunctionalArea,
} from '../lib/navigation';
import { APPROVED_DEPARTMENTS_18 } from '../data/approvedBaseline/referenceRegisters';
import { APPROVED_CANONICAL_ACTIVITIES } from '../lib/reportingEngine';
import { MODULE_METADATA } from '../lib/validation';
import { I18nProvider, formatInstitutionalTerm, translateKey } from '../i18n';
import { AppShell } from '../components/shell/AppShell';
import { HomeScreen } from '../components/HomeScreen';
import { DashboardView } from '../components/DashboardView';
import { PlanningManagementWorkspace } from '../components/PlanningManagementWorkspace';
import { StandardizedReportingWorkspace } from '../components/StandardizedReportingWorkspace';
import { GovernanceAndCommandCentre } from '../components/GovernanceAndCommandCentre';
import {
  Button,
  DepartmentSelector,
  LiveAnnouncementRegion,
  LoadingState,
  PaginatedDataTable,
} from '../components/ui';
import type { AnnualPlan, DocumentRecord, OperationalRecord, Report, TaskRecord } from '../types/bqqu';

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

describe('BQQU SMART Phase 8 — Role Dashboards, Multilingual, Accessibility, Design System & E2E Journey', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempDir = '';
  let adminToken = '';
  let supervisorToken = '';
  let daToken = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase8-test-'));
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
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminPhase8#2026' }),
    });
    if (!claim.body.ok) {
      throw new Error('Failed to claim admin session for Phase 8 tests.');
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

    supervisorToken = await issueToken('usr-supervisor-01', 'SupPhase8#2026');
    daToken = await issueToken('usr-da-01', 'DaPhase8#2026');
  });

  afterAll(async () => {
    const httpServer = (instance as unknown as { _httpServer?: { close: (cb: () => void) => void } })
      ._httpServer;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    instance.close();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Enforces 4 Role-Oriented UX Profiles (PROFILE_A..D) with strict M15/HR confidentiality isolation', () => {
    const seed = createInitialSeedState();
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const hrMgr = seed.users.find((u) => u.roleCode === 'HR_MANAGER')!;
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;

    expect(UX_PROFILES).toHaveLength(4);
    expect(resolveUxProfile(da.roleCode).id).toBe('PROFILE_A_FIELD_EXPERT');
    expect(resolveUxProfile(supervisor.roleCode).id).toBe('PROFILE_B_TEAM_MANAGER');
    expect(resolveUxProfile(hrMgr.roleCode).id).toBe('PROFILE_C_DEPT_LEADERSHIP');
    expect(resolveUxProfile(admin.roleCode).id).toBe('PROFILE_D_SYSTEM_ADMIN');

    const daHtml = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: seed,
        currentUser: da,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(daHtml).toContain('Field Expert Workspace');
    expect(daHtml).toContain('End-to-End Institutional Flow');
    expect(daHtml).not.toContain('M15 Confidential Safeguards');
    expect(daHtml).not.toContain('HR Directory');

    const supHtml = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: seed,
        currentUser: supervisor,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(supHtml).toContain('Team / Section Manager Workspace');
    expect(supHtml).toContain('Scoped Verification Inbox');
    expect(supHtml).toContain('Review Approvals');
    expect(supHtml).not.toContain('M15 Confidential Safeguards');

    const hrHtml = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: seed,
        currentUser: hrMgr,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(hrHtml).toContain('Department Leadership &amp; Specialist Oversight');
    expect(hrHtml).toContain('Departmental &amp; KPI Performance');
    expect(hrHtml).toContain('HR Staffing Registry Vault');
    expect(hrHtml).not.toContain('M15 Confidential Safeguards');

    const adminHtml = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: seed,
        currentUser: admin,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(adminHtml).toContain('System Administrator Command View');
    expect(adminHtml).toContain('M15 Confidential Safeguards');
    expect(adminHtml).toContain('User &amp; Role Provisioning');
  });

  it('2. Preserves 6 Functional Areas, 5 Primary Destinations, Restricted Admin separation, 15 Modules & 18 Departments', () => {
    expect(SIX_FUNCTIONAL_AREAS).toHaveLength(6);
    expect(PRIMARY_DESTINATIONS).toHaveLength(5);
    expect(TOP_BAR_LINKS).toHaveLength(5);
    expect(Object.keys(MODULE_METADATA)).toHaveLength(15);
    expect(APPROVED_DEPARTMENTS_18).toHaveLength(18);
    expect(APPROVED_CANONICAL_ACTIVITIES.length).toBeGreaterThanOrEqual(20);

    expect(resolveActiveFunctionalArea('home')).toBe('FA-01');
    expect(resolveActiveFunctionalArea('planning')).toBe('FA-02');
    expect(resolveActiveFunctionalArea('tasks')).toBe('FA-03');
    expect(resolveActiveFunctionalArea('reports')).toBe('FA-04');
    expect(resolveActiveFunctionalArea('approvals')).toBe('FA-05');
    expect(resolveActiveFunctionalArea('dashboard')).toBe('FA-06');
    expect(resolveActiveFunctionalArea('users')).toBe('FA-06');

    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    expect(getPrimaryDestinationNavGroups(admin, 2)).toHaveLength(5);
    expect(getRestrictedAdminNavItems(admin).restrictedAdminItems.length).toBe(5);

    const shellHtml = renderToStaticMarkup(
      React.createElement(AppShell, {
        route: 'reports',
        currentUser: admin,
        isOnline: true,
        lastSavedAt: seed.lastSavedAt,
        activeAlertsCount: 1,
        sidebarCollapsed: false,
        onToggleSidebarCollapsed: () => {},
        mobileMenuOpen: false,
        onSetMobileMenuOpen: () => {},
        canGoBack: false,
        onBack: () => {},
        onNavigate: () => {},
        activeDepartmentCode: 'D01',
        activeActivityLabel: 'ACT-01 · Wheat Cluster',
        children: React.createElement('div', null, 'Reporting Body'),
      })
    );

    expect(shellHtml).toContain('href="#bqqu-main-content"');
    expect(shellHtml).toContain('FA-04');
    expect(shellHtml).toContain('D01');
    expect(shellHtml).toContain('ACT-01 · Wheat Cluster');
    expect(shellHtml).toContain('Restricted Administration');
  });

  it('3. Supports Multilingual UI (EN/OM/AM), server localization bundles, and never invents translations for unresolved terminology', async () => {
    const enTitle = translateKey('en', 'home.title');
    const omTitle = translateKey('om', 'home.title');
    const amTitle = translateKey('am', 'home.title');
    expect(enTitle).toBe('Institutional Agricultural Operations Home');
    expect(omTitle).not.toBe(enTitle);
    expect(amTitle).not.toBe(enTitle);

    const unresolvedResult = formatInstitutionalTerm({
      language: 'am',
      oromoLabel: 'Qonnaa Oromiyaa',
      englishLabel: null,
      unresolved: true,
    });
    expect(unresolvedResult.label).toBe('Qonnaa Oromiyaa');
    expect(unresolvedResult.isUnresolvedFallback).toBe(true);

    const seed = createInitialSeedState();
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const amShellHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        {
          language: 'am',
          onChangeLanguage: () => {},
          children: React.createElement(HomeScreen, {
            state: seed,
            currentUser: da,
            onNavigate: () => {},
            onUpdatePeriodFilter: () => {},
          }),
        }
      )
    );
    expect(amShellHtml).toContain(translateKey('am', 'home.title'));

    for (const lang of ['en', 'om', 'am'] as const) {
      const res = await httpJson<{ lang: string; strings: Record<string, string> }>(
        baseUrl,
        `/api/v1/localization/${lang}`
      );
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      if (res.body.ok) {
        expect(res.body.data.lang).toBe(lang);
      }
    }

    // Verify App.tsx mounts I18nProvider over AppShell without language-key remounting (preserves form state)
    const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    expect(appSource).toContain('<I18nProvider language={activeLanguage}');
    expect(appSource).not.toContain('key={activeLanguage}');
  });

  it('4. Delivers accessible reusable design system, semantic paginated tables, >=44px mobile touch targets, and Android WebView hardening', () => {
    expect(DESIGN_TOKENS.layout.minMobileTouchTargetPx).toBe(44);
    expect(DESIGN_TOKENS.typography.displayStack).toContain('--bqqu-font-display');
    expect(DESIGN_TOKENS.typography.monoStack).toContain('--bqqu-font-mono');

    const btnHtml = renderToStaticMarkup(
      React.createElement(Button, { size: 'sm', onClick: () => {} }, 'Save Draft')
    );
    expect(btnHtml).toContain('min-h-[44px]');

    const exportSourceRows = [
      { id: 'r-2', code: 'B-02', val: 20 },
      { id: 'r-1', code: 'A-01', val: 10 },
      { id: 'r-3', code: 'C-03', val: 30 },
    ];
    const tableHtml = renderToStaticMarkup(
      React.createElement(PaginatedDataTable<(typeof exportSourceRows)[number]>, {
        caption: 'Institutional indicator matrix',
        rows: exportSourceRows,
        defaultPageSize: 2,
        getRowKey: (r) => r.id,
        columns: [
          { key: 'code', header: 'Code', sortValue: (r) => r.code, render: (r) => r.code },
          { key: 'val', header: 'Value', align: 'right', render: (r) => r.val },
        ],
      })
    );
    expect(tableHtml).toContain('<caption class="sr-only">Institutional indicator matrix</caption>');
    expect(tableHtml).toContain('scope="col"');
    expect(tableHtml).toContain('aria-sort="none"');
    expect(tableHtml).toContain('B-02');
    expect(tableHtml).not.toContain('C-03'); // Page 1 size 2 pagination slice
    expect(exportSourceRows.map((r) => r.id)).toEqual(['r-2', 'r-1', 'r-3']); // Source unchanged

    const loadingHtml = renderToStaticMarkup(React.createElement(LoadingState, { label: 'Loading data' }));
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('aria-live="polite"');

    const liveHtml = renderToStaticMarkup(
      React.createElement(LiveAnnouncementRegion, { message: 'Saved successfully' })
    );
    expect(liveHtml).toContain('aria-live="polite"');
    expect(liveHtml).toContain('Saved successfully');

    const deptSelectorHtml = renderToStaticMarkup(
      React.createElement(DepartmentSelector, { value: 'ALL', onChange: () => {} })
    );
    expect(deptSelectorHtml).toContain('D01');
    expect(deptSelectorHtml).toContain('D18');

    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const profileHtml = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'profile',
        state: seed,
        currentUser: admin,
        onNavigate: () => {},
        textScale: 'large',
        onChangeTextScale: () => {},
        highContrast: true,
        onChangeHighContrast: () => {},
        onSaveUser: () => {},
        onUpdateConfig: () => {},
        onDismissNotification: () => {},
        onSnoozeNotification: () => {},
        onRestoreState: () => {},
        onResetFactorySeed: () => {},
      })
    );
    expect(profileHtml).toContain('aria-pressed="true"');
    expect(profileHtml).toContain('HC On');

    const cssSource = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
    expect(cssSource).toContain('.bqqu-skip-link');
    expect(cssSource).toContain(':focus-visible');
    expect(cssSource).toContain('.bqqu-a11y-large-text');
    expect(cssSource).toContain('.bqqu-a11y-high-contrast');
    expect(cssSource).toContain('prefers-reduced-motion: reduce');

    const androidAppSource = fs.readFileSync(path.resolve('android-expo/App.tsx'), 'utf8');
    expect(androidAppSource).toContain('textZoom={100}');
    expect(androidAppSource).toContain('scalesPageToFit={false}');
    expect(androidAppSource).toContain('overScrollMode="never"');
  });

  it('5. Renders unified Planning & Reporting DEST-03 Workspace Flow and Period Tiers without removing 18 department configs', () => {
    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const noop = () => {};

    const planningHtml = renderToStaticMarkup(
      React.createElement(PlanningManagementWorkspace, {
        state: seed,
        currentUser: admin,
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
    expect(planningHtml).toContain('Planning');
    expect(planningHtml).toContain('Implementation Updates');
    expect(planningHtml).toContain('Annual');
    expect(planningHtml).toContain('Quarterly');
    expect(planningHtml).toContain('Monthly');
    expect(planningHtml).toContain('Weekly');

    const reportingHtml = renderToStaticMarkup(
      React.createElement(StandardizedReportingWorkspace, {
        state: seed,
        currentUser: admin,
        onNavigate: noop,
        onSaveReportingPeriod: noop,
        onSaveReportTemplate: noop,
        onSaveReport: noop,
        onSaveO4Template: noop,
        onSaveO4Report: noop,
        onSaveStandardizedTemplate: noop,
        onSaveStandardizedReport: noop,
      })
    );
    expect(reportingHtml).toContain('Planning');
    expect(reportingHtml).toContain('Implementation Updates');
    expect(reportingHtml).toContain('Annual');
    expect(reportingHtml).toContain('Weekly');

    const perfHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        state: seed,
        currentUser: admin,
        onNavigate: noop,
      })
    );
    expect(perfHtml).toContain('Institutional Analytics Dashboard');
  });

  it('6. Executes complete E2E workflow: Activity -> Plan -> Task -> Record -> Evidence -> Report -> Approval (SoD) -> Performance Dashboard', async () => {
    const canonicalActivity = APPROVED_CANONICAL_ACTIVITIES[0];
    const now = Date.now();

    // Step 1: Supervisor creates Annual Plan linked to Canonical Activity & Department D01
    const annualPlanPayload: AnnualPlan = {
      id: 'ap-phase8-e2e-01',
      planCode: 'AOP-P8-E2E-01',
      strategicPlanId: 'str-2025-2029',
      strategicObjectiveId: 'so-01',
      department: canonicalActivity.departmentName,
      departmentCode: canonicalActivity.departmentCode,
      canonicalActivityId: canonicalActivity.canonicalActivityId,
      title: `Phase 8 E2E Annual Plan (${canonicalActivity.canonicalActivityId})`,
      fiscalYearLabel: '2026',
      ethiopianFiscalYear: 'EFY 2018/2019',
      module: 'M02',
      annualTargetTotal: 1000,
      targetUnit: canonicalActivity.measurementUnit || 'Hectares',
      totalBudgetEtb: 250000,
      budgetSource: 'Regional Sector Capital',
      summary: 'Phase 8 end-to-end verification annual plan',
      assumptions: 'Verified operational readiness',
      attachmentIds: [],
      status: 'APPROVED',
      versionNumber: 1,
      locationId: 'loc-oromia',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-supervisor-01',
      revisions: [],
      approvals: [],
      createdAt: now,
      updatedAt: now,
    };

    const planRes = await httpJson<AnnualPlan>(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({ tier: 'ANNUAL', plan: annualPlanPayload }),
    });
    expect(planRes.status).toBe(201);
    expect(planRes.body.ok).toBe(true);

    // Step 2: Create linked Task Assignment assigned to Field Officer (usr-da-01)
    const taskPayload: TaskRecord = {
      id: 'tsk-phase8-e2e-01',
      title: `Field Execution: ${canonicalActivity.sourceWording}`,
      description: 'E2E field activity execution linked to Phase 8 plan',
      horizon: 'WEEKLY',
      module: 'M02',
      locationId: 'loc-kb-denkaka',
      assigneeUserId: 'usr-da-01',
      dueDate: '2026-12-30',
      priority: 'HIGH',
      status: 'IN_PROGRESS',
      parentPlanId: annualPlanPayload.id,
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-supervisor-01',
      createdAt: now,
      updatedAt: now,
    };

    const taskRes = await httpJson<TaskRecord>(baseUrl, '/api/v1/assignments', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify(taskPayload),
    });
    expect(taskRes.status).toBe(201);
    expect(taskRes.body.ok).toBe(true);

    // Step 3: Field Officer creates & submits Operational Record in Denkaka (loc-kb-denkaka)
    const recPayload: OperationalRecord = {
      id: 'rec-phase8-e2e-01',
      referenceCode: 'M02-P8-E2E-001',
      module: 'M02',
      title: 'Denkaka Wheat Demonstration Field Report',
      summary: `Dept ${canonicalActivity.departmentCode} · ${canonicalActivity.canonicalActivityId}`,
      locationId: 'loc-kb-denkaka',
      quantity: 250,
      unit: canonicalActivity.measurementUnit || 'ha',
      reportingPeriod: '2026-Q4',
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const recRes = await httpJson<OperationalRecord>(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify(recPayload),
    });
    expect(recRes.status).toBe(201);
    expect(recRes.body.ok).toBe(true);

    // Step 4: Field Officer registers linked Evidence Document
    const docPayload: DocumentRecord = {
      id: 'doc-phase8-e2e-01',
      docCode: 'DOC-P8-E2E-001',
      title: 'Denkaka Field Measurement Evidence Sheet',
      summary: 'Verified field adoption measurement attached to M02 record',
      templateType: 'FIELD_REPORT',
      module: 'M02',
      locationId: 'loc-kb-denkaka',
      reportingPeriod: '2026-Q4',
      linkedRecordId: recPayload.id,
      status: 'SUBMITTED',
      confidentiality: 'PUBLIC_INTERNAL',
      content: 'Verified 250 ha demonstration adoption measurement.',
      currentVersion: 1,
      versions: [
        {
          versionNumber: 1,
          savedAt: now,
          savedByUserId: 'usr-da-01',
          changeNote: 'Initial field evidence submission',
          title: 'Denkaka Field Measurement Evidence Sheet',
          summary: 'Verified field adoption measurement attached to M02 record',
          content: 'Verified 250 ha demonstration adoption measurement.',
        },
      ],
      attachments: [],
      recipients: ['Adaa Woreda Coordinator'],
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const docRes = await httpJson<DocumentRecord>(baseUrl, '/api/v1/documents', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify(docPayload),
    });
    expect(docRes.status).toBe(201);
    expect(docRes.body.ok).toBe(true);

    // Step 5: Field Officer submits Report linked to Annual Plan
    const reportPayload: Report = {
      id: 'rpt-phase8-e2e-01',
      reportCode: 'RPT-P8-E2E-001',
      templateId: 'rtpl-a-exec',
      templateCode: 'TPL-A-EXEC',
      templateVersion: 1,
      category: 'A_INSTITUTIONAL',
      moduleScope: 'ALL',
      title: `Phase 8 E2E Report (${canonicalActivity.canonicalActivityId})`,
      reportingPeriodId: 'rp-2026-q4',
      reportingPeriodLabel: '2026-Q4',
      locationId: 'loc-kb-denkaka',
      department: canonicalActivity.departmentName,
      departmentCode: canonicalActivity.departmentCode,
      approvedPlanId: annualPlanPayload.id,
      canonicalActivityId: canonicalActivity.canonicalActivityId,
      confidentiality: 'PUBLIC_INTERNAL',
      isIncompleteSubmission: false,
      executiveSummary: 'Phase 8 E2E verified field report linked to canonical activity and plan.',
      keyFindings: '250 ha adoption recorded with attached evidence.',
      challengesAndBottlenecks: 'None',
      recommendations: 'Continue seasonal monitoring.',
      sectionResponses: {},
      dataSummarySnapshot: {
        recordsCount: 1,
        verifiedRecordsCount: 0,
        indicatorsCount: 0,
        linkedPlanIds: [annualPlanPayload.id],
        linkedCorrectiveActionIds: [],
        totalBudgetEtb: 250000,
        totalActualEtb: 0,
        missingDataWarnings: [],
      },
      submissions: [],
      reviews: [],
      approvals: [],
      attachments: [],
      auditEvents: [],
      organizationUnitId: 'org-oromia-bqqu',
      status: 'SUBMITTED',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const rptRes = await httpJson<Report>(baseUrl, '/api/v1/reports', {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ kind: 'INSTITUTIONAL', report: reportPayload }),
    });
    expect(rptRes.status).toBe(201);
    expect(rptRes.body.ok).toBe(true);

    // Step 6: Enforce Segregation of Duties (DA cannot self-approve) & Supervisor approves
    const selfApproveRec = await httpJson(baseUrl, `/api/v1/records/${recPayload.id}/transition`, {
      method: 'POST',
      token: daToken,
      body: JSON.stringify({ nextStatus: 'APPROVED', reason: 'Attempt self-approval' }),
    });
    expect(selfApproveRec.status).toBe(403);

    const supApproveRec = await httpJson<OperationalRecord>(
      baseUrl,
      `/api/v1/records/${recPayload.id}/transition`,
      {
        method: 'POST',
        token: supervisorToken,
        body: JSON.stringify({ nextStatus: 'APPROVED', reason: 'Verified Koka Ejersa evidence sheet' }),
      }
    );
    expect(supApproveRec.status).toBe(200);
    expect(supApproveRec.body.ok).toBe(true);
    if (supApproveRec.body.ok) {
      expect(supApproveRec.body.data.status).toBe('APPROVED');
    }

    const supVerifyRpt = await httpJson<Report>(
      baseUrl,
      `/api/v1/reports/${reportPayload.id}/transition`,
      {
        method: 'POST',
        token: supervisorToken,
        body: JSON.stringify({ nextStatus: 'VERIFIED', comment: 'Validated field metrics' }),
      }
    );
    expect(supVerifyRpt.status).toBe(200);
    expect(supVerifyRpt.body.ok).toBe(true);

    const supApproveRpt = await httpJson<Report>(
      baseUrl,
      `/api/v1/reports/${reportPayload.id}/transition`,
      {
        method: 'POST',
        token: supervisorToken,
        body: JSON.stringify({ nextStatus: 'APPROVED', comment: 'Final department sign-off' }),
      }
    );
    expect(supApproveRpt.status).toBe(200);
    expect(supApproveRpt.body.ok).toBe(true);

    // Step 7: Performance Dashboard & Reconciliation reflects updated single source of truth
    const dashRes = await httpJson<DashboardReportingReconciliation>(
      baseUrl,
      '/api/v1/dashboards/reconciliation',
      { token: adminToken }
    );
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.ok).toBe(true);
    if (dashRes.body.ok) {
      expect(dashRes.body.data.validatedReportsCount).toBeGreaterThanOrEqual(1);
      expect(dashRes.body.data.totalReportsCount).toBeGreaterThanOrEqual(1);
    }
  });
});
