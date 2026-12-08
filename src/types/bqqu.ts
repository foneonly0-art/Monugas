export type RoleCode =
  | 'EXTENSION_OFFICER'
  | 'SUPERVISOR'
  | 'STOREKEEPER'
  | 'ENGINEER'
  | 'CASE_OFFICER'
  | 'HR_MANAGER'
  | 'ADMIN';

export type ModuleCode =
  | 'M01'
  | 'M02'
  | 'M03'
  | 'M04'
  | 'M05'
  | 'M06'
  | 'M07'
  | 'M08'
  | 'M09'
  | 'M10'
  | 'M11'
  | 'M12'
  | 'M13'
  | 'M14'
  | 'M15';

export type RouteKey =
  | 'home'
  | 'dashboard'
  | 'apps'
  | 'm01'
  | 'm02'
  | 'm03'
  | 'm04'
  | 'm05'
  | 'm06'
  | 'm07'
  | 'm08'
  | 'm09'
  | 'm10'
  | 'm11'
  | 'm12'
  | 'm13'
  | 'm14'
  | 'm15'
  | 'planning'
  | 'tasks'
  | 'approvals'
  | 'hr'
  | 'locations'
  | 'reports'
  | 'agtools'
  | 'documents'
  | 'configuration'
  | 'notifications'
  | 'search'
  | 'profile'
  | 'users'
  | 'audit'
  | 'storage';

export type LocationLevel = 'REGION' | 'ZONE' | 'WOREDA' | 'KEBELE';

export type CanonicalLocationLevel = 'region' | 'zone' | 'woreda' | 'kebele';

export type LocationAdminClassification =
  | 'REGION'
  | 'REGULAR_ZONE'
  | 'SPECIAL_ZONE'
  | 'TOWN_ADMINISTRATION'
  | 'SPECIAL_WOREDA'
  | 'RURAL_WOREDA'
  | 'RURAL_KEBELE'
  | 'URBAN_KEBELE';

export interface LocationUnit {
  id: string;
  code: string;
  officialCode?: string;
  codabPcode?: string;
  csaWcode?: string;
  name: string;
  englishName?: string;
  afaanOromoName?: string;
  alternativeNames?: string[];
  level: LocationLevel;
  canonicalLevel?: CanonicalLocationLevel;
  administrativeType?: LocationAdminClassification;
  ruralUrban?: 'RURAL' | 'URBAN' | 'MIXED';
  parentId?: string;
  parentCode?: string;
  regionId?: string;
  zoneId?: string;
  woredaId?: string;
  kebeleId?: string;
  path?: string[];
  parentAncestryPath?: string[];
  depth?: 0 | 1 | 2 | 3;
  adminLevelNumber?: 1 | 2 | 3 | 4;
  isSpecialCase?: boolean;
  specialCaseNote?: string;
  subClassification?: 'CITY_ADMINISTRATION' | 'SUB_CITY' | 'SPECIAL_ZONE_UNIT' | 'STANDARD';
  hierarchyVerified?: boolean;
  isProvisional?: boolean;
  latitude?: number;
  longitude?: number;
  boundaryRef?: string;
  coordinateQuality?: 'VERIFIED_GPS' | 'CENTROID_ESTIMATED' | 'PENDING_SURVEY' | 'MISSING';
  boundaryQuality?: 'OFFICIAL_POLYGON' | 'SIMPLIFIED_POLYGON' | 'CONTESTED_NO_POLYGON' | 'NONE';
  verificationStatus?: 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED';
  sourceDataset?: string;
  sourceVersion?: string;
  effectiveDate?: string;
  verifiedByUserId?: string;
  verifiedAt?: number;
  verificationNote?: string;
  active: boolean;
  qualityWarning?: string;
  children?: LocationUnit[];
  organizationUnitId: string;
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
}

export interface KebeleLocationNode extends LocationUnit {
  level: 'KEBELE';
  canonicalLevel: 'kebele';
  parentId: string;
  depth: 3;
  children?: never[];
}

export interface WoredaLocationNode extends LocationUnit {
  level: 'WOREDA';
  canonicalLevel: 'woreda';
  parentId: string;
  depth: 2;
  children: KebeleLocationNode[];
}

export interface ZoneLocationNode extends LocationUnit {
  level: 'ZONE';
  canonicalLevel: 'zone';
  parentId: string;
  depth: 1;
  children: WoredaLocationNode[];
}

export interface RegionLocationNode extends LocationUnit {
  level: 'REGION';
  canonicalLevel: 'region';
  parentId?: undefined;
  depth: 0;
  children: ZoneLocationNode[];
}

export type LocationHierarchyNode =
  | RegionLocationNode
  | ZoneLocationNode
  | WoredaLocationNode
  | KebeleLocationNode;

export type RecordVerificationStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'VERIFIED'
  | 'APPROVED'
  | 'RETURNED'
  | 'REJECTED';

export type ConfidentialityTier = 'PUBLIC_INTERNAL' | 'RESTRICTED_OPERATIONAL' | 'CONFIDENTIAL_HR' | 'CONFIDENTIAL_M15';

export interface OperationalRecord {
  id: string;
  module: ModuleCode;
  referenceCode: string;
  title: string;
  summary: string;
  status: RecordVerificationStatus;
  confidentiality: ConfidentialityTier;
  locationId: string;
  regionId?: string;
  zoneId?: string;
  woredaId?: string;
  kebeleId?: string;
  latitude?: number;
  longitude?: number;
  gpsAccuracyM?: number;
  coordinateSource?: 'VERIFIED_GPS' | 'CENTROID_ESTIMATED';
  quantity?: number;
  unit?: string;
  financialAmountEtb?: number;
  reportingPeriod: string; // e.g., '2026-Q4' or '2026-11'
  evidenceRef?: string;
  // M01 Farmer Registry & Cadastre
  farmerId?: string;
  farmerPhone?: string;
  householdSize?: number;
  householdRelation?: string;
  plotCode?: string;
  landSizeHa?: number;
  primaryCrop?: string;
  plotCount?: number;
  // M02 Extension & GIS
  linkedFarmerRecordId?: string;
  scheduledDate?: string;
  cropStage?: string;
  scoutingSeverity?: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
  advisoryNote?: string;
  followUpAction?: string;
  // M03 Training & Adoption
  trainingTopic?: string;
  participantCategory?: 'FARMER' | 'DA_STAFF' | 'WUA_MEMBER' | 'COOP_LEADER' | 'YOUTH_WOMEN';
  femaleParticipants?: number;
  maleParticipants?: number;
  demonstrationConducted?: boolean;
  adoptionRatePct?: number;
  followUpOutcome?: string;
  // M04 Input Stock Ledger
  movementType?: 'RECEIPT' | 'ISSUE' | 'TRANSFER' | 'RETURN' | 'ADJUSTMENT';
  itemSku?: string;
  itemName?: string;
  lotNumber?: string;
  warehouse?: string;
  targetWarehouse?: string;
  unitCostEtb?: number;
  // M05 Irrigation Design & Gates
  schemeCode?: string;
  commandAreaHa?: number;
  canalKm?: number;
  gateId?: string;
  flowRateLs?: number;
  gateCalibrated?: boolean;
  operatingSchedule?: string;
  // M06 Construction & Payments
  contractorRef?: string;
  milestoneName?: string;
  ipcNumber?: string;
  completionPct?: number;
  linkedDocId?: string;
  // M07 WUA / O&M
  wuaName?: string;
  wuaMembersCount?: number;
  wuaChairName?: string;
  feeCollectionPct?: number;
  maintenanceType?: 'INSPECTION' | 'DESILTING' | 'GATE_REPAIR' | 'CANAL_LINING';
  complianceStatus?: 'COMPLIANT' | 'NEEDS_ATTENTION' | 'NON_COMPLIANT';
  // M08 Watershed & Terracing
  watershedSite?: string;
  practiceType?: string;
  communityParticipants?: number;
  survivalPerformancePct?: number;
  rehabilitationStatus?: 'NEW' | 'REHABILITATED' | 'MONITORED';
  // M09 Forestry & Nurseries
  nurseryName?: string;
  species?: string;
  seedlingsProduced?: number;
  seedlingsDispatched?: number;
  survivalPct?: number;
  // M10 Crop Harvest & Aggregation
  cooperativeName?: string;
  yieldTonPerHa?: number;
  moisturePct?: number;
  qualityGrade?: 'GRADE_A' | 'GRADE_B' | 'GRADE_C' | 'STANDARD';
  storageFacility?: string;
  // M11 Value Chain QR Traceability
  batchOrigin?: string;
  qrPayload?: string;
  movementHistory?: string[];
  // M12 Livestock & Herds
  herdSpecies?: 'CATTLE' | 'SHOATS' | 'POULTRY' | 'CAMEL' | 'EQUINE' | 'APICULTURE';
  vaccinationType?: string;
  diseaseObservation?: string;
  treatmentNote?: string;
  coveragePct?: number;
  // M13 Food Security / PSNP
  psnpCycle?: string;
  eligibilityTier?: 'PUBLIC_WORKS' | 'DIRECT_SUPPORT' | 'GRADUATION_REVIEW';
  publicWorkDays?: number;
  transferAmountEtb?: number;
  graduationStatus?: 'ENROLLED' | 'ON_TRACK' | 'GRADUATED' | 'EXCEPTION';
  // M15 Confidential Grievance
  grievanceCategory?: 'LAND_BOUNDARY' | 'INPUT_ALLOCATION' | 'PAYMENT_DISPUTE' | 'SAFEGUARD' | 'STAFF_CONDUCT';
  caseStage?: 'INTAKE' | 'ASSIGNED' | 'INVESTIGATION' | 'RESOLVED' | 'CLOSED';
  assignedOfficerId?: string;
  resolutionSummary?: string;
  encryptedPayload?: string;
  // Governance
  organizationUnitId: string;
  createdByUserId: string;
  verifiedByUserId?: string;
  approvedByUserId?: string;
  returnReason?: string;
  createdAt: number;
  updatedAt: number;
}

export type TaskStatus = 'OPEN' | 'IN_PROGRESS' | 'SUBMITTED' | 'APPROVED' | 'RETURNED' | 'COMPLETED';

export interface TaskRecord {
  id: string;
  title: string;
  description: string;
  horizon: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
  module: ModuleCode;
  locationId: string;
  assigneeUserId: string;
  dueDate: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: TaskStatus;
  linkedRecordId?: string;
  returnReason?: string;
  // Extended Weekly & Daily work planning fields (Section 3.6)
  activityCategory?: string;
  parentPlanId?: string;
  parentActivityId?: string;
  assignedTeam?: string;
  startDateTime?: string;
  dueDateTime?: string;
  expectedResult?: string;
  completionPct?: number;
  supportingDocIds?: string[];
  verificationStatus?: 'UNVERIFIED' | 'VERIFIED' | 'NEEDS_CORRECTION';
  supervisorComments?: string;
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface HrStaffRecord {
  id: string;
  staffCode: string;
  fullName: string;
  roleCode: RoleCode;
  jobTitle: string;
  dutyLocationId: string;
  employmentType: 'PERMANENT' | 'CONTRACT' | 'SEASONAL';
  phone?: string;
  email?: string;
  active: boolean;
  confidentiality: 'CONFIDENTIAL_HR';
  encryptedNotes?: string;
  organizationUnitId: string;
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
}

export interface IndicatorRecord {
  id: string;
  code: string;
  name: string;
  module: ModuleCode;
  locationId: string;
  reportingPeriod: string;
  unit: string;
  baseline: number;
  target: number;
  actual: number;
  previousActual?: number;
  formula: string; // e.g. "(actual / target) * 100"
  formulaLocked?: boolean;
  evidenceRef?: string;
  status: RecordVerificationStatus;
  returnReason?: string;
  organizationUnitId: string;
  createdByUserId: string;
  verifiedByUserId?: string;
  approvedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export type DocumentTemplateType =
  | 'FIELD_REPORT'
  | 'IPC_MEMO'
  | 'ME_BRIEF'
  | 'STOCK_DISPATCH'
  | 'WUA_MINUTES'
  | 'TRAINING_DOSSIER'
  | 'GRIEVANCE_CASE'
  | 'HR_DIRECTIVE';

export type DocumentStatus =
  | 'DRAFT'
  | 'SAVED'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'RETURNED'
  | 'REJECTED'
  | 'DISTRIBUTED'
  | 'ARCHIVED';

export interface DocumentVersion {
  versionNumber: number;
  savedAt: number;
  savedByUserId: string;
  changeNote: string;
  title: string;
  summary: string;
  content: string;
}

export interface DocumentAttachmentMeta {
  id: string;
  docId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  confidential: boolean;
  source: 'UPLOAD' | 'CAMERA_CAPTURE' | 'QR_SCAN';
  addedAt: number;
  addedByUserId: string;
}

export interface DocumentDistributionRecord {
  id: string;
  docId: string;
  docCode: string;
  docTitle: string;
  docConfidentiality: ConfidentialityTier;
  recipientNames: string[];
  recipientRoleCodes: RoleCode[];
  channel: 'LOCAL_DISPATCH_LOG' | 'ANDROID_SHARE_INTENT' | 'PRINT_HANDOFF' | 'JSON_EXPORT';
  note: string;
  dispatchedByUserId: string;
  dispatchedAt: number;
}

export interface DocumentRecord {
  id: string;
  docCode: string;
  title: string;
  summary: string;
  templateType: DocumentTemplateType;
  module: ModuleCode;
  locationId: string;
  reportingPeriod: string;
  confidentiality: ConfidentialityTier;
  status: DocumentStatus;
  content: string;
  linkedRecordId?: string;
  encryptedPayload?: string;
  qrPayload?: string;
  currentVersion: number;
  versions: DocumentVersion[];
  attachments: DocumentAttachmentMeta[];
  recipients: string[];
  returnReason?: string;
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export type WorkflowNotificationEventType =
  | 'ALERT'
  | 'WORKFLOW_SUBMITTED'
  | 'WORKFLOW_ASSIGNED'
  | 'WORKFLOW_RETURNED'
  | 'WORKFLOW_APPROVED'
  | 'WORKFLOW_REJECTED'
  | 'WORKFLOW_RESUBMITTED'
  | 'WORKFLOW_ESCALATED';

export interface NotificationAlert {
  id: string;
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  category: 'STOCK' | 'APPROVAL' | 'DEADLINE' | 'DATA_QUALITY' | 'SECURITY' | 'STORAGE';
  eventType?: WorkflowNotificationEventType;
  targetRoute?: RouteKey;
  targetEntityId?: string;
  requiredRoles?: RoleCode[];
  confidentiality?: ConfidentialityTier;
  actorUserId?: string;
  workflowVersion?: string;
  snoozedUntil?: number;
  dismissed?: boolean;
  createdAt: number;
}

export interface AuditEntry {
  id: string;
  timestamp: number;
  userId: string;
  userName: string;
  roleCode: RoleCode;
  action: string;
  entityType:
    | 'RECORD'
    | 'TASK'
    | 'LOCATION'
    | 'INDICATOR'
    | 'DOCUMENT'
    | 'HR'
    | 'USER'
    | 'CONFIG'
    | 'BACKUP'
    | 'SECURITY'
    | 'PLAN'
    | 'REPORT'
    | 'TEMPLATE'
    | 'O4_TEMPLATE'
    | 'O4_REPORT'
    | 'CORRECTIVE_ACTION'
    | 'BUDGET'
    | 'WORKFLOW';
  entityId: string;
  confidentiality: ConfidentialityTier;
  summary: string;
  previousState?: string;
  newState?: string;
  revisionNumber?: number;
  decision?: string;
  justification?: string;
  workflowDefinitionId?: string;
  workflowVersion?: string;
}

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  roleCode: RoleCode;
  proposedRoleCode?: string | null;
  readOnlyMode?: boolean;
  organizationUnitId: string;
  departmentId?: string | null;
  orgUnitId?: string | null;
  scopeType?: 'INSTITUTION' | 'DEPARTMENT' | 'ORG_UNIT' | 'GEOGRAPHIC' | 'ASSIGNMENT';
  assignedActivityIds?: string[];
  assignedLocationId: string; // Geographic scope root
  active: boolean;
  lastActiveAt: number;
  passcodeHash?: string;
  passcodeSalt?: string;
  passcodeUpdatedAt?: number;
}

export interface OrganizationConfig {
  organizationUnitId: string;
  organizationName: string;
  regionalHeadquarters: string;
  activeReportingPeriod: string;
  minimumStockThreshold: number;
  requireDualApprovalForFinancials: boolean;
  enforceStrictLocationScope: boolean;
  geoDatasetVersion: string;
  cropCalendarRegionNote: string;
}

export interface LocalWorkspacePreferences {
  compactTables: boolean;
  defaultAgTool: 'calculator' | 'calendar' | 'converter' | 'weather';
  activeReportingPeriodFilter: string;
  recentSearches: string[];
  recentRoutes: RouteKey[];
  defaultLocationId?: string;
  preferredRegionId?: string;
  preferredZoneId?: string;
  preferredWoredaId?: string;
  pinnedModuleCodes?: ModuleCode[];
  pinnedLocationIds?: string[];
  tileOrder?: string[];
  dismissedAlertIds?: string[];
  snoozedAlertIds?: Record<string, number>;
  preferredLanguage?: 'en' | 'om' | 'am';
  textScale?: 'standard' | 'large';
  highContrast?: boolean;
  activeDepartmentCode?: string;
  activeCanonicalActivityId?: string;
  mapShowBoundaries?: boolean;
}

export interface WeatherCacheEntry {
  locationId: string;
  locationName: string;
  season: 'BELG' | 'MEHER' | 'BONA';
  temperatureC: number;
  rainfallMm7d: number;
  humidityPct: number;
  advisory: string;
  source: 'LOCAL_MANUAL_LOG' | 'LOCAL_CACHED_ARCHIVE';
  updatedAt: number;
}

export interface CropCalendarPlan {
  id: string;
  crop: string;
  zoneId: string;
  season: 'BELG' | 'MEHER';
  sowingWindow: string;
  weedingWindow: string;
  harvestWindow: string;
  notes: string;
  createdAt: number;
}

export interface GeoJSONFeature {
  type: 'Feature';
  properties: {
    id: string;
    code: string;
    officialCode?: string;
    name: string;
    level: LocationLevel;
    administrativeType?: LocationAdminClassification;
    parentId?: string;
    sourceDataset?: string;
    boundaryQuality?: 'OFFICIAL_POLYGON' | 'SIMPLIFIED_POLYGON' | 'CONTESTED_NO_POLYGON' | 'NONE';
  };
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

export interface GeoJSONFeatureCollection {
  type: 'FeatureCollection';
  name?: string;
  version?: string;
  features: GeoJSONFeature[];
}

export interface MigrationExceptionReport {
  fromVersion: number;
  toVersion: number;
  migratedAt: number;
  preservedRecords: number;
  repairedReferences: string[];
  quarantinedCount: number;
  quarantinedEntries: Array<{ entityType: string; reason: string; rawPreview: string }>;
  warnings: string[];
}

export interface GeoImportSnapshot {
  capturedAt: number;
  label: string;
  geoDatasetVersion: string;
  locations: LocationUnit[];
  geoJsonBoundaries: GeoJSONFeatureCollection;
}

// ==================== PLANNING & REPORTING MANAGEMENT SYSTEM (v5) ====================

export type PlanningLifecycleStatus =
  | 'DRAFT'
  | 'VALIDATED'
  | 'DEPARTMENT_REVIEW'
  | 'SUPERVISOR_REVIEW'
  | 'BUDGET_REVIEW'
  | 'RETURNED_FOR_REVISION'
  | 'APPROVED'
  | 'ACTIVE'
  | 'IN_IMPLEMENTATION'
  | 'MONITORING'
  | 'EVALUATED'
  | 'CLOSED'
  | 'ARCHIVED';

export type PlanScopeLevel = 'STRATEGIC' | 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY' | 'DEPARTMENTAL';

export interface PlanApproval {
  id: string;
  stage: PlanningLifecycleStatus;
  fromStatus: PlanningLifecycleStatus;
  toStatus: PlanningLifecycleStatus;
  actorUserId: string;
  actorName: string;
  actorRole: RoleCode;
  action: 'SUBMIT' | 'VALIDATE' | 'REVIEW' | 'APPROVE' | 'RETURN' | 'ACTIVATE' | 'MONITOR' | 'EVALUATE' | 'CLOSE' | 'ARCHIVE';
  comment: string;
  timestamp: number;
}

export interface PlanRevision {
  versionNumber: number;
  savedAt: number;
  savedByUserId: string;
  savedByName: string;
  reason: string;
  summarySnapshot: string;
  targetSnapshot: string;
}

export interface StrategicIntervention {
  id: string;
  code: string;
  title: string;
  module: ModuleCode;
  responsibleDepartment: string;
  multiYearTargets: Array<{ yearLabel: string; targetValue: number | null; unit: string }>;
}

export interface StrategicOutcome {
  id: string;
  code: string;
  title: string;
  baselineValue: number | null;
  targetValue: number | null;
  unit: string;
  interventions: StrategicIntervention[];
}

export interface StrategicObjective {
  id: string;
  code: string;
  title: string;
  description: string;
  outcomes: StrategicOutcome[];
}

export interface StrategicPlan {
  id: string;
  planCode: string;
  title: string;
  horizonStartYear: string;
  horizonEndYear: string;
  ethiopianHorizonLabel: string;
  vision: string;
  mission: string;
  mandateAlignment: string;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  responsibleOfficerId?: string;
  budgetReferenceCode?: string;
  notes?: string;
  justification?: string;
  revisionOfPlanId?: string;
  supersededByPlanId?: string;
  extendedFields?: Record<string, string | number | boolean | null>;
  locationId: string;
  status: PlanningLifecycleStatus;
  versionNumber: number;
  objectives: StrategicObjective[];
  risksAndMitigation: Array<{ id: string; risk: string; severity: 'LOW' | 'MEDIUM' | 'HIGH'; mitigation: string }>;
  approvals: PlanApproval[];
  revisions: PlanRevision[];
  attachmentIds: string[];
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  returnReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface PlannedOutput {
  id: string;
  description: string;
  targetValue: number | null;
  actualValue: number | null;
  unit: string;
  verificationMethod: string;
}

export interface PlannedActivity {
  id: string;
  planId: string;
  planLevel: PlanScopeLevel;
  activityCode: string;
  title: string;
  description: string;
  module: ModuleCode;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  locationId: string;
  strategicObjectiveId?: string;
  strategicInterventionId?: string;
  responsibleOfficerId: string;
  startDate: string;
  endDate: string;
  plannedTarget: number | null;
  actualAchieved: number | null;
  unit: string;
  measurementUnitSourceStatus?: 'Unit present' | 'Unit needs department confirmation';
  historicalTargetRef?: number | null;
  historicalTargetMarker?: string | null;
  isNonNumericHistoricalRef?: boolean;
  estimatedBudgetEtb: number | null;
  actualExpenditureEtb: number | null;
  expenditureLedgerAvailable: boolean;
  budgetReferenceCode?: string;
  progressPct: number | null;
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'AT_RISK' | 'DELAYED' | 'COMPLETED';
  outputs: PlannedOutput[];
  attachmentIds: string[];
  createdByUserId: string;
  updatedAt: number;
}

export interface AnnualPlan {
  id: string;
  planCode: string;
  title: string;
  fiscalYearLabel: string; // Gregorian e.g. '2026'
  ethiopianFiscalYear: string; // EFY e.g. 'EFY 2018/2019'
  strategicPlanId?: string;
  strategicObjectiveId?: string;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  responsibleOfficerId?: string;
  locationId: string;
  module: ModuleCode;
  status: PlanningLifecycleStatus;
  versionNumber: number;
  annualTargetTotal: number | null;
  annualActualTotal?: number | null;
  targetUnit: string;
  measurementUnitSourceStatus?: 'Unit present' | 'Unit needs department confirmation';
  historicalTargetRef?: number | null;
  historicalTargetMarker?: string | null;
  isNonNumericHistoricalRef?: boolean;
  totalBudgetEtb: number | null;
  budgetSource: string;
  budgetReferenceCode?: string;
  summary: string;
  assumptions: string;
  notes?: string;
  justification?: string;
  revisionOfPlanId?: string;
  supersededByPlanId?: string;
  extendedFields?: Record<string, string | number | boolean | null>;
  approvals: PlanApproval[];
  revisions: PlanRevision[];
  attachmentIds: string[];
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  returnReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface QuarterlyPlan {
  id: string;
  planCode: string;
  title: string;
  annualPlanId: string;
  quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
  fiscalYearLabel: string;
  ethiopianQuarterLabel: string;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  responsibleOfficerId?: string;
  locationId: string;
  module: ModuleCode;
  allocationMethod: 'MANUAL' | 'EQUAL_SPLIT';
  quarterlyTarget: number | null;
  quarterlyActual: number | null;
  targetUnit: string;
  measurementUnitSourceStatus?: 'Unit present' | 'Unit needs department confirmation';
  historicalTargetRef?: number | null;
  historicalTargetMarker?: string | null;
  isNonNumericHistoricalRef?: boolean;
  allocatedBudgetEtb: number | null;
  budgetReferenceCode?: string;
  carryForwardNote: string;
  notes?: string;
  justification?: string;
  revisionOfPlanId?: string;
  supersededByPlanId?: string;
  extendedFields?: Record<string, string | number | boolean | null>;
  status: PlanningLifecycleStatus;
  versionNumber: number;
  approvals: PlanApproval[];
  revisions: PlanRevision[];
  attachmentIds: string[];
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  returnReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MonthlyPlan {
  id: string;
  planCode: string;
  title: string;
  quarterlyPlanId: string;
  monthLabel: string; // e.g. '2026-11'
  ethiopianMonthLabel: string; // e.g. 'Sadaasa 2019'
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  responsibleOfficerId?: string;
  locationId: string;
  module: ModuleCode;
  monthlyTarget: number | null;
  monthlyActual: number | null;
  targetUnit: string;
  measurementUnitSourceStatus?: 'Unit present' | 'Unit needs department confirmation';
  historicalTargetRef?: number | null;
  historicalTargetMarker?: string | null;
  isNonNumericHistoricalRef?: boolean;
  allocatedBudgetEtb: number | null;
  budgetReferenceCode?: string;
  responsibleUnit: string;
  notes?: string;
  justification?: string;
  revisionOfPlanId?: string;
  supersededByPlanId?: string;
  extendedFields?: Record<string, string | number | boolean | null>;
  status: PlanningLifecycleStatus;
  versionNumber: number;
  approvals: PlanApproval[];
  revisions: PlanRevision[];
  attachmentIds: string[];
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  returnReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface WeeklyPlan {
  id: string;
  planCode: string;
  title: string;
  monthlyPlanId: string;
  weekStartDate: string;
  weekEndDate: string;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  locationId: string;
  module: ModuleCode;
  responsibleOfficerId: string;
  weeklyTarget: number | null;
  weeklyActual: number | null;
  targetUnit: string;
  measurementUnitSourceStatus?: 'Unit present' | 'Unit needs department confirmation';
  historicalTargetRef?: number | null;
  historicalTargetMarker?: string | null;
  isNonNumericHistoricalRef?: boolean;
  allocatedBudgetEtb?: number | null;
  budgetReferenceCode?: string;
  notes?: string;
  justification?: string;
  revisionOfPlanId?: string;
  supersededByPlanId?: string;
  extendedFields?: Record<string, string | number | boolean | null>;
  status: PlanningLifecycleStatus;
  versionNumber: number;
  approvals: PlanApproval[];
  revisions: PlanRevision[];
  attachmentIds: string[];
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  returnReason?: string;
  createdAt: number;
  updatedAt: number;
}

export type ImprovementDirection = 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER' | 'TARGET_EXACT';
export type IndicatorCategoryType = 'INPUT' | 'ACTIVITY' | 'OUTPUT' | 'OUTCOME' | 'IMPACT' | 'FINANCIAL' | 'TIMELINESS';

export interface IndicatorTarget {
  id: string;
  indicatorId: string;
  periodLabel: string;
  locationId: string;
  targetValue: number | null;
  minThreshold?: number | null;
  maxThreshold?: number | null;
}

export interface IndicatorAchievement {
  id: string;
  indicatorId: string;
  periodLabel: string;
  locationId: string;
  actualValue: number | null;
  sourceMethod: 'AUTO_AGGREGATED' | 'MANUAL_ENTRY' | 'VERIFIED_SURVEY';
  evidenceNote: string;
  attachmentIds: string[];
  recordedByUserId: string;
  recordedAt: number;
}

export interface PerformanceIndicator {
  id: string;
  code: string;
  name: string;
  description: string;
  indicatorType: IndicatorCategoryType;
  directionOfImprovement: ImprovementDirection;
  module: ModuleCode;
  department: string;
  locationId: string;
  linkedPlanId?: string;
  linkedActivityId?: string;
  reportingPeriod: string;
  unit: string;
  baseline: number | null;
  target: number | null;
  actual: number | null;
  previousActual?: number | null;
  formula: string;
  formulaLocked?: boolean;
  dataSource: string;
  collectionFrequency: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
  responsiblePersonId: string;
  verificationMethod: string;
  status: RecordVerificationStatus;
  targets: IndicatorTarget[];
  achievements: IndicatorAchievement[];
  createdByUserId: string;
  verifiedByUserId?: string;
  approvedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ImplementationProgress {
  physicalProgressPct: number | null;
  financialProgressPct: number | null;
  timeElapsedPct: number | null;
  varianceAmount: number | null;
  variancePct: number | null;
  delayDays: number | null;
  ragStatus: 'ON_TRACK' | 'WARNING' | 'CRITICAL' | 'DATA_UNAVAILABLE';
}

export interface MonitoringRecord {
  id: string;
  planId: string;
  planLevel: PlanScopeLevel;
  activityId?: string;
  locationId: string;
  module: ModuleCode;
  monitoringDate: string;
  reportingPeriod: string;
  plannedQty: number | null;
  actualQty: number | null;
  unit: string;
  plannedBudgetEtb: number | null;
  actualExpenditureEtb: number | null;
  expenditureLedgerAvailable: boolean;
  startDate: string;
  dueDate: string;
  fieldObservations: string;
  bottlenecks: string;
  evidenceAttachmentIds: string[];
  verificationStatus: 'PENDING_REVIEW' | 'VERIFIED' | 'FLAGGED';
  monitoredByUserId: string;
  verifiedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ResourceAllocation {
  id: string;
  resourceType: 'PERSONNEL' | 'VEHICLE' | 'EQUIPMENT' | 'INPUT_STOCK' | 'FACILITY' | 'TRAINING_SLOT';
  resourceName: string;
  quantity: number;
  unit: string;
  availabilityStatus: 'AVAILABLE' | 'PARTIAL' | 'CONSTRAINED';
}

export interface BudgetAllocation {
  id: string;
  budgetCode: string;
  planId: string;
  planLevel: PlanScopeLevel;
  activityId?: string;
  fiscalYearLabel: string;
  ethiopianFiscalYear: string;
  department: string;
  locationId: string;
  budgetCategory: 'CAPITAL' | 'RECURRENT' | 'EXTENSION_INPUTS' | 'INFRASTRUCTURE' | 'OPERATIONS' | 'TRAINING';
  fundingSource: string;
  allocatedAmountEtb: number | null;
  committedAmountEtb: number | null;
  actualExpenditureEtb: number | null;
  expenditureRecorded: boolean; // Explicit honesty flag when expenditure ledger is absent
  resources: ResourceAllocation[];
  status: 'DRAFT' | 'BUDGET_REVIEW' | 'APPROVED' | 'LOCKED';
  notes: string;
  createdByUserId: string;
  approvedByUserId?: string;
  updatedAt: number;
}

export interface CorrectiveAction {
  id: string;
  actionCode: string;
  title: string;
  linkedEntityType: 'PLAN' | 'MONITORING' | 'INDICATOR' | 'REPORT' | 'O4_REPORT';
  linkedEntityId: string;
  locationId: string;
  department: string;
  issueDescription: string;
  rootCause: string;
  correctiveActionPlan: string;
  responsibleOfficerId: string;
  targetResolutionDate: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'IN_PROGRESS' | 'IMPLEMENTED' | 'VERIFIED' | 'CLOSED';
  verificationNotes?: string;
  evidenceAttachmentIds: string[];
  createdByUserId: string;
  verifiedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export type ReportingFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'SEMI_ANNUAL' | 'ANNUAL' | 'ADHOC';

export interface ReportingPeriod {
  id: string;
  periodCode: string;
  label: string;
  frequency: ReportingFrequency;
  gregorianYear: string;
  ethiopianFiscalYear: string;
  startDate: string;
  endDate: string;
  submissionDeadline: string;
  approvalDeadline: string;
  status: 'UPCOMING' | 'OPEN' | 'GRACE_PERIOD' | 'CLOSED' | 'ARCHIVED';
  allowIncompleteSubmission: boolean;
  responsibleUnit: string;
}

export type ReportTemplateCategory = 'A_INSTITUTIONAL' | 'B_OPERATIONAL' | 'C_PLANNING' | 'D_GEOGRAPHIC' | 'E_MODULE' | 'F_GOVERNANCE';

export type O4FieldType =
  | 'SHORT_TEXT'
  | 'LONG_TEXT'
  | 'INTEGER'
  | 'DECIMAL'
  | 'PERCENTAGE'
  | 'CURRENCY_ETB'
  | 'DATE'
  | 'DATE_RANGE'
  | 'DROPDOWN'
  | 'MULTI_SELECT'
  | 'CHECKBOX'
  | 'RADIO'
  | 'YES_NO'
  | 'GEOGRAPHIC_LOCATION'
  | 'NUMERIC_INDICATOR'
  | 'CALCULATED_FIELD'
  | 'REPEATING_TABLE'
  | 'FILE_ATTACHMENT'
  | 'SIGNATURE_APPROVAL';

export type O4ValueOrigin = 'AUTO_RETRIEVED' | 'MANUAL_ENTRY' | 'CALCULATED' | 'VERIFIED' | 'UNAVAILABLE';

export interface ReportSection {
  id: string;
  title: string;
  order: number;
  description: string;
  narrativePrompt?: string;
  autoDataSource?: 'RECORDS' | 'PLANNING' | 'INDICATORS' | 'BUDGET' | 'CORRECTIVE_ACTIONS' | 'GEOGRAPHY' | 'STOCK' | 'NONE';
  confidential?: boolean;
}

export interface ReportTemplateVersion {
  versionNumber: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  publishedAt?: number;
  publishedByUserId?: string;
  changeNote: string;
  sections: ReportSection[];
}

export interface ReportTemplate {
  id: string;
  templateCode: string;
  name: string;
  category: ReportTemplateCategory;
  moduleScope?: ModuleCode | 'ALL';
  frequency: ReportingFrequency;
  confidentiality: ConfidentialityTier;
  description: string;
  currentVersion: number;
  versions: ReportTemplateVersion[];
  createdByUserId: string;
  updatedAt: number;
}

export interface ReportSubmission {
  id: string;
  submittedByUserId: string;
  submittedByName: string;
  submittedAt: number;
  completionPct: number;
  incompleteAcknowledgement?: string;
  note: string;
}

export interface ReportReview {
  id: string;
  reviewerUserId: string;
  reviewerName: string;
  reviewerRole: RoleCode;
  decision: 'VERIFIED' | 'RETURNED' | 'COMMENTED';
  comment: string;
  reviewedAt: number;
}

export interface ReportApproval {
  id: string;
  approverUserId: string;
  approverName: string;
  approverRole: RoleCode;
  decision: 'APPROVED' | 'REJECTED';
  comment: string;
  approvedAt: number;
}

export interface ReportAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  addedAt: number;
  addedByUserId: string;
}

export interface ReportAuditEvent {
  id: string;
  action: string;
  actorUserId: string;
  actorName: string;
  timestamp: number;
  detail: string;
}

export type ReportLifecycleStatus =
  | 'DRAFT'
  | 'INCOMPLETE_DRAFT'
  | 'VALIDATED'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'RETURNED_FOR_CORRECTION'
  | 'VERIFIED'
  | 'APPROVED'
  | 'ARCHIVED';

export interface Report {
  id: string;
  reportCode: string;
  title: string;
  templateId: string;
  templateCode: string;
  templateVersion: number;
  category: ReportTemplateCategory;
  moduleScope: ModuleCode | 'ALL';
  reportingPeriodId: string;
  reportingPeriodLabel: string;
  locationId: string;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  approvedPlanId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  reportingTier?: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
  revisionOfReportId?: string;
  periodOverrideReason?: string;
  confidentiality: ConfidentialityTier;
  status: ReportLifecycleStatus;
  isIncompleteSubmission: boolean;
  executiveSummary: string;
  keyFindings: string;
  challengesAndBottlenecks: string;
  recommendations: string;
  sectionResponses: Record<string, string>;
  dataSummarySnapshot: {
    recordsCount: number;
    verifiedRecordsCount: number;
    indicatorsCount: number;
    linkedPlanIds: string[];
    linkedCorrectiveActionIds: string[];
    totalBudgetEtb: number | null;
    totalActualEtb: number | null;
    missingDataWarnings: string[];
  };
  submissions: ReportSubmission[];
  reviews: ReportReview[];
  approvals: ReportApproval[];
  attachments: ReportAttachment[];
  auditEvents: ReportAuditEvent[];
  returnReason?: string;
  organizationUnitId: string;
  createdByUserId: string;
  approvedByUserId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface O4FieldDefinition {
  id: string;
  fieldCode: string;
  label: string;
  type: O4FieldType;
  required: boolean;
  helpText?: string;
  unit?: string;
  options?: string[];
  defaultValue?: string | number | boolean | string[];
  formula?: string; // Safe arithmetic referencing other O4 fieldCodes
  autoSourceKey?: string; // e.g. 'KPI_COUNT', 'APPROVED_RECORDS_COUNT', 'STOCK_LOW_COUNT', 'PLANS_AVG_PROGRESS'
  min?: number;
  max?: number;
  columns?: Array<{ colKey: string; label: string; type: 'TEXT' | 'NUMBER' | 'PERCENTAGE' | 'CURRENCY_ETB' }>;
}

export interface O4SectionDefinition {
  id: string;
  code: string;
  title: string;
  order: number;
  description: string;
  fields: O4FieldDefinition[];
}

export interface O4TemplateVersion {
  versionNumber: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  publishedAt?: number;
  publishedByUserId?: string;
  changeNote: string;
  sections: O4SectionDefinition[];
}

export interface O4Template {
  id: string;
  templateCode: string;
  name: string;
  description: string;
  officialReferenceStatus: 'AWAITING_OFFICIAL_SPECIFICATION' | 'OFFICIAL_VERIFIED';
  awaitingOfficialConfirmation: boolean;
  applicableFrequencies: ReportingFrequency[];
  defaultConfidentiality: ConfidentialityTier;
  currentVersion: number;
  versions: O4TemplateVersion[];
  createdByUserId: string;
  updatedAt: number;
}

export interface O4FieldValue {
  fieldId: string;
  fieldCode: string;
  value: string | number | boolean | string[] | Array<Record<string, string | number>> | null;
  origin: O4ValueOrigin;
  manualOverride: boolean;
  formulaUsed?: string;
  sourceValuesSnapshot?: Record<string, number | null>;
  computedAt?: number;
  verifiedByUserId?: string;
  note?: string;
}

export interface O4Report {
  id: string;
  o4ReportCode: string;
  title: string;
  o4TemplateId: string;
  o4TemplateCode: string;
  o4TemplateName: string;
  o4TemplateVersion: number; // Locked historical template version
  frozenSectionsSnapshot: O4SectionDefinition[]; // Guarantees historical reports retain exact structure
  awaitingOfficialConfirmation: boolean;
  reportingPeriodId: string;
  reportingPeriodLabel: string;
  locationId: string;
  department: string;
  departmentCode?: string;
  orgUnitId?: string;
  approvedPlanId?: string;
  canonicalActivityId?: string;
  subactivityId?: string;
  reportingTier?: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY' | 'WEEKLY';
  revisionOfReportId?: string;
  periodOverrideReason?: string;
  confidentiality: ConfidentialityTier;
  status: ReportLifecycleStatus;
  fieldValues: Record<string, O4FieldValue>;
  narrativeNote: string;
  signOffPreparedBy?: string;
  signOffReviewedBy?: string;
  signOffApprovedBy?: string;
  attachments: ReportAttachment[];
  reviews: ReportReview[];
  approvals: ReportApproval[];
  returnReason?: string;
  organizationUnitId: string;
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
}

export interface CentralAppState {
  schemaVersion: number;
  saveRevision?: number;
  lastAckRevision?: number;
  lastSavedAt: number;
  currentUserId: string;
  users: UserAccount[];
  config: OrganizationConfig;
  preferences: LocalWorkspacePreferences;
  locations: LocationUnit[];
  locationBaselineCompacted?: boolean;
  locationBaselineVersion?: string;
  deletedBaselineLocationIds?: string[];
  geoJsonBoundaries: GeoJSONFeatureCollection;
  preGeoImportSnapshot?: GeoImportSnapshot;
  records: OperationalRecord[];
  tasks: TaskRecord[];
  hrStaff: HrStaffRecord[];
  indicators: IndicatorRecord[];
  documents: DocumentRecord[];
  documentDistributions: DocumentDistributionRecord[];
  notifications: NotificationAlert[];
  auditLog: AuditEntry[];
  weatherCache: WeatherCacheEntry[];
  cropCalendarPlans: CropCalendarPlan[];
  encryptedVaults: {
    m15CasesCipher?: string;
    m15DocsCipher?: string;
    hrRecordsCipher?: string;
    vaultKeyEpoch?: number;
  };
  migrationReport?: MigrationExceptionReport;
  quarantinedRecords?: Array<{ entityType: string; reason: string; raw: unknown }>;
  // Planning & Reporting Management System collections (Schema v5)
  strategicPlans: StrategicPlan[];
  annualPlans: AnnualPlan[];
  quarterlyPlans: QuarterlyPlan[];
  monthlyPlans: MonthlyPlan[];
  weeklyPlans: WeeklyPlan[];
  plannedActivities: PlannedActivity[];
  performanceIndicators: PerformanceIndicator[];
  monitoringRecords: MonitoringRecord[];
  budgetAllocations: BudgetAllocation[];
  correctiveActions: CorrectiveAction[];
  reportingPeriods: ReportingPeriod[];
  reportTemplates: ReportTemplate[];
  reports: Report[];
  o4Templates: O4Template[];
  o4Reports: O4Report[];
  // Standardized Planning & Reporting System (Schema v6)
  standardizedTemplates: import('./standardizedReporting').StandardizedTemplate[];
  standardizedReports: import('./standardizedReporting').StandardizedReportInstance[];
  moduleIntegrationMappings: import('./standardizedReporting').ModuleIntegrationMapping[];
  // Offline-only local governance collections consolidated from SQLite
  configurationVersions?: import('../lib/institutionalConfig').ConfigurationVersionSnapshot[];
  delegations?: import('../lib/workflowEngine').WorkflowDelegationRecord[];
  escalations?: import('../lib/workflowEngine').WorkflowEscalationRecord[];
  userRoleGrants?: import('../lib/institutionalConfig').UserRoleGrantRecord[];
  roleReconciliation?: import('../data/approvedBaseline/referenceRegisters').RoleReconciliationEntry[];
  institutionalDecisions?: import('../data/approvedBaseline/referenceRegisters').InstitutionalDecisionEntry[];
}

export interface SaveOperationResult {
  ok: boolean;
  error?: string;
  errorCode?: string;
  clientMutationId?: string;
}

export * from './standardizedReporting';
