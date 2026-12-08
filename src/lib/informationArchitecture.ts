import type { ModuleCode, RoleCode, RouteKey } from '../types/bqqu';

export type FunctionalAreaId =
  | 'FA-01'
  | 'FA-02'
  | 'FA-03'
  | 'FA-04'
  | 'FA-05'
  | 'FA-06';

export type PrimaryDestinationId =
  | 'DEST-01'
  | 'DEST-02'
  | 'DEST-03'
  | 'DEST-04'
  | 'DEST-05';

export type UxProfileId =
  | 'PROFILE_A_FIELD_EXPERT'
  | 'PROFILE_B_TEAM_MANAGER'
  | 'PROFILE_C_DEPT_LEADERSHIP'
  | 'PROFILE_D_SYSTEM_ADMIN';

export interface FunctionalAreaDefinition {
  id: FunctionalAreaId;
  name: string;
  businessPurpose: string;
  ownedModules: ModuleCode[];
  primaryCapabilities: string[];
  primaryDataEntities: string[];
  authorizedRoles: RoleCode[];
  keyPermissions: string[];
  primaryScreens: RouteKey[];
  associatedReports: string[];
  crossAreaLinks: FunctionalAreaId[];
}

export interface PrimaryDestinationDefinition {
  id: PrimaryDestinationId;
  label: string;
  mobileShortLabel: string;
  entryRoute: RouteKey;
  functionalAreas: FunctionalAreaId[];
  ownedRoutes: RouteKey[];
  description: string;
}

export interface UxProfileDefinition {
  id: UxProfileId;
  profileTitle: string;
  mappedInstitutionalRoles: RoleCode[];
  primaryEntryRoute: RouteKey;
  summaryFocus: string;
  restrictedAdminAccess: boolean;
}

export interface ModuleToAreaRecord {
  moduleCode: ModuleCode;
  name: string;
  shortName: string;
  primaryArea: FunctionalAreaId;
  supportingAreas: FunctionalAreaId[];
  primaryDestination: PrimaryDestinationId;
  operationalRoute: RouteKey;
  reportingClassification: string;
  workbookRowCount: number;
  workbookMappingTarget: string;
  implementationStatus: 'ACTIVE_OPERATIONAL';
  statusDiscrepancyResolution?: string;
}

/**
 * Authoritative Six Functional Areas of BQQU Smart (Phase 1 IA Specification)
 */
export const SIX_FUNCTIONAL_AREAS: FunctionalAreaDefinition[] = [
  {
    id: 'FA-01',
    name: 'Agricultural Development',
    businessPurpose:
      'Captures core smallholder cadastre, agronomic advisories, FTC training, input logistics, irrigation engineering/O&M, watershed/forestry, harvest/value-chain traceability, livestock health, PSNP safety net, and confidential safeguard casework.',
    ownedModules: ['M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10', 'M11', 'M12', 'M13', 'M15'],
    primaryCapabilities: [
      'Geo-verified smallholder registration & plot registry (M01)',
      'Extension scouting, FTC demonstrations, and input warehouse stock ledger (M02–M04)',
      'Small-scale irrigation design, construction IPCs, WUA O&M, and watershed/forestry campaigns (M05–M09)',
      'Harvest aggregation, QR traceability, livestock vaccination, PSNP transfers, and confidential M15 case vault (M10–M13, M15)',
      'Offline crop calendar, weather cache, seed/fertilizer/unit calculators (Ag Utilities)',
    ],
    primaryDataEntities: ['OperationalRecord', 'LocationUnit', 'GeoJSONFeatureCollection', 'CropCalendarPlan', 'WeatherCacheEntry', 'VaultEnvelope'],
    authorizedRoles: ['EXTENSION_OFFICER', 'SUPERVISOR', 'STOREKEEPER', 'ENGINEER', 'CASE_OFFICER', 'HR_MANAGER', 'ADMIN'],
    keyPermissions: ['canCreateOperational', 'canEditOperational', 'canAccessModule', 'canAccessM15Confidential'],
    primaryScreens: ['apps', 'm01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07', 'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm15', 'agtools', 'locations'],
    associatedReports: ['A_AG_LAND', 'B_CHU_EMPLOYMENT'],
    crossAreaLinks: ['FA-02', 'FA-03', 'FA-04', 'FA-05'],
  },
  {
    id: 'FA-02',
    name: 'Planning & Budgeting',
    businessPurpose:
      'Executes five-tier cascading planning (5-Year Strategic, Annual, Quarterly Equal-Split, Monthly, Weekly/Daily), EFY budget allocation tracking, and corrective action linkage.',
    ownedModules: ['M06', 'M14'],
    primaryCapabilities: [
      'Five-tier plan cascading with Strategic Objective -> Outcome -> Intervention -> Annual/Quarter/Month/Week targets',
      '14-stage institutional planning lifecycle & revision history snapshots',
      'Equal-Split & custom quarterly planning distribution across EFY windows',
      'Ethiopian government budget line allocations (211-01-01, 6111–6416) & variance monitoring',
    ],
    primaryDataEntities: ['StrategicPlan', 'AnnualPlan', 'QuarterlyPlan', 'MonthlyPlan', 'WeeklyPlan', 'PlannedActivity', 'BudgetAllocation'],
    authorizedRoles: ['EXTENSION_OFFICER', 'SUPERVISOR', 'STOREKEEPER', 'ENGINEER', 'CASE_OFFICER', 'HR_MANAGER', 'ADMIN'],
    keyPermissions: ['view_planning', 'create_plan', 'edit_plan', 'submit_plan', 'review_plan', 'approve_plan', 'return_plan', 'close_archive_plan'],
    primaryScreens: ['planning', 'reports'],
    associatedReports: ['C_BUDGET_EXPENDITURE', 'D_CONSOLIDATED'],
    crossAreaLinks: ['FA-01', 'FA-03', 'FA-04', 'FA-05'],
  },
  {
    id: 'FA-03',
    name: 'Implementation Monitoring',
    businessPurpose:
      'Tracks daily/weekly field task execution, M14 formula-evaluated KPI indicators, physical vs. financial monitoring logs, corrective actions, and spatial Oromia execution coverage.',
    ownedModules: ['M02', 'M05', 'M08', 'M14'],
    primaryCapabilities: [
      'My Work Tasks & Queue across Weekly/Monthly/Quarterly horizons linked to M01–M15 records',
      'Safe formula-evaluated M14 M&E Indicators & formula lock upon verification',
      'Corrective action tracking & physical progress monitoring checkpoints',
      'Offline Oromia 4-level Leaflet GIS map & polygon coverage tracking (M15 excluded)',
    ],
    primaryDataEntities: ['TaskRecord', 'IndicatorRecord', 'PerformanceIndicator', 'MonitoringRecord', 'CorrectiveAction', 'LocationUnit'],
    authorizedRoles: ['EXTENSION_OFFICER', 'SUPERVISOR', 'STOREKEEPER', 'ENGINEER', 'CASE_OFFICER', 'HR_MANAGER', 'ADMIN'],
    keyPermissions: ['update_implementation_progress', 'manage_indicators', 'manage_corrective_actions', 'canVerify'],
    primaryScreens: ['tasks', 'm14', 'locations', 'dashboard'],
    associatedReports: ['A_AG_LAND', 'D_CONSOLIDATED'],
    crossAreaLinks: ['FA-01', 'FA-02', 'FA-04', 'FA-05', 'FA-06'],
  },
  {
    id: 'FA-04',
    name: 'Reporting & Evaluation',
    businessPurpose:
      'Consolidates operational module rollups (M01–M15) into standardized Oromia Bureau of Agriculture workbooks (Unkaa 4,345 rows, CHU 198 rows, Budget 56 lines), O4 drafts, controlled documents, and integrity-audited official exports.',
    ownedModules: ['M01', 'M03', 'M04', 'M09', 'M10', 'M11', 'M12', 'M13', 'M14'],
    primaryCapabilities: [
      'Standardized Reporting Workspace (Sheets A, B, C, Consolidated Part I–V, Visual Analytics, Integrity Audit)',
      'Auto-rollup from verified M01–M15 operational records with zero fabricated numbers',
      'O4 dynamic report builder & 8-section legacy institutional reports',
      'Controlled Document Workspace (versioned memos/IPCs, camera attachments with SHA-256 checksums, distribution logs, HTML/PDF/XLSX export)',
    ],
    primaryDataEntities: ['StandardizedReportInstance', 'StandardizedTemplate', 'Report', 'O4Report', 'O4Template', 'DocumentRecord', 'DocumentDistributionRecord'],
    authorizedRoles: ['EXTENSION_OFFICER', 'SUPERVISOR', 'STOREKEEPER', 'ENGINEER', 'CASE_OFFICER', 'HR_MANAGER', 'ADMIN'],
    keyPermissions: ['view_reports', 'create_report', 'submit_report', 'export_print_official_reports', 'manage_report_templates'],
    primaryScreens: ['reports', 'documents'],
    associatedReports: ['A_AG_LAND', 'B_CHU_EMPLOYMENT', 'C_BUDGET_EXPENDITURE', 'D_CONSOLIDATED', 'O4_REPORT'],
    crossAreaLinks: ['FA-01', 'FA-02', 'FA-03', 'FA-05', 'FA-06'],
  },
  {
    id: 'FA-05',
    name: 'Approval & Governance',
    businessPurpose:
      'Enforces role-based authorization, Segregation of Duties (creator != verifier/approver), mandatory return reasons, report integrity blocking, confidential isolation (M15/HR), and tamper-evident audit logging.',
    ownedModules: ['M06', 'M07', 'M15'],
    primaryCapabilities: [
      'Unified Pending Approvals & Submissions queue across Records, Reports, Plans, Tasks, M14 KPIs, and Documents',
      'Strict Segregation of Duties (SoD) & data quality gate enforcement before approval',
      'Confidentiality isolation for M15 Grievances (CASE_OFFICER/ADMIN) & HR PII (HR_MANAGER/ADMIN)',
      'Immutable local institutional audit trail across all mutations, transitions, and denied attempts',
    ],
    primaryDataEntities: ['ApprovalDecision', 'PlanApprovalLogEntry', 'AuditLogEntry', 'NotificationItem'],
    authorizedRoles: ['EXTENSION_OFFICER', 'SUPERVISOR', 'STOREKEEPER', 'ENGINEER', 'CASE_OFFICER', 'HR_MANAGER', 'ADMIN'],
    keyPermissions: ['canVerify', 'canApprove', 'canReject', 'review_plan', 'approve_plan', 'review_report', 'approve_report', 'canViewAudit'],
    primaryScreens: ['approvals', 'audit', 'notifications'],
    associatedReports: ['D_CONSOLIDATED'],
    crossAreaLinks: ['FA-01', 'FA-02', 'FA-03', 'FA-04', 'FA-06'],
  },
  {
    id: 'FA-06',
    name: 'Administration & Analytics',
    businessPurpose:
      'Provides regional executive analytics, geo-spatial/administrative unit governance, HR staff registry management, user/passcode provisioning, system configuration, AES-GCM keystore rotation, and verified offline backup/restore.',
    ownedModules: ['M14'],
    primaryCapabilities: [
      'Executive Analytics Dashboard (zone coverage, KPI attainment, stock alerts, reporting health)',
      'Restricted Administration: User & Role Provisioning, Institutional Config, Audit Trail',
      'Restricted Governance Modules: HR Staffing Vault, 4-level Oromia Geo Importer + Rollback',
      'Offline Dual-Layer Persistence diagnostics, Keystore key rotation, attachment-inclusive .bqqubackup export/restore',
    ],
    primaryDataEntities: ['UserAccount', 'OrganizationConfig', 'HrStaffRecord', 'LocationUnit', 'UserPreferences'],
    authorizedRoles: ['SUPERVISOR', 'CASE_OFFICER', 'HR_MANAGER', 'ADMIN'],
    keyPermissions: ['canManageUsers', 'canManageConfig', 'canManageLocations', 'canAccessHrPii', 'canViewAudit', 'manage_o4_templates'],
    primaryScreens: ['dashboard', 'users', 'configuration', 'audit', 'hr', 'locations', 'storage', 'profile', 'search'],
    associatedReports: ['D_CONSOLIDATED'],
    crossAreaLinks: ['FA-03', 'FA-04', 'FA-05'],
  },
];

/**
 * Five Primary Navigation Destinations (Web & Android WebView Unified IA)
 * Separate Restricted Administration sits outside these 5 operational destinations.
 */
export const PRIMARY_DESTINATIONS: PrimaryDestinationDefinition[] = [
  {
    id: 'DEST-01',
    label: 'Home',
    mobileShortLabel: 'Home',
    entryRoute: 'home',
    functionalAreas: ['FA-01', 'FA-02', 'FA-03', 'FA-04', 'FA-05', 'FA-06'],
    ownedRoutes: ['home', 'notifications', 'search', 'profile'],
    description: 'Role-scoped command home with daily KPIs, queue shortcuts, mini-map, and recent work.',
  },
  {
    id: 'DEST-02',
    label: 'My Activities',
    mobileShortLabel: 'Activities',
    entryRoute: 'apps',
    functionalAreas: ['FA-01', 'FA-03'],
    ownedRoutes: ['apps', 'm01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07', 'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm15', 'tasks', 'agtools'],
    description: 'Operational domain modules M01–M13 & M15, work tasks queue, and agricultural utilities.',
  },
  {
    id: 'DEST-03',
    label: 'Planning & Reports',
    mobileShortLabel: 'Plan & Rpt',
    entryRoute: 'reports',
    functionalAreas: ['FA-02', 'FA-04'],
    ownedRoutes: ['reports', 'planning', 'documents'],
    description: 'Five-tier planning & budgeting, standardized Unkaa/CHU/Budget & O4 reports, and document control.',
  },
  {
    id: 'DEST-04',
    label: 'Approvals',
    mobileShortLabel: 'Approvals',
    entryRoute: 'approvals',
    functionalAreas: ['FA-05'],
    ownedRoutes: ['approvals'],
    description: 'Dedicated verification, approval, return, and submission-status workspace with strict SoD enforcement.',
  },
  {
    id: 'DEST-05',
    label: 'Performance',
    mobileShortLabel: 'Perform.',
    entryRoute: 'dashboard',
    functionalAreas: ['FA-03', 'FA-06'],
    ownedRoutes: ['dashboard', 'm14', 'locations'],
    description: 'Regional analytics dashboard, M14 formula-based M&E indicators, and Oromia GIS map.',
  },
];

export const RESTRICTED_ADMIN_ROUTES: RouteKey[] = ['users', 'configuration', 'audit', 'hr', 'storage'];

export function isRestrictedAdminRoute(route: RouteKey, subTab?: string): boolean {
  if (RESTRICTED_ADMIN_ROUTES.includes(route)) return true;
  if (route === 'locations' && (subTab === 'registry' || subTab === 'import')) return true;
  return false;
}

export function resolvePrimaryDestination(route: RouteKey): PrimaryDestinationDefinition | null {
  if (RESTRICTED_ADMIN_ROUTES.includes(route)) return null;
  return PRIMARY_DESTINATIONS.find((dest) => dest.ownedRoutes.includes(route)) || PRIMARY_DESTINATIONS[0];
}

/**
 * Four UX Profiles mapped strictly to the 7 authoritative Institutional RoleCodes
 * (Zero invented job titles).
 */
export const UX_PROFILES: UxProfileDefinition[] = [
  {
    id: 'PROFILE_A_FIELD_EXPERT',
    profileTitle: 'Profile A — Field Expert',
    mappedInstitutionalRoles: ['EXTENSION_OFFICER', 'STOREKEEPER', 'ENGINEER'],
    primaryEntryRoute: 'home',
    summaryFocus: 'Field intake (M01–M13), My Work Tasks, Ag Utilities, submission tracking, and local offline capture.',
    restrictedAdminAccess: false,
  },
  {
    id: 'PROFILE_B_TEAM_MANAGER',
    profileTitle: 'Profile B — Team / Section Manager',
    mappedInstitutionalRoles: ['SUPERVISOR'],
    primaryEntryRoute: 'approvals',
    summaryFocus: 'Jurisdiction-scoped verification & approval across M01–M14, workplan supervision, template management, and geo unit admin.',
    restrictedAdminAccess: true,
  },
  {
    id: 'PROFILE_C_DEPT_LEADERSHIP',
    profileTitle: 'Profile C — Department Leadership & Specialist Oversight',
    mappedInstitutionalRoles: ['CASE_OFFICER', 'HR_MANAGER'],
    primaryEntryRoute: 'home',
    summaryFocus: 'Specialized confidential oversight: M15 safeguard dossiers (CASE_OFFICER) or HR staff registry (HR_MANAGER) plus departmental approvals and audit review.',
    restrictedAdminAccess: true,
  },
  {
    id: 'PROFILE_D_SYSTEM_ADMIN',
    profileTitle: 'Profile D — System Administrator',
    mappedInstitutionalRoles: ['ADMIN'],
    primaryEntryRoute: 'dashboard',
    summaryFocus: 'Full regional analytics, O4 structural template governance, user/role administration, configuration, keystore rotation, and audit.',
    restrictedAdminAccess: true,
  },
];

export function resolveUxProfile(roleCode: RoleCode): UxProfileDefinition {
  return (
    UX_PROFILES.find((p) => p.mappedInstitutionalRoles.includes(roleCode)) || UX_PROFILES[0]
  );
}

/**
 * Authoritative 15-Module Traceability Register (M01–M15)
 * Includes verified resolution of Module 07 (WUA & O&M Governance) status discrepancy.
 */
export const MODULE_TO_AREA_REGISTER: ModuleToAreaRecord[] = [
  {
    moduleCode: 'M01',
    name: 'Farmer Registry & Cadastre',
    shortName: 'Farmers & Plots',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm01',
    reportingClassification: 'A_AG_LAND (AGRICULTURAL_EXTENSION)',
    workbookRowCount: 242,
    workbookMappingTarget: 'ag-0021 / ag-0022 / ag-0023',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M02',
    name: 'Extension & GIS Visits',
    shortName: 'Extension & GIS',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-03', 'FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm02',
    reportingClassification: 'A_AG_LAND (LAND_ADMINISTRATION)',
    workbookRowCount: 1091,
    workbookMappingTarget: 'ag-0009..ag-0018',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M03',
    name: 'Training & Adoption',
    shortName: 'FTC Training',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm03',
    reportingClassification: 'A_AG_LAND (AGRICULTURAL_TRAINING)',
    workbookRowCount: 81,
    workbookMappingTarget: 'ag-0079..ag-0353 (rollup ag-0082)',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M04',
    name: 'Input Stock Ledger',
    shortName: 'Input Stock',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04', 'FA-05'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm04',
    reportingClassification: 'A_AG_LAND (AGRICULTURAL_INPUTS)',
    workbookRowCount: 31,
    workbookMappingTarget: 'ag-0254 / ag-1130..ag-1240',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M05',
    name: 'Irrigation Design & Gates',
    shortName: 'Irrigation Design',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-03', 'FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm05',
    reportingClassification: 'A_AG_LAND + B_CHU_EMPLOYMENT (IRRIGATION)',
    workbookRowCount: 157,
    workbookMappingTarget: 'ag-0127 / ag-0656 + chu-034..chu-039',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M06',
    name: 'Construction & Payments',
    shortName: 'Construction IPC',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-02', 'FA-04', 'FA-05'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm06',
    reportingClassification: 'C_BUDGET_EXPENDITURE + A_AG_LAND',
    workbookRowCount: 0,
    workbookMappingTarget: 'ag-0221 + bud-038..bud-054',
    implementationStatus: 'ACTIVE_OPERATIONAL',
    statusDiscrepancyResolution:
      'Active operational module (rec-m06-001, ActivityViews, Document IPC memos); unkaaSeed.json tags 0 rows as M06 because capital works sit in budgetSeed.json (56 lines) and construction row ag-0221.',
  },
  {
    moduleCode: 'M07',
    name: 'WUA & O&M Governance',
    shortName: 'WUA & O&M',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-05'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm07',
    reportingClassification: 'Provisional Crosswalk -> A_AG_LAND (IRRIGATION / OTHER_SOURCE_ACTIVITIES)',
    workbookRowCount: 0,
    workbookMappingTarget: 'ag-1408 (provisional cooperative rollup; legacy metadata ag-0019..ag-0033 is M05)',
    implementationStatus: 'ACTIVE_OPERATIONAL',
    statusDiscrepancyResolution:
      'RESOLVED BY CODE AUDIT: M07 is active in runtime domain types, validation (MODULE_METADATA.M07), permissions (SUPERVISOR/ENGINEER/ADMIN), seedData (rec-m07-001), and ActivityViews. However, unkaaSeed.json has 0 rows tagged m="M07", standardizedWorkbookSeed (map-m07) points to ag-0019..ag-0033 (actually M05), and standardizedCalculations.ts routes M07 counts to ag-1408 ("Baay\'ina waldaalee"). Retained as ACTIVE_OPERATIONAL with provisional crosswalk until official BoA workbook code alignment.',
  },
  {
    moduleCode: 'M08',
    name: 'Watershed & Terracing',
    shortName: 'Watershed',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-03', 'FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm08',
    reportingClassification: 'A_AG_LAND + B_CHU_EMPLOYMENT (WATERSHED / NATURAL_RESOURCES)',
    workbookRowCount: 24,
    workbookMappingTarget: 'ag-1450 / ag-1800 + chu-070..chu-075',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M09',
    name: 'Forestry & Nurseries',
    shortName: 'Forestry Nursery',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm09',
    reportingClassification: 'A_AG_LAND + B_CHU_EMPLOYMENT (FORESTRY_NURSERY)',
    workbookRowCount: 265,
    workbookMappingTarget: 'ag-0263 / ag-3410..ag-3775 + chu-076..chu-087',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M10',
    name: 'Crop Harvest & Aggregation',
    shortName: 'Crop Harvest',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm10',
    reportingClassification: 'A_AG_LAND (CROP_PRODUCTION)',
    workbookRowCount: 296,
    workbookMappingTarget: 'ag-0425..ag-1129 (rollup ag-0433)',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M11',
    name: 'Value Chain QR Traceability',
    shortName: 'QR Traceability',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm11',
    reportingClassification: 'B_CHU_EMPLOYMENT + A_AG_LAND (RURAL_DEVELOPMENT)',
    workbookRowCount: 6,
    workbookMappingTarget: 'ag-1246 / ag-1244..ag-1255 + chu-185..chu-203',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M12',
    name: 'Livestock & Herds',
    shortName: 'Livestock',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm12',
    reportingClassification: 'A_AG_LAND + B_CHU_EMPLOYMENT (LIVESTOCK)',
    workbookRowCount: 1278,
    workbookMappingTarget: 'ag-1470 / ag-2199..ag-3405 + chu-094..chu-147',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M13',
    name: 'Food Security / PSNP',
    shortName: 'Food Security',
    primaryArea: 'FA-01',
    supportingAreas: ['FA-04'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm13',
    reportingClassification: 'A_AG_LAND (FOOD_SECURITY)',
    workbookRowCount: 14,
    workbookMappingTarget: 'ag-1661..ag-1670 (ag-1666 / ag-1667)',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M14',
    name: 'Monitoring & Evaluation',
    shortName: 'M&E Indicators',
    primaryArea: 'FA-03',
    supportingAreas: ['FA-02', 'FA-04', 'FA-06'],
    primaryDestination: 'DEST-05',
    operationalRoute: 'm14',
    reportingClassification: 'D_CONSOLIDATED + OTHER_SOURCE_ACTIVITIES',
    workbookRowCount: 860,
    workbookMappingTarget: 'Consolidated Part I & IV KPI Summary',
    implementationStatus: 'ACTIVE_OPERATIONAL',
  },
  {
    moduleCode: 'M15',
    name: 'Confidential Grievance',
    shortName: 'M15 Safeguards',
    primaryArea: 'FA-05',
    supportingAreas: ['FA-01'],
    primaryDestination: 'DEST-02',
    operationalRoute: 'm15',
    reportingClassification: 'A_AG_LAND (Aggregate-Only Confidential)',
    workbookRowCount: 0,
    workbookMappingTarget: 'ag-4337 (resolved aggregate count only; zero PII)',
    implementationStatus: 'ACTIVE_OPERATIONAL',
    statusDiscrepancyResolution:
      'Active encrypted safeguard case module isolated to CASE_OFFICER & ADMIN; standardized rollup strictly restricts output to non-PII resolved counts when authorized.',
  },
];

/**
 * Verified source inventory metrics vs. external institutional consolidation baseline.
 * Kept strictly separated so Phase 1 never fabricates unverified lookup records.
 */
export const INSTITUTIONAL_TAXONOMY_BASELINE = {
  verifiedSourceCatalog: {
    unkaaTotalRows: 4345,
    chuTotalRows: 198,
    budgetTotalLines: 56,
    combinedWorkbookRows: 4599,
    functionalCategoriesCount: 14,
    budgetCategoriesCount: 15,
    chuSectionGroupsCount: 10,
    activeModuleDefinitions: 15,
    rolesCount: 7,
    uxProfilesCount: 4,
    seedDirectorateStringsCount: 8,
  },
  externalGovernanceBaselinePendingPhase2MasterData: {
    status: 'AWAITING_PHASE2_CENTRAL_MASTER_DATA_SYNC' as const,
    expectedInstitutionalDepartments: 18,
    canonicalActivities: 3256,
    duplicateGroups: 264,
    redundantRecords: 299,
    unresolvedUnits: 641,
    nonNumericMarkers: 151,
  },
};
