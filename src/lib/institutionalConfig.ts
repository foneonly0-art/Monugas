import type {
  OrganizationConfig,
  RoleCode,
} from '../types/bqqu';
import {
  DRAFT_WORKFLOW_POLICY_MANIFEST,
  DRAFT_WORKFLOW_POLICY_V04,
  INSTITUTIONAL_DECISION_REGISTER,
  type InstitutionalDecisionEntry,
} from '../data/approvedBaseline/referenceRegisters.ts';

export type ScopeType =
  | 'INSTITUTION'
  | 'DEPARTMENT'
  | 'ORG_UNIT'
  | 'GEOGRAPHIC'
  | 'ASSIGNMENT';

export type OrgUnitType =
  | 'INSTITUTION'
  | 'DIRECTORATE'
  | 'DEPARTMENT'
  | 'TEAM'
  | 'SECTION'
  | 'ORG_UNIT';

export type OrgAuthorityStatus =
  | 'APPROVED_SOURCE_BASELINE'
  | 'PROVISIONAL_PENDING_DEC_007'
  | 'ADMIN_CONFIGURED';

export interface OrgUnitNode {
  id: string;
  code: string;
  name: string;
  unitType: OrgUnitType;
  parentId: string | null;
  departmentCode: string | null;
  authorityStatus: OrgAuthorityStatus;
  decisionRef: string;
  responsibleRoleLabel: string | null;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UserRoleGrantRecord {
  id: string;
  userId: string;
  roleCode: RoleCode;
  scopeType: ScopeType;
  scopeDepartmentId: string | null;
  scopeOrgUnitId: string | null;
  scopeLocationId: string;
  assignedEntityIds: string[];
  effectiveFrom: number;
  effectiveTo: number | null;
  grantedByUserId: string;
  grantReason: string;
  revokedAt: number | null;
  revokedByUserId: string | null;
  revokeReason: string | null;
  active: boolean;
  createdAt: number;
}

export interface ConfigurationVersionSnapshot {
  id: string;
  versionNumber: number;
  versionTag: string;
  status: 'DRAFT' | 'ACTIVE' | 'ROLLED_BACK' | 'SUPERSEDED';
  effectiveFrom: string;
  effectiveTo: string | null;
  sha256Checksum: string;
  calendarRuleVersion: string;
  policyActivation: 'DRAFT_NOT_ACTIVATED';
  snapshot: {
    organizationConfig: OrganizationConfig;
    calendar: {
      timezone: 'Africa/Addis_Ababa';
      calendarVersion: string;
      fiscalRuleVersion: string;
      boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001';
      holidaysPopulated: false;
      holidaysStatus: 'BLOCKED_PENDING_DEC_006';
    };
    routing: {
      directorateMappingStatus: 'PENDING_DEC_007';
      officialDepartmentsCount: 18;
    };
    workflow: {
      policyVersion: '0.4';
      status: 'DRAFT_NOT_ACTIVATED';
      productionActivationAllowed: false;
    };
  };
  changeReason: string;
  actorUserId: string;
  createdAt: number;
}

export interface WorkflowPolicyValidationResult {
  valid: boolean;
  status: 'DRAFT_NOT_ACTIVATED';
  productionActivationAllowed: false;
  structuralErrors: string[];
  blockingDecisions: string[];
  manifestSha256: string;
}

export const CALENDAR_RULE_VERSION = 'efy-hamle-sene-fixture-v1';

export function isRoleGrantEffectiveAt(
  grant: Pick<UserRoleGrantRecord, 'active' | 'revokedAt' | 'effectiveFrom' | 'effectiveTo'>,
  atMs: number = Date.now()
): boolean {
  if (!grant.active || grant.revokedAt !== null) return false;
  if (atMs < grant.effectiveFrom) return false;
  if (grant.effectiveTo !== null && atMs > grant.effectiveTo) return false;
  return true;
}

export function validateConfigurationPayload(
  cfg: Partial<OrganizationConfig>,
  effectiveRange?: { effectiveFrom?: string; effectiveTo?: string | null }
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!cfg.organizationName || cfg.organizationName.trim().length < 3) {
    errors.push('organizationName must be at least 3 characters.');
  }
  if (!cfg.regionalHeadquarters || cfg.regionalHeadquarters.trim().length < 2) {
    errors.push('regionalHeadquarters is required.');
  }
  if (!cfg.activeReportingPeriod || cfg.activeReportingPeriod.trim().length < 3) {
    errors.push('activeReportingPeriod is required.');
  }
  if (
    typeof cfg.minimumStockThreshold !== 'number' ||
    !Number.isFinite(cfg.minimumStockThreshold) ||
    cfg.minimumStockThreshold < 0
  ) {
    errors.push('minimumStockThreshold must be a finite non-negative number.');
  }
  if (!cfg.geoDatasetVersion || cfg.geoDatasetVersion.trim().length < 2) {
    errors.push('geoDatasetVersion is required.');
  }
  if (effectiveRange?.effectiveFrom && effectiveRange?.effectiveTo) {
    if (effectiveRange.effectiveFrom > effectiveRange.effectiveTo) {
      errors.push('effectiveFrom cannot be later than effectiveTo.');
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateWorkflowPolicyDraft(
  policy: typeof DRAFT_WORKFLOW_POLICY_V04 = DRAFT_WORKFLOW_POLICY_V04,
  decisions: InstitutionalDecisionEntry[] = INSTITUTIONAL_DECISION_REGISTER
): WorkflowPolicyValidationResult {
  const structuralErrors: string[] = [];

  if (!policy || policy.configVersion !== '0.4') {
    structuralErrors.push('Unsupported draft workflow policy version; expected 0.4.');
  }

  const tiers = policy?.approvalChain || [];
  if (tiers.length !== 5) {
    structuralErrors.push(`Expected 5 approval chain tiers, found ${tiers.length}.`);
  }

  const seenTierCodes = new Set<string>();
  const allRoles = new Set<string>();
  for (const tier of tiers) {
    if (seenTierCodes.has(tier.code)) {
      structuralErrors.push(`Duplicate approval tier code: ${tier.code}`);
    }
    seenTierCodes.add(tier.code);
    if (!Array.isArray(tier.roles) || tier.roles.length === 0) {
      structuralErrors.push(`Tier ${tier.code} has empty roles array.`);
    }
    if (!tier.scope || !tier.scope.trim()) {
      structuralErrors.push(`Tier ${tier.code} has empty scope definition.`);
    }
    for (const r of tier.roles) {
      allRoles.add(r);
    }
  }

  // Distinct creator vs approver role checks
  if (!policy.segregationOfDuties?.submitterCannotApprove) {
    structuralErrors.push('segregationOfDuties.submitterCannotApprove must be true.');
  }
  if (!policy.segregationOfDuties?.oneUserCannotApproveMultipleTiers) {
    structuralErrors.push('segregationOfDuties.oneUserCannotApproveMultipleTiers must be true.');
  }

  // Required decision checks (DEC-005..DEC-011)
  const blockingDecisions = decisions
    .filter((d) => d.status === 'REQUIRES_INSTITUTIONAL_DECISION')
    .map((d) => d.decision_id);

  return {
    valid: structuralErrors.length === 0,
    status: 'DRAFT_NOT_ACTIVATED',
    productionActivationAllowed: false,
    structuralErrors,
    blockingDecisions,
    manifestSha256: DRAFT_WORKFLOW_POLICY_MANIFEST.sha256,
  };
}

export function canActivateWorkflowPolicy(
  decisions: InstitutionalDecisionEntry[],
  activationEvidenceRef?: string | null
): { allowed: boolean; reason: string; unresolvedDecisionIds: string[] } {
  const unresolved = decisions
    .filter((d) => d.status !== 'APPROVED')
    .map((d) => d.decision_id);

  if (unresolved.length > 0) {
    return {
      allowed: false,
      reason: `Workflow policy activation is blocked until institutional decisions are formally approved: ${unresolved.join(', ')}.`,
      unresolvedDecisionIds: unresolved,
    };
  }
  if (!activationEvidenceRef || !activationEvidenceRef.trim()) {
    return {
      allowed: false,
      reason: 'Signed institutional authorization evidence reference is required for workflow policy activation.',
      unresolvedDecisionIds: [],
    };
  }
  return {
    allowed: true,
    reason: 'All required institutional decisions verified and signed evidence attached.',
    unresolvedDecisionIds: [],
  };
}

export function validateOrgUnitCreation(input: {
  unitType: OrgUnitType;
  authorityStatus?: OrgAuthorityStatus;
  decisions?: InstitutionalDecisionEntry[];
}): { allowed: boolean; reason?: string } {
  const decisions = input.decisions || INSTITUTIONAL_DECISION_REGISTER;
  const dec007 = decisions.find((d) => d.decision_id === 'DEC-007');
  const dec007Open = !dec007 || dec007.status !== 'APPROVED';

  if (
    input.unitType === 'DIRECTORATE' &&
    dec007Open &&
    input.authorityStatus === 'APPROVED_SOURCE_BASELINE'
  ) {
    return {
      allowed: false,
      reason:
        'DEC-007 is open: cannot mark an invented or proposed DIRECTORATE unit as APPROVED_SOURCE_BASELINE without formal institutional decision.',
    };
  }
  return { allowed: true };
}
