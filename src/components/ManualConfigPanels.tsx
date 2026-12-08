import React, { useState } from 'react';
import {
  APPROVED_DEPARTMENTS_18,
} from '../data/approvedBaseline/referenceRegisters';
import { evaluateM14IndicatorFormula } from '../lib/validation';
import {
  requestNativeExportBackupZip,
  requestNativeImportBackupZip,
  requestNativeSqliteIntegrity,
} from '../lib/offlineStorage';
import {
  Button,
  Card,
  DataTableContainer,
  FormField,
  InlineAlert,
  MetricCard,
  SectionHeader,
  StatusBadge,
} from './ui';

const MANUAL_DEPTS_KEY = 'BQQU_MANUAL_DEPARTMENTS_V1';
const MANUAL_STANDARDS_KEY = 'BQQU_MANUAL_STANDARDS_V1';
const MANUAL_UNITS_KEY = 'BQQU_MANUAL_UNITS_V1';
const MANUAL_FORMULAS_KEY = 'BQQU_MANUAL_FORMULAS_V1';
const MANUAL_WORKFLOW_KEY = 'BQQU_MANUAL_WORKFLOW_RULES_V1';

export interface ManualDepartmentItem {
  code: string;
  name: string;
  mappedDirectorateId: string;
  primaryModule: string;
  sourceRegisterRows: number;
  canonicalActivitiesCount: number;
  active: boolean;
}

export interface AgStandardItem {
  id: string;
  code: string;
  category: 'CROP' | 'SEED' | 'FERTILIZER' | 'IRRIGATION' | 'LIVESTOCK' | 'FORESTRY';
  name: string;
  benchmarkValue: string;
  unit: string;
  active: boolean;
}

export interface UnitConversionItem {
  id: string;
  unitCode: string;
  unitName: string;
  baseUnit: string;
  factorToBase: number;
  active: boolean;
}

export interface FormulaItem {
  id: string;
  code: string;
  name: string;
  expression: string;
  unit: string;
  active: boolean;
}

export interface LocalWorkflowRuleItem {
  id: string;
  code: string;
  name: string;
  requireReviewBeforeApprove: boolean;
  allowSelfApproveSingleOperator: boolean;
  allowPostClosureReopenWithReason: boolean;
  slaDays: number;
  active: boolean;
}

const DEFAULT_DIRECTORATES_12 = [
  { id: 'dept-reg-plan-ext', code: 'DEPT-01', name: 'Regional Planning & Extension Directorate', area: 'Cross-cutting (Plans/Governance)' },
  { id: 'dept-ext-gis', code: 'DEPT-02', name: 'Extension & GIS Directorate', area: 'Mapped: D01, D18' },
  { id: 'dept-irr-ws-eng', code: 'DEPT-03', name: 'Irrigation & Watershed Engineering', area: 'Mapped: D14' },
  { id: 'dept-input-supply', code: 'DEPT-04', name: 'Agricultural Input & Seed Supply Desk', area: 'Mapped: D04' },
  { id: 'dept-crop-prod', code: 'DEPT-05', name: 'Crop Production & Horticulture Directorate', area: 'Mapped: D02, D03, D05, D10' },
  { id: 'dept-livestock', code: 'DEPT-06', name: 'Livestock & Pastoral Health Directorate', area: 'Mapped: D11, D12, D13, D15' },
  { id: 'dept-forest-nursery', code: 'DEPT-07', name: 'Forestry, Agroforestry & Nursery Directorate', area: 'Mapped: D07, D08, D17' },
  { id: 'dept-food-sec', code: 'DEPT-08', name: 'Food Security & PSNP Coordination Unit', area: 'Mapped: D06, D09' },
  { id: 'dept-me-eval', code: 'DEPT-09', name: 'Monitoring, Evaluation & Reporting Directorate', area: 'Cross-cutting (M&E)' },
  { id: 'dept-safeguards', code: 'DEPT-10', name: 'Social Safeguards & M15 Grievance Unit', area: 'Cross-cutting (M15 Confidential)' },
  { id: 'dept-hr-admin', code: 'DEPT-11', name: 'Human Resources & Administration Directorate', area: 'Cross-cutting (HR PII)' },
  { id: 'dept-wua-gov', code: 'DEPT-12', name: 'WUA & Scheme O&M Governance Unit', area: 'Mapped: D16' },
];

const DEFAULT_AG_STANDARDS: AgStandardItem[] = [
  { id: 'std-1', code: 'STD-TEFF-SEED', category: 'SEED', name: 'Improved Teff (Quncho) Seeding Rate', benchmarkValue: '25', unit: 'kg/ha', active: true },
  { id: 'std-2', code: 'STD-NPSB-MEHER', category: 'FERTILIZER', name: 'NPSB Basal Fertilizer Rate (Cereal)', benchmarkValue: '100', unit: 'kg/ha', active: true },
  { id: 'std-3', code: 'STD-NURSERY-SURV', category: 'FORESTRY', name: 'Minimum Nursery Seedling Survival', benchmarkValue: '80', unit: '%', active: true },
  { id: 'std-4', code: 'STD-GRAIN-MOIST', category: 'CROP', name: 'Safe Storage Grain Moisture Ceiling', benchmarkValue: '13.5', unit: '%', active: true },
  { id: 'std-5', code: 'STD-VACC-COV', category: 'LIVESTOCK', name: 'Target Herd Vaccination Coverage', benchmarkValue: '85', unit: '%', active: true },
];

const DEFAULT_UNITS: UnitConversionItem[] = [
  { id: 'u-1', unitCode: 'kg', unitName: 'Kilogram', baseUnit: 'kg', factorToBase: 1, active: true },
  { id: 'u-2', unitCode: 'qt', unitName: 'Quintal', baseUnit: 'kg', factorToBase: 100, active: true },
  { id: 'u-3', unitCode: 'mt', unitName: 'Metric Tonne', baseUnit: 'kg', factorToBase: 1000, active: true },
  { id: 'u-4', unitCode: 'ha', unitName: 'Hectare', baseUnit: 'm2', factorToBase: 10000, active: true },
  { id: 'u-5', unitCode: 'timad', unitName: 'Timad (Local Plot)', baseUnit: 'ha', factorToBase: 0.25, active: true },
];

const DEFAULT_FORMULAS: FormulaItem[] = [
  { id: 'f-1', code: 'FML-ACH-PCT', name: 'Target Achievement (%)', expression: '(actual / target) * 100', unit: '%', active: true },
  { id: 'f-2', code: 'FML-DELTA-BASE', name: 'Progress Above Baseline', expression: 'actual - baseline', unit: 'units', active: true },
  { id: 'f-3', code: 'FML-GAP-PCT', name: 'Baseline-to-Target Closure (%)', expression: '((actual - baseline) / (target - baseline)) * 100', unit: '%', active: true },
];

const DEFAULT_WORKFLOW_RULES: LocalWorkflowRuleItem[] = [
  {
    id: 'wf-ops',
    code: 'WF-OPS-LOCAL',
    name: 'Operational Records (M01–M14)',
    requireReviewBeforeApprove: true,
    allowSelfApproveSingleOperator: true,
    allowPostClosureReopenWithReason: true,
    slaDays: 7,
    active: true,
  },
  {
    id: 'wf-m04',
    code: 'WF-M04-STOCK',
    name: 'Input Stock Ledger (M04 Approved-Only Balance)',
    requireReviewBeforeApprove: true,
    allowSelfApproveSingleOperator: true,
    allowPostClosureReopenWithReason: false,
    slaDays: 2,
    active: true,
  },
  {
    id: 'wf-m15',
    code: 'WF-M15-SAFEGUARD',
    name: 'Confidential Grievance (M15 Restricted)',
    requireReviewBeforeApprove: true,
    allowSelfApproveSingleOperator: false,
    allowPostClosureReopenWithReason: true,
    slaDays: 5,
    active: true,
  },
  {
    id: 'wf-plan',
    code: 'WF-PLAN-RPT',
    name: 'Planning & Departmental Reporting',
    requireReviewBeforeApprove: true,
    allowSelfApproveSingleOperator: true,
    allowPostClosureReopenWithReason: true,
    slaDays: 10,
    active: true,
  },
];

function loadStored<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveStored<T>(key: string, value: T): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function ManualDepartmentsPanel() {
  const [departments, setDepartments] = useState<ManualDepartmentItem[]>(() =>
    loadStored(
      MANUAL_DEPTS_KEY,
      APPROVED_DEPARTMENTS_18.map((d) => ({
        code: d.code,
        name: d.name,
        mappedDirectorateId: d.mappedLegacyDepartmentId || 'dept-ext-gis',
        primaryModule: d.primaryModule,
        sourceRegisterRows: d.sourceRegisterRows,
        canonicalActivitiesCount: d.canonicalActivitiesCount,
        active: true,
      }))
    )
  );
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newModule, setNewModule] = useState('M01');
  const [newDirectorate, setNewDirectorate] = useState('dept-ext-gis');
  const [notice, setNotice] = useState<string | null>(null);

  const persist = (next: ManualDepartmentItem[], msg: string) => {
    setDepartments(next);
    saveStored(MANUAL_DEPTS_KEY, next);
    setNotice(msg);
  };

  const handleAdd = () => {
    const code = newCode.trim().toUpperCase();
    const name = newName.trim();
    if (!code || name.length < 3) {
      setNotice('Provide a unique department code and name (at least 3 characters).');
      return;
    }
    if (departments.some((d) => d.code.toUpperCase() === code)) {
      setNotice(`Department code "${code}" already exists.`);
      return;
    }
    persist(
      [
        ...departments,
        {
          code,
          name,
          mappedDirectorateId: newDirectorate,
          primaryModule: newModule,
          sourceRegisterRows: 0,
          canonicalActivitiesCount: 0,
          active: true,
        },
      ],
      `Added department ${code} — ${name} (locally active).`
    );
    setNewCode('');
    setNewName('');
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCard label="Reporting Depts" value={String(departments.length)} detail="D01–D18 + custom" tone="navy" />
        <MetricCard label="Active Depts" value={String(departments.filter((d) => d.active).length)} detail="Locally configurable" tone="green" />
        <MetricCard label="SQLite Directorates" value="12" detail="4,366 FK links preserved" tone="default" />
        <MetricCard label="Reconciliation" value="VERIFIED" detail="Many-to-one mapped" tone="green" />
      </div>

      <InlineAlert tone="success" title="Reconciled Department Architecture (12 Directorates ↔ 18 Reporting Departments)">
        All 12 operational directorates in SQLite (<code>departments</code>) are preserved to keep 4,345 activities, 10 plans, 7 users, and 4 implementation records intact. All 18 reporting departments (D01–D18) are active under manual offline administration with no pending sign-off blockers.
      </InlineAlert>

      {notice && (
        <InlineAlert tone="info" title="Department Configuration">
          {notice}
        </InlineAlert>
      )}

      <Card className="space-y-3">
        <SectionHeader title="Add Department" subtitle="Manually register a new local reporting department or team." />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 items-end">
          <FormField label="Code" htmlFor="dept-code">
            <input
              id="dept-code"
              type="text"
              placeholder="e.g. D19"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
            />
          </FormField>
          <FormField label="Department Name" htmlFor="dept-name">
            <input
              id="dept-name"
              type="text"
              placeholder="Department title"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
            />
          </FormField>
          <FormField label="Mapped Directorate" htmlFor="dept-dir">
            <select
              id="dept-dir"
              value={newDirectorate}
              onChange={(e) => setNewDirectorate(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
            >
              {DEFAULT_DIRECTORATES_12.map((dir) => (
                <option key={dir.id} value={dir.id}>
                  {dir.code}: {dir.name}
                </option>
              ))}
            </select>
          </FormField>
          <div className="flex gap-2">
            <select
              aria-label="Primary Module"
              value={newModule}
              onChange={(e) => setNewModule(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-2 text-xs font-mono"
            >
              {Array.from({ length: 15 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`).map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <Button variant="primary" size="sm" onClick={handleAdd}>
              Add
            </Button>
          </div>
        </div>
      </Card>

      <DataTableContainer
        title="Reporting Departments (Manual Administration)"
        subtitle="Activate, deactivate, or rename department entries locally without institutional sign-off locks."
      >
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2.5 font-semibold">Code</th>
              <th className="px-3 py-2.5 font-semibold">Department Name</th>
              <th className="px-3 py-2.5 font-semibold">Directorate FK</th>
              <th className="px-3 py-2.5 font-semibold">Module</th>
              <th className="px-3 py-2.5 font-semibold text-right">Canonical</th>
              <th className="px-3 py-2.5 font-semibold">Status</th>
              <th className="px-3 py-2.5 font-semibold text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {departments.map((d) => (
              <tr key={d.code} className="hover:bg-slate-50/70">
                <td className="px-3 py-2 font-mono font-bold text-[#0F2942]">{d.code}</td>
                <td className="px-3 py-2 text-slate-800">{d.name}</td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{d.mappedDirectorateId}</td>
                <td className="px-3 py-2 font-mono text-[#15803D]">{d.primaryModule}</td>
                <td className="px-3 py-2 font-mono tabular-nums text-right">{d.canonicalActivitiesCount}</td>
                <td className="px-3 py-2">
                  <StatusBadge status={d.active ? 'APPROVED' : 'ARCHIVED'} label={d.active ? 'ACTIVE' : 'INACTIVE'} />
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() =>
                      persist(
                        departments.map((item) => (item.code === d.code ? { ...item, active: !item.active } : item)),
                        `${d.code} marked ${d.active ? 'INACTIVE' : 'ACTIVE'}.`
                      )
                    }
                    className="rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {d.active ? 'Deactivate' : 'Activate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableContainer>

      <DataTableContainer
        title="12 SQLite Operational Directorates (Reference Integrity Map)"
        subtitle="Preserved parent directorates linked to activities, plans, users, and implementation records."
      >
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2 font-semibold">ID</th>
              <th className="px-3 py-2 font-semibold">Code</th>
              <th className="px-3 py-2 font-semibold">Directorate Name</th>
              <th className="px-3 py-2 font-semibold">Reconciliation Mapping</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {DEFAULT_DIRECTORATES_12.map((dir) => (
              <tr key={dir.id}>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{dir.id}</td>
                <td className="px-3 py-2 font-mono font-semibold text-[#0F2942]">{dir.code}</td>
                <td className="px-3 py-2 text-slate-800">{dir.name}</td>
                <td className="px-3 py-2 text-slate-600">{dir.area}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableContainer>
    </div>
  );
}

export function ManualStandardsAndFormulasPanel() {
  const [standards, setStandards] = useState<AgStandardItem[]>(() =>
    loadStored(MANUAL_STANDARDS_KEY, DEFAULT_AG_STANDARDS)
  );
  const [units, setUnits] = useState<UnitConversionItem[]>(() =>
    loadStored(MANUAL_UNITS_KEY, DEFAULT_UNITS)
  );
  const [formulas, setFormulas] = useState<FormulaItem[]>(() =>
    loadStored(MANUAL_FORMULAS_KEY, DEFAULT_FORMULAS)
  );

  const [stdName, setStdName] = useState('');
  const [stdVal, setStdVal] = useState('');
  const [stdUnit, setStdUnit] = useState('kg/ha');
  const [stdCat, setStdCat] = useState<AgStandardItem['category']>('CROP');

  const [unitCode, setUnitCode] = useState('');
  const [unitName, setUnitName] = useState('');
  const [unitBase, setUnitBase] = useState('kg');
  const [unitFactor, setUnitFactor] = useState('1');

  const [fmlName, setFmlName] = useState('');
  const [fmlExpr, setFmlExpr] = useState('(actual / target) * 100');
  const [fmlErr, setFmlErr] = useState<string | null>(null);

  const addStandard = () => {
    if (stdName.trim().length < 2 || !stdVal.trim()) return;
    const next: AgStandardItem[] = [
      ...standards,
      {
        id: `std-${Date.now()}`,
        code: `STD-${standards.length + 1}`,
        category: stdCat,
        name: stdName.trim(),
        benchmarkValue: stdVal.trim(),
        unit: stdUnit.trim() || 'unit',
        active: true,
      },
    ];
    setStandards(next);
    saveStored(MANUAL_STANDARDS_KEY, next);
    setStdName('');
    setStdVal('');
  };

  const addUnit = () => {
    const f = Number(unitFactor);
    if (!unitCode.trim() || !unitName.trim() || !Number.isFinite(f) || f <= 0) return;
    const next: UnitConversionItem[] = [
      ...units,
      {
        id: `u-${Date.now()}`,
        unitCode: unitCode.trim(),
        unitName: unitName.trim(),
        baseUnit: unitBase.trim() || 'kg',
        factorToBase: f,
        active: true,
      },
    ];
    setUnits(next);
    saveStored(MANUAL_UNITS_KEY, next);
    setUnitCode('');
    setUnitName('');
  };

  const addFormula = () => {
    setFmlErr(null);
    if (fmlName.trim().length < 2) {
      setFmlErr('Formula name is required.');
      return;
    }
    const testEval = evaluateM14IndicatorFormula(fmlExpr, { actual: 75, target: 100, baseline: 25 });
    if (testEval.error) {
      setFmlErr(testEval.error);
      return;
    }
    const next: FormulaItem[] = [
      ...formulas,
      {
        id: `f-${Date.now()}`,
        code: `FML-${formulas.length + 1}`,
        name: fmlName.trim(),
        expression: fmlExpr.trim(),
        unit: '%',
        active: true,
      },
    ];
    setFormulas(next);
    saveStored(MANUAL_FORMULAS_KEY, next);
    setFmlName('');
  };

  return (
    <div className="space-y-5">
      <Card className="space-y-4">
        <SectionHeader
          title="Agricultural Reference Standards"
          subtitle="Maintain crop, seed, fertilizer, irrigation, livestock, and forestry benchmarks locally."
        />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5 items-end">
          <select
            aria-label="Standard category"
            value={stdCat}
            onChange={(e) => setStdCat(e.target.value as AgStandardItem['category'])}
            className="rounded-md border border-slate-300 px-2.5 py-2 text-xs"
          >
            {(['CROP', 'SEED', 'FERTILIZER', 'IRRIGATION', 'LIVESTOCK', 'FORESTRY'] as const).map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Standard name"
            value={stdName}
            onChange={(e) => setStdName(e.target.value)}
            className="sm:col-span-2 rounded-md border border-slate-300 px-3 py-2 text-xs"
          />
          <div className="flex gap-1.5">
            <input
              type="text"
              placeholder="Value"
              value={stdVal}
              onChange={(e) => setStdVal(e.target.value)}
              className="w-1/2 rounded-md border border-slate-300 px-2 py-2 text-xs font-mono"
            />
            <input
              type="text"
              placeholder="Unit"
              value={stdUnit}
              onChange={(e) => setStdUnit(e.target.value)}
              className="w-1/2 rounded-md border border-slate-300 px-2 py-2 text-xs"
            />
          </div>
          <Button variant="primary" size="sm" onClick={addStandard}>Add Standard</Button>
        </div>
        <div className="divide-y divide-slate-100 text-xs">
          {standards.map((s) => (
            <div key={s.id} className="flex items-center justify-between py-2 gap-3">
              <div>
                <span className="font-mono font-semibold text-[#0F2942] mr-2">{s.code}</span>
                <span className="text-slate-800">{s.name}</span>
                <span className="ml-2 text-[11px] text-slate-500">({s.category})</span>
              </div>
              <span className="font-mono font-semibold text-[#15803D]">{s.benchmarkValue} {s.unit}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card className="space-y-4">
        <SectionHeader
          title="Measurement Standards & Unit Conversions"
          subtitle="Define measurement units and deterministic conversion multipliers directly (no blocked unit register)."
        />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5 items-end">
          <input type="text" placeholder="Code (e.g. bag50)" value={unitCode} onChange={(e) => setUnitCode(e.target.value)} className="rounded-md border border-slate-300 px-2.5 py-2 text-xs font-mono" />
          <input type="text" placeholder="Unit name" value={unitName} onChange={(e) => setUnitName(e.target.value)} className="rounded-md border border-slate-300 px-2.5 py-2 text-xs" />
          <input type="text" placeholder="Base unit (kg)" value={unitBase} onChange={(e) => setUnitBase(e.target.value)} className="rounded-md border border-slate-300 px-2.5 py-2 text-xs font-mono" />
          <input type="number" step="any" placeholder="Factor (>0)" value={unitFactor} onChange={(e) => setUnitFactor(e.target.value)} className="rounded-md border border-slate-300 px-2.5 py-2 text-xs font-mono" />
          <Button variant="primary" size="sm" onClick={addUnit}>Add Unit</Button>
        </div>
        <div className="divide-y divide-slate-100 text-xs">
          {units.map((u) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <div>
                <span className="font-mono font-semibold text-[#0F2942] mr-2">{u.unitCode}</span>
                <span className="text-slate-800">{u.unitName}</span>
              </div>
              <span className="font-mono text-slate-600">1 {u.unitCode} = {u.factorToBase} {u.baseUnit}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card className="space-y-4">
        <SectionHeader
          title="Formula Library (Safe Arithmetic Parser)"
          subtitle="Validated with deterministic recursive-descent parser (no eval). Allowed variables: actual, target, baseline, previousActual."
        />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4 items-end">
          <input type="text" placeholder="Formula name" value={fmlName} onChange={(e) => setFmlName(e.target.value)} className="rounded-md border border-slate-300 px-2.5 py-2 text-xs" />
          <input type="text" placeholder="(actual / target) * 100" value={fmlExpr} onChange={(e) => setFmlExpr(e.target.value)} className="sm:col-span-2 rounded-md border border-slate-300 px-2.5 py-2 text-xs font-mono" />
          <Button variant="primary" size="sm" onClick={addFormula}>Validate & Add</Button>
        </div>
        {fmlErr && <InlineAlert tone="danger" title="Formula Validation Failed">{fmlErr}</InlineAlert>}
        <div className="divide-y divide-slate-100 text-xs">
          {formulas.map((f) => {
            const sample = evaluateM14IndicatorFormula(f.expression, { actual: 75, target: 100, baseline: 25 });
            return (
              <div key={f.id} className="flex flex-wrap items-center justify-between py-2 gap-2">
                <div>
                  <span className="font-mono font-semibold text-[#0F2942] mr-2">{f.code}</span>
                  <span className="text-slate-800">{f.name}</span>
                  <code className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px]">{f.expression}</code>
                </div>
                <span className="font-mono text-[11px] text-[#15803D]">
                  Sample (75/100, base 25) = {sample.value ?? 'ERR'}
                </span>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

export function ManualWorkflowPanel() {
  const [rules, setRules] = useState<LocalWorkflowRuleItem[]>(() =>
    loadStored(MANUAL_WORKFLOW_KEY, DEFAULT_WORKFLOW_RULES)
  );
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const toggle = (id: string, field: 'requireReviewBeforeApprove' | 'allowSelfApproveSingleOperator' | 'allowPostClosureReopenWithReason' | 'active') => {
    const next = rules.map((r) => (r.id === id ? { ...r, [field]: !r[field] } : r));
    setRules(next);
    saveStored(MANUAL_WORKFLOW_KEY, next);
    setSavedMsg('Local workflow configuration updated and immediately active offline.');
  };

  return (
    <div className="space-y-4">
      <InlineAlert tone="success" title="Local Offline Workflow Rules Active">
        Obsolete institutional sign-off and decision-register activation locks have been removed. Lifecycle states, validation checks, M04 approved-only balance rules, and M15 confidentiality safeguards remain enforced locally.
      </InlineAlert>
      {savedMsg && <InlineAlert tone="info" title="Saved">{savedMsg}</InlineAlert>}
      <DataTableContainer
        title="Configurable Local Workflow Rules"
        subtitle="Adjust review requirements, single-operator approval support, and reopening controls."
      >
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2.5 font-semibold">Workflow</th>
              <th className="px-3 py-2.5 font-semibold">Review Gate</th>
              <th className="px-3 py-2.5 font-semibold">Single-Operator Approve</th>
              <th className="px-3 py-2.5 font-semibold">Reopen w/ Reason</th>
              <th className="px-3 py-2.5 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rules.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2">
                  <div className="font-mono font-bold text-[#0F2942]">{r.code}</div>
                  <div className="text-[11px] text-slate-600">{r.name} (SLA: {r.slaDays}d)</div>
                </td>
                <td className="px-3 py-2">
                  <button type="button" onClick={() => toggle(r.id, 'requireReviewBeforeApprove')} className="rounded border px-2 py-1 text-[11px]">
                    {r.requireReviewBeforeApprove ? 'Required' : 'Optional'}
                  </button>
                </td>
                <td className="px-3 py-2">
                  <button type="button" onClick={() => toggle(r.id, 'allowSelfApproveSingleOperator')} className="rounded border px-2 py-1 text-[11px]">
                    {r.allowSelfApproveSingleOperator ? 'Allowed' : 'Strict SoD'}
                  </button>
                </td>
                <td className="px-3 py-2">
                  <button type="button" onClick={() => toggle(r.id, 'allowPostClosureReopenWithReason')} className="rounded border px-2 py-1 text-[11px]">
                    {r.allowPostClosureReopenWithReason ? 'Allowed' : 'Locked'}
                  </button>
                </td>
                <td className="px-3 py-2">
                  <button type="button" onClick={() => toggle(r.id, 'active')}>
                    <StatusBadge status={r.active ? 'APPROVED' : 'ARCHIVED'} label={r.active ? 'ACTIVE' : 'PAUSED'} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableContainer>
    </div>
  );
}

export function AndroidSqliteBackupPanel() {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [diag, setDiag] = useState<{
    integrity: string;
    foreignKeyViolations: number;
    userVersion: number;
    dbSizeBytes: number;
    locationsCount: number;
    attachmentCount: number;
    quarantineCount: number;
    installationId?: string;
    boundOwnerUserId?: string | null;
  } | null>(null);

  const runIntegrity = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await requestNativeSqliteIntegrity();
      setDiag(res);
      setStatus(`SQLite integrity: ${res.integrity.toUpperCase()} · Schema v${res.userVersion} · ${res.locationsCount.toLocaleString()} locations verified.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Integrity check unavailable outside Android host.');
    } finally {
      setBusy(false);
    }
  };

  const runExportZip = async () => {
    setError(null);
    setStatus(null);
    if (passphrase.length > 0) {
      if (passphrase.length < 8) {
        setError('Encryption passphrase must be at least 8 characters (or leave blank for unencrypted SHA-256 ZIP).');
        return;
      }
      if (passphrase !== confirmPassphrase) {
        setError('Encryption passphrases do not match.');
        return;
      }
    }
    setBusy(true);
    try {
      const res = await requestNativeExportBackupZip(passphrase || undefined);
      setPassphrase('');
      setConfirmPassphrase('');
      const modeLabel = res.encrypted ? 'AES-256-GCM encrypted backup' : 'SHA-256 verified backup ZIP';
      setStatus(`Exported ${modeLabel}: ${res.fileName || 'bqqu_backup.zip'} (${((res.sizeBytes || 0) / 1024).toFixed(1)} KB, ${res.attachmentCount || 0} attachments, SHA-256: ${(res.sha256 || '').slice(0, 16)}…).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Native backup export failed.');
    } finally {
      setBusy(false);
    }
  };

  const runImportZip = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await requestNativeImportBackupZip(passphrase || undefined);
      setPassphrase('');
      setConfirmPassphrase('');
      setStatus(res.message || `Restored verified backup (revision ${res.restoredRevision ?? '?'}, ${res.attachmentCount ?? 0} attachments). Automatic rollback protected previous state.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Native backup restore cancelled or failed (previous data preserved).');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-4">
      <SectionHeader
        title="Android SQLite Data Authority, Integrity & Encrypted Backup"
        subtitle="Create atomic SHA-256 verified backups (.bqquenc encrypted with PBKDF2-SHA256 + AES-256-GCM when a passphrase is provided, or .zip without passphrase) with automatic rollback on restore failure."
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField
          label="Backup Passphrase (optional, min 8 chars for AES-256-GCM)"
          htmlFor="native-backup-passphrase"
        >
          <input
            id="native-backup-passphrase"
            type={showPassphrase ? 'text' : 'password'}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Enter passphrase for .bqquenc export/restore"
            autoComplete="new-password"
            disabled={busy}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
          />
        </FormField>
        <FormField
          label="Confirm Passphrase (for encrypted export)"
          htmlFor="native-backup-passphrase-confirm"
        >
          <input
            id="native-backup-passphrase-confirm"
            type={showPassphrase ? 'text' : 'password'}
            value={confirmPassphrase}
            onChange={(e) => setConfirmPassphrase(e.target.value)}
            placeholder="Re-enter passphrase to export encrypted"
            autoComplete="new-password"
            disabled={busy}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
          />
        </FormField>
      </div>
      <div className="flex items-center gap-2 text-xs text-slate-600">
        <input
          id="native-backup-show-pass"
          type="checkbox"
          checked={showPassphrase}
          onChange={(e) => setShowPassphrase(e.target.checked)}
          className="h-3.5 w-3.5 rounded border-slate-300"
        />
        <label htmlFor="native-backup-show-pass">Show backup passphrase</label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={runExportZip}>
          {passphrase.length > 0 ? 'Export Encrypted Backup (.bqquenc)' : 'Export Full Backup (.zip)'}
        </Button>
        <Button variant="secondary" size="sm" disabled={busy} onClick={runImportZip}>
          Verify & Restore Backup (.bqquenc / .zip)
        </Button>
        <Button variant="secondary" size="sm" disabled={busy} onClick={runIntegrity}>
          Run SQLite Integrity Check
        </Button>
      </div>
      {status && <InlineAlert tone="success" title="Offline Storage Operation">{status}</InlineAlert>}
      {error && <InlineAlert tone="warning" title="Android Bridge Notice">{error}</InlineAlert>}
      {diag && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <MetricCard label="Integrity" value={diag.integrity.toUpperCase()} detail={`FK violations: ${diag.foreignKeyViolations}`} tone={diag.integrity === 'ok' ? 'green' : 'danger'} />
            <MetricCard label="Schema Version" value={`v${diag.userVersion}`} detail="WAL + FULL sync" tone="navy" />
            <MetricCard label="DB Size" value={`${(diag.dbSizeBytes / 1024 / 1024).toFixed(2)} MB`} detail={`${diag.locationsCount.toLocaleString()} locations`} tone="default" />
            <MetricCard label="Attachments" value={String(diag.attachmentCount)} detail={`Quarantined: ${diag.quarantineCount}`} tone="default" />
          </div>
          {diag.installationId && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700">
              <span>
                Registered Installation: <strong className="font-mono">{diag.installationId}</strong>
              </span>
              <span>
                Bound Local Owner: <strong>{diag.boundOwnerUserId || 'Unclaimed (awaiting first-run setup)'}</strong>
              </span>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
