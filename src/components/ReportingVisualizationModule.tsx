import React, { useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, FileImage, FileText } from 'lucide-react';
import type { CentralAppState } from '../types/bqqu';
import type {
  AgLandActivityRow,
  BudgetLineRow,
  ChuActivityRow,
  ReportIntegrityAudit,
  StandardizedReportInstance,
} from '../types/standardizedReporting';
import {
  buildBudgetDistributionSeries,
  buildChuEmploymentChartData,
  buildMonthlyProgressSeries,
} from '../lib/standardizedCalculations';
import {
  exportChartContainerToPng,
  exportVisualAnalyticsPdf,
} from '../lib/excelAndPdfEngine';
import {
  Button,
  Card,
  InlineAlert,
  SectionHeader,
  StandardSelect,
  StandardTabs,
  StatusBadge,
} from './ui';

interface ReportingVisualizationModuleProps {
  state: CentralAppState;
  activeAgReport?: StandardizedReportInstance;
  activeChuReport?: StandardizedReportInstance;
  activeBudgetReport?: StandardizedReportInstance;
  agLandRows: AgLandActivityRow[];
  chuRows: ChuActivityRow[];
  budgetRows: BudgetLineRow[];
  activeAudit?: ReportIntegrityAudit;
  onNotify: (msg: string) => void;
  onJumpToTab?: (tab: 'CAT_A_AGLAND' | 'CAT_B_CHU' | 'CAT_C_BUDGET') => void;
}

const CHART_PALETTE = [
  '#0F2942',
  '#15803D',
  '#0284C7',
  '#D97706',
  '#4F46E5',
  '#0D9488',
  '#B45309',
  '#475569',
  '#059669',
  '#1D4ED8',
  '#9333EA',
  '#DC2626',
];

export const ReportingVisualizationModule: React.FC<ReportingVisualizationModuleProps> = ({
  state,
  activeAgReport,
  activeChuReport,
  activeBudgetReport,
  agLandRows,
  chuRows,
  budgetRows,
  activeAudit,
  onNotify,
  onJumpToTab,
}) => {
  const [lineViewMode, setLineViewMode] = useState<'CATEGORY' | 'TIMELINE'>('TIMELINE');
  const [budgetMode, setBudgetMode] = useState<'ACTUAL' | 'PLANNED' | 'LINE_ITEMS'>('ACTUAL');
  const [chuDimension, setChuDimension] = useState<'GENDER' | 'AGE'>('GENDER');
  const [chuTrack, setChuTrack] = useState<'combined' | 'permanent' | 'temporary'>('combined');
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  const lineChartRef = useRef<HTMLDivElement | null>(null);
  const pieChartRef = useRef<HTMLDivElement | null>(null);
  const chuChartRef = useRef<HTMLDivElement | null>(null);

  // Dynamically recomputes whenever standardizedReports, templates, or edited rows are saved
  const monthlySeries = useMemo(
    () =>
      buildMonthlyProgressSeries(
        state.standardizedReports,
        state.standardizedTemplates,
        activeAgReport?.id
      ),
    [state.standardizedReports, state.standardizedTemplates, activeAgReport?.id, agLandRows]
  );

  const budgetDistribution = useMemo(
    () => buildBudgetDistributionSeries(budgetRows, budgetMode),
    [budgetRows, budgetMode]
  );

  const chuChartData = useMemo(
    () => buildChuEmploymentChartData(chuRows, chuTrack),
    [chuRows, chuTrack]
  );

  const populatedMonthsCount = useMemo(
    () => monthlySeries.fiscalMonths.filter((m) => m.hasSavedReport).length,
    [monthlySeries.fiscalMonths]
  );

  const ageDataAvailable = useMemo(
    () =>
      chuChartData.some(
        (d) => d.age15_17 > 0 || d.age18_34 > 0 || d.age35_59 > 0 || d.age60_64 > 0
      ),
    [chuChartData]
  );

  const effectiveBudgetMetricLabel =
    budgetMode === 'ACTUAL' && !budgetDistribution.hasFinancialActuals
      ? budgetDistribution.hasPlannedAmounts
        ? 'Planned Allocation (ETB — Actuals Unrecorded)'
        : 'Budget Line Distribution (Actuals Unrecorded)'
      : budgetMode === 'PLANNED' && !budgetDistribution.hasPlannedAmounts
        ? 'Budget Line Distribution (Plans Unrecorded)'
        : budgetMode === 'ACTUAL'
          ? 'Cumulative Actual Expenditure (ETB)'
          : budgetMode === 'PLANNED'
            ? 'Annual Budget Plan (ETB)'
            : 'Budget Line Count by Category';

  const handleExportSinglePng = async (
    key: string,
    ref: React.RefObject<HTMLDivElement | null>,
    title: string,
    subtitle: string,
    fileName: string
  ) => {
    setExportingKey(key);
    try {
      const ok = await exportChartContainerToPng(ref.current, { title, subtitle, fileName });
      if (ok) {
        onNotify(`Exported chart image "${fileName}".`);
      } else {
        onNotify('Chart SVG could not be rendered to PNG in this environment.');
      }
    } finally {
      setExportingKey(null);
    }
  };

  const handleExportSinglePdf = async (
    key: string,
    title: string,
    subtitle: string,
    ref: React.RefObject<HTMLDivElement | null>,
    summaryHeaders: string[],
    summaryRows: Array<Array<string | number>>,
    fileName: string
  ) => {
    setExportingKey(key);
    try {
      await exportVisualAnalyticsPdf({
        reportTitle: activeAgReport?.header.reportTitle || 'BQQU Smart Performance Analytics',
        institutionSubtitle: `${activeAgReport?.header.woredaName || 'Baddannoo'} · EFY ${activeAgReport?.header.fiscalYearEfy || '2018/2019'}`,
        dataQualityScore: activeAudit?.dataQualityScore,
        charts: [
          {
            title,
            subtitle,
            container: ref.current,
            summaryHeaders,
            summaryRows,
          },
        ],
        fileName,
      });
      onNotify(`Exported visual chart PDF "${fileName}".`);
    } finally {
      setExportingKey(null);
    }
  };

  const handleExportAllChartsPdf = async () => {
    setExportingKey('ALL_PDF');
    try {
      await exportVisualAnalyticsPdf({
        reportTitle: activeAgReport?.header.reportTitle || 'BQQU Smart Visual Analytics Pack',
        institutionSubtitle: `${activeAgReport?.header.zoneName || 'East Hararghe'} · ${activeAgReport?.header.woredaName || 'Baddannoo'} · EFY ${activeAgReport?.header.fiscalYearEfy || '2018/2019'}`,
        dataQualityScore: activeAudit?.dataQualityScore,
        charts: [
          {
            title: '1. Agricultural & Land Monthly Progress Trajectory',
            subtitle:
              lineViewMode === 'TIMELINE'
                ? 'Ethiopian Fiscal Year (Adoolessa–Waxabajjii) Monthly, Quarterly & Cumulative Achievement %'
                : 'Performance % across 14 Agricultural & Land Functional Categories',
            container: lineChartRef.current,
            summaryHeaders:
              lineViewMode === 'TIMELINE'
                ? ['Month (EFY)', 'Quarter', 'Monthly %', 'Quarterly %', 'Cumulative %', 'Populated Rows']
                : ['Functional Category', 'Monthly %', 'Quarterly %', 'Cumulative %', 'Annual %', 'Rows'],
            summaryRows:
              lineViewMode === 'TIMELINE'
                ? monthlySeries.fiscalMonths
                    .filter((m) => m.hasSavedReport)
                    .map((m) => [
                      m.monthOromo,
                      m.quarter,
                      m.monthlyAchievementPct !== null ? `${m.monthlyAchievementPct}%` : 'N/A',
                      m.quarterlyAchievementPct !== null ? `${m.quarterlyAchievementPct}%` : 'N/A',
                      m.cumulativeAchievementPct !== null ? `${m.cumulativeAchievementPct}%` : 'N/A',
                      m.populatedRowsCount,
                    ])
                : monthlySeries.functionalCategories.map((c) => [
                    c.label,
                    c.monthlyPct !== null ? `${c.monthlyPct}%` : 'N/A',
                    c.quarterlyPct !== null ? `${c.quarterlyPct}%` : 'N/A',
                    c.cumulativePct !== null ? `${c.cumulativePct}%` : 'N/A',
                    c.annualPct !== null ? `${c.annualPct}%` : 'N/A',
                    c.rowCount,
                  ]),
          },
          {
            title: '2. Budget Planning & Expenditure Distribution',
            subtitle: `${effectiveBudgetMetricLabel} (${activeBudgetReport?.reportCode || 'Budget'})`,
            container: pieChartRef.current,
            summaryHeaders: ['Budget Category', 'Annual Plan (ETB)', 'Cum Actual (ETB)', 'Lines', 'Share %'],
            summaryRows: budgetDistribution.slices.map((s) => [
              s.name,
              s.annualPlanEtb.toLocaleString(),
              s.cumulativeActualEtb.toLocaleString(),
              s.lineCount,
              `${s.sharePct}%`,
            ]),
          },
          {
            title: '3. CHU Rural Employment Disaggregated Performance',
            subtitle: `${chuDimension === 'GENDER' ? 'Male vs Female' : 'Age Bands 15–64'} · Track: ${chuTrack.toUpperCase()} (${activeChuReport?.reportCode || 'CHU'})`,
            container: chuChartRef.current,
            summaryHeaders:
              chuDimension === 'GENDER'
                ? ['CHU Sector', 'Male', 'Female', 'Combined Total']
                : ['CHU Sector', '15–17', '18–34', '35–59', '60–64'],
            summaryRows:
              chuDimension === 'GENDER'
                ? chuChartData.map((d) => [d.sectorLabel, d.male, d.female, d.male + d.female])
                : chuChartData.map((d) => [d.sectorLabel, d.age15_17, d.age18_34, d.age35_59, d.age60_64]),
          },
        ],
        fileName: `BQQU-Visual-Analytics-${new Date().toISOString().slice(0, 10)}.pdf`,
      });
      onNotify('Exported complete 3-chart Visual Analytics PDF pack.');
    } finally {
      setExportingKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Control Bar */}
      <Card padding="sm">
        <SectionHeader
          title="BQQU Smart Interactive Visual Analytics Module"
          subtitle={`Live-synced with saved reports · Ag/Land: ${activeAgReport?.reportCode || '—'} · CHU: ${activeChuReport?.reportCode || '—'} · Budget: ${activeBudgetReport?.reportCode || '—'}`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {activeAudit && (
                <StatusBadge
                  status={
                    activeAudit.readinessForApproval === 'BLOCKED'
                      ? 'CRITICAL'
                      : activeAudit.readinessForApproval === 'WARNING'
                        ? 'WARNING'
                        : 'COMPLIANT'
                  }
                  label={`Quality Score: ${activeAudit.dataQualityScore}/100`}
                  size="md"
                />
              )}
              <Button
                variant="primary"
                size="sm"
                icon={<Download className="h-3.5 w-3.5" />}
                disabled={exportingKey !== null}
                onClick={handleExportAllChartsPdf}
              >
                {exportingKey === 'ALL_PDF' ? 'Generating PDF…' : 'Export All Charts (PDF)'}
              </Button>
            </div>
          }
        />
      </Card>

      {/* 1. Interactive Line Chart — Monthly Progress */}
      <Card padding="sm" className="space-y-4">
        <SectionHeader
          title="01. Monthly Progress & Period Achievement Trajectory"
          subtitle={
            lineViewMode === 'TIMELINE'
              ? `Ethiopian Fiscal Year monthly performance (${populatedMonthsCount}/12 months with saved reports). Dynamically updates as Category A figures are saved.`
              : `Performance percentage curve across ${monthlySeries.functionalCategories.length} agricultural & land functional sectors in ${activeAgReport?.header.reportingMonth || 'current report'}.`
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <StandardTabs<'TIMELINE' | 'CATEGORY'>
                ariaLabel="Monthly progress line chart view"
                variant="segmented"
                activeTab={lineViewMode}
                onChange={setLineViewMode}
                tabs={[
                  { id: 'TIMELINE', label: 'EFY Monthly Timeline' },
                  { id: 'CATEGORY', label: 'By Agricultural Sector' },
                ]}
              />
              <Button
                variant="outline"
                size="sm"
                icon={<FileImage className="h-3.5 w-3.5" />}
                disabled={exportingKey !== null}
                onClick={() =>
                  handleExportSinglePng(
                    'LINE_PNG',
                    lineChartRef,
                    'BQQU Smart — Monthly Progress Trajectory',
                    `Report: ${activeAgReport?.reportCode || 'Ag/Land'} · View: ${lineViewMode}`,
                    `bqqu-monthly-progress-${lineViewMode.toLowerCase()}.png`
                  )
                }
              >
                PNG
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={<FileText className="h-3.5 w-3.5" />}
                disabled={exportingKey !== null}
                onClick={() =>
                  handleExportSinglePdf(
                    'LINE_PDF',
                    'Monthly Progress & Achievement Trajectory',
                    `Source: ${activeAgReport?.reportCode || 'Ag/Land'}`,
                    lineChartRef,
                    lineViewMode === 'TIMELINE'
                      ? ['Month (EFY)', 'Quarter', 'Monthly %', 'Quarterly %', 'Cumulative %']
                      : ['Sector', 'Monthly %', 'Quarterly %', 'Cumulative %', 'Annual %'],
                    lineViewMode === 'TIMELINE'
                      ? monthlySeries.fiscalMonths
                          .filter((m) => m.hasSavedReport)
                          .map((m) => [
                            m.monthOromo,
                            m.quarter,
                            m.monthlyAchievementPct ?? 'N/A',
                            m.quarterlyAchievementPct ?? 'N/A',
                            m.cumulativeAchievementPct ?? 'N/A',
                          ])
                      : monthlySeries.functionalCategories.map((c) => [
                          c.label,
                          c.monthlyPct ?? 'N/A',
                          c.quarterlyPct ?? 'N/A',
                          c.cumulativePct ?? 'N/A',
                          c.annualPct ?? 'N/A',
                        ]),
                    `bqqu-monthly-progress-${lineViewMode.toLowerCase()}.pdf`
                  )
                }
              >
                PDF
              </Button>
            </div>
          }
        />

        <div ref={lineChartRef} className="h-[320px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            {lineViewMode === 'TIMELINE' ? (
              <LineChart
                data={monthlySeries.fiscalMonths}
                margin={{ top: 10, right: 24, left: 4, bottom: 16 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="monthOromo"
                  tick={{ fontSize: 11, fill: '#475569' }}
                  interval={0}
                  angle={-20}
                  textAnchor="end"
                  height={48}
                />
                <YAxis
                  domain={[0, 140]}
                  tickFormatter={(v) => `${v}%`}
                  tick={{ fontSize: 11, fill: '#475569' }}
                  width={44}
                />
                <Tooltip
                  contentStyle={{ fontSize: '12px', borderRadius: '6px', borderColor: '#cbd5e1' }}
                  formatter={(value, name) => [
                    value !== null && value !== undefined ? `${value}%` : 'N/A',
                    String(name),
                  ]}
                  labelFormatter={(label, payload) => {
                    const pt = payload?.[0]?.payload as { quarter?: string; populatedRowsCount?: number; reportCode?: string } | undefined;
                    return pt?.reportCode
                      ? `${label} (${pt.quarter}) · ${pt.reportCode} · ${pt.populatedRowsCount} populated rows`
                      : `${label} (${pt?.quarter || ''}) · No saved report yet`;
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Line
                  type="monotone"
                  dataKey="monthlyAchievementPct"
                  name="Monthly Achievement %"
                  stroke="#0F2942"
                  strokeWidth={2.5}
                  dot={{ r: 4, strokeWidth: 2 }}
                  activeDot={{ r: 6 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="quarterlyAchievementPct"
                  name="Quarterly Achievement %"
                  stroke="#15803D"
                  strokeWidth={2.2}
                  dot={{ r: 4 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="cumulativeAchievementPct"
                  name="Cumulative Achievement %"
                  stroke="#0284C7"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={{ r: 3.5 }}
                  connectNulls
                />
              </LineChart>
            ) : (
              <LineChart
                data={monthlySeries.functionalCategories}
                margin={{ top: 10, right: 24, left: 4, bottom: 32 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10.5, fill: '#475569' }}
                  interval={0}
                  angle={-24}
                  textAnchor="end"
                  height={62}
                />
                <YAxis
                  domain={[0, 140]}
                  tickFormatter={(v) => `${v}%`}
                  tick={{ fontSize: 11, fill: '#475569' }}
                  width={44}
                />
                <Tooltip
                  contentStyle={{ fontSize: '12px', borderRadius: '6px', borderColor: '#cbd5e1' }}
                  formatter={(value, name) => [
                    value !== null && value !== undefined ? `${value}%` : 'N/A',
                    String(name),
                  ]}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Line
                  type="monotone"
                  dataKey="monthlyPct"
                  name="Monthly %"
                  stroke="#0F2942"
                  strokeWidth={2.5}
                  dot={{ r: 4 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="quarterlyPct"
                  name="Quarterly %"
                  stroke="#15803D"
                  strokeWidth={2}
                  dot={{ r: 3.5 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="cumulativePct"
                  name="Cumulative %"
                  stroke="#0284C7"
                  strokeWidth={2}
                  dot={{ r: 3.5 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="annualPct"
                  name="Annual %"
                  stroke="#D97706"
                  strokeWidth={1.8}
                  strokeDasharray="3 3"
                  dot={{ r: 3 }}
                  connectNulls
                />
              </LineChart>
            )}
          </ResponsiveContainer>
        </div>
      </Card>

      {/* 2 & 3: Budget Expenditure Pie Chart + CHU Stacked Bar Chart */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Budget Distribution Pie Chart */}
        <Card padding="sm" className="space-y-3">
          <SectionHeader
            title="02. Budget Expenditure Distribution"
            subtitle={effectiveBudgetMetricLabel}
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                <StandardTabs<'ACTUAL' | 'PLANNED' | 'LINE_ITEMS'>
                  ariaLabel="Budget distribution metric"
                  variant="segmented"
                  activeTab={budgetMode}
                  onChange={setBudgetMode}
                  tabs={[
                    { id: 'ACTUAL', label: 'Actuals' },
                    { id: 'PLANNED', label: 'Planned' },
                    { id: 'LINE_ITEMS', label: 'Lines' },
                  ]}
                />
                <Button
                  variant="outline"
                  size="sm"
                  icon={<FileImage className="h-3.5 w-3.5" />}
                  disabled={exportingKey !== null}
                  onClick={() =>
                    handleExportSinglePng(
                      'PIE_PNG',
                      pieChartRef,
                      'BQQU Smart — Budget Distribution',
                      effectiveBudgetMetricLabel,
                      'bqqu-budget-distribution.png'
                    )
                  }
                >
                  PNG
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<FileText className="h-3.5 w-3.5" />}
                  disabled={exportingKey !== null}
                  onClick={() =>
                    handleExportSinglePdf(
                      'PIE_PDF',
                      'Budget Planning & Expenditure Distribution',
                      effectiveBudgetMetricLabel,
                      pieChartRef,
                      ['Category', 'Annual Plan (ETB)', 'Cum Actual (ETB)', 'Lines', 'Share %'],
                      budgetDistribution.slices.map((s) => [
                        s.name,
                        s.annualPlanEtb.toLocaleString(),
                        s.cumulativeActualEtb.toLocaleString(),
                        s.lineCount,
                        `${s.sharePct}%`,
                      ]),
                      'bqqu-budget-distribution.pdf'
                    )
                  }
                >
                  PDF
                </Button>
              </div>
            }
          />

          {!budgetDistribution.hasFinancialActuals && (
            <InlineAlert
              tone="warning"
              action={
                onJumpToTab ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onJumpToTab('CAT_C_BUDGET')}
                  >
                    Open Budget Sheet →
                  </Button>
                ) : undefined
              }
            >
              Source budget actuals are unrecorded (not coerced to 0). Enter expenditure in Category C to plot live ETB disbursements.
            </InlineAlert>
          )}

          <div ref={pieChartRef} className="h-[270px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={budgetDistribution.slices}
                  dataKey="sharePct"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={56}
                  outerRadius={94}
                  paddingAngle={2}
                >
                  {budgetDistribution.slices.map((entry, idx) => (
                    <Cell
                      key={entry.categoryCode}
                      fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                    />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{ fontSize: '12px', borderRadius: '6px', borderColor: '#cbd5e1' }}
                  formatter={(value, _, item) => {
                    const p = item?.payload as {
                      cumulativeActualEtb?: number;
                      annualPlanEtb?: number;
                      lineCount?: number;
                    } | undefined;
                    if (!p) return [`${value}%`, 'Share'];
                    if (budgetDistribution.hasFinancialActuals) {
                      return [
                        `${p.cumulativeActualEtb?.toLocaleString()} ETB (${value}%)`,
                        'Cumulative Actual',
                      ];
                    }
                    if (budgetDistribution.hasPlannedAmounts) {
                      return [
                        `${p.annualPlanEtb?.toLocaleString()} ETB (${value}%)`,
                        'Annual Plan',
                      ];
                    }
                    return [`${p.lineCount} lines (${value}%)`, 'Chart of Accounts'];
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
              </PieChart>
            </ResponsiveContainer>
          </div>

          {/* Tabular Distribution Breakdown */}
          <div className="border-t border-slate-100 pt-2 max-h-40 overflow-y-auto bqqu-scroll">
            <table className="w-full text-[11px] border-collapse">
              <thead className="sticky top-0 bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-1.5 text-left font-semibold">Category</th>
                  <th className="py-1.5 text-right font-semibold">Actual ETB</th>
                  <th className="py-1.5 text-right font-semibold">Plan ETB</th>
                  <th className="py-1.5 text-right font-semibold">Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {budgetDistribution.slices.slice(0, 8).map((s) => (
                  <tr key={s.categoryCode} className="hover:bg-slate-50/80">
                    <td className="py-1 font-sans text-slate-800">{s.name}</td>
                    <td className="py-1 text-right text-slate-700">
                      {budgetDistribution.hasFinancialActuals ? s.cumulativeActualEtb.toLocaleString() : 'N/A'}
                    </td>
                    <td className="py-1 text-right text-slate-700">
                      {s.annualPlanEtb > 0 ? s.annualPlanEtb.toLocaleString() : '—'}
                    </td>
                    <td className="py-1 text-right font-semibold text-[#0F2942]">{s.sharePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        {/* CHU Gender & Age Disaggregated Stacked Bar Chart */}
        <Card padding="sm" className="space-y-3">
          <SectionHeader
            title="03. Rural Employment (CHU) Disaggregated Data"
            subtitle={
              chuDimension === 'GENDER'
                ? 'Stacked Male (Dhiira) vs. Female (Dubartoota) employment across CHU sectors'
                : 'Stacked age bands (15–17, 18–34, 35–59, 60–64) across CHU sectors'
            }
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                <StandardTabs<'GENDER' | 'AGE'>
                  ariaLabel="CHU disaggregation dimension"
                  variant="segmented"
                  activeTab={chuDimension}
                  onChange={setChuDimension}
                  tabs={[
                    { id: 'GENDER', label: 'Gender' },
                    { id: 'AGE', label: 'Age Bands' },
                  ]}
                />
                <StandardSelect
                  aria-label="CHU employment track"
                  value={chuTrack}
                  onChange={(e) => setChuTrack(e.target.value as 'combined' | 'permanent' | 'temporary')}
                  className="w-auto min-w-[120px] min-h-[36px] py-1 text-xs"
                >
                  <option value="combined">Combined</option>
                  <option value="permanent">Permanent</option>
                  <option value="temporary">Temporary</option>
                </StandardSelect>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<FileImage className="h-3.5 w-3.5" />}
                  disabled={exportingKey !== null}
                  onClick={() =>
                    handleExportSinglePng(
                      'CHU_PNG',
                      chuChartRef,
                      `BQQU Smart — CHU Employment (${chuDimension})`,
                      `Track: ${chuTrack.toUpperCase()} · Report: ${activeChuReport?.reportCode || 'CHU'}`,
                      `bqqu-chu-${chuDimension.toLowerCase()}-${chuTrack}.png`
                    )
                  }
                >
                  PNG
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<FileText className="h-3.5 w-3.5" />}
                  disabled={exportingKey !== null}
                  onClick={() =>
                    handleExportSinglePdf(
                      'CHU_PDF',
                      `CHU Rural Employment (${chuDimension === 'GENDER' ? 'Gender' : 'Age Bands'})`,
                      `Track: ${chuTrack.toUpperCase()} · ${activeChuReport?.reportCode || 'CHU'}`,
                      chuChartRef,
                      chuDimension === 'GENDER'
                        ? ['CHU Sector', 'Male', 'Female', 'Total']
                        : ['CHU Sector', '15–17', '18–34', '35–59', '60–64'],
                      chuDimension === 'GENDER'
                        ? chuChartData.map((d) => [d.sectorLabel, d.male, d.female, d.male + d.female])
                        : chuChartData.map((d) => [d.sectorLabel, d.age15_17, d.age18_34, d.age35_59, d.age60_64]),
                      `bqqu-chu-${chuDimension.toLowerCase()}-${chuTrack}.pdf`
                    )
                  }
                >
                  PDF
                </Button>
              </div>
            }
          />

          {chuDimension === 'AGE' && !ageDataAvailable && (
            <InlineAlert
              tone="warning"
              action={
                onJumpToTab ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onJumpToTab('CAT_B_CHU')}
                  >
                    Enter Age Bands →
                  </Button>
                ) : undefined
              }
            >
              Age-band counts (15–17, 18–34, 35–59, 60–64) are not yet populated in the CHU Age Bands sheet.
            </InlineAlert>
          )}

          <div ref={chuChartRef} className="h-[310px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={chuChartData}
                margin={{ top: 10, right: 16, left: 0, bottom: 38 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="sectorLabel"
                  tick={{ fontSize: 10, fill: '#475569' }}
                  angle={-24}
                  textAnchor="end"
                  interval={0}
                  height={62}
                />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} width={40} />
                <Tooltip
                  contentStyle={{ fontSize: '12px', borderRadius: '6px', borderColor: '#cbd5e1' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                {chuDimension === 'GENDER' ? (
                  <>
                    <Bar dataKey="male" name="Male (Dhiira)" stackId="gender" fill="#0F2942" />
                    <Bar
                      dataKey="female"
                      name="Female (Dubartoota)"
                      stackId="gender"
                      fill="#15803D"
                      radius={[3, 3, 0, 0]}
                    />
                  </>
                ) : (
                  <>
                    <Bar dataKey="age15_17" name="Age 15–17" stackId="age" fill="#0284C7" />
                    <Bar dataKey="age18_34" name="Age 18–34" stackId="age" fill="#0F2942" />
                    <Bar dataKey="age35_59" name="Age 35–59" stackId="age" fill="#15803D" />
                    <Bar
                      dataKey="age60_64"
                      name="Age 60–64"
                      stackId="age"
                      fill="#D97706"
                      radius={[3, 3, 0, 0]}
                    />
                  </>
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  );
};
