import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { NextFunction, Request, Response } from 'express';
import { isRoleGrantEffectiveAt, type ScopeType } from '../../src/lib/institutionalConfig.ts';
import {
  getRoleProfile,
  isWithinOrganizationalScope,
  isWithinUserScope,
  type ScopedEntityMetadata,
} from '../../src/lib/permissions.ts';
import type { LocationUnit, RoleCode, UserAccount } from '../../src/types/bqqu';
import { AppError } from './errorHandler.ts';

export interface AuthenticatedContext {
  sessionId: string;
  user: UserAccount & {
    departmentId: string | null;
    orgUnitId?: string;
    scopeType?: ScopeType;
    assignedActivityIds?: string[];
  };
  expiresAt: number;
}

export type AuthenticatedRequest = Request & {
  auth?: AuthenticatedContext;
};

const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');

export function getSessionSecret(): string {
  return process.env.BQQU_SESSION_SECRET?.trim() || EPHEMERAL_SIGNING_SECRET;
}

export function hashToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
}

export function hashPasscodeServer(passcode: string): { hash: string; salt: string } {
  const trimmed = passcode.trim();
  if (trimmed.length < 6) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Passcode must be at least 6 characters long.');
  }
  const saltBytes = crypto.randomBytes(16);
  const saltB64 = saltBytes.toString('base64');
  const derived = crypto.scryptSync(trimmed, saltB64, 32);
  return {
    hash: `scrypt$${derived.toString('base64')}`,
    salt: saltB64,
  };
}

export function verifyPasscodeServer(passcode: string, expectedHash: string, saltB64: string): boolean {
  const trimmed = passcode.trim();
  if (!trimmed || !expectedHash || !saltB64) return false;

  if (expectedHash.startsWith('scrypt$')) {
    const storedB64 = expectedHash.slice('scrypt$'.length);
    const derived = crypto.scryptSync(trimmed, saltB64, 32);
    const storedBuf = Buffer.from(storedB64, 'base64');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  }

  // Interoperable fallback with client WebCrypto PBKDF2-SHA256 (100,000 iterations)
  const saltBuf = Buffer.from(saltB64, 'base64');
  const pbkdf2Derived = crypto.pbkdf2Sync(trimmed, saltBuf, 100000, 32, 'sha256');
  const storedBuf = Buffer.from(expectedHash, 'base64');
  if (pbkdf2Derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(pbkdf2Derived, storedBuf);
}

export function extractBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  const token = parts[1].trim();
  return token.length >= 16 ? token : null;
}

export function requireAuth(db: DatabaseSync) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        throw new AppError(401, 'UNAUTHORIZED', 'Missing or malformed Bearer session token.');
      }
      const tokenDigest = hashToken(token);
      const now = Date.now();

      const row = db
        .prepare(
          `SELECT s.id AS session_id, s.expires_at, s.revoked_at,
                  u.id, u.name, u.email, u.role_code, u.organization_unit_id,
                  u.department_id, u.institutional_department_code, u.assigned_location_id, u.org_unit_id,
                  u.scope_type, u.assigned_activity_ids_json, u.active, u.last_active_at
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ?`
        )
        .get(tokenDigest) as
        | {
            session_id: string;
            expires_at: number;
            revoked_at: number | null;
            id: string;
            name: string;
            email: string;
            role_code: RoleCode;
            organization_unit_id: string;
            department_id: string | null;
            institutional_department_code: string | null;
            assigned_location_id: string;
            org_unit_id: string | null;
            scope_type: ScopeType | null;
            assigned_activity_ids_json: string | null;
            active: number;
            last_active_at: number;
          }
        | undefined;

      if (!row || row.revoked_at !== null || row.active !== 1) {
        throw new AppError(401, 'UNAUTHORIZED', 'Session is invalid, revoked, or inactive.');
      }
      if (row.expires_at <= now) {
        throw new AppError(401, 'UNAUTHORIZED', 'Session has expired. Please sign in again.');
      }

      // Enforce effective-dated role grant validation when grants exist for user
      const hasGrantsTable = Boolean(
        (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_role_grants'")
            .get() as { name?: string } | undefined
        )?.name
      );

      let effectiveScopeType: ScopeType =
        row.scope_type || (row.role_code === 'ADMIN' ? 'INSTITUTION' : 'GEOGRAPHIC');
      let effectiveOrgUnitId: string | undefined = row.org_unit_id ?? undefined;
      let effectiveDepartmentId: string | null = row.institutional_department_code ?? row.department_id;
      let effectiveAssignedIds: string[] = JSON.parse(
        String(row.assigned_activity_ids_json || '[]')
      ) as string[];

      if (hasGrantsTable) {
        const grants = db
          .prepare(
            `SELECT id, role_code, scope_type, scope_department_id, scope_org_unit_id,
                    assigned_entity_ids_json, effective_from, effective_to, revoked_at, active
             FROM user_role_grants WHERE user_id = ?`
          )
          .all(row.id) as Array<{
          id: string;
          role_code: RoleCode;
          scope_type: ScopeType;
          scope_department_id: string | null;
          scope_org_unit_id: string | null;
          assigned_entity_ids_json: string;
          effective_from: number;
          effective_to: number | null;
          revoked_at: number | null;
          active: number;
        }>;

        if (grants.length > 0) {
          const validGrant = grants.find(
            (g) =>
              g.role_code === row.role_code &&
              isRoleGrantEffectiveAt(
                {
                  active: g.active === 1,
                  revokedAt: g.revoked_at,
                  effectiveFrom: g.effective_from,
                  effectiveTo: g.effective_to,
                },
                now
              )
          );
          if (!validGrant) {
            throw new AppError(
              403,
              'FORBIDDEN',
              'No active effective-dated role grant exists for this operator at current timestamp.'
            );
          }
          // Apply scope constraints from grant if specified
          effectiveScopeType = row.scope_type || validGrant.scope_type;
          if (!effectiveOrgUnitId && validGrant.scope_org_unit_id) {
            effectiveOrgUnitId = validGrant.scope_org_unit_id;
          }
          if (!effectiveDepartmentId && validGrant.scope_department_id) {
            effectiveDepartmentId = validGrant.scope_department_id;
          }
          const grantAssigned = JSON.parse(String(validGrant.assigned_entity_ids_json || '[]')) as string[];
          if (effectiveAssignedIds.length === 0 && grantAssigned.length > 0) {
            effectiveAssignedIds = grantAssigned;
          }
        }
      }

      db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, row.session_id);

      req.auth = {
        sessionId: row.session_id,
        expiresAt: row.expires_at,
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          roleCode: row.role_code,
          organizationUnitId: row.organization_unit_id,
          departmentId: effectiveDepartmentId,
          orgUnitId: effectiveOrgUnitId,
          scopeType: effectiveScopeType,
          assignedActivityIds: effectiveAssignedIds,
          assignedLocationId: row.assigned_location_id,
          active: true,
          lastActiveAt: row.last_active_at,
        },
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function loadLocationsForScope(db: DatabaseSync): {
  locations: LocationUnit[];
  enforceStrictLocationScope: boolean;
} {
  const orgRow = db
    .prepare('SELECT enforce_strict_location_scope FROM organizations LIMIT 1')
    .get() as { enforce_strict_location_scope?: number } | undefined;

  const locRows = db
    .prepare(
      `SELECT id, code, official_code, name, english_name, afaan_oromo_name, level, administrative_type,
              parent_id, region_id, zone_id, woreda_id, kebele_id, path_json, depth,
              latitude, longitude, verification_status, coordinate_quality, boundary_quality, active,
              organization_unit_id, created_by_user_id, created_at, updated_at
       FROM locations`
    )
    .all() as Array<Record<string, unknown>>;

  const locations: LocationUnit[] = locRows.map((r) => ({
    id: String(r.id),
    code: String(r.code),
    officialCode: (r.official_code as string | null) ?? undefined,
    name: String(r.name),
    englishName: (r.english_name as string | null) ?? undefined,
    afaanOromoName: (r.afaan_oromo_name as string | null) ?? undefined,
    level: r.level as LocationUnit['level'],
    administrativeType: (r.administrative_type as LocationUnit['administrativeType']) ?? undefined,
    parentId: (r.parent_id as string | null) ?? undefined,
    regionId: (r.region_id as string | null) ?? undefined,
    zoneId: (r.zone_id as string | null) ?? undefined,
    woredaId: (r.woreda_id as string | null) ?? undefined,
    kebeleId: (r.kebele_id as string | null) ?? undefined,
    path: JSON.parse(String(r.path_json || '[]')) as string[],
    depth: Number(r.depth) as 0 | 1 | 2 | 3,
    latitude: typeof r.latitude === 'number' ? r.latitude : undefined,
    longitude: typeof r.longitude === 'number' ? r.longitude : undefined,
    verificationStatus: (r.verification_status as LocationUnit['verificationStatus']) ?? 'VERIFIED',
    coordinateQuality: (r.coordinate_quality as LocationUnit['coordinateQuality']) ?? 'CENTROID_ESTIMATED',
    boundaryQuality: (r.boundary_quality as LocationUnit['boundaryQuality']) ?? 'NONE',
    active: Number(r.active) === 1,
    organizationUnitId: String(r.organization_unit_id),
    createdByUserId: String(r.created_by_user_id),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));

  return {
    locations,
    enforceStrictLocationScope: orgRow ? Number(orgRow.enforce_strict_location_scope) === 1 : true,
  };
}

export function loadOrgUnitParentMap(db: DatabaseSync): Map<string, string | null> {
  const hasOrgUnits = Boolean(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'org_units'")
        .get() as { name?: string } | undefined
    )?.name
  );
  if (!hasOrgUnits) return new Map();

  const rows = db.prepare('SELECT id, parent_id FROM org_units').all() as Array<{
    id: string;
    parent_id: string | null;
  }>;
  return new Map(rows.map((r) => [r.id, r.parent_id]));
}

export function resolveLegacyDepartmentFk(db: DatabaseSync, deptInput?: string | null): string | null {
  if (!deptInput || !deptInput.trim()) return null;
  const trimmed = deptInput.trim();
  const hasInstTable = Boolean(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'institutional_departments'")
        .get() as { name?: string } | undefined
    )?.name
  );
  if (hasInstTable) {
    const inst = db
      .prepare('SELECT mapped_legacy_department_id FROM institutional_departments WHERE code = ?')
      .get(trimmed) as { mapped_legacy_department_id: string | null } | undefined;
    if (inst?.mapped_legacy_department_id) {
      const legacyExists = db
        .prepare('SELECT id FROM departments WHERE id = ?')
        .get(inst.mapped_legacy_department_id) as { id: string } | undefined;
      if (legacyExists) return legacyExists.id;
    }
  }
  const direct = db.prepare('SELECT id FROM departments WHERE id = ?').get(trimmed) as { id: string } | undefined;
  return direct?.id ?? null;
}

export function assertLocationScope(
  db: DatabaseSync,
  user: UserAccount,
  targetLocationId: string
): void {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  if (!isWithinUserScope(user, targetLocationId, locations, enforceStrictLocationScope)) {
    throw new AppError(
      403,
      'SCOPE_VIOLATION',
      `Geographic scope violation: location "${targetLocationId}" is outside user jurisdiction "${user.assignedLocationId}".`
    );
  }
}

export function assertEntityScope(
  db: DatabaseSync,
  user: UserAccount,
  entityMeta: ScopedEntityMetadata
): void {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const orgUnitParentMap = loadOrgUnitParentMap(db);
  const check = isWithinOrganizationalScope(
    user,
    entityMeta,
    locations,
    enforceStrictLocationScope,
    orgUnitParentMap
  );
  if (!check.allowed) {
    throw new AppError(403, 'SCOPE_VIOLATION', check.reason || 'Organizational scope violation.');
  }
}

export function isEntityWithinScope(
  db: DatabaseSync,
  user: UserAccount,
  entityMeta: ScopedEntityMetadata,
  cached?: {
    locations: LocationUnit[];
    enforceStrictLocationScope: boolean;
    orgUnitParentMap: Map<string, string | null>;
  }
): boolean {
  const scopeCtx = cached || {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  return isWithinOrganizationalScope(
    user,
    entityMeta,
    scopeCtx.locations,
    scopeCtx.enforceStrictLocationScope,
    scopeCtx.orgUnitParentMap
  ).allowed;
}

export function assertAuthenticated(req: AuthenticatedRequest): AuthenticatedContext {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required.');
  }
  return req.auth;
}

export function assertAdmin(req: AuthenticatedRequest): AuthenticatedContext {
  const ctx = assertAuthenticated(req);
  if (!getRoleProfile(ctx.user.roleCode).canManageUsers && ctx.user.roleCode !== 'ADMIN') {
    throw new AppError(403, 'FORBIDDEN', 'Administrative authority is required.');
  }
  return ctx;
}
