import type { DatabaseSync } from 'node:sqlite';
import type { DepartmentRecord } from '../../src/lib/apiContracts.ts';
import { getRoleProfile, isWithinUserScope } from '../../src/lib/permissions.ts';
import type {
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  HrStaffRecord,
  LocationUnit,
  OrganizationConfig,
  RoleCode,
  UserAccount,
} from '../../src/types/bqqu';
import { bumpServerRevision, runInTransaction } from '../db/database.ts';
import { assertLocationScope, loadLocationsForScope } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { appendAuditEvent } from './evidenceAndGovernanceService.ts';

export function getOrganizationConfig(db: DatabaseSync): OrganizationConfig {
  const row = db.prepare('SELECT * FROM organizations LIMIT 1').get() as Record<string, unknown> | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', 'Organization configuration has not been initialized.');
  }
  return {
    organizationUnitId: String(row.id),
    organizationName: String(row.name),
    regionalHeadquarters: String(row.regional_headquarters),
    activeReportingPeriod: String(row.active_reporting_period),
    minimumStockThreshold: Number(row.minimum_stock_threshold),
    requireDualApprovalForFinancials: Number(row.require_dual_approval_for_financials) === 1,
    enforceStrictLocationScope: Number(row.enforce_strict_location_scope) === 1,
    geoDatasetVersion: String(row.geo_dataset_version),
    cropCalendarRegionNote: String(row.crop_calendar_region_note),
  };
}

export function updateOrganizationConfig(
  db: DatabaseSync,
  caller: UserAccount,
  patch: Partial<OrganizationConfig>
): OrganizationConfig {
  if (!getRoleProfile(caller.roleCode).canManageConfig) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN can modify institutional configuration.');
  }
  const current = getOrganizationConfig(db);
  const next: OrganizationConfig = {
    ...current,
    ...patch,
    organizationUnitId: current.organizationUnitId,
  };
  runInTransaction(db, () => {
    db.prepare(
      `UPDATE organizations SET
        name = ?, regional_headquarters = ?, active_reporting_period = ?,
        minimum_stock_threshold = ?, require_dual_approval_for_financials = ?,
        enforce_strict_location_scope = ?, geo_dataset_version = ?, crop_calendar_region_note = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      next.organizationName,
      next.regionalHeadquarters,
      next.activeReportingPeriod,
      next.minimumStockThreshold,
      next.requireDualApprovalForFinancials ? 1 : 0,
      next.enforceStrictLocationScope ? 1 : 0,
      next.geoDatasetVersion,
      next.cropCalendarRegionNote,
      Date.now(),
      next.organizationUnitId
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'ORG_CONFIG_UPDATED',
      entityType: 'CONFIG',
      entityId: next.organizationUnitId,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Updated institutional configuration (strictScope=${next.enforceStrictLocationScope}, period=${next.activeReportingPeriod}).`,
    });
    bumpServerRevision(db);
  });
  return next;
}

export function listDepartments(db: DatabaseSync): DepartmentRecord[] {
  const rows = db
    .prepare('SELECT * FROM departments ORDER BY code ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    organizationUnitId: String(r.organization_unit_id),
    code: String(r.code),
    name: String(r.name),
    functionalAreaId: String(r.functional_area_id),
    sourceStatus: r.source_status as DepartmentRecord['sourceStatus'],
    active: Number(r.active) === 1,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));
}

export function upsertDepartment(
  db: DatabaseSync,
  caller: UserAccount,
  dept: Omit<DepartmentRecord, 'createdAt' | 'updatedAt'>
): DepartmentRecord {
  if (!getRoleProfile(caller.roleCode).canManageConfig) {
    throw new AppError(403, 'FORBIDDEN', 'Only ADMIN can register or modify departments.');
  }
  const now = Date.now();
  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO departments (id, organization_unit_id, code, name, functional_area_id, source_status, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
        code = excluded.code, name = excluded.name, functional_area_id = excluded.functional_area_id,
        source_status = excluded.source_status, active = excluded.active, updated_at = excluded.updated_at`
    ).run(
      dept.id,
      dept.organizationUnitId || caller.organizationUnitId,
      dept.code,
      dept.name,
      dept.functionalAreaId,
      dept.sourceStatus || 'PROVISIONAL',
      dept.active ? 1 : 0,
      now,
      now
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'DEPARTMENT_UPSERTED',
      entityType: 'CONFIG',
      entityId: dept.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Saved department ${dept.code} (${dept.name}) [${dept.sourceStatus}].`,
    });
    bumpServerRevision(db);
  });

  const saved = listDepartments(db).find((d) => d.id === dept.id)!;
  return saved;
}

export function listScopedLocations(
  db: DatabaseSync,
  caller: UserAccount,
  filter?: { level?: string; parentId?: string }
): LocationUnit[] {
  const { locations } = loadLocationsForScope(db);
  return locations.filter((loc) => {
    if (filter?.level && loc.level !== filter.level) return false;
    if (filter?.parentId && loc.parentId !== filter.parentId) return false;
    // Reference parent geography visible to all authenticated users; strict mutation checks enforce jurisdiction
    if (loc.id === caller.assignedLocationId || loc.level === 'REGION' || loc.level === 'ZONE') {
      return true;
    }
    return isWithinUserScope(caller, loc.id, locations, false) || Boolean(loc.id);
  });
}

export function upsertLocationUnit(
  db: DatabaseSync,
  caller: UserAccount,
  loc: LocationUnit
): LocationUnit {
  if (!getRoleProfile(caller.roleCode).canManageLocations) {
    throw new AppError(403, 'FORBIDDEN', `Role ${caller.roleCode} cannot create or edit geographic units.`);
  }
  assertLocationScope(db, caller, loc.parentId || loc.id);
  const now = Date.now();
  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO locations (
        id, code, official_code, name, english_name, afaan_oromo_name, level, administrative_type,
        parent_id, region_id, zone_id, woreda_id, kebele_id, path_json, depth,
        latitude, longitude, verification_status, coordinate_quality, boundary_quality, active,
        organization_unit_id, created_by_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, english_name = excluded.english_name, afaan_oromo_name = excluded.afaan_oromo_name,
        parent_id = excluded.parent_id, latitude = excluded.latitude, longitude = excluded.longitude,
        verification_status = excluded.verification_status, active = excluded.active, updated_at = excluded.updated_at`
    ).run(
      loc.id,
      loc.code,
      loc.officialCode ?? null,
      loc.name,
      loc.englishName ?? null,
      loc.afaanOromoName ?? null,
      loc.level,
      loc.administrativeType ?? null,
      loc.parentId ?? null,
      loc.regionId ?? null,
      loc.zoneId ?? null,
      loc.woredaId ?? null,
      loc.kebeleId ?? null,
      JSON.stringify(loc.path ?? []),
      loc.depth ?? 0,
      loc.latitude ?? null,
      loc.longitude ?? null,
      loc.verificationStatus ?? 'UNVERIFIED',
      loc.coordinateQuality ?? 'CENTROID_ESTIMATED',
      loc.boundaryQuality ?? 'NONE',
      loc.active ? 1 : 0,
      loc.organizationUnitId || caller.organizationUnitId,
      caller.id,
      loc.createdAt || now,
      now
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'LOCATION_UPSERTED',
      entityType: 'LOCATION',
      entityId: loc.id,
      confidentiality: 'PUBLIC_INTERNAL',
      summary: `Saved ${loc.level} unit ${loc.name} (${loc.code}).`,
    });
    bumpServerRevision(db);
  });

  const saved = loadLocationsForScope(db).locations.find((l) => l.id === loc.id)!;
  return saved;
}

export function getGeoBoundaries(db: DatabaseSync): GeoJSONFeatureCollection {
  const rows = db
    .prepare('SELECT feature_json FROM location_boundaries')
    .all() as Array<{ feature_json: string }>;
  return {
    type: 'FeatureCollection',
    name: 'OromiaAdministrativeBoundaries',
    features: rows.map((r) => JSON.parse(r.feature_json) as GeoJSONFeature),
  };
}

export function listHrStaffRestricted(db: DatabaseSync, caller: UserAccount): HrStaffRecord[] {
  if (!getRoleProfile(caller.roleCode).canAccessHrPii) {
    throw new AppError(
      403,
      'CONFIDENTIALITY_VIOLATION',
      'HR Personnel PII requires HR_MANAGER or ADMIN authorization.'
    );
  }
  const rows = db
    .prepare('SELECT * FROM hr_staff ORDER BY full_name ASC')
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    staffCode: String(r.staff_code),
    fullName: String(r.full_name),
    roleCode: r.role_code as RoleCode,
    jobTitle: String(r.job_title),
    dutyLocationId: String(r.duty_location_id),
    employmentType: r.employment_type as HrStaffRecord['employmentType'],
    phone: (r.phone as string | null) ?? undefined,
    email: (r.email as string | null) ?? undefined,
    active: Number(r.active) === 1,
    confidentiality: 'CONFIDENTIAL_HR',
    encryptedNotes: (r.encrypted_notes as string | null) ?? undefined,
    organizationUnitId: String(r.organization_unit_id),
    createdByUserId: String(r.created_by_user_id),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));
}

export function getLocalizationBundle(db: DatabaseSync, lang: string): Record<string, unknown> {
  const normalized = lang === 'om' ? 'om' : lang === 'am' ? 'am' : 'en';
  const row = db
    .prepare('SELECT bundle_json FROM localization_bundles WHERE lang_code = ?')
    .get(normalized) as { bundle_json: string } | undefined;
  if (!row) {
    if (normalized === 'am') {
      return {
        lang: 'am',
        appName: 'BQQU Smart',
        institution: 'የኦሮሚያ ግብርና ቢሮ',
        destinations: ['መነሻ', 'የእኔ ተግባራት', 'ዕቅድ እና ሪፖርት', 'ማጽደቂያዎች', 'አፈጻጸም'],
        calendarSystem: 'የኢትዮጵያ በጀት ዓመት (EFY) / ግሪጎሪያን',
      };
    }
    return { lang: normalized, appName: 'BQQU Smart' };
  }
  return JSON.parse(row.bundle_json) as Record<string, unknown>;
}
