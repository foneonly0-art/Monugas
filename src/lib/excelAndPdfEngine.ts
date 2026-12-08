import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  AgLandActivityRow,
  BudgetLineRow,
  ChuActivityRow,
  ExcelImportReconciliationReport,
  StandardizedReportHeader,
  StandardizedReportInstance,
  StandardizedTemplate,
} from '../types/standardizedReporting';
import {
  computeAgLandRowMetrics,
  computeBudgetLineMetrics,
  computeChuTrackMetrics,
  materializeAgLandRows,
  materializeBudgetRows,
  materializeChuRows,
  summarizeBudgetReport,
} from './standardizedCalculations';
import {
  APPROVED_294_MASTER_HEADERS,
  APPROVED_CANONICAL_ACTIVITIES,
  DEPARTMENT_REPORTING_CONFIGS,
  aggregateContextualEntriesMetrics,
  computeMasterVarianceAndAchievement,
  evaluateReportEvidenceCompleteness,
} from './reportingEngine';
import type { CanonicalActivityBaseline } from '../data/approvedBaseline/referenceRegisters';
import type { AnnualPlan, MonthlyPlan, QuarterlyPlan, WeeklyPlan } from '../types/bqqu';
import type { EvidenceAttachmentRecord } from './apiContracts';
import { triggerBinaryDownload, triggerFileDownload } from './validation';

function normalizeExcelCode(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const s = String(raw).trim();
  if (/^\d+\.\d{10,}$/.test(s)) {
    const f = Number(s);
    if (!Number.isNaN(f)) {
      return Number(f.toFixed(6)).toString();
    }
  }
  return s;
}

function parseExcelNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Number(raw.toFixed(4)) : null;
  }
  const s = String(raw).trim();
  if (!s || s.startsWith('#') || s === '-' || s.toUpperCase() === 'N/A') return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

function inferDisaggFromOromo(label: string): AgLandActivityRow['disaggregation'] {
  const l = label.trim().toLowerCase();
  if (l === 'dhi' || l === 'dhiira' || l === '*dhiira') return 'MALE';
  if (l === 'dub' || l === 'dubartii' || l === 'dubartoota' || l === '*dubartii') return 'FEMALE';
  if (l === 'durba') return 'YOUTH_FEMALE';
  if (l === 'walii gala' || l === 'waliigala' || l === 'w/gala' || l === "ida'ama" || l === 'ida’aama') return 'TOTAL';
  if (l.includes('abbaa warraa') && !l.includes('dubartoota')) return 'HOUSEHOLD_HEAD_MALE';
  if (l.includes('haadha warraa')) return 'HOUSEHOLD_HEAD_FEMALE';
  if (l.includes('dubartoota abbaa warraa qaban')) return 'WOMEN_IN_MALE_HH';
  if (l.includes('walii gala dubartoota')) return 'WOMEN_TOTAL';
  if (l === 'dargaggoota') return 'YOUTH_TOTAL';
  return 'NONE';
}

// ==================== 1. EXCEL WORKBOOK IMPORTER & RECONCILIATION (§10) ====================

export function parseExcelWorkbookToTemplates(
  buffer: ArrayBuffer | Uint8Array,
  fileName: string
): ExcelImportReconciliationReport {
  const wb = XLSX.read(buffer, { type: buffer instanceof Uint8Array ? 'array' : 'array', cellFormula: true, cellNF: true });
  const sheetNames = wb.SheetNames;
  const tableHeadings: Record<string, string[]> = {};
  const mergedHeadings: Record<string, string[]> = {};
  const unmappedColumns: ExcelImportReconciliationReport['unmappedColumns'] = [];
  const duplicateItems: ExcelImportReconciliationReport['duplicateItems'] = [];
  const unsupportedFormulas: ExcelImportReconciliationReport['unsupportedFormulas'] = [];
  const manualMappingRequirements: string[] = [];

  let importedFieldsCount = 0;
  let importedCodesCount = 0;
  let importedFormulasCount = 0;
  let missingValuesCount = 0;

  const parsedAgLandRows: AgLandActivityRow[] = [];
  const parsedChuRows: ChuActivityRow[] = [];
  const parsedBudgetRows: BudgetLineRow[] = [];

  for (const sName of sheetNames) {
    const ws = wb.Sheets[sName];
    if (!ws || !ws['!ref']) continue;

    const range = XLSX.utils.decode_range(ws['!ref']);
    const merges = (ws['!merges'] || []).map((m) => XLSX.utils.encode_range(m));
    mergedHeadings[sName] = merges;

    // Extract top 5 rows as headings
    const headings: string[] = [];
    for (let r = range.s.r; r <= Math.min(range.s.r + 4, range.e.r); r++) {
      const rowTexts: string[] = [];
      for (let c = range.s.c; c <= Math.min(range.e.c, 45); c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (cell && cell.v !== undefined && String(cell.v).trim()) {
          rowTexts.push(`${XLSX.utils.encode_col(c)}${r + 1}: ${String(cell.v).trim()}`);
        }
      }
      if (rowTexts.length) headings.push(rowTexts.slice(0, 12).join(' | '));
    }
    tableHeadings[sName] = headings;

    // Count formulas & detect unsupported formulas
    const supportedFnPattern = /^[\s=()+\-*/A-Z0-9.:,SUMIFAVERAGECOUNT]+$/i;
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (cell?.f) {
          importedFormulasCount += 1;
          if (!supportedFnPattern.test(cell.f) || /VLOOKUP|INDEX|MATCH|INDIRECT|OFFSET/i.test(cell.f)) {
            unsupportedFormulas.push({ sheet: sName, cell: addr, formula: cell.f });
          }
        }
      }
    }

    const lowerName = sName.toLowerCase();
    const isChuSheet = lowerName.includes('chu');
    const isBudgetSheet =
      lowerName.includes('sheet1') ||
      lowerName.includes('budget') ||
      lowerName.includes('baajat');

    if (isChuSheet) {
      let lastUnit = '';
      const stack: Array<{ depth: number; id: string }> = [];
      let secGroup = '';
      const seenChu = new Map<string, number[]>();

      for (let r = 5; r <= range.e.r; r++) {
        const getV = (colIdx: number) => ws[XLSX.utils.encode_cell({ r, c: colIdx })]?.v;
        const tl = normalizeExcelCode(getV(0));
        const label = String(getV(1) || '').replace(/\s+/g, ' ').trim();
        const unitOrig = String(getV(2) || '').trim();
        if (!tl && !label) continue;

        if (unitOrig === '"' || unitOrig === '>>' || unitOrig === ',,') {
          // inherit lastUnit
        } else if (unitOrig) {
          lastUnit = unitOrig;
        }
        const unitNorm = unitOrig === '"' || unitOrig === '>>' || unitOrig === ',,' ? lastUnit : unitOrig;

        if (tl === 'I' || tl === 'II') secGroup = `${tl}. ${label}`;
        const disagg = inferDisaggFromOromo(label);
        const depth =
          tl === 'I' || tl === 'II'
            ? 0
            : /^\d+$/.test(tl)
              ? 1
              : /^\d+\.\d+$/.test(tl)
                ? 2
                : disagg !== 'NONE'
                  ? 4
                  : 3;
        const rowKind: ChuActivityRow['rowKind'] =
          tl === 'I' || tl === 'II'
            ? 'SECTION'
            : /^\d+$/.test(tl)
              ? 'SUBSECTION'
              : /^\d+\.\d+$/.test(tl)
                ? 'ACTIVITY'
                : disagg === 'TOTAL'
                  ? 'SUBTOTAL'
                  : disagg !== 'NONE'
                    ? 'DISAGGREGATION'
                    : 'INDICATOR';

        while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
        const parentId = stack.length ? stack[stack.length - 1].id : null;
        const id = `imp-chu-${r + 1}`;
        if (rowKind !== 'DISAGGREGATION' && rowKind !== 'SUBTOTAL') stack.push({ depth, id });

        if (tl) {
          importedCodesCount += 1;
          const dupArr = seenChu.get(`${tl}:${label}`) || [];
          dupArr.push(r + 1);
          seenChu.set(`${tl}:${label}`, dupArr);
        }

        const readTrack = (cols: [number, number, number, number, number, number, number, number, number]) => ({
          annualPlan: parseExcelNumber(getV(cols[0])),
          periodPlan: parseExcelNumber(getV(cols[1])),
          periodActual: parseExcelNumber(getV(cols[2])),
          cumulativePlan: parseExcelNumber(getV(cols[3])),
          cumulativeActual: parseExcelNumber(getV(cols[4])),
          age15_17: parseExcelNumber(getV(cols[5])),
          age18_34: parseExcelNumber(getV(cols[6])),
          age35_59: parseExcelNumber(getV(cols[7])),
          age60_64: parseExcelNumber(getV(cols[8])),
        });

        parsedChuRows.push({
          id,
          excelRow: r + 1,
          parentId,
          depth,
          rowKind,
          tlCode: tl,
          activityOromo: label,
          activityEnglish: '',
          unitOriginal: unitOrig,
          unitNormalized: unitNorm,
          sectionGroup: secGroup,
          disaggregation: disagg,
          permanent: readTrack([3, 4, 5, 7, 8, 11, 12, 13, 14]),
          temporary: readTrack([15, 16, 17, 19, 20, 23, 24, 25, 26]),
          combined: readTrack([27, 28, 29, 31, 32, 35, 36, 37, 38]),
          verificationCount: parseExcelNumber(getV(39)),
          deduplicationMode: 'AGGREGATE_COUNT_UNVERIFIED',
          sortOrder: parsedChuRows.length + 1,
        });
      }
      importedFieldsCount += 40;
      for (const [k, rowsArr] of seenChu.entries()) {
        if (rowsArr.length > 1) {
          const [code, lbl] = k.split(':');
          duplicateItems.push({ sheet: sName, code, label: lbl, rows: rowsArr });
        }
      }
    } else if (isBudgetSheet) {
      for (let r = 3; r <= range.e.r; r++) {
        const getV = (colIdx: number) => ws[XLSX.utils.encode_cell({ r, c: colIdx })]?.v;
        const desc = String(getV(0) || '').replace(/\s+/g, ' ').trim();
        const code = String(getV(1) || '').trim();
        if (!desc && !code) continue;
        if (code) importedCodesCount += 1;
        const ann = parseExcelNumber(getV(2));
        const pPlan = parseExcelNumber(getV(3));
        const pAct = parseExcelNumber(getV(4));
        const cPlan = parseExcelNumber(getV(5));
        const cAct = parseExcelNumber(getV(6));
        if (ann === null && pAct === null && cAct === null) missingValuesCount += 1;
        const isSub = desc.toLowerCase().includes('ida') || ['Mindaa', 'Hojii Adeemsiisa', 'Kaapitaala'].includes(desc);
        parsedBudgetRows.push({
          id: `imp-bud-${r + 1}`,
          excelRow: r + 1,
          budgetCode: code,
          descriptionOromo: desc,
          descriptionEnglish: '',
          category: 'OTHER',
          rowKind: isSub ? 'SUBTOTAL' : 'LINE_ITEM',
          annualBudgetPlan: ann,
          approvedAllocation: null,
          commitmentAmount: null,
          periodPlan: pPlan,
          periodActual: pAct,
          cumulativePlan: cPlan,
          cumulativeActual: cAct,
          expenditureLedgerAvailable: pAct !== null || cAct !== null,
          sortOrder: parsedBudgetRows.length + 1,
        });
      }
      importedFieldsCount += 9;
      if (missingValuesCount > 0) {
        manualMappingRequirements.push(
          `${sName}: ${missingValuesCount} budget rows have unrecorded expenditure figures (flagged as unavailable rather than coerced to zero).`
        );
      }
    } else {
      // Main Agricultural & Land Administration sheet
      let lastUnit = '';
      let lastLabel = '';
      const stack: Array<{ depth: number; id: string }> = [];
      const seenAg = new Map<string, number[]>();

      if (range.e.c > 14) {
        for (let c = 15; c <= range.e.c; c++) {
          const hdr = ws[XLSX.utils.encode_cell({ r: 2, c })]?.v || ws[XLSX.utils.encode_cell({ r: 3, c })]?.v;
          if (hdr) {
            unmappedColumns.push({
              sheet: sName,
              column: XLSX.utils.encode_col(c),
              header: String(hdr).trim(),
            });
          }
        }
      }

      for (let r = 4; r <= range.e.r; r++) {
        const getV = (colIdx: number) => ws[XLSX.utils.encode_cell({ r, c: colIdx })]?.v;
        const tl = normalizeExcelCode(getV(0));
        const label = String(getV(1) || '').replace(/\s+/g, ' ').trim();
        const unitOrig = String(getV(2) || '').trim();
        const reservedGroup = String(getV(3) || '').replace(/\s+/g, ' ').trim();

        const annualPlan = parseExcelNumber(getV(4));
        const monthlyPlan = parseExcelNumber(getV(5));
        const monthlyActual = parseExcelNumber(getV(6));
        const quarterlyPlan = parseExcelNumber(getV(8));
        const quarterlyActual = parseExcelNumber(getV(9));
        const cumulativePlan = parseExcelNumber(getV(11));
        const cumulativeActual = parseExcelNumber(getV(12));

        const hasData =
          annualPlan !== null ||
          monthlyPlan !== null ||
          monthlyActual !== null ||
          quarterlyPlan !== null ||
          quarterlyActual !== null ||
          cumulativePlan !== null ||
          cumulativeActual !== null;

        if (!tl && !label && !unitOrig && !reservedGroup && !hasData) continue;

        if (unitOrig === '"' || unitOrig === '>>' || unitOrig === ',,') {
          // inherit
        } else if (unitOrig) {
          lastUnit = unitOrig;
        }
        const unitNorm = unitOrig === '"' || unitOrig === '>>' || unitOrig === ',,' ? lastUnit : unitOrig;
        const effectiveLabel = label || reservedGroup || (lastLabel && unitNorm ? `${lastLabel} (${unitNorm})` : '');
        if (label) lastLabel = label;
        if (!effectiveLabel && !tl) continue;

        if (monthlyActual === null && monthlyPlan !== null) missingValuesCount += 1;

        const disagg = inferDisaggFromOromo(effectiveLabel);
        const depth =
          !tl && !unitOrig && !hasData
            ? 0
            : /^\d+$/.test(tl)
              ? 1
              : /^\d+\.\d+$/.test(tl)
                ? 2
                : /^\d+\.\d+\.\d+/.test(tl)
                  ? 3
                  : disagg !== 'NONE'
                    ? 5
                    : 4;
        const rowKind: AgLandActivityRow['rowKind'] =
          depth === 0 || depth === 1
            ? 'SECTION'
            : depth === 2
              ? 'SUBSECTION'
              : depth === 3
                ? 'SUB_SUBSECTION'
                : disagg === 'TOTAL'
                  ? 'SUBTOTAL'
                  : disagg !== 'NONE'
                    ? 'DISAGGREGATION'
                    : 'ACTIVITY';

        while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
        const parentId = stack.length ? stack[stack.length - 1].id : null;
        const id = `imp-ag-${r + 1}`;
        if (rowKind === 'SECTION' || rowKind === 'SUBSECTION' || rowKind === 'SUB_SUBSECTION' || rowKind === 'ACTIVITY') {
          stack.push({ depth, id });
        }

        if (tl) {
          importedCodesCount += 1;
          const dupKey = `${parentId || 'R'}::${tl}::${effectiveLabel}`;
          const arr = seenAg.get(dupKey) || [];
          arr.push(r + 1);
          seenAg.set(dupKey, arr);
        }

        parsedAgLandRows.push({
          id,
          excelRow: r + 1,
          parentId,
          depth,
          rowKind,
          tlCode: tl,
          activityOromo: label || effectiveLabel,
          activityEnglish: '',
          unitOriginal: unitOrig,
          unitNormalized: unitNorm,
          reservedGroup,
          functionalCategory: 'OTHER_SOURCE_ACTIVITIES',
          bqquModule: 'M14',
          disaggregation: disagg,
          sortOrder: parsedAgLandRows.length + 1,
          annualPlan,
          monthlyPlan,
          monthlyActual,
          quarterlyPlan,
          quarterlyActual,
          cumulativePlan,
          cumulativeActual,
        });
      }
      importedFieldsCount += 15;

      for (const [k, rowsArr] of seenAg.entries()) {
        if (rowsArr.length > 1) {
          const [, code, lbl] = k.split('::');
          duplicateItems.push({ sheet: sName, code, label: lbl, rows: rowsArr });
        }
      }
    }
  }

  if (unmappedColumns.length > 0) {
    manualMappingRequirements.push(
      `${unmappedColumns.length} extra column(s) beyond standard A..O schema require manual mapping or exclusion.`
    );
  }
  if (duplicateItems.length > 0) {
    manualMappingRequirements.push(
      `${duplicateItems.length} duplicate code/label pairs detected across rows — review unique internal ID assignment.`
    );
  }

  return {
    fileName,
    importedAt: Date.now(),
    sheetNames,
    tableHeadings,
    mergedHeadings,
    importedFieldsCount,
    importedActivitiesCount: parsedAgLandRows.length,
    importedChuRowsCount: parsedChuRows.length,
    importedBudgetRowsCount: parsedBudgetRows.length,
    importedCodesCount,
    importedFormulasCount,
    unmappedColumns,
    duplicateItems: duplicateItems.slice(0, 50),
    unsupportedFormulas: unsupportedFormulas.slice(0, 50),
    missingValuesCount,
    manualMappingRequirements,
    parsedAgLandRows,
    parsedChuRows,
    parsedBudgetRows,
  };
}

// ==================== 2. MULTI-SHEET EXCEL (.XLSX) EXPORT (§13) ====================

export function buildStandardizedExcelWorkbook(params: {
  agLandReport?: StandardizedReportInstance;
  chuReport?: StandardizedReportInstance;
  budgetReport?: StandardizedReportInstance;
  consolidatedReport?: StandardizedReportInstance;
  templates: StandardizedTemplate[];
  includeEnglish?: boolean;
}): XLSX.WorkBook {
  const { agLandReport, chuReport, budgetReport, consolidatedReport, templates, includeEnglish = true } = params;
  const wb = XLSX.utils.book_new();

  // Sheet 1: Unkaa Gabaasa Qonnaa fi Lafaa
  if (agLandReport) {
    const tpl = templates.find((t) => t.id === agLandReport.templateId);
    const rows = materializeAgLandRows(agLandReport, tpl);
    const header = agLandReport.header;
    const aoa: Array<Array<string | number | { f: string } | null>> = [
      [header.reportTitle],
      [`${header.regionalInstitution} | ${header.zoneName} | ${header.woredaName} | EFY: ${header.fiscalYearEfy} | Ji'a: ${header.reportingMonth} | Ref: ${header.referenceNumber}`],
      [
        'TL',
        'Gosa Hojii (Oromo)',
        ...(includeEnglish ? ['Activity (English)'] : []),
        'Safartuu / Unit',
        'Garee / Group',
        'Karoora Bara / Annual Plan',
        "Karoora fi Raawwii Ji'aa / Monthly",
        '',
        '',
        'Karoora fi Raawwii Kurmaanaa / Quarterly',
        '',
        '',
        'Karoora fi Raawwii Hanga Kurmaanaa / Cumulative',
        '',
        '',
        'Raawwii Waggaa % / Annual %',
      ],
      [
        '',
        '',
        ...(includeEnglish ? [''] : []),
        '',
        '',
        '',
        'Karoora / Plan',
        'Raawwii / Actual',
        '%',
        'Karoora / Plan',
        'Raawwii / Actual',
        '%',
        'Karoora / Plan',
        'Raawwii / Actual',
        '%',
        '%',
      ],
    ];

    rows.forEach((r, idx) => {
      const excelR = idx + 5;
      const m = computeAgLandRowMetrics(r, agLandReport.formulaRule);
      const colShift = includeEnglish ? 1 : 0;
      const annCol = XLSX.utils.encode_col(4 + colShift);
      const mpCol = XLSX.utils.encode_col(5 + colShift);
      const maCol = XLSX.utils.encode_col(6 + colShift);
      const qpCol = XLSX.utils.encode_col(8 + colShift);
      const qaCol = XLSX.utils.encode_col(9 + colShift);
      const cpCol = XLSX.utils.encode_col(11 + colShift);
      const caCol = XLSX.utils.encode_col(12 + colShift);

      aoa.push([
        r.tlCode,
        r.activityOromo,
        ...(includeEnglish ? [r.activityEnglish || ''] : []),
        r.unitNormalized,
        r.reservedGroup,
        r.annualPlan,
        r.monthlyPlan,
        r.monthlyActual,
        m.monthlyPct.value !== null ? { f: `IF(${mpCol}${excelR}>0,${maCol}${excelR}/${mpCol}${excelR}*100,"N/A")` } : 'N/A',
        r.quarterlyPlan,
        r.quarterlyActual,
        m.quarterlyPct.value !== null ? { f: `IF(${qpCol}${excelR}>0,${qaCol}${excelR}/${qpCol}${excelR}*100,"N/A")` } : 'N/A',
        r.cumulativePlan,
        r.cumulativeActual,
        m.cumulativePct.value !== null ? { f: `IF(${cpCol}${excelR}>0,${caCol}${excelR}/${cpCol}${excelR}*100,"N/A")` } : 'N/A',
        m.annualPct.value !== null ? { f: `IF(${annCol}${excelR}>0,${caCol}${excelR}/${annCol}${excelR}*100,"N/A")` } : 'N/A',
      ]);
    });

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const colOffset = includeEnglish ? 1 : 0;
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 14 + colOffset } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 14 + colOffset } },
      { s: { r: 2, c: 5 + colOffset }, e: { r: 2, c: 7 + colOffset } },
      { s: { r: 2, c: 8 + colOffset }, e: { r: 2, c: 10 + colOffset } },
      { s: { r: 2, c: 11 + colOffset }, e: { r: 2, c: 13 + colOffset } },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Unkaa Qonnaa fi Lafaa');
  }

  // Sheet 2: CHU Employment
  if (chuReport) {
    const tpl = templates.find((t) => t.id === chuReport.templateId);
    const rows = materializeChuRows(chuReport, tpl);
    const aoa: Array<Array<string | number | null>> = [
      [chuReport.header.reportTitle],
      ['T.L', "Tarkaanfiilee Tarsiimoo'aa", ...(includeEnglish ? ['Activity (English)'] : []), 'Safartuu', 'Hojii Dhaabbiidhaan (Permanent)', '', '', '', '', '', 'Hojii Yeroodhaan (Temporary)', '', '', '', '', '', 'Hojii Dhaabbii fi Yeroodhaan (Combined)', '', '', '', '', '', 'Age 15-17', 'Age 18-34', 'Age 35-59', 'Age 60-64', 'Qorannoo / Verification'],
      ['', '', ...(includeEnglish ? [''] : []), '', 'Annual Plan', 'Period Plan', 'Period Actual', 'Period %', 'Cum Actual', 'Annual %', 'Annual Plan', 'Period Plan', 'Period Actual', 'Period %', 'Cum Actual', 'Annual %', 'Annual Plan', 'Period Plan', 'Period Actual', 'Period %', 'Cum Actual', 'Annual %', '', '', '', '', ''],
    ];

    for (const r of rows) {
      const pM = computeChuTrackMetrics(r.permanent, 'Permanent');
      const tM = computeChuTrackMetrics(r.temporary, 'Temporary');
      const cM = computeChuTrackMetrics(r.combined, 'Combined');
      aoa.push([
        r.tlCode,
        r.activityOromo,
        ...(includeEnglish ? [r.activityEnglish || ''] : []),
        r.unitNormalized,
        r.permanent.annualPlan,
        r.permanent.periodPlan,
        r.permanent.periodActual,
        pM.periodPct.display,
        r.permanent.cumulativeActual,
        pM.annualPct.display,
        r.temporary.annualPlan,
        r.temporary.periodPlan,
        r.temporary.periodActual,
        tM.periodPct.display,
        r.temporary.cumulativeActual,
        tM.annualPct.display,
        r.combined.annualPlan,
        r.combined.periodPlan,
        r.combined.periodActual,
        cM.periodPct.display,
        r.combined.cumulativeActual,
        cM.annualPct.display,
        r.combined.age15_17,
        r.combined.age18_34,
        r.combined.age35_59,
        r.combined.age60_64,
        r.verificationCount,
      ]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, 'CHU Employment');
  }

  // Sheet 3: Budget & Expenditure
  if (budgetReport) {
    const tpl = templates.find((t) => t.id === budgetReport.templateId);
    const rows = materializeBudgetRows(budgetReport, tpl);
    const aoa: Array<Array<string | number | null>> = [
      [budgetReport.header.reportTitle],
      ['Gulantaa / Code', 'Gosa Baasii (Oromo)', ...(includeEnglish ? ['Description (English)'] : []), 'Category', 'Karoora Waggaa', 'Approved', 'Committed', 'Period Plan', 'Period Actual', 'Cum Plan', 'Cum Actual', 'Utilization %', 'Variance', 'Remaining Balance', 'Remarks'],
    ];
    for (const r of rows) {
      const m = computeBudgetLineMetrics(r);
      aoa.push([
        r.budgetCode,
        r.descriptionOromo,
        ...(includeEnglish ? [r.descriptionEnglish || ''] : []),
        r.category,
        r.annualBudgetPlan,
        r.approvedAllocation,
        r.commitmentAmount,
        r.periodPlan,
        r.periodActual,
        r.cumulativePlan,
        r.cumulativeActual,
        m.annualUtilizationPct.display,
        m.variance,
        m.remainingAnnualAllocation,
        r.remarks || (r.expenditureLedgerAvailable ? '' : 'Actuals Not Recorded'),
      ]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, 'Budget & Expenditure');
  }

  // Sheet 4: Consolidated & Audit Metadata
  const metaReport = consolidatedReport || agLandReport || chuReport || budgetReport;
  if (metaReport) {
    const metaAoa: Array<Array<string | number>> = [
      ['BQQU Smart Standardized Institutional Report — Metadata & Audit'],
      ['Report Code', metaReport.reportCode],
      ['Category', metaReport.category],
      ['Template Code', metaReport.templateCode],
      ['Template Version', metaReport.templateVersion],
      ['Revision Number', metaReport.revisionNumber],
      ['Status', metaReport.status],
      ['Institution', metaReport.header.institutionName],
      ['Region', metaReport.header.regionalInstitution],
      ['Zone', metaReport.header.zoneName],
      ['Woreda', metaReport.header.woredaName],
      ['Kebele', metaReport.header.kebeleName],
      ['Fiscal Year (EFY)', metaReport.header.fiscalYearEfy],
      ['Gregorian Year', metaReport.header.gregorianYear],
      ['Reporting Month', metaReport.header.reportingMonth],
      ['Reporting Quarter', metaReport.header.reportingQuarter],
      ['Prepared By', metaReport.header.preparedBy],
      ['Reviewed By', metaReport.header.reviewedBy],
      ['Approved By', metaReport.header.approvedBy],
      ['Exported At', new Date().toISOString()],
    ];
    if (consolidatedReport) {
      metaAoa.push(
        ['--- Narrative Assessment ---', ''],
        ['Major Achievements', consolidatedReport.narrative.majorAchievements],
        ['Activities Not Implemented', consolidatedReport.narrative.activitiesNotImplemented],
        ['Reasons for Underperformance', consolidatedReport.narrative.reasonsForUnderperformance],
        ['Implementation Challenges', consolidatedReport.narrative.implementationChallenges],
        ['Resource Constraints', consolidatedReport.narrative.resourceConstraints],
        ['Corrective Measures', consolidatedReport.narrative.correctiveMeasures],
        ['Recommendations', consolidatedReport.narrative.recommendations],
        ['Next-Period Priorities', consolidatedReport.narrative.nextPeriodPriorities]
      );
    }
    const wsMeta = XLSX.utils.aoa_to_sheet(metaAoa);
    XLSX.utils.book_append_sheet(wb, wsMeta, 'Metadata & Audit');
  }

  return wb;
}

export function exportStandardizedExcelWorkbook(params: {
  agLandReport?: StandardizedReportInstance;
  chuReport?: StandardizedReportInstance;
  budgetReport?: StandardizedReportInstance;
  consolidatedReport?: StandardizedReportInstance;
  templates: StandardizedTemplate[];
  includeEnglish?: boolean;
  fileName: string;
}): number {
  const wb = buildStandardizedExcelWorkbook(params);
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  triggerBinaryDownload(
    params.fileName,
    out,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return out.byteLength;
}

// ==================== 3. INSTITUTIONAL PDF GENERATOR (§13) ====================

export function buildStandardizedPdfDocument(params: {
  report: StandardizedReportInstance;
  templates: StandardizedTemplate[];
  linkedAgLand?: StandardizedReportInstance;
  linkedChu?: StandardizedReportInstance;
  linkedBudget?: StandardizedReportInstance;
  includeEnglish?: boolean;
  maxAgLandRows?: number;
}): jsPDF {
  const { report, templates, linkedAgLand, linkedChu, linkedBudget, includeEnglish = true, maxAgLandRows = 300 } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const h: StandardizedReportHeader = report.header;

  const addHeaderBanner = (title: string) => {
    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.text(h.regionalInstitution || 'Biiroo Qonnaa fi Qabeenya Uumamaa Oromiyaa', 40, 34);
    doc.setFontSize(10);
    doc.text(title, 40, 50);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const tierBadge = report.reportingTier || 'MONTHLY';
    const deptBadge = report.departmentCode || h.departmentOrProcess || 'D01';
    const linkageBadge = [
      report.approvedPlanId ? `Plan: ${report.approvedPlanId}` : null,
      report.canonicalActivityId ? `Activity: ${report.canonicalActivityId}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    doc.text(
      `Dept: ${deptBadge} | Tier: ${tierBadge} | Zone: ${h.zoneName} | Woreda: ${h.woredaName} | EFY: ${h.fiscalYearEfy} | Period: ${h.reportingMonth} · ${h.reportingQuarter} | Ref: ${h.referenceNumber} | Status: ${report.status} (Tpl v${report.templateVersion})${linkageBadge ? ` | ${linkageBadge}` : ''}`,
      40,
      65
    );
  };

  addHeaderBanner(h.reportTitle);
  let startY = 80;

  if (report.contextualEntries && report.contextualEntries.length > 0) {
    const ctxSummary = aggregateContextualEntriesMetrics(report.contextualEntries);
    autoTable(doc, {
      startY,
      head: [
        [
          'Plan Code',
          'Tier',
          'Canonical Activity',
          'Unit (Status)',
          'Planned Target',
          'Actual Achieved',
          'Variance',
          'Achievement %',
          'Prior Period',
          'Notes / Evidence',
        ],
      ],
      body: report.contextualEntries.map((ce) => {
        const calc = computeMasterVarianceAndAchievement(ce.plannedTarget, ce.actualAchieved, 1);
        return [
          ce.planCode || ce.approvedPlanId || '—',
          ce.planLevel,
          ce.activityTitle,
          `${ce.unit || '—'} (${ce.unitStatus === 'Unit needs department confirmation' ? 'Unconfirmed DEC-002' : 'Verified'})`,
          ce.plannedTarget ?? (ce.historicalTargetMarker ? `Hist: ${ce.historicalTargetMarker}` : '—'),
          ce.actualAchieved ?? '—',
          calc.variance ?? '—',
          calc.displayPct || '—',
          ce.previousPeriodActual ?? '—',
          ce.statusNote || (ce.attachmentIds.length > 0 ? `${ce.attachmentIds.length} doc(s)` : '—'),
        ];
      }),
      styles: { fontSize: 7.5, cellPadding: 3 },
      headStyles: { fillColor: [21, 128, 61], textColor: 255, fontSize: 7.5 },
    });
    startY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 12;
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.text(
      `Contextual Rollup (${ctxSummary.entryCount} row(s)): Plan=${ctxSummary.totalPlan ?? '—'} | Actual=${ctxSummary.totalActual ?? '—'} | Variance=${ctxSummary.totalVariance ?? '—'} | Achievement=${ctxSummary.achievementPct !== null ? `${ctxSummary.achievementPct}%` : '—'}`,
      40,
      startY
    );
    doc.setFont('helvetica', 'normal');
    startY += 16;
  }

  if (report.category === 'A_AG_LAND' || (report.category === 'D_CONSOLIDATED' && linkedAgLand)) {
    const src = report.category === 'A_AG_LAND' ? report : linkedAgLand!;
    const tpl = templates.find((t) => t.id === src.templateId);
    const allRows = materializeAgLandRows(src, tpl);
    const activeRows = allRows.filter((r) => !r.retired).slice(0, maxAgLandRows);

    autoTable(doc, {
      startY,
      head: [
        [
          'TL',
          includeEnglish ? 'Gosa Hojii / Activity' : 'Gosa Hojii',
          'Saf.',
          'Annual Plan',
          'Mon Plan',
          'Mon Act',
          'Mon %',
          'Qtr Plan',
          'Qtr Act',
          'Qtr %',
          'Cum Plan',
          'Cum Act',
          'Cum %',
          'Ann %',
        ],
      ],
      body: activeRows.map((r) => {
        const m = computeAgLandRowMetrics(r, src.formulaRule);
        const label = includeEnglish && r.activityEnglish ? `${r.activityOromo}\n(${r.activityEnglish})` : r.activityOromo;
        return [
          r.tlCode,
          label,
          r.unitNormalized,
          r.annualPlan ?? '-',
          r.monthlyPlan ?? '-',
          r.monthlyActual ?? '-',
          m.monthlyPct.display,
          r.quarterlyPlan ?? '-',
          r.quarterlyActual ?? '-',
          m.quarterlyPct.display,
          r.cumulativePlan ?? '-',
          r.cumulativeActual ?? '-',
          m.cumulativePct.display,
          m.annualPct.display,
        ];
      }),
      styles: { fontSize: 7, cellPadding: 3 },
      headStyles: { fillColor: [15, 41, 66], textColor: 255, fontSize: 7.5 },
      columnStyles: {
        0: { cellWidth: 32 },
        1: { cellWidth: 195 },
        2: { cellWidth: 34 },
      },
      didDrawPage: (data) => {
        const pageCount = doc.getNumberOfPages();
        doc.setFontSize(8);
        doc.text(
          `BQQU Smart · ${report.reportCode} · Page ${data.pageNumber} of ${pageCount}`,
          40,
          doc.internal.pageSize.getHeight() - 18
        );
      },
    });
    startY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 20;
  }

  if (report.category === 'B_CHU_EMPLOYMENT' || (report.category === 'D_CONSOLIDATED' && linkedChu)) {
    if (report.category === 'D_CONSOLIDATED') {
      doc.addPage();
      addHeaderBanner('Part II — CHU Rural Employment & Job Creation Performance');
      startY = 80;
    }
    const src = report.category === 'B_CHU_EMPLOYMENT' ? report : linkedChu!;
    const tpl = templates.find((t) => t.id === src.templateId);
    const rows = materializeChuRows(src, tpl).filter((r) => !r.retired);

    autoTable(doc, {
      startY,
      head: [
        [
          'T.L',
          "Tarkaanfiilee Tarsiimoo'aa",
          'Unit',
          'Perm Plan',
          'Perm Act',
          'Temp Plan',
          'Temp Act',
          'Comb Plan',
          'Comb Act',
          'Comb %',
          '15-17',
          '18-34',
          '35-59',
          '60-64',
        ],
      ],
      body: rows.map((r) => {
        const cM = computeChuTrackMetrics(r.combined, 'Combined');
        return [
          r.tlCode,
          includeEnglish && r.activityEnglish ? `${r.activityOromo} (${r.activityEnglish})` : r.activityOromo,
          r.unitNormalized,
          r.permanent.annualPlan ?? '-',
          r.permanent.cumulativeActual ?? '-',
          r.temporary.annualPlan ?? '-',
          r.temporary.cumulativeActual ?? '-',
          r.combined.annualPlan ?? '-',
          r.combined.cumulativeActual ?? '-',
          cM.annualPct.display,
          r.combined.age15_17 ?? '-',
          r.combined.age18_34 ?? '-',
          r.combined.age35_59 ?? '-',
          r.combined.age60_64 ?? '-',
        ];
      }),
      styles: { fontSize: 7, cellPadding: 3 },
      headStyles: { fillColor: [15, 41, 66], textColor: 255 },
    });
    startY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 20;
  }

  if (report.category === 'C_BUDGET_EXPENDITURE' || (report.category === 'D_CONSOLIDATED' && linkedBudget)) {
    if (report.category === 'D_CONSOLIDATED') {
      doc.addPage();
      addHeaderBanner('Part III — Budget Planning & Expenditure Performance');
      startY = 80;
    }
    const src = report.category === 'C_BUDGET_EXPENDITURE' ? report : linkedBudget!;
    const tpl = templates.find((t) => t.id === src.templateId);
    const rows = materializeBudgetRows(src, tpl).filter((r) => !r.retired);

    autoTable(doc, {
      startY,
      head: [
        [
          'Gulantaa',
          'Gosa Baasii',
          'Annual Plan',
          'Period Plan',
          'Period Act',
          'Cum Plan',
          'Cum Act',
          'Util %',
          'Variance',
          'Remaining',
        ],
      ],
      body: rows.map((r) => {
        const m = computeBudgetLineMetrics(r);
        return [
          r.budgetCode || '-',
          includeEnglish && r.descriptionEnglish ? `${r.descriptionOromo} (${r.descriptionEnglish})` : r.descriptionOromo,
          r.annualBudgetPlan ?? '-',
          r.periodPlan ?? '-',
          r.periodActual ?? 'N/A',
          r.cumulativePlan ?? '-',
          r.cumulativeActual ?? 'N/A',
          m.annualUtilizationPct.display,
          m.variance ?? 'N/A',
          m.remainingAnnualAllocation ?? 'N/A',
        ];
      }),
      styles: { fontSize: 7.5, cellPadding: 3 },
      headStyles: { fillColor: [15, 41, 66], textColor: 255 },
    });
    startY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 20;
  }

  // Part IV & V: Narrative & Sign-Off Block
  if (startY > doc.internal.pageSize.getHeight() - 160) {
    doc.addPage();
    startY = 48;
  }
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.text('Narrative Summary & Institutional Accountability Sign-Off', 40, startY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  const lines = [
    `Major Achievements: ${report.narrative.majorAchievements || '—'}`,
    `Challenges & Constraints: ${report.narrative.implementationChallenges || '—'} | ${report.narrative.resourceConstraints || '—'}`,
    `Corrective Measures & Recommendations: ${report.narrative.correctiveMeasures || '—'} | ${report.narrative.recommendations || '—'}`,
  ];
  const evSummary = report.evidenceCompletenessSummary || evaluateReportEvidenceCompleteness(report);
  doc.text(
    [
      ...lines,
      `Evidence & Verification Truth State: ${evSummary.verificationState} | Attachments: ${evSummary.attachedEvidenceCount} | SHA-256 Verified: ${evSummary.checksumVerifiedCount} | Reviewer Attested: ${evSummary.resultsVerifiedByReviewer ? 'YES' : 'NO (Attachment upload alone does not verify figures)'}`,
    ],
    40,
    startY + 16,
    { maxWidth: 740 }
  );
  const signY = startY + 95;
  doc.text(`Prepared By: ${h.preparedBy || '______________________'}`, 40, signY);
  doc.text(`Reviewed By: ${h.reviewedBy || '______________________'}`, 300, signY);
  doc.text(`Approved By: ${h.approvedBy || '______________________'}`, 560, signY);

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.text(
      `BQQU Smart · ${report.reportCode} · Template v${report.templateVersion} · Page ${p} of ${totalPages}`,
      40,
      doc.internal.pageSize.getHeight() - 18
    );
  }

  return doc;
}

export function exportStandardizedPdfReport(params: {
  report: StandardizedReportInstance;
  templates: StandardizedTemplate[];
  linkedAgLand?: StandardizedReportInstance;
  linkedChu?: StandardizedReportInstance;
  linkedBudget?: StandardizedReportInstance;
  includeEnglish?: boolean;
  fileName: string;
}): number {
  const doc = buildStandardizedPdfDocument(params);
  const pdfBuffer = doc.output('arraybuffer');
  triggerBinaryDownload(params.fileName, pdfBuffer, 'application/pdf');
  return pdfBuffer.byteLength;
}

export function exportStandardizedJsonBackup(params: {
  report: StandardizedReportInstance;
  templates: StandardizedTemplate[];
  fileName: string;
}): void {
  const tpl = params.templates.find((t) => t.id === params.report.templateId);
  const payload: Record<string, unknown> = {
    exportedAt: new Date().toISOString(),
    system: 'BQQU Smart Standardized Planning & Reporting',
    reportMetadata: {
      id: params.report.id,
      reportCode: params.report.reportCode,
      category: params.report.category,
      templateCode: params.report.templateCode,
      templateVersion: params.report.templateVersion,
      revisionNumber: params.report.revisionNumber,
      reportingPeriodId: params.report.reportingPeriodId,
      status: params.report.status,
      header: params.report.header,
      auditEvents: params.report.auditEvents,
    },
    narrative: params.report.narrative,
  };
  if (params.report.category === 'A_AG_LAND') {
    payload.rows = materializeAgLandRows(params.report, tpl);
  } else if (params.report.category === 'B_CHU_EMPLOYMENT') {
    payload.rows = materializeChuRows(params.report, tpl);
  } else if (params.report.category === 'C_BUDGET_EXPENDITURE') {
    payload.rows = materializeBudgetRows(params.report, tpl);
  } else {
    payload.budgetSummary = summarizeBudgetReport(materializeBudgetRows(params.report, tpl));
  }
  triggerFileDownload(params.fileName, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
}

// ==================== 3B. APPROVED 294-COLUMN 18-DEPARTMENT MASTER EXCEL CONTRACT ====================

function toXlsxCol(idx0: number): string {
  return XLSX.utils.encode_col(idx0);
}

export function buildMaster294DepartmentExcelWorkbook(params: {
  departmentCodes?: string[];
  standardizedReports?: StandardizedReportInstance[];
  annualPlans?: AnnualPlan[];
  quarterlyPlans?: QuarterlyPlan[];
  monthlyPlans?: MonthlyPlan[];
  weeklyPlans?: WeeklyPlan[];
  canonicalActivities?: CanonicalActivityBaseline[];
  includeFormulas?: boolean;
  evidenceAttachments?: EvidenceAttachmentRecord[];
}): XLSX.WorkBook {
  const {
    departmentCodes,
    standardizedReports = [],
    annualPlans = [],
    quarterlyPlans = [],
    monthlyPlans = [],
    weeklyPlans = [],
    canonicalActivities = APPROVED_CANONICAL_ACTIVITIES,
    includeFormulas = true,
    evidenceAttachments = [],
  } = params;

  const wb = XLSX.utils.book_new();
  const targetDepts =
    departmentCodes && departmentCodes.length > 0
      ? DEPARTMENT_REPORTING_CONFIGS.filter((d) =>
          departmentCodes.map((c) => c.toUpperCase()).includes(d.code.toUpperCase())
        )
      : DEPARTMENT_REPORTING_CONFIGS;

  const readMeAoa: Array<Array<string | number>> = [
    ['BQQU SMART — Approved 18-Department Standardized Reporting Workbook'],
    ['Source Baseline', 'BQQU_SMART_Approved_18_Department_Reporting_v1.0.xlsx'],
    ['Formula Rule', 'Variance = Actual − Plan. Achievement = Actual ÷ Plan; zero/blank plan yields blank achievement.'],
    ['Blank vs Zero Rule', 'Blank cells stay null/empty; explicit numeric zero (0) is preserved verbatim.'],
    ['Unconfirmed Units Guard (DEC-002)', '641 unconfirmed measurement units are preserved with "Unit needs department confirmation".'],
    ['Historical Non-Numeric Markers', '151 historical non-numeric markers preserved verbatim as reference only.'],
    ['Runtime Workflow Policy Status', 'DRAFT_NOT_ACTIVATED (v0.4 pending institutional sign-off)'],
    ['Total Departments Included', targetDepts.length],
    ['Exact Columns Per Department Sheet', APPROVED_294_MASTER_HEADERS.length],
    ['Generated At', new Date().toISOString()],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(readMeAoa), 'Read Me');

  // Index plans & contextual entries by canonicalActivityId for O(1) lookup per row
  const annualByCanon = new Map<string, AnnualPlan[]>();
  for (const p of annualPlans) {
    if (!p.canonicalActivityId) continue;
    const arr = annualByCanon.get(p.canonicalActivityId) || [];
    arr.push(p);
    annualByCanon.set(p.canonicalActivityId, arr);
  }
  const quarterlyByCanon = new Map<string, QuarterlyPlan[]>();
  for (const p of quarterlyPlans) {
    if (!p.canonicalActivityId) continue;
    const arr = quarterlyByCanon.get(p.canonicalActivityId) || [];
    arr.push(p);
    quarterlyByCanon.set(p.canonicalActivityId, arr);
  }
  const monthlyByCanon = new Map<string, MonthlyPlan[]>();
  for (const p of monthlyPlans) {
    if (!p.canonicalActivityId) continue;
    const arr = monthlyByCanon.get(p.canonicalActivityId) || [];
    arr.push(p);
    monthlyByCanon.set(p.canonicalActivityId, arr);
  }
  const weeklyByCanon = new Map<string, WeeklyPlan[]>();
  for (const p of weeklyPlans) {
    if (!p.canonicalActivityId) continue;
    const arr = weeklyByCanon.get(p.canonicalActivityId) || [];
    arr.push(p);
    weeklyByCanon.set(p.canonicalActivityId, arr);
  }
  const ctxByCanon = new Map<
    string,
    Array<{ entry: NonNullable<StandardizedReportInstance['contextualEntries']>[number]; rep: StandardizedReportInstance }>
  >();
  for (const rep of standardizedReports) {
    for (const ce of rep.contextualEntries || []) {
      if (!ce.canonicalActivityId) continue;
      const arr = ctxByCanon.get(ce.canonicalActivityId) || [];
      arr.push({ entry: ce, rep });
      ctxByCanon.set(ce.canonicalActivityId, arr);
    }
  }

  for (const dept of targetDepts) {
    const deptActs = canonicalActivities
      .filter((a) => a.departmentCode === dept.code)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    const aoa: Array<
      Array<string | number | { t: 'n' | 's'; v: string | number; f: string } | null>
    > = [[...APPROVED_294_MASTER_HEADERS]];

    deptActs.forEach((act, idx) => {
      const excelRow = idx + 2;
      const row: Array<string | number | { t: 'n' | 's'; v: string | number; f: string } | null> =
        new Array(294).fill(null);

      // Cols 1..9 (0..8)
      row[0] = dept.name;
      row[1] = act.canonicalActivityId;
      row[2] = act.sourceWording;
      row[3] = act.measurementUnit ?? act.unitValidationStatus;
      row[4] =
        act.historicalAnnualTargetRef !== null
          ? act.historicalAnnualTargetRef
          : act.historicalAnnualTargetSourceValue ?? null;
      row[5] = act.primarySourceWorkbook;
      row[6] = act.primarySourceRow;
      row[7] = act.consolidationStatus;
      row[8] = act.headValidationStatus;

      const linkedCtx = ctxByCanon.get(act.canonicalActivityId) || [];
      const linkedAnn = (annualByCanon.get(act.canonicalActivityId) || [])[0];
      const linkedQtrs = quarterlyByCanon.get(act.canonicalActivityId) || [];
      const linkedMons = monthlyByCanon.get(act.canonicalActivityId) || [];
      const linkedWks = weeklyByCanon.get(act.canonicalActivityId) || [];

      const setMetricQuad = (
        baseIdx: number,
        planVal: number | null | undefined,
        actVal: number | null | undefined
      ) => {
        const cleanPlan = typeof planVal === 'number' && Number.isFinite(planVal) ? planVal : null;
        const cleanAct = typeof actVal === 'number' && Number.isFinite(actVal) ? actVal : null;
        row[baseIdx] = cleanPlan;
        row[baseIdx + 1] = cleanAct;
        const pCol = toXlsxCol(baseIdx);
        const aCol = toXlsxCol(baseIdx + 1);
        const calc = computeMasterVarianceAndAchievement(cleanPlan, cleanAct, 4);
        if (includeFormulas && (cleanPlan !== null || cleanAct !== null)) {
          const varF = `IF(OR(${pCol}${excelRow}="",${aCol}${excelRow}=""),"",${aCol}${excelRow}-${pCol}${excelRow})`;
          const achF = `IF(OR(${pCol}${excelRow}="",${pCol}${excelRow}=0,${aCol}${excelRow}=""),"",${aCol}${excelRow}/${pCol}${excelRow})`;
          row[baseIdx + 2] =
            calc.variance !== null
              ? { t: 'n', v: calc.variance, f: varF }
              : { t: 's', v: '', f: varF };
          row[baseIdx + 3] =
            calc.achievementFraction !== null
              ? { t: 'n', v: calc.achievementFraction, f: achF }
              : { t: 's', v: '', f: achF };
        } else {
          row[baseIdx + 2] = calc.variance;
          row[baseIdx + 3] = calc.achievementFraction;
        }
      };

      // Annual (Cols 10..13 -> 0-idx 9..12)
      const annCtx = linkedCtx.find((c) => c.entry.planLevel === 'ANNUAL')?.entry;
      setMetricQuad(
        9,
        annCtx ? annCtx.plannedTarget : linkedAnn?.annualTargetTotal,
        annCtx ? annCtx.actualAchieved : linkedAnn?.annualActualTotal
      );

      // Q1..Q4 (0-idx 13..28)
      for (let q = 1; q <= 4; q += 1) {
        const qCode = `Q${q}`;
        const qCtx = linkedCtx.find((c) => c.entry.planLevel === 'QUARTERLY')?.entry;
        const qPlan = linkedQtrs.find((p) => p.quarter === qCode);
        setMetricQuad(
          13 + (q - 1) * 4,
          q === 1 && qCtx && !qPlan ? qCtx.plannedTarget : qPlan?.quarterlyTarget,
          q === 1 && qCtx && !qPlan ? qCtx.actualAchieved : qPlan?.quarterlyActual
        );
      }

      // M01..M12 (0-idx 29..76)
      for (let m = 1; m <= 12; m += 1) {
        const mPlan = linkedMons.find((p, i) => {
          const codeMatch = p.planCode.match(/M0?(\d{1,2})/i);
          if (codeMatch) return Number(codeMatch[1]) === m;
          const calMatch = p.monthLabel.match(/^\d{4}-(\d{1,2})/);
          if (calMatch) {
            const efyMonth = ((Number(calMatch[1]) - 7 + 12) % 12) + 1;
            return efyMonth === m;
          }
          return i + 1 === m;
        });
        const mCtx = linkedCtx.find((c) => c.entry.planLevel === 'MONTHLY')?.entry;
        setMetricQuad(
          29 + (m - 1) * 4,
          m === 1 && mCtx && !mPlan ? mCtx.plannedTarget : mPlan?.monthlyTarget,
          m === 1 && mCtx && !mPlan ? mCtx.actualAchieved : mPlan?.monthlyActual
        );
      }

      // W01..W52 (0-idx 77..284)
      for (let w = 1; w <= 52; w += 1) {
        const wPlan = linkedWks.find((p, i) => {
          const codeMatch = `${p.planCode} ${p.title}`.match(/W0?(\d{1,2})/i);
          if (codeMatch) return Number(codeMatch[1]) === w;
          return i + 1 === w;
        });
        const wCtx = linkedCtx.find((c) => c.entry.planLevel === 'WEEKLY')?.entry;
        setMetricQuad(
          77 + (w - 1) * 4,
          w === 1 && wCtx && !wPlan ? wCtx.plannedTarget : wPlan?.weeklyTarget,
          w === 1 && wCtx && !wPlan ? wCtx.actualAchieved : wPlan?.weeklyActual
        );
      }

      // Metadata & Hierarchy Cols 286..294 (0-idx 285..293)
      const primaryRep = linkedCtx[0]?.rep;
      const evState = primaryRep ? evaluateReportEvidenceCompleteness(primaryRep, evidenceAttachments) : null;
      row[285] = linkedAnn?.responsibleOfficerId || linkedCtx[0]?.entry.recordedByUserId || '';
      row[286] = primaryRep?.locationId || linkedAnn?.locationId || '';
      row[287] = evState
        ? `${evState.verificationState} (${evState.attachedEvidenceCount} doc / ${evState.checksumVerifiedCount} SHA-verified)`
        : '';
      row[288] = linkedCtx[0]?.entry.statusNote || '';
      row[289] = act.parentActivityId ?? '';
      row[290] = act.hierarchyLevel;
      row[291] = act.recordType;
      row[292] = act.consolidationStatus;
      row[293] = primaryRep ? primaryRep.status : act.consolidationStatus;

      aoa.push(row);
    });

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const safeSheetName = `${dept.code} ${dept.name}`.slice(0, 31);
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName);
  }

  return wb;
}

export function exportMaster294DepartmentExcelWorkbook(params: {
  departmentCodes?: string[];
  standardizedReports?: StandardizedReportInstance[];
  annualPlans?: AnnualPlan[];
  quarterlyPlans?: QuarterlyPlan[];
  monthlyPlans?: MonthlyPlan[];
  weeklyPlans?: WeeklyPlan[];
  canonicalActivities?: CanonicalActivityBaseline[];
  includeFormulas?: boolean;
  evidenceAttachments?: EvidenceAttachmentRecord[];
  fileName: string;
}): number {
  const wb = buildMaster294DepartmentExcelWorkbook(params);
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  triggerBinaryDownload(
    params.fileName,
    out,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return out.byteLength;
}

// ==================== 4. VISUAL ANALYTICS CHART PNG & PDF EXPORT ====================

export async function captureChartSvgAsPngDataUrl(
  container: HTMLElement | null,
  options: { title: string; subtitle?: string }
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (!container || typeof document === 'undefined') return null;
  const svg = container.querySelector('svg');
  if (!svg) return null;

  const rect = svg.getBoundingClientRect();
  const baseW = Math.max(640, Math.round(rect.width || Number(svg.getAttribute('width')) || 860));
  const baseH = Math.max(300, Math.round(rect.height || Number(svg.getAttribute('height')) || 340));
  const headerH = 56;
  const scale = 2;

  const cloned = svg.cloneNode(true) as SVGSVGElement;
  cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  cloned.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  cloned.setAttribute('width', String(baseW));
  cloned.setAttribute('height', String(baseH));

  const serialized = new XMLSerializer().serializeToString(cloned);
  const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = (err) => reject(err);
      image.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = baseW * scale;
    canvas.height = (baseH + headerH) * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, baseW, baseH + headerH);

    // Institutional header band inside PNG export
    ctx.fillStyle = '#0F2942';
    ctx.font = 'bold 14px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText(options.title, 18, 24);
    if (options.subtitle) {
      ctx.fillStyle = '#64748b';
      ctx.font = '11px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.fillText(options.subtitle, 18, 42);
    }
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(18, headerH - 6);
    ctx.lineTo(baseW - 18, headerH - 6);
    ctx.stroke();

    ctx.drawImage(img, 0, headerH, baseW, baseH);
    const dataUrl = canvas.toDataURL('image/png');
    return { dataUrl, width: baseW, height: baseH + headerH };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

export async function exportChartContainerToPng(
  container: HTMLElement | null,
  options: { title: string; subtitle?: string; fileName: string }
): Promise<boolean> {
  const rendered = await captureChartSvgAsPngDataUrl(container, {
    title: options.title,
    subtitle: options.subtitle,
  });
  if (!rendered) return false;

  const base64 = rendered.dataUrl.split(',')[1];
  if (!base64) return false;
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  triggerBinaryDownload(options.fileName, bytes, 'image/png');
  return true;
}

export interface VisualAnalyticsPdfChartSection {
  title: string;
  subtitle: string;
  pngDataUrl?: string | null;
  summaryHeaders?: string[];
  summaryRows?: Array<Array<string | number>>;
}

export function buildVisualAnalyticsPdfDocument(params: {
  reportTitle: string;
  institutionSubtitle: string;
  dataQualityScore?: number;
  charts: VisualAnalyticsPdfChartSection[];
}): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  params.charts.forEach((chart, idx) => {
    if (idx > 0) doc.addPage();

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 41, 66);
    doc.text('Biiroo Qonnaa fi Qabeenya Uumamaa Oromiyaa · BQQU Smart Visual Analytics', 40, 32);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    const dqLabel =
      typeof params.dataQualityScore === 'number'
        ? ` · Data Quality Score: ${params.dataQualityScore}/100`
        : '';
    doc.text(`${params.reportTitle} · ${params.institutionSubtitle}${dqLabel}`, 40, 48);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(chart.title, 40, 72);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(chart.subtitle, 40, 86);

    let cursorY = 100;

    if (chart.pngDataUrl && chart.pngDataUrl.startsWith('data:image/png')) {
      const imgWidth = pageWidth - 80;
      const imgHeight = 265;
      doc.addImage(chart.pngDataUrl, 'PNG', 40, cursorY, imgWidth, imgHeight);
      cursorY += imgHeight + 16;
    }

    if (chart.summaryHeaders && chart.summaryRows && chart.summaryRows.length > 0) {
      autoTable(doc, {
        startY: cursorY,
        head: [chart.summaryHeaders],
        body: chart.summaryRows.slice(0, 14),
        styles: { fontSize: 7.5, cellPadding: 3 },
        headStyles: { fillColor: [15, 41, 66], textColor: 255, fontSize: 8 },
        margin: { left: 40, right: 40 },
      });
    }

    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `BQQU Smart Visual Analytics · Generated ${new Date().toISOString().slice(0, 10)} · Page ${idx + 1} of ${params.charts.length}`,
      40,
      pageHeight - 18
    );
  });

  return doc;
}

export async function exportVisualAnalyticsPdf(params: {
  reportTitle: string;
  institutionSubtitle: string;
  dataQualityScore?: number;
  charts: Array<{
    title: string;
    subtitle: string;
    container?: HTMLElement | null;
    summaryHeaders?: string[];
    summaryRows?: Array<Array<string | number>>;
  }>;
  fileName: string;
}): Promise<number> {
  const captured: VisualAnalyticsPdfChartSection[] = [];
  for (const ch of params.charts) {
    const png = ch.container
      ? await captureChartSvgAsPngDataUrl(ch.container, {
          title: ch.title,
          subtitle: ch.subtitle,
        })
      : null;
    captured.push({
      title: ch.title,
      subtitle: ch.subtitle,
      pngDataUrl: png?.dataUrl || null,
      summaryHeaders: ch.summaryHeaders,
      summaryRows: ch.summaryRows,
    });
  }
  const doc = buildVisualAnalyticsPdfDocument({
    reportTitle: params.reportTitle,
    institutionSubtitle: params.institutionSubtitle,
    dataQualityScore: params.dataQualityScore,
    charts: captured,
  });
  const pdfBuffer = doc.output('arraybuffer');
  triggerBinaryDownload(params.fileName, pdfBuffer, 'application/pdf');
  return pdfBuffer.byteLength;
}

