import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Layers } from 'lucide-react';
import {
  buildPlanPrefillFromCanonicalActivity,
  DEPARTMENT_PLANNING_CONFIGS,
  getCanonicalActivityHierarchyContext,
  getDepartmentPlanningConfig,
  listDepartmentCanonicalActivities,
  type ActivityPlanPrefill,
} from '../lib/planningEngine';
import { FormField, StandardInput, StandardSelect } from './ui';

export interface CanonicalActivitySelectorProps {
  departmentCode?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  onChangeDepartment: (deptCode: string, deptName: string, orgUnitId: string, primaryModule: string) => void;
  onSelectPrefill: (prefill: ActivityPlanPrefill) => void;
  compact?: boolean;
}

export const CanonicalActivitySelector: React.FC<CanonicalActivitySelectorProps> = ({
  departmentCode,
  canonicalActivityId,
  subactivityId,
  onChangeDepartment,
  onSelectPrefill,
  compact = false,
}) => {
  const [expanded, setExpanded] = useState(!compact);
  const [searchTerm, setSearchTerm] = useState('');

  const activeDeptCode = departmentCode || '';
  const activeDeptCfg = useMemo(
    () => getDepartmentPlanningConfig(activeDeptCode),
    [activeDeptCode]
  );

  const parentActivities = useMemo(
    () =>
      listDepartmentCanonicalActivities(activeDeptCode || undefined, {
        onlyParents: true,
        search: searchTerm,
        limit: 120,
      }),
    [activeDeptCode, searchTerm]
  );

  const hierarchyCtx = useMemo(
    () => (canonicalActivityId ? getCanonicalActivityHierarchyContext(canonicalActivityId) : null),
    [canonicalActivityId]
  );

  const selectedActivity = hierarchyCtx?.subactivities.find((s) => s.canonicalActivityId === subactivityId) || hierarchyCtx?.activity || null;

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1.5 font-semibold text-[#0F2942] hover:text-[#15803D]"
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Layers className="h-3.5 w-3.5 text-[#15803D]" aria-hidden="true" />
          <span>Department (D01–D18) & Canonical Activity Alignment</span>
        </button>
        <div className="text-[11px] text-slate-500">
          {activeDeptCfg ? (
            <span className="font-mono font-semibold text-[#0F2942]">
              {activeDeptCfg.code} · {activeDeptCfg.canonicalActivitiesCount} activities
              {activeDeptCfg.unitsRequiringConfirmation > 0
                ? ` · ${activeDeptCfg.unitsRequiringConfirmation} unresolved units`
                : ''}
            </span>
          ) : (
            <span>3,256 canonical activities across 18 departments</span>
          )}
        </div>
      </div>

      {/* Department always visible for fast D01-D18 scoping */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <FormField label="Institutional Department (D01–D18)">
          <StandardSelect
            aria-label="Institutional Department"
            value={activeDeptCode}
            onChange={(e) => {
              const code = e.target.value;
              const cfg = getDepartmentPlanningConfig(code);
              if (cfg) {
                onChangeDepartment(cfg.code, cfg.name, cfg.orgUnitId, cfg.primaryModule);
              } else {
                onChangeDepartment('', '', '', 'M14');
              }
            }}
          >
            <option value="">Select Institutional Department (D01–D18)...</option>
            {DEPARTMENT_PLANNING_CONFIGS.map((d) => (
              <option key={d.code} value={d.code}>
                {d.code} — {d.name} ({d.canonicalActivitiesCount} activities)
              </option>
            ))}
          </StandardSelect>
        </FormField>

        <FormField label="Search Canonical Activities">
          <StandardInput
            type="search"
            aria-label="Search Canonical Activities"
            placeholder="Filter activity wording or ACT ID..."
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              if (!expanded) setExpanded(true);
            }}
          />
        </FormField>
      </div>

      {expanded && (
        <div className="space-y-2.5 pt-1">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <FormField label={`Parent Canonical Activity (${parentActivities.length} shown)`}>
              <StandardSelect
                aria-label="Canonical Activity"
                value={canonicalActivityId || ''}
                onChange={(e) => {
                  const chosenId = e.target.value;
                  if (!chosenId) return;
                  const prefill = buildPlanPrefillFromCanonicalActivity(chosenId);
                  if (prefill) onSelectPrefill(prefill);
                }}
              >
                <option value="">Optional: link canonical parent activity...</option>
                {parentActivities.map((act) => (
                  <option key={act.canonicalActivityId} value={act.canonicalActivityId}>
                    {act.canonicalActivityId} — {act.sourceWording.slice(0, 72)}
                    {act.measurementUnit ? ` [${act.measurementUnit}]` : ' [Unresolved unit]'}
                  </option>
                ))}
              </StandardSelect>
            </FormField>

            {hierarchyCtx && hierarchyCtx.subactivities.length > 0 && (
              <FormField label={`Child Subactivity (${hierarchyCtx.subactivities.length})`}>
                <StandardSelect
                  aria-label="Subactivity"
                  value={subactivityId || ''}
                  onChange={(e) => {
                    const subId = e.target.value;
                    if (!subId) {
                      if (canonicalActivityId) {
                        const prefill = buildPlanPrefillFromCanonicalActivity(canonicalActivityId);
                        if (prefill) onSelectPrefill(prefill);
                      }
                      return;
                    }
                    const prefill = buildPlanPrefillFromCanonicalActivity(canonicalActivityId!, subId);
                    if (prefill) onSelectPrefill(prefill);
                  }}
                >
                  <option value="">Use parent activity directly...</option>
                  {hierarchyCtx.subactivities.map((sub) => (
                    <option key={sub.canonicalActivityId} value={sub.canonicalActivityId}>
                      {sub.canonicalActivityId} — {sub.sourceWording.slice(0, 72)}
                      {sub.measurementUnit ? ` [${sub.measurementUnit}]` : ' [Unresolved unit]'}
                    </option>
                  ))}
                </StandardSelect>
              </FormField>
            )}
          </div>

          {selectedActivity && (
            <div className="rounded border border-slate-200 bg-white p-2.5 space-y-1 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono font-semibold text-[#15803D]">
                  {selectedActivity.canonicalActivityId} ({selectedActivity.departmentCode})
                </span>
                <span className="text-slate-500">
                  Source: {selectedActivity.primarySourceWorkbook} row {selectedActivity.primarySourceRow}
                </span>
              </div>
              <div className="font-medium text-[#0F2942]">{selectedActivity.sourceWording}</div>
              <div className="flex flex-wrap gap-2 pt-0.5">
                <span
                  className={`rounded px-1.5 py-0.5 font-medium ${
                    selectedActivity.unitValidationStatus === 'Unit present'
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                  }`}
                >
                  {selectedActivity.unitValidationStatus}
                  {selectedActivity.measurementUnit ? `: ${selectedActivity.measurementUnit}` : ''}
                </span>
                {selectedActivity.historicalAnnualTargetSourceValue !== null &&
                  selectedActivity.historicalAnnualTargetSourceValue !== undefined && (
                    <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-slate-700 font-mono">
                      Hist Ref: {String(selectedActivity.historicalAnnualTargetSourceValue)}
                      {selectedActivity.isNonNumericHistoricalMarker ? ' (Non-numeric marker)' : ''}
                    </span>
                  )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
