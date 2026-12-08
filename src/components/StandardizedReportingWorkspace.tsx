import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Archive,
  BarChart3,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Edit3,
  FileCheck2,
  FilePlus2,
  FileSpreadsheet,
  GitBranch,
  Lock,
  Plus,
  Printer,
  RotateCcw,
  Send,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type {
  CentralAppState,
  O4Report,
  O4Template,
  Report,
  ReportLifecycleStatus,
  ReportTemplate,
  ReportingFrequency,
  ReportingPeriod,
  RouteKey,
  SaveOperationResult,
  UserAccount,
} from '../types/bqqu';
import type {
  AgLandActivityRow,
  AgLandFunctionalCategory,
  BudgetLineRow,
  ChuActivityRow,
  ConsolidatedNarrative,
  ContextualReportEntry,
  ExcelImportReconciliationReport,
  FormulaDenominatorMode,
  ReportIntegrityAudit,
  ReportingTier,
  StandardizedReportCategory,
  StandardizedReportHeader,
  StandardizedReportInstance,
  StandardizedTemplate,
} from '../types/standardizedReporting';
import {
  DEFAULT_FORMULA_RULE,
  ETHIOPIAN_MONTHS,
  FUNCTIONAL_CATEGORY_LABELS,
  getSeededBudgetRows,
  getSeededChuRows,
  getSeededUnkaaRows,
} from '../data/standardizedWorkbookSeed';
import {
  checkDuplicateSubmissionConflict,
  computeAgLandRowMetrics,
  computeChuTrackMetrics,
  evaluateReportIntegrity,
  materializeAgLandRows,
  materializeBudgetRows,
  materializeChuRows,
  resolveEthiopianPeriodBoundaries,
  runBackgroundIntegritySweep,
  summarizeBudgetReport,
  syncAgLandRowsFromBqquModules,
} from '../lib/standardizedCalculations';
import {
  APPROVED_CANONICAL_ACTIVITIES,
  DEPARTMENT_REPORTING_CONFIGS,
  aggregateContextualEntriesMetrics,
  buildContextualReportPrefillFromPlan,
  checkReportingPeriodSubmissionWindow,
  compareReportingPeriods,
  computeMasterVarianceAndAchievement,
  createAuthorizedReportRevisionDraft,
  evaluateReportEvidenceCompleteness,
  getDepartmentReportingConfig,
  listApprovedPlansForReporting,
} from '../lib/reportingEngine';
import {
  exportMaster294DepartmentExcelWorkbook,
  exportStandardizedExcelWorkbook,
  exportStandardizedJsonBackup,
  exportStandardizedPdfReport,
  parseExcelWorkbookToTemplates,
} from '../lib/excelAndPdfEngine';
import { dispatchScreenPrint } from '../lib/planningReportingEngine';
import {
  canPerformReportingAction,
  canReadConfidential,
  canTransitionReportStatus,
  getRoleProfile,
  hasPlanningReportingPermission,
  isWithinUserScope,
} from '../lib/permissions';
import { AgLandRegisterGrid } from './AgLandRegisterGrid';
import { ChuEmploymentGrid } from './ChuEmploymentGrid';
import { BudgetExpenditureGrid } from './BudgetExpenditureGrid';
import { ReportingManagementWorkspace } from './ReportingManagementWorkspace';
import { ReportingVisualizationModule } from './ReportingVisualizationModule';
import type { NavigationPrefillContext } from '../lib/navigation';
import {
  Button,
  Card,
  DataTableContainer,
  FormField,
  InlineAlert,
  MetricCard,
  PageHeader,
  SectionHeader,
  StandardInput,
  StandardSelect,
  StandardTabs,
  StandardTextarea,
  StatusBadge,
} from './ui';

export interface StandardizedReportingWorkspaceProps {
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  prefillContext?: NavigationPrefillContext;
  onNavigate?: (route: RouteKey, subTab?: string, context?: NavigationPrefillContext) => void;
  onSaveReportingPeriod: (period: ReportingPeriod, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveReportTemplate: (tpl: ReportTemplate, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveReport: (report: Report, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveO4Template: (tpl: O4Template, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveO4Report: (report: O4Report, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveStandardizedTemplate: (tpl: StandardizedTemplate, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveStandardizedReport: (rep: StandardizedReportInstance, isNew: boolean) => Promise<SaveOperationResult> | void;
}

type WorkspaceSectionTab =
  | 'CAT_A_AGLAND'
  | 'CAT_B_CHU'
  | 'CAT_C_BUDGET'
  | 'CAT_D_CONSOLIDATED'
  | 'CAT_E_OPERATIONAL'
  | 'DEPARTMENTAL_CONTEXT'
  | 'VISUAL_ANALYTICS'
  | 'DATA_QUALITY'
  | 'EXCEL_IMPORT'
  | 'TEMPLATE_BUILDER'
  | 'APPROVAL_ARCHIVE';

export const StandardizedReportingWorkspace: React.FC<StandardizedReportingWorkspaceProps> = ({
  state,
  currentUser,
  initialSubTab,
  prefillContext,
  onNavigate,
  onSaveReportingPeriod,
  onSaveReportTemplate,
  onSaveReport,
  onSaveO4Template,
  onSaveO4Report,
  onSaveStandardizedTemplate,
  onSaveStandardizedReport,
}) => {
  const resolveInitialSection = (sub?: string): WorkspaceSectionTab => {
    if (sub === 'chu') return 'CAT_B_CHU';
    if (sub === 'budget') return 'CAT_C_BUDGET';
    if (sub === 'consolidated') return 'CAT_D_CONSOLIDATED';
    if (sub === 'operational' || sub === 'o4_workspace') return 'CAT_E_OPERATIONAL';
    if (sub === 'departmental' || sub === 'contextual' || sub === 'plans') return 'DEPARTMENTAL_CONTEXT';
    if (sub === 'charts' || sub === 'visuals') return 'VISUAL_ANALYTICS';
    if (sub === 'quality') return 'DATA_QUALITY';
    if (sub === 'import') return 'EXCEL_IMPORT';
    if (sub === 'builder') return 'TEMPLATE_BUILDER';
    if (sub === 'approvals' || sub === 'archive') return 'APPROVAL_ARCHIVE';
    return 'CAT_A_AGLAND';
  };

  const [sectionTab, setSectionTab] = useState<WorkspaceSectionTab>(() =>
    resolveInitialSection(initialSubTab)
  );
  React.useEffect(() => {
    if (initialSubTab) {
      setSectionTab(resolveInitialSection(initialSubTab));
    }
  }, [initialSubTab]);
  const [showEnglish, setShowEnglish] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [inspectedAuditReportId, setInspectedAuditReportId] = useState<string>('');
  const [issueFilter, setIssueFilter] = useState<'ALL' | 'ERRORS' | 'MONTHLY_QUARTERLY' | 'VARIANCE'>('ALL');

  const roleProfile = getRoleProfile(currentUser.roleCode);
  const canCreateOrEdit = hasPlanningReportingPermission(currentUser, 'create_report');
  const canApprove = hasPlanningReportingPermission(currentUser, 'approve_report');
  const canReview = hasPlanningReportingPermission(currentUser, 'review_report');
  const canBuildTemplate =
    roleProfile.canManageConfig || roleProfile.planningReporting.manage_report_templates;

  const strictScope = state.config.enforceStrictLocationScope;

  const readableStandardizedReports = useMemo(
    () =>
      hasPlanningReportingPermission(currentUser, 'view_reports')
        ? state.standardizedReports.filter(
            (r) =>
              canReadConfidential(currentUser, r.confidentiality) &&
              isWithinUserScope(currentUser, r.locationId, state.locations, strictScope)
          )
        : [],
    [currentUser, state.standardizedReports, state.locations, strictScope]
  );

  // Selected reports per category (scoped by confidentiality & jurisdiction)
  const agLandReports = useMemo(
    () => readableStandardizedReports.filter((r) => r.category === 'A_AG_LAND'),
    [readableStandardizedReports]
  );
  const chuReports = useMemo(
    () => readableStandardizedReports.filter((r) => r.category === 'B_CHU_EMPLOYMENT'),
    [readableStandardizedReports]
  );
  const budgetReports = useMemo(
    () => readableStandardizedReports.filter((r) => r.category === 'C_BUDGET_EXPENDITURE'),
    [readableStandardizedReports]
  );
  const consolidatedReports = useMemo(
    () => readableStandardizedReports.filter((r) => r.category === 'D_CONSOLIDATED'),
    [readableStandardizedReports]
  );

  const [selectedAgId, setSelectedAgId] = useState<string>(agLandReports[0]?.id || '');
  const [selectedChuId, setSelectedChuId] = useState<string>(chuReports[0]?.id || '');
  const [selectedBudgetId, setSelectedBudgetId] = useState<string>(budgetReports[0]?.id || '');
  const [selectedConsId, setSelectedConsId] = useState<string>(consolidatedReports[0]?.id || '');

  const activeAgReport =
    agLandReports.find((r) => r.id === selectedAgId) || agLandReports[0];
  const activeChuReport =
    chuReports.find((r) => r.id === selectedChuId) || chuReports[0];
  const activeBudgetReport =
    budgetReports.find((r) => r.id === selectedBudgetId) || budgetReports[0];
  const activeConsReport =
    consolidatedReports.find((r) => r.id === selectedConsId) || consolidatedReports[0];

  const agLandRows = useMemo(
    () =>
      activeAgReport
        ? materializeAgLandRows(
            activeAgReport,
            state.standardizedTemplates.find((t) => t.id === activeAgReport.templateId)
          )
        : [],
    [activeAgReport, state.standardizedTemplates]
  );
  const chuRows = useMemo(
    () =>
      activeChuReport
        ? materializeChuRows(
            activeChuReport,
            state.standardizedTemplates.find((t) => t.id === activeChuReport.templateId)
          )
        : [],
    [activeChuReport, state.standardizedTemplates]
  );
  const budgetRows = useMemo(
    () =>
      activeBudgetReport
        ? materializeBudgetRows(
            activeBudgetReport,
            state.standardizedTemplates.find((t) => t.id === activeBudgetReport.templateId)
          )
        : [],
    [activeBudgetReport, state.standardizedTemplates]
  );

  // Excel import state
  const [importReport, setImportReport] = useState<ExcelImportReconciliationReport | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Template Builder state
  const [builderTplId, setBuilderTplId] = useState<string>(
    state.standardizedTemplates[0]?.id || ''
  );
  const [builderRowSearch, setBuilderRowSearch] = useState('');
  const [newRowTl, setNewRowTl] = useState('');
  const [newRowOromo, setNewRowOromo] = useState('');
  const [newRowEnglish, setNewRowEnglish] = useState('');
  const [newRowUnit, setNewRowUnit] = useState('Lakk');
  const [newRowCategory, setNewRowCategory] =
    useState<AgLandFunctionalCategory>('AGRICULTURAL_EXTENSION');

  const scopedReportLocations = useMemo(
    () =>
      state.locations.filter(
        (l) =>
          (l.level === 'WOREDA' || l.level === 'ZONE' || l.level === 'REGION') &&
          isWithinUserScope(currentUser, l.id, state.locations, strictScope)
      ),
    [currentUser, state.locations, strictScope]
  );

  // Create New Report state
  const [newRepCategory, setNewRepCategory] =
    useState<StandardizedReportCategory>('A_AG_LAND');
  const [newRepLocationId, setNewRepLocationId] = useState(
    () => scopedReportLocations[0]?.id || currentUser.assignedLocationId || 'loc-wr-bedeno'
  );
  const [newRepPeriodId, setNewRepPeriodId] = useState('per-2018-adoolessa');
  const [newRepMonth, setNewRepMonth] = useState('Adoolessa');
  const [newRepEfy, setNewRepEfy] = useState('2018/2019');

  // Phase 6 Contextual Departmental & Plan-Linked Reporting State
  const [ctxDeptCode, setCtxDeptCode] = useState<string>(() =>
    prefillContext?.departmentCode && prefillContext.departmentCode !== 'ALL'
      ? prefillContext.departmentCode
      : 'D01'
  );
  const [ctxTier, setCtxTier] = useState<ReportingTier>(() =>
    prefillContext?.periodTier || 'QUARTERLY'
  );
  const [ctxPeriodId, setCtxPeriodId] = useState<string>(
    () => state.reportingPeriods.find((p) => p.status === 'OPEN' || p.status === 'GRACE_PERIOD')?.id || state.reportingPeriods[0]?.id || 'per-2018-adoolessa'
  );
  const [ctxSelectedPlanId, setCtxSelectedPlanId] = useState<string>(prefillContext?.planId || '');
  const [ctxSelectedActivityId, setCtxSelectedActivityId] = useState<string>(prefillContext?.canonicalActivityId || '');
  const [ctxSelectedReportId, setCtxSelectedReportId] = useState<string>('');
  const [ctxAdminReopenReason, setCtxAdminReopenReason] = useState<string>('');
  const [ctxReturnComment, setCtxReturnComment] = useState<string>('');

  React.useEffect(() => {
    if (prefillContext?.departmentCode && prefillContext.departmentCode !== 'ALL') {
      setCtxDeptCode(prefillContext.departmentCode);
    }
    if (prefillContext?.periodTier) {
      setCtxTier(prefillContext.periodTier);
    }
    if (prefillContext?.canonicalActivityId) {
      setCtxSelectedActivityId(prefillContext.canonicalActivityId);
    }
    if (prefillContext?.planId) {
      setCtxSelectedPlanId(prefillContext.planId);
    }
  }, [prefillContext]);

  const selectedDeptConfig = useMemo(
    () => getDepartmentReportingConfig(ctxDeptCode) || DEPARTMENT_REPORTING_CONFIGS[0],
    [ctxDeptCode]
  );

  const deptApprovedPlans = useMemo(
    () =>
      listApprovedPlansForReporting(state, currentUser, {
        departmentCode: ctxDeptCode,
        reportingTier: ctxTier,
      }),
    [state, currentUser, ctxDeptCode, ctxTier]
  );

  const deptCanonicalActivities = useMemo(
    () => APPROVED_CANONICAL_ACTIVITIES.filter((a) => a.departmentCode === ctxDeptCode).slice(0, 250),
    [ctxDeptCode]
  );

  const contextualDeptReports = useMemo(
    () =>
      readableStandardizedReports.filter((r) => {
        if (ctxDeptCode && ctxDeptCode !== 'ALL' && r.departmentCode && r.departmentCode !== ctxDeptCode) {
          return false;
        }
        return (r.contextualEntries?.length || 0) > 0 || Boolean(r.approvedPlanId) || r.departmentCode === ctxDeptCode;
      }),
    [readableStandardizedReports, ctxDeptCode]
  );

  const activeCtxReport =
    contextualDeptReports.find((r) => r.id === ctxSelectedReportId) ||
    contextualDeptReports[0];

  const ctxPeriodCheck = useMemo(
    () =>
      checkReportingPeriodSubmissionWindow(
        state.reportingPeriods,
        activeCtxReport?.reportingPeriodId || ctxPeriodId,
        currentUser,
        ctxAdminReopenReason
      ),
    [state.reportingPeriods, activeCtxReport?.reportingPeriodId, ctxPeriodId, currentUser, ctxAdminReopenReason]
  );

  // Background Data Integrity Engine: evaluates authorized reports continuously
  const integritySweep = useMemo(
    () => runBackgroundIntegritySweep({ ...state, standardizedReports: readableStandardizedReports }),
    [state, readableStandardizedReports]
  );

  const agAudit = activeAgReport ? integritySweep.auditsByReportId[activeAgReport.id] : undefined;
  const chuAudit = activeChuReport ? integritySweep.auditsByReportId[activeChuReport.id] : undefined;
  const budgetAudit = activeBudgetReport ? integritySweep.auditsByReportId[activeBudgetReport.id] : undefined;
  const consAudit = activeConsReport ? integritySweep.auditsByReportId[activeConsReport.id] : undefined;

  const inspectedAudit =
    (inspectedAuditReportId ? integritySweep.auditsByReportId[inspectedAuditReportId] : undefined) ||
    agAudit ||
    chuAudit ||
    budgetAudit ||
    consAudit ||
    Object.values(integritySweep.auditsByReportId)[0];

  const qualityBundle = useMemo(() => {
    const issues = [
      ...(agAudit?.issues || []),
      ...(chuAudit?.issues || []),
      ...(budgetAudit?.issues || []),
    ];
    const reconciliations = [
      ...(agAudit?.reconciliations || []),
      ...(chuAudit?.reconciliations || []),
      ...(budgetAudit?.reconciliations || []),
    ];

    return {
      issues,
      reconciliations,
      agCount: agAudit?.issues.length || 0,
      chuCount: chuAudit?.issues.length || 0,
      budCount: budgetAudit?.issues.length || 0,
    };
  }, [agAudit, chuAudit, budgetAudit]);

  const filteredAuditedIssues = useMemo(() => {
    const src = inspectedAudit ? inspectedAudit.issues : qualityBundle.issues;
    if (issueFilter === 'ERRORS') return src.filter((i) => i.severity === 'ERROR');
    if (issueFilter === 'MONTHLY_QUARTERLY') {
      return src.filter(
        (i) =>
          i.category === 'MONTHLY_QUARTERLY_DISCREPANCY' ||
          i.category === 'INCONSISTENT_CUMULATIVE'
      );
    }
    if (issueFilter === 'VARIANCE') {
      return src.filter((i) => i.category === 'ACTUAL_VS_PLAN_VARIANCE');
    }
    return src;
  }, [inspectedAudit, qualityBundle.issues, issueFilter]);

  const notify = (msg: string) => {
    setErrorBanner(null);
    setStatusMessage(msg);
  };

  const notifyErr = (msg: string) => {
    setStatusMessage(null);
    setErrorBanner(msg);
  };

  // ==================== HANDLERS ====================

  const ensureEditableStandardizedReport = (rep: StandardizedReportInstance | undefined): boolean => {
    if (!rep) return false;
    const chk = canPerformReportingAction(
      currentUser,
      'create_report',
      rep.confidentiality,
      rep.locationId,
      state.locations,
      strictScope
    );
    if (!chk.allowed) {
      notifyErr(chk.reason || 'Insufficient permissions or jurisdiction scope to edit this report.');
      return false;
    }
    if (rep.status === 'APPROVED' || rep.status === 'ARCHIVED') {
      notifyErr('Approved/Archived reports are locked. Create an authorized revision to modify values.');
      return false;
    }
    return true;
  };

  const handleUpdateAgLandRow = (rowId: string, patch: Partial<AgLandActivityRow>) => {
    if (!ensureEditableStandardizedReport(activeAgReport)) return;
    if (!activeAgReport) return;
    const prevEdit = activeAgReport.agLandRowEdits[rowId] || {};
    onSaveStandardizedReport(
      {
        ...activeAgReport,
        agLandRowEdits: {
          ...activeAgReport.agLandRowEdits,
          [rowId]: { ...prevEdit, ...patch },
        },
        updatedAt: Date.now(),
      },
      false
    );
  };

  const handleBulkCopyAgLand = async (mode: 'MONTHLY_TO_QUARTERLY' | 'QUARTERLY_TO_CUMULATIVE') => {
    if (!ensureEditableStandardizedReport(activeAgReport)) return;
    if (!activeAgReport) return;
    const nextEdits = { ...activeAgReport.agLandRowEdits };
    let count = 0;
    for (const r of agLandRows) {
      if (r.retired || r.rowKind === 'SECTION' || r.rowKind === 'SUBSECTION') continue;
      if (mode === 'MONTHLY_TO_QUARTERLY' && r.monthlyActual !== null) {
        nextEdits[r.id] = {
          ...(nextEdits[r.id] || {}),
          quarterlyActual: r.monthlyActual,
          lastModifiedAt: Date.now(),
        };
        count += 1;
      } else if (mode === 'QUARTERLY_TO_CUMULATIVE' && r.quarterlyActual !== null) {
        nextEdits[r.id] = {
          ...(nextEdits[r.id] || {}),
          cumulativeActual: r.quarterlyActual,
          lastModifiedAt: Date.now(),
        };
        count += 1;
      }
    }
    const saveRes = await onSaveStandardizedReport(
      {
        ...activeAgReport,
        agLandRowEdits: nextEdits,
        auditEvents: [
          {
            id: `aud-${Date.now()}`,
            action: `BULK_COPY_${mode}`,
            actorUserId: currentUser.id,
            actorName: currentUser.name,
            timestamp: Date.now(),
            detail: `Copied values across ${count} activity rows (${mode}).`,
          },
          ...activeAgReport.auditEvents,
        ],
        updatedAt: Date.now(),
      },
      false
    );
    if (saveRes && saveRes.ok === false) {
      notifyErr(saveRes.error || 'Offline persistence failed. Bulk copy was not saved.');
      return;
    }
    notify(`Copied period values across ${count} rows.`);
  };

  const handleAutoSyncModules = async () => {
    if (!ensureEditableStandardizedReport(activeAgReport)) return;
    if (!activeAgReport) return;
    const { edits, summary } = syncAgLandRowsFromBqquModules(
      agLandRows,
      state,
      currentUser,
      state.moduleIntegrationMappings
    );
    const mergedEdits = { ...activeAgReport.agLandRowEdits };
    for (const [k, v] of Object.entries(edits)) {
      mergedEdits[k] = { ...(mergedEdits[k] || {}), ...v };
    }
    const saveRes = await onSaveStandardizedReport(
      {
        ...activeAgReport,
        agLandRowEdits: mergedEdits,
        auditEvents: [
          {
            id: `aud-${Date.now()}`,
            action: 'AUTO_SYNC_M01_M15',
            actorUserId: currentUser.id,
            actorName: currentUser.name,
            timestamp: Date.now(),
            detail: `Synced ${summary.updatedRowsCount} rows; missing source modules: ${summary.missingSourceModules.join(', ') || 'none'}.`,
          },
          ...activeAgReport.auditEvents,
        ],
        updatedAt: Date.now(),
      },
      false
    );
    if (saveRes && saveRes.ok === false) {
      notifyErr(saveRes.error || 'Offline persistence failed. Auto-sync values were not saved.');
      return;
    }
    notify(
      `BQQU M01–M15 sync complete (${summary.updatedRowsCount} rows populated; ${summary.missingSourceModules.length} modules missing verified records).`
    );
  };

  const handleUpdateChuRow = (rowId: string, patch: Partial<ChuActivityRow>) => {
    if (!ensureEditableStandardizedReport(activeChuReport)) return;
    if (!activeChuReport) return;
    const prevEdit = activeChuReport.chuRowEdits[rowId] || {};
    onSaveStandardizedReport(
      {
        ...activeChuReport,
        chuRowEdits: {
          ...activeChuReport.chuRowEdits,
          [rowId]: { ...prevEdit, ...patch },
        },
        updatedAt: Date.now(),
      },
      false
    );
  };

  const handleUpdateBudgetRow = (rowId: string, patch: Partial<BudgetLineRow>) => {
    if (!ensureEditableStandardizedReport(activeBudgetReport)) return;
    if (!activeBudgetReport) return;
    const prevEdit = activeBudgetReport.budgetRowEdits[rowId] || {};
    onSaveStandardizedReport(
      {
        ...activeBudgetReport,
        budgetRowEdits: {
          ...activeBudgetReport.budgetRowEdits,
          [rowId]: { ...prevEdit, ...patch },
        },
        updatedAt: Date.now(),
      },
      false
    );
  };

  const handleUpdateNarrative = (field: keyof ConsolidatedNarrative, val: string) => {
    if (!ensureEditableStandardizedReport(activeConsReport)) return;
    if (!activeConsReport) return;
    onSaveStandardizedReport(
      {
        ...activeConsReport,
        narrative: { ...activeConsReport.narrative, [field]: val },
        updatedAt: Date.now(),
      },
      false
    );
  };

  const handleCreateNewReport = async () => {
    const loc = state.locations.find((l) => l.id === newRepLocationId);
    const tpl = state.standardizedTemplates.find((t) => t.category === newRepCategory);
    if (!tpl) {
      notifyErr('No published template found for the selected category.');
      return;
    }
    const permChk = canPerformReportingAction(
      currentUser,
      'create_report',
      tpl.confidentiality,
      newRepLocationId,
      state.locations,
      strictScope
    );
    if (!permChk.allowed) {
      notifyErr(permChk.reason || 'Insufficient permission or geographic scope to create this report.');
      return;
    }
    const dup = checkDuplicateSubmissionConflict(state.standardizedReports, {
      id: 'NEW',
      locationId: newRepLocationId,
      category: newRepCategory,
      reportingPeriodId: newRepPeriodId,
    });
    if (dup.conflict) {
      notifyErr(dup.reason || 'Duplicate approved report detected.');
      return;
    }

    const periodInfo = resolveEthiopianPeriodBoundaries(newRepEfy, newRepMonth);
    const id = `std-rep-${Date.now()}`;
    const prefix =
      newRepCategory === 'A_AG_LAND'
        ? 'AG'
        : newRepCategory === 'B_CHU_EMPLOYMENT'
          ? 'CHU'
          : newRepCategory === 'C_BUDGET_EXPENDITURE'
            ? 'BUD'
            : 'CONS';

    const created: StandardizedReportInstance = {
      id,
      reportCode: `BQQU-${prefix}-${newRepEfy.replace('/', '-')}-${Date.now().toString().slice(-4)}`,
      category: newRepCategory,
      templateId: tpl.id,
      templateCode: tpl.templateCode,
      templateVersion: tpl.currentVersion,
      revisionNumber: 1,
      reportingPeriodId: newRepPeriodId,
      locationId: newRepLocationId,
      confidentiality: tpl.confidentiality,
      status: 'DRAFT',
      header: {
        institutionName: `Waajjira Qonnaa fi Lafaa ${loc?.afaanOromoName || loc?.name || ''}`,
        regionalInstitution: 'Biiroo Qonnaa fi Qabeenya Uumamaa Oromiyaa',
        zoneName: 'Godina Harargee Bahaa',
        woredaName: loc?.name || 'Aanaa Baddannoo',
        townAdministration: '',
        kebeleName: loc?.level === 'KEBELE' ? loc.name : 'All Kebeles',
        departmentOrProcess: 'Planning, Monitoring & Reporting',
        reportTitle: `${tpl.name} — ${newRepMonth} ${newRepEfy}`,
        fiscalYearEfy: newRepEfy,
        gregorianYear: periodInfo.gregorianApprox,
        reportingMonth: newRepMonth,
        reportingQuarter: periodInfo.quarterLabelOromo,
        reportingDate: new Date().toISOString().slice(0, 10),
        referenceNumber: `WQ-${prefix}-${Date.now().toString().slice(-5)}`,
        preparedBy: currentUser.name,
        reviewedBy: '',
        approvedBy: '',
      },
      formulaRule: DEFAULT_FORMULA_RULE,
      agLandRowEdits: {},
      agLandCustomRows: [],
      chuRowEdits: {},
      chuCustomRows: [],
      budgetRowEdits: {},
      budgetCustomRows: [],
      linkedAgLandReportId: newRepCategory === 'D_CONSOLIDATED' ? activeAgReport?.id : undefined,
      linkedChuReportId: newRepCategory === 'D_CONSOLIDATED' ? activeChuReport?.id : undefined,
      linkedBudgetReportId: newRepCategory === 'D_CONSOLIDATED' ? activeBudgetReport?.id : undefined,
      narrative: {
        majorAchievements: '',
        activitiesNotImplemented: '',
        reasonsForUnderperformance: '',
        implementationChallenges: '',
        resourceConstraints: '',
        correctiveMeasures: '',
        recommendations: '',
        nextPeriodPriorities: '',
      },
      attachments: [],
      reviews: [],
      approvals: [],
      auditEvents: [
        {
          id: `aud-${Date.now()}`,
          action: 'CREATED_REPORT',
          actorUserId: currentUser.id,
          actorName: currentUser.name,
          timestamp: Date.now(),
          detail: `Created ${tpl.name} (Template v${tpl.currentVersion}) for ${newRepMonth} ${newRepEfy}.`,
        },
      ],
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const saveRes = await onSaveStandardizedReport(created, true);
    if (saveRes && saveRes.ok === false) {
      notifyErr(saveRes.error || 'Offline persistence failed. New report draft was not persisted.');
      return;
    }
    if (newRepCategory === 'A_AG_LAND') {
      setSelectedAgId(id);
      setSectionTab('CAT_A_AGLAND');
    } else if (newRepCategory === 'B_CHU_EMPLOYMENT') {
      setSelectedChuId(id);
      setSectionTab('CAT_B_CHU');
    } else if (newRepCategory === 'C_BUDGET_EXPENDITURE') {
      setSelectedBudgetId(id);
      setSectionTab('CAT_C_BUDGET');
    } else {
      setSelectedConsId(id);
      setSectionTab('CAT_D_CONSOLIDATED');
    }
    notify(`Created ${created.reportCode} using Template v${created.templateVersion}.`);
  };

  const handleTransitionStatus = async (
    rep: StandardizedReportInstance,
    nextStatus: ReportLifecycleStatus,
    note = ''
  ) => {
    const transitionChk = canTransitionReportStatus(
      currentUser,
      {
        status: rep.status,
        createdByUserId: rep.createdByUserId,
        locationId: rep.locationId,
        confidentiality: rep.confidentiality,
      },
      nextStatus,
      state.locations,
      strictScope
    );
    if (!transitionChk.allowed) {
      notifyErr(transitionChk.reason || `Transition ${rep.status} -> ${nextStatus} is not permitted.`);
      return;
    }

    const audit =
      integritySweep.auditsByReportId[rep.id] ||
      evaluateReportIntegrity(rep, state, state.standardizedTemplates);

    if (nextStatus === 'APPROVED') {
      const dup = checkDuplicateSubmissionConflict(state.standardizedReports, rep);
      if (dup.conflict) {
        notifyErr(dup.reason || 'Duplicate approved submission blocked.');
        return;
      }
      if (audit.errorCount > 0 || audit.readinessForApproval === 'BLOCKED') {
        const firstFix = audit.topGuidanceSteps[0];
        setInspectedAuditReportId(rep.id);
        notifyErr(
          `Final approval blocked for ${rep.reportCode} (Data Quality Score: ${audit.dataQualityScore}/100, ${audit.errorCount} critical error(s)). Fix: ${firstFix ? `${firstFix.rowCode} — ${firstFix.actionGuidance}` : 'Resolve all errors in Data Integrity & Quality tab.'}`
        );
        return;
      }
    }

    const updated: StandardizedReportInstance = {
      ...rep,
      status: nextStatus,
      lastIntegrityAudit: {
        score: audit.dataQualityScore,
        checkedAt: audit.checkedAt,
        errorCount: audit.errorCount,
        warningCount: audit.warningCount,
        varianceWarnings: audit.actualVsPlanVarianceWarnings,
        monthlyQuarterlyDiscrepancies: audit.monthlyQuarterlyDiscrepancies,
      },
      submissionDate:
        nextStatus === 'SUBMITTED' ? new Date().toISOString().slice(0, 10) : rep.submissionDate,
      approvalDate:
        nextStatus === 'APPROVED' ? new Date().toISOString().slice(0, 10) : rep.approvalDate,
      approvedByUserId: nextStatus === 'APPROVED' ? currentUser.id : rep.approvedByUserId,
      header:
        nextStatus === 'APPROVED'
          ? { ...rep.header, approvedBy: currentUser.name }
          : nextStatus === 'VERIFIED'
            ? { ...rep.header, reviewedBy: currentUser.name }
            : rep.header,
      returnReason: nextStatus === 'RETURNED_FOR_CORRECTION' ? note || 'Returned for correction' : rep.returnReason,
      reviews:
        nextStatus === 'VERIFIED' || nextStatus === 'RETURNED_FOR_CORRECTION' || nextStatus === 'UNDER_REVIEW'
          ? [
              ...rep.reviews,
              {
                id: `rev-${Date.now()}`,
                reviewerUserId: currentUser.id,
                reviewerName: currentUser.name,
                reviewerRole: currentUser.roleCode,
                decision: nextStatus === 'RETURNED_FOR_CORRECTION' ? 'RETURNED' : 'VERIFIED',
                comment: note || `Transitioned to ${nextStatus}`,
                reviewedAt: Date.now(),
              },
            ]
          : rep.reviews,
      approvals:
        nextStatus === 'APPROVED'
          ? [
              ...rep.approvals,
              {
                id: `app-${Date.now()}`,
                approverUserId: currentUser.id,
                approverName: currentUser.name,
                approverRole: currentUser.roleCode,
                decision: 'APPROVED',
                comment: note || 'Final institutional approval granted.',
                approvedAt: Date.now(),
              },
            ]
          : rep.approvals,
      auditEvents: [
        {
          id: `aud-${Date.now()}`,
          action: `STATUS_${nextStatus}`,
          actorUserId: currentUser.id,
          actorName: currentUser.name,
          timestamp: Date.now(),
          detail: note || `Report status transitioned from ${rep.status} to ${nextStatus}.`,
        },
        ...rep.auditEvents,
      ],
      updatedAt: Date.now(),
    };

    const saveRes = await onSaveStandardizedReport(updated, false);
    if (saveRes && saveRes.ok === false) {
      notifyErr(saveRes.error || 'Offline persistence failed. Report status was not changed.');
      return;
    }
    notify(`Report ${rep.reportCode} updated to ${nextStatus}.`);
  };

  const handleCreateAuthorizedRevision = async (rep: StandardizedReportInstance) => {
    const revPerm = canPerformReportingAction(
      currentUser,
      'create_report',
      rep.confidentiality,
      rep.locationId,
      state.locations,
      strictScope
    );
    if (!revPerm.allowed) {
      notifyErr(revPerm.reason || 'Not authorized to create report revision.');
      return;
    }
    const revReport = createAuthorizedReportRevisionDraft(
      rep,
      currentUser,
      `Authorized revision #${rep.revisionNumber + 1} preserving approved report ${rep.reportCode}.`
    );
    const saveRes = await onSaveStandardizedReport(revReport, true);
    if (saveRes && saveRes.ok === false) {
      notifyErr(saveRes.error || 'Offline persistence failed. Authorized revision was not saved.');
      return;
    }
    setCtxSelectedReportId(revReport.id);
    notify(`Created authorized revision ${revReport.reportCode} (original ${rep.reportCode} preserved locked).`);
  };

  const handlePrefillContextualReportFromPlan = async () => {
    const plan =
      deptApprovedPlans.find((p) => p.planId === ctxSelectedPlanId) || deptApprovedPlans[0];
    const period =
      state.reportingPeriods.find((p) => p.id === ctxPeriodId) || state.reportingPeriods[0];
    if (!period) {
      notifyErr('No reporting period configured.');
      return;
    }
    const winChk = checkReportingPeriodSubmissionWindow(
      state.reportingPeriods,
      period.id,
      currentUser,
      ctxAdminReopenReason
    );
    if (!winChk.allowed) {
      notifyErr(winChk.reason || 'Selected reporting period is closed.');
      return;
    }
    const tpl =
      state.standardizedTemplates.find((t) => t.category === selectedDeptConfig.primaryReportCategory) ||
      state.standardizedTemplates[0];
    if (!tpl) {
      notifyErr('No published standardized template available.');
      return;
    }

    if (plan) {
      const drafted = buildContextualReportPrefillFromPlan({
        plan,
        template: tpl,
        period,
        locations: state.locations,
        currentUser,
        category: selectedDeptConfig.primaryReportCategory,
      });
      const withOverride =
        winChk.isClosed && ctxAdminReopenReason.trim()
          ? ({ ...drafted, periodOverrideReason: ctxAdminReopenReason.trim() } as StandardizedReportInstance)
          : drafted;
      const saveRes = await onSaveStandardizedReport(withOverride, true);
      if (saveRes && saveRes.ok === false) {
        notifyErr(saveRes.error || 'Offline persistence failed. Prefilled report draft was not persisted.');
        return;
      }
      setCtxSelectedReportId(drafted.id);
      notify(`Created contextual ${plan.planLevel} report ${drafted.reportCode} prefilled from plan ${plan.planCode}.`);
      return;
    }

    // Fallback when department has canonical activity selected directly without an approved plan record yet
    const canonAct =
      deptCanonicalActivities.find((a) => a.canonicalActivityId === ctxSelectedActivityId) ||
      deptCanonicalActivities[0];
    if (!canonAct) {
      notifyErr(`No approved ${ctxTier} plans or canonical activities available for ${ctxDeptCode}.`);
      return;
    }
    const loc = scopedReportLocations[0] || state.locations[0];
    const now = Date.now();
    const fallbackId = `sr-canon-${now}`;
    const entry: ContextualReportEntry = {
      id: `ctx-act-${now}`,
      approvedPlanId: '',
      planCode: 'DIRECT-CANONICAL',
      planLevel: ctxTier,
      canonicalActivityId: canonAct.canonicalActivityId,
      activityTitle: canonAct.sourceWording,
      departmentCode: selectedDeptConfig.code,
      locationId: loc?.id || 'loc-oromia',
      plannedTarget: null,
      actualAchieved: null,
      previousPeriodActual: null,
      unit: canonAct.measurementUnit || '',
      unitStatus:
        canonAct.unitValidationStatus === 'Unit needs department confirmation'
          ? 'Unit needs department confirmation'
          : 'Unit present',
      isNonNumericHistoricalRef: canonAct.isNonNumericHistoricalMarker,
      historicalTargetMarker:
        canonAct.historicalAnnualTargetSourceValue !== null &&
        canonAct.historicalAnnualTargetSourceValue !== undefined
          ? String(canonAct.historicalAnnualTargetSourceValue)
          : null,
      statusNote:
        canonAct.unitValidationStatus === 'Unit needs department confirmation'
          ? 'Unit needs department confirmation (DEC-002); no plan baseline active.'
          : 'Linked directly to canonical activity register.',
      attachmentIds: [],
      recordedByUserId: currentUser.id,
      recordedAt: now,
    };
    const drafted: StandardizedReportInstance = {
      id: fallbackId,
      reportCode: `SR-${selectedDeptConfig.code}-${period.periodCode}-${String(now).slice(-4)}`,
      category: selectedDeptConfig.primaryReportCategory,
      templateId: tpl.id,
      templateCode: tpl.templateCode,
      templateVersion: tpl.currentVersion,
      revisionNumber: 1,
      reportingPeriodId: period.id,
      reportingTier: ctxTier,
      departmentCode: selectedDeptConfig.code,
      orgUnitId: selectedDeptConfig.orgUnitId,
      canonicalActivityId: canonAct.canonicalActivityId,
      contextualEntries: [entry],
      locationId: loc?.id || 'loc-oromia',
      confidentiality: selectedDeptConfig.primaryModule === 'M15' ? 'CONFIDENTIAL_M15' : 'PUBLIC_INTERNAL',
      status: 'DRAFT',
      header: {
        institutionName: loc?.name || selectedDeptConfig.name,
        regionalInstitution: 'Biiroo Qonnaa fi Qabeenya Uumamaa Oromiyaa',
        zoneName: 'Oromia Regional / Zone Scope',
        woredaName: loc?.name || 'All Woredas',
        townAdministration: '',
        kebeleName: '',
        departmentOrProcess: `${selectedDeptConfig.code} · ${selectedDeptConfig.name}`,
        reportTitle: `${selectedDeptConfig.name} — ${ctxTier} Report`,
        fiscalYearEfy: period.ethiopianFiscalYear || '2018/2019',
        gregorianYear: period.gregorianYear || '2026',
        reportingMonth: period.label,
        reportingQuarter: resolveEthiopianPeriodBoundaries(period.ethiopianFiscalYear || '2018/2019', ETHIOPIAN_MONTHS[0].oromo).quarterCode,
        reportingDate: new Date(now).toISOString().slice(0, 10),
        referenceNumber: `SR-${selectedDeptConfig.code}-${String(now).slice(-4)}`,
        preparedBy: currentUser.name,
        reviewedBy: '',
        approvedBy: '',
      },
      formulaRule: DEFAULT_FORMULA_RULE,
      agLandRowEdits: {},
      agLandCustomRows: [],
      chuRowEdits: {},
      chuCustomRows: [],
      budgetRowEdits: {},
      budgetCustomRows: [],
      narrative: {
        majorAchievements: '',
        activitiesNotImplemented: '',
        reasonsForUnderperformance: '',
        implementationChallenges: '',
        resourceConstraints: '',
        correctiveMeasures: '',
        recommendations: '',
        nextPeriodPriorities: '',
      },
      attachments: [],
      reviews: [],
      approvals: [],
      auditEvents: [
        {
          id: `aud-${now}`,
          action: 'CREATED_CONTEXTUAL_DRAFT',
          actorUserId: currentUser.id,
          actorName: currentUser.name,
          timestamp: now,
          detail: `Created contextual draft for ${selectedDeptConfig.code} (${canonAct.canonicalActivityId}).`,
        },
      ],
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: now,
      updatedAt: now,
    };
    const saveRes = await onSaveStandardizedReport(drafted, true);
    if (saveRes && saveRes.ok === false) {
      notifyErr(saveRes.error || 'Offline persistence failed. Contextual report draft was not persisted.');
      return;
    }
    setCtxSelectedReportId(drafted.id);
    notify(`Created contextual report ${drafted.reportCode} linked to canonical activity ${canonAct.canonicalActivityId}.`);
  };

  const handleUpdateContextualEntry = (
    rep: StandardizedReportInstance,
    entryId: string,
    patch: Partial<ContextualReportEntry>
  ) => {
    if (!ensureEditableStandardizedReport(rep)) return;
    const winChk = checkReportingPeriodSubmissionWindow(
      state.reportingPeriods,
      rep.reportingPeriodId,
      currentUser,
      ctxAdminReopenReason
    );
    if (!winChk.allowed) {
      notifyErr(winChk.reason || 'Reporting period is locked.');
      return;
    }
    const nextEntries = (rep.contextualEntries || []).map((ce) =>
      ce.id === entryId ? { ...ce, ...patch, recordedAt: Date.now(), recordedByUserId: currentUser.id } : ce
    );
    const updatedRep: StandardizedReportInstance = {
      ...rep,
      contextualEntries: nextEntries,
      updatedAt: Date.now(),
    };
    onSaveStandardizedReport(
      winChk.isClosed && ctxAdminReopenReason.trim()
        ? ({ ...updatedRep, periodOverrideReason: ctxAdminReopenReason.trim() } as StandardizedReportInstance)
        : updatedRep,
      false
    );
  };

  const handleExcelFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseExcelWorkbookToTemplates(buf, file.name);
      setImportReport(parsed);
      notify(
        `Parsed "${file.name}": ${parsed.importedActivitiesCount} Ag/Land rows, ${parsed.importedChuRowsCount} CHU rows, ${parsed.importedBudgetRowsCount} budget lines.`
      );
    } catch (err) {
      notifyErr(`Excel import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImportBusy(false);
    }
  };

  const handleCommitImportedWorkbook = () => {
    if (!importReport) return;
    if (!canBuildTemplate) {
      notifyErr('Committing imported workbook templates requires template management authority.');
      return;
    }
    const targetLocId = scopedReportLocations[0]?.id || currentUser.assignedLocationId || 'loc-wr-bedeno';
    const now = Date.now();
    const baseHeader: StandardizedReportHeader = {
      institutionName: 'Waajjira Qonnaa fi Lafaa (Imported)',
      regionalInstitution: 'Biiroo Qonnaa fi Qabeenya Uumamaa Oromiyaa',
      zoneName: 'Godina Harargee Bahaa',
      woredaName: 'Aanaa Baddannoo',
      townAdministration: '',
      kebeleName: 'All Kebeles',
      departmentOrProcess: 'Imported Excel Template',
      reportTitle: `Imported Report — ${importReport.fileName}`,
      fiscalYearEfy: '2018/2019',
      gregorianYear: '2025/2026',
      reportingMonth: 'Adoolessa',
      reportingQuarter: 'Q1',
      reportingDate: new Date().toISOString().slice(0, 10),
      referenceNumber: `IMP-${String(now).slice(-5)}`,
      preparedBy: currentUser.name,
      reviewedBy: '',
      approvedBy: '',
    };

    const emptyNarrative: ConsolidatedNarrative = {
      majorAchievements: '',
      activitiesNotImplemented: '',
      reasonsForUnderperformance: '',
      implementationChallenges: '',
      resourceConstraints: '',
      correctiveMeasures: '',
      recommendations: '',
      nextPeriodPriorities: '',
    };

    let committedCount = 0;

    if (importReport.parsedAgLandRows.length > 0) {
      const tplId = `std-tpl-imp-ag-${now}`;
      const tpl: StandardizedTemplate = {
        id: tplId,
        templateCode: `IMP-AG-${String(now).slice(-4)}`,
        name: `Imported Ag & Land Template (${importReport.fileName})`,
        nameOromo: `Unkaa Gabaasaa (${importReport.fileName})`,
        category: 'A_AG_LAND',
        baseCatalogKey: 'CUSTOM',
        description: `Imported from ${importReport.fileName} with ${importReport.importedActivitiesCount} rows.`,
        frequency: 'MONTHLY',
        confidentiality: 'PUBLIC_INTERNAL',
        currentVersion: 1,
        createdByUserId: currentUser.id,
        updatedAt: now,
        versions: [
          {
            versionNumber: 1,
            status: 'PUBLISHED',
            publishedAt: now,
            publishedByUserId: currentUser.id,
            changeNote: `Imported from Excel file ${importReport.fileName}.`,
            defaultFormulaRule: DEFAULT_FORMULA_RULE,
            configuredColumns: [],
            configuredAgeBands: [],
            configuredDisaggregations: ['MALE', 'FEMALE', 'TOTAL'],
            addedAgLandRows: importReport.parsedAgLandRows,
            retiredRowIds: [],
            rowOverrides: {},
            addedChuRows: [],
            addedBudgetRows: [],
          },
        ],
      };
      onSaveStandardizedTemplate(tpl, true);
      const repId = `std-rep-imp-ag-${now}`;
      onSaveStandardizedReport(
        {
          id: repId,
          reportCode: `BQQU-IMP-AG-${String(now).slice(-4)}`,
          category: 'A_AG_LAND',
          templateId: tplId,
          templateCode: tpl.templateCode,
          templateVersion: 1,
          revisionNumber: 1,
          reportingPeriodId: 'per-2018-adoolessa',
          locationId: targetLocId,
          confidentiality: 'PUBLIC_INTERNAL',
          status: 'DRAFT',
          header: { ...baseHeader, reportTitle: `Ag & Land — ${importReport.fileName}` },
          formulaRule: DEFAULT_FORMULA_RULE,
          agLandRowEdits: {},
          agLandCustomRows: [],
          chuRowEdits: {},
          chuCustomRows: [],
          budgetRowEdits: {},
          budgetCustomRows: [],
          narrative: emptyNarrative,
          attachments: [],
          reviews: [],
          approvals: [],
          auditEvents: [
            {
              id: `aud-${now}-ag`,
              action: 'IMPORTED_EXCEL_REPORT',
              actorUserId: currentUser.id,
              actorName: currentUser.name,
              timestamp: now,
              detail: `Committed ${importReport.importedActivitiesCount} Ag/Land rows from ${importReport.fileName}.`,
            },
          ],
          organizationUnitId: state.config.organizationUnitId,
          createdByUserId: currentUser.id,
          createdAt: now,
          updatedAt: now,
        },
        true
      );
      setSelectedAgId(repId);
      committedCount += 1;
    }

    if (importReport.parsedChuRows.length > 0) {
      const tplId = `std-tpl-imp-chu-${now}`;
      const tpl: StandardizedTemplate = {
        id: tplId,
        templateCode: `IMP-CHU-${String(now).slice(-4)}`,
        name: `Imported CHU Template (${importReport.fileName})`,
        nameOromo: `Unkaa CHU (${importReport.fileName})`,
        category: 'B_CHU_EMPLOYMENT',
        baseCatalogKey: 'CUSTOM',
        description: `Imported CHU employment rows from ${importReport.fileName}.`,
        frequency: 'MONTHLY',
        confidentiality: 'PUBLIC_INTERNAL',
        currentVersion: 1,
        createdByUserId: currentUser.id,
        updatedAt: now,
        versions: [
          {
            versionNumber: 1,
            status: 'PUBLISHED',
            publishedAt: now,
            publishedByUserId: currentUser.id,
            changeNote: `Imported CHU worksheet from ${importReport.fileName}.`,
            defaultFormulaRule: DEFAULT_FORMULA_RULE,
            configuredColumns: [],
            configuredAgeBands: ['15-17', '18-34', '35-59', '60-64'],
            configuredDisaggregations: ['MALE', 'FEMALE', 'TOTAL'],
            addedAgLandRows: [],
            retiredRowIds: [],
            rowOverrides: {},
            addedChuRows: importReport.parsedChuRows,
            addedBudgetRows: [],
          },
        ],
      };
      onSaveStandardizedTemplate(tpl, true);
      const repId = `std-rep-imp-chu-${now}`;
      onSaveStandardizedReport(
        {
          id: repId,
          reportCode: `BQQU-IMP-CHU-${String(now).slice(-4)}`,
          category: 'B_CHU_EMPLOYMENT',
          templateId: tplId,
          templateCode: tpl.templateCode,
          templateVersion: 1,
          revisionNumber: 1,
          reportingPeriodId: 'per-2018-adoolessa',
          locationId: targetLocId,
          confidentiality: 'PUBLIC_INTERNAL',
          status: 'DRAFT',
          header: { ...baseHeader, reportTitle: `CHU — ${importReport.fileName}` },
          formulaRule: DEFAULT_FORMULA_RULE,
          agLandRowEdits: {},
          agLandCustomRows: [],
          chuRowEdits: {},
          chuCustomRows: [],
          budgetRowEdits: {},
          budgetCustomRows: [],
          narrative: emptyNarrative,
          attachments: [],
          reviews: [],
          approvals: [],
          auditEvents: [
            {
              id: `aud-${now}-chu`,
              action: 'IMPORTED_CHU_REPORT',
              actorUserId: currentUser.id,
              actorName: currentUser.name,
              timestamp: now,
              detail: `Committed ${importReport.importedChuRowsCount} CHU rows from ${importReport.fileName}.`,
            },
          ],
          organizationUnitId: state.config.organizationUnitId,
          createdByUserId: currentUser.id,
          createdAt: now,
          updatedAt: now,
        },
        true
      );
      setSelectedChuId(repId);
      committedCount += 1;
    }

    if (importReport.parsedBudgetRows.length > 0) {
      const tplId = `std-tpl-imp-bud-${now}`;
      const tpl: StandardizedTemplate = {
        id: tplId,
        templateCode: `IMP-BUD-${String(now).slice(-4)}`,
        name: `Imported Budget Template (${importReport.fileName})`,
        nameOromo: `Unkaa Baajataa (${importReport.fileName})`,
        category: 'C_BUDGET_EXPENDITURE',
        baseCatalogKey: 'CUSTOM',
        description: `Imported budget & expenditure table from ${importReport.fileName}.`,
        frequency: 'MONTHLY',
        confidentiality: 'PUBLIC_INTERNAL',
        currentVersion: 1,
        createdByUserId: currentUser.id,
        updatedAt: now,
        versions: [
          {
            versionNumber: 1,
            status: 'PUBLISHED',
            publishedAt: now,
            publishedByUserId: currentUser.id,
            changeNote: `Imported budget worksheet from ${importReport.fileName}.`,
            defaultFormulaRule: DEFAULT_FORMULA_RULE,
            configuredColumns: [],
            configuredAgeBands: [],
            configuredDisaggregations: [],
            addedAgLandRows: [],
            retiredRowIds: [],
            rowOverrides: {},
            addedChuRows: [],
            addedBudgetRows: importReport.parsedBudgetRows,
          },
        ],
      };
      onSaveStandardizedTemplate(tpl, true);
      const repId = `std-rep-imp-bud-${now}`;
      onSaveStandardizedReport(
        {
          id: repId,
          reportCode: `BQQU-IMP-BUD-${String(now).slice(-4)}`,
          category: 'C_BUDGET_EXPENDITURE',
          templateId: tplId,
          templateCode: tpl.templateCode,
          templateVersion: 1,
          revisionNumber: 1,
          reportingPeriodId: 'per-2018-adoolessa',
          locationId: targetLocId,
          confidentiality: 'PUBLIC_INTERNAL',
          status: 'DRAFT',
          header: { ...baseHeader, reportTitle: `Budget — ${importReport.fileName}` },
          formulaRule: DEFAULT_FORMULA_RULE,
          agLandRowEdits: {},
          agLandCustomRows: [],
          chuRowEdits: {},
          chuCustomRows: [],
          budgetRowEdits: {},
          budgetCustomRows: [],
          narrative: emptyNarrative,
          attachments: [],
          reviews: [],
          approvals: [],
          auditEvents: [
            {
              id: `aud-${now}-bud`,
              action: 'IMPORTED_BUDGET_REPORT',
              actorUserId: currentUser.id,
              actorName: currentUser.name,
              timestamp: now,
              detail: `Committed ${importReport.importedBudgetRowsCount} budget lines from ${importReport.fileName}.`,
            },
          ],
          organizationUnitId: state.config.organizationUnitId,
          createdByUserId: currentUser.id,
          createdAt: now,
          updatedAt: now,
        },
        true
      );
      setSelectedBudgetId(repId);
      committedCount += 1;
    }

    if (committedCount > 0) {
      if (importReport.parsedAgLandRows.length > 0) setSectionTab('CAT_A_AGLAND');
      else if (importReport.parsedChuRows.length > 0) setSectionTab('CAT_B_CHU');
      else setSectionTab('CAT_C_BUDGET');
      notify(
        `Committed ${committedCount} versioned template(s) and draft report(s) from "${importReport.fileName}".`
      );
    }
  };

  const builderTpl =
    state.standardizedTemplates.find((t) => t.id === builderTplId) ||
    state.standardizedTemplates[0];
  const builderVer = builderTpl?.versions.find((v) => v.versionNumber === builderTpl.currentVersion);

  const handleAddTemplateActivity = () => {
    if (!canBuildTemplate) {
      notifyErr('Template edits require Supervisor or Admin template management privileges.');
      return;
    }
    if (!builderTpl || !builderVer || !newRowOromo.trim()) return;
    const newRow: AgLandActivityRow = {
      id: `ag-custom-${Date.now()}`,
      depth: 4,
      rowKind: 'ACTIVITY',
      tlCode: newRowTl.trim() || 'NEW',
      activityOromo: newRowOromo.trim(),
      activityEnglish: newRowEnglish.trim(),
      unitOriginal: newRowUnit,
      unitNormalized: newRowUnit,
      reservedGroup: '',
      functionalCategory: newRowCategory,
      bqquModule: 'M01',
      disaggregation: 'NONE',
      sortOrder: 9000 + builderVer.addedAgLandRows.length + 1,
      annualPlan: null,
      monthlyPlan: null,
      monthlyActual: null,
      quarterlyPlan: null,
      quarterlyActual: null,
      cumulativePlan: null,
      cumulativeActual: null,
    };
    const nextVer = {
      ...builderVer,
      addedAgLandRows: [...builderVer.addedAgLandRows, newRow],
    };
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        versions: builderTpl.versions.map((v) =>
          v.versionNumber === builderVer.versionNumber ? nextVer : v
        ),
        updatedAt: Date.now(),
      },
      false
    );
    setNewRowTl('');
    setNewRowOromo('');
    setNewRowEnglish('');
    notify(`Added custom activity "${newRow.tlCode} ${newRow.activityOromo}" to ${builderTpl.templateCode} v${builderTpl.currentVersion}.`);
  };

  const handlePublishNewTemplateVersion = () => {
    if (!canBuildTemplate) {
      notifyErr('Publishing template versions requires Supervisor or Admin privileges.');
      return;
    }
    if (!builderTpl || !builderVer) return;
    const nextVerNum = builderTpl.currentVersion + 1;
    const retiredPrev = builderTpl.versions.map((v) =>
      v.versionNumber === builderTpl.currentVersion ? { ...v, status: 'RETIRED' as const } : v
    );
    const newVer = {
      ...builderVer,
      versionNumber: nextVerNum,
      status: 'PUBLISHED' as const,
      publishedAt: Date.now(),
      publishedByUserId: currentUser.id,
      changeNote: `Published v${nextVerNum} from Template Builder (previous version retired; historical reports locked to v${builderTpl.currentVersion}).`,
    };
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        currentVersion: nextVerNum,
        versions: [...retiredPrev, newVer],
        updatedAt: Date.now(),
      },
      false
    );
    notify(`Published ${builderTpl.templateCode} v${nextVerNum}. Historical reports remain locked to v${builderTpl.currentVersion}.`);
  };

  const handleUpdateTemplateFormula = (
    field: 'monthlyMode' | 'quarterlyMode' | 'cumulativeMode' | 'annualMode',
    mode: FormulaDenominatorMode
  ) => {
    if (!builderTpl || !builderVer) return;
    const nextVer = {
      ...builderVer,
      defaultFormulaRule: {
        ...builderVer.defaultFormulaRule,
        [field]: mode,
      },
    };
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        versions: builderTpl.versions.map((v) =>
          v.versionNumber === builderVer.versionNumber ? nextVer : v
        ),
        updatedAt: Date.now(),
      },
      false
    );
    notify(`Updated ${field} denominator rule to ${mode}.`);
  };

  const handleUpdateTemplateFrequency = (frequency: ReportingFrequency) => {
    if (!builderTpl) return;
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        frequency,
        updatedAt: Date.now(),
      },
      false
    );
    notify(`Updated ${builderTpl.templateCode} reporting frequency to ${frequency}.`);
  };

  const handleUpdateFormulaPrecision = (precision: number) => {
    if (!builderTpl || !builderVer) return;
    const nextVer = {
      ...builderVer,
      defaultFormulaRule: {
        ...builderVer.defaultFormulaRule,
        decimalPrecision: precision,
      },
    };
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        versions: builderTpl.versions.map((v) =>
          v.versionNumber === builderVer.versionNumber ? nextVer : v
        ),
        updatedAt: Date.now(),
      },
      false
    );
    notify(`Updated decimal precision to ${precision}.`);
  };

  const builderTemplateRows = useMemo(() => {
    if (!builderTpl || !builderVer) return [];
    const base =
      builderTpl.baseCatalogKey === 'UNKAA_2018_V1'
        ? getSeededUnkaaRows()
        : builderTpl.baseCatalogKey === 'CHU_2018_V1'
          ? getSeededChuRows()
          : builderTpl.baseCatalogKey === 'BUDGET_2018_V1'
            ? getSeededBudgetRows()
            : [];
    const custom =
      builderTpl.category === 'A_AG_LAND'
        ? builderVer.addedAgLandRows
        : builderTpl.category === 'B_CHU_EMPLOYMENT'
          ? builderVer.addedChuRows
          : builderTpl.category === 'C_BUDGET_EXPENDITURE'
            ? builderVer.addedBudgetRows
            : [];
    const retiredSet = new Set(builderVer.retiredRowIds);
    const merged = [...base, ...custom].map((row) => {
      const ov = builderVer.rowOverrides[row.id] || {};
      const r = row as {
        id: string;
        sortOrder: number;
        tlCode?: string;
        budgetCode?: string;
        activityOromo?: string;
        descriptionOromo?: string;
      };
      return {
        id: r.id,
        tlCode: (ov.tlCode as string) ?? r.tlCode ?? r.budgetCode ?? '',
        labelOromo:
          (ov.activityOromo as string) ??
          (ov as { descriptionOromo?: string }).descriptionOromo ??
          r.activityOromo ??
          r.descriptionOromo ??
          '',
        sortOrder: typeof ov.sortOrder === 'number' ? ov.sortOrder : r.sortOrder,
        retired: retiredSet.has(r.id) || Boolean(ov.retired),
      };
    });
    merged.sort((a, b) => a.sortOrder - b.sortOrder);
    const q = builderRowSearch.trim().toLowerCase();
    return q
      ? merged.filter(
          (m) =>
            m.tlCode.toLowerCase().includes(q) ||
            m.labelOromo.toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q)
        )
      : merged;
  }, [builderTpl, builderVer, builderRowSearch]);

  const handleToggleRetireTemplateRow = (rowId: string, currentlyRetired: boolean) => {
    if (!builderTpl || !builderVer) return;
    const nextRetired = currentlyRetired
      ? builderVer.retiredRowIds.filter((id) => id !== rowId)
      : [...builderVer.retiredRowIds, rowId];
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        versions: builderTpl.versions.map((v) =>
          v.versionNumber === builderVer.versionNumber ? { ...v, retiredRowIds: nextRetired } : v
        ),
        updatedAt: Date.now(),
      },
      false
    );
    notify(currentlyRetired ? `Restored row ${rowId}.` : `Retired row ${rowId} in template v${builderVer.versionNumber}.`);
  };

  const handleRenameTemplateRowCode = (rowId: string, nextTlCode: string) => {
    if (!builderTpl || !builderVer) return;
    const prevOv = builderVer.rowOverrides[rowId] || {};
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        versions: builderTpl.versions.map((v) =>
          v.versionNumber === builderVer.versionNumber
            ? {
                ...v,
                rowOverrides: {
                  ...v.rowOverrides,
                  [rowId]: { ...prevOv, tlCode: nextTlCode },
                },
              }
            : v
        ),
        updatedAt: Date.now(),
      },
      false
    );
  };

  const handleReorderTemplateRow = (rowId: string, direction: 'UP' | 'DOWN') => {
    if (!builderTpl || !builderVer) return;
    const idx = builderTemplateRows.findIndex((r) => r.id === rowId);
    if (idx < 0) return;
    const swapIdx = direction === 'UP' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= builderTemplateRows.length) return;
    const curr = builderTemplateRows[idx];
    const target = builderTemplateRows[swapIdx];
    const nextOverrides = {
      ...builderVer.rowOverrides,
      [curr.id]: { ...(builderVer.rowOverrides[curr.id] || {}), sortOrder: target.sortOrder },
      [target.id]: { ...(builderVer.rowOverrides[target.id] || {}), sortOrder: curr.sortOrder },
    };
    onSaveStandardizedTemplate(
      {
        ...builderTpl,
        versions: builderTpl.versions.map((v) =>
          v.versionNumber === builderVer.versionNumber
            ? { ...v, rowOverrides: nextOverrides }
            : v
        ),
        updatedAt: Date.now(),
      },
      false
    );
  };

  const handleUpdateReportHeader = (
    rep: StandardizedReportInstance,
    patch: Partial<StandardizedReportHeader>
  ) => {
    if (rep.status === 'APPROVED' || rep.status === 'ARCHIVED') return;
    onSaveStandardizedReport(
      {
        ...rep,
        header: { ...rep.header, ...patch },
        updatedAt: Date.now(),
      },
      false
    );
  };

  const activeExportReport =
    sectionTab === 'CAT_B_CHU'
      ? activeChuReport
      : sectionTab === 'CAT_C_BUDGET'
        ? activeBudgetReport
        : sectionTab === 'CAT_D_CONSOLIDATED'
          ? activeConsReport
          : activeAgReport;

  // Consolidated summaries (strictly separated domains)
  const consolidatedSummary = useMemo(() => {
    const activeAg = agLandRows.filter((r) => !r.retired && r.rowKind !== 'SECTION' && r.rowKind !== 'SUBSECTION');
    const populatedAg = activeAg.filter(
      (r) => r.annualPlan !== null || r.monthlyActual !== null || r.cumulativeActual !== null
    );
    const exceedsAg = populatedAg.filter(
      (r) => computeAgLandRowMetrics(r, activeAgReport?.formulaRule).annualPct.exceedsTarget
    );

    const chuIndicators = chuRows.filter((r) => r.rowKind === 'INDICATOR' && !r.retired);
    const totalPermActual = chuIndicators.reduce((acc, r) => acc + (r.permanent.cumulativeActual ?? 0), 0);
    const totalTempActual = chuIndicators.reduce((acc, r) => acc + (r.temporary.cumulativeActual ?? 0), 0);
    const totalCombActual = chuIndicators.reduce((acc, r) => acc + (r.combined.cumulativeActual ?? 0), 0);
    const budgetSum = summarizeBudgetReport(budgetRows);

    return {
      totalAgRows: agLandRows.length,
      populatedAgCount: populatedAg.length,
      exceedsAgCount: exceedsAg.length,
      chuIndicatorCount: chuIndicators.length,
      totalPermActual,
      totalTempActual,
      totalCombActual,
      budgetSum,
    };
  }, [agLandRows, activeAgReport, chuRows, budgetRows]);

  return (
    <div className="space-y-5">
      {/* Workspace Header & Export Actions */}
      <PageHeader
        eyebrow="Oromia Bureau of Agriculture & Natural Resources"
        title="BQQU Smart — Standardized Planning & Reporting Workspace"
        subtitle="Unkaa Qonnaa fi Lafaa · CHU Rural Employment · Budget & Expenditure · Consolidated Reporting"
        meta={
          <div className="space-y-2 w-full no-print">
            <div className="flex flex-wrap items-center gap-2">
              {onNavigate && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onNavigate('planning', 'annual', {
                        departmentCode: ctxDeptCode,
                        periodTier: ctxTier,
                      })
                    }
                  >
                    ← Planning
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onNavigate('planning', 'monitoring_indicators', {
                        departmentCode: ctxDeptCode,
                        periodTier: ctxTier,
                      })
                    }
                  >
                    Implementation Updates
                  </Button>
                </>
              )}
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Reporting period tiers">
                {(['ANNUAL', 'QUARTERLY', 'MONTHLY', 'WEEKLY'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => {
                      setCtxTier(tier);
                      setSectionTab('DEPARTMENTAL_CONTEXT');
                    }}
                    className={`min-h-[32px] rounded-md px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                      ctxTier === tier
                        ? 'bg-[#0F2942] text-white'
                        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {tier.charAt(0) + tier.slice(1).toLowerCase()}
                  </button>
                ))}
              </div>
            </div>
            {onNavigate && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
                <span className="font-semibold text-slate-800">Planning &amp; Monitoring Links:</span>
                <button type="button" onClick={() => setSectionTab('VISUAL_ANALYTICS')} className="inline-flex items-center gap-1 font-medium text-[#0F2942] hover:underline cursor-pointer">
                  <BarChart3 className="h-3 w-3" /> Interactive Charts (PNG/PDF)
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'dashboard')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Overview Dashboard
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'strategic')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Strategic Plans
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'annual')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Annual Plans
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'quarterly_monthly')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Quarterly &amp; Monthly Plans
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'weekly_daily')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Weekly &amp; Daily Plans
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'monitoring_indicators')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Performance Indicators &amp; Planned vs Actual
                </button>
                <button type="button" onClick={() => onNavigate('planning', 'budget_corrective')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Corrective Actions
                </button>
                <button type="button" onClick={() => onNavigate('audit')} className="hover:text-[#0F2942] hover:underline cursor-pointer">
                  Audit &amp; Revision History
                </button>
              </div>
            )}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 no-print">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowEnglish((v) => !v)}
            >
              {showEnglish ? 'Oromo + English' : 'Afaan Oromoo Only'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#15803D]" />}
              onClick={() => {
                exportStandardizedExcelWorkbook({
                  agLandReport: activeAgReport,
                  chuReport: activeChuReport,
                  budgetReport: activeBudgetReport,
                  consolidatedReport: activeConsReport,
                  templates: state.standardizedTemplates,
                  includeEnglish: showEnglish,
                  fileName: `${activeExportReport?.reportCode || 'BQQU-REPORT'}.xlsx`,
                });
                notify('Exported multi-sheet Excel (.xlsx) workbook offline.');
              }}
            >
              Export Excel (.xlsx)
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#0F2942]" />}
              onClick={() => {
                exportMaster294DepartmentExcelWorkbook({
                  departmentCodes: sectionTab === 'DEPARTMENTAL_CONTEXT' && ctxDeptCode !== 'ALL' ? [ctxDeptCode] : undefined,
                  standardizedReports: readableStandardizedReports,
                  annualPlans: state.annualPlans,
                  quarterlyPlans: state.quarterlyPlans,
                  monthlyPlans: state.monthlyPlans,
                  weeklyPlans: state.weeklyPlans,
                  fileName: `BQQU-294Col-${sectionTab === 'DEPARTMENTAL_CONTEXT' ? ctxDeptCode : '18Depts'}.xlsx`,
                });
                notify(
                  `Exported approved 294-column institutional Excel workbook (${sectionTab === 'DEPARTMENTAL_CONTEXT' ? ctxDeptCode : 'all 18 departments'}).`
                );
              }}
            >
              Export 294-Col (.xlsx)
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<Download className="h-3.5 w-3.5 text-[#0F2942]" />}
              onClick={() => {
                if (!activeExportReport) return;
                exportStandardizedPdfReport({
                  report: activeExportReport,
                  templates: state.standardizedTemplates,
                  linkedAgLand: activeAgReport,
                  linkedChu: activeChuReport,
                  linkedBudget: activeBudgetReport,
                  includeEnglish: showEnglish,
                  fileName: `${activeExportReport.reportCode}.pdf`,
                });
                notify(`Exported institutional PDF (${activeExportReport.reportCode}.pdf) offline.`);
              }}
            >
              Export PDF
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (!activeExportReport) return;
                exportStandardizedJsonBackup({
                  report: activeExportReport,
                  templates: state.standardizedTemplates,
                  fileName: `${activeExportReport.reportCode}.json`,
                });
                notify(`Exported JSON backup (${activeExportReport.reportCode}.json).`);
              }}
            >
              JSON
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Printer className="h-3.5 w-3.5" />}
              onClick={() =>
                dispatchScreenPrint(
                  activeExportReport?.header.reportTitle || 'BQQU Standardized Institutional Report',
                  activeExportReport?.reportCode,
                  `${activeExportReport?.reportCode || 'bqqu-standardized-report'}.html`
                )
              }
            >
              Print Preview
            </Button>
          </div>
        }
      />

      {/* 5 Main Reporting Categories + Visualization + Engineering Tools Tabs */}
      <StandardTabs<WorkspaceSectionTab>
        className="no-print"
        ariaLabel="Standardized reporting categories"
        variant="segmented"
        activeTab={sectionTab}
        onChange={setSectionTab}
        tabs={[
          { id: 'DEPARTMENTAL_CONTEXT', label: 'Departmental & Plan-Linked (18)' },
          { id: 'CAT_A_AGLAND', label: 'A · Agricultural & Land (4,345)' },
          { id: 'CAT_B_CHU', label: 'B · CHU Employment (198)' },
          { id: 'CAT_C_BUDGET', label: 'C · Budget & Expenditure (56)' },
          { id: 'CAT_D_CONSOLIDATED', label: 'D · Consolidated Report' },
          { id: 'CAT_E_OPERATIONAL', label: 'E · M01–M15 & O4 Reports' },
          { id: 'VISUAL_ANALYTICS', label: 'Visual Analytics (Charts)' },
          {
            id: 'DATA_QUALITY',
            label: `Data Integrity (${integritySweep.averageQualityScore}/100 · ${qualityBundle.issues.length})`,
          },
          { id: 'EXCEL_IMPORT', label: 'Excel Import' },
          { id: 'TEMPLATE_BUILDER', label: 'Template Builder & Mapping' },
          { id: 'APPROVAL_ARCHIVE', label: 'Approvals & Archive' },
        ]}
      />

      {statusMessage && (
        <InlineAlert
          className="no-print"
          tone="success"
          action={
            <Button variant="ghost" size="sm" onClick={() => setStatusMessage(null)}>
              Dismiss
            </Button>
          }
        >
          {statusMessage}
        </InlineAlert>
      )}

      {errorBanner && (
        <InlineAlert
          className="no-print"
          tone="danger"
          action={
            <Button variant="ghost" size="sm" onClick={() => setErrorBanner(null)}>
              Dismiss
            </Button>
          }
        >
          {errorBanner}
        </InlineAlert>
      )}

      {/* ==================== CATEGORY A: AGRICULTURAL & LAND ==================== */}
      {sectionTab === 'CAT_A_AGLAND' && activeAgReport && (
        <div className="space-y-4">
          <ReportHeaderBar
            report={activeAgReport}
            reports={agLandReports}
            integrityAudit={agAudit}
            onOpenIntegrity={() => {
              setInspectedAuditReportId(activeAgReport.id);
              setSectionTab('DATA_QUALITY');
            }}
            onSelectReport={setSelectedAgId}
            onTransition={handleTransitionStatus}
            onCreateRevision={handleCreateAuthorizedRevision}
            onUpdateHeader={(patch) => handleUpdateReportHeader(activeAgReport, patch)}
            canApprove={canApprove}
            canReview={canReview}
            canEdit={canCreateOrEdit}
          />
          <AgLandRegisterGrid
            report={activeAgReport}
            rows={agLandRows}
            showEnglish={showEnglish}
            canEdit={canCreateOrEdit}
            onUpdateRow={handleUpdateAgLandRow}
            onBulkCopyValues={handleBulkCopyAgLand}
            onAutoSyncModules={handleAutoSyncModules}
          />
        </div>
      )}

      {/* ==================== CATEGORY B: CHU EMPLOYMENT ==================== */}
      {sectionTab === 'CAT_B_CHU' && activeChuReport && (
        <div className="space-y-4">
          <ReportHeaderBar
            report={activeChuReport}
            reports={chuReports}
            integrityAudit={chuAudit}
            onOpenIntegrity={() => {
              setInspectedAuditReportId(activeChuReport.id);
              setSectionTab('DATA_QUALITY');
            }}
            onSelectReport={setSelectedChuId}
            onTransition={handleTransitionStatus}
            onCreateRevision={handleCreateAuthorizedRevision}
            onUpdateHeader={(patch) => handleUpdateReportHeader(activeChuReport, patch)}
            canApprove={canApprove}
            canReview={canReview}
            canEdit={canCreateOrEdit}
          />
          <ChuEmploymentGrid
            report={activeChuReport}
            rows={chuRows}
            showEnglish={showEnglish}
            canEdit={canCreateOrEdit}
            onUpdateRow={handleUpdateChuRow}
          />
        </div>
      )}

      {/* ==================== CATEGORY C: BUDGET & EXPENDITURE ==================== */}
      {sectionTab === 'CAT_C_BUDGET' && activeBudgetReport && (
        <div className="space-y-4">
          <ReportHeaderBar
            report={activeBudgetReport}
            reports={budgetReports}
            integrityAudit={budgetAudit}
            onOpenIntegrity={() => {
              setInspectedAuditReportId(activeBudgetReport.id);
              setSectionTab('DATA_QUALITY');
            }}
            onSelectReport={setSelectedBudgetId}
            onTransition={handleTransitionStatus}
            onCreateRevision={handleCreateAuthorizedRevision}
            onUpdateHeader={(patch) => handleUpdateReportHeader(activeBudgetReport, patch)}
            canApprove={canApprove}
            canReview={canReview}
            canEdit={canCreateOrEdit}
          />
          <BudgetExpenditureGrid
            report={activeBudgetReport}
            rows={budgetRows}
            showEnglish={showEnglish}
            canEdit={canCreateOrEdit}
            onUpdateRow={handleUpdateBudgetRow}
          />
        </div>
      )}

      {/* ==================== CATEGORY D: CONSOLIDATED REPORT ==================== */}
      {sectionTab === 'CAT_D_CONSOLIDATED' && activeConsReport && (
        <div className="space-y-4">
          <ReportHeaderBar
            report={activeConsReport}
            reports={consolidatedReports}
            integrityAudit={consAudit}
            onOpenIntegrity={() => {
              setInspectedAuditReportId(activeConsReport.id);
              setSectionTab('DATA_QUALITY');
            }}
            onSelectReport={setSelectedConsId}
            onTransition={handleTransitionStatus}
            onCreateRevision={handleCreateAuthorizedRevision}
            onUpdateHeader={(patch) => handleUpdateReportHeader(activeConsReport, patch)}
            canApprove={canApprove}
            canReview={canReview}
            canEdit={canCreateOrEdit}
          />

          {/* Part I, II, III Separated Domain Cards (No Misleading Blended Score!) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card padding="sm" className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-bold text-[#0F2942]">
                  Part I — Physical Performance (Unkaa Qonnaa fi Lafaa)
                </div>
                {activeAgReport && <StatusBadge status={activeAgReport.status} />}
              </div>
              <div className="text-xs text-slate-500">
                Source: <span className="font-mono">{activeAgReport?.reportCode}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-slate-500 font-sans">Total Indicators</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.totalAgRows.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Populated Rows</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.populatedAgCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">&gt;100% Exceeding</div>
                  <div className="text-base font-bold text-amber-700">
                    {consolidatedSummary.exceedsAgCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Quality Alerts</div>
                  <div className="text-base font-bold text-slate-900">
                    {qualityBundle.agCount}
                  </div>
                </div>
              </div>
            </Card>

            <Card padding="sm" className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-bold text-[#0F2942]">
                  Part II — Employment Performance (CHU)
                </div>
                {activeChuReport && <StatusBadge status={activeChuReport.status} />}
              </div>
              <div className="text-xs text-slate-500">
                Source: <span className="font-mono">{activeChuReport?.reportCode}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-slate-500 font-sans">Permanent Cum.</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.totalPermActual.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Temporary Cum.</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.totalTempActual.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Combined Cum.</div>
                  <div className="text-base font-bold text-[#15803D]">
                    {consolidatedSummary.totalCombActual.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Active Metrics</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.chuIndicatorCount}
                  </div>
                </div>
              </div>
            </Card>

            <Card padding="sm" className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-bold text-[#0F2942]">
                  Part III — Financial Performance (Budget)
                </div>
                {activeBudgetReport && <StatusBadge status={activeBudgetReport.status} />}
              </div>
              <div className="text-xs text-slate-500">
                Source: <span className="font-mono">{activeBudgetReport?.reportCode}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-slate-500 font-sans">Annual Plan</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.budgetSum.totalAnnualPlan !== null
                      ? `${consolidatedSummary.budgetSum.totalAnnualPlan.toLocaleString()} ETB`
                      : 'Not Entered'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Actual Expenditure</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.budgetSum.expenditureLedgerAvailable &&
                    consolidatedSummary.budgetSum.totalCumActual !== null
                      ? `${consolidatedSummary.budgetSum.totalCumActual.toLocaleString()} ETB`
                      : 'Not Recorded'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Utilization %</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.budgetSum.utilizationPct.display}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-sans">Budget Lines</div>
                  <div className="text-base font-bold text-slate-900">
                    {consolidatedSummary.budgetSum.lineCount}
                  </div>
                </div>
              </div>
            </Card>
          </div>

          {/* Part IV — Narrative Performance Assessment */}
          <Card padding="sm" className="space-y-3">
            <SectionHeader title="Part IV — Narrative Performance Assessment" />
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {(
                [
                  { key: 'majorAchievements', label: '1. Major Achievements' },
                  { key: 'activitiesNotImplemented', label: '2. Activities Not Implemented' },
                  { key: 'reasonsForUnderperformance', label: '3. Reasons for Underperformance' },
                  { key: 'implementationChallenges', label: '4. Implementation Challenges' },
                  { key: 'resourceConstraints', label: '5. Resource Constraints' },
                  { key: 'correctiveMeasures', label: '6. Corrective Measures' },
                  { key: 'recommendations', label: '7. Recommendations' },
                  { key: 'nextPeriodPriorities', label: '8. Next-Period Priorities' },
                ] as Array<{ key: keyof ConsolidatedNarrative; label: string }>
              ).map((item) => (
                <FormField key={item.key} label={item.label}>
                  <StandardTextarea
                    rows={2}
                    disabled={!canCreateOrEdit || activeConsReport.status === 'APPROVED'}
                    value={activeConsReport.narrative[item.key]}
                    onChange={(e) => handleUpdateNarrative(item.key, e.target.value)}
                  />
                </FormField>
              ))}
            </div>
          </Card>

          {/* Part V — Approval & Accountability */}
          <Card padding="sm" className="space-y-2 text-xs">
            <SectionHeader title="Part V — Approval, Accountability & Revision History" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <div className="text-slate-500">Prepared By</div>
                <div className="font-medium text-slate-900">{activeConsReport.header.preparedBy || '—'}</div>
              </div>
              <div>
                <div className="text-slate-500">Reviewed By</div>
                <div className="font-medium text-slate-900">{activeConsReport.header.reviewedBy || 'Pending Review'}</div>
              </div>
              <div>
                <div className="text-slate-500">Approved By</div>
                <div className="font-medium text-slate-900">{activeConsReport.header.approvedBy || 'Pending Final Approval'}</div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* ==================== CATEGORY E: EXISTING M01-M15 & O4 REPORTS ==================== */}
      {sectionTab === 'CAT_E_OPERATIONAL' && (
        <ReportingManagementWorkspace
          state={state}
          currentUser={currentUser}
          onSaveReportingPeriod={onSaveReportingPeriod}
          onSaveReportTemplate={onSaveReportTemplate}
          onSaveReport={onSaveReport}
          onSaveO4Template={onSaveO4Template}
          onSaveO4Report={onSaveO4Report}
        />
      )}

      {/* ==================== DEPARTMENTAL & PLAN-LINKED REPORTING (18 DEPTS · 294-COL) ==================== */}
      {sectionTab === 'DEPARTMENTAL_CONTEXT' && (
        <div className="space-y-4">
          <Card padding="sm" className="space-y-3">
            <SectionHeader
              title="18-Department Plan-Linked & Periodic Reporting Console"
              subtitle="Prefill reporting drafts directly from approved Annual/Quarterly/Monthly/Weekly plans, preserve DEC-002 unconfirmed units & 151 non-numeric markers, and enforce evidence & period-lock rules."
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#15803D]" />}
                  onClick={() => {
                    exportMaster294DepartmentExcelWorkbook({
                      departmentCodes: ctxDeptCode === 'ALL' ? undefined : [ctxDeptCode],
                      standardizedReports: readableStandardizedReports,
                      annualPlans: state.annualPlans,
                      quarterlyPlans: state.quarterlyPlans,
                      monthlyPlans: state.monthlyPlans,
                      weeklyPlans: state.weeklyPlans,
                      fileName: `BQQU-294Col-${ctxDeptCode}.xlsx`,
                    });
                    notify(`Exported 294-column institutional Excel workbook for ${ctxDeptCode}.`);
                  }}
                >
                  Export {ctxDeptCode} 294-Col (.xlsx)
                </Button>
              }
            />

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <FormField label="Department (D01–D18)">
                <StandardSelect value={ctxDeptCode} onChange={(e) => setCtxDeptCode(e.target.value)}>
                  {DEPARTMENT_REPORTING_CONFIGS.map((d) => (
                    <option key={d.code} value={d.code}>
                      {d.code} · {d.name} ({d.canonicalActivitiesCount})
                    </option>
                  ))}
                </StandardSelect>
              </FormField>
              <FormField label="Reporting Tier">
                <StandardSelect
                  value={ctxTier}
                  onChange={(e) => setCtxTier(e.target.value as ReportingTier)}
                >
                  <option value="ANNUAL">Annual</option>
                  <option value="QUARTERLY">Quarterly</option>
                  <option value="MONTHLY">Monthly</option>
                  <option value="WEEKLY">Weekly</option>
                </StandardSelect>
              </FormField>
              <FormField label="Fiscal Period">
                <StandardSelect value={ctxPeriodId} onChange={(e) => setCtxPeriodId(e.target.value)}>
                  {state.reportingPeriods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.periodCode} · {p.label} ({p.status})
                    </option>
                  ))}
                </StandardSelect>
              </FormField>
              <FormField label="Approved Plan / Canonical Activity">
                <StandardSelect
                  value={deptApprovedPlans.length > 0 ? ctxSelectedPlanId || deptApprovedPlans[0].planId : ctxSelectedActivityId || deptCanonicalActivities[0]?.canonicalActivityId || ''}
                  onChange={(e) =>
                    deptApprovedPlans.length > 0
                      ? setCtxSelectedPlanId(e.target.value)
                      : setCtxSelectedActivityId(e.target.value)
                  }
                >
                  {deptApprovedPlans.length > 0
                    ? deptApprovedPlans.map((p) => (
                        <option key={p.planId} value={p.planId}>
                          {p.planCode} · {p.title} ({p.plannedTarget ?? '—'} {p.targetUnit})
                        </option>
                      ))
                    : deptCanonicalActivities.map((a) => (
                        <option key={a.canonicalActivityId} value={a.canonicalActivityId}>
                          {a.canonicalActivityId} · {a.sourceWording.slice(0, 60)}
                        </option>
                      ))}
                </StandardSelect>
              </FormField>
            </div>

            <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-600 sm:grid-cols-5">
              <div>
                Primary Module: <span className="font-mono font-semibold text-[#0F2942]">{selectedDeptConfig.primaryModule}</span>
              </div>
              <div>
                Canonical Activities: <span className="font-mono font-semibold">{selectedDeptConfig.canonicalActivitiesCount}</span>
              </div>
              <div>
                Unconfirmed Units (DEC-002): <span className="font-mono font-semibold text-amber-700">{selectedDeptConfig.unitsRequiringConfirmation}</span>
              </div>
              <div>
                Non-Numeric Markers: <span className="font-mono font-semibold">{selectedDeptConfig.nonNumericMarkersCount}</span>
              </div>
              <div>
                Policy Draft: <span className="font-mono">{selectedDeptConfig.workflowPolicyStatus}</span>
              </div>
            </div>

            {ctxPeriodCheck.isClosed && (
              <InlineAlert tone={ctxPeriodCheck.allowed ? 'info' : 'warning'} title="Reporting Period Lock Active">
                <div className="space-y-2">
                  <div>
                    {ctxPeriodCheck.reason ||
                      `Period ${ctxPeriodCheck.period?.periodCode || ctxPeriodId} is closed. Submissions are locked unless explicitly reopened by Admin.`}
                  </div>
                  {(currentUser.roleCode === 'ADMIN' || roleProfile.canManageConfig) && (
                    <StandardInput
                      type="text"
                      value={ctxAdminReopenReason}
                      onChange={(e) => setCtxAdminReopenReason(e.target.value)}
                      placeholder="Enter documented Admin reopen justification (min 5 chars)..."
                      className="max-w-lg min-h-[34px]"
                    />
                  )}
                </div>
              </InlineAlert>
            )}

            {canCreateOrEdit && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-xs text-slate-600">
                  {deptApprovedPlans.length > 0
                    ? `${deptApprovedPlans.length} approved ${ctxTier} plan(s) available for ${ctxDeptCode}.`
                    : `No approved ${ctxTier} plans found for ${ctxDeptCode}; drafting directly from canonical activity register.`}
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<FilePlus2 className="h-3.5 w-3.5" />}
                  onClick={handlePrefillContextualReportFromPlan}
                >
                  Prefill Draft from {deptApprovedPlans.length > 0 ? 'Approved Plan' : 'Canonical Activity'}
                </Button>
              </div>
            )}
          </Card>

          {activeCtxReport ? (
            <div className="space-y-4">
              <ReportHeaderBar
                report={activeCtxReport}
                reports={contextualDeptReports}
                integrityAudit={integritySweep.auditsByReportId[activeCtxReport.id]}
                onSelectReport={setCtxSelectedReportId}
                onTransition={(rep, nextSt, comment) =>
                  handleTransitionStatus(rep, nextSt, comment || ctxReturnComment)
                }
                onCreateRevision={handleCreateAuthorizedRevision}
                onUpdateHeader={(patch) => handleUpdateReportHeader(activeCtxReport, patch)}
                canApprove={canApprove}
                canReview={canReview}
                canEdit={canCreateOrEdit}
              />

              {/* Evidence Traceability & Truth Rule Banner */}
              {(() => {
                const ev =
                  activeCtxReport.evidenceCompletenessSummary ||
                  evaluateReportEvidenceCompleteness(activeCtxReport);
                const rollup = aggregateContextualEntriesMetrics(activeCtxReport.contextualEntries || []);
                const relatedRevs = readableStandardizedReports.filter(
                  (r) =>
                    r.id === activeCtxReport.id ||
                    r.revisionOfReportId === activeCtxReport.id ||
                    (activeCtxReport.revisionOfReportId &&
                      (r.id === activeCtxReport.revisionOfReportId ||
                        r.revisionOfReportId === activeCtxReport.revisionOfReportId))
                );
                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <MetricCard
                        label="Contextual Plan Total"
                        value={rollup.totalPlan !== null ? rollup.totalPlan.toLocaleString() : 'Not Set'}
                        detail={`${rollup.entryCount} linked row(s)`}
                      />
                      <MetricCard
                        label="Contextual Actual"
                        value={rollup.totalActual !== null ? rollup.totalActual.toLocaleString() : 'Blank'}
                        detail={
                          rollup.periodComparison.trend !== 'UNAVAILABLE'
                            ? `Prior delta: ${rollup.periodComparison.deltaAbsolute ?? '—'} (${rollup.periodComparison.deltaPct ?? '—'}%)`
                            : 'No prior period comparison'
                        }
                      />
                      <MetricCard
                        label="Variance / Achievement"
                        value={rollup.achievementPct !== null ? `${rollup.achievementPct}%` : 'Blank'}
                        detail={`Variance: ${rollup.totalVariance ?? '—'} (Actual − Plan)`}
                        tone="navy"
                      />
                      <MetricCard
                        label="Evidence Truth State"
                        value={ev.resultsVerifiedByReviewer ? 'Reviewer Verified' : 'Awaiting Review'}
                        detail={`${ev.verificationState} · ${ev.attachedEvidenceCount} doc(s), ${ev.checksumVerifiedCount} SHA-verified`}
                        tone={ev.resultsVerifiedByReviewer && ev.checksumVerifiedCount > 0 ? 'green' : 'warning'}
                      />
                    </div>

                    {ev.notes.length > 0 && (
                      <InlineAlert tone={ev.resultsVerifiedByReviewer ? 'info' : 'warning'} title="Evidence & Verification Guardrail">
                        {ev.notes.join(' ')}
                      </InlineAlert>
                    )}

                    <DataTableContainer
                      title={`Plan-Linked Performance Entries — ${activeCtxReport.reportCode}`}
                      subtitle="Variance = Actual − Plan. Zero or blank plan yields blank achievement; numeric 0 actual over positive plan yields 0.0%."
                    >
                      {(activeCtxReport.contextualEntries || []).length === 0 ? (
                        <div className="p-4 text-xs text-slate-500">
                          No plan-linked contextual entries yet on this report. Click "Prefill Draft from Approved Plan" above to create a linked draft.
                        </div>
                      ) : (
                        <table className="w-full text-xs border-collapse">
                          <thead className="bg-slate-50 text-slate-700">
                            <tr>
                              <th className="border-b border-slate-200 px-3 py-2 text-left">Plan / Canonical Activity</th>
                              <th className="border-b border-slate-200 px-3 py-2 text-left">Unit &amp; DEC-002 Status</th>
                              <th className="border-b border-slate-200 px-3 py-2 text-right">Planned Target</th>
                              <th className="border-b border-slate-200 px-3 py-2 text-right">Actual Achieved</th>
                              <th className="border-b border-slate-200 px-3 py-2 text-right">Prior Period</th>
                              <th className="border-b border-slate-200 px-3 py-2 text-right">Variance</th>
                              <th className="border-b border-slate-200 px-3 py-2 text-right">Achievement %</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {(activeCtxReport.contextualEntries || []).map((ce) => {
                              const calc = computeMasterVarianceAndAchievement(
                                ce.plannedTarget,
                                ce.actualAchieved,
                                1
                              );
                              const comp = compareReportingPeriods(ce.actualAchieved, ce.previousPeriodActual);
                              const locked =
                                activeCtxReport.status === 'APPROVED' ||
                                activeCtxReport.status === 'ARCHIVED' ||
                                !canCreateOrEdit;
                              return (
                                <tr key={ce.id}>
                                  <td className="px-3 py-2">
                                    <div className="font-semibold text-slate-900">{ce.activityTitle}</div>
                                    <div className="font-mono text-[11px] text-slate-500">
                                      {ce.planCode || 'Direct'} · {ce.canonicalActivityId || 'Custom'} · {ce.planLevel}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2">
                                    <div>{ce.unit || '—'}</div>
                                    {ce.unitStatus === 'Unit needs department confirmation' && (
                                      <div className="text-[11px] font-medium text-amber-700">
                                        Pending dept confirmation (DEC-002)
                                      </div>
                                    )}
                                    {ce.isNonNumericHistoricalRef && (
                                      <div className="text-[11px] text-slate-500">
                                        Hist marker: {ce.historicalTargetMarker}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                                    {ce.plannedTarget ?? '—'}
                                  </td>
                                  <td className="px-3 py-2 text-right">
                                    <input
                                      type="number"
                                      disabled={locked}
                                      aria-label={`Actual achieved for ${ce.activityTitle}`}
                                      value={ce.actualAchieved ?? ''}
                                      onChange={(e) =>
                                        handleUpdateContextualEntry(activeCtxReport, ce.id, {
                                          actualAchieved: e.target.value === '' ? null : Number(e.target.value),
                                        })
                                      }
                                      className="w-24 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs tabular-nums disabled:bg-slate-100"
                                    />
                                  </td>
                                  <td className="px-3 py-2 text-right">
                                    <input
                                      type="number"
                                      disabled={locked}
                                      aria-label={`Prior period actual for ${ce.activityTitle}`}
                                      value={ce.previousPeriodActual ?? ''}
                                      onChange={(e) =>
                                        handleUpdateContextualEntry(activeCtxReport, ce.id, {
                                          previousPeriodActual:
                                            e.target.value === '' ? null : Number(e.target.value),
                                        })
                                      }
                                      className="w-24 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs tabular-nums disabled:bg-slate-100"
                                    />
                                    {comp.deltaPct !== null && (
                                      <div className="text-[10px] font-mono text-slate-500">
                                        Δ {comp.deltaPct > 0 ? `+${comp.deltaPct}%` : `${comp.deltaPct}%`}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                                    {calc.variance ?? '—'}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-[#0F2942]">
                                    {calc.displayPct || '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )}
                    </DataTableContainer>

                    {/* Reviewer Return Comment & Revision Lineage */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      {canReview &&
                        (activeCtxReport.status === 'SUBMITTED' ||
                          activeCtxReport.status === 'UNDER_REVIEW') && (
                          <Card padding="sm" className="space-y-2 text-xs">
                            <SectionHeader title="Reviewer Return / Verification Note" />
                            <StandardInput
                              type="text"
                              value={ctxReturnComment}
                              onChange={(e) => setCtxReturnComment(e.target.value)}
                              placeholder="Required correction comment if returning report..."
                            />
                          </Card>
                        )}
                      <Card padding="sm" className="space-y-2 text-xs">
                        <SectionHeader
                          title={`Revision Chain (${relatedRevs.length} Version(s))`}
                          subtitle="Approved reports remain immutable; authorized revisions branch linked draft copies."
                        />
                        <div className="space-y-1 max-h-36 overflow-y-auto">
                          {relatedRevs.map((rev) => (
                            <div
                              key={rev.id}
                              className="flex items-center justify-between border-b border-slate-100 py-1"
                            >
                              <button
                                type="button"
                                onClick={() => setCtxSelectedReportId(rev.id)}
                                className="font-mono font-semibold text-[#0F2942] hover:underline cursor-pointer"
                              >
                                {rev.reportCode} (Rev #{rev.revisionNumber})
                              </button>
                              <StatusBadge status={rev.status} />
                            </div>
                          ))}
                        </div>
                      </Card>
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : (
            <Card padding="md" className="text-xs text-slate-600">
              No contextual reports created yet for {ctxDeptCode}. Use the form above to prefill a report draft from an approved plan or canonical activity.
            </Card>
          )}
        </div>
      )}

      {/* ==================== VISUAL ANALYTICS MODULE ==================== */}
      {sectionTab === 'VISUAL_ANALYTICS' && (
        <ReportingVisualizationModule
          state={state}
          activeAgReport={activeAgReport}
          activeChuReport={activeChuReport}
          activeBudgetReport={activeBudgetReport}
          agLandRows={agLandRows}
          chuRows={chuRows}
          budgetRows={budgetRows}
          activeAudit={agAudit}
          onNotify={notify}
          onJumpToTab={(tab) => setSectionTab(tab)}
        />
      )}

      {/* ==================== BACKGROUND DATA INTEGRITY ENGINE & QUALITY SCOREBOARD ==================== */}
      {sectionTab === 'DATA_QUALITY' && (
        <div className="space-y-4">
          {/* Sweep Overview KPIs */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricCard
              label="Avg. Data Quality Score"
              value={`${integritySweep.averageQualityScore} / 100`}
              detail={`${integritySweep.totalReportsChecked} reports audited automatically`}
              tone="navy"
            />
            <MetricCard
              label="Approval Readiness"
              value={`${integritySweep.readyCount} Ready`}
              detail={`${integritySweep.warningCount} warning · ${integritySweep.blockedCount} blocked`}
              tone="green"
            />
            <MetricCard
              label="Monthly / Quarterly Discrepancies"
              value={integritySweep.totalMonthlyQuarterlyDiscrepancies}
              detail="Monthly > Quarterly or Cumulative checks"
              tone="danger"
            />
            <MetricCard
              label="Actual vs. Plan Variance Warnings"
              value={integritySweep.totalVarianceWarnings}
              detail="≥25% physical/CHU · ≥20% budget variance"
              tone="warning"
            />
          </div>

          {/* Background Audit Scoreboard Across All Reports */}
          <DataTableContainer
            title="Background Data Integrity Engine — Report Quality Scorecards"
            subtitle="Every incoming & saved report is scored across Completeness, Monthly/Quarterly Consistency, Actual vs. Plan Variance, and Cross-Table Reconciliation."
            toolbar={
              <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                Last sweep: {new Date(integritySweep.checkedAt).toLocaleTimeString()}
              </div>
            }
          >
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                <tr>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-left">Report</th>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-left">Category</th>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-right">Quality Score</th>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-right">Errors</th>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-right">M/Q Discrepancies</th>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-right">Variance Warnings</th>
                  <th className="border-b border-slate-200 px-3 py-2.5 text-left">Approval Gate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {readableStandardizedReports.map((rep) => {
                  const a = integritySweep.auditsByReportId[rep.id];
                  if (!a) return null;
                  const selected = inspectedAudit?.reportId === rep.id;
                  return (
                    <tr
                      key={rep.id}
                      onClick={() => setInspectedAuditReportId(rep.id)}
                      className={`cursor-pointer ${selected ? 'bg-slate-100/80' : 'hover:bg-slate-50'}`}
                    >
                      <td className="px-3 py-2 font-mono font-semibold text-[#0F2942]">
                        <div>{a.reportCode}</div>
                        <div className="mt-0.5"><StatusBadge status={rep.status} /></div>
                      </td>
                      <td className="px-3 py-2">{a.category}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">
                        <span
                          className={
                            a.dataQualityScore >= 90
                              ? 'text-[#15803D]'
                              : a.dataQualityScore >= 70
                                ? 'text-amber-700'
                                : 'text-red-700'
                          }
                        >
                          {a.dataQualityScore}/100
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-red-700">
                        {a.errorCount}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {a.monthlyQuarterlyDiscrepancies}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-700">
                        {a.actualVsPlanVarianceWarnings}
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge
                          status={
                            a.readinessForApproval === 'BLOCKED'
                              ? 'CRITICAL'
                              : a.readinessForApproval === 'WARNING'
                                ? 'WARNING'
                                : 'COMPLIANT'
                          }
                          label={a.gradeLabel}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>

          {/* Selected Report Pre-Approval Guidance & Dimension Breakdown */}
          {inspectedAudit && (
            <Card className="space-y-4">
              <SectionHeader
                title={`Pre-Approval Fix Guidance — ${inspectedAudit.reportCode} (${inspectedAudit.dataQualityScore}/100)`}
                subtitle={`${inspectedAudit.reportTitle} · ${inspectedAudit.evaluatedRowsCount.toLocaleString()} rows audited · ${inspectedAudit.gradeLabel}`}
                actions={
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      if (inspectedAudit.category === 'A_AG_LAND') {
                        setSelectedAgId(inspectedAudit.reportId);
                        setSectionTab('CAT_A_AGLAND');
                      } else if (inspectedAudit.category === 'B_CHU_EMPLOYMENT') {
                        setSelectedChuId(inspectedAudit.reportId);
                        setSectionTab('CAT_B_CHU');
                      } else if (inspectedAudit.category === 'C_BUDGET_EXPENDITURE') {
                        setSelectedBudgetId(inspectedAudit.reportId);
                        setSectionTab('CAT_C_BUDGET');
                      } else {
                        setSelectedConsId(inspectedAudit.reportId);
                        setSectionTab('CAT_D_CONSOLIDATED');
                      }
                    }}
                  >
                    Open Report to Fix →
                  </Button>
                }
              />

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 text-xs">
                {(
                  [
                    { label: 'Completeness (25%)', val: inspectedAudit.dimensionScores.completeness },
                    { label: 'M/Q Consistency (30%)', val: inspectedAudit.dimensionScores.consistency },
                    { label: 'Variance Alignment (25%)', val: inspectedAudit.dimensionScores.varianceAlignment },
                    { label: 'Reconciliation (20%)', val: inspectedAudit.dimensionScores.reconciliation },
                  ] as const
                ).map((d) => (
                  <Card key={d.label} padding="sm" className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600">{d.label}</span>
                      <span className="font-mono font-bold tabular-nums text-[#0F2942]">{d.val}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full ${
                          d.val >= 85 ? 'bg-emerald-600' : d.val >= 65 ? 'bg-amber-600' : 'bg-red-600'
                        }`}
                        style={{ width: `${d.val}%` }}
                      />
                    </div>
                  </Card>
                ))}
              </div>

              {inspectedAudit.topGuidanceSteps.length === 0 ? (
                <InlineAlert tone="success">
                  All integrity checks passed with zero blocking errors or variance warnings. Ready for final institutional approval.
                </InlineAlert>
              ) : (
                <div className="overflow-x-auto max-h-[260px] overflow-y-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs border-collapse">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                      <tr>
                        <th className="border-b border-slate-200 px-3 py-2 text-left">Priority</th>
                        <th className="border-b border-slate-200 px-3 py-2 text-left">Row</th>
                        <th className="border-b border-slate-200 px-3 py-2 text-left">Detected Discrepancy</th>
                        <th className="border-b border-slate-200 px-3 py-2 text-left">Recommended Fix Before Approval</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {inspectedAudit.topGuidanceSteps.map((step) => (
                        <tr key={step.id} className={step.severity === 'ERROR' ? 'bg-red-50/40' : ''}>
                          <td className="px-3 py-1.5">
                            <StatusBadge status={step.severity === 'ERROR' ? 'CRITICAL' : 'WARNING'} label={step.severity} />
                          </td>
                          <td className="px-3 py-1.5 font-mono text-slate-700">{step.rowCode}</td>
                          <td className="px-3 py-1.5 text-slate-800">{step.summary}</td>
                          <td className="px-3 py-1.5 text-slate-600">{step.actionGuidance}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          <DataTableContainer title="Cross-Period & Disaggregation Reconciliation Results">
            <div className="max-h-[300px] overflow-y-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                  <tr>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Domain</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Rule</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Row</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Expected</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Actual</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Difference</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {(inspectedAudit?.reconciliations || qualityBundle.reconciliations).slice(0, 120).map((rec) => (
                    <tr key={rec.id} className={rec.status === 'DISCREPANCY' ? 'bg-red-50/40' : ''}>
                      <td className="px-3 py-1.5 font-mono">{rec.domain}</td>
                      <td className="px-3 py-1.5">{rec.ruleName}</td>
                      <td className="px-3 py-1.5">
                        <span className="font-mono text-slate-500">{rec.sourceRowCode}</span> · {rec.sourceRowLabel}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">{rec.expectedValue ?? '—'}</td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">{rec.actualValue ?? '—'}</td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">{rec.difference ?? '—'}</td>
                      <td className="px-3 py-1.5">
                        <StatusBadge
                          status={rec.status === 'DISCREPANCY' ? 'FLAGGED' : 'VERIFIED'}
                          label={rec.status === 'DISCREPANCY' ? 'Discrepancy' : 'Reconciled'}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataTableContainer>

          <DataTableContainer
            title={`Data Quality Exceptions — ${inspectedAudit?.reportCode || 'All Reports'}`}
            subtitle={`Showing top 150 of ${filteredAuditedIssues.length} exception(s)`}
            toolbar={
              <StandardTabs<'ALL' | 'ERRORS' | 'MONTHLY_QUARTERLY' | 'VARIANCE'>
                ariaLabel="Filter data quality exceptions"
                variant="segmented"
                activeTab={issueFilter}
                onChange={setIssueFilter}
                tabs={[
                  { id: 'ALL', label: 'All' },
                  { id: 'ERRORS', label: 'Errors Only' },
                  { id: 'MONTHLY_QUARTERLY', label: 'Monthly / Quarterly' },
                  { id: 'VARIANCE', label: 'Actual vs. Plan Variance' },
                ]}
              />
            }
          >
            <div className="max-h-[340px] overflow-y-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                  <tr>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Severity</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Check Type</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Row</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredAuditedIssues.slice(0, 150).map((iss) => (
                    <tr key={iss.id}>
                      <td className="px-3 py-1.5">
                        <StatusBadge
                          status={iss.severity === 'ERROR' ? 'CRITICAL' : iss.severity === 'WARNING' ? 'WARNING' : 'INFO'}
                          label={iss.severity}
                        />
                      </td>
                      <td className="px-3 py-1.5 font-mono">{iss.category}</td>
                      <td className="px-3 py-1.5">
                        <span className="font-mono text-slate-500">{iss.rowCode}</span> · {iss.rowLabel}
                      </td>
                      <td className="px-3 py-1.5 text-slate-700">{iss.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataTableContainer>
        </div>
      )}

      {/* ==================== EXCEL TEMPLATE IMPORT & RECONCILIATION ==================== */}
      {sectionTab === 'EXCEL_IMPORT' && (
        <div className="space-y-4">
          <Card className="space-y-3">
            <SectionHeader title="Excel Workbook Template Importer & Structural Reconciliation" />
            <p className="text-xs text-slate-600">
              Upload any <code>.xlsx</code> institutional reporting workbook (such as <em>Baddannoo_Gabaasa_Waajjira_Qonnaa_fi_Lafaa_Ji'a_Adoolessa_Bara_2018.xlsx</em>). The importer inspects sheet names, merged headings, row hierarchy, normalized codes, units, formulas, duplicates, and missing values before converting to structured BQQU Smart templates.
            </p>
            <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg bg-[#0F2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#163A5C]">
              <Upload className="h-4 w-4" aria-hidden="true" />
              {importBusy ? 'Parsing Workbook...' : 'Select .xlsx Workbook to Inspect'}
              <input
                type="file"
                accept=".xlsx,.xls"
                onChange={handleExcelFileUpload}
                className="hidden"
              />
            </label>
          </Card>

          {importReport && (
            <Card className="space-y-4">
              <SectionHeader
                title={`Import Reconciliation Report — ${importReport.fileName}`}
                subtitle={`Sheets detected: ${importReport.sheetNames.join(' · ')}`}
                actions={
                  canBuildTemplate && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<CheckCircle2 className="h-4 w-4" />}
                      onClick={handleCommitImportedWorkbook}
                    >
                      Commit Imported Template &amp; Report
                    </Button>
                  )
                }
              />

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <MetricCard label="Ag/Land Rows" value={importReport.importedActivitiesCount} />
                <MetricCard label="CHU Rows" value={importReport.importedChuRowsCount} />
                <MetricCard label="Budget Lines" value={importReport.importedBudgetRowsCount} />
                <MetricCard label="Codes Imported" value={importReport.importedCodesCount} />
                <MetricCard label="Formulas Found" value={importReport.importedFormulasCount} />
                <MetricCard label="Missing Values" value={importReport.missingValuesCount} tone="warning" />
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                <Card padding="sm" className="space-y-1">
                  <div className="font-semibold text-slate-900">
                    Duplicate Codes / Labels ({importReport.duplicateItems.length})
                  </div>
                  {importReport.duplicateItems.length === 0 ? (
                    <div className="text-slate-500">None detected.</div>
                  ) : (
                    <ul className="space-y-1 text-slate-600 max-h-36 overflow-y-auto">
                      {importReport.duplicateItems.slice(0, 10).map((d, idx) => (
                        <li key={idx}>
                          {d.sheet} · {d.code} {d.label} (rows {d.rows.join(', ')})
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                <Card padding="sm" className="space-y-1">
                  <div className="font-semibold text-slate-900">
                    Unmapped Columns ({importReport.unmappedColumns.length}) &amp; Manual Requirements
                  </div>
                  {importReport.manualMappingRequirements.length === 0 && importReport.unmappedColumns.length === 0 ? (
                    <div className="text-slate-500">All columns mapped cleanly.</div>
                  ) : (
                    <ul className="space-y-1 text-slate-600 max-h-36 overflow-y-auto">
                      {importReport.manualMappingRequirements.map((req, idx) => (
                        <li key={idx}>• {req}</li>
                      ))}
                      {importReport.unmappedColumns.map((u, idx) => (
                        <li key={`u-${idx}`}>
                          • {u.sheet} Col {u.column}: {u.header}
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ==================== TEMPLATE BUILDER & MODULE MAPPINGS ==================== */}
      {sectionTab === 'TEMPLATE_BUILDER' && (
        <div className="space-y-4">
          <Card className="space-y-4">
            <SectionHeader
              title="Report Template Builder & Version Lifecycle"
              subtitle="Configure hierarchy, units, formula denominators, and publish versioned templates without breaking historical reports."
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <StandardSelect
                    aria-label="Select template for builder"
                    value={builderTpl?.id || ''}
                    onChange={(e) => setBuilderTplId(e.target.value)}
                    className="w-auto min-w-[220px]"
                  >
                    {state.standardizedTemplates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.templateCode} · {t.name} (v{t.currentVersion})
                      </option>
                    ))}
                  </StandardSelect>
                  {canBuildTemplate && (
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<GitBranch className="h-3.5 w-3.5" />}
                      onClick={handlePublishNewTemplateVersion}
                    >
                      Publish New Version
                    </Button>
                  )}
                </div>
              }
            />

            {builderVer && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card padding="sm" className="space-y-2 text-xs">
                  <div className="font-semibold text-slate-900">
                    Formula &amp; Frequency Configuration (Active v{builderVer.versionNumber} · {builderVer.status})
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { key: 'monthlyMode', label: 'Monthly % Denominator' },
                        { key: 'quarterlyMode', label: 'Quarterly % Denominator' },
                        { key: 'cumulativeMode', label: 'Cumulative % Denominator' },
                        { key: 'annualMode', label: 'Annual % Denominator' },
                      ] as const
                    ).map((f) => (
                      <FormField key={f.key} label={f.label}>
                        <StandardSelect
                          disabled={!canBuildTemplate}
                          value={builderVer.defaultFormulaRule[f.key]}
                          onChange={(e) =>
                            handleUpdateTemplateFormula(f.key, e.target.value as FormulaDenominatorMode)
                          }
                        >
                          <option value="CURRENT_PLAN">Period Plan (Default)</option>
                          <option value="ANNUAL_PLAN">Annual Plan</option>
                        </StandardSelect>
                      </FormField>
                    ))}
                    <FormField label="Required Frequency">
                      <StandardSelect
                        disabled={!canBuildTemplate}
                        value={builderTpl?.frequency || 'MONTHLY'}
                        onChange={(e) =>
                          handleUpdateTemplateFrequency(e.target.value as ReportingFrequency)
                        }
                      >
                        <option value="MONTHLY">Monthly</option>
                        <option value="QUARTERLY">Quarterly</option>
                        <option value="ANNUAL">Annual</option>
                        <option value="AD_HOC">Ad-Hoc</option>
                      </StandardSelect>
                    </FormField>
                    <FormField label="Decimal Precision">
                      <StandardSelect
                        disabled={!canBuildTemplate}
                        value={builderVer.defaultFormulaRule.decimalPrecision}
                        onChange={(e) => handleUpdateFormulaPrecision(Number(e.target.value))}
                      >
                        <option value={0}>0 decimals</option>
                        <option value={1}>1 decimal (100.0%)</option>
                        <option value={2}>2 decimals (100.00%)</option>
                      </StandardSelect>
                    </FormField>
                  </div>
                </Card>

                <Card padding="sm" className="space-y-2 text-xs">
                  <div className="font-semibold text-slate-900">
                    Add Activity / Indicator Row to Template
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <StandardInput
                      type="text"
                      value={newRowTl}
                      onChange={(e) => setNewRowTl(e.target.value)}
                      placeholder="TL Code (e.g. 12.1)"
                    />
                    <StandardInput
                      type="text"
                      value={newRowOromo}
                      onChange={(e) => setNewRowOromo(e.target.value)}
                      placeholder="Gosa Hojii (Oromo)"
                      className="sm:col-span-2"
                    />
                    <StandardInput
                      type="text"
                      value={newRowEnglish}
                      onChange={(e) => setNewRowEnglish(e.target.value)}
                      placeholder="English label (optional)"
                    />
                    <StandardInput
                      type="text"
                      value={newRowUnit}
                      onChange={(e) => setNewRowUnit(e.target.value)}
                      placeholder="Safartuu (Lakk / Hek)"
                    />
                    <StandardSelect
                      value={newRowCategory}
                      onChange={(e) => setNewRowCategory(e.target.value as AgLandFunctionalCategory)}
                    >
                      {(Object.keys(FUNCTIONAL_CATEGORY_LABELS) as AgLandFunctionalCategory[]).map((c) => (
                        <option key={c} value={c}>
                          {FUNCTIONAL_CATEGORY_LABELS[c].english}
                        </option>
                      ))}
                    </StandardSelect>
                  </div>
                  {canBuildTemplate && (
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Plus className="h-3.5 w-3.5" />}
                      onClick={handleAddTemplateActivity}
                    >
                      Add Activity to Template
                    </Button>
                  )}
                </Card>
              </div>
            )}

            {/* Template Rows Reorder / Rename TL / Retire Manager */}
            {builderVer && (
              <div className="border-t border-slate-200 pt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-slate-900">
                    Reorder, Rename TL Code, or Retire Rows ({builderTemplateRows.length.toLocaleString()} total in v{builderVer.versionNumber})
                  </div>
                  <StandardInput
                    type="text"
                    value={builderRowSearch}
                    onChange={(e) => setBuilderRowSearch(e.target.value)}
                    placeholder="Filter template rows to reorder/retire..."
                    className="w-64 min-h-[36px]"
                  />
                </div>
                <div className="overflow-x-auto max-h-56 overflow-y-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs border-collapse">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                      <tr>
                        <th className="border-b border-slate-200 px-2 py-2 text-left w-28">TL Code</th>
                        <th className="border-b border-slate-200 px-2 py-2 text-left">Activity / Line Label</th>
                        <th className="border-b border-slate-200 px-2 py-2 text-left w-24">Status</th>
                        <th className="border-b border-slate-200 px-2 py-2 text-right w-40">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {builderTemplateRows.slice(0, 40).map((r) => (
                        <tr key={r.id} className={r.retired ? 'bg-slate-50 text-slate-400 line-through' : ''}>
                          <td className="px-2 py-1">
                            {canBuildTemplate ? (
                              <input
                                type="text"
                                value={r.tlCode}
                                onChange={(e) => handleRenameTemplateRowCode(r.id, e.target.value)}
                                className="w-24 rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[11px] text-slate-800"
                              />
                            ) : (
                              <span className="font-mono">{r.tlCode}</span>
                            )}
                          </td>
                          <td className="px-2 py-1">{r.labelOromo}</td>
                          <td className="px-2 py-1">
                            <StatusBadge status={r.retired ? 'ARCHIVED' : 'ACTIVE'} label={r.retired ? 'RETIRED' : 'ACTIVE'} />
                          </td>
                          <td className="px-2 py-1 text-right space-x-1 whitespace-nowrap">
                            {canBuildTemplate && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleReorderTemplateRow(r.id, 'UP')}
                                  aria-label={`Move ${r.id} up`}
                                  className="rounded border border-slate-200 p-1 hover:bg-slate-100 cursor-pointer"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReorderTemplateRow(r.id, 'DOWN')}
                                  aria-label={`Move ${r.id} down`}
                                  className="rounded border border-slate-200 p-1 hover:bg-slate-100 cursor-pointer"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleRetireTemplateRow(r.id, r.retired)}
                                  className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium hover:bg-slate-100 cursor-pointer"
                                >
                                  {r.retired ? 'Restore' : 'Retire'}
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Card>

          {/* M01–M15 Source-to-System Mapping Register */}
          <DataTableContainer
            title="BQQU Smart Source-to-Report Integration Mapping Register (M01–M15)"
            subtitle="Verified module links with M15 strict confidentiality enforcement (aggregate counts only, zero PII)."
            toolbar={<ShieldAlert className="h-4 w-4 text-slate-500" aria-hidden="true" />}
          >
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                <tr>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Module</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Report Area</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Source Entity &amp; Field</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Target Rows</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Aggregation</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Refresh &amp; Guardrail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {state.moduleIntegrationMappings.map((m) => (
                  <tr key={m.id} className={m.confidentialityRestricted ? 'bg-amber-50/40' : ''}>
                    <td className="px-3 py-2 font-mono font-semibold text-[#0F2942]">{m.sourceModule}</td>
                    <td className="px-3 py-2">{m.reportArea}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                      {m.sourceEntity} → {m.sourceField}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px]">{m.targetField}</td>
                    <td className="px-3 py-2 font-mono">{m.aggregationMethod}</td>
                    <td className="px-3 py-2 text-[11px] text-slate-600">
                      {m.refreshBehavior} · {m.validationRule}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      )}

      {/* ==================== APPROVALS, NEW REPORT CREATION & ARCHIVE ==================== */}
      {sectionTab === 'APPROVAL_ARCHIVE' && (
        <div className="space-y-4">
          {/* Create New Report Period Return */}
          {canCreateOrEdit && (
            <Card padding="sm" className="space-y-3">
              <SectionHeader title="Create New Period Report Return" />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5 text-xs">
                <StandardSelect
                  aria-label="Report category"
                  value={newRepCategory}
                  onChange={(e) => setNewRepCategory(e.target.value as StandardizedReportCategory)}
                >
                  <option value="A_AG_LAND">A · Agricultural &amp; Land</option>
                  <option value="B_CHU_EMPLOYMENT">B · CHU Employment</option>
                  <option value="C_BUDGET_EXPENDITURE">C · Budget &amp; Expenditure</option>
                  <option value="D_CONSOLIDATED">D · Consolidated Report</option>
                </StandardSelect>
                <StandardSelect
                  aria-label="Jurisdiction"
                  value={newRepLocationId}
                  onChange={(e) => setNewRepLocationId(e.target.value)}
                >
                  {scopedReportLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.level})
                    </option>
                  ))}
                </StandardSelect>
                <StandardSelect
                  aria-label="Reporting month"
                  value={newRepMonth}
                  onChange={(e) => setNewRepMonth(e.target.value)}
                >
                  {ETHIOPIAN_MONTHS.map((m) => (
                    <option key={m.order} value={m.oromo}>
                      {m.oromo} ({m.english}) — {m.quarter}
                    </option>
                  ))}
                </StandardSelect>
                <StandardInput
                  aria-label="Ethiopian Fiscal Year"
                  type="text"
                  value={newRepEfy}
                  onChange={(e) => setNewRepEfy(e.target.value)}
                  placeholder="EFY (e.g. 2018/2019)"
                />
                <Button
                  variant="primary"
                  size="sm"
                  icon={<FilePlus2 className="h-3.5 w-3.5" />}
                  onClick={handleCreateNewReport}
                >
                  Create Report
                </Button>
              </div>
            </Card>
          )}

          {/* Report Register & Approval Queue */}
          <DataTableContainer
            title={`Report Register, Approval Center & Immutable Archive (${readableStandardizedReports.length} Reports)`}
          >
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 text-slate-700">
                <tr>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Report Code</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Category</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Institution &amp; Period</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Data Quality Score</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Template Ver.</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-left">Status</th>
                  <th className="border-b border-slate-200 px-3 py-2 text-right">Workflow Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {readableStandardizedReports.map((rep) => {
                  const audit = integritySweep.auditsByReportId[rep.id];
                  return (
                  <tr key={rep.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono font-semibold text-[#0F2942]">
                      {rep.reportCode}
                      <div className="text-[11px] font-normal text-slate-500">Rev #{rep.revisionNumber}</div>
                    </td>
                    <td className="px-3 py-2">{rep.category}</td>
                    <td className="px-3 py-2">
                      <div>{rep.header.woredaName}</div>
                      <div className="text-[11px] text-slate-500">
                        {rep.header.reportingMonth} · EFY {rep.header.fiscalYearEfy}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      {audit ? (
                        <div>
                          <button
                            type="button"
                            onClick={() => {
                              setInspectedAuditReportId(rep.id);
                              setSectionTab('DATA_QUALITY');
                            }}
                            className={`font-mono font-bold tabular-nums hover:underline cursor-pointer ${
                              audit.readinessForApproval === 'BLOCKED'
                                ? 'text-red-700'
                                : audit.readinessForApproval === 'WARNING'
                                  ? 'text-amber-700'
                                  : 'text-[#15803D]'
                            }`}
                          >
                            {audit.dataQualityScore}/100
                          </button>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {audit.errorCount} err · {audit.actualVsPlanVarianceWarnings} var
                          </div>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {rep.templateCode} v{rep.templateVersion}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={rep.status} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {(rep.status === 'DRAFT' || rep.status === 'RETURNED_FOR_CORRECTION') && canCreateOrEdit && (
                          <Button variant="outline" size="sm" onClick={() => handleTransitionStatus(rep, 'SUBMITTED')}>
                            Submit
                          </Button>
                        )}
                        {(rep.status === 'SUBMITTED' || rep.status === 'UNDER_REVIEW') && canReview && (
                          <>
                            <Button variant="secondary" size="sm" onClick={() => handleTransitionStatus(rep, 'VERIFIED')}>
                              Verify
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                handleTransitionStatus(rep, 'RETURNED_FOR_CORRECTION', 'Supervisor requested correction.')
                              }
                            >
                              Return
                            </Button>
                          </>
                        )}
                        {(rep.status === 'VERIFIED' || rep.status === 'UNDER_REVIEW') && canApprove && (
                          <Button variant="primary" size="sm" onClick={() => handleTransitionStatus(rep, 'APPROVED')}>
                            Final Approve
                          </Button>
                        )}
                        {rep.status === 'APPROVED' && canApprove && (
                          <Button variant="outline" size="sm" onClick={() => handleTransitionStatus(rep, 'ARCHIVED')}>
                            Archive
                          </Button>
                        )}
                        {(rep.status === 'APPROVED' || rep.status === 'ARCHIVED') && canCreateOrEdit && (
                          <Button variant="outline" size="sm" onClick={() => handleCreateAuthorizedRevision(rep)}>
                            New Revision
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      )}
    </div>
  );
};

// ==================== REPORT HEADER & WORKFLOW BAR ====================

interface ReportHeaderBarProps {
  report: StandardizedReportInstance;
  reports: StandardizedReportInstance[];
  integrityAudit?: ReportIntegrityAudit;
  onOpenIntegrity?: () => void;
  onSelectReport: (id: string) => void;
  onTransition: (rep: StandardizedReportInstance, status: ReportLifecycleStatus, note?: string) => void;
  onCreateRevision: (rep: StandardizedReportInstance) => void;
  onUpdateHeader: (patch: Partial<StandardizedReportHeader>) => void;
  canApprove: boolean;
  canReview: boolean;
  canEdit: boolean;
}

const ReportHeaderBar: React.FC<ReportHeaderBarProps> = ({
  report,
  reports,
  integrityAudit,
  onOpenIntegrity,
  onSelectReport,
  onTransition,
  onCreateRevision,
  onUpdateHeader,
  canApprove,
  canReview,
  canEdit,
}) => {
  const [editingHeader, setEditingHeader] = useState(false);
  const h = report.header;
  const isLocked = report.status === 'APPROVED' || report.status === 'ARCHIVED';

  const headerFields: Array<{ key: keyof StandardizedReportHeader; label: string }> = [
    { key: 'institutionName', label: 'Institution Name' },
    { key: 'regionalInstitution', label: 'Regional Institution' },
    { key: 'zoneName', label: 'Zone' },
    { key: 'woredaName', label: 'Woreda' },
    { key: 'townAdministration', label: 'Town Administration' },
    { key: 'kebeleName', label: 'Kebele' },
    { key: 'departmentOrProcess', label: 'Department / Work Process' },
    { key: 'reportTitle', label: 'Report Title' },
    { key: 'fiscalYearEfy', label: 'Fiscal Year (EFY)' },
    { key: 'gregorianYear', label: 'Gregorian Year' },
    { key: 'reportingMonth', label: 'Reporting Month' },
    { key: 'reportingQuarter', label: 'Reporting Quarter' },
    { key: 'reportingDate', label: 'Reporting Date' },
    { key: 'referenceNumber', label: 'Reference Number' },
    { key: 'preparedBy', label: 'Prepared-by Officer' },
    { key: 'reviewedBy', label: 'Reviewed-by Officer' },
    { key: 'approvedBy', label: 'Approved-by Officer' },
  ];

  return (
    <Card padding="sm" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="text-xs text-slate-500">
            {h.regionalInstitution} · {h.zoneName} · {h.woredaName} · {h.kebeleName}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="text-sm font-bold text-[#0F2942]">{h.reportTitle}</div>
            <StatusBadge status={report.status} />
          </div>
          <div className="text-xs text-slate-500 font-mono tabular-nums">
            Dept: {report.departmentCode || h.departmentOrProcess} · Tier: {report.reportingTier || 'MONTHLY'} · Ref: {h.referenceNumber} · EFY {h.fiscalYearEfy} · {h.reportingMonth} · Template v{report.templateVersion} · Rev #{report.revisionNumber} · Evidence: {(report.evidenceCompletenessSummary || evaluateReportEvidenceCompleteness(report)).verificationState}
          </div>
          {integrityAudit && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-1 text-[11px] text-slate-600 no-print">
              <span className="font-semibold text-[#0F2942]">Data Quality Score:</span>
              <span
                className={`font-mono font-bold tabular-nums ${
                  integrityAudit.readinessForApproval === 'BLOCKED'
                    ? 'text-red-700'
                    : integrityAudit.readinessForApproval === 'WARNING'
                      ? 'text-amber-700'
                      : 'text-[#15803D]'
                }`}
              >
                {integrityAudit.dataQualityScore}/100 ({integrityAudit.gradeLabel})
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {integrityAudit.monthlyQuarterlyDiscrepancies} M/Q discrepancies
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {integrityAudit.actualVsPlanVarianceWarnings} variance warnings
              </span>
              {onOpenIntegrity && (
                <button
                  type="button"
                  onClick={onOpenIntegrity}
                  className="font-semibold text-[#0F2942] hover:underline ml-1 cursor-pointer"
                >
                  Inspect &amp; Fix →
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          {reports.length > 1 && (
            <StandardSelect
              aria-label="Select report version or instance"
              value={report.id}
              onChange={(e) => onSelectReport(e.target.value)}
              className="w-auto min-w-[200px]"
            >
              {reports.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.reportCode} ({r.status})
                </option>
              ))}
            </StandardSelect>
          )}
          {!isLocked && canEdit && (
            <Button
              variant="outline"
              size="sm"
              icon={<Edit3 className="h-3.5 w-3.5" />}
              onClick={() => setEditingHeader((v) => !v)}
            >
              {editingHeader ? 'Done Header' : 'Edit Header (17)'}
            </Button>
          )}
          {(report.status === 'DRAFT' || report.status === 'RETURNED_FOR_CORRECTION') && canEdit && (
            <Button
              variant="primary"
              size="sm"
              icon={<Send className="h-3.5 w-3.5" />}
              onClick={() => onTransition(report, 'SUBMITTED')}
            >
              Submit for Review
            </Button>
          )}
          {(report.status === 'SUBMITTED' || report.status === 'UNDER_REVIEW') && canReview && (
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={<ClipboardCheck className="h-3.5 w-3.5" />}
                onClick={() => onTransition(report, 'VERIFIED')}
              >
                Verify
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={() => onTransition(report, 'RETURNED_FOR_CORRECTION', 'Returned for data verification.')}
              >
                Return
              </Button>
            </>
          )}
          {(report.status === 'VERIFIED' || report.status === 'UNDER_REVIEW') && canApprove && (
            <Button
              variant="secondary"
              size="sm"
              icon={<FileCheck2 className="h-3.5 w-3.5" />}
              onClick={() => onTransition(report, 'APPROVED')}
            >
              Final Approve
            </Button>
          )}
          {report.status === 'APPROVED' && canApprove && (
            <Button
              variant="outline"
              size="sm"
              icon={<Archive className="h-3.5 w-3.5" />}
              onClick={() => onTransition(report, 'ARCHIVED')}
            >
              Archive
            </Button>
          )}
          {isLocked && canEdit && (
            <Button
              variant="outline"
              size="sm"
              icon={<Lock className="h-3.5 w-3.5" />}
              onClick={() => onCreateRevision(report)}
            >
              Create Revision
            </Button>
          )}
        </div>
      </div>

      {editingHeader && !isLocked && (
        <div className="grid grid-cols-1 gap-2 border-t border-slate-200 pt-3 sm:grid-cols-3 lg:grid-cols-4 text-xs">
          {headerFields.map((f) => (
            <FormField key={f.key} label={f.label}>
              <StandardInput
                type="text"
                value={h[f.key] || ''}
                onChange={(e) => onUpdateHeader({ [f.key]: e.target.value })}
                className="min-h-[34px] py-1"
              />
            </FormField>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-600 sm:grid-cols-3">
        <div>Prepared by: {h.preparedBy || '—'}</div>
        <div>Reviewed by: {h.reviewedBy || 'Pending'}</div>
        <div>Approved by: {h.approvedBy || 'Pending'}</div>
      </div>
    </Card>
  );
};
