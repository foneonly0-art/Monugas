import React, { useMemo, useState } from 'react';
import {
  ArrowUpLeft,
  BarChart3,
  Clock,
  Download,
  Layers,
  MapPin,
  Printer,
  ShieldCheck,
  Wallet,
  AlertTriangle,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CentralAppState, LocationUnit, ModuleCode, RouteKey, UserAccount } from '../types/bqqu';
import type { ReportingTier } from '../types/standardizedReporting';
import { filterReadableIndicators, filterReadableRecords, getRoleProfile } from '../lib/permissions';
import {
  MODULE_METADATA,
  computeM04StockBalances,
  evaluateM14IndicatorFormula,
  toCsvString,
  triggerFileDownload,
} from '../lib/validation';
import { dispatchScreenPrint } from '../lib/planningReportingEngine';
import {
  DEPARTMENT_REPORTING_CONFIGS,
  buildReportingDashboardReconciliation,
} from '../lib/reportingEngine';
import { CascadingLocationSelector } from './CascadingLocationSelector';
import { OromiaMapView } from './OromiaMapView';
import {
  Button,
  Card,
  DataTableContainer,
  EmptyState,
  MetricCard,
  PageHeader,
  SectionHeader,
  StandardSelect,
  StandardTabs,
  StatusBadge,
} from './ui';

interface DashboardViewProps {
  state: CentralAppState;
  currentUser: UserAccount;
  onNavigate: (route: RouteKey, subTab?: string) => void;
}

interface DrillChartRow {
  id: string;
  name: string;
  shortName: string;
  officialCode: string;
  level: LocationUnit['level'];
  verified: number;
  pending: number;
  total: number;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  currentUser,
  onNavigate,
}) => {
  const [selectedLocId, setSelectedLocId] = useState<string>('loc-oromia');
  const [periodFilter, setPeriodFilter] = useState<string>('ALL');
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [tierFilter, setTierFilter] = useState<'ALL' | ReportingTier>('ALL');
  const [regionalChartMode, setRegionalChartMode] = useState<'woreda' | 'zone'>('woreda');
  const [includeEmptyUnits, setIncludeEmptyUnits] = useState<boolean>(false);

  const roleProfile = getRoleProfile(currentUser.roleCode);
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const selectedUnit = locMap.get(selectedLocId) || locMap.get('loc-oromia') || state.locations[0];

  const reportingReconciliation = useMemo(
    () =>
      buildReportingDashboardReconciliation(
        {
          locations: state.locations,
          organizationUnitId: state.config.organizationUnitId,
          enforceStrictLocationScope: state.config.enforceStrictLocationScope,
          reportingPeriods: state.reportingPeriods,
          standardizedReports: state.standardizedReports,
          standardizedTemplates: state.standardizedTemplates,
          reports: state.reports,
          o4Reports: state.o4Reports,
          annualPlans: state.annualPlans,
          quarterlyPlans: state.quarterlyPlans,
          monthlyPlans: state.monthlyPlans,
          weeklyPlans: state.weeklyPlans,
          plannedActivities: state.plannedActivities,
          performanceIndicators: state.performanceIndicators,
        },
        currentUser,
        {
          locationId: selectedLocId,
          departmentCode: deptFilter === 'ALL' ? undefined : deptFilter,
          reportingPeriodId: periodFilter === 'ALL' ? undefined : periodFilter,
          reportingTier: tierFilter === 'ALL' ? undefined : tierFilter,
        }
      ),
    [state, currentUser, selectedLocId, deptFilter, periodFilter, tierFilter]
  );

  const authorizedRecords = useMemo(
    () =>
      filterReadableRecords(
        currentUser,
        state.records,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.records, state.locations, state.config.enforceStrictLocationScope]
  );

  const readableIndicators = useMemo(
    () =>
      filterReadableIndicators(
        currentUser,
        state.indicators,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.indicators, state.locations, state.config.enforceStrictLocationScope]
  );

  const descendantIds = useMemo(() => {
    if (!selectedLocId || selectedLocId === 'loc-oromia') {
      return new Set(state.locations.map((l) => l.id));
    }
    const set = new Set<string>([selectedLocId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const l of state.locations) {
        if (l.parentId && set.has(l.parentId) && !set.has(l.id)) {
          set.add(l.id);
          changed = true;
        }
      }
    }
    return set;
  }, [selectedLocId, state.locations]);

  const filteredRecords = useMemo(() => {
    return authorizedRecords.filter((r) => {
      if (!descendantIds.has(r.locationId)) return false;
      if (periodFilter !== 'ALL' && r.reportingPeriod !== periodFilter) return false;
      return true;
    });
  }, [authorizedRecords, descendantIds, periodFilter]);

  const periods = useMemo(
    () => Array.from(new Set(authorizedRecords.map((r) => r.reportingPeriod))).sort(),
    [authorizedRecords]
  );

  const breadcrumbChain = useMemo(() => {
    const chain: LocationUnit[] = [];
    let cur: LocationUnit | undefined = selectedUnit;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? locMap.get(cur.parentId) : undefined;
    }
    return chain;
  }, [selectedUnit, locMap]);

  const drillChartData = useMemo<{
    title: string;
    subtitle: string;
    rows: DrillChartRow[];
    canDrillDeeper: boolean;
  }>(() => {
    const recordMatchesUnit = (rec: (typeof filteredRecords)[number], unit: LocationUnit): boolean => {
      if (rec.locationId === unit.id) return true;
      if (unit.level === 'ZONE') return rec.zoneId === unit.id;
      if (unit.level === 'WOREDA') return rec.woredaId === unit.id;
      if (unit.level === 'KEBELE') return rec.kebeleId === unit.id;
      return true;
    };

    const buildRows = (units: LocationUnit[]): DrillChartRow[] => {
      return units
        .map((u) => {
          const recs = filteredRecords.filter((r) => recordMatchesUnit(r, u));
          const verified = recs.filter(
            (r) => r.status === 'VERIFIED' || r.status === 'APPROVED'
          ).length;
          const total = recs.length;
          return {
            id: u.id,
            name: u.name,
            shortName: u.name.replace(/ Woreda| Zone| Kebele| Administration/g, ''),
            officialCode: u.officialCode || u.code,
            level: u.level,
            verified,
            pending: Math.max(0, total - verified),
            total,
          };
        })
        .filter((r) => (includeEmptyUnits ? true : r.total > 0))
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    };

    if (!selectedUnit || selectedUnit.level === 'REGION') {
      if (regionalChartMode === 'zone') {
        const zones = state.locations.filter((l) => l.level === 'ZONE' && l.active);
        return {
          title: 'Records by Zone (Oromia Regional Scope)',
          subtitle: 'Click any Zone bar to drill down into its Woredas',
          rows: buildRows(zones),
          canDrillDeeper: true,
        };
      }
      const woredas = state.locations.filter((l) => l.level === 'WOREDA' && l.active);
      return {
        title: 'Records by Woreda (Current Geographic Scope)',
        subtitle: 'Click any Woreda bar to drill down into Kebele-level records',
        rows: buildRows(woredas).slice(0, 32),
        canDrillDeeper: true,
      };
    }

    if (selectedUnit.level === 'ZONE') {
      const zoneWoredas = state.locations.filter(
        (l) => l.level === 'WOREDA' && l.parentId === selectedUnit.id && l.active
      );
      return {
        title: `Records by Woreda — ${selectedUnit.name}`,
        subtitle: `${zoneWoredas.length} Woredas/Towns in scope · Click any Woreda bar to drill down into Kebeles`,
        rows: buildRows(zoneWoredas).slice(0, 48),
        canDrillDeeper: true,
      };
    }

    if (selectedUnit.level === 'WOREDA') {
      const woredaKebeles = state.locations.filter(
        (l) => l.level === 'KEBELE' && l.parentId === selectedUnit.id && l.active
      );
      return {
        title: `Records by Kebele — ${selectedUnit.name}`,
        subtitle: `${woredaKebeles.length} Kebeles registered · Click a Kebele bar to focus map`,
        rows: buildRows(woredaKebeles).slice(0, 48),
        canDrillDeeper: true,
      };
    }

    const siblingKebeles = state.locations.filter(
      (l) => l.level === 'KEBELE' && l.parentId === selectedUnit.parentId && l.active
    );
    return {
      title: `Kebele Context — ${selectedUnit.name}`,
      subtitle: 'Showing active Kebeles under parent Woreda',
      rows: buildRows(siblingKebeles).slice(0, 48),
      canDrillDeeper: false,
    };
  }, [selectedUnit, regionalChartMode, state.locations, filteredRecords, includeEmptyUnits]);

  const moduleDistribution = useMemo(() => {
    const counts = new Map<ModuleCode, { total: number; verified: number }>();
    for (const r of filteredRecords) {
      const prev = counts.get(r.module) || { total: 0, verified: 0 };
      prev.total += 1;
      if (r.status === 'VERIFIED' || r.status === 'APPROVED') prev.verified += 1;
      counts.set(r.module, prev);
    }
    return Array.from(counts.entries())
      .map(([code, val]) => ({
        code,
        name: MODULE_METADATA[code].shortName,
        route: MODULE_METADATA[code].route as RouteKey,
        verified: val.verified,
        pending: Math.max(0, val.total - val.verified),
        total: val.total,
      }))
      .sort((a, b) => b.total - a.total);
  }, [filteredRecords]);

  const zonePerformance = useMemo(() => {
    const zones = state.locations.filter((l) => l.level === 'ZONE');
    return zones
      .map((z) => {
        const recs = filteredRecords.filter((r) => r.zoneId === z.id || r.locationId === z.id);
        const verified = recs.filter(
          (r) => r.status === 'VERIFIED' || r.status === 'APPROVED'
        ).length;
        return {
          zone: z,
          total: recs.length,
          verified,
          pct: recs.length > 0 ? Math.round((verified / recs.length) * 100) : 0,
        };
      })
      .filter((row) => row.total > 0 || selectedLocId === row.zone.id || selectedLocId === 'loc-oromia')
      .sort((a, b) => b.total - a.total);
  }, [state.locations, filteredRecords, selectedLocId]);

  const stockBalances = useMemo(
    () => computeM04StockBalances(filteredRecords, state.config.minimumStockThreshold),
    [filteredRecords, state.config.minimumStockThreshold]
  );

  const handleExportDashboardCsv = () => {
    const headers = [
      'Reference',
      'Module',
      'Title',
      'Location',
      'Status',
      'Period',
      'Quantity',
      'Unit',
      'Financial ETB',
    ];
    const rows = filteredRecords.map((r) => [
      r.referenceCode,
      r.module,
      r.title,
      locMap.get(r.locationId)?.name || r.locationId,
      r.status,
      r.reportingPeriod,
      r.quantity ?? '',
      r.unit ?? '',
      r.financialAmountEtb ?? '',
    ]);
    triggerFileDownload(
      `bqqu-institutional-analytics-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsvString(headers, rows),
      'text/csv;charset=utf-8'
    );
  };

  const handleBarDrillClick = (entry: unknown) => {
    if (!drillChartData.canDrillDeeper) return;
    const row = (entry as { payload?: DrillChartRow })?.payload || (entry as DrillChartRow | undefined);
    if (row?.id) {
      setSelectedLocId(row.id);
    }
  };

  const calculatedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="space-y-6">
      {/* Header & Analytical Filters */}
      <PageHeader
        eyebrow={state.config.organizationName}
        title="Institutional Analytics Dashboard"
        subtitle={`Analytical portfolio, M&E variance, stock ledger & geographic performance · Role: ${roleProfile.label}`}
        meta={
          <>
            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
              <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              Calculated: {calculatedAt}
            </span>
            <span>·</span>
            <span>Scope: {selectedUnit?.name || 'Oromia'}</span>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 no-print">
            <StandardSelect
              value={periodFilter}
              onChange={(e) => setPeriodFilter(e.target.value)}
              aria-label="Filter analytics by reporting period"
              className="w-auto min-w-[150px]"
            >
              <option value="ALL">All Reporting Periods</option>
              {periods.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </StandardSelect>
            <Button
              variant="outline"
              size="sm"
              icon={<BarChart3 className="h-3.5 w-3.5" />}
              onClick={() => onNavigate('reports', 'charts')}
            >
              Visual Analytics
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('reports', 'quality')}
            >
              Data Integrity Engine
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<Printer className="h-3.5 w-3.5" />}
              onClick={() =>
                dispatchScreenPrint(
                  'BQQU Smart Institutional Analytics',
                  `Period: ${periodFilter}`,
                  'bqqu-dashboard-analytics.html'
                )
              }
            >
              Print
            </Button>
            {roleProfile.canExportData && (
              <Button
                variant="primary"
                size="sm"
                icon={<Download className="h-3.5 w-3.5" />}
                onClick={handleExportDashboardCsv}
              >
                Export CSV
              </Button>
            )}
          </div>
        }
      />

      <Card padding="md" className="no-print space-y-3">
        <CascadingLocationSelector
          locations={state.locations}
          value={selectedLocId}
          onChange={(sel) => setSelectedLocId(sel.effectiveLocationId)}
          allowAllAtAnyLevel
          compact
          label="Analytical Geographic Filter"
        />
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-600">Department:</span>
            <StandardSelect
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              aria-label="Filter analytics by department"
              className="w-auto min-w-[200px]"
            >
              <option value="ALL">All 18 Departments (D01–D18)</option>
              {DEPARTMENT_REPORTING_CONFIGS.map((d) => (
                <option key={d.code} value={d.code}>
                  {d.code} · {d.name}
                </option>
              ))}
            </StandardSelect>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-600">Reporting Tier:</span>
            <StandardSelect
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value as 'ALL' | ReportingTier)}
              aria-label="Filter analytics by reporting tier"
              className="w-auto min-w-[140px]"
            >
              <option value="ALL">All Tiers</option>
              <option value="ANNUAL">Annual</option>
              <option value="QUARTERLY">Quarterly</option>
              <option value="MONTHLY">Monthly</option>
              <option value="WEEKLY">Weekly</option>
            </StandardSelect>
          </div>
        </div>
      </Card>

      {/* Analytical Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="Filtered Records"
          value={filteredRecords.length}
          detail={`${
            filteredRecords.filter((r) => r.status === 'APPROVED' || r.status === 'VERIFIED').length
          } Verified / Official`}
          icon={<Layers className="h-4 w-4" />}
          tone="navy"
        />
        <MetricCard
          label="GPS Precision Coverage"
          value={filteredRecords.filter((r) => r.coordinateSource === 'VERIFIED_GPS').length}
          detail={`${
            filteredRecords.filter((r) => r.coordinateSource !== 'VERIFIED_GPS').length
          } Estimated Centroids`}
          icon={<ShieldCheck className="h-4 w-4" />}
          tone="green"
        />
        <MetricCard
          label="Tracked Financial Value"
          value={`${filteredRecords
            .reduce((s, r) => s + (r.financialAmountEtb || 0), 0)
            .toLocaleString()} ETB`}
          detail="IPC, PSNP & Stock valuation"
          icon={<Wallet className="h-4 w-4" />}
          tone="default"
        />
        <MetricCard
          label="M04 Low-Stock Alerts"
          value={stockBalances.filter((s) => s.lowStock).length}
          detail={`Threshold: ${state.config.minimumStockThreshold} units`}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={stockBalances.some((s) => s.lowStock) ? 'warning' : 'green'}
        />
      </div>

      {/* Drill-Down Recharts Visualization: Records-by-Woreda (Current Geographic Scope) */}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#0F2942]" aria-hidden="true" />
              <h2 className="text-sm font-bold text-[#0F2942]">{drillChartData.title}</h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">{drillChartData.subtitle}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              {breadcrumbChain.map((node, idx) => (
                <React.Fragment key={node.id}>
                  {idx > 0 && <span className="text-slate-400">/</span>}
                  <button
                    type="button"
                    onClick={() => setSelectedLocId(node.id)}
                    className={`cursor-pointer hover:underline ${
                      node.id === selectedUnit?.id ? 'font-semibold text-[#0F2942]' : 'text-slate-600'
                    }`}
                  >
                    {node.name}
                  </button>
                </React.Fragment>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs no-print">
            {selectedUnit && selectedUnit.parentId && (
              <Button
                variant="outline"
                size="sm"
                icon={<ArrowUpLeft className="h-3.5 w-3.5" />}
                onClick={() => setSelectedLocId(selectedUnit.parentId!)}
              >
                Up One Level
              </Button>
            )}
            {(!selectedUnit || selectedUnit.level === 'REGION') && (
              <StandardTabs
                ariaLabel="Regional chart grouping"
                variant="segmented"
                activeTab={regionalChartMode}
                onChange={setRegionalChartMode}
                tabs={[
                  { id: 'woreda', label: 'By Woreda' },
                  { id: 'zone', label: 'By Zone' },
                ]}
              />
            )}
            <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer pl-1">
              <input
                type="checkbox"
                checked={includeEmptyUnits}
                onChange={(e) => setIncludeEmptyUnits(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-[#0F2942]"
              />
              Include 0-record units
            </label>
          </div>
        </div>

        {drillChartData.rows.length === 0 ? (
          <EmptyState
            title="No operational records in selected geographic scope"
            description={`Enable "Include 0-record units" to inspect all sub-units under ${
              selectedUnit?.name || 'selected scope'
            }.`}
          />
        ) : (
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={drillChartData.rows}
                margin={{ top: 8, right: 16, left: 0, bottom: 42 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="shortName"
                  tick={{ fontSize: 11, fill: '#475569' }}
                  angle={-24}
                  textAnchor="end"
                  interval={0}
                  height={56}
                />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} width={36} />
                <Tooltip
                  contentStyle={{
                    fontSize: '12px',
                    borderRadius: '8px',
                    borderColor: '#cbd5e1',
                  }}
                  formatter={(value, name) => [
                    `${value} record(s)`,
                    name === 'verified' ? 'Verified / Approved' : 'Submitted / Draft',
                  ]}
                  labelFormatter={(_, payload) => {
                    const row = payload?.[0]?.payload as DrillChartRow | undefined;
                    return row ? `${row.name} (${row.officialCode})` : '';
                  }}
                />
                <Legend
                  wrapperStyle={{ fontSize: '11px', paddingTop: '4px' }}
                  formatter={(val) =>
                    val === 'verified' ? 'Verified / Approved' : 'Submitted / Draft'
                  }
                />
                <Bar
                  dataKey="verified"
                  stackId="records"
                  fill="#15803D"
                  radius={[0, 0, 0, 0]}
                  cursor={drillChartData.canDrillDeeper ? 'pointer' : 'default'}
                  onClick={handleBarDrillClick}
                />
                <Bar
                  dataKey="pending"
                  stackId="records"
                  fill="#0F2942"
                  radius={[4, 4, 0, 0]}
                  cursor={drillChartData.canDrillDeeper ? 'pointer' : 'default'}
                  onClick={handleBarDrillClick}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs no-print">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-600">
            <MapPin className="h-3.5 w-3.5 text-[#15803D]" aria-hidden="true" /> Quick Scope Jump:
          </span>
          <Button
            variant={selectedLocId === 'loc-oromia' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setSelectedLocId('loc-oromia')}
          >
            All Oromia ({state.locations.filter((l) => l.level === 'ZONE').length} Zones)
          </Button>
          <Button
            variant={selectedLocId === 'loc-zn-east-hararghe' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setSelectedLocId('loc-zn-east-hararghe')}
          >
            East Hararghe Zone (
            {state.locations.filter((l) => l.level === 'WOREDA' && l.parentId === 'loc-zn-east-hararghe').length}{' '}
            Woredas)
          </Button>
          <Button
            variant={selectedLocId === 'loc-wr-bedeno' ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setSelectedLocId('loc-wr-bedeno')}
          >
            Bedeno Woreda (
            {state.locations.filter((l) => l.level === 'KEBELE' && l.parentId === 'loc-wr-bedeno').length}{' '}
            Kebeles)
          </Button>
        </div>
      </Card>

      {/* Interactive Offline Leaflet GIS Map */}
      <OromiaMapView
        locations={state.locations}
        geoJsonBoundaries={state.geoJsonBoundaries}
        records={state.records}
        currentUser={currentUser}
        selectedLocationId={selectedLocId}
        onSelectLocation={setSelectedLocId}
        heightClass="h-[420px]"
      />

      {/* Portfolio Bar Chart & Scoped M&E Indicator Achievement */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <SectionHeader
            title="Module Portfolio Volume vs Verification"
            subtitle="Stacked verified vs pending/draft count across authorized modules."
          />
          {moduleDistribution.length === 0 ? (
            <EmptyState
              title="No module activity in current filter"
              description="Adjust period or geographic scope to inspect module distribution."
              className="mt-4"
            />
          ) : (
            <div className="mt-4 h-[290px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={moduleDistribution}
                  margin={{ top: 8, right: 12, left: 0, bottom: 16 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="code" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} width={32} />
                  <Tooltip
                    contentStyle={{
                      fontSize: '12px',
                      borderRadius: '8px',
                      borderColor: '#cbd5e1',
                    }}
                    labelFormatter={(_, payload) => {
                      const row = payload?.[0]?.payload as { code: string; name: string } | undefined;
                      return row ? `${row.code} · ${row.name}` : '';
                    }}
                  />
                  <Legend
                    wrapperStyle={{ fontSize: '11px' }}
                    formatter={(val) =>
                      val === 'verified' ? 'Verified / Approved' : 'Submitted / Draft'
                    }
                  />
                  <Bar
                    dataKey="verified"
                    stackId="mod"
                    fill="#15803D"
                    cursor="pointer"
                    onClick={(entry) => {
                      const row = (entry as { payload?: { route: RouteKey } })?.payload;
                      if (row?.route) onNavigate(row.route);
                    }}
                  />
                  <Bar
                    dataKey="pending"
                    stackId="mod"
                    fill="#0F2942"
                    radius={[4, 4, 0, 0]}
                    cursor="pointer"
                    onClick={(entry) => {
                      const row = (entry as { payload?: { route: RouteKey } })?.payload;
                      if (row?.route) onNavigate(row.route);
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <DataTableContainer
          title="M&E Indicator Achievement"
          subtitle="Filtered strictly to authorized geographic scope."
          toolbar={
            <Button variant="ghost" size="sm" onClick={() => onNavigate('m14')}>
              Open M14 Registry →
            </Button>
          }
        >
          {readableIndicators.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No indicators in scope" />
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Indicator</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Actual / Target</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Computed</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {readableIndicators.map((ind) => {
                  const res = evaluateM14IndicatorFormula(ind.formula, {
                    actual: ind.actual,
                    target: ind.target,
                    baseline: ind.baseline,
                    previousActual: ind.previousActual,
                  });
                  return (
                    <tr key={ind.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{ind.name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{ind.code}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {ind.actual} / {ind.target}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-[#15803D] whitespace-nowrap">
                        {res.value !== null ? `${res.value}%` : 'Err'}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <StatusBadge status={ind.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </DataTableContainer>
      </div>

      {/* Phase 6 Consolidated Reporting Reconciliation & 18-Department Rollup */}
      <div className="space-y-4">
        <SectionHeader
          title="Consolidated Reporting Reconciliation & 18-Department Performance"
          subtitle="Aggregated strictly from verified/approved reports and validated indicators; M15 confidential records remain isolated."
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('reports', 'departmental')}
            >
              Open Departmental Console
            </Button>
          }
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            label="Validated Reports"
            value={`${reportingReconciliation.validatedReportsCount} / ${reportingReconciliation.totalReportsCount}`}
            detail={`${reportingReconciliation.pendingReviewReportsCount} under review · ${reportingReconciliation.returnedReportsCount} returned`}
            tone="navy"
          />
          <MetricCard
            label="Plan vs Actual Achievement"
            value={
              reportingReconciliation.overallAchievementPct !== null
                ? `${reportingReconciliation.overallAchievementPct}%`
                : 'No Validated Figures'
            }
            detail={`Plan: ${reportingReconciliation.overallTargetTotal ?? '—'} · Actual: ${reportingReconciliation.overallActualTotal ?? '—'} · Var: ${reportingReconciliation.overallVariance ?? '—'}`}
            tone="green"
          />
          <MetricCard
            label={`Period Delta (${reportingReconciliation.periodComparison.currentPeriodLabel})`}
            value={
              reportingReconciliation.periodComparison.deltaAbsolute !== null
                ? reportingReconciliation.periodComparison.deltaAbsolute.toLocaleString()
                : 'Single Cycle'
            }
            detail={
              reportingReconciliation.periodComparison.deltaPct !== null
                ? `${reportingReconciliation.periodComparison.deltaPct > 0 ? '+' : ''}${reportingReconciliation.periodComparison.deltaPct}% vs ${reportingReconciliation.periodComparison.previousPeriodLabel}`
                : 'Awaiting second validated period'
            }
          />
          <MetricCard
            label="Evidence & Missing Cycles"
            value={`${reportingReconciliation.evidenceSummary.reviewerVerifiedReports} Attested`}
            detail={`${reportingReconciliation.evidenceSummary.checksumVerifiedAttachments}/${reportingReconciliation.evidenceSummary.totalAttachmentsLinked} SHA-256 · ${reportingReconciliation.missingReportsCount} missing cycles`}
            tone={reportingReconciliation.missingReportsCount > 0 ? 'warning' : 'green'}
          />
        </div>

        <DataTableContainer
          title={`18-Department Reporting Summary (${reportingReconciliation.departmentalPerformance.length} Departments)`}
          subtitle={`Mean Data Quality Score: ${reportingReconciliation.meanDataQualityScore ?? '—'}/100 · Quality Blocked Reports: ${reportingReconciliation.blockedQualityReportsCount}`}
        >
          <div className="max-h-[340px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-semibold">Dept</th>
                  <th className="px-3 py-2 text-right font-semibold">Activities</th>
                  <th className="px-3 py-2 text-right font-semibold">DEC-002 Unconfirmed</th>
                  <th className="px-3 py-2 text-right font-semibold">Validated / Total</th>
                  <th className="px-3 py-2 text-right font-semibold">Planned</th>
                  <th className="px-3 py-2 text-right font-semibold">Validated Actual</th>
                  <th className="px-3 py-2 text-right font-semibold">Variance</th>
                  <th className="px-3 py-2 text-right font-semibold">Ach %</th>
                  <th className="px-3 py-2 text-right font-semibold">Evidence Attested</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reportingReconciliation.departmentalPerformance.map((dp) => (
                  <tr key={dp.departmentCode} className="hover:bg-slate-50">
                    <td className="px-3 py-2">
                      <div className="font-semibold text-[#0F2942]">
                        {dp.departmentCode} · {dp.departmentName}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {dp.canonicalActivitiesCount}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-700">
                      {dp.unresolvedUnitsCount}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {dp.validatedReportsCount} / {dp.totalReports}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {dp.totalPlannedTarget !== null ? dp.totalPlannedTarget.toLocaleString() : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {dp.totalValidatedActual !== null ? dp.totalValidatedActual.toLocaleString() : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {dp.variance !== null ? dp.variance.toLocaleString() : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-[#15803D]">
                      {dp.achievementPct !== null ? `${dp.achievementPct}%` : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {dp.evidenceVerifiedCount} / {dp.evidenceAttachedCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataTableContainer>
      </div>

      {/* Zone Performance Table */}
      <DataTableContainer
        title={`Oromia Zone Performance Summary (${zonePerformance.length} Zones)`}
        subtitle="Click any Zone row to filter the entire analytical dashboard."
      >
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Zone / Special Zone</th>
              <th className="px-4 py-2.5 font-semibold">Official Code</th>
              <th className="px-4 py-2.5 text-right font-semibold">Records</th>
              <th className="px-4 py-2.5 text-right font-semibold">Verified</th>
              <th className="px-4 py-2.5 text-right font-semibold">Verification Rate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {zonePerformance.map((row) => (
              <tr
                key={row.zone.id}
                onClick={() => setSelectedLocId(row.zone.id)}
                className="cursor-pointer hover:bg-slate-50"
              >
                <td className="px-4 py-2.5 font-medium text-slate-900">{row.zone.name}</td>
                <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                  {row.zone.officialCode || row.zone.code}
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{row.total}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#15803D]">
                  {row.verified}
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                  {row.pct}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableContainer>
    </div>
  );
};

export const DesktopDashboardView = DashboardView;
