import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('leaflet', () => ({ default: {} }));

import { createInitialSeedState } from '../data/seedData';
import {
  getSeededBudgetRows,
  getSeededChuRows,
  getSeededUnkaaRows,
} from '../data/standardizedWorkbookSeed';
import { evaluateReportIntegrity } from '../lib/standardizedCalculations';
import { DESIGN_TOKENS, STATUS_TONE_CLASSES, resolveStatusVisual } from '../lib/designTokens';
import {
  MODULE_ROUTE_TO_CODE,
  TOP_BAR_LINKS,
  getContextualDestinationTabs,
  getPrimaryDestinationNavGroups,
  getRestrictedAdminNavItems,
  getVisibleNavigationGroups,
  resolveBreadcrumbs,
} from '../lib/navigation';
import {
  MODULE_TO_AREA_REGISTER,
  PRIMARY_DESTINATIONS,
  SIX_FUNCTIONAL_AREAS,
  UX_PROFILES,
  resolveUxProfile,
} from '../lib/informationArchitecture';
import { AppShell } from '../components/shell/AppShell';
import { HomeScreen } from '../components/HomeScreen';
import { DashboardView } from '../components/DashboardView';
import { ApprovalsWorkspace } from '../components/ApprovalsWorkspace';
import { ReportingManagementWorkspace } from '../components/ReportingManagementWorkspace';
import { ReportingVisualizationModule } from '../components/ReportingVisualizationModule';
import { StatusBadge } from '../components/ui';
import App from '../App';

// Minimal localStorage shim for Node Vitest environment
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

describe('BQQU Smart v23 — Navigation, RBAC Visibility & Breadcrumbs', () => {
  it('organizes navigation into Groups A–E and enforces strict M15 exclusion for non-privileged roles', () => {
    const seed = createInitialSeedState();
    const nonPrivilegedRoles = [
      'EXTENSION_OFFICER',
      'SUPERVISOR',
      'STOREKEEPER',
      'ENGINEER',
      'HR_MANAGER',
    ] as const;

    for (const roleCode of nonPrivilegedRoles) {
      const user = seed.users.find((u) => u.roleCode === roleCode);
      expect(user).toBeDefined();
      const groups = getVisibleNavigationGroups(user!, 3);
      expect(groups.some((g) => g.id === 'A')).toBe(true);
      expect(groups.some((g) => g.id === 'B')).toBe(true);
      expect(groups.some((g) => g.id === 'D')).toBe(true);

      const moduleItems = groups.find((g) => g.id === 'B')?.moduleSubItems || [];
      expect(moduleItems.some((item) => item.moduleCode === 'M15' || item.route === 'm15')).toBe(false);
    }

    const caseOfficer = seed.users.find((u) => u.roleCode === 'CASE_OFFICER')!;
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;

    for (const privileged of [caseOfficer, admin]) {
      const groups = getVisibleNavigationGroups(privileged, 2);
      const moduleItems = groups.find((g) => g.id === 'B')?.moduleSubItems || [];
      expect(moduleItems.some((item) => item.moduleCode === 'M15' && item.route === 'm15')).toBe(true);
    }

    expect(TOP_BAR_LINKS.length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(MODULE_ROUTE_TO_CODE)).toHaveLength(15);
  });

  it('resolves contextual breadcrumbs across Home, Modules, Reports, and GIS sub-tabs', () => {
    expect(resolveBreadcrumbs('home')).toEqual([
      { label: 'BQQU Smart' },
      { label: 'Home Screen' },
    ]);

    const m01Crumbs = resolveBreadcrumbs('m01');
    expect(m01Crumbs.map((c) => c.label)).toEqual([
      'Home',
      'Agricultural Operations',
      'M01 · Farmer Registry & Cadastre',
    ]);

    const reportSubCrumbs = resolveBreadcrumbs('reports', 'std_ag');
    expect(reportSubCrumbs.map((c) => c.label)).toEqual([
      'Home',
      'Reporting & Documents',
      'Reporting Workspace',
      'Agricultural & Land Report',
    ]);

    const gisSubCrumbs = resolveBreadcrumbs('locations', 'map');
    expect(gisSubCrumbs.map((c) => c.label)).toEqual([
      'Home',
      'Planning & Field Execution',
      'Oromia GIS & Locations',
      'Interactive GIS Map',
    ]);
  });
});

describe('BQQU Smart v23 — Design Tokens & Semantic Status Badges', () => {
  it('enforces Concept 4 institutional palette tokens and deterministic status tone resolution', () => {
    expect(DESIGN_TOKENS.colors.navy).toBe('#0F2942');
    expect(DESIGN_TOKENS.colors.forest).toBe('#15803D');
    expect(DESIGN_TOKENS.colors.surface).toBe('#FFFFFF');
    expect(DESIGN_TOKENS.colors.canvas).toBe('#F8FAFC');

    expect(resolveStatusVisual('APPROVED')).toMatchObject({ label: 'Approved', tone: 'success' });
    expect(resolveStatusVisual('VERIFIED')).toMatchObject({ label: 'Verified', tone: 'success' });
    expect(resolveStatusVisual('SUBMITTED')).toMatchObject({ label: 'Submitted', tone: 'info' });
    expect(resolveStatusVisual('UNDER_REVIEW')).toMatchObject({ label: 'Under Review', tone: 'warning' });
    expect(resolveStatusVisual('RETURNED_FOR_CORRECTION')).toMatchObject({
      label: 'Returned for Correction',
      tone: 'danger',
    });
    expect(resolveStatusVisual('CONFIDENTIAL_M15')).toMatchObject({
      label: 'Confidential M15',
      tone: 'confidential',
    });
    expect(resolveStatusVisual('ONLINE')).toMatchObject({ label: 'Online', tone: 'success' });
    expect(resolveStatusVisual('OFFLINE')).toMatchObject({ label: 'Offline Ready', tone: 'warning' });
    expect(resolveStatusVisual('PENDING_WRITE')).toMatchObject({ label: 'Syncing Local', tone: 'warning' });

    for (const tone of Object.keys(STATUS_TONE_CLASSES) as Array<keyof typeof STATUS_TONE_CLASSES>) {
      expect(STATUS_TONE_CLASSES[tone].length).toBeGreaterThan(10);
    }

    const badgeHtml = renderToStaticMarkup(React.createElement(StatusBadge, { status: 'COMPLIANT' }));
    expect(badgeHtml).toContain('Compliant');
  });
});

describe('BQQU Smart v23 — SSR Render Smoke Tests & Role Isolation', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders App, AppShell, HomeScreen, and DashboardView without errors and hides M15 for Extension Officer', () => {
    const seed = createInitialSeedState();
    const daUser = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;

    const homeHtmlDa = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: seed,
        currentUser: daUser,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(homeHtmlDa).toContain('Institutional Agricultural Operations Home');
    expect(homeHtmlDa).not.toContain('M15 Confidential Safeguards');

    const homeHtmlAdmin = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: seed,
        currentUser: adminUser,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(homeHtmlAdmin).toContain('M15 Confidential Safeguards');

    const shellHtml = renderToStaticMarkup(
      React.createElement(AppShell, {
        route: 'home',
        currentUser: daUser,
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
        children: React.createElement('div', null, 'Workspace Body'),
      })
    );
    expect(shellHtml).toContain('Workspace Body');
    expect(shellHtml).toContain('Home Screen');
    expect(shellHtml).not.toContain('Confidential Grievance');

    const dashboardHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        state: seed,
        currentUser: adminUser,
        onNavigate: () => {},
      })
    );
    expect(dashboardHtml).toContain('Institutional Analytics Dashboard');

    const appHtml = renderToStaticMarkup(React.createElement(App));
    expect(appHtml).toContain('First-Run Institutional Security Setup');
    expect(appHtml).not.toContain('Institutional Agricultural Operations Home');
  });

  it('renders ReportingManagementWorkspace and ReportingVisualizationModule cleanly in SSR', () => {
    const seed = createInitialSeedState();
    const adminUser = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const agReport = seed.standardizedReports.find((r) => r.category === 'A_AG_LAND');
    const chuReport = seed.standardizedReports.find((r) => r.category === 'B_CHU_EMPLOYMENT');
    const budgetReport = seed.standardizedReports.find((r) => r.category === 'C_BUDGET_EXPENDITURE');
    const agRows = getSeededUnkaaRows();
    const chuRows = getSeededChuRows();
    const budgetRows = getSeededBudgetRows();
    const audit = agReport
      ? evaluateReportIntegrity(agReport, seed, seed.standardizedTemplates)
      : undefined;

    const rptMgmtHtml = renderToStaticMarkup(
      React.createElement(ReportingManagementWorkspace, {
        state: seed,
        currentUser: adminUser,
        onSaveReportingPeriod: () => {},
        onSaveReportTemplate: () => {},
        onSaveReport: () => {},
        onSaveO4Template: () => {},
        onSaveO4Report: () => {},
      })
    );
    expect(rptMgmtHtml).toContain('Institutional Reporting Management &amp; O4 Framework');

    const vizHtml = renderToStaticMarkup(
      React.createElement(ReportingVisualizationModule, {
        state: seed,
        activeAgReport: agReport,
        activeChuReport: chuReport,
        activeBudgetReport: budgetReport,
        agLandRows: agRows,
        chuRows,
        budgetRows,
        activeAudit: audit,
        onNotify: () => {},
        onJumpToTab: () => {},
      })
    );
    expect(vizHtml).toContain('BQQU Smart Interactive Visual Analytics Module');
    expect(vizHtml).toContain('01. Monthly Progress &amp; Period Achievement Trajectory');
    expect(vizHtml).toContain('02. Budget Expenditure Distribution');
    expect(vizHtml).toContain('03. Rural Employment (CHU) Disaggregated Data');
  });
});

describe('BQQU Smart Phase 1 — Unified Information Architecture, 5 Destinations & Approvals', () => {
  it('defines Six Functional Areas, Five Primary Destinations, Four UX Profiles, and all 15 modules incl. M07 resolution', () => {
    expect(SIX_FUNCTIONAL_AREAS).toHaveLength(6);
    expect(PRIMARY_DESTINATIONS.map((d) => d.label)).toEqual([
      'Home',
      'My Activities',
      'Planning & Reports',
      'Approvals',
      'Performance',
    ]);
    expect(TOP_BAR_LINKS.map((l) => l.label)).toEqual([
      'Home',
      'My Activities',
      'Planning & Reports',
      'Approvals',
      'Performance',
    ]);
    expect(UX_PROFILES).toHaveLength(4);
    expect(MODULE_TO_AREA_REGISTER).toHaveLength(15);

    const m07 = MODULE_TO_AREA_REGISTER.find((m) => m.moduleCode === 'M07');
    expect(m07).toBeDefined();
    expect(m07?.implementationStatus).toBe('ACTIVE_OPERATIONAL');
    expect(m07?.statusDiscrepancyResolution).toContain('ag-1408');

    const seed = createInitialSeedState();
    for (const user of seed.users) {
      const profile = resolveUxProfile(user.roleCode);
      expect(profile.mappedInstitutionalRoles).toContain(user.roleCode);
    }

    expect(resolveBreadcrumbs('approvals').map((c) => c.label)).toEqual([
      'Home',
      'Approval & Governance',
      'Approvals Queue',
    ]);
  });

  it('separates Restricted Administration from operational navigation and maintains <=2-level contextual tabs', () => {
    const seed = createInitialSeedState();
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const storekeeper = seed.users.find((u) => u.roleCode === 'STOREKEEPER')!;
    const engineer = seed.users.find((u) => u.roleCode === 'ENGINEER')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const hrManager = seed.users.find((u) => u.roleCode === 'HR_MANAGER')!;
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;

    for (const fieldRole of [da, storekeeper, engineer]) {
      const { restrictedAdminItems } = getRestrictedAdminNavItems(fieldRole);
      expect(restrictedAdminItems).toHaveLength(0);
    }

    expect(getRestrictedAdminNavItems(supervisor).restrictedAdminItems.map((i) => i.route)).toEqual([
      'locations',
      'audit',
    ]);
    expect(getRestrictedAdminNavItems(hrManager).restrictedAdminItems.map((i) => i.route)).toEqual([
      'hr',
      'audit',
    ]);
    expect(getRestrictedAdminNavItems(admin).restrictedAdminItems.map((i) => i.route)).toEqual([
      'hr',
      'locations',
      'users',
      'configuration',
      'audit',
    ]);

    expect(getPrimaryDestinationNavGroups(admin, 2)).toHaveLength(5);
    expect(getContextualDestinationTabs('reports', da).map((t) => t.route)).toEqual([
      'reports',
      'planning',
      'documents',
    ]);
  });

  it('renders dedicated ApprovalsWorkspace with RBAC read-only guard for non-approvers, M15 isolation, and SoD notice', () => {
    const seed = createInitialSeedState();
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;

    const noop = () => {};
    const daApprovalsHtml = renderToStaticMarkup(
      React.createElement(ApprovalsWorkspace, {
        state: seed,
        currentUser: da,
        onNavigate: noop,
        onTransitionRecord: noop,
        onTransitionIndicator: noop,
        onSaveTask: noop,
        onSaveDocument: noop,
        onSaveStrategicPlan: noop,
        onSaveAnnualPlan: noop,
        onSaveQuarterlyPlan: noop,
        onSaveMonthlyPlan: noop,
        onSaveWeeklyPlan: noop,
        onSaveReport: noop,
        onSaveO4Report: noop,
        onSaveStandardizedReport: noop,
      })
    );
    expect(daApprovalsHtml).toContain('Read-Only Submission Tracker (Permission Enforced)');
    expect(daApprovalsHtml).not.toContain('Confidential Safeguard');

    const supApprovalsHtml = renderToStaticMarkup(
      React.createElement(ApprovalsWorkspace, {
        state: seed,
        currentUser: supervisor,
        onNavigate: noop,
        onTransitionRecord: noop,
        onTransitionIndicator: noop,
        onSaveTask: noop,
        onSaveDocument: noop,
        onSaveStrategicPlan: noop,
        onSaveAnnualPlan: noop,
        onSaveQuarterlyPlan: noop,
        onSaveMonthlyPlan: noop,
        onSaveWeeklyPlan: noop,
        onSaveReport: noop,
        onSaveO4Report: noop,
        onSaveStandardizedReport: noop,
      })
    );
    expect(supApprovalsHtml).toContain('Approver Desk Active');
    expect(supApprovalsHtml).toContain('Pending Approvals &amp; Verifications');
    expect(supApprovalsHtml).not.toContain('Read-Only Submission Tracker');
  });
});

