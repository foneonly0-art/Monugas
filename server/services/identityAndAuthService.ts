import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthLoginResult, AuthSessionSummary } from '../../src/lib/apiContracts.ts';
import type { ScopeType, UserRoleGrantRecord } from '../../src/lib/institutionalConfig.ts';
import { getRoleProfile } from '../../src/lib/permissions.ts';
import type { RoleCode, UserAccount } from '../../src/types/bqqu';
import { bumpServerRevision, runInTransaction } from '../db/database.ts';
import {
  hashPasscodeServer,
  hashToken,
  verifyPasscodeServer,
} from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { appendAuditEvent } from './evidenceAndGovernanceService.ts';

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface DbUserRow {
  id: string;
  name: string;
  email: string;
  role_code: RoleCode;
  organization_unit_id: string;
  department_id: string | null;
  institutional_department_code?: string | null;
  assigned_location_id: string;
  org_unit_id?: string | null;
  scope_type?: ScopeType | null;
  assigned_activity_ids_json?: string | null;
  active: number;
  passcode_hash: string | null;
  passcode_salt: string | null;
  passcode_updated_at: number | null;
  last_active_at: number;
}

function resolveDepartmentColumns(
  db: DatabaseSync,
  deptInput: string | null | undefined
): { legacyDepartmentId: string | null; institutionalDepartmentCode: string | null } {
  if (!deptInput || !deptInput.trim()) {
    return { legacyDepartmentId: null, institutionalDepartmentCode: null };
  }
  const trimmed = deptInput.trim();
  const hasInst = Boolean(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'institutional_departments'")
        .get() as { name?: string } | undefined
    )?.name
  );
  if (hasInst) {
    const inst = db
      .prepare('SELECT code, mapped_legacy_department_id FROM institutional_departments WHERE code = ?')
      .get(trimmed) as { code: string; mapped_legacy_department_id: string | null } | undefined;
    if (inst) {
      return {
        legacyDepartmentId: inst.mapped_legacy_department_id ?? null,
        institutionalDepartmentCode: inst.code,
      };
    }
  }
  const legacy = db.prepare('SELECT id FROM departments WHERE id = ?').get(trimmed) as { id?: string } | undefined;
  if (legacy?.id) {
    return { legacyDepartmentId: legacy.id, institutionalDepartmentCode: null };
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    `Unknown department "${trimmed}". Provide D01-D18 or a valid department ID.`
  );
}

function getActiveConfigVersionNumber(db: DatabaseSync): number | undefined {
  const hasTbl = Boolean(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'configuration_versions'")
        .get() as { name?: string } | undefined
    )?.name
  );
  if (!hasTbl) return undefined;
  const row = db
    .prepare("SELECT version_number FROM configuration_versions WHERE status = 'ACTIVE' ORDER BY version_number DESC LIMIT 1")
    .get() as { version_number?: number } | undefined;
  return row?.version_number;
}

export function isEnvAdminPasscodeConfigured(): boolean {
  return Boolean(process.env.BQQU_ADMIN_PASSCODE && process.env.BQQU_ADMIN_PASSCODE.trim().length >= 6);
}

export function getAuthBootstrapStatus(db: DatabaseSync): {
  requiresFirstRunClaim: boolean;
  envAdminConfigured: boolean;
  configuredAccountsCount: number;
  activeUsers: Array<{
    id: string;
    name: string;
    email: string;
    roleCode: RoleCode;
    assignedLocationId: string;
    hasPasscode: boolean;
  }>;
} {
  const rows = db
    .prepare(
      `SELECT id, name, email, role_code, assigned_location_id, passcode_hash, passcode_salt
       FROM users WHERE active = 1 ORDER BY id ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    email: string;
    role_code: RoleCode;
    assigned_location_id: string;
    passcode_hash: string | null;
    passcode_salt: string | null;
  }>;

  const configuredAccountsCount = rows.filter((u) => Boolean(u.passcode_hash && u.passcode_salt)).length;
  const envAdmin = isEnvAdminPasscodeConfigured();

  return {
    requiresFirstRunClaim: !envAdmin && configuredAccountsCount === 0,
    envAdminConfigured: envAdmin,
    configuredAccountsCount,
    activeUsers: rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      roleCode: u.role_code,
      assignedLocationId: u.assigned_location_id,
      hasPasscode: Boolean(u.passcode_hash && u.passcode_salt) || (envAdmin && u.role_code === 'ADMIN'),
    })),
  };
}

function buildSessionSummary(
  db: DatabaseSync,
  sessionId: string,
  user: DbUserRow,
  expiresAt: number
): AuthSessionSummary {
  const profile = getRoleProfile(user.role_code);
  const scopeType: ScopeType =
    user.scope_type || (user.role_code === 'ADMIN' ? 'INSTITUTION' : 'GEOGRAPHIC');
  return {
    sessionId,
    userId: user.id,
    name: user.name,
    email: user.email,
    roleCode: user.role_code,
    departmentId: user.institutional_department_code ?? user.department_id,
    orgUnitId: user.org_unit_id ?? user.organization_unit_id,
    scopeType,
    assignedLocationId: user.assigned_location_id,
    organizationUnitId: user.organization_unit_id,
    expiresAt,
    configurationVersion: String(getActiveConfigVersionNumber(db) ?? 1),
    policyActivation: 'DRAFT_NOT_ACTIVATED',
    permissions: {
      canAccessM15Confidential: profile.canAccessM15Confidential,
      canAccessHrPii: profile.canAccessHrPii,
      canVerify: profile.canVerify,
      canApprove: profile.canApprove,
      canManageUsers: profile.canManageUsers,
      canManageConfig: profile.canManageConfig,
      canViewAudit: profile.canViewAudit,
    },
  };
}

function issueSessionForUser(
  db: DatabaseSync,
  user: DbUserRow,
  deviceLabel: string,
  ttlMs = DEFAULT_SESSION_TTL_MS
): AuthLoginResult {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const sessionId = `ses-${crypto.randomUUID()}`;
  const now = Date.now();
  const expiresAt = now + ttlMs;

  db.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, role_code, device_label, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(sessionId, tokenHash, user.id, user.role_code, deviceLabel, now, expiresAt, now);

  db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').run(now, user.id);

  return {
    token: rawToken,
    session: buildSessionSummary(db, sessionId, user, expiresAt),
  };
}

export function claimFirstRunAccount(
  db: DatabaseSync,
  userId: string,
  passcode: string,
  deviceLabel = 'web'
): AuthLoginResult {
  if (isEnvAdminPasscodeConfigured()) {
    throw new AppError(
      409,
      'CONFLICT',
      'First-run claim is disabled because BQQU_ADMIN_PASSCODE is configured in server secrets.'
    );
  }

  return runInTransaction(db, () => {
    const alreadyConfigured = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM users WHERE active = 1 AND passcode_hash IS NOT NULL AND passcode_salt IS NOT NULL`
      )
      .get() as { cnt: number };

    if (alreadyConfigured.cnt > 0) {
      throw new AppError(409, 'CONFLICT', 'First-run security setup has already been claimed on this server.');
    }

    const user = db
      .prepare('SELECT * FROM users WHERE id = ? AND active = 1')
      .get(userId) as DbUserRow | undefined;
    if (!user) {
      throw new AppError(404, 'NOT_FOUND', `Active operator account "${userId}" not found.`);
    }

    const cred = hashPasscodeServer(passcode);
    const now = Date.now();
    db.prepare(
      `UPDATE users SET passcode_hash = ?, passcode_salt = ?, passcode_updated_at = ?, updated_at = ? WHERE id = ?`
    ).run(cred.hash, cred.salt, now, now, user.id);

    const issued = issueSessionForUser(db, user, deviceLabel);
    appendAuditEvent(db, {
      userId: user.id,
      userName: user.name,
      roleCode: user.role_code,
      action: 'AUTH_FIRST_RUN_CLAIM',
      entityType: 'USER',
      entityId: user.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Claimed initial server-side passcode and issued session for ${user.name} (${user.role_code}).`,
    });
    bumpServerRevision(db);
    return issued;
  });
}

export function loginWithPasscode(
  db: DatabaseSync,
  userId: string,
  passcode: string,
  deviceLabel = 'web',
  ttlMs = DEFAULT_SESSION_TTL_MS
): AuthLoginResult {
  const user = db
    .prepare('SELECT * FROM users WHERE id = ? AND active = 1')
    .get(userId) as DbUserRow | undefined;

  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Account is inactive or unknown.');
  }

  const envAdminPass = process.env.BQQU_ADMIN_PASSCODE?.trim();
  let verified = false;
  if (user.role_code === 'ADMIN' && envAdminPass && envAdminPass.length >= 6) {
    const a = Buffer.from(passcode.trim());
    const b = Buffer.from(envAdminPass);
    verified = a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  if (!verified && user.passcode_hash && user.passcode_salt) {
    verified = verifyPasscodeServer(passcode, user.passcode_hash, user.passcode_salt);
  }

  if (!verified) {
    appendAuditEvent(db, {
      userId: user.id,
      userName: user.name,
      roleCode: user.role_code,
      action: 'AUTH_LOGIN_FAILED',
      entityType: 'USER',
      entityId: user.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Rejected invalid server sign-in attempt for ${user.name}.`,
    });

    const hasUserHash = Boolean(user.passcode_hash && user.passcode_salt);
    const hasEnvAdminForUser = user.role_code === 'ADMIN' && Boolean(envAdminPass && envAdminPass.length >= 6);
    if (!hasUserHash && !hasEnvAdminForUser) {
      const configuredCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM users WHERE active = 1 AND passcode_hash IS NOT NULL AND passcode_salt IS NOT NULL`
          )
          .get() as { cnt: number }
      ).cnt;
      if (configuredCount === 0 && !(envAdminPass && envAdminPass.length >= 6)) {
        throw new AppError(
          401,
          'FIRST_RUN_REQUIRED',
          'First-run security setup is required on this server before signing in. Create an initial operator passcode.'
        );
      }
      throw new AppError(
        401,
        'PASSCODE_NOT_PROVISIONED',
        `No passcode is provisioned on this server for ${user.name}. Sign in with a configured Administrator account or provision credentials in Users & Roles.`
      );
    }

    throw new AppError(401, 'UNAUTHORIZED', 'Invalid operator passcode or credentials.');
  }

  return runInTransaction(db, () => {
    const issued = issueSessionForUser(db, user, deviceLabel, ttlMs);
    appendAuditEvent(db, {
      userId: user.id,
      userName: user.name,
      roleCode: user.role_code,
      action: 'AUTH_LOGIN_SUCCESS',
      entityType: 'USER',
      entityId: user.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Authenticated server session ${issued.session.sessionId} for ${user.name} (${user.role_code}).`,
    });
    return issued;
  });
}

export function revokeSession(db: DatabaseSync, sessionId: string, caller: UserAccount, reason = 'Operator sign-out'): void {
  db.prepare('UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE id = ?').run(
    Date.now(),
    reason,
    sessionId
  );
  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'AUTH_SESSION_REVOKED',
    entityType: 'USER',
    entityId: caller.id,
    confidentiality: 'PUBLIC_INTERNAL',
    summary: `Revoked session ${sessionId}: ${reason}`,
  });
}

export function listUsersSafe(
  db: DatabaseSync,
  caller: UserAccount
): Array<Omit<UserAccount, 'passcodeHash' | 'passcodeSalt'> & { departmentId: string | null; hasPasscode: boolean }> {
  const canManage = getRoleProfile(caller.roleCode).canManageUsers;
  const rows = db
    .prepare(
      `SELECT id, name, email, role_code, organization_unit_id, department_id,
              institutional_department_code, assigned_location_id,
              org_unit_id, scope_type, assigned_activity_ids_json,
              active, last_active_at, passcode_hash, passcode_updated_at
       FROM users ORDER BY name ASC`
    )
    .all() as unknown as DbUserRow[];

  return rows
    .filter((u) => canManage || u.id === caller.id)
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      roleCode: u.role_code,
      organizationUnitId: u.organization_unit_id,
      departmentId: u.institutional_department_code ?? u.department_id,
      orgUnitId: u.org_unit_id ?? undefined,
      scopeType: u.scope_type ?? (u.role_code === 'ADMIN' ? 'INSTITUTION' : 'GEOGRAPHIC'),
      assignedActivityIds: JSON.parse(String(u.assigned_activity_ids_json || '[]')) as string[],
      assignedLocationId: u.assigned_location_id,
      active: u.active === 1,
      lastActiveAt: u.last_active_at,
      passcodeUpdatedAt: u.passcode_updated_at ?? undefined,
      hasPasscode: Boolean(u.passcode_hash),
    }));
}

export function createUserAccount(
  db: DatabaseSync,
  adminCaller: UserAccount,
  input: {
    id?: string;
    name: string;
    email: string;
    roleCode: RoleCode;
    assignedLocationId: string;
    passcode: string;
    departmentId?: string | null;
    orgUnitId?: string | null;
    scopeType?: ScopeType;
    assignedActivityIds?: string[];
    effectiveFrom?: number;
    effectiveTo?: number | null;
  }
): Omit<UserAccount, 'passcodeHash' | 'passcodeSalt'> & { departmentId: string | null; hasPasscode: boolean } {
  if (!getRoleProfile(adminCaller.roleCode).canManageUsers) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN can create institutional operator accounts.');
  }
  if (!input.name?.trim() || !input.email?.includes('@') || !input.assignedLocationId) {
    throw new AppError(400, 'VALIDATION_ERROR', 'User name, valid institutional email, and assignedLocationId are required.');
  }

  const cred = hashPasscodeServer(input.passcode);
  const id = input.id?.trim() || `usr-${crypto.randomBytes(6).toString('hex')}`;
  const now = Date.now();
  const scopeType: ScopeType = input.scopeType || (input.roleCode === 'ADMIN' ? 'INSTITUTION' : 'GEOGRAPHIC');
  const assignedIds = input.assignedActivityIds || [];
  const orgId = adminCaller.organizationUnitId || 'org-oromia-bqqu';

  const deptCols = resolveDepartmentColumns(db, input.departmentId);

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO users (
        id, name, email, role_code, organization_unit_id, department_id, institutional_department_code,
        assigned_location_id, org_unit_id, scope_type, assigned_activity_ids_json,
        active, passcode_hash, passcode_salt, passcode_updated_at, last_active_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.name.trim(),
      input.email.trim().toLowerCase(),
      input.roleCode,
      orgId,
      deptCols.legacyDepartmentId,
      deptCols.institutionalDepartmentCode,
      input.assignedLocationId,
      input.orgUnitId ?? orgId,
      scopeType,
      JSON.stringify(assignedIds),
      cred.hash,
      cred.salt,
      now,
      now,
      now,
      now
    );

    const grantId = `grant-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(
      `INSERT INTO user_role_grants (
        id, user_id, role_code, scope_type, scope_department_id, scope_org_unit_id,
        scope_location_id, assigned_entity_ids_json, effective_from, effective_to,
        granted_by_user_id, grant_reason, revoked_at, revoked_by_user_id, revoke_reason, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?)`
    ).run(
      grantId,
      id,
      input.roleCode,
      scopeType,
      deptCols.institutionalDepartmentCode ?? deptCols.legacyDepartmentId,
      input.orgUnitId ?? orgId,
      input.assignedLocationId,
      JSON.stringify(assignedIds),
      input.effectiveFrom ?? now,
      input.effectiveTo ?? null,
      adminCaller.id,
      'Initial account creation role grant',
      now
    );

    appendAuditEvent(db, {
      userId: adminCaller.id,
      userName: adminCaller.name,
      roleCode: adminCaller.roleCode,
      action: 'USER_CREATED',
      entityType: 'USER',
      entityId: id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Created user ${input.name.trim()} (${input.roleCode}, scope=${scopeType}, loc=${input.assignedLocationId}).`,
    });
    bumpServerRevision(db);
  });

  return listUsersSafe(db, adminCaller).find((u) => u.id === id)!;
}

export function provisionUserPasscodeOrRole(
  db: DatabaseSync,
  adminCaller: UserAccount,
  targetUserId: string,
  patch: {
    passcode?: string;
    roleCode?: RoleCode;
    assignedLocationId?: string;
    departmentId?: string | null;
    orgUnitId?: string | null;
    scopeType?: ScopeType;
    assignedActivityIds?: string[];
    active?: boolean;
  }
): { userId: string; updatedAt: number } {
  if (!getRoleProfile(adminCaller.roleCode).canManageUsers) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN can provision operator credentials or roles.');
  }
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId) as DbUserRow | undefined;
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', `User "${targetUserId}" not found.`);
  }

  const now = Date.now();
  const nextCred = patch.passcode ? hashPasscodeServer(patch.passcode) : null;
  const roleChanged = Boolean(patch.roleCode && patch.roleCode !== existing.role_code);
  const deactivated = patch.active === false;

  const deptCols =
    patch.departmentId !== undefined ? resolveDepartmentColumns(db, patch.departmentId) : null;

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE users SET
        role_code = COALESCE(?, role_code),
        assigned_location_id = COALESCE(?, assigned_location_id),
        department_id = CASE WHEN ? = 1 THEN ? ELSE department_id END,
        institutional_department_code = CASE WHEN ? = 1 THEN ? ELSE institutional_department_code END,
        org_unit_id = CASE WHEN ? = 1 THEN ? ELSE org_unit_id END,
        scope_type = COALESCE(?, scope_type),
        assigned_activity_ids_json = COALESCE(?, assigned_activity_ids_json),
        active = COALESCE(?, active),
        passcode_hash = COALESCE(?, passcode_hash),
        passcode_salt = COALESCE(?, passcode_salt),
        passcode_updated_at = COALESCE(?, passcode_updated_at),
        updated_at = ?
       WHERE id = ?`
    ).run(
      patch.roleCode ?? null,
      patch.assignedLocationId ?? null,
      deptCols ? 1 : 0,
      deptCols?.legacyDepartmentId ?? null,
      deptCols ? 1 : 0,
      deptCols?.institutionalDepartmentCode ?? null,
      patch.orgUnitId !== undefined ? 1 : 0,
      patch.orgUnitId ?? null,
      patch.scopeType ?? null,
      patch.assignedActivityIds !== undefined ? JSON.stringify(patch.assignedActivityIds) : null,
      patch.active === undefined ? null : patch.active ? 1 : 0,
      nextCred?.hash ?? null,
      nextCred?.salt ?? null,
      nextCred ? now : null,
      now,
      targetUserId
    );

    if (roleChanged && patch.roleCode) {
      db.prepare(
        `INSERT INTO user_role_grants (
          id, user_id, role_code, scope_type, scope_department_id, scope_org_unit_id,
          scope_location_id, assigned_entity_ids_json, effective_from, effective_to,
          granted_by_user_id, grant_reason, revoked_at, revoked_by_user_id, revoke_reason, active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, 1, ?)`
      ).run(
        `grant-${now}-${crypto.randomBytes(3).toString('hex')}`,
        targetUserId,
        patch.roleCode,
        patch.scopeType || existing.scope_type || 'GEOGRAPHIC',
        patch.departmentId === undefined ? existing.department_id : patch.departmentId,
        patch.orgUnitId === undefined ? existing.org_unit_id ?? null : patch.orgUnitId,
        patch.assignedLocationId || existing.assigned_location_id,
        JSON.stringify(
          patch.assignedActivityIds ??
            (JSON.parse(String(existing.assigned_activity_ids_json || '[]')) as string[])
        ),
        now,
        adminCaller.id,
        `Role updated ${existing.role_code} -> ${patch.roleCode}`,
        now
      );
    }

    if (deactivated || roleChanged) {
      db.prepare(
        `UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE user_id = ? AND revoked_at IS NULL`
      ).run(
        now,
        deactivated ? 'Account deactivated by administrator' : 'Role changed; re-authentication required',
        targetUserId
      );
    }

    const action = roleChanged
      ? 'USER_ROLE_CHANGED'
      : patch.scopeType || patch.orgUnitId !== undefined || patch.departmentId !== undefined
        ? 'USER_SCOPE_UPDATED'
        : patch.active !== undefined
          ? 'USER_STATUS_CHANGED'
          : 'USER_PROVISIONED';

    appendAuditEvent(db, {
      userId: adminCaller.id,
      userName: adminCaller.name,
      roleCode: adminCaller.roleCode,
      action,
      entityType: 'USER',
      entityId: targetUserId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Updated user account ${targetUserId}${roleChanged ? ` (role=${patch.roleCode})` : ''}${patch.scopeType ? ` (scope=${patch.scopeType})` : ''}${nextCred ? ' (passcode rotated)' : ''}.`,
    });
    bumpServerRevision(db);
  });

  return { userId: targetUserId, updatedAt: now };
}

function mapGrantRow(r: Record<string, unknown>): UserRoleGrantRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    roleCode: r.role_code as RoleCode,
    scopeType: r.scope_type as ScopeType,
    scopeDepartmentId: (r.scope_department_id as string | null) ?? null,
    scopeOrgUnitId: (r.scope_org_unit_id as string | null) ?? null,
    scopeLocationId: String(r.scope_location_id),
    assignedEntityIds: JSON.parse(String(r.assigned_entity_ids_json || '[]')) as string[],
    effectiveFrom: Number(r.effective_from),
    effectiveTo: typeof r.effective_to === 'number' ? r.effective_to : null,
    grantedByUserId: String(r.granted_by_user_id),
    grantReason: String(r.grant_reason),
    revokedAt: typeof r.revoked_at === 'number' ? r.revoked_at : null,
    revokedByUserId: (r.revoked_by_user_id as string | null) ?? null,
    revokeReason: (r.revoke_reason as string | null) ?? null,
    active: Number(r.active) === 1,
    createdAt: Number(r.created_at),
  };
}

export function listUserRoleGrants(
  db: DatabaseSync,
  caller: UserAccount,
  targetUserId: string
): UserRoleGrantRecord[] {
  if (!getRoleProfile(caller.roleCode).canManageUsers && caller.id !== targetUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Not authorized to view grants for another user.');
  }
  const rows = db
    .prepare('SELECT * FROM user_role_grants WHERE user_id = ? ORDER BY created_at DESC')
    .all(targetUserId) as Array<Record<string, unknown>>;
  return rows.map(mapGrantRow);
}

export function assignUserRoleGrant(
  db: DatabaseSync,
  adminCaller: UserAccount,
  input: {
    userId: string;
    roleCode: RoleCode;
    scopeType: ScopeType;
    scopeDepartmentId?: string | null;
    scopeOrgUnitId?: string | null;
    scopeLocationId: string;
    assignedEntityIds?: string[];
    effectiveFrom?: number;
    effectiveTo?: number | null;
    grantReason?: string;
  }
): UserRoleGrantRecord {
  if (!getRoleProfile(adminCaller.roleCode).canManageUsers) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN can assign role grants.');
  }
  const targetUser = db.prepare('SELECT id FROM users WHERE id = ?').get(input.userId) as
    | { id?: string }
    | undefined;
  if (!targetUser) {
    throw new AppError(404, 'NOT_FOUND', `User "${input.userId}" not found.`);
  }

  const now = Date.now();
  const id = `grant-${now}-${crypto.randomBytes(3).toString('hex')}`;
  const effectiveFrom = input.effectiveFrom ?? now;
  const effectiveTo = input.effectiveTo ?? null;
  if (effectiveTo !== null && effectiveTo < effectiveFrom) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Grant effectiveTo cannot be earlier than effectiveFrom.');
  }

  const grantDeptCols = input.scopeDepartmentId
    ? resolveDepartmentColumns(db, input.scopeDepartmentId)
    : null;

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO user_role_grants (
        id, user_id, role_code, scope_type, scope_department_id, scope_org_unit_id,
        scope_location_id, assigned_entity_ids_json, effective_from, effective_to,
        granted_by_user_id, grant_reason, revoked_at, revoked_by_user_id, revoke_reason, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?)`
    ).run(
      id,
      input.userId,
      input.roleCode,
      input.scopeType,
      grantDeptCols?.institutionalDepartmentCode ?? grantDeptCols?.legacyDepartmentId ?? null,
      input.scopeOrgUnitId ?? null,
      input.scopeLocationId,
      JSON.stringify(input.assignedEntityIds || []),
      effectiveFrom,
      effectiveTo,
      adminCaller.id,
      input.grantReason?.trim() || 'Administrative role grant',
      now
    );

    db.prepare(
      `UPDATE users SET role_code = ?, scope_type = ?, department_id = COALESCE(?, department_id),
       institutional_department_code = COALESCE(?, institutional_department_code),
       org_unit_id = COALESCE(?, org_unit_id), assigned_location_id = ?,
       assigned_activity_ids_json = ?, updated_at = ? WHERE id = ?`
    ).run(
      input.roleCode,
      input.scopeType,
      grantDeptCols?.legacyDepartmentId ?? null,
      grantDeptCols?.institutionalDepartmentCode ?? null,
      input.scopeOrgUnitId ?? null,
      input.scopeLocationId,
      JSON.stringify(input.assignedEntityIds || []),
      now,
      input.userId
    );

    appendAuditEvent(db, {
      userId: adminCaller.id,
      userName: adminCaller.name,
      roleCode: adminCaller.roleCode,
      action: 'ROLE_GRANT_ASSIGNED',
      entityType: 'USER',
      entityId: input.userId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Assigned effective-dated role grant ${input.roleCode} (${input.scopeType}) to ${input.userId}.`,
    });
    bumpServerRevision(db);
  });

  const saved = db.prepare('SELECT * FROM user_role_grants WHERE id = ?').get(id) as Record<string, unknown>;
  return mapGrantRow(saved);
}

export function revokeUserRoleGrant(
  db: DatabaseSync,
  adminCaller: UserAccount,
  userId: string,
  grantId: string,
  reason = 'Administrative revocation'
): UserRoleGrantRecord {
  if (!getRoleProfile(adminCaller.roleCode).canManageUsers) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN can revoke role grants.');
  }
  const existing = db
    .prepare('SELECT * FROM user_role_grants WHERE id = ? AND user_id = ?')
    .get(grantId, userId) as Record<string, unknown> | undefined;
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', `Role grant "${grantId}" for user "${userId}" not found.`);
  }

  const now = Date.now();
  runInTransaction(db, () => {
    db.prepare(
      `UPDATE user_role_grants SET active = 0, revoked_at = ?, revoked_by_user_id = ?, revoke_reason = ? WHERE id = ?`
    ).run(now, adminCaller.id, reason, grantId);

    appendAuditEvent(db, {
      userId: adminCaller.id,
      userName: adminCaller.name,
      roleCode: adminCaller.roleCode,
      action: 'ROLE_GRANT_REVOKED',
      entityType: 'USER',
      entityId: userId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Revoked role grant ${grantId} for ${userId}: ${reason}`,
    });
    bumpServerRevision(db);
  });

  const saved = db.prepare('SELECT * FROM user_role_grants WHERE id = ?').get(grantId) as Record<string, unknown>;
  return mapGrantRow(saved);
}
