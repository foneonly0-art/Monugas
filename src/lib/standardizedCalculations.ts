import type {
  CentralAppState,
  ModuleCode,
  ReportingPeriod,
  UserAccount,
} from '../types/bqqu';
import type {
  AgLandActivityRow,
  BackgroundIntegritySweepResult,
  BudgetLineRow,
  ChuActivityRow,
  ChuTrackMetrics,
  DataQualityIssue,
  FormulaDenominatorMode,
  FormulaRuleConfig,
  ModuleIntegrationMapping,
  ReconciliationCheckResult,
  ReportIntegrityAudit,
  ReportIntegrityGuidanceItem,
  StandardizedReportCategory,
  StandardizedReportInstance,
  StandardizedTemplate,
  StandardizedTemplateVersion,
} from '../types/standardizedReporting';
import {
  BUDGET_CATEGORY_LABELS,
  CHU_SECTION_GROUPS,
  DEFAULT_FORMULA_RULE,
  ETHIOPIAN_MONTHS,
  FUNCTIONAL_CATEGORY_LABELS,
  getSeededBudgetRows,
  getSeededChuRows,
  getSeededUnkaaRows,
} from '../data/standardizedWorkbookSeed.ts';
import {
  canAccessModule,
  canReadConfidential,
  filterReadableIndicators,
  filterReadablePerformanceIndicators,
  filterReadableRecords,
} from './permissions.ts';

// ==================== 1. PERCENTAGE & FORMULA ENGINE (§3.3) ====================

export interface ComputedPercentageResult {
  value: number | null;
  display: string;
  formulaUsed: string;
  numerator: number | null;
  denominator: number | null;
  exceedsTarget: boolean;
  status: 'OK' | 'EXCEEDS_TARGET' | 'ZERO_DENOMINATOR' | 'MISSING_DATA';
}

export function computeSafePercentage(
  numerator: number | null | undefined,
  denominator: number | null | undefined,
  formulaUsed: string,
  precision = 1,
  flagExceeds = true
): ComputedPercentageResult {
  if (numerator === null || numerator === undefined || Number.isNaN(numerator)) {
    return {
      value: null,
      display: 'N/A',
      formulaUsed,
      numerator: null,
      denominator: denominator ?? null,
      exceedsTarget: false,
      status: 'MISSING_DATA',
    };
  }
  if (
    denominator === null ||
    denominator === undefined ||
    Number.isNaN(denominator) ||
    denominator === 0
  ) {
    return {
      value: null,
      display: 'N/A',
      formulaUsed,
      numerator,
      denominator: denominator ?? null,
      exceedsTarget: false,
      status: denominator === 0 ? 'ZERO_DENOMINATOR' : 'MISSING_DATA',
    };
  }
  const raw = (numerator / denominator) * 100;
  const rounded = Number(raw.toFixed(precision));
  const exceeds = flagExceeds && rounded > 100;
  return {
    value: rounded,
    display: `${rounded.toFixed(precision)}%`,
    formulaUsed,
    numerator,
    denominator,
    exceedsTarget: exceeds,
    status: exceeds ? 'EXCEEDS_TARGET' : 'OK',
  };
}

export interface ComputedAgLandRowMetrics {
  monthlyPct: ComputedPercentageResult;
  quarterlyPct: ComputedPercentageResult;
  cumulativePct: ComputedPercentageResult;
  annualPct: ComputedPercentageResult;
}

export function resolveFormulaDenominator(
  mode: FormulaDenominatorMode,
  currentPlan: number | null,
  annualPlan: number | null
): number | null {
  if (mode === 'ANNUAL_PLAN') return annualPlan;
  return currentPlan;
}

export function computeAgLandRowMetrics(
  row: AgLandActivityRow,
  reportRule: FormulaRuleConfig = DEFAULT_FORMULA_RULE
): ComputedAgLandRowMetrics {
  const rule: FormulaRuleConfig = {
    ...reportRule,
    ...(row.formulaRule || {}),
  };
  const precision = rule.decimalPrecision ?? 1;
  const flagExceeds = rule.flagExceedsTarget ?? true;

  const monthlyDenom = resolveFormulaDenominator(
    rule.monthlyMode,
    row.monthlyPlan,
    row.annualPlan
  );
  const quarterlyDenom = resolveFormulaDenominator(
    rule.quarterlyMode,
    row.quarterlyPlan,
    row.annualPlan
  );
  const cumulativeDenom = resolveFormulaDenominator(
    rule.cumulativeMode,
    row.cumulativePlan,
    row.annualPlan
  );
  const annualDenom =
    rule.annualMode === 'CURRENT_PLAN' ? row.cumulativePlan : row.annualPlan;

  return {
    monthlyPct: computeSafePercentage(
      row.monthlyActual,
      monthlyDenom,
      `Monthly Actual / ${rule.monthlyMode === 'ANNUAL_PLAN' ? 'Annual Plan' : 'Monthly Plan'} × 100`,
      precision,
      flagExceeds
    ),
    quarterlyPct: computeSafePercentage(
      row.quarterlyActual,
      quarterlyDenom,
      `Quarterly Actual / ${rule.quarterlyMode === 'ANNUAL_PLAN' ? 'Annual Plan' : 'Quarterly Plan'} × 100`,
      precision,
      flagExceeds
    ),
    cumulativePct: computeSafePercentage(
      row.cumulativeActual,
      cumulativeDenom,
      `Cumulative Actual / ${rule.cumulativeMode === 'ANNUAL_PLAN' ? 'Annual Plan' : 'Cumulative Plan'} × 100`,
      precision,
      flagExceeds
    ),
    annualPct: computeSafePercentage(
      row.cumulativeActual,
      annualDenom,
      `Cumulative Actual / Annual Plan × 100`,
      precision,
      flagExceeds
    ),
  };
}

// ==================== 2. MATERIALIZE TEMPLATE + REPORT ROWS ====================

export function getActiveTemplateVersion(
  template: StandardizedTemplate | undefined,
  versionNumber?: number
): StandardizedTemplateVersion | undefined {
  if (!template) return undefined;
  const targetVer = versionNumber ?? template.currentVersion;
  return (
    template.versions.find((v) => v.versionNumber === targetVer) ||
    template.versions[template.versions.length - 1]
  );
}

export function materializeAgLandRows(
  report: StandardizedReportInstance,
  template?: StandardizedTemplate
): AgLandActivityRow[] {
  const tplVer = getActiveTemplateVersion(template, report.templateVersion);
  const retiredSet = new Set([
    ...(report.frozenVersionMetadata?.retiredRowIds || []),
    ...(tplVer?.retiredRowIds || []),
  ]);

  const baseKey =
    report.frozenVersionMetadata?.baseCatalogKey ||
    template?.baseCatalogKey ||
    'UNKAA_2018_V1';

  const baseRows =
    baseKey === 'UNKAA_2018_V1'
      ? getSeededUnkaaRows()
      : [];

  const templateAdded = tplVer?.addedAgLandRows || [];
  const tplOverrides = tplVer?.rowOverrides || {};
  const merged: AgLandActivityRow[] = [];

  for (const row of [...baseRows, ...templateAdded, ...report.agLandCustomRows]) {
    if (retiredSet.has(row.id)) continue;
    const tOv = tplOverrides[row.id];
    const rOv = report.agLandRowEdits[row.id];
    if (tOv || rOv) {
      merged.push({
        ...row,
        ...(tOv || {}),
        ...(rOv || {}),
      });
    } else {
      merged.push(row);
    }
  }

  return merged.sort((a, b) => a.sortOrder - b.sortOrder);
}

export function materializeChuRows(
  report: StandardizedReportInstance,
  template?: StandardizedTemplate
): ChuActivityRow[] {
  const tplVer = getActiveTemplateVersion(template, report.templateVersion);
  const retiredSet = new Set([
    ...(report.frozenVersionMetadata?.retiredRowIds || []),
    ...(tplVer?.retiredRowIds || []),
  ]);
  const baseKey =
    report.frozenVersionMetadata?.baseCatalogKey ||
    template?.baseCatalogKey ||
    'CHU_2018_V1';

  const baseRows = baseKey === 'CHU_2018_V1' ? getSeededChuRows() : [];
  const tplOverrides = tplVer?.rowOverrides || {};
  const all = [...baseRows, ...(tplVer?.addedChuRows || []), ...report.chuCustomRows];

  return all
    .filter((r) => !retiredSet.has(r.id))
    .map((r) => {
      const tOv = tplOverrides[r.id] as Partial<ChuActivityRow> | undefined;
      const edit = report.chuRowEdits[r.id];
      return tOv || edit ? { ...r, ...(tOv || {}), ...(edit || {}) } : r;
    })
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export function materializeBudgetRows(
  report: StandardizedReportInstance,
  template?: StandardizedTemplate
): BudgetLineRow[] {
  const tplVer = getActiveTemplateVersion(template, report.templateVersion);
  const retiredSet = new Set([
    ...(report.frozenVersionMetadata?.retiredRowIds || []),
    ...(tplVer?.retiredRowIds || []),
  ]);
  const baseKey =
    report.frozenVersionMetadata?.baseCatalogKey ||
    template?.baseCatalogKey ||
    'BUDGET_2018_V1';

  const baseRows = baseKey === 'BUDGET_2018_V1' ? getSeededBudgetRows() : [];
  const tplOverrides = tplVer?.rowOverrides || {};
  const all = [...baseRows, ...(tplVer?.addedBudgetRows || []), ...report.budgetCustomRows];

  return all
    .filter((r) => !retiredSet.has(r.id))
    .map((r) => {
      const tOv = tplOverrides[r.id] as Partial<BudgetLineRow> | undefined;
      const edit = report.budgetRowEdits[r.id];
      return tOv || edit ? { ...r, ...(tOv || {}), ...(edit || {}) } : r;
    })
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

// ==================== 3. CHU CALCULATIONS & DEDUPLICATION (§5.3-5.4) ====================

export interface ComputedChuTrack {
  periodPct: ComputedPercentageResult;
  cumulativePct: ComputedPercentageResult;
  annualPct: ComputedPercentageResult;
  ageGroupSum: number | null;
}

export function computeChuTrackMetrics(
  track: ChuTrackMetrics,
  label: string,
  precision = 1
): ComputedChuTrack {
  const ageVals = [track.age15_17, track.age18_34, track.age35_59, track.age60_64].filter(
    (v): v is number => v !== null && !Number.isNaN(v)
  );
  const ageGroupSum =
    ageVals.length > 0 ? ageVals.reduce((acc, v) => acc + v, 0) : null;

  return {
    periodPct: computeSafePercentage(
      track.periodActual,
      track.periodPlan,
      `${label} Period Actual / Period Plan × 100`,
      precision
    ),
    cumulativePct: computeSafePercentage(
      track.cumulativeActual,
      track.cumulativePlan,
      `${label} Cumulative Actual / Cumulative Plan × 100`,
      precision
    ),
    annualPct: computeSafePercentage(
      track.cumulativeActual,
      track.annualPlan,
      `${label} Cumulative Actual / Annual Plan × 100`,
      precision
    ),
    ageGroupSum,
  };
}

export function computeChuCombinedFromTracks(
  perm: ChuTrackMetrics,
  temp: ChuTrackMetrics
): ChuTrackMetrics {
  const sumOpt = (a: number | null, b: number | null): number | null => {
    if (a === null && b === null) return null;
    return (a ?? 0) + (b ?? 0);
  };
  return {
    annualPlan: sumOpt(perm.annualPlan, temp.annualPlan),
    periodPlan: sumOpt(perm.periodPlan, temp.periodPlan),
    periodActual: sumOpt(perm.periodActual, temp.periodActual),
    cumulativePlan: sumOpt(perm.cumulativePlan, temp.cumulativePlan),
    cumulativeActual: sumOpt(perm.cumulativeActual, temp.cumulativeActual),
    age15_17: sumOpt(perm.age15_17, temp.age15_17),
    age18_34: sumOpt(perm.age18_34, temp.age18_34),
    age35_59: sumOpt(perm.age35_59, temp.age35_59),
    age60_64: sumOpt(perm.age60_64, temp.age60_64),
  };
}

export function deduplicateChuBeneficiaries(rows: ChuActivityRow[]): {
  verifiedUniqueIdsCount: number;
  aggregateRowsCount: number;
  duplicateIdsDetected: string[];
  label: string;
} {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  let aggregateRowsCount = 0;

  for (const r of rows) {
    if (r.deduplicationMode === 'UNIQUE_BENEFICIARY_ID' && r.uniqueBeneficiaryIds?.length) {
      for (const bid of r.uniqueBeneficiaryIds) {
        if (seen.has(bid)) {
          duplicates.add(bid);
        } else {
          seen.add(bid);
        }
      }
    } else if (
      r.rowKind === 'INDICATOR' &&
      (r.combined.cumulativeActual ?? 0) > 0
    ) {
      aggregateRowsCount += 1;
    }
  }

  return {
    verifiedUniqueIdsCount: seen.size,
    aggregateRowsCount,
    duplicateIdsDetected: Array.from(duplicates),
    label:
      seen.size > 0
        ? `${seen.size} Verified Unique Beneficiaries (${aggregateRowsCount} aggregate rows unverified)`
        : 'Aggregate Count Only (No Unique Beneficiary IDs Supplied)',
  };
}

// ==================== 4. BUDGET CALCULATION ENGINE (§6.3) ====================

export interface ComputedBudgetMetrics {
  annualUtilizationPct: ComputedPercentageResult;
  periodExecutionPct: ComputedPercentageResult;
  variance: number | null;
  remainingAnnualAllocation: number | null;
  overspendingFlag: boolean;
}

export function computeBudgetLineMetrics(
  row: BudgetLineRow,
  precision = 1
): ComputedBudgetMetrics {
  const hasActual = row.expenditureLedgerAvailable && row.cumulativeActual !== null;
  const annualUtilizationPct = hasActual
    ? computeSafePercentage(
        row.cumulativeActual,
        row.annualBudgetPlan,
        'Cumulative Actual Expenditure / Annual Budget Plan × 100',
        precision
      )
    : computeSafePercentage(
        null,
        row.annualBudgetPlan,
        'Cumulative Actual Expenditure / Annual Budget Plan × 100',
        precision
      );

  const periodExecutionPct =
    row.expenditureLedgerAvailable && row.periodActual !== null
      ? computeSafePercentage(
          row.periodActual,
          row.periodPlan,
          'Period Actual / Period Plan × 100',
          precision
        )
      : computeSafePercentage(null, row.periodPlan, 'Period Actual / Period Plan × 100', precision);

  const variance =
    hasActual && row.cumulativePlan !== null && row.cumulativeActual !== null
      ? Number((row.cumulativePlan - row.cumulativeActual).toFixed(2))
      : null;

  const remainingAnnualAllocation =
    hasActual && row.annualBudgetPlan !== null && row.cumulativeActual !== null
      ? Number((row.annualBudgetPlan - row.cumulativeActual).toFixed(2))
      : null;

  const overspendingFlag =
    remainingAnnualAllocation !== null && remainingAnnualAllocation < 0;

  return {
    annualUtilizationPct,
    periodExecutionPct,
    variance,
    remainingAnnualAllocation,
    overspendingFlag,
  };
}

export function summarizeBudgetReport(rows: BudgetLineRow[]) {
  const lineItems = rows.filter((r) => r.rowKind === 'LINE_ITEM' && !r.retired);
  let totalAnnualPlan = 0;
  let totalApproved = 0;
  let totalCommitted = 0;
  let totalPeriodPlan = 0;
  let totalPeriodActual = 0;
  let totalCumPlan = 0;
  let totalCumActual = 0;
  let anyPlan = false;
  let anyApproved = false;
  let anyCommitted = false;
  let anyLedger = false;
  let overspendingLines = 0;

  for (const r of lineItems) {
    if (r.annualBudgetPlan !== null) {
      totalAnnualPlan += r.annualBudgetPlan;
      anyPlan = true;
    }
    if (r.approvedAllocation !== null) {
      totalApproved += r.approvedAllocation;
      anyApproved = true;
    }
    if (r.commitmentAmount !== null) {
      totalCommitted += r.commitmentAmount;
      anyCommitted = true;
    }
    if (r.periodPlan !== null) totalPeriodPlan += r.periodPlan;
    if (r.cumulativePlan !== null) totalCumPlan += r.cumulativePlan;
    if (r.expenditureLedgerAvailable) {
      if (r.periodActual !== null) {
        totalPeriodActual += r.periodActual;
        anyLedger = true;
      }
      if (r.cumulativeActual !== null) {
        totalCumActual += r.cumulativeActual;
        anyLedger = true;
      }
    }
    const m = computeBudgetLineMetrics(r);
    if (m.overspendingFlag) overspendingLines += 1;
  }

  return {
    lineCount: lineItems.length,
    totalAnnualPlan: anyPlan ? totalAnnualPlan : null,
    totalApproved: anyApproved ? totalApproved : null,
    totalCommitted: anyCommitted ? totalCommitted : null,
    totalPeriodPlan: anyPlan ? totalPeriodPlan : null,
    totalPeriodActual: anyLedger ? totalPeriodActual : null,
    totalCumPlan: anyPlan ? totalCumPlan : null,
    totalCumActual: anyLedger ? totalCumActual : null,
    utilizationPct: computeSafePercentage(
      anyLedger ? totalCumActual : null,
      anyPlan ? totalAnnualPlan : null,
      'Total Cumulative Actual / Total Annual Plan × 100'
    ),
    remainingBalance:
      anyPlan && anyLedger ? Number((totalAnnualPlan - totalCumActual).toFixed(2)) : null,
    overspendingLines,
    expenditureLedgerAvailable: anyLedger,
  };
}

// ==================== 5. DATA QUALITY & RECONCILIATION ENGINE (§12) ====================

export function runAgLandDataQualityAndReconciliation(
  rows: AgLandActivityRow[],
  report: StandardizedReportInstance,
  state?: CentralAppState
): {
  issues: DataQualityIssue[];
  reconciliations: ReconciliationCheckResult[];
} {
  const issues: DataQualityIssue[] = [];
  const reconciliations: ReconciliationCheckResult[] = [];
  const seenKeyMap = new Map<string, number>();

  // Valid location check
  if (state) {
    const locExists = state.locations.some((l) => l.id === report.locationId);
    if (!locExists) {
      issues.push({
        id: 'dq-geo-invalid',
        severity: 'ERROR',
        category: 'INVALID_GEOGRAPHY',
        reportCategory: 'A_AG_LAND',
        rowId: 'HEADER',
        rowCode: 'GEO',
        rowLabel: report.header.woredaName || report.locationId,
        message: `Assigned locationId "${report.locationId}" does not match any verified Oromia geographic unit.`,
      });
    }
    const perExists = state.reportingPeriods.some((p) => p.id === report.reportingPeriodId);
    if (!perExists && !report.reportingPeriodId.startsWith('per-')) {
      issues.push({
        id: 'dq-period-invalid',
        severity: 'WARNING',
        category: 'INVALID_PERIOD',
        reportCategory: 'A_AG_LAND',
        rowId: 'HEADER',
        rowCode: 'PERIOD',
        rowLabel: report.header.reportingMonth,
        message: `Reporting period "${report.reportingPeriodId}" is not registered in the fiscal calendar.`,
      });
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.retired) continue;

    const isMeasureRow =
      row.rowKind === 'ACTIVITY' ||
      row.rowKind === 'INDICATOR' ||
      row.rowKind === 'DISAGGREGATION' ||
      row.rowKind === 'SUBTOTAL';

    if (isMeasureRow) {
      const hasAnyValue =
        row.annualPlan !== null ||
        row.monthlyPlan !== null ||
        row.monthlyActual !== null ||
        row.quarterlyPlan !== null ||
        row.quarterlyActual !== null ||
        row.cumulativePlan !== null ||
        row.cumulativeActual !== null;

      if (hasAnyValue && row.annualPlan === null) {
        issues.push({
          id: `dq-ann-${row.id}`,
          severity: 'WARNING',
          category: 'MISSING_ANNUAL_TARGET',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: 'Annual plan target (Karoora Bara) is missing while period values exist.',
        });
      }
      if (hasAnyValue && !row.unitNormalized) {
        issues.push({
          id: `dq-unit-${row.id}`,
          severity: 'WARNING',
          category: 'INVALID_UNIT',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: 'Measurement unit (Safartuu) is blank or unresolved.',
        });
      }
      if (row.monthlyPlan !== null && row.monthlyActual === null) {
        issues.push({
          id: `dq-mact-${row.id}`,
          severity: 'INFO',
          category: 'MISSING_ACTUAL',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: 'Monthly actual (Raawwii Ji’aa) is missing against a planned monthly target.',
        });
      }
      if (
        row.monthlyActual !== null &&
        row.quarterlyActual !== null &&
        row.monthlyActual > row.quarterlyActual + 0.01
      ) {
        const diff = Number((row.monthlyActual - row.quarterlyActual).toFixed(2));
        issues.push({
          id: `dq-mq-${row.id}`,
          severity: 'ERROR',
          category: 'INCONSISTENT_CUMULATIVE',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: `Monthly actual (${row.monthlyActual}) exceeds Quarterly actual (${row.quarterlyActual}) by ${diff}.`,
          guidance: `Verify whether Quarterly Actual (${row.quarterlyActual}) omitted this month's progress or Monthly Actual (${row.monthlyActual}) was over-entered.`,
          difference: diff,
        });
        reconciliations.push({
          id: `rec-mq-${row.id}`,
          ruleName: 'Monthly Actual <= Quarterly Actual',
          domain: 'PHYSICAL',
          status: 'DISCREPANCY',
          sourceRowCode: row.tlCode || row.id,
          sourceRowLabel: row.activityOromo,
          expectedValue: row.quarterlyActual,
          actualValue: row.monthlyActual,
          difference: diff,
          detail: `Monthly actual (${row.monthlyActual}) exceeds quarterly total (${row.quarterlyActual}).`,
        });
      }
      if (
        row.monthlyPlan !== null &&
        row.quarterlyPlan !== null &&
        row.monthlyPlan > row.quarterlyPlan + 0.01
      ) {
        const diff = Number((row.monthlyPlan - row.quarterlyPlan).toFixed(2));
        issues.push({
          id: `dq-mqplan-${row.id}`,
          severity: 'WARNING',
          category: 'MONTHLY_QUARTERLY_DISCREPANCY',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: `Monthly plan (${row.monthlyPlan}) exceeds Quarterly plan (${row.quarterlyPlan}) by ${diff}.`,
          guidance: `Ensure Karoora Kurmaanaa (${row.quarterlyPlan}) is at least equal to Karoora Ji’aa (${row.monthlyPlan}).`,
          difference: diff,
        });
        reconciliations.push({
          id: `rec-mqplan-${row.id}`,
          ruleName: 'Monthly Plan <= Quarterly Plan',
          domain: 'PHYSICAL',
          status: 'DISCREPANCY',
          sourceRowCode: row.tlCode || row.id,
          sourceRowLabel: row.activityOromo,
          expectedValue: row.quarterlyPlan,
          actualValue: row.monthlyPlan,
          difference: diff,
          detail: `Monthly plan (${row.monthlyPlan}) exceeds quarterly plan (${row.quarterlyPlan}).`,
        });
      }
      if (
        row.monthlyActual !== null &&
        row.quarterlyActual === null &&
        row.quarterlyPlan !== null
      ) {
        issues.push({
          id: `dq-mqt-missing-${row.id}`,
          severity: 'WARNING',
          category: 'MONTHLY_QUARTERLY_DISCREPANCY',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: `Monthly actual (${row.monthlyActual}) is entered while Quarterly actual total is missing against a quarterly plan (${row.quarterlyPlan}).`,
          guidance: `Enter Raawwii Kurmaanaa (Quarterly Actual) or copy/accumulate monthly execution before submission.`,
        });
      }
      if (
        row.quarterlyActual !== null &&
        row.cumulativeActual !== null &&
        row.quarterlyActual > row.cumulativeActual + 0.01
      ) {
        const diff = Number((row.quarterlyActual - row.cumulativeActual).toFixed(2));
        issues.push({
          id: `dq-qc-${row.id}`,
          severity: 'ERROR',
          category: 'INCONSISTENT_CUMULATIVE',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: `Quarterly actual (${row.quarterlyActual}) exceeds Cumulative actual (${row.cumulativeActual}) by ${diff}.`,
          guidance: `Update Raawwii Hanga Kurmaanaa (${row.cumulativeActual}) so cumulative progress is >= Quarterly actual (${row.quarterlyActual}).`,
          difference: diff,
        });
        reconciliations.push({
          id: `rec-qc-${row.id}`,
          ruleName: 'Quarterly Actual <= Cumulative Actual',
          domain: 'PHYSICAL',
          status: 'DISCREPANCY',
          sourceRowCode: row.tlCode || row.id,
          sourceRowLabel: row.activityOromo,
          expectedValue: row.cumulativeActual,
          actualValue: row.quarterlyActual,
          difference: diff,
          detail: `Quarterly actual (${row.quarterlyActual}) exceeds cumulative actual (${row.cumulativeActual}).`,
        });
      }

      // Actual vs. Plan variance warnings (>= 25% deviation on monthly or quarterly targets)
      if (row.monthlyPlan !== null && row.monthlyPlan > 0 && row.monthlyActual !== null) {
        const varianceDiff = Number((row.monthlyActual - row.monthlyPlan).toFixed(2));
        const variancePct = Number(((varianceDiff / row.monthlyPlan) * 100).toFixed(1));
        if (Math.abs(variancePct) >= 25) {
          issues.push({
            id: `dq-var-m-${row.id}`,
            severity: 'WARNING',
            category: 'ACTUAL_VS_PLAN_VARIANCE',
            reportCategory: 'A_AG_LAND',
            rowId: row.id,
            rowCode: row.tlCode || String(row.excelRow || ''),
            rowLabel: row.activityOromo,
            message: `Monthly Actual vs. Plan variance is ${variancePct > 0 ? '+' : ''}${variancePct}% (Actual ${row.monthlyActual} vs Plan ${row.monthlyPlan}).`,
            guidance: `Confirm monthly figure accuracy or document justification in the Consolidated Narrative (${variancePct < 0 ? 'underperformance' : 'over-target surge'}).`,
            difference: varianceDiff,
            variancePct,
          });
        }
      } else if (row.quarterlyPlan !== null && row.quarterlyPlan > 0 && row.quarterlyActual !== null) {
        const varianceDiff = Number((row.quarterlyActual - row.quarterlyPlan).toFixed(2));
        const variancePct = Number(((varianceDiff / row.quarterlyPlan) * 100).toFixed(1));
        if (Math.abs(variancePct) >= 25) {
          issues.push({
            id: `dq-var-q-${row.id}`,
            severity: 'WARNING',
            category: 'ACTUAL_VS_PLAN_VARIANCE',
            reportCategory: 'A_AG_LAND',
            rowId: row.id,
            rowCode: row.tlCode || String(row.excelRow || ''),
            rowLabel: row.activityOromo,
            message: `Quarterly Actual vs. Plan variance is ${variancePct > 0 ? '+' : ''}${variancePct}% (Actual ${row.quarterlyActual} vs Plan ${row.quarterlyPlan}).`,
            guidance: `Verify quarterly actuals against supporting kebele field logs.`,
            difference: varianceDiff,
            variancePct,
          });
        }
      }

      const metrics = computeAgLandRowMetrics(row, report.formulaRule);
      if (metrics.annualPct.exceedsTarget) {
        issues.push({
          id: `dq-exc-${row.id}`,
          severity: 'INFO',
          category: 'EXCEEDS_TARGET',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode || String(row.excelRow || ''),
          rowLabel: row.activityOromo,
          message: `Annual achievement (${metrics.annualPct.display}) exceeds 100% target.`,
        });
      }
    }

    // Duplicate activity detection (same parentId + tlCode + activityOromo)
    if (row.tlCode && row.rowKind !== 'DISAGGREGATION' && row.rowKind !== 'SUBTOTAL') {
      const dupKey = `${row.parentId || 'ROOT'}::${row.tlCode}::${row.activityOromo.toLowerCase()}`;
      const count = (seenKeyMap.get(dupKey) || 0) + 1;
      seenKeyMap.set(dupKey, count);
      if (count === 2) {
        issues.push({
          id: `dq-dup-${row.id}`,
          severity: 'WARNING',
          category: 'DUPLICATE_ACTIVITY',
          reportCategory: 'A_AG_LAND',
          rowId: row.id,
          rowCode: row.tlCode,
          rowLabel: row.activityOromo,
          message: `Duplicate activity code/label "${row.tlCode} — ${row.activityOromo}" under same parent.`,
        });
      }
    }

    // Gender total reconciliation: if row is SUBTOTAL ('Walii gala' / 'W/Gala') immediately following MALE & FEMALE rows
    if (row.rowKind === 'SUBTOTAL' && i >= 2) {
      const prev1 = rows[i - 1];
      const prev2 = rows[i - 2];
      if (
        ((prev1.disaggregation === 'FEMALE' && prev2.disaggregation === 'MALE') ||
          (prev1.disaggregation === 'YOUTH_FEMALE' && prev2.disaggregation === 'YOUTH_MALE')) &&
        prev1.parentId === row.parentId &&
        prev2.parentId === row.parentId
      ) {
        const expectedAnnual =
          prev1.annualPlan !== null && prev2.annualPlan !== null
            ? Number((prev1.annualPlan + prev2.annualPlan).toFixed(2))
            : null;
        if (
          expectedAnnual !== null &&
          row.annualPlan !== null &&
          Math.abs(expectedAnnual - row.annualPlan) > 0.01
        ) {
          const diff = Number((row.annualPlan - expectedAnnual).toFixed(2));
          issues.push({
            id: `dq-gen-${row.id}`,
            severity: 'ERROR',
            category: 'INCONSISTENT_GENDER_TOTAL',
            reportCategory: 'A_AG_LAND',
            rowId: row.id,
            rowCode: row.tlCode || String(row.excelRow || ''),
            rowLabel: row.activityOromo,
            message: `Gender total (${row.annualPlan}) does not match Male (${prev2.annualPlan}) + Female (${prev1.annualPlan}) = ${expectedAnnual}.`,
            difference: diff,
          });
          reconciliations.push({
            id: `rec-gen-${row.id}`,
            ruleName: 'Male + Female = Total (Annual Plan)',
            domain: 'PHYSICAL',
            status: 'DISCREPANCY',
            sourceRowCode: row.tlCode || row.id,
            sourceRowLabel: row.activityOromo,
            expectedValue: expectedAnnual,
            actualValue: row.annualPlan,
            difference: diff,
            detail: `Male (${prev2.annualPlan}) + Female (${prev1.annualPlan}) = ${expectedAnnual}, recorded Total = ${row.annualPlan}.`,
          });
        } else if (expectedAnnual !== null && row.annualPlan !== null) {
          reconciliations.push({
            id: `rec-gen-${row.id}`,
            ruleName: 'Male + Female = Total (Annual Plan)',
            domain: 'PHYSICAL',
            status: 'RECONCILED',
            sourceRowCode: row.tlCode || row.id,
            sourceRowLabel: row.activityOromo,
            expectedValue: expectedAnnual,
            actualValue: row.annualPlan,
            difference: 0,
            detail: 'Reconciled cleanly.',
          });
        }
      }
    }
  }

  return { issues, reconciliations };
}

export function runChuDataQualityAndReconciliation(rows: ChuActivityRow[]): {
  issues: DataQualityIssue[];
  reconciliations: ReconciliationCheckResult[];
} {
  const issues: DataQualityIssue[] = [];
  const reconciliations: ReconciliationCheckResult[] = [];
  const dedup = deduplicateChuBeneficiaries(rows);

  for (const bid of dedup.duplicateIdsDetected) {
    issues.push({
      id: `dq-chu-dup-${bid}`,
      severity: 'ERROR',
      category: 'DUPLICATE_BENEFICIARY',
      reportCategory: 'B_CHU_EMPLOYMENT',
      rowId: 'DEDUP',
      rowCode: bid,
      rowLabel: `Beneficiary ID ${bid}`,
      message: `Duplicate unique beneficiary ID "${bid}" detected across multiple CHU employment rows.`,
    });
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.retired) continue;

    // 1. Permanent + Temporary vs Combined reconciliation
    const expectedCombinedAnnual =
      row.permanent.annualPlan !== null || row.temporary.annualPlan !== null
        ? Number(((row.permanent.annualPlan ?? 0) + (row.temporary.annualPlan ?? 0)).toFixed(2))
        : null;

    if (
      expectedCombinedAnnual !== null &&
      row.combined.annualPlan !== null &&
      Math.abs(expectedCombinedAnnual - row.combined.annualPlan) > 0.01
    ) {
      const diff = Number((row.combined.annualPlan - expectedCombinedAnnual).toFixed(2));
      issues.push({
        id: `dq-chu-emp-${row.id}`,
        severity: 'ERROR',
        category: 'INCONSISTENT_EMPLOYMENT_TOTAL',
        reportCategory: 'B_CHU_EMPLOYMENT',
        rowId: row.id,
        rowCode: row.tlCode || row.id,
        rowLabel: row.activityOromo,
        message: `Combined annual plan (${row.combined.annualPlan}) != Permanent (${row.permanent.annualPlan ?? 0}) + Temporary (${row.temporary.annualPlan ?? 0}) = ${expectedCombinedAnnual}.`,
        difference: diff,
      });
      reconciliations.push({
        id: `rec-chu-emp-${row.id}`,
        ruleName: 'Permanent + Temporary = Combined (Annual Plan)',
        domain: 'CHU_EMPLOYMENT',
        status: 'DISCREPANCY',
        sourceRowCode: row.tlCode || row.id,
        sourceRowLabel: row.activityOromo,
        expectedValue: expectedCombinedAnnual,
        actualValue: row.combined.annualPlan,
        difference: diff,
        detail: `Permanent (${row.permanent.annualPlan ?? 0}) + Temporary (${row.temporary.annualPlan ?? 0}) = ${expectedCombinedAnnual}.`,
      });
    } else if (expectedCombinedAnnual !== null && row.combined.annualPlan !== null) {
      reconciliations.push({
        id: `rec-chu-emp-${row.id}`,
        ruleName: 'Permanent + Temporary = Combined (Annual Plan)',
        domain: 'CHU_EMPLOYMENT',
        status: 'RECONCILED',
        sourceRowCode: row.tlCode || row.id,
        sourceRowLabel: row.activityOromo,
        expectedValue: expectedCombinedAnnual,
        actualValue: row.combined.annualPlan,
        difference: 0,
        detail: 'Permanent + Temporary reconciles with Combined.',
      });
    }

    // 2. Combined Period Actual vs Age-group sum (when numeric age counts are entered)
    const combAge = computeChuTrackMetrics(row.combined, 'Combined').ageGroupSum;
    if (
      combAge !== null &&
      row.combined.cumulativeActual !== null &&
      Math.abs(combAge - row.combined.cumulativeActual) > 0.01
    ) {
      const diff = Number((combAge - row.combined.cumulativeActual).toFixed(2));
      issues.push({
        id: `dq-chu-age-${row.id}`,
        severity: 'WARNING',
        category: 'INCONSISTENT_AGE_TOTAL',
        reportCategory: 'B_CHU_EMPLOYMENT',
        rowId: row.id,
        rowCode: row.tlCode || row.id,
        rowLabel: row.activityOromo,
        message: `Age-group sum (${combAge}) differs from Combined Cumulative Actual (${row.combined.cumulativeActual}) by ${diff}.`,
        difference: diff,
      });
      reconciliations.push({
        id: `rec-chu-age-${row.id}`,
        ruleName: 'Age Bands (15-64) = Total Employment',
        domain: 'CHU_EMPLOYMENT',
        status: 'DISCREPANCY',
        sourceRowCode: row.tlCode || row.id,
        sourceRowLabel: row.activityOromo,
        expectedValue: row.combined.cumulativeActual,
        actualValue: combAge,
        difference: diff,
        detail: `Age group sum (${combAge}) vs cumulative employment (${row.combined.cumulativeActual}).`,
      });
    }

    // 3. Male + Female gender reconciliation inside CHU participant blocks
    if (i + 2 < rows.length && rows[i].activityOromo.startsWith("Baay'ina Dargaggootaa")) {
      const maleRow = rows[i + 1];
      const femaleRow = rows[i + 2];
      if (maleRow.disaggregation === 'MALE' && femaleRow.disaggregation === 'FEMALE') {
        const exp = (maleRow.combined.annualPlan ?? 0) + (femaleRow.combined.annualPlan ?? 0);
        const act = row.combined.annualPlan;
        if (act !== null && Math.abs(exp - act) > 0.01) {
          const diff = Number((act - exp).toFixed(2));
          issues.push({
            id: `dq-chu-gen-${row.id}`,
            severity: 'ERROR',
            category: 'INCONSISTENT_GENDER_TOTAL',
            reportCategory: 'B_CHU_EMPLOYMENT',
            rowId: row.id,
            rowCode: row.tlCode || row.id,
            rowLabel: row.activityOromo,
            message: `CHU total (${act}) != Male (${maleRow.combined.annualPlan ?? 0}) + Female (${femaleRow.combined.annualPlan ?? 0}).`,
            difference: diff,
          });
        }
      }
    }
    // 4. Period vs Cumulative discrepancy & Actual vs Plan variance inside CHU combined track
    if (
      row.combined.periodActual !== null &&
      row.combined.cumulativeActual !== null &&
      row.combined.periodActual > row.combined.cumulativeActual + 0.01
    ) {
      const diff = Number((row.combined.periodActual - row.combined.cumulativeActual).toFixed(2));
      issues.push({
        id: `dq-chu-mq-${row.id}`,
        severity: 'ERROR',
        category: 'MONTHLY_QUARTERLY_DISCREPANCY',
        reportCategory: 'B_CHU_EMPLOYMENT',
        rowId: row.id,
        rowCode: row.tlCode || row.id,
        rowLabel: row.activityOromo,
        message: `CHU Period actual (${row.combined.periodActual}) exceeds Cumulative actual (${row.combined.cumulativeActual}) by ${diff}.`,
        guidance: `Adjust cumulative employment total so it includes or exceeds current-period employment (${row.combined.periodActual}).`,
        difference: diff,
      });
    }
    if (
      row.combined.periodPlan !== null &&
      row.combined.periodPlan > 0 &&
      row.combined.periodActual !== null
    ) {
      const vDiff = Number((row.combined.periodActual - row.combined.periodPlan).toFixed(2));
      const vPct = Number(((vDiff / row.combined.periodPlan) * 100).toFixed(1));
      if (Math.abs(vPct) >= 25) {
        issues.push({
          id: `dq-chu-var-${row.id}`,
          severity: 'WARNING',
          category: 'ACTUAL_VS_PLAN_VARIANCE',
          reportCategory: 'B_CHU_EMPLOYMENT',
          rowId: row.id,
          rowCode: row.tlCode || row.id,
          rowLabel: row.activityOromo,
          message: `CHU Period Actual vs. Plan variance is ${vPct > 0 ? '+' : ''}${vPct}% (${row.combined.periodActual} vs ${row.combined.periodPlan}).`,
          guidance: `Verify permanent & temporary job placements and update Qorannoo verification count.`,
          difference: vDiff,
          variancePct: vPct,
        });
      }
    }
  }

  return { issues, reconciliations };
}

export function runBudgetDataQualityAndReconciliation(rows: BudgetLineRow[]): {
  issues: DataQualityIssue[];
  reconciliations: ReconciliationCheckResult[];
} {
  const issues: DataQualityIssue[] = [];
  const reconciliations: ReconciliationCheckResult[] = [];
  const validCodeRegex = /^(\d{3,4}(-\d{2}-\d{2})?(\+\d{4})?)$/;

  for (const row of rows) {
    if (row.retired) continue;

    if (row.rowKind === 'LINE_ITEM' && row.budgetCode && !validCodeRegex.test(row.budgetCode.trim())) {
      issues.push({
        id: `dq-bud-code-${row.id}`,
        severity: 'WARNING',
        category: 'INVALID_BUDGET_CODE',
        reportCategory: 'C_BUDGET_EXPENDITURE',
        rowId: row.id,
        rowCode: row.budgetCode,
        rowLabel: row.descriptionOromo,
        message: `Budget accounting code "${row.budgetCode}" does not match standard chart format.`,
        guidance: `Use standard Gulantaa chart code (e.g. 6111, 6131, 6212, 6320).`,
      });
    }

    const metrics = computeBudgetLineMetrics(row);
    if (metrics.overspendingFlag) {
      issues.push({
        id: `dq-bud-over-${row.id}`,
        severity: 'ERROR',
        category: 'OVERSPENDING',
        reportCategory: 'C_BUDGET_EXPENDITURE',
        rowId: row.id,
        rowCode: row.budgetCode || row.id,
        rowLabel: row.descriptionOromo,
        message: `Overspending flagged: remaining allocation is ${metrics.remainingAnnualAllocation} ETB.`,
        guidance: `Reconcile actual ledger vouchers or attach authorized budget transfer remark before approval.`,
        difference: metrics.remainingAnnualAllocation ?? undefined,
      });
    }

    if (
      row.expenditureLedgerAvailable &&
      row.periodActual !== null &&
      row.cumulativeActual !== null &&
      row.periodActual > row.cumulativeActual + 0.01
    ) {
      const diff = Number((row.periodActual - row.cumulativeActual).toFixed(2));
      issues.push({
        id: `dq-bud-cum-${row.id}`,
        severity: 'ERROR',
        category: 'MONTHLY_QUARTERLY_DISCREPANCY',
        reportCategory: 'C_BUDGET_EXPENDITURE',
        rowId: row.id,
        rowCode: row.budgetCode || row.id,
        rowLabel: row.descriptionOromo,
        message: `Period expenditure (${row.periodActual}) exceeds cumulative expenditure (${row.cumulativeActual}).`,
        guidance: `Ensure cumulative expenditure reflects all periods to date (>= ${row.periodActual} ETB).`,
        difference: diff,
      });
    }

    if (
      row.periodPlan !== null &&
      row.cumulativePlan !== null &&
      row.periodPlan > row.cumulativePlan + 0.01
    ) {
      const diff = Number((row.periodPlan - row.cumulativePlan).toFixed(2));
      issues.push({
        id: `dq-bud-plan-mq-${row.id}`,
        severity: 'WARNING',
        category: 'MONTHLY_QUARTERLY_DISCREPANCY',
        reportCategory: 'C_BUDGET_EXPENDITURE',
        rowId: row.id,
        rowCode: row.budgetCode || row.id,
        rowLabel: row.descriptionOromo,
        message: `Period budget plan (${row.periodPlan} ETB) exceeds cumulative budget plan (${row.cumulativePlan} ETB).`,
        guidance: `Verify period vs cumulative budget plan entries.`,
        difference: diff,
      });
    }

    if (
      row.expenditureLedgerAvailable &&
      row.cumulativePlan !== null &&
      row.cumulativePlan > 0 &&
      row.cumulativeActual !== null
    ) {
      const vDiff = Number((row.cumulativeActual - row.cumulativePlan).toFixed(2));
      const vPct = Number(((vDiff / row.cumulativePlan) * 100).toFixed(1));
      if (Math.abs(vPct) >= 20) {
        issues.push({
          id: `dq-bud-var-${row.id}`,
          severity: 'WARNING',
          category: 'ACTUAL_VS_PLAN_VARIANCE',
          reportCategory: 'C_BUDGET_EXPENDITURE',
          rowId: row.id,
          rowCode: row.budgetCode || row.id,
          rowLabel: row.descriptionOromo,
          message: `Budget expenditure variance is ${vPct > 0 ? '+' : ''}${vPct}% (Actual ${row.cumulativeActual.toLocaleString()} vs Planned ${row.cumulativePlan.toLocaleString()} ETB).`,
          guidance: `Document budget variance explanation in Remarks before final sign-off.`,
          difference: vDiff,
          variancePct: vPct,
        });
      }
    }
  }

  // Budget category vs subtotal reconciliation for Salary (6111/6131)
  const salaryLines = rows.filter(
    (r) => r.rowKind === 'LINE_ITEM' && (r.budgetCode === '6111' || r.budgetCode === '6131')
  );
  const salarySubtotalRow = rows.find((r) => r.descriptionOromo.toLowerCase().includes('ida,aama mindaa'));
  if (salarySubtotalRow && salaryLines.some((l) => l.annualBudgetPlan !== null)) {
    const sumSalary = salaryLines.reduce((acc, l) => acc + (l.annualBudgetPlan ?? 0), 0);
    if (salarySubtotalRow.annualBudgetPlan !== null) {
      const diff = Number((salarySubtotalRow.annualBudgetPlan - sumSalary).toFixed(2));
      reconciliations.push({
        id: 'rec-bud-salary',
        ruleName: 'Salary Lines (6111+6131) = Salary Subtotal',
        domain: 'BUDGET',
        status: Math.abs(diff) <= 0.01 ? 'RECONCILED' : 'DISCREPANCY',
        sourceRowCode: '6111/6131',
        sourceRowLabel: salarySubtotalRow.descriptionOromo,
        expectedValue: sumSalary,
        actualValue: salarySubtotalRow.annualBudgetPlan,
        difference: diff,
        detail: `Sum of salary & pension lines = ${sumSalary}, subtotal = ${salarySubtotalRow.annualBudgetPlan}.`,
      });
    }
  }

  return { issues, reconciliations };
}

// ==================== 5B. BACKGROUND DATA INTEGRITY & QUALITY SCORE ENGINE ====================

function buildGuidanceText(issue: DataQualityIssue): string {
  if (issue.guidance) return issue.guidance;
  switch (issue.category) {
    case 'INCONSISTENT_CUMULATIVE':
    case 'MONTHLY_QUARTERLY_DISCREPANCY':
      return 'Reconcile Monthly, Quarterly, and Cumulative values so totals increase monotonically across periods.';
    case 'ACTUAL_VS_PLAN_VARIANCE':
      return 'Verify entered figures against field registers or document reason for ≥25% variance.';
    case 'INCONSISTENT_GENDER_TOTAL':
      return 'Ensure Male + Female disaggregated entries sum cleanly to the Total row.';
    case 'INCONSISTENT_AGE_TOTAL':
      return 'Ensure age bands (15–17, 18–34, 35–59, 60–64) sum cleanly to Total Employment.';
    case 'INCONSISTENT_EMPLOYMENT_TOTAL':
      return 'Confirm Combined equals Permanent + Temporary employment counts.';
    case 'DUPLICATE_BENEFICIARY':
      return 'Remove duplicate beneficiary IDs across employment indicators.';
    case 'OVERSPENDING':
      return 'Verify expenditure vouchers or document authorized budget virements before approval.';
    case 'INVALID_GEOGRAPHY':
      return 'Assign a valid Region/Zone/Woreda geographic code from the Oromia registry.';
    case 'MISSING_ANNUAL_TARGET':
      return 'Populate Karoora Bara (Annual Plan) where period progress is reported.';
    case 'INVALID_UNIT':
      return 'Assign a valid Safartuu (measurement unit) to the indicator.';
    default:
      return 'Review highlighted row values before submitting for final institutional approval.';
  }
}

export function evaluateReportIntegrity(
  report: StandardizedReportInstance,
  state?: CentralAppState,
  templates?: StandardizedTemplate[]
): ReportIntegrityAudit {
  const checkedAt = Date.now();
  const tplList = templates || state?.standardizedTemplates || [];
  const tpl = tplList.find((t) => t.id === report.templateId);

  let issues: DataQualityIssue[] = [];
  let reconciliations: ReconciliationCheckResult[] = [];
  let evaluatedRowsCount = 0;

  if (report.category === 'A_AG_LAND') {
    const rows = materializeAgLandRows(report, tpl);
    evaluatedRowsCount = rows.filter((r) => !r.retired).length;
    const res = runAgLandDataQualityAndReconciliation(rows, report, state);
    issues = res.issues;
    reconciliations = res.reconciliations;
  } else if (report.category === 'B_CHU_EMPLOYMENT') {
    const rows = materializeChuRows(report, tpl);
    evaluatedRowsCount = rows.filter((r) => !r.retired).length;
    const res = runChuDataQualityAndReconciliation(rows);
    issues = res.issues;
    reconciliations = res.reconciliations;
  } else if (report.category === 'C_BUDGET_EXPENDITURE') {
    const rows = materializeBudgetRows(report, tpl);
    evaluatedRowsCount = rows.filter((r) => !r.retired).length;
    const res = runBudgetDataQualityAndReconciliation(rows);
    issues = res.issues;
    reconciliations = res.reconciliations;
  } else if (report.category === 'D_CONSOLIDATED') {
    const linkedAg = state?.standardizedReports.find((r) => r.id === report.linkedAgLandReportId);
    const linkedChu = state?.standardizedReports.find((r) => r.id === report.linkedChuReportId);
    const linkedBud = state?.standardizedReports.find((r) => r.id === report.linkedBudgetReportId);
    const parts = [linkedAg, linkedChu, linkedBud].filter(
      (r): r is StandardizedReportInstance => Boolean(r)
    );
    for (const p of parts) {
      const sub = evaluateReportIntegrity(p, state, tplList);
      evaluatedRowsCount += sub.evaluatedRowsCount;
      issues.push(...sub.issues);
      reconciliations.push(...sub.reconciliations);
    }
    const narrativeFields = Object.values(report.narrative || {});
    const filledNarratives = narrativeFields.filter((v) => v && v.trim().length > 0).length;
    if (filledNarratives < 4) {
      issues.push({
        id: `dq-cons-narr-${report.id}`,
        severity: 'WARNING',
        category: 'MISSING_ACTUAL',
        reportCategory: 'D_CONSOLIDATED',
        rowId: 'NARRATIVE',
        rowCode: 'PART-IV',
        rowLabel: 'Consolidated Narrative Assessment',
        message: `Only ${filledNarratives} of 8 consolidated narrative sections are completed.`,
        guidance: 'Complete Part IV narrative fields (achievements, challenges, corrective measures) prior to approval.',
      });
    }
  }

  // Header accountability completeness check
  if (!report.header.preparedBy?.trim()) {
    issues.push({
      id: `dq-hdr-prep-${report.id}`,
      severity: 'WARNING',
      category: 'INVALID_PERIOD',
      reportCategory: report.category,
      rowId: 'HEADER',
      rowCode: 'HEADER',
      rowLabel: 'Prepared-by Officer',
      message: 'Prepared-by officer name is missing in report header.',
      guidance: 'Open Edit Header (17) and enter the Prepared-by officer name.',
    });
  }

  const errorCount = issues.filter((i) => i.severity === 'ERROR').length;
  const warningCount = issues.filter((i) => i.severity === 'WARNING').length;
  const infoCount = issues.filter((i) => i.severity === 'INFO').length;

  const monthlyQuarterlyDiscrepancies = issues.filter(
    (i) =>
      i.category === 'MONTHLY_QUARTERLY_DISCREPANCY' ||
      (i.category === 'INCONSISTENT_CUMULATIVE' &&
        (i.id.startsWith('dq-mq') || i.id.startsWith('dq-qc')))
  ).length;
  const actualVsPlanVarianceWarnings = issues.filter(
    (i) => i.category === 'ACTUAL_VS_PLAN_VARIANCE'
  ).length;
  const reconciliationDiscrepancies = reconciliations.filter(
    (r) => r.status === 'DISCREPANCY'
  ).length;
  const reconciledChecksCount = reconciliations.filter(
    (r) => r.status === 'RECONCILED'
  ).length;

  // Dimension sub-scores (0-100 each) weighted to produce final Data Quality Score (0-100)
  const denomRows = Math.max(1, evaluatedRowsCount);
  const completenessIssues = issues.filter(
    (i) =>
      i.category === 'MISSING_ANNUAL_TARGET' ||
      i.category === 'MISSING_MONTHLY_TARGET' ||
      i.category === 'MISSING_QUARTERLY_TARGET' ||
      i.category === 'MISSING_ACTUAL' ||
      i.category === 'INVALID_UNIT'
  ).length;
  const consistencyIssues = issues.filter(
    (i) =>
      i.category === 'INCONSISTENT_CUMULATIVE' ||
      i.category === 'MONTHLY_QUARTERLY_DISCREPANCY' ||
      i.category === 'INCONSISTENT_GENDER_TOTAL' ||
      i.category === 'INCONSISTENT_AGE_TOTAL' ||
      i.category === 'INCONSISTENT_EMPLOYMENT_TOTAL' ||
      i.category === 'DUPLICATE_BENEFICIARY' ||
      i.category === 'INVALID_FINANCIAL_TOTAL' ||
      i.category === 'OVERSPENDING'
  ).length;

  // Completeness (25%)
  const completenessPenalty = Math.min(45, (completenessIssues / Math.max(10, denomRows * 0.25)) * 25);
  const completeness = Math.max(0, Math.round(100 - completenessPenalty));

  // Consistency (30%) — each error carries meaningful penalty
  const consistencyErrorCount = issues.filter(
    (i) =>
      i.severity === 'ERROR' &&
      i.category !== 'INVALID_GEOGRAPHY'
  ).length;
  const consistencyWarnCount = Math.max(0, consistencyIssues - consistencyErrorCount);
  const consistency = Math.max(
    0,
    Math.round(100 - Math.min(85, consistencyErrorCount * 14 + consistencyWarnCount * 4))
  );

  // Variance Alignment (25%) — scale proportionally by evaluated rows so large registers aren't unfairly zeroed
  const varianceRatio = actualVsPlanVarianceWarnings / Math.max(8, denomRows * 0.12);
  const varianceAlignment = Math.max(
    25,
    Math.round(100 - Math.min(75, varianceRatio * 40))
  );

  // Reconciliation & Governance (20%)
  const totalRec = reconciliationDiscrepancies + reconciledChecksCount;
  const geoOrHeaderError = issues.some(
    (i) => i.category === 'INVALID_GEOGRAPHY' || i.id.startsWith('dq-hdr-')
  )
    ? 15
    : 0;
  const recScoreRaw =
    totalRec > 0
      ? (reconciledChecksCount / totalRec) * 100
      : Math.max(60, 100 - monthlyQuarterlyDiscrepancies * 12);
  const reconciliation = Math.max(0, Math.round(recScoreRaw - geoOrHeaderError));

  const weightedScore = Math.round(
    completeness * 0.25 +
      consistency * 0.3 +
      varianceAlignment * 0.25 +
      reconciliation * 0.2
  );
  const dataQualityScore = Math.max(0, Math.min(100, weightedScore));

  const readinessForApproval: ReportIntegrityAudit['readinessForApproval'] =
    errorCount > 0 || dataQualityScore < 65
      ? 'BLOCKED'
      : warningCount > 0 || dataQualityScore < 90
        ? 'WARNING'
        : 'READY';

  const gradeLabel: ReportIntegrityAudit['gradeLabel'] =
    readinessForApproval === 'BLOCKED'
      ? 'Blocked (Critical Errors)'
      : dataQualityScore >= 90 && errorCount === 0
        ? 'Excellent (Approval Ready)'
        : dataQualityScore >= 75
          ? 'Fair (Review Warnings)'
          : 'Needs Correction';

  const sortedForGuidance = [...issues]
    .filter((i) => i.severity === 'ERROR' || i.severity === 'WARNING')
    .sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'ERROR' ? -1 : 1;
      if (a.category === 'MONTHLY_QUARTERLY_DISCREPANCY' || a.category === 'INCONSISTENT_CUMULATIVE') return -1;
      if (b.category === 'MONTHLY_QUARTERLY_DISCREPANCY' || b.category === 'INCONSISTENT_CUMULATIVE') return 1;
      return 0;
    });

  const topGuidanceSteps: ReportIntegrityGuidanceItem[] = sortedForGuidance
    .slice(0, 15)
    .map((iss) => ({
      id: `guide-${iss.id}`,
      severity: iss.severity,
      category: iss.category,
      rowId: iss.rowId,
      rowCode: iss.rowCode,
      rowLabel: iss.rowLabel,
      summary: iss.message,
      actionGuidance: buildGuidanceText(iss),
    }));

  return {
    reportId: report.id,
    reportCode: report.reportCode,
    reportTitle: report.header.reportTitle,
    category: report.category,
    status: report.status,
    reportingPeriodId: report.reportingPeriodId,
    dataQualityScore,
    gradeLabel,
    readinessForApproval,
    checkedAt,
    evaluatedRowsCount,
    errorCount,
    warningCount,
    infoCount,
    monthlyQuarterlyDiscrepancies,
    actualVsPlanVarianceWarnings,
    reconciliationDiscrepancies,
    reconciledChecksCount,
    dimensionScores: {
      completeness,
      consistency,
      varianceAlignment,
      reconciliation,
    },
    topGuidanceSteps,
    issues,
    reconciliations,
  };
}

export function runBackgroundIntegritySweep(
  state: CentralAppState
): BackgroundIntegritySweepResult {
  const auditsByReportId: Record<string, ReportIntegrityAudit> = {};
  const audits: ReportIntegrityAudit[] = [];

  for (const rep of state.standardizedReports) {
    const audit = evaluateReportIntegrity(rep, state, state.standardizedTemplates);
    auditsByReportId[rep.id] = audit;
    audits.push(audit);
  }

  const totalReportsChecked = audits.length;
  const averageQualityScore =
    totalReportsChecked > 0
      ? Math.round(
          audits.reduce((sum, a) => sum + a.dataQualityScore, 0) / totalReportsChecked
        )
      : 100;

  return {
    checkedAt: Date.now(),
    totalReportsChecked,
    averageQualityScore,
    readyCount: audits.filter((a) => a.readinessForApproval === 'READY').length,
    warningCount: audits.filter((a) => a.readinessForApproval === 'WARNING').length,
    blockedCount: audits.filter((a) => a.readinessForApproval === 'BLOCKED').length,
    totalMonthlyQuarterlyDiscrepancies: audits.reduce(
      (s, a) => s + a.monthlyQuarterlyDiscrepancies,
      0
    ),
    totalVarianceWarnings: audits.reduce(
      (s, a) => s + a.actualVsPlanVarianceWarnings,
      0
    ),
    auditsByReportId,
  };
}

// ==================== 5C. DYNAMIC VISUALIZATION SERIES BUILDERS ====================

export interface MonthlyProgressPoint {
  monthOrder: number;
  monthOromo: string;
  monthShort: string;
  quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
  monthlyAchievementPct: number | null;
  quarterlyAchievementPct: number | null;
  cumulativeAchievementPct: number | null;
  populatedRowsCount: number;
  hasSavedReport: boolean;
  reportCode?: string;
}

export interface CategoryProgressPoint {
  category: string;
  label: string;
  monthlyPct: number | null;
  quarterlyPct: number | null;
  cumulativePct: number | null;
  annualPct: number | null;
  rowCount: number;
}

export interface BudgetDistributionSlice {
  categoryCode: string;
  name: string;
  nameOromo: string;
  annualPlanEtb: number;
  approvedEtb: number;
  committedEtb: number;
  cumulativeActualEtb: number;
  lineCount: number;
  sharePct: number;
}

export interface ChuEmploymentChartBar {
  sectorKey: string;
  sectorLabel: string;
  male: number;
  female: number;
  age15_17: number;
  age18_34: number;
  age35_59: number;
  age60_64: number;
  permanentTotal: number;
  temporaryTotal: number;
  combinedTotal: number;
}

export function buildMonthlyProgressSeries(
  reports: StandardizedReportInstance[],
  templates: StandardizedTemplate[],
  activeAgReportId?: string
): {
  fiscalMonths: MonthlyProgressPoint[];
  functionalCategories: CategoryProgressPoint[];
} {
  const agReports = reports.filter((r) => r.category === 'A_AG_LAND');
  const activeRep = agReports.find((r) => r.id === activeAgReportId) || agReports[0];

  const fiscalMonths: MonthlyProgressPoint[] = ETHIOPIAN_MONTHS.map((m) => {
    const matched =
      agReports.find(
        (r) =>
          r.id === activeRep?.id &&
          r.header.reportingMonth.toLowerCase().includes(m.oromo.toLowerCase())
      ) ||
      agReports.find((r) =>
        r.header.reportingMonth.toLowerCase().includes(m.oromo.toLowerCase())
      );

    if (!matched) {
      return {
        monthOrder: m.order,
        monthOromo: m.oromo,
        monthShort: m.oromo.slice(0, 4),
        quarter: m.quarter,
        monthlyAchievementPct: null,
        quarterlyAchievementPct: null,
        cumulativeAchievementPct: null,
        populatedRowsCount: 0,
        hasSavedReport: false,
      };
    }

    const tpl = templates.find((t) => t.id === matched.templateId);
    const rows = materializeAgLandRows(matched, tpl).filter(
      (r) => !r.retired && r.rowKind !== 'SECTION' && r.rowKind !== 'SUBSECTION'
    );

    let mPctSum = 0;
    let mPctCnt = 0;
    let qPctSum = 0;
    let qPctCnt = 0;
    let cPctSum = 0;
    let cPctCnt = 0;
    let populatedRowsCount = 0;

    for (const r of rows) {
      if (r.monthlyActual !== null || r.quarterlyActual !== null || r.cumulativeActual !== null) {
        populatedRowsCount += 1;
      }
      const metrics = computeAgLandRowMetrics(r, matched.formulaRule);
      if (metrics.monthlyPct.value !== null && metrics.monthlyPct.value <= 250) {
        mPctSum += metrics.monthlyPct.value;
        mPctCnt += 1;
      }
      if (metrics.quarterlyPct.value !== null && metrics.quarterlyPct.value <= 250) {
        qPctSum += metrics.quarterlyPct.value;
        qPctCnt += 1;
      }
      if (metrics.cumulativePct.value !== null && metrics.cumulativePct.value <= 250) {
        cPctSum += metrics.cumulativePct.value;
        cPctCnt += 1;
      }
    }

    return {
      monthOrder: m.order,
      monthOromo: m.oromo,
      monthShort: m.oromo.slice(0, 4),
      quarter: m.quarter,
      monthlyAchievementPct: mPctCnt > 0 ? Number((mPctSum / mPctCnt).toFixed(1)) : null,
      quarterlyAchievementPct: qPctCnt > 0 ? Number((qPctSum / qPctCnt).toFixed(1)) : null,
      cumulativeAchievementPct: cPctCnt > 0 ? Number((cPctSum / cPctCnt).toFixed(1)) : null,
      populatedRowsCount,
      hasSavedReport: true,
      reportCode: matched.reportCode,
    };
  });

  const functionalCategories: CategoryProgressPoint[] = [];
  if (activeRep) {
    const tpl = templates.find((t) => t.id === activeRep.templateId);
    const rows = materializeAgLandRows(activeRep, tpl).filter(
      (r) => !r.retired && r.rowKind !== 'SECTION' && r.rowKind !== 'SUBSECTION'
    );

    const byCat = new Map<
      string,
      { mSum: number; mCnt: number; qSum: number; qCnt: number; cSum: number; cCnt: number; aSum: number; aCnt: number; rowCount: number }
    >();

    for (const r of rows) {
      const acc = byCat.get(r.functionalCategory) || {
        mSum: 0, mCnt: 0, qSum: 0, qCnt: 0, cSum: 0, cCnt: 0, aSum: 0, aCnt: 0, rowCount: 0,
      };
      acc.rowCount += 1;
      const metrics = computeAgLandRowMetrics(r, activeRep.formulaRule);
      if (metrics.monthlyPct.value !== null && metrics.monthlyPct.value <= 250) {
        acc.mSum += metrics.monthlyPct.value;
        acc.mCnt += 1;
      }
      if (metrics.quarterlyPct.value !== null && metrics.quarterlyPct.value <= 250) {
        acc.qSum += metrics.quarterlyPct.value;
        acc.qCnt += 1;
      }
      if (metrics.cumulativePct.value !== null && metrics.cumulativePct.value <= 250) {
        acc.cSum += metrics.cumulativePct.value;
        acc.cCnt += 1;
      }
      if (metrics.annualPct.value !== null && metrics.annualPct.value <= 250) {
        acc.aSum += metrics.annualPct.value;
        acc.aCnt += 1;
      }
      byCat.set(r.functionalCategory, acc);
    }

    for (const [cat, acc] of byCat.entries()) {
      const lbl =
        FUNCTIONAL_CATEGORY_LABELS[cat as keyof typeof FUNCTIONAL_CATEGORY_LABELS]?.english || cat;
      functionalCategories.push({
        category: cat,
        label: lbl.length > 22 ? `${lbl.slice(0, 20)}…` : lbl,
        monthlyPct: acc.mCnt > 0 ? Number((acc.mSum / acc.mCnt).toFixed(1)) : null,
        quarterlyPct: acc.qCnt > 0 ? Number((acc.qSum / acc.qCnt).toFixed(1)) : null,
        cumulativePct: acc.cCnt > 0 ? Number((acc.cSum / acc.cCnt).toFixed(1)) : null,
        annualPct: acc.aCnt > 0 ? Number((acc.aSum / acc.aCnt).toFixed(1)) : null,
        rowCount: acc.rowCount,
      });
    }
  }

  return { fiscalMonths, functionalCategories };
}

export function buildBudgetDistributionSeries(
  rows: BudgetLineRow[],
  metricMode: 'ACTUAL' | 'PLANNED' | 'LINE_ITEMS' = 'ACTUAL'
): {
  slices: BudgetDistributionSlice[];
  hasFinancialActuals: boolean;
  hasPlannedAmounts: boolean;
  totalValue: number;
} {
  const lineItems = rows.filter((r) => !r.retired && r.rowKind === 'LINE_ITEM');
  const map = new Map<
    string,
    {
      annualPlanEtb: number;
      approvedEtb: number;
      committedEtb: number;
      cumulativeActualEtb: number;
      lineCount: number;
    }
  >();

  let hasFinancialActuals = false;
  let hasPlannedAmounts = false;

  for (const r of lineItems) {
    const cur = map.get(r.category) || {
      annualPlanEtb: 0,
      approvedEtb: 0,
      committedEtb: 0,
      cumulativeActualEtb: 0,
      lineCount: 0,
    };
    cur.lineCount += 1;
    if (r.annualBudgetPlan !== null && r.annualBudgetPlan > 0) {
      cur.annualPlanEtb += r.annualBudgetPlan;
      hasPlannedAmounts = true;
    }
    if (r.approvedAllocation !== null && r.approvedAllocation > 0) {
      cur.approvedEtb += r.approvedAllocation;
    }
    if (r.commitmentAmount !== null && r.commitmentAmount > 0) {
      cur.committedEtb += r.commitmentAmount;
    }
    if (r.expenditureLedgerAvailable && r.cumulativeActual !== null && r.cumulativeActual > 0) {
      cur.cumulativeActualEtb += r.cumulativeActual;
      hasFinancialActuals = true;
    } else if (r.expenditureLedgerAvailable && r.periodActual !== null && r.periodActual > 0) {
      cur.cumulativeActualEtb += r.periodActual;
      hasFinancialActuals = true;
    }
    map.set(r.category, cur);
  }

  const effectiveMode =
    metricMode === 'ACTUAL' && !hasFinancialActuals
      ? hasPlannedAmounts
        ? 'PLANNED'
        : 'LINE_ITEMS'
      : metricMode === 'PLANNED' && !hasPlannedAmounts
        ? 'LINE_ITEMS'
        : metricMode;

  const rawSlices = Array.from(map.entries())
    .map(([categoryCode, agg]) => {
      const meta = BUDGET_CATEGORY_LABELS[categoryCode as keyof typeof BUDGET_CATEGORY_LABELS];
      return {
        categoryCode,
        name: meta?.english || categoryCode,
        nameOromo: meta?.oromo || categoryCode,
        ...agg,
        metricVal:
          effectiveMode === 'ACTUAL'
            ? agg.cumulativeActualEtb
            : effectiveMode === 'PLANNED'
              ? agg.annualPlanEtb
              : agg.lineCount,
      };
    })
    .filter((s) => s.metricVal > 0)
    .sort((a, b) => b.metricVal - a.metricVal);

  const totalValue = rawSlices.reduce((s, r) => s + r.metricVal, 0);
  const slices: BudgetDistributionSlice[] = rawSlices.map((s) => ({
    categoryCode: s.categoryCode,
    name: s.name,
    nameOromo: s.nameOromo,
    annualPlanEtb: Number(s.annualPlanEtb.toFixed(2)),
    approvedEtb: Number(s.approvedEtb.toFixed(2)),
    committedEtb: Number(s.committedEtb.toFixed(2)),
    cumulativeActualEtb: Number(s.cumulativeActualEtb.toFixed(2)),
    lineCount: s.lineCount,
    sharePct: totalValue > 0 ? Number(((s.metricVal / totalValue) * 100).toFixed(1)) : 0,
  }));

  return { slices, hasFinancialActuals, hasPlannedAmounts, totalValue };
}

export function buildChuEmploymentChartData(
  rows: ChuActivityRow[],
  track: 'permanent' | 'temporary' | 'combined' = 'combined'
): ChuEmploymentChartBar[] {
  const active = rows.filter((r) => !r.retired);
  const rowById = new Map(active.map((r) => [r.id, r]));

  // Group under top-level CHU subsections (depth 1 or 2) or sectionGroup
  const sectorMap = new Map<string, ChuEmploymentChartBar>();

  const findSectorMeta = (r: ChuActivityRow): { key: string; label: string } => {
    let cur: ChuActivityRow | undefined = r;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.rowKind === 'SUBSECTION') {
        const clean = cur.activityEnglish || cur.activityOromo;
        return {
          key: cur.id,
          label: `${cur.tlCode ? `${cur.tlCode}. ` : ''}${clean.length > 26 ? `${clean.slice(0, 24)}…` : clean}`,
        };
      }
      cur = cur.parentId ? rowById.get(cur.parentId) : undefined;
    }
    const sg =
      CHU_SECTION_GROUPS.find((g) => r.sectionGroup?.startsWith(g.code))?.english ||
      r.sectionGroup ||
      'General CHU';
    return {
      key: r.sectionGroup || 'general',
      label: sg.length > 26 ? `${sg.slice(0, 24)}…` : sg,
    };
  };

  for (const r of active) {
    const meta = findSectorMeta(r);
    const bar = sectorMap.get(meta.key) || {
      sectorKey: meta.key,
      sectorLabel: meta.label,
      male: 0,
      female: 0,
      age15_17: 0,
      age18_34: 0,
      age35_59: 0,
      age60_64: 0,
      permanentTotal: 0,
      temporaryTotal: 0,
      combinedTotal: 0,
    };

    const tVal = (m: ChuTrackMetrics) => m.cumulativeActual ?? m.periodActual ?? 0;

    if (r.rowKind === 'DISAGGREGATION') {
      const val = tVal(r[track]);
      if (r.disaggregation === 'MALE' || r.disaggregation === 'YOUTH_MALE') {
        bar.male += val;
      } else if (r.disaggregation === 'FEMALE' || r.disaggregation === 'YOUTH_FEMALE') {
        bar.female += val;
      }
    }

    if (r.rowKind === 'INDICATOR') {
      const tr = r[track];
      bar.age15_17 += tr.age15_17 ?? 0;
      bar.age18_34 += tr.age18_34 ?? 0;
      bar.age35_59 += tr.age35_59 ?? 0;
      bar.age60_64 += tr.age60_64 ?? 0;

      if (r.activityOromo.toLowerCase().includes('dargaggootaa') || r.activityOromo.toLowerCase().includes('namoota')) {
        bar.permanentTotal += tVal(r.permanent);
        bar.temporaryTotal += tVal(r.temporary);
        bar.combinedTotal += tVal(r.combined);
      }
    }

    sectorMap.set(meta.key, bar);
  }

  return Array.from(sectorMap.values()).filter(
    (b) =>
      b.male > 0 ||
      b.female > 0 ||
      b.age15_17 > 0 ||
      b.age18_34 > 0 ||
      b.age35_59 > 0 ||
      b.age60_64 > 0 ||
      b.combinedTotal > 0
  );
}


// ==================== 6. ETHIOPIAN FISCAL CALENDAR & DUPLICATE PREVENTION (§8) ====================

export function resolveEthiopianPeriodBoundaries(
  fiscalYearEfy: string,
  monthOromoOrEnglish: string
): {
  monthOrder: number;
  quarterCode: 'Q1' | 'Q2' | 'Q3' | 'Q4';
  quarterLabelOromo: string;
  gregorianApprox: string;
} {
  const found =
    ETHIOPIAN_MONTHS.find(
      (m) =>
        monthOromoOrEnglish.toLowerCase().includes(m.oromo.toLowerCase()) ||
        monthOromoOrEnglish.toLowerCase().includes(m.english.toLowerCase())
    ) || ETHIOPIAN_MONTHS[0];

  return {
    monthOrder: found.order,
    quarterCode: found.quarter,
    quarterLabelOromo: `${found.quarterOromo} (${fiscalYearEfy})`,
    gregorianApprox: found.gregorianApprox,
  };
}

export function checkDuplicateSubmissionConflict(
  reports: StandardizedReportInstance[],
  candidate: {
    id: string;
    locationId: string;
    category: StandardizedReportCategory;
    reportingPeriodId: string;
    revisionOfReportId?: string;
  }
): { conflict: boolean; existingReportCode?: string; reason?: string } {
  if (candidate.revisionOfReportId) {
    return { conflict: false };
  }
  const existing = reports.find(
    (r) =>
      r.id !== candidate.id &&
      r.locationId === candidate.locationId &&
      r.category === candidate.category &&
      r.reportingPeriodId === candidate.reportingPeriodId &&
      (r.status === 'APPROVED' || r.status === 'ARCHIVED')
  );
  if (existing) {
    return {
      conflict: true,
      existingReportCode: existing.reportCode,
      reason: `An approved report (${existing.reportCode}) already exists for this institution, category, and reporting period. Create an authorized revision instead.`,
    };
  }
  return { conflict: false };
}

// ==================== 7. BQQU SMART M01–M15 AUTO-POPULATION ENGINE (§9) ====================

export interface AutoSyncReportResult {
  updatedRowsCount: number;
  missingSourceModules: ModuleCode[];
  restrictedM15Count: number | null;
  appliedDetails: Array<{ rowId: string; module: ModuleCode; value: number; field: string }>;
}

export function syncAgLandRowsFromBqquModules(
  rows: AgLandActivityRow[],
  state: CentralAppState,
  currentUser: UserAccount,
  mappings: ModuleIntegrationMapping[]
): {
  edits: Record<string, Partial<AgLandActivityRow>>;
  summary: AutoSyncReportResult;
} {
  const edits: Record<string, Partial<AgLandActivityRow>> = {};
  const missingSet = new Set<ModuleCode>();
  const appliedDetails: AutoSyncReportResult['appliedDetails'] = [];

  const enforceStrictScope = state.config.enforceStrictLocationScope;
  const scopedRecords = filterReadableRecords(
    currentUser,
    state.records,
    state.locations,
    enforceStrictScope
  );
  const scopedPerfIndicators = filterReadablePerformanceIndicators(
    currentUser,
    state.performanceIndicators,
    state.locations,
    enforceStrictScope
  );
  const scopedLegacyIndicators = filterReadableIndicators(
    currentUser,
    state.indicators,
    state.locations,
    enforceStrictScope
  );

  const allowedMappingModules = new Set<ModuleCode>(
    mappings.length > 0
      ? mappings.map((m) => m.sourceModule)
      : (['M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10', 'M11', 'M12', 'M13', 'M14', 'M15'] as ModuleCode[])
  );

  const assignRowEdit = (
    rowId: string,
    mod: ModuleCode,
    value: number,
    fallbackMatcher?: (r: AgLandActivityRow) => boolean
  ) => {
    const targetRow = rows.find((r) => r.id === rowId || (fallbackMatcher ? fallbackMatcher(r) : false));
    if (!targetRow) return;
    if ((targetRow.manualOverrideFields || []).includes('monthlyActual')) return;
    edits[targetRow.id] = {
      monthlyActual: Number.isFinite(value) ? Number(value.toFixed(2)) : 0,
      autoPopulatedFromModule: mod,
      lastModifiedBy: currentUser.id,
      lastModifiedAt: Date.now(),
    };
    appliedDetails.push({
      rowId: targetRow.id,
      module: mod,
      value: edits[targetRow.id].monthlyActual as number,
      field: 'monthlyActual',
    });
  };

  let restrictedM15Count: number | null = null;

  const modules: ModuleCode[] = [
    'M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10', 'M11', 'M12', 'M13', 'M14', 'M15',
  ];

  for (const mod of modules) {
    if (!allowedMappingModules.has(mod)) continue;

    if (mod === 'M15') {
      if (!canReadConfidential(currentUser, 'CONFIDENTIAL_M15')) {
        missingSet.add('M15');
        restrictedM15Count = null;
        continue;
      }
      const m15Recs = scopedRecords.filter(
        (r) => r.module === 'M15' && (r.status === 'APPROVED' || r.status === 'VERIFIED')
      );
      restrictedM15Count = m15Recs.length;
      assignRowEdit(
        'ag-4337',
        'M15',
        m15Recs.length,
        (r) => r.tlCode === '9' && r.activityOromo.includes('Komii')
      );
      continue;
    }

    if (mod === 'M14') {
      if (!canAccessModule(currentUser, 'M14')) {
        missingSet.add('M14');
        continue;
      }
      const totalIndicators = scopedPerfIndicators.length + scopedLegacyIndicators.length;
      if (totalIndicators === 0) {
        missingSet.add('M14');
        continue;
      }
      assignRowEdit('ag-1647', 'M14', totalIndicators);
      continue;
    }

    if (!canAccessModule(currentUser, mod)) {
      missingSet.add(mod);
      continue;
    }

    const recs = scopedRecords.filter(
      (r) => r.module === mod && (r.status === 'APPROVED' || r.status === 'VERIFIED')
    );
    if (recs.length === 0) {
      missingSet.add(mod);
      continue;
    }

    switch (mod) {
      case 'M01':
        assignRowEdit('ag-0021', 'M01', recs.length);
        break;
      case 'M02':
        assignRowEdit('ag-0009', 'M02', recs.length);
        break;
      case 'M03': {
        const trainees = recs.reduce(
          (sum, r) =>
            sum + (r.quantity ?? ((r.maleParticipants || 0) + (r.femaleParticipants || 0) || 1)),
          0
        );
        assignRowEdit('ag-0082', 'M03', trainees);
        break;
      }
      case 'M04': {
        const issued = recs.filter((r) => r.movementType === 'ISSUE');
        const source = issued.length > 0 ? issued : recs;
        const distributedQty = source.reduce((sum, r) => sum + (r.quantity ?? 0), 0);
        assignRowEdit('ag-0254', 'M04', distributedQty);
        break;
      }
      case 'M05': {
        const areaHa = recs.reduce((sum, r) => sum + (r.commandAreaHa ?? r.quantity ?? 0), 0);
        assignRowEdit('ag-0127', 'M05', recs.length);
        assignRowEdit('ag-0656', 'M05', areaHa);
        break;
      }
      case 'M06':
        assignRowEdit('ag-0221', 'M06', recs.length);
        break;
      case 'M07':
        assignRowEdit('ag-1408', 'M07', recs.length);
        break;
      case 'M08': {
        const bundKm = recs.reduce((sum, r) => sum + (r.quantity ?? 0), 0);
        assignRowEdit('ag-1450', 'M08', recs.length);
        assignRowEdit('ag-1800', 'M08', bundKm);
        break;
      }
      case 'M09': {
        const seedlings = recs.reduce(
          (sum, r) => sum + (r.seedlingsProduced ?? r.quantity ?? 0),
          0
        );
        assignRowEdit('ag-0263', 'M09', seedlings);
        break;
      }
      case 'M10': {
        const aggregatedCrop = recs.reduce((sum, r) => sum + (r.quantity ?? 0), 0);
        assignRowEdit('ag-0433', 'M10', aggregatedCrop);
        break;
      }
      case 'M11':
        assignRowEdit('ag-1246', 'M11', recs.length);
        break;
      case 'M12': {
        const vaccinatedHeads = recs.reduce((sum, r) => sum + (r.quantity ?? 1), 0);
        assignRowEdit('ag-1470', 'M12', vaccinatedHeads);
        break;
      }
      case 'M13': {
        const beneficiaries = recs.reduce((sum, r) => sum + (r.quantity ?? 1), 0);
        const transferredEtb = recs.reduce(
          (sum, r) => sum + (r.transferAmountEtb ?? r.financialAmountEtb ?? 0),
          0
        );
        assignRowEdit('ag-1666', 'M13', beneficiaries);
        assignRowEdit('ag-1667', 'M13', transferredEtb);
        break;
      }
    }
  }

  return {
    edits,
    summary: {
      updatedRowsCount: Object.keys(edits).length,
      missingSourceModules: Array.from(missingSet),
      restrictedM15Count,
      appliedDetails,
    },
  };
}

export function computeMeanDataQualityScore(
  reports: StandardizedReportInstance[]
): number | null {
  const audited = reports.filter(
    (r) => r.lastIntegrityAudit && typeof r.lastIntegrityAudit.score === 'number'
  );
  if (audited.length === 0) return null;
  const total = audited.reduce((sum, r) => sum + (r.lastIntegrityAudit!.score ?? 0), 0);
  return Math.round(total / audited.length);
}
