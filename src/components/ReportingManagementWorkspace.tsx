import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  ClipboardCheck,
  FilePlus2,
  FileSpreadsheet,
  Lock,
  Paperclip,
  Plus,
  Printer,
  RefreshCw,
  Unlock,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  CentralAppState,
  ConfidentialityTier,
  ModuleCode,
  O4FieldDefinition,
  O4FieldType,
  O4FieldValue,
  O4Report,
  O4SectionDefinition,
  O4Template,
  Report,
  ReportAttachment,
  ReportLifecycleStatus,
  ReportTemplate,
  ReportTemplateCategory,
  ReportingFrequency,
  ReportingPeriod,
  UserAccount,
} from '../types/bqqu';
import {
  canPerformReportingAction,
  canReadConfidential,
  canTransitionReportStatus,
  filterReadableO4Reports,
  filterReadableReports,
  getRoleProfile,
  hasPlanningReportingPermission,
} from '../lib/permissions';
import {
  buildReportDataSummarySnapshot,
  dispatchInstitutionalPrint,
  exportExcelWorkbook,
  generateInstitutionalPrintHtml,
  populateAndRecalculateO4Fields,
  validateO4Template,
  validateReportDraft,
} from '../lib/planningReportingEngine';
import { saveAttachmentBlob, loadAttachmentBlob } from '../lib/offlineStorage';
import { triggerBinaryDownload, triggerFileDownload } from '../lib/validation';
import { CascadingLocationSelector } from './CascadingLocationSelector';
import { ReportsAnalyticsView } from './PlanningHrLocationsReports';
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

export interface ReportingManagementProps {
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  onSaveReportingPeriod: (period: ReportingPeriod, isNew: boolean) => void;
  onSaveReportTemplate: (tpl: ReportTemplate, isNew: boolean) => void;
  onSaveReport: (report: Report, isNew: boolean) => void;
  onSaveO4Template: (tpl: O4Template, isNew: boolean) => void;
  onSaveO4Report: (report: O4Report, isNew: boolean) => void;
}

type ReportingSubTab =
  | 'dashboard'
  | 'register'
  | 'wizard'
  | 'periods'
  | 'templates'
  | 'o4_workspace'
  | 'o4_builder'
  | 'analytics_8';

const CATEGORY_LABELS: Record<ReportTemplateCategory, string> = {
  A_INSTITUTIONAL: 'A · Institutional Reports',
  B_OPERATIONAL: 'B · Operational Activity',
  C_PLANNING: 'C · Planning & Performance',
  D_GEOGRAPHIC: 'D · Geographic Reports',
  E_MODULE: 'E · Module-Specific (M01–M15)',
  F_GOVERNANCE: 'F · Management & Governance',
};

const O4_FIELD_TYPES: O4FieldType[] = [
  'SHORT_TEXT',
  'LONG_TEXT',
  'INTEGER',
  'DECIMAL',
  'PERCENTAGE',
  'CURRENCY_ETB',
  'DATE',
  'DATE_RANGE',
  'DROPDOWN',
  'MULTI_SELECT',
  'CHECKBOX',
  'RADIO',
  'YES_NO',
  'GEOGRAPHIC_LOCATION',
  'NUMERIC_INDICATOR',
  'CALCULATED_FIELD',
  'REPEATING_TABLE',
  'FILE_ATTACHMENT',
  'SIGNATURE_APPROVAL',
];

export const ReportingManagementWorkspace: React.FC<ReportingManagementProps> = ({
  state,
  currentUser,
  initialSubTab,
  onSaveReportingPeriod,
  onSaveReportTemplate,
  onSaveReport,
  onSaveO4Template,
  onSaveO4Report,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const strictScope = state.config.enforceStrictLocationScope;
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const userMap = useMemo(() => new Map(state.users.map((u) => [u.id, u])), [state.users]);

  const resolveReportingSubTab = (raw?: string): ReportingSubTab =>
    raw === 'o4'
      ? 'o4_workspace'
      : raw === 'analytics_8'
        ? 'analytics_8'
        : 'dashboard';

  const [subTab, setSubTab] = useState<ReportingSubTab>(() =>
    resolveReportingSubTab(initialSubTab)
  );
  useEffect(() => {
    if (initialSubTab) {
      setSubTab(resolveReportingSubTab(initialSubTab));
    }
  }, [initialSubTab]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Filters for Report Register
  const [rStatusFilter, setRStatusFilter] = useState<string>('ALL');
  const [rCategoryFilter, setRCategoryFilter] = useState<string>('ALL');
  const [rPeriodFilter, setRPeriodFilter] = useState<string>('ALL');
  const [rSearch, setRSearch] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  const readableReports = useMemo(
    () => filterReadableReports(currentUser, state.reports, state.locations, strictScope),
    [currentUser, state.reports, state.locations, strictScope]
  );
  const readableO4Reports = useMemo(
    () => filterReadableO4Reports(currentUser, state.o4Reports, state.locations, strictScope),
    [currentUser, state.o4Reports, state.locations, strictScope]
  );
  const readableTemplates = useMemo(
    () =>
      state.reportTemplates.filter(
        (t) =>
          canReadConfidential(currentUser, t.confidentiality) &&
          (t.moduleScope !== 'M15' || roleProfile.canAccessM15Confidential)
      ),
    [state.reportTemplates, currentUser, roleProfile.canAccessM15Confidential]
  );

  // 6.1 Reporting Dashboard Metrics (16 live indicators)
  const dashboardMetrics = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const total = readableReports.length;
    const draft = readableReports.filter((r) => r.status === 'DRAFT' || r.status === 'INCOMPLETE_DRAFT').length;
    const submitted = readableReports.filter((r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW').length;
    const verified = readableReports.filter((r) => r.status === 'VERIFIED').length;
    const approved = readableReports.filter((r) => r.status === 'APPROVED' || r.status === 'ARCHIVED').length;
    const returned = readableReports.filter((r) => r.status === 'RETURNED_FOR_CORRECTION').length;
    const incomplete = readableReports.filter((r) => r.isIncompleteSubmission).length;
    const openPeriods = state.reportingPeriods.filter((p) => p.status === 'OPEN' || p.status === 'GRACE_PERIOD').length;
    const overduePeriods = state.reportingPeriods.filter((p) => p.status === 'OPEN' && p.submissionDeadline < today).length;
    const o4Total = readableO4Reports.length;
    const o4Approved = readableO4Reports.filter((r) => r.status === 'APPROVED').length;
    const onTimeRate = total > 0 ? Math.round(((approved + verified + submitted) / total) * 100) : null;

    return {
      total,
      draft,
      submitted,
      verified,
      approved,
      returned,
      incomplete,
      openPeriods,
      overduePeriods,
      o4Total,
      o4Approved,
      onTimeRate,
      templatesCount: readableTemplates.length,
      o4TemplatesCount: state.o4Templates.length,
    };
  }, [readableReports, readableO4Reports, state.reportingPeriods, readableTemplates.length, state.o4Templates.length]);

  const categoryChartData = useMemo(() => {
    return (Object.keys(CATEGORY_LABELS) as ReportTemplateCategory[]).map((cat) => ({
      name: cat.split('_')[0],
      Reports: readableReports.filter((r) => r.category === cat).length,
      Templates: readableTemplates.filter((t) => t.category === cat).length,
    }));
  }, [readableReports, readableTemplates]);

  const filteredReports = useMemo(() => {
    return readableReports.filter((r) => {
      if (rStatusFilter !== 'ALL' && r.status !== rStatusFilter) return false;
      if (rCategoryFilter !== 'ALL' && r.category !== rCategoryFilter) return false;
      if (rPeriodFilter !== 'ALL' && r.reportingPeriodLabel !== rPeriodFilter) return false;
      if (rSearch.trim()) {
        const q = rSearch.toLowerCase();
        if (!r.title.toLowerCase().includes(q) && !r.reportCode.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [readableReports, rStatusFilter, rCategoryFilter, rPeriodFilter, rSearch]);

  const selectedReport = useMemo(
    () => filteredReports.find((r) => r.id === selectedReportId) || filteredReports[0] || null,
    [filteredReports, selectedReportId]
  );

  // ---------------- 6.3 10-Step Report Creation Wizard State ----------------
  const [wizardStep, setWizardStep] = useState<number>(1);
  const [wizTplId, setWizTplId] = useState<string>(readableTemplates[0]?.id || '');
  const [wizPeriodId, setWizPeriodId] = useState<string>(state.reportingPeriods[1]?.id || state.reportingPeriods[0]?.id || '');
  const [wizLocId, setWizLocId] = useState<string>(currentUser.assignedLocationId || 'loc-oromia');
  const [wizTitle, setWizTitle] = useState('');
  const [wizCode, setWizCode] = useState('');
  const [wizDept, setWizDept] = useState('Agricultural Extension & GIS');
  const [wizExecSummary, setWizExecSummary] = useState('');
  const [wizFindings, setWizFindings] = useState('');
  const [wizChallenges, setWizChallenges] = useState('');
  const [wizRecommendations, setWizRecommendations] = useState('');
  const [wizSectionResponses, setWizSectionResponses] = useState<Record<string, string>>({});
  const [wizAttachments, setWizAttachments] = useState<ReportAttachment[]>([]);
  const [wizAllowIncomplete, setWizAllowIncomplete] = useState(false);

  const selectedWizTpl = useMemo(
    () => readableTemplates.find((t) => t.id === wizTplId) || readableTemplates[0],
    [readableTemplates, wizTplId]
  );
  const selectedWizPeriod = useMemo(
    () => state.reportingPeriods.find((p) => p.id === wizPeriodId) || state.reportingPeriods[0],
    [state.reportingPeriods, wizPeriodId]
  );
  const wizDataSnapshot = useMemo(
    () =>
      buildReportDataSummarySnapshot(
        state,
        currentUser,
        wizLocId,
        selectedWizPeriod?.periodCode || '2026-Q4'
      ),
    [state, currentUser, wizLocId, selectedWizPeriod]
  );

  const handleWizardAttachmentUpload = async (file: File) => {
    if (file.size > 5 * 1024 * 1024) {
      setFeedback({ type: 'err', text: 'Attachment exceeds 5 MB offline limit.' });
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('File read error'));
      reader.readAsDataURL(file);
    });
    const attId = `repatt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const isConf = selectedWizTpl?.confidentiality === 'CONFIDENTIAL_M15';
    const { checksum } = await saveAttachmentBlob({
      id: attId,
      docId: `wiz-${wizCode || 'draft'}`,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      dataUrl,
      confidential: isConf,
    });
    setWizAttachments((prev) => [
      ...prev,
      {
        id: attId,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        checksum,
        addedAt: Date.now(),
        addedByUserId: currentUser.id,
      },
    ]);
    setFeedback({ type: 'ok', text: `Attached ${file.name} to offline draft.` });
  };

  const handleWizardSave = (targetStatus: 'DRAFT' | 'INCOMPLETE_DRAFT' | 'SUBMITTED') => {
    if (!selectedWizTpl || !selectedWizPeriod) {
      setFeedback({ type: 'err', text: 'Select both a template and reporting period.' });
      return;
    }
    const perm = canPerformReportingAction(
      currentUser,
      targetStatus === 'SUBMITTED' ? 'submit_report' : 'create_report',
      selectedWizTpl.confidentiality,
      wizLocId,
      state.locations,
      strictScope,
      selectedWizTpl.moduleScope
    );
    if (!perm.allowed) {
      setFeedback({ type: 'err', text: perm.reason || 'Permission denied.' });
      return;
    }
    if (targetStatus === 'SUBMITTED' && wizAllowIncomplete && !selectedWizPeriod.allowIncompleteSubmission) {
      setFeedback({
        type: 'err',
        text: `Reporting period ${selectedWizPeriod.periodCode} does not permit incomplete submissions.`,
      });
      return;
    }
    const now = Date.now();
    const candidate: Report = {
      id: `rep-${now}`,
      reportCode: wizCode.trim() || `RPT-${selectedWizPeriod.periodCode}-${String(now).slice(-4)}`,
      title: wizTitle.trim() || `${selectedWizTpl.name} (${selectedWizPeriod.periodCode})`,
      templateId: selectedWizTpl.id,
      templateCode: selectedWizTpl.templateCode,
      templateVersion: selectedWizTpl.currentVersion,
      category: selectedWizTpl.category,
      moduleScope: selectedWizTpl.moduleScope || 'ALL',
      reportingPeriodId: selectedWizPeriod.id,
      reportingPeriodLabel: selectedWizPeriod.periodCode,
      locationId: wizLocId,
      department: wizDept,
      confidentiality: selectedWizTpl.confidentiality,
      status: targetStatus,
      isIncompleteSubmission: targetStatus === 'INCOMPLETE_DRAFT' || wizAllowIncomplete,
      executiveSummary: wizExecSummary,
      keyFindings: wizFindings,
      challengesAndBottlenecks: wizChallenges,
      recommendations: wizRecommendations,
      sectionResponses: wizSectionResponses,
      dataSummarySnapshot: wizDataSnapshot,
      submissions:
        targetStatus === 'SUBMITTED'
          ? [
              {
                id: `sub-${now}`,
                submittedByUserId: currentUser.id,
                submittedByName: currentUser.name,
                submittedAt: now,
                completionPct: wizAllowIncomplete ? 75 : 100,
                incompleteAcknowledgement: wizAllowIncomplete
                  ? 'Submitted with explicit incomplete acknowledgement under period rules.'
                  : undefined,
                note: 'Submitted via 10-step Reporting Wizard.',
              },
            ]
          : [],
      reviews: [],
      approvals: [],
      attachments: wizAttachments,
      auditEvents: [
        {
          id: `rae-${now}`,
          action: targetStatus,
          actorUserId: currentUser.id,
          actorName: currentUser.name,
          timestamp: now,
          detail: `Created via 10-step wizard as ${targetStatus}.`,
        },
      ],
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: now,
      updatedAt: now,
    };

    const val = validateReportDraft(
      candidate,
      state.reports,
      targetStatus === 'SUBMITTED' && !wizAllowIncomplete
    );
    if (!val.valid) {
      setFeedback({ type: 'err', text: val.errors.join(' ') });
      return;
    }

    onSaveReport(candidate, true);
    setSelectedReportId(candidate.id);
    setSubTab('register');
    setWizardStep(1);
    setFeedback({ type: 'ok', text: `Saved Report ${candidate.reportCode} (${targetStatus}).` });
  };

  // ---------------- 6.4 Reporting Period Creation ----------------
  const [showPeriodForm, setShowPeriodForm] = useState(false);
  const [periodDraft, setPeriodDraft] = useState<ReportingPeriod>({
    id: `rp-${Date.now()}`,
    periodCode: '',
    label: '',
    frequency: 'MONTHLY',
    gregorianYear: '2026',
    ethiopianFiscalYear: 'EFY 2019',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    submissionDeadline: '2027-01-05',
    approvalDeadline: '2027-01-12',
    status: 'OPEN',
    allowIncompleteSubmission: true,
    responsibleUnit: 'Zone & Woreda Planning Desks',
  });

  // ---------------- 7. Report Template Builder ----------------
  const [showTplForm, setShowTplForm] = useState(false);
  const [tplDraftCode, setTplDraftCode] = useState('');
  const [tplDraftName, setTplDraftName] = useState('');
  const [tplDraftCat, setTplDraftCat] = useState<ReportTemplateCategory>('B_OPERATIONAL');
  const [tplDraftFreq, setTplDraftFreq] = useState<ReportingFrequency>('MONTHLY');
  const [tplDraftConf, setTplDraftConf] = useState<ConfidentialityTier>('PUBLIC_INTERNAL');
  const [tplDraftSecTitle, setTplDraftSecTitle] = useState('1. Activity Execution Summary');

  // ---------------- 8. O4 Workspace & Builder State ----------------
  const [activeO4TemplateId, setActiveO4TemplateId] = useState<string>(state.o4Templates[0]?.id || '');
  const activeO4Template = useMemo(
    () => state.o4Templates.find((t) => t.id === activeO4TemplateId) || state.o4Templates[0],
    [state.o4Templates, activeO4TemplateId]
  );

  const [selectedO4ReportId, setSelectedO4ReportId] = useState<string>(readableO4Reports[0]?.id || '');
  const activeO4Report = useMemo(
    () => readableO4Reports.find((r) => r.id === selectedO4ReportId) || readableO4Reports[0] || null,
    [readableO4Reports, selectedO4ReportId]
  );

  // O4 New Report Form
  const [showNewO4Form, setShowNewO4Form] = useState(false);
  const [newO4Code, setNewO4Code] = useState('');
  const [newO4Title, setNewO4Title] = useState('');
  const [newO4LocId, setNewO4LocId] = useState<string>(currentUser.assignedLocationId || 'loc-oromia');
  const [newO4PeriodId, setNewO4PeriodId] = useState<string>(state.reportingPeriods[2]?.id || state.reportingPeriods[0]?.id || '');

  // O4 Template Builder state (Section 8.1)
  const [builderChangeNote, setBuilderChangeNote] = useState('');
  const [builderNewSecTitle, setBuilderNewSecTitle] = useState('');
  const [builderFieldCode, setBuilderFieldCode] = useState('');
  const [builderFieldLabel, setBuilderFieldLabel] = useState('');
  const [builderFieldType, setBuilderFieldType] = useState<O4FieldType>('DECIMAL');
  const [builderFieldFormula, setBuilderFieldFormula] = useState('');
  const [builderFieldAutoKey, setBuilderFieldAutoKey] = useState('');
  const [builderTargetSecId, setBuilderTargetSecId] = useState<string>(
    activeO4Template?.versions[activeO4Template.versions.length - 1]?.sections[0]?.id || ''
  );
  const [builderSectionsDraft, setBuilderSectionsDraft] = useState<O4SectionDefinition[]>(() => {
    const latestVer = activeO4Template?.versions[activeO4Template.versions.length - 1];
    return latestVer ? JSON.parse(JSON.stringify(latestVer.sections)) : [];
  });

  const handleLoadTemplateIntoBuilder = (tpl: O4Template) => {
    setActiveO4TemplateId(tpl.id);
    const latestVer = tpl.versions[tpl.versions.length - 1];
    const cloned = latestVer ? JSON.parse(JSON.stringify(latestVer.sections)) as O4SectionDefinition[] : [];
    setBuilderSectionsDraft(cloned);
    setBuilderTargetSecId(cloned[0]?.id || '');
  };

  const handlePublishNewO4Version = () => {
    if (!activeO4Template) return;
    if (!hasPlanningReportingPermission(currentUser, 'manage_o4_templates')) {
      setFeedback({ type: 'err', text: 'Only Institutional System Admins can publish O4 template versions.' });
      return;
    }
    const val = validateO4Template(activeO4Template, builderSectionsDraft, state.o4Templates);
    if (!val.valid) {
      setFeedback({ type: 'err', text: val.errors.join(' ') });
      return;
    }
    const nextVersion = activeO4Template.currentVersion + 1;
    const now = Date.now();
    const updatedTpl: O4Template = {
      ...activeO4Template,
      currentVersion: nextVersion,
      versions: [
        ...activeO4Template.versions,
        {
          versionNumber: nextVersion,
          status: 'PUBLISHED',
          publishedAt: now,
          publishedByUserId: currentUser.id,
          changeNote: builderChangeNote.trim() || `Published configurable O4 template version v${nextVersion}`,
          sections: JSON.parse(JSON.stringify(builderSectionsDraft)),
        },
      ],
      updatedAt: now,
    };
    onSaveO4Template(updatedTpl, false);
    setBuilderChangeNote('');
    setFeedback({
      type: 'ok',
      text: `Published O4 Template v${nextVersion}. Historical O4 reports remain locked to their original template versions.`,
    });
  };

  const handleCreateO4Report = () => {
    if (!activeO4Template) return;
    const latestVer =
      activeO4Template.versions.find((v) => v.versionNumber === activeO4Template.currentVersion) ||
      activeO4Template.versions[activeO4Template.versions.length - 1];
    if (!latestVer) return;
    const periodObj = state.reportingPeriods.find((p) => p.id === newO4PeriodId) || state.reportingPeriods[0];
    const perm = canPerformReportingAction(
      currentUser,
      'create_report',
      activeO4Template.defaultConfidentiality,
      newO4LocId,
      state.locations,
      strictScope
    );
    if (!perm.allowed) {
      setFeedback({ type: 'err', text: perm.reason || 'Permission denied.' });
      return;
    }
    const now = Date.now();
    const frozenSections: O4SectionDefinition[] = JSON.parse(JSON.stringify(latestVer.sections));
    const populatedValues = populateAndRecalculateO4Fields({
      sections: frozenSections,
      existingValues: {},
      state,
      currentUser,
      locationId: newO4LocId,
      reportingPeriodLabel: periodObj?.periodCode || '2026-Q4',
    });

    const rep: O4Report = {
      id: `o4rep-${now}`,
      o4ReportCode: newO4Code.trim() || `O4-${periodObj?.periodCode || '2026'}-${String(now).slice(-4)}`,
      title: newO4Title.trim() || `${activeO4Template.name} — ${locMap.get(newO4LocId)?.name || newO4LocId}`,
      o4TemplateId: activeO4Template.id,
      o4TemplateCode: activeO4Template.templateCode,
      o4TemplateName: activeO4Template.name,
      o4TemplateVersion: latestVer.versionNumber,
      frozenSectionsSnapshot: frozenSections,
      awaitingOfficialConfirmation: activeO4Template.awaitingOfficialConfirmation,
      reportingPeriodId: periodObj?.id || 'rp-2026-q4',
      reportingPeriodLabel: periodObj?.periodCode || '2026-Q4',
      locationId: newO4LocId,
      department: 'Regional Planning & Extension Directorate',
      confidentiality: activeO4Template.defaultConfidentiality,
      status: 'DRAFT',
      fieldValues: populatedValues,
      narrativeNote: '',
      signOffPreparedBy: currentUser.name,
      attachments: [],
      reviews: [],
      approvals: [],
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: now,
      updatedAt: now,
    };

    onSaveO4Report(rep, true);
    setSelectedO4ReportId(rep.id);
    setShowNewO4Form(false);
    setNewO4Code('');
    setNewO4Title('');
    setFeedback({
      type: 'ok',
      text: `Created O4 Report ${rep.o4ReportCode} locked to template v${rep.o4TemplateVersion} with authorized auto-population.`,
    });
  };

  const handleUpdateO4Field = (
    report: O4Report,
    field: O4FieldDefinition,
    rawVal: O4FieldValue['value'],
    manualOverride: boolean
  ) => {
    const updatedValues: Record<string, O4FieldValue> = {
      ...report.fieldValues,
      [field.fieldCode]: {
        fieldId: field.id,
        fieldCode: field.fieldCode,
        value: rawVal,
        origin: manualOverride ? 'MANUAL_ENTRY' : report.fieldValues[field.fieldCode]?.origin || 'MANUAL_ENTRY',
        manualOverride,
        computedAt: Date.now(),
      },
    };
    const recalculated = populateAndRecalculateO4Fields({
      sections: report.frozenSectionsSnapshot,
      existingValues: updatedValues,
      state,
      currentUser,
      locationId: report.locationId,
      reportingPeriodLabel: report.reportingPeriodLabel,
      onlyIfEmpty: true,
    });
    onSaveO4Report({ ...report, fieldValues: recalculated, updatedAt: Date.now() }, false);
  };

  const handleRefreshO4AutoValues = (report: O4Report) => {
    const recalculated = populateAndRecalculateO4Fields({
      sections: report.frozenSectionsSnapshot,
      existingValues: report.fieldValues,
      state,
      currentUser,
      locationId: report.locationId,
      reportingPeriodLabel: report.reportingPeriodLabel,
      onlyIfEmpty: false,
    });
    onSaveO4Report({ ...report, fieldValues: recalculated, updatedAt: Date.now() }, false);
    setFeedback({
      type: 'ok',
      text: 'Re-synced auto-retrieved and calculated fields from authorized modules (manual overrides preserved).',
    });
  };

  const handleExportO4Excel = (report: O4Report) => {
    const fieldRows: Array<Array<string | number>> = [];
    for (const sec of report.frozenSectionsSnapshot) {
      for (const f of sec.fields) {
        const fv = report.fieldValues[f.fieldCode];
        const displayVal = Array.isArray(fv?.value)
          ? `${fv.value.length} item(s)`
          : fv?.value === null || fv?.value === undefined
            ? 'Unavailable / Not Recorded'
            : String(fv.value);
        fieldRows.push([
          sec.code,
          f.fieldCode,
          f.label,
          displayVal,
          f.unit || '',
          fv?.origin || 'UNAVAILABLE',
          fv?.manualOverride ? 'Yes (Locked)' : 'No',
          fv?.formulaUsed || '',
        ]);
      }
    }

    const repeatingSheets = report.frozenSectionsSnapshot
      .flatMap((s) => s.fields)
      .filter((f) => f.type === 'REPEATING_TABLE' && f.columns?.length)
      .map((f) => {
        const rowsVal = report.fieldValues[f.fieldCode]?.value;
        const arr = Array.isArray(rowsVal) ? (rowsVal as Array<Record<string, string | number>>) : [];
        return {
          name: f.fieldCode.slice(0, 28),
          headers: f.columns!.map((c) => c.label),
          rows: arr.map((r) => f.columns!.map((c) => r[c.colKey] ?? '')),
        };
      });

    const res = exportExcelWorkbook(
      `${report.o4ReportCode}-v${report.o4TemplateVersion}`,
      report.title,
      [
        ['O4 Report Code', report.o4ReportCode],
        ['O4 Template Version', `v${report.o4TemplateVersion}`],
        ['Confirmation Status', report.awaitingOfficialConfirmation ? 'Awaiting Official O4 Confirmation' : 'Official Verified'],
        ['Jurisdiction', locMap.get(report.locationId)?.name || report.locationId],
        ['Period', report.reportingPeriodLabel],
        ['Status', report.status],
      ],
      [
        {
          name: 'O4 Fields',
          headers: ['Section', 'Field Code', 'Label', 'Value', 'Unit', 'Origin', 'Manual Override', 'Formula'],
          rows: fieldRows,
        },
        ...repeatingSheets,
      ]
    );
    setFeedback({
      type: 'ok',
      text: res.method === 'ANDROID_SHARE' ? 'O4 Excel workbook dispatched to Android share sheet.' : `Downloaded ${report.o4ReportCode}.xls.`,
    });
  };

  const handlePrintO4Report = (report: O4Report) => {
    const html = generateInstitutionalPrintHtml({
      documentCode: report.o4ReportCode,
      title: report.title,
      subtitle: `${report.o4TemplateName} · Locked Template v${report.o4TemplateVersion}`,
      provisionalBanner: report.awaitingOfficialConfirmation
        ? 'PROVISIONAL O4 TEMPLATE NOTICE: Awaiting Official Bureau of Agriculture O4 Field-Code Specification Confirmation.'
        : undefined,
      metadata: [
        { label: 'Jurisdiction', value: locMap.get(report.locationId)?.name || report.locationId },
        { label: 'Reporting Period', value: report.reportingPeriodLabel },
        { label: 'Approval Status', value: report.status },
      ],
      sections: report.frozenSectionsSnapshot.map((sec) => ({
        heading: `${sec.code}: ${sec.title}`,
        paragraphs: [sec.description],
        tableHeaders: ['Field Code', 'Label', 'Value', 'Origin', 'Override'],
        tableRows: sec.fields.map((f) => {
          const fv = report.fieldValues[f.fieldCode];
          const val = Array.isArray(fv?.value)
            ? `${fv.value.length} row(s) / selection(s)`
            : fv?.value === null || fv?.value === undefined
              ? 'Unavailable / Not Recorded'
              : `${fv.value}${f.unit ? ` ${f.unit}` : ''}`;
          return [f.fieldCode, f.label, val, fv?.origin || 'UNAVAILABLE', fv?.manualOverride ? 'Manual Override' : 'Auto'];
        }),
      })),
      signatures: [
        { role: 'Prepared By', name: report.signOffPreparedBy || userMap.get(report.createdByUserId)?.name || report.createdByUserId },
        { role: 'Reviewed By', name: report.signOffReviewedBy || 'Pending Review' },
        { role: 'Approved By', name: report.signOffApprovedBy || 'Pending Approval' },
      ],
    });
    const mode = dispatchInstitutionalPrint(html, `${report.o4ReportCode}.html`);
    setFeedback({ type: 'ok', text: `O4 Printable Report ready (${mode}).` });
  };

  const handleTransitionStandardReport = (report: Report, nextStatus: ReportLifecycleStatus) => {
    const chk = canTransitionReportStatus(currentUser, report, nextStatus, state.locations, strictScope);
    if (!chk.allowed) {
      setFeedback({ type: 'err', text: chk.reason || 'Transition blocked.' });
      return;
    }
    if (nextStatus === 'RETURNED_FOR_CORRECTION' && !reviewComment.trim()) {
      setFeedback({ type: 'err', text: 'Enter a correction reason before returning a report.' });
      return;
    }
    const now = Date.now();
    const updated: Report = {
      ...report,
      status: nextStatus,
      approvedByUserId: nextStatus === 'APPROVED' ? currentUser.id : report.approvedByUserId,
      returnReason: nextStatus === 'RETURNED_FOR_CORRECTION' ? reviewComment.trim() : report.returnReason,
      reviews:
        nextStatus === 'VERIFIED' || nextStatus === 'RETURNED_FOR_CORRECTION'
          ? [
              ...report.reviews,
              {
                id: `rev-${now}`,
                reviewerUserId: currentUser.id,
                reviewerName: currentUser.name,
                reviewerRole: currentUser.roleCode,
                decision: nextStatus === 'VERIFIED' ? 'VERIFIED' : 'RETURNED',
                comment: reviewComment.trim() || `Marked ${nextStatus}`,
                reviewedAt: now,
              },
            ]
          : report.reviews,
      approvals:
        nextStatus === 'APPROVED'
          ? [
              ...report.approvals,
              {
                id: `app-${now}`,
                approverUserId: currentUser.id,
                approverName: currentUser.name,
                approverRole: currentUser.roleCode,
                decision: 'APPROVED',
                comment: reviewComment.trim() || 'Approved',
                approvedAt: now,
              },
            ]
          : report.approvals,
      auditEvents: [
        ...report.auditEvents,
        {
          id: `rae-${now}`,
          action: nextStatus,
          actorUserId: currentUser.id,
          actorName: currentUser.name,
          timestamp: now,
          detail: reviewComment.trim() || `Transitioned ${report.status} -> ${nextStatus}`,
        },
      ],
      updatedAt: now,
    };
    onSaveReport(updated, false);
    setReviewComment('');
    setFeedback({ type: 'ok', text: `Report ${report.reportCode} transitioned to ${nextStatus}.` });
  };

  return (
    <div className="space-y-5">
      {/* Header & Workspace Navigation */}
      <PageHeader
        className="no-print"
        eyebrow="BQQU Smart · Institutional Reporting"
        title="Institutional Reporting Management & O4 Framework"
        subtitle="Reporting Dashboard · Register · 10-Step Wizard · Reporting Periods · Library (A–F) · Configurable O4 Templates · Live 8-Category Analytics"
        actions={
          <>
            {hasPlanningReportingPermission(currentUser, 'create_report') && (
              <Button
                variant="secondary"
                size="sm"
                icon={<FilePlus2 className="h-3.5 w-3.5" />}
                onClick={() => {
                  setSubTab('wizard');
                  setWizardStep(1);
                }}
              >
                New Report (10-Step)
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              icon={<ClipboardCheck className="h-3.5 w-3.5" />}
              onClick={() => setSubTab('o4_workspace')}
            >
              O4 Reports ({readableO4Reports.length})
            </Button>
          </>
        }
      />

      <StandardTabs<ReportingSubTab>
        className="no-print"
        ariaLabel="Reporting workspace sections"
        variant="underline"
        activeTab={subTab}
        onChange={(id) => {
          setSubTab(id);
          setFeedback(null);
        }}
        tabs={[
          { id: 'dashboard', label: 'Reporting Dashboard' },
          { id: 'register', label: 'Report Register', count: readableReports.length },
          { id: 'wizard', label: '10-Step Report Wizard' },
          { id: 'periods', label: 'Reporting Periods', count: state.reportingPeriods.length },
          { id: 'templates', label: 'Template Library A–F', count: readableTemplates.length },
          { id: 'o4_workspace', label: 'O4 Report Generator', count: readableO4Reports.length },
          { id: 'o4_builder', label: 'O4 Template Builder', count: state.o4Templates.length },
          { id: 'analytics_8', label: 'Live 8-Category Tables' },
        ]}
      />

      {feedback && (
        <InlineAlert
          className="no-print"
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

      {/* ================= 6.1 REPORTING DASHBOARD ================= */}
      {subTab === 'dashboard' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <MetricCard
              label="Total Reports"
              value={dashboardMetrics.total}
              detail="Click to drill-down"
              tone="navy"
              onClick={() => {
                setRStatusFilter('ALL');
                setSubTab('register');
              }}
            />
            <MetricCard
              label="Submitted / Review"
              value={dashboardMetrics.submitted}
              detail={`Draft ${dashboardMetrics.draft} · Incomplete ${dashboardMetrics.incomplete}`}
              tone="warning"
              onClick={() => {
                setRStatusFilter('SUBMITTED');
                setSubTab('register');
              }}
            />
            <MetricCard
              label="Approved & Verified"
              value={dashboardMetrics.approved + dashboardMetrics.verified}
              detail={`Returned ${dashboardMetrics.returned}`}
              tone="green"
              onClick={() => {
                setRStatusFilter('APPROVED');
                setSubTab('register');
              }}
            />
            <MetricCard
              label="Submission Rate"
              value={dashboardMetrics.onTimeRate !== null ? `${dashboardMetrics.onTimeRate}%` : 'Unavailable'}
              detail={`Open periods ${dashboardMetrics.openPeriods}`}
            />
            <MetricCard
              label="Template Library"
              value={dashboardMetrics.templatesCount}
              detail="Categories A–F active"
            />
            <MetricCard
              label="O4 Reports"
              value={dashboardMetrics.o4Total}
              detail="Provisional Framework"
              tone="warning"
              onClick={() => setSubTab('o4_workspace')}
            />
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="space-y-3">
              <SectionHeader
                title="Reports & Templates by Category (A–F)"
                actions={<BarChart3 className="h-4 w-4 text-[#15803D]" aria-hidden="true" />}
              />
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={categoryChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="Reports" fill="#0F2942" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Templates" fill="#15803D" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card className="space-y-3 text-xs">
              <SectionHeader title="Reporting Deadlines & Period Status" />
              <div className="divide-y divide-slate-100">
                {state.reportingPeriods.map((rp) => (
                  <div key={rp.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0F2942]">{rp.periodCode} · {rp.label}</div>
                      <div className="text-[11px] text-slate-500">
                        {rp.frequency} · {rp.ethiopianFiscalYear} · Deadline <span className="font-mono">{rp.submissionDeadline}</span>
                      </div>
                    </div>
                    <StatusBadge status={rp.status} />
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* ================= 6.2 REPORT REGISTER ================= */}
      {subTab === 'register' && (
        <div className="space-y-5">
          <FilterToolbar
            searchValue={rSearch}
            onSearchChange={setRSearch}
            searchPlaceholder="Search report code or title..."
          >
            <StandardSelect
              aria-label="Filter by category"
              value={rCategoryFilter}
              onChange={(e) => setRCategoryFilter(e.target.value)}
              className="w-auto min-w-[180px]"
            >
              <option value="ALL">All Categories (A–F)</option>
              {(Object.keys(CATEGORY_LABELS) as ReportTemplateCategory[]).map((k) => (
                <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>
              ))}
            </StandardSelect>
            <StandardSelect
              aria-label="Filter by reporting period"
              value={rPeriodFilter}
              onChange={(e) => setRPeriodFilter(e.target.value)}
              className="w-auto min-w-[150px]"
            >
              <option value="ALL">All Periods</option>
              {Array.from(new Set(readableReports.map((r) => r.reportingPeriodLabel))).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </StandardSelect>
            <StandardSelect
              aria-label="Filter by report status"
              value={rStatusFilter}
              onChange={(e) => setRStatusFilter(e.target.value)}
              className="w-auto min-w-[160px]"
            >
              <option value="ALL">All Statuses</option>
              {['DRAFT', 'INCOMPLETE_DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'APPROVED', 'RETURNED_FOR_CORRECTION', 'ARCHIVED'].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </StandardSelect>
          </FilterToolbar>

          <DataTableContainer
            title="Institutional Report Register"
            subtitle={`${filteredReports.length} report(s) matching current filters`}
          >
            {filteredReports.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title="No reports match active filters"
                  description="Clear filters or launch the 10-step Report Wizard to prepare a new institutional report."
                />
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Code</th>
                    <th className="px-4 py-2.5 font-semibold">Title &amp; Template</th>
                    <th className="px-4 py-2.5 font-semibold">Period</th>
                    <th className="px-4 py-2.5 font-semibold">Location</th>
                    <th className="px-4 py-2.5 font-semibold">Author</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredReports.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => setSelectedReportId(r.id)}
                      className={`cursor-pointer hover:bg-slate-50 ${selectedReport?.id === r.id ? 'bg-slate-50' : ''}`}
                    >
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#15803D]">{r.reportCode}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[#0F2942]">{r.title}</div>
                        <div className="text-[11px] text-slate-500">
                          {r.templateCode} v{r.templateVersion} · {r.confidentiality}
                          {r.isIncompleteSubmission ? ' · Incomplete Submission' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono">{r.reportingPeriodLabel}</td>
                      <td className="px-4 py-2.5">{locMap.get(r.locationId)?.name || r.locationId}</td>
                      <td className="px-4 py-2.5">{userMap.get(r.createdByUserId)?.name || r.createdByUserId}</td>
                      <td className="px-4 py-2.5 text-right">
                        <StatusBadge status={r.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </DataTableContainer>

          {selectedReport && (
            <Card className="space-y-4 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-[#15803D]">
                      {selectedReport.reportCode} · {selectedReport.templateCode} v{selectedReport.templateVersion} · {selectedReport.reportingPeriodLabel}
                    </span>
                    <StatusBadge status={selectedReport.status} />
                  </div>
                  <h2 className="mt-1 text-base font-bold text-[#0F2942]">{selectedReport.title}</h2>
                  <div className="text-slate-500">
                    {locMap.get(selectedReport.locationId)?.name || selectedReport.locationId} · {selectedReport.department}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#15803D]" />}
                    onClick={() => {
                      const res = exportExcelWorkbook(
                        selectedReport.reportCode,
                        selectedReport.title,
                        [
                          ['Report Code', selectedReport.reportCode],
                          ['Period', selectedReport.reportingPeriodLabel],
                          ['Status', selectedReport.status],
                        ],
                        [
                          {
                            name: 'Report Summary',
                            headers: ['Section', 'Content'],
                            rows: [
                              ['Executive Summary', selectedReport.executiveSummary],
                              ['Key Findings', selectedReport.keyFindings],
                              ['Challenges', selectedReport.challengesAndBottlenecks],
                              ['Recommendations', selectedReport.recommendations],
                              ...Object.entries(selectedReport.sectionResponses).map(([k, v]) => [k, v]),
                            ],
                          },
                        ]
                      );
                      setFeedback({ type: 'ok', text: `Exported Excel (${res.method}).` });
                    }}
                  >
                    Excel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Printer className="h-3.5 w-3.5" />}
                    onClick={() => {
                      const html = generateInstitutionalPrintHtml({
                        documentCode: selectedReport.reportCode,
                        title: selectedReport.title,
                        subtitle: `${selectedReport.templateCode} v${selectedReport.templateVersion}`,
                        metadata: [
                          { label: 'Jurisdiction', value: locMap.get(selectedReport.locationId)?.name || selectedReport.locationId },
                          { label: 'Period', value: selectedReport.reportingPeriodLabel },
                          { label: 'Status', value: selectedReport.status },
                        ],
                        sections: [
                          { heading: 'Executive Summary', paragraphs: [selectedReport.executiveSummary] },
                          { heading: 'Key Findings', paragraphs: [selectedReport.keyFindings || '—'] },
                          { heading: 'Challenges & Bottlenecks', paragraphs: [selectedReport.challengesAndBottlenecks || '—'] },
                          { heading: 'Recommendations', paragraphs: [selectedReport.recommendations || '—'] },
                        ],
                        signatures: [
                          { role: 'Prepared By', name: userMap.get(selectedReport.createdByUserId)?.name || selectedReport.createdByUserId },
                          { role: 'Reviewed By', name: selectedReport.reviews[0]?.reviewerName || 'Pending' },
                          { role: 'Approved By', name: selectedReport.approvals[0]?.approverName || 'Pending' },
                        ],
                      });
                      const mode = dispatchInstitutionalPrint(html, `${selectedReport.reportCode}.html`);
                      setFeedback({ type: 'ok', text: `Report print dispatched (${mode}).` });
                    }}
                  >
                    Print / PDF
                  </Button>
                </div>
              </div>

              {selectedReport.dataSummarySnapshot.missingDataWarnings.length > 0 && (
                <InlineAlert tone="warning" title="Data Availability Notices">
                  <ul className="list-disc pl-5 mt-1 space-y-0.5">
                    {selectedReport.dataSummarySnapshot.missingDataWarnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </InlineAlert>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <Card subtle padding="sm">
                  <div className="font-bold text-[#0F2942]">Executive Summary</div>
                  <p className="mt-1 text-slate-700">{selectedReport.executiveSummary || '—'}</p>
                </Card>
                <Card subtle padding="sm">
                  <div className="font-bold text-[#0F2942]">Recommendations &amp; Follow-Up</div>
                  <p className="mt-1 text-slate-700">{selectedReport.recommendations || '—'}</p>
                </Card>
              </div>

              {selectedReport.attachments.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-bold text-[#0F2942]">Attachments ({selectedReport.attachments.length})</div>
                  <div className="flex flex-wrap gap-2">
                    {selectedReport.attachments.map((att) => (
                      <Button
                        key={att.id}
                        variant="outline"
                        size="sm"
                        icon={<Paperclip className="h-3 w-3" />}
                        onClick={async () => {
                          const url = await loadAttachmentBlob(att.id, att.checksum);
                          if (url) {
                            triggerBinaryDownload(att.fileName, url, att.mimeType);
                          }
                        }}
                      >
                        {att.fileName}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {/* Workflow Action Bar */}
              <div className="border-t border-slate-200 pt-3 space-y-2.5">
                <StandardInput
                  aria-label="Review, approval, or return comment"
                  type="text"
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  placeholder="Review / approval / return comment..."
                />
                <div className="flex flex-wrap gap-2">
                  {(selectedReport.status === 'DRAFT' || selectedReport.status === 'INCOMPLETE_DRAFT' || selectedReport.status === 'RETURNED_FOR_CORRECTION') && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => handleTransitionStandardReport(selectedReport, 'SUBMITTED')}
                    >
                      Submit for Review
                    </Button>
                  )}
                  {(selectedReport.status === 'SUBMITTED' || selectedReport.status === 'UNDER_REVIEW') && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => handleTransitionStandardReport(selectedReport, 'VERIFIED')}
                    >
                      Verify Report
                    </Button>
                  )}
                  {(selectedReport.status === 'VERIFIED' || selectedReport.status === 'UNDER_REVIEW') && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleTransitionStandardReport(selectedReport, 'APPROVED')}
                    >
                      Approve Official Report
                    </Button>
                  )}
                  {(selectedReport.status === 'SUBMITTED' || selectedReport.status === 'UNDER_REVIEW' || selectedReport.status === 'VERIFIED') && (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => handleTransitionStandardReport(selectedReport, 'RETURNED_FOR_CORRECTION')}
                    >
                      Return for Correction
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ================= 6.3 10-STEP REPORT CREATION WIZARD ================= */}
      {subTab === 'wizard' && (
        <Card className="space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <SectionHeader
              title="10-Step Institutional Report Creation Wizard"
              subtitle={`Step ${wizardStep} of 10 · Offline auto-aggregation & incomplete-draft preservation`}
            />
            <div className="flex flex-wrap gap-1">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setWizardStep(s)}
                  className={`h-8 w-8 rounded-lg font-mono font-bold cursor-pointer ${
                    wizardStep === s ? 'bg-[#0F2942] text-white' : wizardStep > s ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          {wizardStep === 1 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 1: Select Standardized Report Template (Categories A–F)</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {readableTemplates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setWizTplId(tpl.id)}
                    className={`rounded-xl border p-3.5 text-left cursor-pointer transition-colors ${wizTplId === tpl.id ? 'border-[#0F2942] bg-slate-50' : 'border-slate-200 hover:border-slate-300'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#15803D]">{tpl.templateCode} · v{tpl.currentVersion}</span>
                      <StatusBadge status={tpl.confidentiality} />
                    </div>
                    <div className="font-bold text-[#0F2942] mt-1">{tpl.name}</div>
                    <div className="text-slate-500 mt-0.5">{tpl.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {wizardStep === 2 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 2: Select Reporting Period &amp; Report Code</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FormField label="Reporting Period">
                  <StandardSelect value={wizPeriodId} onChange={(e) => setWizPeriodId(e.target.value)}>
                    {state.reportingPeriods.map((p) => (
                      <option key={p.id} value={p.id}>{p.periodCode} — {p.label} ({p.status})</option>
                    ))}
                  </StandardSelect>
                </FormField>
                <FormField label="Report Code">
                  <StandardInput type="text" placeholder="Auto if blank" value={wizCode} onChange={(e) => setWizCode(e.target.value)} />
                </FormField>
                <FormField label="Report Title" required>
                  <StandardInput type="text" placeholder="Report Title *" value={wizTitle} onChange={(e) => setWizTitle(e.target.value)} />
                </FormField>
              </div>
            </div>
          )}

          {wizardStep === 3 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 3: Select Administrative Jurisdiction &amp; Department</div>
              <CascadingLocationSelector locations={state.locations} value={wizLocId} onChange={(sel) => setWizLocId(sel.effectiveLocationId)} compact />
              <FormField label="Department">
                <StandardInput type="text" value={wizDept} onChange={(e) => setWizDept(e.target.value)} placeholder="Department" />
              </FormField>
            </div>
          )}

          {wizardStep === 4 && (
            <div className="space-y-2">
              <div className="font-bold text-[#0F2942]">Step 4: Auto-Linked Plans &amp; Corrective Actions in Jurisdiction</div>
              <div>Linked Annual Plans: <strong>{wizDataSnapshot.linkedPlanIds.length}</strong></div>
              <div>Linked Corrective Actions: <strong>{wizDataSnapshot.linkedCorrectiveActionIds.length}</strong></div>
            </div>
          )}

          {wizardStep === 5 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 5: Reconciled Offline Data Snapshot (Permission-Scoped)</div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <MetricCard label="Authorized Records" value={wizDataSnapshot.recordsCount} />
                <MetricCard label="Verified Records" value={wizDataSnapshot.verifiedRecordsCount} tone="green" />
                <MetricCard label="Indicators" value={wizDataSnapshot.indicatorsCount} />
                <MetricCard
                  label="Expenditure"
                  value={wizDataSnapshot.totalActualEtb !== null ? `${wizDataSnapshot.totalActualEtb.toLocaleString()} ETB` : 'Unavailable'}
                />
              </div>
              {wizDataSnapshot.missingDataWarnings.map((w, i) => (
                <InlineAlert key={i} tone="warning">{w}</InlineAlert>
              ))}
            </div>
          )}

          {wizardStep === 6 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 6: Template Sections Narrative</div>
              {(selectedWizTpl?.versions[selectedWizTpl.versions.length - 1]?.sections || []).map((sec) => (
                <FormField key={sec.id} label={sec.title}>
                  <StandardTextarea
                    rows={2}
                    value={wizSectionResponses[sec.id] || ''}
                    onChange={(e) => setWizSectionResponses((p) => ({ ...p, [sec.id]: e.target.value }))}
                    placeholder={sec.description}
                  />
                </FormField>
              ))}
            </div>
          )}

          {wizardStep === 7 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 7: Executive Summary, Findings, Challenges &amp; Recommendations</div>
              <FormField label="Executive Summary" required>
                <StandardTextarea rows={2} placeholder="Executive Summary *" value={wizExecSummary} onChange={(e) => setWizExecSummary(e.target.value)} />
              </FormField>
              <FormField label="Key Findings">
                <StandardTextarea rows={2} placeholder="Key Findings" value={wizFindings} onChange={(e) => setWizFindings(e.target.value)} />
              </FormField>
              <FormField label="Challenges & Bottlenecks">
                <StandardTextarea rows={2} placeholder="Challenges & Bottlenecks" value={wizChallenges} onChange={(e) => setWizChallenges(e.target.value)} />
              </FormField>
              <FormField label="Recommendations" required>
                <StandardTextarea rows={2} placeholder="Recommendations *" value={wizRecommendations} onChange={(e) => setWizRecommendations(e.target.value)} />
              </FormField>
            </div>
          )}

          {wizardStep === 8 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 8: Supporting Offline Attachments</div>
              <input
                type="file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleWizardAttachmentUpload(file);
                }}
                className="block text-xs"
              />
              <div>Attached: {wizAttachments.map((a) => a.fileName).join(', ') || 'None'}</div>
            </div>
          )}

          {wizardStep === 9 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 9: Completeness &amp; Validation Check</div>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={wizAllowIncomplete}
                  onChange={(e) => setWizAllowIncomplete(e.target.checked)}
                />
                <span>Mark as Incomplete Report / Draft (allowed if selected period permits incomplete submission)</span>
              </label>
              <Card subtle padding="sm" className="space-y-1">
                <div>Template: {selectedWizTpl?.templateCode} · Period: {selectedWizPeriod?.periodCode}</div>
                <div>Location: {locMap.get(wizLocId)?.name || wizLocId}</div>
                <div>Summary length: {wizExecSummary.length} chars</div>
              </Card>
            </div>
          )}

          {wizardStep === 10 && (
            <div className="space-y-3">
              <div className="font-bold text-[#0F2942]">Step 10: Save Draft or Submit Report</div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => handleWizardSave('DRAFT')}>
                  Save Complete Draft
                </Button>
                <Button variant="outline" size="sm" onClick={() => handleWizardSave('INCOMPLETE_DRAFT')}>
                  Save Incomplete Draft
                </Button>
                <Button variant="secondary" size="sm" onClick={() => handleWizardSave('SUBMITTED')}>
                  Submit Report
                </Button>
              </div>
            </div>
          )}

          <div className="flex justify-between border-t border-slate-200 pt-3">
            <Button
              variant="outline"
              size="sm"
              disabled={wizardStep <= 1}
              onClick={() => setWizardStep((s) => Math.max(1, s - 1))}
            >
              ← Previous
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={wizardStep >= 10}
              onClick={() => setWizardStep((s) => Math.min(10, s + 1))}
            >
              Next Step →
            </Button>
          </div>
        </Card>
      )}

      {/* ================= 6.4 REPORTING PERIODS ================= */}
      {subTab === 'periods' && (
        <div className="space-y-4 text-xs">
          <Card className="space-y-4">
            <SectionHeader
              title="Reporting Period & Ethiopian / Gregorian Calendar Management"
              subtitle="Supports Daily, Weekly, Monthly, Quarterly, Semi-Annual, Annual & Ad-Hoc schedules."
              actions={
                hasPlanningReportingPermission(currentUser, 'manage_report_templates') && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => setShowPeriodForm((v) => !v)}
                  >
                    Add Reporting Period
                  </Button>
                )
              }
            />

            {showPeriodForm && (
              <Card subtle padding="sm" className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <StandardInput type="text" placeholder="Period Code (e.g. 2026-12) *" value={periodDraft.periodCode} onChange={(e) => setPeriodDraft({ ...periodDraft, periodCode: e.target.value })} />
                <StandardInput type="text" placeholder="Label *" value={periodDraft.label} onChange={(e) => setPeriodDraft({ ...periodDraft, label: e.target.value })} className="sm:col-span-2" />
                <StandardSelect value={periodDraft.frequency} onChange={(e) => setPeriodDraft({ ...periodDraft, frequency: e.target.value as ReportingFrequency })}>
                  {['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL', 'ADHOC'].map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </StandardSelect>
                <StandardInput type="text" placeholder="EFY Label" value={periodDraft.ethiopianFiscalYear} onChange={(e) => setPeriodDraft({ ...periodDraft, ethiopianFiscalYear: e.target.value })} />
                <StandardInput type="date" value={periodDraft.submissionDeadline} onChange={(e) => setPeriodDraft({ ...periodDraft, submissionDeadline: e.target.value })} />
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input type="checkbox" checked={periodDraft.allowIncompleteSubmission} onChange={(e) => setPeriodDraft({ ...periodDraft, allowIncompleteSubmission: e.target.checked })} />
                  <span>Allow Incomplete Submission</span>
                </label>
                <div className="sm:col-span-4 flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowPeriodForm(false)}>Cancel</Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (!periodDraft.periodCode.trim() || !periodDraft.label.trim()) {
                        setFeedback({ type: 'err', text: 'Period code and label are required.' });
                        return;
                      }
                      onSaveReportingPeriod({ ...periodDraft, id: `rp-${Date.now()}` }, true);
                      setShowPeriodForm(false);
                      setFeedback({ type: 'ok', text: `Added reporting period ${periodDraft.periodCode}.` });
                    }}
                  >
                    Save Period
                  </Button>
                </div>
              </Card>
            )}
          </Card>

          <DataTableContainer>
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Code</th>
                  <th className="px-4 py-2.5 font-semibold">Period Label</th>
                  <th className="px-4 py-2.5 font-semibold">Frequency</th>
                  <th className="px-4 py-2.5 font-semibold">Gregorian / EFY</th>
                  <th className="px-4 py-2.5 font-semibold">Submission Deadline</th>
                  <th className="px-4 py-2.5 font-semibold">Incomplete Allowed</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.reportingPeriods.map((rp) => (
                  <tr key={rp.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#15803D]">{rp.periodCode}</td>
                    <td className="px-4 py-2.5 font-medium text-[#0F2942]">{rp.label}</td>
                    <td className="px-4 py-2.5">{rp.frequency}</td>
                    <td className="px-4 py-2.5">{rp.gregorianYear} · {rp.ethiopianFiscalYear}</td>
                    <td className="px-4 py-2.5 font-mono">{rp.submissionDeadline}</td>
                    <td className="px-4 py-2.5">{rp.allowIncompleteSubmission ? 'Yes' : 'No'}</td>
                    <td className="px-4 py-2.5 text-right">
                      <StatusBadge status={rp.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      )}

      {/* ================= 7. STANDARDIZED TEMPLATE LIBRARY (CATEGORIES A-F) ================= */}
      {subTab === 'templates' && (
        <Card className="space-y-4 text-xs">
          <SectionHeader
            title="Standardized Report Template Library (Categories A–F)"
            subtitle="Version-controlled institutional, operational, planning, geographic, M01–M15 & governance templates."
            actions={
              hasPlanningReportingPermission(currentUser, 'manage_report_templates') && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setShowTplForm((v) => !v)}
                >
                  New Template
                </Button>
              )
            }
          />

          {showTplForm && (
            <Card subtle padding="sm" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <StandardInput type="text" placeholder="Template Code *" value={tplDraftCode} onChange={(e) => setTplDraftCode(e.target.value)} />
              <StandardInput type="text" placeholder="Template Name *" value={tplDraftName} onChange={(e) => setTplDraftName(e.target.value)} className="sm:col-span-2" />
              <StandardSelect value={tplDraftCat} onChange={(e) => setTplDraftCat(e.target.value as ReportTemplateCategory)}>
                {(Object.keys(CATEGORY_LABELS) as ReportTemplateCategory[]).map((k) => (
                  <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>
                ))}
              </StandardSelect>
              <StandardSelect value={tplDraftFreq} onChange={(e) => setTplDraftFreq(e.target.value as ReportingFrequency)}>
                {['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL', 'ADHOC'].map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </StandardSelect>
              <StandardSelect value={tplDraftConf} onChange={(e) => setTplDraftConf(e.target.value as ConfidentialityTier)}>
                <option value="PUBLIC_INTERNAL">PUBLIC_INTERNAL</option>
                <option value="RESTRICTED_OPERATIONAL">RESTRICTED_OPERATIONAL</option>
                {roleProfile.canAccessM15Confidential && <option value="CONFIDENTIAL_M15">CONFIDENTIAL_M15</option>}
              </StandardSelect>
              <StandardInput type="text" placeholder="Primary Section Title" value={tplDraftSecTitle} onChange={(e) => setTplDraftSecTitle(e.target.value)} className="sm:col-span-3" />
              <div className="sm:col-span-3 flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setShowTplForm(false)}>Cancel</Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    if (!tplDraftCode.trim() || tplDraftName.trim().length < 3) {
                      setFeedback({ type: 'err', text: 'Template code and name are required.' });
                      return;
                    }
                    const now = Date.now();
                    const tpl: ReportTemplate = {
                      id: `rtpl-${now}`,
                      templateCode: tplDraftCode.trim(),
                      name: tplDraftName.trim(),
                      category: tplDraftCat,
                      moduleScope: 'ALL',
                      frequency: tplDraftFreq,
                      confidentiality: tplDraftConf,
                      description: 'Custom institutional report template.',
                      currentVersion: 1,
                      versions: [
                        {
                          versionNumber: 1,
                          status: 'PUBLISHED',
                          publishedAt: now,
                          publishedByUserId: currentUser.id,
                          changeNote: 'Initial published version',
                          sections: [
                            { id: `sec-${now}`, title: tplDraftSecTitle, order: 1, description: 'Structured section response', autoDataSource: 'RECORDS' },
                          ],
                        },
                      ],
                      createdByUserId: currentUser.id,
                      updatedAt: now,
                    };
                    onSaveReportTemplate(tpl, true);
                    setShowTplForm(false);
                    setFeedback({ type: 'ok', text: `Published Report Template ${tpl.templateCode} v1.` });
                  }}
                >
                  Publish Template v1
                </Button>
              </div>
            </Card>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {readableTemplates.map((tpl) => (
              <Card key={tpl.id} padding="sm" className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-[#15803D]">{tpl.templateCode} · v{tpl.currentVersion}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-slate-600">{tpl.frequency}</span>
                    <StatusBadge status={tpl.confidentiality} />
                  </div>
                </div>
                <div className="font-bold text-[#0F2942]">{tpl.name}</div>
                <div className="text-slate-600">{tpl.description}</div>
                <div className="pt-1 flex justify-between items-center">
                  <span className="text-[11px] text-slate-500">{CATEGORY_LABELS[tpl.category]}</span>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setWizTplId(tpl.id);
                      setSubTab('wizard');
                      setWizardStep(2);
                    }}
                  >
                    Use in Wizard →
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </Card>
      )}

      {/* ================= 8.2–8.6 O4 REPORT GENERATOR & VIEWER ================= */}
      {subTab === 'o4_workspace' && (
        <div className="space-y-5">
          {/* Mandatory Honesty Banner (Section 8.1) */}
          <InlineAlert
            tone="warning"
            title="Configurable O4 Reporting Framework — Awaiting Official O4 Specification Confirmation"
          >
            No official O4 template specification was present in the repository. This O4 module provides a complete configurable builder, version-locked report history, authorized data auto-population, manual override locking, Excel SpreadsheetML export, and Print/PDF output while explicitly flagging templates as <strong>Awaiting Official Confirmation</strong> until official field codes are loaded.
          </InlineAlert>

          <Card className="space-y-4 text-xs">
            <SectionHeader
              title={`O4 Report Register (${readableO4Reports.length})`}
              actions={
                hasPlanningReportingPermission(currentUser, 'create_report') && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => setShowNewO4Form((v) => !v)}
                  >
                    Generate New O4 Report
                  </Button>
                )
              }
            />

            {showNewO4Form && (
              <Card subtle padding="sm" className="space-y-3">
                <div className="font-bold text-[#0F2942]">Generate O4 Report from Template v{activeO4Template?.currentVersion || 1}</div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StandardSelect value={activeO4TemplateId} onChange={(e) => setActiveO4TemplateId(e.target.value)}>
                    {state.o4Templates.map((t) => (
                      <option key={t.id} value={t.id}>{t.templateCode} (v{t.currentVersion})</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="text" placeholder="O4 Report Code (auto if blank)" value={newO4Code} onChange={(e) => setNewO4Code(e.target.value)} />
                  <StandardSelect value={newO4PeriodId} onChange={(e) => setNewO4PeriodId(e.target.value)}>
                    {state.reportingPeriods.map((p) => (
                      <option key={p.id} value={p.id}>{p.periodCode} — {p.label}</option>
                    ))}
                  </StandardSelect>
                  <StandardInput type="text" placeholder="O4 Report Title" value={newO4Title} onChange={(e) => setNewO4Title(e.target.value)} className="sm:col-span-3" />
                </div>
                <CascadingLocationSelector locations={state.locations} value={newO4LocId} onChange={(sel) => setNewO4LocId(sel.effectiveLocationId)} compact />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowNewO4Form(false)}>Cancel</Button>
                  <Button variant="primary" size="sm" onClick={handleCreateO4Report}>
                    Create &amp; Auto-Populate O4 Report
                  </Button>
                </div>
              </Card>
            )}

            <div className="flex flex-wrap gap-2">
              {readableO4Reports.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedO4ReportId(r.id)}
                  className={`rounded-xl border px-3 py-2 text-left cursor-pointer transition-colors ${activeO4Report?.id === r.id ? 'border-[#0F2942] bg-slate-50 font-semibold' : 'border-slate-200 hover:border-slate-300'}`}
                >
                  <div className="font-mono text-[#15803D]">{r.o4ReportCode} · Template v{r.o4TemplateVersion}</div>
                  <div className="text-[#0F2942]">{r.title}</div>
                  <div className="mt-1 flex items-center gap-2">
                    <StatusBadge status={r.status} />
                    <span className="text-[11px] font-mono text-slate-500">{r.reportingPeriodLabel}</span>
                  </div>
                </button>
              ))}
            </div>
          </Card>

          {activeO4Report && (
            <Card className="space-y-5 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-[#15803D]">
                      {activeO4Report.o4ReportCode} · Locked Template {activeO4Report.o4TemplateCode} v{activeO4Report.o4TemplateVersion}
                    </span>
                    <StatusBadge status={activeO4Report.status} />
                  </div>
                  <h3 className="mt-1 text-base font-bold text-[#0F2942]">{activeO4Report.title}</h3>
                  <div className="text-slate-500">
                    Jurisdiction: {locMap.get(activeO4Report.locationId)?.name || activeO4Report.locationId} · Period: {activeO4Report.reportingPeriodLabel}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => handleRefreshO4AutoValues(activeO4Report)}
                  >
                    Re-Sync Auto Data
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<FileSpreadsheet className="h-3.5 w-3.5 text-[#15803D]" />}
                    onClick={() => handleExportO4Excel(activeO4Report)}
                  >
                    Excel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Printer className="h-3.5 w-3.5" />}
                    onClick={() => handlePrintO4Report(activeO4Report)}
                  >
                    Print / PDF
                  </Button>
                </div>
              </div>

              {/* Render Frozen Historical Template Sections & Fields */}
              {activeO4Report.frozenSectionsSnapshot.map((sec) => (
                <Card key={sec.id} padding="sm" className="space-y-3">
                  <div className="border-b border-slate-100 pb-2">
                    <div className="font-bold text-[#0F2942]">{sec.code}: {sec.title}</div>
                    <div className="text-[11px] text-slate-500">{sec.description}</div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {sec.fields.map((field) => {
                      const fv = activeO4Report.fieldValues[field.fieldCode];
                      const isNumeric = ['INTEGER', 'DECIMAL', 'PERCENTAGE', 'CURRENCY_ETB', 'NUMERIC_INDICATOR', 'CALCULATED_FIELD'].includes(field.type);

                      if (field.type === 'REPEATING_TABLE' && field.columns) {
                        const rows = Array.isArray(fv?.value) ? (fv.value as Array<Record<string, string | number>>) : [];
                        return (
                          <div key={field.id} className="md:col-span-2 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[#0F2942]">{field.label} ({field.fieldCode})</span>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  const blank: Record<string, string | number> = {};
                                  field.columns!.forEach((c) => {
                                    blank[c.colKey] = c.type === 'TEXT' ? 'New Row' : 0;
                                  });
                                  handleUpdateO4Field(activeO4Report, field, [...rows, blank], true);
                                }}
                              >
                                + Add Table Row
                              </Button>
                            </div>
                            <DataTableContainer>
                              <table className="w-full text-left text-xs">
                                <thead className="bg-slate-50 border-b border-slate-200">
                                  <tr>
                                    {field.columns.map((col) => (
                                      <th key={col.colKey} className="p-2 font-semibold text-slate-600">{col.label}</th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {rows.map((row, idx) => (
                                    <tr key={idx}>
                                      {field.columns!.map((col) => (
                                        <td key={col.colKey} className="p-1.5">
                                          <StandardInput
                                            type={col.type === 'TEXT' ? 'text' : 'number'}
                                            value={row[col.colKey] ?? ''}
                                            onChange={(e) => {
                                              const nextRows = rows.map((r, i) =>
                                                i === idx
                                                  ? { ...r, [col.colKey]: col.type === 'TEXT' ? e.target.value : Number(e.target.value) }
                                                  : r
                                              );
                                              handleUpdateO4Field(activeO4Report, field, nextRows, true);
                                            }}
                                            className="min-h-[34px] py-1"
                                          />
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </DataTableContainer>
                          </div>
                        );
                      }

                      return (
                        <div key={field.id} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label className="font-semibold text-[#0F2942]">
                              {field.label} <span className="font-mono text-[10px] text-slate-400">({field.fieldCode})</span>
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateO4Field(
                                  activeO4Report,
                                  field,
                                  fv?.value ?? null,
                                  !(fv?.manualOverride)
                                )
                              }
                              className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-[#0F2942] cursor-pointer"
                              title="Toggle Manual Override Lock"
                            >
                              {fv?.manualOverride ? <Lock className="h-3 w-3 text-amber-700" /> : <Unlock className="h-3 w-3" />}
                              {fv?.origin || 'UNAVAILABLE'}
                            </button>
                          </div>
                          {field.type === 'LONG_TEXT' ? (
                            <StandardTextarea
                              rows={2}
                              value={typeof fv?.value === 'string' ? fv.value : ''}
                              onChange={(e) => handleUpdateO4Field(activeO4Report, field, e.target.value, true)}
                            />
                          ) : field.type === 'CALCULATED_FIELD' ? (
                            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[#0F2942] tabular-nums">
                              {fv?.value !== null && fv?.value !== undefined ? `${fv.value} ${field.unit || ''}` : 'Unavailable'}
                              <div className="text-[10px] text-slate-500">Formula: {field.formula}</div>
                            </div>
                          ) : (
                            <StandardInput
                              type={field.type === 'DATE' ? 'date' : isNumeric ? 'number' : 'text'}
                              value={
                                Array.isArray(fv?.value)
                                  ? fv.value.join(', ')
                                  : fv?.value === null || fv?.value === undefined
                                    ? ''
                                    : String(fv.value)
                              }
                              onChange={(e) => {
                                const val = isNumeric
                                  ? e.target.value === ''
                                    ? null
                                    : Number(e.target.value)
                                  : e.target.value;
                                handleUpdateO4Field(activeO4Report, field, val, true);
                              }}
                              placeholder={fv?.value === null ? 'Unavailable / Not Recorded' : undefined}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Card>
              ))}
            </Card>
          )}
        </div>
      )}

      {/* ================= 8.1 O4 TEMPLATE BUILDER ================= */}
      {subTab === 'o4_builder' && (
        <div className="space-y-4 text-xs">
          <Card className="space-y-4">
            <SectionHeader
              title="Configurable O4 Template Builder (All 19 Field Types & Version Control)"
              subtitle="Editing publishes a new template version; existing historical O4 reports keep their exact template structure intact."
              actions={
                <div className="flex flex-wrap gap-2">
                  {state.o4Templates.map((t) => (
                    <Button
                      key={t.id}
                      variant={activeO4Template?.id === t.id ? 'primary' : 'outline'}
                      size="sm"
                      onClick={() => handleLoadTemplateIntoBuilder(t)}
                    >
                      {t.templateCode} (Current v{t.currentVersion})
                    </Button>
                  ))}
                </div>
              }
            />

            {/* Add Section */}
            <Card subtle padding="sm" className="flex flex-wrap items-center gap-2">
              <StandardInput
                type="text"
                placeholder="New Section Title (e.g. Section 4: Extension Indicators)"
                value={builderNewSecTitle}
                onChange={(e) => setBuilderNewSecTitle(e.target.value)}
                className="flex-1 min-w-[240px]"
              />
              <Button
                variant="primary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  if (!builderNewSecTitle.trim()) return;
                  const newSecId = `o4-sec-${Date.now()}`;
                  setBuilderSectionsDraft((prev) => [
                    ...prev,
                    {
                      id: newSecId,
                      code: `O4-S${prev.length + 1}`,
                      title: builderNewSecTitle.trim(),
                      order: prev.length + 1,
                      description: 'Custom configurable O4 template section.',
                      fields: [],
                    },
                  ]);
                  setBuilderTargetSecId(newSecId);
                  setBuilderNewSecTitle('');
                }}
              >
                Add Section
              </Button>
            </Card>

            {/* Add Field across all 19 types */}
            <Card padding="sm" className="space-y-3">
              <div className="font-bold text-[#0F2942]">Add Field to Section</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <StandardSelect value={builderTargetSecId} onChange={(e) => setBuilderTargetSecId(e.target.value)}>
                  {builderSectionsDraft.map((s) => (
                    <option key={s.id} value={s.id}>{s.code}: {s.title}</option>
                  ))}
                </StandardSelect>
                <StandardInput type="text" placeholder="Field Code (e.g. O4_FARMERS_TOTAL) *" value={builderFieldCode} onChange={(e) => setBuilderFieldCode(e.target.value)} className="font-mono" />
                <StandardInput type="text" placeholder="Field Label *" value={builderFieldLabel} onChange={(e) => setBuilderFieldLabel(e.target.value)} />
                <StandardSelect value={builderFieldType} onChange={(e) => setBuilderFieldType(e.target.value as O4FieldType)}>
                  {O4_FIELD_TYPES.map((ft) => (
                    <option key={ft} value={ft}>{ft}</option>
                  ))}
                </StandardSelect>
                <StandardInput type="text" placeholder="Auto Source Key (optional e.g. REGISTERED_FARMERS_COUNT)" value={builderFieldAutoKey} onChange={(e) => setBuilderFieldAutoKey(e.target.value)} />
                <StandardInput type="text" placeholder="Formula (for CALCULATED_FIELD)" value={builderFieldFormula} onChange={(e) => setBuilderFieldFormula(e.target.value)} className="font-mono" />
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  if (!builderFieldCode.trim() || !builderFieldLabel.trim() || !builderTargetSecId) {
                    setFeedback({ type: 'err', text: 'Target section, field code, and field label are required.' });
                    return;
                  }
                  const newField: O4FieldDefinition = {
                    id: `o4f-${Date.now()}`,
                    fieldCode: builderFieldCode.trim().toUpperCase(),
                    label: builderFieldLabel.trim(),
                    type: builderFieldType,
                    required: false,
                    autoSourceKey: builderFieldAutoKey.trim() || undefined,
                    formula: builderFieldType === 'CALCULATED_FIELD' ? builderFieldFormula.trim() : undefined,
                  };
                  setBuilderSectionsDraft((prev) =>
                    prev.map((s) => (s.id === builderTargetSecId ? { ...s, fields: [...s.fields, newField] } : s))
                  );
                  setBuilderFieldCode('');
                  setBuilderFieldLabel('');
                  setBuilderFieldFormula('');
                  setBuilderFieldAutoKey('');
                }}
              >
                Append Field
              </Button>
            </Card>

            {/* Section & Field Preview */}
            <div className="space-y-2">
              {builderSectionsDraft.map((s) => (
                <Card key={s.id} padding="sm">
                  <div className="font-bold text-[#0F2942]">{s.code}: {s.title} ({s.fields.length} fields)</div>
                  <div className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {s.fields.map((f) => (
                      <div key={f.id} className="text-[11px] text-slate-600">
                        <span className="font-mono font-semibold text-[#15803D]">{f.fieldCode}</span> · {f.label} ({f.type})
                      </div>
                    ))}
                  </div>
                </Card>
              ))}
            </div>

            {/* Publish New Version */}
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
              <StandardInput
                type="text"
                placeholder="Version change note (e.g. Added Bedeno watershed field)..."
                value={builderChangeNote}
                onChange={(e) => setBuilderChangeNote(e.target.value)}
                className="flex-1 min-w-[240px]"
              />
              <Button variant="primary" size="md" onClick={handlePublishNewO4Version}>
                Publish New Version v{(activeO4Template?.currentVersion || 1) + 1}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* ================= PRESERVED 8 ANALYTICAL CATEGORIES ================= */}
      {subTab === 'analytics_8' && <ReportsAnalyticsView state={state} currentUser={currentUser} />}
    </div>
  );
};
