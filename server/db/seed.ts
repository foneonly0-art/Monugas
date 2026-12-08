import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { OROMIA_GEOJSON_BOUNDARIES, OROMIA_LOCATIONS } from '../../src/data/oromiaData.ts';
import { createPlanningReportingSeed } from '../../src/data/planningReportingSeed.ts';
import { UX_PROFILES } from '../../src/lib/informationArchitecture.ts';
import { ROLE_PERMISSION_MATRIX } from '../../src/lib/permissions.ts';
import type { AgLandCompactSeedItem } from '../../src/types/standardizedReporting';
import type { CentralAppState, RoleCode } from '../../src/types/bqqu';
import { runInTransaction } from './database.ts';
import { ensurePhase3BaselineSeeded } from './phase3SeedAndMigration.ts';
import { seedWorkflowDefinitions } from '../../scripts/migrate_phase7_workflow.ts';

const ORG_ID = 'org-oromia-bqqu';

export interface SeedResult {
  seeded: boolean;
  counts: {
    organizations: number;
    departments: number;
    locations: number;
    users: number;
    activities: number;
    records: number;
    plans: number;
    institutionalDepartments?: number;
    canonicalActivities?: number;
    duplicateGroups?: number;
  };
}

interface BaselineDeptDef {
  id: string;
  code: string;
  name: string;
  functionalAreaId: string;
  sourceStatus: 'SEED_VERIFIED' | 'OFFICIAL_MASTER' | 'PROVISIONAL';
}

const VERIFIED_SEED_DEPARTMENTS: BaselineDeptDef[] = [
  { id: 'dept-reg-plan-ext', code: 'DEPT-01', name: 'Regional Planning & Extension Directorate', functionalAreaId: 'FA-02', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-ext-gis', code: 'DEPT-02', name: 'Extension & GIS Directorate', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-irr-ws-eng', code: 'DEPT-03', name: 'Irrigation & Watershed Engineering', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-input-supply', code: 'DEPT-04', name: 'Agricultural Input & Seed Supply Desk', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-crop-prod', code: 'DEPT-05', name: 'Crop Production & Horticulture Directorate', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-livestock', code: 'DEPT-06', name: 'Livestock & Pastoral Health Directorate', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-forest-nursery', code: 'DEPT-07', name: 'Forestry, Agroforestry & Nursery Directorate', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-food-sec', code: 'DEPT-08', name: 'Food Security & PSNP Coordination Unit', functionalAreaId: 'FA-01', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-me-eval', code: 'DEPT-09', name: 'Monitoring, Evaluation & Reporting Directorate', functionalAreaId: 'FA-04', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-safeguards', code: 'DEPT-10', name: 'Social Safeguards & M15 Grievance Unit', functionalAreaId: 'FA-05', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-hr-admin', code: 'DEPT-11', name: 'Human Resources & Administration Directorate', functionalAreaId: 'FA-06', sourceStatus: 'SEED_VERIFIED' },
  { id: 'dept-wua-gov', code: 'DEPT-12', name: 'WUA & Scheme O&M Governance Unit', functionalAreaId: 'FA-01', sourceStatus: 'PROVISIONAL' },
];

const DEFAULT_ROLE_DEPARTMENT: Record<RoleCode, string> = {
  EXTENSION_OFFICER: 'dept-ext-gis',
  SUPERVISOR: 'dept-reg-plan-ext',
  STOREKEEPER: 'dept-input-supply',
  ENGINEER: 'dept-irr-ws-eng',
  CASE_OFFICER: 'dept-safeguards',
  HR_MANAGER: 'dept-hr-admin',
  ADMIN: 'dept-reg-plan-ext',
};

function mapFunctionalCategoryToDept(cat: string): string {
  switch (cat) {
    case 'IRRIGATION':
      return 'dept-irr-ws-eng';
    case 'CROP_PRODUCTION':
      return 'dept-crop-prod';
    case 'AGRICULTURAL_INPUTS':
      return 'dept-input-supply';
    case 'LIVESTOCK':
      return 'dept-livestock';
    case 'FORESTRY_NURSERY':
    case 'WATERSHED_DEVELOPMENT':
    case 'NATURAL_RESOURCES':
      return 'dept-forest-nursery';
    case 'FOOD_SECURITY':
      return 'dept-food-sec';
    default:
      return 'dept-ext-gis';
  }
}

export function ensureDatabaseSeeded(db: DatabaseSync, providedState?: CentralAppState): SeedResult {
  const existingOrg = db
    .prepare('SELECT COUNT(*) AS cnt FROM organizations')
    .get() as { cnt: number };

  if (existingOrg.cnt > 0) {
    const p3 = ensurePhase3BaselineSeeded(db);
    seedWorkflowDefinitions(db);
    const locCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM locations').get() as { cnt: number }).cnt;
    const usrCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
    const actCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM activities').get() as { cnt: number }).cnt;
    const recCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM implementation_records').get() as { cnt: number }).cnt;
    const planCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM plans').get() as { cnt: number }).cnt;
    const deptCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM departments').get() as { cnt: number }).cnt;
    return {
      seeded: false,
      counts: {
        organizations: existingOrg.cnt,
        departments: deptCnt,
        locations: locCnt,
        users: usrCnt,
        activities: actCnt,
        records: recCnt,
        plans: planCnt,
        institutionalDepartments: p3.institutionalDepartments,
        canonicalActivities: p3.canonicalActivities,
        duplicateGroups: p3.duplicateGroups,
      },
    };
  }

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const prSeed = providedState || createPlanningReportingSeed(now, ORG_ID);

  const seedUsers = providedState?.users ?? [
    { id: 'usr-da-01', name: 'Abebe Tadesse', email: 'abebe.tadesse@bqqu.oromia.gov.et', roleCode: 'EXTENSION_OFFICER' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-wr-adaa', active: true, lastActiveAt: now - 3600000 },
    { id: 'usr-supervisor-01', name: 'Chaltu Gemechu', email: 'chaltu.gemechu@bqqu.oromia.gov.et', roleCode: 'SUPERVISOR' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-oromia', active: true, lastActiveAt: now },
    { id: 'usr-store-01', name: 'Dawit Bekele', email: 'dawit.bekele@bqqu.oromia.gov.et', roleCode: 'STOREKEEPER' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-zn-east-shewa', active: true, lastActiveAt: now - 7200000 },
    { id: 'usr-eng-01', name: 'Bonsa Mekonnen', email: 'bonsa.mekonnen@bqqu.oromia.gov.et', roleCode: 'ENGINEER' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-oromia', active: true, lastActiveAt: now - 10800000 },
    { id: 'usr-case-01', name: 'Fatiya Ibrahim', email: 'fatiya.ibrahim@bqqu.oromia.gov.et', roleCode: 'CASE_OFFICER' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-oromia', active: true, lastActiveAt: now - 14400000 },
    { id: 'usr-hr-01', name: 'Tola Dibaba', email: 'tola.dibaba@bqqu.oromia.gov.et', roleCode: 'HR_MANAGER' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-oromia', active: true, lastActiveAt: now - 18000000 },
    { id: 'usr-admin-01', name: 'Lensa Girma', email: 'lensa.girma@bqqu.oromia.gov.et', roleCode: 'ADMIN' as RoleCode, organizationUnitId: ORG_ID, assignedLocationId: 'loc-oromia', active: true, lastActiveAt: now - 600000 },
  ];

  const orgConfig = providedState?.config ?? {
    organizationUnitId: ORG_ID,
    organizationName: 'Oromia Bureau of Agriculture — BQQU Smart Operations',
    regionalHeadquarters: 'Finfinne / Adama Coordination Desk',
    activeReportingPeriod: '2026-Q4',
    minimumStockThreshold: 200,
    requireDualApprovalForFinancials: true,
    enforceStrictLocationScope: true,
    geoDatasetVersion: '2026.11-oromia-eh-bedeno',
    cropCalendarRegionNote: 'Meher (Jun–Nov) and Belg (Feb–May) agricultural calendar windows.',
  };

  let unkaaRows: AgLandCompactSeedItem[] = [];
  const unkaaPath = path.resolve(process.cwd(), 'src', 'data', 'unkaaSeed.json');
  if (fs.existsSync(unkaaPath)) {
    unkaaRows = JSON.parse(fs.readFileSync(unkaaPath, 'utf8')) as AgLandCompactSeedItem[];
  }

  let seededLocationCount = 0;
  let seededRecordCount = 0;

  runInTransaction(db, () => {
    // 1. Organization
    db.prepare(
      `INSERT INTO organizations (
        id, name, regional_headquarters, active_reporting_period,
        minimum_stock_threshold, require_dual_approval_for_financials,
        enforce_strict_location_scope, geo_dataset_version, crop_calendar_region_note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      orgConfig.organizationUnitId,
      orgConfig.organizationName,
      orgConfig.regionalHeadquarters,
      orgConfig.activeReportingPeriod,
      orgConfig.minimumStockThreshold,
      orgConfig.requireDualApprovalForFinancials ? 1 : 0,
      orgConfig.enforceStrictLocationScope ? 1 : 0,
      orgConfig.geoDatasetVersion,
      orgConfig.cropCalendarRegionNote,
      now
    );

    // 2. Departments
    const insertDept = db.prepare(
      `INSERT INTO departments (id, organization_unit_id, code, name, functional_area_id, source_status, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );
    for (const d of VERIFIED_SEED_DEPARTMENTS) {
      insertDept.run(d.id, orgConfig.organizationUnitId, d.code, d.name, d.functionalAreaId, d.sourceStatus, now, now);
    }

    // 3. Roles
    const insertRole = db.prepare(
      `INSERT INTO roles (role_code, label, description, ux_profile_id, permissions_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const [roleCode, prof] of Object.entries(ROLE_PERMISSION_MATRIX)) {
      const ux = UX_PROFILES.find((p) => p.mappedInstitutionalRoles.includes(roleCode as RoleCode));
      insertRole.run(
        roleCode,
        prof.label,
        prof.description,
        ux?.id || 'PROFILE_A_FIELD_EXPERT',
        JSON.stringify(prof),
        now
      );
    }

    // 4. Locations (parent-before-child topological sort for strict FK integrity)
    const locations = providedState?.locations || OROMIA_LOCATIONS;
    const sortedLocs = [...locations].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0));
    seededLocationCount = sortedLocs.length;
    const insertedLocIds = new Set<string>();
    const insertLoc = db.prepare(
      `INSERT INTO locations (
        id, code, official_code, name, english_name, afaan_oromo_name, level, administrative_type,
        parent_id, region_id, zone_id, woreda_id, kebele_id, path_json, depth,
        latitude, longitude, verification_status, coordinate_quality, boundary_quality, active,
        organization_unit_id, created_by_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const loc of sortedLocs) {
      const safeParent = loc.parentId && insertedLocIds.has(loc.parentId) ? loc.parentId : null;
      insertLoc.run(
        loc.id,
        loc.code,
        loc.officialCode ?? null,
        loc.name,
        loc.englishName ?? null,
        loc.afaanOromoName ?? null,
        loc.level,
        loc.administrativeType ?? null,
        safeParent,
        loc.regionId ?? null,
        loc.zoneId ?? null,
        loc.woredaId ?? null,
        loc.kebeleId ?? null,
        JSON.stringify(loc.path ?? []),
        loc.depth ?? 0,
        loc.latitude ?? null,
        loc.longitude ?? null,
        loc.verificationStatus ?? 'VERIFIED',
        loc.coordinateQuality ?? 'CENTROID_ESTIMATED',
        loc.boundaryQuality ?? 'NONE',
        loc.active ? 1 : 0,
        loc.organizationUnitId || orgConfig.organizationUnitId,
        loc.createdByUserId || 'seed',
        loc.createdAt || now,
        loc.updatedAt || now
      );
      insertedLocIds.add(loc.id);
    }

    // 4b. GeoJSON boundaries
    const geoColl = providedState?.geoJsonBoundaries || OROMIA_GEOJSON_BOUNDARIES;
    const insertBoundary = db.prepare(
      `INSERT OR IGNORE INTO location_boundaries (location_id, feature_json, updated_at) VALUES (?, ?, ?)`
    );
    for (const feat of geoColl.features) {
      const locId = feat.properties?.id;
      if (locId && insertedLocIds.has(locId)) {
        insertBoundary.run(locId, JSON.stringify(feat), now);
      }
    }

    // 5. Users (preserve any synced passcode hashes if migrating; otherwise await first-run claim / env secret)
    const insertUser = db.prepare(
      `INSERT INTO users (
        id, name, email, role_code, organization_unit_id, department_id, assigned_location_id,
        active, passcode_hash, passcode_salt, passcode_updated_at, last_active_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const u of seedUsers) {
      const safeLocId = insertedLocIds.has(u.assignedLocationId) ? u.assignedLocationId : 'loc-oromia';
      insertUser.run(
        u.id,
        u.name,
        u.email,
        u.roleCode,
        u.organizationUnitId || orgConfig.organizationUnitId,
        DEFAULT_ROLE_DEPARTMENT[u.roleCode] || 'dept-ext-gis',
        safeLocId,
        u.active ? 1 : 0,
        u.passcodeHash ?? null,
        u.passcodeSalt ?? null,
        u.passcodeUpdatedAt ?? null,
        u.lastActiveAt || now,
        now,
        now
      );
    }

    // 6. Unkaa 4,345 canonical catalog activities with provenance metadata
    const insertActivity = db.prepare(
      `INSERT INTO activities (
        id, source_row_id, canonical_activity_id, duplicate_group_id, is_redundant, excel_row,
        parent_id, depth, row_kind, tl_code, activity_oromo, activity_english,
        unit_original, unit_normalized, unit_status, non_numeric_marker, functional_category,
        bqqu_module, disaggregation, department_id, sort_order,
        annual_plan, monthly_plan, monthly_actual, quarterly_plan, quarterly_actual,
        cumulative_plan, cumulative_actual, source_formulas_json, version_number, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (let idx = 0; idx < unkaaRows.length; idx += 1) {
      const row = unkaaRows[idx];
      const unitOrig = row.uo ?? '';
      const unitNorm = row.un ?? '';
      const unitStatus = unitNorm.trim().length > 0 ? 'RESOLVED' : 'UNRESOLVED';
      insertActivity.run(
        row.id,
        row.id,
        row.id,
        null,
        0,
        row.r,
        row.p ?? null,
        row.d,
        row.k,
        row.tl ?? '',
        row.o,
        row.en ?? '',
        unitOrig,
        unitNorm,
        unitStatus,
        null,
        row.c,
        row.m,
        row.dg ?? 'NONE',
        mapFunctionalCategoryToDept(row.c),
        idx + 1,
        row.ap ?? null,
        row.mp ?? null,
        row.ma ?? null,
        row.qp ?? null,
        row.qa ?? null,
        row.cp ?? null,
        row.ca ?? null,
        row.fm ? JSON.stringify(row.fm) : null,
        1,
        'seed',
        now
      );
    }

    // 7. Fiscal periods
    const insertPeriod = db.prepare(
      `INSERT INTO fiscal_periods (
        id, period_code, label, frequency, gregorian_year, ethiopian_fiscal_year,
        start_date, end_date, submission_deadline, approval_deadline, status,
        allow_incomplete_submission, responsible_unit
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const fp of prSeed.reportingPeriods) {
      insertPeriod.run(
        fp.id,
        fp.periodCode,
        fp.label,
        fp.frequency,
        fp.gregorianYear,
        fp.ethiopianFiscalYear,
        fp.startDate,
        fp.endDate,
        fp.submissionDeadline,
        fp.approvalDeadline,
        fp.status,
        fp.allowIncompleteSubmission ? 1 : 0,
        fp.responsibleUnit
      );
    }

    // 8. Plans (Strategic -> Annual -> Quarterly -> Monthly -> Weekly)
    const insertPlan = db.prepare(
      `INSERT INTO plans (
        id, plan_code, tier, title, parent_plan_id, fiscal_year_label, ethiopian_fiscal_year,
        quarter, month_label, week_start_date, week_end_date, module, department_id,
        department_name, location_id, organization_unit_id, status, version_number,
        target_total, actual_total, target_unit, total_budget_etb, budget_source,
        payload_json, created_by_user_id, approved_by_user_id, return_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertPlanRev = db.prepare(
      `INSERT OR IGNORE INTO plan_revisions (
        id, plan_id, version_number, saved_by_user_id, saved_by_name, reason, summary_snapshot, target_snapshot, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const insertedPlanIds = new Set<string>();
    const safeUser = (uid?: string) =>
      uid && seedUsers.some((u) => u.id === uid) ? uid : 'usr-supervisor-01';
    const safeLoc = (lid: string) => (insertedLocIds.has(lid) ? lid : 'loc-oromia');

    for (const sp of prSeed.strategicPlans) {
      insertPlan.run(
        sp.id, sp.planCode, 'STRATEGIC', sp.title, null,
        sp.horizonStartYear, sp.ethiopianHorizonLabel, null, null, null, null,
        'M14', 'dept-reg-plan-ext', sp.department, safeLoc(sp.locationId), sp.organizationUnitId,
        sp.status, sp.versionNumber, null, null, '', null, null,
        JSON.stringify(sp), safeUser(sp.createdByUserId), sp.approvedByUserId ? safeUser(sp.approvedByUserId) : null,
        sp.returnReason ?? null, sp.createdAt, sp.updatedAt
      );
      insertedPlanIds.add(sp.id);
      for (const rev of sp.revisions) {
        insertPlanRev.run(`${sp.id}-v${rev.versionNumber}`, sp.id, rev.versionNumber, safeUser(rev.savedByUserId), rev.savedByName, rev.reason, rev.summarySnapshot, rev.targetSnapshot, rev.savedAt);
      }
    }

    for (const ap of prSeed.annualPlans) {
      const parentId = ap.strategicPlanId && insertedPlanIds.has(ap.strategicPlanId) ? ap.strategicPlanId : null;
      insertPlan.run(
        ap.id, ap.planCode, 'ANNUAL', ap.title, parentId,
        ap.fiscalYearLabel, ap.ethiopianFiscalYear, null, null, null, null,
        ap.module, 'dept-reg-plan-ext', ap.department, safeLoc(ap.locationId), ap.organizationUnitId,
        ap.status, ap.versionNumber, ap.annualTargetTotal, null, ap.targetUnit, ap.totalBudgetEtb, ap.budgetSource,
        JSON.stringify(ap), safeUser(ap.createdByUserId), ap.approvedByUserId ? safeUser(ap.approvedByUserId) : null,
        ap.returnReason ?? null, ap.createdAt, ap.updatedAt
      );
      insertedPlanIds.add(ap.id);
    }

    for (const qp of prSeed.quarterlyPlans) {
      const parentId = qp.annualPlanId && insertedPlanIds.has(qp.annualPlanId) ? qp.annualPlanId : null;
      insertPlan.run(
        qp.id, qp.planCode, 'QUARTERLY', qp.title, parentId,
        qp.fiscalYearLabel, qp.ethiopianQuarterLabel, qp.quarter, null, null, null,
        qp.module, 'dept-ext-gis', qp.department, safeLoc(qp.locationId), qp.organizationUnitId,
        qp.status, qp.versionNumber, qp.quarterlyTarget, qp.quarterlyActual, qp.targetUnit, qp.allocatedBudgetEtb, null,
        JSON.stringify(qp), safeUser(qp.createdByUserId), qp.approvedByUserId ? safeUser(qp.approvedByUserId) : null,
        qp.returnReason ?? null, qp.createdAt, qp.updatedAt
      );
      insertedPlanIds.add(qp.id);
    }

    for (const mp of prSeed.monthlyPlans) {
      const parentId = mp.quarterlyPlanId && insertedPlanIds.has(mp.quarterlyPlanId) ? mp.quarterlyPlanId : null;
      insertPlan.run(
        mp.id, mp.planCode, 'MONTHLY', mp.title, parentId,
        mp.monthLabel.slice(0, 4) || '2026', mp.ethiopianMonthLabel, null, mp.monthLabel, null, null,
        mp.module, 'dept-ext-gis', mp.department, safeLoc(mp.locationId), mp.organizationUnitId,
        mp.status, mp.versionNumber, mp.monthlyTarget, mp.monthlyActual, mp.targetUnit, mp.allocatedBudgetEtb, null,
        JSON.stringify(mp), safeUser(mp.createdByUserId), mp.approvedByUserId ? safeUser(mp.approvedByUserId) : null,
        mp.returnReason ?? null, mp.createdAt, mp.updatedAt
      );
      insertedPlanIds.add(mp.id);
    }

    for (const wp of prSeed.weeklyPlans) {
      const parentId = wp.monthlyPlanId && insertedPlanIds.has(wp.monthlyPlanId) ? wp.monthlyPlanId : null;
      insertPlan.run(
        wp.id, wp.planCode, 'WEEKLY', wp.title, parentId,
        wp.weekStartDate.slice(0, 4) || '2026', 'EFY 2019', null, null, wp.weekStartDate, wp.weekEndDate,
        wp.module, 'dept-ext-gis', wp.department, safeLoc(wp.locationId), wp.organizationUnitId,
        wp.status, wp.versionNumber, wp.weeklyTarget, wp.weeklyActual, wp.targetUnit, null, null,
        JSON.stringify(wp), safeUser(wp.createdByUserId), wp.approvedByUserId ? safeUser(wp.approvedByUserId) : null,
        wp.returnReason ?? null, wp.createdAt, wp.updatedAt
      );
      insertedPlanIds.add(wp.id);
    }

    // 9. Operational records (subset or full providedState.records)
    const defaultRecords = providedState?.records ?? [
      {
        id: 'rec-m01-001',
        module: 'M01' as const,
        referenceCode: 'M01-ADAA-2026-001',
        title: 'Farmer Household: Kebede Tufa (Denkaka)',
        summary: 'Registered smallholder teff & chickpea household with 2.25 ha across 3 verified plots.',
        status: 'APPROVED' as const,
        confidentiality: 'PUBLIC_INTERNAL' as const,
        locationId: 'loc-kb-denkaka',
        regionId: 'loc-oromia',
        zoneId: 'loc-zn-east-shewa',
        woredaId: 'loc-wr-adaa',
        kebeleId: 'loc-kb-denkaka',
        latitude: 8.7124,
        longitude: 39.0418,
        coordinateSource: 'VERIFIED_GPS' as const,
        quantity: 2.25,
        unit: 'ha',
        reportingPeriod: '2026-Q4',
        organizationUnitId: ORG_ID,
        createdByUserId: 'usr-da-01',
        verifiedByUserId: 'usr-supervisor-01',
        approvedByUserId: 'usr-supervisor-01',
        createdAt: now - 10 * day,
        updatedAt: now - 9 * day,
      },
      {
        id: 'rec-m04-001',
        module: 'M04' as const,
        referenceCode: 'M04-MODJO-2026-101',
        title: 'Warehouse Receipt: NPSB Fertilizer Lot 26A',
        summary: 'Received 1,400 kg NPSB granular fertilizer into Modjo Central Store.',
        status: 'APPROVED' as const,
        confidentiality: 'PUBLIC_INTERNAL' as const,
        locationId: 'loc-wr-lume',
        regionId: 'loc-oromia',
        zoneId: 'loc-zn-east-shewa',
        woredaId: 'loc-wr-lume',
        coordinateSource: 'CENTROID_ESTIMATED' as const,
        quantity: 1400,
        unit: 'kg',
        financialAmountEtb: 67200,
        reportingPeriod: '2026-Q4',
        organizationUnitId: ORG_ID,
        createdByUserId: 'usr-store-01',
        approvedByUserId: 'usr-supervisor-01',
        createdAt: now - 14 * day,
        updatedAt: now - 13 * day,
      },
      {
        id: 'rec-m06-001',
        module: 'M06' as const,
        referenceCode: 'M06-IPC-2026-011',
        title: 'IPC-03: Denkaka Secondary Canal Lining',
        summary: 'Stone masonry lining 82% complete; payment certificate submitted for supervisor verification.',
        status: 'SUBMITTED' as const,
        confidentiality: 'RESTRICTED_OPERATIONAL' as const,
        locationId: 'loc-kb-denkaka',
        regionId: 'loc-oromia',
        zoneId: 'loc-zn-east-shewa',
        woredaId: 'loc-wr-adaa',
        kebeleId: 'loc-kb-denkaka',
        quantity: 82,
        unit: '% complete',
        financialAmountEtb: 1450000,
        reportingPeriod: '2026-Q4',
        organizationUnitId: ORG_ID,
        createdByUserId: 'usr-eng-01',
        createdAt: now - 2 * day,
        updatedAt: now - day,
      },
      {
        id: 'rec-m15-001',
        module: 'M15' as const,
        referenceCode: 'M15-CASE-2026-003',
        title: 'Confidential Safeguard Case #2026-003',
        summary: 'Restricted grievance regarding secondary canal right-of-way compensation review.',
        status: 'UNDER_REVIEW' as const,
        confidentiality: 'CONFIDENTIAL_M15' as const,
        locationId: 'loc-wr-adaa',
        regionId: 'loc-oromia',
        zoneId: 'loc-zn-east-shewa',
        woredaId: 'loc-wr-adaa',
        reportingPeriod: '2026-Q4',
        grievanceCategory: 'LAND_BOUNDARY' as const,
        caseStage: 'INVESTIGATION' as const,
        assignedOfficerId: 'usr-case-01',
        organizationUnitId: ORG_ID,
        createdByUserId: 'usr-case-01',
        createdAt: now - 3 * day,
        updatedAt: now - day,
      },
    ];

    const insertRecord = db.prepare(
      `INSERT INTO implementation_records (
        id, module, reference_code, title, summary, status, confidentiality,
        location_id, region_id, zone_id, woreda_id, kebele_id, latitude, longitude,
        coordinate_source, quantity, unit, financial_amount_etb, reporting_period,
        department_id, encrypted_payload, is_sealed, payload_json, organization_unit_id,
        created_by_user_id, verified_by_user_id, approved_by_user_id, return_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of defaultRecords) {
      const conf = r.module === 'M15' ? 'CONFIDENTIAL_M15' : r.confidentiality;
      insertRecord.run(
        r.id, r.module, r.referenceCode, r.title, r.summary, r.status, conf,
        safeLoc(r.locationId), r.regionId ?? null, r.zoneId ?? null, r.woredaId ?? null, r.kebeleId ?? null,
        r.latitude ?? null, r.longitude ?? null, r.coordinateSource ?? null,
        r.quantity ?? null, r.unit ?? null, r.financialAmountEtb ?? null, r.reportingPeriod || '2026-Q4',
        conf === 'CONFIDENTIAL_M15' ? 'dept-safeguards' : 'dept-ext-gis',
        r.encryptedPayload ?? null, 0, JSON.stringify(r), r.organizationUnitId || ORG_ID,
        safeUser(r.createdByUserId), r.verifiedByUserId ? safeUser(r.verifiedByUserId) : null,
        r.approvedByUserId ? safeUser(r.approvedByUserId) : null, r.returnReason ?? null,
        r.createdAt, r.updatedAt
      );
    }
    seededRecordCount = defaultRecords.length;

    // 10. Tasks / Assignments
    if (providedState?.tasks) {
      const insertTask = db.prepare(
        `INSERT INTO assignments (
          id, title, description, horizon, module, location_id, assignee_user_id,
          parent_plan_id, parent_activity_id, linked_record_id, due_date, priority, status,
          completion_pct, verification_status, return_reason, supervisor_comments, payload_json,
          organization_unit_id, created_by_user_id, approved_by_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const t of providedState.tasks) {
        insertTask.run(
          t.id, t.title, t.description, t.horizon, t.module, safeLoc(t.locationId), safeUser(t.assigneeUserId),
          t.parentPlanId && insertedPlanIds.has(t.parentPlanId) ? t.parentPlanId : null,
          t.parentActivityId ?? null, t.linkedRecordId ?? null, t.dueDate, t.priority, t.status,
          t.completionPct ?? null, t.verificationStatus ?? null, t.returnReason ?? null, t.supervisorComments ?? null,
          JSON.stringify(t), t.organizationUnitId || ORG_ID, safeUser(t.createdByUserId),
          t.approvedByUserId ? safeUser(t.approvedByUserId) : null, t.createdAt, t.updatedAt
        );
      }
    }

    // 11. Indicators & Monitoring
    if (providedState?.indicators) {
      const insertInd = db.prepare(
        `INSERT INTO indicators (
          id, code, name, module, location_id, department_id, reporting_period, unit,
          baseline, target, actual, formula, formula_locked, evidence_ref, status, return_reason,
          linked_plan_id, payload_json, organization_unit_id, created_by_user_id, verified_by_user_id, approved_by_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const ind of providedState.indicators) {
        insertInd.run(
          ind.id, ind.code, ind.name, ind.module, safeLoc(ind.locationId), 'dept-me-eval',
          ind.reportingPeriod, ind.unit, ind.baseline, ind.target, ind.actual, ind.formula,
          ind.formulaLocked ? 1 : 0, ind.evidenceRef ?? null, ind.status, ind.returnReason ?? null,
          null, JSON.stringify(ind), ind.organizationUnitId || ORG_ID, safeUser(ind.createdByUserId),
          ind.verifiedByUserId ? safeUser(ind.verifiedByUserId) : null,
          ind.approvedByUserId ? safeUser(ind.approvedByUserId) : null,
          ind.createdAt, ind.updatedAt
        );
      }
    }

    // 12. Documents
    if (providedState?.documents) {
      const insertDoc = db.prepare(
        `INSERT INTO documents (
          id, doc_code, title, summary, template_type, module, location_id, reporting_period,
          confidentiality, status, content, linked_record_id, encrypted_payload, current_version,
          payload_json, organization_unit_id, created_by_user_id, approved_by_user_id, return_reason, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insertDocVer = db.prepare(
        `INSERT OR IGNORE INTO document_versions (
          id, doc_id, version_number, saved_by_user_id, change_note, title, summary, content, saved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const d of providedState.documents) {
        const conf = d.module === 'M15' ? 'CONFIDENTIAL_M15' : d.confidentiality;
        insertDoc.run(
          d.id, d.docCode, d.title, d.summary, d.templateType, d.module, safeLoc(d.locationId),
          d.reportingPeriod, conf, d.status, d.content, d.linkedRecordId ?? null, d.encryptedPayload ?? null,
          d.currentVersion, JSON.stringify(d), d.organizationUnitId || ORG_ID, safeUser(d.createdByUserId),
          d.approvedByUserId ? safeUser(d.approvedByUserId) : null, d.returnReason ?? null, d.createdAt, d.updatedAt
        );
        for (const v of d.versions) {
          insertDocVer.run(`${d.id}-v${v.versionNumber}`, d.id, v.versionNumber, safeUser(v.savedByUserId), v.changeNote, v.title, v.summary, v.content, v.savedAt);
        }
      }
    }

    // 13. Reports (Institutional, O4, Standardized)
    const insertReport = db.prepare(
      `INSERT INTO reports (
        id, report_kind, report_code, category, title, template_id, template_version, module_scope,
        reporting_period_id, reporting_period_label, location_id, department_name, confidentiality, status,
        version_number, header_json, body_json, integrity_audit_json, organization_unit_id,
        created_by_user_id, reviewed_by_user_id, approved_by_user_id, return_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of prSeed.reports) {
      insertReport.run(
        r.id, 'INSTITUTIONAL', r.reportCode, r.category, r.title, r.templateId, r.templateVersion,
        r.moduleScope, r.reportingPeriodId, r.reportingPeriodLabel, safeLoc(r.locationId), r.department,
        r.confidentiality, r.status, 1, '{}', JSON.stringify(r), null, r.organizationUnitId || ORG_ID,
        safeUser(r.createdByUserId), null, r.approvedByUserId ? safeUser(r.approvedByUserId) : null,
        r.returnReason ?? null, r.createdAt, r.updatedAt
      );
    }
    for (const o4 of prSeed.o4Reports) {
      insertReport.run(
        o4.id, 'O4', o4.o4ReportCode, 'O4_DYNAMIC', o4.title, o4.o4TemplateId, o4.o4TemplateVersion,
        'ALL', o4.reportingPeriodId, o4.reportingPeriodLabel, safeLoc(o4.locationId), o4.department,
        o4.confidentiality, o4.status, 1, '{}', JSON.stringify(o4), null, o4.organizationUnitId || ORG_ID,
        safeUser(o4.createdByUserId), null, null, o4.returnReason ?? null, o4.createdAt, o4.updatedAt
      );
    }
    if (providedState?.standardizedReports) {
      for (const sr of providedState.standardizedReports) {
        insertReport.run(
          sr.id, 'STANDARDIZED', sr.reportCode || sr.header?.referenceNumber || sr.id, sr.category, sr.header?.reportTitle || sr.reportCode,
          sr.templateId, sr.templateVersion, 'ALL', sr.reportingPeriodId, sr.header?.reportingQuarter || sr.reportingPeriodId,
          safeLoc(sr.locationId), sr.header?.departmentOrProcess || 'Regional Reporting', sr.confidentiality, sr.status, 1,
          JSON.stringify(sr.header), JSON.stringify(sr), sr.lastIntegrityAudit ? JSON.stringify(sr.lastIntegrityAudit) : null,
          sr.organizationUnitId || ORG_ID, safeUser(sr.createdByUserId), null, null,
          sr.returnReason ?? null, sr.createdAt, sr.updatedAt
        );
      }
    }

    // 14. HR Staff (isolated confidential table)
    const hrRows = providedState?.hrStaff ?? [
      { id: 'hr-001', staffCode: 'STF-OR-0102', fullName: 'Abebe Tadesse', roleCode: 'EXTENSION_OFFICER' as RoleCode, jobTitle: 'Senior Development Agent (Crop)', dutyLocationId: 'loc-wr-adaa', employmentType: 'PERMANENT' as const, phone: '+251911220011', email: 'abebe.tadesse@bqqu.oromia.gov.et', active: true, confidentiality: 'CONFIDENTIAL_HR' as const, organizationUnitId: ORG_ID, createdByUserId: 'usr-hr-01', createdAt: now - 30 * day, updatedAt: now - 15 * day },
      { id: 'hr-002', staffCode: 'STF-OR-0148', fullName: 'Bonsa Mekonnen', roleCode: 'ENGINEER' as RoleCode, jobTitle: 'Irrigation Civil Engineer III', dutyLocationId: 'loc-zn-east-shewa', employmentType: 'PERMANENT' as const, phone: '+251911883344', email: 'bonsa.mekonnen@bqqu.oromia.gov.et', active: true, confidentiality: 'CONFIDENTIAL_HR' as const, organizationUnitId: ORG_ID, createdByUserId: 'usr-hr-01', createdAt: now - 25 * day, updatedAt: now - 10 * day },
    ];
    const insertHr = db.prepare(
      `INSERT INTO hr_staff (
        id, staff_code, full_name, role_code, job_title, duty_location_id, employment_type,
        phone, email, active, confidentiality, encrypted_notes, organization_unit_id, created_by_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIDENTIAL_HR', ?, ?, ?, ?, ?)`
    );
    for (const h of hrRows) {
      insertHr.run(
        h.id, h.staffCode, h.fullName, h.roleCode, h.jobTitle, safeLoc(h.dutyLocationId), h.employmentType,
        h.phone ?? null, h.email ?? null, h.active ? 1 : 0, h.encryptedNotes ?? null,
        h.organizationUnitId || ORG_ID, safeUser(h.createdByUserId), h.createdAt, h.updatedAt
      );
    }

    // 15. Multilingual Localization Bundles (en / om / am)
    const insertLocBundle = db.prepare(
      `INSERT INTO localization_bundles (lang_code, bundle_json, updated_at) VALUES (?, ?, ?)`
    );
    insertLocBundle.run('en', JSON.stringify({
      lang: 'en',
      appName: 'BQQU Smart',
      institution: 'Oromia Bureau of Agriculture',
      destinations: ['Home', 'My Activities', 'Planning & Reports', 'Approvals', 'Performance'],
      calendarSystem: 'Ethiopian Fiscal Year (EFY) / Gregorian Hybrid',
    }), now);
    insertLocBundle.run('om', JSON.stringify({
      lang: 'om',
      appName: 'BQQU Smart',
      institution: 'Biiroo Qonnaa Oromiyaa',
      destinations: ['Mana', 'Hojiiwwan Koo', 'Karoora fi Gabaasa', 'Mirkaneessa', 'Raawwii'],
      calendarSystem: 'Bara Baajataa Itoophiyaa (EFY)',
    }), now);

    // 16. Metadata revision initialization
    db.prepare(
      `INSERT INTO server_metadata (meta_key, meta_value, updated_at) VALUES ('system_revision', '1', ?)`
    ).run(now);
  });

  const p3 = ensurePhase3BaselineSeeded(db);
  seedWorkflowDefinitions(db);

  return {
    seeded: true,
    counts: {
      organizations: 1,
      departments: VERIFIED_SEED_DEPARTMENTS.length,
      locations: seededLocationCount,
      users: seedUsers.length,
      activities: unkaaRows.length,
      records: seededRecordCount,
      plans:
        prSeed.strategicPlans.length +
        prSeed.annualPlans.length +
        prSeed.quarterlyPlans.length +
        prSeed.monthlyPlans.length +
        prSeed.weeklyPlans.length,
      institutionalDepartments: p3.institutionalDepartments,
      canonicalActivities: p3.canonicalActivities,
      duplicateGroups: p3.duplicateGroups,
    },
  };
}
