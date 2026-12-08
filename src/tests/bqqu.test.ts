import { describe, expect, it, beforeEach } from 'vitest';
import { OROMIA_GEOJSON_BOUNDARIES, OROMIA_LOCATIONS } from '../data/oromiaData';
import { createInitialSeedState } from '../data/seedData';
import {
  authorizeGeoImportForState,
  canDeleteLocation,
  checkCoordinateBounds,
  isPointInsideOromiaBounds,
  parseAndPreviewGeoImport,
  parseCsvGeoDataset,
  resolveLocationAncestry,
  validateLocationHierarchy,
} from '../lib/oromiaGeoValidator';
import {
  getLocationHierarchyOptions,
  resolveSelectionFromId,
  searchOfflineLocations,
} from '../components/CascadingLocationSelector';
import { generateLocationId } from '../lib/locationIds';
import {
  canAccessModule,
  canReadConfidential,
  canTransitionPlanStatus,
  canTransitionReportStatus,
  canVerifyOrApproveEntity,
  filterReadableDocuments,
  filterReadableO4Reports,
  filterReadablePerformanceIndicators,
  filterReadableRecords,
  filterReadableReports,
  hasPlanningReportingPermission,
} from '../lib/permissions';
import {
  allocateAnnualEqualSplit,
  computeImplementationProgress,
  computeIndicatorAchievement,
  evaluateSafeO4Formula,
  generateExcelSpreadsheetMl,
  generateInstitutionalPrintHtml,
  populateAndRecalculateO4Fields,
  reconcileQuarterlyToAnnual,
  resolveAuthorizedO4AutoValues,
  validateAnnualPlan,
  validateCorrectiveAction,
  validateO4Template,
  validateQuarterlyPlan,
  validateReportDraft,
  validateStrategicPlan,
} from '../lib/planningReportingEngine';
import {
  NATIVE_ASYNC_STORAGE_KEY,
  PRE_MIGRATION_SNAPSHOT_KEY,
  STATE_STORAGE_KEY,
  LKG_STORAGE_KEY,
  cleanupOrphanAttachments,
  createStateBackupPackage,
  getBridgeDiagnostics,
  handleNativeBridgeEventPayload,
  loadAttachmentBlob,
  loadStateFromLocalStorage,
  migrateAppState,
  parseAndVerifyBackupPackage,
  reconcileWebAndNativeStates,
  recoverPreRestoreSnapshot,
  resetBridgeDiagnosticsForTests,
  saveAttachmentBlob,
  savePreRestoreSnapshot,
  saveStateImmediately,
  validateCentralStateStructure,
  validateMigratedAppState,
} from '../lib/offlineStorage';
import {
  decryptConfidentialText,
  encryptConfidentialText,
  getVaultKeyStatus,
  rotateVaultMasterKey,
  secureClearVaultKeys,
  setNativeVaultMasterKey,
} from '../lib/cryptoVault';
import {
  MODULE_METADATA,
  buildM11QrPayload,
  cloneDocumentForDuplicate,
  computeM04StockBalances,
  evaluateM14IndicatorFormula,
  parseM11QrPayload,
  triggerFileDownload,
  validateDocumentRecord,
  validateOperationalRecord,
} from '../lib/validation';
import type { LocationUnit, ModuleCode } from '../types/bqqu';

// Minimal localStorage shim for Node Vitest environment
const memoryStorage = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return memoryStorage.size;
    },
    clear() {
      memoryStorage.clear();
    },
    getItem(k: string) {
      return memoryStorage.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(memoryStorage.keys())[i] ?? null;
    },
    removeItem(k: string) {
      memoryStorage.delete(k);
    },
    setItem(k: string, v: string) {
      memoryStorage.set(k, v);
    },
  };
}

describe('M1 — Oromia Geographic Hierarchy, Deterministic IDs & Validation', () => {
  it('validates the bundled Oromia 4-level hierarchy, East Hararghe woredas, Bedeno kebeles, and GeoJSON polygons', () => {
    const report = validateLocationHierarchy(OROMIA_LOCATIONS, OROMIA_GEOJSON_BOUNDARIES);
    expect(report.isValid).toBe(true);
    expect(report.countsByLevel.REGION).toBe(1);
    expect(report.countsByLevel.ZONE).toBeGreaterThanOrEqual(24);
    expect(report.countsByLevel.WOREDA).toBeGreaterThanOrEqual(70);
    expect(report.countsByLevel.KEBELE).toBeGreaterThanOrEqual(54);
    expect(report.invalidGeoJsonCount).toBe(0);

    const eastHarargheWoredas = OROMIA_LOCATIONS.filter(
      (l) => l.level === 'WOREDA' && l.parentId === 'loc-zn-east-hararghe'
    );
    expect(eastHarargheWoredas.length).toBeGreaterThanOrEqual(29);
    expect(eastHarargheWoredas.some((w) => w.id === 'loc-wr-goro-muti')).toBe(true);
    expect(eastHarargheWoredas.some((w) => w.id === 'loc-wr-makanisa-oromo')).toBe(true);

    const bedenoKebeles = OROMIA_LOCATIONS.filter(
      (l) => l.level === 'KEBELE' && l.parentId === 'loc-wr-bedeno'
    );
    expect(bedenoKebeles.length).toBe(42);
    expect(bedenoKebeles.filter((k) => k.administrativeType === 'RURAL_KEBELE').length).toBe(40);
    expect(bedenoKebeles.filter((k) => k.administrativeType === 'URBAN_KEBELE').length).toBe(2);
  });

  it('generates deterministic, stable IDs including distinct Ethiopic non-ASCII names and legacy IDs', () => {
    const id1 = generateLocationId(
      { officialCode: 'ET040702', name: "Ada'a Woreda", level: 'WOREDA', parentId: 'loc-zn-east-shewa' },
      OROMIA_LOCATIONS
    );
    expect(id1).toBe('loc-wr-adaa');

    const fallbackA = generateLocationId(
      { name: "Qabbalee Qonnaa Dhaabaa'aa", level: 'KEBELE', parentId: 'loc-wr-adaa' },
      OROMIA_LOCATIONS
    );
    const fallbackB = generateLocationId(
      { name: "Qabbalee Qonnaa Dhaabaa'aa", level: 'KEBELE', parentId: 'loc-wr-adaa' },
      OROMIA_LOCATIONS
    );
    expect(fallbackA).toBe(fallbackB);
    expect(fallbackA.startsWith('loc-kb-')).toBe(true);

    // Distinct Ethiopic-script names must NOT collide on 'unit'
    const eth1 = generateLocationId(
      { name: 'ቀበሌ አንድ', level: 'KEBELE', parentId: 'loc-wr-adaa' },
      OROMIA_LOCATIONS
    );
    const eth2 = generateLocationId(
      { name: 'ቀበሌ ሁለት', level: 'KEBELE', parentId: 'loc-wr-adaa' },
      OROMIA_LOCATIONS
    );
    expect(eth1).not.toBe(eth2);
    expect(eth1.startsWith('loc-kb-')).toBe(true);

    const legacy = generateLocationId(
      { id: 'legacy-unit-99', name: 'Legacy Unit', level: 'KEBELE', parentId: 'loc-wr-adaa' },
      OROMIA_LOCATIONS
    );
    expect(legacy).toBe('legacy-unit-99');
  });

  it('detects circular hierarchy, orphan units, duplicate official codes, and out-of-bounds coordinates', () => {
    const badList: LocationUnit[] = [
      ...OROMIA_LOCATIONS.slice(0, 3),
      {
        ...OROMIA_LOCATIONS[1],
        id: 'loc-cycle-a',
        code: 'CYC-A',
        officialCode: 'ET0407', // duplicate officialCode
        name: 'Cycle A',
        parentId: 'loc-cycle-b',
        latitude: 25.0, // outside Oromia
        longitude: 55.0,
      },
      {
        ...OROMIA_LOCATIONS[1],
        id: 'loc-cycle-b',
        code: 'CYC-B',
        officialCode: undefined,
        name: 'Cycle B',
        parentId: 'loc-cycle-a',
      },
    ];
    const report = validateLocationHierarchy(badList);
    expect(report.isValid).toBe(false);
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes.has('CIRCULAR_HIERARCHY')).toBe(true);
    expect(codes.has('DUPLICATE_OFFICIAL_CODE')).toBe(true);
    expect(codes.has('OUTSIDE_OROMIA_BOUNDS')).toBe(true);
    expect(isPointInsideOromiaBounds(8.75, 38.98)).toBe(true);
    expect(isPointInsideOromiaBounds(15.0, 38.98)).toBe(false);
  });

  it('blocks deletion of referenced location units and supports CSV & Excel TSV controlled import preview', () => {
    const seed = createInitialSeedState();
    const delParentCheck = canDeleteLocation('loc-zn-east-shewa', seed);
    expect(delParentCheck.allowed).toBe(false);

    const tsv =
      'officialCode\tname\tafaanOromoName\tlevel\tadministrativeType\tparentCode\tlatitude\tlongitude\n' +
      'ET04070288\tDukem Kebele Test\tQabbalee Duukam\tKEBELE\tRURAL_KEBELE\tET040702\t8.79\t38.90';
    const preview = parseAndPreviewGeoImport(
      tsv,
      'CSV',
      seed.locations,
      seed.geoJsonBoundaries,
      seed.config.organizationUnitId,
      'usr-admin-01'
    );
    expect(preview.addedCount).toBe(1);
    expect(preview.validationReport.isValid).toBe(true);
    expect(preview.reconciliationReport.authorizedForCommit).toBe(true);
    const added = preview.parsedUnits.find((u) => u.officialCode === 'ET04070288');
    expect(added).toBeDefined();
    expect(resolveLocationAncestry(added!.id, preview.parsedUnits).zoneId).toBe('loc-zn-east-shewa');

    const auth = authorizeGeoImportForState(preview, seed);
    expect(auth.authorized).toBe(true);
    expect(auth.nextLocations?.some((u) => u.officialCode === 'ET04070288')).toBe(true);
  });

  it('rejects duplicate codes, missing parents, and out-of-bounds GeoJSON polygons in reconciliation report', () => {
    const seed = createInitialSeedState();
    const badCsv =
      'officialCode,name,level,administrativeType,parentCode,latitude,longitude\n' +
      'ET04070291,Valid Kebele A,KEBELE,RURAL_KEBELE,ET040702,8.76,38.95\n' +
      'ET04070291,Duplicate Code Kebele,KEBELE,RURAL_KEBELE,ET040702,25.5,60.2\n' +
      'ET04999901,Orphan Kebele,KEBELE,RURAL_KEBELE,NON_EXISTENT,not-a-number,38.96';

    expect(parseCsvGeoDataset(badCsv).length).toBe(3);
    expect(checkCoordinateBounds(8.76, 38.95).valid).toBe(true);
    expect(checkCoordinateBounds(25.5, 60.2).valid).toBe(false);

    const csvPreview = parseAndPreviewGeoImport(
      badCsv,
      'CSV',
      seed.locations,
      seed.geoJsonBoundaries,
      seed.config.organizationUnitId,
      'usr-admin-01'
    );
    expect(csvPreview.reconciliationReport.authorizedForCommit).toBe(false);
    expect(csvPreview.reconciliationReport.summary.duplicateConflicts).toBeGreaterThanOrEqual(1);
    expect(csvPreview.reconciliationReport.summary.outOfBoundsCount).toBeGreaterThanOrEqual(2);
    expect(csvPreview.reconciliationReport.summary.hierarchyErrors).toBeGreaterThanOrEqual(1);
    expect(authorizeGeoImportForState(csvPreview, seed).authorized).toBe(false);

    const validGeoJson = JSON.stringify({
      type: 'FeatureCollection',
      name: 'Adaa Extended Polygon',
      version: '2026.01',
      features: [
        {
          type: 'Feature',
          properties: {
            officialCode: 'ET040702',
            name: "Ada'a Woreda",
            level: 'WOREDA',
            administrativeType: 'RURAL_WOREDA',
            parentCode: 'ET0407',
          },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [38.9, 8.7],
                [39.05, 8.7],
                [39.05, 8.82],
                [38.9, 8.82],
                [38.9, 8.7],
              ],
            ],
          },
        },
      ],
    });
    const geoPreview = parseAndPreviewGeoImport(
      validGeoJson,
      'GEOJSON',
      seed.locations,
      seed.geoJsonBoundaries,
      seed.config.organizationUnitId,
      'usr-admin-01'
    );
    expect(geoPreview.reconciliationReport.authorizedForCommit).toBe(true);
    expect(geoPreview.reconciliationReport.summary.incomingFeatures).toBe(1);
  });

  it('handles 4-level cascading selection, offline search, Special Zones, and Town Administrations', () => {
    const directTown: LocationUnit = {
      ...OROMIA_LOCATIONS[0],
      id: 'loc-town-direct-test',
      code: 'ET0499',
      officialCode: 'ET0499',
      name: 'Direct Regional Town Admin',
      afaanOromoName: 'Bulchiinsa Magaalaa Addaa',
      level: 'WOREDA',
      administrativeType: 'TOWN_ADMINISTRATION',
      parentId: 'loc-oromia',
      regionId: 'loc-oromia',
      zoneId: undefined,
      woredaId: 'loc-town-direct-test',
      kebeleId: undefined,
    };
    const augmented = [...OROMIA_LOCATIONS, directTown];

    const kebeleSel = resolveSelectionFromId(augmented, 'loc-kb-denkaka');
    expect(kebeleSel.regionId).toBe('loc-oromia');
    expect(kebeleSel.zoneId).toBe('loc-zn-east-shewa');
    expect(kebeleSel.woredaId).toBe('loc-wr-adaa');
    expect(kebeleSel.kebeleId).toBe('loc-kb-denkaka');

    const directTownSel = resolveSelectionFromId(augmented, 'loc-town-direct-test');
    expect(directTownSel.regionId).toBe('loc-oromia');
    expect(directTownSel.zoneId).toBe('');
    expect(directTownSel.woredaId).toBe('loc-town-direct-test');

    const regionDirectOpts = getLocationHierarchyOptions(augmented, {
      regionId: 'loc-oromia',
      zoneId: '',
      woredaId: '',
    });
    expect(regionDirectOpts.specialZones.some((z) => z.id === 'loc-zn-shaggar-special')).toBe(true);
    expect(regionDirectOpts.townAdmins.some((t) => t.id === 'loc-town-direct-test')).toBe(true);

    const searchRes = searchOfflineLocations(augmented, 'shaggar');
    expect(searchRes.some((m) => m.administrativeType === 'SPECIAL_ZONE')).toBe(true);
  });
});

describe('M2 — RBAC Permissions, Strict Scope, Confidentiality Redaction & Segregation of Duties', () => {
  it('redacts M15 Confidential records and documents for non-authorized roles and enforces strict location scope', () => {
    const seed = createInitialSeedState();
    const daUser = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const caseOfficer = seed.users.find((u) => u.roleCode === 'CASE_OFFICER')!;

    expect(canAccessModule(daUser, 'M15')).toBe(false);
    expect(canAccessModule(caseOfficer, 'M15')).toBe(true);
    expect(canReadConfidential(daUser, 'CONFIDENTIAL_M15')).toBe(false);

    const daRecords = filterReadableRecords(daUser, seed.records, seed.locations, true);
    expect(daRecords.some((r) => r.module === 'M15')).toBe(false);

    const caseRecords = filterReadableRecords(caseOfficer, seed.records, seed.locations, false);
    expect(caseRecords.some((r) => r.module === 'M15')).toBe(true);

    const daDocs = filterReadableDocuments(daUser, seed.documents, seed.locations, true);
    expect(daDocs.some((d) => d.confidentiality === 'CONFIDENTIAL_M15')).toBe(false);
  });

  it('enforces Segregation of Duties (creators cannot verify or approve their own work)', () => {
    const seed = createInitialSeedState();
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;

    const ownTask = seed.tasks.find((t) => t.createdByUserId === supervisor.id)!;
    const selfApprove = canVerifyOrApproveEntity(supervisor, ownTask, 'APPROVE');
    expect(selfApprove.allowed).toBe(false);

    const otherRecord = seed.records.find((r) => r.createdByUserId === da.id && r.status === 'SUBMITTED')!;
    const validApprove = canVerifyOrApproveEntity(supervisor, otherRecord, 'APPROVE');
    expect(validApprove.allowed).toBe(true);
  });
});

describe('M3 — Operational Business Rules across M01–M15, Stock Ledger, QR & M14 Formulas', () => {
  it('validates all 15 operational modules M01–M15 metadata and record rules', () => {
    const codes = Object.keys(MODULE_METADATA) as ModuleCode[];
    expect(codes.length).toBe(15);
    const seed = createInitialSeedState();
    for (const rec of seed.records) {
      const check = validateOperationalRecord(rec, seed.records, seed.config.minimumStockThreshold);
      expect(check.valid).toBe(true);
    }
  });

  it('computes net M04 stock balances and blocks negative stock issues', () => {
    const seed = createInitialSeedState();
    const balances = computeM04StockBalances(seed.records, 200);
    const npsb = balances.find((b) => b.itemSku === 'FERT-NPSB-50');
    expect(npsb).toBeDefined();
    expect(npsb!.balance).toBe(150); // 1400 receipt - 1250 issue
    expect(npsb!.lowStock).toBe(true);

    const invalidIssue = {
      ...seed.records[0],
      id: 'rec-m04-bad',
      module: 'M04' as const,
      movementType: 'ISSUE' as const,
      itemSku: 'FERT-NPSB-50',
      warehouse: 'Modjo Central Store',
      lotNumber: 'LOT-2026-NPSB-A',
      quantity: 300,
    };
    const res = validateOperationalRecord(invalidIssue, seed.records, 200);
    expect(res.valid).toBe(false);
    expect(res.errors[0]).toContain('Negative stock prevented');
  });

  it('evaluates M14 indicator formulas deterministically without eval', () => {
    const res = evaluateM14IndicatorFormula('((actual - baseline) / (target - baseline)) * 100', {
      actual: 84,
      baseline: 72,
      target: 85,
    });
    expect(res.error).toBeUndefined();
    expect(res.value).toBe(92.31);

    const bad = evaluateM14IndicatorFormula('window.alert(1)', { actual: 1, baseline: 0, target: 10 });
    expect(bad.value).toBeNull();
    expect(bad.error).toBeDefined();
  });

  it('builds and parses M11 QR payloads and validates document code <= 48 & cloning', () => {
    const seed = createInitialSeedState();
    const m11 = seed.records.find((r) => r.module === 'M11')!;
    const qr = buildM11QrPayload(m11);
    const parsed = parseM11QrPayload(qr);
    expect(parsed?.ref).toBe(m11.referenceCode);

    const doc = seed.documents[0];
    expect(validateDocumentRecord(doc).valid).toBe(true);
    const copy = cloneDocumentForDuplicate(doc, 'usr-admin-01');
    expect(copy.docCode.length).toBeLessThanOrEqual(48);
    expect(copy.status).toBe('DRAFT');
  });
});

describe('M4 — Offline Persistence, Genuine Native ACK, Reconciliation, Migration & Key Rotation', () => {
  beforeEach(() => {
    localStorage.clear();
    secureClearVaultKeys();
    resetBridgeDiagnosticsForTests();
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('saves immediately to BQQU_SMART_STATE and recovers from LKG if primary key is cleared', () => {
    const seed = createInitialSeedState();
    seed.config.organizationName = 'Persisted Oromia Test Org';
    const saveRes = saveStateImmediately(seed);
    expect(saveRes.ok).toBe(true);
    expect(saveRes.revision).toBeGreaterThanOrEqual(1);
    expect(localStorage.getItem(STATE_STORAGE_KEY)).toBeTruthy();

    // Simulate primary storage clearing while LKG remains intact
    localStorage.removeItem(STATE_STORAGE_KEY);
    const recovered = loadStateFromLocalStorage(createInitialSeedState());
    expect(recovered.config.organizationName).toBe('Persisted Oromia Test Org');
    expect(localStorage.getItem(LKG_STORAGE_KEY)).toBeTruthy();
  });

  it('holds pendingWrites > 0 inside Expo WebView until genuine BQQU_SAVE_ACK arrives and reconciles revisions', async () => {
    const posted: string[] = [];
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      ReactNativeWebView: {
        postMessage(msg: string) {
          posted.push(msg);
        },
      },
      addEventListener() {},
      removeEventListener() {},
    };

    const seed = createInitialSeedState();
    const saveRes = saveStateImmediately(seed);
    expect(saveRes.ok).toBe(true);
    // Must remain pending BEFORE microtask and BEFORE native BQQU_SAVE_ACK arrives
    expect(getBridgeDiagnostics().pendingWrites).toBe(1);
    await Promise.resolve();
    expect(posted.length).toBe(1);
    expect(getBridgeDiagnostics().pendingWrites).toBe(1);
    expect(getBridgeDiagnostics().lastAckRevision).toBe(0);

    // Deliver genuine native ACK
    handleNativeBridgeEventPayload(
      JSON.stringify({ type: 'BQQU_SAVE_ACK', revision: saveRes.revision }),
      () => seed,
      () => {},
      seed
    );
    expect(getBridgeDiagnostics().pendingWrites).toBe(0);
    expect(getBridgeDiagnostics().lastAckRevision).toBe(saveRes.revision);

    // Reconciliation: newer Web revision supersedes stale native state
    const newerWeb = { ...seed, saveRevision: 9, lastSavedAt: Date.now() + 5000 };
    const staleNative = { ...seed, saveRevision: 6, lastSavedAt: Date.now() };
    const recWebWins = reconcileWebAndNativeStates(newerWeb, staleNative, seed);
    expect(recWebWins.winner).toBe('WEB');
    expect(recWebWins.pushWinnerToNative).toBe(true);

    // Reconciliation: authoritative native state restores cleared WebView cache
    const recNativeRestores = reconcileWebAndNativeStates(null, { ...seed, saveRevision: 12 }, seed);
    expect(recNativeRestores.winner).toBe('NATIVE');
    expect(recNativeRestores.state.saveRevision).toBe(12);
  });

  it('migrates legacy v1-v3 state sequentially, repairs BRIEF/locations, quarantines invalid entries & captures snapshot', async () => {
    const seed = createInitialSeedState();
    const legacyV1 = {
      schemaVersion: 1,
      records: [
        seed.records[0],
        { ...seed.records[1], locationId: 'nonexistent-legacy-loc' },
        { bad: 'missing-id-and-module' },
      ],
      documents: [
        {
          ...seed.documents[0],
          templateType: 'BRIEF',
        },
      ],
      locations: seed.locations,
    };
    const migrated = migrateAppState(legacyV1, seed);
    expect(migrated.schemaVersion).toBe(6);
    expect(migrated.records.length).toBe(2);
    expect(migrated.records[1].locationId).toBe('loc-oromia');
    expect(migrated.documents[0].templateType).toBe('ME_BRIEF');
    expect(migrated.quarantinedRecords?.length).toBe(1);
    expect(migrated.migrationReport?.repairedReferences.length).toBeGreaterThanOrEqual(2);
    expect(migrated.strategicPlans.length).toBeGreaterThanOrEqual(1);
    expect(migrated.o4Templates.length).toBeGreaterThanOrEqual(1);
    expect(localStorage.getItem(PRE_MIGRATION_SNAPSHOT_KEY)).toBeTruthy();

    // Non-destructive v4 -> v5 upgrade keeps existing v4 records intact
    const v4State = { ...seed, schemaVersion: 4 } as Record<string, unknown>;
    delete v4State.strategicPlans;
    delete v4State.o4Reports;
    const migratedV4 = migrateAppState(v4State, seed);
    expect(migratedV4.schemaVersion).toBe(6);
    expect(migratedV4.records.length).toBe(seed.records.length);
    expect(migratedV4.annualPlans.length).toBe(seed.annualPlans.length);
    expect(migratedV4.o4Reports.length).toBe(seed.o4Reports.length);

    const pkg = await createStateBackupPackage(seed);
    const restored = await parseAndVerifyBackupPackage(JSON.stringify(pkg), seed);
    expect(restored.records.length).toBe(seed.records.length);

    // Tamper checksum
    const tampered = { ...pkg, checksum: 'deadbeef' };
    await expect(parseAndVerifyBackupPackage(JSON.stringify(tampered), seed)).rejects.toThrow(
      /checksum mismatch/i
    );
  });

  it('encrypts M15/HR payloads via Keystore in-memory key and re-encrypts cleanly across master key rotation', async () => {
    setNativeVaultMasterKey('keystore-master-key-initial-0123456789', 1);
    expect(getVaultKeyStatus().backing).toBe('ANDROID_KEYSTORE_SECURESTORE');

    const seed = createInitialSeedState();
    const m15Cipher = await encryptConfidentialText('Sensitive Grievance Intake Detail');
    const hrCipher = await encryptConfidentialText('Private HR Salary Note');

    seed.records = seed.records.map((r) =>
      r.module === 'M15' ? { ...r, encryptedPayload: m15Cipher } : r
    );
    seed.hrStaff = seed.hrStaff.map((s, idx) =>
      idx === 0 ? { ...s, encryptedNotes: hrCipher } : s
    );

    const rotated = await rotateVaultMasterKey(seed);
    expect(rotated.newEpoch).toBe(2);
    expect(rotated.nextVaults?.vaultKeyEpoch).toBe(2);

    const rotatedM15 = rotated.nextRecords.find((r) => r.module === 'M15')!;
    expect(rotatedM15.encryptedPayload).not.toBe(m15Cipher);
    const decryptedM15 = await decryptConfidentialText(rotatedM15.encryptedPayload!);
    expect(decryptedM15).toBe('Sensitive Grievance Intake Detail');
  });

  it('stores, verifies checksums, and cleans orphaned attachments outside main JSON state', async () => {
    const { checksum } = await saveAttachmentBlob({
      id: 'att-keep-1',
      docId: 'doc-1',
      fileName: 'survey.txt',
      mimeType: 'text/plain',
      sizeBytes: 11,
      dataUrl: 'data:text/plain;base64,SGVsbG8gd29ybGQ=',
      confidential: false,
    });
    await saveAttachmentBlob({
      id: 'att-orphan-2',
      docId: 'doc-deleted',
      fileName: 'old.txt',
      mimeType: 'text/plain',
      sizeBytes: 5,
      dataUrl: 'data:text/plain;base64,b2xk',
      confidential: false,
    });

    const loaded = await loadAttachmentBlob('att-keep-1', checksum);
    expect(loaded).toBe('data:text/plain;base64,SGVsbG8gd29ybGQ=');
    await expect(loadAttachmentBlob('att-keep-1', 'bad-checksum')).rejects.toThrow(
      /checksum mismatch/i
    );

    const removed = await cleanupOrphanAttachments(['att-keep-1']);
    expect(removed).toBe(1);
    expect(await loadAttachmentBlob('att-orphan-2')).toBeNull();
  });

  it('emits unified "persist" bridge payload matching localStorage 1:1 and recovers from corrupted JSON & pre-restore snapshots', async () => {
    const posted: string[] = [];
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      ReactNativeWebView: {
        postMessage(msg: string) {
          posted.push(msg);
        },
      },
      addEventListener() {},
      removeEventListener() {},
    };

    const seed = createInitialSeedState();
    seed.config.organizationName = 'BQQU Native Persist Parity Org';
    const res = saveStateImmediately(seed);
    expect(res.ok).toBe(true);
    await Promise.resolve();

    expect(posted.length).toBe(1);
    const bridgeMsg = JSON.parse(posted[0]) as Record<string, unknown>;
    expect(bridgeMsg.type).toBe('persist');
    expect(bridgeMsg.storageKey).toBe(NATIVE_ASYNC_STORAGE_KEY);
    expect(bridgeMsg.webKey).toBe(STATE_STORAGE_KEY);
    expect(bridgeMsg.revision).toBe(res.revision);
    expect(bridgeMsg.state).toBe(localStorage.getItem(STATE_STORAGE_KEY));

    // Corrupted primary JSON recovers transparently from LKG snapshot
    localStorage.setItem(STATE_STORAGE_KEY, '{corrupted-json');
    const recoveredFromLkg = loadStateFromLocalStorage(createInitialSeedState());
    expect(recoveredFromLkg.config.organizationName).toBe('BQQU Native Persist Parity Org');
    expect(getBridgeDiagnostics().recoveredFromLkg).toBe(true);

    // Structural validation & pre-restore rollback protection
    expect(validateCentralStateStructure({ bad: true }).valid).toBe(false);
    expect(validateMigratedAppState(recoveredFromLkg).valid).toBe(true);
    savePreRestoreSnapshot(recoveredFromLkg);
    const rolledBack = recoverPreRestoreSnapshot(createInitialSeedState());
    expect(rolledBack?.config.organizationName).toBe('BQQU Native Persist Parity Org');

    await expect(parseAndVerifyBackupPackage('{"wrong":"format"}', seed)).rejects.toThrow(
      /invalid backup package/i
    );

    // Expo WebView file downloads route through native BQQU_SHARE_FILE bridge
    triggerFileDownload('bqqu-test.json', '{"ok":true}', 'application/json');
    const shareMsg = JSON.parse(posted[posted.length - 1]) as Record<string, unknown>;
    expect(shareMsg.type).toBe('BQQU_SHARE_FILE');
    expect(shareMsg.fileName).toBe('bqqu-test.json');
    expect(shareMsg.content).toBe('{"ok":true}');
  });
});

describe('M5 — Planning Hierarchy, Lifecycle, Reconciliation, Progress & Corrective Actions', () => {
  it('validates Strategic, Annual, Quarterly, and Corrective Action uniqueness & mandatory fields', () => {
    const seed = createInitialSeedState();
    const existingStr = seed.strategicPlans[0];
    expect(validateStrategicPlan(existingStr, seed.strategicPlans).valid).toBe(true);
    const dupStr = validateStrategicPlan(
      { ...existingStr, id: 'str-dup-99' },
      seed.strategicPlans
    );
    expect(dupStr.valid).toBe(false);
    expect(dupStr.errors[0]).toContain('Duplicate');

    const ann = seed.annualPlans[0];
    expect(validateAnnualPlan(ann, seed.annualPlans).valid).toBe(true);
    expect(
      validateAnnualPlan({ ...ann, id: 'ann-neg', planCode: 'ANN-NEG', annualTargetTotal: -5 }, seed.annualPlans).valid
    ).toBe(false);

    const q1 = seed.quarterlyPlans[0];
    expect(validateQuarterlyPlan(q1, seed.quarterlyPlans).valid).toBe(true);

    const ca = seed.correctiveActions[0];
    expect(validateCorrectiveAction(ca, seed.correctiveActions).valid).toBe(true);
  });

  it('reconciles Q1-Q4 targets & budgets to Annual Plan and generates exact Equal-Split allocations', () => {
    const seed = createInitialSeedState();
    const ann = seed.annualPlans[0];
    const rec = reconcileQuarterlyToAnnual(ann, seed.quarterlyPlans);
    expect(rec.linkedQuartersCount).toBe(4);
    expect(rec.annualTarget).toBe(ann.annualTargetTotal);
    expect(rec.isReconciled).toBe(true);

    // Equal split preserves sum to 2 decimal places even on non-divisible totals
    const [q1, q2, q3, q4] = allocateAnnualEqualSplit(1000.03);
    expect((q1! + q2! + q3! + q4!).toFixed(2)).toBe('1000.03');
  });

  it('computes ImplementationProgress & IndicatorAchievement safely without fabricating missing expenditure', () => {
    // Missing expenditure ledger must yield null (Unavailable), NEVER 0
    const progNoLedger = computeImplementationProgress({
      plannedQty: 200,
      actualQty: 150,
      plannedBudgetEtb: 100000,
      actualExpenditureEtb: 0,
      expenditureLedgerAvailable: false,
      startDate: '2026-01-01',
      dueDate: '2026-06-30',
      referenceDate: '2026-04-01',
    });
    expect(progNoLedger.physicalProgressPct).toBe(75);
    expect(progNoLedger.financialProgressPct).toBeNull();
    expect(progNoLedger.ragStatus).toBe('WARNING');

    // Zero plannedQty with positive actual avoids Infinity/NaN
    const zeroTarget = computeImplementationProgress({
      plannedQty: 0,
      actualQty: 12,
      plannedBudgetEtb: null,
      actualExpenditureEtb: null,
      expenditureLedgerAvailable: false,
      startDate: '2026-01-01',
      dueDate: '2026-06-30',
      referenceDate: '2026-04-01',
    });
    expect(zeroTarget.physicalProgressPct).toBeNull();

    // LOWER_IS_BETTER indicator (e.g., post-harvest grain moisture loss reduction from 18% baseline to 8% target)
    const lowerBetter = computeIndicatorAchievement({
      baseline: 18,
      target: 8,
      actual: 10,
      direction: 'LOWER_IS_BETTER',
    });
    expect(lowerBetter.achievementPct).toBe(80);
    expect(lowerBetter.statusFlag).toBe('ON_TRACK');

    const lowerMet = computeIndicatorAchievement({
      baseline: 18,
      target: 8,
      actual: 7,
      direction: 'LOWER_IS_BETTER',
    });
    expect(lowerMet.achievementPct).toBe(100);
    expect(lowerMet.statusFlag).toBe('ACHIEVED');
  });

  it('enforces 14-stage planning lifecycle transitions, role permissions, and Segregation of Duties', () => {
    const seed = createInitialSeedState();
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;

    const ownPlan = {
      status: 'SUPERVISOR_REVIEW' as const,
      createdByUserId: supervisor.id,
      locationId: 'loc-wr-adaa',
    };

    // DA cannot approve plans
    expect(canTransitionPlanStatus(da, ownPlan, 'APPROVED', seed.locations, true).allowed).toBe(false);
    // Segregation of Duties: author cannot approve their own plan
    expect(canTransitionPlanStatus(supervisor, ownPlan, 'APPROVED', seed.locations, true).allowed).toBe(false);
    // Distinct authorized approver can approve valid stage transition
    expect(canTransitionPlanStatus(admin, ownPlan, 'APPROVED', seed.locations, true).allowed).toBe(true);
    // Invalid skip transition rejected (DRAFT -> APPROVED directly without review stages)
    expect(
      canTransitionPlanStatus(
        admin,
        { status: 'DRAFT', createdByUserId: da.id, locationId: 'loc-wr-adaa' },
        'APPROVED',
        seed.locations,
        true
      ).allowed
    ).toBe(false);
  });
});

describe('M6 — Reporting Engine, 10-Step Validation, Configurable O4 Formula/Override/Version Locking, Excel/Print Export & RBAC/M15 Isolation', () => {
  it('supports incomplete report drafts vs complete report validation and enforces M15 confidentiality', () => {
    const seed = createInitialSeedState();
    const baseReport = seed.reports[0];

    const incomplete = validateReportDraft(
      {
        ...baseReport,
        id: 'rep-inc-1',
        reportCode: 'RPT-INC-01',
        isIncompleteSubmission: true,
        executiveSummary: '',
        recommendations: '',
      },
      seed.reports,
      true
    );
    expect(incomplete.valid).toBe(true);
    expect(incomplete.warnings.length).toBeGreaterThan(0);

    const invalidComplete = validateReportDraft(
      {
        ...baseReport,
        id: 'rep-comp-bad',
        reportCode: 'RPT-COMP-BAD',
        isIncompleteSubmission: false,
        executiveSummary: 'Short',
        recommendations: '',
      },
      seed.reports,
      true
    );
    expect(invalidComplete.valid).toBe(false);

    // M15 report must enforce CONFIDENTIAL_M15
    const badM15Class = validateReportDraft(
      {
        ...baseReport,
        id: 'rep-m15-bad',
        reportCode: 'RPT-M15-BAD',
        moduleScope: 'M15',
        confidentiality: 'PUBLIC_INTERNAL',
      },
      seed.reports,
      false
    );
    expect(badM15Class.valid).toBe(false);
  });

  it('validates O4 Template Builder fields, marks provisional status, evaluates safe formulas, and preserves manualOverride', () => {
    const seed = createInitialSeedState();
    const tpl = seed.o4Templates[0];
    expect(tpl.awaitingOfficialConfirmation).toBe(true);
    expect(tpl.officialReferenceStatus).toBe('AWAITING_OFFICIAL_SPECIFICATION');

    const latestVersion = tpl.versions.find((v) => v.versionNumber === tpl.currentVersion)!;
    const tplCheck = validateO4Template(tpl, latestVersion.sections, seed.o4Templates);
    expect(tplCheck.valid).toBe(true);
    expect(tplCheck.warnings.some((w) => w.includes('Awaiting Official O4'))).toBe(true);

    // Formula safety: valid arithmetic vs division-by-zero & injection rejection
    const okFormula = evaluateSafeO4Formula('(O4_ACTUAL_QTY / O4_PLANNED_QTY) * 100', {
      O4_ACTUAL_QTY: 150,
      O4_PLANNED_QTY: 200,
    });
    expect(okFormula.value).toBe(75);
    expect(okFormula.error).toBeUndefined();

    const divZero = evaluateSafeO4Formula('O4_ACTUAL_QTY / O4_PLANNED_QTY', {
      O4_ACTUAL_QTY: 10,
      O4_PLANNED_QTY: 0,
    });
    expect(divZero.value).toBeNull();
    expect(divZero.error).toContain('Division by zero');

    const badToken = evaluateSafeO4Formula('process.exit(1)', { O4_ACTUAL_QTY: 1 });
    expect(badToken.value).toBeNull();

    // Auto-population preserves manualOverride === true while recalculating non-overridden fields
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const populated = populateAndRecalculateO4Fields({
      sections: latestVersion.sections,
      existingValues: {
        O4_PLANNED_OUTPUT_QTY: {
          fieldId: 'o4f-5',
          fieldCode: 'O4_PLANNED_OUTPUT_QTY',
          value: 500,
          origin: 'MANUAL_ENTRY',
          manualOverride: true,
          note: 'Verified zonal adjustment',
        },
      },
      state: seed,
      currentUser: admin,
      locationId: 'loc-oromia',
      reportingPeriodLabel: '2026-Q1',
    });
    expect(populated.O4_PLANNED_OUTPUT_QTY.value).toBe(500);
    expect(populated.O4_PLANNED_OUTPUT_QTY.manualOverride).toBe(true);
    expect(populated.O4_VERIFIED_RECORDS.origin).toBe('AUTO_RETRIEVED');
    expect(typeof populated.O4_VERIFIED_RECORDS.value).toBe('number');
    expect(populated.O4_OUTPUT_ACHIEVEMENT_PCT.origin).toBe('CALCULATED');
  });

  it('locks historical O4 reports to their template version snapshot and enforces M15 isolation & SoD in reporting', () => {
    const seed = createInitialSeedState();
    const o4Report = seed.o4Reports[0];
    expect(o4Report.o4TemplateVersion).toBe(1);
    expect(o4Report.frozenSectionsSnapshot.length).toBeGreaterThan(0);

    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const caseOfficer = seed.users.find((u) => u.roleCode === 'CASE_OFFICER')!;

    // DA cannot read M15 reports or M15 indicators; Case Officer can
    const m15Report = {
      ...seed.reports[0],
      id: 'rep-m15-conf-test',
      reportCode: 'RPT-M15-01',
      moduleScope: 'M15' as const,
      confidentiality: 'CONFIDENTIAL_M15' as const,
      locationId: 'loc-wr-adaa',
    };
    const reportsWithM15 = [...seed.reports, m15Report];
    const daReports = filterReadableReports(da, reportsWithM15, seed.locations, true);
    expect(daReports.some((r) => r.moduleScope === 'M15' || r.confidentiality === 'CONFIDENTIAL_M15')).toBe(false);

    const caseReports = filterReadableReports(caseOfficer, reportsWithM15, seed.locations, false);
    expect(caseReports.some((r) => r.moduleScope === 'M15')).toBe(true);

    // DA O4 auto-value resolution excludes M15 confidential records
    const daAuto = resolveAuthorizedO4AutoValues(seed, da, 'loc-oromia', '2026-Q1');
    const caseAuto = resolveAuthorizedO4AutoValues(seed, caseOfficer, 'loc-oromia', '2026-Q1');
    expect(Number(caseAuto.TOTAL_AUTHORIZED_RECORDS)).toBeGreaterThanOrEqual(Number(daAuto.TOTAL_AUTHORIZED_RECORDS));

    // Only ADMIN can manage O4 templates
    expect(hasPlanningReportingPermission(da, 'manage_o4_templates')).toBe(false);
    expect(hasPlanningReportingPermission(supervisor, 'manage_o4_templates')).toBe(false);

    // SoD on report approval: preparer cannot approve own report
    const ownSub = {
      status: 'SUBMITTED' as const,
      createdByUserId: supervisor.id,
      locationId: 'loc-wr-adaa',
      confidentiality: 'PUBLIC_INTERNAL' as const,
    };
    expect(canTransitionReportStatus(supervisor, ownSub, 'VERIFIED', seed.locations, true).allowed).toBe(false);
    expect(
      canTransitionReportStatus(
        supervisor,
        { ...ownSub, createdByUserId: da.id },
        'VERIFIED',
        seed.locations,
        true
      ).allowed
    ).toBe(true);

    // M15 indicator isolation
    const daPerfInds = filterReadablePerformanceIndicators(da, seed.performanceIndicators, seed.locations, true);
    expect(daPerfInds.some((i) => i.module === 'M15')).toBe(false);
    const daO4s = filterReadableO4Reports(da, seed.o4Reports, seed.locations, true);
    expect(daO4s.some((r) => r.confidentiality === 'CONFIDENTIAL_M15')).toBe(false);
  });

  it('generates valid multi-sheet SpreadsheetML Excel XML and printable institutional HTML offline', () => {
    const xml = generateExcelSpreadsheetMl(
      'O4 Test Workbook',
      [['Period', '2026-Q1']],
      [
        {
          name: 'O4 Fields',
          headers: ['Code', 'Label', 'Value'],
          rows: [
            ['O4_PLANNED_QTY', 'Planned Quantity', 250],
            ['O4_ACTUAL_EXP', 'Actual Expenditure', 'Unavailable / Not Recorded'],
          ],
        },
      ]
    );
    expect(xml).toContain('<?mso-application progid="Excel.Sheet"?>');
    expect(xml).toContain('<Worksheet ss:Name="Metadata">');
    expect(xml).toContain('<Worksheet ss:Name="O4 Fields">');
    expect(xml).toContain('Unavailable / Not Recorded');

    const html = generateInstitutionalPrintHtml({
      documentCode: 'O4-2026-Q1',
      title: 'O4 Provisional Report',
      provisionalBanner: 'PROVISIONAL TEMPLATE: Awaiting Official O4 Specification Confirmation',
      metadata: [{ label: 'Jurisdiction', value: 'Oromia Regional State' }],
      sections: [
        {
          heading: 'Section 1',
          tableHeaders: ['Metric', 'Value'],
          tableRows: [['Approved Records', 12]],
        },
      ],
      signatures: [{ role: 'Prepared By', name: 'Test Officer' }],
    });
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('Awaiting Official O4 Specification Confirmation');
    expect(html).toContain('Approved Records');
  });
});


