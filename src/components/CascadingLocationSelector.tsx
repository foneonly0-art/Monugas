import React, { useMemo, useState } from 'react';
import { Building2, MapPin, Search, X } from 'lucide-react';
import { buildLocationHierarchyIndex, searchLocations } from '../lib/locationHierarchy';
import type { LocationUnit } from '../types/bqqu';

export interface CascadingLocationSelection {
  regionId: string;
  zoneId: string;
  woredaId: string;
  kebeleId: string;
  effectiveLocationId: string;
}

interface CascadingLocationSelectorProps {
  locations: LocationUnit[];
  value: string; // selected locationId (any level)
  onChange: (selection: CascadingLocationSelection) => void;
  allowAllAtAnyLevel?: boolean;
  compact?: boolean;
  label?: string;
}

/**
 * Resolves full 4-level cascading selection from any locationId.
 * Supports both standard Region -> Zone -> Woreda -> Kebele hierarchies
 * and Oromia special cases (Special Zones, Town Administrations, and
 * Special Woredas reporting either under a Zone or directly under Region).
 */
export function resolveSelectionFromId(
  locations: LocationUnit[],
  locationId: string
): CascadingLocationSelection {
  const index = buildLocationHierarchyIndex(locations);
  const byId = index.byId;
  const target = byId.get(locationId);
  const defaultRegion = index.byLevel.REGION[0]?.id || 'loc-oromia';

  if (!target) {
    return {
      regionId: defaultRegion,
      zoneId: '',
      woredaId: '',
      kebeleId: '',
      effectiveLocationId: defaultRegion,
    };
  }

  // Walk authoritative parent chain so mismatched or partially-hydrated units always resolve cleanly
  let regionId = '';
  let zoneId = '';
  let woredaId = '';
  let kebeleId = '';

  const visited = new Set<string>();
  let cursor: LocationUnit | undefined = target;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.level === 'REGION' && !regionId) regionId = cursor.id;
    if (cursor.level === 'ZONE' && !zoneId) zoneId = cursor.id;
    if (cursor.level === 'WOREDA' && !woredaId) woredaId = cursor.id;
    if (cursor.level === 'KEBELE' && !kebeleId) kebeleId = cursor.id;
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }

  return {
    regionId: regionId || target.regionId || defaultRegion,
    zoneId,
    woredaId,
    kebeleId,
    effectiveLocationId: target.id,
  };
}

/**
 * Computes valid child dropdown options for each level, including special-case
 * handling for Special Zones (Shaggar / Finfinne), Town Administrations, and Special Woredas.
 */
export function getLocationHierarchyOptions(
  locations: LocationUnit[],
  current: Pick<CascadingLocationSelection, 'regionId' | 'zoneId' | 'woredaId'>
) {
  const index = buildLocationHierarchyIndex(locations);
  const regions = index.byLevel.REGION.filter((l) => l.active);

  const regionChildren = current.regionId
    ? index.byParentId.get(current.regionId) || []
    : index.byLevel.ZONE;

  const zones = regionChildren.filter((l) => l.active && l.level === 'ZONE');
  const regularZones = zones.filter((z) => z.administrativeType !== 'SPECIAL_ZONE');
  const specialZones = zones.filter((z) => z.administrativeType === 'SPECIAL_ZONE');

  const woredas = (
    current.zoneId
      ? (index.byParentId.get(current.zoneId) || []).filter(
          (l) => l.active && l.level === 'WOREDA'
        )
      : regionChildren.filter(
          (l) =>
            l.active &&
            l.level === 'WOREDA' &&
            (l.administrativeType === 'TOWN_ADMINISTRATION' ||
              l.administrativeType === 'SPECIAL_WOREDA')
        )
  );

  const ruralWoredas = woredas.filter(
    (w) =>
      w.administrativeType !== 'TOWN_ADMINISTRATION' &&
      w.administrativeType !== 'SPECIAL_WOREDA'
  );
  const townAdmins = woredas.filter(
    (w) => w.administrativeType === 'TOWN_ADMINISTRATION'
  );
  const specialWoredas = woredas.filter(
    (w) => w.administrativeType === 'SPECIAL_WOREDA'
  );

  const kebeles = current.woredaId
    ? (index.byParentId.get(current.woredaId) || []).filter(
        (l) => l.active && l.level === 'KEBELE'
      )
    : [];

  return {
    regions,
    zones,
    regularZones,
    specialZones,
    woredas,
    ruralWoredas,
    townAdmins,
    specialWoredas,
    kebeles,
  };
}

/**
 * Performs 100% offline search across English name, Afaan Oromo name,
 * alternative names, official P-code, and local code.
 */
export function searchOfflineLocations(
  locations: LocationUnit[],
  query: string,
  limit = 8
): LocationUnit[] {
  if (query.trim().length < 2) return [];
  return searchLocations(query, { locations, limit });
}

function formatAdminTag(unit: LocationUnit): string {
  switch (unit.administrativeType) {
    case 'SPECIAL_ZONE':
      return 'Special Zone';
    case 'TOWN_ADMINISTRATION':
      return 'Town Admin';
    case 'SPECIAL_WOREDA':
      return 'Special Woreda';
    case 'URBAN_KEBELE':
      return 'Urban Kebele';
    case 'RURAL_KEBELE':
      return 'Rural Kebele';
    default:
      return unit.level;
  }
}

export const CascadingLocationSelector: React.FC<CascadingLocationSelectorProps> = ({
  locations,
  value,
  onChange,
  allowAllAtAnyLevel = false,
  compact = false,
  label = 'Administrative Location (Region → Zone → Woreda → Kebele)',
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const byId = useMemo(() => buildLocationHierarchyIndex(locations).byId, [locations]);
  const current = useMemo(() => resolveSelectionFromId(locations, value), [locations, value]);

  const {
    regions,
    regularZones,
    specialZones,
    woredas,
    ruralWoredas,
    townAdmins,
    specialWoredas,
    kebeles,
  } = useMemo(() => getLocationHierarchyOptions(locations, current), [locations, current]);

  const quickSearchMatches = useMemo(
    () => searchOfflineLocations(locations, searchQuery, 8),
    [locations, searchQuery]
  );

  const activeZone = current.zoneId ? byId.get(current.zoneId) : undefined;
  const activeWoreda = current.woredaId ? byId.get(current.woredaId) : undefined;
  const activeEffective = byId.get(current.effectiveLocationId);

  const handleRegionChange = (regionId: string) => {
    onChange({
      regionId,
      zoneId: '',
      woredaId: '',
      kebeleId: '',
      effectiveLocationId: regionId,
    });
  };

  const handleZoneChange = (zoneId: string) => {
    onChange({
      regionId: current.regionId,
      zoneId,
      woredaId: '',
      kebeleId: '',
      effectiveLocationId: zoneId || current.regionId,
    });
  };

  const handleWoredaChange = (woredaId: string) => {
    onChange({
      regionId: current.regionId,
      zoneId: current.zoneId,
      woredaId,
      kebeleId: '',
      effectiveLocationId: woredaId || current.zoneId || current.regionId,
    });
  };

  const handleKebeleChange = (kebeleId: string) => {
    onChange({
      regionId: current.regionId,
      zoneId: current.zoneId,
      woredaId: current.woredaId,
      kebeleId,
      effectiveLocationId: kebeleId || current.woredaId || current.zoneId || current.regionId,
    });
  };

  const inputClass = compact
    ? 'w-full min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#0F2942] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942]'
    : 'w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F2942] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942]';

  const woredaLabel =
    activeZone?.administrativeType === 'SPECIAL_ZONE'
      ? '3. Sub-City / Special Woreda / Town'
      : '3. Woreda / Town Admin';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">{label}</span>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSearchQuery('');
            }}
            placeholder="Offline search (English, Afaan Oromo, P-code)..."
            aria-label="Offline administrative location search"
            className="w-full min-h-[34px] rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#0F2942] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear location search"
              className="absolute right-2 top-2 rounded p-0.5 text-slate-400 hover:text-slate-600 focus-visible:outline-2 focus-visible:outline-[#0F2942]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          {quickSearchMatches.length > 0 && (
            <div className="absolute right-0 top-full z-30 mt-1 w-full rounded-md border border-slate-200 bg-white shadow-lg">
              {quickSearchMatches.map((m) => {
                const parentName = m.parentId ? byId.get(m.parentId)?.name : undefined;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onChange(resolveSelectionFromId(locations, m.id));
                      setSearchQuery('');
                    }}
                    className="flex w-full items-center justify-between gap-2 border-b border-slate-100 px-3 py-1.5 text-left text-xs last:border-b-0 hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-800">{m.name}</div>
                      <div className="truncate text-[11px] text-slate-500">
                        {m.afaanOromoName || m.name}
                        {parentName ? ` · ${parentName}` : ''}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-slate-500">
                      {formatAdminTag(m)} · {m.officialCode || m.code}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600">1. Region</label>
          <select
            aria-label="1. Region"
            value={current.regionId}
            onChange={(e) => handleRegionChange(e.target.value)}
            className={inputClass}
          >
            {regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.officialCode || r.code})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600">
            2. Zone / Special Zone
          </label>
          <select
            aria-label="2. Zone / Special Zone"
            value={current.zoneId}
            onChange={(e) => handleZoneChange(e.target.value)}
            className={inputClass}
          >
            <option value="">
              {allowAllAtAnyLevel
                ? 'All Zones / Direct Regional Units'
                : woredas.length > 0
                  ? '— Direct Region / Select Zone —'
                  : '— Select Zone —'}
            </option>
            {specialZones.length > 0 && (
              <optgroup label="Special Zones / City Administrations">
                {specialZones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name} (Special Zone)
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Administrative Zones">
              {regularZones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600">
            {woredaLabel}
          </label>
          <select
            aria-label="3. Woreda / Town Admin"
            value={current.woredaId}
            onChange={(e) => handleWoredaChange(e.target.value)}
            disabled={woredas.length === 0}
            className={`${inputClass} disabled:bg-slate-100 disabled:text-slate-400`}
          >
            <option value="">
              {woredas.length === 0
                ? 'Select Zone first'
                : allowAllAtAnyLevel
                  ? 'All Woredas & Towns'
                  : '— Select Woreda / Town —'}
            </option>
            {townAdmins.length > 0 && (
              <optgroup label="Town / City Administrations">
                {townAdmins.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} (Town Admin)
                  </option>
                ))}
              </optgroup>
            )}
            {specialWoredas.length > 0 && (
              <optgroup label="Special Woredas / Sub-Cities">
                {specialWoredas.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} (Special Woreda)
                  </option>
                ))}
              </optgroup>
            )}
            {ruralWoredas.length > 0 && (
              <optgroup label="Rural Woredas">
                {ruralWoredas.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600">
            4. Kebele (Rural / Urban)
          </label>
          <select
            aria-label="4. Kebele"
            value={current.kebeleId}
            onChange={(e) => handleKebeleChange(e.target.value)}
            disabled={!current.woredaId || kebeles.length === 0}
            className={`${inputClass} disabled:bg-slate-100 disabled:text-slate-400`}
          >
            <option value="">
              {!current.woredaId
                ? 'Select Woreda first'
                : kebeles.length === 0
                  ? 'No kebeles imported yet'
                  : allowAllAtAnyLevel
                    ? 'All Kebeles'
                    : '— Select Kebele —'}
            </option>
            {kebeles.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name} ({k.administrativeType === 'URBAN_KEBELE' ? 'Urban' : 'Rural'})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Special-case administrative context indicator (zero-pill inline line) */}
      {(activeZone?.administrativeType === 'SPECIAL_ZONE' ||
        activeWoreda?.administrativeType === 'TOWN_ADMINISTRATION' ||
        activeWoreda?.administrativeType === 'SPECIAL_WOREDA' ||
        activeEffective) && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
          {activeWoreda?.administrativeType === 'TOWN_ADMINISTRATION' ? (
            <Building2 className="h-3.5 w-3.5 text-[#0F2942]" />
          ) : (
            <MapPin className="h-3.5 w-3.5 text-emerald-700" />
          )}
          <span className="font-semibold text-[#0F2942]">
            {activeEffective?.name || 'Oromia Regional State'}
          </span>
          {activeEffective && (
            <>
              <span>·</span>
              <span>{formatAdminTag(activeEffective)}</span>
              {activeEffective.officialCode && (
                <>
                  <span>·</span>
                  <span className="font-mono">{activeEffective.officialCode}</span>
                </>
              )}
              {activeZone?.administrativeType === 'SPECIAL_ZONE' && (
                <>
                  <span>·</span>
                  <span className="text-emerald-800 font-medium">
                    Special Zone jurisdiction (sub-cities & urban/peri-urban kebeles)
                  </span>
                </>
              )}
              {activeWoreda?.administrativeType === 'TOWN_ADMINISTRATION' && !current.zoneId && (
                <>
                  <span>·</span>
                  <span className="text-[#0F2942] font-medium">
                    Direct Regional Town Administration (no intermediate Zone)
                  </span>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
