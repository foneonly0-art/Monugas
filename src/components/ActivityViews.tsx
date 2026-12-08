import React, { useEffect, useMemo, useState } from 'react';
import {
  Download,
  FileText,
  Navigation,
  Plus,
  QrCode,
  Trash2,
  XCircle,
  CheckCircle2,
} from 'lucide-react';
import type {
  CentralAppState,
  ModuleCode,
  OperationalRecord,
  RecordVerificationStatus,
  RouteKey,
  SaveOperationResult,
  UserAccount,
} from '../types/bqqu';
import {
  canAccessModule,
  canVerifyOrApproveEntity,
  filterReadableIndicators,
  filterReadableRecords,
  getRoleProfile,
} from '../lib/permissions';
import {
  MODULE_METADATA,
  buildM11QrPayload,
  computeM04StockBalances,
  parseM11QrPayload,
  toCsvString,
  triggerFileDownload,
  validateOperationalRecord,
} from '../lib/validation';
import {
  SEALED_M15_PLACEHOLDER,
  decryptConfidentialText,
  encryptConfidentialText,
} from '../lib/cryptoVault';
import type { NavigationPrefillContext } from '../lib/navigation';
import { CascadingLocationSelector, resolveSelectionFromId } from './CascadingLocationSelector';
import { CameraScannerModal, QrCodePreview } from './QrComponents';
import { requestNativeGpsFix } from '../lib/offlineStorage';
import {
  Button,
  Card,
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  FilterToolbar,
  FormField,
  InlineAlert,
  PageHeader,
  StandardInput,
  StandardSelect,
  StandardTabs,
  StandardTextarea,
  StatusBadge,
} from './ui';

interface ActivityViewsProps {
  mode: 'apps' | ModuleCode;
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  prefillContext?: NavigationPrefillContext;
  onNavigate: (route: RouteKey, subTab?: string, context?: NavigationPrefillContext) => void;
  onSaveRecord: (record: OperationalRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onDeleteRecord: (recordId: string) => Promise<SaveOperationResult> | void;
  onTransitionRecord: (
    recordId: string,
    nextStatus: RecordVerificationStatus,
    reason?: string
  ) => Promise<SaveOperationResult> | void;
  onCreateLinkedDocument: (record: OperationalRecord) => void;
}

export const ActivityViews: React.FC<ActivityViewsProps> = ({
  mode,
  state,
  currentUser,
  initialSubTab,
  prefillContext,
  onNavigate,
  onSaveRecord,
  onDeleteRecord,
  onTransitionRecord,
  onCreateLinkedDocument,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);

  // Directory view when mode === 'apps'
  if (mode === 'apps') {
    const modules = (Object.keys(MODULE_METADATA) as ModuleCode[]).filter((c) =>
      canAccessModule(currentUser, c)
    );
    const readable = filterReadableRecords(
      currentUser,
      state.records,
      state.locations,
      state.config.enforceStrictLocationScope
    );
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="MODULES · M01–M15"
          title="Operational Activities Control Panel (M01–M15)"
          subtitle={`All 15 institutional agricultural modules scoped to ${roleProfile.label}. Select a module to register, verify, or export records.`}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {modules.map((code) => {
            const meta = MODULE_METADATA[code];
            const count =
              code === 'M14'
                ? filterReadableIndicators(
                    currentUser,
                    state.indicators,
                    state.locations,
                    state.config.enforceStrictLocationScope
                  ).length
                : readable.filter((r) => r.module === code).length;
            return (
              <Card key={code} padding="md" className="flex flex-col justify-between hover:border-slate-300 transition-colors">
                <div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="font-mono font-bold text-[#15803D]">{code}</span>
                    <span className="font-medium">{meta.category}</span>
                  </div>
                  <h2 className="mt-1.5 text-base font-bold text-[#0F2942]">{meta.name}</h2>
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                  <span className="font-mono text-xs tabular-nums text-slate-600">{count} records</span>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => onNavigate(meta.route as RouteKey)}
                    >
                      Open
                    </Button>
                    {code !== 'M14' && roleProfile.canCreateOperational && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={<Plus className="h-3.5 w-3.5" />}
                        onClick={() => onNavigate(meta.route as RouteKey, 'create')}
                      >
                        New
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <ModuleWorkspace
      key={mode}
      moduleCode={mode}
      state={state}
      currentUser={currentUser}
      initialSubTab={initialSubTab}
      prefillContext={prefillContext}
      locMap={locMap}
      onSaveRecord={onSaveRecord}
      onDeleteRecord={onDeleteRecord}
      onTransitionRecord={onTransitionRecord}
      onCreateLinkedDocument={onCreateLinkedDocument}
    />
  );
};

interface ModuleWorkspaceProps {
  moduleCode: ModuleCode;
  state: CentralAppState;
  currentUser: UserAccount;
  initialSubTab?: string;
  prefillContext?: NavigationPrefillContext;
  locMap: Map<string, CentralAppState['locations'][number]>;
  onSaveRecord: (record: OperationalRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onDeleteRecord: (recordId: string) => Promise<SaveOperationResult> | void;
  onTransitionRecord: (
    recordId: string,
    nextStatus: RecordVerificationStatus,
    reason?: string
  ) => Promise<SaveOperationResult> | void;
  onCreateLinkedDocument: (record: OperationalRecord) => void;
}

const ModuleWorkspace: React.FC<ModuleWorkspaceProps> = ({
  moduleCode,
  state,
  currentUser,
  initialSubTab,
  prefillContext,
  locMap,
  onSaveRecord,
  onDeleteRecord,
  onTransitionRecord,
  onCreateLinkedDocument,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const meta = MODULE_METADATA[moduleCode];
  const hasModuleAccess = canAccessModule(currentUser, moduleCode);

  const [activeTab, setActiveTab] = useState<'register' | 'create' | 'ledger'>(
    initialSubTab === 'create' ? 'create' : 'register'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [formWarnings, setFormWarnings] = useState<string[]>([]);
  const [returnReasonDraft, setReturnReasonDraft] = useState('');
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [qrLookupQuery, setQrLookupQuery] = useState('');
  const [decryptedNote, setDecryptedNote] = useState<string | null>(null);
  const [confirmDeleteRecordId, setConfirmDeleteRecordId] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab(initialSubTab === 'create' ? 'create' : 'register');
  }, [initialSubTab, moduleCode]);

  const defaultLoc = resolveSelectionFromId(
    state.locations,
    prefillContext?.locationId || currentUser.assignedLocationId || 'loc-wr-adaa'
  );

  const buildEmptyDraft = (): OperationalRecord => {
    const now = Date.now();
    return {
      id: `rec-${moduleCode.toLowerCase()}-${now}`,
      module: moduleCode,
      referenceCode: `${moduleCode}-${new Date().getFullYear()}-${String(now).slice(-4)}`,
      title: prefillContext?.canonicalActivityLabel ? `${prefillContext.canonicalActivityLabel} — Field Entry` : '',
      summary: prefillContext?.departmentCode ? `Department ${prefillContext.departmentCode}` : '',
      status: 'DRAFT',
      confidentiality: moduleCode === 'M15' ? 'CONFIDENTIAL_M15' : 'PUBLIC_INTERNAL',
      locationId: defaultLoc.effectiveLocationId,
      regionId: defaultLoc.regionId,
      zoneId: defaultLoc.zoneId,
      woredaId: defaultLoc.woredaId,
      kebeleId: defaultLoc.kebeleId,
      coordinateSource: 'CENTROID_ESTIMATED',
      reportingPeriod: prefillContext?.reportingPeriod || state.config.activeReportingPeriod || '2026-Q4',
      quantity: 0,
      unit: moduleCode === 'M04' ? 'kg' : moduleCode === 'M01' ? 'ha' : 'units',
      movementType: moduleCode === 'M04' ? 'RECEIPT' : undefined,
      caseStage: moduleCode === 'M15' ? 'INTAKE' : undefined,
      grievanceCategory: moduleCode === 'M15' ? 'INPUT_ALLOCATION' : undefined,
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: now,
      updatedAt: now,
    };
  };

  const [draft, setDraft] = useState<OperationalRecord>(buildEmptyDraft);

  const moduleRecords = useMemo(() => {
    return filterReadableRecords(
      currentUser,
      state.records,
      state.locations,
      state.config.enforceStrictLocationScope
    )
      .filter((r) => r.module === moduleCode)
      .filter((r) => (statusFilter === 'ALL' ? true : r.status === statusFilter))
      .filter((r) => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        return (
          r.title.toLowerCase().includes(q) ||
          r.referenceCode.toLowerCase().includes(q) ||
          r.summary.toLowerCase().includes(q) ||
          (r.farmerId || '').toLowerCase().includes(q) ||
          (r.itemSku || '').toLowerCase().includes(q) ||
          (r.lotNumber || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [currentUser, state.records, state.locations, state.config.enforceStrictLocationScope, moduleCode, statusFilter, searchQuery]);

  const selectedRecord = useMemo(
    () => moduleRecords.find((r) => r.id === selectedId) || moduleRecords[0] || null,
    [moduleRecords, selectedId]
  );

  const stockBalances = useMemo(
    () =>
      moduleCode === 'M04'
        ? computeM04StockBalances(state.records, state.config.minimumStockThreshold)
        : [],
    [moduleCode, state.records, state.config.minimumStockThreshold]
  );

  const farmersForM02 = useMemo(
    () =>
      filterReadableRecords(
        currentUser,
        state.records,
        state.locations,
        state.config.enforceStrictLocationScope
      ).filter((r) => r.module === 'M01'),
    [currentUser, state.records, state.locations, state.config.enforceStrictLocationScope]
  );

  const qrDecodedMatch = useMemo(() => {
    if (moduleCode !== 'M11' || !qrLookupQuery.trim()) return null;
    const parsed = parseM11QrPayload(qrLookupQuery);
    const refToken = (parsed?.ref || parsed?.batch || qrLookupQuery).trim().toLowerCase();
    const matched = state.records.find(
      (r) =>
        r.module === 'M11' &&
        (r.referenceCode.toLowerCase() === refToken ||
          (r.lotNumber || '').toLowerCase() === refToken)
    );
    return { parsed, matched };
  }, [moduleCode, qrLookupQuery, state.records]);

  const handleCaptureGps = async () => {
    try {
      const nativeFix = await requestNativeGpsFix();
      if (nativeFix) {
        setDraft((d) => ({
          ...d,
          latitude: Number(nativeFix.latitude.toFixed(5)),
          longitude: Number(nativeFix.longitude.toFixed(5)),
          gpsAccuracyM: Number(nativeFix.accuracy.toFixed(1)),
          coordinateSource: 'VERIFIED_GPS',
        }));
        setFormWarnings([]);
        return;
      }
    } catch (err) {
      setFormWarnings([
        err instanceof Error
          ? err.message
          : 'Android GPS permission denied or satellite fix unavailable; enter coordinates manually or keep centroid.',
      ]);
      return;
    }
    if (!navigator.geolocation) {
      setFormWarnings(['Geolocation API unavailable in this browser; enter coordinates manually or rely on Admin Centroid.']);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setDraft((d) => ({
          ...d,
          latitude: Number(pos.coords.latitude.toFixed(5)),
          longitude: Number(pos.coords.longitude.toFixed(5)),
          gpsAccuracyM: Number(pos.coords.accuracy.toFixed(1)),
          coordinateSource: 'VERIFIED_GPS',
        }));
      },
      () => {
        setFormWarnings(['GPS fix unavailable offline/indoor; retaining estimated administrative unit centroid.']);
      },
      { enableHighAccuracy: true, timeout: 6000 }
    );
  };

  const handleSubmitForm = async (targetStatus: RecordVerificationStatus) => {
    const candidate: OperationalRecord = {
      ...draft,
      status: targetStatus,
      confidentiality: moduleCode === 'M15' ? 'CONFIDENTIAL_M15' : draft.confidentiality,
      qrPayload: moduleCode === 'M11' ? buildM11QrPayload(draft) : draft.qrPayload,
      updatedAt: Date.now(),
    };

    if (moduleCode === 'M15') {
      try {
        candidate.encryptedPayload = await encryptConfidentialText(
          JSON.stringify({
            title: candidate.title,
            summary: candidate.summary,
            resolutionSummary: candidate.resolutionSummary,
            category: candidate.grievanceCategory,
            caseStage: candidate.caseStage,
            assignedOfficerId: candidate.assignedOfficerId,
          })
        );
      } catch (err) {
        setFormErrors([
          err instanceof Error
            ? err.message
            : 'Unable to seal confidential M15 payload. Record not saved.',
        ]);
        return;
      }
    }

    const outcome = validateOperationalRecord(
      candidate,
      state.records,
      state.config.minimumStockThreshold
    );
    setFormErrors(outcome.errors);
    setFormWarnings(outcome.warnings);
    if (!outcome.valid) return;

    const saveRes = await onSaveRecord(candidate, !editingRecordId);
    if (saveRes && saveRes.ok === false) {
      setFormErrors([
        saveRes.error || 'Offline persistence failed. Your draft remains open and intact.',
      ]);
      return;
    }
    setEditingRecordId(null);
    setSelectedId(candidate.id);
    setDraft(buildEmptyDraft());
    setActiveTab('register');
  };

  const startEdit = async (rec: OperationalRecord) => {
    let nextDraft: OperationalRecord = { ...rec };
    if (
      rec.module === 'M15' &&
      rec.encryptedPayload &&
      (rec.title === SEALED_M15_PLACEHOLDER ||
        rec.summary === SEALED_M15_PLACEHOLDER ||
        rec.resolutionSummary === SEALED_M15_PLACEHOLDER)
    ) {
      try {
        const plain = await decryptConfidentialText(rec.encryptedPayload);
        const parsed = JSON.parse(plain) as Partial<{
          title: string;
          summary: string;
          resolutionSummary: string;
          category: OperationalRecord['grievanceCategory'];
          caseStage: OperationalRecord['caseStage'];
          assignedOfficerId: string;
        }>;
        nextDraft = {
          ...nextDraft,
          title: parsed.title || nextDraft.title,
          summary: parsed.summary || nextDraft.summary,
          resolutionSummary: parsed.resolutionSummary ?? nextDraft.resolutionSummary,
          grievanceCategory: parsed.category || nextDraft.grievanceCategory,
          caseStage: parsed.caseStage || nextDraft.caseStage,
          assignedOfficerId: parsed.assignedOfficerId ?? nextDraft.assignedOfficerId,
        };
      } catch (err) {
        setFormErrors([
          `Unable to decrypt M15 case payload for editing: ${
            err instanceof Error ? err.message : 'Vault decryption error'
          }`,
        ]);
        return;
      }
    }
    setEditingRecordId(rec.id);
    setDraft(nextDraft);
    setFormErrors([]);
    setFormWarnings([]);
    setActiveTab('create');
  };

  const handleExportCsv = () => {
    const headers = ['Reference', 'Title', 'Status', 'Location', 'Period', 'Quantity', 'Unit', 'Financial ETB', 'Updated'];
    const rows = moduleRecords.map((r) => [
      r.referenceCode,
      r.title,
      r.status,
      locMap.get(r.locationId)?.name || r.locationId,
      r.reportingPeriod,
      r.quantity ?? '',
      r.unit ?? '',
      r.financialAmountEtb ?? '',
      new Date(r.updatedAt).toISOString(),
    ]);
    triggerFileDownload(
      `bqqu-${moduleCode.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsvString(headers, rows),
      'text/csv;charset=utf-8'
    );
  };

  const handleDecryptM15 = async (rec: OperationalRecord) => {
    if (!rec.encryptedPayload) {
      setDecryptedNote(rec.resolutionSummary || rec.summary);
      return;
    }
    try {
      const plain = await decryptConfidentialText(rec.encryptedPayload);
      setDecryptedNote(plain);
    } catch (err) {
      setDecryptedNote(`Decryption error: ${err instanceof Error ? err.message : 'failed'}`);
    }
  };

  if (!hasModuleAccess) {
    return (
      <InlineAlert tone="danger" title={`Access Restricted (${moduleCode} — ${meta.name})`}>
        Your active role ({roleProfile.label}) is not authorized to view or process records in {meta.name}.
      </InlineAlert>
    );
  }

  const moduleTabs = [
    { id: 'register' as const, label: 'Register', count: moduleRecords.length },
    ...(moduleCode === 'M04'
      ? [{ id: 'ledger' as const, label: 'Stock Balances', count: stockBalances.length }]
      : []),
    ...(roleProfile.canCreateOperational
      ? [{
          id: 'create' as const,
          label: editingRecordId ? 'Edit Record' : 'New Entry',
          icon: <Plus className="h-3.5 w-3.5" />,
        }]
      : []),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={`${moduleCode} · ${meta.category}${moduleCode === 'M15' ? ' · AES-GCM-256 CONFIDENTIAL VAULT' : ''}`}
        title={meta.name}
        actions={
          roleProfile.canExportData ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              icon={<Download className="h-3.5 w-3.5" />}
              onClick={handleExportCsv}
            >
              Export CSV
            </Button>
          ) : undefined
        }
        meta={
          <StandardTabs
            tabs={moduleTabs}
            activeTab={activeTab}
            onChange={(nextTab) => {
              if (nextTab === 'create' && !editingRecordId) {
                setDraft(buildEmptyDraft());
                setFormErrors([]);
                setFormWarnings([]);
              }
              setActiveTab(nextTab);
            }}
            ariaLabel={`${moduleCode} workspace tabs`}
          />
        }
      />

      {/* M04 Live Stock Balance Ledger Tab */}
      {activeTab === 'ledger' && moduleCode === 'M04' && (
        <DataTableContainer
          title="M04 Net Stock Balances & Valuation"
          subtitle={`Low-Stock Threshold: ${state.config.minimumStockThreshold} units`}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">SKU</th>
                  <th className="px-4 py-2.5 font-semibold">Item Name</th>
                  <th className="px-4 py-2.5 font-semibold">Warehouse</th>
                  <th className="px-4 py-2.5 font-semibold">Lot</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Balance</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Valuation (ETB)</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Alert</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stockBalances.map((b) => (
                  <tr key={b.key} className="hover:bg-slate-50/80">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-800">{b.itemSku}</td>
                    <td className="px-4 py-2.5 text-slate-800">{b.itemName}</td>
                    <td className="px-4 py-2.5 text-slate-600">{b.warehouse}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-600">{b.lotNumber}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums text-[#0F2942]">
                      {b.balance.toLocaleString()} {b.unit}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {b.totalValuationEtb.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {b.lowStock ? (
                        <StatusBadge status="LOW_STOCK" label="LOW STOCK" tone="warning" size="sm" />
                      ) : (
                        <StatusBadge status="GOOD" label="Nominal" tone="success" size="sm" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataTableContainer>
      )}

      {/* Create / Edit Form */}
      {activeTab === 'create' && (
        <Card padding="lg" className="space-y-5">
          <h2 className="text-base font-bold text-[#0F2942]">
            {editingRecordId ? `Edit ${moduleCode} Record` : `Register New ${meta.shortName} Record`}
          </h2>

          {formErrors.length > 0 && (
            <InlineAlert tone="danger" title="Validation Errors">
              <ul className="list-disc pl-4 space-y-0.5">
                {formErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </InlineAlert>
          )}
          {formWarnings.length > 0 && (
            <InlineAlert tone="warning" title="Verification Warnings">
              <ul className="list-disc pl-4 space-y-0.5">
                {formWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </InlineAlert>
          )}

          {/* Core Identity Fields */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Reference Code" htmlFor="rec-ref-code">
              <StandardInput
                id="rec-ref-code"
                type="text"
                value={draft.referenceCode}
                onChange={(e) => setDraft({ ...draft, referenceCode: e.target.value })}
                className="font-mono text-xs"
              />
            </FormField>
            <div className="sm:col-span-2">
              <FormField label="Record Title" htmlFor="rec-title" required>
                <StandardInput
                  id="rec-title"
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder={`Enter descriptive ${meta.shortName} title...`}
                />
              </FormField>
            </div>
          </div>

          {/* 4-Level Cascading Administrative Location Selector */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4">
            <CascadingLocationSelector
              locations={state.locations}
              value={draft.locationId}
              onChange={(sel) =>
                setDraft({
                  ...draft,
                  locationId: sel.effectiveLocationId,
                  regionId: sel.regionId,
                  zoneId: sel.zoneId,
                  woredaId: sel.woredaId,
                  kebeleId: sel.kebeleId,
                })
              }
            />
          </div>

          {/* GPS & Period */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Reporting Period</label>
              <input
                type="text"
                value={draft.reportingPeriod}
                onChange={(e) => setDraft({ ...draft, reportingPeriod: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Quantity</label>
              <input
                type="number"
                value={draft.quantity ?? 0}
                onChange={(e) => setDraft({ ...draft, quantity: Number(e.target.value) })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Unit</label>
              <input
                type="text"
                value={draft.unit || ''}
                onChange={(e) => setDraft({ ...draft, unit: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="flex flex-col justify-end">
              <button
                type="button"
                onClick={handleCaptureGps}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                <Navigation className="h-3.5 w-3.5 text-emerald-700" />
                {draft.coordinateSource === 'VERIFIED_GPS'
                  ? `GPS: ${draft.latitude}, ${draft.longitude}`
                  : 'Capture Field GPS'}
              </button>
            </div>
          </div>

          {/* Module-Specific Domain Fields */}
          {moduleCode === 'M01' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Farmer / HH ID *</label>
                <input
                  type="text"
                  value={draft.farmerId || ''}
                  onChange={(e) => setDraft({ ...draft, farmerId: e.target.value })}
                  placeholder="FRM-ES-AD-XXXX"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Phone (+251...)</label>
                <input
                  type="text"
                  value={draft.farmerPhone || ''}
                  onChange={(e) => setDraft({ ...draft, farmerPhone: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Household Size</label>
                <input
                  type="number"
                  value={draft.householdSize ?? 1}
                  onChange={(e) => setDraft({ ...draft, householdSize: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Plot Code</label>
                <input
                  type="text"
                  value={draft.plotCode || ''}
                  onChange={(e) => setDraft({ ...draft, plotCode: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Primary Crop</label>
                <input
                  type="text"
                  value={draft.primaryCrop || ''}
                  onChange={(e) => setDraft({ ...draft, primaryCrop: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Number of Plots</label>
                <input
                  type="number"
                  value={draft.plotCount ?? 1}
                  onChange={(e) => setDraft({ ...draft, plotCount: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {moduleCode === 'M02' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Linked Farmer Record</label>
                <select
                  value={draft.linkedFarmerRecordId || ''}
                  onChange={(e) => setDraft({ ...draft, linkedFarmerRecordId: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">— Optional Farmer Link —</option>
                  {farmersForM02.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.farmerId} — {f.title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Crop Stage</label>
                <input
                  type="text"
                  value={draft.cropStage || ''}
                  onChange={(e) => setDraft({ ...draft, cropStage: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Scouting Severity</label>
                <select
                  value={draft.scoutingSeverity || 'LOW'}
                  onChange={(e) =>
                    setDraft({ ...draft, scoutingSeverity: e.target.value as OperationalRecord['scoutingSeverity'] })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="LOW">LOW</option>
                  <option value="MODERATE">MODERATE</option>
                  <option value="HIGH">HIGH</option>
                  <option value="CRITICAL">CRITICAL</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Advisory Recommendation</label>
                <input
                  type="text"
                  value={draft.advisoryNote || ''}
                  onChange={(e) => setDraft({ ...draft, advisoryNote: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Follow-Up Action</label>
                <input
                  type="text"
                  value={draft.followUpAction || ''}
                  onChange={(e) => setDraft({ ...draft, followUpAction: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {moduleCode === 'M03' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4 border-t border-slate-100 pt-4">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Training Topic</label>
                <input
                  type="text"
                  value={draft.trainingTopic || ''}
                  onChange={(e) => setDraft({ ...draft, trainingTopic: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Female Participants</label>
                <input
                  type="number"
                  value={draft.femaleParticipants ?? 0}
                  onChange={(e) => setDraft({ ...draft, femaleParticipants: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Male Participants</label>
                <input
                  type="number"
                  value={draft.maleParticipants ?? 0}
                  onChange={(e) => setDraft({ ...draft, maleParticipants: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Adoption Rate (%)</label>
                <input
                  type="number"
                  value={draft.adoptionRatePct ?? 0}
                  onChange={(e) => setDraft({ ...draft, adoptionRatePct: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {moduleCode === 'M04' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Movement Type *</label>
                <select
                  value={draft.movementType || 'RECEIPT'}
                  onChange={(e) =>
                    setDraft({ ...draft, movementType: e.target.value as OperationalRecord['movementType'] })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="RECEIPT">RECEIPT</option>
                  <option value="ISSUE">ISSUE</option>
                  <option value="TRANSFER">TRANSFER</option>
                  <option value="RETURN">RETURN</option>
                  <option value="ADJUSTMENT">ADJUSTMENT</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Item SKU *</label>
                <input
                  type="text"
                  value={draft.itemSku || ''}
                  onChange={(e) => setDraft({ ...draft, itemSku: e.target.value })}
                  placeholder="FERT-NPSB-50"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Item Name</label>
                <input
                  type="text"
                  value={draft.itemName || ''}
                  onChange={(e) => setDraft({ ...draft, itemName: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Warehouse *</label>
                <input
                  type="text"
                  value={draft.warehouse || ''}
                  onChange={(e) => setDraft({ ...draft, warehouse: e.target.value })}
                  placeholder="Modjo Central Store"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Lot Number</label>
                <input
                  type="text"
                  value={draft.lotNumber || ''}
                  onChange={(e) => setDraft({ ...draft, lotNumber: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Unit Cost (ETB)</label>
                <input
                  type="number"
                  value={draft.unitCostEtb ?? 0}
                  onChange={(e) => {
                    const uc = Number(e.target.value);
                    setDraft({
                      ...draft,
                      unitCostEtb: uc,
                      financialAmountEtb: uc * Number(draft.quantity || 0),
                    });
                  }}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              {draft.movementType === 'TRANSFER' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Target Warehouse <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Must differ from source warehouse"
                    value={draft.targetWarehouse || ''}
                    onChange={(e) => setDraft({ ...draft, targetWarehouse: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              )}
            </div>
          )}

          {moduleCode === 'M05' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Scheme Code</label>
                <input
                  type="text"
                  value={draft.schemeCode || ''}
                  onChange={(e) => setDraft({ ...draft, schemeCode: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Command Area (ha)</label>
                <input
                  type="number"
                  value={draft.commandAreaHa ?? 0}
                  onChange={(e) => setDraft({ ...draft, commandAreaHa: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Flow Rate (L/s)</label>
                <input
                  type="number"
                  value={draft.flowRateLs ?? 0}
                  onChange={(e) => setDraft({ ...draft, flowRateLs: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Gate ID</label>
                <input
                  type="text"
                  value={draft.gateId || ''}
                  onChange={(e) => setDraft({ ...draft, gateId: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Operating Schedule</label>
                <input
                  type="text"
                  value={draft.operatingSchedule || ''}
                  onChange={(e) => setDraft({ ...draft, operatingSchedule: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {moduleCode === 'M06' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Contractor / Unit</label>
                <input
                  type="text"
                  value={draft.contractorRef || ''}
                  onChange={(e) => setDraft({ ...draft, contractorRef: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">IPC Number</label>
                <input
                  type="text"
                  value={draft.ipcNumber || ''}
                  onChange={(e) => setDraft({ ...draft, ipcNumber: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Completion (%)</label>
                <input
                  type="number"
                  value={draft.completionPct ?? 0}
                  onChange={(e) => setDraft({ ...draft, completionPct: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Certified Amount (ETB)</label>
                <input
                  type="number"
                  value={draft.financialAmountEtb ?? 0}
                  onChange={(e) => setDraft({ ...draft, financialAmountEtb: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>
          )}

          {moduleCode === 'M07' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">WUA Name</label>
                <input
                  type="text"
                  value={draft.wuaName || ''}
                  onChange={(e) => setDraft({ ...draft, wuaName: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Members Count</label>
                <input
                  type="number"
                  value={draft.wuaMembersCount ?? 0}
                  onChange={(e) => setDraft({ ...draft, wuaMembersCount: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Fee Collection (%)</label>
                <input
                  type="number"
                  value={draft.feeCollectionPct ?? 0}
                  onChange={(e) => setDraft({ ...draft, feeCollectionPct: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {(moduleCode === 'M08' || moduleCode === 'M09') && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {moduleCode === 'M08' ? 'Conservation Practice' : 'Nursery & Species'}
                </label>
                <input
                  type="text"
                  value={moduleCode === 'M08' ? draft.practiceType || '' : draft.species || ''}
                  onChange={(e) =>
                    setDraft(
                      moduleCode === 'M08'
                        ? { ...draft, practiceType: e.target.value }
                        : { ...draft, species: e.target.value }
                    )
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Survival / Performance (%)</label>
                <input
                  type="number"
                  value={(moduleCode === 'M08' ? draft.survivalPerformancePct : draft.survivalPct) ?? 80}
                  onChange={(e) =>
                    setDraft(
                      moduleCode === 'M08'
                        ? { ...draft, survivalPerformancePct: Number(e.target.value) }
                        : { ...draft, survivalPct: Number(e.target.value) }
                    )
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {(moduleCode === 'M10' || moduleCode === 'M11') && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Crop / Commodity</label>
                <input
                  type="text"
                  value={draft.primaryCrop || ''}
                  onChange={(e) => setDraft({ ...draft, primaryCrop: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {moduleCode === 'M10' ? 'Cooperative / Storage' : 'Batch Origin & Lot'}
                </label>
                <input
                  type="text"
                  value={moduleCode === 'M10' ? draft.cooperativeName || '' : draft.batchOrigin || ''}
                  onChange={(e) =>
                    setDraft(
                      moduleCode === 'M10'
                        ? { ...draft, cooperativeName: e.target.value }
                        : { ...draft, batchOrigin: e.target.value }
                    )
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Quality Grade</label>
                <select
                  value={draft.qualityGrade || 'GRADE_A'}
                  onChange={(e) =>
                    setDraft({ ...draft, qualityGrade: e.target.value as OperationalRecord['qualityGrade'] })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="GRADE_A">GRADE_A</option>
                  <option value="GRADE_B">GRADE_B</option>
                  <option value="GRADE_C">GRADE_C</option>
                  <option value="STANDARD">STANDARD</option>
                </select>
              </div>
              {moduleCode === 'M10' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Moisture (%)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={draft.moisturePct ?? 12}
                    onChange={(e) => setDraft({ ...draft, moisturePct: Number(e.target.value) })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              )}
              {moduleCode === 'M11' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Lot Number</label>
                  <input
                    type="text"
                    value={draft.lotNumber || ''}
                    onChange={(e) => setDraft({ ...draft, lotNumber: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono"
                  />
                </div>
              )}
            </div>
          )}

          {moduleCode === 'M12' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Species</label>
                <select
                  value={draft.herdSpecies || 'CATTLE'}
                  onChange={(e) =>
                    setDraft({ ...draft, herdSpecies: e.target.value as OperationalRecord['herdSpecies'] })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="CATTLE">CATTLE</option>
                  <option value="SHOATS">SHOATS</option>
                  <option value="POULTRY">POULTRY</option>
                  <option value="CAMEL">CAMEL</option>
                  <option value="APICULTURE">APICULTURE</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Vaccination / Campaign</label>
                <input
                  type="text"
                  value={draft.vaccinationType || ''}
                  onChange={(e) => setDraft({ ...draft, vaccinationType: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Coverage (%)</label>
                <input
                  type="number"
                  value={draft.coveragePct ?? 85}
                  onChange={(e) => setDraft({ ...draft, coveragePct: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {moduleCode === 'M13' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-slate-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">PSNP Cycle</label>
                <input
                  type="text"
                  value={draft.psnpCycle || ''}
                  onChange={(e) => setDraft({ ...draft, psnpCycle: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Public Work Days</label>
                <input
                  type="number"
                  value={draft.publicWorkDays ?? 0}
                  onChange={(e) => setDraft({ ...draft, publicWorkDays: Number(e.target.value) })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Graduation Status</label>
                <select
                  value={draft.graduationStatus || 'ENROLLED'}
                  onChange={(e) =>
                    setDraft({ ...draft, graduationStatus: e.target.value as OperationalRecord['graduationStatus'] })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="ENROLLED">ENROLLED</option>
                  <option value="ON_TRACK">ON_TRACK</option>
                  <option value="GRADUATED">GRADUATED</option>
                  <option value="EXCEPTION">EXCEPTION</option>
                </select>
              </div>
            </div>
          )}

          {moduleCode === 'M15' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-red-100 pt-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-red-900">Grievance Category</label>
                <select
                  value={draft.grievanceCategory || 'INPUT_ALLOCATION'}
                  onChange={(e) =>
                    setDraft({ ...draft, grievanceCategory: e.target.value as OperationalRecord['grievanceCategory'] })
                  }
                  className="w-full rounded-md border border-red-300 px-3 py-2 text-xs"
                >
                  <option value="LAND_BOUNDARY">LAND_BOUNDARY</option>
                  <option value="INPUT_ALLOCATION">INPUT_ALLOCATION</option>
                  <option value="PAYMENT_DISPUTE">PAYMENT_DISPUTE</option>
                  <option value="SAFEGUARD">SAFEGUARD</option>
                  <option value="STAFF_CONDUCT">STAFF_CONDUCT</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-red-900">Case Stage</label>
                <select
                  value={draft.caseStage || 'INTAKE'}
                  onChange={(e) =>
                    setDraft({ ...draft, caseStage: e.target.value as OperationalRecord['caseStage'] })
                  }
                  className="w-full rounded-md border border-red-300 px-3 py-2 text-xs"
                >
                  <option value="INTAKE">INTAKE</option>
                  <option value="ASSIGNED">ASSIGNED</option>
                  <option value="INVESTIGATION">INVESTIGATION</option>
                  <option value="RESOLVED">RESOLVED</option>
                  <option value="CLOSED">CLOSED</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-red-900">
                  Confidential Investigation / Resolution Summary (AES-GCM Encrypted)
                </label>
                <textarea
                  rows={2}
                  value={draft.resolutionSummary || ''}
                  onChange={(e) => setDraft({ ...draft, resolutionSummary: e.target.value })}
                  className="w-full rounded-md border border-red-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          )}

          <FormField label="Operational Notes / Summary" htmlFor="rec-summary">
            <StandardTextarea
              id="rec-summary"
              rows={3}
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
            />
          </FormField>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => setActiveTab('register')}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleSubmitForm('DRAFT')}
            >
              Save Draft Offline
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => handleSubmitForm('SUBMITTED')}
            >
              Submit for Verification
            </Button>
          </div>
        </Card>
      )}

      {/* Register & Inspector Split */}
      {activeTab === 'register' && (
        <div className="space-y-4">
          {/* M11 QR Lookup Bar */}
          {moduleCode === 'M11' && (
            <Card padding="md" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[#0F2942]">
                  Offline QR Provenance Verification
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<QrCode className="h-3.5 w-3.5" />}
                  onClick={() => setQrScannerOpen(true)}
                >
                  Scan / Decode QR
                </Button>
              </div>
              <StandardInput
                type="text"
                value={qrLookupQuery}
                onChange={(e) => setQrLookupQuery(e.target.value)}
                placeholder="Paste scanned QR JSON payload or batch reference (e.g. M11-QR-2026-881)..."
                className="font-mono text-xs"
              />
              {qrDecodedMatch && (
                <InlineAlert tone="success" title={qrDecodedMatch.matched ? 'Verified Local Batch' : 'Decoded QR Payload'}>
                  {qrDecodedMatch.matched ? (
                    <>
                      {qrDecodedMatch.matched.title} · Origin: {qrDecodedMatch.matched.batchOrigin} · Grade:{' '}
                      {qrDecodedMatch.matched.qualityGrade}
                    </>
                  ) : (
                    <>{JSON.stringify(qrDecodedMatch.parsed)} (No matching local batch record)</>
                  )}
                </InlineAlert>
              )}
            </Card>
          )}

          {/* Search & Status Filter */}
          <FilterToolbar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder={`Search ${meta.shortName} records...`}
          >
            <StandardSelect
              aria-label="Filter records by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-auto min-w-[160px]"
            >
              <option value="ALL">All Statuses</option>
              <option value="DRAFT">DRAFT</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="UNDER_REVIEW">UNDER_REVIEW</option>
              <option value="VERIFIED">VERIFIED</option>
              <option value="APPROVED">APPROVED</option>
              <option value="RETURNED">RETURNED</option>
            </StandardSelect>
          </FilterToolbar>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Table */}
            <div className="lg:col-span-7">
              <DataTableContainer
                title={`${meta.shortName} Register`}
                subtitle={`${moduleRecords.length} record(s) matching filters`}
              >
                {moduleRecords.length === 0 ? (
                  <EmptyState
                    title={`No ${moduleCode} records match`}
                    description="Adjust your search filter or create a new operational record."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Ref</th>
                          <th className="px-4 py-2.5 font-semibold">Title</th>
                          <th className="px-4 py-2.5 font-semibold">Location</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {moduleRecords.map((rec) => (
                          <tr
                            key={rec.id}
                            onClick={() => {
                              setSelectedId(rec.id);
                              setDecryptedNote(null);
                            }}
                            className={`cursor-pointer transition-colors ${
                              selectedRecord?.id === rec.id ? 'bg-slate-100' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-4 py-2.5 font-mono text-[11px] font-semibold text-[#0F2942] whitespace-nowrap">
                              {rec.referenceCode}
                            </td>
                            <td className="px-4 py-2.5 font-medium text-slate-900">{rec.title}</td>
                            <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                              {locMap.get(rec.locationId)?.name || rec.locationId}
                            </td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <StatusBadge status={rec.status} size="sm" />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </DataTableContainer>
            </div>

            {/* Detail & Workflow Drawer */}
            <Card padding="md" className="lg:col-span-5">
              {selectedRecord ? (
                <div className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold">{selectedRecord.referenceCode}</span>
                      <StatusBadge status={selectedRecord.status} size="sm" />
                    </div>
                    <h3 className="mt-1.5 text-base font-bold text-[#0F2942]">{selectedRecord.title}</h3>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">{selectedRecord.summary}</p>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                    <div>
                      <span className="text-slate-500">Location:</span>{' '}
                      <strong className="text-slate-800">
                        {locMap.get(selectedRecord.locationId)?.name || selectedRecord.locationId}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Period:</span>{' '}
                      <strong className="font-mono text-slate-800">{selectedRecord.reportingPeriod}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Quantity:</span>{' '}
                      <strong className="font-mono tabular-nums text-slate-800">
                        {selectedRecord.quantity ?? 0} {selectedRecord.unit || ''}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Position:</span>{' '}
                      <strong className="text-slate-800">
                        {selectedRecord.coordinateSource === 'VERIFIED_GPS'
                          ? 'Verified GPS'
                          : 'Est. Centroid'}
                      </strong>
                    </div>
                  </div>

                  {moduleCode === 'M11' && (
                    <div className="flex justify-center py-2">
                      <QrCodePreview
                        payload={selectedRecord.qrPayload || buildM11QrPayload(selectedRecord)}
                        label={`Batch ${selectedRecord.lotNumber || selectedRecord.referenceCode}`}
                        fileNamePrefix={selectedRecord.referenceCode}
                      />
                    </div>
                  )}

                  {moduleCode === 'M15' && (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs space-y-2">
                      <div className="font-bold text-red-900">
                        Confidential Safeguard Vault ({selectedRecord.caseStage || 'INTAKE'})
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleDecryptM15(selectedRecord)}
                      >
                        Decrypt Case Details
                      </Button>
                      {decryptedNote && (
                        <div className="rounded-lg border border-red-200 bg-white p-2.5 font-mono text-[11px] text-slate-800">
                          {decryptedNote}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedRecord.returnReason && (
                    <InlineAlert tone="warning" title="Returned for Correction">
                      {selectedRecord.returnReason}
                    </InlineAlert>
                  )}

                  {/* Workflow Actions with SoD Check */}
                  <div className="space-y-2.5 border-t border-slate-100 pt-3">
                    <div className="flex flex-wrap gap-2">
                      {roleProfile.canEditOperational && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => startEdit(selectedRecord)}
                        >
                          Edit
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={<FileText className="h-3.5 w-3.5" />}
                        onClick={() => onCreateLinkedDocument(selectedRecord)}
                      >
                        Create Linked Document
                      </Button>
                      {(selectedRecord.status === 'DRAFT' || selectedRecord.status === 'RETURNED') && (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={async () => {
                            const res = await onTransitionRecord(selectedRecord.id, 'SUBMITTED');
                            if (res && res.ok === false) {
                              setFormErrors([res.error || 'Failed to persist transition.']);
                            }
                          }}
                        >
                          {selectedRecord.status === 'RETURNED' ? 'Resubmit' : 'Submit'}
                        </Button>
                      )}
                      {roleProfile.canVerify &&
                        (selectedRecord.status === 'SUBMITTED' || selectedRecord.status === 'UNDER_REVIEW') && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                            onClick={async () => {
                              const check = canVerifyOrApproveEntity(currentUser, selectedRecord, 'VERIFY');
                              if (!check.allowed) {
                                setFormErrors([check.reason || 'Not permitted']);
                                return;
                              }
                              const res = await onTransitionRecord(selectedRecord.id, 'VERIFIED');
                              if (res && res.ok === false) {
                                setFormErrors([res.error || 'Failed to persist verification.']);
                              }
                            }}
                          >
                            Verify
                          </Button>
                        )}
                      {roleProfile.canApprove &&
                        (selectedRecord.status === 'SUBMITTED' ||
                          selectedRecord.status === 'VERIFIED' ||
                          selectedRecord.status === 'UNDER_REVIEW') && (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            onClick={async () => {
                              const check = canVerifyOrApproveEntity(currentUser, selectedRecord, 'APPROVE');
                              if (!check.allowed) {
                                setFormErrors([check.reason || 'Not permitted']);
                                return;
                              }
                              const res = await onTransitionRecord(selectedRecord.id, 'APPROVED');
                              if (res && res.ok === false) {
                                setFormErrors([res.error || 'Failed to persist approval.']);
                              }
                            }}
                          >
                            Approve Official
                          </Button>
                        )}
                      {roleProfile.canDeleteOperational && (
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          onClick={() => setConfirmDeleteRecordId(selectedRecord.id)}
                        >
                          Delete
                        </Button>
                      )}
                    </div>

                    {roleProfile.canReject &&
                      (selectedRecord.status === 'SUBMITTED' || selectedRecord.status === 'UNDER_REVIEW') && (
                        <div className="flex gap-2 pt-1">
                          <StandardInput
                            type="text"
                            value={returnReasonDraft}
                            onChange={(e) => setReturnReasonDraft(e.target.value)}
                            placeholder="Reason to return for correction..."
                            className="text-xs"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            icon={<XCircle className="h-3.5 w-3.5 text-amber-700" />}
                            onClick={async () => {
                              const check = canVerifyOrApproveEntity(currentUser, selectedRecord, 'REJECT');
                              if (!check.allowed) {
                                setFormErrors([check.reason || 'Not permitted']);
                                return;
                              }
                              const res = await onTransitionRecord(
                                selectedRecord.id,
                                'RETURNED',
                                returnReasonDraft || 'Returned for field correction.'
                              );
                              if (res && res.ok === false) {
                                setFormErrors([res.error || 'Failed to persist return action.']);
                                return;
                              }
                              setReturnReasonDraft('');
                            }}
                          >
                            Return
                          </Button>
                        </div>
                      )}
                  </div>
                </div>
              ) : (
                <EmptyState
                  title="No Record Selected"
                  description="Select a record from the register to inspect workflow details, location provenance, and verification controls."
                />
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Fixed M11 QR Scanner Modal using onQrDetected (DEF-01 resolved) */}
      <CameraScannerModal
        isOpen={qrScannerOpen}
        mode="qr_scan"
        onClose={() => setQrScannerOpen(false)}
        onQrDetected={(payload) => {
          setQrLookupQuery(payload);
          setQrScannerOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmDeleteRecordId !== null}
        onClose={() => setConfirmDeleteRecordId(null)}
        onConfirm={async () => {
          if (confirmDeleteRecordId) {
            const res = await onDeleteRecord(confirmDeleteRecordId);
            if (res && res.ok === false) {
              setFormErrors([res.error || 'Failed to durably delete record.']);
            }
          }
        }}
        title="Delete Operational Record"
        message={`Are you sure you want to permanently remove ${selectedRecord?.referenceCode || 'this record'} from local offline storage? This action will be recorded in the audit log.`}
        confirmLabel="Delete Record"
        destructive
      />
    </div>
  );
};
