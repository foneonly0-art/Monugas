import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Eye,
  FileText,
  History,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type {
  AnnualPlan,
  CentralAppState,
  ConfidentialityTier,
  DocumentRecord,
  IndicatorRecord,
  MonthlyPlan,
  O4Report,
  PlanningLifecycleStatus,
  QuarterlyPlan,
  RecordVerificationStatus,
  Report,
  ReportLifecycleStatus,
  RoleCode,
  RouteKey,
  SaveOperationResult,
  StrategicPlan,
  TaskRecord,
  UserAccount,
  WeeklyPlan,
} from '../types/bqqu';
import type { StandardizedReportInstance } from '../types/standardizedReporting';
import {
  canMutateDocumentRecord,
  canMutateStandardizedReport,
  canReadConfidential,
  canTransitionIndicatorRecord,
  canTransitionOperationalRecord,
  canTransitionPlanStatus,
  canTransitionReportStatus,
  canTransitionTask,
  filterReadableDocuments,
  filterReadableIndicators,
  filterReadableO4Reports,
  filterReadableRecords,
  filterReadableReports,
  getRoleProfile,
  isWithinUserScope,
} from '../lib/permissions';
import { MODULE_METADATA } from '../lib/validation';
import { evaluateReportIntegrity } from '../lib/standardizedCalculations';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  CANONICAL_WORKFLOW_INVENTORY,
  INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER,
  WORKFLOW_POLICY_REGISTER,
  WORKFLOW_SOD_MATRIX,
  computeWorkflowOverdueDays,
  isDelegationEffectiveAt,
  type WorkflowDelegationRecord,
  type WorkflowEntityKind,
} from '../lib/workflowEngine';
import { validateLocalDelegationForEntity } from '../lib/localOfflineService';
import {
  Button,
  Card,
  DataTableContainer,
  EmptyState,
  FilterToolbar,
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

export interface ApprovalsWorkspaceProps {
  state: CentralAppState;
  currentUser: UserAccount;
  onNavigate: (route: RouteKey, subTab?: string) => void;
  onTransitionRecord: (recordId: string, nextStatus: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
  onTransitionIndicator: (id: string, nextStatus: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
  onSaveTask: (task: TaskRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveDocument: (doc: DocumentRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveStrategicPlan: (plan: StrategicPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveAnnualPlan: (plan: AnnualPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveQuarterlyPlan: (plan: QuarterlyPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveMonthlyPlan: (plan: MonthlyPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveWeeklyPlan: (plan: WeeklyPlan, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveReport: (report: Report, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveO4Report: (report: O4Report, isNew: boolean) => Promise<SaveOperationResult> | void;
  onSaveStandardizedReport: (rep: StandardizedReportInstance, isNew: boolean) => Promise<SaveOperationResult> | void;
  onEscalateItem?: (input: {
    entityKind: WorkflowEntityKind;
    entityId: string;
    entityCode: string;
    entityTitle: string;
    confidentiality: ConfidentialityTier;
    overdueDays: number;
    escalatedToRole: RoleCode;
    reason: string;
  }) => Promise<void> | void;
  onExecuteDelegatedDecision?: (input: {
    entityType: ApprovalEntityKind;
    entityId: string;
    entityCode: string;
    nextStatus: string;
    comment?: string;
    delegationId: string;
  }) => Promise<SaveOperationResult> | SaveOperationResult;
}

type ApprovalEntityKind =
  | 'RECORD'
  | 'STANDARDIZED_REPORT'
  | 'O4_REPORT'
  | 'LEGACY_REPORT'
  | 'PLAN'
  | 'DOCUMENT'
  | 'TASK'
  | 'INDICATOR';

type ApprovalTabKey =
  | 'pending_action'
  | 'my_submissions'
  | 'recent_decisions'
  | 'policy_reference';

interface UnifiedApprovalItem {
  key: string;
  id: string;
  kind: ApprovalEntityKind;
  workflowKind: WorkflowEntityKind;
  kindLabel: string;
  code: string;
  title: string;
  summaryDetail: string;
  moduleLabel: string;
  locationId: string;
  confidentiality: ConfidentialityTier;
  status: string;
  createdByUserId: string;
  updatedAt: number;
  revisionNumber: number;
  overdueInfo: { isPendingReview: boolean; overdueDays: number; isOverdue: boolean };
  targetRoute: RouteKey;
  targetSubTab?: string;
  canVerify: boolean;
  canApprove: boolean;
  canReturn: boolean;
  sodBlockedReason?: string;
  qualityBlockedReason?: string;
  returnReason?: string;
  onVerify?: () => Promise<SaveOperationResult> | void;
  onApprove?: () => Promise<SaveOperationResult> | void;
  onReturn?: (reason: string) => Promise<SaveOperationResult> | void;
}

const REPORT_CATEGORY_SUBTAB: Record<StandardizedReportInstance['category'], string> = {
  A_AG_LAND: 'std_ag',
  B_CHU_EMPLOYMENT: 'std_chu',
  C_BUDGET_EXPENDITURE: 'std_budget',
  D_CONSOLIDATED: 'std_consolidated',
  E_OPERATIONAL_M01_M15: 'std_ag',
};

export const ApprovalsWorkspace: React.FC<ApprovalsWorkspaceProps> = ({
  state,
  currentUser,
  onNavigate,
  onTransitionRecord,
  onTransitionIndicator,
  onSaveTask,
  onSaveDocument,
  onSaveStrategicPlan,
  onSaveAnnualPlan,
  onSaveQuarterlyPlan,
  onSaveMonthlyPlan,
  onSaveWeeklyPlan,
  onSaveReport,
  onSaveO4Report,
  onSaveStandardizedReport,
  onEscalateItem,
  onExecuteDelegatedDecision,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const strictScope = state.config.enforceStrictLocationScope;
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const userMap = useMemo(() => new Map(state.users.map((u) => [u.id, u])), [state.users]);

  const hasAnyApprovalPrivilege =
    roleProfile.canVerify ||
    roleProfile.canApprove ||
    roleProfile.planningReporting.review_plan ||
    roleProfile.planningReporting.approve_plan ||
    roleProfile.planningReporting.review_report ||
    roleProfile.planningReporting.approve_report;

  const [activeTab, setActiveTab] = useState<ApprovalTabKey>(
    hasAnyApprovalPrivilege ? 'pending_action' : 'my_submissions'
  );
  const [kindFilter, setKindFilter] = useState<'ALL' | ApprovalEntityKind>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [inspectedKey, setInspectedKey] = useState<string | null>(null);
  const [returnTargetKey, setReturnTargetKey] = useState<string | null>(null);
  const [returnReasonText, setReturnReasonText] = useState('');
  const [returnValidationError, setReturnValidationError] = useState<string | null>(null);

  // Manual escalation state (deadlines raise alerts/escalations — NEVER auto-approve)
  const [escalateTargetKey, setEscalateTargetKey] = useState<string | null>(null);
  const [escalateToRole, setEscalateToRole] = useState<RoleCode>('ADMIN');
  const [escalateReason, setEscalateReason] = useState('');

  // Bounded delegations stored cleanly in local offline state
  const delegations: WorkflowDelegationRecord[] = useMemo(
    () => state.delegations || [],
    [state.delegations]
  );
  const [selectedDelegationId, setSelectedDelegationId] = useState<string>('');
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const myActiveDelegations = useMemo(
    () =>
      delegations.filter(
        (d) => d.delegateUserId === currentUser.id && isDelegationEffectiveAt(d)
      ),
    [delegations, currentUser.id]
  );

  const readableDocuments = useMemo(
    () => filterReadableDocuments(currentUser, state.documents, state.locations, strictScope),
    [currentUser, state.documents, state.locations, strictScope]
  );

  const unifiedQueue = useMemo(() => {
    const items: UnifiedApprovalItem[] = [];

    // 1. Operational Records (M01–M15, confidentiality & location scoped)
    const records = filterReadableRecords(currentUser, state.records, state.locations, strictScope);
    for (const r of records) {
      if (!['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'RETURNED', 'APPROVED', 'REJECTED'].includes(r.status)) {
        continue;
      }
      const verifyChk =
        r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW'
          ? canTransitionOperationalRecord(currentUser, r, 'VERIFIED', state.locations, strictScope)
          : { allowed: false };
      const approveChk =
        r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW' || r.status === 'VERIFIED'
          ? canTransitionOperationalRecord(currentUser, r, 'APPROVED', state.locations, strictScope)
          : { allowed: false };
      const returnChk =
        r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW' || r.status === 'VERIFIED'
          ? canTransitionOperationalRecord(currentUser, r, 'RETURNED', state.locations, strictScope)
          : { allowed: false };
      const sodBlocked =
        r.createdByUserId === currentUser.id && ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED'].includes(r.status)
          ? 'Segregation of Duties: Creator cannot verify or approve own submission.'
          : undefined;

      items.push({
        key: `rec-${r.id}`,
        id: r.id,
        kind: 'RECORD',
        workflowKind: r.module === 'M15' ? 'M15_CASE' : 'RECORD',
        kindLabel: 'Operational Record',
        code: r.referenceCode,
        title: r.title,
        summaryDetail: `${r.summary}${r.quantity != null ? ` · Qty: ${r.quantity} ${r.unit || ''}` : ''}${r.financialAmountEtb != null ? ` · ${r.financialAmountEtb.toLocaleString()} ETB` : ''}`,
        moduleLabel: `${r.module} · ${MODULE_METADATA[r.module]?.shortName || r.module}`,
        locationId: r.locationId,
        confidentiality: r.confidentiality,
        status: r.status,
        createdByUserId: r.createdByUserId,
        updatedAt: r.updatedAt,
        revisionNumber: 1,
        overdueInfo: computeWorkflowOverdueDays(r.updatedAt, r.status),
        targetRoute: (MODULE_METADATA[r.module]?.route as RouteKey) || 'apps',
        canVerify: verifyChk.allowed,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: r.returnReason,
        onVerify: verifyChk.allowed ? () => onTransitionRecord(r.id, 'VERIFIED') : undefined,
        onApprove: approveChk.allowed ? () => onTransitionRecord(r.id, 'APPROVED') : undefined,
        onReturn: returnChk.allowed ? (reason) => onTransitionRecord(r.id, 'RETURNED', reason) : undefined,
      });
    }

    // 2. Standardized Reports (Sheets A–D, confidentiality & scope guarded)
    const stdReports = (state.standardizedReports || []).filter(
      (rep) =>
        isWithinUserScope(currentUser, rep.locationId, state.locations, strictScope) &&
        canReadConfidential(currentUser, rep.confidentiality) &&
        roleProfile.planningReporting.view_reports
    );
    for (const rep of stdReports) {
      if (!['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'RETURNED_FOR_CORRECTION', 'APPROVED'].includes(rep.status)) {
        continue;
      }
      const pending = ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED'].includes(rep.status);
      const audit = pending ? evaluateReportIntegrity(rep, state, state.standardizedTemplates) : null;
      const qualityBlocked =
        audit && (audit.errorCount > 0 || audit.readinessForApproval === 'BLOCKED')
          ? `Quality gate blocked (${audit.dataQualityScore}/100, ${audit.errorCount} critical errors).`
          : undefined;
      const verifyChk =
        rep.status === 'SUBMITTED' || rep.status === 'UNDER_REVIEW'
          ? canMutateStandardizedReport(
              currentUser,
              { ...rep, status: 'VERIFIED' },
              false,
              rep,
              state.locations,
              strictScope
            )
          : { allowed: false };
      const approveChk = pending && !qualityBlocked
        ? canMutateStandardizedReport(
            currentUser,
            { ...rep, status: 'APPROVED' },
            false,
            rep,
            state.locations,
            strictScope
          )
        : { allowed: false };
      const returnChk = pending
        ? canMutateStandardizedReport(
            currentUser,
            { ...rep, status: 'RETURNED_FOR_CORRECTION' },
            false,
            rep,
            state.locations,
            strictScope
          )
        : { allowed: false };
      const sodBlocked =
        rep.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: Report preparer cannot verify or approve own report.'
          : undefined;

      items.push({
        key: `std-${rep.id}`,
        id: rep.id,
        kind: 'STANDARDIZED_REPORT',
        workflowKind: 'STANDARDIZED_REPORT',
        kindLabel: 'Standardized Report',
        code: rep.reportCode,
        title: `${rep.header.institutionName} (${rep.header.reportingMonth || rep.templateCode})`,
        summaryDetail: `Category ${rep.category} · Template v${rep.templateVersion} · Period ${rep.reportingPeriodId || rep.header.reportingMonth || 'N/A'}`,
        moduleLabel: rep.category,
        locationId: rep.locationId,
        confidentiality: rep.confidentiality,
        status: rep.status,
        createdByUserId: rep.createdByUserId,
        updatedAt: rep.updatedAt,
        revisionNumber: rep.templateVersion || 1,
        overdueInfo: computeWorkflowOverdueDays(rep.updatedAt, rep.status),
        targetRoute: 'reports',
        targetSubTab: REPORT_CATEGORY_SUBTAB[rep.category],
        canVerify: verifyChk.allowed,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        qualityBlockedReason: qualityBlocked,
        returnReason: rep.returnReason,
        onVerify: verifyChk.allowed
          ? () => onSaveStandardizedReport({ ...rep, status: 'VERIFIED', updatedAt: Date.now() }, false)
          : undefined,
        onApprove: approveChk.allowed
          ? () =>
              onSaveStandardizedReport(
                { ...rep, status: 'APPROVED', approvedByUserId: currentUser.id, updatedAt: Date.now() },
                false
              )
          : undefined,
        onReturn: returnChk.allowed
          ? (reason) =>
              onSaveStandardizedReport(
                { ...rep, status: 'RETURNED_FOR_CORRECTION', returnReason: reason, updatedAt: Date.now() },
                false
              )
          : undefined,
      });
    }

    // 3. Multi-Tier Plans (Strategic, Annual, Quarterly, Monthly, Weekly)
    const pushPlan = <
      T extends {
        id: string;
        planCode: string;
        title: string;
        status: PlanningLifecycleStatus;
        locationId: string;
        createdByUserId: string;
        updatedAt: number;
        department: string;
        returnReason?: string;
        revisions?: unknown[];
      }
    >(
      plan: T,
      tierLabel: string,
      saveFn: (next: T, isNew: boolean) => Promise<SaveOperationResult> | void
    ) => {
      if (!isWithinUserScope(currentUser, plan.locationId, state.locations, strictScope)) return;
      if (
        ![
          'DEPARTMENT_REVIEW',
          'SUPERVISOR_REVIEW',
          'BUDGET_REVIEW',
          'RETURNED_FOR_REVISION',
          'APPROVED',
        ].includes(plan.status)
      ) {
        return;
      }
      const pending = ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'BUDGET_REVIEW'].includes(plan.status);
      const nextStep: PlanningLifecycleStatus =
        plan.status === 'DEPARTMENT_REVIEW' ? 'SUPERVISOR_REVIEW' : 'APPROVED';
      const advanceChk = pending
        ? canTransitionPlanStatus(currentUser, plan, nextStep, state.locations, strictScope)
        : { allowed: false };
      const returnChk = pending
        ? canTransitionPlanStatus(currentUser, plan, 'RETURNED_FOR_REVISION', state.locations, strictScope)
        : { allowed: false };
      const sodBlocked =
        plan.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: Plan author cannot approve or return own plan.'
          : undefined;

      items.push({
        key: `plan-${plan.id}`,
        id: plan.id,
        kind: 'PLAN',
        workflowKind: 'PLAN',
        kindLabel: `${tierLabel} Plan`,
        code: plan.planCode,
        title: plan.title,
        summaryDetail: `${tierLabel} horizon plan · Department: ${plan.department}`,
        moduleLabel: plan.department,
        locationId: plan.locationId,
        confidentiality: 'PUBLIC_INTERNAL',
        status: plan.status,
        createdByUserId: plan.createdByUserId,
        updatedAt: plan.updatedAt,
        revisionNumber: Array.isArray(plan.revisions) && plan.revisions.length > 0 ? plan.revisions.length : 1,
        overdueInfo: computeWorkflowOverdueDays(plan.updatedAt, plan.status),
        targetRoute: 'planning',
        canVerify: advanceChk.allowed && nextStep === 'SUPERVISOR_REVIEW',
        canApprove: advanceChk.allowed && nextStep === 'APPROVED',
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: plan.returnReason,
        onVerify:
          advanceChk.allowed && nextStep === 'SUPERVISOR_REVIEW'
            ? () => saveFn({ ...plan, status: 'SUPERVISOR_REVIEW', updatedAt: Date.now() }, false)
            : undefined,
        onApprove:
          advanceChk.allowed && nextStep === 'APPROVED'
            ? () => saveFn({ ...plan, status: 'APPROVED', updatedAt: Date.now() }, false)
            : undefined,
        onReturn: returnChk.allowed
          ? (reason) =>
              saveFn(
                { ...plan, status: 'RETURNED_FOR_REVISION', returnReason: reason, updatedAt: Date.now() },
                false
              )
          : undefined,
      });
    };

    state.strategicPlans.forEach((p) => pushPlan(p, 'Strategic', onSaveStrategicPlan));
    state.annualPlans.forEach((p) => pushPlan(p, 'Annual', onSaveAnnualPlan));
    state.quarterlyPlans.forEach((p) => pushPlan(p, 'Quarterly', onSaveQuarterlyPlan));
    state.monthlyPlans.forEach((p) => pushPlan(p, 'Monthly', onSaveMonthlyPlan));
    state.weeklyPlans.forEach((p) => pushPlan(p, 'Weekly', onSaveWeeklyPlan));

    // 4. Legacy & O4 Reports
    const legacyReports = filterReadableReports(currentUser, state.reports, state.locations, strictScope);
    for (const r of legacyReports) {
      if (!['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'RETURNED_FOR_CORRECTION', 'APPROVED'].includes(r.status)) {
        continue;
      }
      const pending = ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED'].includes(r.status);
      const verifyChk =
        r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW'
          ? canTransitionReportStatus(currentUser, r, 'VERIFIED', state.locations, strictScope)
          : { allowed: false };
      const approveChk = pending
        ? canTransitionReportStatus(currentUser, r, 'APPROVED', state.locations, strictScope)
        : { allowed: false };
      const returnChk = pending
        ? canTransitionReportStatus(currentUser, r, 'RETURNED_FOR_CORRECTION', state.locations, strictScope)
        : { allowed: false };
      const sodBlocked =
        r.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: Report preparer cannot approve own report.'
          : undefined;

      items.push({
        key: `rep-${r.id}`,
        id: r.id,
        kind: 'LEGACY_REPORT',
        workflowKind: 'LEGACY_REPORT',
        kindLabel: 'Institutional Report',
        code: r.reportCode,
        title: r.title,
        summaryDetail: r.executiveSummary || `${r.department} · Period ${r.reportingPeriodLabel}`,
        moduleLabel: r.department,
        locationId: r.locationId,
        confidentiality: r.confidentiality,
        status: r.status,
        createdByUserId: r.createdByUserId,
        updatedAt: r.updatedAt,
        revisionNumber: r.templateVersion || 1,
        overdueInfo: computeWorkflowOverdueDays(r.updatedAt, r.status),
        targetRoute: 'reports',
        targetSubTab: 'o4',
        canVerify: verifyChk.allowed,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: r.returnReason,
        onVerify: verifyChk.allowed
          ? () => onSaveReport({ ...r, status: 'VERIFIED', updatedAt: Date.now() }, false)
          : undefined,
        onApprove: approveChk.allowed
          ? () => onSaveReport({ ...r, status: 'APPROVED', approvedByUserId: currentUser.id, updatedAt: Date.now() }, false)
          : undefined,
        onReturn: returnChk.allowed
          ? (reason) =>
              onSaveReport(
                { ...r, status: 'RETURNED_FOR_CORRECTION', returnReason: reason, updatedAt: Date.now() },
                false
              )
          : undefined,
      });
    }

    const o4Reports = filterReadableO4Reports(currentUser, state.o4Reports, state.locations, strictScope);
    for (const r of o4Reports) {
      if (!['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'RETURNED_FOR_CORRECTION', 'APPROVED'].includes(r.status)) {
        continue;
      }
      const pending = ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED'].includes(r.status);
      const nextApproval: ReportLifecycleStatus = r.status === 'SUBMITTED' ? 'VERIFIED' : 'APPROVED';
      const verifyChk =
        nextApproval === 'VERIFIED'
          ? canTransitionReportStatus(currentUser, r, 'VERIFIED', state.locations, strictScope)
          : { allowed: false };
      const approveChk = pending
        ? canTransitionReportStatus(currentUser, r, 'APPROVED', state.locations, strictScope)
        : { allowed: false };
      const returnChk = pending
        ? canTransitionReportStatus(currentUser, r, 'RETURNED_FOR_CORRECTION', state.locations, strictScope)
        : { allowed: false };
      const sodBlocked =
        r.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: O4 preparer cannot approve own submission.'
          : undefined;

      items.push({
        key: `o4-${r.id}`,
        id: r.id,
        kind: 'O4_REPORT',
        workflowKind: 'O4_REPORT',
        kindLabel: 'O4 Report',
        code: r.o4ReportCode,
        title: r.title,
        summaryDetail: r.narrativeNote || `${r.o4TemplateName} v${r.o4TemplateVersion} · ${r.reportingPeriodLabel}`,
        moduleLabel: 'O4 Official Reporting',
        locationId: r.locationId,
        confidentiality: r.confidentiality,
        status: r.status,
        createdByUserId: r.createdByUserId,
        updatedAt: r.updatedAt,
        revisionNumber: r.o4TemplateVersion || 1,
        overdueInfo: computeWorkflowOverdueDays(r.updatedAt, r.status),
        targetRoute: 'reports',
        targetSubTab: 'o4',
        canVerify: verifyChk.allowed,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: r.returnReason,
        onVerify: verifyChk.allowed
          ? () => onSaveO4Report({ ...r, status: 'VERIFIED', updatedAt: Date.now() }, false)
          : undefined,
        onApprove: approveChk.allowed
          ? () => onSaveO4Report({ ...r, status: 'APPROVED', updatedAt: Date.now() }, false)
          : undefined,
        onReturn: returnChk.allowed
          ? (reason) =>
              onSaveO4Report(
                { ...r, status: 'RETURNED_FOR_CORRECTION', returnReason: reason, updatedAt: Date.now() },
                false
              )
          : undefined,
      });
    }

    // 5. Controlled Documents
    for (const d of readableDocuments) {
      if (!['SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'APPROVED', 'REJECTED'].includes(d.status)) {
        continue;
      }
      const pending = ['SUBMITTED', 'UNDER_REVIEW'].includes(d.status);
      const approveChk = pending
        ? canMutateDocumentRecord(currentUser, { ...d, status: 'APPROVED' }, false, d, state.locations, strictScope)
        : { allowed: false };
      const returnChk = pending
        ? canMutateDocumentRecord(currentUser, { ...d, status: 'RETURNED' }, false, d, state.locations, strictScope)
        : { allowed: false };
      const sodBlocked =
        d.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: Document author cannot approve own document.'
          : undefined;

      items.push({
        key: `doc-${d.id}`,
        id: d.id,
        kind: 'DOCUMENT',
        workflowKind: 'DOCUMENT',
        kindLabel: 'Controlled Document',
        code: d.docCode,
        title: d.title,
        summaryDetail: `${d.summary || d.templateType} · Version v${d.currentVersion} (${d.attachments.length} attachment(s))`,
        moduleLabel: `${d.module} · ${d.templateType}`,
        locationId: d.locationId,
        confidentiality: d.confidentiality,
        status: d.status,
        createdByUserId: d.createdByUserId,
        updatedAt: d.updatedAt,
        revisionNumber: d.currentVersion || 1,
        overdueInfo: computeWorkflowOverdueDays(d.updatedAt, d.status),
        targetRoute: 'documents',
        canVerify: false,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: d.returnReason,
        onApprove: approveChk.allowed
          ? () =>
              onSaveDocument(
                { ...d, status: 'APPROVED', approvedByUserId: currentUser.id, updatedAt: Date.now() },
                false
              )
          : undefined,
        onReturn: returnChk.allowed
          ? (reason) =>
              onSaveDocument({ ...d, status: 'RETURNED', returnReason: reason, updatedAt: Date.now() }, false)
          : undefined,
      });
    }

    // 6. Work Tasks
    const scopedTasks = state.tasks.filter((t) =>
      isWithinUserScope(currentUser, t.locationId, state.locations, strictScope)
    );
    for (const t of scopedTasks) {
      if (!['SUBMITTED', 'RETURNED', 'APPROVED'].includes(t.status)) continue;
      const pending = t.status === 'SUBMITTED';
      const approveChk = pending ? canTransitionTask(currentUser, t, 'APPROVED') : { allowed: false };
      const returnChk = pending ? canTransitionTask(currentUser, t, 'RETURNED') : { allowed: false };
      const sodBlocked =
        t.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: Task creator cannot approve own submitted task.'
          : undefined;

      items.push({
        key: `tsk-${t.id}`,
        id: t.id,
        kind: 'TASK',
        workflowKind: 'TASK',
        kindLabel: 'Work Task',
        code: t.horizon,
        title: t.title,
        summaryDetail: `${t.description} · Due ${t.dueDate} · Priority ${t.priority}`,
        moduleLabel: `${t.module} · ${t.priority}`,
        locationId: t.locationId,
        confidentiality: 'PUBLIC_INTERNAL',
        status: t.status,
        createdByUserId: t.createdByUserId,
        updatedAt: t.updatedAt,
        revisionNumber: 1,
        overdueInfo: computeWorkflowOverdueDays(t.updatedAt, t.status),
        targetRoute: 'tasks',
        canVerify: false,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: t.returnReason,
        onApprove: approveChk.allowed
          ? () => onSaveTask({ ...t, status: 'APPROVED', approvedByUserId: currentUser.id, updatedAt: Date.now() }, false)
          : undefined,
        onReturn: returnChk.allowed
          ? (reason) => onSaveTask({ ...t, status: 'RETURNED', returnReason: reason, updatedAt: Date.now() }, false)
          : undefined,
      });
    }

    // 7. M14 Indicators
    const indicators = filterReadableIndicators(currentUser, state.indicators, state.locations, strictScope);
    for (const ind of indicators) {
      if (!['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'RETURNED', 'APPROVED'].includes(ind.status)) continue;
      const pending = ['SUBMITTED', 'UNDER_REVIEW', 'VERIFIED'].includes(ind.status);
      const verifyChk =
        ind.status === 'SUBMITTED' || ind.status === 'UNDER_REVIEW'
          ? canTransitionIndicatorRecord(currentUser, ind, 'VERIFIED', state.locations, strictScope)
          : { allowed: false };
      const approveChk = pending
        ? canTransitionIndicatorRecord(currentUser, ind, 'APPROVED', state.locations, strictScope)
        : { allowed: false };
      const returnChk = pending
        ? canTransitionIndicatorRecord(currentUser, ind, 'RETURNED', state.locations, strictScope)
        : { allowed: false };
      const sodBlocked =
        ind.createdByUserId === currentUser.id && pending
          ? 'Segregation of Duties: Indicator author cannot verify or approve own KPI.'
          : undefined;

      items.push({
        key: `ind-${ind.id}`,
        id: ind.id,
        kind: 'INDICATOR',
        workflowKind: 'INDICATOR',
        kindLabel: 'M14 Indicator',
        code: ind.code,
        title: ind.name,
        summaryDetail: `Target ${ind.target} ${ind.unit} · Actual ${ind.actual ?? 'N/A'} · Formula ${ind.formula || 'Direct'}`,
        moduleLabel: `${ind.module} · ${ind.reportingPeriod}`,
        locationId: ind.locationId,
        confidentiality: 'PUBLIC_INTERNAL',
        status: ind.status,
        createdByUserId: ind.createdByUserId,
        updatedAt: ind.updatedAt,
        revisionNumber: 1,
        overdueInfo: computeWorkflowOverdueDays(ind.updatedAt, ind.status),
        targetRoute: 'm14',
        canVerify: verifyChk.allowed,
        canApprove: approveChk.allowed,
        canReturn: returnChk.allowed,
        sodBlockedReason: sodBlocked,
        returnReason: ind.returnReason,
        onVerify: verifyChk.allowed ? () => onTransitionIndicator(ind.id, 'VERIFIED') : undefined,
        onApprove: approveChk.allowed ? () => onTransitionIndicator(ind.id, 'APPROVED') : undefined,
        onReturn: returnChk.allowed ? (reason) => onTransitionIndicator(ind.id, 'RETURNED', reason) : undefined,
      });
    }

    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  }, [
    state,
    currentUser,
    strictScope,
    roleProfile.planningReporting.view_reports,
    readableDocuments,
    onTransitionRecord,
    onTransitionIndicator,
    onSaveTask,
    onSaveDocument,
    onSaveStrategicPlan,
    onSaveAnnualPlan,
    onSaveQuarterlyPlan,
    onSaveMonthlyPlan,
    onSaveWeeklyPlan,
    onSaveReport,
    onSaveO4Report,
    onSaveStandardizedReport,
  ]);

  const pendingStatuses = new Set([
    'SUBMITTED',
    'UNDER_REVIEW',
    'VERIFIED',
    'DEPARTMENT_REVIEW',
    'SUPERVISOR_REVIEW',
    'BUDGET_REVIEW',
  ]);
  const returnedStatuses = new Set(['RETURNED', 'RETURNED_FOR_CORRECTION', 'RETURNED_FOR_REVISION', 'REJECTED']);

  const pendingActionItems = useMemo(
    () => unifiedQueue.filter((item) => pendingStatuses.has(item.status)),
    [unifiedQueue]
  );

  const overdueCount = useMemo(
    () => pendingActionItems.filter((item) => item.overdueInfo.isOverdue).length,
    [pendingActionItems]
  );

  const mySubmissionItems = useMemo(
    () =>
      unifiedQueue.filter(
        (item) =>
          item.createdByUserId === currentUser.id &&
          (pendingStatuses.has(item.status) || returnedStatuses.has(item.status))
      ),
    [unifiedQueue, currentUser.id]
  );

  const recentDecisionItems = useMemo(
    () =>
      unifiedQueue.filter(
        (item) => item.status === 'APPROVED' || returnedStatuses.has(item.status)
      ),
    [unifiedQueue]
  );

  const activeItems = useMemo(() => {
    const base =
      activeTab === 'pending_action'
        ? pendingActionItems
        : activeTab === 'my_submissions'
          ? mySubmissionItems
          : recentDecisionItems;
    const q = searchQuery.trim().toLowerCase();
    return base.filter((item) => {
      if (kindFilter !== 'ALL' && item.kind !== kindFilter) return false;
      if (
        q &&
        !item.title.toLowerCase().includes(q) &&
        !item.code.toLowerCase().includes(q) &&
        !item.moduleLabel.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [activeTab, pendingActionItems, mySubmissionItems, recentDecisionItems, kindFilter, searchQuery]);

  const activeReturnItem = returnTargetKey
    ? unifiedQueue.find((i) => i.key === returnTargetKey) || null
    : null;
  const inspectedItem = inspectedKey
    ? unifiedQueue.find((i) => i.key === inspectedKey) || null
    : null;
  const escalateItem = escalateTargetKey
    ? unifiedQueue.find((i) => i.key === escalateTargetKey) || null
    : null;

  const inspectedLinkedDocs = useMemo(() => {
    if (!inspectedItem) return [];
    return readableDocuments.filter((d) => d.linkedRecordId === inspectedItem.id);
  }, [inspectedItem, readableDocuments]);

  const inspectedAuditTimeline = useMemo(() => {
    if (!inspectedItem) return [];
    return state.auditLog.filter(
      (entry) =>
        entry.entityId === inspectedItem.id && canReadConfidential(currentUser, entry.confidentiality)
    );
  }, [inspectedItem, state.auditLog, currentUser]);

  const executeDelegatedLocalDecision = async (
    item: UnifiedApprovalItem,
    nextStatus: string,
    comment?: string
  ): Promise<boolean> => {
    if (!selectedDelegationId) return false;
    setActionError(null);
    const guard = validateLocalDelegationForEntity({
      state,
      delegateUser: currentUser,
      delegationId: selectedDelegationId,
      entityCreatedByUserId: item.createdByUserId,
      entityLocationId: item.locationId,
      confidentiality: item.confidentiality,
    });
    if (!guard.ok) {
      setActionError(guard.error);
      return true;
    }

    if (onExecuteDelegatedDecision) {
      const res = await onExecuteDelegatedDecision({
        entityType: item.kind,
        entityId: item.id,
        entityCode: item.code,
        nextStatus,
        comment,
        delegationId: selectedDelegationId,
      });
      if (res && !res.ok) {
        setActionError(res.error || 'Delegated offline workflow decision rejected.');
        return true;
      }
      setActionFeedback(
        `Recorded local delegated decision (${nextStatus}) for ${item.code} on behalf of ${guard.delegator.name}.`
      );
      return true;
    }

    // Fallback: execute direct callback if user also holds the needed role directly
    if (nextStatus === 'VERIFIED' && item.onVerify) {
      const res = await item.onVerify();
      if (res && res.ok === false) {
        setActionError(res.error || 'Offline persistence failed.');
        return true;
      }
      setActionFeedback(`Recorded delegated verification for ${item.code}.`);
      return true;
    }
    if (nextStatus === 'APPROVED' && item.onApprove) {
      const res = await item.onApprove();
      if (res && res.ok === false) {
        setActionError(res.error || 'Offline persistence failed.');
        return true;
      }
      setActionFeedback(`Recorded delegated approval for ${item.code}.`);
      return true;
    }
    if (comment && item.onReturn) {
      const res = await item.onReturn(comment);
      if (res && res.ok === false) {
        setActionError(res.error || 'Offline persistence failed.');
        return true;
      }
      setActionFeedback(`Recorded delegated return for ${item.code}.`);
      return true;
    }

    setActionError('Delegated workflow executor is not configured for this item.');
    return true;
  };

  const submitReturn = async () => {
    if (!activeReturnItem) return;
    const trimmed = returnReasonText.trim();
    if (trimmed.length < 4) {
      setReturnValidationError('Provide a clear correction reason (minimum 4 characters) before returning.');
      return;
    }
    if (selectedDelegationId) {
      const targetReturnStatus =
        activeReturnItem.kind === 'PLAN'
          ? 'RETURNED_FOR_REVISION'
          : activeReturnItem.kind === 'STANDARDIZED_REPORT' ||
              activeReturnItem.kind === 'O4_REPORT' ||
              activeReturnItem.kind === 'LEGACY_REPORT'
            ? 'RETURNED_FOR_CORRECTION'
            : 'RETURNED';
      await executeDelegatedLocalDecision(activeReturnItem, targetReturnStatus, trimmed);
    } else if (activeReturnItem.onReturn) {
      const res = await activeReturnItem.onReturn(trimmed);
      if (res && res.ok === false) {
        setReturnValidationError(res.error || 'Offline persistence failed. Return decision was not saved.');
        return;
      }
      setActionFeedback(`Returned ${activeReturnItem.code} for correction.`);
    }
    setReturnTargetKey(null);
    setReturnReasonText('');
    setReturnValidationError(null);
  };

  const submitEscalation = async () => {
    if (!escalateItem) return;
    const trimmed = escalateReason.trim();
    if (trimmed.length < 4) {
      setActionError('Provide a clear escalation reason (minimum 4 characters).');
      return;
    }
    setActionError(null);
    if (onEscalateItem) {
      await onEscalateItem({
        entityKind: escalateItem.workflowKind,
        entityId: escalateItem.id,
        entityCode: escalateItem.code,
        entityTitle: escalateItem.title,
        confidentiality: escalateItem.confidentiality,
        overdueDays: escalateItem.overdueInfo.overdueDays,
        escalatedToRole: escalateToRole,
        reason: trimmed,
      });
    }
    setActionFeedback(
      `Manual escalation logged for ${escalateItem.code} to ${escalateToRole}. Record status remains unchanged (no auto-approval).`
    );
    setEscalateTargetKey(null);
    setEscalateReason('');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Institutional Approvals & Verification Queue"
        subtitle={`Unified RBAC-enforced decision desk (${ACTIVE_WORKFLOW_DEFINITION_ID} v${ACTIVE_WORKFLOW_VERSION}) across Operational Records (M01–M15), Plans, Reports, Documents, Tasks, and M14 Indicators.`}
        actions={
          <StatusBadge
            status={hasAnyApprovalPrivilege ? 'VERIFIED' : 'DRAFT'}
            label={hasAnyApprovalPrivilege ? 'Approver Desk Active' : 'Submitter Tracker Only'}
          />
        }
      />

      {!hasAnyApprovalPrivilege && (
        <InlineAlert
          tone="info"
          title="Read-Only Submission Tracker (Permission Enforced)"
        >
          Role <span className="font-semibold">{roleProfile.label}</span> can create and submit field records, plans, and reports,
          but verification and final approval require Supervisor, Engineer, Case Officer, HR Manager, or Admin authority.
          Track your pending and returned items under <span className="font-semibold">My Submitted & Returned</span>.
        </InlineAlert>
      )}

      {actionFeedback && (
        <InlineAlert tone="success" title="Workflow Governance Action">
          {actionFeedback}
        </InlineAlert>
      )}

      {actionError && (
        <InlineAlert tone="danger" title="Workflow Decision Rejected">
          {actionError}
        </InlineAlert>
      )}

      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <MetricCard
          label="Pending Review Queue"
          value={pendingActionItems.length}
          detail="In-scope submitted items"
          icon={<ClipboardCheck className="h-4 w-4" aria-hidden="true" />}
        />
        <MetricCard
          label="Actionable by Me"
          value={pendingActionItems.filter((i) => i.canVerify || i.canApprove).length}
          detail="Excludes own submissions (SoD)"
          tone="green"
          icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
        />
        <MetricCard
          label="Overdue Pending SLA"
          value={overdueCount}
          detail="Manual escalation only (no auto-approve)"
          tone={overdueCount > 0 ? 'warning' : 'default'}
          icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
        />
        <MetricCard
          label="Approved & Returned Log"
          value={recentDecisionItems.length}
          detail="Audit-backed workflow decisions"
          icon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
        />
      </div>

      {myActiveDelegations.length > 0 && (
        <Card className="border-slate-200 bg-slate-50/70">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-700">
              <UserCheck className="h-4 w-4 text-[#0F2942] shrink-0" aria-hidden="true" />
              <div>
                <span className="font-semibold text-[#0F2942]">Active Bounded Workflow Delegation</span>
                <span className="ml-1.5 text-slate-600">
                  Admin-authorized temporary proxy authority (never bypasses SoD or M15/HR confidentiality).
                </span>
              </div>
            </div>
            <StandardSelect
              aria-label="Select active bounded delegation"
              value={selectedDelegationId}
              onChange={(e) => setSelectedDelegationId(e.target.value)}
              className="w-auto min-w-[260px]"
            >
              <option value="">Act under direct role ({roleProfile.label})</option>
              {myActiveDelegations.map((d) => (
                <option key={d.id} value={d.id}>
                  On behalf of {d.delegatorName || d.delegatorUserId} ({d.scopeLocationId} · until {new Date(d.effectiveTo).toLocaleDateString()})
                </option>
              ))}
            </StandardSelect>
          </div>
        </Card>
      )}

      <StandardTabs
        tabs={[
          { id: 'pending_action', label: 'Pending Review Queue', count: pendingActionItems.length },
          { id: 'my_submissions', label: 'My Submitted & Returned', count: mySubmissionItems.length },
          { id: 'recent_decisions', label: 'Recent Decisions', count: recentDecisionItems.length },
          { id: 'policy_reference', label: 'Workflow Policies & SoD' },
        ]}
        activeTab={activeTab}
        onChange={(k) => setActiveTab(k as ApprovalTabKey)}
      />

      {activeTab === 'policy_reference' ? (
        <div className="space-y-5">
          <InlineAlert
            tone="warning"
            title={`Active Engine: ${ACTIVE_WORKFLOW_DEFINITION_ID} v${ACTIVE_WORKFLOW_VERSION} — Draft Policies Locked`}
          >
            Runtime enforcement uses canonical transitions across WF-01 through WF-10 with strict Segregation of Duties and immutable logging.
            Unapproved draft workflow policy v0.4 and post-closure reopening draft v0.1 remain strictly inactive pending formal institutional sign-off.
          </InlineAlert>

          <DataTableContainer
            title="Workflow Policy Register (Active vs Draft Non-Activated)"
            subtitle="Only formally authorized specifications can enter active workflow execution."
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Policy Code</th>
                  <th className="px-4 py-2.5 font-semibold">Version</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold">Auto-Approve</th>
                  <th className="px-4 py-2.5 font-semibold">Blocking / Authorization Ref</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {WORKFLOW_POLICY_REGISTER.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5">
                      <div className="font-mono font-bold text-[#0F2942]">{p.policyCode}</div>
                      <div className="text-[11px] text-slate-600">{p.name}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums">v{p.version}</td>
                    <td className="px-4 py-2.5">
                      <StatusBadge
                        status={p.isActive ? 'ACTIVE' : 'WARNING'}
                        label={p.isActive ? 'ACTIVE_AUTHORIZED' : p.status}
                      />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700">
                      {p.autoApproveAllowed ? 'ALLOWED' : 'PROHIBITED'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      <div>{p.authorizationRef}</div>
                      {p.blockingDecisionIds.length > 0 && (
                        <div className="font-mono text-[11px] text-amber-700 mt-0.5">
                          Blocked by: {p.blockingDecisionIds.join(', ')}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>

          <DataTableContainer
            title="Canonical Workflow Inventory (WF-01 – WF-10)"
            subtitle="Explicit state transitions and mandatory justification states enforced across client and server."
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">ID</th>
                  <th className="px-4 py-2.5 font-semibold">Workflow</th>
                  <th className="px-4 py-2.5 font-semibold">Initial / Terminal</th>
                  <th className="px-4 py-2.5 font-semibold">SoD</th>
                  <th className="px-4 py-2.5 font-semibold">Mandatory Justification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {CANONICAL_WORKFLOW_INVENTORY.map((wf) => (
                  <tr key={wf.workflowId}>
                    <td className="px-4 py-2.5 font-mono font-bold text-[#0F2942]">{wf.workflowId}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-slate-900">{wf.name}</div>
                      <div className="font-mono text-[11px] text-slate-500">{wf.entityKind}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700">
                      {wf.initialState} &rarr; {wf.terminalStates.join(', ')}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge
                        status={wf.sodRequired ? 'VERIFIED' : 'DRAFT'}
                        label={wf.sodRequired ? 'Enforced' : 'Config/Import'}
                      />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                      {wf.mandatoryJustificationStates.length > 0
                        ? wf.mandatoryJustificationStates.join(', ')
                        : 'Optional'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>

          <DataTableContainer
            title="Separation-of-Duties (SoD) & Authorization Register"
            subtitle="Verified 7 active runtime roles paired with non-self-approval and confidentiality non-escalation rules."
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Role</th>
                  <th className="px-3 py-2.5 font-semibold">Create / Submit</th>
                  <th className="px-3 py-2.5 font-semibold">Review / Verify</th>
                  <th className="px-3 py-2.5 font-semibold">Final Approve</th>
                  <th className="px-3 py-2.5 font-semibold">Confidentiality & SoD Constraints</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {WORKFLOW_SOD_MATRIX.map((row) => (
                  <tr key={row.roleCode}>
                    <td className="px-3 py-2.5">
                      <div className="font-mono font-bold text-[#0F2942]">{row.roleCode}</div>
                      <div className="text-[11px] text-slate-500">{row.roleLabel}</div>
                    </td>
                    <td className="px-3 py-2.5 font-mono">
                      {row.seats.CREATOR ? 'YES' : 'NO'} / {row.seats.SUBMITTER ? 'YES' : 'NO'}
                    </td>
                    <td className="px-3 py-2.5 font-mono">
                      {row.seats.REVIEWER ? 'YES (Peer)' : 'NO'}
                    </td>
                    <td className="px-3 py-2.5 font-mono">
                      {row.seats.APPROVER ? 'YES (Peer)' : 'NO'}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div>{row.confidentialityClearance}</div>
                      <div className="text-[11px] text-amber-800 mt-0.5">{row.constraints}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>

          <DataTableContainer
            title="Institutional Workflow Authorization Register (AUTH-WF-01 .. AUTH-WF-07)"
            subtitle="Separates live authorized governance rules from non-activated policy drafts."
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Rule ID</th>
                  <th className="px-3 py-2.5 font-semibold">Domain</th>
                  <th className="px-3 py-2.5 font-semibold">Authority Status</th>
                  <th className="px-3 py-2.5 font-semibold">Rule Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER.map((r) => (
                  <tr key={r.ruleId}>
                    <td className="px-3 py-2 font-mono font-bold text-[#0F2942]">{r.ruleId}</td>
                    <td className="px-3 py-2 font-semibold text-slate-800">{r.workflowDomain}</td>
                    <td className="px-3 py-2">
                      <StatusBadge
                        status={r.authorityStatus === 'AUTHORIZED_SPEC_V12' ? 'ACTIVE' : 'WARNING'}
                        label={r.authorityStatus}
                      />
                    </td>
                    <td className="px-3 py-2 text-slate-600">{r.activeRule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      ) : (
        <>
          <FilterToolbar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Filter approvals by reference code, title, or module…"
          >
            <StandardSelect
              aria-label="Filter approval entity type"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as 'ALL' | ApprovalEntityKind)}
              className="w-auto min-w-[180px]"
            >
              <option value="ALL">All Workflow Entities</option>
              <option value="RECORD">Operational Records</option>
              <option value="STANDARDIZED_REPORT">Standardized Reports</option>
              <option value="PLAN">Multi-Tier Plans</option>
              <option value="O4_REPORT">O4 Reports</option>
              <option value="LEGACY_REPORT">Institutional Reports</option>
              <option value="DOCUMENT">Controlled Documents</option>
              <option value="TASK">Work Tasks</option>
              <option value="INDICATOR">M14 Indicators</option>
            </StandardSelect>
          </FilterToolbar>

          {activeReturnItem && (
            <Card className="border-amber-300 bg-amber-50/40">
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#0F2942]">
                      Return for Correction: {activeReturnItem.code}
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">{activeReturnItem.title}</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setReturnTargetKey(null);
                      setReturnReasonText('');
                      setReturnValidationError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                <FormField
                  label="Mandatory Return / Correction Reason"
                  htmlFor="approval-return-reason"
                  required
                  error={returnValidationError || undefined}
                >
                  <StandardTextarea
                    id="approval-return-reason"
                    rows={2}
                    value={returnReasonText}
                    onChange={(e) => {
                      setReturnReasonText(e.target.value);
                      setReturnValidationError(null);
                    }}
                    placeholder="Specify the field discrepancy, missing evidence, or calculation error to fix…"
                  />
                </FormField>
                <div className="flex justify-end gap-2">
                  <Button variant="destructive" size="sm" onClick={() => void submitReturn()}>
                    Confirm Return
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {escalateItem && (
            <Card className="border-red-300 bg-red-50/30">
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#0F2942]">
                      Manual SLA Escalation: {escalateItem.code}
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      {escalateItem.title} · Overdue {escalateItem.overdueInfo.overdueDays} day(s). Escalation alerts reviewers and never auto-approves.
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEscalateTargetKey(null);
                      setEscalateReason('');
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <FormField label="Escalate To Authority Role" htmlFor="escalate-role-select">
                    <StandardSelect
                      id="escalate-role-select"
                      value={escalateToRole}
                      onChange={(e) => setEscalateToRole(e.target.value as RoleCode)}
                    >
                      <option value="ADMIN">ADMIN (Institutional Admin)</option>
                      <option value="SUPERVISOR">SUPERVISOR (Zone/Woreda)</option>
                      {escalateItem.confidentiality === 'CONFIDENTIAL_M15' && (
                        <option value="CASE_OFFICER">CASE_OFFICER (M15 Safeguard)</option>
                      )}
                      {escalateItem.confidentiality === 'CONFIDENTIAL_HR' && (
                        <option value="HR_MANAGER">HR_MANAGER (HR Authority)</option>
                      )}
                    </StandardSelect>
                  </FormField>
                  <div className="sm:col-span-2">
                    <FormField label="Escalation Justification" htmlFor="escalate-reason-input" required>
                      <StandardInput
                        id="escalate-reason-input"
                        type="text"
                        value={escalateReason}
                        onChange={(e) => setEscalateReason(e.target.value)}
                        placeholder="Explain urgency or reviewer SLA breach…"
                      />
                    </FormField>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="primary" size="sm" onClick={() => void submitEscalation()}>
                    Log Escalation Alert
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {inspectedItem && (
            <Card className="border-[#0F2942]/30 bg-white space-y-4">
              <SectionHeader
                title={`Inspection Panel: ${inspectedItem.code} — ${inspectedItem.title}`}
                subtitle={`${inspectedItem.kindLabel} · ${inspectedItem.moduleLabel} · Revision v${inspectedItem.revisionNumber}`}
                actions={
                  <div className="flex items-center gap-2">
                    <StatusBadge status={inspectedItem.status} />
                    <Button variant="ghost" size="sm" onClick={() => setInspectedKey(null)}>
                      Close Inspection
                    </Button>
                  </div>
                }
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div>
                  <div className="text-slate-500">Jurisdiction</div>
                  <div className="font-semibold text-slate-900">
                    {locMap.get(inspectedItem.locationId)?.name || inspectedItem.locationId}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Submitted By</div>
                  <div className="font-semibold text-slate-900">
                    {userMap.get(inspectedItem.createdByUserId)?.name || inspectedItem.createdByUserId}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Confidentiality Tier</div>
                  <div className="font-mono font-semibold text-[#0F2942]">{inspectedItem.confidentiality}</div>
                </div>
                <div>
                  <div className="text-slate-500">SLA Status</div>
                  <div className="font-mono font-semibold text-slate-900 tabular-nums">
                    {inspectedItem.overdueInfo.isOverdue
                      ? `OVERDUE (${inspectedItem.overdueInfo.overdueDays}d)`
                      : inspectedItem.overdueInfo.isPendingReview
                        ? 'Within Review Window'
                        : 'Finalized / Returned'}
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-700 leading-relaxed border-l-2 border-[#0F2942] pl-3">
                {inspectedItem.summaryDetail}
              </div>

              {inspectedItem.overdueInfo.isOverdue && (
                <InlineAlert tone="warning" title="Overdue Review Window — Manual Decision Required">
                  Pending item is {inspectedItem.overdueInfo.overdueDays} day(s) past review SLA. BQQU SMART never auto-approves overdue submissions; an authorized peer or escalated supervisor must inspect and decide explicitly.
                </InlineAlert>
              )}

              {inspectedItem.sodBlockedReason && (
                <InlineAlert tone="warning" title="Segregation of Duties Enforced">
                  {inspectedItem.sodBlockedReason}
                </InlineAlert>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#0F2942]">
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    Linked Evidence Documents ({inspectedLinkedDocs.length})
                  </div>
                  {inspectedLinkedDocs.length === 0 ? (
                    <div className="text-slate-500">No linked controlled documents attached directly to this entity ID.</div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {inspectedLinkedDocs.map((doc) => (
                        <div key={doc.id} className="py-1.5 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-mono font-semibold text-[#0F2942]">{doc.docCode}</span> — {doc.title}
                          </div>
                          <StatusBadge status={doc.status} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#0F2942]">
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    Decision & Audit History ({inspectedAuditTimeline.length})
                  </div>
                  {inspectedAuditTimeline.length === 0 ? (
                    <div className="text-slate-500">No local transition events recorded yet in current session.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto">
                      {inspectedAuditTimeline.slice(0, 8).map((ev) => (
                        <div key={ev.id} className="py-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-slate-800">{ev.action}</span>
                            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                              {new Date(ev.timestamp).toLocaleString()}
                            </span>
                          </div>
                          <div className="text-slate-600">{ev.summary}</div>
                          {ev.justification && (
                            <div className="text-[11px] text-amber-800">Note: {ev.justification}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3">
                {pendingStatuses.has(inspectedItem.status) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEscalateTargetKey(inspectedItem.key);
                      setEscalateReason('');
                    }}
                  >
                    Escalate Item
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onNavigate(inspectedItem.targetRoute, inspectedItem.targetSubTab)}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  Open Source Workspace
                </Button>
              </div>
            </Card>
          )}

          {activeItems.length === 0 ? (
            <EmptyState
              title="No Matching Workflow Items"
              description={
                activeTab === 'pending_action'
                  ? 'All submitted records, plans, and reports inside your jurisdiction have been processed.'
                  : 'No matching submissions or workflow decisions found for the current filters.'
              }
            />
          ) : (
            <DataTableContainer
              title={
                activeTab === 'pending_action'
                  ? 'Pending Approvals & Verifications'
                  : activeTab === 'my_submissions'
                    ? 'My Submitted & Returned Items'
                    : 'Recent Approval & Return Decisions'
              }
              subtitle="All transitions enforce explicit state-machine validation, Segregation of Duties, geographic/confidentiality scope, and immutable audit logging."
              footer={`Active Workflow Engine: ${ACTIVE_WORKFLOW_DEFINITION_ID} v${ACTIVE_WORKFLOW_VERSION} · 100% Offline Local Workflow Enforcement & Audit Ledger.`}
            >
              <table className="w-full min-w-[860px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-2.5">Type & Ref</th>
                    <th className="px-4 py-2.5">Title & Scope</th>
                    <th className="px-4 py-2.5">Submitted By</th>
                    <th className="px-4 py-2.5">Status / SLA</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeItems.map((item) => {
                    const submitterName = userMap.get(item.createdByUserId)?.name || item.createdByUserId;
                    const locName = locMap.get(item.locationId)?.name || item.locationId;
                    const delegatedActive = Boolean(selectedDelegationId && pendingStatuses.has(item.status) && !item.sodBlockedReason);
                    return (
                      <tr key={item.key} className="hover:bg-slate-50/80">
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-[#0F2942]">{item.kindLabel}</div>
                          <div className="font-mono text-[11px] text-slate-500 tabular-nums">{item.code}</div>
                        </td>
                        <td className="px-4 py-3 align-top max-w-[360px]">
                          <div className="font-semibold text-slate-900">{item.title}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {item.moduleLabel} · {locName}
                          </div>
                          {item.sodBlockedReason && (
                            <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>{item.sodBlockedReason}</span>
                            </div>
                          )}
                          {item.qualityBlockedReason && (
                            <div className="mt-1 text-[11px] font-medium text-red-700">
                              {item.qualityBlockedReason}
                            </div>
                          )}
                          {item.returnReason && (
                            <div className="mt-1 text-[11px] text-red-700">
                              Return note: {item.returnReason}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top text-slate-700">
                          <div>{submitterName}</div>
                          <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {new Date(item.updatedAt).toLocaleDateString()}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top space-y-1">
                          <div>
                            <StatusBadge status={item.status} />
                          </div>
                          {item.overdueInfo.isOverdue && (
                            <div className="font-mono text-[10px] font-semibold text-amber-700 tabular-nums">
                              SLA +{item.overdueInfo.overdueDays}d overdue
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setInspectedKey(inspectedKey === item.key ? null : item.key)}
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              Inspect
                            </Button>
                            {item.canVerify && item.onVerify && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={async () => {
                                  if (delegatedActive) {
                                    await executeDelegatedLocalDecision(item, 'VERIFIED');
                                  } else {
                                    setActionError(null);
                                    const res = await item.onVerify?.();
                                    if (res && res.ok === false) {
                                      setActionError(res.error || 'Offline persistence failed. Verification was not saved.');
                                      return;
                                    }
                                    setActionFeedback(`Verified ${item.code}.`);
                                  }
                                }}
                              >
                                Verify
                              </Button>
                            )}
                            {(item.canApprove || delegatedActive) && (
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={async () => {
                                  if (delegatedActive) {
                                    await executeDelegatedLocalDecision(item, 'APPROVED');
                                  } else {
                                    setActionError(null);
                                    const res = await item.onApprove?.();
                                    if (res && res.ok === false) {
                                      setActionError(res.error || 'Offline persistence failed. Approval was not saved.');
                                      return;
                                    }
                                    setActionFeedback(`Approved ${item.code}.`);
                                  }
                                }}
                              >
                                Approve
                              </Button>
                            )}
                            {(item.canReturn || delegatedActive) && (
                              <Button
                                variant="destructive"
                                size="sm"
                                onClick={() => {
                                  setReturnTargetKey(item.key);
                                  setReturnReasonText('');
                                  setReturnValidationError(null);
                                }}
                              >
                                Return
                              </Button>
                            )}
                            {pendingStatuses.has(item.status) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setEscalateTargetKey(item.key);
                                  setEscalateReason('');
                                }}
                              >
                                Escalate
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onNavigate(item.targetRoute, item.targetSubTab)}
                            >
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                              Open
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </>
      )}
    </div>
  );
};
