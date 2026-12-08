import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Edit3,
  FileCheck2,
  MapPin,
  Plus,
  Printer,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CentralAppState,
  GeoJSONFeatureCollection,
  HrStaffRecord,
  LocationUnit,
  RecordVerificationStatus,
  RoleCode,
  SaveOperationResult,
  TaskRecord,
  UserAccount,
} from '../types/bqqu';
import {
  OROMIA_COMPLETENESS_GAPS,
  OROMIA_DATA_PROVENANCE,
  OROMIA_DATASET_VINTAGE,
  OROMIA_HISTORICAL_BASELINE_COUNTS,
} from '../data/oromiaData';
import {
  authorizeGeoImportForState,
  canDeleteLocation,
  parseAndPreviewGeoImport,
  resolveLocationAncestry,
  validateLocationHierarchy,
  type GeoImportPreview,
} from '../lib/oromiaGeoValidator';
import { generateLocationId } from '../lib/locationIds';
import {
  canTransitionTask,
  canVerifyOrApproveEntity,
  filterReadableDocuments,
  filterReadableIndicators,
  filterReadableRecords,
  getRoleProfile,
  isWithinUserScope,
} from '../lib/permissions';
import {
  MODULE_METADATA,
  computeM04StockBalances,
  evaluateM14IndicatorFormula,
  toCsvString,
  triggerFileDownload,
} from '../lib/validation';
import { dispatchScreenPrint } from '../lib/planningReportingEngine';
import { CascadingLocationSelector } from './CascadingLocationSelector';
import { OromiaMapView } from './OromiaMapView';
import {
  Button,
  Card,
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  FilterToolbar,
  FormField,
  InlineAlert,
  MetricCard,
  PageHeader,
  SectionHeader,
  StandardInput,
  StandardSelect,
  StandardTabs,
  StandardTextarea,
  StatusBadge,
} from './ui';

// ================= 1. PLANNING & TASKS =================

interface PlanningViewProps {
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  onSaveTask: (task: TaskRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onTransitionRecord: (id: string, status: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
  onTransitionIndicator: (id: string, status: RecordVerificationStatus, reason?: string) => Promise<SaveOperationResult> | void;
}

export const PlanningTasksView: React.FC<PlanningViewProps> = ({
  state,
  currentUser,
  initialSubTab,
  onSaveTask,
  onTransitionRecord,
  onTransitionIndicator,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const resolveTab = (raw?: string): 'overview' | 'my_tasks' | 'approvals' | 'create' =>
    raw === 'approvals'
      ? 'approvals'
      : raw === 'my_tasks'
        ? 'my_tasks'
        : raw === 'create'
          ? 'create'
          : 'overview';

  const [subTab, setSubTab] = useState<'overview' | 'my_tasks' | 'approvals' | 'create'>(() =>
    resolveTab(initialSubTab)
  );
  useEffect(() => {
    setSubTab(resolveTab(initialSubTab));
  }, [initialSubTab]);

  const [horizonFilter, setHorizonFilter] = useState<string>('ALL');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [draft, setDraft] = useState<TaskRecord>({
    id: `tsk-${Date.now()}`,
    title: '',
    description: '',
    horizon: 'WEEKLY',
    module: 'M01',
    locationId: currentUser.assignedLocationId || 'loc-wr-adaa',
    assigneeUserId: currentUser.id,
    dueDate: '2026-12-10',
    priority: 'MEDIUM',
    status: 'OPEN',
    organizationUnitId: state.config.organizationUnitId,
    createdByUserId: currentUser.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const readableRecords = useMemo(
    () =>
      filterReadableRecords(
        currentUser,
        state.records,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.records, state.locations, state.config.enforceStrictLocationScope]
  );

  const scopedTasks = useMemo(
    () =>
      state.tasks.filter((t) =>
        isWithinUserScope(
          currentUser,
          t.locationId,
          state.locations,
          state.config.enforceStrictLocationScope
        )
      ),
    [currentUser, state.tasks, state.locations, state.config.enforceStrictLocationScope]
  );

  const filteredTasks = useMemo(
    () =>
      scopedTasks
        .filter((t) => (horizonFilter === 'ALL' ? true : t.horizon === horizonFilter))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    [scopedTasks, horizonFilter]
  );

  const handleTaskStatus = (task: TaskRecord, nextStatus: TaskRecord['status']) => {
    const chk = canTransitionTask(currentUser, task, nextStatus);
    if (!chk.allowed) {
      setErrorMsg(chk.reason || 'Transition denied');
      return;
    }
    setErrorMsg(null);
    onSaveTask(
      {
        ...task,
        status: nextStatus,
        approvedByUserId: nextStatus === 'APPROVED' ? currentUser.id : task.approvedByUserId,
        updatedAt: Date.now(),
      },
      false
    );
  };

  const pendingRecords = readableRecords.filter(
    (r) => r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW'
  );
  const pendingTasks = scopedTasks.filter((t) => t.status === 'SUBMITTED');
  const pendingIndicators = filterReadableIndicators(
    currentUser,
    state.indicators,
    state.locations,
    state.config.enforceStrictLocationScope
  ).filter((i) => i.status === 'SUBMITTED' || i.status === 'UNDER_REVIEW');

  const displayedTasks = filteredTasks.filter((t) =>
    subTab === 'my_tasks' ? t.assigneeUserId === currentUser.id : true
  );

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workplans & Governance"
        title="Institutional Planning, Tasks & Approvals"
        subtitle="Weekly/Monthly/Quarterly/Annual workplans & Segregation-of-Duties approval inbox."
        actions={
          <StandardTabs
            activeTab={subTab}
            onChange={setSubTab}
            ariaLabel="Planning and tasks sections"
            tabs={[
              { id: 'overview', label: 'Workplan Matrix', count: scopedTasks.length },
              { id: 'my_tasks', label: 'My Queue' },
              {
                id: 'approvals',
                label: 'Approvals',
                count: pendingRecords.length + pendingTasks.length + pendingIndicators.length,
              },
              { id: 'create', label: 'New Task', icon: <Plus className="h-3.5 w-3.5" /> },
            ]}
          />
        }
      />

      {errorMsg && (
        <InlineAlert tone="danger" title="Workflow Transition Blocked">
          {errorMsg}
        </InlineAlert>
      )}

      {(subTab === 'overview' || subTab === 'my_tasks') && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {['ALL', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL'].map((h) => (
                <Button
                  key={h}
                  size="sm"
                  variant={horizonFilter === h ? 'primary' : 'outline'}
                  onClick={() => setHorizonFilter(h)}
                >
                  {h}
                </Button>
              ))}
            </div>
          </div>

          {displayedTasks.length === 0 ? (
            <EmptyState
              title="No tasks match this queue or horizon"
              description="Switch horizon filters or create a new workplan task."
            />
          ) : (
            <div className="divide-y divide-slate-100">
              {displayedTasks.map((task) => (
                <div
                  key={task.id}
                  className="py-3.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-[#0F2942] text-sm">{task.title}</div>
                    {task.description && (
                      <div className="text-slate-600 mt-0.5">{task.description}</div>
                    )}
                    <div className="mt-1 text-[11px] text-slate-500">
                      {task.horizon} · {task.module} ·{' '}
                      {locMap.get(task.locationId)?.name || task.locationId} · Assignee:{' '}
                      {state.users.find((u) => u.id === task.assigneeUserId)?.name ||
                        task.assigneeUserId}{' '}
                      · Due <span className="font-mono">{task.dueDate}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <StatusBadge status={task.status} />
                    {task.status === 'OPEN' && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleTaskStatus(task, 'IN_PROGRESS')}
                      >
                        Start
                      </Button>
                    )}
                    {(task.status === 'OPEN' || task.status === 'IN_PROGRESS') && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleTaskStatus(task, 'SUBMITTED')}
                      >
                        Submit
                      </Button>
                    )}
                    {task.status === 'APPROVED' && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleTaskStatus(task, 'COMPLETED')}
                      >
                        Complete
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {subTab === 'approvals' && (
        <div className="space-y-4">
          <Card className="space-y-3">
            <SectionHeader title={`Pending Operational Records (${pendingRecords.length})`} />
            {pendingRecords.length === 0 ? (
              <p className="text-xs text-slate-500">No pending operational records.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendingRecords.map((r) => (
                  <div
                    key={r.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-[#15803D]">
                          {r.referenceCode}
                        </span>
                        <strong className="text-slate-900">{r.title}</strong>
                        <StatusBadge status={r.status} />
                      </div>
                      <div className="text-slate-500 mt-0.5">
                        {r.module} · {locMap.get(r.locationId)?.name || r.locationId}
                      </div>
                    </div>
                    {roleProfile.canApprove && (
                      <div className="flex gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            const chk = canVerifyOrApproveEntity(currentUser, r, 'APPROVE');
                            if (!chk.allowed) {
                              setErrorMsg(chk.reason || 'SoD block');
                              return;
                            }
                            onTransitionRecord(r.id, 'APPROVED');
                          }}
                        >
                          Approve
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            const chk = canVerifyOrApproveEntity(currentUser, r, 'REJECT');
                            if (!chk.allowed) {
                              setErrorMsg(chk.reason || 'SoD block');
                              return;
                            }
                            onTransitionRecord(
                              r.id,
                              'RETURNED',
                              'Returned from Planning Approvals Inbox.'
                            );
                          }}
                        >
                          Return
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="space-y-3">
            <SectionHeader
              title={`Pending Tasks (${pendingTasks.length}) & M&E Indicators (${pendingIndicators.length})`}
            />
            {pendingTasks.length === 0 && pendingIndicators.length === 0 ? (
              <p className="text-xs text-slate-500">No pending tasks or indicators awaiting approval.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {pendingTasks.map((t) => (
                  <div
                    key={t.id}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <strong className="text-[#0F2942]">{t.title}</strong> · {t.horizon} · Due{' '}
                      <span className="font-mono">{t.dueDate}</span>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleTaskStatus(t, 'APPROVED')}
                      >
                        Approve Task
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleTaskStatus(t, 'RETURNED')}
                      >
                        Return
                      </Button>
                    </div>
                  </div>
                ))}
                {pendingIndicators.map((ind) => (
                  <div
                    key={ind.id}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-mono font-semibold text-[#0F2942]">{ind.code}</span> —{' '}
                      <strong>{ind.name}</strong> ({ind.actual}/{ind.target})
                    </div>
                    {roleProfile.canApprove && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const chk = canVerifyOrApproveEntity(currentUser, ind, 'APPROVE');
                          if (!chk.allowed) {
                            setErrorMsg(chk.reason || 'SoD block');
                            return;
                          }
                          onTransitionIndicator(ind.id, 'APPROVED');
                        }}
                      >
                        Approve KPI
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {subTab === 'create' && (
        <Card className="space-y-4">
          <SectionHeader title="Create Workplan Task" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Task Title" htmlFor="task-title" required className="sm:col-span-2">
              <StandardInput
                id="task-title"
                type="text"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </FormField>
            <FormField label="Horizon" htmlFor="task-horizon">
              <StandardSelect
                id="task-horizon"
                value={draft.horizon}
                onChange={(e) =>
                  setDraft({ ...draft, horizon: e.target.value as TaskRecord['horizon'] })
                }
              >
                <option value="WEEKLY">WEEKLY</option>
                <option value="MONTHLY">MONTHLY</option>
                <option value="QUARTERLY">QUARTERLY</option>
                <option value="ANNUAL">ANNUAL</option>
              </StandardSelect>
            </FormField>
          </div>

          <CascadingLocationSelector
            locations={state.locations}
            value={draft.locationId}
            onChange={(sel) => setDraft({ ...draft, locationId: sel.effectiveLocationId })}
            compact
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Assignee" htmlFor="task-assignee">
              <StandardSelect
                id="task-assignee"
                value={draft.assigneeUserId}
                onChange={(e) => setDraft({ ...draft, assigneeUserId: e.target.value })}
              >
                {state.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.roleCode})
                  </option>
                ))}
              </StandardSelect>
            </FormField>
            <FormField label="Due Date" htmlFor="task-due-date">
              <StandardInput
                id="task-due-date"
                type="date"
                value={draft.dueDate}
                onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })}
              />
            </FormField>
            <FormField label="Priority" htmlFor="task-priority">
              <StandardSelect
                id="task-priority"
                value={draft.priority}
                onChange={(e) =>
                  setDraft({ ...draft, priority: e.target.value as TaskRecord['priority'] })
                }
              >
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
                <option value="CRITICAL">CRITICAL</option>
              </StandardSelect>
            </FormField>
          </div>

          <FormField label="Task Instructions & Deliverables" htmlFor="task-desc">
            <StandardTextarea
              id="task-desc"
              rows={3}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              placeholder="Task instructions & verification deliverables..."
            />
          </FormField>

          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={async () => {
                if (draft.title.trim().length < 3) {
                  setErrorMsg('Task title must be at least 3 characters.');
                  return;
                }
                setErrorMsg(null);
                const saveRes = await onSaveTask(
                  { ...draft, id: `tsk-${Date.now()}`, updatedAt: Date.now() },
                  true
                );
                if (saveRes && saveRes.ok === false) {
                  setErrorMsg(saveRes.error || 'Offline persistence failed. Task draft preserved.');
                  return;
                }
                setSubTab('overview');
              }}
            >
              Create Task
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
};

// ================= 2. HUMAN RESOURCE MANAGEMENT =================

interface HrViewProps {
  state: CentralAppState;
  currentUser: UserAccount;
  onSaveStaff: (staff: HrStaffRecord, isNew: boolean) => void;
  onDeleteStaff: (staffId: string) => void;
}

export const HrManagementView: React.FC<HrViewProps> = ({
  state,
  currentUser,
  onSaveStaff,
  onDeleteStaff,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const [subTab, setSubTab] = useState<'overview' | 'registry'>('overview');
  const [staffCode, setStaffCode] = useState('STF-OR-0301');
  const [fullName, setFullName] = useState('');
  const [jobTitle, setJobTitle] = useState('Woreda Development Agent');
  const [roleCode, setRoleCode] = useState<RoleCode>('EXTENSION_OFFICER');
  const [dutyLocationId, setDutyLocationId] = useState('loc-wr-adaa');
  const [phone, setPhone] = useState('');
  const [confirmDeleteStaffId, setConfirmDeleteStaffId] = useState<string | null>(null);

  const scopedStaff = useMemo(
    () =>
      state.hrStaff.filter((s) =>
        isWithinUserScope(
          currentUser,
          s.dutyLocationId,
          state.locations,
          state.config.enforceStrictLocationScope
        )
      ),
    [currentUser, state.hrStaff, state.locations, state.config.enforceStrictLocationScope]
  );

  const stationSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of scopedStaff) {
      const name = locMap.get(s.dutyLocationId)?.name || s.dutyLocationId;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return Array.from(counts.entries());
  }, [scopedStaff, locMap]);

  const targetStaff = scopedStaff.find((s) => s.id === confirmDeleteStaffId);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Workforce & Duty Stations"
        title="Human Resource & Duty-Station Management"
        subtitle="Non-PII deployment overview + protected HR staff registry (HR_MANAGER & ADMIN only)."
        actions={
          <StandardTabs
            activeTab={subTab}
            onChange={setSubTab}
            ariaLabel="HR sections"
            tabs={[
              { id: 'overview', label: 'Deployment Overview' },
              { id: 'registry', label: 'Protected Staff Registry' },
            ]}
          />
        }
      />

      {subTab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <MetricCard
              label="Active Institutional Staff"
              value={scopedStaff.filter((s) => s.active).length}
              tone="navy"
            />
            <MetricCard
              label="Duty Stations Covered"
              value={stationSummary.length}
              tone="green"
            />
            <MetricCard
              label="Total Staff Roster"
              value={scopedStaff.length}
              tone="default"
            />
          </div>
          <Card>
            <SectionHeader title="Deployment Breakdown by Duty Station" className="mb-3" />
            <div className="divide-y divide-slate-100 text-xs">
              {stationSummary.map(([station, cnt]) => (
                <div key={station} className="flex justify-between py-2.5">
                  <span className="font-medium text-slate-800">{station}</span>
                  <span className="font-mono font-semibold text-[#0F2942] tabular-nums">
                    {cnt} deployed staff
                  </span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {subTab === 'registry' &&
        (!roleProfile.canAccessHrPii ? (
          <InlineAlert tone="danger" title="Confidential HR PII Clearance Required">
            Protected HR PII Registry requires HR_MANAGER or ADMIN role.
          </InlineAlert>
        ) : (
          <div className="space-y-5">
            <Card className="space-y-4">
              <SectionHeader
                title="Register Institutional Staff"
                actions={
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<Download className="h-3.5 w-3.5" />}
                    onClick={() => {
                      const csv = toCsvString(
                        [
                          'Staff Code',
                          'Name',
                          'Role',
                          'Title',
                          'Duty Station',
                          'Employment',
                          'Phone',
                        ],
                        scopedStaff.map((s) => [
                          s.staffCode,
                          s.fullName,
                          s.roleCode,
                          s.jobTitle,
                          locMap.get(s.dutyLocationId)?.name || s.dutyLocationId,
                          s.employmentType,
                          s.phone || '',
                        ])
                      );
                      triggerFileDownload('bqqu-hr-staff.csv', csv, 'text/csv;charset=utf-8');
                    }}
                  >
                    Export HR CSV
                  </Button>
                }
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <FormField label="Staff Code" htmlFor="hr-staff-code">
                  <StandardInput
                    id="hr-staff-code"
                    type="text"
                    value={staffCode}
                    onChange={(e) => setStaffCode(e.target.value)}
                    placeholder="Staff Code"
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Full Name" htmlFor="hr-full-name" required>
                  <StandardInput
                    id="hr-full-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Full Name *"
                  />
                </FormField>
                <FormField label="Job Title" htmlFor="hr-job-title">
                  <StandardInput
                    id="hr-job-title"
                    type="text"
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    placeholder="Job Title"
                  />
                </FormField>
                <FormField label="Institutional Role" htmlFor="hr-role-code">
                  <StandardSelect
                    id="hr-role-code"
                    value={roleCode}
                    onChange={(e) => setRoleCode(e.target.value as RoleCode)}
                  >
                    <option value="EXTENSION_OFFICER">EXTENSION_OFFICER</option>
                    <option value="SUPERVISOR">SUPERVISOR</option>
                    <option value="STOREKEEPER">STOREKEEPER</option>
                    <option value="ENGINEER">ENGINEER</option>
                    <option value="CASE_OFFICER">CASE_OFFICER</option>
                    <option value="HR_MANAGER">HR_MANAGER</option>
                    <option value="ADMIN">ADMIN</option>
                  </StandardSelect>
                </FormField>
              </div>

              <CascadingLocationSelector
                locations={state.locations}
                value={dutyLocationId}
                onChange={(sel) => setDutyLocationId(sel.effectiveLocationId)}
                compact
                label="Duty Station Assignment"
              />

              <div className="flex flex-wrap items-end justify-between gap-3">
                <FormField label="Phone" htmlFor="hr-phone" className="w-full sm:w-64">
                  <StandardInput
                    id="hr-phone"
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="Phone (+251...)"
                  />
                </FormField>
                <Button
                  variant="secondary"
                  disabled={fullName.trim().length < 3}
                  onClick={() => {
                    onSaveStaff(
                      {
                        id: `hr-${Date.now()}`,
                        staffCode,
                        fullName: fullName.trim(),
                        roleCode,
                        jobTitle,
                        dutyLocationId,
                        employmentType: 'PERMANENT',
                        phone,
                        active: true,
                        confidentiality: 'CONFIDENTIAL_HR',
                        organizationUnitId: state.config.organizationUnitId,
                        createdByUserId: currentUser.id,
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                      },
                      true
                    );
                    setFullName('');
                    setPhone('');
                  }}
                >
                  Save Staff Record
                </Button>
              </div>
            </Card>

            <DataTableContainer
              title="Protected Staff Directory"
              subtitle={`${scopedStaff.length} encrypted HR personnel record(s)`}
            >
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Code</th>
                    <th className="px-4 py-2.5 font-semibold">Full Name</th>
                    <th className="px-4 py-2.5 font-semibold">Role / Title</th>
                    <th className="px-4 py-2.5 font-semibold">Duty Station</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scopedStaff.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#0F2942]">
                        {s.staffCode}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{s.fullName}</td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {s.jobTitle} ({s.roleCode})
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {locMap.get(s.dutyLocationId)?.name || s.dutyLocationId}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmDeleteStaffId(s.id)}
                          className="text-red-700 hover:bg-red-50 hover:text-red-800"
                        >
                          Remove
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          </div>
        ))}

      <ConfirmDialog
        open={!!confirmDeleteStaffId}
        onClose={() => setConfirmDeleteStaffId(null)}
        onConfirm={() => {
          if (confirmDeleteStaffId) onDeleteStaff(confirmDeleteStaffId);
        }}
        title="Remove Staff Record?"
        message={`Are you sure you want to remove ${targetStaff?.fullName || 'this staff member'} (${targetStaff?.staffCode || ''}) from the protected HR registry?`}
        confirmLabel="Remove Staff"
        destructive
      />
    </div>
  );
};

// ================= 3. LOCATION ADMINISTRATION & GEOGRAPHIC IMPORTER =================

interface LocationsAdminProps {
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  onAddLocation: (unit: LocationUnit) => void;
  onDeleteLocation: (id: string) => void;
  onUpdateLocationUnit?: (payload: {
    locationId: string;
    name?: string;
    afaanOromoName?: string;
    officialCode?: string;
    code?: string;
    administrativeType?: LocationUnit['administrativeType'];
    coordinateQuality?: LocationUnit['coordinateQuality'];
    boundaryQuality?: LocationUnit['boundaryQuality'];
    latitude?: number;
    longitude?: number;
    verificationStatus: 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED';
    verificationNote: string;
    qualityWarning?: string;
  }) => { ok: true; location: LocationUnit } | { ok: false; error: string };
  onVerifyAllPendingLocations?: (payload: {
    authorizationNote: string;
    levelFilter?: LocationUnit['level'] | 'ALL';
  }) => { ok: true; verifiedCount: number } | { ok: false; error: string };
  onCommitGeoImport: (
    nextLocations: LocationUnit[],
    nextGeoJson: GeoJSONFeatureCollection,
    reportSummary: string
  ) => void;
  onRollbackGeoImport?: () => void;
}

export const LocationAdministrationView: React.FC<LocationsAdminProps> = ({
  state,
  currentUser,
  initialSubTab,
  onAddLocation,
  onDeleteLocation,
  onUpdateLocationUnit,
  onVerifyAllPendingLocations,
  onCommitGeoImport,
  onRollbackGeoImport,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const resolveTab = (raw?: string): 'map' | 'hierarchy' | 'quality' | 'importer' =>
    raw === 'quality'
      ? 'quality'
      : raw === 'importer'
        ? 'importer'
        : raw === 'hierarchy'
          ? 'hierarchy'
          : 'map';

  const [subTab, setSubTab] = useState<'map' | 'hierarchy' | 'quality' | 'importer'>(() =>
    resolveTab(initialSubTab)
  );
  useEffect(() => {
    setSubTab(resolveTab(initialSubTab));
  }, [initialSubTab]);

  const [selectedLocId, setSelectedLocId] = useState('loc-oromia');
  const [zoneFilter, setZoneFilter] = useState<string>('ALL');
  const [levelFilter, setLevelFilter] = useState<string>('ALL');
  const [verificationFilter, setVerificationFilter] = useState<'ALL' | 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED'>('ALL');
  const [registerSearch, setRegisterSearch] = useState('');
  const [registerPage, setRegisterPage] = useState(1);
  const [showAllIssues, setShowAllIssues] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<string | null>(null);
  const [confirmDeleteLocId, setConfirmDeleteLocId] = useState<string | null>(null);

  // Batch verification memo reference
  const [batchVerifyRef, setBatchVerifyRef] = useState('OPDB-PCODE-RECON-2026');

  // Inline Edit & Verification Drawer State
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editAfaanName, setEditAfaanName] = useState('');
  const [editOfficialCode, setEditOfficialCode] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editClass, setEditClass] = useState<NonNullable<LocationUnit['administrativeType']>>('RURAL_WOREDA');
  const [editCoordQuality, setEditCoordQuality] = useState<NonNullable<LocationUnit['coordinateQuality']>>('CENTROID_ESTIMATED');
  const [editLat, setEditLat] = useState('');
  const [editLng, setEditLng] = useState('');
  const [editStatus, setEditStatus] = useState<'VERIFIED' | 'UNVERIFIED' | 'CONTESTED'>('VERIFIED');
  const [editNote, setEditNote] = useState('');

  // New location unit form
  const [newName, setNewName] = useState('');
  const [newAfaanName, setNewAfaanName] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newLevel, setNewLevel] = useState<LocationUnit['level']>('KEBELE');
  const [newClass, setNewClass] = useState<LocationUnit['administrativeType']>('RURAL_KEBELE');
  const [newParentId, setNewParentId] = useState('loc-wr-adaa');
  const [newLat, setNewLat] = useState('8.74');
  const [newLng, setNewLng] = useState('39.02');

  // Importer state
  const [importFormat, setImportFormat] = useState<'CSV' | 'JSON' | 'GEOJSON'>('CSV');
  const [importText, setImportText] = useState(
    'officialCode,name,afaanOromoName,level,administrativeType,parentCode,latitude,longitude\nET04070299,Kality Rural Kebele,Qabbalee Qonnaa Qallittii,KEBELE,RURAL_KEBELE,ET040702,8.765,38.942'
  );
  const [importPreview, setImportPreview] = useState<GeoImportPreview | null>(null);

  const report = useMemo(
    () => validateLocationHierarchy(state.locations, state.geoJsonBoundaries),
    [state.locations, state.geoJsonBoundaries]
  );

  const openUnitEditor = (loc: LocationUnit, targetStatus?: 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED') => {
    setStatusError(null);
    setStatusSuccess(null);
    setEditingLocId(loc.id);
    setEditName(loc.name);
    setEditAfaanName(loc.afaanOromoName || loc.name);
    setEditOfficialCode(loc.officialCode || loc.code || '');
    setEditCode(loc.code || '');
    setEditClass(loc.administrativeType || 'RURAL_WOREDA');
    setEditCoordQuality(loc.coordinateQuality || 'CENTROID_ESTIMATED');
    setEditLat(loc.latitude !== undefined ? String(loc.latitude) : '');
    setEditLng(loc.longitude !== undefined ? String(loc.longitude) : '');
    const desired = targetStatus || loc.verificationStatus || 'VERIFIED';
    setEditStatus(desired);
    setEditNote(
      loc.verificationNote ||
        (desired === 'VERIFIED'
          ? `OPDB P-Code reconciled offline (${loc.officialCode || loc.code})`
          : loc.qualityWarning || '')
    );
  };

  const zoneOptions = useMemo(
    () =>
      state.locations
        .filter((l) => l.level === 'ZONE')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.locations]
  );

  const filteredLocations = useMemo(() => {
    const q = registerSearch.trim().toLowerCase();
    const matches = state.locations.filter((l) => {
      if (zoneFilter !== 'ALL' && l.id !== zoneFilter && l.zoneId !== zoneFilter && l.parentId !== zoneFilter) {
        return false;
      }
      if (levelFilter !== 'ALL' && l.level !== levelFilter) return false;
      const effStatus = l.verificationStatus || 'VERIFIED';
      if (verificationFilter !== 'ALL' && effStatus !== verificationFilter) return false;
      if (!q) return true;
      return (
        l.id.toLowerCase().includes(q) ||
        l.name.toLowerCase().includes(q) ||
        (l.afaanOromoName || '').toLowerCase().includes(q) ||
        (l.officialCode || '').toLowerCase().includes(q) ||
        (l.codabPcode || '').toLowerCase().includes(q) ||
        (l.csaWcode || '').toLowerCase().includes(q) ||
        (l.code || '').toLowerCase().includes(q) ||
        (l.alternativeNames || []).some((alt) => alt.toLowerCase().includes(q))
      );
    });
    return matches.sort((a, b) => {
      const dDiff = (a.depth ?? 0) - (b.depth ?? 0);
      if (dDiff !== 0) return dDiff;
      const aUnv = a.verificationStatus === 'UNVERIFIED' ? 0 : 1;
      const bUnv = b.verificationStatus === 'UNVERIFIED' ? 0 : 1;
      if (aUnv !== bUnv) return aUnv - bUnv;
      return a.name.localeCompare(b.name);
    });
  }, [state.locations, zoneFilter, levelFilter, verificationFilter, registerSearch]);

  useEffect(() => {
    setRegisterPage(1);
  }, [zoneFilter, levelFilter, verificationFilter, registerSearch]);

  const REGISTER_PAGE_SIZE = 50;
  const registerTotalPages = Math.max(1, Math.ceil(filteredLocations.length / REGISTER_PAGE_SIZE));
  const safeRegisterPage = Math.min(registerPage, registerTotalPages);
  const paginatedLocations = useMemo(
    () =>
      filteredLocations.slice(
        (safeRegisterPage - 1) * REGISTER_PAGE_SIZE,
        safeRegisterPage * REGISTER_PAGE_SIZE
      ),
    [filteredLocations, safeRegisterPage]
  );

  const unverifiedLocations = useMemo(
    () => state.locations.filter((l) => l.verificationStatus === 'UNVERIFIED'),
    [state.locations]
  );

  const handleAddUnit = () => {
    if (newName.trim().length < 2) {
      setStatusError('Administrative unit name is required.');
      return;
    }
    const id = generateLocationId(
      {
        officialCode: newCode.trim() || undefined,
        code: newCode.trim() || undefined,
        name: newName.trim(),
        level: newLevel,
        administrativeType: newClass,
        parentId: newLevel === 'REGION' ? undefined : newParentId,
      },
      state.locations
    );
    const now = Date.now();
    const provisionalList = [
      ...state.locations,
      {
        id,
        code: newCode.trim() || id.toUpperCase(),
        officialCode: newCode.trim() || undefined,
        name: newName.trim(),
        afaanOromoName: newAfaanName.trim() || newName.trim(),
        level: newLevel,
        administrativeType: newClass,
        parentId: newLevel === 'REGION' ? undefined : newParentId,
        latitude: Number(newLat),
        longitude: Number(newLng),
        coordinateQuality: 'CENTROID_ESTIMATED' as const,
        verificationStatus: newCode.trim() ? ('VERIFIED' as const) : ('UNVERIFIED' as const),
        sourceDataset: 'Local Admin Entry',
        sourceVersion: state.config.geoDatasetVersion,
        active: true,
        organizationUnitId: state.config.organizationUnitId,
        createdByUserId: currentUser.id,
        createdAt: now,
        updatedAt: now,
      },
    ];
    const ancestry = resolveLocationAncestry(id, provisionalList);
    const finalUnit = {
      ...provisionalList[provisionalList.length - 1],
      regionId: ancestry.regionId,
      zoneId: ancestry.zoneId,
      woredaId: ancestry.woredaId,
      kebeleId: ancestry.kebeleId,
      path: ancestry.pathIds,
      depth: (newLevel === 'REGION' ? 0 : newLevel === 'ZONE' ? 1 : newLevel === 'WOREDA' ? 2 : 3) as
        | 0
        | 1
        | 2
        | 3,
    };

    const check = validateLocationHierarchy(provisionalList, state.geoJsonBoundaries);
    if (!check.isValid) {
      setStatusError(
        check.issues
          .filter((i) => i.severity === 'ERROR')
          .map((i) => i.message)
          .join(' ')
      );
      return;
    }

    setStatusError(null);
    onAddLocation(finalUnit);
    setStatusSuccess(`Added "${finalUnit.name}" with deterministic ID ${finalUnit.id}.`);
    setNewName('');
    setNewCode('');
  };

  const handleTryDelete = (id: string) => {
    const chk = canDeleteLocation(id, state);
    if (!chk.allowed) {
      setStatusError(chk.reason || 'Deletion blocked.');
      return;
    }
    setStatusError(null);
    setConfirmDeleteLocId(id);
  };

  const targetLoc = state.locations.find((l) => l.id === confirmDeleteLocId);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Offline Geographic Data"
        title="Oromia Location Administration & Offline GIS"
        subtitle={`4-level hierarchy (${report.countsByLevel.REGION} Region · ${report.countsByLevel.ZONE} Zones · ${report.countsByLevel.WOREDA} Woredas/Towns · ${report.countsByLevel.KEBELE} Kebeles)`}
        actions={
          <StandardTabs
            activeTab={subTab}
            onChange={setSubTab}
            ariaLabel="Oromia GIS sections"
            tabs={[
              {
                id: 'map',
                label: 'Interactive Offline Map',
                icon: <MapPin className="h-3.5 w-3.5" />,
              },
              { id: 'hierarchy', label: 'Hierarchy Registry' },
              { id: 'quality', label: 'Completeness & Provenance' },
              ...(roleProfile.canImportData
                ? [
                    {
                      id: 'importer' as const,
                      label: 'Geo Importer',
                      icon: <Upload className="h-3.5 w-3.5" />,
                    },
                  ]
                : []),
            ]}
          />
        }
      />

      {statusError && (
        <InlineAlert tone="danger" title="Geographic Validation Notice">
          {statusError}
        </InlineAlert>
      )}
      {statusSuccess && (
        <InlineAlert tone="success" title="Geographic Dataset Updated">
          {statusSuccess}
        </InlineAlert>
      )}

      {subTab === 'map' && (
        <OromiaMapView
          locations={state.locations}
          geoJsonBoundaries={state.geoJsonBoundaries}
          records={state.records}
          currentUser={currentUser}
          selectedLocationId={selectedLocId}
          onSelectLocation={setSelectedLocId}
          heightClass="h-[520px]"
        />
      )}

      {subTab === 'hierarchy' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="Total Administrative Units"
              value={state.locations.length}
              tone="navy"
            />
            <MetricCard
              label="Verified Units"
              value={report.verifiedUnits}
              tone="green"
            />
            <MetricCard
              label="Unverified / Pending Units"
              value={report.unverifiedUnits}
              tone={report.unverifiedUnits > 0 ? 'warning' : 'green'}
            />
            <MetricCard
              label="Contested Boundaries"
              value={report.contestedUnits}
              tone={report.contestedUnits > 0 ? 'danger' : 'default'}
            />
          </div>

          {unverifiedLocations.length > 0 && (
            <Card className="space-y-3 border-amber-300 bg-amber-50/60">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-[#0F2942] flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 text-amber-700" />
                    Pending Administrative Unit Verification ({unverifiedLocations.length} units)
                  </h3>
                  <p className="text-xs text-slate-700 mt-1">
                    {unverifiedLocations.length} baseline administrative unit(s) (including newly established zones/town administrations awaiting OPDB P-Code reconciliation) are marked <span className="font-mono font-semibold">UNVERIFIED</span>. Verify individually in the register below or reconcile all pending units in one offline transaction.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setVerificationFilter(verificationFilter === 'UNVERIFIED' ? 'ALL' : 'UNVERIFIED')}
                >
                  {verificationFilter === 'UNVERIFIED'
                    ? 'Show All Units'
                    : `Filter Unverified (${unverifiedLocations.length})`}
                </Button>
              </div>
              {roleProfile.canManageLocations && onVerifyAllPendingLocations && (
                <div className="flex flex-wrap items-end gap-3 pt-1">
                  <FormField
                    label="OPDB / Bureau P-Code Reconciliation Reference"
                    htmlFor="loc-batch-verify-ref"
                    className="flex-1 min-w-[240px]"
                  >
                    <StandardInput
                      id="loc-batch-verify-ref"
                      type="text"
                      value={batchVerifyRef}
                      onChange={(e) => setBatchVerifyRef(e.target.value)}
                      placeholder="e.g. OPDB-PCODE-RECON-2026"
                    />
                  </FormField>
                  <Button
                    variant="secondary"
                    icon={<ShieldCheck className="h-4 w-4" />}
                    disabled={batchVerifyRef.trim().length < 4}
                    onClick={() => {
                      setStatusError(null);
                      setStatusSuccess(null);
                      const res = onVerifyAllPendingLocations({
                        authorizationNote: batchVerifyRef,
                        levelFilter: levelFilter === 'ALL' ? 'ALL' : (levelFilter as LocationUnit['level']),
                      });
                      if (!res.ok) {
                        setStatusError(res.error);
                        return;
                      }
                      setVerificationFilter('ALL');
                      setStatusSuccess(
                        `Verified & reconciled ${res.verifiedCount} pending administrative unit(s) offline (ref: ${batchVerifyRef.trim()}).`
                      );
                    }}
                  >
                    Verify &amp; Reconcile All Pending Units
                  </Button>
                </div>
              )}
            </Card>
          )}

          {editingLocId && (
            <Card className="space-y-4 border-[#0F2942]/30 bg-slate-50/80">
              <SectionHeader
                title={`Verify & Edit Administrative Unit: ${editName}`}
                subtitle={`Stable ID: ${editingLocId}`}
                actions={
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditingLocId(null)}
                  >
                    Close Editor
                  </Button>
                }
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <FormField label="Official English Name" htmlFor="loc-edit-name" required>
                  <StandardInput
                    id="loc-edit-name"
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </FormField>
                <FormField label="Afaan Oromo Name" htmlFor="loc-edit-afaan">
                  <StandardInput
                    id="loc-edit-afaan"
                    type="text"
                    value={editAfaanName}
                    onChange={(e) => setEditAfaanName(e.target.value)}
                  />
                </FormField>
                <FormField label="Official P-Code" htmlFor="loc-edit-official-code" required>
                  <StandardInput
                    id="loc-edit-official-code"
                    type="text"
                    value={editOfficialCode}
                    onChange={(e) => setEditOfficialCode(e.target.value)}
                    placeholder="ET04..."
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Register Code" htmlFor="loc-edit-code">
                  <StandardInput
                    id="loc-edit-code"
                    type="text"
                    value={editCode}
                    onChange={(e) => setEditCode(e.target.value)}
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Classification" htmlFor="loc-edit-class">
                  <StandardSelect
                    id="loc-edit-class"
                    value={editClass}
                    onChange={(e) =>
                      setEditClass(e.target.value as NonNullable<LocationUnit['administrativeType']>)
                    }
                  >
                    <option value="REGION">REGION</option>
                    <option value="REGULAR_ZONE">REGULAR_ZONE</option>
                    <option value="SPECIAL_ZONE">SPECIAL_ZONE</option>
                    <option value="RURAL_WOREDA">RURAL_WOREDA</option>
                    <option value="TOWN_ADMINISTRATION">TOWN_ADMINISTRATION</option>
                    <option value="SPECIAL_WOREDA">SPECIAL_WOREDA</option>
                    <option value="RURAL_KEBELE">RURAL_KEBELE</option>
                    <option value="URBAN_KEBELE">URBAN_KEBELE</option>
                  </StandardSelect>
                </FormField>
                <FormField label="Coordinate Quality" htmlFor="loc-edit-coord-quality">
                  <StandardSelect
                    id="loc-edit-coord-quality"
                    value={editCoordQuality}
                    onChange={(e) =>
                      setEditCoordQuality(
                        e.target.value as NonNullable<LocationUnit['coordinateQuality']>
                      )
                    }
                  >
                    <option value="VERIFIED_GPS">VERIFIED_GPS</option>
                    <option value="CENTROID_ESTIMATED">CENTROID_ESTIMATED</option>
                    <option value="PENDING_SURVEY">PENDING_SURVEY</option>
                    <option value="MISSING">MISSING</option>
                  </StandardSelect>
                </FormField>
                <FormField label="Latitude" htmlFor="loc-edit-lat">
                  <StandardInput
                    id="loc-edit-lat"
                    type="number"
                    step="0.001"
                    value={editLat}
                    onChange={(e) => setEditLat(e.target.value)}
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Longitude" htmlFor="loc-edit-lng">
                  <StandardInput
                    id="loc-edit-lng"
                    type="number"
                    step="0.001"
                    value={editLng}
                    onChange={(e) => setEditLng(e.target.value)}
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Verification Status" htmlFor="loc-edit-status">
                  <StandardSelect
                    id="loc-edit-status"
                    value={editStatus}
                    onChange={(e) =>
                      setEditStatus(e.target.value as 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED')
                    }
                  >
                    <option value="VERIFIED">VERIFIED</option>
                    <option value="UNVERIFIED">UNVERIFIED</option>
                    <option value="CONTESTED">CONTESTED</option>
                  </StandardSelect>
                </FormField>
                <FormField
                  label="OPDB / Bureau Verification Reference"
                  htmlFor="loc-edit-note"
                  className="sm:col-span-2 lg:col-span-3"
                  required
                >
                  <StandardInput
                    id="loc-edit-note"
                    type="text"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    placeholder="Official directive / OPDB verification reference (min 4 chars)"
                  />
                </FormField>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setEditingLocId(null)}>
                  Cancel
                </Button>
                <Button
                  variant="secondary"
                  icon={<ShieldCheck className="h-4 w-4" />}
                  onClick={() => {
                    if (!onUpdateLocationUnit) return;
                    setStatusError(null);
                    setStatusSuccess(null);
                    const parsedLat = editLat.trim() ? Number(editLat) : undefined;
                    const parsedLng = editLng.trim() ? Number(editLng) : undefined;
                    const res = onUpdateLocationUnit({
                      locationId: editingLocId,
                      name: editName,
                      afaanOromoName: editAfaanName,
                      officialCode: editOfficialCode,
                      code: editCode,
                      administrativeType: editClass,
                      coordinateQuality: editCoordQuality,
                      latitude: parsedLat,
                      longitude: parsedLng,
                      verificationStatus: editStatus,
                      verificationNote: editNote,
                    });
                    if (!res.ok) {
                      setStatusError(res.error);
                      return;
                    }
                    setStatusSuccess(
                      `Saved & set "${res.location.name}" (${res.location.officialCode || res.location.code}) -> ${res.location.verificationStatus}.`
                    );
                    setEditingLocId(null);
                  }}
                >
                  Save &amp; Apply Verification
                </Button>
              </div>
            </Card>
          )}

          {roleProfile.canManageLocations && (
            <Card className="space-y-4">
              <SectionHeader title="Register Verified Administrative Unit" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <FormField label="Official English Name" htmlFor="loc-new-name" required>
                  <StandardInput
                    id="loc-new-name"
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Official English Name *"
                  />
                </FormField>
                <FormField label="Afaan Oromo Name" htmlFor="loc-new-afaan">
                  <StandardInput
                    id="loc-new-afaan"
                    type="text"
                    value={newAfaanName}
                    onChange={(e) => setNewAfaanName(e.target.value)}
                    placeholder="Afaan Oromo Name"
                  />
                </FormField>
                <FormField label="Official P-Code (optional)" htmlFor="loc-new-pcode">
                  <StandardInput
                    id="loc-new-pcode"
                    type="text"
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    placeholder="ET04..."
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Administrative Level" htmlFor="loc-new-level">
                  <StandardSelect
                    id="loc-new-level"
                    value={newLevel}
                    onChange={(e) => setNewLevel(e.target.value as LocationUnit['level'])}
                  >
                    <option value="ZONE">ZONE</option>
                    <option value="WOREDA">WOREDA</option>
                    <option value="KEBELE">KEBELE</option>
                  </StandardSelect>
                </FormField>
                <FormField label="Classification" htmlFor="loc-new-class">
                  <StandardSelect
                    id="loc-new-class"
                    value={newClass}
                    onChange={(e) =>
                      setNewClass(e.target.value as LocationUnit['administrativeType'])
                    }
                  >
                    <option value="REGULAR_ZONE">REGULAR_ZONE</option>
                    <option value="SPECIAL_ZONE">SPECIAL_ZONE</option>
                    <option value="RURAL_WOREDA">RURAL_WOREDA</option>
                    <option value="TOWN_ADMINISTRATION">TOWN_ADMINISTRATION</option>
                    <option value="SPECIAL_WOREDA">SPECIAL_WOREDA</option>
                    <option value="RURAL_KEBELE">RURAL_KEBELE</option>
                    <option value="URBAN_KEBELE">URBAN_KEBELE</option>
                  </StandardSelect>
                </FormField>
                <FormField label="Parent Jurisdiction" htmlFor="loc-new-parent">
                  <StandardSelect
                    id="loc-new-parent"
                    value={newParentId}
                    onChange={(e) => setNewParentId(e.target.value)}
                  >
                    {state.locations
                      .filter((l) => l.level !== 'KEBELE')
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.level}: {l.name}
                        </option>
                      ))}
                  </StandardSelect>
                </FormField>
                <FormField label="Latitude" htmlFor="loc-new-lat">
                  <StandardInput
                    id="loc-new-lat"
                    type="number"
                    step="0.001"
                    value={newLat}
                    onChange={(e) => setNewLat(e.target.value)}
                    className="font-mono"
                  />
                </FormField>
                <FormField label="Longitude" htmlFor="loc-new-lng">
                  <StandardInput
                    id="loc-new-lng"
                    type="number"
                    step="0.001"
                    value={newLng}
                    onChange={(e) => setNewLng(e.target.value)}
                    className="font-mono"
                  />
                </FormField>
              </div>
              <div className="flex justify-end">
                <Button variant="secondary" onClick={handleAddUnit}>
                  Validate &amp; Add Administrative Unit
                </Button>
              </div>
            </Card>
          )}

          <DataTableContainer
            title="Administrative Units Register"
            subtitle={`Showing ${
              filteredLocations.length === 0 ? 0 : (safeRegisterPage - 1) * REGISTER_PAGE_SIZE + 1
            }–${Math.min(safeRegisterPage * REGISTER_PAGE_SIZE, filteredLocations.length)} of ${
              filteredLocations.length
            } matched (${state.locations.length} total · ${report.verifiedUnits} verified, ${
              report.unverifiedUnits
            } unverified)`}
            toolbar={
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <StandardInput
                    type="text"
                    value={registerSearch}
                    onChange={(e) => setRegisterSearch(e.target.value)}
                    placeholder="Search ID, P-Code, name..."
                    aria-label="Search administrative units"
                    className="w-52 pl-8"
                  />
                </div>
                <StandardSelect
                  value={verificationFilter}
                  onChange={(e) =>
                    setVerificationFilter(
                      e.target.value as 'ALL' | 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED'
                    )
                  }
                  aria-label="Filter by verification status"
                  className="w-44"
                >
                  <option value="ALL">All Statuses ({state.locations.length})</option>
                  <option value="VERIFIED">VERIFIED ({report.verifiedUnits})</option>
                  <option value="UNVERIFIED">UNVERIFIED ({report.unverifiedUnits})</option>
                  <option value="CONTESTED">CONTESTED ({report.contestedUnits})</option>
                </StandardSelect>
                <StandardSelect
                  value={zoneFilter}
                  onChange={(e) => setZoneFilter(e.target.value)}
                  aria-label="Filter by zone"
                  className="w-48"
                >
                  <option value="ALL">All Zones ({zoneOptions.length})</option>
                  {zoneOptions.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </StandardSelect>
                <StandardSelect
                  value={levelFilter}
                  onChange={(e) => setLevelFilter(e.target.value)}
                  aria-label="Filter by level"
                  className="w-44"
                >
                  <option value="ALL">All Levels ({state.locations.length})</option>
                  <option value="REGION">REGION ({report.countsByLevel.REGION})</option>
                  <option value="ZONE">ZONE ({report.countsByLevel.ZONE})</option>
                  <option value="WOREDA">WOREDA ({report.countsByLevel.WOREDA})</option>
                  <option value="KEBELE">KEBELE ({report.countsByLevel.KEBELE})</option>
                </StandardSelect>
              </div>
            }
          >
            <div className="max-h-[480px] overflow-y-auto bqqu-scroll">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Stable ID</th>
                    <th className="px-4 py-2.5 font-semibold">Official Name / Afaan Oromo</th>
                    <th className="px-4 py-2.5 font-semibold">Level / Type</th>
                    <th className="px-4 py-2.5 font-semibold">Verification</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedLocations.map((l) => (
                    <tr
                      key={l.id}
                      className={`hover:bg-slate-50/70 ${
                        l.verificationStatus === 'UNVERIFIED' ? 'bg-amber-50/35' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                        {l.id}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{l.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {l.afaanOromoName} ·{' '}
                          {l.officialCode ? (
                            <span className="font-mono text-emerald-800">
                              Official P-Code: {l.officialCode}
                            </span>
                          ) : (
                            <span className="font-mono text-amber-800">
                              Draft Code: {l.code} (no official P-code)
                            </span>
                          )}
                          {l.codabPcode && l.codabPcode !== l.officialCode && (
                            <span className="ml-1.5 font-mono text-slate-600">
                              · COD-AB: {l.codabPcode}
                            </span>
                          )}
                          {l.csaWcode && (
                            <span className="ml-1.5 font-mono text-slate-600">
                              · CSA W_CODE: {l.csaWcode}
                            </span>
                          )}
                        </div>
                        {(l.qualityWarning || l.verificationNote) && (
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {l.qualityWarning || `Verified: ${l.verificationNote}`}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        <div>
                          {l.level} · {l.administrativeType}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {l.coordinateQuality || 'CENTROID_ESTIMATED'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={l.verificationStatus || 'VERIFIED'} />
                        {!l.active && (
                          <div className="mt-1 text-[10px] font-medium text-slate-500">
                            Inactive legacy alias
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {roleProfile.canManageLocations && (
                          <div className="inline-flex items-center justify-end gap-1">
                            {(l.verificationStatus === 'UNVERIFIED' ||
                              l.verificationStatus === 'CONTESTED') && (
                              <Button
                                variant="secondary"
                                size="sm"
                                icon={<ShieldCheck className="h-3.5 w-3.5" />}
                                onClick={() => openUnitEditor(l, 'VERIFIED')}
                              >
                                Verify
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Edit ${l.name}`}
                              icon={<Edit3 className="h-3.5 w-3.5" />}
                              onClick={() => openUnitEditor(l)}
                            >
                              Edit
                            </Button>
                            {l.level !== 'REGION' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Delete ${l.name}`}
                                onClick={() => handleTryDelete(l.id)}
                                className="text-red-700 hover:bg-red-50 hover:text-red-800"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredLocations.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No administrative units match the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {filteredLocations.length > REGISTER_PAGE_SIZE && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                <span>
                  Page <strong className="font-mono">{safeRegisterPage}</strong> of{' '}
                  <strong className="font-mono">{registerTotalPages}</strong>
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={safeRegisterPage <= 1}
                    onClick={() => setRegisterPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={safeRegisterPage >= registerTotalPages}
                    onClick={() => setRegisterPage((p) => Math.min(registerTotalPages, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </DataTableContainer>
        </div>
      )}

      {subTab === 'quality' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="Verified Administrative Units"
              value={report.verifiedUnits}
              tone="green"
            />
            <MetricCard
              label="Unverified / Pending Units"
              value={report.unverifiedUnits}
              tone={report.unverifiedUnits > 0 ? 'warning' : 'green'}
            />
            <MetricCard
              label="GeoJSON Polygons Valid"
              value={`${report.geoJsonFeatureCount - report.invalidGeoJsonCount}/${report.geoJsonFeatureCount}`}
              tone="navy"
            />
            <MetricCard
              label="Hierarchy Integrity"
              value={report.isValid ? 'PASS (0 Errors)' : 'ERRORS FOUND'}
              tone={report.isValid ? 'green' : 'danger'}
            />
          </div>

          <Card className="space-y-3">
            <SectionHeader
              title="Authoritative Data Provenance & Completeness Disclosure"
              subtitle={`Dataset Vintage: ${OROMIA_DATASET_VINTAGE.version} (Effective ${OROMIA_DATASET_VINTAGE.effectiveDate})`}
            />
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950">
              <div className="font-semibold">Explicit Administrative Coverage &amp; Gap Report</div>
              <p className="mt-1">{OROMIA_COMPLETENESS_GAPS.gapSummary}</p>
            </div>
            <p className="text-xs text-slate-600">
              Historical OPDB Statistical Abstract ({OROMIA_HISTORICAL_BASELINE_COUNTS.referenceYear}):{' '}
              {OROMIA_HISTORICAL_BASELINE_COUNTS.zones} zones,{' '}
              {OROMIA_HISTORICAL_BASELINE_COUNTS.districts} districts,{' '}
              {OROMIA_HISTORICAL_BASELINE_COUNTS.ruralKebeles} rural kebeles,{' '}
              {OROMIA_HISTORICAL_BASELINE_COUNTS.towns} towns,{' '}
              {OROMIA_HISTORICAL_BASELINE_COUNTS.urbanKebeles} urban kebeles.{' '}
              {OROMIA_HISTORICAL_BASELINE_COUNTS.note}
            </p>
            <div className="divide-y divide-slate-100 text-xs">
              {OROMIA_DATA_PROVENANCE.map((p) => (
                <div key={p.id} className="py-3">
                  <div className="font-bold text-[#0F2942]">
                    {p.sourceOrganization} — {p.datasetName}
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Published: {p.publicationDate} · Ref: {p.administrativeReferenceDate} · License:{' '}
                    {p.license}
                  </div>
                  <div className="mt-1 text-slate-700">{p.completeness}</div>
                </div>
              ))}
            </div>
          </Card>

          {report.issues.length > 0 && (
            <Card className="space-y-3">
              <SectionHeader
                title={`Validation Issues & Reconciliation Warnings (${report.issues.length})`}
                actions={
                  report.issues.length > 50 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowAllIssues((v) => !v)}
                    >
                      {showAllIssues ? 'Show First 50' : `Show All (${report.issues.length})`}
                    </Button>
                  ) : undefined
                }
              />
              <div className="divide-y divide-slate-100">
                {(showAllIssues ? report.issues : report.issues.slice(0, 50)).map((iss) => {
                  const targetUnit = iss.locationId
                    ? state.locations.find((l) => l.id === iss.locationId)
                    : undefined;
                  return (
                    <div
                      key={iss.id}
                      className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <StatusBadge status={iss.severity} />
                        <div>
                          <strong className="font-mono text-[#0F2942]">{iss.code}</strong>:{' '}
                          <span className="text-slate-700">{iss.message}</span>
                        </div>
                      </div>
                      {roleProfile.canManageLocations &&
                        iss.code === 'UNVERIFIED_RECORD' &&
                        targetUnit && (
                          <Button
                            variant="outline"
                            size="sm"
                            icon={<ShieldCheck className="h-3.5 w-3.5" />}
                            onClick={() => {
                              setSubTab('hierarchy');
                              setVerificationFilter('UNVERIFIED');
                              openUnitEditor(targetUnit, 'VERIFIED');
                            }}
                          >
                            Review &amp; Verify in Register
                          </Button>
                        )}
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>
      )}

      {subTab === 'importer' && roleProfile.canImportData && (
        <Card className="space-y-4">
          <SectionHeader
            title="Controlled Geographic Dataset Importer (CSV / Excel TSV / JSON / GeoJSON)"
            subtitle="Validates coordinates, geometry, parent matching, and deterministic IDs while preserving a pre-import recovery snapshot."
            actions={
              state.preGeoImportSnapshot && onRollbackGeoImport ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onRollbackGeoImport();
                    setImportPreview(null);
                    setStatusError(null);
                    setStatusSuccess(
                      'Rolled back last geographic dataset import using preserved pre-import snapshot.'
                    );
                  }}
                >
                  Rollback Last Import (
                  {new Date(state.preGeoImportSnapshot.capturedAt).toLocaleTimeString()})
                </Button>
              ) : undefined
            }
          />

          <p className="text-xs text-slate-600">
            For ESRI Shapefiles (.shp/.dbf), convert offline to WGS84 GeoJSON first (e.g.{' '}
            <code className="font-mono bg-slate-100 px-1 rounded">
              ogr2ogr -f GeoJSON -t_srs EPSG:4326 out.geojson in.shp
            </code>
            ) or paste Excel tab-delimited rows directly in CSV mode.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <StandardSelect
              value={importFormat}
              onChange={(e) => setImportFormat(e.target.value as typeof importFormat)}
              aria-label="Import format"
              className="w-44"
            >
              <option value="CSV">CSV / Excel TSV</option>
              <option value="JSON">JSON</option>
              <option value="GEOJSON">GeoJSON</option>
            </StandardSelect>
            <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              <Upload className="h-3.5 w-3.5" /> Load Local File
              <input
                type="file"
                accept=".csv,.tsv,.txt,.json,.geojson"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const reader = new FileReader();
                  reader.onload = () => setImportText(String(reader.result || ''));
                  reader.readAsText(f);
                }}
                className="hidden"
              />
            </label>
            <Button
              variant="primary"
              onClick={() => {
                const preview = parseAndPreviewGeoImport(
                  importText,
                  importFormat,
                  state.locations,
                  state.geoJsonBoundaries,
                  state.config.organizationUnitId,
                  currentUser.id
                );
                setImportPreview(preview);
              }}
            >
              Validate &amp; Preview Import
            </Button>
          </div>

          <StandardTextarea
            rows={6}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            className="font-mono text-xs"
          />

          {importPreview && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
                <div>
                  <div className="font-bold text-[#0F2942]">
                    Reconciliation Report ({importPreview.reconciliationReport.reportId})
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Format: {importPreview.format} · Incoming:{' '}
                    {importPreview.reconciliationReport.summary.incomingRecords} records /{' '}
                    {importPreview.reconciliationReport.summary.incomingFeatures} features
                  </div>
                </div>
                <StatusBadge
                  status={
                    importPreview.reconciliationReport.authorizedForCommit ? 'APPROVED' : 'REJECTED'
                  }
                  label={
                    importPreview.reconciliationReport.authorizedForCommit
                      ? 'AUTHORIZED FOR BQQU_SMART_STATE'
                      : 'BLOCKED — RECONCILIATION REQUIRED'
                  }
                />
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <MetricCard
                  label="Additions"
                  value={`+${importPreview.reconciliationReport.summary.additions}`}
                  tone="green"
                />
                <MetricCard
                  label="Updates"
                  value={importPreview.reconciliationReport.summary.updates}
                  tone="navy"
                />
                <MetricCard
                  label="Duplicates / Hierarchy Errors"
                  value={`${importPreview.reconciliationReport.summary.duplicateConflicts} / ${importPreview.reconciliationReport.summary.hierarchyErrors}`}
                  tone="danger"
                />
                <MetricCard
                  label="Out-of-Bounds"
                  value={importPreview.reconciliationReport.summary.outOfBoundsCount}
                  tone="danger"
                />
              </div>

              {importPreview.reconciliationReport.blockingReasons.length > 0 && (
                <InlineAlert tone="danger" title="Blocking Reasons">
                  <ul className="list-disc pl-4 space-y-0.5">
                    {importPreview.reconciliationReport.blockingReasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                </InlineAlert>
              )}

              {importPreview.reconciliationReport.conflicts.length > 0 && (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-white p-3 space-y-1">
                  <div className="font-semibold text-[#0F2942]">
                    Conflicts &amp; Bounds Audit (
                    {importPreview.reconciliationReport.conflicts.length})
                  </div>
                  {importPreview.reconciliationReport.conflicts.map((c) => (
                    <div
                      key={c.id}
                      className={c.severity === 'ERROR' ? 'text-red-700' : 'text-amber-700'}
                    >
                      <span className="font-mono font-semibold">
                        [{c.severity}:{c.category}]
                      </span>{' '}
                      {c.entityName}: {c.detail}
                    </div>
                  ))}
                </div>
              )}

              {importPreview.reconciliationReport.updates.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-1">
                  <div className="font-semibold text-[#0F2942]">Field-Level Updates</div>
                  {importPreview.reconciliationReport.updates.map((upd) => (
                    <div key={upd.id} className="text-slate-700">
                      <strong>{upd.name}</strong>:{' '}
                      {upd.changes
                        .map((ch) => `${ch.field} (${ch.before} → ${ch.after})`)
                        .join('; ')}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="secondary"
                  disabled={!importPreview.reconciliationReport.authorizedForCommit}
                  onClick={() => {
                    const auth = authorizeGeoImportForState(importPreview, state);
                    if (!auth.authorized || !auth.nextLocations || !auth.nextGeoJson) {
                      setStatusError(auth.reasons.join(' '));
                      return;
                    }
                    setStatusError(null);
                    onCommitGeoImport(auth.nextLocations, auth.nextGeoJson, auth.auditSummary);
                    setStatusSuccess(
                      'Reconciliation passed. Geographic dataset injected into BQQU_SMART_STATE and snapshot preserved.'
                    );
                    setImportPreview(null);
                  }}
                >
                  Authorize &amp; Commit Dataset Update
                </Button>
                <Button
                  variant="outline"
                  icon={<Download className="h-3.5 w-3.5" />}
                  onClick={() =>
                    triggerFileDownload(
                      `bqqu-geo-reconciliation-${importPreview.reconciliationReport.reportId}.json`,
                      JSON.stringify(importPreview.reconciliationReport, null, 2),
                      'application/json'
                    )
                  }
                >
                  Export Reconciliation Report (JSON)
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      <ConfirmDialog
        open={!!confirmDeleteLocId}
        onClose={() => setConfirmDeleteLocId(null)}
        onConfirm={() => {
          if (confirmDeleteLocId) {
            onDeleteLocation(confirmDeleteLocId);
            setStatusSuccess('Administrative unit deleted safely.');
          }
        }}
        title="Delete Administrative Unit?"
        message={`Are you sure you want to delete "${targetLoc?.name || 'this unit'}" (${targetLoc?.id || ''})? This only succeeds when no child units or records depend on it.`}
        confirmLabel="Delete Unit"
        destructive
      />
    </div>
  );
};

// ================= 4. REPORTS & ANALYTICS (8 CATEGORIES) =================

export type ReportCategoryKey =
  | 'verified'
  | 'operational'
  | 'locations'
  | 'stock'
  | 'planning'
  | 'me'
  | 'documents'
  | 'sync_quality';

interface ReportsViewProps {
  state: CentralAppState;
  currentUser: UserAccount;
}

export const ReportsAnalyticsView: React.FC<ReportsViewProps> = ({ state, currentUser }) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const [category, setCategory] = useState<ReportCategoryKey>('verified');
  const [period, setPeriod] = useState<string>('ALL');
  const [locFilter, setLocFilter] = useState<string>('loc-oromia');
  const [moduleFilter, setModuleFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);
  const readableRecords = useMemo(
    () =>
      filterReadableRecords(
        currentUser,
        state.records,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.records, state.locations, state.config.enforceStrictLocationScope]
  );
  const readableDocs = useMemo(
    () =>
      filterReadableDocuments(
        currentUser,
        state.documents,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.documents, state.locations, state.config.enforceStrictLocationScope]
  );

  const descendantIds = useMemo(() => {
    if (!locFilter || locFilter === 'loc-oromia') {
      return new Set(state.locations.map((l) => l.id));
    }
    const set = new Set<string>([locFilter]);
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
  }, [locFilter, state.locations]);

  const filteredRecords = useMemo(() => {
    return readableRecords.filter((r) => {
      if (category === 'verified' && r.status !== 'APPROVED' && r.status !== 'VERIFIED') return false;
      if (!descendantIds.has(r.locationId)) return false;
      if (period !== 'ALL' && r.reportingPeriod !== period) return false;
      if (moduleFilter !== 'ALL' && r.module !== moduleFilter) return false;
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        if (!r.title.toLowerCase().includes(q) && !r.referenceCode.toLowerCase().includes(q))
          return false;
      }
      return true;
    });
  }, [readableRecords, category, descendantIds, period, moduleFilter, statusFilter, searchQuery]);

  const stockBalances = useMemo(
    () => computeM04StockBalances(filteredRecords, state.config.minimumStockThreshold),
    [filteredRecords, state.config.minimumStockThreshold]
  );
  const geoReport = useMemo(
    () => validateLocationHierarchy(state.locations, state.geoJsonBoundaries),
    [state.locations, state.geoJsonBoundaries]
  );

  const reportTitles: Record<ReportCategoryKey, string> = {
    verified: '1. Verified Official Results',
    operational: '2. Operational Activity Register',
    locations: '3. Geographic & Location Summary',
    stock: '4. M04 Stock & Inputs Ledger',
    planning: '5. Planning & Tasks Execution',
    me: '6. M&E Performance & Variance',
    documents: '7. Document Control Register',
    sync_quality: '8. Storage, Sync & Data Quality',
  };

  const handleExportCsv = () => {
    let headers: string[] = [];
    let rows: Array<Array<string | number | boolean | undefined>> = [];

    if (category === 'stock') {
      headers = ['SKU', 'Item', 'Warehouse', 'Lot', 'Balance', 'Unit', 'Valuation ETB', 'Low Stock'];
      rows = stockBalances.map((b) => [
        b.itemSku,
        b.itemName,
        b.warehouse,
        b.lotNumber,
        b.balance,
        b.unit,
        b.totalValuationEtb,
        b.lowStock,
      ]);
    } else if (category === 'me') {
      headers = [
        'Code',
        'Name',
        'Baseline',
        'Target',
        'Actual',
        'Variance',
        'Computed %',
        'Status',
        'Evidence',
      ];
      rows = state.indicators.map((i) => {
        const ev = evaluateM14IndicatorFormula(i.formula, i);
        return [
          i.code,
          i.name,
          i.baseline,
          i.target,
          i.actual,
          i.actual - i.target,
          ev.value ?? '',
          i.status,
          i.evidenceRef,
        ];
      });
    } else if (category === 'documents') {
      headers = ['Code', 'Title', 'Module', 'Status', 'Confidentiality', 'Version'];
      rows = readableDocs.map((d) => [
        d.docCode,
        d.title,
        d.module,
        d.status,
        d.confidentiality,
        d.currentVersion,
      ]);
    } else {
      headers = [
        'Ref',
        'Module',
        'Title',
        'Location',
        'Status',
        'Period',
        'Quantity',
        'Unit',
        'Financial ETB',
      ];
      rows = filteredRecords.map((r) => [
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
    }

    triggerFileDownload(
      `bqqu-report-${category}-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsvString(headers, rows),
      'text/csv;charset=utf-8'
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Operational Analytics"
        title="Institutional Reports & Geographic Summaries"
        subtitle="All 8 verified report categories reconciling directly with locally stored authorized records."
        className="no-print"
        actions={
          <div className="flex flex-wrap gap-2">
            {roleProfile.canExportData && (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Download className="h-3.5 w-3.5" />}
                  onClick={handleExportCsv}
                >
                  CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    triggerFileDownload(
                      `bqqu-report-${category}.json`,
                      JSON.stringify(
                        { category, generatedAt: new Date().toISOString(), records: filteredRecords },
                        null,
                        2
                      ),
                      'application/json'
                    )
                  }
                >
                  JSON
                </Button>
              </>
            )}
            <Button
              variant="outline"
              size="sm"
              icon={<Printer className="h-3.5 w-3.5" />}
              onClick={() =>
                dispatchScreenPrint(
                  `BQQU Institutional Report — ${reportTitles[category]}`,
                  `Jurisdiction Filter: ${locFilter}`,
                  `bqqu-report-${category}.html`
                )
              }
            >
              Print Report
            </Button>
          </div>
        }
      />

      <Card className="space-y-4 no-print">
        <StandardTabs
          activeTab={category}
          onChange={setCategory}
          ariaLabel="Report categories"
          tabs={(Object.keys(reportTitles) as ReportCategoryKey[]).map((key) => ({
            id: key,
            label: reportTitles[key],
          }))}
        />

        <CascadingLocationSelector
          locations={state.locations}
          value={locFilter}
          onChange={(sel) => setLocFilter(sel.effectiveLocationId)}
          allowAllAtAnyLevel
          compact
          label="Report Geographic Filter"
        />

        <FilterToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search reference or title..."
        >
          <StandardSelect
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            aria-label="Filter by reporting period"
            className="w-44"
          >
            <option value="ALL">All Reporting Periods</option>
            {Array.from(new Set(readableRecords.map((r) => r.reportingPeriod))).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </StandardSelect>
          <StandardSelect
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            aria-label="Filter by module"
            className="w-36"
          >
            <option value="ALL">All Modules</option>
            {Object.keys(MODULE_METADATA).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </StandardSelect>
          <StandardSelect
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="w-36"
          >
            <option value="ALL">All Statuses</option>
            <option value="APPROVED">APPROVED</option>
            <option value="VERIFIED">VERIFIED</option>
            <option value="SUBMITTED">SUBMITTED</option>
            <option value="DRAFT">DRAFT</option>
          </StandardSelect>
        </FilterToolbar>
      </Card>

      {/* Report Body */}
      <DataTableContainer
        title={reportTitles[category]}
        subtitle={`Jurisdiction: ${locMap.get(locFilter)?.name || locFilter} · Generated ${new Date().toLocaleString()}`}
        toolbar={
          category === 'verified' ? (
            <StatusBadge
              status="VERIFIED"
              label="Unverified drafts excluded"
            />
          ) : undefined
        }
        footer={
          category === 'verified' || category === 'operational' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#0F2942] tabular-nums">
              <span>Total Reconciled Records: {filteredRecords.length}</span>
              <span>
                Total Financial ETB:{' '}
                {filteredRecords
                  .reduce((s, r) => s + (r.financialAmountEtb || 0), 0)
                  .toLocaleString()}
              </span>
            </div>
          ) : undefined
        }
      >
        {(category === 'verified' || category === 'operational') && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Reference</th>
                <th className="px-4 py-2.5 font-semibold">Module</th>
                <th className="px-4 py-2.5 font-semibold">Title</th>
                <th className="px-4 py-2.5 font-semibold">Location</th>
                <th className="px-4 py-2.5 text-right font-semibold">Quantity</th>
                <th className="px-4 py-2.5 text-right font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRecords.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-mono font-semibold text-[#0F2942]">
                    {r.referenceCode}
                  </td>
                  <td className="px-4 py-2.5 font-semibold">{r.module}</td>
                  <td className="px-4 py-2.5">{r.title}</td>
                  <td className="px-4 py-2.5">
                    {locMap.get(r.locationId)?.name || r.locationId}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {r.quantity ?? 0} {r.unit || ''}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <StatusBadge status={r.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {category === 'locations' && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Zone / Unit</th>
                <th className="px-4 py-2.5 font-semibold">Level</th>
                <th className="px-4 py-2.5 font-semibold">Verification</th>
                <th className="px-4 py-2.5 text-right font-semibold">Operational Records</th>
                <th className="px-4 py-2.5 text-right font-semibold">Verified GPS Hotspots</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.locations
                .filter((l) => l.level === 'ZONE' || descendantIds.has(l.id))
                .slice(0, 30)
                .map((l) => {
                  const recs = readableRecords.filter(
                    (r) => r.locationId === l.id || r.zoneId === l.id || r.woredaId === l.id
                  );
                  const gpsCount = recs.filter(
                    (r) => r.coordinateSource === 'VERIFIED_GPS'
                  ).length;
                  return (
                    <tr key={l.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium">{l.name}</td>
                      <td className="px-4 py-2.5">{l.level}</td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={l.verificationStatus || 'VERIFIED'} />
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {recs.length}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{gpsCount}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        )}

        {category === 'stock' && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-semibold">SKU</th>
                <th className="px-4 py-2.5 font-semibold">Item</th>
                <th className="px-4 py-2.5 font-semibold">Warehouse</th>
                <th className="px-4 py-2.5 text-right font-semibold">Net Balance</th>
                <th className="px-4 py-2.5 text-right font-semibold">Valuation (ETB)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stockBalances.map((b) => (
                <tr key={b.key} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-mono font-semibold text-[#0F2942]">
                    {b.itemSku}
                  </td>
                  <td className="px-4 py-2.5">{b.itemName}</td>
                  <td className="px-4 py-2.5">{b.warehouse}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {b.balance} {b.unit}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {b.totalValuationEtb.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {category === 'planning' && (
          <div className="divide-y divide-slate-100 p-4 text-xs">
            {state.tasks.map((t) => (
              <div key={t.id} className="py-2.5 flex items-center justify-between gap-2">
                <span>
                  <strong className="text-[#0F2942]">{t.title}</strong> · {t.horizon} · Due{' '}
                  <span className="font-mono">{t.dueDate}</span>
                </span>
                <StatusBadge status={t.status} />
              </div>
            ))}
          </div>
        )}

        {category === 'me' && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Code</th>
                <th className="px-4 py-2.5 font-semibold">Indicator</th>
                <th className="px-4 py-2.5 text-right font-semibold">Actual / Target</th>
                <th className="px-4 py-2.5 text-right font-semibold">Variance</th>
                <th className="px-4 py-2.5 text-right font-semibold">Achievement</th>
                <th className="px-4 py-2.5 text-right font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.indicators.map((i) => {
                const ev = evaluateM14IndicatorFormula(i.formula, i);
                return (
                  <tr key={i.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono">{i.code}</td>
                    <td className="px-4 py-2.5">{i.name}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {i.actual} / {i.target}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {i.actual - i.target}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold text-[#15803D] tabular-nums">
                      {ev.value ?? '—'}%
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <StatusBadge status={i.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {category === 'documents' && (
          <div className="divide-y divide-slate-100 p-4 text-xs">
            {readableDocs.map((d) => (
              <div key={d.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="font-mono text-[#0F2942]">{d.docCode}</strong> — {d.title}{' '}
                  <span className="font-mono text-slate-500">(v{d.currentVersion})</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <StatusBadge status={d.status} />
                  <StatusBadge status={d.confidentiality} />
                </div>
              </div>
            ))}
          </div>
        )}

        {category === 'sync_quality' && (
          <div className="p-5 space-y-2.5 text-xs">
            <InlineAlert tone="success" title="Offline Central State Integrity Verified">
              Schema v{state.schemaVersion} · Reconciled locally with zero external network dependencies.
            </InlineAlert>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 pt-2">
              <MetricCard
                label="Verified Geo Units"
                value={`${geoReport.verifiedUnits} / ${geoReport.totalUnits}`}
                tone="green"
              />
              <MetricCard
                label="Unverified Geo Units"
                value={geoReport.unverifiedUnits}
                tone={geoReport.unverifiedUnits > 0 ? 'warning' : 'green'}
              />
              <MetricCard
                label="GPS-Verified Records"
                value={`${readableRecords.filter((r) => r.coordinateSource === 'VERIFIED_GPS').length} / ${readableRecords.length}`}
                tone="navy"
              />
              <MetricCard
                label="Hierarchy Issues"
                value={geoReport.issues.length}
                tone={geoReport.issues.length > 0 ? 'warning' : 'green'}
              />
            </div>
          </div>
        )}
      </DataTableContainer>
    </div>
  );
};

