import type { LocationAdminClassification, LocationLevel, LocationUnit } from '../types/bqqu';

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(7, '0');
}

export function sanitizeLocationToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

const LEVEL_PREFIX: Record<LocationLevel, string> = {
  REGION: 'reg',
  ZONE: 'zn',
  WOREDA: 'wr',
  KEBELE: 'kb',
};

export interface LocationIdInput {
  id?: string;
  officialCode?: string;
  code?: string;
  name: string;
  level: LocationLevel;
  administrativeType?: LocationAdminClassification;
  parentId?: string;
  parentCode?: string;
  parentName?: string;
  ancestryKey?: string;
}

export function buildHierarchicalSlug(name: string, parentContext?: string): string {
  const nameToken = sanitizeLocationToken(name);
  const parentToken = parentContext ? sanitizeLocationToken(parentContext).replace(/^loc-(reg|zn|wr|kb)-/, '') : '';
  if (parentToken && nameToken) {
    return `${parentToken.slice(0, 14)}-${nameToken}`.slice(0, 36);
  }
  return nameToken || 'unit';
}

/**
 * Deterministic, hierarchy-aware, collision-safe LocationUnit identifier generator.
 * - Preserves existing/legacy IDs verbatim during edits and migrations.
 * - Reuses existing IDs when matching immutable officialCode/code at the same level & parent scope.
 * - Uses full parent ancestry + normalized Unicode name + FNV-1a hash when generating new IDs
 *   so identically named woredas/kebeles under different parents (e.g., Kersa, Goro, Jarso) never collide.
 */
export function generateLocationId(
  input: LocationIdInput,
  existingLocations: LocationUnit[] = []
): string {
  // 1. Preserve valid pre-existing/legacy ID verbatim
  if (input.id && /^[a-zA-Z0-9_-]{1,64}$/.test(input.id)) {
    return input.id;
  }

  const prefix = LEVEL_PREFIX[input.level];
  const existingById = new Map(existingLocations.map((l) => [l.id, l]));
  const parentScope = input.ancestryKey || input.parentId || input.parentCode || input.parentName || 'root';

  // 2. Prefer immutable officialCode or code if provided
  const codeCandidate = (input.officialCode || input.code || '').trim();
  if (codeCandidate) {
    const codeNorm = codeCandidate.toLowerCase();
    const existingByCode = existingLocations.find(
      (l) =>
        l.level === input.level &&
        ((l.officialCode && l.officialCode.trim().toLowerCase() === codeNorm) ||
          l.code.trim().toLowerCase() === codeNorm) &&
        (!input.parentId || !l.parentId || l.parentId === input.parentId)
    );
    if (existingByCode) {
      return existingByCode.id;
    }

    const token = sanitizeLocationToken(codeCandidate) || fnv1aHash(codeCandidate);
    const baseId = `loc-${prefix}-${token}`.slice(0, 64);
    if (!existingById.has(baseId)) {
      return baseId;
    }
    const disambiguated = `${baseId.slice(0, 52)}-${fnv1aHash(`${parentScope}:${input.name}:${codeCandidate}`)}`.slice(0, 64);
    if (!existingById.has(disambiguated)) {
      return disambiguated;
    }
  }

  // 3. Deterministic hierarchical fallback incorporating parent context + Unicode name
  const normalizedName = sanitizeLocationToken(input.name) || 'unit';
  const unicodeName = input.name.trim().normalize('NFKC').toLowerCase();
  const adminSuffix = input.administrativeType ? `:${input.administrativeType}` : '';
  const seed = `${input.level}:${parentScope}:${unicodeName}${adminSuffix}`;
  const hash = fnv1aHash(seed);
  const hierarchicalToken = buildHierarchicalSlug(input.name, input.parentId ? undefined : input.parentName);
  let candidate = `loc-${prefix}-${hierarchicalToken.slice(0, 22)}-${hash}`.slice(0, 64);

  let counter = 1;
  while (existingById.has(candidate)) {
    const existing = existingById.get(candidate);
    if (
      existing &&
      existing.level === input.level &&
      (existing.parentId || '') === (input.parentId || '') &&
      sanitizeLocationToken(existing.name) === normalizedName
    ) {
      return candidate;
    }
    candidate = `loc-${prefix}-${normalizedName.slice(0, 16)}-${hash}-${counter}`.slice(0, 64);
    counter += 1;
  }

  return candidate;
}

export function validateUniqueLocationIds(locations: LocationUnit[]): {
  unique: boolean;
  duplicateIds: string[];
} {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const loc of locations) {
    if (seen.has(loc.id)) {
      duplicates.add(loc.id);
    } else {
      seen.add(loc.id);
    }
  }
  return {
    unique: duplicates.size === 0,
    duplicateIds: Array.from(duplicates),
  };
}
