import type { ModuleCode, RouteKey, UserAccount } from '../types/bqqu';
import {
  type FunctionalAreaId,
  PRIMARY_DESTINATIONS,
  type PrimaryDestinationId,
  SIX_FUNCTIONAL_AREAS,
  resolvePrimaryDestination,
} from './informationArchitecture';
import { canAccessModule, canAccessRoute, getRoleProfile } from './permissions';
import { MODULE_METADATA } from './validation';
import type { InstitutionalTranslationCatalog } from '../i18n/translations';

export type NavGroupId = 'A' | 'B' | 'C' | 'D' | 'E';

export interface NavigationPrefillContext {
  departmentCode?: string;
  canonicalActivityId?: string;
  canonicalActivityLabel?: string;
  moduleCode?: ModuleCode;
  planId?: string;
  taskId?: string;
  recordId?: string;
  locationId?: string;
  reportingPeriod?: string;
  periodTier?: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
}

export function resolveActiveFunctionalArea(route: RouteKey): FunctionalAreaId {
  if (route === 'reports' || route === 'documents') {
    return 'FA-04';
  }
  if (
    route === 'dashboard' ||
    route === 'users' ||
    route === 'configuration' ||
    route === 'audit' ||
    route === 'storage' ||
    route === 'profile'
  ) {
    return 'FA-06';
  }
  for (const area of SIX_FUNCTIONAL_AREAS) {
    if (area.primaryScreens.includes(route)) {
      return area.id;
    }
  }
  const dest = resolvePrimaryDestination(route);
  return dest?.functionalAreas[0] || 'FA-01';
}

export interface NavItemDefinition {
  id: string;
  route: RouteKey;
  subTab?: string;
  label: string;
  shortLabel?: string;
  moduleCode?: ModuleCode;
  iconKey:
    | 'home'
    | 'dashboard'
    | 'apps'
    | 'module'
    | 'locations'
    | 'planning'
    | 'tasks'
    | 'approvals'
    | 'm14'
    | 'documents'
    | 'reports'
    | 'agtools'
    | 'hr'
    | 'search'
    | 'notifications'
    | 'profile'
    | 'storage'
    | 'configuration'
    | 'users'
    | 'audit'
    | 'shield-lock';
  badgeCount?: number;
}

export interface NavGroupDefinition {
  id: NavGroupId;
  title: string;
  items: NavItemDefinition[];
  moduleSubItems?: NavItemDefinition[];
}

export interface PrimaryDestinationNavGroup {
  id: PrimaryDestinationId;
  title: string;
  entryRoute: RouteKey;
  items: NavItemDefinition[];
  moduleSubItems?: NavItemDefinition[];
}

export const MODULE_ROUTE_TO_CODE: Record<string, ModuleCode> = {
  m01: 'M01',
  m02: 'M02',
  m03: 'M03',
  m04: 'M04',
  m05: 'M05',
  m06: 'M06',
  m07: 'M07',
  m08: 'M08',
  m09: 'M09',
  m10: 'M10',
  m11: 'M11',
  m12: 'M12',
  m13: 'M13',
  m14: 'M14',
  m15: 'M15',
};

const DEST_LABEL_KEYS: Record<PrimaryDestinationId, { full: keyof InstitutionalTranslationCatalog; mobile: keyof InstitutionalTranslationCatalog }> = {
  'DEST-01': { full: 'nav.dest.home', mobile: 'nav.mobile.home' },
  'DEST-02': { full: 'nav.dest.activities', mobile: 'nav.mobile.activities' },
  'DEST-03': { full: 'nav.dest.planningReports', mobile: 'nav.mobile.planningReports' },
  'DEST-04': { full: 'nav.dest.approvals', mobile: 'nav.mobile.approvals' },
  'DEST-05': { full: 'nav.dest.performance', mobile: 'nav.mobile.performance' },
};

/**
 * Five Primary Navigation Destinations (Unified Web & Android WebView Top Bar).
 */
export const TOP_BAR_LINKS: Array<{
  destinationId: PrimaryDestinationId;
  route: RouteKey;
  subTab?: string;
  label: string;
  mobileShortLabel: string;
  labelKey: keyof InstitutionalTranslationCatalog;
  mobileLabelKey: keyof InstitutionalTranslationCatalog;
}> = PRIMARY_DESTINATIONS.map((d) => ({
  destinationId: d.id,
  route: d.entryRoute,
  label: d.label,
  mobileShortLabel: d.mobileShortLabel,
  labelKey: DEST_LABEL_KEYS[d.id].full,
  mobileLabelKey: DEST_LABEL_KEYS[d.id].mobile,
}));

const ALL_OPERATIONAL_MODULE_CODES: ModuleCode[] = [
  'M01',
  'M02',
  'M03',
  'M04',
  'M05',
  'M06',
  'M07',
  'M08',
  'M09',
  'M10',
  'M11',
  'M12',
  'M13',
  'M15',
];

function buildOperationalModuleSubItems(user: UserAccount): NavItemDefinition[] {
  return ALL_OPERATIONAL_MODULE_CODES.filter((code) => canAccessModule(user, code))
    .map((code) => {
      const meta = MODULE_METADATA[code];
      const route = meta.route as RouteKey;
      return {
        id: `nav-${route}`,
        route,
        moduleCode: code,
        label: `${code} · ${meta.shortName}`,
        shortLabel: code,
        iconKey: code === 'M15' ? ('shield-lock' as const) : ('module' as const),
      };
    })
    .filter((item) => canAccessRoute(user, item.route));
}

export function isTopBarDestinationActive(
  destinationRoute: RouteKey,
  currentRoute: RouteKey
): boolean {
  const activeDest = resolvePrimaryDestination(currentRoute);
  if (!activeDest) return false;
  return activeDest.entryRoute === destinationRoute;
}

/**
 * Primary Destination navigation structure used by SidebarNavigation & MobileNavigationDrawer
 * while preserving direct 1-click access to primary modules & contextual workspaces.
 */
export function getPrimaryDestinationNavGroups(
  user: UserAccount,
  activeAlertsCount = 0
): PrimaryDestinationNavGroup[] {
  const moduleSubItems = buildOperationalModuleSubItems(user);
  const groups: PrimaryDestinationNavGroup[] = [
    {
      id: 'DEST-01',
      title: '1 · Home',
      entryRoute: 'home',
      items: [
        { id: 'nav-home', route: 'home', label: 'Home Screen', iconKey: 'home' },
        {
          id: 'nav-notifications',
          route: 'notifications',
          label: 'Alerts & Notices',
          iconKey: 'notifications',
          badgeCount: activeAlertsCount,
        },
        { id: 'nav-search', route: 'search', label: 'Global Search', iconKey: 'search' },
      ],
    },
    {
      id: 'DEST-02',
      title: '2 · My Activities',
      entryRoute: 'apps',
      items: [
        {
          id: 'nav-apps',
          route: 'apps',
          label: 'Modules Directory (M01–M15)',
          shortLabel: 'Modules',
          iconKey: 'apps',
        },
        { id: 'nav-tasks', route: 'tasks', label: 'Tasks & Work Queue', iconKey: 'tasks' },
        { id: 'nav-agtools', route: 'agtools', label: 'Agricultural Utilities', iconKey: 'agtools' },
      ],
      moduleSubItems,
    },
    {
      id: 'DEST-03',
      title: '3 · Planning & Reports',
      entryRoute: 'reports',
      items: [
        { id: 'nav-reports', route: 'reports', label: 'Standardized & O4 Reports', iconKey: 'reports' },
        { id: 'nav-planning', route: 'planning', label: 'Planning & Budgeting', iconKey: 'planning' },
        { id: 'nav-documents', route: 'documents', label: 'Document Control', iconKey: 'documents' },
      ],
    },
    {
      id: 'DEST-04',
      title: '4 · Approvals',
      entryRoute: 'approvals',
      items: [
        { id: 'nav-approvals', route: 'approvals', label: 'Approvals & Submissions', iconKey: 'approvals' },
      ],
    },
    {
      id: 'DEST-05',
      title: '5 · Performance',
      entryRoute: 'dashboard',
      items: [
        { id: 'nav-dashboard', route: 'dashboard', label: 'Analytics Dashboard', iconKey: 'dashboard' },
        { id: 'nav-m14', route: 'm14', moduleCode: 'M14', label: 'M14 · M&E Indicators', iconKey: 'm14' },
        { id: 'nav-locations', route: 'locations', subTab: 'map', label: 'Oromia GIS Map', iconKey: 'locations' },
      ],
    },
  ];

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (!canAccessRoute(user, item.route)) return false;
        if (item.moduleCode && !canAccessModule(user, item.moduleCode)) return false;
        return true;
      }),
    }))
    .filter((g) => g.items.length > 0 || (g.moduleSubItems && g.moduleSubItems.length > 0));
}

/**
 * Separate Restricted Administration & Governance items.
 * Strictly hides Users, Configuration, Audit, HR Vault, and Geo Unit Admin from non-authorized roles.
 */
export function getRestrictedAdminNavItems(user: UserAccount): {
  restrictedAdminItems: NavItemDefinition[];
  deviceSystemItems: NavItemDefinition[];
} {
  const profile = getRoleProfile(user.roleCode);
  const restrictedAdminItems: NavItemDefinition[] = [];

  if (profile.canAccessHrPii && canAccessRoute(user, 'hr')) {
    restrictedAdminItems.push({
      id: 'nav-admin-hr',
      route: 'hr',
      label: 'HR Staffing Vault',
      iconKey: 'hr',
    });
  }
  if (profile.canManageLocations && canAccessRoute(user, 'locations')) {
    restrictedAdminItems.push({
      id: 'nav-admin-geo',
      route: 'locations',
      subTab: 'registry',
      label: 'Oromia Geo Admin & Import',
      iconKey: 'locations',
    });
  }
  if (profile.canManageUsers && canAccessRoute(user, 'users')) {
    restrictedAdminItems.push({
      id: 'nav-admin-users',
      route: 'users',
      label: 'User & Role Admin',
      iconKey: 'users',
    });
  }
  if (profile.canManageConfig && canAccessRoute(user, 'configuration')) {
    restrictedAdminItems.push({
      id: 'nav-admin-config',
      route: 'configuration',
      label: 'Institutional Config',
      iconKey: 'configuration',
    });
  }
  if (profile.canViewAudit && canAccessRoute(user, 'audit')) {
    restrictedAdminItems.push({
      id: 'nav-admin-audit',
      route: 'audit',
      label: 'Audit Trail',
      iconKey: 'audit',
    });
  }

  const deviceSystemItems: NavItemDefinition[] = [];
  if (canAccessRoute(user, 'storage')) {
    deviceSystemItems.push({
      id: 'nav-sys-storage',
      route: 'storage',
      label: 'Offline Storage & Backup',
      iconKey: 'storage',
    });
  }
  if (canAccessRoute(user, 'profile')) {
    deviceSystemItems.push({
      id: 'nav-sys-profile',
      route: 'profile',
      label: 'Profile & Role Matrix',
      iconKey: 'profile',
    });
  }

  return { restrictedAdminItems, deviceSystemItems };
}

/**
 * Contextual ≤2-level sub-navigation switcher within combined Primary Destinations
 * so users never hunt across multiple sidebar tiers for routine operational workflows.
 */
export function getContextualDestinationTabs(
  route: RouteKey,
  user: UserAccount
): Array<{ label: string; route: RouteKey; subTab?: string; active: boolean }> {
  const dest = resolvePrimaryDestination(route);
  if (!dest) return [];

  if (dest.id === 'DEST-02') {
    const items: Array<{ label: string; route: RouteKey; subTab?: string; active: boolean }> = [
      {
        label: 'Modules M01–M15',
        route: 'apps',
        active: route === 'apps' || (route in MODULE_ROUTE_TO_CODE && route !== 'm14'),
      },
      { label: 'Work Tasks Queue', route: 'tasks', active: route === 'tasks' },
      { label: 'Ag Utilities', route: 'agtools', active: route === 'agtools' },
    ];
    return items.filter((t) => canAccessRoute(user, t.route));
  }

  if (dest.id === 'DEST-03') {
    const items: Array<{ label: string; route: RouteKey; subTab?: string; active: boolean }> = [
      { label: 'Standardized & O4 Reports', route: 'reports', active: route === 'reports' },
      { label: 'Planning & Budgeting', route: 'planning', active: route === 'planning' },
      { label: 'Document Control', route: 'documents', active: route === 'documents' },
    ];
    return items.filter((t) => canAccessRoute(user, t.route));
  }

  if (dest.id === 'DEST-05') {
    const items: Array<{ label: string; route: RouteKey; subTab?: string; active: boolean }> = [
      { label: 'Analytics Dashboard', route: 'dashboard', active: route === 'dashboard' },
      { label: 'M14 · M&E Indicators', route: 'm14', active: route === 'm14' },
      { label: 'Oromia GIS Map', route: 'locations', subTab: 'map', active: route === 'locations' },
    ];
    return items.filter((t) => canAccessRoute(user, t.route));
  }

  return [];
}

/**
 * Backward-compatible Groups A–E selector retained for legacy callers & contract verification.
 */
export function getVisibleNavigationGroups(
  user: UserAccount,
  activeAlertsCount = 0
): NavGroupDefinition[] {
  const groups: NavGroupDefinition[] = [
    {
      id: 'A',
      title: 'Main Workspace',
      items: [
        { id: 'nav-home', route: 'home', label: 'Home Screen', iconKey: 'home' },
        { id: 'nav-dashboard', route: 'dashboard', label: 'Analytics Dashboard', iconKey: 'dashboard' },
        {
          id: 'nav-notifications',
          route: 'notifications',
          label: 'Alerts & Notices',
          iconKey: 'notifications',
          badgeCount: activeAlertsCount,
        },
        { id: 'nav-search', route: 'search', label: 'Global Search', iconKey: 'search' },
      ],
    },
    {
      id: 'B',
      title: 'Agricultural Operations',
      items: [
        {
          id: 'nav-apps',
          route: 'apps',
          label: 'Modules Directory (M01–M15)',
          shortLabel: 'Modules',
          iconKey: 'apps',
        },
      ],
      moduleSubItems: buildOperationalModuleSubItems(user),
    },
    {
      id: 'C',
      title: 'Planning & Field Execution',
      items: [
        { id: 'nav-planning', route: 'planning', label: 'Planning Management', iconKey: 'planning' },
        { id: 'nav-tasks', route: 'tasks', label: 'Tasks & Work Queue', iconKey: 'tasks' },
        { id: 'nav-m14', route: 'm14', moduleCode: 'M14', label: 'M14 · M&E Indicators', iconKey: 'm14' },
        { id: 'nav-locations', route: 'locations', label: 'Oromia GIS & Locations', iconKey: 'locations' },
        { id: 'nav-agtools', route: 'agtools', label: 'Agricultural Utilities', iconKey: 'agtools' },
      ],
    },
    {
      id: 'D',
      title: 'Reporting & Documents',
      items: [
        { id: 'nav-reports', route: 'reports', label: 'Reporting Workspace', iconKey: 'reports' },
        { id: 'nav-documents', route: 'documents', label: 'Document Control', iconKey: 'documents' },
        { id: 'nav-approvals', route: 'approvals', label: 'Approvals Queue', iconKey: 'approvals' },
      ],
    },
    {
      id: 'E',
      title: 'Governance & Admin',
      items: [
        { id: 'nav-hr', route: 'hr', label: 'Human Resources', iconKey: 'hr' },
        { id: 'nav-profile', route: 'profile', label: 'Profile & Role Matrix', iconKey: 'profile' },
        { id: 'nav-storage', route: 'storage', label: 'Storage & Backup', iconKey: 'storage' },
        { id: 'nav-configuration', route: 'configuration', label: 'Configuration', iconKey: 'configuration' },
        { id: 'nav-users', route: 'users', label: 'User & Role Admin', iconKey: 'users' },
        { id: 'nav-audit', route: 'audit', label: 'Audit Trail', iconKey: 'audit' },
      ],
    },
  ];

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (!canAccessRoute(user, item.route)) return false;
        if (item.moduleCode && !canAccessModule(user, item.moduleCode)) return false;
        return true;
      }),
      moduleSubItems: group.moduleSubItems?.filter((item) => canAccessRoute(user, item.route)),
    }))
    .filter((g) => g.items.length > 0 || (g.moduleSubItems && g.moduleSubItems.length > 0));
}

export interface BreadcrumbItem {
  label: string;
  route?: RouteKey;
  subTab?: string;
}

const ROUTE_TITLES: Record<RouteKey, { groupLabel: string; groupRoute?: RouteKey; label: string }> = {
  home: { groupLabel: 'Main Workspace', label: 'Home Screen' },
  dashboard: { groupLabel: 'Performance', groupRoute: 'home', label: 'Analytics Dashboard' },
  apps: { groupLabel: 'Agricultural Operations', label: 'Modules Directory' },
  m01: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M01 · Farmer Registry & Cadastre' },
  m02: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M02 · Extension & GIS Visits' },
  m03: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M03 · Training & Adoption' },
  m04: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M04 · Input Stock Ledger' },
  m05: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M05 · Irrigation Design & Gates' },
  m06: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M06 · Construction & Payments' },
  m07: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M07 · WUA & O&M Governance' },
  m08: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M08 · Watershed & Terracing' },
  m09: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M09 · Forestry & Nurseries' },
  m10: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M10 · Crop Harvest & Aggregation' },
  m11: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M11 · Value Chain QR Traceability' },
  m12: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M12 · Livestock & Herds' },
  m13: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M13 · Food Security / PSNP' },
  m14: { groupLabel: 'Planning & Field Execution', groupRoute: 'planning', label: 'M14 · Monitoring & Evaluation' },
  m15: { groupLabel: 'Agricultural Operations', groupRoute: 'apps', label: 'M15 · Confidential Grievance' },
  planning: { groupLabel: 'Planning & Field Execution', label: 'Planning Management' },
  tasks: { groupLabel: 'Planning & Field Execution', groupRoute: 'planning', label: 'Tasks & Work Queue' },
  approvals: { groupLabel: 'Approval & Governance', label: 'Approvals Queue' },
  locations: { groupLabel: 'Planning & Field Execution', label: 'Oromia GIS & Locations' },
  agtools: { groupLabel: 'Planning & Field Execution', label: 'Agricultural Utilities' },
  reports: { groupLabel: 'Reporting & Documents', label: 'Reporting Workspace' },
  documents: { groupLabel: 'Reporting & Documents', label: 'Document Control' },
  hr: { groupLabel: 'Restricted Administration', label: 'Human Resources' },
  profile: { groupLabel: 'System & Preferences', label: 'Profile & Role Matrix' },
  storage: { groupLabel: 'System & Preferences', label: 'Storage & Backup' },
  configuration: { groupLabel: 'Restricted Administration', label: 'Configuration' },
  users: { groupLabel: 'Restricted Administration', label: 'User & Role Admin' },
  audit: { groupLabel: 'Restricted Administration', label: 'Audit Trail' },
  notifications: { groupLabel: 'Main Workspace', groupRoute: 'home', label: 'Alerts & Notices' },
  search: { groupLabel: 'Main Workspace', groupRoute: 'home', label: 'Global Search' },
};

const SUBTAB_LABELS: Record<string, string> = {
  map: 'Interactive GIS Map',
  registry: 'Administrative Registry',
  import: 'GeoJSON Import',
  my_tasks: 'My Tasks',
  analytics: 'Visual Analytics',
  integrity: 'Data Integrity Audit',
  std_ag: 'Agricultural & Land Report',
  std_chu: 'Rural Employment (CHU)',
  std_budget: 'Budget & Expenditure',
  std_consolidated: 'Consolidated Report',
  o4: 'O4 Official Reporting',
};

export function resolveBreadcrumbs(route: RouteKey, subTab?: string): BreadcrumbItem[] {
  if (route === 'home') {
    return [{ label: 'BQQU Smart' }, { label: 'Home Screen' }];
  }
  const meta = ROUTE_TITLES[route];
  const crumbs: BreadcrumbItem[] = [{ label: 'Home', route: 'home' }];
  if (meta.groupRoute) {
    crumbs.push({ label: meta.groupLabel, route: meta.groupRoute });
  } else {
    crumbs.push({ label: meta.groupLabel });
  }
  crumbs.push({
    label: meta.label,
    route: subTab ? route : undefined,
  });
  if (subTab) {
    crumbs.push({
      label: SUBTAB_LABELS[subTab] || subTab.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    });
  }
  return crumbs;
}
