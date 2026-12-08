import {
  DRAFT_WORKFLOW_POLICY_MANIFEST,
  DRAFT_WORKFLOW_POLICY_V04,
  INSTITUTIONAL_DECISION_REGISTER,
} from '../data/approvedBaseline/referenceRegisters.ts';
import postClosureDraftRaw from '../data/approvedBaseline/postClosureReopeningPolicy.json' with { type: 'json' };
import type {
  ConfidentialityTier,
  DocumentStatus,
  LocationUnit,
  ModuleCode,
  NotificationAlert,
  PlanningLifecycleStatus,
  RecordVerificationStatus,
  ReportLifecycleStatus,
  RoleCode,
  RouteKey,
  TaskStatus,
  UserAccount,
  WorkflowNotificationEventType,
} from '../types/bqqu';

export const ACTIVE_WORKFLOW_DEFINITION_ID = 'BQQU-ACTIVE-WF-SPEC-1.2';
export const ACTIVE_WORKFLOW_VERSION = '1.2.0';

export type WorkflowEntityKind =
  | 'RECORD'
  | 'M15_CASE'
  | 'PLAN'
  | 'STANDARDIZED_REPORT'
  | 'O4_REPORT'
  | 'LEGACY_REPORT'
  | 'DOCUMENT'
  | 'TASK'
  | 'INDICATOR';

export type WorkflowActionName =
  | 'SUBMIT'
  | 'RESUBMIT'
  | 'VALIDATE'
  | 'START_REVIEW'
  | 'VERIFY'
  | 'BUDGET_REVIEW'
  | 'APPROVE'
  | 'RETURN_FOR_CORRECTION'
  | 'REJECT'
  | 'DISTRIBUTE'
  | 'ACTIVATE'
  | 'START_IMPLEMENTATION'
  | 'MONITOR'
  | 'EVALUATE'
  | 'COMPLETE'
  | 'CLOSE'
  | 'ARCHIVE'
  | 'REOPEN_DRAFT';

export type WorkflowSeat =
  | 'CREATOR'
  | 'SUBMITTER'
  | 'REVIEWER'
  | 'APPROVER'
  | 'ADMINISTRATOR';

export interface WorkflowPolicyRegisterEntry {
  id: string;
  policyCode: string;
  name: string;
  version: string;
  status: 'ACTIVE_AUTHORIZED' | 'DRAFT_NOT_ACTIVATED' | 'DRAFT_REQUIRES_INSTITUTIONAL_APPROVAL';
  isActive: boolean;
  productionActivationAllowed: boolean;
  autoApproveAllowed: false;
  authorizationRef: string;
  blockingDecisionIds: string[];
  manifestSha256?: string;
  description: string;
}

export const WORKFLOW_POLICY_REGISTER: WorkflowPolicyRegisterEntry[] = [
  {
    id: ACTIVE_WORKFLOW_DEFINITION_ID,
    policyCode: 'BQQU-ACTIVE-WF-SPEC-1.2',
    name: 'Active Institutional Operational & Planning/Reporting Workflow (Spec v1.2)',
    version: ACTIVE_WORKFLOW_VERSION,
    status: 'ACTIVE_AUTHORIZED',
    isActive: true,
    productionActivationAllowed: true,
    autoApproveAllowed: false,
    authorizationRef: 'Spec v1.2 Canonical Consolidation + Approved 7-Role Seed Baseline',
    blockingDecisionIds: [],
    description:
      'Active workflow state machines across M01–M15 records, 5-tier plans, standardized/O4/legacy reports, documents, tasks, and indicators with strict SoD, period locking, and immutable audit enforcement.',
  },
  {
    id: DRAFT_WORKFLOW_POLICY_V04.workflowDefinitionId,
    policyCode: DRAFT_WORKFLOW_POLICY_V04.workflowDefinitionId,
    name: 'Proposed 5-Tier BPR Approval Chain (Draft v0.4)',
    version: DRAFT_WORKFLOW_POLICY_V04.configVersion,
    status: 'DRAFT_NOT_ACTIVATED',
    isActive: false,
    productionActivationAllowed: false,
    autoApproveAllowed: false,
    authorizationRef: 'UNCONFIRMED — Blocked pending DEC-005, DEC-007, DEC-009, DEC-010, DEC-011',
    blockingDecisionIds: INSTITUTIONAL_DECISION_REGISTER.filter(
      (d) => d.status !== 'APPROVED'
    ).map((d) => d.decision_id),
    manifestSha256: DRAFT_WORKFLOW_POLICY_MANIFEST.sha256,
    description:
      'Conceptual 5-tier workflow draft referencing proposed BPR roles (EXPERT, TEAM_LEADER, DEPARTMENT_HEAD, PLANNING_OFFICER, ME_OFFICER, DIRECTORATE_HEAD). Retained strictly inactive until formal institutional authorization.',
  },
  {
    id: postClosureDraftRaw.policyId,
    policyCode: postClosureDraftRaw.policyId,
    name: 'Proposed Post-Closure Reopening Procedure (Draft v0.1)',
    version: postClosureDraftRaw.policyVersion,
    status: 'DRAFT_REQUIRES_INSTITUTIONAL_APPROVAL',
    isActive: false,
    productionActivationAllowed: false,
    autoApproveAllowed: false,
    authorizationRef: 'UNCONFIRMED — Pending official appeal body, 10+5 day window & finance co-sign rules',
    blockingDecisionIds: ['DEC-005', 'DEC-009', 'DEC-010', 'DEC-011'],
    description:
      'Post-closure reopening draft specification. Direct unlock of APPROVED/CLOSED records remains strictly prohibited; authorized corrections branch versioned revisions.',
  },
];

export interface InstitutionalWorkflowAuthorizationEntry {
  ruleId: string;
  workflowDomain: string;
  activeRule: string;
  authorityStatus: 'AUTHORIZED_SPEC_V12' | 'DRAFT_NOT_ACTIVATED';
  sourceReference: string;
  openDecisionRef: string | null;
}

export const INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER: InstitutionalWorkflowAuthorizationEntry[] = [
  {
    ruleId: 'AUTH-WF-01',
    workflowDomain: 'Verified 7-Role Transition Authority',
    activeRule:
      'Creator/Submitter (EXTENSION_OFFICER, STOREKEEPER), Reviewer (SUPERVISOR, ENGINEER), Final Approver (SUPERVISOR, CASE_OFFICER [M15], HR_MANAGER [HR], ADMIN).',
    authorityStatus: 'AUTHORIZED_SPEC_V12',
    sourceReference: 'Spec v1.2 + permissions.ts ROLE_PERMISSION_MATRIX',
    openDecisionRef: null,
  },
  {
    ruleId: 'AUTH-WF-02',
    workflowDomain: 'Segregation of Duties (SoD)',
    activeRule:
      'creator !== reviewer/approver across all entities; submitter cannot approve own submission; delegation never overrides SoD.',
    authorityStatus: 'AUTHORIZED_SPEC_V12',
    sourceReference: 'Spec v1.2 DEF-04 + Phase 2–6 Enforcement',
    openDecisionRef: null,
  },
  {
    ruleId: 'AUTH-WF-03',
    workflowDomain: 'Closed Period & Immutable Lock',
    activeRule:
      'APPROVED/ARCHIVED/COMPLETED/CLOSED records are immutable; closed fiscal periods block non-Admin saves without explicit Admin override reason.',
    authorityStatus: 'AUTHORIZED_SPEC_V12',
    sourceReference: 'Spec v1.2 + Phase 3 Calendar & Phase 6 Reporting',
    openDecisionRef: null,
  },
  {
    ruleId: 'AUTH-WF-04',
    workflowDomain: 'Bounded Admin Delegation',
    activeRule:
      'Time-bounded, reason-backed, scope-constrained delegations may only be granted and revoked by ADMIN; strictly inherit SoD.',
    authorityStatus: 'AUTHORIZED_SPEC_V12',
    sourceReference: 'Phase 7 Governance Mandate (Admin-authorized bounded delegation)',
    openDecisionRef: null,
  },
  {
    ruleId: 'AUTH-WF-05',
    workflowDomain: 'No Silent Deadline Auto-Approval',
    activeRule:
      'Overdue deadlines raise SLA alerts and allow explicit manual escalation, but NEVER auto-approve records or bypass verification.',
    authorityStatus: 'AUTHORIZED_SPEC_V12',
    sourceReference: 'Phase 7 Governance Rule + v0.4 & Reopening Draft Core Rule',
    openDecisionRef: null,
  },
  {
    ruleId: 'AUTH-WF-06',
    workflowDomain: '5-Tier BPR Organizational Roles (v0.4)',
    activeRule:
      'EXPERT, TEAM_LEADER, DEPARTMENT_HEAD, PLANNING_OFFICER, ME_OFFICER, DIRECTORATE_HEAD remain inactive non-executable draft roles.',
    authorityStatus: 'DRAFT_NOT_ACTIVATED',
    sourceReference: 'workflowPolicyDraft.v0.4.json',
    openDecisionRef: 'DEC-005, DEC-007, DEC-009, DEC-010, DEC-011',
  },
  {
    ruleId: 'AUTH-WF-07',
    workflowDomain: 'Post-Closure Multi-Tier Reopening & Appeal Board (v0.1)',
    activeRule:
      '10+5 business day window, finance co-signature, and formal appeal body remain inactive until Bureau sign-off.',
    authorityStatus: 'DRAFT_NOT_ACTIVATED',
    sourceReference: 'postClosureReopeningPolicy.json',
    openDecisionRef: 'DEC-009, DEC-010, DEC-011',
  },
];

// ---------- Canonical Explicit State-Transition Tables ----------

export const VALID_RECORD_TRANSITIONS: Record<RecordVerificationStatus, RecordVerificationStatus[]> = {
  DRAFT: ['SUBMITTED'],
  SUBMITTED: ['UNDER_REVIEW', 'VERIFIED', 'APPROVED', 'RETURNED', 'REJECTED'],
  UNDER_REVIEW: ['VERIFIED', 'APPROVED', 'RETURNED', 'REJECTED'],
  VERIFIED: ['APPROVED', 'RETURNED', 'REJECTED'],
  RETURNED: ['DRAFT', 'SUBMITTED'],
  REJECTED: ['DRAFT'],
  APPROVED: [],
};

export const VALID_INDICATOR_TRANSITIONS: Record<RecordVerificationStatus, RecordVerificationStatus[]> = {
  DRAFT: ['SUBMITTED'],
  SUBMITTED: ['UNDER_REVIEW', 'VERIFIED', 'APPROVED', 'RETURNED', 'REJECTED'],
  UNDER_REVIEW: ['VERIFIED', 'APPROVED', 'RETURNED', 'REJECTED'],
  VERIFIED: ['APPROVED', 'RETURNED', 'REJECTED'],
  RETURNED: ['DRAFT', 'SUBMITTED'],
  REJECTED: ['DRAFT'],
  APPROVED: [],
};

export const VALID_TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  OPEN: ['IN_PROGRESS', 'SUBMITTED'],
  IN_PROGRESS: ['SUBMITTED', 'OPEN'],
  SUBMITTED: ['APPROVED', 'RETURNED'],
  RETURNED: ['IN_PROGRESS', 'SUBMITTED', 'OPEN'],
  APPROVED: ['COMPLETED'],
  COMPLETED: [],
};

export const VALID_DOCUMENT_TRANSITIONS: Record<DocumentStatus, DocumentStatus[]> = {
  DRAFT: ['SAVED', 'SUBMITTED', 'ARCHIVED'],
  SAVED: ['SUBMITTED', 'DRAFT', 'ARCHIVED'],
  SUBMITTED: ['UNDER_REVIEW', 'APPROVED', 'RETURNED', 'REJECTED'],
  UNDER_REVIEW: ['APPROVED', 'RETURNED', 'REJECTED'],
  RETURNED: ['DRAFT', 'SAVED', 'SUBMITTED'],
  REJECTED: ['DRAFT'],
  APPROVED: ['DISTRIBUTED', 'ARCHIVED'],
  DISTRIBUTED: ['ARCHIVED'],
  ARCHIVED: [],
};

export const VALID_PLAN_TRANSITIONS: Record<PlanningLifecycleStatus, PlanningLifecycleStatus[]> = {
  DRAFT: ['VALIDATED', 'DEPARTMENT_REVIEW', 'ARCHIVED'],
  VALIDATED: ['DEPARTMENT_REVIEW', 'SUPERVISOR_REVIEW', 'DRAFT'],
  DEPARTMENT_REVIEW: ['SUPERVISOR_REVIEW', 'BUDGET_REVIEW', 'RETURNED_FOR_REVISION'],
  SUPERVISOR_REVIEW: ['BUDGET_REVIEW', 'APPROVED', 'RETURNED_FOR_REVISION'],
  BUDGET_REVIEW: ['APPROVED', 'RETURNED_FOR_REVISION'],
  RETURNED_FOR_REVISION: ['DRAFT', 'VALIDATED', 'DEPARTMENT_REVIEW'],
  APPROVED: ['ACTIVE', 'RETURNED_FOR_REVISION', 'ARCHIVED'],
  ACTIVE: ['IN_IMPLEMENTATION', 'MONITORING'],
  IN_IMPLEMENTATION: ['MONITORING', 'EVALUATED'],
  MONITORING: ['EVALUATED', 'IN_IMPLEMENTATION'],
  EVALUATED: ['CLOSED', 'ARCHIVED'],
  CLOSED: ['ARCHIVED'],
  ARCHIVED: [],
};

export const VALID_REPORT_TRANSITIONS: Record<ReportLifecycleStatus, ReportLifecycleStatus[]> = {
  DRAFT: ['INCOMPLETE_DRAFT', 'VALIDATED', 'SUBMITTED', 'ARCHIVED'],
  INCOMPLETE_DRAFT: ['DRAFT', 'VALIDATED', 'SUBMITTED'],
  VALIDATED: ['SUBMITTED', 'DRAFT'],
  SUBMITTED: ['UNDER_REVIEW', 'VERIFIED', 'RETURNED_FOR_CORRECTION'],
  UNDER_REVIEW: ['VERIFIED', 'APPROVED', 'RETURNED_FOR_CORRECTION'],
  RETURNED_FOR_CORRECTION: ['DRAFT', 'VALIDATED', 'SUBMITTED'],
  VERIFIED: ['APPROVED', 'RETURNED_FOR_CORRECTION'],
  APPROVED: ['ARCHIVED'],
  ARCHIVED: [],
};

export type M15CaseStage = 'INTAKE' | 'ASSIGNED' | 'INVESTIGATION' | 'RESOLVED' | 'CLOSED';

export const VALID_M15_STAGE_TRANSITIONS: Record<M15CaseStage, M15CaseStage[]> = {
  INTAKE: ['ASSIGNED', 'INVESTIGATION'],
  ASSIGNED: ['INVESTIGATION', 'INTAKE'],
  INVESTIGATION: ['RESOLVED', 'ASSIGNED'],
  RESOLVED: ['CLOSED', 'INVESTIGATION'],
  CLOSED: [],
};

export interface WorkflowInventoryItem {
  workflowId: string;
  name: string;
  entityKind: WorkflowEntityKind | 'GEO_IMPORT' | 'CORRECTIVE_ACTION' | 'O4_TEMPLATE';
  initialState: string;
  terminalStates: string[];
  transitionMap: Record<string, string[]>;
  sodRequired: boolean;
  mandatoryJustificationStates: string[];
  policyDefinitionId: string;
}

export const CANONICAL_WORKFLOW_INVENTORY: WorkflowInventoryItem[] = [
  {
    workflowId: 'WF-01',
    name: 'Operational Field & Store Records (M01–M13)',
    entityKind: 'RECORD',
    initialState: 'DRAFT',
    terminalStates: ['APPROVED'],
    transitionMap: VALID_RECORD_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED', 'REJECTED'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-02',
    name: 'M15 Confidential Safeguard & Grievance Cases',
    entityKind: 'M15_CASE',
    initialState: 'INTAKE',
    terminalStates: ['CLOSED'],
    transitionMap: VALID_M15_STAGE_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED', 'REJECTED'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-03',
    name: 'M14 Performance & M&E Indicators',
    entityKind: 'INDICATOR',
    initialState: 'DRAFT',
    terminalStates: ['APPROVED'],
    transitionMap: VALID_INDICATOR_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED', 'REJECTED'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-04',
    name: 'Operational Work Tasks & Assignments',
    entityKind: 'TASK',
    initialState: 'OPEN',
    terminalStates: ['COMPLETED'],
    transitionMap: VALID_TASK_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-05',
    name: 'Controlled Documents & Official Dossiers',
    entityKind: 'DOCUMENT',
    initialState: 'DRAFT',
    terminalStates: ['ARCHIVED'],
    transitionMap: VALID_DOCUMENT_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED', 'REJECTED'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-06',
    name: 'Controlled Geographic Dataset Import & Rollback',
    entityKind: 'GEO_IMPORT',
    initialState: 'STAGED',
    terminalStates: ['COMMITTED', 'ROLLED_BACK'],
    transitionMap: {
      STAGED: ['VALIDATED'],
      VALIDATED: ['COMMITTED'],
      COMMITTED: ['ROLLED_BACK'],
      ROLLED_BACK: [],
    },
    sodRequired: false,
    mandatoryJustificationStates: ['ROLLED_BACK'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-07',
    name: 'Five-Tier Multi-Horizon Planning Lifecycle',
    entityKind: 'PLAN',
    initialState: 'DRAFT',
    terminalStates: ['ARCHIVED'],
    transitionMap: VALID_PLAN_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED_FOR_REVISION'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-08',
    name: 'Corrective Action Follow-Up Lifecycle',
    entityKind: 'CORRECTIVE_ACTION',
    initialState: 'OPEN',
    terminalStates: ['CLOSED'],
    transitionMap: {
      OPEN: ['IN_PROGRESS'],
      IN_PROGRESS: ['IMPLEMENTED', 'OPEN'],
      IMPLEMENTED: ['VERIFIED', 'IN_PROGRESS'],
      VERIFIED: ['CLOSED', 'IN_PROGRESS'],
      CLOSED: [],
    },
    sodRequired: true,
    mandatoryJustificationStates: ['IN_PROGRESS'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-09',
    name: 'Standardized, Institutional & O4 Reporting Lifecycle',
    entityKind: 'STANDARDIZED_REPORT',
    initialState: 'DRAFT',
    terminalStates: ['ARCHIVED'],
    transitionMap: VALID_REPORT_TRANSITIONS,
    sodRequired: true,
    mandatoryJustificationStates: ['RETURNED_FOR_CORRECTION'],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
  {
    workflowId: 'WF-10',
    name: 'O4 Dynamic Template Versioning',
    entityKind: 'O4_TEMPLATE',
    initialState: 'DRAFT',
    terminalStates: ['RETIRED'],
    transitionMap: {
      DRAFT: ['PUBLISHED'],
      PUBLISHED: ['RETIRED'],
      RETIRED: [],
    },
    sodRequired: false,
    mandatoryJustificationStates: [],
    policyDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
  },
];

// ---------- Separation-of-Duties (SoD) Matrix ----------

export interface SodRoleSeatCapability {
  roleCode: RoleCode;
  roleLabel: string;
  seats: Record<WorkflowSeat, boolean>;
  confidentialityClearance: string;
  constraints: string;
}

export const WORKFLOW_SOD_MATRIX: SodRoleSeatCapability[] = [
  {
    roleCode: 'EXTENSION_OFFICER',
    roleLabel: 'Development Agent (DA)',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: false,
      APPROVER: false,
      ADMINISTRATOR: false,
    },
    confidentialityClearance: 'Public & Operational within Woreda/Kebele scope; zero M15/HR',
    constraints: 'Cannot verify, review, approve, reject, or return any submission.',
  },
  {
    roleCode: 'STOREKEEPER',
    roleLabel: 'Input Storekeeper',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: false,
      APPROVER: false,
      ADMINISTRATOR: false,
    },
    confidentialityClearance: 'M04, M10, M11, M14 within assigned store jurisdiction',
    constraints: 'Cannot approve stock adjustments or reports.',
  },
  {
    roleCode: 'ENGINEER',
    roleLabel: 'Irrigation & Civil Engineer',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: true,
      APPROVER: false,
      ADMINISTRATOR: false,
    },
    confidentialityClearance: 'M02, M05–M08, M14 within scope',
    constraints: 'Can technically verify/return peer submissions; cannot grant final APPROVAL or review own items.',
  },
  {
    roleCode: 'SUPERVISOR',
    roleLabel: 'Woreda / Zone Supervisor',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: true,
      APPROVER: true,
      ADMINISTRATOR: false,
    },
    confidentialityClearance: 'M01–M14 within assigned Zone/Woreda scope; zero M15/HR',
    constraints: 'Blocked by SoD from verifying/approving/returning own authored records, plans, or reports.',
  },
  {
    roleCode: 'CASE_OFFICER',
    roleLabel: 'Safeguard & Case Officer',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: true,
      APPROVER: true,
      ADMINISTRATOR: false,
    },
    confidentialityClearance: 'M15 Confidential Grievance + M01, M13, M14 within scope',
    constraints: 'Exclusive non-Admin M15 handler; blocked by SoD from approving/reviewing own submissions.',
  },
  {
    roleCode: 'HR_MANAGER',
    roleLabel: 'HR & Staffing Manager',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: true,
      APPROVER: true,
      ADMINISTRATOR: false,
    },
    confidentialityClearance: 'CONFIDENTIAL_HR + M03, M14 within scope',
    constraints: 'Cannot access M15; blocked by SoD from approving own HR directives or reports.',
  },
  {
    roleCode: 'ADMIN',
    roleLabel: 'Institutional System Admin',
    seats: {
      CREATOR: true,
      SUBMITTER: true,
      REVIEWER: true,
      APPROVER: true,
      ADMINISTRATOR: true,
    },
    confidentialityClearance: 'Full institutional authority including Audit, Users, Delegations & Closed-Period Override',
    constraints: 'Still blocked by SoD from verifying or approving own authored items.',
  },
];

// ---------- Bounded Delegation Types & Guards ----------

export interface WorkflowDelegationRecord {
  id: string;
  delegatorUserId: string;
  delegatorName?: string;
  delegateUserId: string;
  delegateName?: string;
  delegateRoleCode: RoleCode;
  scopeType: 'INSTITUTION' | 'DEPARTMENT' | 'ORG_UNIT' | 'GEOGRAPHIC' | 'ASSIGNMENT';
  scopeLocationId: string;
  scopeDepartmentId?: string | null;
  reason: string;
  effectiveFrom: number;
  effectiveTo: number;
  authorizedByAdminId: string;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  createdAt: number;
  revokedAt?: number | null;
  revokeReason?: string | null;
}

export interface WorkflowEscalationRecord {
  id: string;
  entityType: string;
  entityId: string;
  entityRevision: number;
  workflowDefinitionId: string;
  escalatedByUserId: string;
  escalatedByName?: string;
  escalatedToRole: RoleCode;
  reason: string;
  overdueDays: number;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  createdAt: number;
  resolvedAt?: number | null;
}

export function isDelegationEffectiveAt(
  delegation: Pick<WorkflowDelegationRecord, 'status' | 'effectiveFrom' | 'effectiveTo' | 'revokedAt'>,
  atMs: number = Date.now()
): boolean {
  if (delegation.status !== 'ACTIVE' || delegation.revokedAt) return false;
  if (atMs < delegation.effectiveFrom || atMs > delegation.effectiveTo) return false;
  return true;
}

export function validateDelegationCreation(input: {
  actor: UserAccount;
  delegator: UserAccount | undefined;
  delegate: UserAccount | undefined;
  effectiveFrom: number;
  effectiveTo: number;
  reason: string;
  scopeLocationId: string;
}): { allowed: boolean; reason?: string } {
  if (!input.actor.active || input.actor.roleCode !== 'ADMIN') {
    return {
      allowed: false,
      reason: 'Workflow delegation strictly requires explicit ADMIN institutional authorization.',
    };
  }
  if (!input.delegator || !input.delegator.active) {
    return { allowed: false, reason: 'Delegator account must exist and be active.' };
  }
  if (!input.delegate || !input.delegate.active) {
    return { allowed: false, reason: 'Delegate account must exist and be active.' };
  }
  if (input.delegator.id === input.delegate.id) {
    return { allowed: false, reason: 'An operator cannot delegate authority to themselves.' };
  }
  if (!input.reason || input.reason.trim().length < 5) {
    return {
      allowed: false,
      reason: 'Provide a clear institutional justification (at least 5 characters) for bounded delegation.',
    };
  }
  if (!Number.isFinite(input.effectiveFrom) || !Number.isFinite(input.effectiveTo) || input.effectiveTo <= input.effectiveFrom) {
    return { allowed: false, reason: 'Delegation effective window must have effectiveTo strictly after effectiveFrom.' };
  }
  if (!input.scopeLocationId?.trim()) {
    return { allowed: false, reason: 'Delegation scopeLocationId is required.' };
  }
  return { allowed: true };
}

// ---------- Canonical Transition Validator & Evaluator ----------

export function requiresJustificationForTargetStatus(targetStatus: string): boolean {
  return (
    targetStatus === 'RETURNED' ||
    targetStatus === 'RETURNED_FOR_CORRECTION' ||
    targetStatus === 'RETURNED_FOR_REVISION' ||
    targetStatus === 'REJECTED'
  );
}

export function classifyWorkflowActionName(fromStatus: string, toStatus: string): WorkflowActionName {
  if (toStatus === 'SUBMITTED') {
    return fromStatus === 'RETURNED' || fromStatus === 'RETURNED_FOR_CORRECTION' || fromStatus === 'RETURNED_FOR_REVISION'
      ? 'RESUBMIT'
      : 'SUBMIT';
  }
  if (toStatus === 'VALIDATED') return 'VALIDATE';
  if (toStatus === 'UNDER_REVIEW' || toStatus === 'DEPARTMENT_REVIEW' || toStatus === 'SUPERVISOR_REVIEW') {
    return 'START_REVIEW';
  }
  if (toStatus === 'BUDGET_REVIEW') return 'BUDGET_REVIEW';
  if (toStatus === 'VERIFIED') return 'VERIFY';
  if (toStatus === 'APPROVED') return 'APPROVE';
  if (toStatus === 'RETURNED' || toStatus === 'RETURNED_FOR_CORRECTION' || toStatus === 'RETURNED_FOR_REVISION') {
    return 'RETURN_FOR_CORRECTION';
  }
  if (toStatus === 'REJECTED') return 'REJECT';
  if (toStatus === 'DISTRIBUTED') return 'DISTRIBUTE';
  if (toStatus === 'ACTIVE') return 'ACTIVATE';
  if (toStatus === 'IN_IMPLEMENTATION') return 'START_IMPLEMENTATION';
  if (toStatus === 'MONITORING') return 'MONITOR';
  if (toStatus === 'EVALUATED') return 'EVALUATE';
  if (toStatus === 'COMPLETED') return 'COMPLETE';
  if (toStatus === 'CLOSED') return 'CLOSE';
  if (toStatus === 'ARCHIVED') return 'ARCHIVE';
  return 'REOPEN_DRAFT';
}

export function isExplicitTransitionValid(
  entityKind: WorkflowEntityKind,
  fromStatus: string,
  toStatus: string
): boolean {
  if (fromStatus === toStatus) return false;
  switch (entityKind) {
    case 'RECORD':
      return (VALID_RECORD_TRANSITIONS[fromStatus as RecordVerificationStatus] || []).includes(
        toStatus as RecordVerificationStatus
      );
    case 'INDICATOR':
      return (VALID_INDICATOR_TRANSITIONS[fromStatus as RecordVerificationStatus] || []).includes(
        toStatus as RecordVerificationStatus
      );
    case 'TASK':
      return (VALID_TASK_TRANSITIONS[fromStatus as TaskStatus] || []).includes(toStatus as TaskStatus);
    case 'DOCUMENT':
      return (VALID_DOCUMENT_TRANSITIONS[fromStatus as DocumentStatus] || []).includes(
        toStatus as DocumentStatus
      );
    case 'PLAN':
      return (VALID_PLAN_TRANSITIONS[fromStatus as PlanningLifecycleStatus] || []).includes(
        toStatus as PlanningLifecycleStatus
      );
    case 'STANDARDIZED_REPORT':
    case 'O4_REPORT':
    case 'LEGACY_REPORT':
      return (VALID_REPORT_TRANSITIONS[fromStatus as ReportLifecycleStatus] || []).includes(
        toStatus as ReportLifecycleStatus
      );
    case 'M15_CASE':
      return (VALID_M15_STAGE_TRANSITIONS[fromStatus as M15CaseStage] || []).includes(
        toStatus as M15CaseStage
      );
    default:
      return false;
  }
}

export interface WorkflowSodSubject {
  createdByUserId: string;
  submittedByUserId?: string;
  verifiedByUserId?: string;
  approvedByUserId?: string;
}

export function evaluateSegregationOfDuties(
  actor: UserAccount,
  subject: WorkflowSodSubject,
  actionType: 'VERIFY' | 'APPROVE' | 'RETURN' | 'REJECT',
  options?: {
    delegation?: WorkflowDelegationRecord;
    enforceDistinctReviewerApprover?: boolean;
  }
): { allowed: boolean; reason?: string } {
  // Rule 1: Author cannot review, verify, approve, return, or reject their own work
  if (subject.createdByUserId === actor.id) {
    return {
      allowed: false,
      reason: `Segregation of Duties: The author (${actor.id}) cannot ${actionType.toLowerCase()} their own submission.`,
    };
  }
  // Rule 2: Explicit submitter cannot review/approve/reject their own submission
  if (subject.submittedByUserId && subject.submittedByUserId === actor.id) {
    return {
      allowed: false,
      reason: `Segregation of Duties: The submitter (${actor.id}) cannot ${actionType.toLowerCase()} their own submission.`,
    };
  }
  // Rule 3: Active delegation NEVER bypasses creator/submitter SoD for either delegator or delegate
  if (options?.delegation) {
    if (
      subject.createdByUserId === options.delegation.delegatorUserId ||
      subject.submittedByUserId === options.delegation.delegatorUserId
    ) {
      return {
        allowed: false,
        reason: `Segregation of Duties: Delegation "${options.delegation.id}" cannot be used to ${actionType.toLowerCase()} an item authored or submitted by the delegator.`,
      };
    }
  }
  // Rule 4: Optional strict two-tier separation (when explicitly required by policy/financial co-sign)
  if (
    options?.enforceDistinctReviewerApprover &&
    actionType === 'APPROVE' &&
    subject.verifiedByUserId &&
    subject.verifiedByUserId === actor.id
  ) {
    return {
      allowed: false,
      reason: `Segregation of Duties: Strict dual-control requires final approval by a different officer than verifier (${actor.id}).`,
    };
  }
  return { allowed: true };
}

export interface WorkflowNotificationParams {
  actor: UserAccount;
  entityKind: WorkflowEntityKind | 'M15_CASE';
  entityId: string;
  entityCode: string;
  entityTitle: string;
  module?: ModuleCode | 'ALL';
  confidentiality: ConfidentialityTier;
  fromStatus: string;
  toStatus: string;
  comment?: string;
  targetRoute?: RouteKey;
  overdueDays?: number;
}

export function buildWorkflowNotificationPayload(
  params: WorkflowNotificationParams
): NotificationAlert | null {
  const conf = params.module === 'M15' ? 'CONFIDENTIAL_M15' : params.confidentiality;
  const action = classifyWorkflowActionName(params.fromStatus, params.toStatus);
  const ts = Date.now();

  let eventType: WorkflowNotificationEventType | null = null;
  let severity: NotificationAlert['severity'] = 'INFO';
  let requiredRoles: RoleCode[] = ['SUPERVISOR', 'ADMIN'];
  let titlePrefix = 'Workflow Update';

  if (action === 'SUBMIT') {
    eventType = 'WORKFLOW_SUBMITTED';
    titlePrefix = 'Submission Awaiting Review';
    requiredRoles = ['SUPERVISOR', 'ENGINEER', 'ADMIN'];
  } else if (action === 'RESUBMIT') {
    eventType = 'WORKFLOW_RESUBMITTED';
    titlePrefix = 'Corrected Item Resubmitted';
    requiredRoles = ['SUPERVISOR', 'ENGINEER', 'ADMIN'];
  } else if (action === 'RETURN_FOR_CORRECTION') {
    eventType = 'WORKFLOW_RETURNED';
    severity = 'WARNING';
    titlePrefix = 'Returned for Correction';
    requiredRoles = ['EXTENSION_OFFICER', 'STOREKEEPER', 'SUPERVISOR', 'ENGINEER', 'ADMIN'];
  } else if (action === 'APPROVE') {
    eventType = 'WORKFLOW_APPROVED';
    titlePrefix = 'Workflow Item Approved';
    requiredRoles = ['EXTENSION_OFFICER', 'STOREKEEPER', 'SUPERVISOR', 'ENGINEER', 'ADMIN'];
  } else if (action === 'REJECT') {
    eventType = 'WORKFLOW_REJECTED';
    severity = 'CRITICAL';
    titlePrefix = 'Workflow Submission Rejected';
    requiredRoles = ['EXTENSION_OFFICER', 'STOREKEEPER', 'SUPERVISOR', 'ENGINEER', 'ADMIN'];
  } else if (action === 'VERIFY' || action === 'START_REVIEW' || action === 'BUDGET_REVIEW') {
    eventType = 'WORKFLOW_ASSIGNED';
    titlePrefix = 'Ready for Final Approval';
    requiredRoles = ['SUPERVISOR', 'ADMIN'];
  } else {
    return null;
  }

  // Strictly isolate M15 & HR confidential notifications so titles/summaries NEVER leak
  if (conf === 'CONFIDENTIAL_M15') {
    requiredRoles = ['CASE_OFFICER', 'ADMIN'];
  } else if (conf === 'CONFIDENTIAL_HR') {
    requiredRoles = ['HR_MANAGER', 'ADMIN'];
  }

  const safeTitle =
    conf === 'CONFIDENTIAL_M15'
      ? `${titlePrefix}: Confidential M15 Case ${params.entityCode}`
      : conf === 'CONFIDENTIAL_HR'
        ? `${titlePrefix}: Protected HR Item ${params.entityCode}`
        : `${titlePrefix}: ${params.entityCode}`;

  const safeMessage =
    conf === 'CONFIDENTIAL_M15'
      ? `${params.entityCode} transitioned ${params.fromStatus} -> ${params.toStatus} by ${params.actor.name}. Open M15 Safeguards / Approvals to inspect.`
      : conf === 'CONFIDENTIAL_HR'
        ? `${params.entityCode} transitioned ${params.fromStatus} -> ${params.toStatus} by ${params.actor.name}. Open HR / Approvals to inspect.`
        : `${params.entityTitle} (${params.entityCode}) moved ${params.fromStatus} -> ${params.toStatus} by ${params.actor.name}.${params.comment ? ` Note: ${params.comment}` : ''}`;

  return {
    id: `ntf-wf-${ts}-${Math.random().toString(36).slice(2, 7)}`,
    title: safeTitle,
    message: safeMessage,
    severity,
    category: 'APPROVAL',
    eventType,
    targetRoute: params.targetRoute || 'approvals',
    targetEntityId: params.entityId,
    requiredRoles,
    confidentiality: conf,
    actorUserId: params.actor.id,
    workflowVersion: ACTIVE_WORKFLOW_VERSION,
    createdAt: ts,
  };
}

export function buildEscalationNotificationPayload(input: {
  actor: UserAccount;
  entityId: string;
  entityCode: string;
  entityTitle: string;
  confidentiality: ConfidentialityTier;
  module?: ModuleCode | 'ALL';
  escalatedToRole: RoleCode;
  overdueDays: number;
  reason: string;
}): NotificationAlert {
  const conf = input.module === 'M15' ? 'CONFIDENTIAL_M15' : input.confidentiality;
  const requiredRoles: RoleCode[] =
    conf === 'CONFIDENTIAL_M15'
      ? ['CASE_OFFICER', 'ADMIN']
      : conf === 'CONFIDENTIAL_HR'
        ? ['HR_MANAGER', 'ADMIN']
        : Array.from(new Set<RoleCode>([input.escalatedToRole, 'ADMIN']));

  return {
    id: `ntf-esc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title:
      conf === 'CONFIDENTIAL_M15'
        ? `Overdue Escalation: M15 Case ${input.entityCode}`
        : `Overdue Escalation (${input.overdueDays}d): ${input.entityCode}`,
    message:
      conf === 'CONFIDENTIAL_M15'
        ? `${input.entityCode} escalated to ${input.escalatedToRole} by ${input.actor.name} (manual review required; no auto-approval).`
        : `${input.entityTitle} (${input.entityCode}) escalated to ${input.escalatedToRole} by ${input.actor.name}. Reason: ${input.reason}. (Note: deadlines never auto-approve.)`,
    severity: input.overdueDays >= 5 ? 'CRITICAL' : 'WARNING',
    category: 'DEADLINE',
    eventType: 'WORKFLOW_ESCALATED',
    targetRoute: 'approvals',
    targetEntityId: input.entityId,
    requiredRoles,
    confidentiality: conf,
    actorUserId: input.actor.id,
    workflowVersion: ACTIVE_WORKFLOW_VERSION,
    createdAt: Date.now(),
  };
}

export function computeWorkflowOverdueDays(
  updatedAt: number,
  status: string,
  slaDays = 3,
  nowMs: number = Date.now()
): { isPendingReview: boolean; overdueDays: number; isOverdue: boolean } {
  const pendingSet = new Set([
    'SUBMITTED',
    'UNDER_REVIEW',
    'VERIFIED',
    'DEPARTMENT_REVIEW',
    'SUPERVISOR_REVIEW',
    'BUDGET_REVIEW',
  ]);
  if (!pendingSet.has(status)) {
    return { isPendingReview: false, overdueDays: 0, isOverdue: false };
  }
  const elapsedDays = Math.floor((nowMs - updatedAt) / (24 * 60 * 60 * 1000));
  const overdueDays = Math.max(0, elapsedDays - slaDays);
  return {
    isPendingReview: true,
    overdueDays,
    isOverdue: overdueDays > 0,
  };
}

export function assertPolicyActivationAllowed(): { allowed: false; code: 'POLICY_ACTIVATION_BLOCKED'; message: string } {
  return {
    allowed: false,
    code: 'POLICY_ACTIVATION_BLOCKED',
    message:
      'Activation of draft workflow policy v0.4 or post-closure reopening draft v0.1 is blocked until DEC-001 through DEC-011 institutional decisions are formally approved with signed authorization evidence.',
  };
}
