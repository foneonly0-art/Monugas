import React, { useMemo, useState } from 'react';
import { Calculator, Calendar, CheckCircle2, CloudSun, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import type {
  CentralAppState,
  CropCalendarPlan,
  IndicatorRecord,
  ModuleCode,
  RecordVerificationStatus,
  SaveOperationResult,
  UserAccount,
  WeatherCacheEntry,
} from '../types/bqqu';
import {
  canVerifyOrApproveEntity,
  filterReadableIndicators,
  getRoleProfile,
} from '../lib/permissions';
import {
  MODULE_METADATA,
  evaluateM14IndicatorFormula,
  validateIndicatorRecord,
} from '../lib/validation';
import { CascadingLocationSelector } from './CascadingLocationSelector';
import {
  Button,
  Card,
  DataTableContainer,
  EmptyState,
  FormField,
  InlineAlert,
  MetricCard,
  PageHeader,
  StandardInput,
  StandardSelect,
  StandardTabs,
  StatusBadge,
} from './ui';

interface MeViewProps {
  state: CentralAppState;
  currentUser: UserAccount;
  onSaveIndicator: (ind: IndicatorRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onTransitionIndicator: (id: string, nextStatus: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
}

const FORMULA_LIBRARY = [
  { label: 'Target Achievement (%)', formula: '(actual / target) * 100' },
  { label: 'Baseline Improvement (%)', formula: '((actual - baseline) / (target - baseline)) * 100' },
  { label: 'Period-over-Period Growth (%)', formula: '((actual - previousActual) / previousActual) * 100' },
  { label: 'Absolute Variance', formula: 'actual - target' },
];

export const MeIndicatorsView: React.FC<MeViewProps> = ({
  state,
  currentUser,
  onSaveIndicator,
  onTransitionIndicator,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const [subTab, setSubTab] = useState<'registry' | 'create' | 'geo'>('registry');
  const [errors, setErrors] = useState<string[]>([]);
  const [reasonDraft, setReasonDraft] = useState('');

  const [draft, setDraft] = useState<IndicatorRecord>({
    id: `ind-${Date.now()}`,
    code: 'KPI-M01-NEW',
    name: '',
    module: 'M01',
    locationId: 'loc-zn-east-shewa',
    reportingPeriod: state.config.activeReportingPeriod || '2026-Q4',
    unit: '%',
    baseline: 0,
    target: 100,
    actual: 0,
    previousActual: 0,
    formula: '(actual / target) * 100',
    formulaLocked: false,
    evidenceRef: '',
    status: 'DRAFT',
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);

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

  const liveEval = useMemo(
    () =>
      evaluateM14IndicatorFormula(draft.formula, {
        actual: draft.actual,
        target: draft.target,
        baseline: draft.baseline,
        previousActual: draft.previousActual,
      }),
    [draft]
  );

  const handleSave = async (status: RecordVerificationStatus) => {
    const candidate: IndicatorRecord = {
      ...draft,
      status,
      updatedAt: Date.now(),
    };
    const res = validateIndicatorRecord(candidate);
    setErrors(res.errors);
    if (!res.valid) return;
    const saveRes = await onSaveIndicator(candidate, !state.indicators.some((i) => i.id === candidate.id));
    if (saveRes && saveRes.ok === false) {
      setErrors([saveRes.error || 'Offline persistence failed. Indicator draft preserved.']);
      return;
    }
    setSubTab('registry');
  };

  const meTabs = [
    { id: 'registry' as const, label: 'Registry', count: readableIndicators.length },
    { id: 'geo' as const, label: 'Geographic Aggregation' },
    ...(roleProfile.canCreateOperational
      ? [{ id: 'create' as const, label: 'Define KPI', icon: <Plus className="h-3.5 w-3.5" /> }]
      : []),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="M14 · MONITORING & EVALUATION"
        title="Indicator Registry, Formula Engine & Verification"
        subtitle="Define KPIs, evaluate formulas offline, and enforce verification Segregation of Duties."
        meta={
          <StandardTabs
            tabs={meTabs}
            activeTab={subTab}
            onChange={(nextTab) => {
              if (nextTab === 'create' && subTab !== 'create') {
                setErrors([]);
                setDraft({
                  id: `ind-${Date.now()}`,
                  code: `KPI-${String(Date.now()).slice(-4)}`,
                  name: '',
                  module: 'M01',
                  locationId: currentUser.assignedLocationId || 'loc-zn-east-shewa',
                  reportingPeriod: state.config.activeReportingPeriod || '2026-Q4',
                  unit: '%',
                  baseline: 0,
                  target: 100,
                  actual: 0,
                  previousActual: 0,
                  formula: '(actual / target) * 100',
                  formulaLocked: false,
                  evidenceRef: '',
                  status: 'DRAFT',
                  organizationUnitId: state.config.organizationUnitId,
                  createdByUserId: currentUser.id,
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                });
              }
              setSubTab(nextTab);
            }}
            ariaLabel="M14 M&E workspace tabs"
          />
        }
      />

      {errors.length > 0 && (
        <InlineAlert tone="danger" title="Indicator Validation Error">
          <ul className="list-disc pl-4 space-y-0.5">
            {errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </InlineAlert>
      )}

      {subTab === 'create' && (
        <Card padding="lg" className="space-y-4">
          <h2 className="text-base font-bold text-[#0F2942]">Create / Update M&E Indicator</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Indicator Code" htmlFor="ind-code" required>
              <StandardInput
                id="ind-code"
                type="text"
                value={draft.code}
                onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                className="font-mono text-xs"
              />
            </FormField>
            <div className="sm:col-span-2">
              <FormField label="Indicator Name" htmlFor="ind-name" required>
                <StandardInput
                  id="ind-name"
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </FormField>
            </div>
          </div>

          <CascadingLocationSelector
            locations={state.locations}
            value={draft.locationId}
            onChange={(sel) => setDraft({ ...draft, locationId: sel.effectiveLocationId })}
            allowAllAtAnyLevel
            compact
          />

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
            <FormField label="Module" htmlFor="ind-module">
              <StandardSelect
                id="ind-module"
                value={draft.module}
                onChange={(e) => setDraft({ ...draft, module: e.target.value as ModuleCode })}
              >
                {Object.keys(MODULE_METADATA).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </StandardSelect>
            </FormField>
            <FormField label="Baseline" htmlFor="ind-base">
              <StandardInput
                id="ind-base"
                type="number"
                value={draft.baseline}
                onChange={(e) => setDraft({ ...draft, baseline: Number(e.target.value) })}
                className="font-mono text-xs tabular-nums"
              />
            </FormField>
            <FormField label="Target" htmlFor="ind-target">
              <StandardInput
                id="ind-target"
                type="number"
                value={draft.target}
                onChange={(e) => setDraft({ ...draft, target: Number(e.target.value) })}
                className="font-mono text-xs tabular-nums"
              />
            </FormField>
            <FormField label="Actual" htmlFor="ind-actual">
              <StandardInput
                id="ind-actual"
                type="number"
                value={draft.actual}
                onChange={(e) => setDraft({ ...draft, actual: Number(e.target.value) })}
                className="font-mono text-xs tabular-nums"
              />
            </FormField>
            <FormField label="Previous Period" htmlFor="ind-prev">
              <StandardInput
                id="ind-prev"
                type="number"
                value={draft.previousActual ?? 0}
                onChange={(e) => setDraft({ ...draft, previousActual: Number(e.target.value) })}
                className="font-mono text-xs tabular-nums"
              />
            </FormField>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Formula Library Template" htmlFor="ind-tpl">
              <StandardSelect
                id="ind-tpl"
                value={draft.formula}
                onChange={(e) => setDraft({ ...draft, formula: e.target.value })}
              >
                {FORMULA_LIBRARY.map((f) => (
                  <option key={f.label} value={f.formula}>
                    {f.label}: {f.formula}
                  </option>
                ))}
              </StandardSelect>
            </FormField>
            <div>
              <FormField label="Custom Formula (Safe Offline Evaluator)" htmlFor="ind-formula">
                <StandardInput
                  id="ind-formula"
                  type="text"
                  value={draft.formula}
                  onChange={(e) => setDraft({ ...draft, formula: e.target.value })}
                  className="font-mono text-xs"
                />
              </FormField>
              <div className="mt-1 text-xs text-slate-600">
                Preview:{' '}
                <strong className="font-mono tabular-nums text-[#15803D]">
                  {liveEval.value !== null ? `${liveEval.value} ${draft.unit}` : liveEval.error}
                </strong>
              </div>
            </div>
          </div>

          <FormField label="Evidence Reference" htmlFor="ind-evidence">
            <StandardInput
              id="ind-evidence"
              type="text"
              value={draft.evidenceRef || ''}
              onChange={(e) => setDraft({ ...draft, evidenceRef: e.target.value })}
              placeholder="e.g. M01-ADAA-2026-001 or BQQU-ME-2026-014"
              className="text-xs"
            />
          </FormField>

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleSave('DRAFT')}
            >
              Save Draft
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => handleSave('SUBMITTED')}
            >
              Submit for Verification
            </Button>
          </div>
        </Card>
      )}

      {subTab === 'registry' && (
        <DataTableContainer
          title="M&E Indicator Registry"
          subtitle={`${readableIndicators.length} indicator(s)`}
          footer={
            roleProfile.canReject ? (
              <StandardInput
                type="text"
                value={reasonDraft}
                onChange={(e) => setReasonDraft(e.target.value)}
                placeholder="Optional return reason when returning submitted KPI..."
                className="max-w-md text-xs"
              />
            ) : undefined
          }
        >
          {readableIndicators.length === 0 ? (
            <EmptyState title="No Indicators Defined" description="Define an M&E KPI to track institutional progress." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Code</th>
                    <th className="px-4 py-2.5 font-semibold">Indicator & Location</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Baseline</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Target</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Actual</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Variance</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Computed</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {readableIndicators.map((ind) => {
                    const evalRes = evaluateM14IndicatorFormula(ind.formula, {
                      actual: ind.actual,
                      target: ind.target,
                      baseline: ind.baseline,
                      previousActual: ind.previousActual,
                    });
                    const variance = ind.actual - ind.target;
                    return (
                      <tr key={ind.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-mono font-semibold text-[#0F2942]">{ind.code}</td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{ind.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {ind.module} · {locMap.get(ind.locationId)?.name || ind.locationId} · Evidence: {ind.evidenceRef || 'None'}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{ind.baseline}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{ind.target}</td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">{ind.actual}</td>
                        <td className={`px-4 py-3 text-right font-mono tabular-nums ${variance >= 0 ? 'text-[#15803D]' : 'text-amber-700'}`}>
                          {variance >= 0 ? `+${variance}` : variance}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-[#15803D]">
                          {evalRes.value !== null ? `${evalRes.value}%` : 'Err'}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <StatusBadge status={ind.status} size="sm" />
                            {ind.formulaLocked && <span className="font-mono text-[10px] text-slate-500">Locked</span>}
                          </div>
                          {ind.status === 'RETURNED' && ind.returnReason && (
                            <div className="mt-1 text-[11px] text-amber-700">{ind.returnReason}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                          {roleProfile.canEditOperational &&
                            (ind.status === 'DRAFT' || ind.status === 'RETURNED') &&
                            !ind.formulaLocked && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setErrors([]);
                                  setDraft({ ...ind });
                                  setSubTab('create');
                                }}
                              >
                                Edit
                              </Button>
                            )}
                          {roleProfile.canVerify && ind.status === 'SUBMITTED' && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                const chk = canVerifyOrApproveEntity(currentUser, ind, 'VERIFY');
                                if (!chk.allowed) {
                                  setErrors([chk.reason || 'SoD violation']);
                                  return;
                                }
                                onTransitionIndicator(ind.id, 'VERIFIED');
                              }}
                            >
                              Verify
                            </Button>
                          )}
                          {roleProfile.canApprove && (ind.status === 'VERIFIED' || ind.status === 'SUBMITTED') && (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={() => {
                                const chk = canVerifyOrApproveEntity(currentUser, ind, 'APPROVE');
                                if (!chk.allowed) {
                                  setErrors([chk.reason || 'SoD violation']);
                                  return;
                                }
                                onTransitionIndicator(ind.id, 'APPROVED');
                              }}
                            >
                              Approve
                            </Button>
                          )}
                          {roleProfile.canReject && ind.status === 'SUBMITTED' && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                const chk = canVerifyOrApproveEntity(currentUser, ind, 'REJECT');
                                if (!chk.allowed) {
                                  setErrors([chk.reason || 'SoD violation']);
                                  return;
                                }
                                onTransitionIndicator(ind.id, 'RETURNED', reasonDraft || 'Evidence verification required.');
                              }}
                            >
                              Return
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </DataTableContainer>
      )}

      {subTab === 'geo' && (
        <Card padding="lg">
          <h2 className="mb-3 text-sm font-bold text-[#0F2942]">M&E Geographic Aggregation by Administrative Unit</h2>
          <div className="divide-y divide-slate-100 text-xs">
            {readableIndicators.map((ind) => {
              const res = evaluateM14IndicatorFormula(ind.formula, {
                actual: ind.actual,
                target: ind.target,
                baseline: ind.baseline,
                previousActual: ind.previousActual,
              });
              return (
                <div key={ind.id} className="flex items-center justify-between py-3">
                  <div>
                    <div className="font-semibold text-slate-900">{locMap.get(ind.locationId)?.name || ind.locationId}</div>
                    <div className="text-slate-500">{ind.code} · {ind.name}</div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <div className="font-bold text-[#15803D]">{res.value ?? '—'}%</div>
                    <div className="text-[11px] text-slate-500">
                      Prev: {ind.previousActual ?? ind.baseline} → Actual: {ind.actual}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
};

// ---------------- AGRICULTURAL UTILITIES (Part H6) ----------------

interface AgToolsViewProps {
  state: CentralAppState;
  defaultLocationId?: string;
  onAddCalendarPlan: (plan: CropCalendarPlan) => void;
  onSaveWeatherEntry: (entry: WeatherCacheEntry) => void;
  onCreateCalcTask: (title: string, description: string, locationId: string) => void;
}

export const AgToolsView: React.FC<AgToolsViewProps> = ({
  state,
  defaultLocationId,
  onAddCalendarPlan,
  onSaveWeatherEntry,
  onCreateCalcTask,
}) => {
  const [tab, setTab] = useState<'calculator' | 'calendar' | 'converter' | 'weather'>(
    state.preferences.defaultAgTool || 'calculator'
  );

  // Calculator state
  const [calcLocationId, setCalcLocationId] = useState(
    defaultLocationId && defaultLocationId !== 'loc-oromia' ? defaultLocationId : 'loc-wr-adaa'
  );
  const [areaHa, setAreaHa] = useState(2.5);
  const [seedRateKgHa, setSeedRateKgHa] = useState(15);
  const [expectedYieldTha, setExpectedYieldTha] = useState(2.4);
  const [rowSpacingCm, setRowSpacingCm] = useState(20);
  const [plantSpacingCm, setPlantSpacingCm] = useState(10);

  const totalSeedKg = Number((areaHa * seedRateKgHa).toFixed(2));
  const totalYieldTons = Number((areaHa * expectedYieldTha).toFixed(2));
  const plantPopulation = Math.round((areaHa * 10000) / ((rowSpacingCm / 100) * (plantSpacingCm / 100)));

  // Converter state
  const [convVal, setConvVal] = useState(1);
  const [convType, setConvType] = useState<'HA_TO_TIMAD' | 'QUINTAL_TO_KG' | 'M3_TO_LITER' | 'C_TO_F'>('HA_TO_TIMAD');
  const convResult = useMemo(() => {
    if (convType === 'HA_TO_TIMAD') return `${(convVal * 4).toFixed(2)} Timad (approx. 0.25 ha/timad)`;
    if (convType === 'QUINTAL_TO_KG') return `${(convVal * 100).toFixed(2)} kg`;
    if (convType === 'M3_TO_LITER') return `${(convVal * 1000).toFixed(0)} Liters`;
    return `${((convVal * 9) / 5 + 32).toFixed(1)} °F`;
  }, [convVal, convType]);

  // Calendar form
  const [calCrop, setCalCrop] = useState('Chickpea (Kabuli)');
  const [calSeason, setCalSeason] = useState<'BELG' | 'MEHER'>('MEHER');
  const [calZone, setCalZone] = useState('loc-zn-east-shewa');
  const [calSowing, setCalSowing] = useState('August 20 – Sep 10');
  const [calHarvest, setCalHarvest] = useState('Dec 10 – Jan 05');

  // Weather log form
  const [wZone, setWZone] = useState('loc-zn-east-shewa');
  const [wTemp, setWTemp] = useState(24);
  const [wRain, setWRain] = useState(12);
  const [wAdvisory, setWAdvisory] = useState('Proceed with scheduled grain harvesting & dry storage checks.');

  const agTabs = [
    { id: 'calculator' as const, label: 'Calculators', icon: <Calculator className="h-3.5 w-3.5" /> },
    { id: 'calendar' as const, label: 'Crop Calendar', icon: <Calendar className="h-3.5 w-3.5" /> },
    { id: 'converter' as const, label: 'Unit Converter', icon: <RefreshCw className="h-3.5 w-3.5" /> },
    { id: 'weather' as const, label: 'Offline Weather', icon: <CloudSun className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="FIELD UTILITIES"
        title="Offline Agricultural Utilities Suite"
        subtitle="Field calculators, Ethiopian Belg/Meher crop calendar, local unit converter & offline weather cache."
        meta={
          <StandardTabs
            tabs={agTabs}
            activeTab={tab}
            onChange={setTab}
            ariaLabel="Agricultural utility tabs"
          />
        }
      />

      {tab === 'calculator' && (
        <Card padding="lg" className="space-y-5">
          <h2 className="text-base font-bold text-[#0F2942]">Seed Rate, Plant Population & Yield Estimator</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-5">
            <FormField label="Plot Area (ha)" htmlFor="ag-area">
              <StandardInput id="ag-area" type="number" step="0.1" value={areaHa} onChange={(e) => setAreaHa(Number(e.target.value))} className="font-mono text-xs tabular-nums" />
            </FormField>
            <FormField label="Seed Rate (kg/ha)" htmlFor="ag-seed-rate">
              <StandardInput id="ag-seed-rate" type="number" value={seedRateKgHa} onChange={(e) => setSeedRateKgHa(Number(e.target.value))} className="font-mono text-xs tabular-nums" />
            </FormField>
            <FormField label="Expected Yield (t/ha)" htmlFor="ag-yield">
              <StandardInput id="ag-yield" type="number" step="0.1" value={expectedYieldTha} onChange={(e) => setExpectedYieldTha(Number(e.target.value))} className="font-mono text-xs tabular-nums" />
            </FormField>
            <FormField label="Row Spacing (cm)" htmlFor="ag-row-sp">
              <StandardInput id="ag-row-sp" type="number" value={rowSpacingCm} onChange={(e) => setRowSpacingCm(Number(e.target.value))} className="font-mono text-xs tabular-nums" />
            </FormField>
            <FormField label="Plant Spacing (cm)" htmlFor="ag-plant-sp">
              <StandardInput id="ag-plant-sp" type="number" value={plantSpacingCm} onChange={(e) => setPlantSpacingCm(Number(e.target.value))} className="font-mono text-xs tabular-nums" />
            </FormField>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <MetricCard
              label="Required Seed Quantity"
              value={`${totalSeedKg} kg`}
              tone="navy"
            />
            <MetricCard
              label="Estimated Plant Population"
              value={`${plantPopulation.toLocaleString()} plants`}
              tone="green"
            />
            <MetricCard
              label="Projected Harvest Output"
              value={`${totalYieldTons} t`}
              detail={`${(totalYieldTons * 10).toFixed(1)} quintals`}
            />
          </div>

          <div className="space-y-3 border-t border-slate-100 pt-3">
            <CascadingLocationSelector
              locations={state.locations}
              value={calcLocationId}
              onChange={(sel) => setCalcLocationId(sel.effectiveLocationId)}
              compact
              label="Target Location for Planning Task"
            />
            <Button
              type="button"
              variant="secondary"
              icon={<CheckCircle2 className="h-3.5 w-3.5" />}
              onClick={() =>
                onCreateCalcTask(
                  `Prepare ${totalSeedKg} kg seed allocation for ${areaHa} ha`,
                  `Calculated requirement: ${totalSeedKg} kg seed, ${plantPopulation.toLocaleString()} target plants, ${totalYieldTons} t expected yield.`,
                  calcLocationId
                )
              }
            >
              Create Planning Task from Calculation
            </Button>
          </div>
        </Card>
      )}

      {tab === 'calendar' && (
        <Card padding="lg" className="space-y-4">
          <h2 className="text-base font-bold text-[#0F2942]">Ethiopian Seasonal Crop Calendar (Belg & Meher)</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
            <StandardInput type="text" value={calCrop} onChange={(e) => setCalCrop(e.target.value)} placeholder="Crop" className="text-xs" />
            <StandardSelect aria-label="Crop season" value={calSeason} onChange={(e) => setCalSeason(e.target.value as 'BELG' | 'MEHER')}>
              <option value="MEHER">MEHER</option>
              <option value="BELG">BELG</option>
            </StandardSelect>
            <StandardSelect aria-label="Zone" value={calZone} onChange={(e) => setCalZone(e.target.value)}>
              {state.locations.filter((l) => l.level === 'ZONE').map((z) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </StandardSelect>
            <StandardInput type="text" value={calSowing} onChange={(e) => setCalSowing(e.target.value)} placeholder="Sowing window" className="text-xs" />
            <Button
              type="button"
              variant="primary"
              onClick={() =>
                onAddCalendarPlan({
                  id: `cal-${Date.now()}`,
                  crop: calCrop,
                  zoneId: calZone,
                  season: calSeason,
                  sowingWindow: calSowing,
                  weedingWindow: '4–6 weeks post emergence',
                  harvestWindow: calHarvest,
                  notes: 'Saved locally offline.',
                  createdAt: Date.now(),
                })
              }
            >
              Add Calendar Window
            </Button>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {state.cropCalendarPlans.map((c) => (
              <div key={c.id} className="py-3 flex flex-wrap justify-between gap-2">
                <div>
                  <strong className="text-[#0F2942]">{c.crop}</strong> · {c.season} ·{' '}
                  {state.locations.find((l) => l.id === c.zoneId)?.name || c.zoneId}
                  <div className="text-slate-500 mt-0.5">{c.notes}</div>
                </div>
                <div className="font-mono text-slate-700">
                  Sow: {c.sowingWindow} · Harvest: {c.harvestWindow}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === 'converter' && (
        <Card padding="lg" className="space-y-4">
          <h2 className="text-base font-bold text-[#0F2942]">Ethiopian Agricultural Unit Converter</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StandardInput
              aria-label="Conversion input value"
              type="number"
              value={convVal}
              onChange={(e) => setConvVal(Number(e.target.value))}
              className="font-mono text-sm tabular-nums"
            />
            <StandardSelect
              aria-label="Conversion type"
              value={convType}
              onChange={(e) => setConvType(e.target.value as typeof convType)}
            >
              <option value="HA_TO_TIMAD">Hectares → Ethiopian Timad (Qadaa)</option>
              <option value="QUINTAL_TO_KG">Quintals → Kilograms (kg)</option>
              <option value="M3_TO_LITER">Cubic Meters (m³) → Liters</option>
              <option value="C_TO_F">Celsius (°C) → Fahrenheit (°F)</option>
            </StandardSelect>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-4 py-2 font-mono text-sm font-bold tabular-nums text-[#15803D] flex items-center">
              = {convResult}
            </div>
          </div>
        </Card>
      )}

      {tab === 'weather' && (
        <Card padding="lg" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#0F2942]">Offline Cached Agro-Weather Advisories</h2>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <ShieldCheck className="h-4 w-4 text-[#15803D]" aria-hidden="true" /> Local Offline Archive (No external API call)
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <StandardSelect aria-label="Weather observation zone" value={wZone} onChange={(e) => setWZone(e.target.value)}>
              {state.locations.filter((l) => l.level === 'ZONE').map((z) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </StandardSelect>
            <StandardInput aria-label="Temperature Celsius" type="number" value={wTemp} onChange={(e) => setWTemp(Number(e.target.value))} placeholder="Temp °C" className="font-mono text-xs tabular-nums" />
            <StandardInput aria-label="7-day rainfall mm" type="number" value={wRain} onChange={(e) => setWRain(Number(e.target.value))} placeholder="7d Rain (mm)" className="font-mono text-xs tabular-nums" />
            <Button
              type="button"
              variant="primary"
              onClick={() =>
                onSaveWeatherEntry({
                  locationId: wZone,
                  locationName: state.locations.find((l) => l.id === wZone)?.name || wZone,
                  season: 'MEHER',
                  temperatureC: wTemp,
                  rainfallMm7d: wRain,
                  humidityPct: 55,
                  advisory: wAdvisory,
                  source: 'LOCAL_MANUAL_LOG',
                  updatedAt: Date.now(),
                })
              }
            >
              Log Field Observation
            </Button>
          </div>
          <StandardInput
            type="text"
            value={wAdvisory}
            onChange={(e) => setWAdvisory(e.target.value)}
            placeholder="Agro-meteorological field advisory..."
            className="text-xs"
          />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {state.weatherCache.map((w) => (
              <Card key={w.locationId} padding="sm" subtle>
                <div className="font-bold text-[#0F2942] text-xs">{w.locationName}</div>
                <div className="mt-1 font-mono text-xs tabular-nums text-slate-700">
                  {w.temperatureC}°C · {w.rainfallMm7d} mm (7d) · {w.humidityPct}% RH
                </div>
                <p className="mt-2 text-xs text-slate-600">{w.advisory}</p>
                <div className="mt-2 text-[10px] text-slate-500">
                  {w.source} · {new Date(w.updatedAt).toLocaleDateString()}
                </div>
              </Card>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
};
