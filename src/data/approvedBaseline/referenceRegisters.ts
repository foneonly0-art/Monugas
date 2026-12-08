import departmentsJson from './departments.json' with { type: 'json' };
import duplicateLogJson from './duplicateLog.json' with { type: 'json' };
import decisionRegisterJson from './decisionRegister.json' with { type: 'json' };
import workflowPolicyDraftJson from './workflowPolicyDraft.v0.4.json' with { type: 'json' };
import policyDraftManifestJson from './policyDraftManifest.v0.4.json' with { type: 'json' };
import postClosureReopeningPolicyJson from './postClosureReopeningPolicy.json' with { type: 'json' };
import type { ModuleCode, RoleCode } from '../../types/bqqu';

export interface ApprovedDepartmentBaseline {
  code: string;
  name: string;
  sourceWorksheetName: string;
  sourceRegisterRows: number;
  canonicalActivitiesCount: number;
  duplicateGroupsConfirmed: number;
  redundantRecordsConsolidated: number;
  unitsRequiringConfirmation: number;
  headValidationStatus: string;
  headValidationNote: string;
  mappedLegacyDepartmentId: string;
  primaryModule: ModuleCode;
}

export interface DuplicateGroupBaseline {
  id: string;
  departmentCode: string;
  departmentName: string;
  normalizedWording: string;
  candidateActivityIds: string;
  canonicalActivityId: string;
  consolidatedDuplicateIds: string;
  sourceReferences: string;
  unitConsistency: string;
  historicalTargetConsistency: string;
  decision: string;
}

export interface CanonicalActivityBaseline {
  canonicalActivityId: string;
  departmentCode: string;
  departmentName: string;
  parentActivityId: string | null;
  hierarchyLevel: number;
  recordType: string;
  sourceWording: string;
  measurementUnit: string | null;
  unitValidationStatus: string;
  historicalAnnualTargetRef: number | null;
  primarySourceWorkbook: string;
  primarySourceRow: number;
  consolidationStatus: string;
  hierarchyMethod: string;
  headValidationStatus: string;
  sortOrder: number;
  measurementUnitSourceValue: string | null;
  historicalAnnualTargetSourceValue: string | number | null;
  isNonNumericHistoricalMarker: boolean;
}

export interface InstitutionalDecisionEntry {
  decision_id: string;
  topic: string;
  status: string;
  evidence_required: string;
  affected_feature: string;
  implementation_constraint: string;
  approval_attachment: string;
}

type RawDecisionJson = {
  decisionId: string;
  decisionRequired: string;
  decisionOwner: string;
  status: string;
  implementationConstraint: string;
};

export const APPROVED_DEPARTMENTS_18 = departmentsJson as ApprovedDepartmentBaseline[];
export const CONFIRMED_DUPLICATE_GROUPS_264 = duplicateLogJson as DuplicateGroupBaseline[];
export const INSTITUTIONAL_DECISION_REGISTER: InstitutionalDecisionEntry[] = (
  decisionRegisterJson as RawDecisionJson[]
).map((d) => ({
  decision_id: d.decisionId,
  topic: d.decisionRequired,
  status: d.status,
  evidence_required: `Signed authorization by ${d.decisionOwner}`,
  affected_feature: d.decisionOwner,
  implementation_constraint: d.implementationConstraint,
  approval_attachment: 'NONE_ATTACHED_PENDING_DECISION',
}));
export const DRAFT_WORKFLOW_POLICY_V04 = workflowPolicyDraftJson;
export const DRAFT_WORKFLOW_POLICY_MANIFEST = policyDraftManifestJson;
export const DRAFT_POST_CLOSURE_REOPENING_POLICY = postClosureReopeningPolicyJson;

export const DEPARTMENT_MODULE_RELATIONS: Record<string, ModuleCode[]> = {
  D01: ['M01', 'M02', 'M03', 'M14'],
  D02: ['M03', 'M10', 'M13'],
  D03: ['M02', 'M04', 'M10', 'M11'],
  D04: ['M04', 'M10', 'M11'],
  D05: ['M10', 'M11', 'M14'],
  D06: ['M03', 'M10', 'M12', 'M14'],
  D07: ['M08', 'M09', 'M14'],
  D08: ['M02', 'M04', 'M08'],
  D09: ['M13', 'M14', 'M15'],
  D10: ['M02', 'M10', 'M11'],
  D11: ['M02', 'M03', 'M12'],
  D12: ['M04', 'M12'],
  D13: ['M08', 'M12'],
  D14: ['M05', 'M06', 'M07'],
  D15: ['M12', 'M14'],
  D16: ['M05', 'M07', 'M15'],
  D17: ['M08', 'M09', 'M15'],
  D18: ['M01', 'M02', 'M14', 'M15'],
};

/**
 * Authoritative Baseline Totals (Preserved Verbatim — Zero Inventions / Zero Auto-Conversions)
 */
export const AUTHORITATIVE_BASELINE_TOTALS = {
  departmentsCount: 18,
  sourceRegisterRows: 3555,
  canonicalActivitiesCount: 3256,
  duplicateGroupsConfirmed: 264,
  redundantRecordsConsolidated: 299,
  unresolvedMeasurementUnits: 641,
  historicalNonNumericMarkers: 151,
  unresolvedDecisionsCount: 11,
  activeRuntimeRolesCount: 7,
  proposedWorkflowRoleLabelsCount: 8,
} as const;

export interface RoleReconciliationEntry {
  code: string;
  sourceLayer: 'RUNTIME_ACTIVE' | 'PROPOSED_SOURCE';
  label: string;
  mappedRuntimeRole: RoleCode | null;
  approvalStatus:
    | 'ACTIVE_RUNTIME_COMPATIBILITY'
    | 'PENDING_DEC_005_DEC_011'
    | 'RECONCILED_RUNTIME_MAPPED';
  decisionRef: string;
  permissionsSummary: string;
  authorizationNote?: string | null;
  approvedByUserId?: string | null;
  approvedAt?: number | null;
}

export interface ProposedRoleRecommendedMapping {
  proposedCode: string;
  mappedRuntimeRole: RoleCode;
  defaultScopeType: 'INSTITUTION' | 'DEPARTMENT' | 'ORG_UNIT' | 'GEOGRAPHIC' | 'ASSIGNMENT';
  readOnlyEnforcement: boolean;
  reconciledSummary: string;
}

export const PROPOSED_ROLE_RECOMMENDED_MAPPINGS: Record<string, ProposedRoleRecommendedMapping> = {
  EXPERT: {
    proposedCode: 'EXPERT',
    mappedRuntimeRole: 'EXTENSION_OFFICER',
    defaultScopeType: 'DEPARTMENT',
    readOnlyEnforcement: false,
    reconciledSummary:
      'Tier 1 Departmental Expert -> Extension Officer runtime compatibility (assigned activity data collection, planning & reporting).',
  },
  TEAM_LEADER: {
    proposedCode: 'TEAM_LEADER',
    mappedRuntimeRole: 'SUPERVISOR',
    defaultScopeType: 'ORG_UNIT',
    readOnlyEnforcement: false,
    reconciledSummary:
      'Tier 2 Team Leader -> Supervisor runtime compatibility (team-level verification, KPI review & return for correction).',
  },
  DEPARTMENT_HEAD: {
    proposedCode: 'DEPARTMENT_HEAD',
    mappedRuntimeRole: 'SUPERVISOR',
    defaultScopeType: 'DEPARTMENT',
    readOnlyEnforcement: false,
    reconciledSummary:
      'Tier 3 Department Head -> Supervisor runtime compatibility (D01-D18 departmental approval & sign-off).',
  },
  PLANNING_OFFICER: {
    proposedCode: 'PLANNING_OFFICER',
    mappedRuntimeRole: 'SUPERVISOR',
    defaultScopeType: 'INSTITUTION',
    readOnlyEnforcement: false,
    reconciledSummary:
      'Tier 4A Planning Officer -> Supervisor runtime compatibility (institutional planning consolidation & indicator validation).',
  },
  ME_OFFICER: {
    proposedCode: 'ME_OFFICER',
    mappedRuntimeRole: 'SUPERVISOR',
    defaultScopeType: 'INSTITUTION',
    readOnlyEnforcement: false,
    reconciledSummary:
      'Tier 4B M&E Officer -> Supervisor runtime compatibility (monitoring & evaluation verification & audit inspection).',
  },
  DIRECTORATE_HEAD: {
    proposedCode: 'DIRECTORATE_HEAD',
    mappedRuntimeRole: 'ADMIN',
    defaultScopeType: 'INSTITUTION',
    readOnlyEnforcement: false,
    reconciledSummary:
      'Tier 5 Directorate Head -> Admin executive governance compatibility (final directorate oversight & escalation).',
  },
  AUDITOR: {
    proposedCode: 'AUDITOR',
    mappedRuntimeRole: 'SUPERVISOR',
    defaultScopeType: 'INSTITUTION',
    readOnlyEnforcement: true,
    reconciledSummary:
      'Institutional Auditor -> Supervisor read-only audit compatibility (immutable audit trail & compliance review; mutations locked).',
  },
  READ_ONLY_MGMT: {
    proposedCode: 'READ_ONLY_MGMT',
    mappedRuntimeRole: 'EXTENSION_OFFICER',
    defaultScopeType: 'INSTITUTION',
    readOnlyEnforcement: true,
    reconciledSummary:
      'Read-Only Management -> Read-only executive consumer compatibility (dashboards & approved reports; mutations locked).',
  },
};

/**
 * Explicit Role Reconciliation Registry:
 * Preserves the 7 active runtime RoleCodes separately from the 8 proposed workflow/BPR labels
 * without silently merging or inventing official job authority (DEC-005, DEC-011).
 */
export const INSTITUTIONAL_ROLE_RECONCILIATION: RoleReconciliationEntry[] = [
  {
    code: 'EXTENSION_OFFICER',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'Extension Officer (DA)',
    mappedRuntimeRole: 'EXTENSION_OFFICER',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'Field operational data entry, M01-M03/M08-M14 plans & weekly execution within assigned scope.',
  },
  {
    code: 'SUPERVISOR',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'Woreda / Zone Supervisor',
    mappedRuntimeRole: 'SUPERVISOR',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'Verifies, approves, or returns non-confidential submissions, KPIs, and reports.',
  },
  {
    code: 'STOREKEEPER',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'Input Storekeeper',
    mappedRuntimeRole: 'STOREKEEPER',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'M04 input stock ledger & M10/M11 warehouse receipts/issues/transfers.',
  },
  {
    code: 'ENGINEER',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'Irrigation & Civil Engineer',
    mappedRuntimeRole: 'ENGINEER',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'M05 irrigation, M06 IPC construction, M07 WUA O&M, M08 watershed technical review.',
  },
  {
    code: 'CASE_OFFICER',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'Safeguard & Case Officer',
    mappedRuntimeRole: 'CASE_OFFICER',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'Exclusive operational access to M15 Confidential Grievance cases & protected evidence.',
  },
  {
    code: 'HR_MANAGER',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'HR & Staffing Manager',
    mappedRuntimeRole: 'HR_MANAGER',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'Accesses CONFIDENTIAL_HR personnel register & workforce directives.',
  },
  {
    code: 'ADMIN',
    sourceLayer: 'RUNTIME_ACTIVE',
    label: 'Institutional System Admin',
    mappedRuntimeRole: 'ADMIN',
    approvalStatus: 'ACTIVE_RUNTIME_COMPATIBILITY',
    decisionRef: 'DEC-005',
    permissionsSummary: 'Restricted Administration, configuration versions, user/role grants, backup/restore, and audit.',
  },
  // 8 Proposed Workflow / BPR Labels (Pending DEC-005 / DEC-011)
  {
    code: 'EXPERT',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Departmental Expert (Tier 1)',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Tier 1 assigned-activity submitter in draft policy v0.4 (awaiting official account mapping).',
  },
  {
    code: 'TEAM_LEADER',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Team Leader (Tier 2)',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Tier 2 team/department reviewer in draft policy v0.4 (awaiting DEC-005/DEC-009).',
  },
  {
    code: 'DEPARTMENT_HEAD',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Department Head (Tier 3)',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Tier 3 D01-D18 department approver in draft policy v0.4 (awaiting sign-off).',
  },
  {
    code: 'PLANNING_OFFICER',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Planning Officer (Tier 4A)',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Tier 4 separate planning quality approver in draft policy v0.4.',
  },
  {
    code: 'ME_OFFICER',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: M&E Officer (Tier 4B)',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Tier 4 separate monitoring & evaluation quality approver in draft policy v0.4.',
  },
  {
    code: 'DIRECTORATE_HEAD',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Directorate Head (Tier 5)',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-007,DEC-011',
    permissionsSummary: 'Tier 5 final directorate lock authority in draft policy v0.4 (blocked by DEC-007/DEC-009).',
  },
  {
    code: 'AUDITOR',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Institutional Auditor',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Read-only compliance audit review (awaiting official institutional definition).',
  },
  {
    code: 'READ_ONLY_MGMT',
    sourceLayer: 'PROPOSED_SOURCE',
    label: 'Proposed: Read-Only Management',
    mappedRuntimeRole: null,
    approvalStatus: 'PENDING_DEC_005_DEC_011',
    decisionRef: 'DEC-005,DEC-011',
    permissionsSummary: 'Executive dashboard & approved report consumer (awaiting official institutional definition).',
  },
];

export interface ReferenceRegisterItem {
  id: string;
  registerType:
    | 'ACTIVITY_CATEGORY'
    | 'MEASUREMENT_UNIT'
    | 'WORKFLOW_STATUS_CODE'
    | 'DOCUMENT_CLASSIFICATION'
    | 'INDICATOR_DEFINITION'
    | 'REPORT_CLASSIFICATION'
    | 'PLAN_TIER';
  code: string;
  label: string;
  status: 'VERIFIED_BASELINE' | 'UNRESOLVED_PENDING_DECISION' | 'PROVISIONAL';
  decisionRef: string;
  metadata: Record<string, unknown>;
}

export const INSTITUTIONAL_REFERENCE_REGISTERS: ReferenceRegisterItem[] = [
  // Workflow & Lifecycle Status Codes
  {
    id: 'ref-st-draft',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'DRAFT',
    label: 'Draft (Editable by Author)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-009',
    metadata: { scope: ['RECORD', 'PLAN', 'REPORT', 'DOCUMENT'], mutable: true },
  },
  {
    id: 'ref-st-submitted',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'SUBMITTED',
    label: 'Submitted for Review',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-009',
    metadata: { scope: ['RECORD', 'REPORT', 'DOCUMENT'], mutable: false },
  },
  {
    id: 'ref-st-under-review',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'UNDER_REVIEW',
    label: 'Under Supervisory Review',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-009',
    metadata: { scope: ['RECORD', 'REPORT', 'DOCUMENT'], requiresSod: true },
  },
  {
    id: 'ref-st-verified',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'VERIFIED',
    label: 'Technically Verified (Non-Creator)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-009',
    metadata: { scope: ['RECORD', 'INDICATOR', 'REPORT'], requiresSod: true },
  },
  {
    id: 'ref-st-approved',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'APPROVED',
    label: 'Approved & Locked',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-009',
    metadata: { scope: ['RECORD', 'PLAN', 'REPORT', 'DOCUMENT', 'INDICATOR'], locked: true, requiresSod: true },
  },
  {
    id: 'ref-st-returned',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'RETURNED_FOR_CORRECTION',
    label: 'Returned for Correction (Comment Mandatory)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-009,DEC-010',
    metadata: { requiresComment: true },
  },
  {
    id: 'ref-st-archived',
    registerType: 'WORKFLOW_STATUS_CODE',
    code: 'ARCHIVED',
    label: 'Closed & Archived (Read-Only)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-001',
    metadata: { locked: true },
  },
  // Document & Data Confidentiality Classifications
  {
    id: 'ref-cls-public-int',
    registerType: 'DOCUMENT_CLASSIFICATION',
    code: 'PUBLIC_INTERNAL',
    label: 'Public Internal Operations',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-011',
    metadata: { clearanceRequired: 'ANY_AUTHENTICATED_SCOPED_USER' },
  },
  {
    id: 'ref-cls-restr-op',
    registerType: 'DOCUMENT_CLASSIFICATION',
    code: 'RESTRICTED_OPERATIONAL',
    label: 'Restricted Operational / Financial IPC',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-011',
    metadata: { clearanceRequired: 'ROLE_MODULE_AND_SCOPE' },
  },
  {
    id: 'ref-cls-conf-hr',
    registerType: 'DOCUMENT_CLASSIFICATION',
    code: 'CONFIDENTIAL_HR',
    label: 'Confidential HR Personnel PII',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-005,DEC-011',
    metadata: { clearanceRequired: 'HR_MANAGER_OR_ADMIN' },
  },
  {
    id: 'ref-cls-conf-m15',
    registerType: 'DOCUMENT_CLASSIFICATION',
    code: 'CONFIDENTIAL_M15',
    label: 'Confidential M15 Grievance & Safeguard',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-005,DEC-011',
    metadata: { clearanceRequired: 'CASE_OFFICER_OR_ADMIN' },
  },
  // Preserved Measurement Units (without inventing missing conversions)
  {
    id: 'ref-unit-ha',
    registerType: 'MEASUREMENT_UNIT',
    code: 'ha',
    label: 'Hectare (Ha / Hek)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-002',
    metadata: { sourceVariants: ['Ha', 'ha', 'Hek'], autoConversionAllowed: false },
  },
  {
    id: 'ref-unit-lakk',
    registerType: 'MEASUREMENT_UNIT',
    code: 'lakk',
    label: 'Count / Number (Lakk / Lakkoofsa)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-002',
    metadata: { sourceVariants: ['Lakk', 'lakk', 'Lakkoofsa'], autoConversionAllowed: false },
  },
  {
    id: 'ref-unit-pct',
    registerType: 'MEASUREMENT_UNIT',
    code: '%',
    label: 'Percentage (%)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-002',
    metadata: { sourceVariants: ['%'], cumulativeUsesSumOfPercentages: false },
  },
  {
    id: 'ref-unit-kuntaala',
    registerType: 'MEASUREMENT_UNIT',
    code: 'Kuntaala',
    label: 'Quintal (Kun / Kuntaala / Kunt)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-002',
    metadata: { sourceVariants: ['Kun', 'Kunt', 'Kuntaala'], autoConversionAllowed: false },
  },
  {
    id: 'ref-unit-unresolved',
    registerType: 'MEASUREMENT_UNIT',
    code: 'UNRESOLVED_BLANK',
    label: 'Unresolved / Missing Unit (641 Baseline Rows)',
    status: 'UNRESOLVED_PENDING_DECISION',
    decisionRef: 'DEC-002',
    metadata: { countInBaseline: 641, autoConversionAllowed: false, note: 'Preserved verbatim pending DEC-002' },
  },
  // Approved Formula & Indicator Definitions
  {
    id: 'ref-ind-achv',
    registerType: 'INDICATOR_DEFINITION',
    code: 'ACHIEVEMENT_PCT',
    label: 'Achievement Percentage ((actual / plan) * 100)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-003,DEC-004',
    metadata: {
      zeroPlanProducesNull: true,
      missingActualIsZero: false,
      achievementCapped: false,
      cumulativeUsesSumOfPercentages: false,
    },
  },
  {
    id: 'ref-ind-var',
    registerType: 'INDICATOR_DEFINITION',
    code: 'PLAN_VARIANCE',
    label: 'Variance (actual - plan)',
    status: 'VERIFIED_BASELINE',
    decisionRef: 'DEC-003,DEC-004',
    metadata: { preservesSignedDifference: true, nullWhenEitherMissing: true },
  },
];
