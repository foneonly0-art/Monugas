import type {
  CentralAppState,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  LocationAdminClassification,
  LocationLevel,
  LocationUnit,
} from '../types/bqqu';
import { generateLocationId, sanitizeLocationToken } from './locationIds';

// Oromia geographic bounding box (inclusive operational envelope)
export const OROMIA_BBOX = {
  minLat: 3.2,
  maxLat: 10.8,
  minLng: 33.8,
  maxLng: 43.4,
};

export interface GeoValidationIssue {
  id: string;
  severity: 'ERROR' | 'WARNING';
  code:
    | 'REGION_HAS_PARENT'
    | 'MISSING_PARENT'
    | 'INVALID_PARENT_LEVEL'
    | 'ORPHAN_RECORD'
    | 'CIRCULAR_HIERARCHY'
    | 'DUPLICATE_ID'
    | 'DUPLICATE_OFFICIAL_CODE'
    | 'DUPLICATE_NAME_IN_PARENT'
    | 'MISSING_COORDINATES'
    | 'OUTSIDE_OROMIA_BOUNDS'
    | 'INVALID_GEOJSON'
    | 'EMPTY_GEOMETRY'
    | 'UNVERIFIED_RECORD'
    | 'INCONSISTENT_SOURCE_VERSION';
  locationId?: string;
  locationName?: string;
  message: string;
}

export interface GeoCompletenessReport {
  totalUnits: number;
  verifiedUnits: number;
  unverifiedUnits: number;
  contestedUnits: number;
  countsByLevel: Record<LocationLevel, number>;
  countsByClassification: Record<string, number>;
  withCoordinates: number;
  missingCoordinates: number;
  coordinatesOutsideOromia: number;
  geoJsonFeatureCount: number;
  invalidGeoJsonCount: number;
  sourceVersions: string[];
  issues: GeoValidationIssue[];
  isValid: boolean;
}

export interface GeoReconciliationConflict {
  id: string;
  severity: 'ERROR' | 'WARNING';
  category:
    | 'DUPLICATE_ID'
    | 'DUPLICATE_CODE'
    | 'DUPLICATE_NAME'
    | 'HIERARCHY'
    | 'BOUNDS'
    | 'GEOMETRY'
    | 'PARENT_REASSIGNMENT'
    | 'PARSE';
  entityName: string;
  officialCode?: string;
  detail: string;
}

export interface GeoReconciliationReport {
  reportId: string;
  generatedAt: number;
  format: 'JSON' | 'CSV' | 'GEOJSON';
  authorizedForCommit: boolean;
  blockingReasons: string[];
  summary: {
    incomingRecords: number;
    incomingFeatures: number;
    additions: number;
    updates: number;
    unchanged: number;
    rejectedOrSkipped: number;
    hierarchyErrors: number;
    duplicateConflicts: number;
    outOfBoundsCount: number;
    warningsCount: number;
  };
  additions: Array<{
    id: string;
    code: string;
    name: string;
    level: LocationLevel;
    administrativeType?: LocationAdminClassification;
    parentId?: string;
  }>;
  updates: Array<{
    id: string;
    name: string;
    changes: Array<{ field: string; before: string; after: string }>;
  }>;
  conflicts: GeoReconciliationConflict[];
}

export interface GeoImportPreview {
  format: 'JSON' | 'CSV' | 'GEOJSON';
  parsedUnits: LocationUnit[];
  parsedFeatures: GeoJSONFeature[];
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  relationshipChanges: string[];
  discrepancies: string[];
  validationReport: GeoCompletenessReport;
  reconciliationReport: GeoReconciliationReport;
}

export function isPointInsideOromiaBounds(lat?: number, lng?: number): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) {
    return false;
  }
  return (
    lat >= OROMIA_BBOX.minLat &&
    lat <= OROMIA_BBOX.maxLat &&
    lng >= OROMIA_BBOX.minLng &&
    lng <= OROMIA_BBOX.maxLng
  );
}

export function checkCoordinateBounds(
  lat?: number,
  lng?: number
): { valid: boolean; reason?: string } {
  if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) {
    return { valid: false, reason: 'Missing or non-numeric latitude/longitude coordinates.' };
  }
  if (!isPointInsideOromiaBounds(lat, lng)) {
    return {
      valid: false,
      reason: `Coordinates (${lat}, ${lng}) fall outside Oromia bounds (${OROMIA_BBOX.minLat}–${OROMIA_BBOX.maxLat}N, ${OROMIA_BBOX.minLng}–${OROMIA_BBOX.maxLng}E).`,
    };
  }
  return { valid: true };
}

function checkRingPoints(
  ring: unknown,
  checkBounds: boolean
): { valid: boolean; outOfBounds: boolean } {
  if (!Array.isArray(ring) || ring.length < 4) {
    return { valid: false, outOfBounds: false };
  }
  let outOfBounds = false;
  for (const pt of ring) {
    if (
      !Array.isArray(pt) ||
      pt.length < 2 ||
      typeof pt[0] !== 'number' ||
      typeof pt[1] !== 'number' ||
      Number.isNaN(pt[0]) ||
      Number.isNaN(pt[1])
    ) {
      return { valid: false, outOfBounds: false };
    }
    // GeoJSON order is [longitude, latitude]
    if (checkBounds && !isPointInsideOromiaBounds(pt[1], pt[0])) {
      outOfBounds = true;
    }
  }
  return { valid: true, outOfBounds };
}

export function validateGeoJsonFeature(
  feature: GeoJSONFeature,
  options: { verifyOromiaBounds?: boolean } = {}
): string | null {
  const verifyBounds = options.verifyOromiaBounds ?? true;
  if (!feature || feature.type !== 'Feature' || !feature.geometry) {
    return 'Feature missing geometry object.';
  }
  const { type, coordinates } = feature.geometry;
  if (type !== 'Polygon' && type !== 'MultiPolygon') {
    return `Unsupported geometry type: ${String(type)}.`;
  }
  if (!Array.isArray(coordinates) || coordinates.length === 0) {
    return 'Empty geometry coordinates.';
  }

  if (type === 'Polygon') {
    const poly = coordinates as number[][][];
    for (const ring of poly) {
      const res = checkRingPoints(ring, verifyBounds);
      if (!res.valid) {
        return 'Polygon contains invalid or unclosed coordinate ring (<4 points).';
      }
      if (res.outOfBounds) {
        return 'Polygon coordinates fall outside Oromia geographic bounds.';
      }
    }
  } else {
    const multi = coordinates as number[][][][];
    for (const poly of multi) {
      if (!Array.isArray(poly) || poly.length === 0) {
        return 'MultiPolygon contains empty polygon array.';
      }
      for (const ring of poly) {
        const res = checkRingPoints(ring, verifyBounds);
        if (!res.valid) {
          return 'MultiPolygon contains invalid ring geometry.';
        }
        if (res.outOfBounds) {
          return 'MultiPolygon coordinates fall outside Oromia geographic bounds.';
        }
      }
    }
  }
  return null;
}

function computePolygonCentroid(geometry: {
  type: string;
  coordinates: unknown;
}): { latitude?: number; longitude?: number } {
  const collectRing = (ring: unknown, acc: Array<[number, number]>) => {
    if (!Array.isArray(ring)) return;
    for (const pt of ring) {
      if (Array.isArray(pt) && typeof pt[0] === 'number' && typeof pt[1] === 'number') {
        acc.push([pt[0], pt[1]]);
      }
    }
  };

  if (geometry.type === 'Point' && Array.isArray(geometry.coordinates)) {
    const [lng, lat] = geometry.coordinates as number[];
    if (typeof lat === 'number' && typeof lng === 'number') {
      return { latitude: lat, longitude: lng };
    }
    return {};
  }

  const pts: Array<[number, number]> = [];
  if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
    collectRing(geometry.coordinates[0], pts);
  } else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly)) collectRing(poly[0], pts);
    }
  }

  if (pts.length === 0) return {};
  const sumLng = pts.reduce((s, p) => s + p[0], 0);
  const sumLat = pts.reduce((s, p) => s + p[1], 0);
  return {
    latitude: Number((sumLat / pts.length).toFixed(5)),
    longitude: Number((sumLng / pts.length).toFixed(5)),
  };
}

/**
 * Resolves full Region -> Zone -> Woreda -> Kebele ancestry path safely (preventing cycles).
 */
export function resolveLocationAncestry(
  locationId: string,
  locations: LocationUnit[] | Map<string, LocationUnit>
): {
  pathIds: string[];
  regionId?: string;
  zoneId?: string;
  woredaId?: string;
  kebeleId?: string;
  hasCycle: boolean;
} {
  const byId = locations instanceof Map ? locations : new Map(locations.map((l) => [l.id, l]));
  const chain: LocationUnit[] = [];
  const visited = new Set<string>();
  let cursor = byId.get(locationId);
  let hasCycle = false;

  while (cursor) {
    if (visited.has(cursor.id)) {
      hasCycle = true;
      break;
    }
    visited.add(cursor.id);
    chain.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }

  let regionId: string | undefined;
  let zoneId: string | undefined;
  let woredaId: string | undefined;
  let kebeleId: string | undefined;

  for (const item of chain) {
    if (item.level === 'REGION') regionId = item.id;
    if (item.level === 'ZONE') zoneId = item.id;
    if (item.level === 'WOREDA') woredaId = item.id;
    if (item.level === 'KEBELE') kebeleId = item.id;
  }

  return {
    pathIds: chain.map((c) => c.id),
    regionId,
    zoneId,
    woredaId,
    kebeleId,
    hasCycle,
  };
}

/**
 * Validates Oromia 4-level hierarchy, special-case administrative linkages,
 * duplicate IDs/codes/names, coordinate bounds, and GeoJSON geometries.
 */
export function validateLocationHierarchy(
  locations: LocationUnit[],
  geoJson?: GeoJSONFeatureCollection
): GeoCompletenessReport {
  const issues: GeoValidationIssue[] = [];
  const seenIds = new Set<string>();
  const seenOfficialCodes = new Map<string, string>();
  const seenNameInParent = new Map<string, string>();
  const byId = new Map<string, LocationUnit>();

  for (const loc of locations) {
    if (seenIds.has(loc.id)) {
      issues.push({
        id: `dup-id-${loc.id}-${issues.length}`,
        severity: 'ERROR',
        code: 'DUPLICATE_ID',
        locationId: loc.id,
        locationName: loc.name,
        message: `Duplicate location identifier "${loc.id}".`,
      });
    } else {
      seenIds.add(loc.id);
      byId.set(loc.id, loc);
    }
  }

  const countsByLevel: Record<LocationLevel, number> = {
    REGION: 0,
    ZONE: 0,
    WOREDA: 0,
    KEBELE: 0,
  };
  const countsByClassification: Record<string, number> = {};
  const sourceVersionsSet = new Set<string>();

  let verifiedUnits = 0;
  let unverifiedUnits = 0;
  let contestedUnits = 0;
  let withCoordinates = 0;
  let missingCoordinates = 0;
  let coordinatesOutsideOromia = 0;

  for (const loc of locations) {
    countsByLevel[loc.level] += 1;
    const cls = loc.administrativeType || loc.level;
    countsByClassification[cls] = (countsByClassification[cls] || 0) + 1;

    if (loc.sourceVersion) sourceVersionsSet.add(loc.sourceVersion);
    if (loc.verificationStatus === 'CONTESTED') contestedUnits += 1;
    else if (loc.verificationStatus === 'UNVERIFIED') {
      unverifiedUnits += 1;
      issues.push({
        id: `unverified-${loc.id}`,
        severity: 'WARNING',
        code: 'UNVERIFIED_RECORD',
        locationId: loc.id,
        locationName: loc.name,
        message: `Administrative unit "${loc.name}" is marked UNVERIFIED.`,
      });
    } else {
      verifiedUnits += 1;
    }

    if (loc.officialCode && loc.officialCode.trim()) {
      const key = loc.officialCode.trim().toLowerCase();
      const prev = seenOfficialCodes.get(key);
      if (prev && prev !== loc.id) {
        issues.push({
          id: `dup-code-${loc.id}-${issues.length}`,
          severity: 'ERROR',
          code: 'DUPLICATE_OFFICIAL_CODE',
          locationId: loc.id,
          locationName: loc.name,
          message: `Duplicate official administrative code "${loc.officialCode}" (shared with ${prev}).`,
        });
      } else {
        seenOfficialCodes.set(key, loc.id);
      }
    }

    const nameKey = `${loc.parentId || 'ROOT'}::${loc.level}::${loc.name.trim().toLowerCase()}`;
    const prevNameId = seenNameInParent.get(nameKey);
    if (prevNameId && prevNameId !== loc.id) {
      issues.push({
        id: `dup-name-${loc.id}-${issues.length}`,
        severity: 'ERROR',
        code: 'DUPLICATE_NAME_IN_PARENT',
        locationId: loc.id,
        locationName: loc.name,
        message: `Duplicate administrative name "${loc.name}" under parent "${loc.parentId || 'ROOT'}".`,
      });
    } else {
      seenNameInParent.set(nameKey, loc.id);
    }

    if (loc.level === 'REGION') {
      if (loc.parentId) {
        issues.push({
          id: `reg-parent-${loc.id}`,
          severity: 'ERROR',
          code: 'REGION_HAS_PARENT',
          locationId: loc.id,
          locationName: loc.name,
          message: `Region "${loc.name}" cannot have a parentId (${loc.parentId}).`,
        });
      }
    } else {
      if (!loc.parentId) {
        issues.push({
          id: `orphan-${loc.id}`,
          severity: 'ERROR',
          code: 'ORPHAN_RECORD',
          locationId: loc.id,
          locationName: loc.name,
          message: `${loc.level} "${loc.name}" is missing required parentId.`,
        });
      } else {
        const parent = byId.get(loc.parentId);
        if (!parent) {
          issues.push({
            id: `missing-parent-${loc.id}`,
            severity: 'ERROR',
            code: 'MISSING_PARENT',
            locationId: loc.id,
            locationName: loc.name,
            message: `${loc.level} "${loc.name}" references nonexistent parent "${loc.parentId}".`,
          });
        } else {
          const validZoneParent = loc.level === 'ZONE' && parent.level === 'REGION';
          // Documented Oromia special-case linkages: Special Woredas and Town Administrations may report under ZONE or directly under REGION
          const validWoredaParent =
            loc.level === 'WOREDA' &&
            (parent.level === 'ZONE' ||
              (parent.level === 'REGION' &&
                (loc.administrativeType === 'SPECIAL_WOREDA' ||
                  loc.administrativeType === 'TOWN_ADMINISTRATION')));
          const validKebeleParent = loc.level === 'KEBELE' && parent.level === 'WOREDA';
          if (!validZoneParent && !validWoredaParent && !validKebeleParent) {
            issues.push({
              id: `bad-parent-level-${loc.id}`,
              severity: 'ERROR',
              code: 'INVALID_PARENT_LEVEL',
              locationId: loc.id,
              locationName: loc.name,
              message: `${loc.level} "${loc.name}" has invalid parent level ${parent.level} (${parent.name}).`,
            });
          }
        }
      }
    }

    const ancestry = resolveLocationAncestry(loc.id, byId);
    if (ancestry.hasCycle) {
      issues.push({
        id: `cycle-${loc.id}`,
        severity: 'ERROR',
        code: 'CIRCULAR_HIERARCHY',
        locationId: loc.id,
        locationName: loc.name,
        message: `Circular parent-child relationship detected involving "${loc.name}".`,
      });
    }

    if (typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') {
      missingCoordinates += 1;
      issues.push({
        id: `missing-coord-${loc.id}`,
        severity: 'WARNING',
        code: 'MISSING_COORDINATES',
        locationId: loc.id,
        locationName: loc.name,
        message: `"${loc.name}" has no stored coordinates.`,
      });
    } else {
      withCoordinates += 1;
      if (!isPointInsideOromiaBounds(loc.latitude, loc.longitude)) {
        coordinatesOutsideOromia += 1;
        issues.push({
          id: `oob-coord-${loc.id}`,
          severity: 'ERROR',
          code: 'OUTSIDE_OROMIA_BOUNDS',
          locationId: loc.id,
          locationName: loc.name,
          message: `"${loc.name}" coordinates (${loc.latitude}, ${loc.longitude}) fall outside Oromia bounds (${OROMIA_BBOX.minLat}–${OROMIA_BBOX.maxLat}N, ${OROMIA_BBOX.minLng}–${OROMIA_BBOX.maxLng}E).`,
        });
      }
    }
  }

  if (sourceVersionsSet.size > 1) {
    issues.push({
      id: 'inconsistent-versions',
      severity: 'WARNING',
      code: 'INCONSISTENT_SOURCE_VERSION',
      message: `Multiple administrative source versions present: ${Array.from(sourceVersionsSet).join(', ')}.`,
    });
  }

  let invalidGeoJsonCount = 0;
  const features = geoJson?.features || [];
  for (const feat of features) {
    const err = validateGeoJsonFeature(feat, { verifyOromiaBounds: true });
    if (err) {
      invalidGeoJsonCount += 1;
      issues.push({
        id: `geojson-${feat?.properties?.id || invalidGeoJsonCount}`,
        severity: 'ERROR',
        code: err.includes('Empty')
          ? 'EMPTY_GEOMETRY'
          : err.includes('outside Oromia')
            ? 'OUTSIDE_OROMIA_BOUNDS'
            : 'INVALID_GEOJSON',
        locationId: feat?.properties?.id,
        locationName: feat?.properties?.name,
        message: `GeoJSON feature "${feat?.properties?.name || 'unknown'}": ${err}`,
      });
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'ERROR');
  return {
    totalUnits: locations.length,
    verifiedUnits,
    unverifiedUnits,
    contestedUnits,
    countsByLevel,
    countsByClassification,
    withCoordinates,
    missingCoordinates,
    coordinatesOutsideOromia,
    geoJsonFeatureCount: features.length,
    invalidGeoJsonCount,
    sourceVersions: Array.from(sourceVersionsSet),
    issues,
    isValid: !hasErrors,
  };
}

/**
 * Prevents unsafe deletion of administrative units referenced by children or operational records.
 */
export function canDeleteLocation(
  locationId: string,
  state: Pick<
    CentralAppState,
    'locations' | 'records' | 'tasks' | 'hrStaff' | 'indicators' | 'documents' | 'users'
  >
): { allowed: boolean; reason?: string } {
  const child = state.locations.find((l) => l.parentId === locationId);
  if (child) {
    return {
      allowed: false,
      reason: `Cannot delete unit: child administrative unit "${child.name}" depends on it.`,
    };
  }
  const refCount =
    state.records.filter(
      (r) =>
        r.locationId === locationId ||
        r.zoneId === locationId ||
        r.woredaId === locationId ||
        r.kebeleId === locationId
    ).length +
    state.tasks.filter((t) => t.locationId === locationId).length +
    state.hrStaff.filter((h) => h.dutyLocationId === locationId).length +
    state.indicators.filter((i) => i.locationId === locationId).length +
    state.documents.filter((d) => d.locationId === locationId).length +
    state.users.filter((u) => u.assignedLocationId === locationId).length;
  if (refCount > 0) {
    return {
      allowed: false,
      reason: `Cannot delete unit: ${refCount} operational/governance records reference this location.`,
    };
  }
  return { allowed: true };
}

function detectCsvDelimiter(headerLine: string): string {
  const candidates = ['\t', ',', ';'];
  let best = ',';
  let bestCount = 0;
  for (const delim of candidates) {
    const count = headerLine.split(delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

function splitCsvRow(line: string, delimiter = ','): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseCsvGeoDataset(text: string): Record<string, string>[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const delimiter = detectCsvDelimiter(lines[0]);
  const headers = splitCsvRow(lines[0], delimiter).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cols = splitCsvRow(line, delimiter);
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? '';
    });
    return row;
  });
}

export function parseGeoJsonDataset(rawText: string): GeoJSONFeatureCollection | null {
  const rawParsed = JSON.parse(rawText) as
    | GeoJSONFeatureCollection
    | { type: 'Feature'; properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } };
  if (rawParsed?.type === 'FeatureCollection' && Array.isArray(rawParsed.features)) {
    return rawParsed;
  }
  if (rawParsed?.type === 'Feature') {
    return {
      type: 'FeatureCollection',
      features: [rawParsed as unknown as GeoJSONFeature],
    };
  }
  return null;
}

function pickField(row: Record<string, string>, keys: string[]): string | undefined {
  const lowerMap = new Map(Object.entries(row).map(([k, v]) => [k.trim().toLowerCase(), v]));
  for (const key of keys) {
    const val = lowerMap.get(key.toLowerCase());
    if (val !== undefined && val.trim() !== '') return val.trim();
  }
  return undefined;
}

function normalizeLevel(rawLevel?: string): LocationLevel | null {
  if (!rawLevel) return null;
  const upper = rawLevel.trim().toUpperCase();
  if (upper === 'REGION' || upper === 'ADMIN1' || upper === '1') return 'REGION';
  if (upper === 'ZONE' || upper === 'SPECIAL_ZONE' || upper === 'ADMIN2' || upper === '2') {
    return 'ZONE';
  }
  if (
    upper === 'WOREDA' ||
    upper === 'WEREDA' ||
    upper === 'DISTRICT' ||
    upper === 'TOWN' ||
    upper === 'TOWN_ADMINISTRATION' ||
    upper === 'SPECIAL_WOREDA' ||
    upper === 'ADMIN3' ||
    upper === '3'
  ) {
    return 'WOREDA';
  }
  if (upper === 'KEBELE' || upper === 'ADMIN4' || upper === '4') return 'KEBELE';
  return null;
}

function normalizeAdminType(
  rawType: string | undefined,
  level: LocationLevel
): LocationAdminClassification {
  const upper = rawType?.trim().toUpperCase();
  const valid: LocationAdminClassification[] = [
    'REGION',
    'REGULAR_ZONE',
    'SPECIAL_ZONE',
    'TOWN_ADMINISTRATION',
    'SPECIAL_WOREDA',
    'RURAL_WOREDA',
    'RURAL_KEBELE',
    'URBAN_KEBELE',
  ];
  if (upper && valid.includes(upper as LocationAdminClassification)) {
    return upper as LocationAdminClassification;
  }
  if (level === 'REGION') return 'REGION';
  if (level === 'ZONE') return 'REGULAR_ZONE';
  if (level === 'WOREDA') return 'RURAL_WOREDA';
  return 'RURAL_KEBELE';
}

interface IncomingRawUnit {
  id?: string;
  code?: string;
  officialCode?: string;
  name: string;
  afaanOromoName?: string;
  alternativeNames?: string[];
  level: LocationLevel;
  administrativeType?: LocationAdminClassification;
  parentId?: string;
  parentCode?: string;
  parentName?: string;
  latitude?: number;
  longitude?: number;
  sourceDataset?: string;
  sourceVersion?: string;
  verificationStatus?: 'VERIFIED' | 'UNVERIFIED' | 'CONTESTED';
}

/**
 * Controlled Oromia Geographic Dataset Import Pipeline:
 * 1. Parses CSV, GeoJSON, or JSON datasets safely.
 * 2. Detects duplicates within the incoming batch and against existing state.
 * 3. Validates parent-child hierarchies (including Special Zones & Town Administrations).
 * 4. Verifies Oromia coordinate bounds on points and polygon rings.
 * 5. Produces a comprehensive GeoReconciliationReport before authorizing injection into BQQU_SMART_STATE.
 */
export function parseAndPreviewGeoImport(
  rawText: string,
  format: 'JSON' | 'CSV' | 'GEOJSON',
  existingLocations: LocationUnit[],
  existingGeoJson: GeoJSONFeatureCollection,
  organizationUnitId: string,
  userId: string
): GeoImportPreview {
  const now = Date.now();
  const workingList = [...existingLocations];
  const existingById = new Map(existingLocations.map((l) => [l.id, l]));
  const existingByCode = new Map(
    existingLocations
      .filter((l) => l.officialCode || l.code)
      .map((l) => [(l.officialCode || l.code).trim().toLowerCase(), l])
  );
  const existingByName = new Map(
    existingLocations.map((l) => [`${l.level}::${sanitizeLocationToken(l.name)}`, l])
  );

  const importedUnits: LocationUnit[] = [];
  const importedFeatures: GeoJSONFeature[] = [];
  const discrepancies: string[] = [];
  const conflicts: GeoReconciliationConflict[] = [];

  // Track intra-batch duplicates
  const batchIds = new Set<string>();
  const batchOfficialCodes = new Set<string>();
  const batchNameKeys = new Set<string>();
  let incomingRecords = 0;
  let incomingFeatures = 0;
  let rejectedOrSkipped = 0;
  let duplicateConflicts = 0;
  let outOfBoundsCount = 0;

  const upsertNormalizedUnit = (raw: IncomingRawUnit): LocationUnit | null => {
    incomingRecords += 1;

    if (!raw.name || !raw.name.trim()) {
      rejectedOrSkipped += 1;
      conflicts.push({
        id: `parse-empty-name-${incomingRecords}`,
        severity: 'ERROR',
        category: 'PARSE',
        entityName: '(unnamed row)',
        officialCode: raw.officialCode || raw.code,
        detail: `Incoming row #${incomingRecords} is missing a required administrative unit name.`,
      });
      return null;
    }

    // Intra-batch duplicate officialCode check
    const rawCodeNorm = (raw.officialCode || '').trim().toLowerCase();
    if (rawCodeNorm) {
      if (batchOfficialCodes.has(rawCodeNorm)) {
        duplicateConflicts += 1;
        conflicts.push({
          id: `batch-dup-code-${rawCodeNorm}-${incomingRecords}`,
          severity: 'ERROR',
          category: 'DUPLICATE_CODE',
          entityName: raw.name,
          officialCode: raw.officialCode,
          detail: `Duplicate officialCode "${raw.officialCode}" repeated inside the imported dataset.`,
        });
      } else {
        batchOfficialCodes.add(rawCodeNorm);
      }
    }

    const matchedParent: LocationUnit | undefined =
      (raw.parentId
        ? existingById.get(raw.parentId) || importedUnits.find((u) => u.id === raw.parentId)
        : undefined) ||
      (raw.parentCode
        ? existingByCode.get(raw.parentCode.trim().toLowerCase()) ||
          importedUnits.find(
            (u) => (u.officialCode || u.code).toLowerCase() === raw.parentCode!.trim().toLowerCase()
          )
        : undefined) ||
      (raw.parentName
        ? existingLocations.find(
            (u) => sanitizeLocationToken(u.name) === sanitizeLocationToken(raw.parentName!)
          ) ||
          importedUnits.find(
            (u) => sanitizeLocationToken(u.name) === sanitizeLocationToken(raw.parentName!)
          )
        : undefined);

    const resolvedParentId = raw.level === 'REGION' ? undefined : matchedParent?.id || raw.parentId;
    if (raw.level !== 'REGION' && !resolvedParentId) {
      const msg = `Unit "${raw.name}" (${raw.level}) could not match parent "${raw.parentCode || raw.parentName || 'none'}".`;
      discrepancies.push(msg);
      conflicts.push({
        id: `parent-missing-${incomingRecords}`,
        severity: 'ERROR',
        category: 'HIERARCHY',
        entityName: raw.name,
        officialCode: raw.officialCode || raw.code,
        detail: msg,
      });
    }

    // Intra-batch duplicate name under same parent & level check
    const batchNameKey = `${resolvedParentId || 'ROOT'}::${raw.level}::${sanitizeLocationToken(raw.name)}`;
    if (batchNameKeys.has(batchNameKey)) {
      duplicateConflicts += 1;
      conflicts.push({
        id: `batch-dup-name-${incomingRecords}`,
        severity: 'ERROR',
        category: 'DUPLICATE_NAME',
        entityName: raw.name,
        officialCode: raw.officialCode || raw.code,
        detail: `Duplicate unit name "${raw.name}" (${raw.level}) under the same parent within the imported dataset.`,
      });
    } else {
      batchNameKeys.add(batchNameKey);
    }

    const codeLookup = (raw.officialCode || raw.code || '').trim().toLowerCase();
    const matchById = raw.id ? existingById.get(raw.id) : undefined;
    const matchByCode = codeLookup ? existingByCode.get(codeLookup) : undefined;
    const matchByName = existingByName.get(`${raw.level}::${sanitizeLocationToken(raw.name)}`);

    // Detect cross-field identity collision (e.g. code matches one existing unit while id/name matches another)
    if (matchById && matchByCode && matchById.id !== matchByCode.id) {
      duplicateConflicts += 1;
      conflicts.push({
        id: `cross-dup-code-${incomingRecords}`,
        severity: 'ERROR',
        category: 'DUPLICATE_CODE',
        entityName: raw.name,
        officialCode: raw.officialCode || raw.code,
        detail: `Official code "${raw.officialCode || raw.code}" already belongs to "${matchByCode.name}" (${matchByCode.id}), conflicting with ID "${matchById.id}".`,
      });
    }

    const match = matchById || matchByCode || matchByName;

    const stableId = match
      ? match.id
      : generateLocationId(
          {
            id: raw.id,
            officialCode: raw.officialCode,
            code: raw.code,
            name: raw.name,
            level: raw.level,
            administrativeType: raw.administrativeType,
            parentId: resolvedParentId,
          },
          workingList
        );

    if (batchIds.has(stableId)) {
      duplicateConflicts += 1;
      conflicts.push({
        id: `batch-dup-id-${stableId}-${incomingRecords}`,
        severity: 'ERROR',
        category: 'DUPLICATE_ID',
        entityName: raw.name,
        officialCode: raw.officialCode || raw.code,
        detail: `Resolved ID "${stableId}" appears multiple times in the incoming dataset.`,
      });
    } else {
      batchIds.add(stableId);
    }

    if (
      (raw.latitude !== undefined && Number.isNaN(raw.latitude)) ||
      (raw.longitude !== undefined && Number.isNaN(raw.longitude))
    ) {
      outOfBoundsCount += 1;
      conflicts.push({
        id: `nan-coord-${stableId}-${incomingRecords}`,
        severity: 'ERROR',
        category: 'BOUNDS',
        entityName: raw.name,
        officialCode: raw.officialCode || raw.code,
        detail: `Malformed non-numeric coordinates provided for "${raw.name}".`,
      });
    }

    const lat =
      typeof raw.latitude === 'number' && !Number.isNaN(raw.latitude)
        ? raw.latitude
        : match?.latitude;
    const lng =
      typeof raw.longitude === 'number' && !Number.isNaN(raw.longitude)
        ? raw.longitude
        : match?.longitude;

    if (typeof lat === 'number' && typeof lng === 'number' && !isPointInsideOromiaBounds(lat, lng)) {
      outOfBoundsCount += 1;
      conflicts.push({
        id: `bounds-${stableId}-${incomingRecords}`,
        severity: 'ERROR',
        category: 'BOUNDS',
        entityName: raw.name,
        officialCode: raw.officialCode || raw.code,
        detail: `Coordinates (${lat}, ${lng}) fall outside Oromia bounds (${OROMIA_BBOX.minLat}–${OROMIA_BBOX.maxLat}N, ${OROMIA_BBOX.minLng}–${OROMIA_BBOX.maxLng}E).`,
      });
    }

    const adminType = normalizeAdminType(
      raw.administrativeType || match?.administrativeType,
      raw.level
    );
    const isSpecialCase =
      adminType === 'SPECIAL_ZONE' ||
      adminType === 'TOWN_ADMINISTRATION' ||
      adminType === 'SPECIAL_WOREDA';

    const unit: LocationUnit = {
      id: stableId,
      code: raw.code || raw.officialCode || match?.code || stableId.toUpperCase(),
      officialCode: raw.officialCode || match?.officialCode,
      name: raw.name.trim(),
      englishName: raw.name.trim(),
      afaanOromoName: raw.afaanOromoName || match?.afaanOromoName,
      alternativeNames: raw.alternativeNames || match?.alternativeNames,
      level: raw.level,
      administrativeType: adminType,
      ruralUrban:
        adminType === 'TOWN_ADMINISTRATION' || adminType === 'URBAN_KEBELE'
          ? 'URBAN'
          : adminType === 'RURAL_WOREDA' || adminType === 'RURAL_KEBELE'
            ? 'RURAL'
            : match?.ruralUrban || 'MIXED',
      parentId: resolvedParentId,
      parentCode: raw.parentCode || match?.parentCode,
      adminLevelNumber: (raw.level === 'REGION' ? 1 : raw.level === 'ZONE' ? 2 : raw.level === 'WOREDA' ? 3 : 4),
      isSpecialCase,
      specialCaseNote: isSpecialCase
        ? adminType === 'SPECIAL_ZONE'
          ? 'Oromia Special Zone / City Administration'
          : adminType === 'TOWN_ADMINISTRATION'
            ? 'Urban Town Administration'
            : 'Special Woreda administrative jurisdiction'
        : match?.specialCaseNote,
      latitude: lat,
      longitude: lng,
      coordinateQuality:
        typeof raw.latitude === 'number' && typeof raw.longitude === 'number'
          ? 'CENTROID_ESTIMATED'
          : match?.coordinateQuality || 'MISSING',
      verificationStatus: raw.verificationStatus || match?.verificationStatus || 'VERIFIED',
      sourceDataset: raw.sourceDataset || 'Controlled Geo Import',
      sourceVersion: raw.sourceVersion || 'import-v1',
      effectiveDate: new Date(now).toISOString().slice(0, 10),
      active: true,
      organizationUnitId,
      createdByUserId: match?.createdByUserId || userId,
      createdAt: match?.createdAt || now,
      updatedAt: now,
    };

    importedUnits.push(unit);
    workingList.push(unit);
    return unit;
  };

  try {
    if (format === 'CSV') {
      const rows = parseCsvGeoDataset(rawText);
      if (rows.length === 0) {
        discrepancies.push('CSV dataset has no data rows (header + at least 1 row required).');
        conflicts.push({
          id: 'csv-empty',
          severity: 'ERROR',
          category: 'PARSE',
          entityName: 'CSV Dataset',
          detail: 'CSV must include a header row and at least one administrative unit row.',
        });
      }
      for (const r of rows) {
        const rawLevel = pickField(r, ['level', 'adminLevel', 'adm_level']);
        const level = normalizeLevel(rawLevel || 'WOREDA');
        const name = pickField(r, ['name', 'englishName', 'adm_name', 'unitName']);
        if (!level || !name) {
          rejectedOrSkipped += 1;
          conflicts.push({
            id: `csv-invalid-row-${rejectedOrSkipped}`,
            severity: 'ERROR',
            category: 'PARSE',
            entityName: name || '(unnamed)',
            detail: `Invalid CSV row: missing valid level ("${rawLevel || ''}") or name.`,
          });
          continue;
        }
        const latStr = pickField(r, ['latitude', 'lat', 'y']);
        const lngStr = pickField(r, ['longitude', 'lng', 'lon', 'x']);
        upsertNormalizedUnit({
          id: pickField(r, ['id']),
          code: pickField(r, ['code', 'officialCode', 'pcode']),
          officialCode: pickField(r, ['officialCode', 'pcode']),
          name,
          afaanOromoName: pickField(r, ['afaanOromoName', 'oromoName', 'name_om']),
          level,
          administrativeType: pickField(r, ['administrativeType', 'adminType', 'classification']) as
            | LocationAdminClassification
            | undefined,
          parentId: pickField(r, ['parentId']),
          parentCode: pickField(r, ['parentCode', 'parentPcode']),
          parentName: pickField(r, ['parentName']),
          latitude: latStr !== undefined ? Number(latStr) : undefined,
          longitude: lngStr !== undefined ? Number(lngStr) : undefined,
          sourceDataset: pickField(r, ['sourceDataset']) || 'CSV Controlled Import',
          sourceVersion: pickField(r, ['sourceVersion']) || 'csv-v1',
          verificationStatus:
            (pickField(r, ['verificationStatus']) as LocationUnit['verificationStatus']) ||
            'VERIFIED',
        });
      }
    } else if (format === 'JSON') {
      const parsed = JSON.parse(rawText);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.locations)
          ? parsed.locations
          : [];
      if (arr.length === 0) {
        discrepancies.push('JSON dataset contained 0 location entries.');
      }
      for (const item of arr) {
        const level = normalizeLevel(item?.level);
        if (!item?.name || !level) {
          rejectedOrSkipped += 1;
          conflicts.push({
            id: `json-invalid-item-${rejectedOrSkipped}`,
            severity: 'ERROR',
            category: 'PARSE',
            entityName: item?.name || '(unnamed)',
            detail: 'JSON item missing required name or valid level.',
          });
          continue;
        }
        upsertNormalizedUnit({
          ...item,
          level,
        });
      }
    } else if (format === 'GEOJSON') {
      const fc = parseGeoJsonDataset(rawText);

      if (!fc) {
        discrepancies.push('Invalid GeoJSON: expected a FeatureCollection or Feature object.');
        conflicts.push({
          id: 'geojson-root-invalid',
          severity: 'ERROR',
          category: 'GEOMETRY',
          entityName: 'GeoJSON Root',
          detail: 'Expected GeoJSON FeatureCollection with a features array.',
        });
      } else {
        for (const feat of fc.features) {
          incomingFeatures += 1;
          const props = (feat.properties || {}) as Record<string, unknown>;
          const geom = feat.geometry as { type?: string; coordinates?: unknown } | undefined;
          const level = normalizeLevel(String(props.level || props.adminLevel || 'ZONE')) || 'ZONE';
          const name = String(
            props.name || props.englishName || props.officialCode || props.code || 'Unnamed Feature'
          );

          const centroid = geom?.type ? computePolygonCentroid({ type: geom.type, coordinates: geom.coordinates }) : {};
          const propLat = typeof props.latitude === 'number' ? props.latitude : centroid.latitude;
          const propLng = typeof props.longitude === 'number' ? props.longitude : centroid.longitude;

          const unit = upsertNormalizedUnit({
            id: props.id ? String(props.id) : undefined,
            code: props.code ? String(props.code) : props.officialCode ? String(props.officialCode) : undefined,
            officialCode: props.officialCode ? String(props.officialCode) : undefined,
            name,
            afaanOromoName: props.afaanOromoName ? String(props.afaanOromoName) : undefined,
            level,
            administrativeType: props.administrativeType as LocationAdminClassification | undefined,
            parentId: props.parentId ? String(props.parentId) : undefined,
            parentCode: props.parentCode ? String(props.parentCode) : undefined,
            parentName: props.parentName ? String(props.parentName) : undefined,
            latitude: propLat,
            longitude: propLng,
            sourceDataset: props.sourceDataset
              ? String(props.sourceDataset)
              : fc.name || 'GeoJSON Controlled Import',
            sourceVersion: fc.version || 'geojson-v1',
          });

          if (!unit) continue;

          if (geom?.type === 'Polygon' || geom?.type === 'MultiPolygon') {
            const normalizedFeat: GeoJSONFeature = {
              type: 'Feature',
              properties: {
                id: unit.id,
                code: unit.code,
                officialCode: unit.officialCode,
                name: unit.name,
                level: unit.level,
                administrativeType: unit.administrativeType,
                parentId: unit.parentId,
                sourceDataset: unit.sourceDataset,
              },
              geometry: {
                type: geom.type,
                coordinates: geom.coordinates as number[][][] | number[][][][],
              },
            };
            const geomErr = validateGeoJsonFeature(normalizedFeat, { verifyOromiaBounds: true });
            if (geomErr) {
              conflicts.push({
                id: `geojson-geom-${unit.id}-${incomingFeatures}`,
                severity: 'ERROR',
                category: geomErr.includes('outside Oromia') ? 'BOUNDS' : 'GEOMETRY',
                entityName: unit.name,
                officialCode: unit.officialCode,
                detail: geomErr,
              });
            }
            importedFeatures.push(normalizedFeat);
          } else if (geom?.type === 'Point') {
            // Point feature centroid already attached to unit; verify point coordinates
            if (
              typeof propLat !== 'number' ||
              typeof propLng !== 'number' ||
              !isPointInsideOromiaBounds(propLat, propLng)
            ) {
              conflicts.push({
                id: `geojson-pt-oob-${unit.id}-${incomingFeatures}`,
                severity: 'ERROR',
                category: 'BOUNDS',
                entityName: unit.name,
                officialCode: unit.officialCode,
                detail: `GeoJSON Point feature coordinates (${propLat}, ${propLng}) are invalid or outside Oromia bounds.`,
              });
            }
          } else {
            conflicts.push({
              id: `geojson-unsupported-${unit.id}-${incomingFeatures}`,
              severity: 'ERROR',
              category: 'GEOMETRY',
              entityName: unit.name,
              officialCode: unit.officialCode,
              detail: `Unsupported GeoJSON geometry type "${String(geom?.type)}". Expected Polygon, MultiPolygon, or Point.`,
            });
          }
        }
      }
    }
  } catch (err) {
    const msg = `Parse error: ${err instanceof Error ? err.message : String(err)}`;
    discrepancies.push(msg);
    conflicts.push({
      id: 'parse-exception',
      severity: 'ERROR',
      category: 'PARSE',
      entityName: `${format} Payload`,
      detail: msg,
    });
  }

  // Merge preview dataset & compute exact reconciliation diffs
  const mergedMap = new Map(existingLocations.map((l) => [l.id, l]));
  let addedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  const relationshipChanges: string[] = [];
  const additions: GeoReconciliationReport['additions'] = [];
  const updates: GeoReconciliationReport['updates'] = [];

  for (const unit of importedUnits) {
    const prev = mergedMap.get(unit.id);
    if (!prev) {
      addedCount += 1;
      additions.push({
        id: unit.id,
        code: unit.officialCode || unit.code,
        name: unit.name,
        level: unit.level,
        administrativeType: unit.administrativeType,
        parentId: unit.parentId,
      });
    } else {
      const changes: Array<{ field: string; before: string; after: string }> = [];
      if (prev.parentId !== unit.parentId) {
        const msg = `"${unit.name}" parent changed: ${prev.parentId || 'ROOT'} → ${unit.parentId || 'ROOT'}`;
        relationshipChanges.push(msg);
        changes.push({
          field: 'parentId',
          before: prev.parentId || 'ROOT',
          after: unit.parentId || 'ROOT',
        });
        conflicts.push({
          id: `parent-reassign-${unit.id}`,
          severity: 'WARNING',
          category: 'PARENT_REASSIGNMENT',
          entityName: unit.name,
          officialCode: unit.officialCode,
          detail: msg,
        });
      }
      if (prev.name !== unit.name) {
        changes.push({ field: 'name', before: prev.name, after: unit.name });
      }
      if ((prev.officialCode || '') !== (unit.officialCode || '')) {
        changes.push({
          field: 'officialCode',
          before: prev.officialCode || '—',
          after: unit.officialCode || '—',
        });
      }
      if ((prev.administrativeType || '') !== (unit.administrativeType || '')) {
        changes.push({
          field: 'administrativeType',
          before: prev.administrativeType || '—',
          after: unit.administrativeType || '—',
        });
      }
      if (prev.latitude !== unit.latitude || prev.longitude !== unit.longitude) {
        changes.push({
          field: 'coordinates',
          before: `${prev.latitude ?? '—'}, ${prev.longitude ?? '—'}`,
          after: `${unit.latitude ?? '—'}, ${unit.longitude ?? '—'}`,
        });
      }

      if (changes.length > 0) {
        updatedCount += 1;
        updates.push({ id: unit.id, name: unit.name, changes });
      } else {
        unchangedCount += 1;
      }
    }
    mergedMap.set(unit.id, unit);
  }

  const allMergedRaw = Array.from(mergedMap.values());
  const mergedLocations = allMergedRaw.map((loc) => {
    const ancestry = resolveLocationAncestry(loc.id, mergedMap);
    return {
      ...loc,
      regionId: ancestry.regionId,
      zoneId: ancestry.zoneId,
      woredaId: ancestry.woredaId,
      kebeleId: ancestry.kebeleId,
      path: ancestry.pathIds,
      depth: (loc.level === 'REGION' ? 0 : loc.level === 'ZONE' ? 1 : loc.level === 'WOREDA' ? 2 : 3) as
        | 0
        | 1
        | 2
        | 3,
      hierarchyVerified: !ancestry.hasCycle,
    };
  });

  const mergedFeatureMap = new Map(existingGeoJson.features.map((f) => [f.properties.id, f]));
  for (const feat of importedFeatures) {
    mergedFeatureMap.set(feat.properties.id, feat);
  }
  const mergedGeoJson: GeoJSONFeatureCollection = {
    type: 'FeatureCollection',
    name: existingGeoJson.name || 'Oromia Boundaries',
    version: `merged-${new Date(now).toISOString().slice(0, 10)}`,
    features: Array.from(mergedFeatureMap.values()),
  };

  const validationReport = validateLocationHierarchy(mergedLocations, mergedGeoJson);

  // Merge post-validation errors into reconciliation conflicts if not already represented
  let hierarchyErrors = conflicts.filter((c) => c.category === 'HIERARCHY').length;
  for (const issue of validationReport.issues) {
    if (issue.severity === 'ERROR') {
      const category: GeoReconciliationConflict['category'] =
        issue.code === 'DUPLICATE_ID'
          ? 'DUPLICATE_ID'
          : issue.code === 'DUPLICATE_OFFICIAL_CODE'
            ? 'DUPLICATE_CODE'
            : issue.code === 'DUPLICATE_NAME_IN_PARENT'
              ? 'DUPLICATE_NAME'
              : issue.code === 'OUTSIDE_OROMIA_BOUNDS'
                ? 'BOUNDS'
                : issue.code === 'INVALID_GEOJSON' || issue.code === 'EMPTY_GEOMETRY'
                  ? 'GEOMETRY'
                  : 'HIERARCHY';
      if (category === 'HIERARCHY') hierarchyErrors += 1;
      if (category === 'DUPLICATE_ID' || category === 'DUPLICATE_CODE' || category === 'DUPLICATE_NAME') {
        duplicateConflicts += 1;
      }
      if (!conflicts.some((c) => c.detail === issue.message)) {
        conflicts.push({
          id: `val-${issue.id}`,
          severity: 'ERROR',
          category,
          entityName: issue.locationName || issue.locationId || 'Hierarchy',
          detail: issue.message,
        });
      }
    }
  }

  const blockingErrors = conflicts.filter((c) => c.severity === 'ERROR');
  const warningsCount =
    conflicts.filter((c) => c.severity === 'WARNING').length +
    validationReport.issues.filter((i) => i.severity === 'WARNING').length;

  const blockingReasons: string[] = [];
  if (importedUnits.length === 0 && importedFeatures.length === 0) {
    blockingReasons.push('No valid administrative units or features were parsed from the dataset.');
  }
  if (!validationReport.isValid) {
    blockingReasons.push('Post-merge hierarchy validation contains blocking errors.');
  }
  if (blockingErrors.length > 0) {
    blockingReasons.push(`${blockingErrors.length} reconciliation conflict(s) require resolution before commit.`);
  }

  const authorizedForCommit = blockingReasons.length === 0;

  const reconciliationReport: GeoReconciliationReport = {
    reportId: `recon-${now}`,
    generatedAt: now,
    format,
    authorizedForCommit,
    blockingReasons,
    summary: {
      incomingRecords,
      incomingFeatures,
      additions: addedCount,
      updates: updatedCount,
      unchanged: unchangedCount,
      rejectedOrSkipped,
      hierarchyErrors,
      duplicateConflicts,
      outOfBoundsCount,
      warningsCount,
    },
    additions,
    updates,
    conflicts,
  };

  return {
    format,
    parsedUnits: mergedLocations,
    parsedFeatures: mergedGeoJson.features,
    addedCount,
    updatedCount,
    unchangedCount,
    relationshipChanges,
    discrepancies,
    validationReport,
    reconciliationReport,
  };
}

/**
 * Authorizes a previewed import against reconciliation rules before injecting
 * any geographic records or polygons into BQQU_SMART_STATE.
 */
export function authorizeGeoImportForState(
  preview: GeoImportPreview,
  currentState: Pick<CentralAppState, 'locations' | 'geoJsonBoundaries'>
): {
  authorized: boolean;
  reasons: string[];
  nextLocations?: LocationUnit[];
  nextGeoJson?: GeoJSONFeatureCollection;
  auditSummary: string;
} {
  if (!preview.reconciliationReport.authorizedForCommit || !preview.validationReport.isValid) {
    return {
      authorized: false,
      reasons:
        preview.reconciliationReport.blockingReasons.length > 0
          ? preview.reconciliationReport.blockingReasons
          : ['Reconciliation gate rejected dataset injection due to validation errors.'],
      auditSummary: `Blocked ${preview.format} import (${preview.reconciliationReport.conflicts.length} conflicts).`,
    };
  }

  const recheck = validateLocationHierarchy(preview.parsedUnits, {
    ...currentState.geoJsonBoundaries,
    features: preview.parsedFeatures,
  });
  if (!recheck.isValid) {
    return {
      authorized: false,
      reasons: recheck.issues.filter((i) => i.severity === 'ERROR').map((i) => i.message),
      auditSummary: 'Blocked import on final pre-injection verification.',
    };
  }

  const nextVersion = `import-${new Date().toISOString().slice(0, 10)}`;
  return {
    authorized: true,
    reasons: [],
    nextLocations: preview.parsedUnits,
    nextGeoJson: {
      ...currentState.geoJsonBoundaries,
      version: nextVersion,
      features: preview.parsedFeatures,
    },
    auditSummary: `Reconciled (${preview.reconciliationReport.reportId}) & committed +${preview.addedCount} added, ${preview.updatedCount} updated (${preview.format}).`,
  };
}
