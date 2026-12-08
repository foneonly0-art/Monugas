import React, { useMemo, useState } from 'react';
import { AlertTriangle, Lock, Search } from 'lucide-react';
import type {
  BudgetCategoryCode,
  BudgetLineRow,
  StandardizedReportInstance,
} from '../types/standardizedReporting';
import { BUDGET_CATEGORY_LABELS } from '../data/standardizedWorkbookSeed';
import {
  computeBudgetLineMetrics,
  summarizeBudgetReport,
} from '../lib/standardizedCalculations';

interface BudgetExpenditureGridProps {
  report: StandardizedReportInstance;
  rows: BudgetLineRow[];
  showEnglish: boolean;
  canEdit: boolean;
  onUpdateRow: (rowId: string, patch: Partial<BudgetLineRow>) => void;
}

export const BudgetExpenditureGrid: React.FC<BudgetExpenditureGridProps> = ({
  report,
  rows,
  showEnglish,
  canEdit,
  onUpdateRow,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<BudgetCategoryCode | 'ALL'>('ALL');

  const isLocked = report.status === 'APPROVED' || report.status === 'ARCHIVED';
  const editable = canEdit && !isLocked;

  const summary = useMemo(() => summarizeBudgetReport(rows), [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (r.retired) return false;
      if (categoryFilter !== 'ALL' && r.category !== categoryFilter) return false;
      if (q) {
        const hay = `${r.budgetCode} ${r.descriptionOromo} ${r.descriptionEnglish} ${r.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, search, categoryFilter]);

  const handleNumEdit = (
    row: BudgetLineRow,
    field:
      | 'annualBudgetPlan'
      | 'approvedAllocation'
      | 'commitmentAmount'
      | 'periodPlan'
      | 'periodActual'
      | 'cumulativePlan'
      | 'cumulativeActual',
    raw: string
  ) => {
    if (!editable) return;
    const trimmed = raw.trim();
    const val = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && Number.isNaN(val)) return;

    const patch: Partial<BudgetLineRow> = { [field]: val };
    if (field === 'periodActual' || field === 'cumulativeActual') {
      const nextP = field === 'periodActual' ? val : row.periodActual;
      const nextC = field === 'cumulativeActual' ? val : row.cumulativeActual;
      patch.expenditureLedgerAvailable = nextP !== null || nextC !== null;
    }
    onUpdateRow(row.id, patch);
  };

  const renderCell = (
    row: BudgetLineRow,
    field:
      | 'annualBudgetPlan'
      | 'approvedAllocation'
      | 'commitmentAmount'
      | 'periodPlan'
      | 'periodActual'
      | 'cumulativePlan'
      | 'cumulativeActual',
    val: number | null
  ) => {
    if (!editable || row.rowKind === 'SUBTOTAL') {
      return (
        <span className="font-mono tabular-nums text-slate-800">
          {val === null ? '—' : val.toLocaleString()}
        </span>
      );
    }
    return (
      <input
        type="number"
        step="any"
        aria-label={`${row.budgetCode || row.descriptionOromo} ${field}`}
        value={val ?? ''}
        placeholder="—"
        onChange={(e) => handleNumEdit(row, field, e.target.value)}
        className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-right font-mono tabular-nums text-slate-900 hover:border-slate-300 focus:border-[#0F2942] focus:bg-white focus:outline-none"
      />
    );
  };

  return (
    <div className="space-y-4">
      {/* Financial KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[11px] text-slate-500">Annual Budget Plan</div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-[#0F2942]">
            {summary.totalAnnualPlan !== null ? `${summary.totalAnnualPlan.toLocaleString()} ETB` : 'Not Entered'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[11px] text-slate-500">Approved / Committed</div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {summary.totalApproved !== null ? `${summary.totalApproved.toLocaleString()} ETB` : 'Not Recorded'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[11px] text-slate-500">Cumulative Actual Expenditure</div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {summary.expenditureLedgerAvailable && summary.totalCumActual !== null
              ? `${summary.totalCumActual.toLocaleString()} ETB`
              : 'Not Recorded'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[11px] text-slate-500">Annual Utilization %</div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {summary.utilizationPct.display}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[11px] text-slate-500">Remaining / Overspend</div>
          <div
            className={`mt-1 font-mono text-base font-bold tabular-nums ${
              summary.overspendingLines > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {summary.remainingBalance !== null
              ? `${summary.remainingBalance.toLocaleString()} ETB`
              : 'Not Recorded'}
            {summary.overspendingLines > 0 && ` (${summary.overspendingLines} over)`}
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0F2942]">
            Guca Karoora fi Raawwii Baajataa (Official Chart of Accounts Preserved)
          </h3>
          <p className="text-xs text-slate-500">
            {filteredRows.length} budget lines · Planned, Approved, Committed, Actual Expenditure &amp; Remaining Balance strictly separated
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isLocked && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
              <Lock className="h-3.5 w-3.5" /> Locked
            </span>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search budget code or line..."
              className="rounded-md border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-[#0F2942] focus:outline-none"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as BudgetCategoryCode | 'ALL')}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Budget Categories</option>
            {(Object.keys(BUDGET_CATEGORY_LABELS) as BudgetCategoryCode[]).map((c) => (
              <option key={c} value={c}>
                {BUDGET_CATEGORY_LABELS[c].english}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Budget Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
          <table className="min-w-[1280px] w-full border-collapse text-xs">
            <thead className="sticky top-0 z-20 bg-[#0F2942] text-white">
              <tr>
                <th className="sticky left-0 z-30 bg-[#0F2942] border-b border-r border-slate-600 px-2.5 py-2 text-left w-[90px]">
                  Gulantaa
                </th>
                <th className="sticky left-[90px] z-30 bg-[#0F2942] border-b border-r border-slate-600 px-3 py-2 text-left w-[280px]">
                  Gosa Baasii / Description
                </th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-left">Category</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Annual Plan</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Approved</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Committed</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Period Plan</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Period Actual</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Cum Plan</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Cum Actual</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Util %</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Variance</th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Remaining</th>
                <th className="border-b border-slate-600 px-2 py-2 text-left w-[150px]">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredRows.map((row) => {
                const m = computeBudgetLineMetrics(row);
                const isSub = row.rowKind === 'SUBTOTAL';
                const rowCls = isSub
                  ? 'bg-slate-100 font-semibold text-[#0F2942]'
                  : m.overspendingFlag
                    ? 'bg-red-50/40 text-slate-900'
                    : 'bg-white text-slate-800 hover:bg-slate-50';
                const stickyCls = isSub ? 'bg-slate-100' : 'bg-white';

                return (
                  <tr key={row.id} className={rowCls}>
                    <td className={`sticky left-0 z-10 ${stickyCls} border-r border-slate-200 px-2.5 py-1.5 font-mono tabular-nums text-[#0F2942]`}>
                      {row.budgetCode || '—'}
                    </td>
                    <td className={`sticky left-[90px] z-10 ${stickyCls} border-r border-slate-200 px-3 py-1.5`}>
                      <div>{row.descriptionOromo}</div>
                      {showEnglish && row.descriptionEnglish && (
                        <div className="text-[11px] font-normal text-slate-500">{row.descriptionEnglish}</div>
                      )}
                    </td>
                    <td className="border-r border-slate-200 px-2 py-1.5 text-[11px] text-slate-600">
                      {BUDGET_CATEGORY_LABELS[row.category]?.english || row.category}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'annualBudgetPlan', row.annualBudgetPlan)}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'approvedAllocation', row.approvedAllocation)}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'commitmentAmount', row.commitmentAmount)}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'periodPlan', row.periodPlan)}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'periodActual', row.periodActual)}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'cumulativePlan', row.cumulativePlan)}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                      {renderCell(row, 'cumulativeActual', row.cumulativeActual)}
                    </td>
                    <td className="border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums">
                      {m.annualUtilizationPct.display}
                    </td>
                    <td className="border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums">
                      {m.variance !== null ? m.variance.toLocaleString() : 'N/A'}
                    </td>
                    <td
                      className={`border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums ${
                        m.overspendingFlag ? 'text-red-700 font-bold' : ''
                      }`}
                    >
                      {m.remainingAnnualAllocation !== null
                        ? m.remainingAnnualAllocation.toLocaleString()
                        : 'N/A'}
                      {m.overspendingFlag && (
                        <AlertTriangle className="inline ml-1 h-3.5 w-3.5 text-red-600" />
                      )}
                    </td>
                    <td className="px-2 py-1">
                      {editable ? (
                        <input
                          type="text"
                          value={row.remarks || ''}
                          placeholder={row.expenditureLedgerAvailable ? 'Variance note...' : 'Awaiting voucher'}
                          onChange={(e) => onUpdateRow(row.id, { remarks: e.target.value })}
                          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-slate-300 focus:border-[#0F2942] focus:bg-white focus:outline-none"
                        />
                      ) : (
                        <span className="text-slate-600">{row.remarks || '—'}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
