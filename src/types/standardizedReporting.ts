import type {
  ConfidentialityTier,
  ModuleCode,
  ReportApproval,
  ReportAttachment,
  ReportAuditEvent,
  ReportLifecycleStatus,
  ReportReview,
  ReportingFrequency,
} from './bqqu';

export type StandardizedReportCategory =
  | 'A_AG_LAND'
  | 'B_CHU_EMPLOYMENT'
  | 'C_BUDGET_EXPENDITURE'
  | 'D_CONSOLIDATED'
  | 'E_OPERATIONAL_M01_M15';

export type AgLandFunctionalCategory =
  | 'AGRICULTURAL_EXTENSION'
  | 'CROP_PRODUCTION'
  | 'IRRIGATION'
  | 'AGRICULTURAL_INPUTS'
  | 'AGRICULTURAL_TRAINING'
  | 'AGRICULTURAL_TECHNOLOGY'
  | 'LIVESTOCK'
  | 'NATURAL_RESOURCES'
  | 'FORESTRY_NURSERY'
  | 'WATERSHED_DEVELOPMENT'
  | 'LAND_ADMINISTRATION'
  | 'RURAL_DEVELOPMENT'
  | 'FOOD_SECURITY'
  | 'OTHER_SOURCE_ACTIVITIES';

export type DisaggregationDimension =
  | 'NONE'
  | 'MALE'
  | 'FEMALE'
  | 'TOTAL'
  | 'YOUTH_TOTAL'
  | 'YOUTH_MALE'
  | 'YOUTH_FEMALE'
  | 'HOUSEHOLD_HEAD_MALE'
  | 'HOUSEHOLD_HEAD_FEMALE'
  | 'WOMEN_IN_MALE_HH'
  | 'WOMEN_TOTAL'
  | 'INVESTOR_MALE'
  | 'INVESTOR_FEMALE'
  | 'OTHER';

export type AgLandRowKind =
  | 'SECTION'
  | 'SUBSECTION'
  | 'SUB_SUBSECTION'
  | 'ACTIVITY'
  | 'SUBACTIVITY'
  | 'INDICATOR'
  | 'DISAGGREGATION'
  | 'SUBTOTAL';

export type FormulaDenominatorMode =
  | 'CURRENT_PLAN'
  | 'ANNUAL_PLAN'
  | 'CUSTOM_EXPRESSION'
  | 'SUM_CHILDREN';

export interface FormulaRuleConfig {
  monthlyMode: FormulaDenominatorMode;
  quarterlyMode: FormulaDenominatorMode;
  cumulativeMode: FormulaDenominatorMode;
  annualMode: FormulaDenominatorMode;
  customMonthlyExpr?: string;
  customQuarterlyExpr?: string;
  customCumulativeExpr?: string;
  customAnnualExpr?: string;
  decimalPrecision: number;
  flagExceedsTarget: boolean;
}

export interface StandardizedReportHeader {
  institutionName: string;
  regionalInstitution: string;
  zoneName: string;
  woredaName: string;
  townAdministration: string;
  kebeleName: string;
  departmentOrProcess: string;
  reportTitle: string;
  fiscalYearEfy: string;
  gregorianYear: string;
  reportingMonth: string;
  reportingQuarter: string;
  reportingDate: string;
  referenceNumber: string;
  preparedBy: string;
  reviewedBy: string;
  approvedBy: string;
}

export interface AgLandActivityRow {
  id: string;
  excelRow?: number;
  parentId?: string | null;
  depth: number;
  rowKind: AgLandRowKind;
  tlCode: string;
  activityOromo: string;
  activityEnglish: string;
  unitOriginal: string;
  unitNormalized: string;
  reservedGroup: string;
  functionalCategory: AgLandFunctionalCategory;
  bqquModule: ModuleCode;
  disaggregation: DisaggregationDimension;
  allowOverlap?: boolean;
  requiredFrequency?: ReportingFrequency;
  retired?: boolean;
  sortOrder: number;
  annualPlan: number | null;
  monthlyPlan: number | null;
  monthlyActual: number | null;
  quarterlyPlan: number | null;
  quarterlyActual: number | null;
  cumulativePlan: number | null;
  cumulativeActual: number | null;
  formulaRule?: Partial<FormulaRuleConfig>;
  sourceFormulas?: Record<string, string> | null;
  manualOverrideFields?: string[];
  autoPopulatedFromModule?: ModuleCode;
  lastModifiedBy?: string;
  lastModifiedAt?: number;
}

export interface AgLandCompactSeedItem {
  id: string;
  r: number;
  p?: string;
  d: number;
  k: AgLandRowKind;
  tl?: string;
  o: string;
  en?: string;
  uo?: string;
  un?: string;
  rg?: string;
  c: AgLandFunctionalCategory;
  m: ModuleCode;
  dg?: DisaggregationDimension;
  ap?: number;
  mp?: number;
  ma?: number;
  qp?: number;
  qa?: number;
  cp?: number;
  ca?: number;
  fm?: Record<string, string>;
}

export interface ChuTrackMetrics {
  annualPlan: number | null;
  periodPlan: number | null;
  periodActual: number | null;
  cumulativePlan: number | null;
  cumulativeActual: number | null;
  age15_17: number | null;
  age18_34: number | null;
  age35_59: number | null;
  age60_64: number | null;
  customAgeBands?: Record<string, number | null>;
}

export interface ChuActivityRow {
  id: string;
  excelRow?: number;
  parentId?: string | null;
  depth: number;
  rowKind: 'SECTION' | 'SUBSECTION' | 'ACTIVITY' | 'INDICATOR' | 'DISAGGREGATION' | 'SUBTOTAL';
  tlCode: string;
  activityOromo: string;
  activityEnglish: string;
  unitOriginal: string;
  unitNormalized: string;
  sectionGroup: string;
  disaggregation: DisaggregationDimension;
  permanent: ChuTrackMetrics;
  temporary: ChuTrackMetrics;
  combined: ChuTrackMetrics;
  verificationCount: number | null;
  verificationRemarks?: string;
  deduplicationMode: 'UNIQUE_BENEFICIARY_ID' | 'AGGREGATE_COUNT_UNVERIFIED';
  uniqueBeneficiaryIds?: string[];
  retired?: boolean;
  sortOrder?: number;
}

export type BudgetCategoryCode =
  | 'SALARY_PERSONNEL'
  | 'PENSION_BENEFITS'
  | 'OFFICE_ADMIN'
  | 'STATIONERY_SUPPLIES'
  | 'PRINTING'
  | 'AGRICULTURAL_INPUTS'
  | 'EQUIPMENT'
  | 'TRANSPORT_FUEL'
  | 'MAINTENANCE_REPAIRS'
  | 'UTILITIES'
  | 'TRAINING'
  | 'PROJECT_CONSTRUCTION'
  | 'IRRIGATION_CONSTRUCTION'
  | 'FACILITY_MAINTENANCE'
  | 'OTHER';

export interface BudgetLineRow {
  id: string;
  excelRow?: number;
  budgetCode: string;
  descriptionOromo: string;
  descriptionEnglish: string;
  category: BudgetCategoryCode;
  rowKind: 'LINE_ITEM' | 'SUBTOTAL';
  annualBudgetPlan: number | null;
  approvedAllocation: number | null;
  commitmentAmount: number | null;
  periodPlan: number | null;
  periodActual: number | null;
  cumulativePlan: number | null;
  cumulativeActual: number | null;
  expenditureLedgerAvailable: boolean;
  remarks?: string;
  retired?: boolean;
  sortOrder?: number;
}

export interface ConsolidatedNarrative {
  majorAchievements: string;
  activitiesNotImplemented: string;
  reasonsForUnderperformance: string;
  implementationChallenges: string;
  resourceConstraints: string;
  correctiveMeasures: string;
  recommendations: string;
  nextPeriodPriorities: string;
}

export interface ModuleIntegrationMapping {
  id: string;
  sourceModule: ModuleCode;
  reportArea: string;
  sourceEntity: string;
  sourceField: string;
  targetReportCategory: StandardizedReportCategory;
  targetField: string;
  aggregationMethod: 'COUNT' | 'SUM' | 'AVG' | 'DISTINCT_COUNT' | 'AGGREGATE_ONLY_CONFIDENTIAL';
  periodRule: string;
  geographicScope: 'REGION' | 'ZONE' | 'WOREDA' | 'KEBELE';
  validationRule: string;
  permissionRequirement: string;
  refreshBehavior: 'AUTO_SYNC' | 'MANUAL_VERIFY' | 'RESTRICTED_M15';
  confidentialityRestricted: boolean;
}

export interface StandardizedTemplateVersion {
  versionNumber: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  publishedAt?: number;
  publishedByUserId?: string;
  changeNote: string;
  defaultFormulaRule: FormulaRuleConfig;
  configuredColumns: Array<{ key: string; labelOromo: string; labelEnglish: string; visible: boolean }>;
  configuredAgeBands: string[];
  configuredDisaggregations: DisaggregationDimension[];
  addedAgLandRows: AgLandActivityRow[];
  retiredRowIds: string[];
  rowOverrides: Record<string, Partial<AgLandActivityRow>>;
  addedChuRows: ChuActivityRow[];
  addedBudgetRows: BudgetLineRow[];
}

export interface StandardizedTemplate {
  id: string;
  templateCode: string;
  name: string;
  nameOromo: string;
  category: StandardizedReportCategory;
  baseCatalogKey: 'UNKAA_2018_V1' | 'CHU_2018_V1' | 'BUDGET_2018_V1' | 'CONSOLIDATED_2018_V1' | 'CUSTOM';
  description: string;
  frequency: ReportingFrequency;
  confidentiality: ConfidentialityTier;
  currentVersion: number;
  versions: StandardizedTemplateVersion[];
  createdByUserId: string;
  updatedAt: number;
}

export type ReportingTier = 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';

export interface ContextualReportEntry {
  id: string;
  approvedPlanId: string;
  planCode: string;
  planLevel: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
  canonicalActivityId?: string;
  subactivityId?: string;
  activityTitle: string;
  departmentCode: string;
  locationId: string;
  plannedTarget: number | null;
  actualAchieved: number | null;
  previousPeriodActual: number | null;
  unit: string;
  unitStatus: 'Unit present' | 'Unit needs department confirmation';
  isNonNumericHistoricalRef?: boolean;
  historicalTargetMarker?: string | null;
  statusNote?: string;
  attachmentIds: string[];
  recordedByUserId: string;
  recordedAt: number;
}

export interface ReportEvidenceCompleteness {
  reportId: string;
  attachedEvidenceCount: number;
  checksumVerifiedCount: number;
  unverifiedCount: number;
  reviewerAttestedCount: number;
  completenessPct: number | null;
  verificationState:
    | 'NO_EVIDENCE'
    | 'UNVERIFIED_UPLOAD'
    | 'CHECKSUM_VERIFIED_AWAITING_REVIEW'
    | 'VERIFIED_WITH_REVIEWER_ATTESTATION';
  resultsVerifiedByReviewer: boolean;
  traceableAttachmentIds: string[];
  notes: string[];
}

export interface ReportRevisionSnapshot {
  id: string;
  reportId: string;
  versionNumber: number;
  revisionNumber: number;
  statusAtSnapshot: ReportLifecycleStatus;
  changedByUserId: string;
  changeReason: string;
  changedAt: number;
  payloadSnapshot: Record<string, unknown> | null;
}

export interface StandardizedReportInstance {
  id: string;
  reportCode: string;
  category: StandardizedReportCategory;
  templateId: string;
  templateCode: string;
  templateVersion: number;
  revisionNumber: number;
  revisionOfReportId?: string;
  reportingPeriodId: string;
  reportingTier?: ReportingTier;
  departmentCode?: string;
  orgUnitId?: string;
  approvedPlanId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  planTargetSnapshot?: {
    planId: string;
    planCode: string;
    planLevel: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
    targetValue: number | null;
    unit: string;
    unitStatus?: 'Unit present' | 'Unit needs department confirmation';
    responsibleOfficerId?: string;
    isNonNumericHistoricalRef?: boolean;
    historicalTargetMarker?: string | null;
  };
  contextualEntries?: ContextualReportEntry[];
  locationId: string;
  confidentiality: ConfidentialityTier;
  status: ReportLifecycleStatus;
  header: StandardizedReportHeader;
  formulaRule: FormulaRuleConfig;
  // Sparse edits layered onto base catalog OR custom rows
  agLandRowEdits: Record<string, Partial<AgLandActivityRow>>;
  agLandCustomRows: AgLandActivityRow[];
  chuRowEdits: Record<string, Partial<ChuActivityRow>>;
  chuCustomRows: ChuActivityRow[];
  budgetRowEdits: Record<string, Partial<BudgetLineRow>>;
  budgetCustomRows: BudgetLineRow[];
  linkedAgLandReportId?: string;
  linkedChuReportId?: string;
  linkedBudgetReportId?: string;
  narrative: ConsolidatedNarrative;
  frozenVersionMetadata?: {
    baseCatalogKey: string;
    retiredRowIds: string[];
    configuredAgeBands: string[];
  };
  attachments: ReportAttachment[];
  evidenceCompletenessSummary?: ReportEvidenceCompleteness;
  periodOverrideReason?: string;
  reviews: ReportReview[];
  approvals: ReportApproval[];
  auditEvents: ReportAuditEvent[];
  returnReason?: string;
  submissionDate?: string;
  approvalDate?: string;
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  lastIntegrityAudit?: {
    score: number;
    checkedAt: number;
    errorCount: number;
    warningCount: number;
    varianceWarnings: number;
    monthlyQuarterlyDiscrepancies: number;
  };
  createdAt: number;
  updatedAt: number;
}

export interface ExcelImportReconciliationReport {
  fileName: string;
  importedAt: number;
  sheetNames: string[];
  tableHeadings: Record<string, string[]>;
  mergedHeadings: Record<string, string[]>;
  importedFieldsCount: number;
  importedActivitiesCount: number;
  importedChuRowsCount: number;
  importedBudgetRowsCount: number;
  importedCodesCount: number;
  importedFormulasCount: number;
  unmappedColumns: Array<{ sheet: string; column: string; header: string }>;
  duplicateItems: Array<{ sheet: string; code: string; label: string; rows: number[] }>;
  unsupportedFormulas: Array<{ sheet: string; cell: string; formula: string }>;
  missingValuesCount: number;
  manualMappingRequirements: string[];
  parsedAgLandRows: AgLandActivityRow[];
  parsedChuRows: ChuActivityRow[];
  parsedBudgetRows: BudgetLineRow[];
}

export interface DataQualityIssue {
  id: string;
  severity: 'ERROR' | 'WARNING' | 'INFO';
  category:
    | 'MISSING_ANNUAL_TARGET'
    | 'MISSING_MONTHLY_TARGET'
    | 'MISSING_QUARTERLY_TARGET'
    | 'MISSING_ACTUAL'
    | 'INVALID_UNIT'
    | 'DUPLICATE_ACTIVITY'
    | 'DUPLICATE_BENEFICIARY'
    | 'INCONSISTENT_GENDER_TOTAL'
    | 'INCONSISTENT_AGE_TOTAL'
    | 'INCONSISTENT_EMPLOYMENT_TOTAL'
    | 'INVALID_BUDGET_CODE'
    | 'INVALID_FINANCIAL_TOTAL'
    | 'INCONSISTENT_CUMULATIVE'
    | 'MONTHLY_QUARTERLY_DISCREPANCY'
    | 'ACTUAL_VS_PLAN_VARIANCE'
    | 'INVALID_PERIOD'
    | 'INVALID_GEOGRAPHY'
    | 'OVERSPENDING'
    | 'EXCEEDS_TARGET';
  reportCategory: StandardizedReportCategory;
  rowId: string;
  rowCode: string;
  rowLabel: string;
  message: string;
  guidance?: string;
  difference?: number;
  variancePct?: number;
}

export interface ReconciliationCheckResult {
  id: string;
  ruleName: string;
  domain: 'PHYSICAL' | 'CHU_EMPLOYMENT' | 'BUDGET';
  status: 'RECONCILED' | 'DISCREPANCY' | 'UNAVAILABLE';
  sourceRowCode: string;
  sourceRowLabel: string;
  expectedValue: number | null;
  actualValue: number | null;
  difference: number | null;
  detail: string;
}

export interface ReportIntegrityGuidanceItem {
  id: string;
  severity: 'ERROR' | 'WARNING' | 'INFO';
  category: DataQualityIssue['category'];
  rowId: string;
  rowCode: string;
  rowLabel: string;
  summary: string;
  actionGuidance: string;
}

export interface ReportIntegrityAudit {
  reportId: string;
  reportCode: string;
  reportTitle: string;
  category: StandardizedReportCategory;
  status: ReportLifecycleStatus;
  reportingPeriodId: string;
  dataQualityScore: number;
  gradeLabel:
    | 'Excellent (Approval Ready)'
    | 'Fair (Review Warnings)'
    | 'Needs Correction'
    | 'Blocked (Critical Errors)';
  readinessForApproval: 'READY' | 'WARNING' | 'BLOCKED';
  checkedAt: number;
  evaluatedRowsCount: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  monthlyQuarterlyDiscrepancies: number;
  actualVsPlanVarianceWarnings: number;
  reconciliationDiscrepancies: number;
  reconciledChecksCount: number;
  dimensionScores: {
    completeness: number;
    consistency: number;
    varianceAlignment: number;
    reconciliation: number;
  };
  topGuidanceSteps: ReportIntegrityGuidanceItem[];
  issues: DataQualityIssue[];
  reconciliations: ReconciliationCheckResult[];
}

export interface BackgroundIntegritySweepResult {
  checkedAt: number;
  totalReportsChecked: number;
  averageQualityScore: number;
  readyCount: number;
  warningCount: number;
  blockedCount: number;
  totalMonthlyQuarterlyDiscrepancies: number;
  totalVarianceWarnings: number;
  auditsByReportId: Record<string, ReportIntegrityAudit>;
}

