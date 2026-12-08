import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('leaflet', () => ({ default: {} }));

import { createInitialSeedState } from '../data/seedData';
import {
  SEALED_HR_PLACEHOLDER,
  SEALED_M15_CONTENT_PLACEHOLDER,
  SEALED_M15_PLACEHOLDER,
  createPasscodeCredential,
  decryptConfidentialText,
  sealStateForStorage,
  secureClearVaultKeys,
  setNativeVaultMasterKey,
  unsealStateForSession,
  verifyPasscodeCredential,
} from '../lib/cryptoVault';
import {
  LKG_STORAGE_KEY,
  STATE_STORAGE_KEY,
  createStateBackupPackage,
  loadStateFromLocalStorage,
  saveStateImmediately,
} from '../lib/offlineStorage';
import {
  canMutateDocumentRecord,
  canMutateOperationalRecord,
  canMutateStandardizedReport,
  canTransitionOperationalRecord,
  canTransitionReportStatus,
} from '../lib/permissions';
import { escapeHtml, triggerBinaryDownload } from '../lib/validation';
import { AuthGateScreen } from '../components/AuthGateScreen';
import { GovernanceAndCommandCentre } from '../components/GovernanceAndCommandCentre';
import { HomeScreen } from '../components/HomeScreen';
import { MeIndicatorsView } from '../components/MeAndAgTools';
import { HrManagementView, PlanningTasksView } from '../components/PlanningHrLocationsReports';
import { PlanningManagementWorkspace } from '../components/PlanningManagementWorkspace';
import { StandardizedReportingWorkspace } from '../components/StandardizedReportingWorkspace';
import App from '../App';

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

describe('Phase P0 — Security, Confidentiality, Auth, Export Bridge & Map Sanitization', () => {
  beforeEach(() => {
    localStorage.clear();
    secureClearVaultKeys();
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('DEF-01: verifies PBKDF2 credentials, gates App behind AuthGateScreen, and removes 1-click user switching', async () => {
    const cred = await createPasscodeCredential('Oromia#2018');
    expect(cred.salt.length).toBeGreaterThan(10);
    expect(cred.hash.length).toBeGreaterThan(20);
    expect(await verifyPasscodeCredential('Oromia#2018', cred.hash, cred.salt)).toBe(true);
    expect(await verifyPasscodeCredential('WrongPin1', cred.hash, cred.salt)).toBe(false);

    // Unauthenticated App must render AuthGateScreen and never bypass into Workspace/M15/HR
    const seed = createInitialSeedState();
    const m15CaseTitle = seed.records.find((r) => r.module === 'M15')!.title;
    const hrPhone = seed.hrStaff[0].phone!;
    const hrJobTitle = seed.hrStaff[0].jobTitle;
    const appHtml = renderToStaticMarkup(React.createElement(App));
    expect(appHtml).toContain('First-Run Institutional Security Setup');
    expect(appHtml).not.toContain(m15CaseTitle);
    expect(appHtml).not.toContain(hrPhone);
    expect(appHtml).not.toContain(hrJobTitle);

    // Profile governance view exposes Lock & Switch Operator instead of 1-click switcher
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const profileHtml = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'profile',
        state: seed,
        currentUser: admin,
        onNavigate: () => {},
        onLockSession: () => {},
        onSaveUser: () => {},
        onUpdateConfig: () => {},
        onDismissNotification: () => {},
        onSnoozeNotification: () => {},
        onRestoreState: () => {},
        onResetFactorySeed: () => {},
      })
    );
    expect(profileHtml).toContain('Lock &amp; Switch Operator');
    expect(profileHtml).toContain('Update My Passcode');
    expect(profileHtml).not.toContain('Switch User Context');
  });

  it('DEF-02: emits Base64-encoded BQQU_SHARE_FILE bridge payloads for Uint8Array, ArrayBuffer, and PNG data URLs', () => {
    const posted: Array<Record<string, unknown>> = [];
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      ReactNativeWebView: {
        postMessage(raw: string) {
          posted.push(JSON.parse(raw) as Record<string, unknown>);
        },
      },
    };

    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]); // PKZIP magic + binary bytes
    triggerBinaryDownload('report.xlsx', bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    triggerBinaryDownload('report.pdf', bytes.buffer, 'application/pdf');
    triggerBinaryDownload('chart.png', 'data:image/png;base64,iVBORw0KGgo=', 'image/png');

    expect(posted).toHaveLength(3);
    expect(posted[0]).toMatchObject({
      type: 'BQQU_SHARE_FILE',
      fileName: 'report.xlsx',
      encoding: 'base64',
    });
    expect(posted[0].content).toBe(btoa(String.fromCharCode(...bytes)));
    expect(posted[1]).toMatchObject({
      type: 'BQQU_SHARE_FILE',
      fileName: 'report.pdf',
      encoding: 'base64',
      content: posted[0].content,
    });
    expect(posted[2]).toMatchObject({
      type: 'BQQU_SHARE_FILE',
      fileName: 'chart.png',
      encoding: 'base64',
      content: 'iVBORw0KGgo=',
    });
  });

  it('DEF-03: eliminates plaintext M15/HR PII on disk, rejects PLAIN_B64, and selectively unseals by role clearance', async () => {
    await expect(decryptConfidentialText('PLAIN_B64:c2VjcmV0')).rejects.toThrow(/PLAIN_B64/i);

    setNativeVaultMasterKey('p0-test-keystore-secret-0123456789abcdef', 1);
    const seed = createInitialSeedState();
    seed.hrStaff[0] = {
      ...seed.hrStaff[0],
      fullName: 'Confidential HR Specialist ZeroLeak',
      phone: '+251999112233',
      email: 'hr.confidential.zeroleak@oromia.gov.et',
    };
    const m15Case = seed.records.find((r) => r.module === 'M15')!;
    const m15Doc = seed.documents.find((d) => d.confidentiality === 'CONFIDENTIAL_M15')!;
    const hrPerson = seed.hrStaff[0];

    const sealed = await sealStateForStorage(seed);
    expect(sealed.encryptedVaults?.m15CasesCipher).toBeTruthy();
    expect(sealed.encryptedVaults?.m15DocsCipher).toBeTruthy();
    expect(sealed.encryptedVaults?.hrRecordsCipher).toBeTruthy();

    saveStateImmediately(seed);
    const rawPrimary = localStorage.getItem(STATE_STORAGE_KEY)!;
    const rawLkg = localStorage.getItem(LKG_STORAGE_KEY)!;
    const unencryptedBackup = JSON.stringify(await createStateBackupPackage(seed));

    for (const persisted of [rawPrimary, rawLkg, unencryptedBackup]) {
      expect(persisted).not.toContain(m15Case.title);
      expect(persisted).not.toContain(m15Case.summary);
      expect(persisted).not.toContain(m15Doc.title);
      expect(persisted).not.toContain(m15Doc.content);
      expect(persisted).not.toContain(hrPerson.fullName);
      expect(persisted).not.toContain(hrPerson.phone!);
      expect(persisted).not.toContain(hrPerson.email!);
    }

    const reloaded = loadStateFromLocalStorage(seed);
    expect(reloaded.records.find((r) => r.id === m15Case.id)?.title).toBe(SEALED_M15_PLACEHOLDER);
    expect(reloaded.documents.find((d) => d.id === m15Doc.id)?.content).toBe(
      SEALED_M15_CONTENT_PLACEHOLDER
    );
    expect(reloaded.hrStaff[0].fullName).toBe(SEALED_HR_PLACEHOLDER);

    // Merge sealed vaults with reloaded redacted records to simulate fresh authenticated unlock
    const diskWithVaults = { ...reloaded, encryptedVaults: sealed.encryptedVaults };

    // Case Officer unseals M15 ONLY; HR stays redacted
    const caseUnlocked = await unsealStateForSession(diskWithVaults, true, false);
    expect(caseUnlocked.records.find((r) => r.id === m15Case.id)?.title).toBe(m15Case.title);
    expect(caseUnlocked.documents.find((d) => d.id === m15Doc.id)?.content).toBe(m15Doc.content);
    expect(caseUnlocked.hrStaff[0].fullName).toBe(SEALED_HR_PLACEHOLDER);

    // HR Manager unseals HR ONLY; M15 stays redacted
    const hrUnlocked = await unsealStateForSession(diskWithVaults, false, true);
    expect(hrUnlocked.hrStaff[0].fullName).toBe(hrPerson.fullName);
    expect(hrUnlocked.records.find((r) => r.id === m15Case.id)?.title).toBe(SEALED_M15_PLACEHOLDER);
  });

  it('DEF-04: defaults enforceStrictLocationScope=true and enforces RBAC, SoD & cross-woreda guards in handlers', () => {
    const seed = createInitialSeedState();
    expect(seed.config.enforceStrictLocationScope).toBe(true);

    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!; // Ada'a Woreda
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const outOfScopeLoc = 'loc-wr-bedeno';

    // Cross-woreda operational write blocked for Extension Officer
    const outOfScopeRec = {
      ...seed.records[0],
      id: 'rec-cross-woreda',
      locationId: outOfScopeLoc,
    };
    expect(
      canMutateOperationalRecord(da, outOfScopeRec, true, undefined, seed.locations, true).allowed
    ).toBe(false);

    // M15 operational record and document blocked for DA
    const m15Rec = seed.records.find((r) => r.module === 'M15')!;
    expect(
      canMutateOperationalRecord(da, m15Rec, false, m15Rec, seed.locations, true).allowed
    ).toBe(false);
    const m15Doc = seed.documents.find((d) => d.confidentiality === 'CONFIDENTIAL_M15')!;
    expect(
      canMutateDocumentRecord(da, m15Doc, false, m15Doc, seed.locations, true).allowed
    ).toBe(false);

    // Segregation of Duties: creator cannot approve their own operational record or standardized report
    const supRecord = {
      ...seed.records[0],
      createdByUserId: supervisor.id,
      status: 'VERIFIED' as const,
    };
    expect(
      canTransitionOperationalRecord(supervisor, supRecord, 'APPROVED', seed.locations, true).allowed
    ).toBe(false);

    const supReport = {
      ...seed.standardizedReports[0],
      createdByUserId: supervisor.id,
      locationId: 'loc-wr-adaa',
      status: 'VERIFIED' as const,
    };
    expect(
      canTransitionReportStatus(supervisor, supReport, 'APPROVED', seed.locations, true).allowed
    ).toBe(false);
    expect(
      canMutateStandardizedReport(
        supervisor,
        { ...supReport, status: 'APPROVED' },
        false,
        supReport,
        seed.locations,
        true
      ).allowed
    ).toBe(false);
  });

  it('DEF-05: escapeHtml neutralizes XSS tags and event handler payloads for Leaflet popups', () => {
    const payload = '<img src=x onerror="alert(\'xss\')"><script>evil()</script>';
    const escaped = escapeHtml(payload);
    expect(escaped).not.toContain('<');
    expect(escaped).not.toContain('>');
    expect(escaped).not.toContain('"');
    expect(escaped).not.toContain("'");
    expect(escaped).toContain('&lt;img');
    expect(escaped).toContain('&lt;script&gt;');
  });

  it('Phase 0: enforces strict jurisdiction scoping across Home, Planning, HR, and M&E views and renders StandardizedReportingWorkspace', () => {
    const seed = createInitialSeedState();
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!; // assignedLocationId: loc-wr-adaa
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;

    const outOfScopeIndicator = {
      ...seed.indicators[0],
      id: 'ind-bedeno-leak-test',
      code: 'KPI-BEDENO-SECRET-99',
      name: 'Out-Of-Scope Bedeno Indicator',
      locationId: 'loc-wr-bedeno',
    };
    const inScopeIndicator = {
      ...seed.indicators[0],
      id: 'ind-adaa-visible-test',
      code: 'KPI-ADAA-VISIBLE-01',
      name: 'Adaa In-Scope Indicator',
      locationId: 'loc-wr-adaa',
    };
    const outOfScopeTask = {
      ...seed.tasks[0],
      id: 'tsk-bedeno-leak-test',
      title: 'Out-Of-Scope Bedeno Task 777',
      locationId: 'loc-wr-bedeno',
      status: 'OPEN' as const,
    };
    const outOfScopeAnnualPlan = {
      ...seed.annualPlans[0],
      id: 'ann-bedeno-leak-test',
      planCode: 'AOP-BEDENO-999',
      title: 'Out-Of-Scope Bedeno Annual Plan',
      locationId: 'loc-wr-bedeno',
    };
    const outOfScopeHr = {
      ...seed.hrStaff[0],
      id: 'hr-bedeno-leak-test',
      staffCode: 'STF-BEDENO-999',
      fullName: 'Out-Of-Scope Bedeno Specialist',
      dutyLocationId: 'loc-wr-bedeno',
    };

    const scopedState = {
      ...seed,
      config: { ...seed.config, enforceStrictLocationScope: true },
      indicators: [inScopeIndicator, outOfScopeIndicator],
      tasks: [
        { ...seed.tasks[0], id: 'tsk-adaa-visible', title: 'Adaa In-Scope Task 101', locationId: 'loc-wr-adaa', status: 'OPEN' as const },
        outOfScopeTask,
      ],
      annualPlans: [...seed.annualPlans, outOfScopeAnnualPlan],
      hrStaff: [...seed.hrStaff, outOfScopeHr],
    };

    const meDaHtml = renderToStaticMarkup(
      React.createElement(MeIndicatorsView, {
        state: scopedState,
        currentUser: da,
        onSaveIndicator: () => {},
        onTransitionIndicator: () => {},
      })
    );
    expect(meDaHtml).toContain('KPI-ADAA-VISIBLE-01');
    expect(meDaHtml).not.toContain('KPI-BEDENO-SECRET-99');

    const tasksDaHtml = renderToStaticMarkup(
      React.createElement(PlanningTasksView, {
        state: scopedState,
        currentUser: da,
        onSaveTask: () => {},
        onTransitionRecord: () => {},
        onTransitionIndicator: () => {},
      })
    );
    expect(tasksDaHtml).toContain('Adaa In-Scope Task 101');
    expect(tasksDaHtml).not.toContain('Out-Of-Scope Bedeno Task 777');

    const homeDaHtml = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state: scopedState,
        currentUser: da,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(homeDaHtml).not.toContain('Out-Of-Scope Bedeno Task 777');

    const planningDaHtml = renderToStaticMarkup(
      React.createElement(PlanningManagementWorkspace, {
        state: scopedState,
        currentUser: da,
        initialSubTab: 'annual',
        onSaveStrategicPlan: () => {},
        onSaveAnnualPlan: () => {},
        onSaveQuarterlyPlan: () => {},
        onBatchSaveQuarterlyPlans: () => {},
        onSaveMonthlyPlan: () => {},
        onSaveWeeklyPlan: () => {},
        onSaveTask: () => {},
        onSavePerformanceIndicator: () => {},
        onSaveMonitoringRecord: () => {},
        onSaveBudgetAllocation: () => {},
        onSaveCorrectiveAction: () => {},
        onTransitionRecord: () => {},
        onTransitionIndicator: () => {},
      })
    );
    expect(planningDaHtml).not.toContain('Out-Of-Scope Bedeno Annual Plan');

    const hrAdminHtml = renderToStaticMarkup(
      React.createElement(HrManagementView, {
        state: scopedState,
        currentUser: admin,
        onSaveStaff: () => {},
        onDeleteStaff: () => {},
      })
    );
    expect(hrAdminHtml).toContain('Bedeno Woreda');

    const hrDaHtml = renderToStaticMarkup(
      React.createElement(HrManagementView, {
        state: scopedState,
        currentUser: da,
        onSaveStaff: () => {},
        onDeleteStaff: () => {},
      })
    );
    expect(hrDaHtml).not.toContain('Bedeno Woreda');
    expect(hrDaHtml).not.toContain('Out-Of-Scope Bedeno Specialist');

    const stdRptHtml = renderToStaticMarkup(
      React.createElement(StandardizedReportingWorkspace, {
        state: scopedState,
        currentUser: admin,
        onNavigate: () => {},
        onSaveReportingPeriod: () => {},
        onSaveReportTemplate: () => {},
        onSaveReport: () => {},
        onSaveO4Template: () => {},
        onSaveO4Report: () => {},
        onSaveStandardizedTemplate: () => {},
        onSaveStandardizedReport: () => {},
      })
    );
    expect(stdRptHtml).toContain('Showing 1–100 of');
    expect(stdRptHtml).toContain('Cumulative Actual / Annual Plan');
  });

  it('DEF-01-SYNC: reconciles AuthGateScreen mode cleanly against serverAuthStatus despite stale or empty browser cache', async () => {
    const seed = createInitialSeedState();
    const cred = await createPasscodeCredential('StaleLocal#2026');
    const cachedUsers = seed.users.map((u, idx) =>
      idx === 0 ? { ...u, passcodeHash: cred.hash, passcodeSalt: cred.salt } : u
    );

    // Case 1: Browser cache has local hash, but server reports requiresFirstRunClaim: true
    const serverNeedsSetupHtml = renderToStaticMarkup(
      React.createElement(AuthGateScreen, {
        organizationName: seed.config.organizationName,
        users: cachedUsers,
        serverAuthStatus: {
          requiresFirstRunClaim: true,
          envAdminConfigured: false,
          configuredAccountsCount: 0,
          activeUsers: seed.users.map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            roleCode: u.roleCode,
            assignedLocationId: u.assignedLocationId,
            hasPasscode: false,
          })),
        },
        onAuthenticate: async () => ({ ok: true }),
        onClaimFirstRunAccount: async () => ({ ok: true }),
      })
    );
    expect(serverNeedsSetupHtml).toContain('First-Run Institutional Security Setup');
    expect(serverNeedsSetupHtml).toContain('Server Setup Required');

    // Case 2: Fresh browser has NO local hash, while server already has claimed/env admin credentials
    const serverClaimedHtml = renderToStaticMarkup(
      React.createElement(AuthGateScreen, {
        organizationName: seed.config.organizationName,
        users: seed.users,
        serverAuthStatus: {
          requiresFirstRunClaim: false,
          envAdminConfigured: true,
          configuredAccountsCount: 0,
          activeUsers: seed.users.map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            roleCode: u.roleCode,
            assignedLocationId: u.assignedLocationId,
            hasPasscode: u.roleCode === 'ADMIN',
          })),
        },
        onAuthenticate: async () => ({ ok: true }),
        onClaimFirstRunAccount: async () => ({ ok: true }),
      })
    );
    expect(serverClaimedHtml).toContain('Operator Passcode Sign-In');
    expect(serverClaimedHtml).toContain('BQQU_ADMIN_PASSCODE');
    expect(serverClaimedHtml).not.toContain('Claim Primary Operator Account');
  });
});
