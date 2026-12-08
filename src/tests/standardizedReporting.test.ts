import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { beforeEach, describe, expect, it } from 'vitest';
import { createInitialSeedState } from '../data/seedData';
import {
  DEFAULT_FORMULA_RULE,
  ETHIOPIAN_MONTHS,
  getSeededBudgetRows,
  getSeededChuRows,
  getSeededUnkaaRows,
} from '../data/standardizedWorkbookSeed';
import {
  buildBudgetDistributionSeries,
  buildChuEmploymentChartData,
  buildMonthlyProgressSeries,
  checkDuplicateSubmissionConflict,
  computeAgLandRowMetrics,
  computeBudgetLineMetrics,
  computeChuCombinedFromTracks,
  computeChuTrackMetrics,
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
} from '../lib/standardizedCalculations';
import {
  buildStandardizedExcelWorkbook,
  buildStandardizedPdfDocument,
  buildVisualAnalyticsPdfDocument,
  parseExcelWorkbookToTemplates,
} from '../lib/excelAndPdfEngine';
import {
  CURRENT_SCHEMA_VERSION,
  LKG_STORAGE_KEY,
  STATE_STORAGE_KEY,
  estimateStorageFootprintBytes,
  loadStateFromLocalStorage,
  migrateAppState,
  saveStateImmediately,
} from '../lib/offlineStorage';
import type { ChuActivityRow, StandardizedReportInstance, StandardizedTemplate } from '../types/standardizedReporting';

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

const FIXTURE_XLSX_PATH = path.resolve(
  __dirname,
  'fixtures',
  'Baddannoo_Gabaasa_Waajjira_Qonnaa_fi_Lafaa_Ji_a_Adoolessa_Bara_2018.xlsx'
);

describe('Standardized Agricultural Planning & Reporting System (Acceptance Criteria 1–20)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('1–3. Imports full 4,345 Unkaa Ag/Land rows without truncation, preserving Oromo labels, normalized TL codes, units & numeric figures', () => {
    const rows = getSeededUnkaaRows();
    expect(rows.length).toBe(4345);

    // Check normalized TL codes (no IEEE float tail 1.1000000000000001)
    const row11 = rows.find((r) => r.tlCode === '1.1');
    expect(row11).toBeDefined();
    expect(row11?.activityOromo).toContain('Godina');

    // Check populated figures matching source sheet
    const woredaFarmers = rows.find((r) => r.id === 'ag-0036');
    expect(woredaFarmers).toBeDefined();
    expect(woredaFarmers?.activityOromo).toContain('Qonnan Bulaa A/H/Warraa');
    expect(woredaFarmers?.annualPlan).toBe(45320);
    expect(woredaFarmers?.cumulativeActual).toBe(45320);

    const irrigationHeadFarmers = rows.find((r) => r.id === 'ag-0021');
    expect(irrigationHeadFarmers?.annualPlan).toBe(31019);
    expect(irrigationHeadFarmers?.cumulativeActual).toBeNull();

    // Check Column D livestock group propagation where Col B is blank (rows ~2874-2885)
    const bushaayee = rows.find((r) => r.reservedGroup === 'Bushaayee');
    expect(bushaayee).toBeDefined();
    expect(bushaayee?.unitNormalized).not.toBe('"');
  });

  it('4–6. Percentage engine handles normal ratios, zero/null denominators (N/A), null vs zero distinction, configurable denominators & >100% flags', () => {
    const zeroDen = computeSafePercentage(25, 0, 'Test Formula');
    expect(zeroDen.value).toBeNull();
    expect(zeroDen.display).toBe('N/A');
    expect(zeroDen.status).toBe('ZERO_DENOMINATOR');

    const missingNum = computeSafePercentage(null, 100, 'Test Formula');
    expect(missingNum.value).toBeNull();
    expect(missingNum.display).toBe('N/A');
    expect(missingNum.status).toBe('MISSING_DATA');

    const zeroAchievement = computeSafePercentage(0, 100, 'Test Formula', 1);
    expect(zeroAchievement.value).toBe(0);
    expect(zeroAchievement.display).toBe('0.0%');
    expect(zeroAchievement.status).toBe('OK');

    const overTarget = computeSafePercentage(135, 100, 'Test Formula', 1, true);
    expect(overTarget.value).toBe(135);
    expect(overTarget.display).toBe('135.0%');
    expect(overTarget.exceedsTarget).toBe(true);
    expect(overTarget.status).toBe('EXCEEDS_TARGET');

    // Test configurable denominator switching Monthly % denominator from Monthly Plan to Annual Plan
    const row = getSeededUnkaaRows().find((r) => r.annualPlan === 45320 && r.monthlyActual !== null) || {
      ...getSeededUnkaaRows()[0],
      annualPlan: 200,
      monthlyPlan: 50,
      monthlyActual: 50,
      quarterlyPlan: 100,
      quarterlyActual: 50,
      cumulativePlan: 100,
      cumulativeActual: 50,
    };
    const defaultMetrics = computeAgLandRowMetrics(row, DEFAULT_FORMULA_RULE);
    const annualDenomMetrics = computeAgLandRowMetrics(row, {
      ...DEFAULT_FORMULA_RULE,
      monthlyMode: 'ANNUAL_PLAN',
    });
    expect(defaultMetrics.monthlyPct.formulaUsed).toContain('Monthly Plan');
    expect(annualDenomMetrics.monthlyPct.formulaUsed).toContain('Annual Plan');
  });

  it('7–8. CHU dataset preserves 198 rows, Permanent/Temporary/Combined tracks, age bands 15–64, gender reconciliation & unique ID deduplication', () => {
    const chuRows = getSeededChuRows();
    expect(chuRows.length).toBe(198);

    // Permanent + Temporary summation into Combined
    const combined = computeChuCombinedFromTracks(
      {
        annualPlan: 40,
        periodPlan: 10,
        periodActual: 12,
        cumulativePlan: 10,
        cumulativeActual: 12,
        age15_17: 1,
        age18_34: 8,
        age35_59: 3,
        age60_64: 0,
      },
      {
        annualPlan: 60,
        periodPlan: 15,
        periodActual: 15,
        cumulativePlan: 15,
        cumulativeActual: 15,
        age15_17: 2,
        age18_34: 10,
        age35_59: 3,
        age60_64: 0,
      }
    );
    expect(combined.annualPlan).toBe(100);
    expect(combined.cumulativeActual).toBe(27);
    const trackMetrics = computeChuTrackMetrics(combined, 'Combined');
    expect(trackMetrics.ageGroupSum).toBe(27);
    expect(trackMetrics.annualPct.value).toBe(27);

    // Unique beneficiary deduplication vs aggregate fallback
    const sampleRows: ChuActivityRow[] = [
      {
        ...chuRows[2],
        deduplicationMode: 'UNIQUE_BENEFICIARY_ID',
        uniqueBeneficiaryIds: ['BEN-101', 'BEN-102'],
      },
      {
        ...chuRows[3],
        deduplicationMode: 'UNIQUE_BENEFICIARY_ID',
        uniqueBeneficiaryIds: ['BEN-102', 'BEN-103'],
      },
    ];
    const dedup = deduplicateChuBeneficiaries(sampleRows);
    expect(dedup.verifiedUniqueIdsCount).toBe(3);
    expect(dedup.duplicateIdsDetected).toEqual(['BEN-102']);
  });

  it('9–10. Budget dataset preserves 56 lines and official accounting codes, computes utilization/variance/overspend & refuses to fake missing actuals', () => {
    const budgetRows = getSeededBudgetRows();
    expect(budgetRows.length).toBe(56);

    const codes = new Set(budgetRows.map((b) => b.budgetCode).filter(Boolean));
    for (const expectedCode of ['211-01-01', '6111', '6131', '6212', '6320', '6416']) {
      expect(codes.has(expectedCode)).toBe(true);
    }

    // Blank ledger from source sample must report unavailable / N/A
    const initialSum = summarizeBudgetReport(budgetRows);
    expect(initialSum.expenditureLedgerAvailable).toBe(false);
    expect(initialSum.utilizationPct.display).toBe('N/A');

    // Recorded ledger computes utilization, variance, remaining, and overspending flag accurately
    const line6111 = budgetRows.find((b) => b.budgetCode === '6111')!;
    const populatedMetrics = computeBudgetLineMetrics({
      ...line6111,
      annualBudgetPlan: 500000,
      cumulativePlan: 125000,
      cumulativeActual: 600000,
      periodPlan: 40000,
      periodActual: 45000,
      expenditureLedgerAvailable: true,
    });
    expect(populatedMetrics.annualUtilizationPct.value).toBe(120);
    expect(populatedMetrics.variance).toBe(-475000);
    expect(populatedMetrics.remainingAnnualAllocation).toBe(-100000);
    expect(populatedMetrics.overspendingFlag).toBe(true);
  });

  it('11. Consolidated report links A, B, and C without blending unrelated metrics', () => {
    const state = createInitialSeedState();
    const cons = state.standardizedReports.find((r) => r.category === 'D_CONSOLIDATED')!;
    expect(cons.linkedAgLandReportId).toBe('std-rep-agland-2018-01');
    expect(cons.linkedChuReportId).toBe('std-rep-chu-2018-01');
    expect(cons.linkedBudgetReportId).toBe('std-rep-budget-2018-01');
    expect(cons.narrative.majorAchievements.length).toBeGreaterThan(20);
  });

  it('12. Live Excel importer parses original Baddannoo .xlsx workbook and generates reconciliation report', () => {
    const buf = fs.readFileSync(FIXTURE_XLSX_PATH);
    const report = parseExcelWorkbookToTemplates(
      new Uint8Array(buf),
      "Baddannoo_Gabaasa_Waajjira_Qonnaa_fi_Lafaa_Ji'a_Adoolessa_Bara_2018.xlsx"
    );
    expect(report.sheetNames.length).toBe(3);
    expect(report.importedActivitiesCount).toBeGreaterThanOrEqual(4300);
    expect(report.importedChuRowsCount).toBeGreaterThanOrEqual(190);
    expect(report.importedBudgetRowsCount).toBeGreaterThanOrEqual(50);
    expect(report.importedFormulasCount).toBeGreaterThan(100);
    expect(report.parsedAgLandRows.find((r) => r.tlCode === '1.1')).toBeDefined();
  });

  it('13–14. Offline multi-sheet Excel (.xlsx) and institutional PDF exports succeed cleanly', () => {
    const state = createInitialSeedState();
    const ag = state.standardizedReports.find((r) => r.category === 'A_AG_LAND')!;
    const chu = state.standardizedReports.find((r) => r.category === 'B_CHU_EMPLOYMENT')!;
    const bud = state.standardizedReports.find((r) => r.category === 'C_BUDGET_EXPENDITURE')!;
    const cons = state.standardizedReports.find((r) => r.category === 'D_CONSOLIDATED')!;

    const wb = buildStandardizedExcelWorkbook({
      agLandReport: ag,
      chuReport: chu,
      budgetReport: bud,
      consolidatedReport: cons,
      templates: state.standardizedTemplates,
      includeEnglish: true,
    });
    expect(wb.SheetNames).toEqual([
      'Unkaa Qonnaa fi Lafaa',
      'CHU Employment',
      'Budget & Expenditure',
      'Metadata & Audit',
    ]);
    const writtenXlsx = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    expect(writtenXlsx.byteLength).toBeGreaterThan(50000);

    const pdf = buildStandardizedPdfDocument({
      report: cons,
      templates: state.standardizedTemplates,
      linkedAgLand: ag,
      linkedChu: chu,
      linkedBudget: bud,
      includeEnglish: true,
      maxAgLandRows: 40,
    });
    const pdfBytes = pdf.output('arraybuffer');
    expect(pdfBytes.byteLength).toBeGreaterThan(5000);
    expect(pdf.getNumberOfPages()).toBeGreaterThanOrEqual(3);
  });

  it('15. Template versioning preserves historical v1 reports untouched when v2 is published with row retirement and overrides', () => {
    const state = createInitialSeedState();
    const baseTpl = state.standardizedTemplates.find((t) => t.id === 'std-tpl-agland')!;
    const v1Report: StandardizedReportInstance = {
      ...state.standardizedReports.find((r) => r.templateId === baseTpl.id)!,
      templateVersion: 1,
    };

    const customRow = {
      ...getSeededUnkaaRows()[0],
      id: 'ag-v2-extra',
      tlCode: '15.9',
      activityOromo: 'Hojii Haaraa v2',
      sortOrder: 9999,
    };

    const v2Tpl: StandardizedTemplate = {
      ...baseTpl,
      currentVersion: 2,
      versions: [
        ...baseTpl.versions.map((v) => ({ ...v, status: 'RETIRED' as const })),
        {
          ...baseTpl.versions[0],
          versionNumber: 2,
          status: 'PUBLISHED',
          addedAgLandRows: [customRow],
          retiredRowIds: ['ag-0005'],
          rowOverrides: { 'ag-0006': { tlCode: '1-V2' } },
        },
      ],
    };

    const v1Materialized = materializeAgLandRows(v1Report, v2Tpl);
    expect(v1Materialized.some((r) => r.id === 'ag-v2-extra')).toBe(false);
    expect(v1Materialized.some((r) => r.id === 'ag-0005')).toBe(true);

    const v2Report: StandardizedReportInstance = { ...v1Report, id: 'rep-v2', templateVersion: 2 };
    const v2Materialized = materializeAgLandRows(v2Report, v2Tpl);
    expect(v2Materialized.some((r) => r.id === 'ag-v2-extra')).toBe(true);
    expect(v2Materialized.some((r) => r.id === 'ag-0005')).toBe(false);
    expect(v2Materialized.find((r) => r.id === 'ag-0006')?.tlCode).toBe('1-V2');
  });

  it('16. Ethiopian Fiscal Calendar (Adoolessa..Waxabajjii) resolves Q1..Q4 and blocks duplicate approved submissions', () => {
    expect(ETHIOPIAN_MONTHS).toHaveLength(12);
    expect(resolveEthiopianPeriodBoundaries('2018/2019', 'Adoolessa').quarterCode).toBe('Q1');
    expect(resolveEthiopianPeriodBoundaries('2018/2019', 'Onkololeessa').quarterCode).toBe('Q2');
    expect(resolveEthiopianPeriodBoundaries('2018/2019', 'Amajjii').quarterCode).toBe('Q3');
    expect(resolveEthiopianPeriodBoundaries('2018/2019', 'Waxabajjii').quarterCode).toBe('Q4');

    const state = createInitialSeedState();
    const existingApproved: StandardizedReportInstance = {
      ...state.standardizedReports[0],
      id: 'rep-approved-1',
      status: 'APPROVED',
    };

    const dupBlock = checkDuplicateSubmissionConflict([existingApproved], {
      id: 'rep-duplicate-attempt',
      locationId: existingApproved.locationId,
      category: existingApproved.category,
      reportingPeriodId: existingApproved.reportingPeriodId,
    });
    expect(dupBlock.conflict).toBe(true);

    const revisionAllowed = checkDuplicateSubmissionConflict([existingApproved], {
      id: 'rep-revision-2',
      locationId: existingApproved.locationId,
      category: existingApproved.category,
      reportingPeriodId: existingApproved.reportingPeriodId,
      revisionOfReportId: existingApproved.id,
    });
    expect(revisionAllowed.conflict).toBe(false);
  });

  it('17. BQQU M01–M15 sync respects RBAC and strictly enforces M15 aggregate-only privacy (no PII)', () => {
    const state = createInitialSeedState();
    const daUser = state.users.find((u) => u.id === 'usr-da-01')!;
    const adminUser = state.users.find((u) => u.id === 'usr-admin-01')!;
    const agRows = getSeededUnkaaRows();

    const daSync = syncAgLandRowsFromBqquModules(
      agRows,
      state,
      daUser,
      state.moduleIntegrationMappings
    );
    expect(daSync.summary.restrictedM15Count).toBeNull();

    const adminSync = syncAgLandRowsFromBqquModules(
      agRows,
      state,
      adminUser,
      state.moduleIntegrationMappings
    );
    expect(typeof adminSync.summary.restrictedM15Count).toBe('number');
    expect(JSON.stringify(adminSync.edits)).not.toContain('complainantName');
  });

  it('18. Data quality & cross-table reconciliation catches cumulative errors, CHU mismatches & budget overspending', () => {
    const state = createInitialSeedState();
    const agReport = state.standardizedReports.find((r) => r.category === 'A_AG_LAND')!;
    const agRows = materializeAgLandRows(agReport, state.standardizedTemplates[0]);
    agRows[5] = {
      ...agRows[5],
      monthlyActual: 120,
      quarterlyActual: 80,
      cumulativeActual: 60,
    };
    const agCheck = runAgLandDataQualityAndReconciliation(agRows, agReport, state);
    expect(agCheck.issues.some((i) => i.category === 'INCONSISTENT_CUMULATIVE')).toBe(true);
    expect(agCheck.reconciliations.some((r) => r.status === 'DISCREPANCY')).toBe(true);

    const chuRows = getSeededChuRows();
    chuRows[2] = {
      ...chuRows[2],
      permanent: { ...chuRows[2].permanent, annualPlan: 10 },
      temporary: { ...chuRows[2].temporary, annualPlan: 15 },
      combined: { ...chuRows[2].combined, annualPlan: 50 },
    };
    const chuCheck = runChuDataQualityAndReconciliation(chuRows);
    expect(chuCheck.issues.some((i) => i.category === 'INCONSISTENT_EMPLOYMENT_TOTAL')).toBe(true);

    const budRows = getSeededBudgetRows();
    budRows[1] = {
      ...budRows[1],
      annualBudgetPlan: 1000,
      cumulativeActual: 1500,
      expenditureLedgerAvailable: true,
    };
    const budCheck = runBudgetDataQualityAndReconciliation(budRows);
    expect(budCheck.issues.some((i) => i.category === 'OVERSPENDING')).toBe(true);
  });

  it('19–20. Full offline persistence round-trip & v5->v6 migration preserve sparse edits safely inside localStorage quota', () => {
    const seed = createInitialSeedState();
    // Simulate legacy pre-v6 stored object
    const legacyState = {
      ...seed,
      schemaVersion: 5,
      standardizedTemplates: undefined,
      standardizedReports: undefined,
      moduleIntegrationMappings: undefined,
    };
    const migrated = migrateAppState(legacyState, seed);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.standardizedTemplates.length).toBe(4);
    expect(migrated.standardizedReports.length).toBe(4);
    expect(migrated.moduleIntegrationMappings.length).toBe(15);

    // Apply sparse edit and verify round-trip save/reload
    migrated.standardizedReports[0] = {
      ...migrated.standardizedReports[0],
      agLandRowEdits: { 'ag-0021': { monthlyActual: 9876 } },
    };

    const footprint = estimateStorageFootprintBytes(migrated);
    expect(footprint.localStoragePercentOf5Mb).toBeLessThan(20);

    const saved = saveStateImmediately(migrated);
    expect(saved.ok).toBe(true);
    expect(localStorage.getItem(STATE_STORAGE_KEY)).not.toBeNull();
    expect(localStorage.getItem(LKG_STORAGE_KEY)).not.toBeNull();

    const reloaded = loadStateFromLocalStorage(seed);
    const agRep = reloaded.standardizedReports.find((r) => r.category === 'A_AG_LAND')!;
    const materialized = materializeAgLandRows(agRep, reloaded.standardizedTemplates[0]);
    expect(materialized.find((r) => r.id === 'ag-0021')?.monthlyActual).toBe(9876);
  });

  it('21. Background Data Integrity Engine flags Monthly/Quarterly discrepancies, Actual vs. Plan variances & scores reports for pre-approval guidance', () => {
    const state = createInitialSeedState();
    const rawAg = state.standardizedReports.find((r) => r.category === 'A_AG_LAND')!;
    const cleanBud = state.standardizedReports.find((r) => r.category === 'C_BUDGET_EXPENDITURE')!;

    // Raw imported Baddannoo workbook already has genuine M/Q & variance discrepancies surfaced by the engine
    const rawAgAudit = evaluateReportIntegrity(rawAg, state, state.standardizedTemplates);
    expect(rawAgAudit.dataQualityScore).toBeGreaterThanOrEqual(0);
    expect(rawAgAudit.dataQualityScore).toBeLessThanOrEqual(100);
    expect(rawAgAudit.monthlyQuarterlyDiscrepancies).toBeGreaterThan(0);
    expect(rawAgAudit.actualVsPlanVarianceWarnings).toBeGreaterThan(0);
    expect(rawAgAudit.topGuidanceSteps.length).toBeGreaterThan(0);

    // Clean baseline Budget report scores high (>= 85) and is approval-ready
    const cleanAudit = evaluateReportIntegrity(cleanBud, state, state.standardizedTemplates);
    expect(cleanAudit.dataQualityScore).toBeGreaterThanOrEqual(85);
    expect(cleanAudit.readinessForApproval).toBe('READY');

    // Inject Period > Cumulative discrepancy, >=20% Actual vs. Plan variance, and Overspending error
    const firstLine = getSeededBudgetRows().find((r) => r.rowKind === 'LINE_ITEM')!;
    const brokenBud: StandardizedReportInstance = {
      ...cleanBud,
      budgetRowEdits: {
        ...cleanBud.budgetRowEdits,
        [firstLine.id]: {
          annualBudgetPlan: 100000,
          periodPlan: 80000,
          cumulativePlan: 50000, // periodPlan > cumulativePlan -> M/Q discrepancy
          periodActual: 150000,
          cumulativeActual: 120000, // periodActual > cumulativeActual + overspending + >100% variance
          expenditureLedgerAvailable: true,
        },
      },
    };

    const brokenAudit = evaluateReportIntegrity(brokenBud, state, state.standardizedTemplates);
    expect(brokenAudit.monthlyQuarterlyDiscrepancies).toBeGreaterThanOrEqual(2);
    expect(brokenAudit.actualVsPlanVarianceWarnings).toBeGreaterThanOrEqual(1);
    expect(brokenAudit.errorCount).toBeGreaterThanOrEqual(1);
    expect(brokenAudit.readinessForApproval).toBe('BLOCKED');
    expect(brokenAudit.dataQualityScore).toBeLessThan(cleanAudit.dataQualityScore);
    expect(brokenAudit.topGuidanceSteps.length).toBeGreaterThan(0);
    expect(brokenAudit.topGuidanceSteps[0].actionGuidance.length).toBeGreaterThan(10);

    const sweep = runBackgroundIntegritySweep({
      ...state,
      standardizedReports: state.standardizedReports.map((r) => (r.id === brokenBud.id ? brokenBud : r)),
    });
    expect(sweep.totalReportsChecked).toBe(4);
    expect(sweep.blockedCount).toBeGreaterThanOrEqual(1);
    expect(sweep.auditsByReportId[brokenBud.id].dataQualityScore).toBe(brokenAudit.dataQualityScore);
  });

  it('22. Visualization data builders reflect saved report updates dynamically and buildVisualAnalyticsPdfDocument generates multi-page PDF', () => {
    const state = createInitialSeedState();
    const ag = state.standardizedReports.find((r) => r.category === 'A_AG_LAND')!;
    const chu = state.standardizedReports.find((r) => r.category === 'B_CHU_EMPLOYMENT')!;
    const bud = state.standardizedReports.find((r) => r.category === 'C_BUDGET_EXPENDITURE')!;

    // Update a Category A row and verify monthly progress series reacts
    const updatedAg: StandardizedReportInstance = {
      ...ag,
      agLandRowEdits: {
        ...ag.agLandRowEdits,
        'ag-0021': {
          monthlyPlan: 100,
          monthlyActual: 85,
          quarterlyPlan: 200,
          quarterlyActual: 170,
          cumulativePlan: 200,
          cumulativeActual: 170,
        },
      },
    };

    const series = buildMonthlyProgressSeries([updatedAg], state.standardizedTemplates, updatedAg.id);
    expect(series.fiscalMonths).toHaveLength(12);
    const adoolessa = series.fiscalMonths.find((m) => m.monthOromo === 'Adoolessa');
    expect(adoolessa?.hasSavedReport).toBe(true);
    expect(adoolessa?.monthlyAchievementPct).not.toBeNull();
    expect(series.functionalCategories.length).toBeGreaterThan(5);

    // Update a Category C LINE_ITEM budget row actual and verify Pie Chart builder switches to live financial actuals
    const firstBudgetLine = getSeededBudgetRows().find((r) => r.rowKind === 'LINE_ITEM')!;
    const budRows = materializeBudgetRows(
      {
        ...bud,
        budgetRowEdits: {
          [firstBudgetLine.id]: {
            annualBudgetPlan: 500000,
            cumulativeActual: 320000,
            expenditureLedgerAvailable: true,
          },
        },
      },
      state.standardizedTemplates.find((t) => t.id === bud.templateId)
    );
    const pieData = buildBudgetDistributionSeries(budRows, 'ACTUAL');
    expect(pieData.hasFinancialActuals).toBe(true);
    expect(pieData.totalValue).toBeGreaterThanOrEqual(320000);
    expect(pieData.slices.length).toBeGreaterThan(0);

    // Update CHU rows with Male/Female + Age Bands and verify stacked bar builder
    const seededChu = getSeededChuRows();
    const chuRows = materializeChuRows(
      {
        ...chu,
        chuRowEdits: {
          [seededChu[3].id]: {
            combined: {
              ...seededChu[3].combined,
              cumulativeActual: 60,
              age15_17: 5,
              age18_34: 40,
              age35_59: 15,
              age60_64: 0,
            },
          },
        },
      },
      state.standardizedTemplates.find((t) => t.id === chu.templateId)
    );
    const chuBars = buildChuEmploymentChartData(chuRows, 'combined');
    expect(chuBars.length).toBeGreaterThan(0);
    expect(chuBars.some((b) => b.age18_34 >= 40 || b.male + b.female > 0)).toBe(true);

    // Build 3-page landscape visual analytics PDF without DOM canvas
    const pdf = buildVisualAnalyticsPdfDocument({
      reportTitle: updatedAg.header.reportTitle,
      institutionSubtitle: 'Bedeno Woreda · EFY 2018/2019',
      dataQualityScore: 88,
      charts: [
        {
          title: 'Monthly Progress',
          subtitle: 'Adoolessa',
          summaryHeaders: ['Month', 'Monthly %'],
          summaryRows: [['Adoolessa', `${adoolessa?.monthlyAchievementPct ?? 'N/A'}%`]],
        },
        {
          title: 'Budget Distribution',
          subtitle: 'Actual ETB',
          summaryHeaders: ['Category', 'Share %'],
          summaryRows: pieData.slices.slice(0, 3).map((s) => [s.name, `${s.sharePct}%`]),
        },
        {
          title: 'CHU Employment',
          subtitle: 'Gender & Age',
          summaryHeaders: ['Sector', 'Male', 'Female'],
          summaryRows: chuBars.slice(0, 3).map((b) => [b.sectorLabel, b.male, b.female]),
        },
      ],
    });
    expect(pdf.getNumberOfPages()).toBe(3);
    expect(pdf.output('arraybuffer').byteLength).toBeGreaterThan(2000);
  });
});
