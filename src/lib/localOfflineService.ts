import { sha256Hex } from './cryptoVault';
import {
  CALENDAR_RULE_VERSION,
  type ConfigurationVersionSnapshot,
  type ScopeType,
  type UserRoleGrantRecord,
  validateConfigurationPayload,
} from './institutionalConfig';
import {
  INSTITUTIONAL_DECISION_REGISTER,
  INSTITUTIONAL_ROLE_RECONCILIATION,
  type InstitutionalDecisionEntry,
  PROPOSED_ROLE_RECOMMENDED_MAPPINGS,
  type RoleReconciliationEntry,
} from '../data/approvedBaseline/referenceRegisters';
import { getRoleProfile, isReadOnlyAccount, isWithinUserScope } from './permissions';
import { isPointInsideOromiaBounds, validateLocationHierarchy } from './oromiaGeoValidator';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  type WorkflowDelegationRecord,
  type WorkflowEscalationRecord,
  isDelegationEffectiveAt,
} from './workflowEngine';
import type {
  AuditEntry,
  CentralAppState,
  ConfidentialityTier,
  LocationUnit,
  OrganizationConfig,
  RoleCode,
  UserAccount,
} from '../types/bqqu';

function createAuditEntry(
  actor: UserAccount,
  entry: Omit<AuditEntry, 'id' | 'timestamp' | 'userId' | 'userName' | 'roleCode'>
): AuditEntry {
  const rand = Math.random().toString(36).slice(2, 8);
  return {
    id: `aud-loc-${Date.now()}-${rand}`,
    timestamp: Date.now(),
    userId: actor.id,
    userName: actor.name,
    roleCode: actor.roleCode,
    ...entry,
  };
}

function buildConfigSnapshotBody(cfg: OrganizationConfig): ConfigurationVersionSnapshot['snapshot'] {
  return {
    organizationConfig: cfg,
    calendar: {
      timezone: 'Africa/Addis_Ababa',
      calendarVersion: 'ethiopian-gregorian-2026',
      fiscalRuleVersion: CALENDAR_RULE_VERSION,
      boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
      holidaysPopulated: false,
      holidaysStatus: 'BLOCKED_PENDING_DEC_006',
    },
    routing: {
      directorateMappingStatus: 'PENDING_DEC_007',
      officialDepartmentsCount: 18,
    },
    workflow: {
      policyVersion: '0.4',
      status: 'DRAFT_NOT_ACTIVATED',
      productionActivationAllowed: false,
    },
  };
}

export async function publishLocalConfigurationVersion(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
    config: Partial<OrganizationConfig>;
    effectiveFrom: string;
    effectiveTo?: string | null;
    changeReason: string;
  }
): Promise<
  | { ok: true; version: ConfigurationVersionSnapshot; nextState: CentralAppState }
  | { ok: false; error: string }
> {
  if (!getRoleProfile(actor.roleCode).canManageConfig) {
    return {
      ok: false,
      error: 'Publishing institutional configuration versions requires ADMIN privileges.',
    };
  }

  const mergedConfig: OrganizationConfig = {
    ...state.config,
    ...payload.config,
  };
  const check = validateConfigurationPayload(mergedConfig, {
    effectiveFrom: payload.effectiveFrom,
    effectiveTo: payload.effectiveTo,
  });
  if (!check.valid) {
    return { ok: false, error: check.errors.join(' ') };
  }

  const reason = (payload.changeReason || '').trim();
  if (reason.length < 4) {
    return { ok: false, error: 'Provide a clear change reason (at least 4 characters).' };
  }

  const existing = state.configurationVersions || [];
  const maxVer = existing.reduce((mx, v) => Math.max(mx, v.versionNumber), 0);
  const nextVer = maxVer + 1;
  const snapshotBody = buildConfigSnapshotBody(mergedConfig);
  const checksum = await sha256Hex(JSON.stringify(snapshotBody));
  const now = Date.now();

  const newSnapshot: ConfigurationVersionSnapshot = {
    id: `cfg-v${nextVer}-${checksum.slice(0, 8)}`,
    versionNumber: nextVer,
    versionTag: `v${nextVer}.0-institutional`,
    status: 'ACTIVE',
    effectiveFrom: payload.effectiveFrom,
    effectiveTo: payload.effectiveTo ?? null,
    sha256Checksum: checksum,
    calendarRuleVersion: CALENDAR_RULE_VERSION,
    policyActivation: 'DRAFT_NOT_ACTIVATED',
    snapshot: snapshotBody,
    changeReason: reason,
    actorUserId: actor.id,
    createdAt: now,
  };

  const nextVersions: ConfigurationVersionSnapshot[] = [
    newSnapshot,
    ...existing.map((v) =>
      v.status === 'ACTIVE' ? { ...v, status: 'SUPERSEDED' as const } : v
    ),
  ];

  const auditEntry = createAuditEntry(actor, {
    action: 'CONFIG_VERSION_PUBLISHED',
    entityType: 'CONFIG',
    entityId: newSnapshot.id,
    confidentiality: 'PUBLIC_INTERNAL',
    revisionNumber: nextVer,
    summary: `Published local configuration snapshot ${newSnapshot.versionTag} (SHA-256 ${checksum.slice(0, 12)}...): ${reason}`,
  });

  const nextState: CentralAppState = {
    ...state,
    config: mergedConfig,
    configurationVersions: nextVersions,
    auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
  };

  return { ok: true, version: newSnapshot, nextState };
}

export async function rollbackLocalConfigurationVersion(
  state: CentralAppState,
  actor: UserAccount,
  versionNumber: number,
  reason: string
): Promise<
  | { ok: true; restoredVersion: ConfigurationVersionSnapshot; nextState: CentralAppState }
  | { ok: false; error: string }
> {
  if (!getRoleProfile(actor.roleCode).canManageConfig) {
    return {
      ok: false,
      error: 'Rolling back institutional configuration versions requires ADMIN privileges.',
    };
  }
  const existing = state.configurationVersions || [];
  const target = existing.find((v) => v.versionNumber === versionNumber);
  if (!target) {
    return { ok: false, error: `Configuration version v${versionNumber} was not found.` };
  }
  if (!target.snapshot?.organizationConfig) {
    return { ok: false, error: `Configuration version v${versionNumber} has no recoverable snapshot.` };
  }

  const trimmedReason = reason.trim() || `Admin rollback to ${target.versionTag}`;
  const updatedVersions: ConfigurationVersionSnapshot[] = existing.map((v) => {
    if (v.versionNumber === versionNumber) {
      return { ...v, status: 'ACTIVE' as const };
    }
    if (v.status === 'ACTIVE') {
      return { ...v, status: 'ROLLED_BACK' as const };
    }
    return v;
  });

  const auditEntry = createAuditEntry(actor, {
    action: 'CONFIG_VERSION_ROLLBACK',
    entityType: 'CONFIG',
    entityId: target.id,
    confidentiality: 'PUBLIC_INTERNAL',
    revisionNumber: target.versionNumber,
    summary: `Rolled back local configuration to ${target.versionTag} (${trimmedReason}).`,
  });

  const nextState: CentralAppState = {
    ...state,
    config: target.snapshot.organizationConfig,
    configurationVersions: updatedVersions,
    auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
  };

  return { ok: true, restoredVersion: { ...target, status: 'ACTIVE' }, nextState };
}

export function createLocalDelegation(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
    delegatorUserId: string;
    delegateUserId: string;
    scopeType?: WorkflowDelegationRecord['scopeType'];
    scopeLocationId: string;
    scopeDepartmentId?: string | null;
    reason: string;
    effectiveFrom: number;
    effectiveTo: number;
  }
):
  | { ok: true; delegation: WorkflowDelegationRecord; nextState: CentralAppState }
  | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageConfig) {
    return {
      ok: false,
      error: 'Authorizing bounded workflow delegations requires ADMIN privileges.',
    };
  }
  if (!payload.delegatorUserId || !payload.delegateUserId) {
    return { ok: false, error: 'Select both a delegator and a delegate user.' };
  }
  if (payload.delegatorUserId === payload.delegateUserId) {
    return { ok: false, error: 'Delegator and delegate cannot be the same user (SoD violation).' };
  }
  const delegator = state.users.find((u) => u.id === payload.delegatorUserId && u.active);
  const delegate = state.users.find((u) => u.id === payload.delegateUserId && u.active);
  if (!delegator || !delegate) {
    return { ok: false, error: 'Both delegator and delegate must be active operator accounts.' };
  }
  if (!Number.isFinite(payload.effectiveFrom) || !Number.isFinite(payload.effectiveTo) || payload.effectiveTo <= payload.effectiveFrom) {
    return { ok: false, error: 'Delegation effectiveTo date must be strictly after effectiveFrom.' };
  }
  const reason = (payload.reason || '').trim();
  if (reason.length < 5) {
    return { ok: false, error: 'Provide a directive/leave reference reason (minimum 5 characters).' };
  }
  if (delegator.roleCode === 'CASE_OFFICER' || delegate.roleCode === 'HR_MANAGER' || delegator.roleCode === 'HR_MANAGER') {
    if (delegator.roleCode !== delegate.roleCode) {
      return {
        ok: false,
        error: 'M15 confidential safeguard and HR duties cannot be delegated across mismatched clearance tiers.',
      };
    }
  }

  const now = Date.now();
  const delegation: WorkflowDelegationRecord = {
    id: `del-${now}-${Math.random().toString(36).slice(2, 7)}`,
    delegatorUserId: delegator.id,
    delegatorName: delegator.name,
    delegateUserId: delegate.id,
    delegateName: delegate.name,
    delegateRoleCode: delegator.roleCode,
    scopeType: payload.scopeType || 'GEOGRAPHIC',
    scopeLocationId: payload.scopeLocationId || delegator.assignedLocationId,
    scopeDepartmentId: payload.scopeDepartmentId || null,
    reason,
    effectiveFrom: payload.effectiveFrom,
    effectiveTo: payload.effectiveTo,
    authorizedByAdminId: actor.id,
    status: 'ACTIVE',
    createdAt: now,
    revokedAt: null,
    revokeReason: null,
  };

  const auditEntry = createAuditEntry(actor, {
    action: 'WORKFLOW_DELEGATION_CREATED',
    entityType: 'WORKFLOW',
    entityId: delegation.id,
    confidentiality: 'PUBLIC_INTERNAL',
    workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
    workflowVersion: ACTIVE_WORKFLOW_VERSION,
    justification: reason,
    summary: `Authorized bounded delegation ${delegator.name} -> ${delegate.name} (${delegation.scopeType}, ${delegation.scopeLocationId}).`,
  });

  const nextState: CentralAppState = {
    ...state,
    delegations: [delegation, ...(state.delegations || [])],
    auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
  };

  return { ok: true, delegation, nextState };
}

export function revokeLocalDelegation(
  state: CentralAppState,
  actor: UserAccount,
  delegationId: string,
  reason: string
):
  | { ok: true; delegation: WorkflowDelegationRecord; nextState: CentralAppState }
  | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageConfig) {
    return {
      ok: false,
      error: 'Revoking bounded workflow delegations requires ADMIN privileges.',
    };
  }
  const existing = state.delegations || [];
  const target = existing.find((d) => d.id === delegationId);
  if (!target) {
    return { ok: false, error: `Delegation ${delegationId} not found.` };
  }
  if (target.status !== 'ACTIVE') {
    return { ok: false, error: `Delegation ${delegationId} is already ${target.status}.` };
  }

  const now = Date.now();
  const revoked: WorkflowDelegationRecord = {
    ...target,
    status: 'REVOKED',
    revokedAt: now,
    revokeReason: reason.trim() || 'Revoked by administrator',
  };

  const auditEntry = createAuditEntry(actor, {
    action: 'WORKFLOW_DELEGATION_REVOKED',
    entityType: 'WORKFLOW',
    entityId: revoked.id,
    confidentiality: 'PUBLIC_INTERNAL',
    workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
    workflowVersion: ACTIVE_WORKFLOW_VERSION,
    justification: revoked.revokeReason || undefined,
    summary: `Revoked bounded delegation ${revoked.id} (${target.delegatorName || target.delegatorUserId} -> ${target.delegateName || target.delegateUserId}).`,
  });

  const nextState: CentralAppState = {
    ...state,
    delegations: existing.map((d) => (d.id === delegationId ? revoked : d)),
    auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
  };

  return { ok: true, delegation: revoked, nextState };
}

export function validateLocalDelegationForEntity(params: {
  state: CentralAppState;
  delegateUser: UserAccount;
  delegationId: string;
  entityCreatedByUserId: string;
  entityLocationId: string;
  confidentiality: ConfidentialityTier;
}): { ok: true; delegation: WorkflowDelegationRecord; delegator: UserAccount } | { ok: false; error: string } {
  const { state, delegateUser, delegationId, entityCreatedByUserId, entityLocationId, confidentiality } = params;
  const delegation = (state.delegations || []).find((d) => d.id === delegationId);
  if (!delegation) {
    return { ok: false, error: 'Selected delegation record no longer exists.' };
  }
  if (delegation.delegateUserId !== delegateUser.id) {
    return { ok: false, error: 'Delegation does not belong to the signed-in operator.' };
  }
  if (!isDelegationEffectiveAt(delegation)) {
    return { ok: false, error: 'Selected delegation is expired or inactive.' };
  }
  if (entityCreatedByUserId === delegateUser.id || entityCreatedByUserId === delegation.delegatorUserId) {
    return {
      ok: false,
      error: 'Segregation of Duties prohibits self-approval even under bounded delegation.',
    };
  }
  if (confidentiality === 'CONFIDENTIAL_M15' && !getRoleProfile(delegateUser.roleCode).canAccessM15Confidential) {
    return { ok: false, error: 'Delegation cannot escalate clearance into CONFIDENTIAL_M15 cases.' };
  }
  if (confidentiality === 'CONFIDENTIAL_HR' && !getRoleProfile(delegateUser.roleCode).canAccessHrPii) {
    return { ok: false, error: 'Delegation cannot escalate clearance into CONFIDENTIAL_HR records.' };
  }

  const delegator = state.users.find((u) => u.id === delegation.delegatorUserId && u.active);
  if (!delegator) {
    return { ok: false, error: 'Delegator account is no longer active.' };
  }

  if (state.config.enforceStrictLocationScope && delegation.scopeLocationId) {
    const scopeCheckUser: UserAccount = {
      ...delegator,
      assignedLocationId: delegation.scopeLocationId,
    };
    if (!isWithinUserScope(scopeCheckUser, entityLocationId, state.locations, true)) {
      return {
        ok: false,
        error: `Delegation scope (${delegation.scopeLocationId}) does not cover item location ${entityLocationId}.`,
      };
    }
  }

  return { ok: true, delegation, delegator };
}

export function appendLocalEscalationRecord(
  state: CentralAppState,
  actor: UserAccount,
  input: {
    entityType: string;
    entityId: string;
    entityRevision?: number;
    escalatedToRole: UserAccount['roleCode'];
    overdueDays: number;
    reason: string;
  }
): WorkflowEscalationRecord {
  return {
    id: `esc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    entityType: input.entityType as WorkflowEscalationRecord['entityType'],
    entityId: input.entityId,
    entityRevision: input.entityRevision || 1,
    workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
    escalatedByUserId: actor.id,
    escalatedToRole: input.escalatedToRole,
    reason: input.reason,
    overdueDays: Math.max(0, input.overdueDays),
    status: 'OPEN',
    createdAt: Date.now(),
    resolvedAt: null,
  };
}

export function issueLocalUserRoleGrant(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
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
  }
): { ok: true; grant: UserRoleGrantRecord; nextState: CentralAppState } | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageUsers) {
    return { ok: false, error: 'Issuing effective-dated user role grants requires ADMIN privileges.' };
  }
  const targetUser = state.users.find((u) => u.id === payload.userId);
  if (!targetUser) {
    return { ok: false, error: 'Selected user account does not exist.' };
  }
  if (!targetUser.active) {
    return { ok: false, error: `Cannot issue role grant to suspended user ${targetUser.name}.` };
  }
  const reason = (payload.grantReason || '').trim();
  if (reason.length < 4) {
    return { ok: false, error: 'Provide a clear grant reason or directive reference (min 4 chars).' };
  }
  if (!Number.isFinite(payload.effectiveFrom)) {
    return { ok: false, error: 'Effective start date is required.' };
  }
  if (
    payload.effectiveTo !== null &&
    payload.effectiveTo !== undefined &&
    (!Number.isFinite(payload.effectiveTo) || payload.effectiveTo <= payload.effectiveFrom)
  ) {
    return { ok: false, error: 'effectiveTo must be strictly later than effectiveFrom.' };
  }

  const now = Date.now();
  const grant: UserRoleGrantRecord = {
    id: `grant-${now}-${Math.random().toString(36).slice(2, 7)}`,
    userId: targetUser.id,
    roleCode: payload.roleCode,
    scopeType: payload.scopeType,
    scopeDepartmentId: payload.scopeDepartmentId || null,
    scopeOrgUnitId: payload.scopeOrgUnitId || null,
    scopeLocationId: payload.scopeLocationId || targetUser.assignedLocationId,
    assignedEntityIds: payload.assignedEntityIds || [],
    effectiveFrom: payload.effectiveFrom,
    effectiveTo: payload.effectiveTo ?? null,
    grantedByUserId: actor.id,
    grantReason: reason,
    revokedAt: null,
    revokedByUserId: null,
    revokeReason: null,
    active: true,
    createdAt: now,
  };

  const isEffectiveImmediately =
    grant.effectiveFrom <= now && (grant.effectiveTo === null || grant.effectiveTo >= now);

  const recommended = payload.proposedRoleCode
    ? PROPOSED_ROLE_RECOMMENDED_MAPPINGS[payload.proposedRoleCode]
    : undefined;

  const updatedUsers = isEffectiveImmediately
    ? state.users.map((u) =>
        u.id === targetUser.id
          ? {
              ...u,
              roleCode: payload.roleCode,
              proposedRoleCode: payload.proposedRoleCode !== undefined ? payload.proposedRoleCode : u.proposedRoleCode,
              readOnlyMode:
                recommended?.readOnlyEnforcement ??
                (payload.proposedRoleCode === 'AUDITOR' || payload.proposedRoleCode === 'READ_ONLY_MGMT'
                  ? true
                  : u.readOnlyMode),
              scopeType: payload.scopeType,
              departmentId: payload.scopeDepartmentId !== undefined ? payload.scopeDepartmentId : u.departmentId,
              orgUnitId: payload.scopeOrgUnitId !== undefined ? payload.scopeOrgUnitId : u.orgUnitId,
              assignedLocationId: payload.scopeLocationId || u.assignedLocationId,
              assignedActivityIds:
                payload.assignedEntityIds && payload.assignedEntityIds.length > 0
                  ? payload.assignedEntityIds
                  : u.assignedActivityIds,
            }
          : u
      )
    : state.users;

  const auditEntry = createAuditEntry(actor, {
    action: 'USER_ROLE_GRANT_ISSUED',
    entityType: 'USER',
    entityId: targetUser.id,
    confidentiality: 'PUBLIC_INTERNAL',
    justification: reason,
    summary: `Issued ${grant.roleCode} grant (${grant.scopeType}, ${grant.scopeLocationId}) to ${targetUser.name}${
      payload.proposedRoleCode ? ` [BPR: ${payload.proposedRoleCode}]` : ''
    }.`,
  });

  return {
    ok: true,
    grant,
    nextState: {
      ...state,
      users: updatedUsers,
      userRoleGrants: [grant, ...(state.userRoleGrants || [])],
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

export function revokeLocalUserRoleGrant(
  state: CentralAppState,
  actor: UserAccount,
  grantId: string,
  reason: string
): { ok: true; grant: UserRoleGrantRecord; nextState: CentralAppState } | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageUsers) {
    return { ok: false, error: 'Revoking user role grants requires ADMIN privileges.' };
  }
  const existing = state.userRoleGrants || [];
  const target = existing.find((g) => g.id === grantId);
  if (!target) {
    return { ok: false, error: `Role grant ${grantId} not found.` };
  }
  if (!target.active || target.revokedAt !== null) {
    return { ok: false, error: `Role grant ${grantId} is already revoked.` };
  }
  const cleanReason = reason.trim();
  if (cleanReason.length < 4) {
    return { ok: false, error: 'Provide a clear revocation reason (min 4 chars).' };
  }

  const now = Date.now();
  const revoked: UserRoleGrantRecord = {
    ...target,
    active: false,
    revokedAt: now,
    revokedByUserId: actor.id,
    revokeReason: cleanReason,
  };

  const targetUser = state.users.find((u) => u.id === target.userId);
  const auditEntry = createAuditEntry(actor, {
    action: 'USER_ROLE_GRANT_REVOKED',
    entityType: 'USER',
    entityId: target.userId,
    confidentiality: 'PUBLIC_INTERNAL',
    justification: cleanReason,
    summary: `Revoked ${target.roleCode} role grant ${target.id} for ${targetUser?.name || target.userId}: ${cleanReason}.`,
  });

  return {
    ok: true,
    grant: revoked,
    nextState: {
      ...state,
      userRoleGrants: existing.map((g) => (g.id === grantId ? revoked : g)),
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

export function reconcileLocalProposedRole(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
    code: string;
    mappedRuntimeRole: RoleCode | null;
    approvalStatus: 'RECONCILED_RUNTIME_MAPPED' | 'PENDING_DEC_005_DEC_011';
    authorizationNote: string;
    decisionRef?: string;
  }
): { ok: true; entry: RoleReconciliationEntry; nextState: CentralAppState } | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageUsers) {
    return { ok: false, error: 'Reconciling institutional proposed roles requires ADMIN privileges.' };
  }
  const baseList =
    state.roleReconciliation && state.roleReconciliation.length > 0
      ? state.roleReconciliation
      : INSTITUTIONAL_ROLE_RECONCILIATION;

  const existing = baseList.find((r) => r.code === payload.code);
  if (!existing) {
    return { ok: false, error: `Role code "${payload.code}" was not found in reconciliation register.` };
  }
  if (existing.sourceLayer !== 'PROPOSED_SOURCE') {
    return { ok: false, error: `Active runtime role "${payload.code}" cannot be reclassified as proposed.` };
  }
  if (payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED' && !payload.mappedRuntimeRole) {
    return { ok: false, error: `Select a target active runtime RoleCode before approving ${payload.code}.` };
  }
  const note = (payload.authorizationNote || '').trim();
  if (payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED' && note.length < 4) {
    return {
      ok: false,
      error: `Provide an official Bureau authorization/decision reference for ${payload.code} (min 4 chars).`,
    };
  }

  const now = Date.now();
  const recommended = PROPOSED_ROLE_RECOMMENDED_MAPPINGS[payload.code];
  const updatedEntry: RoleReconciliationEntry = {
    ...existing,
    mappedRuntimeRole:
      payload.approvalStatus === 'PENDING_DEC_005_DEC_011' ? null : payload.mappedRuntimeRole,
    approvalStatus: payload.approvalStatus,
    decisionRef: payload.decisionRef?.trim() || existing.decisionRef,
    permissionsSummary:
      payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED' && recommended
        ? `${recommended.reconciledSummary} [Mapped -> ${payload.mappedRuntimeRole}]`
        : existing.permissionsSummary,
    authorizationNote: payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED' ? note : null,
    approvedByUserId: payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED' ? actor.id : null,
    approvedAt: payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED' ? now : null,
  };

  const nextRecon = baseList.map((r) => (r.code === payload.code ? updatedEntry : r));
  const auditEntry = createAuditEntry(actor, {
    action: 'ROLE_RECONCILIATION_UPDATED',
    entityType: 'CONFIG',
    entityId: payload.code,
    confidentiality: 'PUBLIC_INTERNAL',
    justification: note || 'Reset to pending Bureau decision',
    summary:
      payload.approvalStatus === 'RECONCILED_RUNTIME_MAPPED'
        ? `Reconciled proposed BPR role ${payload.code} -> ${payload.mappedRuntimeRole} (${updatedEntry.decisionRef}; auth: ${note}).`
        : `Reverted proposed BPR role ${payload.code} back to PENDING_DEC_005_DEC_011.`,
  });

  return {
    ok: true,
    entry: updatedEntry,
    nextState: {
      ...state,
      roleReconciliation: nextRecon,
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

export function reconcileAllPendingProposedRoles(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
    authorizationNote: string;
    customMappings?: Record<string, RoleCode>;
    resolveDecisions?: boolean;
  }
):
  | { ok: true; reconciledCount: number; nextState: CentralAppState }
  | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageUsers) {
    return { ok: false, error: 'Completing pending proposed role mappings requires ADMIN privileges.' };
  }
  const note = (payload.authorizationNote || '').trim();
  if (note.length < 4) {
    return {
      ok: false,
      error: 'Provide an official Bureau authorization or migration memo reference (min 4 chars).',
    };
  }

  const baseList =
    state.roleReconciliation && state.roleReconciliation.length > 0
      ? state.roleReconciliation
      : INSTITUTIONAL_ROLE_RECONCILIATION;

  const now = Date.now();
  let reconciledCount = 0;

  const nextRecon: RoleReconciliationEntry[] = baseList.map((r) => {
    if (r.sourceLayer !== 'PROPOSED_SOURCE') return r;
    const recommended = PROPOSED_ROLE_RECOMMENDED_MAPPINGS[r.code];
    const targetRuntime =
      payload.customMappings?.[r.code] ||
      r.mappedRuntimeRole ||
      recommended?.mappedRuntimeRole ||
      'EXTENSION_OFFICER';

    if (r.approvalStatus === 'PENDING_DEC_005_DEC_011' || !r.mappedRuntimeRole) {
      reconciledCount += 1;
    }

    return {
      ...r,
      mappedRuntimeRole: targetRuntime,
      approvalStatus: 'RECONCILED_RUNTIME_MAPPED',
      permissionsSummary: recommended
        ? `${recommended.reconciledSummary} [Mapped -> ${targetRuntime}]`
        : r.permissionsSummary,
      authorizationNote: note,
      approvedByUserId: actor.id,
      approvedAt: now,
    };
  });

  const baseDecisions =
    state.institutionalDecisions && state.institutionalDecisions.length > 0
      ? state.institutionalDecisions
      : INSTITUTIONAL_DECISION_REGISTER;

  const nextDecisions = payload.resolveDecisions
    ? baseDecisions.map((d) =>
        d.decision_id === 'DEC-005' || d.decision_id === 'DEC-007' || d.decision_id === 'DEC-011'
          ? {
              ...d,
              status: 'APPROVED',
              approval_attachment: note,
            }
          : d
      )
    : baseDecisions;

  const auditEntry = createAuditEntry(actor, {
    action: 'ROLE_RECONCILIATION_BATCH_COMPLETED',
    entityType: 'CONFIG',
    entityId: 'institutional_role_reconciliation',
    confidentiality: 'PUBLIC_INTERNAL',
    justification: note,
    summary: `Completed reconciliation of ${reconciledCount} pending proposed BPR roles onto active runtime profiles (${
      payload.resolveDecisions ? 'DEC-005, DEC-007, DEC-011 signed offline; ' : ''
    }ref: ${note}).`,
  });

  return {
    ok: true,
    reconciledCount,
    nextState: {
      ...state,
      roleReconciliation: nextRecon,
      institutionalDecisions: nextDecisions,
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

export function resolveLocalInstitutionalDecision(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
    decisionId: string;
    status: 'APPROVED' | 'REQUIRES_INSTITUTIONAL_DECISION';
    approvalAttachment: string;
  }
):
  | { ok: true; decision: InstitutionalDecisionEntry; nextState: CentralAppState }
  | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageConfig && !getRoleProfile(actor.roleCode).canManageUsers) {
    return { ok: false, error: 'Recording institutional decisions requires ADMIN privileges.' };
  }
  const baseDecisions =
    state.institutionalDecisions && state.institutionalDecisions.length > 0
      ? state.institutionalDecisions
      : INSTITUTIONAL_DECISION_REGISTER;

  const target = baseDecisions.find((d) => d.decision_id === payload.decisionId);
  if (!target) {
    return { ok: false, error: `Decision ${payload.decisionId} was not found.` };
  }
  const attachment = (payload.approvalAttachment || '').trim();
  if (payload.status === 'APPROVED' && attachment.length < 4) {
    return { ok: false, error: `Provide signed decision memo/attachment reference for ${payload.decisionId}.` };
  }

  const updated: InstitutionalDecisionEntry = {
    ...target,
    status: payload.status,
    approval_attachment:
      payload.status === 'APPROVED' ? attachment : 'NONE_ATTACHED_PENDING_DECISION',
  };

  const auditEntry = createAuditEntry(actor, {
    action: 'INSTITUTIONAL_DECISION_UPDATED',
    entityType: 'CONFIG',
    entityId: payload.decisionId,
    confidentiality: 'PUBLIC_INTERNAL',
    justification: attachment || 'Reopened pending institutional sign-off',
    summary: `Updated institutional decision ${payload.decisionId} status -> ${payload.status} (${updated.approval_attachment}).`,
  });

  return {
    ok: true,
    decision: updated,
    nextState: {
      ...state,
      institutionalDecisions: baseDecisions.map((d) =>
        d.decision_id === payload.decisionId ? updated : d
      ),
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

export function verifyOrUpdateLocalLocationUnit(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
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
  }
): { ok: true; location: LocationUnit; nextState: CentralAppState } | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageLocations || isReadOnlyAccount(actor)) {
    return {
      ok: false,
      error: 'Verifying or modifying administrative units requires active ADMIN privileges.',
    };
  }
  const existing = state.locations.find((l) => l.id === payload.locationId);
  if (!existing) {
    return { ok: false, error: `Administrative unit "${payload.locationId}" was not found.` };
  }

  const nextName = (payload.name !== undefined ? payload.name : existing.name).trim();
  if (nextName.length < 2) {
    return { ok: false, error: 'Administrative unit official name must be at least 2 characters.' };
  }

  const cleanNote = (payload.verificationNote || '').trim();
  if (
    (payload.verificationStatus === 'VERIFIED' || payload.verificationStatus === 'CONTESTED') &&
    cleanNote.length < 4
  ) {
    return {
      ok: false,
      error: `Provide an OPDB / Bureau verification or boundary note for "${nextName}" (min 4 chars).`,
    };
  }

  const nextLat = payload.latitude !== undefined ? payload.latitude : existing.latitude;
  const nextLng = payload.longitude !== undefined ? payload.longitude : existing.longitude;
  if (nextLat !== undefined && nextLng !== undefined) {
    if (!Number.isFinite(nextLat) || !Number.isFinite(nextLng) || !isPointInsideOromiaBounds(nextLat, nextLng)) {
      return {
        ok: false,
        error: `Coordinates (${nextLat}, ${nextLng}) lie outside valid Oromia Region geographic bounds.`,
      };
    }
  }

  const nextOfficialCode =
    payload.officialCode !== undefined
      ? payload.officialCode.trim() || undefined
      : existing.officialCode ||
        (payload.verificationStatus === 'VERIFIED' ? existing.code : undefined);

  const nextCode = (payload.code !== undefined ? payload.code.trim() : existing.code) || nextOfficialCode || existing.code;

  if (payload.verificationStatus === 'VERIFIED' && (!nextOfficialCode || nextOfficialCode.length < 2)) {
    return {
      ok: false,
      error: `Assign or confirm an official administrative P-Code before marking "${nextName}" as VERIFIED.`,
    };
  }

  const now = Date.now();
  const nextUnit: LocationUnit = {
    ...existing,
    name: nextName,
    afaanOromoName:
      payload.afaanOromoName !== undefined
        ? payload.afaanOromoName.trim() || nextName
        : existing.afaanOromoName,
    code: nextCode,
    officialCode: nextOfficialCode,
    administrativeType: payload.administrativeType || existing.administrativeType,
    coordinateQuality: payload.coordinateQuality || existing.coordinateQuality,
    boundaryQuality: payload.boundaryQuality || existing.boundaryQuality,
    latitude: nextLat,
    longitude: nextLng,
    verificationStatus: payload.verificationStatus,
    hierarchyVerified: payload.verificationStatus === 'VERIFIED',
    qualityWarning:
      payload.verificationStatus === 'VERIFIED'
        ? payload.qualityWarning?.trim() || undefined
        : payload.qualityWarning?.trim() ||
          cleanNote ||
          existing.qualityWarning ||
          'Pending formal boundary code harmonization from OPDB.',
    verifiedByUserId: payload.verificationStatus === 'VERIFIED' ? actor.id : undefined,
    verifiedAt: payload.verificationStatus === 'VERIFIED' ? now : undefined,
    verificationNote: cleanNote || existing.verificationNote,
    effectiveDate:
      payload.verificationStatus === 'VERIFIED'
        ? existing.effectiveDate || new Date(now).toISOString().slice(0, 10)
        : existing.effectiveDate,
    updatedAt: now,
  };

  const nextLocations = state.locations.map((l) => (l.id === existing.id ? nextUnit : l));
  const check = validateLocationHierarchy(nextLocations, state.geoJsonBoundaries);
  if (!check.isValid) {
    const errors = check.issues
      .filter((i) => i.severity === 'ERROR')
      .map((i) => i.message)
      .join(' ');
    return { ok: false, error: errors || 'Geographic hierarchy validation failed.' };
  }

  const auditEntry = createAuditEntry(actor, {
    action:
      payload.verificationStatus === 'VERIFIED' && existing.verificationStatus !== 'VERIFIED'
        ? 'VERIFY_LOCATION_UNIT'
        : 'UPDATE_LOCATION_UNIT',
    entityType: 'LOCATION',
    entityId: nextUnit.id,
    confidentiality: 'PUBLIC_INTERNAL',
    justification: cleanNote || 'Administrative unit metadata updated offline',
    summary: `${payload.verificationStatus === 'VERIFIED' ? 'Verified' : 'Updated'} ${nextUnit.level} "${nextUnit.name}" (${nextUnit.officialCode || nextUnit.code}) -> ${payload.verificationStatus}.`,
  });

  return {
    ok: true,
    location: nextUnit,
    nextState: {
      ...state,
      locations: nextLocations,
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

export function verifyAllPendingLocationUnits(
  state: CentralAppState,
  actor: UserAccount,
  payload: {
    authorizationNote: string;
    levelFilter?: LocationUnit['level'] | 'ALL';
  }
): { ok: true; verifiedCount: number; nextState: CentralAppState } | { ok: false; error: string } {
  if (!getRoleProfile(actor.roleCode).canManageLocations || isReadOnlyAccount(actor)) {
    return {
      ok: false,
      error: 'Batch verification of pending administrative units requires active ADMIN privileges.',
    };
  }
  const cleanNote = (payload.authorizationNote || '').trim();
  if (cleanNote.length < 4) {
    return {
      ok: false,
      error: 'Provide an OPDB / Bureau P-Code reconciliation memo reference (min 4 chars).',
    };
  }

  const targets = state.locations.filter(
    (l) =>
      l.verificationStatus === 'UNVERIFIED' &&
      (!payload.levelFilter || payload.levelFilter === 'ALL' || l.level === payload.levelFilter)
  );
  if (targets.length === 0) {
    return {
      ok: false,
      error: 'No pending UNVERIFIED administrative units match the selected filter.',
    };
  }

  const targetIds = new Set(targets.map((t) => t.id));
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);

  const nextLocations = state.locations.map((l) => {
    if (!targetIds.has(l.id)) return l;
    const reconciledCode = (l.officialCode || l.code || l.id.toUpperCase()).trim();
    return {
      ...l,
      officialCode: reconciledCode,
      code: l.code || reconciledCode,
      verificationStatus: 'VERIFIED' as const,
      hierarchyVerified: true,
      qualityWarning: undefined,
      verifiedByUserId: actor.id,
      verifiedAt: now,
      verificationNote: cleanNote,
      effectiveDate: l.effectiveDate || today,
      updatedAt: now,
    };
  });

  const check = validateLocationHierarchy(nextLocations, state.geoJsonBoundaries);
  if (!check.isValid) {
    const errors = check.issues
      .filter((i) => i.severity === 'ERROR')
      .map((i) => i.message)
      .join(' ');
    return { ok: false, error: errors || 'Batch location verification failed hierarchy checks.' };
  }

  const auditEntry = createAuditEntry(actor, {
    action: 'VERIFY_ALL_PENDING_LOCATIONS',
    entityType: 'LOCATION',
    entityId: 'administrative_units_register',
    confidentiality: 'PUBLIC_INTERNAL',
    justification: cleanNote,
    summary: `Verified & reconciled ${targets.length} pending administrative unit(s) in register (ref: ${cleanNote}).`,
  });

  return {
    ok: true,
    verifiedCount: targets.length,
    nextState: {
      ...state,
      locations: nextLocations,
      auditLog: [auditEntry, ...state.auditLog].slice(0, 500),
    },
  };
}

