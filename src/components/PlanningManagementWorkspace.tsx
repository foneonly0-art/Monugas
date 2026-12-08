import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Download,
  FileSpreadsheet,
  GitBranch,
  History,
  Layers,
  Plus,
  Printer,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AnnualPlan,
  BudgetAllocation,
  CentralAppState,
  CorrectiveAction,
  ImprovementDirection,
  IndicatorCategoryType,
  ModuleCode,
  MonthlyPlan,
  MonitoringRecord,
  PerformanceIndicator,
  PlanScopeLevel,
  PlanningLifecycleStatus,
  QuarterlyPlan,
  RecordVerificationStatus,
  RouteKey,
  SaveOperationResult,
  StrategicPlan,
  TaskRecord,
  UserAccount,
  WeeklyPlan,
} from '../types/bqqu';
import {
  canPerformPlanningAction,
  canTransitionPlanStatus,
  canTransitionTask,
  canVerifyOrApproveEntity,
  filterReadableCorrectiveActions,
  filterReadableIndicators,
  filterReadablePerformanceIndicators,
  filterReadableRecords,
  getRoleProfile,
  hasPlanningReportingPermission,
  isWithinUserScope,
} from '../lib/permissions';
import {
  allocateAnnualEqualSplit,
  computeImplementationProgress,
  computeIndicatorAchievement,
  dispatchInstitutionalPrint,
  exportExcelWorkbook,
  generateInstitutionalPrintHtml,
  reconcileQuarterlyToAnnual,
  validateAnnualPlan,
  validateCorrectiveAction,
  validateQuarterlyPlan,
  validateStrategicPlan,
} from '../lib/planningReportingEngine';
import {
  createRevisionDraftFromApprovedPlan,
  DEPARTMENT_PLANNING_CONFIGS,
  exportCanonicalPlanningExcelWorkbook,
  getDepartmentPlanningConfig,
  isPlanImmutableStatus,
  reconcileFullPlanningHierarchy,
  reconcileMonthlyToQuarterly,
  reconcileWeeklyToMonthly,
  validateMonthlyPlan,
  validateWeeklyPlan,
} from '../lib/planningEngine';
import { MODULE_METADATA, toCsvString, triggerFileDownload } from '../lib/validation';
import type { NavigationPrefillContext } from '../lib/navigation';
import { CanonicalActivitySelector } from './CanonicalActivitySelector';
import { CascadingLocationSelector } from './CascadingLocationSelector';
import {
  Button,
  Card,
  DataTableContainer,
  EmptyState,
  FormField,
  InlineAlert,
  MetricCard,
  PageHeader,
  SectionHeader,
  StandardInput,
  StandardModal,
  StandardSelect,
  StandardTabs,
  StandardTextarea,
  StatusBadge,
} from './ui';

export interface PlanningManagementProps {
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  prefillContext?: NavigationPrefillContext;
  onNavigate?: (route: RouteKey, subTab?: string, context?: NavigationPrefillContext) => void;
  onSaveStrategicPlan: (plan: StrategicPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveAnnualPlan: (plan: AnnualPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveQuarterlyPlan: (plan: QuarterlyPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onBatchSaveQuarterlyPlans: (plans: QuarterlyPlan[]) => Promise<SaveOperationResult> | void;
  onSaveMonthlyPlan: (plan: MonthlyPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveWeeklyPlan: (plan: WeeklyPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveTask: (task: TaskRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSavePerformanceIndicator: (ind: PerformanceIndicator, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveMonitoringRecord: (rec: MonitoringRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveBudgetAllocation: (bdg: BudgetAllocation, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveCorrectiveAction: (ca: CorrectiveAction, isNew: boolean) => Promise<SaveOperationResult> | void;
  onTransitionRecord: (id: string, status: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
  onTransitionIndicator: (id: string, status: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
}

type PlanningSubTab =
  | 'dashboard'
  | 'strategic'
  | 'annual'
  | 'quarterly_monthly'
  | 'weekly_daily'
  | 'monitoring_indicators'
  | 'budget_corrective'
  | 'approvals';

const LIFECYCLE_STAGES: PlanningLifecycleStatus[] = [
  'DRAFT',
  'VALIDATED',
  'DEPARTMENT_REVIEW',
  'SUPERVISOR_REVIEW',
  'BUDGET_REVIEW',
  'RETURNED_FOR_REVISION',
  'APPROVED',
  'ACTIVE',
  'IN_IMPLEMENTATION',
  'MONITORING',
  'EVALUATED',
  'CLOSED',
  'ARCHIVED',
];

function getNextTransitions(status: PlanningLifecycleStatus): PlanningLifecycleStatus[] {
  const map: Record<PlanningLifecycleStatus, PlanningLifecycleStatus[]> = {
    DRAFT: ['VALIDATED', 'DEPARTMENT_REVIEW', 'ARCHIVED'],
    VALIDATED: ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'DRAFT'],
    DEPARTMENT_REVIEW: ['SUPERVISOR_REVIEW', 'BUDGET_REVIEW', 'RETURNED_FOR_REVISION'],
    SUPERVISOR_REVIEW: ['BUDGET_REVIEW', 'APPROVED', 'RETURNED_FOR_REVISION'],
    BUDGET_REVIEW: ['APPROVED', 'RETURNED_FOR_REVISION'],
    RETURNED_FOR_REVISION: ['DRAFT', 'VALIDATED', 'DEPARTMENT_REVIEW'],
    APPROVED: ['ACTIVE', 'RETURNED_FOR_REVISION', 'ARCHIVED'],
    ACTIVE: ['IN_IMPLEMENTATION', 'MONITORING'],
    IN_IMPLEMENTATION: ['MONITORING', 'EVALUATED'],
    MONITORING: ['EVALUATED', 'IN_IMPLEMENTATION'],
    EVALUATED: ['CLOSED', 'ARCHIVED'],
    CLOSED: ['ARCHIVED'],
    ARCHIVED: [],
  };
  return map[status] || [];
}

export const PlanningManagementWorkspace: React.FC<PlanningManagementProps> = ({
  state,
  currentUser,
  initialSubTab,
  prefillContext,
  onNavigate,
  onSaveStrategicPlan,
  onSaveAnnualPlan,
  onSaveQuarterlyPlan,
  onBatchSaveQuarterlyPlans,
  onSaveMonthlyPlan,
  onSaveWeeklyPlan,
  onSaveTask,
  onSavePerformanceIndicator,
  onSaveMonitoringRecord,
  onSaveBudgetAllocation,
  onSaveCorrectiveAction,
  onTransitionRecord,
  onTransitionIndicator,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const userMap = useMemo(() => new Map(state.users.map((u) => [u.id, u])), [state.users]);

  const resolveInitialTab = (raw?: string): PlanningSubTab => {
    if (raw === 'approvals') return 'approvals';
    if (raw === 'my_tasks' || raw === 'weekly_daily') return 'weekly_daily';
    if (raw === 'actions') return 'budget_corrective';
    if (
      raw === 'strategic' ||
      raw === 'annual' ||
      raw === 'quarterly_monthly' ||
      raw === 'monitoring_indicators' ||
      raw === 'budget_corrective'
    ) {
      return raw;
    }
    return 'dashboard';
  };

  const [subTab, setSubTab] = useState<PlanningSubTab>(() => resolveInitialTab(initialSubTab));
  useEffect(() => {
    setSubTab(resolveInitialTab(initialSubTab));
  }, [initialSubTab]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 14 Planning Dashboard Filters (Section 3.1)
  const [fLevel, setFLevel] = useState<'ALL' | PlanScopeLevel>('ALL');
  const [fGregYear, setFGregYear] = useState('ALL');
  const [fEfyYear, setFEfyYear] = useState('ALL');
  const [fQuarter, setFQuarter] = useState('ALL');
  const [fMonth, setFMonth] = useState('ALL');
  const [fDept, setFDept] = useState(() =>
    prefillContext?.departmentCode && prefillContext.departmentCode !== 'ALL'
      ? prefillContext.departmentCode
      : 'ALL'
  );
  const [fLocationId, setFLocationId] = useState(() => prefillContext?.locationId || 'loc-oromia');
  const [fStatus, setFStatus] = useState('ALL');
  const [fOfficerId, setFOfficerId] = useState('ALL');
  const [fModule, setFModule] = useState('ALL');
  const [fPriority, setFPriority] = useState('ALL');
  const [fMinProgress, setFMinProgress] = useState<number>(0);
  const [fSearch, setFSearch] = useState('');

  useEffect(() => {
    if (prefillContext?.departmentCode && prefillContext.departmentCode !== 'ALL') {
      setFDept(prefillContext.departmentCode);
    }
    if (prefillContext?.locationId) {
      setFLocationId(prefillContext.locationId);
    }
    if (prefillContext?.periodTier === 'ANNUAL') {
      setFLevel('ANNUAL');
      setSubTab('annual');
    } else if (prefillContext?.periodTier === 'QUARTERLY' || prefillContext?.periodTier === 'MONTHLY') {
      setFLevel(prefillContext.periodTier);
      setSubTab('quarterly_monthly');
    } else if (prefillContext?.periodTier === 'WEEKLY') {
      setFLevel('WEEKLY');
      setSubTab('weekly_daily');
    }
  }, [prefillContext]);

  // Task view switcher (Section 3.6: Calendar / List / Timeline / Task-Board)
  const [workViewMode, setWorkViewMode] = useState<'list' | 'board' | 'calendar' | 'timeline'>('list');

  // Lifecycle transition comment & revision drawer
  const [transitionComment, setTransitionComment] = useState('');
  const [selectedPlanRevisions, setSelectedPlanRevisions] = useState<{ title: string; revisions: StrategicPlan['revisions']; approvals: StrategicPlan['approvals'] } | null>(null);

  // Forms state
  const [showStrategicForm, setShowStrategicForm] = useState(false);
  const [strDraft, setStrDraft] = useState<StrategicPlan>({
    id: `str-${Date.now()}`,
    planCode: '',
    title: '',
    horizonStartYear: '2026',
    horizonEndYear: '2030',
    ethiopianHorizonLabel: 'EFY 2018 – EFY 2022',
    vision: '',
    mission: '',
    mandateAlignment: 'Oromia Regional Bureau of Agriculture Strategic Mandate',
    department: 'Regional Planning & Extension Directorate',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    status: 'DRAFT',
    versionNumber: 1,
    objectives: [
      {
        id: 'so-new-1',
        code: 'SO-1',
        title: 'Core Agricultural Productivity Objective',
        description: '',
        outcomes: [],
      },
    ],
    risksAndMitigation: [],
    approvals: [],
    revisions: [],
    attachmentIds: [],
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showAnnualForm, setShowAnnualForm] = useState(false);
  const [annDraft, setAnnDraft] = useState<AnnualPlan>({
    id: `ann-${Date.now()}`,
    planCode: '',
    title: '',
    fiscalYearLabel: '2026',
    ethiopianFiscalYear: 'EFY 2018/2019',
    strategicPlanId: state.strategicPlans[0]?.id || '',
    department: 'Agricultural Extension & GIS',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    module: 'M01',
    status: 'DRAFT',
    versionNumber: 1,
    annualTargetTotal: 1000,
    targetUnit: 'Units',
    totalBudgetEtb: 1000000,
    budgetSource: 'Oromia Regional Treasury',
    summary: '',
    assumptions: '',
    approvals: [],
    revisions: [],
    attachmentIds: [],
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showAnnualExtended, setShowAnnualExtended] = useState(false);

  const [showQuarterlyForm, setShowQuarterlyForm] = useState(false);
  const [qtrDraft, setQtrDraft] = useState<QuarterlyPlan>({
    id: `qtr-${Date.now()}`,
    planCode: '',
    title: '',
    annualPlanId: state.annualPlans[0]?.id || '',
    quarter: 'Q4',
    fiscalYearLabel: '2026',
    ethiopianQuarterLabel: 'EFY 2018 Q4',
    department: 'Agricultural Extension & GIS',
    departmentCode: 'D02',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    module: 'M01',
    allocationMethod: 'MANUAL',
    quarterlyTarget: 250,
    quarterlyActual: null,
    targetUnit: 'Units',
    allocatedBudgetEtb: 250000,
    carryForwardNote: '',
    status: 'DRAFT',
    versionNumber: 1,
    approvals: [],
    revisions: [],
    attachmentIds: [],
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showMonthlyForm, setShowMonthlyForm] = useState(false);
  const [monDraft, setMonDraft] = useState<MonthlyPlan>({
    id: `mon-${Date.now()}`,
    planCode: '',
    title: '',
    quarterlyPlanId: state.quarterlyPlans[0]?.id || '',
    monthLabel: '2026-12',
    ethiopianMonthLabel: 'Muddee 2019',
    department: 'Agricultural Extension & GIS',
    departmentCode: 'D02',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    module: 'M01',
    monthlyTarget: 120,
    monthlyActual: null,
    targetUnit: 'Plots',
    allocatedBudgetEtb: 120000,
    responsibleUnit: 'Woreda Agriculture Office',
    status: 'DRAFT',
    versionNumber: 1,
    approvals: [],
    revisions: [],
    attachmentIds: [],
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showWeeklyForm, setShowWeeklyForm] = useState(false);
  const [wkDraft, setWkDraft] = useState<WeeklyPlan>({
    id: `wk-${Date.now()}`,
    planCode: '',
    title: '',
    monthlyPlanId: state.monthlyPlans[0]?.id || '',
    weekStartDate: '2026-12-01',
    weekEndDate: '2026-12-07',
    department: 'Agricultural Extension & GIS',
    departmentCode: 'D02',
    locationId: currentUser.assignedLocationId || 'loc-wr-adaa',
    module: 'M01',
    responsibleOfficerId: currentUser.id,
    weeklyTarget: 30,
    weeklyActual: null,
    targetUnit: 'Plots',
    status: 'DRAFT',
    versionNumber: 1,
    approvals: [],
    revisions: [],
    attachmentIds: [],
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskDraft, setTaskDraft] = useState<TaskRecord>({
    id: `tsk-${Date.now()}`,
    title: '',
    description: '',
    horizon: 'DAILY',
    module: 'M01',
    locationId: currentUser.assignedLocationId || 'loc-wr-adaa',
    assigneeUserId: currentUser.id,
    dueDate: '2026-12-10',
    priority: 'MEDIUM',
    status: 'OPEN',
    activityCategory: 'Field Verification',
    parentPlanId: state.monthlyPlans[0]?.id || '',
    assignedTeam: 'Ada’a Field Extension Team',
    startDateTime: '2026-12-01T08:30',
    dueDateTime: '2026-12-10T17:00',
    expectedResult: '',
    completionPct: 0,
    verificationStatus: 'UNVERIFIED',
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showMonitoringForm, setShowMonitoringForm] = useState(false);
  const [monRecDraft, setMonRecDraft] = useState<MonitoringRecord>({
    id: `monrec-${Date.now()}`,
    planId: state.annualPlans[0]?.id || '',
    planLevel: 'ANNUAL',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    module: 'M01',
    monitoringDate: '2026-11-30',
    reportingPeriod: '2026-Q4',
    plannedQty: 100,
    actualQty: 80,
    unit: 'Plots',
    plannedBudgetEtb: 100000,
    actualExpenditureEtb: null,
    expenditureLedgerAvailable: false,
    startDate: '2026-10-01',
    dueDate: '2026-12-31',
    fieldObservations: '',
    bottlenecks: '',
    evidenceAttachmentIds: [],
    verificationStatus: 'PENDING_REVIEW',
    monitoredByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showPiForm, setShowPiForm] = useState(false);
  const [piDraft, setPiDraft] = useState<PerformanceIndicator>({
    id: `pi-${Date.now()}`,
    code: '',
    name: '',
    description: '',
    indicatorType: 'OUTPUT',
    directionOfImprovement: 'HIGHER_IS_BETTER',
    module: 'M01',
    department: 'Agricultural Extension & GIS',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    linkedPlanId: state.annualPlans[0]?.id || '',
    reportingPeriod: '2026-Q4',
    unit: 'Units',
    baseline: 0,
    target: 100,
    actual: null,
    formula: '(actual / target) * 100',
    dataSource: 'Field Registry',
    collectionFrequency: 'QUARTERLY',
    responsiblePersonId: currentUser.id,
    verificationMethod: 'Supervisor spot audit',
    status: 'DRAFT',
    targets: [],
    achievements: [],
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showCaForm, setShowCaForm] = useState(false);
  const [caDraft, setCaDraft] = useState<CorrectiveAction>({
    id: `ca-${Date.now()}`,
    actionCode: '',
    title: '',
    linkedEntityType: 'PLAN',
    linkedEntityId: state.annualPlans[0]?.id || '',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    department: 'Agricultural Extension & GIS',
    issueDescription: '',
    rootCause: '',
    correctiveActionPlan: '',
    responsibleOfficerId: currentUser.id,
    targetResolutionDate: '2026-12-20',
    priority: 'HIGH',
    status: 'OPEN',
    evidenceAttachmentIds: [],
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [showBudgetForm, setShowBudgetForm] = useState(false);
  const [bdgDraft, setBdgDraft] = useState<BudgetAllocation>({
    id: `bdg-${Date.now()}`,
    budgetCode: '',
    planId: state.annualPlans[0]?.id || '',
    planLevel: 'ANNUAL',
    fiscalYearLabel: '2026',
    ethiopianFiscalYear: 'EFY 2018/2019',
    department: 'Agricultural Extension & GIS',
    locationId: currentUser.assignedLocationId || 'loc-oromia',
    budgetCategory: 'OPERATIONS',
    fundingSource: 'Oromia Regional Treasury',
    allocatedAmountEtb: 500000,
    committedAmountEtb: 250000,
    actualExpenditureEtb: null,
    expenditureRecorded: false,
    resources: [],
    status: 'DRAFT',
    notes: '',
    createdByUserId: currentUser.id,
    updatedAt: Date.now(),
  });

  const strictScope = state.config.enforceStrictLocationScope;

  const descendantSet = useMemo(() => {
    if (!fLocationId || fLocationId === 'loc-oromia') {
      return new Set(state.locations.map((l) => l.id));
    }
    const set = new Set<string>([fLocationId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const l of state.locations) {
        if (l.parentId && set.has(l.parentId) && !set.has(l.id)) {
          set.add(l.id);
          changed = true;
        }
      }
    }
    return set;
  }, [fLocationId, state.locations]);

  // Scoped datasets honoring M15 confidentiality & geographic jurisdiction
  const scopedIndicators = useMemo(
    () => filterReadablePerformanceIndicators(currentUser, state.performanceIndicators, state.locations, strictScope),
    [currentUser, state.performanceIndicators, state.locations, strictScope]
  );
  const scopedCorrectiveActions = useMemo(
    () => filterReadableCorrectiveActions(currentUser, state.correctiveActions, state.locations, strictScope),
    [currentUser, state.correctiveActions, state.locations, strictScope]
  );
  const readableRecords = useMemo(
    () => filterReadableRecords(currentUser, state.records, state.locations, strictScope),
    [currentUser, state.records, state.locations, strictScope]
  );
  const scopedStrategicPlans = useMemo(
    () => state.strategicPlans.filter((s) => isWithinUserScope(currentUser, s.locationId, state.locations, strictScope)),
    [currentUser, state.strategicPlans, state.locations, strictScope]
  );
  const scopedAnnualPlans = useMemo(
    () =>
      state.annualPlans.filter(
        (a) =>
          isWithinUserScope(currentUser, a.locationId, state.locations, strictScope) &&
          (a.module !== 'M15' || roleProfile.canAccessM15Confidential)
      ),
    [currentUser, state.annualPlans, state.locations, strictScope, roleProfile.canAccessM15Confidential]
  );
  const scopedQuarterlyPlans = useMemo(
    () => state.quarterlyPlans.filter((q) => isWithinUserScope(currentUser, q.locationId, state.locations, strictScope)),
    [currentUser, state.quarterlyPlans, state.locations, strictScope]
  );
  const scopedMonthlyPlans = useMemo(
    () => state.monthlyPlans.filter((m) => isWithinUserScope(currentUser, m.locationId, state.locations, strictScope)),
    [currentUser, state.monthlyPlans, state.locations, strictScope]
  );
  const scopedWeeklyPlans = useMemo(
    () => state.weeklyPlans.filter((w) => isWithinUserScope(currentUser, w.locationId, state.locations, strictScope)),
    [currentUser, state.weeklyPlans, state.locations, strictScope]
  );
  const scopedTasks = useMemo(
    () => state.tasks.filter((t) => isWithinUserScope(currentUser, t.locationId, state.locations, strictScope)),
    [currentUser, state.tasks, state.locations, strictScope]
  );
  const scopedPlannedActivities = useMemo(
    () => state.plannedActivities.filter((a) => isWithinUserScope(currentUser, a.locationId, state.locations, strictScope)),
    [currentUser, state.plannedActivities, state.locations, strictScope]
  );
  const scopedMonitoringRecords = useMemo(
    () => state.monitoringRecords.filter((m) => isWithinUserScope(currentUser, m.locationId, state.locations, strictScope)),
    [currentUser, state.monitoringRecords, state.locations, strictScope]
  );
  const scopedBudgetAllocations = useMemo(
    () => state.budgetAllocations.filter((b) => isWithinUserScope(currentUser, b.locationId, state.locations, strictScope)),
    [currentUser, state.budgetAllocations, state.locations, strictScope]
  );
  const scopedLegacyIndicators = useMemo(
    () => filterReadableIndicators(currentUser, state.indicators, state.locations, strictScope),
    [currentUser, state.indicators, state.locations, strictScope]
  );

  // Unified plan index for Dashboard KPIs + filters
  const unifiedPlans = useMemo(() => {
    const list: Array<{
      id: string;
      level: PlanScopeLevel;
      code: string;
      title: string;
      department: string;
      locationId: string;
      module: ModuleCode | 'ALL';
      fiscalYear: string;
      efy: string;
      quarter?: string;
      month?: string;
      status: PlanningLifecycleStatus;
      target: number | null;
      actual: number | null;
      unit: string;
      budgetEtb: number | null;
      progressPct: number | null;
      createdByUserId: string;
    }> = [];

    for (const s of state.strategicPlans) {
      if (!isWithinUserScope(currentUser, s.locationId, state.locations, strictScope)) continue;
      list.push({
        id: s.id,
        level: 'STRATEGIC',
        code: s.planCode,
        title: s.title,
        department: s.department,
        locationId: s.locationId,
        module: 'ALL',
        fiscalYear: `${s.horizonStartYear}-${s.horizonEndYear}`,
        efy: s.ethiopianHorizonLabel,
        status: s.status,
        target: null,
        actual: null,
        unit: 'Multi-Year',
        budgetEtb: null,
        progressPct: null,
        createdByUserId: s.createdByUserId,
      });
    }
    for (const a of state.annualPlans) {
      if (!isWithinUserScope(currentUser, a.locationId, state.locations, strictScope)) continue;
      if (a.module === 'M15' && !roleProfile.canAccessM15Confidential) continue;
      const linkedMon = state.monitoringRecords.filter((m) => m.planId === a.id);
      const actSum = linkedMon.length > 0 ? linkedMon.reduce((s, m) => s + (m.actualQty ?? 0), 0) : null;
      const pct = a.annualTargetTotal && actSum !== null && a.annualTargetTotal > 0 ? Number(((actSum / a.annualTargetTotal) * 100).toFixed(1)) : null;
      list.push({
        id: a.id,
        level: 'ANNUAL',
        code: a.planCode,
        title: a.title,
        department: a.department,
        locationId: a.locationId,
        module: a.module,
        fiscalYear: a.fiscalYearLabel,
        efy: a.ethiopianFiscalYear,
        status: a.status,
        target: a.annualTargetTotal,
        actual: actSum,
        unit: a.targetUnit,
        budgetEtb: a.totalBudgetEtb,
        progressPct: pct,
        createdByUserId: a.createdByUserId,
      });
    }
    for (const q of state.quarterlyPlans) {
      if (!isWithinUserScope(currentUser, q.locationId, state.locations, strictScope)) continue;
      const pct = q.quarterlyTarget && q.quarterlyActual !== null && q.quarterlyTarget > 0 ? Number(((q.quarterlyActual / q.quarterlyTarget) * 100).toFixed(1)) : null;
      list.push({
        id: q.id,
        level: 'QUARTERLY',
        code: q.planCode,
        title: q.title,
        department: q.department,
        locationId: q.locationId,
        module: q.module,
        fiscalYear: q.fiscalYearLabel,
        efy: q.ethiopianQuarterLabel,
        quarter: q.quarter,
        status: q.status,
        target: q.quarterlyTarget,
        actual: q.quarterlyActual,
        unit: q.targetUnit,
        budgetEtb: q.allocatedBudgetEtb,
        progressPct: pct,
        createdByUserId: q.createdByUserId,
      });
    }
    for (const m of state.monthlyPlans) {
      if (!isWithinUserScope(currentUser, m.locationId, state.locations, strictScope)) continue;
      const pct = m.monthlyTarget && m.monthlyActual !== null && m.monthlyTarget > 0 ? Number(((m.monthlyActual / m.monthlyTarget) * 100).toFixed(1)) : null;
      list.push({
        id: m.id,
        level: 'MONTHLY',
        code: m.planCode,
        title: m.title,
        department: m.department,
        locationId: m.locationId,
        module: m.module,
        fiscalYear: m.monthLabel.slice(0, 4),
        efy: m.ethiopianMonthLabel,
        month: m.monthLabel,
        status: m.status,
        target: m.monthlyTarget,
        actual: m.monthlyActual,
        unit: m.targetUnit,
        budgetEtb: m.allocatedBudgetEtb,
        progressPct: pct,
        createdByUserId: m.createdByUserId,
      });
    }
    for (const w of state.weeklyPlans) {
      if (!isWithinUserScope(currentUser, w.locationId, state.locations, strictScope)) continue;
      const pct = w.weeklyTarget && w.weeklyActual !== null && w.weeklyTarget > 0 ? Number(((w.weeklyActual / w.weeklyTarget) * 100).toFixed(1)) : null;
      list.push({
        id: w.id,
        level: 'WEEKLY',
        code: w.planCode,
        title: w.title,
        department: w.department,
        locationId: w.locationId,
        module: w.module,
        fiscalYear: w.weekStartDate.slice(0, 4),
        efy: w.weekStartDate,
        status: w.status,
        target: w.weeklyTarget,
        actual: w.weeklyActual,
        unit: w.targetUnit,
        budgetEtb: null,
        progressPct: pct,
        createdByUserId: w.createdByUserId,
      });
    }

    return list.filter((p) => {
      if (fLevel !== 'ALL' && p.level !== fLevel) return false;
      if (fGregYear !== 'ALL' && !p.fiscalYear.includes(fGregYear)) return false;
      if (fEfyYear !== 'ALL' && !p.efy.includes(fEfyYear)) return false;
      if (fQuarter !== 'ALL' && p.quarter !== fQuarter) return false;
      if (fMonth !== 'ALL' && p.month !== fMonth) return false;
      if (fDept !== 'ALL') {
        const deptCfg = getDepartmentPlanningConfig(fDept);
        const matchesDeptName = p.department === fDept || (deptCfg && p.department === deptCfg.name);
        if (!matchesDeptName) return false;
      }
      if (!descendantSet.has(p.locationId)) return false;
      if (fStatus !== 'ALL' && p.status !== fStatus) return false;
      if (fOfficerId !== 'ALL' && p.createdByUserId !== fOfficerId) return false;
      if (fModule !== 'ALL' && p.module !== fModule) return false;
      if (fMinProgress > 0 && (p.progressPct === null || p.progressPct < fMinProgress)) return false;
      if (fSearch.trim()) {
        const q = fSearch.toLowerCase();
        if (!p.title.toLowerCase().includes(q) && !p.code.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [
    state.strategicPlans,
    state.annualPlans,
    state.quarterlyPlans,
    state.monthlyPlans,
    state.weeklyPlans,
    state.monitoringRecords,
    state.locations,
    currentUser,
    strictScope,
    roleProfile.canAccessM15Confidential,
    fLevel,
    fGregYear,
    fEfyYear,
    fQuarter,
    fMonth,
    fDept,
    descendantSet,
    fStatus,
    fOfficerId,
    fModule,
    fMinProgress,
    fSearch,
  ]);

  // 25 Planning KPIs derived from actual state (Section 3.1)
  const kpis = useMemo(() => {
    const allPlansCount = unifiedPlans.length;
    const activeCount = unifiedPlans.filter((p) =>
      ['ACTIVE', 'IN_IMPLEMENTATION', 'MONITORING'].includes(p.status)
    ).length;
    const draftCount = unifiedPlans.filter((p) => p.status === 'DRAFT' || p.status === 'VALIDATED').length;
    const pendingReviewCount = unifiedPlans.filter((p) =>
      ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(p.status)
    ).length;
    const approvedCount = unifiedPlans.filter((p) => p.status === 'APPROVED').length;
    const returnedCount = unifiedPlans.filter((p) => p.status === 'RETURNED_FOR_REVISION').length;
    const closedCount = unifiedPlans.filter((p) => p.status === 'CLOSED' || p.status === 'ARCHIVED').length;

    const progressValues = unifiedPlans.map((p) => p.progressPct).filter((v): v is number => v !== null);
    const avgPhysicalPct =
      progressValues.length > 0
        ? Number((progressValues.reduce((s, v) => s + v, 0) / progressValues.length).toFixed(1))
        : null;

    const monEvals = scopedMonitoringRecords.map((m) =>
      computeImplementationProgress({
        plannedQty: m.plannedQty,
        actualQty: m.actualQty,
        plannedBudgetEtb: m.plannedBudgetEtb,
        actualExpenditureEtb: m.actualExpenditureEtb,
        expenditureLedgerAvailable: m.expenditureLedgerAvailable,
        startDate: m.startDate,
        dueDate: m.dueDate,
      })
    );
    const onTrackCount = monEvals.filter((e) => e.ragStatus === 'ON_TRACK').length;
    const delayedCount = monEvals.filter((e) => e.ragStatus === 'CRITICAL' || (e.delayDays ?? 0) > 0).length;

    const totalBudgetAllocated = scopedBudgetAllocations.reduce((s, b) => s + (b.allocatedAmountEtb ?? 0), 0);
    const recordedBudgets = scopedBudgetAllocations.filter((b) => b.expenditureRecorded && b.actualExpenditureEtb !== null);
    const totalBudgetSpent =
      recordedBudgets.length > 0
        ? recordedBudgets.reduce((s, b) => s + (b.actualExpenditureEtb ?? 0), 0)
        : null;
    const financialUtilPct =
      totalBudgetAllocated > 0 && totalBudgetSpent !== null
        ? Number(((totalBudgetSpent / totalBudgetAllocated) * 100).toFixed(1))
        : null;

    const openTasks = scopedTasks.filter((t) => t.status !== 'COMPLETED').length;
    const openCorrective = scopedCorrectiveActions.filter((c) => c.status !== 'CLOSED').length;
    const overdueTasks = scopedTasks.filter(
      (t) => t.status !== 'COMPLETED' && t.dueDate < new Date().toISOString().slice(0, 10)
    ).length;

    return {
      allPlansCount,
      activeCount,
      draftCount,
      pendingReviewCount,
      approvedCount,
      returnedCount,
      closedCount,
      avgPhysicalPct,
      onTrackCount,
      delayedCount,
      totalBudgetAllocated,
      totalBudgetSpent,
      financialUtilPct,
      unrecordedExpenditureCount: scopedBudgetAllocations.filter((b) => !b.expenditureRecorded).length,
      openTasks,
      overdueTasks,
      openCorrective,
      indicatorsTotal: scopedIndicators.length,
    };
  }, [unifiedPlans, scopedMonitoringRecords, scopedBudgetAllocations, scopedTasks, scopedCorrectiveActions, scopedIndicators]);

  const quarterlyChartData = useMemo(() => {
    return scopedQuarterlyPlans.map((q) => ({
      name: `${q.quarter} (${q.planCode})`,
      Planned: q.quarterlyTarget ?? 0,
      Actual: q.quarterlyActual ?? 0,
    }));
  }, [scopedQuarterlyPlans]);

  const departmentSummary = useMemo(() => {
    const map = new Map<string, { dept: string; plans: number; budgetEtb: number; openCa: number }>();
    for (const p of unifiedPlans) {
      const cur = map.get(p.department) || { dept: p.department, plans: 0, budgetEtb: 0, openCa: 0 };
      cur.plans += 1;
      cur.budgetEtb += p.budgetEtb ?? 0;
      map.set(p.department, cur);
    }
    for (const ca of scopedCorrectiveActions) {
      if (ca.status === 'CLOSED') continue;
      const cur = map.get(ca.department) || { dept: ca.department, plans: 0, budgetEtb: 0, openCa: 0 };
      cur.openCa += 1;
      map.set(ca.department, cur);
    }
    return Array.from(map.values());
  }, [unifiedPlans, scopedCorrectiveActions]);

  // Helper to apply 14-stage lifecycle transitions with SoD + Revision & Approval logging
  const applyPlanTransition = async <
    T extends {
      id: string;
      status: PlanningLifecycleStatus;
      versionNumber: number;
      createdByUserId: string;
      locationId: string;
      approvals: StrategicPlan['approvals'];
      revisions: StrategicPlan['revisions'];
      approvedByUserId?: string;
      returnReason?: string;
    }
  >(
    plan: T,
    nextStatus: PlanningLifecycleStatus,
    summarySnapshot: string,
    targetSnapshot: string,
    saveFn: (updated: T, isNew: boolean) => Promise<SaveOperationResult> | void
  ) => {
    const chk = canTransitionPlanStatus(currentUser, plan, nextStatus, state.locations, strictScope);
    if (!chk.allowed) {
      setFeedback({ type: 'err', text: chk.reason || 'Lifecycle transition denied.' });
      return;
    }
    if (nextStatus === 'RETURNED_FOR_REVISION' && !transitionComment.trim()) {
      setFeedback({ type: 'err', text: 'Enter a revision reason in the transition comment box before returning a plan.' });
      return;
    }
    const now = Date.now();
    const actionType: StrategicPlan['approvals'][number]['action'] =
      nextStatus === 'APPROVED'
        ? 'APPROVE'
        : nextStatus === 'RETURNED_FOR_REVISION'
          ? 'RETURN'
          : nextStatus === 'VALIDATED'
            ? 'VALIDATE'
            : nextStatus === 'ACTIVE'
              ? 'ACTIVATE'
              : nextStatus === 'CLOSED'
                ? 'CLOSE'
                : nextStatus === 'ARCHIVED'
                  ? 'ARCHIVE'
                  : 'REVIEW';

    const updated: T = {
      ...plan,
      status: nextStatus,
      versionNumber: nextStatus === 'RETURNED_FOR_REVISION' ? plan.versionNumber + 1 : plan.versionNumber,
      approvedByUserId: nextStatus === 'APPROVED' ? currentUser.id : plan.approvedByUserId,
      returnReason: nextStatus === 'RETURNED_FOR_REVISION' ? transitionComment.trim() : plan.returnReason,
      approvals: [
        {
          id: `pa-${now}`,
          stage: nextStatus,
          fromStatus: plan.status,
          toStatus: nextStatus,
          actorUserId: currentUser.id,
          actorName: currentUser.name,
          actorRole: currentUser.roleCode,
          action: actionType,
          comment: transitionComment.trim() || `Transitioned ${plan.status} -> ${nextStatus}`,
          timestamp: now,
        },
        ...plan.approvals,
      ],
      revisions: [
        {
          versionNumber: plan.versionNumber,
          savedAt: now,
          savedByUserId: currentUser.id,
          savedByName: currentUser.name,
          reason: transitionComment.trim() || `Status changed to ${nextStatus}`,
          summarySnapshot,
          targetSnapshot,
        },
        ...plan.revisions,
      ],
    };
    const saveRes = await saveFn(updated, false);
    if (saveRes && saveRes.ok === false) {
      setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Plan transition was not saved.' });
      return;
    }
    setTransitionComment('');
    setFeedback({ type: 'ok', text: `Plan transitioned from ${plan.status} to ${nextStatus}.` });
  };

  const handleEqualQuarterSplit = async (ann: AnnualPlan) => {
    const chk = canPerformPlanningAction(currentUser, 'create_plan', ann.locationId, state.locations, strictScope);
    if (!chk.allowed) {
      setFeedback({ type: 'err', text: chk.reason || 'Permission denied.' });
      return;
    }
    const [q1, q2, q3, q4] = allocateAnnualEqualSplit(ann.annualTargetTotal);
    const [b1, b2, b3, b4] = allocateAnnualEqualSplit(ann.totalBudgetEtb);
    const targets = [q1, q2, q3, q4];
    const budgets = [b1, b2, b3, b4];
    const quarters: Array<'Q1' | 'Q2' | 'Q3' | 'Q4'> = ['Q1', 'Q2', 'Q3', 'Q4'];
    const now = Date.now();
    const generated: QuarterlyPlan[] = quarters.map((q, idx) => ({
      id: `qtr-${ann.id}-${q.toLowerCase()}`,
      planCode: `${ann.planCode}-${q}`,
      title: `${ann.title} — ${q}`,
      annualPlanId: ann.id,
      quarter: q,
      fiscalYearLabel: ann.fiscalYearLabel,
      ethiopianQuarterLabel: `${ann.ethiopianFiscalYear} ${q}`,
      department: ann.department,
      locationId: ann.locationId,
      module: ann.module,
      allocationMethod: 'EQUAL_SPLIT',
      quarterlyTarget: targets[idx],
      quarterlyActual: null,
      targetUnit: ann.targetUnit,
      allocatedBudgetEtb: budgets[idx],
      carryForwardNote: 'Generated via explicit Equal-Split quarterly distributor.',
      status: 'DRAFT',
      versionNumber: 1,
      approvals: [],
      revisions: [],
      attachmentIds: [],
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: now,
      updatedAt: now,
    }));
    const saveRes = await onBatchSaveQuarterlyPlans(generated);
    if (saveRes && saveRes.ok === false) {
      setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Quarterly allocations were not saved.' });
      return;
    }
    setFeedback({ type: 'ok', text: `Generated reconciled Q1–Q4 equal-split plans for ${ann.planCode}.` });
  };

  const handleExportPlanningExcel = () => {
    const res = exportExcelWorkbook(
      `bqqu-planning-portfolio-${new Date().toISOString().slice(0, 10)}`,
      'BQQU Smart — Institutional Planning & Implementation Portfolio',
      [
        ['Prepared By', `${currentUser.name} (${currentUser.roleCode})`],
        ['Jurisdiction Filter', locMap.get(fLocationId)?.name || fLocationId],
        ['Total Plans Exported', String(unifiedPlans.length)],
      ],
      [
        {
          name: 'Plans Portfolio',
          headers: ['Level', 'Code', 'Title', 'Department', 'Location', 'Fiscal Year', 'EFY', 'Status', 'Target', 'Actual', 'Progress %', 'Budget ETB'],
          rows: unifiedPlans.map((p) => [
            p.level,
            p.code,
            p.title,
            p.department,
            locMap.get(p.locationId)?.name || p.locationId,
            p.fiscalYear,
            p.efy,
            p.status,
            p.target ?? 'Unavailable',
            p.actual ?? 'Unavailable',
            p.progressPct ?? 'Unavailable',
            p.budgetEtb ?? 'Unavailable',
          ]),
        },
        {
          name: 'Indicators',
          headers: ['Code', 'Indicator', 'Direction', 'Baseline', 'Target', 'Actual', 'Achievement %', 'Status'],
          rows: scopedIndicators.map((i) => {
            const ach = computeIndicatorAchievement({
              baseline: i.baseline,
              target: i.target,
              actual: i.actual,
              direction: i.directionOfImprovement,
            });
            return [
              i.code,
              i.name,
              i.directionOfImprovement,
              i.baseline ?? '',
              i.target ?? '',
              i.actual ?? 'Unavailable',
              ach.achievementPct ?? 'Unavailable',
              i.status,
            ];
          }),
        },
        {
          name: 'Corrective Actions',
          headers: ['Code', 'Title', 'Location', 'Priority', 'Due Date', 'Status'],
          rows: scopedCorrectiveActions.map((c) => [
            c.actionCode,
            c.title,
            locMap.get(c.locationId)?.name || c.locationId,
            c.priority,
            c.targetResolutionDate,
            c.status,
          ]),
        },
      ]
    );
    setFeedback({
      type: 'ok',
      text: res.method === 'ANDROID_SHARE' ? 'Excel workbook dispatched to Android native share sheet.' : 'Downloaded multi-sheet Planning Portfolio Excel (.xls).',
    });
  };

  const handleExportContractXlsx = () => {
    const out = exportCanonicalPlanningExcelWorkbook({
      fileNameBase: `bqqu-planning-contract-${new Date().toISOString().slice(0, 10)}`,
      state,
      departmentFilter: fDept !== 'ALL' ? getDepartmentPlanningConfig(fDept)?.code || 'ALL' : 'ALL',
      actorName: `${currentUser.name} (${currentUser.roleCode})`,
    });
    setFeedback({
      type: 'ok',
      text: `Exported ${out.rowsCount} canonical planning contract rows to ${out.fileName}.`,
    });
  };

  const fullHierarchyRecon = useMemo(
    () =>
      reconcileFullPlanningHierarchy({
        annualPlans: scopedAnnualPlans,
        quarterlyPlans: scopedQuarterlyPlans,
        monthlyPlans: scopedMonthlyPlans,
        weeklyPlans: scopedWeeklyPlans,
      }),
    [scopedAnnualPlans, scopedQuarterlyPlans, scopedMonthlyPlans, scopedWeeklyPlans]
  );

  const handlePrintPlanningSummary = () => {
    const html = generateInstitutionalPrintHtml({
      documentCode: 'BQQU-PLAN-BRIEF',
      title: 'Institutional Planning, Monitoring & Implementation Brief',
      subtitle: 'Reconciled offline portfolio across Strategic, Annual, Quarterly, Monthly, and Weekly horizons',
      metadata: [
        { label: 'Jurisdiction Scope', value: locMap.get(fLocationId)?.name || fLocationId },
        { label: 'Active Plans', value: `${kpis.activeCount} / ${kpis.allPlansCount}` },
        { label: 'Avg Physical Progress', value: kpis.avgPhysicalPct !== null ? `${kpis.avgPhysicalPct}%` : 'Unavailable' },
      ],
      sections: [
        {
          heading: '1. Filtered Planning Portfolio',
          tableHeaders: ['Level', 'Code', 'Title', 'Status', 'Target', 'Actual', 'Progress'],
          tableRows: unifiedPlans.slice(0, 40).map((p) => [
            p.level,
            p.code,
            p.title,
            p.status,
            p.target ?? '—',
            p.actual ?? 'Unavailable',
            p.progressPct !== null ? `${p.progressPct}%` : 'Unavailable',
          ]),
        },
        {
          heading: '2. Open Corrective Actions',
          tableHeaders: ['Code', 'Title', 'Location', 'Priority', 'Target Date', 'Status'],
          tableRows: scopedCorrectiveActions.map((c) => [
            c.actionCode,
            c.title,
            locMap.get(c.locationId)?.name || c.locationId,
            c.priority,
            c.targetResolutionDate,
            c.status,
          ]),
        },
      ],
      signatures: [
        { role: 'Prepared By', name: currentUser.name },
        { role: 'Planning Supervisor', name: 'Regional M&E Review' },
        { role: 'Authorized Approver', name: 'Bureau / Zone Head' },
      ],
    });
    const mode = dispatchInstitutionalPrint(html, 'bqqu-planning-brief.html');
    setFeedback({ type: 'ok', text: `Print output ready (${mode}).` });
  };

  const pendingRecords = readableRecords.filter((r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW');
  const pendingTasks = scopedTasks.filter((t) => t.status === 'SUBMITTED');
  const pendingLegacyIndicators = scopedLegacyIndicators.filter((i) => i.status === 'SUBMITTED' || i.status === 'UNDER_REVIEW');

  return (
    <div className="space-y-5">
      {/* Header & Sub-Navigation */}
      <PageHeader
        eyebrow="Planning & Implementation Management"
        title="Institutional Planning & Implementation Management"
        subtitle="Strategic · Annual · Quarterly · Monthly · Weekly & Daily Work Plans · Monitoring · Indicators · Budget · Corrective Actions"
        actions={
          hasPlanningReportingPermission(currentUser, 'export_print_official_reports') ? (
            <div className="flex flex-wrap items-center gap-2 no-print">
              <Button
                variant="outline"
                size="sm"
                icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#15803D]" />}
                onClick={handleExportContractXlsx}
              >
                Contract (.xlsx)
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#0F2942]" />}
                onClick={handleExportPlanningExcel}
              >
                Excel (.xls)
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={<Download className="h-3.5 w-3.5" />}
                onClick={() =>
                  triggerFileDownload(
                    `bqqu-planning-${new Date().toISOString().slice(0, 10)}.csv`,
                    toCsvString(
                      ['Level', 'Code', 'Title', 'Department', 'Status', 'Target', 'Actual', 'Progress %'],
                      unifiedPlans.map((p) => [p.level, p.code, p.title, p.department, p.status, p.target ?? '', p.actual ?? '', p.progressPct ?? ''])
                    ),
                    'text/csv;charset=utf-8'
                  )
                }
              >
                CSV
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={<Printer className="h-3.5 w-3.5" />}
                onClick={handlePrintPlanningSummary}
              >
                Print / PDF
              </Button>
            </div>
          ) : undefined
        }
      />

      {/* Unified DEST-03 Context Bar: Planning | Implementation Updates | Reporting & Period Tiers */}
      <div
        role="region"
        aria-label="Planning and reporting lifecycle bar"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs no-print"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-slate-500 mr-1">Workspace Flow:</span>
          <button
            type="button"
            onClick={() => setSubTab('annual')}
            className={`min-h-[34px] rounded-lg px-2.5 py-1 font-semibold cursor-pointer ${
              ['strategic', 'annual', 'quarterly_monthly'].includes(subTab)
                ? 'bg-[#0F2942] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Planning
          </button>
          <button
            type="button"
            onClick={() => setSubTab('monitoring_indicators')}
            className={`min-h-[34px] rounded-lg px-2.5 py-1 font-semibold cursor-pointer ${
              ['monitoring_indicators', 'weekly_daily'].includes(subTab)
                ? 'bg-[#15803D] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Implementation Updates
          </button>
          {onNavigate && (
            <button
              type="button"
              onClick={() =>
                onNavigate('reports', 'departmental', {
                  departmentCode: fDept !== 'ALL' ? fDept : undefined,
                  periodTier:
                    fLevel === 'ANNUAL' || fLevel === 'QUARTERLY' || fLevel === 'MONTHLY' || fLevel === 'WEEKLY'
                      ? fLevel
                      : 'QUARTERLY',
                })
              }
              className="min-h-[34px] rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer"
            >
              Reporting →
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Period tier selector">
          {(
            [
              { tier: 'ANNUAL' as const, label: 'Annual', tab: 'annual' as const },
              { tier: 'QUARTERLY' as const, label: 'Quarterly', tab: 'quarterly_monthly' as const },
              { tier: 'MONTHLY' as const, label: 'Monthly', tab: 'quarterly_monthly' as const },
              { tier: 'WEEKLY' as const, label: 'Weekly', tab: 'weekly_daily' as const },
            ] as const
          ).map((item) => (
            <button
              key={item.tier}
              type="button"
              onClick={() => {
                setFLevel(item.tier);
                setSubTab(item.tab);
              }}
              className={`min-h-[32px] rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                fLevel === item.tier
                  ? 'bg-[#0F2942] text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <StandardTabs<PlanningSubTab>
        activeTab={subTab}
        onChange={(id) => {
          setSubTab(id);
          setFeedback(null);
        }}
        ariaLabel="Planning workspace sections"
        tabs={[
          { id: 'dashboard', label: 'Planning Dashboard' },
          { id: 'strategic', label: 'Strategic', count: scopedStrategicPlans.length },
          { id: 'annual', label: 'Annual', count: scopedAnnualPlans.length },
          { id: 'quarterly_monthly', label: 'Quarterly & Monthly', count: scopedQuarterlyPlans.length + scopedMonthlyPlans.length },
          { id: 'weekly_daily', label: 'Weekly & Daily Work', count: scopedWeeklyPlans.length + scopedTasks.length },
          { id: 'monitoring_indicators', label: 'Monitoring & KPIs', count: scopedMonitoringRecords.length + scopedIndicators.length },
          { id: 'budget_corrective', label: 'Budget & Corrective', count: scopedBudgetAllocations.length + scopedCorrectiveActions.length },
          { id: 'approvals', label: 'Approvals & Lifecycle' },
        ]}
      />

      {feedback && (
        <InlineAlert
          tone={feedback.type === 'err' ? 'danger' : 'success'}
          action={
            <Button variant="ghost" size="sm" onClick={() => setFeedback(null)}>
              Dismiss
            </Button>
          }
        >
          {feedback.text}
        </InlineAlert>
      )}

      {/* Revision & Approval History Modal */}
      <StandardModal
        open={Boolean(selectedPlanRevisions)}
        onClose={() => setSelectedPlanRevisions(null)}
        title={`Revision & Lifecycle History — ${selectedPlanRevisions?.title || ''}`}
        subtitle="Immutable audit trail of plan transitions and version snapshots"
        size="lg"
        footer={
          <Button variant="outline" size="sm" onClick={() => setSelectedPlanRevisions(null)}>
            Close
          </Button>
        }
      >
        {selectedPlanRevisions && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
            <div>
              <div className="font-semibold text-[#0F2942] mb-2">
                Approval Trail ({selectedPlanRevisions.approvals.length})
              </div>
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-3">
                {selectedPlanRevisions.approvals.map((a) => (
                  <div key={a.id} className="py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={a.toStatus} />
                      <span className="font-medium text-slate-700">from {a.fromStatus}</span>
                    </div>
                    <div className="mt-1 text-slate-600">
                      {a.actorName} ({a.actorRole}) — {a.comment}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      {new Date(a.timestamp).toLocaleString()}
                    </div>
                  </div>
                ))}
                {selectedPlanRevisions.approvals.length === 0 && (
                  <div className="py-4 text-slate-400">No approval transitions logged yet.</div>
                )}
              </div>
            </div>
            <div>
              <div className="font-semibold text-[#0F2942] mb-2">
                Revision Snapshots ({selectedPlanRevisions.revisions.length})
              </div>
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-3">
                {selectedPlanRevisions.revisions.map((rev, i) => (
                  <div key={i} className="py-2">
                    <span className="font-mono font-semibold text-[#15803D]">v{rev.versionNumber}</span> · {rev.savedByName}
                    <div className="text-slate-600 mt-0.5">{rev.reason}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{rev.targetSnapshot}</div>
                  </div>
                ))}
                {selectedPlanRevisions.revisions.length === 0 && (
                  <div className="py-4 text-slate-400">Baseline v1 only.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </StandardModal>

      {/* ================= 3.1 PLANNING DASHBOARD ================= */}
      {subTab === 'dashboard' && (
        <div className="space-y-5">
          {/* Live KPI Cards Strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <MetricCard
              label="Total Scoped Plans"
              value={kpis.allPlansCount}
              detail={`Active ${kpis.activeCount} · Approved ${kpis.approvedCount}`}
              tone="navy"
            />
            <MetricCard
              label="Draft & Pending Review"
              value={kpis.draftCount + kpis.pendingReviewCount}
              detail={`Review ${kpis.pendingReviewCount} · Returned ${kpis.returnedCount}`}
              tone="warning"
            />
            <MetricCard
              label="Avg Physical Progress"
              value={kpis.avgPhysicalPct !== null ? `${kpis.avgPhysicalPct}%` : 'Unavailable'}
              detail={`On-track ${kpis.onTrackCount} · Delayed ${kpis.delayedCount}`}
              tone="green"
            />
            <MetricCard
              label="Financial Utilization"
              value={kpis.financialUtilPct !== null ? `${kpis.financialUtilPct}%` : 'Unavailable'}
              detail={
                kpis.unrecordedExpenditureCount > 0
                  ? `${kpis.unrecordedExpenditureCount} ledger pending`
                  : 'Ledgers synced'
              }
            />
            <MetricCard
              label="Open Work Tasks"
              value={kpis.openTasks}
              detail={`Overdue ${kpis.overdueTasks} · Indicators ${kpis.indicatorsTotal}`}
            />
            <MetricCard
              label="Corrective Actions"
              value={kpis.openCorrective}
              detail={`Closed ${kpis.closedCount} plans`}
              tone="danger"
            />
          </div>

          {/* 14-Filter Control Bar */}
          <Card className="space-y-3">
            <SectionHeader title="Planning Portfolio Filters" subtitle="Filter across hierarchy, calendar cycles, departments, jurisdictions, and implementation status" />
            <CascadingLocationSelector
              locations={state.locations}
              value={fLocationId}
              onChange={(sel) => setFLocationId(sel.effectiveLocationId)}
              allowAllAtAnyLevel
              compact
            />
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
              <StandardSelect aria-label="Filter by plan level" value={fLevel} onChange={(e) => setFLevel(e.target.value as 'ALL' | PlanScopeLevel)}>
                <option value="ALL">All Plan Levels</option>
                <option value="STRATEGIC">Strategic</option>
                <option value="ANNUAL">Annual</option>
                <option value="QUARTERLY">Quarterly</option>
                <option value="MONTHLY">Monthly</option>
                <option value="WEEKLY">Weekly</option>
              </StandardSelect>
              <StandardSelect aria-label="Filter by Gregorian year" value={fGregYear} onChange={(e) => setFGregYear(e.target.value)}>
                <option value="ALL">All Gregorian Years</option>
                <option value="2025">2025</option>
                <option value="2026">2026</option>
                <option value="2027">2027</option>
              </StandardSelect>
              <StandardSelect aria-label="Filter by Ethiopian Fiscal Year" value={fEfyYear} onChange={(e) => setFEfyYear(e.target.value)}>
                <option value="ALL">All EFY Cycles</option>
                <option value="EFY 2018">EFY 2018</option>
                <option value="EFY 2019">EFY 2019</option>
              </StandardSelect>
              <StandardSelect aria-label="Filter by quarter" value={fQuarter} onChange={(e) => setFQuarter(e.target.value)}>
                <option value="ALL">All Quarters</option>
                <option value="Q1">Q1</option>
                <option value="Q2">Q2</option>
                <option value="Q3">Q3</option>
                <option value="Q4">Q4</option>
              </StandardSelect>
              <StandardSelect aria-label="Filter by month" value={fMonth} onChange={(e) => setFMonth(e.target.value)}>
                <option value="ALL">All Months</option>
                {Array.from(new Set(scopedMonthlyPlans.map((m) => m.monthLabel))).map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </StandardSelect>
              <StandardSelect aria-label="Filter by department" value={fDept} onChange={(e) => setFDept(e.target.value)}>
                <option value="ALL">All 18 Departments</option>
                {DEPARTMENT_PLANNING_CONFIGS.map((d) => (
                  <option key={d.code} value={d.code}>{d.code} — {d.name}</option>
                ))}
              </StandardSelect>
              <StandardSelect aria-label="Filter by lifecycle status" value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
                <option value="ALL">All Lifecycle Statuses</option>
                {LIFECYCLE_STAGES.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </StandardSelect>
              <StandardSelect aria-label="Filter by responsible officer" value={fOfficerId} onChange={(e) => setFOfficerId(e.target.value)}>
                <option value="ALL">All Officers</option>
                {state.users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </StandardSelect>
              <StandardSelect aria-label="Filter by module" value={fModule} onChange={(e) => setFModule(e.target.value)}>
                <option value="ALL">All Modules</option>
                {(Object.keys(MODULE_METADATA) as ModuleCode[]).map((m) => (
                  <option key={m} value={m}>{m} · {MODULE_METADATA[m].shortName}</option>
                ))}
              </StandardSelect>
              <StandardSelect aria-label="Filter by priority" value={fPriority} onChange={(e) => setFPriority(e.target.value)}>
                <option value="ALL">All Priorities</option>
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </StandardSelect>
              <StandardSelect aria-label="Filter by minimum progress" value={String(fMinProgress)} onChange={(e) => setFMinProgress(Number(e.target.value))}>
                <option value="0">Progress: Any %</option>
                <option value="50">Progress &gt;= 50%</option>
                <option value="80">Progress &gt;= 80%</option>
              </StandardSelect>
              <StandardInput
                type="search"
                aria-label="Search plan code or title"
                value={fSearch}
                onChange={(e) => setFSearch(e.target.value)}
                placeholder="Search plan code or title..."
              />
            </div>
          </Card>

          {/* Chart & Departmental Breakdown */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold text-[#0F2942]">
                <TrendingUp className="h-4 w-4 text-[#15803D]" aria-hidden="true" />
                <span>Quarterly Plan Target vs Actual Execution</span>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={quarterlyChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="Planned" fill="#0F2942" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Actual" fill="#15803D" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <DataTableContainer
              title="Departmental Planning & Corrective Load"
              subtitle="Active scoped plans, allocated budget, and open corrective actions by department"
              toolbar={<Layers className="h-4 w-4 text-[#15803D]" aria-hidden="true" />}
            >
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Department</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Active Plans</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Budget (ETB)</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Open CA</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {departmentSummary.map((d) => (
                    <tr key={d.dept} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-[#0F2942]">{d.dept}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{d.plans}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{d.budgetEtb.toLocaleString()}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{d.openCa}</td>
                    </tr>
                  ))}
                  {departmentSummary.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        No plans match current dashboard filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </DataTableContainer>
          </div>

          {/* Unified Plan Portfolio Table */}
          <DataTableContainer
            title={`Filtered Institutional Plan Portfolio (${unifiedPlans.length})`}
            subtitle="Consolidated view across Strategic, Annual, Quarterly, Monthly, and Weekly plan horizons"
          >
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Level</th>
                  <th className="px-3 py-2.5 font-semibold">Code</th>
                  <th className="px-3 py-2.5 font-semibold">Title</th>
                  <th className="px-3 py-2.5 font-semibold">Location</th>
                  <th className="px-3 py-2.5 font-semibold">Period / EFY</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Target / Actual</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Progress</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Lifecycle Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {unifiedPlans.map((p) => (
                  <tr key={`${p.level}-${p.id}`} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-semibold text-slate-600">{p.level}</td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-[#15803D]">{p.code}</td>
                    <td className="px-3 py-2.5 font-medium text-[#0F2942]">{p.title}</td>
                    <td className="px-3 py-2.5">{locMap.get(p.locationId)?.name || p.locationId}</td>
                    <td className="px-3 py-2.5 text-slate-600">{p.fiscalYear} · {p.efy}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {p.actual !== null ? p.actual.toLocaleString() : '—'} / {p.target !== null ? p.target.toLocaleString() : '—'} {p.unit}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                      {p.progressPct !== null ? `${p.progressPct}%` : 'Unavailable'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <StatusBadge status={p.status} />
                    </td>
                  </tr>
                ))}
                {unifiedPlans.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No plans match active filters. Reset filters or create a new plan.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      )}

      {/* ================= 3.2 STRATEGIC PLANNING ================= */}
      {subTab === 'strategic' && (
        <div className="space-y-4">
          <SectionHeader
            title={`Multi-Year Strategic Plans (${scopedStrategicPlans.length})`}
            subtitle="Regional agricultural mandate, multi-year objectives, outcomes, and annual plan traceability"
            actions={
              hasPlanningReportingPermission(currentUser, 'create_plan') ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowStrategicForm((v) => !v)}
                >
                  New Strategic Plan
                </Button>
              ) : undefined
            }
          />

          {showStrategicForm && (
            <Card className="space-y-4">
              <SectionHeader title="Create Strategic Plan" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <FormField label="Plan Code" required>
                  <StandardInput
                    type="text"
                    placeholder="e.g. STR-OR-2026-30"
                    value={strDraft.planCode}
                    onChange={(e) => setStrDraft({ ...strDraft, planCode: e.target.value })}
                  />
                </FormField>
                <FormField label="Strategic Plan Title" required className="sm:col-span-2">
                  <StandardInput
                    type="text"
                    placeholder="Enter strategic plan title"
                    value={strDraft.title}
                    onChange={(e) => setStrDraft({ ...strDraft, title: e.target.value })}
                  />
                </FormField>
                <FormField label="Ethiopian Horizon">
                  <StandardInput
                    type="text"
                    placeholder="e.g. EFY 2018-2022"
                    value={strDraft.ethiopianHorizonLabel}
                    onChange={(e) => setStrDraft({ ...strDraft, ethiopianHorizonLabel: e.target.value })}
                  />
                </FormField>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="Institutional Vision" required>
                  <StandardTextarea
                    rows={2}
                    placeholder="Institutional Vision"
                    value={strDraft.vision}
                    onChange={(e) => setStrDraft({ ...strDraft, vision: e.target.value })}
                  />
                </FormField>
                <FormField label="Institutional Mission" required>
                  <StandardTextarea
                    rows={2}
                    placeholder="Institutional Mission"
                    value={strDraft.mission}
                    onChange={(e) => setStrDraft({ ...strDraft, mission: e.target.value })}
                  />
                </FormField>
              </div>
              <CascadingLocationSelector
                locations={state.locations}
                value={strDraft.locationId}
                onChange={(sel) => setStrDraft({ ...strDraft, locationId: sel.effectiveLocationId })}
                compact
              />
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <Button variant="outline" size="sm" onClick={() => setShowStrategicForm(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={async () => {
                    const candidate: StrategicPlan = { ...strDraft, id: `str-${Date.now()}`, updatedAt: Date.now() };
                    const val = validateStrategicPlan(candidate, state.strategicPlans);
                    if (!val.valid) {
                      setFeedback({ type: 'err', text: val.errors.join(' ') });
                      return;
                    }
                    const saveRes = await onSaveStrategicPlan(candidate, true);
                    if (saveRes && saveRes.ok === false) {
                      setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Strategic plan draft preserved.' });
                      return;
                    }
                    setShowStrategicForm(false);
                    setFeedback({ type: 'ok', text: `Created Strategic Plan ${candidate.planCode}.` });
                  }}
                >
                  Save Strategic Plan
                </Button>
              </div>
            </Card>
          )}

          {scopedStrategicPlans.map((sp) => {
            const linkedAnnual = scopedAnnualPlans.filter((a) => a.strategicPlanId === sp.id);
            return (
              <Card key={sp.id} className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <div className="text-xs font-mono font-semibold text-[#15803D]">
                      {sp.planCode} · {sp.horizonStartYear}–{sp.horizonEndYear} ({sp.ethiopianHorizonLabel}) · v{sp.versionNumber}
                    </div>
                    <h3 className="text-base font-bold text-[#0F2942] mt-0.5">{sp.title}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{sp.department} · {locMap.get(sp.locationId)?.name || sp.locationId}</span>
                      <StatusBadge status={sp.status} />
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<History className="h-3.5 w-3.5" />}
                    onClick={() => setSelectedPlanRevisions({ title: sp.title, revisions: sp.revisions, approvals: sp.approvals })}
                  >
                    History ({sp.approvals.length})
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="font-bold text-[#0F2942]">Vision</div>
                    <p className="text-slate-600 mt-1">{sp.vision}</p>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="font-bold text-[#0F2942]">Mission</div>
                    <p className="text-slate-600 mt-1">{sp.mission}</p>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-bold text-[#0F2942]">Objectives → Outcomes → Multi-Year Interventions</div>
                  {sp.objectives.map((obj) => (
                    <div key={obj.id} className="rounded-lg border border-slate-200 p-3 text-xs space-y-2">
                      <div className="font-bold text-[#0F2942]">{obj.code}: {obj.title}</div>
                      <div className="text-slate-600">{obj.description}</div>
                      {obj.outcomes.map((out) => (
                        <div key={out.id} className="ml-3 border-l-2 border-[#15803D] pl-3 space-y-1">
                          <div className="font-semibold text-emerald-800">
                            {out.code}: {out.title} (Baseline: {out.baselineValue ?? '—'} → Target: {out.targetValue ?? '—'} {out.unit})
                          </div>
                          {out.interventions.map((inv) => (
                            <div key={inv.id} className="text-[11px] text-slate-600">
                              <span className="font-mono font-semibold">{inv.code}</span> [{inv.module}] {inv.title} — Multi-year:{' '}
                              {inv.multiYearTargets.map((mt) => `${mt.yearLabel}: ${mt.targetValue ?? '—'} ${mt.unit}`).join(' · ')}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                  <div>
                    <div className="font-bold text-[#0F2942] mb-1">Risks & Mitigation ({sp.risksAndMitigation.length})</div>
                    {sp.risksAndMitigation.map((r) => (
                      <div key={r.id} className="border-b border-slate-100 py-1.5">
                        <span className="font-semibold text-amber-800">[{r.severity}]</span> {r.risk}
                        <div className="text-slate-500">Mitigation: {r.mitigation}</div>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div className="font-bold text-[#0F2942] mb-1">Traceability to Annual Plans ({linkedAnnual.length})</div>
                    {linkedAnnual.map((a) => (
                      <div key={a.id} className="border-b border-slate-100 py-1.5 flex items-center justify-between gap-2">
                        <span><strong className="font-mono">{a.planCode}</strong> — {a.title}</span>
                        <StatusBadge status={a.status} />
                      </div>
                    ))}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* ================= 3.3 ANNUAL OPERATIONAL PLANNING ================= */}
      {subTab === 'annual' && (
        <div className="space-y-4">
          <SectionHeader
            title="Annual Operational Plans & Quarterly Reconciliation"
            subtitle="Linked to strategic objectives with equal-split or manual quarterly distribution"
            actions={
              hasPlanningReportingPermission(currentUser, 'create_plan') ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowAnnualForm((v) => !v)}
                >
                  New Annual Plan
                </Button>
              ) : undefined
            }
          />

          {showAnnualForm && (
            <Card className="space-y-4">
              <SectionHeader title="Create Annual Operational Plan" />
              <CanonicalActivitySelector
                departmentCode={annDraft.departmentCode}
                canonicalActivityId={annDraft.canonicalActivityId}
                subactivityId={annDraft.subactivityId}
                onChangeDepartment={(code, name, orgUnitId, primaryModule) =>
                  setAnnDraft((prev) => ({
                    ...prev,
                    departmentCode: code || undefined,
                    department: name || prev.department,
                    orgUnitId: orgUnitId || prev.orgUnitId,
                    module: (primaryModule as ModuleCode) || prev.module,
                    canonicalActivityId: undefined,
                    subactivityId: undefined,
                  }))
                }
                onSelectPrefill={(prefill) =>
                  setAnnDraft((prev) => ({
                    ...prev,
                    departmentCode: prefill.departmentCode,
                    department: prefill.departmentName,
                    orgUnitId: prefill.orgUnitId,
                    module: prefill.module,
                    canonicalActivityId: prefill.canonicalActivityId,
                    subactivityId: prefill.subactivityId,
                    title: prev.title.trim() ? prev.title : prefill.title,
                    targetUnit: prefill.targetUnit,
                    measurementUnitSourceStatus: prefill.measurementUnitSourceStatus,
                    historicalTargetRef: prefill.historicalTargetRef,
                    historicalTargetMarker: prefill.historicalTargetMarker,
                    isNonNumericHistoricalRef: prefill.isNonNumericHistoricalRef,
                    notes: prefill.notes || prev.notes,
                  }))
                }
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <FormField label="Plan Code" required>
                  <StandardInput
                    type="text"
                    placeholder="e.g. AOP-2026-IRR"
                    value={annDraft.planCode}
                    onChange={(e) => setAnnDraft({ ...annDraft, planCode: e.target.value })}
                  />
                </FormField>
                <FormField label="Annual Plan Title" required className="sm:col-span-2">
                  <StandardInput
                    type="text"
                    placeholder="Annual Plan Title"
                    value={annDraft.title}
                    onChange={(e) => setAnnDraft({ ...annDraft, title: e.target.value })}
                  />
                </FormField>
                <FormField label="Ethiopian Fiscal Year" required>
                  <StandardInput
                    type="text"
                    placeholder="e.g. EFY 2018/2019"
                    value={annDraft.ethiopianFiscalYear}
                    onChange={(e) => setAnnDraft({ ...annDraft, ethiopianFiscalYear: e.target.value })}
                  />
                </FormField>
                <FormField label="Linked Strategic Plan">
                  <StandardSelect
                    value={annDraft.strategicPlanId || ''}
                    onChange={(e) => setAnnDraft({ ...annDraft, strategicPlanId: e.target.value })}
                  >
                    <option value="">Link Strategic Plan...</option>
                    {scopedStrategicPlans.map((s) => (
                      <option key={s.id} value={s.id}>{s.planCode}</option>
                    ))}
                  </StandardSelect>
                </FormField>
                <FormField label="Annual Target Total (Blank != 0)">
                  <StandardInput
                    type="number"
                    placeholder="Leave blank or enter target"
                    value={annDraft.annualTargetTotal ?? ''}
                    onChange={(e) => setAnnDraft({ ...annDraft, annualTargetTotal: e.target.value === '' ? null : Number(e.target.value) })}
                  />
                </FormField>
                <FormField label="Measurement Unit">
                  <StandardInput
                    type="text"
                    placeholder="e.g. ha / lakk / Kuntaala"
                    value={annDraft.targetUnit}
                    onChange={(e) => setAnnDraft({ ...annDraft, targetUnit: e.target.value })}
                  />
                </FormField>
                <FormField label="Total Budget (ETB)">
                  <StandardInput
                    type="number"
                    placeholder="Total Budget (ETB)"
                    value={annDraft.totalBudgetEtb ?? ''}
                    onChange={(e) => setAnnDraft({ ...annDraft, totalBudgetEtb: e.target.value === '' ? null : Number(e.target.value) })}
                  />
                </FormField>
              </div>
              <CascadingLocationSelector
                locations={state.locations}
                value={annDraft.locationId}
                onChange={(sel) => setAnnDraft({ ...annDraft, locationId: sel.effectiveLocationId })}
                compact
              />
              <div>
                <button
                  type="button"
                  onClick={() => setShowAnnualExtended((v) => !v)}
                  className="text-xs font-semibold text-[#15803D] hover:underline"
                >
                  {showAnnualExtended ? 'Hide Institutional Metadata, Budget Ref & Notes' : '+ Expand Institutional Metadata, Budget Ref & Notes'}
                </button>
              </div>
              {showAnnualExtended && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <FormField label="Budget / Gulantaa Ref Code">
                    <StandardInput
                      type="text"
                      placeholder="e.g. 6213-TREASURY"
                      value={annDraft.budgetReferenceCode || ''}
                      onChange={(e) => setAnnDraft({ ...annDraft, budgetReferenceCode: e.target.value })}
                    />
                  </FormField>
                  <FormField label="Budget Source">
                    <StandardInput
                      type="text"
                      placeholder="e.g. Oromia Regional Treasury"
                      value={annDraft.budgetSource}
                      onChange={(e) => setAnnDraft({ ...annDraft, budgetSource: e.target.value })}
                    />
                  </FormField>
                  <FormField label="Responsible Expert / Officer">
                    <StandardSelect
                      value={annDraft.responsibleOfficerId || currentUser.id}
                      onChange={(e) => setAnnDraft({ ...annDraft, responsibleOfficerId: e.target.value })}
                    >
                      {state.users.map((u) => (
                        <option key={u.id} value={u.id}>{u.name} ({u.roleCode})</option>
                      ))}
                    </StandardSelect>
                  </FormField>
                  <FormField label="Institutional Notes & Justification" className="sm:col-span-3">
                    <StandardInput
                      type="text"
                      placeholder="Assumptions, carryover context, or unit confirmation reference..."
                      value={annDraft.notes || ''}
                      onChange={(e) => setAnnDraft({ ...annDraft, notes: e.target.value })}
                    />
                  </FormField>
                </div>
              )}
              <FormField label="Summary & Operational Assumptions">
                <StandardTextarea
                  rows={2}
                  placeholder="Summary & operational assumptions..."
                  value={annDraft.summary}
                  onChange={(e) => setAnnDraft({ ...annDraft, summary: e.target.value })}
                />
              </FormField>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <Button variant="outline" size="sm" onClick={() => setShowAnnualForm(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={async () => {
                    const candidate: AnnualPlan = { ...annDraft, id: `ann-${Date.now()}`, updatedAt: Date.now() };
                    const val = validateAnnualPlan(candidate, state.annualPlans);
                    if (!val.valid) {
                      setFeedback({ type: 'err', text: val.errors.join(' ') });
                      return;
                    }
                    const saveRes = await onSaveAnnualPlan(candidate, true);
                    if (saveRes && saveRes.ok === false) {
                      setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Annual plan draft preserved.' });
                      return;
                    }
                    setShowAnnualForm(false);
                    setFeedback({
                      type: 'ok',
                      text: val.warnings.length > 0
                        ? `Created Annual Plan ${candidate.planCode}. Advisory: ${val.warnings[0]}`
                        : `Created Annual Plan ${candidate.planCode}.`,
                    });
                  }}
                >
                  Save Annual Plan
                </Button>
              </div>
            </Card>
          )}

          {scopedAnnualPlans.map((ann) => {
            const rec = reconcileQuarterlyToAnnual(ann, scopedQuarterlyPlans);
            return (
              <Card key={ann.id} className="space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="font-mono font-semibold text-[#15803D]">
                      {ann.planCode} · {ann.fiscalYearLabel} ({ann.ethiopianFiscalYear}) · {ann.module} · v{ann.versionNumber}
                    </div>
                    <h3 className="text-base font-bold text-[#0F2942] mt-0.5">{ann.title}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-slate-500">
                      <span>{ann.departmentCode ? `${ann.departmentCode} · ` : ''}{ann.department} · {locMap.get(ann.locationId)?.name || ann.locationId}</span>
                      {ann.canonicalActivityId && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-[#0F2942]">
                          {ann.subactivityId ? `${ann.canonicalActivityId} → ${ann.subactivityId}` : ann.canonicalActivityId}
                        </span>
                      )}
                      <StatusBadge status={ann.status} />
                      {isPlanImmutableStatus(ann.status) && (
                        <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          Immutable Historical Plan
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {rec.linkedQuartersCount === 0 && hasPlanningReportingPermission(currentUser, 'create_plan') && (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<GitBranch className="h-3.5 w-3.5" />}
                        onClick={() => handleEqualQuarterSplit(ann)}
                      >
                        Equal-Split Q1–Q4
                      </Button>
                    )}
                    {isPlanImmutableStatus(ann.status) && hasPlanningReportingPermission(currentUser, 'create_plan') && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          const draft = createRevisionDraftFromApprovedPlan(ann, currentUser, transitionComment || 'Revision draft from approved historical plan');
                          const saveRes = await onSaveAnnualPlan(draft, true);
                          if (saveRes && saveRes.ok === false) {
                            setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Revision draft was not created.' });
                            return;
                          }
                          setFeedback({ type: 'ok', text: `Created mutable Revision Draft ${draft.planCode} linked to historical ${ann.planCode}.` });
                        }}
                      >
                        New Revision Draft
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      icon={<History className="h-3.5 w-3.5" />}
                      onClick={() => setSelectedPlanRevisions({ title: ann.title, revisions: ann.revisions, approvals: ann.approvals })}
                    >
                      History
                    </Button>
                  </div>
                </div>
                <p className="text-slate-600">{ann.summary}</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div>
                    <div className="text-slate-500">Annual Target</div>
                    <div className="font-mono font-bold text-[#0F2942] tabular-nums">
                      {ann.annualTargetTotal?.toLocaleString() ?? '—'} {ann.targetUnit}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Quarterly Sum ({rec.linkedQuartersCount} Qtrs)</div>
                    <div className="font-mono font-bold text-[#0F2942] tabular-nums">
                      {rec.sumQuarterlyTarget.toLocaleString()} {ann.targetUnit}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Target Reconciliation</div>
                    <div className={`font-mono font-bold tabular-nums ${rec.isReconciled ? 'text-[#15803D]' : 'text-amber-700'}`}>
                      {rec.isReconciled ? 'Reconciled (0 variance)' : `Variance: ${rec.targetVariance}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Annual Budget</div>
                    <div className="font-mono font-bold text-[#0F2942] tabular-nums">
                      {ann.totalBudgetEtb !== null ? `${ann.totalBudgetEtb.toLocaleString()} ETB` : 'Unavailable'}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* ================= 3.4 & 3.5 QUARTERLY & MONTHLY PLANS ================= */}
      {subTab === 'quarterly_monthly' && (
        <div className="space-y-5">
          {/* Quarterly Plans */}
          <DataTableContainer
            title="Quarterly Operational Plans (Q1–Q4)"
            subtitle="Derived from Annual Operational Plans with manual or equal-split targets."
            toolbar={
              hasPlanningReportingPermission(currentUser, 'create_plan') ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowQuarterlyForm((v) => !v)}
                >
                  Add Quarterly Plan
                </Button>
              ) : undefined
            }
          >
            {showQuarterlyForm && (
              <div className="border-b border-slate-200 bg-slate-50 p-4 space-y-3">
                <CanonicalActivitySelector
                  compact
                  departmentCode={qtrDraft.departmentCode}
                  canonicalActivityId={qtrDraft.canonicalActivityId}
                  subactivityId={qtrDraft.subactivityId}
                  onChangeDepartment={(code, name, orgUnitId, primaryModule) =>
                    setQtrDraft((prev) => ({
                      ...prev,
                      departmentCode: code || undefined,
                      department: name || prev.department,
                      orgUnitId: orgUnitId || prev.orgUnitId,
                      module: (primaryModule as ModuleCode) || prev.module,
                    }))
                  }
                  onSelectPrefill={(prefill) =>
                    setQtrDraft((prev) => ({
                      ...prev,
                      departmentCode: prefill.departmentCode,
                      department: prefill.departmentName,
                      orgUnitId: prefill.orgUnitId,
                      module: prefill.module,
                      canonicalActivityId: prefill.canonicalActivityId,
                      subactivityId: prefill.subactivityId,
                      title: prev.title.trim() ? prev.title : prefill.title,
                      targetUnit: prefill.targetUnit,
                      measurementUnitSourceStatus: prefill.measurementUnitSourceStatus,
                    }))
                  }
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <StandardInput type="text" placeholder="Code *" value={qtrDraft.planCode} onChange={(e) => setQtrDraft({ ...qtrDraft, planCode: e.target.value })} />
                  <StandardInput type="text" placeholder="Title *" value={qtrDraft.title} onChange={(e) => setQtrDraft({ ...qtrDraft, title: e.target.value })} className="sm:col-span-2" />
                  <StandardSelect value={qtrDraft.quarter} onChange={(e) => setQtrDraft({ ...qtrDraft, quarter: e.target.value as QuarterlyPlan['quarter'] })}>
                    <option value="Q1">Q1</option>
                    <option value="Q2">Q2</option>
                    <option value="Q3">Q3</option>
                    <option value="Q4">Q4</option>
                  </StandardSelect>
                  <StandardSelect value={qtrDraft.annualPlanId} onChange={(e) => setQtrDraft({ ...qtrDraft, annualPlanId: e.target.value })}>
                    {scopedAnnualPlans.map((a) => (
                      <option key={a.id} value={a.id}>{a.planCode} — {a.title}</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="number" placeholder="Target" value={qtrDraft.quarterlyTarget ?? ''} onChange={(e) => setQtrDraft({ ...qtrDraft, quarterlyTarget: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="number" placeholder="Actual" value={qtrDraft.quarterlyActual ?? ''} onChange={(e) => setQtrDraft({ ...qtrDraft, quarterlyActual: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="number" placeholder="Budget (ETB)" value={qtrDraft.allocatedBudgetEtb ?? ''} onChange={(e) => setQtrDraft({ ...qtrDraft, allocatedBudgetEtb: e.target.value === '' ? null : Number(e.target.value) })} />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowQuarterlyForm(false)}>Cancel</Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const candidate: QuarterlyPlan = { ...qtrDraft, id: `qtr-${Date.now()}`, updatedAt: Date.now() };
                      const val = validateQuarterlyPlan(candidate, state.quarterlyPlans);
                      if (!val.valid) {
                        setFeedback({ type: 'err', text: val.errors.join(' ') });
                        return;
                      }
                      const saveRes = await onSaveQuarterlyPlan(candidate, true);
                      if (saveRes && saveRes.ok === false) {
                        setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Quarterly plan draft preserved.' });
                        return;
                      }
                      setShowQuarterlyForm(false);
                      setFeedback({ type: 'ok', text: `Saved Quarterly Plan ${candidate.planCode}.` });
                    }}
                  >
                    Save Quarterly Plan
                  </Button>
                </div>
              </div>
            )}

            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Code</th>
                  <th className="px-3 py-2.5 font-semibold">Quarter / EFY</th>
                  <th className="px-3 py-2.5 font-semibold">Title</th>
                  <th className="px-3 py-2.5 font-semibold">Location</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Target / Actual</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Method</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedQuarterlyPlans.map((q) => {
                  const monRec = reconcileMonthlyToQuarterly(q, scopedMonthlyPlans);
                  return (
                    <tr key={q.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#15803D]">{q.planCode}</td>
                      <td className="px-3 py-2.5">{q.quarter} · {q.ethiopianQuarterLabel}</td>
                      <td className="px-3 py-2.5 font-medium text-[#0F2942]">
                        <div>{q.title}</div>
                        {monRec.childCount > 0 && (
                          <div className={`text-[10px] font-mono ${monRec.isReconciled ? 'text-[#15803D]' : 'text-amber-700'}`}>
                            Months ({monRec.childCount}): {monRec.isReconciled ? 'Reconciled' : `Var ${monRec.targetVariance}`}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">{locMap.get(q.locationId)?.name || q.locationId}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {q.quarterlyActual ?? '—'} / {q.quarterlyTarget ?? '—'} {q.targetUnit}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-500">{q.allocationMethod}</td>
                      <td className="px-4 py-2.5 text-right">
                        <StatusBadge status={q.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>

          {/* Monthly Plans */}
          <DataTableContainer
            title="Monthly Operational Plans"
            subtitle="Linked to Quarterly Plans with Ethiopian & Gregorian calendar labels."
            toolbar={
              hasPlanningReportingPermission(currentUser, 'create_plan') ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowMonthlyForm((v) => !v)}
                >
                  Add Monthly Plan
                </Button>
              ) : undefined
            }
          >
            {showMonthlyForm && (
              <div className="border-b border-slate-200 bg-slate-50 p-4 space-y-3">
                <CanonicalActivitySelector
                  compact
                  departmentCode={monDraft.departmentCode}
                  canonicalActivityId={monDraft.canonicalActivityId}
                  subactivityId={monDraft.subactivityId}
                  onChangeDepartment={(code, name, orgUnitId, primaryModule) =>
                    setMonDraft((prev) => ({
                      ...prev,
                      departmentCode: code || undefined,
                      department: name || prev.department,
                      orgUnitId: orgUnitId || prev.orgUnitId,
                      module: (primaryModule as ModuleCode) || prev.module,
                    }))
                  }
                  onSelectPrefill={(prefill) =>
                    setMonDraft((prev) => ({
                      ...prev,
                      departmentCode: prefill.departmentCode,
                      department: prefill.departmentName,
                      orgUnitId: prefill.orgUnitId,
                      module: prefill.module,
                      canonicalActivityId: prefill.canonicalActivityId,
                      subactivityId: prefill.subactivityId,
                      title: prev.title.trim() ? prev.title : prefill.title,
                      targetUnit: prefill.targetUnit,
                      measurementUnitSourceStatus: prefill.measurementUnitSourceStatus,
                    }))
                  }
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <StandardInput type="text" placeholder="Plan Code *" value={monDraft.planCode} onChange={(e) => setMonDraft({ ...monDraft, planCode: e.target.value })} />
                  <StandardInput type="text" placeholder="Monthly Title *" value={monDraft.title} onChange={(e) => setMonDraft({ ...monDraft, title: e.target.value })} className="sm:col-span-2" />
                  <StandardInput type="text" placeholder="Month (YYYY-MM)" value={monDraft.monthLabel} onChange={(e) => setMonDraft({ ...monDraft, monthLabel: e.target.value })} />
                  <StandardInput type="text" placeholder="Ethiopian Month" value={monDraft.ethiopianMonthLabel} onChange={(e) => setMonDraft({ ...monDraft, ethiopianMonthLabel: e.target.value })} />
                  <StandardSelect value={monDraft.quarterlyPlanId} onChange={(e) => setMonDraft({ ...monDraft, quarterlyPlanId: e.target.value })}>
                    {scopedQuarterlyPlans.map((q) => (
                      <option key={q.id} value={q.id}>{q.planCode} ({q.quarter})</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="number" placeholder="Monthly Target" value={monDraft.monthlyTarget ?? ''} onChange={(e) => setMonDraft({ ...monDraft, monthlyTarget: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="text" placeholder="Unit" value={monDraft.targetUnit} onChange={(e) => setMonDraft({ ...monDraft, targetUnit: e.target.value })} />
                  <StandardInput type="text" placeholder="Responsible Unit" value={monDraft.responsibleUnit} onChange={(e) => setMonDraft({ ...monDraft, responsibleUnit: e.target.value })} />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowMonthlyForm(false)}>Cancel</Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={async () => {
                      const candidate: MonthlyPlan = { ...monDraft, id: `mon-${Date.now()}`, updatedAt: Date.now() };
                      const val = validateMonthlyPlan(candidate, state.monthlyPlans);
                      if (!val.valid) {
                        setFeedback({ type: 'err', text: val.errors.join(' ') });
                        return;
                      }
                      const saveRes = await onSaveMonthlyPlan(candidate, true);
                      if (saveRes && saveRes.ok === false) {
                        setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Monthly plan draft preserved.' });
                        return;
                      }
                      setShowMonthlyForm(false);
                      setFeedback({ type: 'ok', text: `Created Monthly Plan ${candidate.planCode}.` });
                    }}
                  >
                    Save Monthly Plan
                  </Button>
                </div>
              </div>
            )}

            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Code</th>
                  <th className="px-3 py-2.5 font-semibold">Month / Ethiopian</th>
                  <th className="px-3 py-2.5 font-semibold">Title</th>
                  <th className="px-3 py-2.5 font-semibold">Responsible Unit</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Target / Actual</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedMonthlyPlans.map((m) => {
                  const wkRec = reconcileWeeklyToMonthly(m, scopedWeeklyPlans);
                  return (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#15803D]">{m.planCode}</td>
                      <td className="px-3 py-2.5">{m.monthLabel} · {m.ethiopianMonthLabel}</td>
                      <td className="px-3 py-2.5 font-medium text-[#0F2942]">
                        <div>{m.title}</div>
                        {wkRec.childCount > 0 && (
                          <div className={`text-[10px] font-mono ${wkRec.isReconciled ? 'text-[#15803D]' : 'text-amber-700'}`}>
                            Weeks ({wkRec.childCount}): {wkRec.isReconciled ? 'Reconciled' : `Var ${wkRec.targetVariance}`}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">{m.responsibleUnit}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {m.monthlyActual ?? '—'} / {m.monthlyTarget ?? '—'} {m.targetUnit}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <StatusBadge status={m.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      )}

      {/* ================= 3.6 WEEKLY & DAILY WORK PLANNING (4 VIEW MODES) ================= */}
      {subTab === 'weekly_daily' && (
        <div className="space-y-4">
          <Card className="space-y-4">
            <SectionHeader
              title="Weekly & Daily Work Plans & Field Tasks"
              subtitle="Switch between List, Task-Board, Calendar, and Timeline views."
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <StandardTabs<'list' | 'board' | 'calendar' | 'timeline'>
                    activeTab={workViewMode}
                    onChange={setWorkViewMode}
                    ariaLabel="Work view mode"
                    tabs={[
                      { id: 'list', label: 'List' },
                      { id: 'board', label: 'Board' },
                      { id: 'calendar', label: 'Calendar' },
                      { id: 'timeline', label: 'Timeline' },
                    ]}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => setShowTaskForm((v) => !v)}
                  >
                    New Work Task
                  </Button>
                </div>
              }
            />

            {showTaskForm && (
              <Card subtle className="space-y-3">
                <div className="text-xs font-bold text-[#0F2942]">Create Weekly / Daily Work Plan Task</div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StandardInput type="text" placeholder="Task Title *" value={taskDraft.title} onChange={(e) => setTaskDraft({ ...taskDraft, title: e.target.value })} className="sm:col-span-2" />
                  <StandardSelect value={taskDraft.horizon} onChange={(e) => setTaskDraft({ ...taskDraft, horizon: e.target.value as TaskRecord['horizon'] })}>
                    <option value="DAILY">DAILY</option>
                    <option value="WEEKLY">WEEKLY</option>
                    <option value="MONTHLY">MONTHLY</option>
                    <option value="QUARTERLY">QUARTERLY</option>
                    <option value="ANNUAL">ANNUAL</option>
                  </StandardSelect>
                  <StandardInput type="text" placeholder="Activity Category" value={taskDraft.activityCategory || ''} onChange={(e) => setTaskDraft({ ...taskDraft, activityCategory: e.target.value })} />
                  <StandardInput type="text" placeholder="Assigned Team" value={taskDraft.assignedTeam || ''} onChange={(e) => setTaskDraft({ ...taskDraft, assignedTeam: e.target.value })} />
                  <StandardSelect value={taskDraft.assigneeUserId} onChange={(e) => setTaskDraft({ ...taskDraft, assigneeUserId: e.target.value })}>
                    {state.users.map((u) => (
                      <option key={u.id} value={u.id}>{u.name} ({u.roleCode})</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="date" value={taskDraft.dueDate} onChange={(e) => setTaskDraft({ ...taskDraft, dueDate: e.target.value })} />
                  <StandardInput type="text" placeholder="Expected Result" value={taskDraft.expectedResult || ''} onChange={(e) => setTaskDraft({ ...taskDraft, expectedResult: e.target.value })} className="sm:col-span-2" />
                </div>
                <CascadingLocationSelector
                  locations={state.locations}
                  value={taskDraft.locationId}
                  onChange={(sel) => setTaskDraft({ ...taskDraft, locationId: sel.effectiveLocationId })}
                  compact
                />
                <StandardTextarea rows={2} placeholder="Task execution details..." value={taskDraft.description} onChange={(e) => setTaskDraft({ ...taskDraft, description: e.target.value })} />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowTaskForm(false)}>Cancel</Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={async () => {
                      if (taskDraft.title.trim().length < 3) {
                        setFeedback({ type: 'err', text: 'Task title must be at least 3 characters.' });
                        return;
                      }
                      const saveRes = await onSaveTask(
                        { ...taskDraft, id: `tsk-${Date.now()}`, updatedAt: Date.now() },
                        true
                      );
                      if (saveRes && saveRes.ok === false) {
                        setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Task draft preserved.' });
                        return;
                      }
                      setShowTaskForm(false);
                      setFeedback({ type: 'ok', text: `Created ${taskDraft.horizon} task "${taskDraft.title}".` });
                    }}
                  >
                    Create Task
                  </Button>
                </div>
              </Card>
            )}

            {/* Weekly Plans Strip + Creation Form */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-[#0F2942]">
                  Active Weekly Plans ({scopedWeeklyPlans.length})
                  {fullHierarchyRecon.mismatchCount > 0 && (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      {fullHierarchyRecon.mismatchCount} hierarchy target variance(s)
                    </span>
                  )}
                </div>
                {hasPlanningReportingPermission(currentUser, 'create_plan') && (
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => setShowWeeklyForm((v) => !v)}
                  >
                    New Weekly Plan
                  </Button>
                )}
              </div>

              {showWeeklyForm && (
                <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2.5">
                  <CanonicalActivitySelector
                    compact
                    departmentCode={wkDraft.departmentCode}
                    canonicalActivityId={wkDraft.canonicalActivityId}
                    subactivityId={wkDraft.subactivityId}
                    onChangeDepartment={(code, name, orgUnitId, primaryModule) =>
                      setWkDraft((prev) => ({
                        ...prev,
                        departmentCode: code || undefined,
                        department: name || prev.department,
                        orgUnitId: orgUnitId || prev.orgUnitId,
                        module: (primaryModule as ModuleCode) || prev.module,
                      }))
                    }
                    onSelectPrefill={(prefill) =>
                      setWkDraft((prev) => ({
                        ...prev,
                        departmentCode: prefill.departmentCode,
                        department: prefill.departmentName,
                        orgUnitId: prefill.orgUnitId,
                        module: prefill.module,
                        canonicalActivityId: prefill.canonicalActivityId,
                        subactivityId: prefill.subactivityId,
                        title: prev.title.trim() ? prev.title : prefill.title,
                        targetUnit: prefill.targetUnit,
                        measurementUnitSourceStatus: prefill.measurementUnitSourceStatus,
                      }))
                    }
                  />
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                    <StandardInput type="text" placeholder="Weekly Plan Code *" value={wkDraft.planCode} onChange={(e) => setWkDraft({ ...wkDraft, planCode: e.target.value })} />
                    <StandardInput type="text" placeholder="Weekly Plan Title *" value={wkDraft.title} onChange={(e) => setWkDraft({ ...wkDraft, title: e.target.value })} className="sm:col-span-2" />
                    <StandardSelect value={wkDraft.monthlyPlanId} onChange={(e) => setWkDraft({ ...wkDraft, monthlyPlanId: e.target.value })}>
                      {scopedMonthlyPlans.map((m) => (
                        <option key={m.id} value={m.id}>{m.planCode} ({m.monthLabel})</option>
                      ))}
                    </StandardSelect>
                    <StandardInput type="date" aria-label="Week start date" value={wkDraft.weekStartDate} onChange={(e) => setWkDraft({ ...wkDraft, weekStartDate: e.target.value })} />
                    <StandardInput type="date" aria-label="Week end date" value={wkDraft.weekEndDate} onChange={(e) => setWkDraft({ ...wkDraft, weekEndDate: e.target.value })} />
                    <StandardInput type="number" placeholder="Weekly Target" value={wkDraft.weeklyTarget ?? ''} onChange={(e) => setWkDraft({ ...wkDraft, weeklyTarget: e.target.value === '' ? null : Number(e.target.value) })} />
                    <StandardSelect value={wkDraft.responsibleOfficerId} onChange={(e) => setWkDraft({ ...wkDraft, responsibleOfficerId: e.target.value })}>
                      {state.users.map((u) => (
                        <option key={u.id} value={u.id}>{u.name} ({u.roleCode})</option>
                      ))}
                    </StandardSelect>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => setShowWeeklyForm(false)}>Cancel</Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={async () => {
                        const candidate: WeeklyPlan = { ...wkDraft, id: `wk-${Date.now()}`, updatedAt: Date.now() };
                        const val = validateWeeklyPlan(candidate, state.weeklyPlans);
                        if (!val.valid) {
                          setFeedback({ type: 'err', text: val.errors.join(' ') });
                          return;
                        }
                        const saveRes = await onSaveWeeklyPlan(candidate, true);
                        if (saveRes && saveRes.ok === false) {
                          setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Weekly plan draft preserved.' });
                          return;
                        }
                        setShowWeeklyForm(false);
                        setFeedback({ type: 'ok', text: `Created Weekly Plan ${candidate.planCode}.` });
                      }}
                    >
                      Save Weekly Plan
                    </Button>
                  </div>
                </div>
              )}

              {scopedWeeklyPlans.map((wp) => (
                <div key={wp.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-1.5 last:border-0">
                  <div>
                    <span className="font-mono font-semibold text-[#15803D]">{wp.planCode}</span> — <strong>{wp.title}</strong> ({wp.weekStartDate} to {wp.weekEndDate})
                  </div>
                  <div className="flex items-center gap-2 font-mono tabular-nums">
                    <span>{wp.weeklyActual ?? '—'} / {wp.weeklyTarget ?? '—'} {wp.targetUnit}</span>
                    <StatusBadge status={wp.status} />
                  </div>
                </div>
              ))}
            </div>

            {/* List View */}
            {workViewMode === 'list' && (
              <div className="divide-y divide-slate-100 text-xs">
                {scopedTasks.map((task) => (
                  <div key={task.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-bold text-[#0F2942]">{task.title}</div>
                      <div className="text-slate-500 mt-0.5">{task.description}</div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        {task.horizon} · {task.module} · {locMap.get(task.locationId)?.name || task.locationId} · Assignee:{' '}
                        {userMap.get(task.assigneeUserId)?.name || task.assigneeUserId} · Due <span className="font-mono">{task.dueDate}</span> · Progress {task.completionPct ?? (task.status === 'COMPLETED' ? 100 : 0)}%
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={task.status} />
                      {task.status === 'OPEN' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onSaveTask({ ...task, status: 'IN_PROGRESS', completionPct: 25, updatedAt: Date.now() }, false)}
                        >
                          Start
                        </Button>
                      )}
                      {(task.status === 'OPEN' || task.status === 'IN_PROGRESS') && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => onSaveTask({ ...task, status: 'SUBMITTED', completionPct: 90, updatedAt: Date.now() }, false)}
                        >
                          Submit
                        </Button>
                      )}
                      {task.status === 'APPROVED' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            const chk = canTransitionTask(currentUser, task, 'COMPLETED');
                            if (!chk.allowed) {
                              setFeedback({ type: 'err', text: chk.reason || 'Blocked' });
                              return;
                            }
                            onSaveTask({ ...task, status: 'COMPLETED', completionPct: 100, updatedAt: Date.now() }, false);
                          }}
                        >
                          Complete
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
                {scopedTasks.length === 0 && (
                  <EmptyState title="No Work Tasks Scheduled" description="Create a daily or weekly field work task above." />
                )}
              </div>
            )}

            {/* Task-Board View */}
            {workViewMode === 'board' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                {(['OPEN', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED'] as TaskRecord['status'][]).map((colStatus) => {
                  const colTasks = scopedTasks.filter((t) =>
                    colStatus === 'APPROVED' ? t.status === 'APPROVED' || t.status === 'COMPLETED' : t.status === colStatus
                  );
                  return (
                    <div key={colStatus} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                        <StatusBadge status={colStatus} />
                        <span className="font-mono text-[11px] font-semibold text-slate-500">{colTasks.length}</span>
                      </div>
                      {colTasks.map((t) => (
                        <div key={t.id} className="rounded-md border border-slate-200 bg-white p-2.5 space-y-1">
                          <div className="font-semibold text-[#0F2942]">{t.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {t.horizon} · Due <span className="font-mono">{t.dueDate}</span>
                          </div>
                          <div className="text-[11px] text-[#15803D] font-semibold">{t.priority}</div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Calendar View */}
            {workViewMode === 'calendar' && (
              <div className="space-y-2 text-xs">
                {Array.from(new Set(scopedTasks.map((t) => t.dueDate))).sort().map((dateKey) => (
                  <div key={dateKey} className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-start gap-4">
                    <div className="w-28 shrink-0 font-mono font-bold text-[#0F2942] flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-[#15803D]" aria-hidden="true" /> {dateKey}
                    </div>
                    <div className="flex-1 space-y-1.5">
                      {scopedTasks.filter((t) => t.dueDate === dateKey).map((t) => (
                        <div key={t.id} className="flex items-center justify-between border-b border-slate-100 pb-1 last:border-0">
                          <span className="font-medium text-slate-800">{t.title} ({t.module})</span>
                          <StatusBadge status={t.status} />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Timeline View */}
            {workViewMode === 'timeline' && (
              <div className="space-y-2 text-xs">
                {scopedPlannedActivities.map((act) => {
                  const pct = act.progressPct ?? 0;
                  return (
                    <div key={act.id} className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span className="font-bold text-[#0F2942]">{act.activityCode}: {act.title}</span>
                        <span className="font-mono text-slate-500">{act.startDate} → {act.endDate} ({pct}%)</span>
                      </div>
                      <div className="h-2.5 w-full rounded bg-slate-100 overflow-hidden">
                        <div className="h-full bg-[#15803D]" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ================= 5 & 10. MONITORING & PERFORMANCE INDICATORS ================= */}
      {subTab === 'monitoring_indicators' && (
        <div className="space-y-5">
          {/* Implementation Monitoring */}
          <DataTableContainer
            title="Implementation Monitoring & Variance Log"
            subtitle="Tracks physical, financial, and schedule elapsed % with missing-data protection (missing ledgers never show as 0 ETB)."
            toolbar={
              hasPlanningReportingPermission(currentUser, 'update_implementation_progress') ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowMonitoringForm((v) => !v)}
                >
                  Record Field Monitoring
                </Button>
              ) : undefined
            }
          >
            {showMonitoringForm && (
              <div className="border-b border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <StandardSelect value={monRecDraft.planId} onChange={(e) => setMonRecDraft({ ...monRecDraft, planId: e.target.value })} className="sm:col-span-2">
                    {scopedAnnualPlans.map((a) => (
                      <option key={a.id} value={a.id}>{a.planCode} — {a.title}</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="number" placeholder="Planned Qty" value={monRecDraft.plannedQty ?? ''} onChange={(e) => setMonRecDraft({ ...monRecDraft, plannedQty: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="number" placeholder="Actual Qty" value={monRecDraft.actualQty ?? ''} onChange={(e) => setMonRecDraft({ ...monRecDraft, actualQty: e.target.value === '' ? null : Number(e.target.value) })} />
                </div>
                <StandardTextarea rows={2} placeholder="Field observations & bottlenecks..." value={monRecDraft.fieldObservations} onChange={(e) => setMonRecDraft({ ...monRecDraft, fieldObservations: e.target.value })} />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowMonitoringForm(false)}>Cancel</Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const saveRes = await onSaveMonitoringRecord(
                        { ...monRecDraft, id: `monrec-${Date.now()}`, updatedAt: Date.now() },
                        true
                      );
                      if (saveRes && saveRes.ok === false) {
                        setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Monitoring draft preserved.' });
                        return;
                      }
                      setShowMonitoringForm(false);
                      setFeedback({ type: 'ok', text: 'Recorded offline field monitoring update.' });
                    }}
                  >
                    Save Monitoring Log
                  </Button>
                </div>
              </div>
            )}

            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Date / Plan</th>
                  <th className="px-3 py-2.5 font-semibold">Location</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Physical %</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Financial %</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Delay Days</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedMonitoringRecords.map((m) => {
                  const prog = computeImplementationProgress({
                    plannedQty: m.plannedQty,
                    actualQty: m.actualQty,
                    plannedBudgetEtb: m.plannedBudgetEtb,
                    actualExpenditureEtb: m.actualExpenditureEtb,
                    expenditureLedgerAvailable: m.expenditureLedgerAvailable,
                    startDate: m.startDate,
                    dueDate: m.dueDate,
                  });
                  return (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[#0F2942]">{m.monitoringDate} · {m.planId}</div>
                        <div className="text-[11px] text-slate-500">{m.fieldObservations}</div>
                      </td>
                      <td className="px-3 py-2.5">{locMap.get(m.locationId)?.name || m.locationId}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {prog.physicalProgressPct !== null ? `${prog.physicalProgressPct}%` : 'Unavailable'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {m.expenditureLedgerAvailable && prog.financialProgressPct !== null
                          ? `${prog.financialProgressPct}%`
                          : 'Unavailable / Not Recorded'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {prog.delayDays !== null ? `${prog.delayDays} d` : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <StatusBadge
                          status={prog.ragStatus}
                          tone={prog.ragStatus === 'CRITICAL' ? 'danger' : prog.ragStatus === 'ON_TRACK' ? 'success' : 'warning'}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>

          {/* Performance Indicators Registry */}
          <DataTableContainer
            title={`Performance Indicator Registry (${scopedIndicators.length})`}
            subtitle="Supports Higher-is-Better, Lower-is-Better, and Target-Exact evaluation."
            toolbar={
              hasPlanningReportingPermission(currentUser, 'manage_indicators') ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowPiForm((v) => !v)}
                >
                  Define Indicator
                </Button>
              ) : undefined
            }
          >
            {showPiForm && (
              <div className="border-b border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <StandardInput type="text" placeholder="Code (e.g. PI-IRR-04) *" value={piDraft.code} onChange={(e) => setPiDraft({ ...piDraft, code: e.target.value })} />
                  <StandardInput type="text" placeholder="Indicator Name *" value={piDraft.name} onChange={(e) => setPiDraft({ ...piDraft, name: e.target.value })} className="sm:col-span-2" />
                  <StandardSelect value={piDraft.directionOfImprovement} onChange={(e) => setPiDraft({ ...piDraft, directionOfImprovement: e.target.value as ImprovementDirection })}>
                    <option value="HIGHER_IS_BETTER">HIGHER_IS_BETTER</option>
                    <option value="LOWER_IS_BETTER">LOWER_IS_BETTER</option>
                    <option value="TARGET_EXACT">TARGET_EXACT</option>
                  </StandardSelect>
                  <StandardSelect value={piDraft.indicatorType} onChange={(e) => setPiDraft({ ...piDraft, indicatorType: e.target.value as IndicatorCategoryType })}>
                    <option value="OUTPUT">OUTPUT</option>
                    <option value="OUTCOME">OUTCOME</option>
                    <option value="ACTIVITY">ACTIVITY</option>
                    <option value="INPUT">INPUT</option>
                    <option value="FINANCIAL">FINANCIAL</option>
                    <option value="TIMELINESS">TIMELINESS</option>
                  </StandardSelect>
                  <StandardInput type="number" placeholder="Baseline" value={piDraft.baseline ?? ''} onChange={(e) => setPiDraft({ ...piDraft, baseline: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="number" placeholder="Target" value={piDraft.target ?? ''} onChange={(e) => setPiDraft({ ...piDraft, target: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="number" placeholder="Actual (blank if unavailable)" value={piDraft.actual ?? ''} onChange={(e) => setPiDraft({ ...piDraft, actual: e.target.value === '' ? null : Number(e.target.value) })} />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowPiForm(false)}>Cancel</Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (!piDraft.code.trim() || piDraft.name.trim().length < 3) {
                        setFeedback({ type: 'err', text: 'Indicator code and name are required.' });
                        return;
                      }
                      onSavePerformanceIndicator({ ...piDraft, id: `pi-${Date.now()}`, updatedAt: Date.now() }, true);
                      setShowPiForm(false);
                      setFeedback({ type: 'ok', text: `Defined Performance Indicator ${piDraft.code}.` });
                    }}
                  >
                    Save Indicator
                  </Button>
                </div>
              </div>
            )}

            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Code</th>
                  <th className="px-3 py-2.5 font-semibold">Indicator & Direction</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Baseline</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Target</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Actual</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Achievement</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Flag</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedIndicators.map((ind) => {
                  const ach = computeIndicatorAchievement({
                    baseline: ind.baseline,
                    target: ind.target,
                    actual: ind.actual,
                    direction: ind.directionOfImprovement,
                  });
                  return (
                    <tr key={ind.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#15803D]">{ind.code}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-[#0F2942]">{ind.name}</div>
                        <div className="text-[11px] text-slate-500">{ind.indicatorType} · {ind.directionOfImprovement} · {ind.unit}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{ind.baseline ?? '—'}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{ind.target ?? '—'}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">{ind.actual ?? 'Unavailable'}</td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-[#0F2942] tabular-nums">
                        {ach.achievementPct !== null ? `${ach.achievementPct}%` : 'Unavailable'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <StatusBadge status={ach.statusFlag} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      )}

      {/* ================= 11 & 12. BUDGET, RESOURCES & CORRECTIVE ACTIONS ================= */}
      {subTab === 'budget_corrective' && (
        <div className="space-y-5">
          {/* Budget & Resources */}
          <DataTableContainer
            title="Budget & Resource Allocations"
            subtitle="Unrecorded actual expenditures are explicitly displayed as Unavailable / Not Recorded."
            toolbar={
              hasPlanningReportingPermission(currentUser, 'create_plan') ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowBudgetForm((v) => !v)}
                >
                  Add Budget Line
                </Button>
              ) : undefined
            }
          >
            {showBudgetForm && (
              <div className="border-b border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <StandardInput type="text" placeholder="Budget Code *" value={bdgDraft.budgetCode} onChange={(e) => setBdgDraft({ ...bdgDraft, budgetCode: e.target.value })} />
                  <StandardSelect value={bdgDraft.planId} onChange={(e) => setBdgDraft({ ...bdgDraft, planId: e.target.value })}>
                    {scopedAnnualPlans.map((a) => (
                      <option key={a.id} value={a.id}>{a.planCode}</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="number" placeholder="Allocated ETB" value={bdgDraft.allocatedAmountEtb ?? ''} onChange={(e) => setBdgDraft({ ...bdgDraft, allocatedAmountEtb: e.target.value === '' ? null : Number(e.target.value) })} />
                  <StandardInput type="number" placeholder="Actual Expenditure ETB (blank if unrecorded)" value={bdgDraft.actualExpenditureEtb ?? ''} onChange={(e) => {
                    const val = e.target.value === '' ? null : Number(e.target.value);
                    setBdgDraft({ ...bdgDraft, actualExpenditureEtb: val, expenditureRecorded: val !== null });
                  }} />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowBudgetForm(false)}>Cancel</Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (!bdgDraft.budgetCode.trim()) {
                        setFeedback({ type: 'err', text: 'Budget code is required.' });
                        return;
                      }
                      onSaveBudgetAllocation({ ...bdgDraft, id: `bdg-${Date.now()}`, updatedAt: Date.now() }, true);
                      setShowBudgetForm(false);
                      setFeedback({ type: 'ok', text: `Saved budget allocation ${bdgDraft.budgetCode}.` });
                    }}
                  >
                    Save Budget Line
                  </Button>
                </div>
              </div>
            )}

            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Code</th>
                  <th className="px-3 py-2.5 font-semibold">Department & Source</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Allocated (ETB)</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Actual Expenditure</th>
                  <th className="px-3 py-2.5 font-semibold">Non-Financial Resources</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedBudgetAllocations.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#15803D]">{b.budgetCode}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-[#0F2942]">{b.department}</div>
                      <div className="text-[11px] text-slate-500">{b.fundingSource} · {b.ethiopianFiscalYear}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {b.allocatedAmountEtb !== null ? b.allocatedAmountEtb.toLocaleString() : 'Unavailable'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {b.expenditureRecorded && b.actualExpenditureEtb !== null
                        ? b.actualExpenditureEtb.toLocaleString()
                        : <span className="text-amber-700 font-semibold">Unavailable / Not Recorded</span>}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-600">
                      {b.resources.map((r) => `${r.resourceName} (${r.quantity} ${r.unit} · ${r.availabilityStatus})`).join('; ') || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <StatusBadge status={b.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>

          {/* Corrective Actions */}
          <Card className="space-y-4">
            <SectionHeader
              title={`Corrective Actions & Follow-Up (${scopedCorrectiveActions.length})`}
              subtitle="Root-cause tracking across delays, stock shortages, and audit observations."
              actions={
                hasPlanningReportingPermission(currentUser, 'manage_corrective_actions') ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => setShowCaForm((v) => !v)}
                  >
                    Open Corrective Action
                  </Button>
                ) : undefined
              }
            />

            {showCaForm && (
              <Card subtle className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StandardInput type="text" placeholder="Action Code (e.g. CA-2026-003) *" value={caDraft.actionCode} onChange={(e) => setCaDraft({ ...caDraft, actionCode: e.target.value })} />
                  <StandardInput type="text" placeholder="Corrective Action Title *" value={caDraft.title} onChange={(e) => setCaDraft({ ...caDraft, title: e.target.value })} className="sm:col-span-2" />
                  <StandardInput type="date" value={caDraft.targetResolutionDate} onChange={(e) => setCaDraft({ ...caDraft, targetResolutionDate: e.target.value })} />
                  <StandardSelect value={caDraft.priority} onChange={(e) => setCaDraft({ ...caDraft, priority: e.target.value as CorrectiveAction['priority'] })}>
                    <option value="LOW">LOW</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="HIGH">HIGH</option>
                    <option value="CRITICAL">CRITICAL</option>
                  </StandardSelect>
                  <StandardSelect value={caDraft.responsibleOfficerId} onChange={(e) => setCaDraft({ ...caDraft, responsibleOfficerId: e.target.value })}>
                    {state.users.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </StandardSelect>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <StandardTextarea rows={2} placeholder="Root Cause Analysis *" value={caDraft.rootCause} onChange={(e) => setCaDraft({ ...caDraft, rootCause: e.target.value })} />
                  <StandardTextarea rows={2} placeholder="Corrective Action Plan *" value={caDraft.correctiveActionPlan} onChange={(e) => setCaDraft({ ...caDraft, correctiveActionPlan: e.target.value })} />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowCaForm(false)}>Cancel</Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const candidate: CorrectiveAction = { ...caDraft, id: `ca-${Date.now()}`, updatedAt: Date.now() };
                      const val = validateCorrectiveAction(candidate, state.correctiveActions);
                      if (!val.valid) {
                        setFeedback({ type: 'err', text: val.errors.join(' ') });
                        return;
                      }
                      onSaveCorrectiveAction(candidate, true);
                      setShowCaForm(false);
                      setFeedback({ type: 'ok', text: `Opened Corrective Action ${candidate.actionCode}.` });
                    }}
                  >
                    Save Corrective Action
                  </Button>
                </div>
              </Card>
            )}

            <div className="divide-y divide-slate-100 text-xs">
              {scopedCorrectiveActions.map((ca) => {
                const nextMap: Record<CorrectiveAction['status'], CorrectiveAction['status'] | null> = {
                  OPEN: 'IN_PROGRESS',
                  IN_PROGRESS: 'IMPLEMENTED',
                  IMPLEMENTED: 'VERIFIED',
                  VERIFIED: 'CLOSED',
                  CLOSED: null,
                };
                const nextStatus = nextMap[ca.status];
                return (
                  <div key={ca.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 max-w-2xl">
                      <div className="font-bold text-[#0F2942]">
                        <span className="font-mono text-[#15803D]">{ca.actionCode}</span> — {ca.title}
                      </div>
                      <div className="text-slate-600">{ca.issueDescription}</div>
                      <div className="text-[11px] text-slate-500">
                        Root Cause: {ca.rootCause} · Owner: {userMap.get(ca.responsibleOfficerId)?.name || ca.responsibleOfficerId} · Due {ca.targetResolutionDate} · Priority <strong>{ca.priority}</strong>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={ca.status} />
                      {nextStatus && hasPlanningReportingPermission(currentUser, 'manage_corrective_actions') && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            if ((nextStatus === 'VERIFIED' || nextStatus === 'CLOSED') && ca.createdByUserId === currentUser.id) {
                              setFeedback({
                                type: 'err',
                                text: 'Segregation of Duties: Action creator cannot verify or close their own corrective action.',
                              });
                              return;
                            }
                            onSaveCorrectiveAction(
                              {
                                ...ca,
                                status: nextStatus,
                                verifiedByUserId: nextStatus === 'VERIFIED' ? currentUser.id : ca.verifiedByUserId,
                                updatedAt: Date.now(),
                              },
                              false
                            );
                            setFeedback({ type: 'ok', text: `${ca.actionCode} transitioned to ${nextStatus}.` });
                          }}
                        >
                          Advance → {nextStatus}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
              {scopedCorrectiveActions.length === 0 && (
                <EmptyState title="No Open Corrective Actions" description="All corrective actions in this scope are resolved." />
              )}
            </div>
          </Card>
        </div>
      )}

      {/* ================= 4. 14-STAGE LIFECYCLE & APPROVALS INBOX ================= */}
      {subTab === 'approvals' && (
        <div className="space-y-5">
          <Card className="space-y-3 text-xs">
            <SectionHeader title="14-Stage Planning Workflow Transition Control (with Segregation of Duties)" />
            <StandardInput
              type="text"
              value={transitionComment}
              onChange={(e) => setTransitionComment(e.target.value)}
              placeholder="Transition / approval / revision reason comment (required when returning for revision)..."
              aria-label="Transition comment"
            />
            <div className="text-[11px] text-slate-500 leading-relaxed">
              Lifecycle Sequence: {LIFECYCLE_STAGES.join(' → ')}
            </div>
          </Card>

          {/* Annual & Quarterly Plans Lifecycle Table */}
          <Card className="space-y-3 text-xs">
            <SectionHeader title="Annual & Quarterly Plan Lifecycle Transitions" />
            {scopedAnnualPlans.map((ann) => {
              const qRec = reconcileQuarterlyToAnnual(ann, scopedQuarterlyPlans);
              return (
                <div key={ann.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5 last:border-0">
                  <div>
                    <span className="font-mono font-semibold text-[#15803D]">{ann.planCode}</span> — <strong>{ann.title}</strong>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-slate-500">
                      <StatusBadge status={ann.status} />
                      <span>Author: {userMap.get(ann.createdByUserId)?.name || ann.createdByUserId}</span>
                      {isPlanImmutableStatus(ann.status) && (
                        <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          Locked Historical Approved
                        </span>
                      )}
                      {qRec.unitConflictWarning && (
                        <span className="rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                          Unit Confirmation Pending (DEC-002)
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {isPlanImmutableStatus(ann.status) && hasPlanningReportingPermission(currentUser, 'create_plan') && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          const draft = createRevisionDraftFromApprovedPlan(
                            ann,
                            currentUser,
                            transitionComment || 'Revision draft from approved historical plan'
                          );
                          const saveRes = await onSaveAnnualPlan(draft, true);
                          if (saveRes && saveRes.ok === false) {
                            setFeedback({ type: 'err', text: saveRes.error || 'Offline persistence failed. Revision draft was not created.' });
                            return;
                          }
                          setFeedback({ type: 'ok', text: `Created mutable Revision Draft ${draft.planCode}.` });
                        }}
                      >
                        Create Revision Draft
                      </Button>
                    )}
                    {getNextTransitions(ann.status).map((nx) => (
                      <Button
                        key={nx}
                        variant={
                          nx === 'RETURNED_FOR_REVISION'
                            ? 'outline'
                            : nx === 'APPROVED' || nx === 'ACTIVE'
                              ? 'secondary'
                              : 'primary'
                        }
                        size="sm"
                        onClick={() =>
                          applyPlanTransition(
                            ann,
                            nx,
                            ann.summary,
                            `Target ${ann.annualTargetTotal} ${ann.targetUnit}`,
                            onSaveAnnualPlan
                          )
                        }
                      >
                        → {nx}
                      </Button>
                    ))}
                  </div>
                </div>
              );
            })}
          </Card>

          {/* Existing Operational Records, Tasks & Indicators Inbox (Preserved 100%) */}
          <Card className="space-y-3 text-xs">
            <SectionHeader
              title={`Operational Records (${pendingRecords.length}), Tasks (${pendingTasks.length}) & M&E Indicators (${pendingLegacyIndicators.length}) Inbox`}
            />
            {pendingRecords.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold text-[#15803D]">{r.referenceCode}</span>
                  <span>— <strong>{r.title}</strong> ({r.module})</span>
                  <StatusBadge status={r.status} />
                </div>
                {roleProfile.canApprove && (
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const chk = canVerifyOrApproveEntity(currentUser, r, 'APPROVE');
                        if (!chk.allowed) {
                          setFeedback({ type: 'err', text: chk.reason || 'SoD block' });
                          return;
                        }
                        onTransitionRecord(r.id, 'APPROVED');
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const chk = canVerifyOrApproveEntity(currentUser, r, 'REJECT');
                        if (!chk.allowed) {
                          setFeedback({ type: 'err', text: chk.reason || 'SoD block' });
                          return;
                        }
                        onTransitionRecord(r.id, 'RETURNED', transitionComment || 'Returned from Approvals Inbox.');
                      }}
                    >
                      Return
                    </Button>
                  </div>
                )}
              </div>
            ))}
            {pendingTasks.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div><strong>{t.title}</strong> · {t.horizon} · Due <span className="font-mono">{t.dueDate}</span></div>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const chk = canTransitionTask(currentUser, t, 'APPROVED');
                      if (!chk.allowed) {
                        setFeedback({ type: 'err', text: chk.reason || 'Denied' });
                        return;
                      }
                      onSaveTask({ ...t, status: 'APPROVED', approvedByUserId: currentUser.id, updatedAt: Date.now() }, false);
                    }}
                  >
                    Approve Task
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const chk = canTransitionTask(currentUser, t, 'RETURNED');
                      if (!chk.allowed) {
                        setFeedback({ type: 'err', text: chk.reason || 'Denied' });
                        return;
                      }
                      onSaveTask({ ...t, status: 'RETURNED', returnReason: transitionComment || 'Returned', updatedAt: Date.now() }, false);
                    }}
                  >
                    Return Task
                  </Button>
                </div>
              </div>
            ))}
            {pendingLegacyIndicators.map((ind) => (
              <div key={ind.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div><span className="font-mono">{ind.code}</span> — <strong>{ind.name}</strong> ({ind.actual}/{ind.target})</div>
                {roleProfile.canApprove && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const chk = canVerifyOrApproveEntity(currentUser, ind, 'APPROVE');
                      if (!chk.allowed) {
                        setFeedback({ type: 'err', text: chk.reason || 'SoD block' });
                        return;
                      }
                      onTransitionIndicator(ind.id, 'APPROVED');
                    }}
                  >
                    Approve KPI
                  </Button>
                )}
              </div>
            ))}
            {pendingRecords.length === 0 && pendingTasks.length === 0 && pendingLegacyIndicators.length === 0 && (
              <EmptyState title="Inbox Clear" description="No pending records, tasks, or indicators awaiting approval." />
            )}
          </Card>
        </div>
      )}
    </div>
  );
};
