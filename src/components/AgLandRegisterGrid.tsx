import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Filter,
  Info,
  Lock,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { ModuleCode } from '../types/bqqu';
import type {
  AgLandActivityRow,
  AgLandFunctionalCategory,
  StandardizedReportInstance,
} from '../types/standardizedReporting';
import { FUNCTIONAL_CATEGORY_LABELS } from '../data/standardizedWorkbookSeed';
import { computeAgLandRowMetrics } from '../lib/standardizedCalculations';

interface AgLandRegisterGridProps {
  report: StandardizedReportInstance;
  rows: AgLandActivityRow[];
  showEnglish: boolean;
  canEdit: boolean;
  onUpdateRow: (rowId: string, patch: Partial<AgLandActivityRow>) => void;
  onBulkCopyValues: (mode: 'MONTHLY_TO_QUARTERLY' | 'QUARTERLY_TO_CUMULATIVE') => void;
  onAutoSyncModules: () => void;
}

const PAGE_SIZE = 100;

export const AgLandRegisterGrid: React.FC<AgLandRegisterGridProps> = ({
  report,
  rows,
  showEnglish,
  canEdit,
  onUpdateRow,
  onBulkCopyValues,
  onAutoSyncModules,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<AgLandFunctionalCategory | 'ALL'>('ALL');
  const [moduleFilter, setModuleFilter] = useState<ModuleCode | 'ALL'>('ALL');
  const [dataFilter, setDataFilter] = useState<'ALL' | 'POPULATED' | 'MISSING_ACTUAL' | 'EXCEEDS_TARGET'>('ALL');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const [inspectedFormulaRow, setInspectedFormulaRow] = useState<AgLandActivityRow | null>(null);

  const isLocked = report.status === 'APPROVED' || report.status === 'ARCHIVED';
  const editable = canEdit && !isLocked;

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();

    // Determine collapsed descendants in a single linear pass
    const activeRows: AgLandActivityRow[] = [];
    const collapsedParents = collapsedIds;
    const rowById = new Map<string, AgLandActivityRow>();
    for (const r of rows) rowById.set(r.id, r);

    const isAncestorCollapsed = (row: AgLandActivityRow): boolean => {
      if (q || categoryFilter !== 'ALL' || moduleFilter !== 'ALL' || dataFilter !== 'ALL') {
        return false; // Auto-expand when filtering/searching
      }
      let curr = row.parentId;
      let guard = 0;
      while (curr && guard < 10) {
        if (collapsedParents.has(curr)) return true;
        curr = rowById.get(curr)?.parentId || null;
        guard += 1;
      }
      return false;
    };

    for (const r of rows) {
      if (r.retired) continue;
      if (isAncestorCollapsed(r)) continue;
      if (categoryFilter !== 'ALL' && r.functionalCategory !== categoryFilter) continue;
      if (moduleFilter !== 'ALL' && r.bqquModule !== moduleFilter) continue;

      if (q) {
        const hay = `${r.tlCode} ${r.activityOromo} ${r.activityEnglish} ${r.reservedGroup} ${r.unitNormalized}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      if (dataFilter === 'POPULATED') {
        const hasAny =
          r.annualPlan !== null ||
          r.monthlyPlan !== null ||
          r.monthlyActual !== null ||
          r.quarterlyActual !== null ||
          r.cumulativeActual !== null;
        if (!hasAny) continue;
      } else if (dataFilter === 'MISSING_ACTUAL') {
        if (!(r.monthlyPlan !== null && r.monthlyActual === null)) continue;
      } else if (dataFilter === 'EXCEEDS_TARGET') {
        const m = computeAgLandRowMetrics(r, report.formulaRule);
        if (!m.monthlyPct.exceedsTarget && !m.quarterlyPct.exceedsTarget && !m.annualPct.exceedsTarget) {
          continue;
        }
      }

      activeRows.push(r);
    }
    return activeRows;
  }, [rows, search, categoryFilter, moduleFilter, dataFilter, collapsedIds, report.formulaRule]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleRows = filteredRows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const sectionParentIds = useMemo(() => {
    const parents = new Set<string>();
    for (const r of rows) {
      if (r.parentId) parents.add(r.parentId);
    }
    return parents;
  }, [rows]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseAllSections = () => {
    const topSecs = rows
      .filter((r) => (r.rowKind === 'SECTION' || r.rowKind === 'SUBSECTION') && sectionParentIds.has(r.id))
      .map((r) => r.id);
    setCollapsedIds(new Set(topSecs));
    setPage(0);
  };

  const expandAllSections = () => {
    setCollapsedIds(new Set());
    setPage(0);
  };

  const handleNumericEdit = (
    row: AgLandActivityRow,
    field:
      | 'annualPlan'
      | 'monthlyPlan'
      | 'monthlyActual'
      | 'quarterlyPlan'
      | 'quarterlyActual'
      | 'cumulativePlan'
      | 'cumulativeActual',
    rawVal: string
  ) => {
    if (!editable) return;
    const trimmed = rawVal.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && Number.isNaN(parsed)) return;
    const prevManual = row.manualOverrideFields || [];
    const manualOverrideFields = prevManual.includes(field) ? prevManual : [...prevManual, field];
    onUpdateRow(row.id, {
      [field]: parsed,
      manualOverrideFields,
      lastModifiedAt: Date.now(),
    });
  };

  return (
    <div className="space-y-4">
      {/* Toolbar Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0F2942]">
              Unkaa Gabaasa Karoora fi Raawwii Hojii Qonnaa fi Lafaa
            </h3>
            <p className="text-xs text-slate-500">
              {filteredRows.length.toLocaleString()} rows matched (of {rows.length.toLocaleString()} hierarchical activities) · Columns A–O preserved
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isLocked && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
                <Lock className="h-3.5 w-3.5" />
                Locked ({report.status})
              </span>
            )}
            <button
              type="button"
              onClick={collapseAllSections}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Collapse Sections
            </button>
            <button
              type="button"
              onClick={expandAllSections}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Expand All
            </button>
            {editable && (
              <>
                <button
                  type="button"
                  onClick={() => onBulkCopyValues('MONTHLY_TO_QUARTERLY')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Monthly → Quarterly
                </button>
                <button
                  type="button"
                  onClick={onAutoSyncModules}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#0F2942] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#163a5c] whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync BQQU M01–M15
                </button>
              </>
            )}
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Search TL code, Oromo or English activity..."
              className="w-full rounded-md border border-slate-300 pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <Filter className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <select
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as AgLandFunctionalCategory | 'ALL');
                setPage(0);
              }}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All 14 Functional Categories</option>
              {(Object.keys(FUNCTIONAL_CATEGORY_LABELS) as AgLandFunctionalCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {FUNCTIONAL_CATEGORY_LABELS[cat].english} ({FUNCTIONAL_CATEGORY_LABELS[cat].oromo})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <select
              value={moduleFilter}
              onChange={(e) => {
                setModuleFilter(e.target.value as ModuleCode | 'ALL');
                setPage(0);
              }}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All BQQU Modules (M01–M15)</option>
              {(['M01','M02','M03','M04','M05','M06','M07','M08','M09','M10','M11','M12','M13','M14','M15'] as ModuleCode[]).map((m) => (
                <option key={m} value={m}>
                  Module {m}
                </option>
              ))}
            </select>
          </div>

          <select
            value={dataFilter}
            onChange={(e) => {
              setDataFilter(e.target.value as typeof dataFilter);
              setPage(0);
            }}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="ALL">All Rows (Including Section Headers)</option>
            <option value="POPULATED">Populated Data Rows Only</option>
            <option value="MISSING_ACTUAL">Missing Actual Against Monthly Plan</option>
            <option value="EXCEEDS_TARGET">Exceeds Target (&gt; 100%)</option>
          </select>
        </div>
      </div>

      {/* Multi-level Frozen-Column Hierarchical Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
          <table className="min-w-[1480px] w-full border-collapse text-xs">
            <thead className="sticky top-0 z-20 bg-[#0F2942] text-white">
              <tr>
                <th
                  rowSpan={2}
                  className="sticky left-0 z-30 bg-[#0F2942] border-b border-r border-slate-600 px-2 py-2 text-left font-semibold w-[64px]"
                >
                  TL
                </th>
                <th
                  rowSpan={2}
                  className="sticky left-[64px] z-30 bg-[#0F2942] border-b border-r border-slate-600 px-3 py-2 text-left font-semibold w-[320px]"
                >
                  Gosa Hojii / Activity
                </th>
                <th
                  rowSpan={2}
                  className="sticky left-[384px] z-30 bg-[#0F2942] border-b border-r border-slate-600 px-2 py-2 text-center font-semibold w-[70px]"
                >
                  Saf. / Unit
                </th>
                <th rowSpan={2} className="border-b border-r border-slate-600 px-2 py-2 text-left font-semibold w-[90px]">
                  Garee / Group
                </th>
                <th rowSpan={2} className="border-b border-r border-slate-600 px-2 py-2 text-right font-semibold w-[95px]">
                  Karoora Bara (Annual)
                </th>
                <th colSpan={3} className="border-b border-r border-slate-600 px-2 py-1.5 text-center font-semibold">
                  Karoora fi Raawwii Ji'aa (Monthly)
                </th>
                <th colSpan={3} className="border-b border-r border-slate-600 px-2 py-1.5 text-center font-semibold">
                  Karoora fi Raawwii Kurmaanaa (Quarterly)
                </th>
                <th colSpan={3} className="border-b border-r border-slate-600 px-2 py-1.5 text-center font-semibold">
                  Hanga Kurmaanaa (Cumulative)
                </th>
                <th rowSpan={2} className="border-b border-slate-600 px-2 py-2 text-right font-semibold w-[80px]">
                  Raawwii Waggaa %
                </th>
              </tr>
              <tr className="bg-[#163a5c] text-[11px]">
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[85px]">Karoora</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[85px]">Raawwii</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[68px]">%</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[85px]">Karoora</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[85px]">Raawwii</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[68px]">%</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[85px]">Karoora</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[85px]">Raawwii</th>
                <th className="border-b border-r border-slate-600 px-2 py-1 text-right w-[68px]">%</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={15} className="px-4 py-8 text-center text-slate-500">
                    No activities match your current filter. Clear search or reset functional category filter.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => {
                  const isSection = row.rowKind === 'SECTION' || row.rowKind === 'SUBSECTION';
                  const isSubtotal = row.rowKind === 'SUBTOTAL';
                  const hasChildren = sectionParentIds.has(row.id);
                  const isCollapsed = collapsedIds.has(row.id);
                  const metrics = computeAgLandRowMetrics(row, report.formulaRule);
                  const rowBg =
                    row.depth === 0
                      ? 'bg-slate-100 font-semibold text-[#0F2942]'
                      : isSection
                        ? 'bg-slate-50 font-semibold text-slate-900'
                        : isSubtotal
                          ? 'bg-emerald-50/40 font-semibold text-slate-900'
                          : 'bg-white text-slate-800 hover:bg-slate-50/80';

                  const stickyBg =
                    row.depth === 0
                      ? 'bg-slate-100'
                      : isSection
                        ? 'bg-slate-50'
                        : isSubtotal
                          ? 'bg-emerald-50'
                          : 'bg-white';

                  const renderNumCell = (
                    field:
                      | 'annualPlan'
                      | 'monthlyPlan'
                      | 'monthlyActual'
                      | 'quarterlyPlan'
                      | 'quarterlyActual'
                      | 'cumulativePlan'
                      | 'cumulativeActual',
                    val: number | null
                  ) => {
                    if (!editable || (isSection && val === null && !hasChildren)) {
                      return (
                        <span className="font-mono tabular-nums text-slate-700">
                          {val === null ? '—' : val.toLocaleString()}
                        </span>
                      );
                    }
                    return (
                      <input
                        type="number"
                        step="any"
                        aria-label={`${row.activityOromo} ${field}`}
                        value={val ?? ''}
                        placeholder="—"
                        onChange={(e) => handleNumericEdit(row, field, e.target.value)}
                        className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-right font-mono tabular-nums text-slate-900 hover:border-slate-300 focus:border-[#0F2942] focus:bg-white focus:outline-none"
                      />
                    );
                  };

                  const renderPctCell = (pct: ReturnType<typeof computeAgLandRowMetrics>['monthlyPct']) => {
                    const colorCls =
                      pct.status === 'EXCEEDS_TARGET'
                        ? 'text-amber-700 font-semibold'
                        : pct.value === null
                          ? 'text-slate-400'
                          : pct.value >= 80
                            ? 'text-emerald-700 font-semibold'
                            : 'text-slate-800';
                    return (
                      <button
                        type="button"
                        onClick={() => setInspectedFormulaRow(row)}
                        title={`${pct.formulaUsed} (${pct.numerator ?? 'missing'} / ${pct.denominator ?? 'missing'})`}
                        className={`w-full text-right font-mono tabular-nums hover:underline ${colorCls}`}
                      >
                        {pct.display}
                        {pct.exceedsTarget ? ' ▲' : ''}
                      </button>
                    );
                  };

                  return (
                    <tr key={row.id} className={rowBg}>
                      <td className={`sticky left-0 z-10 ${stickyBg} border-r border-slate-200 px-2 py-1.5 font-mono tabular-nums text-[11px] text-slate-600 w-[64px]`}>
                        {row.tlCode || '—'}
                      </td>
                      <td className={`sticky left-[64px] z-10 ${stickyBg} border-r border-slate-200 px-3 py-1.5 w-[320px]`}>
                        <div
                          className="flex items-start gap-1.5"
                          style={{ paddingLeft: `${Math.min(row.depth, 5) * 10}px` }}
                        >
                          {hasChildren ? (
                            <button
                              type="button"
                              onClick={() => toggleCollapse(row.id)}
                              aria-label={isCollapsed ? 'Expand section' : 'Collapse section'}
                              className="mt-0.5 rounded p-0.5 text-slate-500 hover:bg-slate-200"
                            >
                              {isCollapsed ? (
                                <ChevronRight className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          ) : (
                            <span className="w-4 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="leading-snug">{row.activityOromo}</div>
                            {showEnglish && row.activityEnglish && (
                              <div className="text-[11px] font-normal text-slate-500 leading-tight">
                                {row.activityEnglish}
                              </div>
                            )}
                            <div className="text-[10px] font-normal text-slate-400">
                              {row.bqquModule}
                              {row.disaggregation !== 'NONE' ? ` · ${row.disaggregation}` : ''}
                              {row.autoPopulatedFromModule ? ` · Synced ${row.autoPopulatedFromModule}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className={`sticky left-[384px] z-10 ${stickyBg} border-r border-slate-200 px-2 py-1.5 text-center text-slate-600 w-[70px]`}>
                        {row.unitNormalized || '—'}
                      </td>
                      <td className="border-r border-slate-200 px-2 py-1.5 text-slate-600">
                        {row.reservedGroup || '—'}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('annualPlan', row.annualPlan)}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('monthlyPlan', row.monthlyPlan)}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('monthlyActual', row.monthlyActual)}
                      </td>
                      <td className="border-r border-slate-200 px-2 py-1.5 text-right">
                        {renderPctCell(metrics.monthlyPct)}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('quarterlyPlan', row.quarterlyPlan)}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('quarterlyActual', row.quarterlyActual)}
                      </td>
                      <td className="border-r border-slate-200 px-2 py-1.5 text-right">
                        {renderPctCell(metrics.quarterlyPct)}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('cumulativePlan', row.cumulativePlan)}
                      </td>
                      <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                        {renderNumCell('cumulativeActual', row.cumulativeActual)}
                      </td>
                      <td className="border-r border-slate-200 px-2 py-1.5 text-right">
                        {renderPctCell(metrics.cumulativePct)}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        {renderPctCell(metrics.annualPct)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <div className="font-mono tabular-nums">
            Showing {filteredRows.length === 0 ? 0 : safePage * PAGE_SIZE + 1}–
            {Math.min((safePage + 1) * PAGE_SIZE, filteredRows.length)} of {filteredRows.length.toLocaleString()} rows
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 disabled:opacity-40"
            >
              Previous
            </button>
            <span className="font-mono tabular-nums">
              Page {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Formula Audit Modal */}
      {inspectedFormulaRow && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-[#0F2942]">
              <Info className="h-4 w-4" />
              Formula & Source Values Audit — {inspectedFormulaRow.tlCode || inspectedFormulaRow.id} · {inspectedFormulaRow.activityOromo}
            </div>
            <button
              type="button"
              onClick={() => setInspectedFormulaRow(null)}
              className="text-slate-500 hover:text-slate-900 font-medium"
            >
              Close
            </button>
          </div>
          {(() => {
            const m = computeAgLandRowMetrics(inspectedFormulaRow, report.formulaRule);
            return (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4 font-mono tabular-nums">
                <div className="rounded border border-slate-200 p-2">
                  <div className="text-[11px] font-sans text-slate-500">Monthly %</div>
                  <div className="font-semibold text-slate-900">{m.monthlyPct.display}</div>
                  <div className="text-[11px] text-slate-500">{m.monthlyPct.formulaUsed}</div>
                  <div className="text-[11px] text-slate-600">
                    {m.monthlyPct.numerator ?? 'missing'} / {m.monthlyPct.denominator ?? 'missing'}
                  </div>
                </div>
                <div className="rounded border border-slate-200 p-2">
                  <div className="text-[11px] font-sans text-slate-500">Quarterly %</div>
                  <div className="font-semibold text-slate-900">{m.quarterlyPct.display}</div>
                  <div className="text-[11px] text-slate-500">{m.quarterlyPct.formulaUsed}</div>
                  <div className="text-[11px] text-slate-600">
                    {m.quarterlyPct.numerator ?? 'missing'} / {m.quarterlyPct.denominator ?? 'missing'}
                  </div>
                </div>
                <div className="rounded border border-slate-200 p-2">
                  <div className="text-[11px] font-sans text-slate-500">Cumulative %</div>
                  <div className="font-semibold text-slate-900">{m.cumulativePct.display}</div>
                  <div className="text-[11px] text-slate-500">{m.cumulativePct.formulaUsed}</div>
                  <div className="text-[11px] text-slate-600">
                    {m.cumulativePct.numerator ?? 'missing'} / {m.cumulativePct.denominator ?? 'missing'}
                  </div>
                </div>
                <div className="rounded border border-slate-200 p-2">
                  <div className="text-[11px] font-sans text-slate-500">Annual %</div>
                  <div className="font-semibold text-slate-900">{m.annualPct.display}</div>
                  <div className="text-[11px] text-slate-500">{m.annualPct.formulaUsed}</div>
                  <div className="text-[11px] text-slate-600">
                    {m.annualPct.numerator ?? 'missing'} / {m.annualPct.denominator ?? 'missing'}
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
};
