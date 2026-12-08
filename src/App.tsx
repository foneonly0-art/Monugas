import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from './components/shell/AppShell';
import { AuthGateScreen } from './components/AuthGateScreen';
import { I18nProvider, type SupportedLanguage } from './i18n';
import { MODULE_ROUTE_TO_CODE, type NavigationPrefillContext } from './lib/navigation';
import type {
  AnnualPlan,
  AuditEntry,
  BudgetAllocation,
  CentralAppState,
  ConfidentialityTier,
  CorrectiveAction,
  CropCalendarPlan,
  DocumentAttachmentMeta,
  DocumentDistributionRecord,
  DocumentRecord,
  GeoJSONFeatureCollection,
  HrStaffRecord,
  IndicatorRecord,
  LocationUnit,
  ModuleCode,
  MonthlyPlan,
  MonitoringRecord,
  O4Report,
  O4Template,
  OperationalRecord,
  OrganizationConfig,
  PerformanceIndicator,
  QuarterlyPlan,
  RecordVerificationStatus,
  Report,
  ReportTemplate,
  ReportingPeriod,
  RoleCode,
  RouteKey,
  SaveOperationResult,
  StandardizedReportInstance,
  StandardizedTemplate,
  StrategicPlan,
  TaskRecord,
  UserAccount,
  WeatherCacheEntry,
  WeeklyPlan,
} from './types/bqqu';
import { createInitialSeedState } from './data/seedData';
import {
  bindLocalOwnerAccount,
  cleanupOrphanAttachments,
  getLocalInstallationBinding,
  initNativeBridgeHandshake,
  loadStateDurableAsync,
  loadStateFromLocalStorage,
  postNativeBridgeMessage,
  requestNativeKeystoreRehydration,
  requestNativeLogoutCleanup,
  savePreRestoreSnapshot,
  saveStateDurableAsync,
  saveStateImmediately,
} from './lib/offlineStorage';
import {
  clearEphemeralVaultMemoryOnLock,
  createPasscodeCredential,
  getVaultKeyStatus,
  isDocumentSealed,
  isHrRecordSealed,
  isRecordSealed,
  redactPlaintextConfidentialFields,
  rotateVaultMasterKey,
  sealStateForStorage,
  unsealStateForSession,
  verifyPasscodeCredential,
} from './lib/cryptoVault';
import {
  canAccessModule,
  canAccessRoute,
  canDeleteDocumentRecord,
  canDeleteOperationalRecord,
  canDistributeDocumentRecord,
  canMutateDocumentRecord,
  canMutateIndicatorRecord,
  canMutateOperationalRecord,
  canMutateStandardizedReport,
  canMutateTaskRecord,
  canPerformPlanningAction,
  canPerformReportingAction,
  canReadConfidential,
  canTransitionIndicatorRecord,
  canTransitionOperationalRecord,
  canTransitionPlanStatus,
  canTransitionReportStatus,
  canTransitionTask,
  getRoleProfile,
  hasPlanningReportingPermission,
  isWithinUserScope,
} from './lib/permissions';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  buildEscalationNotificationPayload,
  buildWorkflowNotificationPayload,
  classifyWorkflowActionName,
  type WorkflowEntityKind,
} from './lib/workflowEngine';
import { checkDuplicateSubmissionConflict, evaluateReportIntegrity } from './lib/standardizedCalculations';
import { checkReportingPeriodSubmissionWindow, APPROVED_CANONICAL_ACTIVITIES } from './lib/reportingEngine';
import { HomeScreen } from './components/HomeScreen';
import { DashboardView } from './components/DashboardView';
import { ActivityViews } from './components/ActivityViews';
import { AgToolsView, MeIndicatorsView } from './components/MeAndAgTools';
import { DocumentManagerView } from './components/DocumentManagerView';
import {
  HrManagementView,
  LocationAdministrationView,
} from './components/PlanningHrLocationsReports';
import { PlanningManagementWorkspace } from './components/PlanningManagementWorkspace';
import { StandardizedReportingWorkspace } from './components/StandardizedReportingWorkspace';
import { ApprovalsWorkspace } from './components/ApprovalsWorkspace';
import { GovernanceAndCommandCentre } from './components/GovernanceAndCommandCentre';
import { InlineAlert, Button, LiveAnnouncementRegion } from './components/ui';
import {
  appendLocalEscalationRecord,
  createLocalDelegation,
  issueLocalUserRoleGrant,
  publishLocalConfigurationVersion,
  reconcileAllPendingProposedRoles,
  reconcileLocalProposedRole,
  resolveLocalInstitutionalDecision,
  revokeLocalDelegation,
  revokeLocalUserRoleGrant,
  rollbackLocalConfigurationVersion,
  validateLocalDelegationForEntity,
  verifyAllPendingLocationUnits,
  verifyOrUpdateLocalLocationUnit,
} from './lib/localOfflineService';
import type {
  ConfigurationVersionSnapshot,
  ScopeType,
  UserRoleGrantRecord,
} from './lib/institutionalConfig';
import type {
  InstitutionalDecisionEntry,
  RoleReconciliationEntry,
} from './data/approvedBaseline/referenceRegisters';
import {
  clearSyncMemoryOnLogout,
  commitEntityAndSyncMutationDurable,
  enqueueAttachmentUploadDurable,
  enqueueSyncMutationDurable,
  hydrateSyncEngineFromIndexedDb,
  readSyncQueueV2,
  recoverInterruptedSyncItems,
  restoreSyncQueueFromNativeSnapshot,
} from './lib/syncEngine';
import type { OfflineSyncMutation } from './lib/apiContracts';

export type { SaveOperationResult };

const IDLE_LOCK_MS = 15 * 60 * 1000;

function generateShortRandomId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const arr = new Uint8Array(4);
    globalThis.crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Date.now().toString(36);
}

function hasUnsealedConfidentialData(candidate: CentralAppState): boolean {
  const hasUnsealedM15Rec = candidate.records.some(
    (r) => (r.module === 'M15' || r.confidentiality === 'CONFIDENTIAL_M15') && !isRecordSealed(r)
  );
  const hasUnsealedM15Doc = candidate.documents.some(
    (d) => (d.module === 'M15' || d.confidentiality === 'CONFIDENTIAL_M15') && !isDocumentSealed(d)
  );
  const hasUnsealedHr = candidate.hrStaff.some((s) => !isHrRecordSealed(s));
  const missingVaults =
    !candidate.encryptedVaults?.m15CasesCipher ||
    !candidate.encryptedVaults?.m15DocsCipher ||
    !candidate.encryptedVaults?.hrRecordsCipher;
  return hasUnsealedM15Rec || hasUnsealedM15Doc || hasUnsealedHr || missingVaults;
}

function scrubUnauthorizedSessionFields(
  candidate: CentralAppState,
  user: UserAccount | null
): CentralAppState {
  if (!user) {
    return redactPlaintextConfidentialFields(candidate);
  }
  const profile = getRoleProfile(user.roleCode);
  if (profile.canAccessM15Confidential && profile.canAccessHrPii) {
    return candidate;
  }
  const m15Redacted = profile.canAccessM15Confidential
    ? null
    : redactPlaintextConfidentialFields({ ...candidate, hrStaff: [] });
  const hrRedacted = profile.canAccessHrPii
    ? null
    : redactPlaintextConfidentialFields({ ...candidate, records: [], documents: [] });
  return {
    ...candidate,
    records: m15Redacted ? m15Redacted.records : candidate.records,
    documents: m15Redacted ? m15Redacted.documents : candidate.documents,
    hrStaff: hrRedacted ? hrRedacted.hrStaff : candidate.hrStaff,
  };
}

export function processSpaNavBackMessage(
  rawData: unknown,
  ctx: {
    route: RouteKey;
    navHistoryLength: number;
    onGoBack: () => void;
    onReturnHome: () => void;
    postAck?: (payload: { type: 'BQQU_NAV_BACK_ACK'; handled: boolean }) => void;
  }
): boolean {
  try {
    const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
    if (!parsed || typeof parsed !== 'object') return false;
    const msg = parsed as { type?: string };
    if (msg.type !== 'BQQU_NAV_BACK') return false;

    let handled = false;
    if (ctx.navHistoryLength > 0) {
      ctx.onGoBack();
      handled = true;
    } else if (ctx.route !== 'home') {
      ctx.onReturnHome();
      handled = true;
    }
    const ack = { type: 'BQQU_NAV_BACK_ACK' as const, handled };
    if (ctx.postAck) {
      ctx.postAck(ack);
    } else {
      postNativeBridgeMessage(ack);
    }
    return handled;
  } catch {
    return false;
  }
}

export default function App() {
  const seed = useMemo(() => createInitialSeedState(), []);
  const initialLoaded = useMemo(() => loadStateFromLocalStorage(seed), [seed]);
  const bootUnsealedRef = useRef<CentralAppState | null>(
    hasUnsealedConfidentialData(initialLoaded) ? initialLoaded : null
  );

  const [state, setState] = useState<CentralAppState>(() =>
    redactPlaintextConfidentialFields(initialLoaded)
  );
  const stateRef = useRef<CentralAppState>(state);
  stateRef.current = state;

  // Offline session authentication gate (DEF-01): starts locked on every launch
  const [authenticatedUserId, setAuthenticatedUserId] = useState<string | null>(null);
  const authenticatedUserIdRef = useRef<string | null>(null);
  authenticatedUserIdRef.current = authenticatedUserId;
  const [authLockReason, setAuthLockReason] = useState<string | null>(null);
  const [accessViolation, setAccessViolation] = useState<string | null>(null);
  const [persistenceFailure, setPersistenceFailure] = useState<{
    message: string;
    errorCode?: string;
    retryFn?: () => Promise<SaveOperationResult>;
  } | null>(null);

  const [route, setRoute] = useState<RouteKey>('home');
  const [subTab, setSubTab] = useState<string | undefined>(undefined);
  const [navPrefillContext, setNavPrefillContext] = useState<NavigationPrefillContext | undefined>(
    undefined
  );
  const [liveAnnouncement, setLiveAnnouncement] = useState<string | null>(null);
  const [navHistory, setNavHistory] = useState<Array<{ route: RouteKey; subTab?: string }>>([]);
  const routeRef = useRef<RouteKey>(route);
  routeRef.current = route;
  const navHistoryLenRef = useRef<number>(navHistory.length);
  navHistoryLenRef.current = navHistory.length;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const activeLanguage: SupportedLanguage = state.preferences.preferredLanguage || 'en';
  const textScale: 'standard' | 'large' = state.preferences.textScale || 'standard';
  const highContrast = Boolean(state.preferences.highContrast);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.classList.toggle('bqqu-a11y-large-text', textScale === 'large');
    root.classList.toggle('bqqu-a11y-high-contrast', highContrast);
  }, [textScale, highContrast]);

  const sealQueueRef = useRef<Promise<void>>(Promise.resolve());

  const authenticatedUser = useMemo<UserAccount | null>(
    () =>
      authenticatedUserId
        ? state.users.find((u) => u.id === authenticatedUserId && u.active) || null
        : null,
    [state.users, authenticatedUserId]
  );

  const currentUser = useMemo<UserAccount>(
    () =>
      authenticatedUser ||
      state.users.find((u) => u.id === state.currentUserId && u.active) ||
      state.users[0],
    [authenticatedUser, state.users, state.currentUserId]
  );

  const mergeEncryptedVaultsIntoState = useCallback(
    (sealed: CentralAppState) => {
      const current = stateRef.current;
      const payloadByRecId = new Map(sealed.records.map((r) => [r.id, r.encryptedPayload]));
      const payloadByDocId = new Map(sealed.documents.map((d) => [d.id, d.encryptedPayload]));
      const merged: CentralAppState = {
        ...current,
        records: current.records.map((r) =>
          payloadByRecId.has(r.id) ? { ...r, encryptedPayload: payloadByRecId.get(r.id) } : r
        ),
        documents: current.documents.map((d) =>
          payloadByDocId.has(d.id) ? { ...d, encryptedPayload: payloadByDocId.get(d.id) } : d
        ),
        encryptedVaults: sealed.encryptedVaults,
      };
      const authUsr = authenticatedUserIdRef.current
        ? merged.users.find((u) => u.id === authenticatedUserIdRef.current && u.active) || null
        : null;
      const scrubbed = scrubUnauthorizedSessionFields(merged, authUsr);
      const saved = saveStateImmediately(scrubbed);
      const committed: CentralAppState = {
        ...scrubbed,
        saveRevision: saved.revision,
        lastAckRevision: saved.stampedState.lastAckRevision,
        lastSavedAt: saved.stampedState.lastSavedAt,
      };
      stateRef.current = committed;
      setState(committed);
    },
    []
  );

  const queueVaultSeal = useCallback(
    (sourceCandidate?: CentralAppState) => {
      sealQueueRef.current = sealQueueRef.current
        .then(async () => {
          const target = sourceCandidate || stateRef.current;
          const sealed = await sealStateForStorage(target);
          mergeEncryptedVaultsIntoState(sealed);
        })
        .catch(() => {
          // Non-fatal in runtimes without WebCrypto SubtleCrypto
        });
    },
    [mergeEncryptedVaultsIntoState]
  );

  // Hydrate IndexedDB state/queue & recover any sync items interrupted by app crash/kill on mount
  useEffect(() => {
    recoverInterruptedSyncItems();
    void hydrateSyncEngineFromIndexedDb();
    void loadStateDurableAsync(seed).then((idbRestored) => {
      if ((idbRestored.saveRevision || 0) > (stateRef.current.saveRevision || 0)) {
        const activeUsr = authenticatedUserIdRef.current
          ? idbRestored.users.find((u) => u.id === authenticatedUserIdRef.current && u.active) || null
          : null;
        const safeMem = scrubUnauthorizedSessionFields(idbRestored, activeUsr);
        stateRef.current = safeMem;
        setState(safeMem);
      }
    });
    if (bootUnsealedRef.current) {
      const candidate = bootUnsealedRef.current;
      bootUnsealedRef.current = null;
      queueVaultSeal(candidate);
    }
  }, [queueVaultSeal, seed]);

  // Persist immediately to BQQU_SMART_STATE (redacted on disk) while preserving authorized in-memory fields
  const commitState = useCallback((updater: (prev: CentralAppState) => CentralAppState): SaveOperationResult => {
    const rawNext = updater(stateRef.current);
    const activeUsr = authenticatedUserIdRef.current
      ? rawNext.users.find((u) => u.id === authenticatedUserIdRef.current && u.active) || null
      : null;
    const safeMemNext = scrubUnauthorizedSessionFields(rawNext, activeUsr);
    const saved = saveStateImmediately(safeMemNext);
    if (!saved.ok) {
      const msg = saved.error || 'Failed to persist local application state.';
      setPersistenceFailure({ message: msg });
      return { ok: false, error: msg };
    }
    const committed: CentralAppState = {
      ...safeMemNext,
      saveRevision: saved.revision,
      lastAckRevision: saved.stampedState.lastAckRevision,
      lastSavedAt: saved.stampedState.lastSavedAt,
    };
    stateRef.current = committed;
    setState(committed);
    return { ok: true };
  }, []);

  // Listen for native Expo AsyncStorage restoration & ACK handshake
  useEffect(() => {
    return initNativeBridgeHandshake(
      (restored) => {
        if (hasUnsealedConfidentialData(restored)) {
          bootUnsealedRef.current = restored;
          queueVaultSeal(restored);
        }
        const activeId = authenticatedUserIdRef.current;
        const activeUsr = activeId
          ? restored.users.find((u) => u.id === activeId && u.active) || null
          : null;
        if (!activeUsr) {
          if (activeId) {
            setAuthenticatedUserId(null);
            setAuthLockReason('Session locked after native storage synchronization.');
          }
          const redacted = redactPlaintextConfidentialFields(restored);
          stateRef.current = redacted;
          setState(redacted);
          return;
        }
        const prof = getRoleProfile(activeUsr.roleCode);
        unsealStateForSession(restored, prof.canAccessM15Confidential, prof.canAccessHrPii)
          .then((hydrated) => {
            stateRef.current = hydrated;
            setState(hydrated);
          })
          .catch(() => {
            const redacted = redactPlaintextConfidentialFields(restored);
            stateRef.current = redacted;
            setState(redacted);
          });
      },
      seed,
      () => stateRef.current,
      (nativeQueue) => {
        void restoreSyncQueueFromNativeSnapshot(nativeQueue);
      }
    );
  }, [queueVaultSeal, seed]);

  const appendAuditForUser = (
    prev: CentralAppState,
    actor: UserAccount,
    entry: Omit<AuditEntry, 'id' | 'timestamp' | 'userId' | 'userName' | 'roleCode'>
  ): AuditEntry[] => {
    const newEntry: AuditEntry = {
      id: `aud-${Date.now()}-${generateShortRandomId()}`,
      timestamp: Date.now(),
      userId: actor.id,
      userName: actor.name,
      roleCode: actor.roleCode,
      ...entry,
    };
    return [newEntry, ...prev.auditLog].slice(0, 500);
  };

  const appendAudit = (
    prev: CentralAppState,
    entry: Omit<AuditEntry, 'id' | 'timestamp' | 'userId' | 'userName' | 'roleCode'>
  ): AuditEntry[] => appendAuditForUser(prev, currentUser, entry);

  const rejectAction = useCallback(
    (
      actionLabel: string,
      reason: string,
      entityType: AuditEntry['entityType'],
      entityId: string,
      confidentiality: ConfidentialityTier = 'PUBLIC_INTERNAL'
    ) => {
      setAccessViolation(reason);
      commitState((prev) => ({
        ...prev,
        auditLog: appendAuditForUser(prev, currentUser, {
          action: `PERMISSION_DENIED_${actionLabel}`,
          entityType,
          entityId,
          confidentiality,
          summary: `Blocked ${actionLabel}: ${reason}`,
        }),
      }));
    },
    [commitState, currentUser]
  );

  const commitAndQueueMutationDurable = useCallback(
    async (params: {
      updater: (prev: CentralAppState) => CentralAppState;
      entityType: OfflineSyncMutation['entityType'];
      operation: OfflineSyncMutation['operation'];
      entityId: string;
      payload: Record<string, unknown>;
      baseVersion?: number;
      baseUpdatedAt?: number;
      dependsOnMutationId?: string;
      confidential?: boolean;
    }): Promise<SaveOperationResult & { clientMutationId?: string }> => {
      const executeAttempt = async (): Promise<SaveOperationResult & { clientMutationId?: string }> => {
        const rawNext = params.updater(stateRef.current);
        const activeUsr = authenticatedUserIdRef.current
          ? rawNext.users.find((u) => u.id === authenticatedUserIdRef.current && u.active) || null
          : null;
        const safeMemNext = scrubUnauthorizedSessionFields(rawNext, activeUsr);

        const durableRes = await commitEntityAndSyncMutationDurable({
          nextState: safeMemNext,
          entityType: params.entityType,
          operation: params.operation,
          entityId: params.entityId,
          payload: params.payload,
          baseVersion: params.baseVersion,
          baseUpdatedAt: params.baseUpdatedAt,
          dependsOnMutationId: params.dependsOnMutationId,
          confidential: params.confidential,
        });

        if (!durableRes.ok || !durableRes.durableConfirmed || !durableRes.data) {
          const msg =
            durableRes.errorMessage ||
            'Offline persistence failed. Your changes were NOT saved to durable storage and your draft has been preserved.';
          setPersistenceFailure({
            message: msg,
            errorCode: durableRes.errorCode,
            retryFn: executeAttempt,
          });
          return { ok: false, error: msg, errorCode: durableRes.errorCode };
        }

        const committed: CentralAppState = {
          ...safeMemNext,
          saveRevision: durableRes.data.revision,
          lastAckRevision: durableRes.data.stampedState.lastAckRevision,
          lastSavedAt: durableRes.data.stampedState.lastSavedAt,
        };
        stateRef.current = committed;
        setState(committed);
        setPersistenceFailure(null);
        return { ok: true, clientMutationId: durableRes.data.entry.clientMutationId };
      };
      return executeAttempt();
    },
    []
  );

  const handleAttachmentSaved = useCallback(
    async (doc: DocumentRecord, meta: DocumentAttachmentMeta): Promise<SaveOperationResult> => {
      const parentDocMut = readSyncQueueV2().find(
        (e) =>
          e.entityType === 'DOCUMENT' &&
          e.entityId === doc.id &&
          e.status !== 'ACCEPTED' &&
          e.status !== 'REJECTED'
      );
      const qRes = await enqueueAttachmentUploadDurable(
        {
          id: meta.id,
          entityType: 'DOCUMENT',
          entityId: doc.id,
          module: doc.module,
          locationId: doc.locationId,
          fileName: meta.fileName,
          mimeType: meta.mimeType,
          sizeBytes: meta.sizeBytes,
          checksum: meta.checksum,
          confidentiality: doc.confidentiality,
          source: meta.source,
        },
        parentDocMut?.clientMutationId
      );
      if (!qRes.ok) {
        const msg = qRes.errorMessage || 'Failed to persist attachment ledger entry locally.';
        setPersistenceFailure({ message: msg, errorCode: qRes.errorCode });
        return { ok: false, error: msg, errorCode: qRes.errorCode };
      }
      setPersistenceFailure(null);
      return { ok: true };
    },
    []
  );

  // ---------- Authentication & Session Lifecycle (100% Offline Local PBKDF2-SHA256) ----------

  const handleLockSession = useCallback(
    (reason?: string) => {
      const lockingUser = stateRef.current.users.find(
        (u) => u.id === authenticatedUserIdRef.current
      );
      clearEphemeralVaultMemoryOnLock();
      clearSyncMemoryOnLogout();
      void requestNativeLogoutCleanup();
      setAuthenticatedUserId(null);
      setAuthLockReason(reason || 'Session locked by operator.');
      setAccessViolation(null);
      setMobileMenuOpen(false);
      setRoute('home');
      setSubTab(undefined);
      setNavHistory([]);
      commitState((prev) => {
        const redacted = redactPlaintextConfidentialFields(prev);
        return {
          ...redacted,
          auditLog: lockingUser
            ? appendAuditForUser(redacted, lockingUser, {
                action: 'AUTH_SESSION_LOCKED',
                entityType: 'USER',
                entityId: lockingUser.id,
                confidentiality: 'PUBLIC_INTERNAL',
                summary: reason || `Locked session for ${lockingUser.name}.`,
              })
            : redacted.auditLog,
        };
      });
    },
    [commitState]
  );

  // 15-minute idle session auto-lock
  useEffect(() => {
    if (!authenticatedUserId) return;
    let timer = setTimeout(() => {
      handleLockSession('Session locked after 15 minutes of inactivity.');
    }, IDLE_LOCK_MS);
    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        handleLockSession('Session locked after 15 minutes of inactivity.');
      }, IDLE_LOCK_MS);
    };
    window.addEventListener('pointerdown', resetTimer);
    window.addEventListener('keydown', resetTimer);
    window.addEventListener('touchstart', resetTimer);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', resetTimer);
      window.removeEventListener('keydown', resetTimer);
      window.removeEventListener('touchstart', resetTimer);
    };
  }, [authenticatedUserId, handleLockSession]);

  const finalizeUnlockForUser = useCallback(async (user: UserAccount, auditAction: string) => {
    if (getVaultKeyStatus().backing !== 'ANDROID_KEYSTORE_SECURESTORE') {
      await requestNativeKeystoreRehydration();
    }
    if (bootUnsealedRef.current) {
      const pending = bootUnsealedRef.current;
      bootUnsealedRef.current = null;
      try {
        const sealed = await sealStateForStorage(pending);
        mergeEncryptedVaultsIntoState(sealed);
      } catch {
        // Ignore if crypto unavailable
      }
    } else {
      await sealQueueRef.current;
    }

    const prof = getRoleProfile(user.roleCode);
    const now = Date.now();
    let baseState: CentralAppState = {
      ...stateRef.current,
      currentUserId: user.id,
      users: stateRef.current.users.map((u) =>
        u.id === user.id ? { ...u, lastActiveAt: now } : u
      ),
      auditLog: appendAuditForUser(stateRef.current, user, {
        action: auditAction,
        entityType: 'USER',
        entityId: user.id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `Authenticated local session for ${user.name} (${user.roleCode}).`,
      }),
    };

    try {
      baseState = await unsealStateForSession(
        baseState,
        prof.canAccessM15Confidential,
        prof.canAccessHrPii
      );
    } catch {
      baseState = scrubUnauthorizedSessionFields(baseState, user);
    }

    const saved = saveStateImmediately(baseState);
    const finalMem: CentralAppState = {
      ...baseState,
      saveRevision: saved.revision,
      lastAckRevision: saved.stampedState.lastAckRevision,
      lastSavedAt: saved.stampedState.lastSavedAt,
    };
    stateRef.current = finalMem;
    setState(finalMem);
    setAuthenticatedUserId(user.id);
    setAuthLockReason(null);
    setAccessViolation(null);
    setRoute('home');
    setSubTab(undefined);
    setNavHistory([]);
  }, [mergeEncryptedVaultsIntoState]);

  const handleAuthenticate = useCallback(
    async (userId: string, passcode: string): Promise<{ ok: boolean; error?: string }> => {
      const binding = getLocalInstallationBinding();
      if (binding.ownerUserId && binding.ownerUserId !== userId) {
        return {
          ok: false,
          error: 'This offline installation is bound to a single local owner account.',
        };
      }
      const target = stateRef.current.users.find((u) => u.id === userId && u.active);
      if (!target) {
        return { ok: false, error: 'Account is inactive or not recognized.' };
      }
      if (!target.passcodeHash || !target.passcodeSalt) {
        return { ok: false, error: 'Account is inactive or has no passcode provisioned.' };
      }
      const valid = await verifyPasscodeCredential(
        passcode,
        target.passcodeHash,
        target.passcodeSalt
      );
      if (!valid) {
        commitState((prev) => ({
          ...prev,
          auditLog: appendAuditForUser(prev, target, {
            action: 'AUTH_LOGIN_FAILED',
            entityType: 'USER',
            entityId: target.id,
            confidentiality: 'PUBLIC_INTERNAL',
            summary: `Failed local passcode sign-in attempt for ${target.name}.`,
          }),
        }));
        return { ok: false, error: 'Invalid operator passcode.' };
      }

      if (!binding.ownerUserId) {
        const bindRes = await bindLocalOwnerAccount(target.id);
        if (!bindRes.ok) {
          return { ok: false, error: bindRes.error || 'Failed to bind local owner account.' };
        }
      }

      await finalizeUnlockForUser(target, 'AUTH_LOGIN_SUCCESS');
      return { ok: true };
    },
    [commitState, finalizeUnlockForUser]
  );

  const handleClaimFirstRunAccount = useCallback(
    async (userId: string, passcode: string): Promise<{ ok: boolean; error?: string }> => {
      const hasConfiguredLocal = stateRef.current.users.some(
        (u) => u.active && Boolean(u.passcodeHash && u.passcodeSalt)
      );
      if (hasConfiguredLocal) {
        return { ok: false, error: 'A local owner passcode is already configured on this device.' };
      }

      const target = stateRef.current.users.find((u) => u.id === userId && u.active);
      if (!target) {
        return { ok: false, error: 'Selected local owner account is not active.' };
      }

      const bindRes = await bindLocalOwnerAccount(target.id);
      if (!bindRes.ok) {
        return { ok: false, error: bindRes.error || 'Device installation binding failed.' };
      }

      const cred = await createPasscodeCredential(passcode);
      const updatedUser: UserAccount = {
        ...target,
        active: true,
        passcodeHash: cred.hash,
        passcodeSalt: cred.salt,
        passcodeUpdatedAt: Date.now(),
      };
      // Enforce single active local owner while preserving all historical user rows for FK & audit provenance
      commitState((prev) => ({
        ...prev,
        users: prev.users.map((u) =>
          u.id === updatedUser.id ? updatedUser : { ...u, active: false }
        ),
      }));
      await finalizeUnlockForUser(updatedUser, 'AUTH_FIRST_RUN_CLAIM');
      return { ok: true };
    },
    [commitState, finalizeUnlockForUser]
  );

  // ---------- Navigation ----------

  const navigate = useCallback(
    (nextRoute: RouteKey, nextSubTab?: string, context?: NavigationPrefillContext) => {
      const targetRoute = canAccessRoute(currentUser, nextRoute) ? nextRoute : 'home';
      const targetSub = targetRoute === nextRoute ? nextSubTab : undefined;
      if (targetRoute !== route || targetSub !== subTab) {
        setNavHistory((prev) => [...prev.slice(-24), { route, subTab }]);
      }
      if (context) {
        setNavPrefillContext((prev) => ({ ...prev, ...context }));
      }
      setRoute(targetRoute);
      setSubTab(targetSub);
      setMobileMenuOpen(false);
      setLiveAnnouncement(`Navigated to ${targetRoute}${targetSub ? ` (${targetSub})` : ''}.`);
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [currentUser, route, subTab]
  );

  const handleGoBack = useCallback(() => {
    setNavHistory((prev) => {
      if (prev.length === 0) return prev;
      const copy = [...prev];
      const previous = copy.pop()!;
      const safeRoute = canAccessRoute(currentUser, previous.route) ? previous.route : 'home';
      setRoute(safeRoute);
      setSubTab(safeRoute === previous.route ? previous.subTab : undefined);
      setMobileMenuOpen(false);
      return copy;
    });
  }, [currentUser]);

  useEffect(() => {
    if (!canAccessRoute(currentUser, route)) {
      setRoute('home');
      setSubTab(undefined);
    }
  }, [currentUser, route]);

  useEffect(() => {
    if (!authenticatedUser) {
      postNativeBridgeMessage({
        type: 'BQQU_NAV_STATE',
        canGoBack: false,
        route: 'auth_gate',
      });
      return;
    }
    postNativeBridgeMessage({
      type: 'BQQU_NAV_STATE',
      canGoBack: navHistory.length > 0 || route !== 'home',
      route,
      subTab: subTab || null,
    });
  }, [authenticatedUser, navHistory.length, route, subTab]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!authenticatedUserIdRef.current) return;
      processSpaNavBackMessage(event.data, {
        route: routeRef.current,
        navHistoryLength: navHistoryLenRef.current,
        onGoBack: handleGoBack,
        onReturnHome: () => {
          setRoute('home');
          setSubTab(undefined);
          setMobileMenuOpen(false);
        },
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [handleGoBack]);

  // ---------- Domain Mutation Handlers (DEF-04 Enforced) ----------

  const requireAuthenticated = (): UserAccount | null => {
    if (!authenticatedUser) {
      setAuthLockReason('Please authenticate to continue.');
      return null;
    }
    return authenticatedUser;
  };

  const handleSaveRecord = async (rec: OperationalRecord, isNew: boolean): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to save operational records.' };
    const prevState = stateRef.current;
    const normalizedRec: OperationalRecord =
      rec.module === 'M15' ? { ...rec, confidentiality: 'CONFIDENTIAL_M15' } : rec;
    const existing = prevState.records.find((r) => r.id === normalizedRec.id);
    const guard = canMutateOperationalRecord(
      actor,
      normalizedRec,
      isNew,
      existing,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Record mutation denied.';
      rejectAction(
        isNew ? `CREATE_${normalizedRec.module}` : `UPDATE_${normalizedRec.module}`,
        msg,
        'RECORD',
        normalizedRec.id,
        normalizedRec.confidentiality
      );
      return { ok: false, error: msg };
    }
    const res = await commitAndQueueMutationDurable({
      updater: (prev) => ({
        ...prev,
        records: isNew
          ? [normalizedRec, ...prev.records]
          : prev.records.map((r) => (r.id === normalizedRec.id ? normalizedRec : r)),
        auditLog: appendAudit(prev, {
          action: isNew ? `CREATE_${normalizedRec.module}` : `UPDATE_${normalizedRec.module}`,
          entityType: 'RECORD',
          entityId: normalizedRec.id,
          confidentiality: normalizedRec.confidentiality,
          summary: `${isNew ? 'Created' : 'Updated'} ${normalizedRec.referenceCode} (${normalizedRec.module === 'M15' ? 'Confidential M15 Case' : normalizedRec.title}).`,
        }),
      }),
      entityType: 'RECORD',
      operation: 'UPSERT',
      entityId: normalizedRec.id,
      payload: normalizedRec as unknown as Record<string, unknown>,
      baseUpdatedAt: existing?.updatedAt,
      confidential: normalizedRec.module === 'M15' || normalizedRec.confidentiality === 'CONFIDENTIAL_M15',
    });
    if (res.ok && (normalizedRec.module === 'M15' || normalizedRec.confidentiality === 'CONFIDENTIAL_M15')) {
      queueVaultSeal();
    }
    return res;
  };

  const handleDeleteRecord = async (recordId: string): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to delete operational records.' };
    const prevState = stateRef.current;
    const target = prevState.records.find((r) => r.id === recordId);
    if (!target) return { ok: false, error: 'Record not found.' };
    const guard = canDeleteOperationalRecord(
      actor,
      target,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Delete record denied.';
      rejectAction(
        `DELETE_${target.module}`,
        msg,
        'RECORD',
        recordId,
        target.confidentiality
      );
      return { ok: false, error: msg };
    }
    const res = await commitAndQueueMutationDurable({
      updater: (prev) => ({
        ...prev,
        records: prev.records.filter((r) => r.id !== recordId),
        auditLog: appendAudit(prev, {
          action: `DELETE_${target.module}`,
          entityType: 'RECORD',
          entityId: recordId,
          confidentiality: target.confidentiality,
          summary: `Deleted record ${target.referenceCode}.`,
        }),
      }),
      entityType: 'RECORD',
      operation: 'DELETE',
      entityId: recordId,
      payload: { id: recordId, module: target.module, confidentiality: target.confidentiality, deletedAt: Date.now() },
      baseUpdatedAt: target.updatedAt,
      confidential: target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15',
    });
    if (res.ok && (target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15')) {
      queueVaultSeal();
    }
    return res;
  };

  const handleTransitionRecord = async (
    recordId: string,
    nextStatus: RecordVerificationStatus,
    reason?: string
  ): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to transition record status.' };
    const prevState = stateRef.current;
    const target = prevState.records.find((r) => r.id === recordId);
    if (!target) return { ok: false, error: 'Record not found.' };
    const guard = canTransitionOperationalRecord(
      actor,
      target,
      nextStatus,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Record transition denied.';
      rejectAction(
        `TRANSITION_${target.module}_${nextStatus}`,
        msg,
        'RECORD',
        recordId,
        target.confidentiality
      );
      return { ok: false, error: msg };
    }
    const res = await commitAndQueueMutationDurable({
      updater: (prev) => {
        const latestTarget = prev.records.find((r) => r.id === recordId);
        if (!latestTarget) return prev;
        const updated: OperationalRecord = {
          ...latestTarget,
          status: nextStatus,
          verifiedByUserId: nextStatus === 'VERIFIED' ? actor.id : latestTarget.verifiedByUserId,
          approvedByUserId: nextStatus === 'APPROVED' ? actor.id : latestTarget.approvedByUserId,
          returnReason:
            nextStatus === 'RETURNED' || nextStatus === 'REJECTED' ? reason : latestTarget.returnReason,
          updatedAt: Date.now(),
        };
        const wfAlert = buildWorkflowNotificationPayload({
          actor,
          entityKind: latestTarget.module === 'M15' ? 'M15_CASE' : 'RECORD',
          entityId: recordId,
          entityCode: latestTarget.referenceCode,
          entityTitle: latestTarget.title,
          module: latestTarget.module,
          confidentiality: latestTarget.confidentiality,
          fromStatus: latestTarget.status,
          toStatus: nextStatus,
          comment: reason,
          targetRoute: 'approvals',
        });
        return {
          ...prev,
          records: prev.records.map((r) => (r.id === recordId ? updated : r)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: `TRANSITION_${latestTarget.module}_${nextStatus}`,
            entityType: 'RECORD',
            entityId: recordId,
            confidentiality: latestTarget.confidentiality,
            previousState: latestTarget.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(latestTarget.status, nextStatus),
            justification: reason,
            workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
            workflowVersion: ACTIVE_WORKFLOW_VERSION,
            summary: `${latestTarget.referenceCode} transitioned from ${latestTarget.status} to ${nextStatus}.`,
          }),
        };
      },
      entityType: 'RECORD',
      operation: 'TRANSITION',
      entityId: recordId,
      payload: { status: nextStatus, reason },
      baseUpdatedAt: target.updatedAt,
      confidential: target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15',
    });
    if (res.ok && (target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15')) {
      queueVaultSeal();
    }
    return res;
  };

  const handleCreateLinkedDocument = (rec: OperationalRecord) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const profile = getRoleProfile(actor.roleCode);
    if (
      !profile.canCreateOperational ||
      !canAccessModule(actor, rec.module) ||
      !isWithinUserScope(actor, rec.locationId, prevState.locations, prevState.config.enforceStrictLocationScope)
    ) {
      rejectAction(
        'CREATE_LINKED_DOCUMENT',
        'Insufficient permission or geographic scope to create linked dossier.',
        'DOCUMENT',
        rec.id,
        rec.confidentiality
      );
      return;
    }
    const now = Date.now();
    const doc: DocumentRecord = {
      id: `doc-lnk-${now}`,
      docCode: `BQQU-${rec.module}-${String(now).slice(-4)}`,
      title: `Dossier: ${rec.title}`,
      summary: rec.summary || `Linked documentation for ${rec.referenceCode}`,
      templateType:
        rec.module === 'M06'
          ? 'IPC_MEMO'
          : rec.module === 'M15'
            ? 'GRIEVANCE_CASE'
            : rec.module === 'M04'
              ? 'STOCK_DISPATCH'
              : 'FIELD_REPORT',
      module: rec.module,
      locationId: rec.locationId,
      reportingPeriod: rec.reportingPeriod,
      confidentiality: rec.module === 'M15' ? 'CONFIDENTIAL_M15' : rec.confidentiality,
      status: 'DRAFT',
      content: `LINKED RECORD: ${rec.referenceCode}\nMODULE: ${rec.module}\nSUMMARY: ${rec.summary}`,
      linkedRecordId: rec.id,
      currentVersion: 1,
      versions: [
        {
          versionNumber: 1,
          savedAt: now,
          savedByUserId: actor.id,
          changeNote: `Created from ${rec.referenceCode}`,
          title: `Dossier: ${rec.title}`,
          summary: rec.summary,
          content: `LINKED RECORD: ${rec.referenceCode}\nMODULE: ${rec.module}\nSUMMARY: ${rec.summary}`,
        },
      ],
      attachments: [],
      recipients: [],
      organizationUnitId: prevState.config.organizationUnitId,
      createdByUserId: actor.id,
      createdAt: now,
      updatedAt: now,
    };
    commitState((prev) => ({
      ...prev,
      documents: [doc, ...prev.documents],
      auditLog: appendAudit(prev, {
        action: 'CREATE_LINKED_DOCUMENT',
        entityType: 'DOCUMENT',
        entityId: doc.id,
        confidentiality: doc.confidentiality,
        summary: `Created linked document ${doc.docCode} for ${rec.referenceCode}.`,
      }),
    }));
    if (doc.module === 'M15' || doc.confidentiality === 'CONFIDENTIAL_M15') {
      queueVaultSeal();
    }
    navigate('documents');
  };

  const handleSaveIndicator = async (ind: IndicatorRecord, isNew: boolean): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to save indicators.' };
    const prevState = stateRef.current;
    const guard = canMutateIndicatorRecord(
      actor,
      ind,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Indicator save denied.';
      rejectAction('SAVE_INDICATOR', msg, 'INDICATOR', ind.id);
      return { ok: false, error: msg };
    }
    const existingInd = prevState.indicators.find((i) => i.id === ind.id);
    return commitAndQueueMutationDurable({
      updater: (prev) => ({
        ...prev,
        indicators: isNew
          ? [ind, ...prev.indicators]
          : prev.indicators.map((i) => (i.id === ind.id ? ind : i)),
        auditLog: appendAudit(prev, {
          action: isNew ? 'CREATE_INDICATOR' : 'UPDATE_INDICATOR',
          entityType: 'INDICATOR',
          entityId: ind.id,
          confidentiality: 'PUBLIC_INTERNAL',
          summary: `${isNew ? 'Defined' : 'Updated'} indicator ${ind.code}.`,
        }),
      }),
      entityType: 'INDICATOR',
      operation: 'UPSERT',
      entityId: ind.id,
      payload: ind as unknown as Record<string, unknown>,
      baseUpdatedAt: existingInd?.updatedAt,
    });
  };

  const handleTransitionIndicator = async (
    id: string,
    nextStatus: RecordVerificationStatus,
    reason?: string
  ): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to transition indicators.' };
    const prevState = stateRef.current;
    const target = prevState.indicators.find((i) => i.id === id);
    if (!target) return { ok: false, error: 'Indicator not found.' };
    const guard = canTransitionIndicatorRecord(
      actor,
      target,
      nextStatus,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Indicator transition denied.';
      rejectAction(
        `INDICATOR_${nextStatus}`,
        msg,
        'INDICATOR',
        id
      );
      return { ok: false, error: msg };
    }
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = buildWorkflowNotificationPayload({
          actor,
          entityKind: 'INDICATOR',
          entityId: id,
          entityCode: target.code,
          entityTitle: target.name,
          module: target.module,
          confidentiality: 'PUBLIC_INTERNAL',
          fromStatus: target.status,
          toStatus: nextStatus,
          comment: reason,
          targetRoute: 'approvals',
        });
        return {
          ...prev,
          indicators: prev.indicators.map((i) =>
            i.id === id
              ? {
                  ...i,
                  status: nextStatus,
                  formulaLocked:
                    nextStatus === 'VERIFIED' || nextStatus === 'APPROVED' ? true : i.formulaLocked,
                  verifiedByUserId: nextStatus === 'VERIFIED' ? actor.id : i.verifiedByUserId,
                  approvedByUserId: nextStatus === 'APPROVED' ? actor.id : i.approvedByUserId,
                  returnReason: reason || i.returnReason,
                  updatedAt: Date.now(),
                }
              : i
          ),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: `INDICATOR_${nextStatus}`,
            entityType: 'INDICATOR',
            entityId: id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: target.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(target.status, nextStatus),
            justification: reason,
            workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
            workflowVersion: ACTIVE_WORKFLOW_VERSION,
            summary: `Indicator ${target.code} transitioned from ${target.status} to ${nextStatus}.`,
          }),
        };
      },
      entityType: 'INDICATOR',
      operation: 'TRANSITION',
      entityId: id,
      payload: { status: nextStatus, reason },
      baseUpdatedAt: target.updatedAt,
    });
  };

  const handleSaveDocument = async (doc: DocumentRecord, isNew: boolean): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to save documents.' };
    const prevState = stateRef.current;
    const normalizedDoc: DocumentRecord =
      doc.module === 'M15' ? { ...doc, confidentiality: 'CONFIDENTIAL_M15' } : doc;
    const existing = prevState.documents.find((d) => d.id === normalizedDoc.id);
    const guard = canMutateDocumentRecord(
      actor,
      normalizedDoc,
      isNew,
      existing,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Document mutation denied.';
      rejectAction(
        isNew ? 'CREATE_DOCUMENT' : 'UPDATE_DOCUMENT',
        msg,
        'DOCUMENT',
        normalizedDoc.id,
        normalizedDoc.confidentiality
      );
      return { ok: false, error: msg };
    }
    const statusChanged = Boolean(existing && existing.status !== normalizedDoc.status);
    const res = await commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor,
              entityKind: 'DOCUMENT',
              entityId: normalizedDoc.id,
              entityCode: normalizedDoc.docCode,
              entityTitle: normalizedDoc.title,
              module: normalizedDoc.module,
              confidentiality: normalizedDoc.confidentiality,
              fromStatus: existing!.status,
              toStatus: normalizedDoc.status,
              comment: normalizedDoc.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          documents: isNew
            ? [normalizedDoc, ...prev.documents]
            : prev.documents.map((d) => (d.id === normalizedDoc.id ? normalizedDoc : d)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_DOCUMENT' : 'UPDATE_DOCUMENT',
            entityType: 'DOCUMENT',
            entityId: normalizedDoc.id,
            confidentiality: normalizedDoc.confidentiality,
            previousState: existing?.status,
            newState: normalizedDoc.status,
            revisionNumber: normalizedDoc.currentVersion,
            decision: statusChanged
              ? classifyWorkflowActionName(existing!.status, normalizedDoc.status)
              : undefined,
            justification: statusChanged ? normalizedDoc.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Saved'} document ${normalizedDoc.docCode} (${normalizedDoc.status}, v${normalizedDoc.currentVersion}).`,
          }),
        };
      },
      entityType: 'DOCUMENT',
      operation: 'UPSERT',
      entityId: normalizedDoc.id,
      payload: normalizedDoc as unknown as Record<string, unknown>,
      baseUpdatedAt: existing?.updatedAt,
      confidential: normalizedDoc.module === 'M15' || normalizedDoc.confidentiality === 'CONFIDENTIAL_M15',
    });
    if (res.ok && (normalizedDoc.module === 'M15' || normalizedDoc.confidentiality === 'CONFIDENTIAL_M15')) {
      queueVaultSeal();
    }
    return res;
  };

  const handleDeleteDocument = (docId: string) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const target = prevState.documents.find((d) => d.id === docId);
    if (!target) return;
    const guard = canDeleteDocumentRecord(
      actor,
      target,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      rejectAction(
        'DELETE_DOCUMENT',
        guard.reason || 'Document deletion denied.',
        'DOCUMENT',
        docId,
        target.confidentiality
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      documents: prev.documents.filter((d) => d.id !== docId),
      auditLog: appendAudit(prev, {
        action: 'DELETE_DOCUMENT',
        entityType: 'DOCUMENT',
        entityId: docId,
        confidentiality: target.confidentiality,
        summary: `Deleted document ${target.docCode}.`,
      }),
    }));
    if (target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15') {
      queueVaultSeal();
    }
  };

  const handleDistributeDocument = (doc: DocumentRecord, dist: DocumentDistributionRecord) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const guard = canDistributeDocumentRecord(
      actor,
      doc,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      rejectAction(
        'DISTRIBUTE_DOCUMENT',
        guard.reason || 'Document distribution denied.',
        'DOCUMENT',
        doc.id,
        doc.confidentiality
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      documents: prev.documents.map((d) => (d.id === doc.id ? doc : d)),
      documentDistributions: [dist, ...prev.documentDistributions],
      auditLog: appendAudit(prev, {
        action: 'DISTRIBUTE_DOCUMENT',
        entityType: 'DOCUMENT',
        entityId: doc.id,
        confidentiality: doc.confidentiality,
        summary: `Logged local distribution (${dist.channel}) for ${doc.docCode} to ${dist.recipientNames.join(', ')}.`,
      }),
    }));
  };

  const handleSaveTask = async (task: TaskRecord, isNew: boolean): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to save tasks.' };
    const prevState = stateRef.current;
    const existing = prevState.tasks.find((t) => t.id === task.id);
    const guard = canMutateTaskRecord(
      actor,
      task,
      isNew,
      existing,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Task update denied.';
      rejectAction(isNew ? 'CREATE_TASK' : 'UPDATE_TASK', msg, 'TASK', task.id);
      return { ok: false, error: msg };
    }
    const statusChanged = Boolean(existing && existing.status !== task.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor,
              entityKind: 'TASK',
              entityId: task.id,
              entityCode: task.horizon,
              entityTitle: task.title,
              module: task.module,
              confidentiality: 'PUBLIC_INTERNAL',
              fromStatus: existing!.status,
              toStatus: task.status,
              comment: task.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          tasks: isNew
            ? [task, ...prev.tasks]
            : prev.tasks.map((t) => (t.id === task.id ? task : t)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_TASK' : 'UPDATE_TASK',
            entityType: 'TASK',
            entityId: task.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: existing?.status,
            newState: task.status,
            decision: statusChanged ? classifyWorkflowActionName(existing!.status, task.status) : undefined,
            justification: statusChanged ? task.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Updated'} task "${task.title}" (${task.status}).`,
          }),
        };
      },
      entityType: 'TASK',
      operation: 'UPSERT',
      entityId: task.id,
      payload: task as unknown as Record<string, unknown>,
      baseUpdatedAt: existing?.updatedAt,
    });
  };

  const handleSaveStaff = (staff: HrStaffRecord, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const profile = getRoleProfile(actor.roleCode);
    if (
      !profile.canAccessHrPii ||
      (isNew ? !profile.canCreateOperational : !profile.canEditOperational) ||
      !isWithinUserScope(actor, staff.dutyLocationId, prevState.locations, prevState.config.enforceStrictLocationScope)
    ) {
      rejectAction(
        isNew ? 'CREATE_HR_STAFF' : 'UPDATE_HR_STAFF',
        'HR PII clearance and geographic scope are required to manage staff records.',
        'HR',
        staff.id,
        'CONFIDENTIAL_HR'
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      hrStaff: isNew
        ? [staff, ...prev.hrStaff]
        : prev.hrStaff.map((s) => (s.id === staff.id ? staff : s)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_HR_STAFF' : 'UPDATE_HR_STAFF',
        entityType: 'HR',
        entityId: staff.id,
        confidentiality: 'CONFIDENTIAL_HR',
        summary: `${isNew ? 'Registered' : 'Updated'} staff ${staff.staffCode}.`,
      }),
    }));
    queueVaultSeal();
  };

  const handleDeleteStaff = (staffId: string) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const profile = getRoleProfile(actor.roleCode);
    const target = prevState.hrStaff.find((s) => s.id === staffId);
    if (
      !profile.canAccessHrPii ||
      !profile.canDeleteOperational ||
      (target &&
        !isWithinUserScope(
          actor,
          target.dutyLocationId,
          prevState.locations,
          prevState.config.enforceStrictLocationScope
        ))
    ) {
      rejectAction(
        'DELETE_HR_STAFF',
        'HR PII deletion requires HR Manager / Admin deletion authority within jurisdiction.',
        'HR',
        staffId,
        'CONFIDENTIAL_HR'
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      hrStaff: prev.hrStaff.filter((s) => s.id !== staffId),
      auditLog: appendAudit(prev, {
        action: 'DELETE_HR_STAFF',
        entityType: 'HR',
        entityId: staffId,
        confidentiality: 'CONFIDENTIAL_HR',
        summary: `Removed HR staff record ${staffId}.`,
      }),
    }));
    queueVaultSeal();
  };

  const handleAddLocation = (unit: LocationUnit) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageLocations) {
      rejectAction(
        'ADD_LOCATION_UNIT',
        `Role ${profile.label} is not permitted to add administrative units.`,
        'LOCATION',
        unit.id
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      locations: [...prev.locations, unit],
      auditLog: appendAudit(prev, {
        action: 'ADD_LOCATION_UNIT',
        entityType: 'LOCATION',
        entityId: unit.id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `Added ${unit.level} "${unit.name}" (${unit.id}).`,
      }),
    }));
  };

  const handleDeleteLocation = (id: string) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageLocations) {
      rejectAction(
        'DELETE_LOCATION_UNIT',
        `Role ${profile.label} is not permitted to delete administrative units.`,
        'LOCATION',
        id
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      locations: prev.locations.filter((l) => l.id !== id),
      auditLog: appendAudit(prev, {
        action: 'DELETE_LOCATION_UNIT',
        entityType: 'LOCATION',
        entityId: id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `Deleted location unit ${id}.`,
      }),
    }));
  };

  const handleUpdateLocationUnit = (payload: {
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
  }): { ok: true; location: LocationUnit } | { ok: false; error: string } => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required.' };
    const result = verifyOrUpdateLocalLocationUnit(state, actor, payload);
    if (!result.ok) {
      return result;
    }
    commitState(() => result.nextState);
    queueVaultSeal();
    return { ok: true, location: result.location };
  };

  const handleVerifyAllPendingLocations = (payload: {
    authorizationNote: string;
    levelFilter?: LocationUnit['level'] | 'ALL';
  }): { ok: true; verifiedCount: number } | { ok: false; error: string } => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required.' };
    const result = verifyAllPendingLocationUnits(state, actor, payload);
    if (!result.ok) {
      return result;
    }
    commitState(() => result.nextState);
    queueVaultSeal();
    return { ok: true, verifiedCount: result.verifiedCount };
  };

  const handleCommitGeoImport = (
    nextLocations: LocationUnit[],
    nextGeoJson: GeoJSONFeatureCollection,
    summary: string
  ) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageLocations || !profile.canImportData) {
      rejectAction(
        'GEO_DATASET_IMPORT',
        `Role ${profile.label} is not authorized to import geographic datasets.`,
        'LOCATION',
        nextGeoJson.version || 'geo-import'
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      preGeoImportSnapshot: {
        capturedAt: Date.now(),
        label: summary,
        locations: prev.locations,
        geoJsonBoundaries: prev.geoJsonBoundaries,
        geoDatasetVersion: prev.config.geoDatasetVersion,
      },
      locations: nextLocations,
      geoJsonBoundaries: nextGeoJson,
      config: { ...prev.config, geoDatasetVersion: nextGeoJson.version || prev.config.geoDatasetVersion },
      auditLog: appendAudit(prev, {
        action: 'GEO_DATASET_IMPORT',
        entityType: 'LOCATION',
        entityId: nextGeoJson.version || 'geo-import',
        confidentiality: 'PUBLIC_INTERNAL',
        summary,
      }),
    }));
  };

  const handleRollbackGeoImport = () => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageLocations) {
      rejectAction(
        'GEO_DATASET_ROLLBACK',
        `Role ${profile.label} is not authorized to roll back geographic datasets.`,
        'LOCATION',
        'geo-rollback'
      );
      return;
    }
    commitState((prev) => {
      if (!prev.preGeoImportSnapshot) return prev;
      const snap = prev.preGeoImportSnapshot;
      return {
        ...prev,
        locations: snap.locations,
        geoJsonBoundaries: snap.geoJsonBoundaries,
        config: { ...prev.config, geoDatasetVersion: snap.geoDatasetVersion },
        preGeoImportSnapshot: undefined,
        auditLog: appendAudit(prev, {
          action: 'GEO_DATASET_ROLLBACK',
          entityType: 'LOCATION',
          entityId: snap.geoDatasetVersion,
          confidentiality: 'PUBLIC_INTERNAL',
          summary: `Rolled back geographic import (${snap.label}) to ${snap.locations.length} units.`,
        }),
      };
    });
  };

  const handleRotateMasterKey = async () => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageConfig) {
      rejectAction(
        'ROTATE_VAULT_MASTER_KEY',
        'Master vault key rotation requires Administrator privileges.',
        'BACKUP',
        'vault-key'
      );
      return;
    }
    const res = await rotateVaultMasterKey(stateRef.current);
    commitState((prev) => ({
      ...prev,
      records: res.nextRecords,
      hrStaff: res.nextHrStaff,
      encryptedVaults: res.nextVaults,
      auditLog: appendAudit(prev, {
        action: 'ROTATE_VAULT_MASTER_KEY',
        entityType: 'BACKUP',
        entityId: `epoch-${res.newEpoch}`,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `Rotated vault encryption master key to epoch ${res.newEpoch}.`,
      }),
    }));
    queueVaultSeal();
  };

  const handleCleanupOrphans = async (): Promise<number> => {
    const actor = requireAuthenticated();
    if (!actor) return 0;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageConfig) {
      rejectAction(
        'CLEANUP_ORPHAN_ATTACHMENTS',
        'Storage cleanup requires Administrator privileges.',
        'DOCUMENT',
        'attachment-store'
      );
      return 0;
    }
    const validIds = stateRef.current.documents.flatMap((d) => d.attachments.map((a) => a.id));
    const removed = await cleanupOrphanAttachments(validIds);
    commitState((prev) => ({
      ...prev,
      auditLog: appendAudit(prev, {
        action: 'CLEANUP_ORPHAN_ATTACHMENTS',
        entityType: 'DOCUMENT',
        entityId: 'attachment-store',
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `Cleaned ${removed} orphaned attachment blob(s) from local storage.`,
      }),
    }));
    return removed;
  };

  const guardPlanMutation = (
    plan: {
      id: string;
      status: StrategicPlan['status'];
      createdByUserId: string;
      locationId: string;
    },
    existing:
      | {
          id: string;
          status: StrategicPlan['status'];
          createdByUserId: string;
          locationId: string;
        }
      | undefined,
    isNew: boolean,
    label: string
  ): boolean => {
    const actor = requireAuthenticated();
    if (!actor) return false;
    const prevState = stateRef.current;
    const strict = prevState.config.enforceStrictLocationScope;
    const chk =
      !isNew && existing && existing.status !== plan.status
        ? canTransitionPlanStatus(actor, existing, plan.status, prevState.locations, strict)
        : canPerformPlanningAction(
            actor,
            isNew ? 'create_plan' : 'edit_plan',
            plan.locationId,
            prevState.locations,
            strict
          );
    if (!chk.allowed) {
      rejectAction(label, chk.reason || 'Planning mutation denied.', 'PLAN', plan.id);
      return false;
    }
    return true;
  };

  const handleSaveStrategicPlan = async (plan: StrategicPlan, isNew: boolean): Promise<SaveOperationResult> => {
    const existing = stateRef.current.strategicPlans.find((p) => p.id === plan.id);
    if (!guardPlanMutation(plan, existing, isNew, 'SAVE_STRATEGIC_PLAN')) {
      return { ok: false, error: 'Strategic plan mutation denied.' };
    }
    const statusChanged = Boolean(existing && existing.status !== plan.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor: currentUser,
              entityKind: 'PLAN',
              entityId: plan.id,
              entityCode: plan.planCode,
              entityTitle: plan.title,
              confidentiality: 'PUBLIC_INTERNAL',
              fromStatus: existing!.status,
              toStatus: plan.status,
              comment: plan.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          strategicPlans: isNew
            ? [plan, ...prev.strategicPlans]
            : prev.strategicPlans.map((p) => (p.id === plan.id ? plan : p)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_STRATEGIC_PLAN' : 'UPDATE_STRATEGIC_PLAN',
            entityType: 'PLAN',
            entityId: plan.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: existing?.status,
            newState: plan.status,
            decision: statusChanged ? classifyWorkflowActionName(existing!.status, plan.status) : undefined,
            justification: statusChanged ? plan.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Updated'} strategic plan ${plan.planCode} (${plan.status}).`,
          }),
        };
      },
      entityType: 'PLAN',
      operation: 'UPSERT',
      entityId: plan.id,
      payload: { ...plan, tier: 'STRATEGIC' },
      baseUpdatedAt: existing?.updatedAt,
    });
  };

  const handleSaveAnnualPlan = async (plan: AnnualPlan, isNew: boolean): Promise<SaveOperationResult> => {
    const existing = stateRef.current.annualPlans.find((p) => p.id === plan.id);
    if (!guardPlanMutation(plan, existing, isNew, 'SAVE_ANNUAL_PLAN')) {
      return { ok: false, error: 'Annual plan mutation denied.' };
    }
    const statusChanged = Boolean(existing && existing.status !== plan.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor: currentUser,
              entityKind: 'PLAN',
              entityId: plan.id,
              entityCode: plan.planCode,
              entityTitle: plan.title,
              confidentiality: 'PUBLIC_INTERNAL',
              fromStatus: existing!.status,
              toStatus: plan.status,
              comment: plan.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          annualPlans: isNew
            ? [plan, ...prev.annualPlans]
            : prev.annualPlans.map((p) => (p.id === plan.id ? plan : p)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_ANNUAL_PLAN' : 'UPDATE_ANNUAL_PLAN',
            entityType: 'PLAN',
            entityId: plan.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: existing?.status,
            newState: plan.status,
            decision: statusChanged ? classifyWorkflowActionName(existing!.status, plan.status) : undefined,
            justification: statusChanged ? plan.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Updated'} annual plan ${plan.planCode} (${plan.status}).`,
          }),
        };
      },
      entityType: 'PLAN',
      operation: 'UPSERT',
      entityId: plan.id,
      payload: { ...plan, tier: 'ANNUAL' },
      baseUpdatedAt: existing?.updatedAt,
    });
  };

  const handleSaveQuarterlyPlan = async (plan: QuarterlyPlan, isNew: boolean): Promise<SaveOperationResult> => {
    const existing = stateRef.current.quarterlyPlans.find((p) => p.id === plan.id);
    if (!guardPlanMutation(plan, existing, isNew, 'SAVE_QUARTERLY_PLAN')) {
      return { ok: false, error: 'Quarterly plan mutation denied.' };
    }
    const statusChanged = Boolean(existing && existing.status !== plan.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor: currentUser,
              entityKind: 'PLAN',
              entityId: plan.id,
              entityCode: plan.planCode,
              entityTitle: plan.title,
              confidentiality: 'PUBLIC_INTERNAL',
              fromStatus: existing!.status,
              toStatus: plan.status,
              comment: plan.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          quarterlyPlans: isNew
            ? [plan, ...prev.quarterlyPlans]
            : prev.quarterlyPlans.map((p) => (p.id === plan.id ? plan : p)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_QUARTERLY_PLAN' : 'UPDATE_QUARTERLY_PLAN',
            entityType: 'PLAN',
            entityId: plan.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: existing?.status,
            newState: plan.status,
            decision: statusChanged ? classifyWorkflowActionName(existing!.status, plan.status) : undefined,
            justification: statusChanged ? plan.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Updated'} quarterly plan ${plan.planCode} (${plan.quarter}, ${plan.status}).`,
          }),
        };
      },
      entityType: 'PLAN',
      operation: 'UPSERT',
      entityId: plan.id,
      payload: { ...plan, tier: 'QUARTERLY' },
      baseUpdatedAt: existing?.updatedAt,
    });
  };

  const handleBatchSaveQuarterlyPlans = async (plans: QuarterlyPlan[]): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required for quarterly equal-split save.' };
    const prevState = stateRef.current;
    for (const p of plans) {
      const chk = canPerformPlanningAction(
        actor,
        'create_plan',
        p.locationId,
        prevState.locations,
        prevState.config.enforceStrictLocationScope
      );
      if (!chk.allowed) {
        const msg = chk.reason || 'Quarterly equal split denied.';
        rejectAction('EQUAL_SPLIT_QUARTERLY_PLANS', msg, 'PLAN', p.id);
        return { ok: false, error: msg };
      }
    }
    const queuedResults = [];
    for (const p of plans) {
      const qRes = await enqueueSyncMutationDurable({
        entityType: 'PLAN',
        operation: 'UPSERT',
        entityId: p.id,
        payload: { ...p, tier: 'QUARTERLY' },
      });
      queuedResults.push(qRes);
      if (!qRes.ok || !qRes.durableConfirmed) {
        const msg = qRes.errorMessage || 'Failed to queue batch quarterly plans durably.';
        setPersistenceFailure({ message: msg, errorCode: qRes.errorCode });
        return { ok: false, error: msg, errorCode: qRes.errorCode };
      }
    }
    const rawNext = {
      ...stateRef.current,
      quarterlyPlans: [
        ...plans.filter((p) => !stateRef.current.quarterlyPlans.some((q) => q.id === p.id)),
        ...stateRef.current.quarterlyPlans.map((q) => plans.find((p) => p.id === q.id) || q),
      ],
      auditLog: appendAudit(stateRef.current, {
        action: 'EQUAL_SPLIT_QUARTERLY_PLANS',
        entityType: 'PLAN',
        entityId: plans[0]?.annualPlanId || 'batch-q',
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `Generated/updated ${plans.length} quarterly plan allocations via Equal-Split.`,
      }),
    };
    const safeMemNext = scrubUnauthorizedSessionFields(rawNext, actor);
    const saved = await saveStateDurableAsync(safeMemNext);
    if (!saved.ok || !saved.durableConfirmed || !saved.data) {
      const msg = saved.errorMessage || 'Failed to durably persist batch quarterly plans.';
      setPersistenceFailure({ message: msg, errorCode: saved.errorCode });
      return { ok: false, error: msg, errorCode: saved.errorCode };
    }
    const committed: CentralAppState = {
      ...safeMemNext,
      saveRevision: saved.data.revision,
      lastAckRevision: saved.data.stampedState.lastAckRevision,
      lastSavedAt: saved.data.stampedState.lastSavedAt,
    };
    stateRef.current = committed;
    setState(committed);
    setPersistenceFailure(null);
    return { ok: true };
  };

  const handleSaveMonthlyPlan = async (plan: MonthlyPlan, isNew: boolean): Promise<SaveOperationResult> => {
    const existing = stateRef.current.monthlyPlans.find((p) => p.id === plan.id);
    if (!guardPlanMutation(plan, existing, isNew, 'SAVE_MONTHLY_PLAN')) {
      return { ok: false, error: 'Monthly plan mutation denied.' };
    }
    const statusChanged = Boolean(existing && existing.status !== plan.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor: currentUser,
              entityKind: 'PLAN',
              entityId: plan.id,
              entityCode: plan.planCode,
              entityTitle: plan.title,
              confidentiality: 'PUBLIC_INTERNAL',
              fromStatus: existing!.status,
              toStatus: plan.status,
              comment: plan.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          monthlyPlans: isNew
            ? [plan, ...prev.monthlyPlans]
            : prev.monthlyPlans.map((p) => (p.id === plan.id ? plan : p)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_MONTHLY_PLAN' : 'UPDATE_MONTHLY_PLAN',
            entityType: 'PLAN',
            entityId: plan.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: existing?.status,
            newState: plan.status,
            decision: statusChanged ? classifyWorkflowActionName(existing!.status, plan.status) : undefined,
            justification: statusChanged ? plan.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Updated'} monthly plan ${plan.planCode} (${plan.status}).`,
          }),
        };
      },
      entityType: 'PLAN',
      operation: 'UPSERT',
      entityId: plan.id,
      payload: { ...plan, tier: 'MONTHLY' },
      baseUpdatedAt: existing?.updatedAt,
    });
  };

  const handleSaveWeeklyPlan = async (plan: WeeklyPlan, isNew: boolean): Promise<SaveOperationResult> => {
    const existing = stateRef.current.weeklyPlans.find((p) => p.id === plan.id);
    if (!guardPlanMutation(plan, existing, isNew, 'SAVE_WEEKLY_PLAN')) {
      return { ok: false, error: 'Weekly plan mutation denied.' };
    }
    const statusChanged = Boolean(existing && existing.status !== plan.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor: currentUser,
              entityKind: 'PLAN',
              entityId: plan.id,
              entityCode: plan.planCode,
              entityTitle: plan.title,
              confidentiality: 'PUBLIC_INTERNAL',
              fromStatus: existing!.status,
              toStatus: plan.status,
              comment: plan.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          weeklyPlans: isNew
            ? [plan, ...prev.weeklyPlans]
            : prev.weeklyPlans.map((p) => (p.id === plan.id ? plan : p)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_WEEKLY_PLAN' : 'UPDATE_WEEKLY_PLAN',
            entityType: 'PLAN',
            entityId: plan.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: existing?.status,
            newState: plan.status,
            decision: statusChanged ? classifyWorkflowActionName(existing!.status, plan.status) : undefined,
            justification: statusChanged ? plan.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Updated'} weekly plan ${plan.planCode} (${plan.status}).`,
          }),
        };
      },
      entityType: 'PLAN',
      operation: 'UPSERT',
      entityId: plan.id,
      payload: { ...plan, tier: 'WEEKLY' },
      baseUpdatedAt: existing?.updatedAt,
    });
  };

  const handleSavePerformanceIndicator = (ind: PerformanceIndicator, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    if (!canAccessModule(actor, ind.module)) {
      rejectAction(
        'SAVE_PERF_INDICATOR',
        'Confidentiality clearance denied for module performance indicator.',
        'INDICATOR',
        ind.id,
        ind.module === 'M15' ? 'CONFIDENTIAL_M15' : 'PUBLIC_INTERNAL'
      );
      return;
    }
    const chk = canPerformPlanningAction(
      actor,
      'manage_indicators',
      ind.locationId,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!chk.allowed) {
      rejectAction('SAVE_PERF_INDICATOR', chk.reason || 'Indicator save denied.', 'INDICATOR', ind.id);
      return;
    }
    commitState((prev) => ({
      ...prev,
      performanceIndicators: isNew
        ? [ind, ...prev.performanceIndicators]
        : prev.performanceIndicators.map((i) => (i.id === ind.id ? ind : i)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_PERF_INDICATOR' : 'UPDATE_PERF_INDICATOR',
        entityType: 'INDICATOR',
        entityId: ind.id,
        confidentiality: ind.module === 'M15' ? 'CONFIDENTIAL_M15' : 'PUBLIC_INTERNAL',
        summary: `${isNew ? 'Defined' : 'Updated'} performance indicator ${ind.code} (${ind.directionOfImprovement}).`,
      }),
    }));
  };

  const handleSaveMonitoringRecord = async (rec: MonitoringRecord, isNew: boolean): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to save monitoring records.' };
    const prevState = stateRef.current;
    const chk = canPerformPlanningAction(
      actor,
      'update_implementation_progress',
      rec.locationId,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!chk.allowed) {
      const msg = chk.reason || 'Monitoring update denied.';
      rejectAction('SAVE_MONITORING_RECORD', msg, 'PLAN', rec.id);
      return { ok: false, error: msg };
    }
    const existingMon = prevState.monitoringRecords.find((m) => m.id === rec.id);
    return commitAndQueueMutationDurable({
      updater: (prev) => ({
        ...prev,
        monitoringRecords: isNew
          ? [rec, ...prev.monitoringRecords]
          : prev.monitoringRecords.map((m) => (m.id === rec.id ? rec : m)),
        auditLog: appendAudit(prev, {
          action: isNew ? 'CREATE_MONITORING_RECORD' : 'UPDATE_MONITORING_RECORD',
          entityType: 'PLAN',
          entityId: rec.id,
          confidentiality: 'PUBLIC_INTERNAL',
          summary: `${isNew ? 'Logged' : 'Updated'} monitoring record (${rec.reportingPeriod}).`,
        }),
      }),
      entityType: 'MONITORING',
      operation: 'UPSERT',
      entityId: rec.id,
      payload: rec as unknown as Record<string, unknown>,
      baseUpdatedAt: existingMon?.updatedAt,
    });
  };

  const handleSaveBudgetAllocation = (bdg: BudgetAllocation, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const chk = canPerformPlanningAction(
      actor,
      isNew ? 'create_plan' : 'edit_plan',
      bdg.locationId,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!chk.allowed) {
      rejectAction(
        'SAVE_BUDGET_ALLOCATION',
        chk.reason || 'Budget allocation mutation denied.',
        'BUDGET',
        bdg.id
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      budgetAllocations: isNew
        ? [bdg, ...prev.budgetAllocations]
        : prev.budgetAllocations.map((b) => (b.id === bdg.id ? bdg : b)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_BUDGET_ALLOCATION' : 'UPDATE_BUDGET_ALLOCATION',
        entityType: 'BUDGET',
        entityId: bdg.id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `${isNew ? 'Created' : 'Updated'} budget line ${bdg.budgetCode} (${bdg.allocatedAmountEtb} ETB).`,
      }),
    }));
  };

  const handleSaveCorrectiveAction = (ca: CorrectiveAction, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const chk = canPerformPlanningAction(
      actor,
      'manage_corrective_actions',
      ca.locationId,
      prevState.locations,
      prevState.config.enforceStrictLocationScope
    );
    if (!chk.allowed) {
      rejectAction(
        'SAVE_CORRECTIVE_ACTION',
        chk.reason || 'Corrective action mutation denied.',
        'CORRECTIVE_ACTION',
        ca.id
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      correctiveActions: isNew
        ? [ca, ...prev.correctiveActions]
        : prev.correctiveActions.map((c) => (c.id === ca.id ? ca : c)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_CORRECTIVE_ACTION' : 'UPDATE_CORRECTIVE_ACTION',
        entityType: 'CORRECTIVE_ACTION',
        entityId: ca.id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `${isNew ? 'Opened' : 'Updated'} corrective action ${ca.actionCode} (${ca.status}).`,
      }),
    }));
  };

  const handleSaveReportingPeriod = (period: ReportingPeriod, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!profile.canManageConfig && !profile.planningReporting.manage_report_templates) {
      rejectAction(
        'SAVE_REPORTING_PERIOD',
        `Role ${profile.label} cannot configure reporting periods.`,
        'REPORT',
        period.id
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      reportingPeriods: isNew
        ? [period, ...prev.reportingPeriods]
        : prev.reportingPeriods.map((p) => (p.id === period.id ? period : p)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_REPORTING_PERIOD' : 'UPDATE_REPORTING_PERIOD',
        entityType: 'REPORT',
        entityId: period.id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `${isNew ? 'Created' : 'Updated'} reporting period ${period.periodCode} (${period.status}).`,
      }),
    }));
  };

  const handleSaveReportTemplate = (tpl: ReportTemplate, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!hasPlanningReportingPermission(actor, 'manage_report_templates') && !profile.canManageConfig) {
      rejectAction(
        'SAVE_REPORT_TEMPLATE',
        `Role ${profile.label} cannot manage report templates.`,
        'TEMPLATE',
        tpl.id,
        tpl.confidentiality
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      reportTemplates: isNew
        ? [tpl, ...prev.reportTemplates]
        : prev.reportTemplates.map((t) => (t.id === tpl.id ? tpl : t)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_REPORT_TEMPLATE' : 'UPDATE_REPORT_TEMPLATE',
        entityType: 'TEMPLATE',
        entityId: tpl.id,
        confidentiality: tpl.confidentiality,
        summary: `${isNew ? 'Created' : 'Updated'} report template ${tpl.templateCode} (v${tpl.currentVersion}).`,
      }),
    }));
  };

  const handleSaveReport = (report: Report, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const strict = prevState.config.enforceStrictLocationScope;
    const existing = prevState.reports.find((r) => r.id === report.id);
    if (
      existing &&
      (existing.status === 'APPROVED' || existing.status === 'ARCHIVED') &&
      report.status === existing.status
    ) {
      rejectAction(
        'SAVE_REPORT_IMMUTABLE',
        `Report ${report.reportCode} is ${existing.status} and immutable. Branch an authorized revision draft instead.`,
        'REPORT',
        report.id,
        report.confidentiality
      );
      return;
    }
    const periodChk = checkReportingPeriodSubmissionWindow(
      prevState.reportingPeriods,
      report.reportingPeriodId,
      actor,
      (report as Report & { periodOverrideReason?: string }).periodOverrideReason
    );
    if (!periodChk.allowed) {
      rejectAction(
        'SAVE_REPORT_PERIOD_CLOSED',
        periodChk.reason || 'Reporting period is closed for submissions.',
        'REPORT',
        report.id,
        report.confidentiality
      );
      return;
    }
    const guard =
      !isNew && existing && existing.status !== report.status
        ? canTransitionReportStatus(actor, existing, report.status, prevState.locations, strict)
        : canPerformReportingAction(
            actor,
            'create_report',
            report.confidentiality,
            report.locationId,
            prevState.locations,
            strict,
            report.moduleScope
          );
    if (!guard.allowed) {
      rejectAction(
        'SAVE_REPORT',
        guard.reason || 'Report mutation denied.',
        'REPORT',
        report.id,
        report.confidentiality
      );
      return;
    }
    const statusChanged = Boolean(existing && existing.status !== report.status);
    commitState((prev) => {
      const wfAlert = statusChanged
        ? buildWorkflowNotificationPayload({
            actor,
            entityKind: 'LEGACY_REPORT',
            entityId: report.id,
            entityCode: report.reportCode,
            entityTitle: report.title,
            module: report.moduleScope,
            confidentiality: report.confidentiality,
            fromStatus: existing!.status,
            toStatus: report.status,
            comment: report.returnReason,
            targetRoute: 'approvals',
          })
        : null;
      return {
        ...prev,
        reports: isNew
          ? [report, ...prev.reports]
          : prev.reports.map((r) => (r.id === report.id ? report : r)),
        notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
        auditLog: appendAudit(prev, {
          action: isNew ? 'CREATE_REPORT' : `SAVE_REPORT_${report.status}`,
          entityType: 'REPORT',
          entityId: report.id,
          confidentiality: report.confidentiality,
          previousState: existing?.status,
          newState: report.status,
          decision: statusChanged ? classifyWorkflowActionName(existing!.status, report.status) : undefined,
          justification: statusChanged ? report.returnReason : undefined,
          workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
          workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
          summary: `${isNew ? 'Created' : 'Saved'} report ${report.reportCode} (${report.status})${periodChk.isClosed ? ' [Admin Reopen Override]' : ''}.`,
        }),
      };
    });
  };

  const handleSaveO4Template = (tpl: O4Template, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    if (!hasPlanningReportingPermission(actor, 'manage_o4_templates')) {
      rejectAction(
        'SAVE_O4_TEMPLATE',
        'O4 structural template management is restricted to ADMIN.',
        'O4_TEMPLATE',
        tpl.id
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      o4Templates: isNew
        ? [tpl, ...prev.o4Templates]
        : prev.o4Templates.map((t) => (t.id === tpl.id ? tpl : t)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_O4_TEMPLATE' : 'UPDATE_O4_TEMPLATE',
        entityType: 'O4_TEMPLATE',
        entityId: tpl.id,
        confidentiality: 'PUBLIC_INTERNAL',
        summary: `${isNew ? 'Created' : 'Saved'} O4 template ${tpl.templateCode} (v${tpl.currentVersion}, status: ${tpl.officialReferenceStatus}).`,
      }),
    }));
  };

  const handleSaveO4Report = (report: O4Report, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const prevState = stateRef.current;
    const strict = prevState.config.enforceStrictLocationScope;
    const existing = prevState.o4Reports.find((r) => r.id === report.id);
    if (
      existing &&
      (existing.status === 'APPROVED' || existing.status === 'ARCHIVED') &&
      report.status === existing.status
    ) {
      rejectAction(
        'SAVE_O4_REPORT_IMMUTABLE',
        `O4 report ${report.o4ReportCode} is ${existing.status} and immutable. Branch an authorized revision draft instead.`,
        'O4_REPORT',
        report.id,
        report.confidentiality
      );
      return;
    }
    const periodChk = checkReportingPeriodSubmissionWindow(
      prevState.reportingPeriods,
      report.reportingPeriodId,
      actor,
      (report as O4Report & { periodOverrideReason?: string }).periodOverrideReason
    );
    if (!periodChk.allowed) {
      rejectAction(
        'SAVE_O4_REPORT_PERIOD_CLOSED',
        periodChk.reason || 'Reporting period is closed for submissions.',
        'O4_REPORT',
        report.id,
        report.confidentiality
      );
      return;
    }
    const guard =
      !isNew && existing && existing.status !== report.status
        ? canTransitionReportStatus(actor, existing, report.status, prevState.locations, strict)
        : canPerformReportingAction(
            actor,
            'create_report',
            report.confidentiality,
            report.locationId,
            prevState.locations,
            strict
          );
    if (!guard.allowed) {
      rejectAction(
        'SAVE_O4_REPORT',
        guard.reason || 'O4 report mutation denied.',
        'O4_REPORT',
        report.id,
        report.confidentiality
      );
      return;
    }
    const statusChanged = Boolean(existing && existing.status !== report.status);
    commitState((prev) => {
      const wfAlert = statusChanged
        ? buildWorkflowNotificationPayload({
            actor,
            entityKind: 'O4_REPORT',
            entityId: report.id,
            entityCode: report.o4ReportCode,
            entityTitle: report.title,
            confidentiality: report.confidentiality,
            fromStatus: existing!.status,
            toStatus: report.status,
            comment: report.returnReason,
            targetRoute: 'approvals',
          })
        : null;
      return {
        ...prev,
        o4Reports: isNew
          ? [report, ...prev.o4Reports]
          : prev.o4Reports.map((r) => (r.id === report.id ? report : r)),
        notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
        auditLog: appendAudit(prev, {
          action: isNew ? 'CREATE_O4_REPORT' : `SAVE_O4_REPORT_${report.status}`,
          entityType: 'O4_REPORT',
          entityId: report.id,
          confidentiality: report.confidentiality,
          previousState: existing?.status,
          newState: report.status,
          decision: statusChanged ? classifyWorkflowActionName(existing!.status, report.status) : undefined,
          justification: statusChanged ? report.returnReason : undefined,
          workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
          workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
          summary: `${isNew ? 'Generated' : 'Saved'} O4 report ${report.o4ReportCode} (${report.status}, template v${report.o4TemplateVersion})${periodChk.isClosed ? ' [Admin Reopen Override]' : ''}.`,
        }),
      };
    });
  };

  const handleSaveStandardizedTemplate = (tpl: StandardizedTemplate, isNew: boolean) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const profile = getRoleProfile(actor.roleCode);
    if (!hasPlanningReportingPermission(actor, 'manage_report_templates') && !profile.canManageConfig) {
      rejectAction(
        'SAVE_STANDARDIZED_TEMPLATE',
        `Role ${profile.label} cannot manage standardized templates.`,
        'TEMPLATE',
        tpl.id,
        tpl.confidentiality
      );
      return;
    }
    commitState((prev) => ({
      ...prev,
      standardizedTemplates: isNew
        ? [tpl, ...prev.standardizedTemplates]
        : prev.standardizedTemplates.map((t) => (t.id === tpl.id ? tpl : t)),
      auditLog: appendAudit(prev, {
        action: isNew ? 'CREATE_STANDARDIZED_TEMPLATE' : 'UPDATE_STANDARDIZED_TEMPLATE',
        entityType: 'TEMPLATE',
        entityId: tpl.id,
        confidentiality: tpl.confidentiality,
        summary: `${isNew ? 'Created' : 'Updated'} standardized template ${tpl.templateCode} (v${tpl.currentVersion}).`,
      }),
    }));
  };

  const handleSaveStandardizedReport = async (rep: StandardizedReportInstance, isNew: boolean): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to save standardized reports.' };
    const prevState = stateRef.current;
    const strict = prevState.config.enforceStrictLocationScope;
    const existing = prevState.standardizedReports.find((r) => r.id === rep.id);
    if (
      existing &&
      (existing.status === 'APPROVED' || existing.status === 'ARCHIVED') &&
      rep.status === existing.status
    ) {
      const msg = `Report ${rep.reportCode} is ${existing.status} and immutable. Branch an authorized revision draft instead.`;
      rejectAction('SAVE_STANDARDIZED_REPORT_IMMUTABLE', msg, 'REPORT', rep.id, rep.confidentiality);
      return { ok: false, error: msg };
    }
    const periodChk = checkReportingPeriodSubmissionWindow(
      prevState.reportingPeriods,
      rep.reportingPeriodId,
      actor,
      (rep as StandardizedReportInstance & { periodOverrideReason?: string }).periodOverrideReason
    );
    if (!periodChk.allowed) {
      const msg = periodChk.reason || 'Reporting period is closed for submissions.';
      rejectAction('SAVE_STANDARDIZED_REPORT_PERIOD_CLOSED', msg, 'REPORT', rep.id, rep.confidentiality);
      return { ok: false, error: msg };
    }
    const guard = canMutateStandardizedReport(
      actor,
      rep,
      isNew,
      existing,
      prevState.locations,
      strict
    );
    if (!guard.allowed) {
      const msg = guard.reason || 'Standardized report mutation denied.';
      rejectAction('SAVE_STANDARDIZED_REPORT', msg, 'REPORT', rep.id, rep.confidentiality);
      return { ok: false, error: msg };
    }

    if (isNew || rep.status === 'APPROVED') {
      const dup = checkDuplicateSubmissionConflict(prevState.standardizedReports, rep);
      if (dup.conflict) {
        const msg = dup.reason || 'Duplicate approved submission blocked.';
        rejectAction('DUPLICATE_STANDARDIZED_REPORT', msg, 'REPORT', rep.id, rep.confidentiality);
        return { ok: false, error: msg };
      }
    }

    const audit = evaluateReportIntegrity(rep, prevState, prevState.standardizedTemplates);
    if (rep.status === 'APPROVED' && (audit.errorCount > 0 || audit.readinessForApproval === 'BLOCKED')) {
      const msg = `Approval blocked: Data Quality Score ${audit.dataQualityScore}/100 with ${audit.errorCount} critical error(s).`;
      rejectAction('APPROVE_BLOCKED_REPORT', msg, 'REPORT', rep.id, rep.confidentiality);
      return { ok: false, error: msg };
    }

    const statusChanged = Boolean(existing && existing.status !== rep.status);
    return commitAndQueueMutationDurable({
      updater: (prev) => {
        const auditedRep: StandardizedReportInstance = {
          ...rep,
          lastIntegrityAudit: {
            score: audit.dataQualityScore,
            checkedAt: audit.checkedAt,
            errorCount: audit.errorCount,
            warningCount: audit.warningCount,
            varianceWarnings: audit.actualVsPlanVarianceWarnings,
            monthlyQuarterlyDiscrepancies: audit.monthlyQuarterlyDiscrepancies,
          },
        };
        const wfAlert = statusChanged
          ? buildWorkflowNotificationPayload({
              actor,
              entityKind: 'STANDARDIZED_REPORT',
              entityId: auditedRep.id,
              entityCode: auditedRep.reportCode,
              entityTitle: `${auditedRep.header.institutionName} (${auditedRep.header.reportingMonth || auditedRep.templateCode})`,
              confidentiality: auditedRep.confidentiality,
              fromStatus: existing!.status,
              toStatus: auditedRep.status,
              comment: auditedRep.returnReason,
              targetRoute: 'approvals',
            })
          : null;
        return {
          ...prev,
          standardizedReports: isNew
            ? [auditedRep, ...prev.standardizedReports]
            : prev.standardizedReports.map((r) => (r.id === auditedRep.id ? auditedRep : r)),
          notifications: wfAlert ? [wfAlert, ...prev.notifications].slice(0, 200) : prev.notifications,
          auditLog: appendAudit(prev, {
            action: isNew ? 'CREATE_STANDARDIZED_REPORT' : `SAVE_STANDARDIZED_REPORT_${auditedRep.status}`,
            entityType: 'REPORT',
            entityId: auditedRep.id,
            confidentiality: auditedRep.confidentiality,
            previousState: existing?.status,
            newState: auditedRep.status,
            decision: statusChanged
              ? classifyWorkflowActionName(existing!.status, auditedRep.status)
              : undefined,
            justification: statusChanged ? auditedRep.returnReason : undefined,
            workflowDefinitionId: statusChanged ? ACTIVE_WORKFLOW_DEFINITION_ID : undefined,
            workflowVersion: statusChanged ? ACTIVE_WORKFLOW_VERSION : undefined,
            summary: `${isNew ? 'Created' : 'Saved'} standardized report ${auditedRep.reportCode} (${auditedRep.status}, template v${auditedRep.templateVersion}, integrity score ${audit.dataQualityScore}/100).`,
          }),
        };
      },
      entityType: 'STANDARDIZED_REPORT',
      operation: 'UPSERT',
      entityId: rep.id,
      payload: rep as unknown as Record<string, unknown>,
      baseUpdatedAt: existing?.updatedAt,
      confidential: rep.confidentiality === 'CONFIDENTIAL_M15',
    });
  };

  const handleEscalateWorkflowItem = async (input: {
    entityKind: WorkflowEntityKind;
    entityId: string;
    entityCode: string;
    entityTitle: string;
    confidentiality: ConfidentialityTier;
    overdueDays: number;
    escalatedToRole: UserAccount['roleCode'];
    reason: string;
  }) => {
    const actor = requireAuthenticated();
    if (!actor) return;
    const escalationAlert = buildEscalationNotificationPayload({
      actor,
      entityId: input.entityId,
      entityCode: input.entityCode,
      entityTitle: input.entityTitle,
      confidentiality: input.confidentiality,
      escalatedToRole: input.escalatedToRole,
      overdueDays: input.overdueDays,
      reason: input.reason,
    });
    const escalationRec = appendLocalEscalationRecord(stateRef.current, actor, {
      entityType: input.entityKind === 'M15_CASE' ? 'RECORD' : input.entityKind,
      entityId: input.entityId,
      escalatedToRole: input.escalatedToRole,
      overdueDays: input.overdueDays,
      reason: input.reason,
    });
    commitState((prev) => ({
      ...prev,
      escalations: [escalationRec, ...(prev.escalations || [])],
      notifications: [escalationAlert, ...prev.notifications].slice(0, 200),
      auditLog: appendAudit(prev, {
        action: 'WORKFLOW_ESCALATION_RAISED',
        entityType: 'WORKFLOW',
        entityId: input.entityId,
        confidentiality: input.confidentiality,
        decision: 'ESCALATE',
        justification: input.reason,
        workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
        workflowVersion: ACTIVE_WORKFLOW_VERSION,
        summary: `Escalated ${input.entityCode} to ${input.escalatedToRole} (${input.overdueDays}d overdue). Status unchanged — manual review required.`,
      }),
    }));
    void saveStateDurableAsync(stateRef.current);
  };

  const handlePublishConfigVersion = async (payload: {
    config: Partial<OrganizationConfig>;
    effectiveFrom: string;
    changeReason: string;
  }): Promise<{ ok: true; version: ConfigurationVersionSnapshot } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to publish configuration versions.' };
    const res = await publishLocalConfigurationVersion(stateRef.current, actor, payload);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist configuration snapshot.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, version: res.version };
  };

  const handleRollbackConfigVersion = async (
    versionNumber: number,
    reason: string
  ): Promise<{ ok: true; restoredVersion: ConfigurationVersionSnapshot } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to roll back configuration versions.' };
    const res = await rollbackLocalConfigurationVersion(stateRef.current, actor, versionNumber, reason);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist configuration rollback.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, restoredVersion: res.restoredVersion };
  };

  const handleCreateDelegation = async (payload: {
    delegatorUserId: string;
    delegateUserId: string;
    scopeType: NonNullable<CentralAppState['delegations']>[number]['scopeType'];
    scopeLocationId: string;
    scopeDepartmentId?: string | null;
    reason: string;
    effectiveFrom: number;
    effectiveTo: number;
  }): Promise<
    | { ok: true; delegation: NonNullable<CentralAppState['delegations']>[number] }
    | { ok: false; error: string }
  > => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to authorize delegations.' };
    const res = createLocalDelegation(stateRef.current, actor, payload);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist workflow delegation.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, delegation: res.delegation };
  };

  const handleRevokeDelegation = async (
    delegationId: string,
    reason: string
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to revoke delegations.' };
    const res = revokeLocalDelegation(stateRef.current, actor, delegationId, reason);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist delegation revocation.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true };
  };

  const handleIssueRoleGrant = async (payload: {
    userId: string;
    roleCode: RoleCode;
    proposedRoleCode?: string | null;
    scopeType: ScopeType;
    scopeDepartmentId?: string | null;
    scopeOrgUnitId?: string | null;
    scopeLocationId: string;
    assignedEntityIds?: string[];
    effectiveFrom: number;
    effectiveTo?: number | null;
    grantReason: string;
  }): Promise<{ ok: true; grant: UserRoleGrantRecord } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to issue role grants.' };
    const res = issueLocalUserRoleGrant(stateRef.current, actor, payload);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist user role grant.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, grant: res.grant };
  };

  const handleRevokeRoleGrant = async (
    grantId: string,
    reason: string
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to revoke role grants.' };
    const res = revokeLocalUserRoleGrant(stateRef.current, actor, grantId, reason);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist grant revocation.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true };
  };

  const handleReconcileProposedRole = async (payload: {
    code: string;
    mappedRuntimeRole: RoleCode | null;
    approvalStatus: 'RECONCILED_RUNTIME_MAPPED' | 'PENDING_DEC_005_DEC_011';
    authorizationNote: string;
    decisionRef?: string;
  }): Promise<{ ok: true; entry: RoleReconciliationEntry } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to reconcile proposed roles.' };
    const res = reconcileLocalProposedRole(stateRef.current, actor, payload);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist role reconciliation.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, entry: res.entry };
  };

  const handleReconcileAllPendingRoles = async (payload: {
    authorizationNote: string;
    customMappings?: Record<string, RoleCode>;
    resolveDecisions?: boolean;
  }): Promise<{ ok: true; reconciledCount: number } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to complete role reconciliation.' };
    const res = reconcileAllPendingProposedRoles(stateRef.current, actor, payload);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist batch role reconciliation.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, reconciledCount: res.reconciledCount };
  };

  const handleResolveDecision = async (payload: {
    decisionId: string;
    status: 'APPROVED' | 'REQUIRES_INSTITUTIONAL_DECISION';
    approvalAttachment: string;
  }): Promise<{ ok: true; decision: InstitutionalDecisionEntry } | { ok: false; error: string }> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required to record institutional decisions.' };
    const res = resolveLocalInstitutionalDecision(stateRef.current, actor, payload);
    if (!res.ok) return res;
    const committed = commitState(() => res.nextState);
    if (!committed.ok) {
      return { ok: false, error: committed.error || 'Failed to persist institutional decision.' };
    }
    void saveStateDurableAsync(stateRef.current);
    return { ok: true, decision: res.decision };
  };

  const handleExecuteDelegatedDecision = async (input: {
    entityType:
      | 'RECORD'
      | 'STANDARDIZED_REPORT'
      | 'O4_REPORT'
      | 'LEGACY_REPORT'
      | 'PLAN'
      | 'DOCUMENT'
      | 'TASK'
      | 'INDICATOR';
    entityId: string;
    entityCode: string;
    nextStatus: string;
    comment?: string;
    delegationId: string;
  }): Promise<SaveOperationResult> => {
    const actor = requireAuthenticated();
    if (!actor) return { ok: false, error: 'Authentication required for delegated decision.' };
    const prevState = stateRef.current;
    const strict = prevState.config.enforceStrictLocationScope;
    const now = Date.now();

    const validateAndDeriveDelegator = (meta: {
      createdByUserId: string;
      locationId: string;
      confidentiality: ConfidentialityTier;
    }) => {
      const check = validateLocalDelegationForEntity({
        state: prevState,
        delegateUser: actor,
        delegationId: input.delegationId,
        entityCreatedByUserId: meta.createdByUserId,
        entityLocationId: meta.locationId,
        confidentiality: meta.confidentiality,
      });
      if (!check.ok) return check;
      const delegatedActor: UserAccount = {
        ...check.delegator,
        assignedLocationId: check.delegation.scopeLocationId || check.delegator.assignedLocationId,
      };
      return { ok: true as const, delegation: check.delegation, delegator: check.delegator, delegatedActor };
    };

    if (input.entityType === 'RECORD') {
      const target = prevState.records.find((r) => r.id === input.entityId);
      if (!target) return { ok: false, error: 'Operational record not found.' };
      const del = validateAndDeriveDelegator(target);
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as RecordVerificationStatus;
      const guard = canTransitionOperationalRecord(del.delegatedActor, target, nextStatus, prevState.locations, strict);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated transition denied.' };
      const res = await commitAndQueueMutationDurable({
        updater: (prev) => ({
          ...prev,
          records: prev.records.map((r) =>
            r.id === target.id
              ? {
                  ...r,
                  status: nextStatus,
                  verifiedByUserId: nextStatus === 'VERIFIED' ? actor.id : r.verifiedByUserId,
                  approvedByUserId: nextStatus === 'APPROVED' ? actor.id : r.approvedByUserId,
                  returnReason: nextStatus === 'RETURNED' || nextStatus === 'REJECTED' ? input.comment : r.returnReason,
                  updatedAt: now,
                }
              : r
          ),
          auditLog: appendAudit(prev, {
            action: `DELEGATED_TRANSITION_${target.module}_${nextStatus}`,
            entityType: 'RECORD',
            entityId: target.id,
            confidentiality: target.confidentiality,
            previousState: target.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(target.status, nextStatus),
            justification: input.comment,
            workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
            workflowVersion: ACTIVE_WORKFLOW_VERSION,
            summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.referenceCode} ${target.status} -> ${nextStatus}.`,
          }),
        }),
        entityType: 'RECORD',
        operation: 'TRANSITION',
        entityId: target.id,
        payload: { status: nextStatus, reason: input.comment, delegationId: del.delegation.id },
        baseUpdatedAt: target.updatedAt,
        confidential: target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15',
      });
      if (res.ok && (target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15')) {
        queueVaultSeal();
      }
      return res;
    }

    if (input.entityType === 'STANDARDIZED_REPORT') {
      const target = prevState.standardizedReports.find((r) => r.id === input.entityId);
      if (!target) return { ok: false, error: 'Standardized report not found.' };
      const del = validateAndDeriveDelegator(target);
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as StandardizedReportInstance['status'];
      const candidate: StandardizedReportInstance = {
        ...target,
        status: nextStatus,
        approvedByUserId: nextStatus === 'APPROVED' ? actor.id : target.approvedByUserId,
        returnReason: input.comment || target.returnReason,
        updatedAt: now,
      };
      const guard = canMutateStandardizedReport(del.delegatedActor, candidate, false, target, prevState.locations, strict);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated standardized report transition denied.' };
      if (nextStatus === 'APPROVED') {
        const audit = evaluateReportIntegrity(candidate, prevState, prevState.standardizedTemplates);
        if (audit.errorCount > 0 || audit.readinessForApproval === 'BLOCKED') {
          return { ok: false, error: `Approval blocked: Data Quality Score ${audit.dataQualityScore}/100.` };
        }
      }
      return commitAndQueueMutationDurable({
        updater: (prev) => ({
          ...prev,
          standardizedReports: prev.standardizedReports.map((r) => (r.id === target.id ? candidate : r)),
          auditLog: appendAudit(prev, {
            action: `DELEGATED_STD_REPORT_${nextStatus}`,
            entityType: 'REPORT',
            entityId: target.id,
            confidentiality: target.confidentiality,
            previousState: target.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(target.status, nextStatus),
            justification: input.comment,
            workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
            workflowVersion: ACTIVE_WORKFLOW_VERSION,
            summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.reportCode} ${target.status} -> ${nextStatus}.`,
          }),
        }),
        entityType: 'STANDARDIZED_REPORT',
        operation: 'UPSERT',
        entityId: target.id,
        payload: candidate as unknown as Record<string, unknown>,
        baseUpdatedAt: target.updatedAt,
        confidential: target.confidentiality === 'CONFIDENTIAL_M15',
      });
    }

    if (input.entityType === 'LEGACY_REPORT') {
      const target = prevState.reports.find((r) => r.id === input.entityId);
      if (!target) return { ok: false, error: 'Institutional report not found.' };
      const del = validateAndDeriveDelegator(target);
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as Report['status'];
      const guard = canTransitionReportStatus(del.delegatedActor, target, nextStatus, prevState.locations, strict);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated report transition denied.' };
      const committed = commitState((prev) => ({
        ...prev,
        reports: prev.reports.map((r) =>
          r.id === target.id
            ? {
                ...r,
                status: nextStatus,
                approvedByUserId: nextStatus === 'APPROVED' ? actor.id : r.approvedByUserId,
                returnReason: input.comment || r.returnReason,
                updatedAt: now,
              }
            : r
        ),
        auditLog: appendAudit(prev, {
          action: `DELEGATED_REPORT_${nextStatus}`,
          entityType: 'REPORT',
          entityId: target.id,
          confidentiality: target.confidentiality,
          previousState: target.status,
          newState: nextStatus,
          decision: classifyWorkflowActionName(target.status, nextStatus),
          justification: input.comment,
          summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.reportCode} ${target.status} -> ${nextStatus}.`,
        }),
      }));
      void saveStateDurableAsync(stateRef.current);
      return committed;
    }

    if (input.entityType === 'O4_REPORT') {
      const target = prevState.o4Reports.find((r) => r.id === input.entityId);
      if (!target) return { ok: false, error: 'O4 report not found.' };
      const del = validateAndDeriveDelegator(target);
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as O4Report['status'];
      const guard = canTransitionReportStatus(del.delegatedActor, target, nextStatus, prevState.locations, strict);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated O4 transition denied.' };
      const committed = commitState((prev) => ({
        ...prev,
        o4Reports: prev.o4Reports.map((r) =>
          r.id === target.id
            ? { ...r, status: nextStatus, returnReason: input.comment || r.returnReason, updatedAt: now }
            : r
        ),
        auditLog: appendAudit(prev, {
          action: `DELEGATED_O4_REPORT_${nextStatus}`,
          entityType: 'O4_REPORT',
          entityId: target.id,
          confidentiality: target.confidentiality,
          previousState: target.status,
          newState: nextStatus,
          decision: classifyWorkflowActionName(target.status, nextStatus),
          justification: input.comment,
          summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.o4ReportCode} ${target.status} -> ${nextStatus}.`,
        }),
      }));
      void saveStateDurableAsync(stateRef.current);
      return committed;
    }

    if (input.entityType === 'PLAN') {
      const applyPlanCollection = async <
        T extends {
          id: string;
          planCode: string;
          status: StrategicPlan['status'];
          createdByUserId: string;
          locationId: string;
          returnReason?: string;
          updatedAt: number;
        }
      >(
        list: T[],
        tier: string,
        key: 'strategicPlans' | 'annualPlans' | 'quarterlyPlans' | 'monthlyPlans' | 'weeklyPlans'
      ): Promise<SaveOperationResult | null> => {
        const target = list.find((p) => p.id === input.entityId);
        if (!target) return null;
        const del = validateAndDeriveDelegator({ ...target, confidentiality: 'PUBLIC_INTERNAL' });
        if (!del.ok) return { ok: false, error: del.error };
        const nextStatus: StrategicPlan['status'] =
          input.nextStatus === 'VERIFIED' ? 'SUPERVISOR_REVIEW' : (input.nextStatus as StrategicPlan['status']);
        const guard = canTransitionPlanStatus(del.delegatedActor, target, nextStatus, prevState.locations, strict);
        if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated plan transition denied.' };
        const nextPlan: T = {
          ...target,
          status: nextStatus,
          returnReason: input.comment || target.returnReason,
          updatedAt: now,
        };
        return commitAndQueueMutationDurable({
          updater: (prev) => ({
            ...prev,
            [key]: (prev[key] as unknown as T[]).map((p) => (p.id === target.id ? nextPlan : p)),
            auditLog: appendAudit(prev, {
              action: `DELEGATED_PLAN_${nextStatus}`,
              entityType: 'PLAN',
              entityId: target.id,
              confidentiality: 'PUBLIC_INTERNAL',
              previousState: target.status,
              newState: nextStatus,
              decision: classifyWorkflowActionName(target.status, nextStatus),
              justification: input.comment,
              summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.planCode} ${target.status} -> ${nextStatus}.`,
            }),
          }),
          entityType: 'PLAN',
          operation: 'UPSERT',
          entityId: target.id,
          payload: { ...nextPlan, tier },
          baseUpdatedAt: target.updatedAt,
        });
      };

      const planResult =
        (await applyPlanCollection(prevState.strategicPlans, 'STRATEGIC', 'strategicPlans')) ||
        (await applyPlanCollection(prevState.annualPlans, 'ANNUAL', 'annualPlans')) ||
        (await applyPlanCollection(prevState.quarterlyPlans, 'QUARTERLY', 'quarterlyPlans')) ||
        (await applyPlanCollection(prevState.monthlyPlans, 'MONTHLY', 'monthlyPlans')) ||
        (await applyPlanCollection(prevState.weeklyPlans, 'WEEKLY', 'weeklyPlans'));
      return planResult || { ok: false, error: 'Plan item not found for delegated transition.' };
    }

    if (input.entityType === 'DOCUMENT') {
      const target = prevState.documents.find((d) => d.id === input.entityId);
      if (!target) return { ok: false, error: 'Controlled document not found.' };
      const del = validateAndDeriveDelegator(target);
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as DocumentRecord['status'];
      const candidate: DocumentRecord = {
        ...target,
        status: nextStatus,
        approvedByUserId: nextStatus === 'APPROVED' ? actor.id : target.approvedByUserId,
        returnReason: input.comment || target.returnReason,
        updatedAt: now,
      };
      const guard = canMutateDocumentRecord(del.delegatedActor, candidate, false, target, prevState.locations, strict);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated document transition denied.' };
      const res = await commitAndQueueMutationDurable({
        updater: (prev) => ({
          ...prev,
          documents: prev.documents.map((d) => (d.id === target.id ? candidate : d)),
          auditLog: appendAudit(prev, {
            action: `DELEGATED_DOCUMENT_${nextStatus}`,
            entityType: 'DOCUMENT',
            entityId: target.id,
            confidentiality: target.confidentiality,
            previousState: target.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(target.status, nextStatus),
            justification: input.comment,
            summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.docCode} ${target.status} -> ${nextStatus}.`,
          }),
        }),
        entityType: 'DOCUMENT',
        operation: 'UPSERT',
        entityId: target.id,
        payload: candidate as unknown as Record<string, unknown>,
        baseUpdatedAt: target.updatedAt,
        confidential: target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15',
      });
      if (res.ok && (target.module === 'M15' || target.confidentiality === 'CONFIDENTIAL_M15')) {
        queueVaultSeal();
      }
      return res;
    }

    if (input.entityType === 'TASK') {
      const target = prevState.tasks.find((t) => t.id === input.entityId);
      if (!target) return { ok: false, error: 'Task not found.' };
      const del = validateAndDeriveDelegator({ ...target, confidentiality: 'PUBLIC_INTERNAL' });
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as TaskRecord['status'];
      const guard = canTransitionTask(del.delegatedActor, target, nextStatus);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated task transition denied.' };
      const candidate: TaskRecord = {
        ...target,
        status: nextStatus,
        approvedByUserId: nextStatus === 'APPROVED' ? actor.id : target.approvedByUserId,
        returnReason: input.comment || target.returnReason,
        updatedAt: now,
      };
      return commitAndQueueMutationDurable({
        updater: (prev) => ({
          ...prev,
          tasks: prev.tasks.map((t) => (t.id === target.id ? candidate : t)),
          auditLog: appendAudit(prev, {
            action: `DELEGATED_TASK_${nextStatus}`,
            entityType: 'TASK',
            entityId: target.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: target.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(target.status, nextStatus),
            justification: input.comment,
            summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): task "${target.title}" ${target.status} -> ${nextStatus}.`,
          }),
        }),
        entityType: 'TASK',
        operation: 'UPSERT',
        entityId: target.id,
        payload: candidate as unknown as Record<string, unknown>,
        baseUpdatedAt: target.updatedAt,
      });
    }

    if (input.entityType === 'INDICATOR') {
      const target = prevState.indicators.find((i) => i.id === input.entityId);
      if (!target) return { ok: false, error: 'Indicator not found.' };
      const del = validateAndDeriveDelegator({ ...target, confidentiality: 'PUBLIC_INTERNAL' });
      if (!del.ok) return { ok: false, error: del.error };
      const nextStatus = input.nextStatus as RecordVerificationStatus;
      const guard = canTransitionIndicatorRecord(del.delegatedActor, target, nextStatus, prevState.locations, strict);
      if (!guard.allowed) return { ok: false, error: guard.reason || 'Delegated indicator transition denied.' };
      return commitAndQueueMutationDurable({
        updater: (prev) => ({
          ...prev,
          indicators: prev.indicators.map((i) =>
            i.id === target.id
              ? {
                  ...i,
                  status: nextStatus,
                  formulaLocked: nextStatus === 'VERIFIED' || nextStatus === 'APPROVED' ? true : i.formulaLocked,
                  verifiedByUserId: nextStatus === 'VERIFIED' ? actor.id : i.verifiedByUserId,
                  approvedByUserId: nextStatus === 'APPROVED' ? actor.id : i.approvedByUserId,
                  returnReason: input.comment || i.returnReason,
                  updatedAt: now,
                }
              : i
          ),
          auditLog: appendAudit(prev, {
            action: `DELEGATED_INDICATOR_${nextStatus}`,
            entityType: 'INDICATOR',
            entityId: target.id,
            confidentiality: 'PUBLIC_INTERNAL',
            previousState: target.status,
            newState: nextStatus,
            decision: classifyWorkflowActionName(target.status, nextStatus),
            justification: input.comment,
            summary: `Delegated (${del.delegator.name} -> ${actor.name}, ${del.delegation.id}): ${target.code} ${target.status} -> ${nextStatus}.`,
          }),
        }),
        entityType: 'INDICATOR',
        operation: 'TRANSITION',
        entityId: target.id,
        payload: { status: nextStatus, reason: input.comment, delegationId: del.delegation.id },
        baseUpdatedAt: target.updatedAt,
      });
    }

    return { ok: false, error: `Unsupported delegated entity type: ${input.entityType}` };
  };

  const activeAlertsCount = state.notifications.filter(
    (n) =>
      !n.dismissed &&
      (!n.snoozedUntil || n.snoozedUntil < Date.now()) &&
      (!n.requiredRoles || n.requiredRoles.includes(currentUser.roleCode)) &&
      (!n.confidentiality || canReadConfidential(currentUser, n.confidentiality))
  ).length;

  const moduleRoutesMap: Record<string, ModuleCode> = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(MODULE_ROUTE_TO_CODE).filter(([, code]) => code !== 'M14')
      ),
    []
  );

  const activeDepartmentCode =
    navPrefillContext?.departmentCode || state.preferences.activeDepartmentCode || 'ALL';
  const activeActivityLabel = useMemo(() => {
    const id =
      navPrefillContext?.canonicalActivityId || state.preferences.activeCanonicalActivityId;
    if (!id) return undefined;
    const found = APPROVED_CANONICAL_ACTIVITIES.find((a) => a.canonicalActivityId === id);
    return found ? `${found.canonicalActivityId} · ${found.sourceWording}` : undefined;
  }, [navPrefillContext?.canonicalActivityId, state.preferences.activeCanonicalActivityId]);

  const handleChangeLanguage = useCallback(
    (lang: SupportedLanguage) => {
      commitState((prev) => ({
        ...prev,
        preferences: { ...prev.preferences, preferredLanguage: lang },
      }));
      setLiveAnnouncement(`Language switched to ${lang.toUpperCase()}.`);
    },
    [commitState]
  );

  const handleChangeTextScale = useCallback(
    (scale: 'standard' | 'large') => {
      commitState((prev) => ({
        ...prev,
        preferences: { ...prev.preferences, textScale: scale },
      }));
      setLiveAnnouncement(`Text scale set to ${scale}.`);
    },
    [commitState]
  );

  const handleChangeHighContrast = useCallback(
    (hc: boolean) => {
      commitState((prev) => ({
        ...prev,
        preferences: { ...prev.preferences, highContrast: hc },
      }));
      setLiveAnnouncement(`High contrast mode ${hc ? 'enabled' : 'disabled'}.`);
    },
    [commitState]
  );

  // Enforce AuthGateScreen whenever no verified local session is unlocked (DEF-01)
  if (!authenticatedUser) {
    return (
      <I18nProvider language={activeLanguage} onChangeLanguage={handleChangeLanguage}>
        <AuthGateScreen
          organizationName={state.config.organizationName}
          users={state.users}
          suggestedUserId={state.currentUserId}
          lockReason={authLockReason}
          onAuthenticate={handleAuthenticate}
          onClaimFirstRunAccount={handleClaimFirstRunAccount}
        />
      </I18nProvider>
    );
  }

  return (
    <I18nProvider language={activeLanguage} onChangeLanguage={handleChangeLanguage}>
      <AppShell
        route={route}
        subTab={subTab}
        currentUser={currentUser}
        isOnline={false}
        lastSavedAt={state.lastSavedAt}
        activeAlertsCount={activeAlertsCount}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebarCollapsed={() => setSidebarCollapsed((v) => !v)}
        mobileMenuOpen={mobileMenuOpen}
        onSetMobileMenuOpen={setMobileMenuOpen}
        canGoBack={navHistory.length > 0}
        onBack={handleGoBack}
        onNavigate={navigate}
        onLockSession={() => handleLockSession('Workspace session locked by operator.')}
        activeDepartmentCode={activeDepartmentCode}
        activeActivityLabel={activeActivityLabel}
        textScale={textScale}
        onChangeTextScale={handleChangeTextScale}
        highContrast={highContrast}
        onChangeHighContrast={handleChangeHighContrast}
      >
        <LiveAnnouncementRegion message={liveAnnouncement} />
        {persistenceFailure && (
          <div className="mb-4 no-print">
            <InlineAlert
              tone="danger"
              title="Offline Storage Save Failed — Draft Preserved"
              action={
                <div className="flex items-center gap-2">
                  {persistenceFailure.retryFn && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        void persistenceFailure.retryFn?.();
                      }}
                    >
                      Retry Save
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => setPersistenceFailure(null)}>
                    Dismiss
                  </Button>
                </div>
              }
            >
              {persistenceFailure.message}
              {persistenceFailure.errorCode ? ` (${persistenceFailure.errorCode})` : ''}
            </InlineAlert>
          </div>
        )}
        {accessViolation && (
          <div className="mb-4 no-print">
            <InlineAlert
              tone="danger"
              title="Authorization & Integrity Guardrail"
              action={
                <Button variant="ghost" size="sm" onClick={() => setAccessViolation(null)}>
                  Dismiss
                </Button>
              }
            >
              {accessViolation}
            </InlineAlert>
          </div>
        )}

        {route === 'home' && (
          <HomeScreen
            state={state}
            currentUser={currentUser}
            onNavigate={navigate}
            activeDepartmentCode={activeDepartmentCode}
            onUpdateDepartmentContext={(deptCode) => {
              setNavPrefillContext((prev) => ({ ...prev, departmentCode: deptCode }));
              commitState((prev) => ({
                ...prev,
                preferences: { ...prev.preferences, activeDepartmentCode: deptCode },
              }));
              setLiveAnnouncement(`Department filter set to ${deptCode}.`);
            }}
            onUpdatePeriodFilter={(p) =>
              commitState((prev) => ({
                ...prev,
                preferences: { ...prev.preferences, activeReportingPeriodFilter: p },
              }))
            }
          />
        )}

        {route === 'dashboard' && (
          <DashboardView state={state} currentUser={currentUser} onNavigate={navigate} />
        )}

        {(route === 'apps' || route in moduleRoutesMap) && (
          <ActivityViews
            mode={route === 'apps' ? 'apps' : moduleRoutesMap[route]}
            state={state}
            currentUser={currentUser}
            initialSubTab={subTab}
            prefillContext={navPrefillContext}
            onNavigate={navigate}
            onSaveRecord={handleSaveRecord}
            onDeleteRecord={handleDeleteRecord}
            onTransitionRecord={handleTransitionRecord}
            onCreateLinkedDocument={handleCreateLinkedDocument}
          />
        )}

      {route === 'm14' && (
        <MeIndicatorsView
          state={state}
          currentUser={currentUser}
          onSaveIndicator={handleSaveIndicator}
          onTransitionIndicator={handleTransitionIndicator}
        />
      )}

      {route === 'agtools' && (
        <AgToolsView
          state={state}
          defaultLocationId={currentUser.assignedLocationId}
          onAddCalendarPlan={(plan: CropCalendarPlan) => {
            if (!getRoleProfile(currentUser.roleCode).canCreateOperational) {
              rejectAction('ADD_CROP_CALENDAR', 'Role cannot create crop calendar plans.', 'PLAN', plan.id);
              return;
            }
            commitState((prev) => ({
              ...prev,
              cropCalendarPlans: [plan, ...prev.cropCalendarPlans],
            }));
          }}
          onSaveWeatherEntry={(entry: WeatherCacheEntry) =>
            commitState((prev) => ({
              ...prev,
              weatherCache: [
                entry,
                ...prev.weatherCache.filter((w) => w.locationId !== entry.locationId),
              ],
            }))
          }
          onCreateCalcTask={(title, description, locationId) => {
            handleSaveTask(
              {
                id: `tsk-calc-${Date.now()}`,
                title,
                description,
                horizon: 'WEEKLY',
                module: 'M01',
                locationId,
                assigneeUserId: currentUser.id,
                dueDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
                priority: 'MEDIUM',
                status: 'OPEN',
                organizationUnitId: state.config.organizationUnitId,
                createdByUserId: currentUser.id,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
              true
            );
            navigate('tasks');
          }}
        />
      )}

      {route === 'documents' && (
        <DocumentManagerView
          state={state}
          currentUser={currentUser}
          initialMode={subTab}
          onSaveDocument={handleSaveDocument}
          onDeleteDocument={handleDeleteDocument}
          onDistributeDocument={handleDistributeDocument}
          onAttachmentSaved={handleAttachmentSaved}
        />
      )}

      {(route === 'planning' || route === 'tasks') && (
        <PlanningManagementWorkspace
          state={state}
          currentUser={currentUser}
          initialSubTab={route === 'tasks' ? 'my_tasks' : subTab}
          prefillContext={navPrefillContext}
          onNavigate={navigate}
          onSaveStrategicPlan={handleSaveStrategicPlan}
          onSaveAnnualPlan={handleSaveAnnualPlan}
          onSaveQuarterlyPlan={handleSaveQuarterlyPlan}
          onBatchSaveQuarterlyPlans={handleBatchSaveQuarterlyPlans}
          onSaveMonthlyPlan={handleSaveMonthlyPlan}
          onSaveWeeklyPlan={handleSaveWeeklyPlan}
          onSaveTask={handleSaveTask}
          onSavePerformanceIndicator={handleSavePerformanceIndicator}
          onSaveMonitoringRecord={handleSaveMonitoringRecord}
          onSaveBudgetAllocation={handleSaveBudgetAllocation}
          onSaveCorrectiveAction={handleSaveCorrectiveAction}
          onTransitionRecord={handleTransitionRecord}
          onTransitionIndicator={handleTransitionIndicator}
        />
      )}

      {route === 'approvals' && (
        <ApprovalsWorkspace
          state={state}
          currentUser={currentUser}
          onNavigate={navigate}
          onTransitionRecord={handleTransitionRecord}
          onTransitionIndicator={handleTransitionIndicator}
          onSaveTask={handleSaveTask}
          onSaveDocument={handleSaveDocument}
          onSaveStrategicPlan={handleSaveStrategicPlan}
          onSaveAnnualPlan={handleSaveAnnualPlan}
          onSaveQuarterlyPlan={handleSaveQuarterlyPlan}
          onSaveMonthlyPlan={handleSaveMonthlyPlan}
          onSaveWeeklyPlan={handleSaveWeeklyPlan}
          onSaveReport={handleSaveReport}
          onSaveO4Report={handleSaveO4Report}
          onSaveStandardizedReport={handleSaveStandardizedReport}
          onEscalateItem={handleEscalateWorkflowItem}
          onExecuteDelegatedDecision={handleExecuteDelegatedDecision}
        />
      )}

      {route === 'hr' && (
        <HrManagementView
          state={state}
          currentUser={currentUser}
          onSaveStaff={handleSaveStaff}
          onDeleteStaff={handleDeleteStaff}
        />
      )}

      {route === 'locations' && (
        <LocationAdministrationView
          state={state}
          currentUser={currentUser}
          initialSubTab={subTab}
          onAddLocation={handleAddLocation}
          onDeleteLocation={handleDeleteLocation}
          onUpdateLocationUnit={handleUpdateLocationUnit}
          onVerifyAllPendingLocations={handleVerifyAllPendingLocations}
          onCommitGeoImport={handleCommitGeoImport}
          onRollbackGeoImport={handleRollbackGeoImport}
        />
      )}

      {route === 'reports' && (
        <StandardizedReportingWorkspace
          state={state}
          currentUser={currentUser}
          initialSubTab={subTab}
          prefillContext={navPrefillContext}
          onNavigate={navigate}
          onSaveReportingPeriod={handleSaveReportingPeriod}
          onSaveReportTemplate={handleSaveReportTemplate}
          onSaveReport={handleSaveReport}
          onSaveO4Template={handleSaveO4Template}
          onSaveO4Report={handleSaveO4Report}
          onSaveStandardizedTemplate={handleSaveStandardizedTemplate}
          onSaveStandardizedReport={handleSaveStandardizedReport}
        />
      )}

      {(route === 'configuration' ||
        route === 'notifications' ||
        route === 'search' ||
        route === 'profile' ||
        route === 'users' ||
        route === 'audit' ||
        route === 'storage') && (
        <GovernanceAndCommandCentre
          mode={route}
          state={state}
          currentUser={currentUser}
          onNavigate={navigate}
          onLockSession={() => handleLockSession('Locked session to switch operator account.')}
          textScale={textScale}
          onChangeTextScale={handleChangeTextScale}
          highContrast={highContrast}
          onChangeHighContrast={handleChangeHighContrast}
          onSaveUser={(user, isNew) => {
            const actor = requireAuthenticated();
            if (!actor) return;
            const profile = getRoleProfile(actor.roleCode);
            if (!profile.canManageUsers) {
              // Non-admins may ONLY update their own passcode credentials (no role/status escalation)
              if (isNew || user.id !== actor.id) {
                rejectAction(
                  'SAVE_USER',
                  'User provisioning and cross-account edits require the ADMIN role.',
                  'USER',
                  user.id
                );
                return;
              }
              commitState((prev) => ({
                ...prev,
                users: prev.users.map((u) =>
                  u.id === actor.id
                    ? {
                        ...u,
                        passcodeHash: user.passcodeHash,
                        passcodeSalt: user.passcodeSalt,
                        passcodeUpdatedAt: user.passcodeUpdatedAt,
                      }
                    : u
                ),
                auditLog: appendAudit(prev, {
                  action: 'UPDATE_OWN_PASSCODE',
                  entityType: 'USER',
                  entityId: actor.id,
                  confidentiality: 'PUBLIC_INTERNAL',
                  summary: `Operator ${actor.name} updated their local passcode.`,
                }),
              }));
              return;
            }
            commitState((prev) => {
              const now = Date.now();
              const existingGrants = prev.userRoleGrants || [];
              let nextGrants = existingGrants;
              if (isNew) {
                const initialGrant: UserRoleGrantRecord = {
                  id: `grant-${now}-${Math.random().toString(36).slice(2, 7)}`,
                  userId: user.id,
                  roleCode: user.roleCode,
                  scopeType: (user.scopeType || 'GEOGRAPHIC') as ScopeType,
                  scopeDepartmentId: user.departmentId || null,
                  scopeOrgUnitId: user.orgUnitId || null,
                  scopeLocationId: user.assignedLocationId,
                  assignedEntityIds: user.assignedActivityIds || [],
                  effectiveFrom: now,
                  effectiveTo: null,
                  grantedByUserId: actor.id,
                  grantReason: user.proposedRoleCode
                    ? `Provisioned offline (${user.proposedRoleCode} -> ${user.roleCode})`
                    : 'Initial local operator provisioning',
                  revokedAt: null,
                  revokedByUserId: null,
                  revokeReason: null,
                  active: user.active,
                  createdAt: now,
                };
                nextGrants = [initialGrant, ...existingGrants];
              }
              return {
                ...prev,
                users: isNew
                  ? [...prev.users, user]
                  : prev.users.map((u) => (u.id === user.id ? user : u)),
                userRoleGrants: nextGrants,
                auditLog: appendAudit(prev, {
                  action: isNew ? 'PROVISION_USER' : 'UPDATE_USER',
                  entityType: 'USER',
                  entityId: user.id,
                  confidentiality: 'PUBLIC_INTERNAL',
                  summary: `${isNew ? 'Provisioned' : 'Updated'} user ${user.name} (${user.roleCode}${
                    user.proposedRoleCode ? ` · BPR ${user.proposedRoleCode}` : ''
                  }, scope ${user.scopeType || 'GEOGRAPHIC'}).`,
                }),
              };
            });
          }}
          onUpdateConfig={(cfg: OrganizationConfig) => {
            const actor = requireAuthenticated();
            if (!actor) return;
            if (!getRoleProfile(actor.roleCode).canManageConfig) {
              rejectAction(
                'UPDATE_CONFIG',
                'Institutional configuration updates require ADMIN privileges.',
                'CONFIG',
                cfg.organizationUnitId
              );
              return;
            }
            commitState((prev) => ({
              ...prev,
              config: cfg,
              auditLog: appendAudit(prev, {
                action: 'UPDATE_CONFIG',
                entityType: 'CONFIG',
                entityId: cfg.organizationUnitId,
                confidentiality: 'PUBLIC_INTERNAL',
                summary: `Updated institutional configuration (${cfg.activeReportingPeriod}).`,
              }),
            }));
          }}
          onDismissNotification={(id) =>
            commitState((prev) => ({
              ...prev,
              notifications: prev.notifications.map((n) =>
                n.id === id ? { ...n, dismissed: true } : n
              ),
            }))
          }
          onSnoozeNotification={(id) =>
            commitState((prev) => ({
              ...prev,
              notifications: prev.notifications.map((n) =>
                n.id === id ? { ...n, snoozedUntil: Date.now() + 24 * 3600000 } : n
              ),
            }))
          }
          onRestoreState={(restored) => {
            const actor = requireAuthenticated();
            if (!actor) return;
            if (!getRoleProfile(actor.roleCode).canManageConfig) {
              rejectAction(
                'RESTORE_BACKUP_STATE',
                'Backup restoration requires ADMIN privileges.',
                'BACKUP',
                `v${restored.schemaVersion}`
              );
              return;
            }
            savePreRestoreSnapshot(stateRef.current);
            const nextRestored: CentralAppState = {
              ...restored,
              auditLog: appendAudit(restored, {
                action: 'RESTORE_BACKUP_STATE',
                entityType: 'BACKUP',
                entityId: `v${restored.schemaVersion}`,
                confidentiality: 'PUBLIC_INTERNAL',
                summary: `Restored verified backup (${restored.records.length} records, schema v${restored.schemaVersion}, prior rev #${stateRef.current.saveRevision}).`,
              }),
            };
            const actorInRestored = nextRestored.users.find(
              (u) => u.id === actor.id && u.active && Boolean(u.passcodeHash && u.passcodeSalt)
            );
            if (!actorInRestored) {
              commitState(() => redactPlaintextConfidentialFields(nextRestored));
              setAuthenticatedUserId(null);
              setAuthLockReason('Backup restored. Re-authenticate against the restored operator directory.');
            } else {
              commitState(() => nextRestored);
            }
            queueVaultSeal(nextRestored);
          }}
          onResetFactorySeed={() => {
            const actor = requireAuthenticated();
            if (!actor) return;
            if (!getRoleProfile(actor.roleCode).canManageConfig) {
              rejectAction(
                'RESET_FACTORY_SEED',
                'Factory reset requires ADMIN privileges.',
                'BACKUP',
                'factory-seed'
              );
              return;
            }
            savePreRestoreSnapshot(stateRef.current);
            const freshSeed = createInitialSeedState();
            bootUnsealedRef.current = freshSeed;
            setAuthenticatedUserId(null);
            setAuthLockReason('Workspace reset to factory defaults. Complete first-run setup.');
            commitState(() => redactPlaintextConfidentialFields(freshSeed));
            queueVaultSeal(freshSeed);
          }}
          onRotateMasterKey={handleRotateMasterKey}
          onCleanupOrphans={handleCleanupOrphans}
          onPublishConfigVersion={handlePublishConfigVersion}
          onRollbackConfigVersion={handleRollbackConfigVersion}
          onCreateDelegation={handleCreateDelegation}
          onRevokeDelegation={handleRevokeDelegation}
          onIssueRoleGrant={handleIssueRoleGrant}
          onRevokeRoleGrant={handleRevokeRoleGrant}
          onReconcileProposedRole={handleReconcileProposedRole}
          onReconcileAllPendingRoles={handleReconcileAllPendingRoles}
          onResolveDecision={handleResolveDecision}
        />
      )}
      </AppShell>
    </I18nProvider>
  );
}

