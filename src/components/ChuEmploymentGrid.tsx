import React, { useMemo, useState } from 'react';
import { Lock, Search, Users } from 'lucide-react';
import type {
  ChuActivityRow,
  ChuTrackMetrics,
  StandardizedReportInstance,
} from '../types/standardizedReporting';
import { CHU_SECTION_GROUPS } from '../data/standardizedWorkbookSeed';
import {
  computeChuCombinedFromTracks,
  computeChuTrackMetrics,
  deduplicateChuBeneficiaries,
} from '../lib/standardizedCalculations';

interface ChuEmploymentGridProps {
  report: StandardizedReportInstance;
  rows: ChuActivityRow[];
  showEnglish: boolean;
  canEdit: boolean;
  onUpdateRow: (rowId: string, patch: Partial<ChuActivityRow>) => void;
}

type TrackFilter = 'COMBINED' | 'PERMANENT' | 'TEMPORARY' | 'AGE_BANDS';

export const ChuEmploymentGrid: React.FC<ChuEmploymentGridProps> = ({
  report,
  rows,
  showEnglish,
  canEdit,
  onUpdateRow,
}) => {
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');
  const [trackView, setTrackView] = useState<TrackFilter>('COMBINED');
  const [ageTrack, setAgeTrack] = useState<'permanent' | 'temporary' | 'combined'>('permanent');

  const isLocked = report.status === 'APPROVED' || report.status === 'ARCHIVED';
  const editable = canEdit && !isLocked;

  const dedupSummary = useMemo(() => deduplicateChuBeneficiaries(rows), [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (r.retired) return false;
      if (sectionFilter !== 'ALL' && !r.sectionGroup.startsWith(sectionFilter)) return false;
      if (q) {
        const hay = `${r.tlCode} ${r.activityOromo} ${r.activityEnglish} ${r.unitNormalized}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, search, sectionFilter]);

  const handleTrackFieldEdit = (
    row: ChuActivityRow,
    trackKey: 'permanent' | 'temporary' | 'combined',
    field: Exclude<keyof ChuTrackMetrics, 'customAgeBands'>,
    raw: string
  ) => {
    if (!editable || trackKey === 'combined') return;
    const trimmed = raw.trim();
    const val = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && Number.isNaN(val)) return;

    const updatedTrack: ChuTrackMetrics = {
      ...row[trackKey],
      [field]: val,
    };
    const nextPatch: Partial<ChuActivityRow> = {
      [trackKey]: updatedTrack,
    };
    const p = trackKey === 'permanent' ? updatedTrack : row.permanent;
    const t = trackKey === 'temporary' ? updatedTrack : row.temporary;
    nextPatch.combined = computeChuCombinedFromTracks(p, t);
    onUpdateRow(row.id, nextPatch);
  };

  const handleVerificationEdit = (row: ChuActivityRow, raw: string) => {
    if (!editable) return;
    const trimmed = raw.trim();
    const val = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && Number.isNaN(val)) return;
    onUpdateRow(row.id, { verificationCount: val });
  };

  const handleBeneficiaryIdsEdit = (row: ChuActivityRow, raw: string) => {
    if (!editable) return;
    const ids = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    onUpdateRow(row.id, {
      uniqueBeneficiaryIds: ids,
      deduplicationMode: ids.length > 0 ? 'UNIQUE_BENEFICIARY_ID' : 'AGGREGATE_COUNT_UNVERIFIED',
    });
  };

  const renderTrackNum = (
    row: ChuActivityRow,
    trackKey: 'permanent' | 'temporary' | 'combined',
    field: Exclude<keyof ChuTrackMetrics, 'customAgeBands'>,
    val: number | null
  ) => {
    if (!editable || trackKey === 'combined') {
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
        aria-label={`${row.activityOromo} ${trackKey} ${field}`}
        value={val ?? ''}
        placeholder="—"
        onChange={(e) => handleTrackFieldEdit(row, trackKey, field, e.target.value)}
        className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-right font-mono tabular-nums text-slate-900 hover:border-slate-300 focus:border-[#0F2942] focus:bg-white focus:outline-none"
      />
    );
  };

  return (
    <div className="space-y-4">
      {/* Header & Deduplication Banner */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0F2942]">
              Guca Gabaasa Carraa Hojii Qonna Baadiyyaa Uumuu (CHU)
            </h3>
            <p className="text-xs text-slate-500">
              {filteredRows.length} rows · Permanent (Hojii Dhaabbiidhaan), Temporary (Hojii Yeroodhaan) &amp; Combined · Age bands 15–17, 18–34, 35–59, 60–64 · Gender Dhiira/Dubara
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <Users className="h-4 w-4 text-[#0F2942]" />
            <span>{dedupSummary.label}</span>
            {isLocked && (
              <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                <Lock className="h-3.5 w-3.5" /> Locked
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                { id: 'COMBINED', label: 'Hojii Dhaabbii fi Yeroodhaan (Combined)' },
                { id: 'PERMANENT', label: 'Hojii Dhaabbiidhaan (Permanent)' },
                { id: 'TEMPORARY', label: 'Hojii Yeroodhaan (Temporary)' },
                { id: 'AGE_BANDS', label: 'Umriidhaan (15–64), Saala & Qorannoo' },
              ] as Array<{ id: TrackFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTrackView(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  trackView === tab.id
                    ? 'bg-white text-[#0F2942] shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {trackView === 'AGE_BANDS' && (
              <select
                aria-label="Age & Gender Disaggregation Track"
                value={ageTrack}
                onChange={(e) => setAgeTrack(e.target.value as 'permanent' | 'temporary' | 'combined')}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F2942]"
              >
                <option value="permanent">Edit Permanent Track (Hojii Dhaabbiidhaan)</option>
                <option value="temporary">Edit Temporary Track (Hojii Yeroodhaan)</option>
                <option value="combined">View Combined Sum (Read-only)</option>
              </select>
            )}
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search CHU activity..."
                className="rounded-md border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-[#0F2942] focus:outline-none"
              />
            </div>
            <select
              value={sectionFilter}
              onChange={(e) => setSectionFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="ALL">All 10 CHU Sections</option>
              {CHU_SECTION_GROUPS.map((g) => (
                <option key={g.code} value={g.code}>
                  {g.code}. {g.english}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* CHU Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
          <table className="min-w-[1160px] w-full border-collapse text-xs">
            <thead className="sticky top-0 z-20 bg-[#0F2942] text-white">
              <tr>
                <th className="sticky left-0 z-30 bg-[#0F2942] border-b border-r border-slate-600 px-2 py-2 text-left w-[56px]">
                  T.L
                </th>
                <th className="sticky left-[56px] z-30 bg-[#0F2942] border-b border-r border-slate-600 px-3 py-2 text-left w-[300px]">
                  Tarkaanfiilee Tarsiimoo'aa / Strategic Activity
                </th>
                <th className="border-b border-r border-slate-600 px-2 py-2 text-center w-[64px]">
                  Saf.
                </th>
                {trackView !== 'AGE_BANDS' ? (
                  <>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Karoora Waggaa</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Karoora Ji'aa/Kurm.</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Raawwii Ji'aa/Kurm.</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Period %</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Hanga Karoora</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Hanga Raawwii</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Cum %</th>
                    <th className="border-b border-slate-600 px-2 py-2 text-right">Annual %</th>
                  </>
                ) : (
                  <>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">15–17</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">18–34</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">35–59</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">60–64</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Age Total</th>
                    <th className="border-b border-r border-slate-600 px-2 py-2 text-right">Qorannoo</th>
                    <th className="border-b border-slate-600 px-2 py-2 text-left min-w-[180px]">
                      Unique IDs / Deduplication
                    </th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredRows.map((row) => {
                const activeKey: 'permanent' | 'temporary' | 'combined' =
                  trackView === 'AGE_BANDS'
                    ? ageTrack
                    : trackView === 'PERMANENT'
                      ? 'permanent'
                      : trackView === 'TEMPORARY'
                        ? 'temporary'
                        : 'combined';
                const trk = row[activeKey];
                const computed = computeChuTrackMetrics(trk, activeKey);
                const isHdr = row.rowKind === 'SECTION' || row.rowKind === 'SUBSECTION';
                const rowCls = isHdr
                  ? 'bg-slate-50 font-semibold text-[#0F2942]'
                  : row.rowKind === 'SUBTOTAL'
                    ? 'bg-emerald-50/40 font-semibold text-slate-900'
                    : 'bg-white text-slate-800 hover:bg-slate-50';
                const stickyCls = isHdr ? 'bg-slate-50' : row.rowKind === 'SUBTOTAL' ? 'bg-emerald-50' : 'bg-white';

                return (
                  <tr key={row.id} className={rowCls}>
                    <td className={`sticky left-0 z-10 ${stickyCls} border-r border-slate-200 px-2 py-1.5 font-mono tabular-nums text-slate-600`}>
                      {row.tlCode || '—'}
                    </td>
                    <td className={`sticky left-[56px] z-10 ${stickyCls} border-r border-slate-200 px-3 py-1.5`}>
                      <div style={{ paddingLeft: `${Math.min(row.depth, 4) * 10}px` }}>
                        <div>{row.activityOromo}</div>
                        {showEnglish && row.activityEnglish && (
                          <div className="text-[11px] font-normal text-slate-500">{row.activityEnglish}</div>
                        )}
                      </div>
                    </td>
                    <td className="border-r border-slate-200 px-2 py-1.5 text-center text-slate-600">
                      {row.unitNormalized || '—'}
                    </td>

                    {trackView !== 'AGE_BANDS' ? (
                      <>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'annualPlan', trk.annualPlan)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'periodPlan', trk.periodPlan)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'periodActual', trk.periodActual)}
                        </td>
                        <td className="border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums">
                          {computed.periodPct.display}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'cumulativePlan', trk.cumulativePlan)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'cumulativeActual', trk.cumulativeActual)}
                        </td>
                        <td className="border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums">
                          {computed.cumulativePct.display}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">
                          {computed.annualPct.display}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'age15_17', trk.age15_17)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'age18_34', trk.age18_34)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'age35_59', trk.age35_59)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {renderTrackNum(row, activeKey, 'age60_64', trk.age60_64)}
                        </td>
                        <td className="border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums font-semibold">
                          {computed.ageGroupSum ?? '—'}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-1 text-right">
                          {editable && row.rowKind !== 'SECTION' && row.rowKind !== 'SUBSECTION' ? (
                            <input
                              type="number"
                              step="any"
                              aria-label={`${row.activityOromo} verificationCount`}
                              value={row.verificationCount ?? ''}
                              placeholder="—"
                              onChange={(e) => handleVerificationEdit(row, e.target.value)}
                              className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-right font-mono tabular-nums text-slate-900 hover:border-slate-300 focus:border-[#0F2942] focus:bg-white focus:outline-none"
                            />
                          ) : (
                            <span className="font-mono tabular-nums">{row.verificationCount ?? '—'}</span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-[11px] text-slate-600">
                          {editable && row.rowKind === 'INDICATOR' ? (
                            <input
                              type="text"
                              aria-label={`${row.activityOromo} uniqueBeneficiaryIds`}
                              value={(row.uniqueBeneficiaryIds || []).join(', ')}
                              placeholder="Aggregate Count (or enter IDs: BEN-1, BEN-2)"
                              onChange={(e) => handleBeneficiaryIdsEdit(row, e.target.value)}
                              className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[11px] text-slate-800 hover:border-slate-300 focus:border-[#0F2942] focus:bg-white focus:outline-none"
                            />
                          ) : row.deduplicationMode === 'UNIQUE_BENEFICIARY_ID' ? (
                            `Verified Unique (${row.uniqueBeneficiaryIds?.length || 0})`
                          ) : (
                            'Aggregate Count'
                          )}
                        </td>
                      </>
                    )}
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
