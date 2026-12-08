import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Bell,
  Calculator,
  CheckSquare,
  ClipboardCheck,
  Database,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  HardDrive,
  Layers,
  MapPin,
  Plus,
  ShieldAlert,
  Sprout,
  Users,
} from 'lucide-react';
import type { CentralAppState, ModuleCode, RouteKey, UserAccount } from '../types/bqqu';
import {
  canAccessModule,
  filterReadableDocuments,
  canReadConfidential,
  filterReadableIndicators,
  filterReadableO4Reports,
  filterReadableRecords,
  filterReadableReports,
  getRoleProfile,
  isWithinUserScope,
} from '../lib/permissions';
import { MODULE_METADATA, computeM04StockBalances } from '../lib/validation';
import { computeMeanDataQualityScore } from '../lib/standardizedCalculations';
import { estimateStorageFootprintBytes } from '../lib/offlineStorage';
import { resolveUxProfile } from '../lib/informationArchitecture';
import { APPROVED_CANONICAL_ACTIVITIES } from '../lib/reportingEngine';
import type { NavigationPrefillContext } from '../lib/navigation';
import { readSyncQueueV2 } from '../lib/syncEngine';
import { useI18n } from '../i18n';
import { OromiaMapView } from './OromiaMapView';
import {
  Button,
  Card,
  DepartmentSelector,
  EmptyState,
  EndToEndJourneyBar,
  MetricCard,
  ModuleCard,
  PaginatedDataTable,
  SaveStatusIndicator,
  SectionHeader,
  StandardSelect,
  StandardTabs,
  StatusBadge,
} from './ui';

interface HomeScreenProps {
  state: CentralAppState;
  currentUser: UserAccount;
  onNavigate: (route: RouteKey, subTab?: string, context?: NavigationPrefillContext) => void;
  onUpdatePeriodFilter: (period: string) => void;
  activeDepartmentCode?: string;
  onUpdateDepartmentContext?: (departmentCode: string) => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  state,
  currentUser,
  onNavigate,
  onUpdatePeriodFilter,
  activeDepartmentCode = 'ALL',
  onUpdateDepartmentContext,
}) => {
  const { t } = useI18n();
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const uxProfile = resolveUxProfile(currentUser.roleCode);
  const [moduleGroup, setModuleGroup] = useState<
    'ALL' | 'FIELD' | 'INFRA_NRM' | 'VALUE_LIVESTOCK' | 'GOVERNANCE'
  >('ALL');

  const periodFilter = state.preferences.activeReportingPeriodFilter || 'ALL';
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const userLocation = locMap.get(currentUser.assignedLocationId) || locMap.get('loc-oromia');

  const readableRecords = useMemo(() => {
    const base = filterReadableRecords(
      currentUser,
      state.records,
      state.locations,
      state.config.enforceStrictLocationScope
    );
    return periodFilter === 'ALL' ? base : base.filter((r) => r.reportingPeriod === periodFilter);
  }, [currentUser, state.records, state.locations, state.config.enforceStrictLocationScope, periodFilter]);

  const readableDocs = useMemo(
    () =>
      filterReadableDocuments(
        currentUser,
        state.documents,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.documents, state.locations, state.config.enforceStrictLocationScope]
  );

  const readableIndicators = useMemo(
    () =>
      filterReadableIndicators(
        currentUser,
        state.indicators,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.indicators, state.locations, state.config.enforceStrictLocationScope]
  );

  const readableReports = useMemo(
    () =>
      filterReadableReports(
        currentUser,
        state.reports,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.reports, state.locations, state.config.enforceStrictLocationScope]
  );

  const readableO4Reports = useMemo(
    () =>
      filterReadableO4Reports(
        currentUser,
        state.o4Reports,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.o4Reports, state.locations, state.config.enforceStrictLocationScope]
  );

  const strictScope = state.config.enforceStrictLocationScope;

  const scopedTasks = useMemo(
    () =>
      state.tasks.filter((t) =>
        isWithinUserScope(currentUser, t.locationId, state.locations, strictScope)
      ),
    [state.tasks, currentUser, state.locations, strictScope]
  );

  const scopedAnnualPlans = useMemo(
    () =>
      state.annualPlans.filter((p) =>
        isWithinUserScope(currentUser, p.locationId, state.locations, strictScope)
      ),
    [state.annualPlans, currentUser, state.locations, strictScope]
  );

  const scopedQuarterlyPlans = useMemo(
    () =>
      state.quarterlyPlans.filter((p) =>
        isWithinUserScope(currentUser, p.locationId, state.locations, strictScope)
      ),
    [state.quarterlyPlans, currentUser, state.locations, strictScope]
  );

  const scopedStandardizedReports = useMemo(
    () =>
      (state.standardizedReports || []).filter((r) =>
        isWithinUserScope(currentUser, r.locationId, state.locations, strictScope)
      ),
    [state.standardizedReports, currentUser, state.locations, strictScope]
  );

  const scopedCorrectiveActions = useMemo(
    () =>
      state.correctiveActions.filter((c) =>
        isWithinUserScope(currentUser, c.locationId, state.locations, strictScope)
      ),
    [state.correctiveActions, currentUser, state.locations, strictScope]
  );

  const periods = useMemo(
    () =>
      Array.from(
        new Set(
          filterReadableRecords(currentUser, state.records, state.locations, strictScope).map(
            (r) => r.reportingPeriod
          )
        )
      ).sort(),
    [currentUser, state.records, state.locations, strictScope]
  );

  const kpis = useMemo(() => {
    const verifiedOrApproved = readableRecords.filter(
      (r) => r.status === 'VERIFIED' || r.status === 'APPROVED'
    ).length;
    const pendingApprovalRecords = readableRecords.filter(
      (r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW'
    ).length;
    const pendingTasks = scopedTasks.filter(
      (t) => t.status === 'SUBMITTED' || t.status === 'OPEN' || t.status === 'IN_PROGRESS'
    ).length;
    const pendingDocs = readableDocs.filter(
      (d) => d.status === 'SUBMITTED' || d.status === 'UNDER_REVIEW'
    ).length;
    const pendingPlans =
      scopedAnnualPlans.filter((p) =>
        ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(p.status)
      ).length +
      scopedQuarterlyPlans.filter((p) =>
        ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(p.status)
      ).length;
    const pendingReportsCount =
      readableReports.filter((r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW').length +
      readableO4Reports.filter((r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW').length;
    const activeZonesCovered = new Set(
      readableRecords.map((r) => r.zoneId || locMap.get(r.locationId)?.zoneId).filter(Boolean)
    ).size;
    const stockBalances = computeM04StockBalances(readableRecords, state.config.minimumStockThreshold);
    const lowStockCount = stockBalances.filter((b) => b.lowStock).length;

    return {
      totalRecords: readableRecords.length,
      verifiedOrApproved,
      pendingApprovalsTotal: pendingApprovalRecords + pendingDocs + pendingPlans + pendingReportsCount,
      pendingTasks,
      activeZonesCovered,
      lowStockCount,
      approvedIndicators: readableIndicators.filter(
        (i) => i.status === 'APPROVED' || i.status === 'VERIFIED'
      ).length,
      totalIndicators: readableIndicators.length,
    };
  }, [
    readableRecords,
    readableDocs,
    readableReports,
    readableO4Reports,
    readableIndicators,
    scopedTasks,
    scopedAnnualPlans,
    scopedQuarterlyPlans,
    state.config.minimumStockThreshold,
    locMap,
  ]);

  const planningAndReportingHealth = useMemo(() => {
    const approvedPlans =
      scopedAnnualPlans.filter((p) => p.status === 'APPROVED' || p.status === 'ACTIVE').length +
      scopedQuarterlyPlans.filter((p) => p.status === 'APPROVED' || p.status === 'ACTIVE').length;
    const totalPlans = scopedAnnualPlans.length + scopedQuarterlyPlans.length;
    const avgQuality = computeMeanDataQualityScore(scopedStandardizedReports);
    const approvedStd = scopedStandardizedReports.filter(
      (r) => r.status === 'APPROVED' || r.status === 'VERIFIED'
    ).length;

    return {
      approvedPlans,
      totalPlans,
      stdTotal: scopedStandardizedReports.length,
      approvedStd,
      avgQuality,
      openCorrectiveActions: scopedCorrectiveActions.filter((c) => c.status !== 'CLOSED').length,
    };
  }, [scopedAnnualPlans, scopedQuarterlyPlans, scopedStandardizedReports, scopedCorrectiveActions]);

  const myWorkQueue = useMemo(
    () =>
      scopedTasks
        .filter((t) => t.status !== 'COMPLETED')
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .slice(0, 5),
    [scopedTasks]
  );

  const pendingApprovals = useMemo(() => {
    const items: Array<{
      id: string;
      kind: string;
      title: string;
      status: string;
      route: RouteKey;
      sub?: string;
      date: number;
    }> = [];
    for (const p of scopedAnnualPlans) {
      if (['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(p.status)) {
        items.push({
          id: p.id,
          kind: 'Annual Plan',
          status: p.status,
          title: `${p.planCode} — ${p.title}`,
          route: 'planning',
          sub: 'approvals',
          date: p.updatedAt,
        });
      }
    }
    for (const q of scopedQuarterlyPlans) {
      if (['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(q.status)) {
        items.push({
          id: q.id,
          kind: `Quarterly Plan (${q.quarter})`,
          status: q.status,
          title: `${q.planCode} — ${q.title}`,
          route: 'planning',
          sub: 'approvals',
          date: q.updatedAt,
        });
      }
    }
    for (const rep of readableReports) {
      if (rep.status === 'SUBMITTED' || rep.status === 'UNDER_REVIEW') {
        items.push({
          id: rep.id,
          kind: 'Institutional Report',
          status: rep.status,
          title: `${rep.reportCode} — ${rep.title}`,
          route: 'reports',
          date: rep.updatedAt,
        });
      }
    }
    for (const o4 of readableO4Reports) {
      if (o4.status === 'SUBMITTED' || o4.status === 'UNDER_REVIEW') {
        items.push({
          id: o4.id,
          kind: 'O4 Report',
          status: o4.status,
          title: `${o4.o4ReportCode} — ${o4.title}`,
          route: 'reports',
          sub: 'o4',
          date: o4.updatedAt,
        });
      }
    }
    for (const r of readableRecords) {
      if (r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW') {
        items.push({
          id: r.id,
          kind: `${r.module} Record`,
          status: r.status,
          title: r.title,
          route: MODULE_METADATA[r.module].route as RouteKey,
          date: r.updatedAt,
        });
      }
    }
    for (const d of readableDocs) {
      if (d.status === 'SUBMITTED' || d.status === 'UNDER_REVIEW') {
        items.push({
          id: d.id,
          kind: 'Document',
          status: d.status,
          title: `${d.docCode} — ${d.title}`,
          route: 'documents',
          date: d.updatedAt,
        });
      }
    }
    for (const i of readableIndicators) {
      if (i.status === 'SUBMITTED' || i.status === 'UNDER_REVIEW') {
        items.push({
          id: i.id,
          kind: 'M&E Indicator',
          status: i.status,
          title: `${i.code} — ${i.name}`,
          route: 'm14',
          date: i.updatedAt,
        });
      }
    }
    return items.sort((a, b) => b.date - a.date).slice(0, 6);
  }, [
    readableRecords,
    readableDocs,
    readableReports,
    readableO4Reports,
    readableIndicators,
    scopedAnnualPlans,
    scopedQuarterlyPlans,
  ]);

  const activeAlerts = useMemo(
    () =>
      state.notifications.filter(
        (n) =>
          !n.dismissed &&
          (!n.snoozedUntil || n.snoozedUntil < Date.now()) &&
          (!n.requiredRoles || n.requiredRoles.includes(currentUser.roleCode)) &&
          (!n.confidentiality || canReadConfidential(currentUser, n.confidentiality))
      ),
    [state.notifications, currentUser]
  );

  const recentRecords = useMemo(
    () => [...readableRecords].sort((a, b) => b.updatedAt - a.updatedAt),
    [readableRecords]
  );

  const storageStats = useMemo(() => estimateStorageFootprintBytes(state), [state]);
  const syncPendingCount = useMemo(() => {
    try {
      return readSyncQueueV2().filter((e) => e.status !== 'ACCEPTED').length;
    } catch {
      return 0;
    }
  }, []);

  const authorizedModules = useMemo(
    () =>
      (Object.keys(MODULE_METADATA) as ModuleCode[]).filter((code) =>
        canAccessModule(currentUser, code)
      ),
    [currentUser]
  );

  const visibleModules = useMemo(() => {
    if (moduleGroup === 'ALL') return authorizedModules;
    return authorizedModules.filter((code) => {
      const cat = MODULE_METADATA[code].category;
      if (moduleGroup === 'FIELD') return cat === 'Field & Cadastre' || cat === 'Capacity & Inputs';
      if (moduleGroup === 'INFRA_NRM') return cat === 'Irrigation & Infra' || cat === 'Natural Resources';
      if (moduleGroup === 'VALUE_LIVESTOCK') return cat === 'Value Chain' || cat === 'Livestock & PSNP';
      return cat === 'Governance & M&E' || cat === 'Safeguards';
    });
  }, [authorizedModules, moduleGroup]);

  // Role-oriented dashboard focus cards (4 authoritative UX Profiles)
  const roleDashboardCards = useMemo(() => {
    const draftOrReturnedDocs = readableDocs.filter(
      (d) => d.status === 'DRAFT' || d.status === 'RETURNED'
    );
    const overdueTasks = scopedTasks.filter(
      (tk) => tk.status !== 'COMPLETED' && tk.dueDate < new Date().toISOString().slice(0, 10)
    );
    const m15Count = roleProfile.canAccessM15Confidential
      ? readableRecords.filter((r) => r.module === 'M15').length
      : 0;
    const hrCount = roleProfile.canAccessHrPii ? state.hrStaff.length : 0;

    if (uxProfile.id === 'PROFILE_A_FIELD_EXPERT') {
      return [
        {
          id: 'assigned-work',
          title: 'Assigned Work & Due Dates',
          value: `${kpis.pendingTasks} Active`,
          detail: `${overdueTasks.length} overdue · ${myWorkQueue[0]?.dueDate ? `Next due ${myWorkQueue[0].dueDate}` : 'Queue clear'}`,
          cta: 'Open My Tasks',
          route: 'tasks' as RouteKey,
        },
        {
          id: 'progress-entry',
          title: 'Implementation & Activity Details',
          value: `${kpis.totalRecords} Entries`,
          detail: `${kpis.verifiedOrApproved} verified · Ready for field updates`,
          cta: 'Open Modules (M01–M15)',
          route: 'apps' as RouteKey,
        },
        {
          id: 'evidence-docs',
          title: 'Evidence & Document Drafts',
          value: `${draftOrReturnedDocs.length} Pending`,
          detail: `${readableDocs.length} accessible field dossiers`,
          cta: 'Attach Evidence',
          route: 'documents' as RouteKey,
        },
        {
          id: 'offline-sync',
          title: 'Local SQLite & Vault Storage',
          value: 'Offline-Only Ready',
          detail: `Rev #${state.saveRevision || 0} · AES-GCM Protected`,
          cta: 'Local DB & Backup',
          route: 'storage' as RouteKey,
        },
      ];
    }

    if (uxProfile.id === 'PROFILE_B_TEAM_MANAGER') {
      return [
        {
          id: 'team-workload',
          title: 'Team Workload & Open Queue',
          value: `${kpis.pendingTasks} Tasks`,
          detail: `${overdueTasks.length} past due date across scoped units`,
          cta: 'Manage Assignments',
          route: 'tasks' as RouteKey,
        },
        {
          id: 'missing-submissions',
          title: 'Reporting Period Submissions',
          value: `${planningAndReportingHealth.approvedStd}/${planningAndReportingHealth.stdTotal} Approved`,
          detail: `Active Period: ${state.config.activeReportingPeriod}`,
          cta: 'Inspect Reports',
          route: 'reports' as RouteKey,
        },
        {
          id: 'scoped-reviews',
          title: 'Scoped Verification Inbox',
          value: `${kpis.pendingApprovalsTotal} Queued`,
          detail: 'Records, Plans, Docs & Reports awaiting review (SoD)',
          cta: 'Review Approvals',
          route: 'approvals' as RouteKey,
        },
        {
          id: 'exceptions',
          title: 'Data Quality & SLA Exceptions',
          value: `${planningAndReportingHealth.openCorrectiveActions} Open`,
          detail: `Mean Quality: ${planningAndReportingHealth.avgQuality ?? '—'}/100`,
          cta: 'Corrective Actions',
          route: 'planning' as RouteKey,
          subTab: 'actions',
        },
      ];
    }

    if (uxProfile.id === 'PROFILE_C_DEPT_LEADERSHIP') {
      return [
        {
          id: 'dept-perf',
          title: 'Departmental & KPI Performance',
          value: `${kpis.approvedIndicators}/${kpis.totalIndicators} KPIs`,
          detail: `${kpis.activeZonesCovered} zones · ${planningAndReportingHealth.approvedPlans}/${planningAndReportingHealth.totalPlans} plans active`,
          cta: 'Open Performance',
          route: 'dashboard' as RouteKey,
        },
        {
          id: 'specialist-vault',
          title: roleProfile.canAccessM15Confidential
            ? 'M15 Confidential Casework Vault'
            : 'HR Staffing Registry Vault',
          value: roleProfile.canAccessM15Confidential
            ? `${m15Count} Sealed Cases`
            : `${hrCount} Staff Records`,
          detail: roleProfile.canAccessM15Confidential
            ? 'Isolated AES-GCM safeguard & grievance register'
            : 'Restricted personnel deployment & duty stations',
          cta: roleProfile.canAccessM15Confidential ? 'Open M15 Cases' : 'Open HR Vault',
          route: (roleProfile.canAccessM15Confidential ? 'm15' : 'hr') as RouteKey,
        },
        {
          id: 'consolidated-plans',
          title: 'Consolidated Plans & Reporting',
          value: `${planningAndReportingHealth.approvedStd}/${planningAndReportingHealth.stdTotal} Reports`,
          detail: `Quality Score: ${planningAndReportingHealth.avgQuality ?? '—'}/100`,
          cta: 'Open Planning & Reports',
          route: 'reports' as RouteKey,
        },
        {
          id: 'authorized-decisions',
          title: 'Authorized Governance Decisions',
          value: `${kpis.pendingApprovalsTotal} Pending`,
          detail: `${state.auditLog.length} institutional audit events logged`,
          cta: 'Open Approvals',
          route: 'approvals' as RouteKey,
        },
      ];
    }

    return [
      {
        id: 'admin-users',
        title: 'User & Role Provisioning',
        value: `${state.users.filter((u) => u.active).length}/${state.users.length} Active`,
        detail: '7 authoritative institutional role profiles enforced',
        cta: 'Manage Users',
        route: 'users' as RouteKey,
      },
      {
        id: 'admin-config',
        title: 'Institutional Config & EFY Calendar',
        value: state.config.activeReportingPeriod,
        detail: state.config.enforceStrictLocationScope ? 'Strict location scope ON' : 'Flexible scope',
        cta: 'Open Configuration',
        route: 'configuration' as RouteKey,
      },
      {
        id: 'admin-audit',
        title: 'Institutional Audit Trail',
        value: `${state.auditLog.length} Events`,
        detail: 'Immutable SoD, workflow, config & RBAC denial log',
        cta: 'Inspect Audit Log',
        route: 'audit' as RouteKey,
      },
      {
        id: 'admin-diagnostics',
        title: 'Reference Baseline & Diagnostics',
        value: `${storageStats.locationCount} Geo Units`,
        detail: `Vault Epoch ${state.encryptedVaults?.vaultKeyEpoch || 1} · Local Rev #${state.saveRevision || 0}`,
        cta: 'Storage & Diagnostics',
        route: 'storage' as RouteKey,
      },
    ];
  }, [
    uxProfile.id,
    roleProfile,
    kpis,
    scopedTasks,
    myWorkQueue,
    readableDocs,
    readableRecords,
    state,
    planningAndReportingHealth,
    storageStats.locationCount,
  ]);

  const journeySteps = useMemo(() => {
    const sampleActivity = APPROVED_CANONICAL_ACTIVITIES[0];
    const deptCtx = activeDepartmentCode !== 'ALL' ? activeDepartmentCode : sampleActivity?.departmentCode;
    return [
      {
        id: 'step-1-activity',
        label: 'Approved Activity',
        route: 'planning' as RouteKey,
        subTab: 'annual',
        completed: APPROVED_CANONICAL_ACTIVITIES.length > 0,
        count: APPROVED_CANONICAL_ACTIVITIES.length,
      },
      {
        id: 'step-2-plan',
        label: 'Plan',
        route: 'planning' as RouteKey,
        subTab: 'quarterly_monthly',
        completed: planningAndReportingHealth.approvedPlans > 0,
        count: planningAndReportingHealth.totalPlans,
      },
      {
        id: 'step-3-assignment',
        label: 'Assignment',
        route: 'tasks' as RouteKey,
        subTab: 'my_tasks',
        completed: scopedTasks.length > 0,
        count: scopedTasks.length,
      },
      {
        id: 'step-4-activities',
        label: 'My Activities',
        route: 'apps' as RouteKey,
        completed: authorizedModules.length > 0,
        count: authorizedModules.length,
      },
      {
        id: 'step-5-implementation',
        label: 'Implementation',
        route: 'm01' as RouteKey,
        completed: readableRecords.length > 0,
        count: readableRecords.length,
      },
      {
        id: 'step-6-evidence',
        label: 'Evidence',
        route: 'documents' as RouteKey,
        completed: readableDocs.length > 0,
        count: readableDocs.length,
      },
      {
        id: 'step-7-reporting',
        label: 'Reporting',
        route: 'reports' as RouteKey,
        subTab: 'std_ag',
        completed: scopedStandardizedReports.length > 0,
        count: scopedStandardizedReports.length,
      },
      {
        id: 'step-8-review-perf',
        label: 'Review & Perf.',
        route: 'approvals' as RouteKey,
        completed: kpis.verifiedOrApproved > 0,
        count: kpis.pendingApprovalsTotal,
      },
    ].map((s) => ({
      ...s,
      context: {
        departmentCode: deptCtx,
        canonicalActivityId: sampleActivity?.canonicalActivityId,
        canonicalActivityLabel: sampleActivity?.sourceWording,
        reportingPeriod: periodFilter !== 'ALL' ? periodFilter : state.config.activeReportingPeriod,
      },
    }));
  }, [
    activeDepartmentCode,
    planningAndReportingHealth,
    scopedTasks.length,
    authorizedModules.length,
    readableRecords.length,
    readableDocs.length,
    scopedStandardizedReports.length,
    kpis.verifiedOrApproved,
    kpis.pendingApprovalsTotal,
    periodFilter,
    state.config.activeReportingPeriod,
  ]);

  return (
    <div className="space-y-6">
      {/* 1. Institutional Context Header & Quick Actions Strip */}
      <Card padding="none" className="overflow-hidden">
        <div className="border-b border-slate-200 bg-white px-5 py-4 sm:px-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="font-bold text-[#15803D]">{state.config.organizationName}</span>
                <span>·</span>
                <span>{state.config.regionalHeadquarters}</span>
                <span>·</span>
                <span className="font-mono text-[11px] text-slate-500">
                  {state.config.geoDatasetVersion}
                </span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-[#0F2942] sm:text-2xl">
                {t('home.title')}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                <span>
                  {t('home.operatorLabel')}: <strong className="text-slate-900">{currentUser.name}</strong> ({roleProfile.label})
                </span>
                <span>·</span>
                <span>
                  {t('home.jurisdictionLabel')}:{' '}
                  <strong className="text-slate-900">
                    {userLocation?.name || 'Oromia Regional State'}
                  </strong>
                </span>
                <span>·</span>
                <span className="font-semibold text-[#0F2942]">
                  {t(`profile.${uxProfile.id}` as const)}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {onUpdateDepartmentContext && (
                <div className="flex items-center gap-2">
                  <label htmlFor="home-dept-context" className="text-xs font-semibold text-slate-600 sr-only">
                    {t('home.contextDepartment')}
                  </label>
                  <DepartmentSelector
                    id="home-dept-context"
                    value={activeDepartmentCode}
                    onChange={onUpdateDepartmentContext}
                    className="max-w-[220px]"
                  />
                </div>
              )}
              <div className="flex items-center gap-2">
                <label htmlFor="home-period-filter" className="text-xs font-semibold text-slate-600">
                  {t('home.periodLabel')}
                </label>
                <StandardSelect
                  id="home-period-filter"
                  value={periodFilter}
                  onChange={(e) => onUpdatePeriodFilter(e.target.value)}
                  className="w-auto min-w-[130px]"
                >
                  <option value="ALL">{t('home.allPeriods')}</option>
                  {periods.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </StandardSelect>
              </div>
              <Button
                variant="secondary"
                size="md"
                icon={<BarChart3 className="h-4 w-4" />}
                onClick={() => onNavigate('dashboard')}
              >
                {t('home.analyticsBtn')}
              </Button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 px-5 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mr-1">
              {t('home.quickActions')}
            </span>
            {canAccessModule(currentUser, 'M01') && (
              <Button
                variant="outline"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5 text-[#15803D]" />}
                onClick={() => onNavigate('m01', 'create')}
              >
                Register Farmer
              </Button>
            )}
            {canAccessModule(currentUser, 'M02') && (
              <Button
                variant="outline"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5 text-[#15803D]" />}
                onClick={() => onNavigate('m02', 'create')}
              >
                Log Field Visit
              </Button>
            )}
            {canAccessModule(currentUser, 'M04') && (
              <Button
                variant="outline"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5 text-[#15803D]" />}
                onClick={() => onNavigate('m04', 'create')}
              >
                Stock Movement
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#0F2942]" />}
              onClick={() => onNavigate('reports', 'std_ag')}
            >
              Ag &amp; Land Report
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<CheckSquare className="h-3.5 w-3.5 text-[#0F2942]" />}
              onClick={() => onNavigate('planning')}
            >
              Planning
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<FileText className="h-3.5 w-3.5 text-[#0F2942]" />}
              onClick={() => onNavigate('documents', 'create')}
            >
              New Document
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<MapPin className="h-3.5 w-3.5 text-[#0F2942]" />}
              onClick={() => onNavigate('locations', 'map')}
            >
              Oromia GIS Map
            </Button>
          </div>
        </div>
      </Card>

      {/* 2. Offline & Native Local SQLite Persistence Status Strip */}
      <SaveStatusIndicator
        lastSavedAt={state.lastSavedAt}
        saveRevision={state.saveRevision}
        isOnline={false}
        onOpenStorage={() => onNavigate('storage')}
      />

      {/* 3. Role-Oriented UX Profile Dashboard Focus */}
      <section aria-label={uxProfile.profileTitle}>
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-[#0F2942]">
              {uxProfile.profileTitle}
            </h2>
            <p className="text-xs text-slate-600">{uxProfile.summaryFocus}</p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {roleDashboardCards.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => onNavigate(card.route, card.subTab)}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-[var(--bqqu-shadow-card)] hover:border-[#0F2942] cursor-pointer transition-colors"
            >
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {card.title}
                </div>
                <div className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#0F2942]">
                  {card.value}
                </div>
                <p className="mt-1 text-xs text-slate-600">{card.detail}</p>
              </div>
              <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-[#15803D]">
                <span>{card.cta}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* 4. End-to-End Institutional Flow */}
      <EndToEndJourneyBar
        title={t('home.journeyTitle')}
        subtitle={t('home.journeySubtitle')}
        steps={journeySteps}
        onStepClick={(step) =>
          onNavigate(
            step.route,
            step.subTab,
            (step as { context?: NavigationPrefillContext }).context
          )
        }
      />

      {/* 5. Live Operational KPI Strip */}
      <section aria-label="Operational key metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="Authorized Operational Records"
          value={kpis.totalRecords}
          detail={`${kpis.verifiedOrApproved} Verified / Official`}
          icon={<Layers className="h-4 w-4" />}
          tone="navy"
          onClick={() => onNavigate('apps')}
        />
        <MetricCard
          label="Pending Approvals & Reviews"
          value={kpis.pendingApprovalsTotal}
          detail="Tap to open verification inbox"
          icon={<ClipboardCheck className="h-4 w-4" />}
          tone={kpis.pendingApprovalsTotal > 0 ? 'warning' : 'green'}
          onClick={() => onNavigate('approvals')}
        />
        <MetricCard
          label="Active Work Queue & Alerts"
          value={kpis.pendingTasks}
          detail={`${kpis.lowStockCount} Low Stock · ${activeAlerts.length} Active Alerts`}
          icon={<Bell className="h-4 w-4" />}
          tone={activeAlerts.length > 0 ? 'warning' : 'default'}
          onClick={() => onNavigate('tasks')}
        />
        <MetricCard
          label="Oromia Coverage & M&E KPIs"
          value={`${kpis.activeZonesCovered} Zones`}
          detail={`${kpis.approvedIndicators}/${kpis.totalIndicators} KPIs Verified`}
          icon={<Sprout className="h-4 w-4" />}
          tone="green"
          onClick={() => onNavigate('m14')}
        />
      </section>

      {/* 6. Role-Sensitive Operational Application Modules Directory (M01–M15) */}
      <Card>
        <SectionHeader
          title={`Operational Application Modules (${authorizedModules.length})`}
          subtitle={`Role-scoped access for ${roleProfile.label} · Select a module to inspect records or log new field entries.`}
          actions={
            <Button
              variant="ghost"
              size="sm"
              iconRight={<ArrowRight className="h-3.5 w-3.5" />}
              onClick={() => onNavigate('apps')}
            >
              Modules Directory
            </Button>
          }
        />

        <div className="mt-3 mb-4">
          <StandardTabs
            ariaLabel="Filter modules by operational domain"
            variant="segmented"
            activeTab={moduleGroup}
            onChange={setModuleGroup}
            tabs={[
              { id: 'ALL', label: 'All Modules', count: authorizedModules.length },
              { id: 'FIELD', label: 'Field & Inputs' },
              { id: 'INFRA_NRM', label: 'Irrigation & Watershed' },
              { id: 'VALUE_LIVESTOCK', label: 'Value Chain & PSNP' },
              { id: 'GOVERNANCE', label: 'M&E & Safeguards' },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
          {visibleModules.map((code) => {
            const meta = MODULE_METADATA[code];
            const count =
              code === 'M14'
                ? readableIndicators.length
                : readableRecords.filter((r) => r.module === code).length;
            return (
              <ModuleCard
                key={code}
                code={code}
                name={meta.shortName}
                category={meta.category}
                count={count}
                confidential={code === 'M15'}
                onClick={() => onNavigate(meta.route as RouteKey)}
              />
            );
          })}
        </div>
      </Card>

      {/* 7. Planning & Standardized Reporting Health Summary */}
      <Card>
        <SectionHeader
          title="Planning & Standardized Reporting Health"
          subtitle="Institutional plan approvals, standardized A–E workbook formats, data integrity score, and corrective actions."
          actions={
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => onNavigate('planning')}>
                Open Planning
              </Button>
              <Button variant="primary" size="sm" onClick={() => onNavigate('reports')}>
                Reporting Workspace
              </Button>
            </div>
          }
        />
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Approved / Active Plans
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[#0F2942]">
              {planningAndReportingHealth.approvedPlans}/{planningAndReportingHealth.totalPlans}
            </div>
            <div className="text-[11px] text-slate-600">Annual &amp; Quarterly tiers</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Standardized Reports
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[#0F2942]">
              {planningAndReportingHealth.stdTotal}
            </div>
            <div className="text-[11px] text-[#15803D]">
              {planningAndReportingHealth.approvedStd} Verified / Approved
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Mean Data Quality Score
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[#15803D]">
              {planningAndReportingHealth.avgQuality !== null
                ? `${planningAndReportingHealth.avgQuality}/100`
                : '—'}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports', 'quality')}
              className="text-[11px] font-semibold text-[#0F2942] hover:underline cursor-pointer"
            >
              Inspect Integrity Engine →
            </button>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Corrective Actions
            </div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[#0F2942]">
              {planningAndReportingHealth.openCorrectiveActions}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('planning', 'actions')}
              className="text-[11px] font-semibold text-[#0F2942] hover:underline cursor-pointer"
            >
              Manage Actions →
            </button>
          </div>
        </div>
      </Card>

      {/* 8. Geographic Coverage Snapshot (Offline Interactive GIS) */}
      <section className="space-y-2.5">
        <SectionHeader
          title="Geographic Operations Coverage — Oromia"
          subtitle="Offline administrative boundaries and operational record density."
          actions={
            <Button
              variant="outline"
              size="sm"
              icon={<MapPin className="h-3.5 w-3.5" />}
              onClick={() => onNavigate('locations', 'map')}
            >
              Full GIS Explorer &amp; Importer
            </Button>
          }
        />
        <OromiaMapView
          locations={state.locations}
          geoJsonBoundaries={state.geoJsonBoundaries}
          records={state.records}
          currentUser={currentUser}
          heightClass="h-[340px]"
          compact
        />
      </section>

      {/* 9, 10, 11: Work Queue, Pending Approvals & Institutional Notices */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card padding="md">
          <SectionHeader
            title="Work Queue & Deadlines"
            actions={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('tasks')}>
                View All
              </Button>
            }
          />
          <div className="mt-3 divide-y divide-slate-100">
            {myWorkQueue.map((task) => (
              <div key={task.id} className="py-2.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-semibold text-slate-900">{task.title}</span>
                  <span className="font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                    Due {task.dueDate}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>
                    {task.module} · {task.horizon} · {task.priority}
                  </span>
                  <StatusBadge status={task.status} />
                </div>
              </div>
            ))}
            {myWorkQueue.length === 0 && (
              <EmptyState title="No pending tasks" description="All assigned tasks are completed." className="my-2 py-6" />
            )}
          </div>
        </Card>

        <Card padding="md">
          <SectionHeader
            title="Pending Approvals"
            actions={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('approvals')}>
                Review Inbox
              </Button>
            }
          />
          <div className="mt-3 divide-y divide-slate-100">
            {pendingApprovals.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.route, item.sub)}
                className="block w-full rounded-lg px-2 py-2.5 text-left text-xs hover:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-semibold text-slate-900 truncate">{item.title}</span>
                  <StatusBadge status={item.status} />
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {item.kind} · Updated {new Date(item.date).toLocaleDateString()}
                </div>
              </button>
            ))}
            {pendingApprovals.length === 0 && (
              <EmptyState title="Queue Clear" description="All authorized submissions are verified." className="my-2 py-6" />
            )}
          </div>
        </Card>

        <Card padding="md">
          <SectionHeader
            title="Institutional Notices"
            actions={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('notifications')}>
                Triage ({activeAlerts.length})
              </Button>
            }
          />
          <div className="mt-3 divide-y divide-slate-100">
            {activeAlerts.slice(0, 4).map((alert) => (
              <button
                key={alert.id}
                type="button"
                onClick={() => onNavigate(alert.targetRoute || 'notifications')}
                className="block w-full rounded-lg px-2 py-2.5 text-left text-xs hover:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 truncate">{alert.title}</span>
                  <StatusBadge status={alert.severity} />
                </div>
                <div className="mt-1 text-[11px] text-slate-600 line-clamp-2">{alert.message}</div>
              </button>
            ))}
            {activeAlerts.length === 0 && (
              <EmptyState title="No active notices" description="All institutional alerts have been addressed." className="my-2 py-6" />
            )}
          </div>
        </Card>
      </section>

      {/* 12. Recent Operational Records (Accessible Paginated Table) */}
      <PaginatedDataTable
        caption="Recent authorized operational records across M01 to M15"
        title="Recent Authorized Operational Records"
        subtitle="Click or press Enter on any row to open the source module workspace."
        defaultPageSize={10}
        pageSizeOptions={[6, 10, 25, 50]}
        rows={recentRecords}
        getRowKey={(rec) => rec.id}
        onRowClick={(rec) => onNavigate(MODULE_METADATA[rec.module].route as RouteKey)}
        emptyTitle="No operational records in active filter"
        emptyDescription="Adjust the reporting period filter above or create a new record from any module."
        toolbar={
          <Button variant="ghost" size="sm" onClick={() => onNavigate('reports')}>
            Open Reporting Workspace →
          </Button>
        }
        columns={[
          {
            key: 'referenceCode',
            header: 'Reference',
            sortValue: (r) => r.referenceCode,
            cellClassName: 'font-mono text-[11px] text-slate-700 whitespace-nowrap',
            render: (r) => r.referenceCode,
          },
          {
            key: 'module',
            header: 'Module',
            sortValue: (r) => r.module,
            cellClassName: 'font-semibold text-[#0F2942] whitespace-nowrap',
            render: (r) => r.module,
          },
          {
            key: 'title',
            header: 'Title',
            sortValue: (r) => r.title,
            cellClassName: 'font-medium text-slate-900',
            render: (r) => r.title,
          },
          {
            key: 'location',
            header: 'Location',
            sortValue: (r) => locMap.get(r.locationId)?.name || r.locationId,
            cellClassName: 'text-slate-600 whitespace-nowrap',
            render: (r) => locMap.get(r.locationId)?.name || r.locationId,
          },
          {
            key: 'status',
            header: 'Status',
            sortValue: (r) => r.status,
            cellClassName: 'whitespace-nowrap',
            render: (r) => <StatusBadge status={r.status} />,
          },
          {
            key: 'updatedAt',
            header: 'Updated',
            align: 'right',
            sortValue: (r) => r.updatedAt,
            cellClassName: 'font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap',
            render: (r) => new Date(r.updatedAt).toLocaleDateString(),
          },
        ]}
      />

      {/* 13. Institutional Utilities & Governance Directory Footer */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate('reports')}
          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-[#0F2942] cursor-pointer"
        >
          <div>
            <BarChart3 className="h-5 w-5 text-[#0F2942]" aria-hidden="true" />
            <div className="mt-2 text-sm font-bold text-[#0F2942]">Standardized Reporting</div>
            <div className="mt-1 text-xs text-slate-600">
              {state.standardizedReports.length} standardized, {readableReports.length} institutional &amp;{' '}
              {readableO4Reports.length} O4 reports.
            </div>
          </div>
          <div className="mt-3 text-xs font-semibold text-[#15803D]">Open Reporting →</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('documents')}
          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-[#0F2942] cursor-pointer"
        >
          <div>
            <FolderOpen className="h-5 w-5 text-[#0F2942]" aria-hidden="true" />
            <div className="mt-2 text-sm font-bold text-[#0F2942]">Document Control</div>
            <div className="mt-1 text-xs text-slate-600">
              {readableDocs.length} accessible dossiers, version history, attachments &amp; dispatch logs.
            </div>
          </div>
          <div className="mt-3 text-xs font-semibold text-[#15803D]">Open Register →</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('agtools')}
          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-[#0F2942] cursor-pointer"
        >
          <div>
            <Calculator className="h-5 w-5 text-[#15803D]" aria-hidden="true" />
            <div className="mt-2 text-sm font-bold text-[#0F2942]">Agricultural Utilities</div>
            <div className="mt-1 text-xs text-slate-600">
              Seed &amp; fertilizer calculators, Belg/Meher calendar, unit converter &amp; offline weather log.
            </div>
          </div>
          <div className="mt-3 text-xs font-semibold text-[#15803D]">Open Utilities →</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('storage')}
          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-[#0F2942] cursor-pointer"
        >
          <div>
            <HardDrive className="h-5 w-5 text-[#0F2942]" aria-hidden="true" />
            <div className="mt-2 text-sm font-bold text-[#0F2942]">Offline Storage &amp; Backup</div>
            <div className="mt-1 text-xs text-slate-600 font-mono tabular-nums">
              {(storageStats.stateJsonBytes / 1024).toFixed(1)} KB ({storageStats.localStoragePercentOf5Mb}%) ·{' '}
              {storageStats.locationCount} Geo Units
            </div>
          </div>
          <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-[#15803D]">
            <Database className="h-3.5 w-3.5" aria-hidden="true" /> Backup &amp; Diagnostics →
          </div>
        </button>
      </section>

      <Card padding="sm" className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          {roleProfile.canAccessHrPii && (
            <button
              type="button"
              onClick={() => onNavigate('hr')}
              className="inline-flex items-center gap-1.5 font-semibold text-[#0F2942] hover:underline cursor-pointer"
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" /> Human Resources
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('m14')}
            className="inline-flex items-center gap-1.5 font-semibold text-[#0F2942] hover:underline cursor-pointer"
          >
            <Sprout className="h-3.5 w-3.5" aria-hidden="true" /> M&amp;E Indicators
          </button>
          <button
            type="button"
            onClick={() => onNavigate('storage')}
            className="inline-flex items-center gap-1.5 font-semibold text-[#0F2942] hover:underline cursor-pointer"
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" /> Layered Storage &amp; Diagnostics
          </button>
          {roleProfile.canAccessM15Confidential && (
            <button
              type="button"
              onClick={() => onNavigate('m15')}
              className="inline-flex items-center gap-1.5 font-semibold text-red-700 hover:underline cursor-pointer"
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" /> M15 Confidential Safeguards
            </button>
          )}
        </div>
        <div className="font-mono text-[11px] text-slate-500">
          Schema v{state.schemaVersion} · Strict Local State Calculation
        </div>
      </Card>
    </div>
  );
};
