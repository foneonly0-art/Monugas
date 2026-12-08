import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { isOfflineOnlyRuntime } from '../../lib/backendClient';
import { getBridgeDiagnostics } from '../../lib/offlineStorage';
import { getSyncDiagnostics, subscribeSyncState } from '../../lib/syncEngine';

export interface OfflineStatusIndicatorProps {
  isOnline: boolean;
  lastSavedAt?: number;
  compact?: boolean;
  onClick?: () => void;
}

export const OfflineStatusIndicator: React.FC<OfflineStatusIndicatorProps> = ({
  isOnline,
  lastSavedAt,
  compact = false,
  onClick,
}) => {
  const [, setTick] = useState(0);
  useEffect(() => subscribeSyncState(() => setTick((t) => t + 1)), []);

  const offlineOnly = isOfflineOnlyRuntime();
  const diag = getBridgeDiagnostics();
  const syncDiag = getSyncDiagnostics();
  const hasError = Boolean(diag.lastError);
  const hasPendingWrite = diag.pendingWrites > 0;
  const bridgeRxPending =
    diag.isExpoWebView && hasPendingWrite && diag.lastBridgeReceivedRevision > diag.lastAckRevision;
  const queuedTotal = syncDiag.queuedCount + syncDiag.localSavedCount;

  let toneCls = 'border-slate-200 bg-slate-50 text-slate-700';
  let statusText = offlineOnly
    ? diag.isExpoWebView
      ? 'Android SQLite · Local Saved'
      : 'Offline-Only · Local Saved'
    : isOnline
      ? 'Online · Local Saved'
      : 'Offline · Local Saved';
  let IconComp = offlineOnly
    ? diag.isExpoWebView
      ? Smartphone
      : HardDrive
    : isOnline
      ? diag.isExpoWebView
        ? Smartphone
        : Wifi
      : WifiOff;

  if (hasError) {
    toneCls = 'border-red-200 bg-red-50 text-red-800';
    statusText = 'Storage Error';
    IconComp = AlertTriangle;
  } else if (bridgeRxPending) {
    toneCls = 'border-amber-200 bg-amber-50 text-amber-900';
    statusText = `Bridge Received · Writing Disk (${diag.pendingWrites})`;
    IconComp = Clock;
  } else if (hasPendingWrite) {
    toneCls = 'border-amber-200 bg-amber-50 text-amber-900';
    statusText = `Saving (${diag.pendingWrites})`;
    IconComp = Clock;
  } else if (offlineOnly) {
    toneCls = 'border-emerald-200 bg-emerald-50 text-emerald-900';
    statusText = diag.isExpoWebView ? 'Android SQLite · Local Saved' : 'Offline-Only · Local Saved';
    IconComp = diag.isExpoWebView ? Smartphone : HardDrive;
  } else if (syncDiag.conflictCount > 0) {
    toneCls = 'border-red-200 bg-red-50 text-red-800';
    statusText = `Sync Conflict (${syncDiag.conflictCount})`;
    IconComp = ShieldAlert;
  } else if (syncDiag.rejectedCount > 0) {
    toneCls = 'border-red-200 bg-red-50 text-red-800';
    statusText = `Sync Rejected (${syncDiag.rejectedCount})`;
    IconComp = XCircle;
  } else if (syncDiag.authExpired) {
    toneCls = 'border-amber-200 bg-amber-50 text-amber-900';
    statusText = 'Auth Expired · Re-Sign In';
    IconComp = ShieldAlert;
  } else if (syncDiag.syncingNow || syncDiag.syncingCount > 0) {
    toneCls = 'border-sky-200 bg-sky-50 text-sky-900';
    statusText = 'Syncing Changes...';
    IconComp = RefreshCw;
  } else if (syncDiag.retryRequiredCount > 0) {
    toneCls = 'border-amber-200 bg-amber-50 text-amber-900';
    statusText = `Retry Required (${syncDiag.retryRequiredCount})`;
    IconComp = AlertTriangle;
  } else if (queuedTotal > 0) {
    toneCls = 'border-amber-200 bg-amber-50 text-amber-900';
    statusText = isOnline ? `Queued (${queuedTotal})` : `Offline · Queued (${queuedTotal})`;
    IconComp = Clock;
  } else if (!isOnline) {
    toneCls = 'border-amber-200 bg-amber-50 text-amber-900';
    statusText = 'Offline · Local Saved';
    IconComp = WifiOff;
  } else if (syncDiag.lastAcceptedAt) {
    toneCls = 'border-emerald-200 bg-emerald-50 text-emerald-900';
    statusText = `Synced · Accepted`;
    IconComp = CheckCircle2;
  } else {
    toneCls = 'border-emerald-200 bg-emerald-50 text-emerald-900';
    statusText = diag.isExpoWebView ? 'Android · Local Saved' : 'Online · Local Saved';
    IconComp = diag.isExpoWebView ? Smartphone : Wifi;
  }

  const compactLabel = hasError
    ? 'Storage Error'
    : bridgeRxPending
      ? 'Writing Disk…'
      : hasPendingWrite
        ? `Saving (${diag.pendingWrites})`
        : offlineOnly
          ? 'Local Saved'
          : syncDiag.conflictCount > 0
            ? `Conflict (${syncDiag.conflictCount})`
            : syncDiag.retryRequiredCount > 0
              ? `Retry (${syncDiag.retryRequiredCount})`
              : queuedTotal > 0
                ? `Queued (${queuedTotal})`
                : isOnline
                  ? syncDiag.lastAcceptedAt
                    ? 'Synced'
                    : 'Local Saved'
                  : 'Offline';

  const content = (
    <>
      <IconComp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{compact ? compactLabel : statusText}</span>
      {!compact && lastSavedAt ? (
        <span className="hidden xl:inline font-mono text-[10px] tabular-nums opacity-80">
          · {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      ) : null}
    </>
  );

  const tooltipTitle = offlineOnly
    ? diag.lastError ||
      `100% Offline Local Persistence: ${diag.isExpoWebView ? 'Android SQLite + FileSystem + Vault' : 'IndexedDB + localStorage LKG'}`
    : syncDiag.latestActionableError ||
      diag.lastError ||
      `Persistence: localStorage + LKG${diag.isExpoWebView ? ' + Android SQLite' : ''} · Pending sync: ${syncDiag.pendingCount}`;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={tooltipTitle}
        className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] ${toneCls}`}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${toneCls}`}
    >
      {content}
    </span>
  );
};

export interface SaveStatusIndicatorProps {
  lastSavedAt: number;
  saveRevision?: number;
  isOnline: boolean;
  onOpenStorage?: () => void;
}

export const SaveStatusIndicator: React.FC<SaveStatusIndicatorProps> = ({
  lastSavedAt,
  saveRevision,
  isOnline,
  onOpenStorage,
}) => {
  const [, setTick] = useState(0);
  useEffect(() => subscribeSyncState(() => setTick((t) => t + 1)), []);

  const offlineOnly = isOfflineOnlyRuntime();
  const diag = getBridgeDiagnostics();
  const syncDiag = getSyncDiagnostics();
  const savedTime = lastSavedAt
    ? new Date(lastSavedAt).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Not saved yet';

  const acceptedTime = syncDiag.lastAcceptedAt
    ? new Date(syncDiag.lastAcceptedAt).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  const hasSyncAlert = offlineOnly
    ? Boolean(diag.lastError)
    : Boolean(diag.lastError) ||
      syncDiag.conflictCount > 0 ||
      syncDiag.rejectedCount > 0 ||
      syncDiag.retryRequiredCount > 0;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center gap-3 min-w-0">
        <div
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
            hasSyncAlert
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-emerald-200 bg-emerald-50 text-[#15803D]'
          }`}
          aria-hidden="true"
        >
          {hasSyncAlert ? (
            <AlertTriangle className="h-4 w-4" />
          ) : (
            <HardDrive className="h-4 w-4" />
          )}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0F2942]">
            <span>
              {diag.lastError
                ? 'Local Persistence Attention Required'
                : offlineOnly
                  ? diag.isExpoWebView
                    ? '100% Offline Android Container · SQLite & Vault Active'
                    : '100% Offline-Only Local Persistence Active'
                  : syncDiag.conflictCount > 0
                    ? `Sync Conflicts Requiring Resolution (${syncDiag.conflictCount})`
                    : diag.isExpoWebView
                      ? 'Offline Android Container · Local & Native Storage Active'
                      : 'Offline-First Persistence Active'}
            </span>
            <span className="font-mono text-[11px] font-medium text-slate-500 tabular-nums">
              local rev #{saveRevision || diag.currentRevision}
              {!offlineOnly && syncDiag.lastPulledServerRevision > 0
                ? ` · server rev #${syncDiag.lastPulledServerRevision}`
                : ''}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1">
              {offlineOnly ? (
                <>
                  <HardDrive className="h-3 w-3 text-[#15803D]" aria-hidden="true" />
                  100% Offline-Only Mode
                </>
              ) : isOnline ? (
                <>
                  <Wifi className="h-3 w-3 text-[#15803D]" aria-hidden="true" />
                  Online
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3 text-amber-700" aria-hidden="true" />
                  Offline (Queued Locally Until Reconnected)
                </>
              )}
            </span>
            <span>·</span>
            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
              <CheckCircle2 className="h-3 w-3 text-[#15803D]" aria-hidden="true" />
              Local saved: {savedTime}
            </span>
            <span>·</span>
            {offlineOnly ? (
              <span className="font-mono tabular-nums">
                Local SQLite + Vault Protection Active
              </span>
            ) : (
              <span className="font-mono tabular-nums">
                Sync: Queued {syncDiag.queuedCount + syncDiag.localSavedCount}
                {syncDiag.retryRequiredCount > 0 ? ` · Retry ${syncDiag.retryRequiredCount}` : ''}
                {syncDiag.conflictCount > 0 ? ` · Conflict ${syncDiag.conflictCount}` : ''}
                {syncDiag.rejectedCount > 0 ? ` · Rejected ${syncDiag.rejectedCount}` : ''}
                {acceptedTime ? ` · Server Accepted ${acceptedTime}` : ' · Not Yet Server-Synced'}
              </span>
            )}
            {diag.isExpoWebView && (
              <>
                <span>·</span>
                <span className="font-mono tabular-nums">
                  Native ACK: #{diag.lastAckRevision} · Pending Writes: {diag.pendingWrites}
                </span>
              </>
            )}
          </div>
          {(diag.lastError || (!offlineOnly && syncDiag.latestActionableError)) && (
            <div className="mt-1 text-[11px] font-medium text-red-700">
              {diag.lastError || syncDiag.latestActionableError}
            </div>
          )}
        </div>
      </div>

      {onOpenStorage && (
        <button
          type="button"
          onClick={onOpenStorage}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0F2942] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {offlineOnly ? 'Local DB & Backup →' : 'Sync Queue & Storage →'}
        </button>
      )}
    </div>
  );
};
