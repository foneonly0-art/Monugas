import type {
  CanonicalLocationLevel,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  KebeleLocationNode,
  LocationAdminClassification,
  LocationLevel,
  LocationUnit,
  RegionLocationNode,
  WoredaLocationNode,
  ZoneLocationNode,
} from '../types/bqqu';
import { generateLocationId } from '../lib/locationIds.ts';
import {
  OROMIA_CSV_KEBELE_TUPLES,
  OROMIA_CSV_STATS,
  OROMIA_PILOT_KEBELE_CSV_CODES,
  type CsvKebeleTuple,
} from './oromiaCsvKebeles.ts';
import { OROMIA_ZONE_SPECS, type ZoneSpec } from './oromiaZoneWoredaRecords.ts';

export interface GeographicSourceProvenance {
  id: string;
  sourceOrganization: string;
  datasetName: string;
  publicationDate: string;
  administrativeReferenceDate: string;
  downloadDate: string;
  license: string;
  geographicLevel: string;
  geographicAccuracy: string;
  completeness: string;
  knownLimitations: string[];
}

export const OROMIA_DATASET_VINTAGE = {
  version: '2026.12-oromia-full-csv-v5',
  effectiveDate: '2026-12-07',
  primaryAdminSource:
    'CSA / Ethio-GIS Ethiopia Administrative Boundaries CSV (R_CODE=4, 6,810 Admin-4 rows) + UN OCHA HDX COD-AB v04 (Admin 0–3 P-codes) + Caffee Proc. No. 250/2015 E.C. & Official Municipal Registries (sco.gov.et, schcourt.gov.et, mui.gov.et, hu.edu.et)',
  secondaryBoundarySource: 'UN OCHA FISS / HDX Ethiopia COD-AB v04 (Admin 0–3)',
  kebeleScopeNote:
    `Complete Oromia hierarchy populated locally from authoritative CSA Administrative Boundaries CSV (${OROMIA_CSV_STATS.totalCsvRowsOromia.toLocaleString()} Oromia Admin-4 rows across ${OROMIA_CSV_STATS.distinctCsvWoredas} CSA woredas), OCHA COD-AB v04 Admin-3 P-code harmonization, Regiopolis sub-cities (Bishoftu & Shashemene), verified urban kebele registries (Jimma City's 17, Shashemene's 8, Robe's 3), Bedeno's 42 kebeles, and 12 pilot sites.`,
};

export const OROMIA_DATA_PROVENANCE: GeographicSourceProvenance[] = [
  {
    id: 'prov-csa-admin-csv',
    sourceOrganization: 'Central Statistical Agency (CSA) / Ethiopian Statistical Service (ESS)',
    datasetName: 'Ethiopia_AdminBoundaries__2__6fc2edd9.csv (Filtered R_CODE = 4: Oromia)',
    publicationDate: '2024-01-01',
    administrativeReferenceDate: 'CSA National Kebele Delimitation Reference (275 W_CODEs)',
    downloadDate: '2026-12-07',
    license: 'Official Public Administrative Boundary Registry',
    geographicLevel: 'Region, Zones (401–420), Woredas (275 W_CODEs), Towns & Rural Kebeles (6,810 RK_CODEs)',
    geographicAccuracy: 'Deterministic Admin-4 RK_CODE codes mapped to canonical modern Zone & Woreda centroids',
    completeness:
      'Covers all 6,810 Oromia Admin-4 units in the uploaded CSV (367 urban town rows, 6,217 rural kebele rows, and 226 state forest/farm reserve parcels; 0 duplicate RK_CODEs).',
    knownLimitations: [
      'CSA Z_CODE (401–420) groups earlier districts prior to Buno Bedele, West Guji, East Bale, East Borena, and Shaggar City sub-city splits; this app reconciles each CSA W_CODE via explicit csaWcode linkage into its current 24-zone structure.',
      '8 unnamed CSA Reserve Parcels (40405401 [1.04 km²], 40804402 [8.70 km²], 40807402 [2.87 km²], 40817401 [24.94 km²], 40817402 [78.19 km²], 40822401 [2.58 km²], 40822402 [4.62 km²], 41108408 [0.34 km²]) lack an RK_NAME in CSV and remain UNVERIFIED awaiting field/forestry confirmation.',
      '45 active post-census rural woredas and newly chartered municipal towns/sub-cities outside the 275 CSA W_CODE set lack separate Admin-4 kebele shapefiles in this CSV.',
    ],
  },
  {
    id: 'prov-opdb-abstract',
    sourceOrganization: 'Oromia Planning and Development Commission (OPDC / OPDB)',
    datasetName: 'Oromia Statistical Abstract (2020/2021 Baseline & Regional Revisions)',
    publicationDate: '2021-07-01',
    administrativeReferenceDate: '2020/2021 EFY (Historical Baseline)',
    downloadDate: '2026-11-30',
    license: 'Official Regional Government Statistical Publication',
    geographicLevel: 'Region, Zones, Woredas, Towns, Rural & Urban Kebeles',
    geographicAccuracy: 'Tabular administrative roster (no polygon geometry)',
    completeness:
      'Historical baseline: 21 zones, 292 districts, 6,365 rural kebeles, 512 towns, 819 urban kebeles. Modern revisions introduced East Bale, East Borena, and Shaggar City Administration (12 sub-cities).',
    knownLimitations: [
      '2020/2021 counts reflect the historical statistical abstract baseline alongside newer administrative restructurings.',
    ],
  },
  {
    id: 'prov-hdx-codab',
    sourceOrganization: 'OCHA Field Information Services Section (FISS) / HDX & EDRMC',
    datasetName: 'Ethiopia - Subnational Administrative Boundaries (COD-AB v04, humdata.org)',
    publicationDate: '2025-12-01',
    administrativeReferenceDate: '2025-12-01',
    downloadDate: '2026-12-07',
    license: 'CC BY-IGO',
    geographicLevel: 'Admin 0 (Country), Admin 1 (Region), Admin 2 (Zone), Admin 3 (Woreda)',
    geographicAccuracy: 'Operational humanitarian boundary polygons (EPSG:4326); Admin-3 harmonization via codabPcode',
    completeness: 'Covers Oromia Admin 1–3; harmonizes modern 6-digit ET04 P-codes including East Borena Zone (COD-AB ET0422 / OPDB ET0423), Oborso provisional linkage (ET042204), and chartered towns/rural splits.',
    knownLimitations: [
      'UN OCHA COD-AB v04 terminates at Admin-3 (Woreda); newly created Regiopolis sub-cities and some chartered towns awaiting standalone COD-AB ET04 polygons remain UNVERIFIED rather than fabricating P-codes.',
    ],
  },
  {
    id: 'prov-moa-ssgi',
    sourceOrganization: 'Ethiopian Ministry of Agriculture (MoA) & Space Science and Geospatial Institute (SSGI)',
    datasetName: 'National Agricultural Datahub & Ethio-NSDI Administrative Reference',
    publicationDate: '2024-06-15',
    administrativeReferenceDate: '2024-06-15',
    downloadDate: '2026-11-30',
    license: 'Institutional Public Sector Data',
    geographicLevel: 'Region & Zone Agricultural Extension Strata',
    geographicAccuracy: 'Zone & Woreda centroid references (approx. 1–5 km)',
    completeness: 'Covers agricultural zones and major extension command centers.',
    knownLimitations: [
      'Newly restructured town administrations and split kebeles require local woreda verification.',
    ],
  },
  {
    id: 'prov-caffee-restructuring-2023',
    sourceOrganization: 'Caffee Oromia, Supreme Court of Oromia (sco.gov.et), Shashemene City Court (schcourt.gov.et), Ministry of Urban & Infrastructure (mui.gov.et) & Jimma University (hu.edu.et)',
    datasetName: 'Feb 2023 Caffee Proc. No. 250/2015 E.C. Regiopolis Sub-Cities & Urban Kebele Registries',
    publicationDate: '2023-02-27',
    administrativeReferenceDate: '2023-02-27',
    downloadDate: '2026-12-07',
    license: 'Official Regional Government Gazette & Institutional Municipal Registries',
    geographicLevel: 'Regiopolis Cities, Sub-Cities & Urban Admin-4 Kebeles',
    geographicAccuracy: 'Verified jurisdiction names & municipal settlements; awaiting COD-AB Admin-4 polygons',
    completeness:
      'Captures Bishoftu Regiopolis 3 verified sub-cities (Chelelaka, Dhibayu, Dukem), Shashemene Regiopolis 4 verified sub-cities (Alache, Bishan Guracha, Harufa, Melka Sirba) + 8 urban kebeles (mui.gov.et), Jimma City 17 verified urban kebeles (hu.edu.et/NIH), and Robe City 3 urban kebeles (Oda Robe, Baha Biftu, Chefe Donsa).',
    knownLimitations: [
      'Robe City post-2023 3 sub-cities and the exact 10/12/12 internal municipal district (aanaa) gazette tables for Bishoftu, Shashemene, and Robe are omitted rather than invented while open OPDC gazette publications remain restricted.',
      'East Borena Zone (ET0423 / COD-AB ET0422) and Oborso Woreda (EB-OBORSO / ET042204) remain flagged UNVERIFIED awaiting formal OPDC P-code publication.',
    ],
  },
];

export const OROMIA_HISTORICAL_BASELINE_COUNTS = {
  referenceYear: '2020/2021 (Historical Abstract Baseline)',
  zones: 21,
  districts: 292,
  ruralKebeles: 6365,
  towns: 512,
  urbanKebeles: 819,
  note: 'Historical reference alongside the live CSA CSV dataset (6,810 Admin-4 rows across 275 districts reconciled into 24 modern Zones/Special Zones).',
};

const SEED_TS = 1735689600000;
const ORG_ID = 'org-oromia-bqqu';

const CANONICAL_LEVEL_MAP: Record<LocationLevel, CanonicalLocationLevel> = {
  REGION: 'region',
  ZONE: 'zone',
  WOREDA: 'woreda',
  KEBELE: 'kebele',
};

function makeUnit(params: {
  id: string;
  code: string;
  officialCode?: string;
  codabPcode?: string;
  csaWcode?: string;
  name: string;
  afaanOromoName?: string;
  alternativeNames?: string[];
  level: LocationLevel;
  administrativeType: LocationAdminClassification;
  subClassification?: LocationUnit['subClassification'];
  ruralUrban?: 'RURAL' | 'URBAN' | 'MIXED';
  parentId?: string;
  regionId?: string;
  zoneId?: string;
  woredaId?: string;
  kebeleId?: string;
  path: string[];
  depth: 0 | 1 | 2 | 3;
  latitude: number;
  longitude: number;
  coordinateQuality?: LocationUnit['coordinateQuality'];
  boundaryQuality?: LocationUnit['boundaryQuality'];
  verificationStatus?: LocationUnit['verificationStatus'];
  sourceDataset?: string;
  qualityWarning?: string;
  active?: boolean;
}): LocationUnit {
  const status = params.verificationStatus || 'VERIFIED';
  const adminLevelNumber = (params.depth + 1) as 1 | 2 | 3 | 4;
  return {
    id: params.id,
    code: params.code,
    officialCode: params.officialCode,
    codabPcode: params.codabPcode,
    csaWcode: params.csaWcode,
    name: params.name,
    englishName: params.name,
    afaanOromoName: params.afaanOromoName || params.name,
    alternativeNames: params.alternativeNames,
    level: params.level,
    canonicalLevel: CANONICAL_LEVEL_MAP[params.level],
    administrativeType: params.administrativeType,
    subClassification:
      params.subClassification ||
      (params.administrativeType === 'SPECIAL_ZONE' ? 'SPECIAL_ZONE_UNIT' : 'STANDARD'),
    ruralUrban: params.ruralUrban || 'MIXED',
    parentId: params.parentId,
    regionId: params.regionId || 'loc-oromia',
    zoneId: params.zoneId,
    woredaId: params.woredaId,
    kebeleId: params.kebeleId,
    path: params.path,
    parentAncestryPath: params.path.slice(0, -1),
    depth: params.depth,
    adminLevelNumber,
    isSpecialCase:
      params.administrativeType === 'SPECIAL_ZONE' ||
      params.administrativeType === 'TOWN_ADMINISTRATION' ||
      params.administrativeType === 'SPECIAL_WOREDA',
    hierarchyVerified: true,
    isProvisional: status === 'UNVERIFIED',
    latitude: params.latitude,
    longitude: params.longitude,
    boundaryRef: params.level === 'REGION' || params.level === 'ZONE' ? `geo-${params.id}` : undefined,
    coordinateQuality: params.coordinateQuality || 'CENTROID_ESTIMATED',
    boundaryQuality:
      params.boundaryQuality || (params.level === 'REGION' || params.level === 'ZONE' ? 'SIMPLIFIED_POLYGON' : 'NONE'),
    verificationStatus: status,
    sourceDataset: params.sourceDataset || 'OPDB / HDX COD-AB v04 & CSA Ethiopia AdminBoundaries CSV',
    sourceVersion: OROMIA_DATASET_VINTAGE.version,
    effectiveDate: OROMIA_DATASET_VINTAGE.effectiveDate,
    active: params.active ?? true,
    qualityWarning: params.qualityWarning,
    organizationUnitId: ORG_ID,
    createdByUserId: 'system-seed',
    createdAt: SEED_TS,
    updatedAt: SEED_TS,
  };
}

function buildHierarchyDataset(): {
  flatLocations: LocationUnit[];
  treeRoot: RegionLocationNode;
} {
  const flatLocations: LocationUnit[] = [];
  // Lightweight Region+Zone+Woreda list so generateLocationId does not rescan 6,800+ kebeles per Woreda
  const upperTierLocations: LocationUnit[] = [];

  const csvTuplesByWoreda = new Map<string, CsvKebeleTuple[]>();
  for (const tuple of OROMIA_CSV_KEBELE_TUPLES) {
    const list = csvTuplesByWoreda.get(tuple[0]);
    if (list) list.push(tuple);
    else csvTuplesByWoreda.set(tuple[0], [tuple]);
  }

  const regionBase = makeUnit({
    id: 'loc-oromia',
    code: 'ET04',
    officialCode: 'ET04',
    name: 'Oromia Regional State',
    afaanOromoName: 'Naannoo Oromiyaa',
    level: 'REGION',
    administrativeType: 'REGION',
    path: ['loc-oromia'],
    depth: 0,
    latitude: 8.15,
    longitude: 38.85,
    coordinateQuality: 'CENTROID_ESTIMATED',
    boundaryQuality: 'SIMPLIFIED_POLYGON',
    verificationStatus: 'VERIFIED',
  });
  flatLocations.push(regionBase);
  upperTierLocations.push(regionBase);

  const zoneNodes: ZoneLocationNode[] = [];

  for (const z of OROMIA_ZONE_SPECS) {
    const zoneUnit = makeUnit({
      id: z.id,
      code: z.code,
      officialCode: z.officialCode,
      codabPcode: z.codabPcode,
      name: z.name,
      afaanOromoName: z.afaanOromoName,
      alternativeNames: z.alternativeNames,
      level: 'ZONE',
      administrativeType: z.administrativeType,
      parentId: 'loc-oromia',
      regionId: 'loc-oromia',
      zoneId: z.id,
      path: ['loc-oromia', z.id],
      depth: 1,
      latitude: z.lat,
      longitude: z.lng,
      verificationStatus: z.verificationStatus || 'VERIFIED',
      qualityWarning:
        z.verificationStatus === 'UNVERIFIED'
          ? 'Pending formal boundary code harmonization from OPDB (mapped provisionally to UN OCHA COD-AB ET0422).'
          : undefined,
    });
    flatLocations.push(zoneUnit);
    upperTierLocations.push(zoneUnit);

    const woredaNodes: WoredaLocationNode[] = [];

    for (const w of z.woredas) {
      const adminType = w.administrativeType || 'RURAL_WOREDA';
      const woredaId = generateLocationId(
        {
          id: w.id,
          code: w.code,
          name: w.name,
          level: 'WOREDA',
          administrativeType: adminType,
          parentId: z.id,
          parentName: z.name,
        },
        upperTierLocations
      );
      const isVerified =
        w.verificationStatus === 'VERIFIED' || Boolean(w.officialCode);
      const status: LocationUnit['verificationStatus'] =
        w.verificationStatus || (isVerified ? 'VERIFIED' : 'UNVERIFIED');

      const wLat = typeof w.lat === 'number' ? w.lat : z.lat;
      const wLng = typeof w.lng === 'number' ? w.lng : z.lng;

      const woredaUnit = makeUnit({
        id: woredaId,
        code: w.code,
        officialCode: w.officialCode,
        codabPcode: w.codabPcode,
        csaWcode: w.csaWcode,
        name: w.name,
        afaanOromoName: w.afaanOromoName,
        alternativeNames: w.alternativeNames,
        level: 'WOREDA',
        administrativeType: adminType,
        subClassification: w.subClassification,
        ruralUrban: adminType === 'TOWN_ADMINISTRATION' ? 'URBAN' : 'RURAL',
        parentId: z.id,
        regionId: 'loc-oromia',
        zoneId: z.id,
        woredaId,
        path: ['loc-oromia', z.id, woredaId],
        depth: 2,
        latitude: wLat,
        longitude: wLng,
        coordinateQuality: w.coordinateQuality || 'CENTROID_ESTIMATED',
        verificationStatus: status,
        sourceDataset:
          w.sourceDataset ||
          (w.officialCode
            ? 'OPDB / HDX COD-AB v04 Baseline'
            : 'OPDC / CSA Zone District & Municipal Roster (Pending P-Code)'),
        qualityWarning:
          w.qualityWarning ||
          (status === 'UNVERIFIED'
            ? adminType === 'TOWN_ADMINISTRATION'
              ? 'Town/sub-city administration awaiting official P-code reconciliation.'
              : 'Rostered district awaiting official COD-AB P-code and GPS survey confirmation.'
            : undefined),
        active: w.active,
      });
      flatLocations.push(woredaUnit);
      upperTierLocations.push(woredaUnit);

      const kebeleNodes: KebeleLocationNode[] = [];
      for (const k of w.kebeles || []) {
        const csvPilotMatch = OROMIA_PILOT_KEBELE_CSV_CODES[k.id];
        const combinedAltNames = Array.from(
          new Set([
            ...(k.alternativeNames || []),
            ...(csvPilotMatch?.csvName && csvPilotMatch.csvName !== k.name ? [csvPilotMatch.csvName] : []),
          ])
        );
        const kebeleUnit = makeUnit({
          id: k.id,
          code: k.code,
          officialCode: k.officialCode || csvPilotMatch?.rkCode,
          name: k.name,
          afaanOromoName: k.afaanOromoName || k.name,
          alternativeNames: combinedAltNames.length > 0 ? combinedAltNames : undefined,
          level: 'KEBELE',
          administrativeType: k.administrativeType,
          ruralUrban: k.administrativeType === 'URBAN_KEBELE' ? 'URBAN' : 'RURAL',
          parentId: woredaId,
          regionId: 'loc-oromia',
          zoneId: z.id,
          woredaId,
          kebeleId: k.id,
          path: ['loc-oromia', z.id, woredaId, k.id],
          depth: 3,
          latitude: k.lat,
          longitude: k.lng,
          coordinateQuality: k.coordinateQuality || 'CENTROID_ESTIMATED',
          verificationStatus: 'VERIFIED',
          sourceDataset:
            k.sourceDataset ||
            (csvPilotMatch
              ? 'CSA Ethiopia AdminBoundaries CSV & BQQU Pilot Registry'
              : 'BQQU Pilot Kebele Registry'),
        });
        flatLocations.push(kebeleUnit);
        kebeleNodes.push({
          ...(kebeleUnit as KebeleLocationNode),
          level: 'KEBELE',
          canonicalLevel: 'kebele',
          parentId: woredaId,
          depth: 3,
        });
      }

      const csvTuples = csvTuplesByWoreda.get(woredaId);
      if (csvTuples) {
        for (const tuple of csvTuples) {
          const [, rkCode, name, isUrban, isUnverified, rawAltName] = tuple;
          const kebeleId = `loc-kb-csa-${rkCode}`;
          const kebeleUnit = makeUnit({
            id: kebeleId,
            code: `CSA-${rkCode}`,
            officialCode: rkCode,
            name,
            afaanOromoName: name,
            alternativeNames: rawAltName ? [rawAltName] : undefined,
            level: 'KEBELE',
            administrativeType: isUrban === 1 ? 'URBAN_KEBELE' : 'RURAL_KEBELE',
            ruralUrban: isUrban === 1 ? 'URBAN' : 'RURAL',
            parentId: woredaId,
            regionId: 'loc-oromia',
            zoneId: z.id,
            woredaId,
            kebeleId,
            path: ['loc-oromia', z.id, woredaId, kebeleId],
            depth: 3,
            latitude: wLat,
            longitude: wLng,
            coordinateQuality: 'CENTROID_ESTIMATED',
            verificationStatus: isUnverified === 1 ? 'UNVERIFIED' : 'VERIFIED',
            sourceDataset: 'CSA Ethiopia AdminBoundaries CSV (OROMIA R_CODE=4)',
            qualityWarning:
              isUnverified === 1
                ? `CSA CSV state forest/farm parcel ${rkCode} lacks RK_NAME; verify local boundary name.`
                : undefined,
          });
          flatLocations.push(kebeleUnit);
          kebeleNodes.push({
            ...(kebeleUnit as KebeleLocationNode),
            level: 'KEBELE',
            canonicalLevel: 'kebele',
            parentId: woredaId,
            depth: 3,
          });
        }
      }

      woredaNodes.push({
        ...(woredaUnit as WoredaLocationNode),
        level: 'WOREDA',
        canonicalLevel: 'woreda',
        parentId: z.id,
        depth: 2,
        children: kebeleNodes,
      });
    }

    zoneNodes.push({
      ...(zoneUnit as ZoneLocationNode),
      level: 'ZONE',
      canonicalLevel: 'zone',
      parentId: 'loc-oromia',
      depth: 1,
      children: woredaNodes,
    });
  }

  const treeRoot: RegionLocationNode = {
    ...(regionBase as RegionLocationNode),
    level: 'REGION',
    canonicalLevel: 'region',
    parentId: undefined,
    depth: 0,
    children: zoneNodes,
  };

  return { flatLocations, treeRoot };
}

const BUILT_DATASET = buildHierarchyDataset();

export const OROMIA_LOCATIONS: LocationUnit[] = BUILT_DATASET.flatLocations;
export const oromiaData: RegionLocationNode = BUILT_DATASET.treeRoot;
export const OROMIA_HIERARCHY_TREE: RegionLocationNode = BUILT_DATASET.treeRoot;

export const OROMIA_COMPLETENESS_GAPS = {
  regionCovered: true,
  zonesCount: oromiaData.children.length,
  woredasAndTownsCount: OROMIA_LOCATIONS.filter((l) => l.level === 'WOREDA').length,
  activeWoredasAndTownsCount: OROMIA_LOCATIONS.filter((l) => l.level === 'WOREDA' && l.active).length,
  supersededAliasRecords: OROMIA_LOCATIONS.filter((l) => l.level === 'WOREDA' && !l.active).map((l) => ({
    id: l.id,
    code: l.code,
    name: l.name,
    zoneId: l.zoneId,
    reason: l.qualityWarning,
  })),
  kebelesCount: OROMIA_LOCATIONS.filter((l) => l.level === 'KEBELE').length,
  kebeleCompleteWoredas: oromiaData.children
    .flatMap((z) => z.children)
    .filter((w) => w.children.length > 0)
    .map((w) => w.id),
  zonesMissingFullKebeleRoster: oromiaData.children.map((z) => ({
    zoneId: z.id,
    zoneName: z.name,
    woredasCovered: z.children.length,
    kebelesBundled: z.children.reduce((sum, w) => sum + w.children.length, 0),
    unverifiedWoredas: z.children.filter((w) => w.verificationStatus === 'UNVERIFIED').length,
  })),
  remainingOfficialGaps: [
    '2023 Regiopolis/Major City internal district (aanaa) rosters (Bishoftu: 10 districts; Shashemene: 12 districts; Robe: 3 sub-cities & 12 districts) await open OPDC gazette publication (verified sub-cities for Bishoftu & Shashemene are now integrated).',
    '45 active rural woredas and newly chartered Town Administrations / Shaggar & Maya Sub-Cities outside the 275 CSA W_CODE set lack separate Admin-4 kebele splits in the CSA census CSV (Jimma 17, Shashemene 8, and Robe 3 urban kebeles are now integrated).',
    'UN OCHA COD-AB v04 terminates at Admin-3; East Borena Zone (OPDB ET0423 / COD-AB ET0422), provisional Oborso Woreda (EB-OBORSO / ET042204), and chartered towns/sub-cities lacking standalone ET04 P-codes remain explicitly UNVERIFIED.',
    '8 unnamed CSA Reserve Parcels (40405401 [1.04 km²], 40804402 [8.70 km²], 40807402 [2.87 km²], 40817401 [24.94 km²], 40817402 [78.19 km²], 40822401 [2.58 km²], 40822402 [4.62 km²], 41108408 [0.34 km²]) remain UNVERIFIED awaiting local forestry/state farm confirmation.',
  ],
  gapSummary:
    `Audited 4-level Oromia hierarchy populated locally: 1 Region, ${oromiaData.children.length} Zones/Special Zones, ${OROMIA_LOCATIONS.filter((l) => l.level === 'WOREDA').length} Woredas/Towns/Sub-Cities (${OROMIA_LOCATIONS.filter((l) => l.level === 'WOREDA' && l.active).length} active + ${OROMIA_LOCATIONS.filter((l) => l.level === 'WOREDA' && !l.active).length} legacy alias IDs), and ${OROMIA_LOCATIONS.filter((l) => l.level === 'KEBELE').length.toLocaleString()} Kebeles/Urban Towns/Admin Parcels integrated from CSA Ethiopia AdminBoundaries CSV (6,810 rows), municipal urban kebele registries (Jimma 17, Shashemene 8, Robe 3), Bedeno (42), and pilot sites. Unconfirmed sub-city districts, post-census Admin-4 splits, provisional P-codes, and 8 unnamed CSA reserve parcels remain explicitly UNVERIFIED.`,
};

/**
 * Generates clean simplified octagonal offline polygon boundaries centered
 * around each Zone's verified centroid so the offline Leaflet map renders genuine
 * interactive GeoJSON polygons without relying on external map tiles or CDNs.
 */
function buildZonePolygon(z: ZoneSpec, rx = 0.48, ry = 0.36): GeoJSONFeature {
  const pts: number[][] = [];
  const sides = 8;
  for (let i = 0; i < sides; i += 1) {
    const angle = (i / sides) * Math.PI * 2;
    const lng = Number((z.lng + Math.cos(angle) * rx).toFixed(4));
    const lat = Number((z.lat + Math.sin(angle) * ry).toFixed(4));
    pts.push([lng, lat]);
  }
  pts.push(pts[0]);

  return {
    type: 'Feature',
    properties: {
      id: z.id,
      code: z.code,
      officialCode: z.officialCode,
      name: z.name,
      level: 'ZONE',
      administrativeType: z.administrativeType,
      parentId: 'loc-oromia',
      sourceDataset: 'BQQU Simplified Offline Zone Polygons (v2025.12)',
    },
    geometry: {
      type: 'Polygon',
      coordinates: [pts],
    },
  };
}

export const OROMIA_GEOJSON_BOUNDARIES: GeoJSONFeatureCollection = {
  type: 'FeatureCollection',
  name: 'Oromia Administrative Zones (Offline Simplified Reference)',
  version: OROMIA_DATASET_VINTAGE.version,
  features: [
    {
      type: 'Feature',
      properties: {
        id: 'loc-oromia',
        code: 'ET04',
        officialCode: 'ET04',
        name: 'Oromia Regional State',
        level: 'REGION',
        administrativeType: 'REGION',
        sourceDataset: 'BQQU Simplified Regional Envelope (v2025.12)',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [34.1, 8.2],
            [35.4, 9.8],
            [37.4, 10.4],
            [39.6, 10.1],
            [42.8, 9.7],
            [42.4, 7.6],
            [41.4, 5.4],
            [39.5, 3.45],
            [37.3, 4.2],
            [36.3, 6.2],
            [34.9, 7.5],
            [34.1, 8.2],
          ],
        ],
      },
    },
    ...OROMIA_ZONE_SPECS.map((z) =>
      buildZonePolygon(
        z,
        z.administrativeType === 'SPECIAL_ZONE' ? 0.24 : 0.48,
        z.administrativeType === 'SPECIAL_ZONE' ? 0.2 : 0.36
      )
    ),
  ],
};
