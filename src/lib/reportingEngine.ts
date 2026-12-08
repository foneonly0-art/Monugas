import { APPROVED_DEPARTMENTS_18, DEPARTMENT_MODULE_RELATIONS } from '../data/approvedBaseline/referenceRegisters.ts';
import { DEFAULT_FORMULA_RULE, ETHIOPIAN_MONTHS, getSeededBudgetRows, getSeededChuRows, getSeededUnkaaRows } from '../data/standardizedWorkbookSeed.ts';
import type {
  AnnualPlan,
  CentralAppState,
  ConfidentialityTier,
  LocationUnit,
  ModuleCode,
  MonthlyPlan,
  O4FieldDefinition,
  O4FieldValue,
  O4Report,
  O4SectionDefinition,
  O4Template,
  PerformanceIndicator,
  PlannedActivity,
  PlanScopeLevel,
  QuarterlyPlan,
  Report,
  ReportingPeriod,
  ReportLifecycleStatus,
  StrategicPlan,
  UserAccount,
  WeeklyPlan,
} from '../types/bqqu';
import type {
  ContextualReportEntry,
  ReportEvidenceCompleteness,
  ReportingTier,
  StandardizedReportCategory,
  StandardizedReportInstance,
  StandardizedTemplate,
} from '../types/standardizedReporting';
import type {
  DashboardReportingReconciliation,
  DepartmentalPerformanceSummaryDto,
  EvidenceAttachmentRecord,
  MissingReportGapDto,
} from './apiContracts';
import {
  canReadConfidential,
  filterReadableRecords,
  getRoleProfile,
  isWithinOrganizationalScope,
} from './permissions.ts';
import {
  APPROVED_CANONICAL_ACTIVITIES,
  DEPARTMENT_PLANNING_CONFIGS,
  computeIndicatorAchievement,
  getCanonicalActivityById,
  hasDuplicateCode,
} from './planningEngine.ts';
import {
  buildBudgetDistributionSeries,
  buildChuEmploymentChartData,
  buildMonthlyProgressSeries,
  checkDuplicateSubmissionConflict,
  computeAgLandRowMetrics,
  computeBudgetLineMetrics,
  computeChuCombinedFromTracks,
  computeChuTrackMetrics,
  computeMeanDataQualityScore,
  computeSafePercentage,
  deduplicateChuBeneficiaries,
  evaluateReportIntegrity,
  materializeAgLandRows,
  materializeBudgetRows,
  materializeChuRows,
  resolveEthiopianPeriodBoundaries,
  runAgLandDataQualityAndReconciliation,
  runBackgroundIntegritySweep,
  runBudgetDataQualityAndReconciliation,
  runChuDataQualityAndReconciliation,
  summarizeBudgetReport,
  syncAgLandRowsFromBqquModules,
} from './standardizedCalculations.ts';
import { computeM04StockBalances, type ValidationOutcome } from './validation.ts';

// ==================== 1. AUTHORITATIVE REPORTING ENGINE MANIFEST & 18 DEPTS ====================

export interface DepartmentReportingConfig {
  code: string;
  name: string;
  sourceWorksheetName: string;
  orgUnitId: string;
  primaryModule: ModuleCode;
  allowedModules: ModuleCode[];
  primaryReportCategory: StandardizedReportCategory;
  supportedTiers: ReportingTier[];
  canonicalActivitiesCount: number;
  unitsRequiringConfirmation: number;
  nonNumericMarkersCount: number;
  headValidationStatus: string;
  workflowPolicyStatus: 'DRAFT_NOT_ACTIVATED';
}

const DEPT_PRIMARY_REPORT_CATEGORY: Record<string, StandardizedReportCategory> = {
  D01: 'A_AG_LAND',
  D02: 'A_AG_LAND',
  D03: 'A_AG_LAND',
  D04: 'A_AG_LAND',
  D05: 'B_CHU_EMPLOYMENT',
  D06: 'A_AG_LAND',
  D07: 'A_AG_LAND',
  D08: 'A_AG_LAND',
  D09: 'A_AG_LAND',
  D10: 'A_AG_LAND',
  D11: 'A_AG_LAND',
  D12: 'E_OPERATIONAL_M01_M15',
  D13: 'A_AG_LAND',
  D14: 'E_OPERATIONAL_M01_M15',
  D15: 'C_BUDGET_EXPENDITURE',
  D16: 'E_OPERATIONAL_M01_M15',
  D17: 'D_CONSOLIDATED',
  D18: 'D_CONSOLIDATED',
};

export const DEPARTMENT_REPORTING_CONFIGS: DepartmentReportingConfig[] = DEPARTMENT_PLANNING_CONFIGS.map((p) => ({
  code: p.code,
  name: p.name,
  sourceWorksheetName: p.sourceWorksheetName,
  orgUnitId: p.orgUnitId,
  primaryModule: p.primaryModule,
  allowedModules: [...p.allowedModules],
  primaryReportCategory: DEPT_PRIMARY_REPORT_CATEGORY[p.code] || 'A_AG_LAND',
  supportedTiers: ['ANNUAL', 'QUARTERLY', 'MONTHLY', 'WEEKLY'],
  canonicalActivitiesCount: p.canonicalActivitiesCount,
  unitsRequiringConfirmation: p.unitsRequiringConfirmation,
  nonNumericMarkersCount: p.nonNumericMarkersCount,
  headValidationStatus: p.headValidationStatus,
  workflowPolicyStatus: 'DRAFT_NOT_ACTIVATED',
}));

export function getDepartmentReportingConfig(codeOrName?: string | null): DepartmentReportingConfig | null {
  if (!codeOrName) return null;
  const trimmed = codeOrName.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  const byCode = DEPARTMENT_REPORTING_CONFIGS.find((d) => d.code.toUpperCase() === upper);
  if (byCode) return byCode;
  const lower = trimmed.toLowerCase();
  return (
    DEPARTMENT_REPORTING_CONFIGS.find(
      (d) => d.name.toLowerCase() === lower || d.sourceWorksheetName.toLowerCase() === lower
    ) || null
  );
}

const APPROVED_BASELINE_DEPARTMENTS = APPROVED_DEPARTMENTS_18;

// ==================== 2. VERIFIED 294-COLUMN REPORTING FIELD CONTRACT REGISTRY ====================

export type ReportingFieldContractScope =
  | 'MASTER_294_WORKBOOK'
  | 'AG_LAND_15'
  | 'CHU_40'
  | 'BUDGET_9'
  | 'STANDARDIZED_HEADER_17'
  | 'CONSOLIDATED_NARRATIVE'
  | 'INSTITUTIONAL_REPORT'
  | 'O4_DYNAMIC_FRAMEWORK'
  | 'CONTEXTUAL_LINKAGE';

export interface ReportingFieldContractEntry {
  fieldId: string;
  contractScope: ReportingFieldContractScope;
  originalColumnPosition: number;
  excelColumnLetter: string;
  repeatedOccurrence: string | null;
  originalHeadingOromo: string;
  originalHeadingEnglish: string;
  fieldIdentifier: string;
  dataType: 'STRING' | 'NUMBER_OR_NULL' | 'PERCENTAGE_FORMULA' | 'DATE' | 'BOOLEAN' | 'JSON_ARRAY' | 'UUID_REF';
  departmentApplicability: string;
  requiredStatus: 'REQUIRED' | 'CONDITIONAL' | 'OPTIONAL' | 'COMPUTED' | 'RESERVED_BLANK';
  validationRule: string;
  formula: string | null;
  sourceMapping: string;
  dbMapping: string;
  exportMapping: string;
  localizationKey: string;
  verificationStatus: 'VERIFIED_IN_SOURCE';
}

function toExcelCol(idx0: number): string {
  let n = idx0;
  let s = '';
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

const AG_LAND_SHEET_15: Array<{
  pos: number;
  oromo: string;
  english: string;
  id: string;
  type: ReportingFieldContractEntry['dataType'];
  req: ReportingFieldContractEntry['requiredStatus'];
  formula: string | null;
  rule: string;
}> = [
  { pos: 1, oromo: 'TL', english: 'Sequence / Activity Code', id: 'tlCode', type: 'STRING', req: 'CONDITIONAL', formula: null, rule: 'Normalized TL code; preserves hierarchy labels' },
  { pos: 2, oromo: 'Gosa Hojii', english: 'Activity Description', id: 'activityOromo', type: 'STRING', req: 'REQUIRED', formula: null, rule: 'Non-empty Oromo wording; English paired when mapped' },
  { pos: 3, oromo: 'Saf.', english: 'Measurement Unit', id: 'unitNormalized', type: 'STRING', req: 'CONDITIONAL', formula: null, rule: 'Resolve ditto marks (" / >>); preserve unconfirmed units (DEC-002)' },
  { pos: 4, oromo: '(Duwwaa / Garee)', english: 'Reserved Group / Livestock Subgroup', id: 'reservedGroup', type: 'STRING', req: 'RESERVED_BLANK', formula: null, rule: 'Column D blank in header; stores livestock subgroup when Col B empty' },
  { pos: 5, oromo: 'Karoora Bara 2018/19', english: 'Annual Plan Target', id: 'annualPlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Number >= 0 or null (never coerce blank to 0)' },
  { pos: 6, oromo: "Karoora Ji'aa", english: 'Monthly Plan Target', id: 'monthlyPlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Number >= 0 or null' },
  { pos: 7, oromo: "Raawwii Ji'aa", english: 'Monthly Actual', id: 'monthlyActual', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Number >= 0 or null; zero is distinct from null' },
  { pos: 8, oromo: "Raawwii Ji'aa %", english: 'Monthly Achievement %', id: 'monthlyPct', type: 'PERCENTAGE_FORMULA', req: 'COMPUTED', formula: 'IF(F>0, G/F*100, "N/A")', rule: 'Returns N/A on null or zero denominator' },
  { pos: 9, oromo: 'Karoora Kurmaanaa', english: 'Quarterly Plan Target', id: 'quarterlyPlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Number >= 0 or null' },
  { pos: 10, oromo: 'Raawwii Kurmaanaa', english: 'Quarterly Actual', id: 'quarterlyActual', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Number >= 0 or null' },
  { pos: 11, oromo: 'Raawwii Kurmaanaa %', english: 'Quarterly Achievement %', id: 'quarterlyPct', type: 'PERCENTAGE_FORMULA', req: 'COMPUTED', formula: 'IF(I>0, J/I*100, "N/A")', rule: 'Returns N/A on null or zero denominator' },
  { pos: 12, oromo: 'Hanga Kurmaana Kanaa Karoora', english: 'Cumulative Plan Target', id: 'cumulativePlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Must be >= Monthly/Quarterly Plan where continuous' },
  { pos: 13, oromo: 'Hanga Kurmaana Kanaa Raawwii', english: 'Cumulative Actual', id: 'cumulativeActual', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null, rule: 'Must be >= Monthly/Quarterly Actual where monotonic' },
  { pos: 14, oromo: 'Hanga Kurmaanaa %', english: 'Cumulative Achievement %', id: 'cumulativePct', type: 'PERCENTAGE_FORMULA', req: 'COMPUTED', formula: 'IF(L>0, M/L*100, "N/A")', rule: 'Returns N/A on null or zero denominator' },
  { pos: 15, oromo: 'Raawwii Waggaa', english: 'Annual Achievement %', id: 'annualPct', type: 'PERCENTAGE_FORMULA', req: 'COMPUTED', formula: 'IF(E>0, M/E*100, "N/A")', rule: 'Cumulative Actual / Annual Plan × 100; flags >100%' },
];

const CHU_TRACK_COLS = (
  trackPrefix: 'permanent' | 'temporary' | 'combined',
  trackOromo: string,
  trackEnglish: string,
  startPos: number,
  occurrence: string
): ReportingFieldContractEntry[] => {
  const defs: Array<{ offset: number; oromo: string; english: string; key: string; type: ReportingFieldContractEntry['dataType']; formula: string | null }> = [
    { offset: 0, oromo: `${trackOromo} - Karoora Waggaa`, english: `${trackEnglish} - Annual Plan`, key: `${trackPrefix}.annualPlan`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.annualPlan + temporary.annualPlan' : null },
    { offset: 1, oromo: `${trackOromo} - Karoora Ji'a/Kurm.`, english: `${trackEnglish} - Period Plan`, key: `${trackPrefix}.periodPlan`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.periodPlan + temporary.periodPlan' : null },
    { offset: 2, oromo: `${trackOromo} - Raawwii Ji'a/Kurm.`, english: `${trackEnglish} - Period Actual`, key: `${trackPrefix}.periodActual`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.periodActual + temporary.periodActual' : null },
    { offset: 3, oromo: `${trackOromo} - % Period`, english: `${trackEnglish} - Period %`, key: `${trackPrefix}.periodPct`, type: 'PERCENTAGE_FORMULA', formula: 'periodActual / periodPlan * 100' },
    { offset: 4, oromo: `${trackOromo} - Hanga Karoora`, english: `${trackEnglish} - Cumulative Plan`, key: `${trackPrefix}.cumulativePlan`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.cumulativePlan + temporary.cumulativePlan' : null },
    { offset: 5, oromo: `${trackOromo} - Hanga Raawwii`, english: `${trackEnglish} - Cumulative Actual`, key: `${trackPrefix}.cumulativeActual`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.cumulativeActual + temporary.cumulativeActual' : null },
    { offset: 6, oromo: `${trackOromo} - % Cumulative`, english: `${trackEnglish} - Cumulative %`, key: `${trackPrefix}.cumulativePct`, type: 'PERCENTAGE_FORMULA', formula: 'cumulativeActual / cumulativePlan * 100' },
    { offset: 7, oromo: `${trackOromo} - % Raawwii Karoora Waggaarraa`, english: `${trackEnglish} - Annual %`, key: `${trackPrefix}.annualPct`, type: 'PERCENTAGE_FORMULA', formula: 'cumulativeActual / annualPlan * 100' },
    { offset: 8, oromo: `${trackOromo} - Umrii 15-17`, english: `${trackEnglish} - Age 15-17`, key: `${trackPrefix}.age15_17`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.age15_17 + temporary.age15_17' : null },
    { offset: 9, oromo: `${trackOromo} - Umrii 18-34`, english: `${trackEnglish} - Age 18-34`, key: `${trackPrefix}.age18_34`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.age18_34 + temporary.age18_34' : null },
    { offset: 10, oromo: `${trackOromo} - Umrii 35-59`, english: `${trackEnglish} - Age 35-59`, key: `${trackPrefix}.age35_59`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.age35_59 + temporary.age35_59' : null },
    { offset: 11, oromo: `${trackOromo} - Umrii 60-64`, english: `${trackEnglish} - Age 60-64`, key: `${trackPrefix}.age60_64`, type: 'NUMBER_OR_NULL', formula: trackPrefix === 'combined' ? 'permanent.age60_64 + temporary.age60_64' : null },
  ];
  return defs.map((d) => {
    const pos = startPos + d.offset;
    return {
      fieldId: `RF-CHU-${String(pos).padStart(2, '0')}`,
      contractScope: 'CHU_40',
      originalColumnPosition: pos,
      excelColumnLetter: toExcelCol(pos - 1),
      repeatedOccurrence: occurrence,
      originalHeadingOromo: d.oromo,
      originalHeadingEnglish: d.english,
      fieldIdentifier: d.key,
      dataType: d.type,
      departmentApplicability: 'D05 (Rural Job Creation / CHU), D17, D18',
      requiredStatus: d.formula ? 'COMPUTED' : 'CONDITIONAL',
      validationRule: trackPrefix === 'combined' ? 'Combined equals Permanent + Temporary' : 'Non-negative integer or null',
      formula: d.formula,
      sourceMapping: `CHU Sheet Col ${toExcelCol(pos - 1)}`,
      dbMapping: `reports.body_json -> chuRowEdits.${d.key}`,
      exportMapping: `CHU Employment Sheet Col ${toExcelCol(pos - 1)}`,
      localizationKey: `report.chu.${d.key}`,
      verificationStatus: 'VERIFIED_IN_SOURCE',
    };
  });
};

const BUDGET_9_COLS: Array<{
  pos: number;
  oromo: string;
  english: string;
  key: string;
  type: ReportingFieldContractEntry['dataType'];
  req: ReportingFieldContractEntry['requiredStatus'];
  formula: string | null;
}> = [
  { pos: 1, oromo: 'Gosa Baajataa', english: 'Budget Category / Description', key: 'descriptionOromo', type: 'STRING', req: 'REQUIRED', formula: null },
  { pos: 2, oromo: 'Gulantaa Baasii', english: 'Chart of Accounts Code', key: 'budgetCode', type: 'STRING', req: 'REQUIRED', formula: null },
  { pos: 3, oromo: 'Karoora Waggaa', english: 'Annual Budget Plan (ETB)', key: 'annualBudgetPlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null },
  { pos: 4, oromo: "Karoora Ji'a/Kurmaanaa", english: 'Period Budget Plan (ETB)', key: 'periodPlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null },
  { pos: 5, oromo: "Raawwii Ji'a/Kurmaanaa", english: 'Period Expenditure Actual (ETB)', key: 'periodActual', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null },
  { pos: 6, oromo: 'Hanga Karooraa', english: 'Cumulative Budget Plan (ETB)', key: 'cumulativePlan', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null },
  { pos: 7, oromo: 'Hanga Raawwii', english: 'Cumulative Actual Expenditure (ETB)', key: 'cumulativeActual', type: 'NUMBER_OR_NULL', req: 'CONDITIONAL', formula: null },
  { pos: 8, oromo: 'Haftee / Reserved', english: 'Remaining / Comparison Allocation', key: 'remainingAnnualAllocation', type: 'NUMBER_OR_NULL', req: 'COMPUTED', formula: 'annualBudgetPlan - cumulativeActual' },
  { pos: 9, oromo: '% Waggaa Irraa', english: 'Annual Utilization %', key: 'annualUtilizationPct', type: 'PERCENTAGE_FORMULA', req: 'COMPUTED', formula: 'cumulativeActual / annualBudgetPlan * 100' },
];

function buildApproved294MasterHeaders(): string[] {
  const headers: string[] = [
    'Department',
    'Activity ID',
    'Activity / subactivity',
    'Unit',
    'Historical annual target (reference only)',
    'Source workbook',
    'Source row',
    'Mapping status',
    'Head validation status',
    'Annual Plan',
    'Annual Actual',
    'Annual Variance',
    'Annual Achievement %',
  ];
  for (let q = 1; q <= 4; q += 1) {
    headers.push(`Q${q} Plan`, `Q${q} Actual`, `Q${q} Variance`, `Q${q} Achievement %`);
  }
  for (let m = 1; m <= 12; m += 1) {
    const code = `M${String(m).padStart(2, '0')}`;
    headers.push(`${code} Plan`, `${code} Actual`, `${code} Variance`, `${code} Achievement %`);
  }
  for (let w = 1; w <= 52; w += 1) {
    const code = `W${String(w).padStart(2, '0')}`;
    headers.push(`${code} Plan`, `${code} Actual`, `${code} Variance`, `${code} Achievement %`);
  }
  headers.push(
    'Responsible expert',
    'Geographic scope',
    'Evidence/reference',
    'Notes',
    'Parent Activity ID',
    'Hierarchy Level',
    'Record Type',
    'Consolidation Status',
    'Consolidation Status'
  );
  return headers;
}

export const APPROVED_294_MASTER_HEADERS: readonly string[] = buildApproved294MasterHeaders();

export const MASTER_294_REPORTING_FIELD_REGISTRY: ReportingFieldContractEntry[] = APPROVED_294_MASTER_HEADERS.map(
  (heading, idx0) => {
    const pos = idx0 + 1;
    const colLetter = toExcelCol(idx0);
    const isVariance = heading.endsWith(' Variance');
    const isAchievement = heading.endsWith(' Achievement %');
    const isPlan = heading.endsWith(' Plan');
    const isActual = heading.endsWith(' Actual');
    const isRepeatedConsolidation = pos === 293 || pos === 294;
    const periodMatch = heading.match(/^(Annual|Q[1-4]|M\d{2}|W\d{2})\s/);
    const periodTag = periodMatch ? periodMatch[1].toLowerCase() : 'meta';
    const fieldIdentifier = isRepeatedConsolidation
      ? pos === 293
        ? 'consolidationStatus'
        : 'consolidationStatus_col294'
      : heading
          .toLowerCase()
          .replace(/%/g, 'pct')
          .replace(/[^a-z0-9]+(.)/g, (_, c: string) => c.toUpperCase())
          .replace(/[^a-zA-Z0-9]/g, '');

    let dataType: ReportingFieldContractEntry['dataType'] = 'STRING';
    if (isPlan || isActual || isVariance || pos === 5 || pos === 7 || pos === 291) {
      dataType = 'NUMBER_OR_NULL';
    } else if (isAchievement) {
      dataType = 'PERCENTAGE_FORMULA';
    }

    let formula: string | null = null;
    if (isVariance) {
      const actualCol = toExcelCol(idx0 - 1);
      const planCol = toExcelCol(idx0 - 2);
      formula = `${actualCol} - ${planCol} (Actual − Plan)`;
    } else if (isAchievement) {
      const actualCol = toExcelCol(idx0 - 2);
      const planCol = toExcelCol(idx0 - 3);
      formula = `IF(OR(${planCol}="",${planCol}=0),"",${actualCol}/${planCol})`;
    }

    return {
      fieldId: `RF-294-${String(pos).padStart(3, '0')}`,
      contractScope: 'MASTER_294_WORKBOOK',
      originalColumnPosition: pos,
      excelColumnLetter: colLetter,
      repeatedOccurrence: isRepeatedConsolidation
        ? `Duplicate literal heading in source workbook (Col ${pos} of 293/294)`
        : isPlan || isActual || isVariance || isAchievement
          ? `Periodic series (${periodTag})`
          : null,
      originalHeadingOromo: heading,
      originalHeadingEnglish: heading,
      fieldIdentifier,
      dataType,
      departmentApplicability: 'D01–D18 (All 18 approved department sheets)',
      requiredStatus: isVariance || isAchievement ? 'COMPUTED' : pos <= 9 ? 'REQUIRED' : 'CONDITIONAL',
      validationRule: isAchievement
        ? 'Blank/null when plan is null or zero; zero actual over positive plan yields 0%.'
        : isVariance
          ? 'Actual − Plan; null when plan or actual is blank.'
          : pos === 4
            ? 'Preserve 641 unconfirmed unit markers ("Unit needs department confirmation").'
            : pos === 5
              ? 'Reference only; preserve 151 historical non-numeric markers verbatim.'
              : 'Number >= 0 or null (never coerce blank to 0).',
      formula,
      sourceMapping: `BQQU_SMART_Approved_18_Department_Reporting_v1.0.xlsx Col ${colLetter} (#${pos})`,
      dbMapping:
        pos === 1
          ? 'reports.department_code / department_name'
          : pos === 2
            ? 'reports.canonical_activity_id'
            : pos === 290
              ? 'canonical_activities.parent_activity_id'
              : pos === 288
                ? 'reports.evidence_completeness_json'
                : `reports.body_json -> master294.${periodTag}.${fieldIdentifier}`,
      exportMapping: `294-Col Dept Sheet Col ${colLetter}`,
      localizationKey: `report.master294.${fieldIdentifier}`,
      verificationStatus: 'VERIFIED_IN_SOURCE',
    };
  }
);

export const REPORTING_FIELD_CONTRACT_REGISTRY: ReportingFieldContractEntry[] = [
  // Approved 18-Department Reporting Workbook: All 294 exact columns (Cols 1-294)
  ...MASTER_294_REPORTING_FIELD_REGISTRY,
  // Sheet 1: 15 Unkaa Ag/Land Columns
  ...AG_LAND_SHEET_15.map((f) => ({
    fieldId: `RF-AG-${String(f.pos).padStart(2, '0')}`,
    contractScope: 'AG_LAND_15' as const,
    originalColumnPosition: f.pos,
    excelColumnLetter: toExcelCol(f.pos - 1),
    repeatedOccurrence:
      f.pos === 8 || f.pos === 11 || f.pos === 14
        ? '% col repeated (Monthly/Quarterly/Cumulative)'
        : f.pos === 6 || f.pos === 9 || f.pos === 12
          ? 'Karoora repeated across periods'
          : f.pos === 7 || f.pos === 10 || f.pos === 13
            ? 'Raawwii repeated across periods'
            : null,
    originalHeadingOromo: f.oromo,
    originalHeadingEnglish: f.english,
    fieldIdentifier: f.id,
    dataType: f.type,
    departmentApplicability: 'D01–D18 (Primary D01–D04, D06–D11, D13)',
    requiredStatus: f.req,
    validationRule: f.rule,
    formula: f.formula,
    sourceMapping: `Unkaa Gabaasa Qonnaa fi Lafaa Col ${toExcelCol(f.pos - 1)}`,
    dbMapping: `reports.body_json -> agLandRowEdits.${f.id}`,
    exportMapping: `Unkaa Qonnaa fi Lafaa Col ${toExcelCol(f.pos - 1)}`,
    localizationKey: `report.agland.${f.id}`,
    verificationStatus: 'VERIFIED_IN_SOURCE' as const,
  })),
  // Sheet 2: 40 CHU Columns (A,B,C + 12 Perm + 12 Temp + 12 Combined + Col 40 Qorannoo)
  {
    fieldId: 'RF-CHU-01',
    contractScope: 'CHU_40',
    originalColumnPosition: 1,
    excelColumnLetter: 'A',
    repeatedOccurrence: null,
    originalHeadingOromo: 'T.L',
    originalHeadingEnglish: 'CHU Sequence Code',
    fieldIdentifier: 'tlCode',
    dataType: 'STRING',
    departmentApplicability: 'D05, D17, D18',
    requiredStatus: 'CONDITIONAL',
    validationRule: 'Roman section or numbered activity code',
    formula: null,
    sourceMapping: 'CHU Col A',
    dbMapping: 'reports.body_json -> chuRowEdits.tlCode',
    exportMapping: 'CHU Employment Col A',
    localizationKey: 'report.chu.tlCode',
    verificationStatus: 'VERIFIED_IN_SOURCE',
  },
  {
    fieldId: 'RF-CHU-02',
    contractScope: 'CHU_40',
    originalColumnPosition: 2,
    excelColumnLetter: 'B',
    repeatedOccurrence: null,
    originalHeadingOromo: "Tarkaanfiilee Tarsiimoo'aa",
    originalHeadingEnglish: 'Strategic Employment Intervention',
    fieldIdentifier: 'activityOromo',
    dataType: 'STRING',
    departmentApplicability: 'D05, D17, D18',
    requiredStatus: 'REQUIRED',
    validationRule: 'Non-empty Oromo wording',
    formula: null,
    sourceMapping: 'CHU Col B',
    dbMapping: 'reports.body_json -> chuRowEdits.activityOromo',
    exportMapping: 'CHU Employment Col B',
    localizationKey: 'report.chu.activityOromo',
    verificationStatus: 'VERIFIED_IN_SOURCE',
  },
  {
    fieldId: 'RF-CHU-03',
    contractScope: 'CHU_40',
    originalColumnPosition: 3,
    excelColumnLetter: 'C',
    repeatedOccurrence: null,
    originalHeadingOromo: 'Safartuu',
    originalHeadingEnglish: 'Unit of Measure',
    fieldIdentifier: 'unitNormalized',
    dataType: 'STRING',
    departmentApplicability: 'D05, D17, D18',
    requiredStatus: 'CONDITIONAL',
    validationRule: 'Inherits ditto mark when indicated',
    formula: null,
    sourceMapping: 'CHU Col C',
    dbMapping: 'reports.body_json -> chuRowEdits.unitNormalized',
    exportMapping: 'CHU Employment Col C',
    localizationKey: 'report.chu.unitNormalized',
    verificationStatus: 'VERIFIED_IN_SOURCE',
  },
  ...CHU_TRACK_COLS('permanent', 'Hojii Dhaabbiidhaan', 'Permanent Employment', 4, 'Track 1 of 3 (Permanent)'),
  ...CHU_TRACK_COLS('temporary', 'Hojii Yeroodhaan', 'Temporary Employment', 16, 'Track 2 of 3 (Temporary)'),
  ...CHU_TRACK_COLS('combined', 'Hojii Dhaabbii fi Yeroodhaan', 'Combined Employment', 28, 'Track 3 of 3 (Combined)'),
  {
    fieldId: 'RF-CHU-40',
    contractScope: 'CHU_40',
    originalColumnPosition: 40,
    excelColumnLetter: 'AN',
    repeatedOccurrence: null,
    originalHeadingOromo: 'Qorannoo',
    originalHeadingEnglish: 'Verification / Field Audit Count',
    fieldIdentifier: 'verificationCount',
    dataType: 'NUMBER_OR_NULL',
    departmentApplicability: 'D05, D17, D18',
    requiredStatus: 'CONDITIONAL',
    validationRule: 'Must be verified count or null; paired with beneficiary deduplication mode',
    formula: null,
    sourceMapping: 'CHU Col AN',
    dbMapping: 'reports.body_json -> chuRowEdits.verificationCount',
    exportMapping: 'CHU Employment Col AN',
    localizationKey: 'report.chu.verificationCount',
    verificationStatus: 'VERIFIED_IN_SOURCE',
  },
  // Sheet 3: 9 Budget Columns
  ...BUDGET_9_COLS.map((b) => ({
    fieldId: `RF-BUD-${String(b.pos).padStart(2, '0')}`,
    contractScope: 'BUDGET_9' as const,
    originalColumnPosition: b.pos,
    excelColumnLetter: toExcelCol(b.pos - 1),
    repeatedOccurrence: b.pos === 4 || b.pos === 6 ? 'Karoora repeated across Period/Cumulative' : b.pos === 5 || b.pos === 7 ? 'Raawwii repeated' : null,
    originalHeadingOromo: b.oromo,
    originalHeadingEnglish: b.english,
    fieldIdentifier: b.key,
    dataType: b.type,
    departmentApplicability: 'D15 (Finance/Planning) & D01–D18',
    requiredStatus: b.req,
    validationRule: 'Strictly separates plan, approved allocation, committed, and actual voucher expenditure',
    formula: b.formula,
    sourceMapping: `Sheet1 Budget Col ${toExcelCol(b.pos - 1)}`,
    dbMapping: `reports.body_json -> budgetRowEdits.${b.key}`,
    exportMapping: `Budget & Expenditure Col ${toExcelCol(b.pos - 1)}`,
    localizationKey: `report.budget.${b.key}`,
    verificationStatus: 'VERIFIED_IN_SOURCE' as const,
  })),
  // Standardized 17 Header Fields
  ...(
    [
      ['institutionName', 'Maqaa Dhaabbataa', 'Institution Name', 'STRING'],
      ['regionalInstitution', 'Biiroo Naannoo', 'Regional Institution', 'STRING'],
      ['zoneName', 'Godina', 'Zone Name', 'STRING'],
      ['woredaName', 'Aanaa', 'Woreda Name', 'STRING'],
      ['townAdministration', 'Bulchiinsa Magaalaa', 'Town Administration', 'STRING'],
      ['kebeleName', 'Ganda', 'Kebele Name', 'STRING'],
      ['departmentOrProcess', 'Kutaa / Adeemsa Hojii', 'Department / Work Process', 'STRING'],
      ['reportTitle', 'Mata-duree Gabaasaa', 'Report Title', 'STRING'],
      ['fiscalYearEfy', 'Bara Baajataa (EFY)', 'Ethiopian Fiscal Year (EFY)', 'STRING'],
      ['gregorianYear', 'Bara Faranjii', 'Gregorian Year', 'STRING'],
      ['reportingMonth', "Ji'a Gabaasaa", 'Reporting Month', 'STRING'],
      ['reportingQuarter', 'Kurmaana Gabaasaa', 'Reporting Quarter', 'STRING'],
      ['reportingDate', 'Guyyaa Gabaasaa', 'Reporting Date', 'DATE'],
      ['referenceNumber', 'Lakkoofsa Eenyummeessaa', 'Reference Number', 'STRING'],
      ['preparedBy', 'Kan Qopheesse', 'Prepared By Officer', 'STRING'],
      ['reviewedBy', 'Kan Mirkaneesse / Qulqulleesse', 'Reviewed By Officer', 'STRING'],
      ['approvedBy', 'Kan Raggaasise', 'Approved By Officer', 'STRING'],
    ] as const
  ).map(([id, om, en, dtype], i) => ({
    fieldId: `RF-HDR-${String(i + 1).padStart(2, '0')}`,
    contractScope: 'STANDARDIZED_HEADER_17' as const,
    originalColumnPosition: i + 1,
    excelColumnLetter: 'META',
    repeatedOccurrence: null,
    originalHeadingOromo: om,
    originalHeadingEnglish: en,
    fieldIdentifier: `header.${id}`,
    dataType: dtype,
    departmentApplicability: 'D01–D18',
    requiredStatus: i < 10 ? ('REQUIRED' as const) : ('CONDITIONAL' as const),
    validationRule: 'Bilingual header metadata persisted in reports.header_json',
    formula: null,
    sourceMapping: `StandardizedReportHeader.${id}`,
    dbMapping: `reports.header_json.${id}`,
    exportMapping: `Metadata & Header (${en})`,
    localizationKey: `report.header.${id}`,
    verificationStatus: 'VERIFIED_IN_SOURCE' as const,
  })),
  // Consolidated Parts I-V & Contextual Linkage Fields
  ...(
    [
      ['departmentCode', 'Koodii Kutaa Hojii (D01–D18)', 'Department Code (D01–D18)', 'UUID_REF', 'reports.department_code'],
      ['orgUnitId', 'Koodii Caasaa Dhaabbataa', 'Organization Unit ID', 'UUID_REF', 'reports.org_unit_id'],
      ['approvedPlanId', 'Koodii Karoora Ragga’e', 'Linked Approved Plan ID', 'UUID_REF', 'reports.approved_plan_id'],
      ['canonicalActivityId', 'Koodii Hojii Bu’uuraa', 'Canonical Activity ID', 'UUID_REF', 'reports.canonical_activity_id'],
      ['subactivityId', 'Koodii Hojii Xiqqaa', 'Subactivity ID', 'UUID_REF', 'reports.subactivity_id'],
      ['reportingTier', 'Sadarkaa Yeroo Gabaasaa', 'Reporting Tier (Annual/Quarterly/Monthly/Weekly)', 'STRING', 'reports.reporting_tier'],
      ['revisionOfReportId', 'Gabaasa Irraa Fooyya’e', 'Revision Of Report ID', 'UUID_REF', 'reports.revision_of_report_id'],
      ['evidenceCompletenessSummary', 'Sadarkaa Ragaa Deeggarsaa', 'Evidence Completeness & Verification Summary', 'JSON_ARRAY', 'reports.evidence_completeness_json'],
      ['contextualEntries', 'Gabaasa Karooraan Walqabate', 'Plan-Linked Contextual Performance Rows', 'JSON_ARRAY', 'reports.body_json.contextualEntries'],
      ['narrative.majorAchievements', 'Milkaa’ina Gurguddoo', 'Consolidated Major Achievements', 'STRING', 'reports.body_json.narrative.majorAchievements'],
      ['narrative.recommendations', 'Yaada Furmaataa', 'Consolidated Recommendations', 'STRING', 'reports.body_json.narrative.recommendations'],
      ['o4.awaitingOfficialConfirmation', 'Ragaa Mirkaneeffama O4', 'O4 Official Specification Guard Flag', 'BOOLEAN', 'reports.body_json.awaitingOfficialConfirmation'],
    ] as const
  ).map(([id, om, en, dtype, dbMap], i) => ({
    fieldId: `RF-CTX-${String(i + 1).padStart(2, '0')}`,
    contractScope: 'CONTEXTUAL_LINKAGE' as const,
    originalColumnPosition: i + 1,
    excelColumnLetter: 'CTX',
    repeatedOccurrence: null,
    originalHeadingOromo: om,
    originalHeadingEnglish: en,
    fieldIdentifier: id,
    dataType: dtype,
    departmentApplicability: 'D01–D18',
    requiredStatus: 'CONDITIONAL' as const,
    validationRule: 'Validated against Phase 4 Plan Registry, Canonical Activities (3,256), and ReportingPeriod lock state',
    formula: null,
    sourceMapping: `Phase 6 Canonical Engine (${id})`,
    dbMapping: dbMap,
    exportMapping: `Reporting_Registry / Field_Contract_Metadata (${en})`,
    localizationKey: `report.ctx.${id}`,
    verificationStatus: 'VERIFIED_IN_SOURCE' as const,
  })),
];

export const REPORTING_FIELD_CONTRACT_GAPS = {
  status: 'VERIFIED_COMPLETE' as const,
  expectedMasterColumnsCount: 294,
  verifiedMaster294ColumnsCount: MASTER_294_REPORTING_FIELD_REGISTRY.length,
  verifiedWorkbookColumnsCount: 64,
  verifiedTotalFieldContractsCount: REPORTING_FIELD_CONTRACT_REGISTRY.length,
  missingExternalMasterColumnsCount: 0,
  external294ColumnMasterWorkbookPresent: true,
  repeatedMasterHeadings: [
    {
      heading: 'Consolidation Status',
      positions: [293, 294],
      excelColumns: ['KI', 'KJ'],
      handling: 'Preserved verbatim at positions 293 and 294 without silent renaming.',
    },
  ],
  verifiedWorkbookBreakdown: {
    master294PerDepartmentCols: 294,
    unkaaAgLandCols: 15,
    chuEmploymentCols: 40,
    budgetExpenditureCols: 9,
  },
  blockingDecisionRef: 'DEC-001..DEC-011 / Runtime policy draft remains DRAFT_NOT_ACTIVATED',
  note:
    'All 294 reporting columns from BQQU_SMART_Approved_18_Department_Reporting_v1.0.xlsx (D01–D18) and all 64 physical columns from Baddannoo_Gabaasa_Waajjira_Qonnaa_fi_Lafaa_Ji_a_Adoolessa_Bara_2018.xlsx (Unkaa: 15, CHU: 40, Budget: 9) plus 29 standardized/contextual metadata fields (387 verified entries total) are verified in source.',
};

// ==================== 2B. SHARED CANONICAL REPORTING CALCULATIONS ====================

export interface MasterVarianceAndAchievementResult {
  plan: number | null;
  actual: number | null;
  variance: number | null;
  achievementFraction: number | null;
  achievementPct: number | null;
  displayPct: string;
  formulaUsed: string;
}

/**
 * Canonical Phase 6 variance and achievement formula from Approved 18-Department Read Me:
 * Variance = Actual − Plan (null if either input is blank/null).
 * Achievement = Actual ÷ Plan; zero or blank plan yields blank/null achievement.
 * Numeric 0 actual over positive plan yields 0% (never conflated with blank).
 */
export function computeMasterVarianceAndAchievement(
  plan: number | null | undefined,
  actual: number | null | undefined,
  precision = 1
): MasterVarianceAndAchievementResult {
  const cleanPlan = typeof plan === 'number' && Number.isFinite(plan) ? plan : null;
  const cleanActual = typeof actual === 'number' && Number.isFinite(actual) ? actual : null;

  const variance =
    cleanPlan !== null && cleanActual !== null
      ? Number((cleanActual - cleanPlan).toFixed(4))
      : null;

  if (cleanPlan === null || cleanPlan === 0 || cleanActual === null) {
    return {
      plan: cleanPlan,
      actual: cleanActual,
      variance,
      achievementFraction: null,
      achievementPct: null,
      displayPct: '',
      formulaUsed: 'Variance = Actual − Plan; Achievement = IF(OR(Plan="",Plan=0),"",Actual/Plan)',
    };
  }

  const fraction = cleanActual / cleanPlan;
  const pct = Number((fraction * 100).toFixed(precision));
  return {
    plan: cleanPlan,
    actual: cleanActual,
    variance,
    achievementFraction: Number(fraction.toFixed(6)),
    achievementPct: pct,
    displayPct: `${pct.toFixed(precision)}%`,
    formulaUsed: 'Variance = Actual − Plan; Achievement = Actual ÷ Plan',
  };
}

export interface PeriodComparisonMetric {
  currentPeriodLabel: string;
  previousPeriodLabel: string;
  currentActual: number | null;
  previousActual: number | null;
  deltaAbsolute: number | null;
  deltaPct: number | null;
  trend: 'UP' | 'DOWN' | 'FLAT' | 'UNAVAILABLE';
}

export function compareReportingPeriods(
  currentActual: number | null | undefined,
  previousActual: number | null | undefined,
  currentPeriodLabel = 'Current Period',
  previousPeriodLabel = 'Prior Period'
): PeriodComparisonMetric {
  const curr = typeof currentActual === 'number' && Number.isFinite(currentActual) ? currentActual : null;
  const prev = typeof previousActual === 'number' && Number.isFinite(previousActual) ? previousActual : null;

  if (curr === null || prev === null) {
    return {
      currentPeriodLabel,
      previousPeriodLabel,
      currentActual: curr,
      previousActual: prev,
      deltaAbsolute: null,
      deltaPct: null,
      trend: 'UNAVAILABLE',
    };
  }

  const deltaAbsolute = Number((curr - prev).toFixed(2));
  const deltaPct = prev !== 0 ? Number(((deltaAbsolute / prev) * 100).toFixed(1)) : null;
  const trend = deltaAbsolute > 0 ? 'UP' : deltaAbsolute < 0 ? 'DOWN' : 'FLAT';

  return {
    currentPeriodLabel,
    previousPeriodLabel,
    currentActual: curr,
    previousActual: prev,
    deltaAbsolute,
    deltaPct,
    trend,
  };
}

export function aggregateContextualEntriesMetrics(entries: ContextualReportEntry[]): {
  entryCount: number;
  entriesWithNumericPlan: number;
  entriesWithNumericActual: number;
  totalPlan: number | null;
  totalActual: number | null;
  totalVariance: number | null;
  achievementPct: number | null;
  periodComparison: PeriodComparisonMetric;
} {
  let planSum = 0;
  let actualSum = 0;
  let prevSum = 0;
  let planCount = 0;
  let actualCount = 0;
  let prevCount = 0;

  for (const e of entries) {
    if (typeof e.plannedTarget === 'number' && Number.isFinite(e.plannedTarget)) {
      planSum += e.plannedTarget;
      planCount += 1;
    }
    if (typeof e.actualAchieved === 'number' && Number.isFinite(e.actualAchieved)) {
      actualSum += e.actualAchieved;
      actualCount += 1;
    }
    if (typeof e.previousPeriodActual === 'number' && Number.isFinite(e.previousPeriodActual)) {
      prevSum += e.previousPeriodActual;
      prevCount += 1;
    }
  }

  const totalPlan = planCount > 0 ? Number(planSum.toFixed(2)) : null;
  const totalActual = actualCount > 0 ? Number(actualSum.toFixed(2)) : null;
  const totalPrev = prevCount > 0 ? Number(prevSum.toFixed(2)) : null;
  const calc = computeMasterVarianceAndAchievement(totalPlan, totalActual, 1);

  return {
    entryCount: entries.length,
    entriesWithNumericPlan: planCount,
    entriesWithNumericActual: actualCount,
    totalPlan,
    totalActual,
    totalVariance: calc.variance,
    achievementPct: calc.achievementPct,
    periodComparison: compareReportingPeriods(totalActual, totalPrev),
  };
}

export function validateHierarchyRollupTotals(
  children: Array<{ plan: number | null; actual: number | null }>,
  parent: { plan: number | null; actual: number | null }
): {
  reconciled: boolean;
  childrenPlanSum: number | null;
  childrenActualSum: number | null;
  planDifference: number | null;
  actualDifference: number | null;
} {
  const numPlanChildren = children.filter((c) => typeof c.plan === 'number' && Number.isFinite(c.plan));
  const numActChildren = children.filter((c) => typeof c.actual === 'number' && Number.isFinite(c.actual));
  const childrenPlanSum =
    numPlanChildren.length > 0 ? Number(numPlanChildren.reduce((s, c) => s + (c.plan || 0), 0).toFixed(4)) : null;
  const childrenActualSum =
    numActChildren.length > 0 ? Number(numActChildren.reduce((s, c) => s + (c.actual || 0), 0).toFixed(4)) : null;

  const planDifference =
    parent.plan !== null && childrenPlanSum !== null ? Number((parent.plan - childrenPlanSum).toFixed(4)) : null;
  const actualDifference =
    parent.actual !== null && childrenActualSum !== null ? Number((parent.actual - childrenActualSum).toFixed(4)) : null;

  const reconciled =
    (planDifference === null || Math.abs(planDifference) < 0.01) &&
    (actualDifference === null || Math.abs(actualDifference) < 0.01);

  return {
    reconciled,
    childrenPlanSum,
    childrenActualSum,
    planDifference,
    actualDifference,
  };
}

// ==================== 3. PLANNING-TO-REPORTING CONTEXTUAL INTEGRATION ====================

export type LinkedApprovedPlanSummary = {
  planId: string;
  planCode: string;
  planLevel: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
  title: string;
  departmentCode: string;
  departmentName: string;
  orgUnitId: string;
  module: ModuleCode;
  locationId: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  responsibleOfficerId?: string;
  plannedTarget: number | null;
  trackedActual: number | null;
  targetUnit: string;
  unitStatus: 'Unit present' | 'Unit needs department confirmation';
  isNonNumericHistoricalRef: boolean;
  historicalTargetMarker: string | null;
  periodLabel: string;
  budgetEtb: number | null;
  status: string;
};

const ELIGIBLE_REPORTING_PLAN_STATUSES = new Set([
  'APPROVED',
  'ACTIVE',
  'IN_IMPLEMENTATION',
  'MONITORING',
  'EVALUATED',
  'CLOSED',
]);

function normalizeTierToPlanLevel(tier?: ReportingTier): 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY' | undefined {
  return tier;
}

export function listApprovedPlansForReporting(
  state: Pick<
    CentralAppState,
    'annualPlans' | 'quarterlyPlans' | 'monthlyPlans' | 'weeklyPlans' | 'locations' | 'config'
  >,
  currentUser: UserAccount,
  filters?: {
    departmentCode?: string;
    reportingTier?: ReportingTier;
    locationId?: string;
  }
): LinkedApprovedPlanSummary[] {
  const results: LinkedApprovedPlanSummary[] = [];
  const deptFilter = filters?.departmentCode?.trim().toUpperCase();
  const tierFilter = normalizeTierToPlanLevel(filters?.reportingTier);

  const checkAccessAndFilters = (
    locationId: string,
    department: string,
    departmentCode: string | undefined,
    orgUnitId: string | undefined,
    createdByUserId: string,
    planId: string,
    planLevel: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY',
    status: string
  ): boolean => {
    if (!ELIGIBLE_REPORTING_PLAN_STATUSES.has(status)) return false;
    if (tierFilter && planLevel !== tierFilter) return false;
    const resolvedDept = getDepartmentReportingConfig(departmentCode || department);
    const code = resolvedDept?.code || departmentCode || '';
    if (deptFilter && deptFilter !== 'ALL' && code.toUpperCase() !== deptFilter) return false;
    if (filters?.locationId && filters.locationId !== 'ALL' && filters.locationId !== 'loc-oromia') {
      const descendants = new Set<string>([filters.locationId]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const loc of state.locations) {
          if (loc.parentId && descendants.has(loc.parentId) && !descendants.has(loc.id)) {
            descendants.add(loc.id);
            changed = true;
          }
        }
      }
      if (!descendants.has(locationId)) return false;
    }
    return isWithinOrganizationalScope(
      currentUser,
      {
        locationId,
        organizationUnitId: state.config.organizationUnitId,
        departmentId: resolvedDept?.code || departmentCode,
        orgUnitId: orgUnitId || resolvedDept?.orgUnitId,
        createdByUserId,
        entityId: planId,
      },
      state.locations,
      state.config.enforceStrictLocationScope
    ).allowed;
  };

  for (const p of state.annualPlans) {
    const resolvedDept = getDepartmentReportingConfig(p.departmentCode || p.department);
    const deptCode = p.departmentCode || resolvedDept?.code || 'D01';
    if (!checkAccessAndFilters(p.locationId, p.department, deptCode, p.orgUnitId, p.createdByUserId, p.id, 'ANNUAL', p.status)) continue;
    const canon = p.canonicalActivityId ? getCanonicalActivityById(p.canonicalActivityId) : null;
    results.push({
      planId: p.id,
      planCode: p.planCode,
      planLevel: 'ANNUAL',
      title: p.title,
      departmentCode: deptCode,
      departmentName: resolvedDept?.name || p.department,
      orgUnitId: p.orgUnitId || resolvedDept?.orgUnitId || `org-dept-${deptCode.toLowerCase()}`,
      module: p.module,
      locationId: p.locationId,
      canonicalActivityId: p.canonicalActivityId || canon?.canonicalActivityId,
      subactivityId: p.subactivityId,
      responsibleOfficerId: p.responsibleOfficerId || p.createdByUserId,
      plannedTarget: p.annualTargetTotal,
      trackedActual: p.annualActualTotal ?? null,
      targetUnit: p.targetUnit,
      unitStatus: p.measurementUnitSourceStatus || 'Unit present',
      isNonNumericHistoricalRef: Boolean(p.isNonNumericHistoricalRef),
      historicalTargetMarker: p.historicalTargetMarker ?? null,
      periodLabel: p.ethiopianFiscalYear || p.fiscalYearLabel,
      budgetEtb: p.totalBudgetEtb,
      status: p.status,
    });
  }

  for (const p of state.quarterlyPlans) {
    const resolvedDept = getDepartmentReportingConfig(p.departmentCode || p.department);
    const deptCode = p.departmentCode || resolvedDept?.code || 'D01';
    if (!checkAccessAndFilters(p.locationId, p.department, deptCode, p.orgUnitId, p.createdByUserId, p.id, 'QUARTERLY', p.status)) continue;
    results.push({
      planId: p.id,
      planCode: p.planCode,
      planLevel: 'QUARTERLY',
      title: p.title,
      departmentCode: deptCode,
      departmentName: resolvedDept?.name || p.department,
      orgUnitId: p.orgUnitId || resolvedDept?.orgUnitId || `org-dept-${deptCode.toLowerCase()}`,
      module: p.module,
      locationId: p.locationId,
      canonicalActivityId: p.canonicalActivityId,
      subactivityId: p.subactivityId,
      responsibleOfficerId: p.responsibleOfficerId || p.createdByUserId,
      plannedTarget: p.quarterlyTarget,
      trackedActual: p.quarterlyActual,
      targetUnit: p.targetUnit,
      unitStatus: p.measurementUnitSourceStatus || 'Unit present',
      isNonNumericHistoricalRef: Boolean(p.isNonNumericHistoricalRef),
      historicalTargetMarker: p.historicalTargetMarker ?? null,
      periodLabel: p.ethiopianQuarterLabel || p.quarter,
      budgetEtb: p.allocatedBudgetEtb,
      status: p.status,
    });
  }

  for (const p of state.monthlyPlans) {
    const resolvedDept = getDepartmentReportingConfig(p.departmentCode || p.department);
    const deptCode = p.departmentCode || resolvedDept?.code || 'D01';
    if (!checkAccessAndFilters(p.locationId, p.department, deptCode, p.orgUnitId, p.createdByUserId, p.id, 'MONTHLY', p.status)) continue;
    results.push({
      planId: p.id,
      planCode: p.planCode,
      planLevel: 'MONTHLY',
      title: p.title,
      departmentCode: deptCode,
      departmentName: resolvedDept?.name || p.department,
      orgUnitId: p.orgUnitId || resolvedDept?.orgUnitId || `org-dept-${deptCode.toLowerCase()}`,
      module: p.module,
      locationId: p.locationId,
      canonicalActivityId: p.canonicalActivityId,
      subactivityId: p.subactivityId,
      responsibleOfficerId: p.responsibleOfficerId || p.createdByUserId,
      plannedTarget: p.monthlyTarget,
      trackedActual: p.monthlyActual,
      targetUnit: p.targetUnit,
      unitStatus: p.measurementUnitSourceStatus || 'Unit present',
      isNonNumericHistoricalRef: Boolean(p.isNonNumericHistoricalRef),
      historicalTargetMarker: p.historicalTargetMarker ?? null,
      periodLabel: p.ethiopianMonthLabel || p.monthLabel,
      budgetEtb: p.allocatedBudgetEtb,
      status: p.status,
    });
  }

  for (const p of state.weeklyPlans) {
    const resolvedDept = getDepartmentReportingConfig(p.departmentCode || p.department);
    const deptCode = p.departmentCode || resolvedDept?.code || 'D01';
    if (!checkAccessAndFilters(p.locationId, p.department, deptCode, p.orgUnitId, p.createdByUserId, p.id, 'WEEKLY', p.status)) continue;
    results.push({
      planId: p.id,
      planCode: p.planCode,
      planLevel: 'WEEKLY',
      title: p.title,
      departmentCode: deptCode,
      departmentName: resolvedDept?.name || p.department,
      orgUnitId: p.orgUnitId || resolvedDept?.orgUnitId || `org-dept-${deptCode.toLowerCase()}`,
      module: p.module,
      locationId: p.locationId,
      canonicalActivityId: p.canonicalActivityId,
      subactivityId: p.subactivityId,
      responsibleOfficerId: p.responsibleOfficerId || p.createdByUserId,
      plannedTarget: p.weeklyTarget,
      trackedActual: p.weeklyActual,
      targetUnit: p.targetUnit,
      unitStatus: p.measurementUnitSourceStatus || 'Unit present',
      isNonNumericHistoricalRef: Boolean(p.isNonNumericHistoricalRef),
      historicalTargetMarker: p.historicalTargetMarker ?? null,
      periodLabel: `${p.weekStartDate}..${p.weekEndDate}`,
      budgetEtb: p.allocatedBudgetEtb ?? null,
      status: p.status,
    });
  }

  return results;
}

export function buildContextualReportPrefillFromPlan(params: {
  plan: LinkedApprovedPlanSummary;
  template: StandardizedTemplate;
  period: ReportingPeriod;
  locations: LocationUnit[];
  currentUser: UserAccount;
  category?: StandardizedReportCategory;
}): StandardizedReportInstance {
  const { plan, template, period, locations, currentUser } = params;
  const now = Date.now();
  const loc = locations.find((l) => l.id === plan.locationId);
  const deptCfg = getDepartmentReportingConfig(plan.departmentCode);
  const category = params.category || deptCfg?.primaryReportCategory || template.category;
  const bounds = resolveEthiopianPeriodBoundaries(
    period.ethiopianFiscalYear || '2018/2019',
    ETHIOPIAN_MONTHS[0].oromo
  );

  const entry: ContextualReportEntry = {
    id: `ctx-${plan.planId}-${now}`,
    approvedPlanId: plan.planId,
    planCode: plan.planCode,
    planLevel: plan.planLevel,
    canonicalActivityId: plan.canonicalActivityId,
    subactivityId: plan.subactivityId,
    activityTitle: plan.title,
    departmentCode: plan.departmentCode,
    locationId: plan.locationId,
    plannedTarget: plan.plannedTarget,
    actualAchieved: plan.trackedActual,
    previousPeriodActual: null,
    unit: plan.targetUnit,
    unitStatus: plan.unitStatus,
    isNonNumericHistoricalRef: plan.isNonNumericHistoricalRef,
    historicalTargetMarker: plan.historicalTargetMarker,
    statusNote:
      plan.unitStatus === 'Unit needs department confirmation'
        ? 'Unit pending department confirmation (DEC-002); no silent unit conversion performed.'
        : undefined,
    attachmentIds: [],
    recordedByUserId: currentUser.id,
    recordedAt: now,
  };

  const code = `SR-${plan.departmentCode}-${period.periodCode}-${String(now).slice(-4)}`;

  return {
    id: `sr-ctx-${now}-${Math.random().toString(36).slice(2, 6)}`,
    reportCode: code,
    category,
    templateId: template.id,
    templateCode: template.templateCode,
    templateVersion: template.currentVersion,
    revisionNumber: 1,
    reportingPeriodId: period.id,
    reportingTier: plan.planLevel,
    departmentCode: plan.departmentCode,
    orgUnitId: plan.orgUnitId,
    approvedPlanId: plan.planId,
    canonicalActivityId: plan.canonicalActivityId,
    subactivityId: plan.subactivityId,
    planTargetSnapshot: {
      planId: plan.planId,
      planCode: plan.planCode,
      planLevel: plan.planLevel,
      targetValue: plan.plannedTarget,
      unit: plan.targetUnit,
      unitStatus: plan.unitStatus,
      responsibleOfficerId: plan.responsibleOfficerId,
      isNonNumericHistoricalRef: plan.isNonNumericHistoricalRef,
      historicalTargetMarker: plan.historicalTargetMarker,
    },
    contextualEntries: [entry],
    locationId: plan.locationId,
    confidentiality: plan.module === 'M15' ? 'CONFIDENTIAL_M15' : 'PUBLIC_INTERNAL',
    status: 'DRAFT',
    header: {
      institutionName: loc?.name || deptCfg?.name || 'Oromia Bureau of Agriculture',
      regionalInstitution: 'Biiroo Qonnaa fi Qabeenya Uumamaa Oromiyaa',
      zoneName: loc?.level === 'ZONE' ? loc.name : 'Regional / Zone Scope',
      woredaName: loc?.level === 'WOREDA' ? loc.name : loc?.name || 'All Woredas',
      townAdministration: '',
      kebeleName: loc?.level === 'KEBELE' ? loc.name : '',
      departmentOrProcess: `${plan.departmentCode} · ${plan.departmentName}`,
      reportTitle: `${plan.planLevel} Performance Report — ${plan.title}`,
      fiscalYearEfy: period.ethiopianFiscalYear || '2018/2019',
      gregorianYear: period.gregorianYear || '2026',
      reportingMonth: period.frequency === 'MONTHLY' ? period.label : ETHIOPIAN_MONTHS[0].oromo,
      reportingQuarter: bounds.quarterCode,
      reportingDate: new Date(now).toISOString().slice(0, 10),
      referenceNumber: code,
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
        id: `rae-${now}`,
        action: 'CREATED_FROM_PLAN',
        actorUserId: currentUser.id,
        actorName: currentUser.name,
        timestamp: now,
        detail: `Contextual draft linked to approved ${plan.planLevel} plan ${plan.planCode} (${plan.departmentCode}).`,
      },
    ],
    organizationUnitId: currentUser.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: now,
    updatedAt: now,
  };
}

// ==================== 4. PERIOD LOCK GUARD & AUTHORIZED REVISIONS ====================

export function checkReportingPeriodSubmissionWindow(
  periods: ReportingPeriod[],
  reportingPeriodId: string,
  actor: Pick<UserAccount, 'roleCode'>,
  overrideReason?: string
): { allowed: boolean; period: ReportingPeriod | null; isClosed: boolean; reason?: string } {
  const period = periods.find((p) => p.id === reportingPeriodId) || null;
  if (!period) {
    return { allowed: true, period: null, isClosed: false };
  }
  const isClosed = period.status === 'CLOSED' || period.status === 'ARCHIVED';
  if (!isClosed) {
    return { allowed: true, period, isClosed: false };
  }
  const profile = getRoleProfile(actor.roleCode);
  const canReopen =
    (actor.roleCode === 'ADMIN' || profile.canManageConfig) &&
    typeof overrideReason === 'string' &&
    overrideReason.trim().length >= 5;
  if (canReopen) {
    return { allowed: true, period, isClosed: true };
  }
  return {
    allowed: false,
    period,
    isClosed: true,
    reason: `Reporting period "${period.label}" (${period.periodCode}) is ${period.status}. Submissions are locked unless explicitly reopened by an authorized administrator with documented justification.`,
  };
}

export function createAuthorizedReportRevisionDraft(
  existing: StandardizedReportInstance,
  actor: Pick<UserAccount, 'id' | 'name'>,
  reason: string
): StandardizedReportInstance {
  const now = Date.now();
  const nextRevision = (existing.revisionNumber || 1) + 1;
  const cleanBaseCode = existing.reportCode.replace(/-R\d+$/i, '');
  const nextCode = `${cleanBaseCode}-R${nextRevision}`;
  return {
    ...existing,
    id: `${existing.id}-rev-${nextRevision}-${now.toString().slice(-4)}`,
    reportCode: nextCode,
    revisionNumber: nextRevision,
    revisionOfReportId: existing.id,
    status: 'DRAFT',
    reviews: [],
    approvals: [],
    returnReason: undefined,
    approvedByUserId: undefined,
    approvalDate: undefined,
    submissionDate: undefined,
    createdByUserId: actor.id,
    header: {
      ...existing.header,
      referenceNumber: nextCode,
      preparedBy: actor.name,
      reviewedBy: '',
      approvedBy: '',
    },
    auditEvents: [
      ...existing.auditEvents,
      {
        id: `rev-evt-${now}`,
        action: 'AUTHORIZED_REVISION_DRAFT_CREATED',
        actorUserId: actor.id,
        actorName: actor.name,
        timestamp: now,
        detail: `Revision v${nextRevision} branched from ${existing.reportCode} (${existing.status}): ${reason.trim() || 'Authorized post-approval revision'}.`,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

export function createInstitutionalReportRevisionDraft(
  existing: Report,
  actor: Pick<UserAccount, 'id' | 'name'>,
  reason: string
): Report {
  const now = Date.now();
  const nextRevCode = `${existing.reportCode}-R${now.toString().slice(-3)}`;
  return {
    ...existing,
    id: `${existing.id}-rev-${now.toString().slice(-4)}`,
    reportCode: nextRevCode,
    revisionOfReportId: existing.id,
    status: 'DRAFT',
    reviews: [],
    approvals: [],
    submissions: [],
    returnReason: undefined,
    approvedByUserId: undefined,
    createdByUserId: actor.id,
    auditEvents: [
      ...existing.auditEvents,
      {
        id: `rev-inst-${now}`,
        action: 'AUTHORIZED_REVISION_DRAFT_CREATED',
        actorUserId: actor.id,
        actorName: actor.name,
        timestamp: now,
        detail: `Institutional revision drafted from ${existing.reportCode}: ${reason.trim() || 'Authorized revision'}.`,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

// ==================== 5. EVIDENCE TRACEABILITY & COMPLETENESS (TRUTH RULE) ====================

/**
 * Evaluates evidence linkage & verification completeness for a report.
 * IMPORTANT: Presence of uploaded attachment metadata NEVER implies that reported figures are verified;
 * verification requires BOTH checksum integrity verification AND independent reviewer attestation.
 */
export function evaluateReportEvidenceCompleteness(
  report: {
    id: string;
    status: ReportLifecycleStatus;
    attachments?: Array<{ id: string; checksum?: string }>;
    reviews?: Array<{ decision: string }>;
    contextualEntries?: ContextualReportEntry[];
  },
  serverAttachments: EvidenceAttachmentRecord[] = []
): ReportEvidenceCompleteness {
  const localAttachments = report.attachments || [];
  const linkedServerAtts = serverAttachments.filter(
    (a) => a.entityId === report.id && (a.entityType === 'REPORT' || a.entityType === 'O4_REPORT')
  );

  const traceableIds = new Set<string>();
  let checksumVerifiedCount = 0;
  let unverifiedCount = 0;

  for (const att of linkedServerAtts) {
    traceableIds.add(att.id);
    if (att.verifiedIntegrity && att.sha256Checksum && att.sha256Checksum.length >= 32) {
      checksumVerifiedCount += 1;
    } else {
      unverifiedCount += 1;
    }
  }
  for (const loc of localAttachments) {
    if (traceableIds.has(loc.id)) continue;
    traceableIds.add(loc.id);
    // Local metadata without server verification counts strictly as unverified upload until server/SHA check
    unverifiedCount += 1;
  }

  const attachedEvidenceCount = traceableIds.size;
  const reviewerAttestedCount = (report.reviews || []).filter((r) => r.decision === 'VERIFIED').length;
  const resultsVerifiedByReviewer =
    reviewerAttestedCount > 0 || report.status === 'VERIFIED' || report.status === 'APPROVED' || report.status === 'ARCHIVED';

  let verificationState: ReportEvidenceCompleteness['verificationState'] = 'NO_EVIDENCE';
  if (attachedEvidenceCount > 0) {
    if (checksumVerifiedCount > 0 && resultsVerifiedByReviewer) {
      verificationState = 'VERIFIED_WITH_REVIEWER_ATTESTATION';
    } else if (checksumVerifiedCount > 0) {
      verificationState = 'CHECKSUM_VERIFIED_AWAITING_REVIEW';
    } else {
      verificationState = 'UNVERIFIED_UPLOAD';
    }
  }

  const contextualRows = report.contextualEntries || [];
  const rowsWithEvidence =
    contextualRows.length > 0
      ? contextualRows.filter((e) => (e.attachmentIds?.length || 0) > 0 || attachedEvidenceCount > 0).length
      : attachedEvidenceCount > 0
        ? 1
        : 0;
  const denominator = contextualRows.length > 0 ? contextualRows.length : 1;
  const completenessPct = attachedEvidenceCount === 0 && contextualRows.length === 0
    ? 0
    : Math.min(100, Math.round((rowsWithEvidence / denominator) * 100));

  const notes: string[] = [];
  if (attachedEvidenceCount === 0) {
    notes.push('No supporting evidence documents linked.');
  } else if (!resultsVerifiedByReviewer) {
    notes.push('Attachment metadata is uploaded, but reported figures remain unverified until independent reviewer sign-off.');
  }
  if (unverifiedCount > 0) {
    notes.push(`${unverifiedCount} attachment(s) pending SHA-256 server integrity confirmation.`);
  }

  return {
    reportId: report.id,
    attachedEvidenceCount,
    checksumVerifiedCount,
    unverifiedCount,
    reviewerAttestedCount,
    completenessPct,
    verificationState,
    resultsVerifiedByReviewer,
    traceableAttachmentIds: Array.from(traceableIds),
    notes,
  };
}

// ==================== 6. LEGACY INSTITUTIONAL + O4 REPORT ENGINE CONSOLIDATION ====================

export function validateReportDraft(
  report: Report,
  existing: Report[],
  requireCompleteForSubmission: boolean
): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!report.reportCode.trim()) errors.push('Report code is required.');
  if (hasDuplicateCode(existing, report.id, (r) => r.reportCode, report.reportCode)) {
    errors.push(`Duplicate report code "${report.reportCode}".`);
  }
  if (report.title.trim().length < 3) errors.push('Report title must be at least 3 characters.');
  if (!report.templateId) errors.push('Report template must be selected.');
  if (!report.reportingPeriodId) errors.push('Reporting period must be selected.');
  if (!report.locationId) errors.push('Geographic jurisdiction is required.');
  if (report.moduleScope === 'M15' && report.confidentiality !== 'CONFIDENTIAL_M15') {
    errors.push('M15 Safeguard reports must enforce CONFIDENTIAL_M15 classification.');
  }
  if (requireCompleteForSubmission && !report.isIncompleteSubmission) {
    if (report.executiveSummary.trim().length < 10) {
      errors.push('Executive summary (at least 10 characters) is required for complete submission.');
    }
    if (report.recommendations.trim().length < 5) {
      errors.push('Recommendations are required before submitting a complete report.');
    }
  } else if (!report.executiveSummary.trim()) {
    warnings.push('Executive summary is incomplete; saving/submitting as incomplete draft requires period allowance.');
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function validateO4Template(
  tpl: O4Template,
  sections: O4SectionDefinition[],
  existing: O4Template[]
): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!tpl.templateCode.trim()) errors.push('O4 Template code is required.');
  if (hasDuplicateCode(existing, tpl.id, (t) => t.templateCode, tpl.templateCode)) {
    errors.push(`Duplicate O4 template code "${tpl.templateCode}".`);
  }
  if (tpl.name.trim().length < 3) errors.push('O4 template name is required.');
  if (sections.length === 0) errors.push('At least one section is required in an O4 template.');

  const fieldCodes = new Set<string>();
  for (const sec of sections) {
    if (!sec.title.trim()) errors.push(`Section "${sec.code}" is missing a title.`);
    for (const f of sec.fields) {
      const code = f.fieldCode.trim();
      if (!code || !/^[A-Za-z][A-Za-z0-9_]*$/.test(code)) {
        errors.push(`O4 field code "${f.fieldCode}" must start with a letter and contain only letters, numbers, or underscores.`);
      } else if (fieldCodes.has(code)) {
        errors.push(`Duplicate O4 field code "${code}" inside template.`);
      } else {
        fieldCodes.add(code);
      }
      if (!f.label.trim()) errors.push(`Field "${code}" is missing a label.`);
    }
  }
  if (tpl.awaitingOfficialConfirmation) {
    warnings.push('Template is explicitly marked Awaiting Official O4 Specification Confirmation.');
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function evaluateSafeO4Formula(
  formula: string,
  numericFieldValues: Record<string, number | null>
): {
  value: number | null;
  sourceValuesSnapshot: Record<string, number | null>;
  error?: string;
} {
  const sourceValuesSnapshot: Record<string, number | null> = {};
  const tokensUsed = formula.match(/\b[A-Za-z][A-Za-z0-9_]*\b/g) || [];
  for (const tok of tokensUsed) {
    const v = numericFieldValues[tok];
    sourceValuesSnapshot[tok] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    if (sourceValuesSnapshot[tok] === null) {
      return {
        value: null,
        sourceValuesSnapshot,
        error: `Missing numeric input for "${tok}".`,
      };
    }
  }

  let expr = formula.trim();
  const sortedTokens = Array.from(new Set(tokensUsed)).sort((a, b) => b.length - a.length);
  for (const tok of sortedTokens) {
    const val = sourceValuesSnapshot[tok]!;
    expr = expr.replace(new RegExp(`\\b${tok}\\b`, 'g'), String(val));
  }

  if (!expr || !/^[0-9+\-*/().\s]+$/.test(expr)) {
    return {
      value: null,
      sourceValuesSnapshot,
      error: 'Unsupported tokens in O4 formula. Allowed: field codes, numbers, +, -, *, /, ( ).',
    };
  }

  try {
    let pos = 0;
    const skipWs = () => {
      while (pos < expr.length && /\s/.test(expr[pos])) pos += 1;
    };
    const parseExpression = (): number => {
      let left = parseTerm();
      skipWs();
      while (pos < expr.length && (expr[pos] === '+' || expr[pos] === '-')) {
        const op = expr[pos++];
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
        skipWs();
      }
      return left;
    };
    const parseTerm = (): number => {
      let left = parseFactor();
      skipWs();
      while (pos < expr.length && (expr[pos] === '*' || expr[pos] === '/')) {
        const op = expr[pos++];
        const right = parseFactor();
        if (op === '/') {
          if (right === 0) throw new Error('Division by zero');
          left /= right;
        } else {
          left *= right;
        }
        skipWs();
      }
      return left;
    };
    const parseFactor = (): number => {
      skipWs();
      if (expr[pos] === '(') {
        pos += 1;
        const val = parseExpression();
        skipWs();
        if (expr[pos] !== ')') throw new Error('Unmatched parenthesis');
        pos += 1;
        return val;
      }
      if (expr[pos] === '-') {
        pos += 1;
        return -parseFactor();
      }
      const start = pos;
      while (pos < expr.length && /[0-9.]/.test(expr[pos])) pos += 1;
      if (start === pos) throw new Error('Unexpected syntax in formula');
      const num = Number(expr.slice(start, pos));
      if (Number.isNaN(num)) throw new Error('Invalid number');
      return num;
    };
    const result = parseExpression();
    skipWs();
    if (pos !== expr.length || !Number.isFinite(result)) {
      return { value: null, sourceValuesSnapshot, error: 'Malformed or non-finite O4 formula output.' };
    }
    return { value: Number(result.toFixed(2)), sourceValuesSnapshot };
  } catch (err) {
    return {
      value: null,
      sourceValuesSnapshot,
      error: err instanceof Error ? err.message : 'O4 formula evaluation failed',
    };
  }
}

export function resolveAuthorizedO4AutoValues(
  state: CentralAppState,
  currentUser: UserAccount,
  locationId: string,
  reportingPeriodLabel: string
): Record<string, string | number | null> {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const descendantIds = new Set<string>([locationId]);
  if (locationId === 'loc-oromia') {
    state.locations.forEach((l) => descendantIds.add(l.id));
  } else {
    let changed = true;
    while (changed) {
      changed = false;
      for (const l of state.locations) {
        if (l.parentId && descendantIds.has(l.parentId) && !descendantIds.has(l.id)) {
          descendantIds.add(l.id);
          changed = true;
        }
      }
    }
  }

  const readableRecords = filterReadableRecords(
    currentUser,
    state.records,
    state.locations,
    state.config.enforceStrictLocationScope
  ).filter(
    (r) =>
      descendantIds.has(r.locationId) &&
      (reportingPeriodLabel === 'ALL' || !reportingPeriodLabel || r.reportingPeriod === reportingPeriodLabel)
  );

  const verifiedRecords = readableRecords.filter((r) => r.status === 'VERIFIED' || r.status === 'APPROVED');
  const stockBalances = computeM04StockBalances(readableRecords, state.config.minimumStockThreshold);

  const scopedIndicators = state.performanceIndicators.filter(
    (i) => descendantIds.has(i.locationId) && (i.module !== 'M15' || roleProfile.canAccessM15Confidential)
  );
  const indicatorsWithActual = scopedIndicators.filter((i) => i.actual !== null && i.target !== null);
  const avgIndicatorAch =
    indicatorsWithActual.length > 0
      ? Number(
          (
            indicatorsWithActual.reduce(
              (s, i) =>
                s +
                (computeIndicatorAchievement({
                  baseline: i.baseline,
                  target: i.target,
                  actual: i.actual,
                  direction: i.directionOfImprovement,
                }).achievementPct ?? 0),
              0
            ) / indicatorsWithActual.length
          ).toFixed(1)
        )
      : null;

  const scopedMonitoring = state.monitoringRecords.filter((m) => descendantIds.has(m.locationId));
  const totalPlannedQty = scopedMonitoring.reduce((s, m) => s + (m.plannedQty ?? 0), 0);
  const totalActualQty = scopedMonitoring.reduce((s, m) => s + (m.actualQty ?? 0), 0);

  const scopedBudgets = state.budgetAllocations.filter((b) => descendantIds.has(b.locationId));
  const totalBudgetEtb = scopedBudgets.some((b) => b.allocatedAmountEtb !== null)
    ? scopedBudgets.reduce((s, b) => s + (b.allocatedAmountEtb ?? 0), 0)
    : null;
  const anyExpenditureRecorded = scopedBudgets.some((b) => b.expenditureRecorded && b.actualExpenditureEtb !== null);
  const totalActualExpenditureEtb = anyExpenditureRecorded
    ? scopedBudgets.reduce(
        (s, b) => s + (b.expenditureRecorded && b.actualExpenditureEtb !== null ? b.actualExpenditureEtb : 0),
        0
      )
    : null;

  const openCorrectiveActions = state.correctiveActions.filter(
    (c) => descendantIds.has(c.locationId) && c.status !== 'CLOSED'
  ).length;

  const farmersCount = readableRecords.filter((r) => r.module === 'M01').reduce((s, r) => s + (r.quantity || 1), 0);
  const locName = state.locations.find((l) => l.id === locationId)?.name || locationId;

  return {
    JURISDICTION_NAME: locName,
    REPORTING_PERIOD: reportingPeriodLabel,
    TOTAL_AUTHORIZED_RECORDS: readableRecords.length,
    APPROVED_RECORDS_COUNT: verifiedRecords.length,
    REGISTERED_FARMERS_COUNT: farmersCount,
    LOW_STOCK_ALERTS_COUNT: stockBalances.filter((b) => b.lowStock).length,
    KPI_TOTAL_COUNT: scopedIndicators.length,
    KPI_AVG_ACHIEVEMENT_PCT: avgIndicatorAch,
    MONITORED_PLANNED_QTY: scopedMonitoring.length > 0 ? Number(totalPlannedQty.toFixed(2)) : null,
    MONITORED_ACTUAL_QTY: scopedMonitoring.length > 0 ? Number(totalActualQty.toFixed(2)) : null,
    ALLOCATED_BUDGET_ETB: totalBudgetEtb,
    ACTUAL_EXPENDITURE_ETB: totalActualExpenditureEtb,
    OPEN_CORRECTIVE_ACTIONS_COUNT: openCorrectiveActions,
    ACTIVE_ANNUAL_PLANS_COUNT: state.annualPlans.filter((p) => descendantIds.has(p.locationId)).length,
  };
}

export function populateAndRecalculateO4Fields(params: {
  sections: O4SectionDefinition[];
  existingValues: Record<string, O4FieldValue>;
  state: CentralAppState;
  currentUser: UserAccount;
  locationId: string;
  reportingPeriodLabel: string;
  onlyIfEmpty?: boolean;
}): Record<string, O4FieldValue> {
  const { sections, existingValues, state, currentUser, locationId, reportingPeriodLabel, onlyIfEmpty } = params;
  const autoMap = resolveAuthorizedO4AutoValues(state, currentUser, locationId, reportingPeriodLabel);
  const next: Record<string, O4FieldValue> = { ...existingValues };
  const now = Date.now();
  const allFields: O4FieldDefinition[] = sections.flatMap((s) => s.fields);

  for (const field of allFields) {
    if (field.type === 'CALCULATED_FIELD') continue;
    const prev = next[field.fieldCode];
    if (prev?.manualOverride) continue;
    if (onlyIfEmpty && prev && prev.value !== null && prev.value !== '') continue;

    if (field.autoSourceKey && field.autoSourceKey in autoMap) {
      const autoVal = autoMap[field.autoSourceKey];
      next[field.fieldCode] = {
        fieldId: field.id,
        fieldCode: field.fieldCode,
        value: autoVal,
        origin: autoVal === null ? 'UNAVAILABLE' : 'AUTO_RETRIEVED',
        manualOverride: false,
        computedAt: now,
      };
    } else if (!prev) {
      next[field.fieldCode] = {
        fieldId: field.id,
        fieldCode: field.fieldCode,
        value:
          field.defaultValue ??
          (field.type === 'REPEATING_TABLE' ? [] : field.type === 'MULTI_SELECT' ? [] : null),
        origin: field.defaultValue !== undefined ? 'MANUAL_ENTRY' : 'UNAVAILABLE',
        manualOverride: false,
      };
    }
  }

  const numericLookup: Record<string, number | null> = {};
  for (const field of allFields) {
    const val = next[field.fieldCode]?.value;
    numericLookup[field.fieldCode] =
      typeof val === 'number'
        ? val
        : typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val))
          ? Number(val)
          : null;
  }

  for (const field of allFields) {
    if (field.type !== 'CALCULATED_FIELD' || !field.formula) continue;
    const prev = next[field.fieldCode];
    if (prev?.manualOverride) continue;
    const res = evaluateSafeO4Formula(field.formula, numericLookup);
    next[field.fieldCode] = {
      fieldId: field.id,
      fieldCode: field.fieldCode,
      value: res.value,
      origin: res.value === null ? 'UNAVAILABLE' : 'CALCULATED',
      manualOverride: false,
      formulaUsed: field.formula,
      sourceValuesSnapshot: res.sourceValuesSnapshot,
      computedAt: now,
      note: res.error,
    };
    numericLookup[field.fieldCode] = res.value;
  }

  return next;
}

export function buildReportDataSummarySnapshot(
  state: CentralAppState,
  currentUser: UserAccount,
  locationId: string,
  reportingPeriodLabel: string
): Report['dataSummarySnapshot'] {
  const auto = resolveAuthorizedO4AutoValues(state, currentUser, locationId, reportingPeriodLabel);
  const warnings: string[] = [];
  if (auto.ACTUAL_EXPENDITURE_ETB === null) {
    warnings.push('Actual expenditure ledger is marked Unavailable / Not Recorded in current offline scope.');
  }
  if (Number(auto.LOW_STOCK_ALERTS_COUNT || 0) > 0) {
    warnings.push(`${auto.LOW_STOCK_ALERTS_COUNT} input stock SKU(s) are below minimum threshold.`);
  }
  if (Number(auto.OPEN_CORRECTIVE_ACTIONS_COUNT || 0) > 0) {
    warnings.push(`${auto.OPEN_CORRECTIVE_ACTIONS_COUNT} open corrective action(s) require follow-up.`);
  }

  return {
    recordsCount: Number(auto.TOTAL_AUTHORIZED_RECORDS || 0),
    verifiedRecordsCount: Number(auto.APPROVED_RECORDS_COUNT || 0),
    indicatorsCount: Number(auto.KPI_TOTAL_COUNT || 0),
    linkedPlanIds: state.annualPlans.filter((p) => p.locationId === locationId).map((p) => p.id),
    linkedCorrectiveActionIds: state.correctiveActions.filter((c) => c.locationId === locationId).map((c) => c.id),
    totalBudgetEtb: typeof auto.ALLOCATED_BUDGET_ETB === 'number' ? auto.ALLOCATED_BUDGET_ETB : null,
    totalActualEtb: typeof auto.ACTUAL_EXPENDITURE_ETB === 'number' ? auto.ACTUAL_EXPENDITURE_ETB : null,
    missingDataWarnings: warnings,
  };
}

// ==================== 7. CANONICAL REPORTING & DASHBOARD RECONCILIATION READ MODEL ====================

const VALIDATED_STATUSES = new Set<ReportLifecycleStatus>(['VERIFIED', 'APPROVED', 'ARCHIVED']);

function resolveDepartmentForStandardizedReport(r: StandardizedReportInstance): string {
  if (r.departmentCode) {
    const cfg = getDepartmentReportingConfig(r.departmentCode);
    if (cfg) return cfg.code;
  }
  if (r.category === 'B_CHU_EMPLOYMENT') return 'D05';
  if (r.category === 'C_BUDGET_EXPENDITURE') return 'D15';
  if (r.category === 'D_CONSOLIDATED') return 'D17';
  const cfg = getDepartmentReportingConfig(r.header?.departmentOrProcess);
  return cfg?.code || 'D01';
}

function resolveDepartmentForInstitutionalReport(r: Report | O4Report): string {
  if (r.departmentCode) {
    const cfg = getDepartmentReportingConfig(r.departmentCode);
    if (cfg) return cfg.code;
  }
  const cfg = getDepartmentReportingConfig(r.department);
  if (cfg) return cfg.code;
  if ('moduleScope' in r && r.moduleScope !== 'ALL') {
    const matched = Object.entries(DEPARTMENT_MODULE_RELATIONS).find(([, mods]) =>
      mods.includes(r.moduleScope as ModuleCode)
    );
    if (matched) return matched[0];
  }
  return 'D17';
}

function extractValidatedMetricsFromStandardizedReport(
  rep: StandardizedReportInstance,
  templates: StandardizedTemplate[]
): { planned: number | null; actual: number | null; previousActual: number | null; overspendCount: number } {
  let plannedSum = 0;
  let actualSum = 0;
  let prevSum = 0;
  let hasPlan = false;
  let hasActual = false;
  let hasPrev = false;
  let overspendCount = 0;

  if (rep.contextualEntries && rep.contextualEntries.length > 0) {
    for (const e of rep.contextualEntries) {
      if (typeof e.plannedTarget === 'number') {
        plannedSum += e.plannedTarget;
        hasPlan = true;
      }
      if (typeof e.actualAchieved === 'number') {
        actualSum += e.actualAchieved;
        hasActual = true;
      }
      if (typeof e.previousPeriodActual === 'number') {
        prevSum += e.previousPeriodActual;
        hasPrev = true;
      }
    }
  } else if (rep.planTargetSnapshot) {
    if (typeof rep.planTargetSnapshot.targetValue === 'number') {
      plannedSum += rep.planTargetSnapshot.targetValue;
      hasPlan = true;
    }
  }

  // Also inspect standardized report line edits / materialized rows conservatively (only LEAF activities to avoid double counting)
  const tpl = templates.find((t) => t.id === rep.templateId);
  if (rep.category === 'A_AG_LAND' && Object.keys(rep.agLandRowEdits || {}).length > 0) {
    const rows = materializeAgLandRows(rep, tpl);
    for (const row of rows) {
      if (row.rowKind !== 'ACTIVITY' && row.rowKind !== 'INDICATOR') continue;
      if (typeof row.monthlyPlan === 'number') {
        plannedSum += row.monthlyPlan;
        hasPlan = true;
      }
      if (typeof row.monthlyActual === 'number') {
        actualSum += row.monthlyActual;
        hasActual = true;
      }
    }
  } else if (rep.category === 'B_CHU_EMPLOYMENT') {
    const rows = materializeChuRows(rep, tpl);
    for (const row of rows) {
      if (row.rowKind !== 'ACTIVITY' && row.rowKind !== 'INDICATOR') continue;
      if (typeof row.combined.periodPlan === 'number') {
        plannedSum += row.combined.periodPlan;
        hasPlan = true;
      }
      if (typeof row.combined.periodActual === 'number') {
        actualSum += row.combined.periodActual;
        hasActual = true;
      }
    }
  } else if (rep.category === 'C_BUDGET_EXPENDITURE') {
    const rows = materializeBudgetRows(rep, tpl);
    for (const row of rows) {
      if (row.rowKind !== 'LINE_ITEM') continue;
      const metrics = computeBudgetLineMetrics(row);
      if (metrics.overspendingFlag) overspendCount += 1;
      if (typeof row.annualBudgetPlan === 'number') {
        plannedSum += row.annualBudgetPlan;
        hasPlan = true;
      }
      if (row.expenditureLedgerAvailable && typeof row.cumulativeActual === 'number') {
        actualSum += row.cumulativeActual;
        hasActual = true;
      }
    }
  }

  return {
    planned: hasPlan ? Number(plannedSum.toFixed(2)) : null,
    actual: hasActual ? Number(actualSum.toFixed(2)) : null,
    previousActual: hasPrev ? Number(prevSum.toFixed(2)) : null,
    overspendCount,
  };
}

export interface ReportingReconciliationInput {
  locations: LocationUnit[];
  organizationUnitId: string;
  enforceStrictLocationScope: boolean;
  reportingPeriods: ReportingPeriod[];
  standardizedReports: StandardizedReportInstance[];
  standardizedTemplates: StandardizedTemplate[];
  reports: Report[];
  o4Reports: O4Report[];
  annualPlans: AnnualPlan[];
  quarterlyPlans: QuarterlyPlan[];
  monthlyPlans: MonthlyPlan[];
  weeklyPlans: WeeklyPlan[];
  plannedActivities: PlannedActivity[];
  performanceIndicators: PerformanceIndicator[];
  evidenceAttachments?: EvidenceAttachmentRecord[];
}

export function buildReportingDashboardReconciliation(
  input: ReportingReconciliationInput,
  currentUser: UserAccount,
  filters?: {
    locationId?: string;
    departmentCode?: string;
    reportingPeriodId?: string;
    reportingTier?: ReportingTier;
  }
): DashboardReportingReconciliation {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const scopeFilterLoc = filters?.locationId && filters.locationId !== 'ALL' ? filters.locationId : undefined;
  const scopeFilterDept =
    filters?.departmentCode && filters.departmentCode !== 'ALL'
      ? filters.departmentCode.trim().toUpperCase()
      : undefined;
  const scopeFilterPeriod =
    filters?.reportingPeriodId && filters.reportingPeriodId !== 'ALL'
      ? filters.reportingPeriodId
      : undefined;
  const scopeFilterTier = filters?.reportingTier;

  // Build descendant set for optional dashboard location filter
  let filterDescendantSet: Set<string> | null = null;
  if (scopeFilterLoc && scopeFilterLoc !== 'loc-oromia') {
    filterDescendantSet = new Set([scopeFilterLoc]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const l of input.locations) {
        if (l.parentId && filterDescendantSet.has(l.parentId) && !filterDescendantSet.has(l.id)) {
          filterDescendantSet.add(l.id);
          changed = true;
        }
      }
    }
  }

  const passesScopeAndFilter = (
    item: {
      id: string;
      locationId: string;
      confidentiality: ConfidentialityTier;
      moduleScope?: ModuleCode | 'ALL';
      departmentCode?: string;
      orgUnitId?: string;
      createdByUserId: string;
      reportingPeriodId?: string;
      reportingTier?: ReportingTier;
    },
    resolvedDeptCode: string
  ): boolean => {
    if (!canReadConfidential(currentUser, item.confidentiality)) return false;
    if (item.moduleScope === 'M15' && !roleProfile.canAccessM15Confidential) return false;
    if (
      !isWithinOrganizationalScope(
        currentUser,
        {
          locationId: item.locationId,
          organizationUnitId: input.organizationUnitId,
          departmentId: resolvedDeptCode,
          orgUnitId: item.orgUnitId || `org-dept-${resolvedDeptCode.toLowerCase()}`,
          createdByUserId: item.createdByUserId,
          entityId: item.id,
        },
        input.locations,
        input.enforceStrictLocationScope
      ).allowed
    ) {
      return false;
    }
    if (filterDescendantSet && !filterDescendantSet.has(item.locationId)) return false;
    if (scopeFilterDept && resolvedDeptCode.toUpperCase() !== scopeFilterDept) return false;
    if (scopeFilterPeriod && item.reportingPeriodId !== scopeFilterPeriod) return false;
    if (scopeFilterTier && item.reportingTier && item.reportingTier !== scopeFilterTier) return false;
    return true;
  };

  const scopedStd = input.standardizedReports.filter((r) =>
    passesScopeAndFilter(
      {
        id: r.id,
        locationId: r.locationId,
        confidentiality: r.confidentiality,
        departmentCode: r.departmentCode,
        orgUnitId: r.orgUnitId,
        createdByUserId: r.createdByUserId,
        reportingPeriodId: r.reportingPeriodId,
        reportingTier: r.reportingTier,
      },
      resolveDepartmentForStandardizedReport(r)
    )
  );

  const scopedInst = input.reports.filter((r) =>
    passesScopeAndFilter(
      {
        id: r.id,
        locationId: r.locationId,
        confidentiality: r.confidentiality,
        moduleScope: r.moduleScope,
        departmentCode: r.departmentCode,
        orgUnitId: r.orgUnitId,
        createdByUserId: r.createdByUserId,
        reportingPeriodId: r.reportingPeriodId,
        reportingTier: r.reportingTier,
      },
      resolveDepartmentForInstitutionalReport(r)
    )
  );

  const scopedO4 = input.o4Reports.filter((r) =>
    passesScopeAndFilter(
      {
        id: r.id,
        locationId: r.locationId,
        confidentiality: r.confidentiality,
        departmentCode: r.departmentCode,
        orgUnitId: r.orgUnitId,
        createdByUserId: r.createdByUserId,
        reportingPeriodId: r.reportingPeriodId,
        reportingTier: r.reportingTier,
      },
      resolveDepartmentForInstitutionalReport(r)
    )
  );

  const deptMap = new Map<
    string,
    {
      cfg: DepartmentReportingConfig;
      totalReports: number;
      validatedReports: number;
      draftOrReturned: number;
      plannedSum: number;
      actualSum: number;
      hasPlanned: boolean;
      hasActual: boolean;
      qualityScores: number[];
      evidenceVerifiedCount: number;
      evidenceAttachedCount: number;
    }
  >();

  for (const cfg of DEPARTMENT_REPORTING_CONFIGS) {
    deptMap.set(cfg.code, {
      cfg,
      totalReports: 0,
      validatedReports: 0,
      draftOrReturned: 0,
      plannedSum: 0,
      actualSum: 0,
      hasPlanned: false,
      hasActual: false,
      qualityScores: [],
      evidenceVerifiedCount: 0,
      evidenceAttachedCount: 0,
    });
  }

  let validatedReportsCount = 0;
  let pendingReviewReportsCount = 0;
  let returnedReportsCount = 0;
  let totalAttachmentsLinked = 0;
  let checksumVerifiedAttachments = 0;
  let reportsWithEvidence = 0;
  let reviewerVerifiedReports = 0;
  let blockedQualityReportsCount = 0;
  const allQualityScores: number[] = [];
  const exceptions: DashboardReportingReconciliation['exceptions'] = [];

  // Period comparison accumulators
  const periodTotals = new Map<string, { label: string; actual: number; count: number }>();

  for (const rep of scopedStd) {
    const deptCode = resolveDepartmentForStandardizedReport(rep);
    const bucket = deptMap.get(deptCode)!;
    bucket.totalReports += 1;

    const isValidated = VALIDATED_STATUSES.has(rep.status);
    if (isValidated) {
      validatedReportsCount += 1;
      bucket.validatedReports += 1;
    } else if (rep.status === 'RETURNED_FOR_CORRECTION') {
      returnedReportsCount += 1;
      bucket.draftOrReturned += 1;
    } else if (rep.status === 'DRAFT' || rep.status === 'INCOMPLETE_DRAFT') {
      bucket.draftOrReturned += 1;
    } else {
      pendingReviewReportsCount += 1;
    }

    const ev = evaluateReportEvidenceCompleteness(rep, input.evidenceAttachments);
    if (ev.attachedEvidenceCount > 0) {
      reportsWithEvidence += 1;
      bucket.evidenceAttachedCount += 1;
    }
    totalAttachmentsLinked += ev.attachedEvidenceCount;
    checksumVerifiedAttachments += ev.checksumVerifiedCount;
    if (ev.resultsVerifiedByReviewer && ev.checksumVerifiedCount > 0) {
      reviewerVerifiedReports += 1;
      bucket.evidenceVerifiedCount += 1;
    }

    if (rep.lastIntegrityAudit && typeof rep.lastIntegrityAudit.score === 'number') {
      bucket.qualityScores.push(rep.lastIntegrityAudit.score);
      allQualityScores.push(rep.lastIntegrityAudit.score);
      if (rep.lastIntegrityAudit.errorCount > 0) {
        blockedQualityReportsCount += 1;
        exceptions.push({
          severity: 'ERROR',
          code: 'QUALITY_GATE_ERRORS',
          entityId: rep.id,
          message: `${rep.reportCode}: ${rep.lastIntegrityAudit.errorCount} critical integrity error(s) (${rep.lastIntegrityAudit.score}/100).`,
        });
      }
    }

    if (isValidated) {
      const m = extractValidatedMetricsFromStandardizedReport(rep, input.standardizedTemplates);
      if (m.planned !== null) {
        bucket.plannedSum += m.planned;
        bucket.hasPlanned = true;
      }
      if (m.actual !== null) {
        bucket.actualSum += m.actual;
        bucket.hasActual = true;
        const prevB = periodTotals.get(rep.reportingPeriodId) || {
          label: rep.header?.reportingMonth || rep.reportingPeriodId,
          actual: 0,
          count: 0,
        };
        prevB.actual += m.actual;
        prevB.count += 1;
        periodTotals.set(rep.reportingPeriodId, prevB);
      }
      if (m.overspendCount > 0) {
        exceptions.push({
          severity: 'WARNING',
          code: 'BUDGET_OVERSPENDING',
          entityId: rep.id,
          message: `${rep.reportCode}: ${m.overspendCount} budget line(s) exceed annual allocation.`,
        });
      }
    }
  }

  for (const rep of scopedInst) {
    const deptCode = resolveDepartmentForInstitutionalReport(rep);
    const bucket = deptMap.get(deptCode)!;
    bucket.totalReports += 1;
    const isValidated = VALIDATED_STATUSES.has(rep.status);
    if (isValidated) {
      validatedReportsCount += 1;
      bucket.validatedReports += 1;
    } else if (rep.status === 'RETURNED_FOR_CORRECTION') {
      returnedReportsCount += 1;
      bucket.draftOrReturned += 1;
    } else if (rep.status === 'DRAFT' || rep.status === 'INCOMPLETE_DRAFT') {
      bucket.draftOrReturned += 1;
    } else {
      pendingReviewReportsCount += 1;
    }

    const ev = evaluateReportEvidenceCompleteness(rep, input.evidenceAttachments);
    if (ev.attachedEvidenceCount > 0) {
      reportsWithEvidence += 1;
      bucket.evidenceAttachedCount += 1;
    }
    totalAttachmentsLinked += ev.attachedEvidenceCount;
    checksumVerifiedAttachments += ev.checksumVerifiedCount;
    if (ev.resultsVerifiedByReviewer && ev.checksumVerifiedCount > 0) {
      reviewerVerifiedReports += 1;
      bucket.evidenceVerifiedCount += 1;
    }
    if (isValidated && rep.dataSummarySnapshot) {
      if (typeof rep.dataSummarySnapshot.totalBudgetEtb === 'number') {
        bucket.plannedSum += rep.dataSummarySnapshot.totalBudgetEtb;
        bucket.hasPlanned = true;
      }
      if (typeof rep.dataSummarySnapshot.totalActualEtb === 'number') {
        bucket.actualSum += rep.dataSummarySnapshot.totalActualEtb;
        bucket.hasActual = true;
      }
    }
  }

  for (const rep of scopedO4) {
    const deptCode = resolveDepartmentForInstitutionalReport(rep);
    const bucket = deptMap.get(deptCode)!;
    bucket.totalReports += 1;
    const isValidated = VALIDATED_STATUSES.has(rep.status);
    if (isValidated) {
      validatedReportsCount += 1;
      bucket.validatedReports += 1;
    } else if (rep.status === 'RETURNED_FOR_CORRECTION') {
      returnedReportsCount += 1;
      bucket.draftOrReturned += 1;
    } else if (rep.status === 'DRAFT' || rep.status === 'INCOMPLETE_DRAFT') {
      bucket.draftOrReturned += 1;
    } else {
      pendingReviewReportsCount += 1;
    }
    const ev = evaluateReportEvidenceCompleteness(rep, input.evidenceAttachments);
    if (ev.attachedEvidenceCount > 0) {
      reportsWithEvidence += 1;
      bucket.evidenceAttachedCount += 1;
    }
    totalAttachmentsLinked += ev.attachedEvidenceCount;
    checksumVerifiedAttachments += ev.checksumVerifiedCount;
    if (ev.resultsVerifiedByReviewer && ev.checksumVerifiedCount > 0) {
      reviewerVerifiedReports += 1;
      bucket.evidenceVerifiedCount += 1;
    }
  }

  // Pull validated performance indicators + approved plans if department doesn't yet have contextual standardized report numbers
  for (const ind of input.performanceIndicators) {
    if (ind.module === 'M15' && !roleProfile.canAccessM15Confidential) continue;
    if (filterDescendantSet && !filterDescendantSet.has(ind.locationId)) continue;
    if (ind.status !== 'VERIFIED' && ind.status !== 'APPROVED') continue;
    const deptCfg = getDepartmentReportingConfig(ind.department) ||
      DEPARTMENT_REPORTING_CONFIGS.find((d) => d.allowedModules.includes(ind.module));
    if (!deptCfg) continue;
    if (scopeFilterDept && deptCfg.code !== scopeFilterDept) continue;
    const bucket = deptMap.get(deptCfg.code)!;
    if (typeof ind.target === 'number') {
      bucket.plannedSum += ind.target;
      bucket.hasPlanned = true;
    }
    if (typeof ind.actual === 'number') {
      bucket.actualSum += ind.actual;
      bucket.hasActual = true;
    }
  }

  const departmentalPerformance: DepartmentalPerformanceSummaryDto[] = [];
  let grandPlanned = 0;
  let grandActual = 0;
  let hasGrandPlanned = false;
  let hasGrandActual = false;

  for (const bucket of deptMap.values()) {
    if (scopeFilterDept && bucket.cfg.code !== scopeFilterDept) continue;
    const planned = bucket.hasPlanned ? Number(bucket.plannedSum.toFixed(2)) : null;
    const actual = bucket.hasActual ? Number(bucket.actualSum.toFixed(2)) : null;
    if (planned !== null) {
      grandPlanned += planned;
      hasGrandPlanned = true;
    }
    if (actual !== null) {
      grandActual += actual;
      hasGrandActual = true;
    }
    const pct = computeSafePercentage(actual, planned, 'Department Actual / Target × 100', 1, true);
    departmentalPerformance.push({
      departmentCode: bucket.cfg.code,
      departmentName: bucket.cfg.name,
      canonicalActivitiesCount: bucket.cfg.canonicalActivitiesCount,
      unresolvedUnitsCount: bucket.cfg.unitsRequiringConfirmation,
      totalReports: bucket.totalReports,
      validatedReportsCount: bucket.validatedReports,
      draftOrReturnedReportsCount: bucket.draftOrReturned,
      totalPlannedTarget: planned,
      totalValidatedActual: actual,
      achievementPct: pct.value,
      variance: planned !== null && actual !== null ? Number((actual - planned).toFixed(2)) : null,
      meanDataQualityScore:
        bucket.qualityScores.length > 0
          ? Math.round(bucket.qualityScores.reduce((s, v) => s + v, 0) / bucket.qualityScores.length)
          : null,
      evidenceVerifiedCount: bucket.evidenceVerifiedCount,
      evidenceAttachedCount: bucket.evidenceAttachedCount,
    });
  }

  // Missing Reports detection against OPEN / GRACE_PERIOD cycles for departments with approved operational plans
  const missingReports: MissingReportGapDto[] = [];
  const activePeriods = input.reportingPeriods.filter(
    (p) => (p.status === 'OPEN' || p.status === 'GRACE_PERIOD') && (!scopeFilterPeriod || p.id === scopeFilterPeriod)
  );
  const deptsWithActivePlans = new Set<string>();
  for (const p of [...input.annualPlans, ...input.quarterlyPlans, ...input.monthlyPlans, ...input.weeklyPlans]) {
    if (!ELIGIBLE_REPORTING_PLAN_STATUSES.has(p.status)) continue;
    const cfg = getDepartmentReportingConfig(p.departmentCode || p.department);
    if (cfg) deptsWithActivePlans.add(cfg.code);
  }
  if (deptsWithActivePlans.size === 0) {
    deptsWithActivePlans.add('D01');
  }

  for (const period of activePeriods) {
    for (const deptCode of deptsWithActivePlans) {
      if (scopeFilterDept && deptCode !== scopeFilterDept) continue;
      const cfg = getDepartmentReportingConfig(deptCode)!;
      const hasSubmission =
        scopedStd.some(
          (r) =>
            resolveDepartmentForStandardizedReport(r) === deptCode &&
            r.reportingPeriodId === period.id &&
            r.status !== 'DRAFT'
        ) ||
        scopedInst.some(
          (r) =>
            resolveDepartmentForInstitutionalReport(r) === deptCode &&
            r.reportingPeriodId === period.id &&
            r.status !== 'DRAFT'
        );
      if (!hasSubmission) {
        missingReports.push({
          reportingPeriodId: period.id,
          periodCode: period.periodCode,
          periodLabel: period.label,
          frequency: period.frequency,
          periodStatus: period.status,
          submissionDeadline: period.submissionDeadline,
          departmentCode: deptCode,
          departmentName: cfg.name,
          reason: `No submitted/validated report for ${period.periodCode} (${period.status}; deadline ${period.submissionDeadline}).`,
        });
      }
    }
  }

  const overallTargetTotal = hasGrandPlanned ? Number(grandPlanned.toFixed(2)) : null;
  const overallActualTotal = hasGrandActual ? Number(grandActual.toFixed(2)) : null;
  const overallPct = computeSafePercentage(
    overallActualTotal,
    overallTargetTotal,
    'Validated Actual / Target Total × 100',
    1,
    true
  );

  // Period comparison sorted chronologically using fiscal period end/start dates when available
  const periodMetaMap = new Map(input.reportingPeriods.map((p) => [p.id, p]));
  const periodList = Array.from(periodTotals.entries()).sort((a, b) => {
    const pa = periodMetaMap.get(a[0]);
    const pb = periodMetaMap.get(b[0]);
    const dateA = pa?.endDate || pa?.startDate || a[0];
    const dateB = pb?.endDate || pb?.startDate || b[0];
    return dateB.localeCompare(dateA);
  });
  const currentPeriodEntry = periodList[0];
  const previousPeriodEntry = periodList[1];
  const periodComp = compareReportingPeriods(
    currentPeriodEntry ? Number(currentPeriodEntry[1].actual.toFixed(2)) : null,
    previousPeriodEntry ? Number(previousPeriodEntry[1].actual.toFixed(2)) : null,
    currentPeriodEntry?.[1].label || 'Current Cycle',
    previousPeriodEntry?.[1].label || 'Prior Cycle'
  );
  const currActual = periodComp.currentActual;
  const prevActual = periodComp.previousActual;
  const deltaAbsolute = periodComp.deltaAbsolute;
  const deltaPct = periodComp.deltaPct;

  const totalReportsCount = scopedStd.length + scopedInst.length + scopedO4.length;

  return {
    generatedAt: Date.now(),
    scopeUserId: currentUser.id,
    scopeLocationId: scopeFilterLoc || currentUser.assignedLocationId,
    scopeRole: currentUser.roleCode,
    filterDepartmentCode: scopeFilterDept || null,
    filterReportingPeriodId: scopeFilterPeriod || null,
    filterReportingTier: scopeFilterTier || null,
    validatedReportsCount,
    totalReportsCount,
    pendingReviewReportsCount,
    returnedReportsCount,
    overallAchievementPct: overallPct.value,
    overallTargetTotal,
    overallActualTotal,
    overallVariance:
      overallTargetTotal !== null && overallActualTotal !== null
        ? Number((overallActualTotal - overallTargetTotal).toFixed(2))
        : null,
    periodComparison: {
      currentPeriodLabel: currentPeriodEntry?.[1].label || 'Current Cycle',
      previousPeriodLabel: previousPeriodEntry?.[1].label || 'Prior Cycle',
      currentValidatedActual: currActual,
      previousValidatedActual: prevActual,
      deltaAbsolute,
      deltaPct,
    },
    evidenceSummary: {
      reportsWithEvidence,
      totalAttachmentsLinked,
      checksumVerifiedAttachments,
      reviewerVerifiedReports,
      completenessPct:
        totalReportsCount > 0 ? Math.round((reportsWithEvidence / totalReportsCount) * 100) : null,
    },
    meanDataQualityScore:
      allQualityScores.length > 0
        ? Math.round(allQualityScores.reduce((s, v) => s + v, 0) / allQualityScores.length)
        : null,
    blockedQualityReportsCount,
    missingReportsCount: missingReports.length,
    missingReports: missingReports.slice(0, 24),
    departmentalPerformance,
    exceptions: exceptions.slice(0, 20),
  };
}

// ==================== 8. UNIFIED ENGINE RE-EXPORTS (SINGLE AUTHORITATIVE ENTRY POINT) ====================

export {
  APPROVED_BASELINE_DEPARTMENTS,
  APPROVED_CANONICAL_ACTIVITIES,
  APPROVED_DEPARTMENTS_18,
  buildBudgetDistributionSeries,
  buildChuEmploymentChartData,
  buildMonthlyProgressSeries,
  checkDuplicateSubmissionConflict,
  computeAgLandRowMetrics,
  computeBudgetLineMetrics,
  computeChuCombinedFromTracks,
  computeChuTrackMetrics,
  computeMeanDataQualityScore,
  computeSafePercentage,
  deduplicateChuBeneficiaries,
  evaluateReportIntegrity,
  getSeededBudgetRows,
  getSeededChuRows,
  getSeededUnkaaRows,
  materializeAgLandRows,
  materializeBudgetRows,
  materializeChuRows,
  resolveEthiopianPeriodBoundaries,
  runAgLandDataQualityAndReconciliation,
  runBackgroundIntegritySweep,
  runBudgetDataQualityAndReconciliation,
  runChuDataQualityAndReconciliation,
  summarizeBudgetReport,
  syncAgLandRowsFromBqquModules,
};
export type { StrategicPlan };
