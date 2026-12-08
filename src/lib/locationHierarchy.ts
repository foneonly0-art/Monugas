import { OROMIA_GEOJSON_BOUNDARIES, OROMIA_LOCATIONS } from '../data/oromiaData';
import type {
  CanonicalLocationLevel,
  GeoJSONFeatureCollection,
  LocationLevel,
  LocationUnit,
} from '../types/bqqu';
import {
  type GeoCompletenessReport,
  validateLocationHierarchy as runGeoHierarchyValidation,
} from './oromiaGeoValidator';

export interface LocationHierarchyIndex {
  byId: Map<string, LocationUnit>;
  byParentId: Map<string, LocationUnit[]>;
  byLevel: Record<LocationLevel, LocationUnit[]>;
  zones: LocationUnit[];
  pathCache: Map<string, LocationUnit[]>;
  searchableEntries: Array<{
    unit: LocationUnit;
    haystack: string;
  }>;
}

const INDEX_CACHE = new WeakMap<LocationUnit[], LocationHierarchyIndex>();
const EMPTY_ARRAY: LocationUnit[] = [];

function normalizeLocationLevel(level: LocationLevel | CanonicalLocationLevel): LocationLevel {
  const upper = level.toUpperCase();
  if (upper === 'REGION' || upper === 'ZONE' || upper === 'WOREDA' || upper === 'KEBELE') {
    return upper;
  }
  return 'WOREDA';
}

export function buildLocationHierarchyIndex(locations: LocationUnit[]): LocationHierarchyIndex {
  const cached = INDEX_CACHE.get(locations);
  if (cached) return cached;

  const byId = new Map<string, LocationUnit>();
  const byParentId = new Map<string, LocationUnit[]>();
  const byLevel: Record<LocationLevel, LocationUnit[]> = {
    REGION: [],
    ZONE: [],
    WOREDA: [],
    KEBELE: [],
  };
  const searchableEntries: LocationHierarchyIndex['searchableEntries'] = [];

  for (const unit of locations) {
    byId.set(unit.id, unit);
    byLevel[unit.level].push(unit);
    if (unit.parentId) {
      const list = byParentId.get(unit.parentId);
      if (list) list.push(unit);
      else byParentId.set(unit.parentId, [unit]);
    }
    const parts = [
      unit.name,
      unit.englishName || '',
      unit.afaanOromoName || '',
      unit.officialCode || '',
      unit.codabPcode || '',
      unit.csaWcode || '',
      unit.code || '',
      ...(unit.alternativeNames || []),
    ];
    searchableEntries.push({
      unit,
      haystack: parts.join(' ').toLowerCase(),
    });
  }

  // Sort child buckets deterministically without mutating callers' inputs
  const byNameAsc = (a: LocationUnit, b: LocationUnit) => a.name.localeCompare(b.name);
  byLevel.REGION.sort(byNameAsc);
  byLevel.ZONE.sort(byNameAsc);
  byLevel.WOREDA.sort(byNameAsc);
  byLevel.KEBELE.sort(byNameAsc);
  for (const children of byParentId.values()) {
    children.sort(byNameAsc);
  }

  const index: LocationHierarchyIndex = {
    byId,
    byParentId,
    byLevel,
    zones: byLevel.ZONE,
    pathCache: new Map<string, LocationUnit[]>(),
    searchableEntries,
  };
  INDEX_CACHE.set(locations, index);
  return index;
}

export function getAllZones(locations: LocationUnit[] = OROMIA_LOCATIONS): LocationUnit[] {
  const index = buildLocationHierarchyIndex(locations);
  return [...index.zones];
}

export function getWoredasByZone(
  zoneId: string,
  locations: LocationUnit[] = OROMIA_LOCATIONS
): LocationUnit[] {
  if (!zoneId) return [];
  const index = buildLocationHierarchyIndex(locations);
  const zone = index.byId.get(zoneId);
  if (!zone || zone.level !== 'ZONE') return [];
  const children = index.byParentId.get(zoneId) || EMPTY_ARRAY;
  return children.filter((c) => c.level === 'WOREDA');
}

export function getKebelesByWoreda(
  woredaId: string,
  locations: LocationUnit[] = OROMIA_LOCATIONS
): LocationUnit[] {
  if (!woredaId) return [];
  const index = buildLocationHierarchyIndex(locations);
  const woreda = index.byId.get(woredaId);
  if (!woreda || woreda.level !== 'WOREDA') return [];
  const children = index.byParentId.get(woredaId) || EMPTY_ARRAY;
  return children.filter((c) => c.level === 'KEBELE');
}

export function getLocationById(
  id: string,
  locations: LocationUnit[] = OROMIA_LOCATIONS
): LocationUnit | undefined {
  if (!id) return undefined;
  return buildLocationHierarchyIndex(locations).byId.get(id);
}

export function getChildrenByLocationId(
  id: string,
  locations: LocationUnit[] = OROMIA_LOCATIONS
): LocationUnit[] {
  if (!id) return [];
  const children = buildLocationHierarchyIndex(locations).byParentId.get(id);
  return children ? [...children] : [];
}

export function getLocationPath(
  id: string,
  locations: LocationUnit[] = OROMIA_LOCATIONS
): LocationUnit[] {
  if (!id) return [];
  const index = buildLocationHierarchyIndex(locations);
  const cachedPath = index.pathCache.get(id);
  if (cachedPath) return [...cachedPath];

  const chain: LocationUnit[] = [];
  const visited = new Set<string>();
  let cursor = index.byId.get(id);

  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.unshift(cursor);
    cursor = cursor.parentId ? index.byId.get(cursor.parentId) : undefined;
  }

  index.pathCache.set(id, chain);
  return [...chain];
}

export function getLocationsByLevel(
  level: LocationLevel | CanonicalLocationLevel,
  locations: LocationUnit[] = OROMIA_LOCATIONS
): LocationUnit[] {
  const normalized = normalizeLocationLevel(level);
  const index = buildLocationHierarchyIndex(locations);
  return [...index.byLevel[normalized]];
}

export interface SearchLocationsOptions {
  locations?: LocationUnit[];
  level?: LocationLevel | CanonicalLocationLevel;
  parentId?: string;
  limit?: number;
  includeInactive?: boolean;
}

export function searchLocations(
  query: string,
  options: SearchLocationsOptions = {}
): LocationUnit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const locations = options.locations || OROMIA_LOCATIONS;
  const index = buildLocationHierarchyIndex(locations);
  const targetLevel = options.level ? normalizeLocationLevel(options.level) : null;
  const limit = options.limit ?? 25;
  const includeInactive = options.includeInactive ?? false;

  const matches: LocationUnit[] = [];
  for (const entry of index.searchableEntries) {
    const unit = entry.unit;
    if (!includeInactive && !unit.active) continue;
    if (targetLevel && unit.level !== targetLevel) continue;
    if (options.parentId && unit.parentId !== options.parentId) continue;
    if (!entry.haystack.includes(q)) continue;
    matches.push(unit);
    if (matches.length >= limit) break;
  }
  return matches;
}

export function validateLocationHierarchy(
  locations: LocationUnit[] = OROMIA_LOCATIONS,
  geoJson: GeoJSONFeatureCollection = OROMIA_GEOJSON_BOUNDARIES
): GeoCompletenessReport {
  return runGeoHierarchyValidation(locations, geoJson);
}
