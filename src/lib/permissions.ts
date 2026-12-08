import type {
  ConfidentialityTier,
  CorrectiveAction,
  DocumentRecord,
  IndicatorRecord,
  LocationUnit,
  ModuleCode,
  O4Report,
  OperationalRecord,
  PerformanceIndicator,
  PlanningLifecycleStatus,
  Report,
  ReportLifecycleStatus,
  RoleCode,
  RouteKey,
  TaskRecord,
  UserAccount,
} from '../types/bqqu';
import {
  VALID_PLAN_TRANSITIONS,
  VALID_REPORT_TRANSITIONS,
  evaluateSegregationOfDuties,
  isExplicitTransitionValid,
} from './workflowEngine.ts';

export type PlanningReportingPermissionKey =
  | 'view_planning'
  | 'create_plan'
  | 'edit_plan'
  | 'submit_plan'
  | 'review_plan'
  | 'approve_plan'
  | 'return_plan'
  | 'close_archive_plan'
  | 'update_implementation_progress'
  | 'manage_indicators'
  | 'manage_corrective_actions'
  | 'view_reports'
  | 'create_report'
  | 'submit_report'
  | 'review_report'
  | 'approve_report'
  | 'return_report'
  | 'manage_report_templates'
  | 'manage_o4_templates'
  | 'export_print_official_reports';

export interface RolePermissionProfile {
  roleCode: RoleCode;
  label: string;
  description: string;
  allowedModules: ModuleCode[];
  allowedRoutes: RouteKey[];
  canCreateOperational: boolean;
  canEditOperational: boolean;
  canDeleteOperational: boolean;
  canImportData: boolean;
  canExportData: boolean;
  canVerify: boolean;
  canApprove: boolean;
  canReject: boolean;
  canDistributeDocs: boolean;
  canAccessM15Confidential: boolean;
  canAccessHrPii: boolean;
  canManageLocations: boolean;
  canManageUsers: boolean;
  canManageConfig: boolean;
  canViewAudit: boolean;
  // 20 Planning & Reporting permissions
  planningReporting: Record<PlanningReportingPermissionKey, boolean>;
}

const ALL_PUBLIC_MODULES: ModuleCode[] = [
  'M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07',
  'M08', 'M09', 'M10', 'M11', 'M12', 'M13', 'M14',
];

const CORE_ROUTES: RouteKey[] = [
  'home', 'dashboard', 'apps', 'planning', 'tasks', 'approvals', 'hr',
  'locations', 'reports', 'agtools', 'documents', 'notifications',
  'search', 'profile', 'storage',
];

export const ROLE_PERMISSION_MATRIX: Record<RoleCode, RolePermissionProfile> = {
  EXTENSION_OFFICER: {
    roleCode: 'EXTENSION_OFFICER',
    label: 'Extension Officer (DA)',
    description: 'Field registration, extension visits, training, forestry, harvest, livestock & PSNP intake within assigned geography.',
    allowedModules: ['M01', 'M02', 'M03', 'M08', 'M09', 'M10', 'M11', 'M12', 'M13', 'M14'],
    allowedRoutes: [...CORE_ROUTES, 'm01', 'm02', 'm03', 'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm14'],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: false,
    canImportData: false,
    canExportData: true,
    canVerify: false,
    canApprove: false,
    canReject: false,
    canDistributeDocs: false,
    canAccessM15Confidential: false,
    canAccessHrPii: false,
    canManageLocations: false,
    canManageUsers: false,
    canManageConfig: false,
    canViewAudit: false,
    planningReporting: {
      view_planning: true,
      create_plan: true, // Weekly & monthly field work plans
      edit_plan: true,
      submit_plan: true,
      review_plan: false,
      approve_plan: false,
      return_plan: false,
      close_archive_plan: false,
      update_implementation_progress: true,
      manage_indicators: false,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: false,
      approve_report: false,
      return_report: false,
      manage_report_templates: false,
      manage_o4_templates: false,
      export_print_official_reports: true,
    },
  },
  SUPERVISOR: {
    roleCode: 'SUPERVISOR',
    label: 'Woreda / Zone Supervisor',
    description: 'Verifies, approves, or returns field submissions, M&E indicators, tasks, and official reports.',
    allowedModules: ALL_PUBLIC_MODULES,
    allowedRoutes: [
      ...CORE_ROUTES,
      'm01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07',
      'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm14', 'audit',
    ],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: false,
    canImportData: true,
    canExportData: true,
    canVerify: true,
    canApprove: true,
    canReject: true,
    canDistributeDocs: true,
    canAccessM15Confidential: false,
    canAccessHrPii: false,
    canManageLocations: true,
    canManageUsers: false,
    canManageConfig: false,
    canViewAudit: true,
    planningReporting: {
      view_planning: true,
      create_plan: true,
      edit_plan: true,
      submit_plan: true,
      review_plan: true,
      approve_plan: true,
      return_plan: true,
      close_archive_plan: true,
      update_implementation_progress: true,
      manage_indicators: true,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: true,
      approve_report: true,
      return_report: true,
      manage_report_templates: true,
      manage_o4_templates: false, // O4 template structural publishing restricted to ADMIN
      export_print_official_reports: true,
    },
  },
  STOREKEEPER: {
    roleCode: 'STOREKEEPER',
    label: 'Input Storekeeper',
    description: 'Manages M04 input stock ledger (receipts, issues, transfers, returns, reconciliation) & M10/M11 warehouse batches.',
    allowedModules: ['M04', 'M10', 'M11', 'M14'],
    allowedRoutes: [...CORE_ROUTES, 'm04', 'm10', 'm11', 'm14'],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: false,
    canImportData: false,
    canExportData: true,
    canVerify: false,
    canApprove: false,
    canReject: false,
    canDistributeDocs: true,
    canAccessM15Confidential: false,
    canAccessHrPii: false,
    canManageLocations: false,
    canManageUsers: false,
    canManageConfig: false,
    canViewAudit: false,
    planningReporting: {
      view_planning: true,
      create_plan: true,
      edit_plan: true,
      submit_plan: true,
      review_plan: false,
      approve_plan: false,
      return_plan: false,
      close_archive_plan: false,
      update_implementation_progress: true,
      manage_indicators: false,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: false,
      approve_report: false,
      return_report: false,
      manage_report_templates: false,
      manage_o4_templates: false,
      export_print_official_reports: true,
    },
  },
  ENGINEER: {
    roleCode: 'ENGINEER',
    label: 'Irrigation & Civil Engineer',
    description: 'Manages M05 irrigation design/gates, M06 construction & payment certificates, M07 WUA O&M, and M08 watershed structures.',
    allowedModules: ['M02', 'M05', 'M06', 'M07', 'M08', 'M14'],
    allowedRoutes: [...CORE_ROUTES, 'm02', 'm05', 'm06', 'm07', 'm08', 'm14'],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: false,
    canImportData: true,
    canExportData: true,
    canVerify: true,
    canApprove: false,
    canReject: false,
    canDistributeDocs: true,
    canAccessM15Confidential: false,
    canAccessHrPii: false,
    canManageLocations: false,
    canManageUsers: false,
    canManageConfig: false,
    canViewAudit: false,
    planningReporting: {
      view_planning: true,
      create_plan: true,
      edit_plan: true,
      submit_plan: true,
      review_plan: true,
      approve_plan: false,
      return_plan: true,
      close_archive_plan: false,
      update_implementation_progress: true,
      manage_indicators: true,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: true,
      approve_report: false,
      return_report: true,
      manage_report_templates: false,
      manage_o4_templates: false,
      export_print_official_reports: true,
    },
  },
  CASE_OFFICER: {
    roleCode: 'CASE_OFFICER',
    label: 'Safeguard & Case Officer',
    description: 'Exclusive operational access to M15 Confidential Grievance intake, investigation, resolution, and protected documents.',
    allowedModules: ['M01', 'M13', 'M14', 'M15'],
    allowedRoutes: [...CORE_ROUTES, 'm01', 'm13', 'm14', 'm15', 'audit'],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: false,
    canImportData: false,
    canExportData: true,
    canVerify: true,
    canApprove: true,
    canReject: true,
    canDistributeDocs: true,
    canAccessM15Confidential: true,
    canAccessHrPii: false,
    canManageLocations: false,
    canManageUsers: false,
    canManageConfig: false,
    canViewAudit: true,
    planningReporting: {
      view_planning: true,
      create_plan: true,
      edit_plan: true,
      submit_plan: true,
      review_plan: true,
      approve_plan: true,
      return_plan: true,
      close_archive_plan: false,
      update_implementation_progress: true,
      manage_indicators: false,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: true,
      approve_report: true,
      return_report: true,
      manage_report_templates: false,
      manage_o4_templates: false,
      export_print_official_reports: true,
    },
  },
  HR_MANAGER: {
    roleCode: 'HR_MANAGER',
    label: 'HR & Staffing Manager',
    description: 'Manages institutional staff registry, duty station deployments, confidential HR directives, and workforce reports.',
    allowedModules: ['M03', 'M14'],
    allowedRoutes: [...CORE_ROUTES, 'm03', 'm14', 'audit'],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: true,
    canImportData: true,
    canExportData: true,
    canVerify: true,
    canApprove: true,
    canReject: true,
    canDistributeDocs: true,
    canAccessM15Confidential: false,
    canAccessHrPii: true,
    canManageLocations: false,
    canManageUsers: false,
    canManageConfig: false,
    canViewAudit: true,
    planningReporting: {
      view_planning: true,
      create_plan: true,
      edit_plan: true,
      submit_plan: true,
      review_plan: true,
      approve_plan: true,
      return_plan: true,
      close_archive_plan: false,
      update_implementation_progress: true,
      manage_indicators: true,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: true,
      approve_report: true,
      return_report: true,
      manage_report_templates: false,
      manage_o4_templates: false,
      export_print_official_reports: true,
    },
  },
  ADMIN: {
    roleCode: 'ADMIN',
    label: 'Institutional System Admin',
    description: 'Full institutional governance, configuration, user administration, geo dataset import, backup/restore, and audit oversight.',
    allowedModules: [...ALL_PUBLIC_MODULES, 'M15'],
    allowedRoutes: [
      ...CORE_ROUTES,
      'm01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07',
      'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15',
      'configuration', 'users', 'audit',
    ],
    canCreateOperational: true,
    canEditOperational: true,
    canDeleteOperational: true,
    canImportData: true,
    canExportData: true,
    canVerify: true,
    canApprove: true,
    canReject: true,
    canDistributeDocs: true,
    canAccessM15Confidential: true,
    canAccessHrPii: true,
    canManageLocations: true,
    canManageUsers: true,
    canManageConfig: true,
    canViewAudit: true,
    planningReporting: {
      view_planning: true,
      create_plan: true,
      edit_plan: true,
      submit_plan: true,
      review_plan: true,
      approve_plan: true,
      return_plan: true,
      close_archive_plan: true,
      update_implementation_progress: true,
      manage_indicators: true,
      manage_corrective_actions: true,
      view_reports: true,
      create_report: true,
      submit_report: true,
      review_report: true,
      approve_report: true,
      return_report: true,
      manage_report_templates: true,
      manage_o4_templates: true,
      export_print_official_reports: true,
    },
  },
};

export function getRoleProfile(roleCode: RoleCode): RolePermissionProfile {
  return ROLE_PERMISSION_MATRIX[roleCode];
}

export function hasPlanningReportingPermission(
  user: UserAccount,
  perm: PlanningReportingPermissionKey
): boolean {
  return Boolean(getRoleProfile(user.roleCode).planningReporting[perm]);
}

export function canAccessRoute(user: UserAccount, route: RouteKey): boolean {
  return getRoleProfile(user.roleCode).allowedRoutes.includes(route);
}

export function canAccessModule(user: UserAccount, moduleCode: ModuleCode): boolean {
  if (moduleCode === 'M15') {
    return getRoleProfile(user.roleCode).canAccessM15Confidential;
  }
  return getRoleProfile(user.roleCode).allowedModules.includes(moduleCode);
}

export function canReadConfidential(user: UserAccount, tier: ConfidentialityTier): boolean {
  const profile = getRoleProfile(user.roleCode);
  if (tier === 'CONFIDENTIAL_M15') return profile.canAccessM15Confidential;
  if (tier === 'CONFIDENTIAL_HR') return profile.canAccessHrPii;
  return true;
}

/**
 * Segregation of Duties (SoD):
 * Creators cannot verify or approve their own submitted records, tasks, indicators, plans, or reports.
 */
export function canVerifyOrApproveEntity(
  user: UserAccount,
  entity: { createdByUserId: string; status: string },
  action: 'VERIFY' | 'APPROVE' | 'REJECT'
): { allowed: boolean; reason?: string } {
  if (isReadOnlyAccount(user)) {
    return { allowed: false, reason: `Read-only ${user.proposedRoleCode || 'account'} cannot perform workflow ${action.toLowerCase()} actions.` };
  }
  const profile = getRoleProfile(user.roleCode);
  if (action === 'VERIFY' && !profile.canVerify) {
    return { allowed: false, reason: `Role ${profile.label} does not have verification authority.` };
  }
  if ((action === 'APPROVE' || action === 'REJECT') && !profile.canApprove && !(action === 'REJECT' && profile.canReject)) {
    return { allowed: false, reason: `Role ${profile.label} does not have approval/rejection authority.` };
  }
  return evaluateSegregationOfDuties(
    user,
    { createdByUserId: entity.createdByUserId },
    action === 'VERIFY' ? 'VERIFY' : action === 'APPROVE' ? 'APPROVE' : 'REJECT'
  );
}

export function canTransitionTask(
  user: UserAccount,
  task: TaskRecord,
  nextStatus: TaskRecord['status']
): { allowed: boolean; reason?: string } {
  if (!isExplicitTransitionValid('TASK', task.status, nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid task workflow transition: ${task.status} -> ${nextStatus}.`,
    };
  }
  if (nextStatus === 'APPROVED') {
    return canVerifyOrApproveEntity(user, task, 'APPROVE');
  }
  if (nextStatus === 'RETURNED') {
    return canVerifyOrApproveEntity(user, task, 'REJECT');
  }
  if (nextStatus === 'COMPLETED' && task.status !== 'APPROVED') {
    return { allowed: false, reason: 'Task must be approved before marking completed.' };
  }
  return { allowed: true };
}

export function canPerformPlanningAction(
  user: UserAccount,
  action: PlanningReportingPermissionKey,
  targetLocationId: string,
  locations: LocationUnit[],
  enforceStrictScope = false
): { allowed: boolean; reason?: string } {
  if (action !== 'view_planning' && isReadOnlyAccount(user)) {
    return {
      allowed: false,
      reason: `Read-only ${user.proposedRoleCode || 'account'} cannot perform planning mutation "${action}".`,
    };
  }
  if (!hasPlanningReportingPermission(user, action)) {
    return {
      allowed: false,
      reason: `Role ${getRoleProfile(user.roleCode).label} lacks planning permission "${action}".`,
    };
  }
  if (!isWithinUserScope(user, targetLocationId, locations, enforceStrictScope)) {
    return {
      allowed: false,
      reason: 'Geographic scope restriction: location lies outside user assigned jurisdiction.',
    };
  }
  return { allowed: true };
}

export function canTransitionPlanStatus(
  user: UserAccount,
  plan: { status: PlanningLifecycleStatus; createdByUserId: string; locationId: string },
  nextStatus: PlanningLifecycleStatus,
  locations: LocationUnit[],
  enforceStrictScope = false
): { allowed: boolean; reason?: string } {
  const allowedNext = VALID_PLAN_TRANSITIONS[plan.status] || [];
  if (!allowedNext.includes(nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid lifecycle transition: ${plan.status} -> ${nextStatus}.`,
    };
  }

  let requiredPerm: PlanningReportingPermissionKey = 'edit_plan';
  if (nextStatus === 'VALIDATED' || nextStatus === 'DEPARTMENT_REVIEW') {
    requiredPerm = 'submit_plan';
  } else if (nextStatus === 'SUPERVISOR_REVIEW' || nextStatus === 'BUDGET_REVIEW') {
    requiredPerm = 'review_plan';
  } else if (nextStatus === 'APPROVED' || nextStatus === 'ACTIVE') {
    requiredPerm = 'approve_plan';
  } else if (nextStatus === 'RETURNED_FOR_REVISION') {
    requiredPerm = 'return_plan';
  } else if (nextStatus === 'IN_IMPLEMENTATION' || nextStatus === 'MONITORING' || nextStatus === 'EVALUATED') {
    requiredPerm = 'update_implementation_progress';
  } else if (nextStatus === 'CLOSED' || nextStatus === 'ARCHIVED') {
    requiredPerm = 'close_archive_plan';
  }

  const permChk = canPerformPlanningAction(user, requiredPerm, plan.locationId, locations, enforceStrictScope);
  if (!permChk.allowed) return permChk;

  if (
    (nextStatus === 'APPROVED' ||
      nextStatus === 'ACTIVE' ||
      nextStatus === 'SUPERVISOR_REVIEW' ||
      nextStatus === 'RETURNED_FOR_REVISION') &&
    plan.createdByUserId === user.id
  ) {
    return {
      allowed: false,
      reason: 'Segregation of Duties: Plan author cannot review, approve, or return their own submitted plan.',
    };
  }

  return { allowed: true };
}

export function canPerformReportingAction(
  user: UserAccount,
  action: PlanningReportingPermissionKey,
  confidentiality: ConfidentialityTier,
  targetLocationId: string,
  locations: LocationUnit[],
  enforceStrictScope = false,
  moduleScope?: ModuleCode | 'ALL'
): { allowed: boolean; reason?: string } {
  if (action !== 'view_reports' && action !== 'export_print_official_reports' && isReadOnlyAccount(user)) {
    return {
      allowed: false,
      reason: `Read-only ${user.proposedRoleCode || 'account'} cannot perform reporting mutation "${action}".`,
    };
  }
  if (!hasPlanningReportingPermission(user, action)) {
    return {
      allowed: false,
      reason: `Role ${getRoleProfile(user.roleCode).label} lacks reporting permission "${action}".`,
    };
  }
  if (!canReadConfidential(user, confidentiality) || (moduleScope === 'M15' && !getRoleProfile(user.roleCode).canAccessM15Confidential)) {
    return {
      allowed: false,
      reason: 'Confidentiality barrier: Restricted M15 / HR data requires explicit authorization.',
    };
  }
  if (!isWithinUserScope(user, targetLocationId, locations, enforceStrictScope)) {
    return {
      allowed: false,
      reason: 'Geographic scope restriction: report location lies outside user assigned jurisdiction.',
    };
  }
  return { allowed: true };
}

export function canTransitionReportStatus(
  user: UserAccount,
  report: {
    status: ReportLifecycleStatus;
    createdByUserId: string;
    locationId: string;
    confidentiality: ConfidentialityTier;
    moduleScope?: ModuleCode | 'ALL';
  },
  nextStatus: ReportLifecycleStatus,
  locations: LocationUnit[],
  enforceStrictScope = false
): { allowed: boolean; reason?: string } {
  const allowedNext = VALID_REPORT_TRANSITIONS[report.status] || [];
  if (!allowedNext.includes(nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid report transition: ${report.status} -> ${nextStatus}.`,
    };
  }

  let requiredPerm: PlanningReportingPermissionKey = 'create_report';
  if (nextStatus === 'SUBMITTED' || nextStatus === 'VALIDATED') {
    requiredPerm = 'submit_report';
  } else if (nextStatus === 'UNDER_REVIEW' || nextStatus === 'VERIFIED') {
    requiredPerm = 'review_report';
  } else if (nextStatus === 'APPROVED' || nextStatus === 'ARCHIVED') {
    requiredPerm = 'approve_report';
  } else if (nextStatus === 'RETURNED_FOR_CORRECTION') {
    requiredPerm = 'return_report';
  }

  const permChk = canPerformReportingAction(
    user,
    requiredPerm,
    report.confidentiality,
    report.locationId,
    locations,
    enforceStrictScope,
    report.moduleScope
  );
  if (!permChk.allowed) return permChk;

  if (
    (nextStatus === 'VERIFIED' ||
      nextStatus === 'APPROVED' ||
      nextStatus === 'RETURNED_FOR_CORRECTION' ||
      nextStatus === 'UNDER_REVIEW') &&
    report.createdByUserId === user.id
  ) {
    return {
      allowed: false,
      reason: 'Segregation of Duties: Report preparer cannot review, verify, approve, or return their own report.',
    };
  }

  return { allowed: true };
}

export function isWithinUserScope(
  user: UserAccount,
  targetLocationId: string,
  locations: LocationUnit[],
  enforceStrictScope = true
): boolean {
  if (!enforceStrictScope || user.roleCode === 'ADMIN') return true;
  if (!user.assignedLocationId || user.assignedLocationId === targetLocationId) return true;
  const locMap = new Map(locations.map((l) => [l.id, l]));
  let cursor = locMap.get(targetLocationId);
  const visited = new Set<string>();
  while (cursor) {
    if (cursor.id === user.assignedLocationId) return true;
    if (cursor.path?.includes(user.assignedLocationId)) return true;
    if (!cursor.parentId || visited.has(cursor.id)) break;
    visited.add(cursor.id);
    cursor = locMap.get(cursor.parentId);
  }
  return false;
}

export interface ScopedEntityMetadata {
  locationId: string;
  organizationUnitId?: string | null;
  departmentId?: string | null;
  orgUnitId?: string | null;
  assigneeUserId?: string | null;
  createdByUserId?: string | null;
  entityId?: string | null;
  activityId?: string | null;
}

export interface OrgScopeCheckResult {
  allowed: boolean;
  scopeType: 'INSTITUTION' | 'DEPARTMENT' | 'ORG_UNIT' | 'GEOGRAPHIC' | 'ASSIGNMENT';
  reason?: string;
}

/**
 * Enforces all five institutional authorization scopes:
 * 1. INSTITUTION  - Bureau-wide within organizationUnitId
 * 2. DEPARTMENT   - Restricted to user.departmentId
 * 3. ORG_UNIT     - Restricted to user.orgUnitId (team/section/unit branch)
 * 4. GEOGRAPHIC   - 4-level Region -> Zone -> Woreda -> Kebele descendant walk
 * 5. ASSIGNMENT   - Individual assigned entities, authored records, or assigned activity IDs
 */
export function isWithinOrganizationalScope(
  user: UserAccount,
  entity: ScopedEntityMetadata,
  locations: LocationUnit[],
  enforceStrictScope = true,
  orgUnitParentMap?: Map<string, string | null>
): OrgScopeCheckResult {
  const scopeType = user.scopeType || (user.roleCode === 'ADMIN' ? 'INSTITUTION' : 'GEOGRAPHIC');

  if (!user.active) {
    return { allowed: false, scopeType, reason: 'Inactive operator accounts have no operational scope.' };
  }

  // Always enforce geographic boundary when strict scope is enabled, except pure INSTITUTION ADMIN
  if (!(user.roleCode === 'ADMIN' && scopeType === 'INSTITUTION')) {
    if (!isWithinUserScope(user, entity.locationId, locations, enforceStrictScope)) {
      return {
        allowed: false,
        scopeType,
        reason: `Geographic scope violation: location "${entity.locationId}" lies outside assigned jurisdiction "${user.assignedLocationId}".`,
      };
    }
  }

  if (scopeType === 'INSTITUTION') {
    if (
      entity.organizationUnitId &&
      user.organizationUnitId &&
      entity.organizationUnitId !== user.organizationUnitId
    ) {
      return {
        allowed: false,
        scopeType,
        reason: `Institution scope violation: organization "${entity.organizationUnitId}" does not match "${user.organizationUnitId}".`,
      };
    }
    return { allowed: true, scopeType };
  }

  if (scopeType === 'DEPARTMENT') {
    if (!user.departmentId) {
      return {
        allowed: false,
        scopeType,
        reason: 'Department scope restriction: operator lacks an assigned department.',
      };
    }
    if (entity.departmentId) {
      if (entity.departmentId !== user.departmentId) {
        return {
          allowed: false,
          scopeType,
          reason: `Department scope violation: entity belongs to "${entity.departmentId}", outside user department "${user.departmentId}".`,
        };
      }
      return { allowed: true, scopeType };
    }
    if (entity.createdByUserId && entity.createdByUserId === user.id) {
      return { allowed: true, scopeType };
    }
    return {
      allowed: false,
      scopeType,
      reason: `Department scope restriction: entity lacks department attribution matching "${user.departmentId}".`,
    };
  }

  if (scopeType === 'ORG_UNIT') {
    const userUnit = user.orgUnitId || user.departmentId;
    if (!userUnit) {
      return {
        allowed: false,
        scopeType,
        reason: 'Organizational unit scope restriction: operator lacks an assigned org unit.',
      };
    }
    const targetUnit = entity.orgUnitId || entity.departmentId;
    if (targetUnit) {
      if (targetUnit === userUnit) return { allowed: true, scopeType };
      if (orgUnitParentMap) {
        let cursor: string | null | undefined = targetUnit;
        const visited = new Set<string>();
        while (cursor && !visited.has(cursor)) {
          if (cursor === userUnit) return { allowed: true, scopeType };
          visited.add(cursor);
          cursor = orgUnitParentMap.get(cursor) ?? null;
        }
      }
      return {
        allowed: false,
        scopeType,
        reason: `Org-unit scope violation: "${targetUnit}" lies outside assigned unit "${userUnit}".`,
      };
    }
    if (entity.createdByUserId && entity.createdByUserId === user.id) {
      return { allowed: true, scopeType };
    }
    return {
      allowed: false,
      scopeType,
      reason: `Org-unit scope restriction: entity lacks org unit attribution matching "${userUnit}".`,
    };
  }

  if (scopeType === 'ASSIGNMENT') {
    const assignedIds = user.assignedActivityIds || [];
    const isDirectAssignee = Boolean(entity.assigneeUserId && entity.assigneeUserId === user.id);
    const isCreator = Boolean(entity.createdByUserId && entity.createdByUserId === user.id);
    const isAssignedEntity = Boolean(entity.entityId && assignedIds.includes(entity.entityId));
    const isAssignedActivity = Boolean(entity.activityId && assignedIds.includes(entity.activityId));
    if (isDirectAssignee || isCreator || isAssignedEntity || isAssignedActivity) {
      return { allowed: true, scopeType };
    }
    return {
      allowed: false,
      scopeType,
      reason: `Individual assignment scope violation: item is not assigned to operator "${user.id}".`,
    };
  }

  return { allowed: true, scopeType };
}

export function filterReadableRecords(
  user: UserAccount,
  records: OperationalRecord[],
  locations: LocationUnit[],
  enforceStrictScope = false
): OperationalRecord[] {
  return records.filter(
    (r) =>
      canReadConfidential(user, r.confidentiality) &&
      (r.module !== 'M15' || getRoleProfile(user.roleCode).canAccessM15Confidential) &&
      isWithinUserScope(user, r.locationId, locations, enforceStrictScope)
  );
}

export function filterReadableDocuments(
  user: UserAccount,
  documents: DocumentRecord[],
  locations: LocationUnit[],
  enforceStrictScope = false
): DocumentRecord[] {
  return documents.filter(
    (d) =>
      canReadConfidential(user, d.confidentiality) &&
      isWithinUserScope(user, d.locationId, locations, enforceStrictScope)
  );
}

export function filterReadableIndicators(
  user: UserAccount,
  indicators: IndicatorRecord[],
  locations: LocationUnit[],
  enforceStrictScope = false
): IndicatorRecord[] {
  return indicators.filter((i) => isWithinUserScope(user, i.locationId, locations, enforceStrictScope));
}

export function filterReadablePerformanceIndicators(
  user: UserAccount,
  indicators: PerformanceIndicator[],
  locations: LocationUnit[],
  enforceStrictScope = false
): PerformanceIndicator[] {
  return indicators.filter(
    (i) =>
      (i.module !== 'M15' || getRoleProfile(user.roleCode).canAccessM15Confidential) &&
      isWithinUserScope(user, i.locationId, locations, enforceStrictScope)
  );
}

export function filterReadableReports(
  user: UserAccount,
  reports: Report[],
  locations: LocationUnit[],
  enforceStrictScope = false
): Report[] {
  if (!hasPlanningReportingPermission(user, 'view_reports')) return [];
  return reports.filter(
    (r) =>
      canReadConfidential(user, r.confidentiality) &&
      (r.moduleScope !== 'M15' || getRoleProfile(user.roleCode).canAccessM15Confidential) &&
      isWithinUserScope(user, r.locationId, locations, enforceStrictScope)
  );
}

export function filterReadableO4Reports(
  user: UserAccount,
  o4Reports: O4Report[],
  locations: LocationUnit[],
  enforceStrictScope = false
): O4Report[] {
  if (!hasPlanningReportingPermission(user, 'view_reports')) return [];
  return o4Reports.filter(
    (r) =>
      canReadConfidential(user, r.confidentiality) &&
      isWithinUserScope(user, r.locationId, locations, enforceStrictScope)
  );
}

export function filterReadableCorrectiveActions(
  user: UserAccount,
  actions: CorrectiveAction[],
  locations: LocationUnit[],
  enforceStrictScope = false
): CorrectiveAction[] {
  return actions.filter((a) => isWithinUserScope(user, a.locationId, locations, enforceStrictScope));
}

// ---------- Handler-Level Mutation & Transition Guards (DEF-04) ----------

export interface AuthGuardResult {
  allowed: boolean;
  reason?: string;
}

export function canMutateOperationalRecord(
  user: UserAccount,
  rec: OperationalRecord,
  isNew: boolean,
  existingRec: OperationalRecord | undefined,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (!user.active) {
    return { allowed: false, reason: 'Inactive operator accounts cannot mutate operational records.' };
  }
  if (isReadOnlyAccount(user)) {
    return { allowed: false, reason: `Read-only ${user.proposedRoleCode || 'account'} cannot mutate operational records.` };
  }
  const profile = getRoleProfile(user.roleCode);
  if (isNew ? !profile.canCreateOperational : !profile.canEditOperational) {
    return { allowed: false, reason: `Role ${profile.label} cannot ${isNew ? 'create' : 'edit'} operational records.` };
  }
  if (!canAccessModule(user, rec.module)) {
    return { allowed: false, reason: `Role ${profile.label} is not permitted to access module ${rec.module}.` };
  }
  if (!canReadConfidential(user, rec.confidentiality)) {
    return { allowed: false, reason: 'Confidentiality clearance required for this record tier.' };
  }
  if (!isWithinUserScope(user, rec.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: record location lies outside assigned jurisdiction.' };
  }
  if (!isNew && existingRec) {
    if (!isWithinUserScope(user, existingRec.locationId, locations, enforceStrictScope)) {
      return { allowed: false, reason: 'Geographic scope restriction: existing record lies outside assigned jurisdiction.' };
    }
    if ((existingRec.status === 'APPROVED' || existingRec.status === 'VERIFIED') && !profile.canApprove) {
      return { allowed: false, reason: 'Locked verified/approved operational records cannot be edited without approval authority.' };
    }
  }
  return { allowed: true };
}

export function canDeleteOperationalRecord(
  user: UserAccount,
  rec: OperationalRecord,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (isReadOnlyAccount(user)) {
    return { allowed: false, reason: `Read-only ${user.proposedRoleCode || 'account'} cannot delete operational records.` };
  }
  const profile = getRoleProfile(user.roleCode);
  const canDeleteDraft = rec.status === 'DRAFT' && rec.createdByUserId === user.id;
  if (!profile.canDeleteOperational && !canDeleteDraft) {
    return { allowed: false, reason: `Role ${profile.label} is not permitted to delete non-draft records.` };
  }
  if (!canAccessModule(user, rec.module) || !canReadConfidential(user, rec.confidentiality)) {
    return { allowed: false, reason: 'Module or confidentiality clearance denied for deletion.' };
  }
  if (!isWithinUserScope(user, rec.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: cannot delete records outside assigned jurisdiction.' };
  }
  return { allowed: true };
}

export function canTransitionOperationalRecord(
  user: UserAccount,
  rec: OperationalRecord,
  nextStatus: OperationalRecord['status'],
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  const profile = getRoleProfile(user.roleCode);
  if (!isExplicitTransitionValid('RECORD', rec.status, nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid operational record transition: ${rec.status} -> ${nextStatus}.`,
    };
  }
  if (!canAccessModule(user, rec.module) || !canReadConfidential(user, rec.confidentiality)) {
    return { allowed: false, reason: 'Confidentiality or module clearance denied for status transition.' };
  }
  if (!isWithinUserScope(user, rec.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: cannot transition records outside assigned jurisdiction.' };
  }
  if (nextStatus === 'UNDER_REVIEW') {
    return canVerifyOrApproveEntity(user, rec, 'VERIFY');
  }
  if (nextStatus === 'VERIFIED') {
    return canVerifyOrApproveEntity(user, rec, 'VERIFY');
  }
  if (nextStatus === 'APPROVED') {
    return canVerifyOrApproveEntity(user, rec, 'APPROVE');
  }
  if (nextStatus === 'RETURNED' || nextStatus === 'REJECTED') {
    return canVerifyOrApproveEntity(user, rec, 'REJECT');
  }
  if (nextStatus === 'SUBMITTED' && !profile.canCreateOperational && !profile.canEditOperational) {
    return { allowed: false, reason: `Role ${profile.label} cannot submit operational records.` };
  }
  return { allowed: true };
}

export function canMutateIndicatorRecord(
  user: UserAccount,
  ind: IndicatorRecord,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (isReadOnlyAccount(user)) {
    return { allowed: false, reason: `Read-only ${user.proposedRoleCode || 'account'} cannot modify indicators.` };
  }
  const profile = getRoleProfile(user.roleCode);
  if (!profile.planningReporting.manage_indicators && !profile.canEditOperational) {
    return { allowed: false, reason: `Role ${profile.label} cannot create or update indicators.` };
  }
  if (!canAccessModule(user, ind.module)) {
    return { allowed: false, reason: `Role ${profile.label} lacks access to module ${ind.module}.` };
  }
  if (!isWithinUserScope(user, ind.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: indicator location lies outside assigned jurisdiction.' };
  }
  return { allowed: true };
}

export function canTransitionIndicatorRecord(
  user: UserAccount,
  ind: IndicatorRecord,
  nextStatus: IndicatorRecord['status'],
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (!isExplicitTransitionValid('INDICATOR', ind.status, nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid indicator workflow transition: ${ind.status} -> ${nextStatus}.`,
    };
  }
  if (!canAccessModule(user, ind.module)) {
    return { allowed: false, reason: 'Module clearance denied for indicator transition.' };
  }
  if (!isWithinUserScope(user, ind.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: indicator lies outside assigned jurisdiction.' };
  }
  if (nextStatus === 'UNDER_REVIEW' || nextStatus === 'VERIFIED') return canVerifyOrApproveEntity(user, ind, 'VERIFY');
  if (nextStatus === 'APPROVED') return canVerifyOrApproveEntity(user, ind, 'APPROVE');
  if (nextStatus === 'RETURNED' || nextStatus === 'REJECTED') return canVerifyOrApproveEntity(user, ind, 'REJECT');
  return { allowed: true };
}

export function canMutateDocumentRecord(
  user: UserAccount,
  doc: DocumentRecord,
  isNew: boolean,
  existingDoc: DocumentRecord | undefined,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (isReadOnlyAccount(user)) {
    return { allowed: false, reason: `Read-only ${user.proposedRoleCode || 'account'} cannot create or edit documents.` };
  }
  const profile = getRoleProfile(user.roleCode);
  if (!canReadConfidential(user, doc.confidentiality) || (doc.module === 'M15' && !profile.canAccessM15Confidential)) {
    return { allowed: false, reason: 'Confidentiality clearance denied for this document tier.' };
  }
  if (!isWithinUserScope(user, doc.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: document location lies outside assigned jurisdiction.' };
  }
  if (isNew && !profile.canCreateOperational) {
    return { allowed: false, reason: `Role ${profile.label} cannot create documents.` };
  }
  if (!isNew && existingDoc) {
    if (!isWithinUserScope(user, existingDoc.locationId, locations, enforceStrictScope)) {
      return { allowed: false, reason: 'Geographic scope restriction: existing document lies outside assigned jurisdiction.' };
    }
    if (existingDoc.status !== doc.status) {
      if (!isExplicitTransitionValid('DOCUMENT', existingDoc.status, doc.status)) {
        return {
          allowed: false,
          reason: `Invalid document workflow transition: ${existingDoc.status} -> ${doc.status}.`,
        };
      }
      if (doc.status === 'UNDER_REVIEW') {
        return canVerifyOrApproveEntity(user, existingDoc, 'VERIFY');
      }
      if (doc.status === 'APPROVED') {
        return canVerifyOrApproveEntity(user, existingDoc, 'APPROVE');
      }
      if (doc.status === 'RETURNED' || doc.status === 'REJECTED') {
        return canVerifyOrApproveEntity(user, existingDoc, 'REJECT');
      }
      if (doc.status === 'DISTRIBUTED' && !profile.canDistributeDocs) {
        return { allowed: false, reason: `Role ${profile.label} is not authorized to distribute documents.` };
      }
    } else if (existingDoc.status === 'APPROVED' || existingDoc.status === 'ARCHIVED') {
      return {
        allowed: false,
        reason: `Locked ${existingDoc.status} document cannot be modified in place.`,
      };
    } else if (!profile.canEditOperational) {
      return { allowed: false, reason: `Role ${profile.label} cannot edit documents.` };
    }
  }
  return { allowed: true };
}

export function canDeleteDocumentRecord(
  user: UserAccount,
  doc: DocumentRecord,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  const profile = getRoleProfile(user.roleCode);
  if (!canReadConfidential(user, doc.confidentiality) || (doc.module === 'M15' && !profile.canAccessM15Confidential)) {
    return { allowed: false, reason: 'Confidentiality clearance denied for document deletion.' };
  }
  if (!isWithinUserScope(user, doc.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: cannot delete documents outside assigned jurisdiction.' };
  }
  const canDeleteDraft = doc.status === 'DRAFT' && doc.createdByUserId === user.id;
  if (!profile.canDeleteOperational && !canDeleteDraft) {
    return { allowed: false, reason: `Role ${profile.label} is not authorized to delete this document.` };
  }
  return { allowed: true };
}

export function canDistributeDocumentRecord(
  user: UserAccount,
  doc: DocumentRecord,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  const profile = getRoleProfile(user.roleCode);
  if (!profile.canDistributeDocs) {
    return { allowed: false, reason: `Role ${profile.label} is not authorized to distribute documents.` };
  }
  if (!canReadConfidential(user, doc.confidentiality) || (doc.module === 'M15' && !profile.canAccessM15Confidential)) {
    return { allowed: false, reason: 'Confidentiality clearance denied for document distribution.' };
  }
  if (!isWithinUserScope(user, doc.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: cannot distribute documents outside assigned jurisdiction.' };
  }
  return { allowed: true };
}

export function canMutateTaskRecord(
  user: UserAccount,
  task: TaskRecord,
  isNew: boolean,
  existingTask: TaskRecord | undefined,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (isReadOnlyAccount(user)) {
    return { allowed: false, reason: `Read-only ${user.proposedRoleCode || 'account'} cannot modify tasks.` };
  }
  const profile = getRoleProfile(user.roleCode);
  if (isNew ? !profile.canCreateOperational : !profile.canEditOperational) {
    return { allowed: false, reason: `Role ${profile.label} cannot ${isNew ? 'create' : 'edit'} tasks.` };
  }
  if (!canAccessModule(user, task.module)) {
    return { allowed: false, reason: `Role ${profile.label} lacks access to module ${task.module}.` };
  }
  if (!isWithinUserScope(user, task.locationId, locations, enforceStrictScope)) {
    return { allowed: false, reason: 'Geographic scope restriction: task location lies outside assigned jurisdiction.' };
  }
  if (!isNew && existingTask && existingTask.status !== task.status) {
    return canTransitionTask(user, existingTask, task.status);
  }
  return { allowed: true };
}

export function canMutateStandardizedReport(
  user: UserAccount,
  rep: {
    id: string;
    locationId: string;
    confidentiality: ConfidentialityTier;
    status: ReportLifecycleStatus;
    createdByUserId: string;
  },
  isNew: boolean,
  existingRep:
    | {
        id: string;
        locationId: string;
        confidentiality: ConfidentialityTier;
        status: ReportLifecycleStatus;
        createdByUserId: string;
      }
    | undefined,
  locations: LocationUnit[],
  enforceStrictScope = true
): AuthGuardResult {
  if (isNew || !existingRep) {
    return canPerformReportingAction(
      user,
      'create_report',
      rep.confidentiality,
      rep.locationId,
      locations,
      enforceStrictScope
    );
  }
  if (!isWithinUserScope(user, existingRep.locationId, locations, enforceStrictScope)) {
    return {
      allowed: false,
      reason: 'Geographic scope restriction: existing report lies outside assigned jurisdiction.',
    };
  }
  if (existingRep.status !== rep.status) {
    return canTransitionReportStatus(user, existingRep, rep.status, locations, enforceStrictScope);
  }
  if (existingRep.status === 'APPROVED' || existingRep.status === 'ARCHIVED') {
    return {
      allowed: false,
      reason: 'Locked APPROVED/ARCHIVED standardized reports are immutable; create an authorized revision instead.',
    };
  }
  return canPerformReportingAction(
    user,
    'create_report',
    rep.confidentiality,
    rep.locationId,
    locations,
    enforceStrictScope
  );
}

export function isReadOnlyAccount(
  user: Pick<UserAccount, 'readOnlyMode' | 'proposedRoleCode'>
): boolean {
  return (
    Boolean(user.readOnlyMode) ||
    user.proposedRoleCode === 'AUDITOR' ||
    user.proposedRoleCode === 'READ_ONLY_MGMT'
  );
}



