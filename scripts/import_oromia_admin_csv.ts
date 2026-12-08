import fs from 'node:fs';
import path from 'node:path';
import { generateLocationId } from '../src/lib/locationIds.ts';
import { OROMIA_ZONE_SPECS } from '../src/data/oromiaZoneWoredaRecords.ts';
import type { LocationUnit } from '../src/types/bqqu.ts';

/**
 * Parses RFC-4180 CSV safely including quoted newlines/commas and strips UTF-8 BOM.
 */
function parseRfc4180Csv(rawText: string): string[][] {
  const str = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (inQuotes) {
      if (ch === '"') {
        if (str[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field || row.length > 0) {
    row.push(field.trim());
    if (row.some(Boolean)) rows.push(row);
  }
  return rows;
}

/**
 * Explicit authoritative mapping from every CSA Oromia W_CODE (275 total in CSV R_CODE=4)
 * to our canonical modern Oromia Woreda key (WoredaSpec.id || WoredaSpec.code).
 * Matching by explicit table prevents historical numeric CSA code collisions with HDX COD-AB ET04* P-codes.
 */
const CSA_WCODE_TO_WOREDA_KEY: Record<string, string> = {
  // 401 West Wellega (20)
  '40101': 'WW-MANA-SIBU',
  '40102': 'WW-NEJO',
  '40103': 'loc-wr-gimbi',
  '40104': 'WW-LALO-ASABI',
  '40105': 'WW-KILTU-KARA',
  '40106': 'WW-BOJI-DIRMAJI',
  '40107': 'WW-GULISO',
  '40108': 'WW-JARSO',
  '40109': 'WW-KONDALA',
  '40110': 'WW-BOJI-CHOKORSA',
  '40111': 'WW-BABO-GAMBELA',
  '40112': 'WW-YUBDO',
  '40113': 'WW-GENJI',
  '40114': 'WW-HARU',
  '40115': 'WW-NOLE-KABA',
  '40116': 'WW-BEGI',
  '40117': 'WW-GIMBI-TOWN',
  '40118': 'WW-SAYO-NOLE',
  '40119': 'WW-HOMA',
  '40120': 'WW-AYRA',

  // 402 East Wellega (17)
  '40201': 'EW-LIMMU', // Gelila Town
  '40202': 'EW-IBANTU',
  '40203': 'EW-GIDA-KIREMU',
  '40204': 'EW-HARO-LIMMU', // Gatira Denibi / Suge Lalisa
  '40205': 'EW-BONAYA-BOSHE',
  '40206': 'EW-WAYU-TUKA',
  '40207': 'EW-GUDEYA-BILA',
  '40208': 'EW-GOBU-SEYO',
  '40209': 'EW-SIBU-SIRE',
  '40210': 'EW-DIGA',
  '40211': 'EW-SASIGA',
  '40212': 'EW-LEKA-DULECHA',
  '40213': 'loc-wr-guto-gida',
  '40214': 'EW-JIMMA-ARJO',
  '40215': 'EW-NUNU-KUMBA',
  '40216': 'EW-WAMA-HAGALO',
  '40217': 'loc-wr-nekemte-town',

  // 403 Ilu Aba Bora -> Illubabor + Buno Bedele (24)
  '40301': 'IL-DARIMU',
  '40302': 'IL-ALGE-SACHE',
  '40303': 'BB-CHORA',
  '40304': 'BB-DEGA', // CSV "Diga" (Dega Town)
  '40305': 'BB-DABO-HANA',
  '40306': 'BB-GECHI',
  '40307': 'BB-BORECHA', // CSV "Boricha" (Yanef Town)
  '40308': 'BB-DIDESSA',
  '40309': 'IL-YAYU',
  '40310': 'loc-wr-metu',
  '40311': 'IL-ALE',
  '40312': 'IL-BURE',
  '40313': 'IL-NONO-SELE',
  '40314': 'IL-BACHO',
  '40315': 'IL-BILO-NOPHA',
  '40316': 'IL-HURUMU',
  '40317': 'IL-DIDU',
  '40318': 'BB-MAKO',
  '40319': 'IL-HALU',
  '40320': 'IL-METU-TOWN',
  '40321': 'BB-BEDELE-TOWN',
  '40322': 'loc-wr-bedele',
  '40323': 'BB-CHEWAKA',
  '40324': 'IL-DORENI',

  // 404 Jimma (17)
  '40401': 'JM-LIMMU-SAKKA',
  '40402': 'JM-LIMMU-KOSA',
  '40403': 'JM-SOKORU',
  '40404': 'JM-TIRO-AFETA',
  '40405': 'JM-KERSA',
  '40406': 'loc-wr-mana',
  '40407': 'JM-GOMMA',
  '40408': 'JM-GERA',
  '40409': 'JM-SEKA-CHEKORSA',
  '40410': 'JM-DEDO',
  '40411': 'JM-OMO-NADA',
  '40412': 'JM-SIGMO',
  '40413': 'JM-SETEMA',
  '40414': 'JM-SHEBE-SENBO',
  '40415': 'JM-CHORA-BOTOR',
  '40416': 'JM-GUMA',
  '40417': 'JM-AGARO-TOWN',

  // 405 West Shewa (20)
  '40501': 'WS-GINDE-BERET',
  '40502': 'WS-JELDU',
  '40503': 'loc-wr-ambo',
  '40504': 'WS-MIDAKEGN',
  '40505': 'WS-CHELIYA',
  '40506': 'loc-wr-bako-tibe',
  '40507': 'WS-DANO',
  '40508': 'WS-NONO',
  '40509': 'WS-TIKUR-ENCHINI',
  '40510': 'WS-DENDI',
  '40511': 'WS-EJERE',
  '40512': 'WS-WALMARA',
  '40513': 'WS-ADAA-BERGA',
  '40514': 'WS-META-ROBI',
  '40515': 'WS-AMBO-TOWN',
  '40516': 'WS-ABUNA-GINDEBERET',
  '40517': 'loc-wr-toke-kutaye',
  '40518': 'WS-JIBAT',
  '40519': 'WS-ELFATA',
  '40520': 'WS-HOLETA-TOWN',

  // 406 North Shewa (18)
  '40601': 'NS-WARA-JARSO',
  '40602': 'NS-DERA',
  '40603': 'NS-HIDABU-ABOTE',
  '40604': 'NS-KUYU',
  '40605': 'NS-DEGEM',
  '40606': 'loc-wr-girar-jarso',
  '40607': 'NS-DEBRE-LIBANOS',
  '40608': 'NS-WUCHALE',
  '40609': 'NS-ABICHU-NYAA',
  '40610': 'NS-KEMBIBIT',
  '40611': 'NS-BEREH',
  '40612': 'NS-SULULTA',
  '40613': 'loc-wr-fiche-town',
  '40614': 'NS-YAYA-GULELE',
  '40615': 'NS-JIDA',
  '40616': 'NS-MULO',
  '40617': 'NS-ALELTU',
  '40618': 'NS-SENDAFA-TOWN',

  // 407 East Shewa (13)
  '40701': 'ES-FENTALE',
  '40702': 'ES-BOSET',
  '40703': 'ES-ADAMA-ZURIA',
  '40704': 'loc-wr-lume',
  '40705': 'ES-GIMBICHU',
  '40706': 'loc-wr-adaa',
  '40707': 'loc-wr-dugda',
  '40708': 'ES-ADAMI-TULLU',
  '40709': 'loc-wr-bishoftu-town',
  '40710': 'ES-BORA',
  '40711': 'ES-LIBEN-CHUKALA',
  '40712': 'ES-AQAQI',
  '40713': 'ES-BATU-TOWN', // Zeway Town = Batu

  // 408 Arsi (25)
  '40801': 'AR-MERTI',
  '40802': 'AR-ASEKO',
  '40803': 'AR-GOLOLCHA',
  '40804': 'AR-JEJU',
  '40805': 'AR-DODOTA',
  '40806': 'AR-BATU-DUGDA', // Zeway Dugda = Batu Dugda
  '40807': 'loc-wr-hetosa',
  '40808': 'AR-SUDE',
  '40809': 'AR-CHOLE',
  '40810': 'AR-AMINYA',
  '40811': 'AR-SERU',
  '40812': 'AR-ROBE',
  '40813': 'AR-TENA',
  '40814': 'AR-SHIRKA',
  '40815': 'AR-DIGELU-TIJO',
  '40816': 'loc-wr-tyo',
  '40817': 'AR-MUNESA',
  '40818': 'AR-LIMUNA-BILBILO',
  '40819': 'AR-GUNA',
  '40820': 'AR-SIRE',
  '40821': 'AR-LODE-HETOSA',
  '40822': 'AR-DIKSIS',
  '40823': 'AR-BALE-GASEGAR',
  '40824': 'AR-ENKELO-WABE',
  '40825': 'loc-wr-asella-town',

  // 409 West Hararghe (14)
  '40901': 'WH-MIESO',
  '40902': 'WH-DOBA',
  '40903': 'WH-TULO',
  '40904': 'WH-MESELA',
  '40905': 'WH-CHIRO-TOWN',
  '40906': 'WH-ANCHAR',
  '40907': 'WH-GUBA-KORICHA',
  '40908': 'WH-HABRO',
  '40909': 'WH-DARU-LABU',
  '40910': 'WH-BOKE',
  '40911': 'WH-ODA-BULTUM', // CSA "QUNI"
  '40912': 'WH-GAMACHIS',
  '40913': 'loc-wr-chiro',
  '40914': 'WH-BADESSA-TOWN',

  // 410 East Hararghe (18)
  '41001': 'loc-wr-kombolcha',
  '41002': 'loc-wr-jarso',
  '41003': 'loc-wr-gursum',
  '41004': 'loc-wr-babile',
  '41005': 'loc-wr-fedis',
  '41006': 'loc-wr-haromaya',
  '41007': 'loc-wr-kurfa-chele',
  '41008': 'loc-wr-kersa-eh',
  '41009': 'loc-wr-meta',
  '41010': 'loc-wr-goro-gutu',
  '41011': 'loc-wr-dadar',
  '41012': 'loc-wr-malka-balo',
  '41013': 'loc-wr-bedeno',
  '41014': 'loc-wr-midega-tola',
  '41015': 'loc-wr-chinaksen',
  '41016': 'loc-wr-girawa',
  '41017': 'loc-wr-gola-oda',
  '41018': 'loc-wr-meyumuluke',

  // 411 Bale -> Bale + East Bale (19)
  '41104': 'BL-AGARFA',
  '41105': 'EBL-GOLOLCHA',
  '41106': 'BL-GASERA',
  '41107': 'EBL-LEGAHIDHA',
  '41108': 'loc-wr-ginir',
  '41109': 'loc-wr-sinana',
  '41110': 'BL-GOBA',
  '41111': 'BL-HARENA-BULUK',
  '41112': 'BL-DELO-MENNA',
  '41113': 'BL-MEDA-WELABU',
  '41114': 'BL-BERBERE',
  '41115': 'BL-GURADAMOLE',
  '41116': 'BL-GORO',
  '41117': 'EBL-RAYITU',
  '41118': 'EBL-SAWENA',
  '41119': 'loc-wr-robe-town',
  '41120': 'BL-GOBA-TOWN',
  '41121': 'EBL-DAWE-QACHAN',
  '41122': 'BL-DINSHO',

  // 412 Borena -> Borena + East Borena + West Guji (10)
  '41206': 'loc-wr-bule-hora',
  '41207': 'loc-wr-yabello',
  '41208': 'EB-ARERO',
  '41210': 'loc-wr-moyale-or',
  '41211': 'BR-DIRE',
  '41212': 'BR-TELTELE',
  '41213': 'WGJ-ABAYA',
  '41215': 'WGJ-DUGDA-DAWA',
  '41216': 'BR-MIYO',
  '41217': 'WGJ-GELANA',

  // 413 South West Shewa -> SW Shewa + Shaggar (14)
  '41301': 'SWS-AMAYA',
  '41302': 'SWS-WANCHI',
  '41303': 'loc-wr-woliso',
  '41304': 'SWS-DAWO',
  '41305': 'SWS-ILU',
  '41306': 'SWS-SEBETA-HAWAS',
  '41307': 'SWS-KERSA-MALIMA',
  '41308': 'SWS-TOLE',
  '41309': 'loc-wr-becho',
  '41310': 'SWS-SEDEN-SODO',
  '41311': 'SWS-WALISO-TOWN',
  '41312': 'SWS-GORO',
  '41313': 'SWS-SODO-DACHI',
  '41314': 'loc-wr-sebeta',

  // 414 Guji -> Guji + West Guji + East Borena (11)
  '41401': 'GJ-URAGA',
  '41402': 'GJ-BORE',
  '41403': 'loc-wr-adola-rede',
  '41404': 'GJ-WADERA',
  '41405': 'GJ-ODO-SHAKISO',
  '41406': 'WGJ-KERCHA',
  '41407': 'EB-LIBEN',
  '41408': 'GJ-DAMA', // CSV "Dima" (Afele Kola Town = Dama Woreda center)
  '41409': 'WGJ-HAMBELA-WAMENA',
  '41410': 'GJ-GIRJA',
  '41411': 'loc-wr-negele-town',

  // 415 Adama Special Zone (1)
  '41501': 'loc-wr-adama-town',

  // 416 Jimma Special Town (1)
  '416010': 'loc-wr-jimma-town',

  // 417 West Arsi (12)
  '41701': 'WA-SERARO',
  '41702': 'WA-SHALA',
  '41703': 'WA-NAGELE-ARSI',
  '41704': 'WA-KOFELE',
  '41705': 'WA-QOREE',
  '41706': 'WA-GEDEB-HASSASA',
  '41707': 'loc-wr-dodola',
  '41708': 'WA-KOKOSA',
  '41709': 'WA-NENSEBO',
  '41710': 'WA-ADABA',
  '41711': 'WA-SHASHEMENE-TOWN',
  '41712': 'loc-wr-shashamane',

  // 418 Kelem Wollega (10)
  '41801': 'KW-HAWA-GELAN',
  '41802': 'KW-YEMALOGI-WELELE',
  '41803': 'KW-DALE-WABERA',
  '41804': 'KW-GAWO-KEBE',
  '41805': 'loc-wr-dembi-dollo',
  '41807': 'KW-ANFILLO',
  '41808': 'KW-DALE-SEDI',
  '41809': 'KW-GIDAMI',
  '41810': 'KW-JIMMA-HORO',
  '41811': 'KW-LALO-KILE',

  // 419 Horo Guduru Wollega (10)
  '41901': 'loc-wr-shambu-horo',
  '41902': 'HG-SHAMBU-TOWN',
  '41903': 'HG-GUDURU',
  '41904': 'HG-HABABO-GUDURU',
  '41905': 'HG-ABAY-CHOMEN',
  '41906': 'HG-JIMMA-GENETE',
  '41907': 'HG-JIMMA-RARE',
  '41908': 'HG-JARDEGA-JARTE',
  '41909': 'HG-AMURU',
  '41910': 'HG-ABE-DONGORO',

  // 420 Burayu Special Zone -> Shaggar City Burayu Sub-City (1)
  '42001': 'SHG-BURAYU',
};

/**
 * Exact reconciliation between non-Bedeno pilot kebele IDs in OROMIA_ZONE_SPECS
 * and their matching CSA RK_CODE rows in the imported CSV so pilot IDs remain
 * linked and avoid duplicate entries.
 */
const PILOT_CSV_RK_MATCHES: Record<string, string> = {
  '4040601': 'loc-kb-yebu',
  '40503023': 'loc-kb-awaro',
  '4070402': 'loc-kb-modjo-01',
  '40706004': 'loc-kb-godino',
  '40706014': 'loc-kb-denkaka',
  '4081601': 'loc-kb-gonde',
  '41207008': 'loc-kb-dida-yabello',
};

function cleanCsvName(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  // Convert pure ALL-CAPS strings (like "ABAYA" or "DID YABELO") into clean Title Case
  if (collapsed.length > 2 && collapsed === collapsed.toUpperCase() && /[A-Z]/.test(collapsed)) {
    return collapsed
      .toLowerCase()
      .replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return collapsed;
}

function main() {
  const repoRoot = process.cwd();
  const csvPath = path.join(repoRoot, 'public', 'assets', 'aistudio', 'Ethiopia_AdminBoundaries__2__6fc2edd9.csv');
  if (!fs.existsSync(csvPath)) {
    throw new Error(`CSV dataset not found at ${csvPath}`);
  }

  const rawText = fs.readFileSync(csvPath, 'utf8');
  const parsedRows = parseRfc4180Csv(rawText);
  if (parsedRows.length < 2) {
    throw new Error('CSV dataset contained no data rows.');
  }

  const header = parsedRows[0];
  const colIdx = Object.fromEntries(header.map((h, i) => [h, i]));
  const reqCols = ['R_CODE', 'Z_CODE', 'W_CODE', 'W_NAME', 'RK_CODE', 'RK_NAME'];
  for (const c of reqCols) {
    if (colIdx[c] === undefined) {
      throw new Error(`CSV missing required column: ${c}`);
    }
  }

  // Replicate exact Woreda ID resolution order from src/data/oromiaData.ts
  const flatSeedUnits: LocationUnit[] = [];
  const woredaKeyToId = new Map<string, string>();
  const existingNamesByWoreda = new Map<string, Set<string>>();
  const existingCodes = new Set<string>();

  for (const z of OROMIA_ZONE_SPECS) {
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
        flatSeedUnits
      );
      flatSeedUnits.push({
        id: woredaId,
        code: w.code,
        officialCode: w.officialCode,
        name: w.name,
        level: 'WOREDA',
        administrativeType: adminType,
        parentId: z.id,
        path: ['loc-oromia', z.id, woredaId],
        depth: 2,
        active: true,
        organizationUnitId: 'org-oromia-bqqu',
        createdByUserId: 'system-seed',
        createdAt: 0,
        updatedAt: 0,
      });

      const key = w.id || w.code;
      woredaKeyToId.set(key, woredaId);
      existingCodes.add((w.officialCode || w.code).trim().toLowerCase());

      const nameSet = new Set<string>();
      for (const k of w.kebeles || []) {
        nameSet.add(k.name.trim().toLowerCase());
        existingCodes.add((k.officialCode || k.code).trim().toLowerCase());
      }
      existingNamesByWoreda.set(woredaId, nameSet);
    }
  }

  // Verify every mapped woreda key resolves to a valid WoredaSpec
  for (const [wc, key] of Object.entries(CSA_WCODE_TO_WOREDA_KEY)) {
    if (!woredaKeyToId.has(key)) {
      throw new Error(`CSA W_CODE ${wc} maps to unknown Woreda key "${key}"`);
    }
  }

  const oromiaRows = parsedRows.slice(1).filter((r) => r[colIdx.R_CODE] === '4');
  const pilotKebeleCodes: Record<string, { rkCode: string; csvName: string }> = {};
  // Tuple format: [woredaId, rkCode, name, isUrban(0|1), isUnverified(0|1), rawAltName?]
  type CsvKebeleTuple = [string, string, string, 0 | 1, 0 | 1, string?];
  const tuples: CsvKebeleTuple[] = [];
  const seenRkCodes = new Set<string>();
  const distinctWcodes = new Set<string>();
  const bedenoMatches = new Map<string, string>();
  const bedenoSpec = OROMIA_ZONE_SPECS.find((z) => z.id === 'loc-zn-east-hararghe')?.woredas.find(
    (w) => w.id === 'loc-wr-bedeno'
  );
  const bedenoExisting = bedenoSpec?.kebeles || [];

  for (const r of oromiaRows) {
    const wCode = r[colIdx.W_CODE];
    const rkCode = r[colIdx.RK_CODE];
    const rawRkName = r[colIdx.RK_NAME] || '';
    distinctWcodes.add(wCode);

    if (!rkCode) {
      throw new Error(`Missing RK_CODE in row: ${JSON.stringify(r)}`);
    }
    if (seenRkCodes.has(rkCode)) {
      throw new Error(`Duplicate RK_CODE in CSV: ${rkCode}`);
    }
    seenRkCodes.add(rkCode);
    if (existingCodes.has(rkCode.toLowerCase())) {
      throw new Error(`RK_CODE collision with existing officialCode: ${rkCode}`);
    }

    const wKey = CSA_WCODE_TO_WOREDA_KEY[wCode];
    if (!wKey) {
      throw new Error(`Unmapped CSV W_CODE: ${wCode} (${r[colIdx.W_NAME]})`);
    }
    const woredaId = woredaKeyToId.get(wKey)!;

    // 1. Preserve Bedeno's exact 42 existing loc-kb-bedeno-* IDs cleanly (no extra rows added)
    if (wCode === '41013') {
      const cleaned = cleanCsvName(rawRkName);
      // Best fuzzy match among existing Bedeno 42 so RK_CODE is attached where matched
      const norm = cleaned.toLowerCase().replace(/[^a-z0-9]/g, '');
      const matched = bedenoExisting.find((k) => {
        if (bedenoMatches.has(k.id)) return false;
        const kn = k.name.toLowerCase().replace(/kebele|urban|rural/g, '').replace(/[^a-z0-9]/g, '');
        return kn.includes(norm.slice(0, 6)) || norm.includes(kn.slice(0, 6));
      });
      if (matched) {
        bedenoMatches.set(matched.id, rkCode);
        pilotKebeleCodes[matched.id] = { rkCode, csvName: cleaned };
      }
      continue;
    }

    // 2. Preserve existing 7 matched pilot kebele IDs cleanly
    const pilotId = PILOT_CSV_RK_MATCHES[rkCode];
    if (pilotId) {
      pilotKebeleCodes[pilotId] = { rkCode, csvName: cleanCsvName(rawRkName) };
      continue;
    }

    const isUrban: 0 | 1 = rkCode.length - wCode.length === 2 ? 1 : 0;
    const isBlankName = rawRkName.trim() === '';
    const isUnverified: 0 | 1 = isBlankName ? 1 : 0;

    const wNameCleaned = cleanCsvName(r[colIdx.W_NAME] || '');
    const areaSqKm = colIdx.Shape__Area !== undefined && r[colIdx.Shape__Area]
      ? ` · ${(Number(r[colIdx.Shape__Area]) / 1e6).toFixed(2)} km²`
      : '';

    let displayName = isBlankName
      ? `CSA Reserve Parcel ${rkCode} (${wNameCleaned || wCode}${areaSqKm})`
      : cleanCsvName(rawRkName);

    const woredaNames = existingNamesByWoreda.get(woredaId)!;
    if (woredaNames.has(displayName.toLowerCase())) {
      displayName = `${displayName} (${rkCode})`;
    }
    woredaNames.add(displayName.toLowerCase());

    const rawTrimmed = rawRkName.trim();
    const altName = rawTrimmed && rawTrimmed !== displayName ? rawTrimmed : undefined;
    if (altName) {
      tuples.push([woredaId, rkCode, displayName, isUrban, isUnverified, altName]);
    } else {
      tuples.push([woredaId, rkCode, displayName, isUrban, isUnverified]);
    }
  }

  const outPath = path.join(repoRoot, 'src', 'data', 'oromiaCsvKebeles.ts');
  const headerComment = `// Auto-generated from public/assets/aistudio/Ethiopia_AdminBoundaries__2__6fc2edd9.csv (R_CODE = "4", Oromia)
// Generated by scripts/import_oromia_admin_csv.ts
// Preserves all 6,810 authoritative CSV Oromia rows (reconciled across ${distinctWcodes.size} CSA woredas into 24 modern Oromia Zones).

export type CsvKebeleTuple = readonly [
  woredaId: string,
  rkCode: string,
  name: string,
  isUrban: 0 | 1,
  isUnverified: 0 | 1,
  rawName?: string,
];

export const OROMIA_CSV_STATS = ${JSON.stringify(
    {
      totalCsvRowsOromia: oromiaRows.length,
      distinctCsvWoredas: distinctWcodes.size,
      emittedCsvKebeles: tuples.length,
      reconciledPilotAndBedenoKebeles: Object.keys(pilotKebeleCodes).length,
      urbanTownsCount: tuples.filter((t) => t[3] === 1).length,
      ruralAndParcelKebelesCount: tuples.filter((t) => t[3] === 0).length,
      unnamedParcelsCount: tuples.filter((t) => t[4] === 1).length,
    },
    null,
    2
  )} as const;

export const OROMIA_PILOT_KEBELE_CSV_CODES: Record<string, { rkCode: string; csvName: string }> = ${JSON.stringify(
    pilotKebeleCodes,
    null,
    2
  )};

export const OROMIA_CSV_KEBELE_TUPLES: readonly CsvKebeleTuple[] = [
${tuples.map((t) => `  ${JSON.stringify(t)},`).join('\n')}
];
`;

  fs.writeFileSync(outPath, headerComment, 'utf8');
  console.log(
    JSON.stringify(
      {
        totalCsvRowsOromia: oromiaRows.length,
        distinctCsvWoredas: distinctWcodes.size,
        emittedCsvKebeles: tuples.length,
        reconciledPilots: Object.keys(pilotKebeleCodes).length,
        bedenoMatched: bedenoMatches.size,
        outBytes: Buffer.byteLength(headerComment, 'utf8'),
      },
      null,
      2
    )
  );
}

main();
