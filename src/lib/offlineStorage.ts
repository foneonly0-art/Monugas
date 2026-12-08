import { OROMIA_DATASET_VINTAGE, OROMIA_GEOJSON_BOUNDARIES, OROMIA_LOCATIONS } from '../data/oromiaData';
import type {
  CentralAppState,
  DocumentRecord,
  DocumentTemplateType,
  LocationUnit,
  MigrationExceptionReport,
  OperationalRecord,
} from '../types/bqqu';
import {
  decryptConfidentialText,
  encryptConfidentialText,
  redactPlaintextConfidentialFields,
  setNativeVaultMasterKey,
  sha256Hex,
} from './cryptoVault';
import {
  type DurableWriteResult,
  type PersistedAttachmentRecord,
  STORE_ATTACHMENTS,
  isIndexedDbActive,
  openOfflineDurableDb,
  readAppStateFromIdb,
  recordRedactedPersistenceDiagnostic,
  resolveIndexedDbFactory,
  saveAppStateToIdb,
} from './indexedDbRepository';
import { generateLocationId } from './locationIds';

export const STATE_STORAGE_KEY = 'BQQU_SMART_STATE';
export const LKG_STORAGE_KEY = 'BQQU_SMART_STATE_LKG';
export const PRE_MIGRATION_SNAPSHOT_KEY = 'BQQU_SMART_PRE_MIGRATION_SNAPSHOT';
export const PRE_RESTORE_SNAPSHOT_KEY = 'BQQU_SMART_PRE_RESTORE_SNAPSHOT';
export const NATIVE_ASYNC_STORAGE_KEY = '@bqqu_smart/state';
export const NATIVE_QUEUE_ASYNC_STORAGE_KEY = '@bqqu_smart/sync_queue_v2';
export const CURRENT_SCHEMA_VERSION = 6;

export interface NativeBridgeDiagnostics {
  isExpoWebView: boolean;
  nativeStorageKey: string;
  currentRevision: number;
  lastAckRevision: number;
  lastAckAt: number | null;
  lastBridgeReceivedRevision: number;
  lastBridgeReceivedAt: number | null;
  pendingWrites: number;
  lastError: string | null;
  recoveredFromLkg: boolean;
  reconciliationNote: string | null;
}

const pendingRevisions = new Set<number>();

interface PendingNativeSaveAck {
  resolve: (info: { revision: number; savedAt: number; mirrorOnly?: boolean }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const pendingNativeSaveAcks = new Map<number, PendingNativeSaveAck>();

const diagnostics: NativeBridgeDiagnostics = {
  isExpoWebView:
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }).ReactNativeWebView),
  nativeStorageKey: NATIVE_ASYNC_STORAGE_KEY,
  currentRevision: 0,
  lastAckRevision: 0,
  lastAckAt: null,
  lastBridgeReceivedRevision: 0,
  lastBridgeReceivedAt: null,
  pendingWrites: 0,
  lastError: null,
  recoveredFromLkg: false,
  reconciliationNote: null,
};

function syncExpoDetection(): boolean {
  const detected =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }).ReactNativeWebView);
  diagnostics.isExpoWebView = detected;
  return detected;
}

export function getBridgeDiagnostics(): NativeBridgeDiagnostics {
  syncExpoDetection();
  return {
    ...diagnostics,
    pendingWrites: pendingRevisions.size,
  };
}

export function resetBridgeDiagnosticsForTests(): void {
  pendingRevisions.clear();
  for (const [, pending] of pendingNativeSaveAcks) {
    clearTimeout(pending.timer);
  }
  pendingNativeSaveAcks.clear();
  diagnostics.currentRevision = 0;
  diagnostics.lastAckRevision = 0;
  diagnostics.lastAckAt = null;
  diagnostics.lastBridgeReceivedRevision = 0;
  diagnostics.lastBridgeReceivedAt = null;
  diagnostics.pendingWrites = 0;
  diagnostics.lastError = null;
  diagnostics.recoveredFromLkg = false;
  diagnostics.reconciliationNote = null;
}

// Pending native attachment RPC requests
interface PendingNativeRpc {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const pendingNativeRpcs = new Map<string, PendingNativeRpc>();

function callNativeBridgeRpc(
  payload: Record<string, unknown>,
  timeoutMs = 5000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (!syncExpoDetection()) {
      reject(new Error('Expo ReactNativeWebView bridge unavailable.'));
      return;
    }
    const requestId = `rpc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const timer = setTimeout(() => {
      pendingNativeRpcs.delete(requestId);
      reject(new Error(`Native bridge timeout for ${String(payload.type)}`));
    }, timeoutMs);
    pendingNativeRpcs.set(requestId, { resolve, reject, timer });
    postNativeBridgeMessage({ ...payload, requestId });
  });
}

let baselineLocationsByIdCache: Map<string, LocationUnit> | null = null;
function getBaselineLocationsById(): Map<string, LocationUnit> {
  if (!baselineLocationsByIdCache) {
    baselineLocationsByIdCache = new Map(OROMIA_LOCATIONS.map((l) => [l.id, l]));
  }
  return baselineLocationsByIdCache;
}

function isSameAsBaselineLocation(loc: LocationUnit, base: LocationUnit): boolean {
  if (loc === base) return true;
  return (
    loc.code === base.code &&
    (loc.officialCode ?? undefined) === (base.officialCode ?? undefined) &&
    (loc.codabPcode ?? undefined) === (base.codabPcode ?? undefined) &&
    (loc.csaWcode ?? undefined) === (base.csaWcode ?? undefined) &&
    loc.name === base.name &&
    (loc.englishName ?? loc.name) === (base.englishName ?? base.name) &&
    (loc.afaanOromoName ?? loc.name) === (base.afaanOromoName ?? base.name) &&
    loc.level === base.level &&
    (loc.administrativeType ?? undefined) === (base.administrativeType ?? undefined) &&
    (loc.parentId ?? undefined) === (base.parentId ?? undefined) &&
    (loc.regionId ?? undefined) === (base.regionId ?? undefined) &&
    (loc.zoneId ?? undefined) === (base.zoneId ?? undefined) &&
    (loc.woredaId ?? undefined) === (base.woredaId ?? undefined) &&
    (loc.kebeleId ?? undefined) === (base.kebeleId ?? undefined) &&
    loc.latitude === base.latitude &&
    loc.longitude === base.longitude &&
    (loc.verificationStatus ?? 'VERIFIED') === (base.verificationStatus ?? 'VERIFIED') &&
    (loc.isProvisional ?? false) === (base.isProvisional ?? false) &&
    (loc.coordinateQuality ?? 'CENTROID_ESTIMATED') === (base.coordinateQuality ?? 'CENTROID_ESTIMATED') &&
    (loc.boundaryQuality ?? 'NONE') === (base.boundaryQuality ?? 'NONE') &&
    loc.active === base.active &&
    loc.organizationUnitId === base.organizationUnitId
  );
}

/**
 * Losslessly delta-compresses unmodified static OROMIA_LOCATIONS rows before persisting to
 * localStorage / IndexedDB / WebView bridge so 7,205 geographic units stay well within the
 * browser 5MB localStorage quota while preserving every edited, verified, custom, or deleted unit.
 */
export function compactStateForPersistence(state: CentralAppState): CentralAppState {
  if (!Array.isArray(state.locations) || state.locations.length < 100) {
    return state;
  }
  const baseById = getBaselineLocationsById();
  const deltaLocations: LocationUnit[] = [];
  const presentIds = new Set<string>();

  for (const loc of state.locations) {
    presentIds.add(loc.id);
    const base = baseById.get(loc.id);
    if (!base || !isSameAsBaselineLocation(loc, base)) {
      deltaLocations.push(loc);
    }
  }

  const deletedBaselineIds: string[] = [];
  for (const base of OROMIA_LOCATIONS) {
    if (!presentIds.has(base.id)) {
      deletedBaselineIds.push(base.id);
    }
  }

  // If this looks like a synthetic partial subset rather than the full baseline, store verbatim
  if (deletedBaselineIds.length > 250) {
    return state;
  }

  return {
    ...state,
    locations: deltaLocations,
    locationBaselineCompacted: true,
    locationBaselineVersion: OROMIA_DATASET_VINTAGE.version,
    ...(deletedBaselineIds.length > 0 ? { deletedBaselineLocationIds: deletedBaselineIds } : {}),
  };
}

/**
 * Structural validation for any parsed JSON candidate before using or replacing active state.
 */
export function validateCentralStateStructure(raw: unknown): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['State payload is not a valid JSON object.'] };
  }
  const obj = raw as Record<string, unknown>;
  const hasCoreCollection =
    Array.isArray(obj.records) ||
    Array.isArray(obj.locations) ||
    Array.isArray(obj.documents) ||
    Array.isArray(obj.users);
  if (!hasCoreCollection) {
    errors.push('Missing core application collections (records, locations, documents, or users).');
  }
  if (obj.records !== undefined && !Array.isArray(obj.records)) {
    errors.push('Field "records" must be an array.');
  }
  if (obj.locations !== undefined && !Array.isArray(obj.locations)) {
    errors.push('Field "locations" must be an array.');
  }
  if (obj.documents !== undefined && !Array.isArray(obj.documents)) {
    errors.push('Field "documents" must be an array.');
  }
  if (obj.config !== undefined && (typeof obj.config !== 'object' || obj.config === null)) {
    errors.push('Field "config" must be an object.');
  }
  return { valid: errors.length === 0, errors };
}

export function validateMigratedAppState(state: CentralAppState): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (typeof state.schemaVersion !== 'number' || state.schemaVersion < CURRENT_SCHEMA_VERSION) {
    errors.push(`Invalid schemaVersion (${String(state.schemaVersion)}).`);
  }
  if (!state.config || typeof state.config.organizationName !== 'string') {
    errors.push('Missing institutional organization configuration.');
  }
  if (!Array.isArray(state.users) || state.users.length === 0) {
    errors.push('State must retain at least one user account.');
  }
  if (!Array.isArray(state.locations) || state.locations.length === 0) {
    errors.push('State must retain Oromia administrative locations.');
  }
  if (
    !Array.isArray(state.records) ||
    !Array.isArray(state.documents) ||
    !Array.isArray(state.tasks) ||
    !Array.isArray(state.auditLog)
  ) {
    errors.push('Core entity arrays missing after schema migration.');
  }
  return { valid: errors.length === 0, errors };
}

type SequentialMigrationStep = (
  draft: Record<string, unknown>,
  fallbackSeed: CentralAppState,
  repairedReferences: string[],
  warnings: string[]
) => Record<string, unknown>;

const SEQUENTIAL_MIGRATION_STEPS: Array<{ toVersion: number; apply: SequentialMigrationStep }> = [
  {
    toVersion: 2,
    apply: (draft, fallbackSeed, repairedReferences) => {
      if (!Array.isArray(draft.tasks)) draft.tasks = fallbackSeed.tasks;
      if (!Array.isArray(draft.auditLog)) draft.auditLog = fallbackSeed.auditLog;
      if (draft.preferences === undefined || typeof draft.preferences !== 'object') {
        draft.preferences = fallbackSeed.preferences;
        repairedReferences.push('v1->v2: initialized user workspace preferences.');
      }
      return draft;
    },
  },
  {
    toVersion: 3,
    apply: (draft, fallbackSeed, repairedReferences) => {
      if (!Array.isArray(draft.hrStaff)) draft.hrStaff = fallbackSeed.hrStaff;
      if (!Array.isArray(draft.indicators)) draft.indicators = fallbackSeed.indicators;
      if (!Array.isArray(draft.documentDistributions)) {
        draft.documentDistributions = fallbackSeed.documentDistributions;
        repairedReferences.push('v2->v3: initialized document distribution ledger.');
      }
      return draft;
    },
  },
  {
    toVersion: 4,
    apply: (draft, fallbackSeed) => {
      if (!Array.isArray(draft.weatherCache)) draft.weatherCache = fallbackSeed.weatherCache;
      if (!Array.isArray(draft.cropCalendarPlans)) draft.cropCalendarPlans = fallbackSeed.cropCalendarPlans;
      if (!draft.encryptedVaults || typeof draft.encryptedVaults !== 'object') {
        draft.encryptedVaults = {};
      }
      return draft;
    },
  },
  {
    toVersion: 5,
    apply: (draft, fallbackSeed, repairedReferences) => {
      if (!Array.isArray(draft.strategicPlans)) draft.strategicPlans = fallbackSeed.strategicPlans;
      if (!Array.isArray(draft.annualPlans)) draft.annualPlans = fallbackSeed.annualPlans;
      if (!Array.isArray(draft.quarterlyPlans)) draft.quarterlyPlans = fallbackSeed.quarterlyPlans;
      if (!Array.isArray(draft.monthlyPlans)) draft.monthlyPlans = fallbackSeed.monthlyPlans;
      if (!Array.isArray(draft.weeklyPlans)) draft.weeklyPlans = fallbackSeed.weeklyPlans;
      if (!Array.isArray(draft.o4Templates)) draft.o4Templates = fallbackSeed.o4Templates;
      if (!Array.isArray(draft.o4Reports)) draft.o4Reports = fallbackSeed.o4Reports;
      if (!Array.isArray(draft.reportingPeriods)) {
        draft.reportingPeriods = fallbackSeed.reportingPeriods;
        repairedReferences.push('v4->v5: initialized planning hierarchy & O4 reporting schema.');
      }
      return draft;
    },
  },
  {
    toVersion: 6,
    apply: (draft, fallbackSeed, repairedReferences) => {
      if (!Array.isArray(draft.standardizedTemplates)) {
        draft.standardizedTemplates = fallbackSeed.standardizedTemplates;
      }
      if (!Array.isArray(draft.standardizedReports)) {
        draft.standardizedReports = fallbackSeed.standardizedReports;
      }
      if (!Array.isArray(draft.moduleIntegrationMappings)) {
        draft.moduleIntegrationMappings = fallbackSeed.moduleIntegrationMappings;
        repairedReferences.push('v5->v6: initialized standardized A-E reporting templates & mappings.');
      }
      return draft;
    },
  },
];

/**
 * Explicit Sequential Schema Migration Pipeline (v1 -> v2 -> v3 -> v4 -> v5 -> v6):
 * - Validates input JSON before modifying state.
 * - Preserves recoverable pre-migration snapshot before mutation.
 * - Never silently discards corrupted entries (quarantines them into quarantinedRecords).
 * - Never injects demo seed records into existing production state arrays.
 * - Validates migrated output before returning and recovers safely on failure.
 */
export function migrateAppState(raw: unknown, fallbackSeed: CentralAppState): CentralAppState {
  const structureCheck = validateCentralStateStructure(raw);
  if (!structureCheck.valid) {
    diagnostics.lastError = `Invalid state structure rejected: ${structureCheck.errors.join(' ')}`;
    return fallbackSeed;
  }

  const sourceObj = raw as Record<string, unknown>;
  const rawVersion = typeof sourceObj.schemaVersion === 'number' && Number.isFinite(sourceObj.schemaVersion)
    ? Math.max(1, Math.floor(sourceObj.schemaVersion))
    : 1;
  const fromVersion = rawVersion;

  // Create pre-migration recoverable snapshot if upgrading (redacting confidential M15/HR plaintext)
  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    try {
      const redactedRaw =
        typeof sourceObj === 'object' && sourceObj !== null && Array.isArray(sourceObj.records)
          ? redactPlaintextConfidentialFields(sourceObj as unknown as CentralAppState)
          : sourceObj;
      localStorage.setItem(
        PRE_MIGRATION_SNAPSHOT_KEY,
        JSON.stringify({
          capturedAt: Date.now(),
          fromVersion,
          rawState: redactedRaw,
        })
      );
    } catch {
      // Ignore storage quota issues during test runtimes
    }
  }

  try {
    const repairedReferences: string[] = [];
    const warnings: string[] = [];
    const quarantinedRecords: Array<{ entityType: string; reason: string; raw: unknown }> = Array.isArray(
      sourceObj.quarantinedRecords
    )
      ? [...(sourceObj.quarantinedRecords as Array<{ entityType: string; reason: string; raw: unknown }>)]
      : [];

    // Preserve unknown compatible top-level properties alongside known fields
    let working: Record<string, unknown> = { ...sourceObj };

    // Execute explicit sequential schema steps up to CURRENT_SCHEMA_VERSION
    for (const step of SEQUENTIAL_MIGRATION_STEPS) {
      if (fromVersion < step.toVersion) {
        working = step.apply(working, fallbackSeed, repairedReferences, warnings);
      }
    }

  const isCompactedBaseline = working.locationBaselineCompacted === true;
  const deletedBaselineSet = new Set<string>(
    Array.isArray(working.deletedBaselineLocationIds)
      ? (working.deletedBaselineLocationIds as string[])
      : []
  );

  // Validate and normalize LocationUnits first
  const rawLocations = isCompactedBaseline
    ? (Array.isArray(working.locations) ? working.locations : [])
    : Array.isArray(working.locations) && working.locations.length > 0
      ? working.locations
      : OROMIA_LOCATIONS;

  const normalizedDeltaLocations: LocationUnit[] = [];
  for (const item of rawLocations) {
    if (!item || typeof item !== 'object') {
      quarantinedRecords.push({
        entityType: 'LOCATION',
        reason: 'Non-object location entry during migration',
        raw: item,
      });
      continue;
    }
    const loc = item as Partial<LocationUnit> & Record<string, unknown>;
    if (!loc.name || !loc.level) {
      quarantinedRecords.push({
        entityType: 'LOCATION',
        reason: 'Location entry missing required name or level',
        raw: item,
      });
      continue;
    }
    const stableId =
      loc.id ||
      generateLocationId(
        {
          officialCode: loc.officialCode,
          code: loc.code,
          name: loc.name,
          level: loc.level,
          administrativeType: loc.administrativeType,
          parentId: loc.parentId,
        },
        normalizedDeltaLocations.length > 0 ? normalizedDeltaLocations : OROMIA_LOCATIONS
      );
    if (!loc.id) {
      repairedReferences.push(`Assigned deterministic ID ${stableId} to legacy location "${loc.name}".`);
    }
    normalizedDeltaLocations.push({
      ...(loc as LocationUnit),
      id: stableId,
      code: loc.code || loc.officialCode || stableId.toUpperCase(),
      verificationStatus: loc.verificationStatus || 'VERIFIED',
      coordinateQuality: loc.coordinateQuality || 'CENTROID_ESTIMATED',
      active: loc.active !== false,
      organizationUnitId: loc.organizationUnitId || fallbackSeed.config.organizationUnitId,
      createdByUserId: loc.createdByUserId || 'migration',
      createdAt: typeof loc.createdAt === 'number' ? loc.createdAt : Date.now(),
      updatedAt: typeof loc.updatedAt === 'number' ? loc.updatedAt : Date.now(),
    });
  }

  let normalizedLocations: LocationUnit[];
  if (isCompactedBaseline) {
    const deltaById = new Map(normalizedDeltaLocations.map((l) => [l.id, l]));
    normalizedLocations = [];
    for (const baseLoc of OROMIA_LOCATIONS) {
      if (deletedBaselineSet.has(baseLoc.id)) continue;
      const override = deltaById.get(baseLoc.id);
      if (override) {
        normalizedLocations.push({
          ...baseLoc,
          ...override,
          canonicalLevel: override.canonicalLevel || baseLoc.canonicalLevel,
          parentAncestryPath: override.parentAncestryPath || baseLoc.parentAncestryPath,
          isProvisional: override.verificationStatus
            ? override.verificationStatus === 'UNVERIFIED'
            : baseLoc.isProvisional,
        });
        deltaById.delete(baseLoc.id);
      } else {
        normalizedLocations.push(baseLoc);
      }
    }
    for (const customLoc of deltaById.values()) {
      normalizedLocations.push(customLoc);
    }
  } else {
    normalizedLocations = normalizedDeltaLocations;
  }

  const prevConfig = (working.config as Partial<CentralAppState['config']>) || {};
  const isBaselineUpgrade =
    prevConfig.geoDatasetVersion !== fallbackSeed.config.geoDatasetVersion && !working.preGeoImportSnapshot;

  if (isBaselineUpgrade) {
    const existingLocMap = new Map(normalizedLocations.map((l, idx) => [l.id, idx]));
    for (const baseLoc of OROMIA_LOCATIONS) {
      const existingIdx = existingLocMap.get(baseLoc.id);
      if (existingIdx === undefined) {
        normalizedLocations.push(baseLoc);
        existingLocMap.set(baseLoc.id, normalizedLocations.length - 1);
      } else {
        const cur = normalizedLocations[existingIdx];
        normalizedLocations[existingIdx] = {
          ...baseLoc,
          ...cur,
          canonicalLevel: cur.canonicalLevel || baseLoc.canonicalLevel,
          parentAncestryPath: cur.parentAncestryPath || baseLoc.parentAncestryPath,
          isProvisional: cur.verificationStatus ? cur.verificationStatus === 'UNVERIFIED' : baseLoc.isProvisional,
        };
      }
    }
    working.config = {
      ...prevConfig,
      geoDatasetVersion: fallbackSeed.config.geoDatasetVersion,
    };
  }

  const locationIdSet = new Set(normalizedLocations.map((l) => l.id));

  // Sequential step v1 -> v2: repair legacy documents & operational records without dropping valid rows
  const hasExistingRecordsArray = Array.isArray(working.records);
  const migratedRecords: OperationalRecord[] = [];
  if (hasExistingRecordsArray) {
    for (const item of working.records as unknown[]) {
      if (!item || typeof item !== 'object') {
        quarantinedRecords.push({ entityType: 'RECORD', reason: 'Non-object record entry', raw: item });
        continue;
      }
      const rec = item as Partial<OperationalRecord> & Record<string, unknown>;
      if (!rec.id || !rec.module) {
        quarantinedRecords.push({
          entityType: 'RECORD',
          reason: 'Operational record missing id or module',
          raw: item,
        });
        continue;
      }
      let locId = rec.locationId || 'loc-oromia';
      if (!locationIdSet.has(locId)) {
        repairedReferences.push(
          `Record ${rec.referenceCode || rec.id}: legacy locationId "${locId}" remapped to "loc-oromia" for referential integrity.`
        );
        locId = 'loc-oromia';
      }
      migratedRecords.push({
        ...(rec as OperationalRecord),
        locationId: locId,
        reportingPeriod: rec.reportingPeriod || fallbackSeed.config.activeReportingPeriod,
        confidentiality:
          rec.module === 'M15'
            ? 'CONFIDENTIAL_M15'
            : rec.confidentiality || 'PUBLIC_INTERNAL',
        status: rec.status || 'DRAFT',
      });
    }
  } else {
    warnings.push('No prior records array existed; initialized from institutional defaults.');
  }

  // Migrate documents & repair legacy templateType === 'BRIEF' -> 'ME_BRIEF'
  const hasExistingDocsArray = Array.isArray(working.documents);
  const migratedDocs: DocumentRecord[] = [];
  if (hasExistingDocsArray) {
    for (const item of working.documents as unknown[]) {
      if (!item || typeof item !== 'object') {
        quarantinedRecords.push({ entityType: 'DOCUMENT', reason: 'Non-object document entry', raw: item });
        continue;
      }
      const doc = item as Partial<DocumentRecord> & { templateType?: string } & Record<string, unknown>;
      if (!doc.id || !doc.docCode) {
        quarantinedRecords.push({
          entityType: 'DOCUMENT',
          reason: 'Document missing id or docCode',
          raw: item,
        });
        continue;
      }
      let tpl: string = String(doc.templateType || 'FIELD_REPORT');
      if (tpl === 'BRIEF') {
        tpl = 'ME_BRIEF';
        repairedReferences.push(`Document ${doc.docCode}: migrated legacy template "BRIEF" -> "ME_BRIEF".`);
      }
      migratedDocs.push({
        ...(doc as DocumentRecord),
        templateType: tpl as DocumentTemplateType,
        versions: Array.isArray(doc.versions) ? doc.versions : [],
        attachments: Array.isArray(doc.attachments) ? doc.attachments : [],
        recipients: Array.isArray(doc.recipients) ? doc.recipients : [],
        currentVersion: typeof doc.currentVersion === 'number' ? doc.currentVersion : 1,
      });
    }
  }

  const baseGeo =
    working.geoJsonBoundaries &&
    typeof working.geoJsonBoundaries === 'object' &&
    Array.isArray((working.geoJsonBoundaries as CentralAppState['geoJsonBoundaries']).features) &&
    (working.geoJsonBoundaries as CentralAppState['geoJsonBoundaries']).features.length > 0
      ? (working.geoJsonBoundaries as CentralAppState['geoJsonBoundaries'])
      : OROMIA_GEOJSON_BOUNDARIES;

  const mergedGeoJsonBoundaries = isBaselineUpgrade
    ? {
        ...baseGeo,
        version: OROMIA_GEOJSON_BOUNDARIES.version,
        features: [
          ...baseGeo.features,
          ...OROMIA_GEOJSON_BOUNDARIES.features.filter(
            (bf) => !baseGeo.features.some((ef) => ef.properties?.id === bf.properties?.id)
          ),
        ],
      }
    : baseGeo;

  const merged: CentralAppState = {
    ...fallbackSeed,
    ...(working as Partial<CentralAppState>),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    saveRevision: typeof working.saveRevision === 'number' ? working.saveRevision : 1,
    lastAckRevision: typeof working.lastAckRevision === 'number' ? working.lastAckRevision : 0,
    config: {
      ...fallbackSeed.config,
      ...prevConfig,
      geoDatasetVersion: isBaselineUpgrade
        ? fallbackSeed.config.geoDatasetVersion
        : prevConfig.geoDatasetVersion || fallbackSeed.config.geoDatasetVersion,
    },
    preferences: {
      ...fallbackSeed.preferences,
      ...((working.preferences as Partial<CentralAppState['preferences']>) || {}),
    },
    locations: normalizedLocations,
    geoJsonBoundaries: mergedGeoJsonBoundaries,
    records: hasExistingRecordsArray ? migratedRecords : fallbackSeed.records,
    tasks: Array.isArray(working.tasks) ? (working.tasks as CentralAppState['tasks']) : fallbackSeed.tasks,
    hrStaff: Array.isArray(working.hrStaff) ? (working.hrStaff as CentralAppState['hrStaff']) : fallbackSeed.hrStaff,
    indicators: Array.isArray(working.indicators)
      ? (working.indicators as CentralAppState['indicators'])
      : fallbackSeed.indicators,
    documents: hasExistingDocsArray ? migratedDocs : fallbackSeed.documents,
    documentDistributions: Array.isArray(working.documentDistributions)
      ? (working.documentDistributions as CentralAppState['documentDistributions'])
      : fallbackSeed.documentDistributions,
    notifications: Array.isArray(working.notifications)
      ? (working.notifications as CentralAppState['notifications'])
      : fallbackSeed.notifications,
    auditLog: Array.isArray(working.auditLog) ? (working.auditLog as CentralAppState['auditLog']) : fallbackSeed.auditLog,
    weatherCache: Array.isArray(working.weatherCache)
      ? (working.weatherCache as CentralAppState['weatherCache'])
      : fallbackSeed.weatherCache,
    cropCalendarPlans: Array.isArray(working.cropCalendarPlans)
      ? (working.cropCalendarPlans as CentralAppState['cropCalendarPlans'])
      : fallbackSeed.cropCalendarPlans,
    encryptedVaults:
      working.encryptedVaults && typeof working.encryptedVaults === 'object'
        ? (working.encryptedVaults as CentralAppState['encryptedVaults'])
        : {},
    quarantinedRecords: quarantinedRecords.length > 0 ? quarantinedRecords : undefined,
    strategicPlans: Array.isArray(working.strategicPlans)
      ? (working.strategicPlans as CentralAppState['strategicPlans'])
      : fallbackSeed.strategicPlans,
    annualPlans: Array.isArray(working.annualPlans)
      ? (working.annualPlans as CentralAppState['annualPlans'])
      : fallbackSeed.annualPlans,
    quarterlyPlans: Array.isArray(working.quarterlyPlans)
      ? (working.quarterlyPlans as CentralAppState['quarterlyPlans'])
      : fallbackSeed.quarterlyPlans,
    monthlyPlans: Array.isArray(working.monthlyPlans)
      ? (working.monthlyPlans as CentralAppState['monthlyPlans'])
      : fallbackSeed.monthlyPlans,
    weeklyPlans: Array.isArray(working.weeklyPlans)
      ? (working.weeklyPlans as CentralAppState['weeklyPlans'])
      : fallbackSeed.weeklyPlans,
    plannedActivities: Array.isArray(working.plannedActivities)
      ? (working.plannedActivities as CentralAppState['plannedActivities'])
      : fallbackSeed.plannedActivities,
    performanceIndicators: Array.isArray(working.performanceIndicators)
      ? (working.performanceIndicators as CentralAppState['performanceIndicators'])
      : fallbackSeed.performanceIndicators,
    monitoringRecords: Array.isArray(working.monitoringRecords)
      ? (working.monitoringRecords as CentralAppState['monitoringRecords'])
      : fallbackSeed.monitoringRecords,
    budgetAllocations: Array.isArray(working.budgetAllocations)
      ? (working.budgetAllocations as CentralAppState['budgetAllocations'])
      : fallbackSeed.budgetAllocations,
    correctiveActions: Array.isArray(working.correctiveActions)
      ? (working.correctiveActions as CentralAppState['correctiveActions'])
      : fallbackSeed.correctiveActions,
    reportingPeriods: Array.isArray(working.reportingPeriods)
      ? (working.reportingPeriods as CentralAppState['reportingPeriods'])
      : fallbackSeed.reportingPeriods,
    reportTemplates: Array.isArray(working.reportTemplates)
      ? (working.reportTemplates as CentralAppState['reportTemplates'])
      : fallbackSeed.reportTemplates,
    reports: Array.isArray(working.reports)
      ? (working.reports as CentralAppState['reports'])
      : fallbackSeed.reports,
    o4Templates: Array.isArray(working.o4Templates)
      ? (working.o4Templates as CentralAppState['o4Templates'])
      : fallbackSeed.o4Templates,
    o4Reports: Array.isArray(working.o4Reports)
      ? (working.o4Reports as CentralAppState['o4Reports'])
      : fallbackSeed.o4Reports,
    standardizedTemplates: Array.isArray(working.standardizedTemplates)
      ? (working.standardizedTemplates as CentralAppState['standardizedTemplates'])
      : fallbackSeed.standardizedTemplates,
    standardizedReports: Array.isArray(working.standardizedReports)
      ? (working.standardizedReports as CentralAppState['standardizedReports'])
      : fallbackSeed.standardizedReports,
    moduleIntegrationMappings: Array.isArray(working.moduleIntegrationMappings)
      ? (working.moduleIntegrationMappings as CentralAppState['moduleIntegrationMappings'])
      : fallbackSeed.moduleIntegrationMappings,
    configurationVersions: Array.isArray(working.configurationVersions)
      ? (working.configurationVersions as CentralAppState['configurationVersions'])
      : fallbackSeed.configurationVersions,
    delegations: Array.isArray(working.delegations)
      ? (working.delegations as CentralAppState['delegations'])
      : fallbackSeed.delegations,
    escalations: Array.isArray(working.escalations)
      ? (working.escalations as CentralAppState['escalations'])
      : fallbackSeed.escalations,
  };
  delete merged.locationBaselineCompacted;
  delete merged.locationBaselineVersion;
  delete merged.deletedBaselineLocationIds;

  if (fromVersion < CURRENT_SCHEMA_VERSION || repairedReferences.length > 0 || quarantinedRecords.length > 0) {
    const report: MigrationExceptionReport = {
      fromVersion,
      toVersion: CURRENT_SCHEMA_VERSION,
      migratedAt: Date.now(),
      preservedRecords: merged.records.length,
      repairedReferences,
      quarantinedCount: quarantinedRecords.length,
      quarantinedEntries: quarantinedRecords.slice(0, 25).map((q) => ({
        entityType: q.entityType,
        reason: q.reason,
        rawPreview: JSON.stringify(q.raw).slice(0, 120),
      })),
      warnings,
    };
    merged.migrationReport = report;

    if (fromVersion < CURRENT_SCHEMA_VERSION) {
      merged.auditLog = [
        {
          id: `aud-mig-${Date.now()}`,
          timestamp: Date.now(),
          userId: merged.currentUserId,
          userName: 'System Migration Engine',
          roleCode: 'ADMIN',
          action: 'SCHEMA_MIGRATION',
          entityType: 'BACKUP',
          entityId: `v${fromVersion}-to-v${CURRENT_SCHEMA_VERSION}`,
          confidentiality: 'PUBLIC_INTERNAL',
          summary: `Migrated schema v${fromVersion} → v${CURRENT_SCHEMA_VERSION} (${report.preservedRecords} records preserved, ${report.repairedReferences.length} repairs, ${report.quarantinedCount} quarantined).`,
        },
        ...merged.auditLog,
      ];
    }
  }

    const postCheck = validateMigratedAppState(merged);
    if (!postCheck.valid) {
      diagnostics.lastError = `Migrated state failed validation: ${postCheck.errors.join(' ')}`;
      return fallbackSeed;
    }

    diagnostics.currentRevision = Math.max(diagnostics.currentRevision, merged.saveRevision || 0);
    diagnostics.lastAckRevision = Math.max(diagnostics.lastAckRevision, merged.lastAckRevision || 0);

    return merged;
  } catch (err) {
    diagnostics.lastError = `Schema migration failed cleanly with recovery fallback: ${
      err instanceof Error ? err.message : String(err)
    }`;
    return fallbackSeed;
  }
}

export function postNativeBridgeMessage(payload: Record<string, unknown>): boolean {
  if (typeof window === 'undefined') return false;
  const rnBridge = (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } })
    .ReactNativeWebView;
  if (!rnBridge || typeof rnBridge.postMessage !== 'function') {
    return false;
  }
  rnBridge.postMessage(JSON.stringify(payload));
  return true;
}

export function loadStateFromLocalStorage(fallbackSeed: CentralAppState): CentralAppState {
  try {
    const raw = localStorage.getItem(STATE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (validateCentralStateStructure(parsed).valid) {
        return migrateAppState(parsed, fallbackSeed);
      }
      diagnostics.lastError = 'Primary localStorage state failed structural validation; attempting LKG recovery.';
    }
  } catch (err) {
    diagnostics.lastError = `Primary state read failed: ${err instanceof Error ? err.message : String(err)}`;
  }

  // Fallback to Last-Known-Good recovery snapshot
  try {
    const lkg = localStorage.getItem(LKG_STORAGE_KEY);
    if (lkg) {
      const parsedLkg = JSON.parse(lkg);
      if (validateCentralStateStructure(parsedLkg).valid) {
        diagnostics.recoveredFromLkg = true;
        const recovered = migrateAppState(parsedLkg, fallbackSeed);
        try {
          localStorage.setItem(
            STATE_STORAGE_KEY,
            JSON.stringify(redactPlaintextConfidentialFields(recovered))
          );
        } catch {
          // Ignore quota issues during recovery repair
        }
        return recovered;
      }
    }
  } catch {
    // Ignore and fall back to pre-restore snapshot or seed
  }

  return fallbackSeed;
}

function writeLocalStorageDualKey(serialized: string): { webOk: boolean; error?: string } {
  try {
    localStorage.setItem(STATE_STORAGE_KEY, serialized);
  } catch (err) {
    // If localStorage is tight on 5MB quota, prune secondary backup snapshots first so primary persists
    try {
      localStorage.removeItem(PRE_MIGRATION_SNAPSHOT_KEY);
      localStorage.removeItem(PRE_RESTORE_SNAPSHOT_KEY);
      localStorage.setItem(STATE_STORAGE_KEY, serialized);
    } catch {
      try {
        localStorage.removeItem(LKG_STORAGE_KEY);
        localStorage.setItem(STATE_STORAGE_KEY, serialized);
      } catch (retryErr) {
        return {
          webOk: false,
          error: retryErr instanceof Error ? retryErr.message : String(retryErr || err),
        };
      }
    }
  }

  try {
    localStorage.setItem(LKG_STORAGE_KEY, serialized);
  } catch {
    // Primary key saved; LKG skipped due to quota ceiling
  }
  return { webOk: true };
}

export function stampCentralStateForSave(state: CentralAppState): {
  ok: boolean;
  revision: number;
  stampedState: CentralAppState;
  serialized: string;
  error?: string;
} {
  const nextRevision = Math.max(diagnostics.currentRevision, state.saveRevision || 0) + 1;
  const stamped: CentralAppState = redactPlaintextConfidentialFields({
    ...state,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    saveRevision: nextRevision,
    lastAckRevision: diagnostics.lastAckRevision,
    lastSavedAt: Date.now(),
  });
  try {
    const compactedForDisk = compactStateForPersistence(stamped);
    const serialized = JSON.stringify(compactedForDisk);
    return { ok: true, revision: nextRevision, stampedState: stamped, serialized };
  } catch (err) {
    const message = `State serialization failed: ${err instanceof Error ? err.message : String(err)}`;
    diagnostics.lastError = message;
    return { ok: false, revision: nextRevision, stampedState: stamped, serialized: '', error: message };
  }
}

export function mirrorSerializedStateToLocalStorage(serialized: string, revision: number): {
  webOk: boolean;
  error?: string;
} {
  diagnostics.currentRevision = Math.max(diagnostics.currentRevision, revision);
  return writeLocalStorageDualKey(serialized);
}

/**
 * Posts `{ type: 'persist', ... }` to ReactNativeWebView and awaits genuine `BQQU_SAVE_ACK`
 * from native FileSystem + AsyncStorage commit. `BQQU_BRIDGE_RECEIVED` does NOT resolve this promise.
 */
export function postAndAwaitNativePersist(params: {
  revision: number;
  timestamp: number;
  stateSerialized: string;
  syncQueueSerialized?: string;
  timeoutMs?: number;
}): Promise<{ ok: true; revision: number; savedAt: number; mirrorOnly?: boolean }> {
  return new Promise((resolve, reject) => {
    if (!syncExpoDetection()) {
      reject(new Error('Expo ReactNativeWebView bridge unavailable.'));
      return;
    }

    const timeoutMs = params.timeoutMs ?? 6000;
    pendingRevisions.add(params.revision);
    diagnostics.pendingWrites = pendingRevisions.size;

    const existingTimer = pendingNativeSaveAcks.get(params.revision);
    if (existingTimer) {
      clearTimeout(existingTimer.timer);
    }

    const timer = setTimeout(() => {
      pendingNativeSaveAcks.delete(params.revision);
      const errMsg = `Native storage persistence acknowledgement timed out after ${timeoutMs}ms for revision #${params.revision}.`;
      diagnostics.lastError = errMsg;
      recordRedactedPersistenceDiagnostic({
        operation: 'NATIVE_SAVE_ACK',
        phase: 'PERSISTENCE_FAILED',
        errorCode: 'NATIVE_BRIDGE_ACK_TIMEOUT',
        summary: errMsg,
      });
      reject(new Error(errMsg));
    }, timeoutMs);

    pendingNativeSaveAcks.set(params.revision, {
      resolve: (info) => resolve({ ok: true, ...info }),
      reject,
      timer,
    });

    try {
      const posted = postNativeBridgeMessage({
        type: 'persist',
        storageKey: NATIVE_ASYNC_STORAGE_KEY,
        queueStorageKey: NATIVE_QUEUE_ASYNC_STORAGE_KEY,
        webKey: STATE_STORAGE_KEY,
        revision: params.revision,
        timestamp: params.timestamp,
        state: params.stateSerialized,
        ...(params.syncQueueSerialized ? { syncQueue: params.syncQueueSerialized } : {}),
      });
      if (!posted) {
        clearTimeout(timer);
        pendingNativeSaveAcks.delete(params.revision);
        pendingRevisions.delete(params.revision);
        diagnostics.pendingWrites = pendingRevisions.size;
        reject(new Error('ReactNativeWebView.postMessage unavailable.'));
      }
    } catch (bridgeErr) {
      clearTimeout(timer);
      pendingNativeSaveAcks.delete(params.revision);
      pendingRevisions.delete(params.revision);
      diagnostics.pendingWrites = pendingRevisions.size;
      reject(bridgeErr instanceof Error ? bridgeErr : new Error(String(bridgeErr)));
    }
  });
}

/**
 * Authoritative async durable save:
 * 1. Commits stamped state to IndexedDB (`tx.oncomplete` required whenever IDB is available/strict).
 * 2. Updates `localStorage` primary/LKG mirror.
 * 3. In Expo WebView runtime, posts native persist payload and awaits genuine `BQQU_SAVE_ACK`.
 */
export async function saveStateDurableAsync(
  state: CentralAppState,
  options?: {
    syncQueueJson?: string;
    requireNativeAckIfExpo?: boolean;
    nativeAckTimeoutMs?: number;
  }
): Promise<DurableWriteResult<{ revision: number; stampedState: CentralAppState }>> {
  const prep = stampCentralStateForSave(state);
  if (!prep.ok) {
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'SERIALIZATION_FAILED',
      errorMessage: prep.error || 'State serialization failed.',
    };
  }

  const inExpo = syncExpoDetection();
  const idbActive = isIndexedDbActive();

  if (idbActive) {
    const idbRes = await saveAppStateToIdb({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      revision: prep.revision,
      stateJson: prep.serialized,
      savedAt: prep.stampedState.lastSavedAt,
    });
    if (!idbRes.ok || !idbRes.durableConfirmed) {
      diagnostics.lastError = idbRes.errorMessage || 'IndexedDB durable state commit failed.';
      return {
        ok: false,
        phase: 'PERSISTENCE_FAILED',
        storageLayer: 'NONE',
        durableConfirmed: false,
        errorCode: idbRes.errorCode || 'IDB_TX_ERROR',
        errorMessage: diagnostics.lastError,
      };
    }
  } else if (typeof window !== 'undefined' && !inExpo) {
    const errMsg = 'IndexedDB is unavailable in browser runtime; durable state write failed.';
    diagnostics.lastError = errMsg;
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'IDB_UNAVAILABLE',
      errorMessage: errMsg,
    };
  }

  diagnostics.currentRevision = Math.max(diagnostics.currentRevision, prep.revision);
  const webWrite = writeLocalStorageDualKey(prep.serialized);

  if (inExpo) {
    if (options?.requireNativeAckIfExpo !== false) {
      try {
        await postAndAwaitNativePersist({
          revision: prep.revision,
          timestamp: prep.stampedState.lastSavedAt,
          stateSerialized: prep.serialized,
          syncQueueSerialized: options?.syncQueueJson,
          timeoutMs: options?.nativeAckTimeoutMs ?? 6000,
        });
        diagnostics.lastError = null;
        return {
          ok: true,
          phase: 'NATIVE_STORAGE_ACKED',
          storageLayer: 'INDEXED_DB_AND_NATIVE',
          durableConfirmed: true,
          txCommittedAt: Date.now(),
          data: {
            revision: prep.revision,
            stampedState: { ...prep.stampedState, lastAckRevision: diagnostics.lastAckRevision },
          },
        };
      } catch (nativeErr) {
        const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
        diagnostics.lastError = msg;
        const isTimeout = msg.toLowerCase().includes('timed out');
        return {
          ok: false,
          phase: 'PERSISTENCE_FAILED',
          storageLayer: idbActive ? 'INDEXED_DB' : 'NONE',
          durableConfirmed: false,
          errorCode: isTimeout ? 'NATIVE_BRIDGE_ACK_TIMEOUT' : 'NATIVE_PERSISTENCE_FAILED',
          errorMessage: msg,
        };
      }
    }
  }

  if (!idbActive && !webWrite.webOk) {
    diagnostics.lastError = webWrite.error || 'State persistence failed.';
    return {
      ok: false,
      phase: 'PERSISTENCE_FAILED',
      storageLayer: 'NONE',
      durableConfirmed: false,
      errorCode: 'QUOTA_EXCEEDED',
      errorMessage: diagnostics.lastError,
    };
  }

  diagnostics.lastError = null;
  return {
    ok: true,
    phase: 'LOCAL_INDEXEDDB_DURABLE',
    storageLayer: idbActive ? 'INDEXED_DB' : 'MEMORY_COMPAT',
    durableConfirmed: idbActive,
    txCommittedAt: Date.now(),
    data: { revision: prep.revision, stampedState: prep.stampedState },
  };
}

/**
 * Loads highest-revision validated state across IndexedDB (`primary` + `lkg`) and `localStorage`,
 * allowing immediate reload recovery after durable IndexedDB commits.
 */
export async function loadStateDurableAsync(fallbackSeed: CentralAppState): Promise<CentralAppState> {
  const webState = loadStateFromLocalStorage(fallbackSeed);
  const candidates: Array<{ rev: number; savedAt: number; state: CentralAppState }> = [];

  if (webState !== fallbackSeed) {
    candidates.push({
      rev: webState.saveRevision || 0,
      savedAt: webState.lastSavedAt || 0,
      state: webState,
    });
  }

  if (resolveIndexedDbFactory()) {
    for (const key of ['primary', 'lkg'] as const) {
      const idbRes = await readAppStateFromIdb(key);
      if (idbRes.ok && idbRes.record?.stateJson) {
        try {
          const parsed = JSON.parse(idbRes.record.stateJson);
          if (validateCentralStateStructure(parsed).valid) {
            const migrated = migrateAppState(parsed, fallbackSeed);
            if (key === 'lkg' && candidates.length === 0) {
              diagnostics.recoveredFromLkg = true;
            }
            candidates.push({
              rev: migrated.saveRevision || idbRes.record.revision || 0,
              savedAt: migrated.lastSavedAt || idbRes.record.savedAt || 0,
              state: migrated,
            });
          }
        } catch {
          // Corrupt record skipped cleanly; LKG or localStorage checked next
        }
      }
    }
  }

  if (candidates.length === 0) return fallbackSeed;
  candidates.sort((a, b) => {
    if (b.rev !== a.rev) return b.rev - a.rev;
    return b.savedAt - a.savedAt;
  });
  return candidates[0].state;
}

/**
 * Synchronous save path preserved for legacy synchronous unit tests & initial/mirror writes.
 * Interactive entity + sync mutation saves must use `commitEntityAndSyncMutationDurable` or
 * `saveStateDurableAsync` for verified IndexedDB + native ACK confirmation.
 */
export function saveStateImmediately(state: CentralAppState): {
  ok: boolean;
  revision: number;
  stampedState: CentralAppState;
  error?: string;
} {
  const prep = stampCentralStateForSave(state);
  if (!prep.ok) {
    return { ok: false, revision: prep.revision, stampedState: prep.stampedState, error: prep.error };
  }

  diagnostics.currentRevision = Math.max(diagnostics.currentRevision, prep.revision);
  const webWrite = writeLocalStorageDualKey(prep.serialized);
  const inExpo = syncExpoDetection();

  if (resolveIndexedDbFactory()) {
    void saveAppStateToIdb({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      revision: prep.revision,
      stateJson: prep.serialized,
      savedAt: prep.stampedState.lastSavedAt,
    });
  }

  let nativeBridgeError: string | null = null;
  if (inExpo) {
    pendingRevisions.add(prep.revision);
    diagnostics.pendingWrites = pendingRevisions.size;
    try {
      postNativeBridgeMessage({
        type: 'persist',
        storageKey: NATIVE_ASYNC_STORAGE_KEY,
        queueStorageKey: NATIVE_QUEUE_ASYNC_STORAGE_KEY,
        webKey: STATE_STORAGE_KEY,
        revision: prep.revision,
        timestamp: prep.stampedState.lastSavedAt,
        state: prep.serialized,
      });
    } catch (bridgeErr) {
      pendingRevisions.delete(prep.revision);
      diagnostics.pendingWrites = pendingRevisions.size;
      nativeBridgeError = bridgeErr instanceof Error ? bridgeErr.message : String(bridgeErr);
    }
  }

  if (!webWrite.webOk && (!inExpo || nativeBridgeError)) {
    diagnostics.lastError = nativeBridgeError || webWrite.error || 'localStorage write failed.';
    return { ok: false, revision: prep.revision, stampedState: prep.stampedState, error: diagnostics.lastError };
  }

  if (nativeBridgeError) {
    diagnostics.lastError = `Saved to WebView localStorage, but native bridge failed: ${nativeBridgeError}`;
  } else if (webWrite.webOk) {
    diagnostics.lastError = null;
  } else {
    diagnostics.lastError = `WebView localStorage quota reached (${webWrite.error}); persisting via native AsyncStorage.`;
  }

  return { ok: true, revision: prep.revision, stampedState: prep.stampedState };
}

/**
 * Reconciles WebView localStorage state vs Native AsyncStorage state using monotonic saveRevision
 * and lastSavedAt timestamps so interrupted writes or WebView cache clears recover cleanly.
 */
export function reconcileWebAndNativeStates(
  webState: CentralAppState | null,
  nativeRaw: unknown,
  fallbackSeed: CentralAppState
): {
  winner: 'NATIVE' | 'WEB' | 'SEED';
  state: CentralAppState;
  pushWinnerToNative: boolean;
  note: string;
} {
  let nativeParsed: unknown = nativeRaw;
  if (typeof nativeRaw === 'string' && nativeRaw.trim().length > 0) {
    try {
      nativeParsed = JSON.parse(nativeRaw);
    } catch {
      nativeParsed = null;
    }
  }
  const nativeValid = validateCentralStateStructure(nativeParsed).valid;
  const nativeMigrated = nativeValid ? migrateAppState(nativeParsed, fallbackSeed) : null;

  if (nativeMigrated && webState) {
    const nativeRev = nativeMigrated.saveRevision || 0;
    const webRev = webState.saveRevision || 0;
    if (webRev > nativeRev || (webRev === nativeRev && webState.lastSavedAt > nativeMigrated.lastSavedAt)) {
      return {
        winner: 'WEB',
        state: webState,
        pushWinnerToNative: true,
        note: `Web localStorage rev ${webRev} superseded native AsyncStorage rev ${nativeRev}; synced forward to native.`,
      };
    }
    return {
      winner: 'NATIVE',
      state: nativeMigrated,
      pushWinnerToNative: false,
      note: `Restored authoritative native AsyncStorage rev ${nativeRev} (WebView local rev ${webRev}).`,
    };
  }

  if (nativeMigrated) {
    return {
      winner: 'NATIVE',
      state: nativeMigrated,
      pushWinnerToNative: false,
      note: `Restored native AsyncStorage rev ${nativeMigrated.saveRevision || 1} after WebView storage reset.`,
    };
  }

  if (webState) {
    return {
      winner: 'WEB',
      state: webState,
      pushWinnerToNative: true,
      note: `Seeded native AsyncStorage from WebView rev ${webState.saveRevision || 1}.`,
    };
  }

  return {
    winner: 'SEED',
    state: fallbackSeed,
    pushWinnerToNative: true,
    note: 'Initialized fresh Oromia institutional seed state.',
  };
}

/**
 * Processes inbound messages from Expo ReactNativeWebView host.
 * Exported separately so unit tests can verify genuine ACK & interrupted-write recovery deterministically.
 */
export function handleNativeBridgeEventPayload(
  rawData: unknown,
  currentStateGetter: () => CentralAppState | null,
  onNativeRestore: (restored: CentralAppState) => void,
  fallbackSeed: CentralAppState,
  onNativeSyncQueueRestore?: (nativeQueue: unknown[]) => void
): void {
  try {
    const msg = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
    if (!msg || typeof msg !== 'object') return;
    const payload = msg as Record<string, unknown>;

    if (payload.type === 'BQQU_NATIVE_INIT') {
      if (typeof payload.vaultMasterKey === 'string' && payload.vaultMasterKey.length >= 16) {
        setNativeVaultMasterKey(
          payload.vaultMasterKey,
          typeof payload.vaultKeyEpoch === 'number' ? payload.vaultKeyEpoch : 1
        );
      }

      if (Array.isArray(payload.syncQueue)) {
        onNativeSyncQueueRestore?.(payload.syncQueue);
      }

      const webCurrent = currentStateGetter();
      const rec = reconcileWebAndNativeStates(webCurrent, payload.state, fallbackSeed);
      diagnostics.reconciliationNote = rec.note;

      const diskSafe = compactStateForPersistence(redactPlaintextConfidentialFields(rec.state));
      const serialized = JSON.stringify(diskSafe);
      localStorage.setItem(STATE_STORAGE_KEY, serialized);
      localStorage.setItem(LKG_STORAGE_KEY, serialized);
      diagnostics.currentRevision = Math.max(diagnostics.currentRevision, rec.state.saveRevision || 0);
      onNativeRestore(rec.state);

      if (rec.pushWinnerToNative) {
        saveStateImmediately(rec.state);
      }
    } else if (payload.type === 'BQQU_BRIDGE_RECEIVED') {
      // Native bridge parsed the WebView postMessage, BEFORE AsyncStorage/FileSystem commit completes.
      // Does NOT resolve pendingNativeSaveAcks or clear pendingWrites.
      const recvRev = typeof payload.revision === 'number' ? payload.revision : diagnostics.currentRevision;
      diagnostics.lastBridgeReceivedRevision = Math.max(diagnostics.lastBridgeReceivedRevision, recvRev);
      diagnostics.lastBridgeReceivedAt = Date.now();
    } else if (payload.type === 'BQQU_SAVE_ACK') {
      const ackRev = typeof payload.revision === 'number' ? payload.revision : diagnostics.currentRevision;
      const savedAt = typeof payload.savedAt === 'number' ? payload.savedAt : Date.now();
      for (const r of Array.from(pendingRevisions)) {
        if (r <= ackRev) {
          pendingRevisions.delete(r);
        }
      }
      for (const [rev, pending] of Array.from(pendingNativeSaveAcks.entries())) {
        if (rev <= ackRev) {
          clearTimeout(pending.timer);
          pendingNativeSaveAcks.delete(rev);
          pending.resolve({
            revision: rev,
            savedAt,
            mirrorOnly: Boolean(payload.mirrorOnly),
          });
        }
      }
      diagnostics.pendingWrites = pendingRevisions.size;
      diagnostics.lastAckRevision = Math.max(diagnostics.lastAckRevision, ackRev);
      diagnostics.lastAckAt = savedAt;
      diagnostics.lastError = null;
    } else if (payload.type === 'BQQU_STORAGE_ERROR') {
      const errMsg = String(payload.error || 'Native storage write failed.');
      diagnostics.lastError = errMsg;
      const errRev = typeof payload.revision === 'number' ? payload.revision : null;
      if (errRev !== null) {
        pendingRevisions.delete(errRev);
        const pending = pendingNativeSaveAcks.get(errRev);
        if (pending) {
          clearTimeout(pending.timer);
          pendingNativeSaveAcks.delete(errRev);
          pending.reject(new Error(errMsg));
        }
      } else {
        for (const [rev, pending] of Array.from(pendingNativeSaveAcks.entries())) {
          clearTimeout(pending.timer);
          pendingNativeSaveAcks.delete(rev);
          pendingRevisions.delete(rev);
          pending.reject(new Error(errMsg));
        }
      }
      diagnostics.pendingWrites = pendingRevisions.size;
    } else if (payload.type === 'BQQU_RPC_RESPONSE' && typeof payload.requestId === 'string') {
      const pending = pendingNativeRpcs.get(payload.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingNativeRpcs.delete(payload.requestId);
        if (payload.ok) {
          pending.resolve(payload);
        } else {
          pending.reject(new Error(String(payload.error || 'Native bridge RPC failed')));
        }
      }
    } else if (payload.type === 'BQQU_REQUEST_FLUSH') {
      const cur = currentStateGetter();
      if (cur) {
        saveStateImmediately(cur);
      }
    }
  } catch {
    // Ignore unrelated window messages
  }
}

export function initNativeBridgeHandshake(
  onNativeRestore: (restored: CentralAppState) => void,
  fallbackSeed: CentralAppState,
  getCurrentState?: () => CentralAppState | null,
  onNativeSyncQueueRestore?: (nativeQueue: unknown[]) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  syncExpoDetection();

  const readWebState = (): CentralAppState | null => {
    if (getCurrentState) return getCurrentState();
    try {
      const raw = localStorage.getItem(STATE_STORAGE_KEY) || localStorage.getItem(LKG_STORAGE_KEY);
      return raw ? migrateAppState(JSON.parse(raw), fallbackSeed) : null;
    } catch {
      return null;
    }
  };

  const handler = (event: MessageEvent) => {
    handleNativeBridgeEventPayload(
      event.data,
      readWebState,
      onNativeRestore,
      fallbackSeed,
      onNativeSyncQueueRestore
    );
  };

  window.addEventListener('message', handler);
  postNativeBridgeMessage({
    type: 'BQQU_WEBVIEW_READY',
    storageKey: NATIVE_ASYNC_STORAGE_KEY,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });

  return () => window.removeEventListener('message', handler);
}

// ---------- Attachment Storage: Native Expo FileSystem + Unified IndexedDB Store ----------

type StoredAttachmentBlob = PersistedAttachmentRecord;

const memoryAttachmentStore = new Map<string, StoredAttachmentBlob>();

export async function saveAttachmentBlob(params: {
  id: string;
  docId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
  confidential: boolean;
}): Promise<{ checksum: string; storageLayer: 'NATIVE_FS' | 'INDEXED_DB' | 'MEMORY' }> {
  const checksum = await sha256Hex(params.dataUrl);
  const payload = params.confidential ? await encryptConfidentialText(params.dataUrl) : params.dataUrl;

  if (syncExpoDetection()) {
    try {
      await callNativeBridgeRpc({
        type: 'BQQU_SAVE_ATTACHMENT',
        id: params.id,
        docId: params.docId,
        fileName: params.fileName,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        checksum,
        confidential: params.confidential,
        payload,
      });
      return { checksum, storageLayer: 'NATIVE_FS' };
    } catch (nativeErr) {
      // P1-03: Fail closed inside native Android host to prevent split-brain metadata/blob mismatch.
      throw nativeErr instanceof Error
        ? nativeErr
        : new Error('Native attachment persistence failed (fail-closed to prevent split-brain storage).');
    }
  }

  const record: StoredAttachmentBlob = {
    id: params.id,
    docId: params.docId,
    fileName: params.fileName,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes,
    checksum,
    confidential: params.confidential,
    payload,
    savedAt: Date.now(),
  };

  if (!resolveIndexedDbFactory()) {
    if (isIndexedDbActive()) {
      throw new Error('IndexedDB unavailable for attachment storage.');
    }
    memoryAttachmentStore.set(params.id, record);
    return { checksum, storageLayer: 'MEMORY' };
  }

  const db = await openOfflineDurableDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_ATTACHMENTS, 'readwrite');
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error('Attachment save error'));
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onerror = () => fail(tx.error || new Error('Attachment IndexedDB write error'));
    tx.onabort = () => fail(tx.error || new Error('Attachment IndexedDB transaction aborted'));
    try {
      tx.objectStore(STORE_ATTACHMENTS).put(record);
    } catch (err) {
      fail(err);
    }
  });
  return { checksum, storageLayer: 'INDEXED_DB' };
}

export async function loadAttachmentBlob(
  attachmentId: string,
  expectedChecksum?: string
): Promise<string | null> {
  if (syncExpoDetection()) {
    try {
      const res = await callNativeBridgeRpc({
        type: 'BQQU_LOAD_ATTACHMENT',
        id: attachmentId,
      });
      if (typeof res.payload === 'string') {
        const plain = res.confidential
          ? await decryptConfidentialText(res.payload)
          : res.payload;
        if (expectedChecksum) {
          const actual = await sha256Hex(plain);
          if (actual !== expectedChecksum) {
            throw new Error('Attachment checksum mismatch in native storage.');
          }
        }
        return plain;
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('checksum mismatch')) {
        throw err;
      }
    }
  }

  let rec: StoredAttachmentBlob | undefined;
  if (!resolveIndexedDbFactory()) {
    rec = memoryAttachmentStore.get(attachmentId);
  } else {
    const db = await openOfflineDurableDb();
    rec = await new Promise<StoredAttachmentBlob | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_ATTACHMENTS, 'readonly');
      const req = tx.objectStore(STORE_ATTACHMENTS).get(attachmentId);
      req.onsuccess = () => resolve(req.result as StoredAttachmentBlob | undefined);
      req.onerror = () => reject(req.error || new Error('Attachment read error'));
      tx.onabort = () => reject(tx.error || new Error('Attachment read aborted'));
    });
  }
  if (!rec) return null;
  const plain = rec.confidential ? await decryptConfidentialText(rec.payload) : rec.payload;
  if (expectedChecksum) {
    const actual = await sha256Hex(plain);
    if (actual !== expectedChecksum) {
      throw new Error('Attachment integrity verification failed: checksum mismatch.');
    }
  }
  return plain;
}

export async function deleteAttachmentBlob(attachmentId: string): Promise<void> {
  if (syncExpoDetection()) {
    try {
      await callNativeBridgeRpc({ type: 'BQQU_DELETE_ATTACHMENT', id: attachmentId });
    } catch {
      // Continue deleting local mirror
    }
  }
  if (!resolveIndexedDbFactory()) {
    memoryAttachmentStore.delete(attachmentId);
    return;
  }
  const db = await openOfflineDurableDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_ATTACHMENTS, 'readwrite');
    let settled = false;
    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(tx.error || new Error('Attachment delete error'));
      }
    };
    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(tx.error || new Error('Attachment delete transaction aborted'));
      }
    };
    tx.objectStore(STORE_ATTACHMENTS).delete(attachmentId);
  });
}

export async function cleanupOrphanAttachments(validAttachmentIds: string[]): Promise<number> {
  const validSet = new Set(validAttachmentIds);
  let removed = 0;

  if (syncExpoDetection()) {
    try {
      const res = await callNativeBridgeRpc({
        type: 'BQQU_CLEANUP_ORPHAN_ATTACHMENTS',
        validIds: validAttachmentIds,
      });
      if (typeof res.removedCount === 'number') {
        removed += res.removedCount;
      }
    } catch {
      // Continue local cleanup
    }
  }

  if (!resolveIndexedDbFactory()) {
    for (const id of Array.from(memoryAttachmentStore.keys())) {
      if (!validSet.has(id)) {
        memoryAttachmentStore.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  const db = await openOfflineDurableDb();
  const keys = await new Promise<string[]>((resolve, reject) => {
    const tx = db.transaction(STORE_ATTACHMENTS, 'readonly');
    const req = tx.objectStore(STORE_ATTACHMENTS).getAllKeys();
    req.onsuccess = () => resolve((req.result as string[]) || []);
    req.onerror = () => reject(req.error || new Error('Failed to list attachment keys'));
    tx.onabort = () => reject(tx.error || new Error('Attachment list aborted'));
  });

  for (const key of keys) {
    if (!validSet.has(key)) {
      await deleteAttachmentBlob(key);
      removed += 1;
    }
  }
  return removed;
}

// ---------- JSON, Attachment Archive (.bqqubackup) & Encrypted Backup / Restore ----------

export interface BackupEnvelope {
  app: 'BQQU_SMART';
  schemaVersion: number;
  exportedAt: number;
  encrypted: boolean;
  checksum: string;
  payload: string;
}

export interface BackupAttachmentEntry {
  id: string;
  docId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  confidential: boolean;
  dataUrl: string;
}

export interface BackupArchivePackage {
  app: 'BQQU_SMART_ARCHIVE';
  formatVersion: 1;
  schemaVersion: number;
  exportedAt: number;
  encrypted: boolean;
  checksum: string;
  attachmentCount: number;
  skippedConfidentialAttachments: number;
  payload: string;
}

export interface VerifiedBackupRestoreResult {
  state: CentralAppState;
  attachments: BackupAttachmentEntry[];
  skippedConfidentialAttachments: number;
  isArchive: boolean;
}

export async function createStateBackupPackage(
  state: CentralAppState,
  passphrase?: string
): Promise<BackupEnvelope> {
  const encrypted = Boolean(passphrase && passphrase.trim().length > 0);
  const safeState = encrypted ? state : redactPlaintextConfidentialFields(state);
  const plainJson = JSON.stringify(safeState);
  const checksum = await sha256Hex(plainJson);
  const payload = encrypted ? await encryptConfidentialText(plainJson, passphrase!.trim()) : plainJson;
  return {
    app: 'BQQU_SMART',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: Date.now(),
    encrypted,
    checksum,
    payload,
  };
}

export async function createAttachmentBackupArchive(
  state: CentralAppState,
  passphrase?: string
): Promise<BackupArchivePackage> {
  const trimmedPass = passphrase?.trim() || '';
  const encrypted = trimmedPass.length > 0;
  const safeState = encrypted ? state : redactPlaintextConfidentialFields(state);

  const attachments: BackupAttachmentEntry[] = [];
  let skippedConfidentialAttachments = 0;

  for (const doc of state.documents) {
    const isConf = doc.confidentiality === 'CONFIDENTIAL_M15';
    const docAtts = doc.attachments || [];
    for (const att of docAtts) {
      if (isConf && !encrypted) {
        skippedConfidentialAttachments += 1;
        continue;
      }
      try {
        const dataUrl = await loadAttachmentBlob(att.id, att.checksum);
        if (!dataUrl) continue;
        const verifiedChecksum = att.checksum || (await sha256Hex(dataUrl));
        attachments.push({
          id: att.id,
          docId: doc.id,
          fileName: att.fileName,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          checksum: verifiedChecksum,
          confidential: isConf,
          dataUrl,
        });
      } catch {
        // Skip unreadable/corrupted attachment blob rather than aborting emergency backup
      }
    }
  }

  const plainJson = JSON.stringify({
    state: safeState,
    attachments,
  });
  const checksum = await sha256Hex(plainJson);
  const payload = encrypted ? await encryptConfidentialText(plainJson, trimmedPass) : plainJson;

  return {
    app: 'BQQU_SMART_ARCHIVE',
    formatVersion: 1,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: Date.now(),
    encrypted,
    checksum,
    attachmentCount: attachments.length,
    skippedConfidentialAttachments,
    payload,
  };
}

export async function parseAndVerifyBackupPackage(
  rawText: string,
  fallbackSeed: CentralAppState,
  passphrase?: string
): Promise<CentralAppState> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Corrupted backup file: invalid JSON syntax.');
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    'records' in parsed &&
    'locations' in parsed &&
    !('payload' in parsed)
  ) {
    return migrateAppState(parsed, fallbackSeed);
  }

  const envelope = parsed as Partial<BackupEnvelope>;
  if (envelope.app !== 'BQQU_SMART' || typeof envelope.payload !== 'string' || !envelope.checksum) {
    throw new Error('Invalid backup package format or missing integrity checksum.');
  }

  const plainJson = envelope.encrypted
    ? await decryptConfidentialText(envelope.payload, passphrase?.trim())
    : envelope.payload;

  const computed = await sha256Hex(plainJson);
  if (computed !== envelope.checksum) {
    throw new Error('Backup integrity check failed: checksum mismatch (file modified or corrupted).');
  }

  const stateObj = JSON.parse(plainJson);
  const structure = validateCentralStateStructure(stateObj);
  if (!structure.valid) {
    throw new Error(`Backup schema validation failed: ${structure.errors.join(' ')}`);
  }
  const migrated = migrateAppState(stateObj, fallbackSeed);
  const postCheck = validateMigratedAppState(migrated);
  if (!postCheck.valid) {
    throw new Error(`Migrated backup state failed validation: ${postCheck.errors.join(' ')}`);
  }
  return migrated;
}

export async function parseAndVerifyBackupArchive(
  rawText: string,
  fallbackSeed: CentralAppState,
  passphrase?: string
): Promise<VerifiedBackupRestoreResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Corrupted backup file: invalid JSON/archive syntax.');
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    (parsed as Partial<BackupArchivePackage>).app === 'BQQU_SMART_ARCHIVE'
  ) {
    const archive = parsed as Partial<BackupArchivePackage>;
    if (typeof archive.payload !== 'string' || !archive.checksum) {
      throw new Error('Invalid .bqqubackup archive: missing encrypted/plain payload or SHA-256 checksum.');
    }

    const plainJson = archive.encrypted
      ? await decryptConfidentialText(archive.payload, passphrase?.trim())
      : archive.payload;

    const computed = await sha256Hex(plainJson);
    if (computed !== archive.checksum) {
      throw new Error('Archive integrity check failed: SHA-256 checksum mismatch (archive modified or corrupted).');
    }

    const inner = JSON.parse(plainJson) as {
      state?: unknown;
      attachments?: unknown;
    };
    const structure = validateCentralStateStructure(inner?.state);
    if (!structure.valid) {
      throw new Error(`Archive state validation failed: ${structure.errors.join(' ')}`);
    }
    const migrated = migrateAppState(inner.state, fallbackSeed);
    const postCheck = validateMigratedAppState(migrated);
    if (!postCheck.valid) {
      throw new Error(`Migrated archive state failed validation: ${postCheck.errors.join(' ')}`);
    }

    const verifiedAttachments: BackupAttachmentEntry[] = [];
    if (Array.isArray(inner.attachments)) {
      for (const rawAtt of inner.attachments) {
        if (!rawAtt || typeof rawAtt !== 'object') {
          throw new Error('Archive attachment entry is malformed.');
        }
        const att = rawAtt as Partial<BackupAttachmentEntry>;
        if (!att.id || !att.docId || typeof att.dataUrl !== 'string' || !att.checksum) {
          throw new Error(`Archive attachment entry "${att.fileName || att.id || 'unknown'}" is missing required integrity fields.`);
        }
        const actualAttChecksum = await sha256Hex(att.dataUrl);
        if (actualAttChecksum !== att.checksum) {
          throw new Error(
            `Attachment SHA-256 integrity mismatch for "${att.fileName || att.id}". Restore aborted.`
          );
        }
        verifiedAttachments.push({
          id: att.id,
          docId: att.docId,
          fileName: att.fileName || 'attachment.bin',
          mimeType: att.mimeType || 'application/octet-stream',
          sizeBytes: typeof att.sizeBytes === 'number' ? att.sizeBytes : att.dataUrl.length,
          checksum: att.checksum,
          confidential: Boolean(att.confidential),
          dataUrl: att.dataUrl,
        });
      }
    }

    return {
      state: migrated,
      attachments: verifiedAttachments,
      skippedConfidentialAttachments:
        typeof archive.skippedConfidentialAttachments === 'number'
          ? archive.skippedConfidentialAttachments
          : 0,
      isArchive: true,
    };
  }

  const migrated = await parseAndVerifyBackupPackage(rawText, fallbackSeed, passphrase);
  return {
    state: migrated,
    attachments: [],
    skippedConfidentialAttachments: 0,
    isArchive: false,
  };
}

export async function commitRestoredAttachments(
  attachments: BackupAttachmentEntry[]
): Promise<{ restoredCount: number }> {
  let restoredCount = 0;
  for (const att of attachments) {
    await saveAttachmentBlob({
      id: att.id,
      docId: att.docId,
      fileName: att.fileName,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      dataUrl: att.dataUrl,
      confidential: att.confidential,
    });
    restoredCount += 1;
  }
  return { restoredCount };
}

export function savePreRestoreSnapshot(currentState: CentralAppState): void {
  try {
    localStorage.setItem(
      PRE_RESTORE_SNAPSHOT_KEY,
      JSON.stringify({
        capturedAt: Date.now(),
        state: redactPlaintextConfidentialFields(currentState),
      })
    );
  } catch {
    // Non-fatal if browser quota prevents keeping an extra rollback copy
  }
}

export function recoverPreRestoreSnapshot(fallbackSeed: CentralAppState): CentralAppState | null {
  try {
    const raw = localStorage.getItem(PRE_RESTORE_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: unknown };
    if (parsed && validateCentralStateStructure(parsed.state).valid) {
      return migrateAppState(parsed.state, fallbackSeed);
    }
  } catch {
    // Ignore corrupted pre-restore snapshot
  }
  return null;
}

export async function pickBackupJsonViaNativeBridge(): Promise<{
  fileName: string;
  content: string;
} | null> {
  if (!syncExpoDetection()) return null;
  const res = await callNativeBridgeRpc({ type: 'BQQU_PICK_BACKUP_JSON' }, 60000);
  if (res.cancelled) return null;
  if (typeof res.content !== 'string') {
    throw new Error('Selected backup file could not be read.');
  }
  return {
    fileName: typeof res.fileName === 'string' ? res.fileName : 'backup.json',
    content: res.content,
  };
}

export function estimateStorageFootprintBytes(state: CentralAppState): {
  stateJsonBytes: number;
  localStoragePercentOf5Mb: number;
  recordCount: number;
  locationCount: number;
  documentCount: number;
} {
  const json = JSON.stringify(compactStateForPersistence(state));
  const bytes = new Blob([json]).size;
  return {
    stateJsonBytes: bytes,
    localStoragePercentOf5Mb: Number(((bytes / (5 * 1024 * 1024)) * 100).toFixed(2)),
    recordCount: state.records.length,
    locationCount: state.locations.length,
    documentCount: state.documents.length,
  };
}

export interface NativeStorageInfo {
  available: boolean;
  freeDiskBytes: number | null;
  attachmentsDirFiles: number;
  attachmentsDirBytes: number;
  storageMode: string;
  sqliteAvailable?: boolean;
  sqliteDbBytes?: number;
}

export async function requestNativeKeystoreRehydration(): Promise<boolean> {
  if (!syncExpoDetection()) return false;
  try {
    const res = await callNativeBridgeRpc({ type: 'BQQU_KEYSTORE_GET' }, 3000);
    if (typeof res.vaultMasterKey === 'string' && res.vaultMasterKey.length >= 16) {
      setNativeVaultMasterKey(
        res.vaultMasterKey,
        typeof res.vaultKeyEpoch === 'number' ? res.vaultKeyEpoch : 1
      );
      return true;
    }
  } catch {
    // Fall back silently if native bridge does not respond in time
  }
  return false;
}

export async function requestNativeLogoutCleanup(): Promise<{
  ok: boolean;
  clearedCacheFiles: number;
}> {
  if (!syncExpoDetection()) {
    return { ok: false, clearedCacheFiles: 0 };
  }
  try {
    const res = await callNativeBridgeRpc({ type: 'BQQU_LOGOUT_CLEANUP' }, 3000);
    return {
      ok: Boolean(res.ok),
      clearedCacheFiles: typeof res.clearedCacheFiles === 'number' ? res.clearedCacheFiles : 0,
    };
  } catch {
    return { ok: false, clearedCacheFiles: 0 };
  }
}

export async function requestNativeStorageInfo(): Promise<NativeStorageInfo> {
  if (!syncExpoDetection()) {
    return {
      available: false,
      freeDiskBytes: null,
      attachmentsDirFiles: 0,
      attachmentsDirBytes: 0,
      storageMode: 'BROWSER_STORAGE',
    };
  }
  try {
    const res = await callNativeBridgeRpc({ type: 'BQQU_STORAGE_INFO' }, 3000);
    return {
      available: true,
      freeDiskBytes: typeof res.freeDiskBytes === 'number' ? res.freeDiskBytes : null,
      attachmentsDirFiles: typeof res.attachmentsDirFiles === 'number' ? res.attachmentsDirFiles : 0,
      attachmentsDirBytes: typeof res.attachmentsDirBytes === 'number' ? res.attachmentsDirBytes : 0,
      storageMode: typeof res.storageMode === 'string' ? res.storageMode : 'EXPO_SQLITE_PRIMARY',
      sqliteAvailable: typeof res.sqliteAvailable === 'boolean' ? res.sqliteAvailable : undefined,
      sqliteDbBytes: typeof res.sqliteDbBytes === 'number' ? res.sqliteDbBytes : undefined,
    };
  } catch {
    return {
      available: false,
      freeDiskBytes: null,
      attachmentsDirFiles: 0,
      attachmentsDirBytes: 0,
      storageMode: 'EXPO_RPC_UNAVAILABLE',
    };
  }
}



// ---------- P1-06: Strict Trusted-Origin WebView URL Validation ----------

export function isStrictAllowedWebViewUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (trimmed === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'bqqu.local' &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === ''
    );
  } catch {
    return false;
  }
}

// ---------- P1-05: Durable, Restart-Resistant Authentication Lockout ----------

const AUTH_LOCKOUT_STORAGE_KEY = 'BQQU_SMART_AUTH_LOCKOUT_V1';

export interface AuthLockoutEntry {
  userId: string;
  failedAttempts: number;
  cooldownUntil: number;
  totalLockouts: number;
  lastFailedAt: number;
}

function readAllLocalLockouts(): Record<string, AuthLockoutEntry> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(AUTH_LOCKOUT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, AuthLockoutEntry>;
  } catch {
    return {};
  }
}

function writeAllLocalLockouts(map: Record<string, AuthLockoutEntry>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(AUTH_LOCKOUT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Best effort if storage quota exceeded; native SQLite persists via RPC
  }
}

export function getDurableAuthLockout(userId: string): AuthLockoutEntry {
  const map = readAllLocalLockouts();
  const entry = map[userId];
  if (!entry) {
    return { userId, failedAttempts: 0, cooldownUntil: 0, totalLockouts: 0, lastFailedAt: 0 };
  }
  return {
    userId,
    failedAttempts: Number.isFinite(entry.failedAttempts) ? Math.max(0, entry.failedAttempts) : 0,
    cooldownUntil: Number.isFinite(entry.cooldownUntil) ? Math.max(0, entry.cooldownUntil) : 0,
    totalLockouts: Number.isFinite(entry.totalLockouts) ? Math.max(0, entry.totalLockouts) : 0,
    lastFailedAt: Number.isFinite(entry.lastFailedAt) ? Math.max(0, entry.lastFailedAt) : 0,
  };
}

export async function syncNativeAuthLockout(userId: string): Promise<AuthLockoutEntry> {
  const local = getDurableAuthLockout(userId);
  if (!syncExpoDetection()) return local;
  try {
    const res = await callNativeBridgeRpc({ type: 'BQQU_AUTH_LOCKOUT_GET', id: userId });
    const merged: AuthLockoutEntry = {
      userId,
      failedAttempts: Math.max(local.failedAttempts, Number(res.failedAttempts || 0)),
      cooldownUntil: Math.max(local.cooldownUntil, Number(res.cooldownUntil || 0)),
      totalLockouts: Math.max(local.totalLockouts, Number(res.totalLockouts || 0)),
      lastFailedAt: Math.max(local.lastFailedAt, Number(res.lastFailedAt || 0)),
    };
    const map = readAllLocalLockouts();
    map[userId] = merged;
    writeAllLocalLockouts(map);
    return merged;
  } catch {
    return local;
  }
}

export async function recordFailedAuthAttempt(
  userId: string,
  nowMs: number = Date.now()
): Promise<{ entry: AuthLockoutEntry; triggeredLockoutSec: number }> {
  const prev = getDurableAuthLockout(userId);
  const nextFails = prev.failedAttempts + 1;
  let cooldownUntil = prev.cooldownUntil;
  let totalLockouts = prev.totalLockouts;
  let triggeredLockoutSec = 0;

  if (nextFails >= 5 && nextFails % 5 === 0) {
    totalLockouts += 1;
    triggeredLockoutSec = totalLockouts === 1 ? 30 : totalLockouts === 2 ? 120 : 300;
    cooldownUntil = nowMs + triggeredLockoutSec * 1000;
  }

  const next: AuthLockoutEntry = {
    userId,
    failedAttempts: nextFails,
    cooldownUntil,
    totalLockouts,
    lastFailedAt: nowMs,
  };
  const map = readAllLocalLockouts();
  map[userId] = next;
  writeAllLocalLockouts(map);

  if (syncExpoDetection()) {
    try {
      await callNativeBridgeRpc({
        type: 'BQQU_AUTH_LOCKOUT_SET',
        id: userId,
        payload: JSON.stringify(next),
      });
    } catch {
      // Local mirror retained
    }
  }
  return { entry: next, triggeredLockoutSec };
}

export async function clearDurableAuthLockout(userId: string): Promise<void> {
  const map = readAllLocalLockouts();
  delete map[userId];
  writeAllLocalLockouts(map);
  if (syncExpoDetection()) {
    try {
      await callNativeBridgeRpc({ type: 'BQQU_AUTH_LOCKOUT_CLEAR', id: userId });
    } catch {
      // Ignore bridge error after successful auth
    }
  }
}

// ---------- P1-07 & P0-03: Native Android Hardware, Backup ZIP & SQLite RPCs ----------

export async function requestNativeGpsFix(): Promise<{
  latitude: number;
  longitude: number;
  accuracy: number;
  provider: string;
} | null> {
  if (!syncExpoDetection()) return null;
  const res = await callNativeBridgeRpc({ type: 'BQQU_GPS_CAPTURE' }, 15000);
  if (typeof res.latitude === 'number' && typeof res.longitude === 'number') {
    return {
      latitude: res.latitude,
      longitude: res.longitude,
      accuracy: typeof res.accuracy === 'number' ? res.accuracy : 15,
      provider: typeof res.provider === 'string' ? res.provider : 'gps',
    };
  }
  return null;
}

export async function requestNativeExportBackupZip(passphrase?: string): Promise<{
  ok: boolean;
  fileName?: string;
  sha256?: string;
  sizeBytes?: number;
  attachmentCount?: number;
  encrypted?: boolean;
  format?: string;
}> {
  if (!syncExpoDetection()) {
    throw new Error('Native ZIP backup requires the Android offline host.');
  }
  const cleanPass = typeof passphrase === 'string' && passphrase.length > 0 ? passphrase : undefined;
  if (cleanPass && cleanPass.length < 8) {
    throw new Error('Backup encryption passphrase must be at least 8 characters.');
  }
  const res = await callNativeBridgeRpc(
    cleanPass ? { type: 'BQQU_EXPORT_BACKUP_ZIP', passphrase: cleanPass } : { type: 'BQQU_EXPORT_BACKUP_ZIP' },
    60000
  );
  return {
    ok: true,
    fileName: typeof res.fileName === 'string' ? res.fileName : undefined,
    sha256: typeof res.sha256 === 'string' ? res.sha256 : undefined,
    sizeBytes: typeof res.sizeBytes === 'number' ? res.sizeBytes : undefined,
    attachmentCount: typeof res.attachmentCount === 'number' ? res.attachmentCount : undefined,
    encrypted: Boolean(res.encrypted),
    format: typeof res.format === 'string' ? res.format : undefined,
  };
}

export async function requestNativeImportBackupZip(passphrase?: string): Promise<{
  ok: boolean;
  restoredRevision?: number;
  attachmentCount?: number;
  encrypted?: boolean;
  message?: string;
}> {
  if (!syncExpoDetection()) {
    throw new Error('Native ZIP restore requires the Android offline host.');
  }
  const cleanPass = typeof passphrase === 'string' && passphrase.length > 0 ? passphrase : undefined;
  const res = await callNativeBridgeRpc(
    cleanPass ? { type: 'BQQU_IMPORT_BACKUP_ZIP', passphrase: cleanPass } : { type: 'BQQU_IMPORT_BACKUP_ZIP' },
    60000
  );
  return {
    ok: true,
    restoredRevision: typeof res.restoredRevision === 'number' ? res.restoredRevision : undefined,
    attachmentCount: typeof res.attachmentCount === 'number' ? res.attachmentCount : undefined,
    encrypted: Boolean(res.encrypted),
    message: typeof res.message === 'string' ? res.message : undefined,
  };
}

export async function requestNativeSqliteIntegrity(): Promise<{
  integrity: string;
  foreignKeyViolations: number;
  userVersion: number;
  dbSizeBytes: number;
  locationsCount: number;
  attachmentCount: number;
  quarantineCount: number;
  installationId?: string;
  boundOwnerUserId?: string | null;
}> {
  if (!syncExpoDetection()) {
    throw new Error('Native SQLite integrity check requires the Android offline host.');
  }
  const res = await callNativeBridgeRpc({ type: 'BQQU_SQLITE_INTEGRITY' }, 15000);
  return {
    integrity: String(res.integrity || 'unknown'),
    foreignKeyViolations: Number(res.foreignKeyViolations || 0),
    userVersion: Number(res.userVersion || 0),
    dbSizeBytes: Number(res.dbSizeBytes || 0),
    locationsCount: Number(res.locationsCount || 0),
    attachmentCount: Number(res.attachmentCount || 0),
    quarantineCount: Number(res.quarantineCount || 0),
    installationId: typeof res.installationId === 'string' ? res.installationId : undefined,
    boundOwnerUserId:
      typeof res.boundOwnerUserId === 'string' && res.boundOwnerUserId.length > 0
        ? res.boundOwnerUserId
        : null,
  };
}

// ---------- Single Local Owner & Single Registered Installation Binding ----------

const INSTALLATION_BINDING_STORAGE_KEY = 'BQQU_SMART_INSTALLATION_BINDING_V1';

export interface LocalInstallationBinding {
  installationId: string;
  deviceModel: string;
  ownerUserId: string | null;
  boundAt: number;
  appVersion: string;
  updatedAt: number;
}

function generateLocalInstallationId(): string {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `bqqu-${cryptoApi.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `bqqu-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function persistLocalInstallationBinding(binding: LocalInstallationBinding): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(INSTALLATION_BINDING_STORAGE_KEY, JSON.stringify(binding));
  } catch {
    // Best-effort local mirror; SQLite is authoritative on Android
  }
}

export function getLocalInstallationBinding(): LocalInstallationBinding {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(INSTALLATION_BINDING_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalInstallationBinding>;
        if (parsed && typeof parsed.installationId === 'string' && parsed.installationId.length >= 8) {
          return {
            installationId: parsed.installationId,
            deviceModel: typeof parsed.deviceModel === 'string' ? parsed.deviceModel : 'Offline Device',
            ownerUserId:
              typeof parsed.ownerUserId === 'string' && parsed.ownerUserId.length > 0
                ? parsed.ownerUserId
                : null,
            boundAt: typeof parsed.boundAt === 'number' ? parsed.boundAt : Date.now(),
            appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : '18.2.0-offline',
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
          };
        }
      }
    } catch {
      // Regenerate below
    }
  }
  const now = Date.now();
  const created: LocalInstallationBinding = {
    installationId: generateLocalInstallationId(),
    deviceModel: syncExpoDetection() ? 'Android Offline Host' : 'Local Browser Session',
    ownerUserId: null,
    boundAt: now,
    appVersion: '18.2.0-offline',
    updatedAt: now,
  };
  persistLocalInstallationBinding(created);
  return created;
}

export async function syncNativeInstallationBinding(): Promise<LocalInstallationBinding> {
  const local = getLocalInstallationBinding();
  if (!syncExpoDetection()) return local;
  try {
    const res = await callNativeBridgeRpc({ type: 'BQQU_GET_INSTALLATION' }, 5000);
    if (typeof res.installationId === 'string' && res.installationId.length >= 8) {
      const synced: LocalInstallationBinding = {
        installationId: res.installationId,
        deviceModel: typeof res.deviceModel === 'string' ? res.deviceModel : local.deviceModel,
        ownerUserId:
          typeof res.ownerUserId === 'string' && res.ownerUserId.length > 0
            ? res.ownerUserId
            : local.ownerUserId,
        boundAt: typeof res.boundAt === 'number' ? res.boundAt : local.boundAt,
        appVersion: typeof res.appVersion === 'string' ? res.appVersion : '18.2.0-offline',
        updatedAt: typeof res.updatedAt === 'number' ? res.updatedAt : Date.now(),
      };
      persistLocalInstallationBinding(synced);
      return synced;
    }
  } catch {
    // Keep local mirror when bridge RPC unavailable
  }
  return local;
}

export async function bindLocalOwnerAccount(ownerUserId: string): Promise<{
  ok: boolean;
  binding?: LocalInstallationBinding;
  error?: string;
}> {
  const trimmed = ownerUserId.trim();
  if (!trimmed) {
    return { ok: false, error: 'Owner account ID is required.' };
  }
  const current = await syncNativeInstallationBinding();
  if (current.ownerUserId && current.ownerUserId !== trimmed) {
    return {
      ok: false,
      error: `This device installation is already bound to a different local owner account (${current.ownerUserId}).`,
    };
  }
  const updated: LocalInstallationBinding = {
    ...current,
    ownerUserId: trimmed,
    appVersion: '18.2.0-offline',
    updatedAt: Date.now(),
  };
  if (syncExpoDetection()) {
    try {
      const res = await callNativeBridgeRpc(
        { type: 'BQQU_BIND_OWNER', ownerUserId: trimmed },
        5000
      );
      if (typeof res.ownerUserId === 'string' && res.ownerUserId !== trimmed) {
        return {
          ok: false,
          error: `Device installation is bound to ${res.ownerUserId}.`,
        };
      }
      if (typeof res.installationId === 'string') {
        updated.installationId = res.installationId;
      }
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : 'Failed to bind local owner account in SQLite.',
      };
    }
  }
  persistLocalInstallationBinding(updated);
  return { ok: true, binding: updated };
}

export function resetLocalInstallationBindingForTests(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(INSTALLATION_BINDING_STORAGE_KEY);
  } catch {
    // Ignore storage error
  }
}
