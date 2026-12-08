import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('leaflet', () => ({ default: {}, map: () => ({}), geoJSON: () => ({}), circleMarker: () => ({}) }));
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { createInitialSeedState } from '../data/seedData';
import {
  computeM04StockBalances,
  validateOperationalRecord,
  evaluateM14IndicatorFormula,
} from '../lib/validation';
import {
  clearDurableAuthLockout,
  createStateBackupPackage,
  getDurableAuthLockout,
  isStrictAllowedWebViewUrl,
  parseAndVerifyBackupPackage,
  recordFailedAuthAttempt,
  recoverPreRestoreSnapshot,
  saveAttachmentBlob,
  savePreRestoreSnapshot,
} from '../lib/offlineStorage';
import { GovernanceAndCommandCentre } from '../components/GovernanceAndCommandCentre';
import { HomeScreen } from '../components/HomeScreen';
import type { AuditEntry, NotificationAlert, OperationalRecord } from '../types/bqqu';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return store;
}

describe('BQQU SMART Android Offline Upgrade — Independent Verification & Failure Injection', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
  });

  it('P1-01: computeM04StockBalances counts ONLY APPROVED stock movements by default', () => {
    const seed = createInitialSeedState();
    const baseRec = seed.records.find((r) => r.id === 'rec-m04-001')!;
    const draftReceipt: OperationalRecord = {
      ...baseRec,
      id: 'rec-m04-draft-1',
      status: 'DRAFT',
      movementType: 'RECEIPT',
      quantity: 9999,
    };
    const submittedIssue: OperationalRecord = {
      ...baseRec,
      id: 'rec-m04-sub-1',
      status: 'SUBMITTED',
      movementType: 'ISSUE',
      quantity: 100,
    };
    const rejectedReceipt: OperationalRecord = {
      ...baseRec,
      id: 'rec-m04-rej-1',
      status: 'RETURNED',
      movementType: 'RECEIPT',
      quantity: 5000,
    };
    const records = [...seed.records, draftReceipt, submittedIssue, rejectedReceipt];

    const approvedOnly = computeM04StockBalances(records, 200);
    const npsbApproved = approvedOnly.find((b) => b.itemSku === 'FERT-NPSB-50');
    expect(npsbApproved?.balance).toBe(150);

    const withPending = computeM04StockBalances(records, 200, { includePending: true });
    const npsbPending = withPending.find((b) => b.itemSku === 'FERT-NPSB-50');
    expect(npsbPending?.balance).toBe(150 + 9999 - 100 + 5000);
  });

  it('P1-02: M04 TRANSFER requires non-empty targetWarehouse distinct from source warehouse', () => {
    const seed = createInitialSeedState();
    const baseRec = seed.records.find((r) => r.id === 'rec-m04-001')!;

    const missingTarget: OperationalRecord = {
      ...baseRec,
      id: 'rec-m04-xfer-missing',
      movementType: 'TRANSFER',
      warehouse: 'Modjo Central Store',
      targetWarehouse: '',
      quantity: 50,
    };
    const resMissing = validateOperationalRecord(missingTarget, seed.records, 200);
    expect(resMissing.valid).toBe(false);
    expect(resMissing.errors.some((e) => /destination|target/i.test(e))).toBe(true);

    const selfTransfer: OperationalRecord = {
      ...missingTarget,
      id: 'rec-m04-xfer-self',
      targetWarehouse: '  modjo central store ',
    };
    const resSelf = validateOperationalRecord(selfTransfer, seed.records, 200);
    expect(resSelf.valid).toBe(false);
    expect(resSelf.errors.some((e) => /different/i.test(e))).toBe(true);

    const validTransfer: OperationalRecord = {
      ...missingTarget,
      id: 'rec-m04-xfer-ok',
      status: 'APPROVED',
      targetWarehouse: 'Adama Zonal Store',
    };
    expect(validateOperationalRecord(validTransfer, seed.records, 200).valid).toBe(true);

    const balances = computeM04StockBalances([...seed.records, validTransfer], 200);
    const srcBal = balances.find((b) => b.itemSku === 'FERT-NPSB-50' && b.warehouse === 'Modjo Central Store');
    const dstBal = balances.find((b) => b.itemSku === 'FERT-NPSB-50' && b.warehouse === 'Adama Zonal Store');
    expect(srcBal?.balance).toBe(100);
    expect(dstBal?.balance).toBe(50);
  });

  it('P1-11: enforces module-specific validation across M01–M15 without rejecting valid seed records', () => {
    const seed = createInitialSeedState();
    for (const r of seed.records) {
      expect(validateOperationalRecord(r, seed.records, 200).valid).toBe(true);
    }
    const sample = seed.records[0];
    expect(validateOperationalRecord({ ...sample, latitude: 95 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, longitude: -190 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, financialAmountEtb: -500 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, module: 'M06', completionPct: 120 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, module: 'M07', wuaMembersCount: -5 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, module: 'M09', survivalPct: 105 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, module: 'M10', moisturePct: 60 }, seed.records).valid).toBe(false);
    expect(validateOperationalRecord({ ...sample, module: 'M12', coveragePct: -1 }, seed.records).valid).toBe(false);
    expect(
      validateOperationalRecord({ ...sample, module: 'M15', confidentiality: 'PUBLIC_INTERNAL' }, seed.records).valid
    ).toBe(false);
    expect(evaluateM14IndicatorFormula('(actual / target) * 100', { actual: 80, target: 100, baseline: 20 }).value).toBe(80);
    expect(evaluateM14IndicatorFormula('process.exit(1)', { actual: 80, target: 100, baseline: 20 }).error).toBeDefined();
  });

  it('P1-05: authentication lockout persists across simulated restart with progressive backoff', async () => {
    const uid = 'usr-admin-01';
    const t0 = 1_800_000_000_000;
    for (let i = 1; i <= 4; i++) {
      const r = await recordFailedAuthAttempt(uid, t0 + i * 1000);
      expect(r.triggeredLockoutSec).toBe(0);
      expect(r.entry.failedAttempts).toBe(i);
    }
    const fifth = await recordFailedAuthAttempt(uid, t0 + 5000);
    expect(fifth.triggeredLockoutSec).toBe(30);
    expect(fifth.entry.cooldownUntil).toBe(t0 + 35_000);

    const afterRestart = getDurableAuthLockout(uid);
    expect(afterRestart.failedAttempts).toBe(5);
    expect(afterRestart.totalLockouts).toBe(1);
    expect(afterRestart.cooldownUntil).toBe(t0 + 35_000);

    for (let i = 6; i <= 9; i++) {
      await recordFailedAuthAttempt(uid, t0 + 40_000 + i * 1000);
    }
    const tenth = await recordFailedAuthAttempt(uid, t0 + 50_000);
    expect(tenth.triggeredLockoutSec).toBe(120);
    expect(tenth.entry.totalLockouts).toBe(2);

    await clearDurableAuthLockout(uid);
    expect(getDurableAuthLockout(uid).failedAttempts).toBe(0);
    expect(getDurableAuthLockout(uid).cooldownUntil).toBe(0);
  });

  it('P1-06: WebView strict origin validation rejects lookalikes, HTTP, ports, and unsafe schemes', () => {
    expect(isStrictAllowedWebViewUrl('https://bqqu.local')).toBe(true);
    expect(isStrictAllowedWebViewUrl('https://bqqu.local/')).toBe(true);
    expect(isStrictAllowedWebViewUrl('https://bqqu.local/assets/index.js')).toBe(true);
    expect(isStrictAllowedWebViewUrl('about:blank')).toBe(true);

    expect(isStrictAllowedWebViewUrl('https://bqqu.local.evil.com/')).toBe(false);
    expect(isStrictAllowedWebViewUrl('https://evil.bqqu.local/')).toBe(false);
    expect(isStrictAllowedWebViewUrl('http://bqqu.local/')).toBe(false);
    expect(isStrictAllowedWebViewUrl('https://bqqu.local:8443/')).toBe(false);
    expect(isStrictAllowedWebViewUrl('https://user:pass@bqqu.local/')).toBe(false);
    expect(isStrictAllowedWebViewUrl('javascript:alert(1)')).toBe(false);
    expect(isStrictAllowedWebViewUrl('file:///etc/passwd')).toBe(false);
    expect(isStrictAllowedWebViewUrl('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isStrictAllowedWebViewUrl('')).toBe(false);

    const expoSrc = fs.readFileSync('android-expo/App.tsx', 'utf8');
    expect(expoSrc).not.toContain("startsWith('https://bqqu.local')");
    expect(expoSrc).toContain("parsed.hostname.toLowerCase() === 'bqqu.local'");
  });

  it('P1-04: HomeScreen activeAlerts hides CONFIDENTIAL_M15 and CONFIDENTIAL_HR notifications', () => {
    const seed = createInitialSeedState();
    const secretM15Alert: NotificationAlert = {
      id: 'notif-secret-m15',
      title: 'SECRET_WHISTLEBLOWER_ALERT_XYZ',
      message: 'Highly confidential M15 retaliation report',
      category: 'SECURITY',
      severity: 'CRITICAL',
      confidentiality: 'CONFIDENTIAL_M15',
      createdAt: Date.now(),
      dismissed: false,
    };
    const secretHrAlert: NotificationAlert = {
      id: 'notif-secret-hr',
      title: 'SECRET_SALARY_DISCIPLINE_ABC',
      message: 'Confidential HR payroll inquiry',
      category: 'SECURITY',
      severity: 'WARNING',
      confidentiality: 'CONFIDENTIAL_HR',
      createdAt: Date.now(),
      dismissed: false,
    };
    const state = { ...seed, notifications: [...seed.notifications, secretM15Alert, secretHrAlert] };
    const extOfficer = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const html = renderToStaticMarkup(
      React.createElement(HomeScreen, {
        state,
        currentUser: extOfficer,
        onNavigate: () => {},
        onUpdatePeriodFilter: () => {},
      })
    );
    expect(html).not.toContain('SECRET_WHISTLEBLOWER_ALERT_XYZ');
    expect(html).not.toContain('SECRET_SALARY_DISCIPLINE_ABC');
  });

  it('P1-04: Audit trail redacts confidential entries BEFORE search filter (no blind oracle)', () => {
    const govSrc = fs.readFileSync('src/components/GovernanceAndCommandCentre.tsx', 'utf8');
    expect(govSrc).toContain('Never search unredacted confidential summary outside the caller');
    const seed = createInitialSeedState();
    const secretAudit: AuditEntry = {
      id: 'aud-secret-1',
      timestamp: Date.now(),
      userId: 'usr-case-01',
      userName: 'Fatiya Ibrahim',
      roleCode: 'CASE_OFFICER',
      action: 'M15_CASE_UPDATED',
      entityType: 'RECORD',
      entityId: 'rec-m15-001',
      summary: 'TOP_SECRET_WITNESS_NAME_QRS',
      confidentiality: 'CONFIDENTIAL_M15',
    };
    const sup = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const html = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'audit',
        state: { ...seed, auditLog: [secretAudit] },
        currentUser: sup,
        onNavigate: () => {},
        onSaveUser: () => {},
        onUpdateConfig: () => {},
        onDismissNotification: () => {},
        onSnoozeNotification: () => {},
        onRestoreState: () => {},
        onResetFactorySeed: () => {},
      })
    );
    expect(html).not.toContain('TOP_SECRET_WITNESS_NAME_QRS');
    expect(html).toContain('REDACTED');
  });

  it('P1-03: Failure injection — saveAttachmentBlob fails closed when native bridge rejects', async () => {
    const prevWin = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      ReactNativeWebView: {
        postMessage: () => {
          throw new Error('INJECTED_NATIVE_DISK_FULL');
        },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    try {
      await expect(
        saveAttachmentBlob({
          id: 'att-fail-1',
          docId: 'doc-1',
          fileName: 'evidence.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 12,
          dataUrl: 'data:image/jpeg;base64,AAAA',
          confidential: false,
        })
      ).rejects.toThrow();
    } finally {
      if (prevWin === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWin;
      }
    }
  });

  it('P0-03 & P0-04: Backup package creation, tamper rejection, and pre-restore rollback snapshot', async () => {
    const seed = createInitialSeedState();
    const pkg = await createStateBackupPackage(seed);
    const pkgStr = JSON.stringify(pkg);
    const verified = await parseAndVerifyBackupPackage(pkgStr, seed);
    expect(verified.records.length).toBe(seed.records.length);

    const tampered = pkgStr.replace('Modjo Central Store', 'TAMPERED_WAREHOUSE');
    await expect(parseAndVerifyBackupPackage(tampered, seed)).rejects.toThrow(/checksum|integrity|mismatch/i);
    await expect(parseAndVerifyBackupPackage('{corrupt', seed)).rejects.toThrow();

    savePreRestoreSnapshot(seed);
    const recovered = recoverPreRestoreSnapshot(seed);
    expect(recovered).not.toBeNull();
    expect(recovered!.records.length).toBe(seed.records.length);
  });

  it('P1-08 & P1-09: Configuration Centre removes obsolete decision-register blockers and exposes manual tabs', () => {
    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const html = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'configuration',
        state: seed,
        currentUser: admin,
        onNavigate: () => {},
        onSaveUser: () => {},
        onUpdateConfig: () => {},
        onDismissNotification: () => {},
        onSnoozeNotification: () => {},
        onRestoreState: () => {},
        onResetFactorySeed: () => {},
      })
    );
    expect(html).toContain('Institutional Configuration Centre');
    expect(html).toContain('Offline Manual Config Active');
    expect(html).toContain('Departments (12 / 18)');
    expect(html).toContain('Standards, Units &amp; Formulas');
    expect(html).toContain('Local Workflow Rules');
    expect(html).toContain('SQLite &amp; ZIP Backup');
    expect(html).not.toContain('Decisions (11)');
    expect(html).not.toContain('Unresolved Baseline Validation');
    expect(html).not.toContain('Production Activation Blocked');
  });

  it('v18.2.0: enforces single local owner binding and rejects rebinding to a second account', async () => {
    const storageMod = await import('../lib/offlineStorage');
    storageMod.resetLocalInstallationBindingForTests();
    const initial = storageMod.getLocalInstallationBinding();
    expect(initial.installationId).toMatch(/^bqqu-/);
    expect(initial.ownerUserId).toBeNull();

    const first = await storageMod.bindLocalOwnerAccount('usr-admin-01');
    expect(first.ok).toBe(true);
    expect(first.binding?.ownerUserId).toBe('usr-admin-01');

    // Rebinding same owner is idempotent
    const same = await storageMod.bindLocalOwnerAccount('usr-admin-01');
    expect(same.ok).toBe(true);

    // Rebinding a different user fails closed
    const second = await storageMod.bindLocalOwnerAccount('usr-sup-01');
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already bound/i);

    storageMod.resetLocalInstallationBindingForTests();
  });

  it('v18.2.0: blocks external HTTPS URLs in backendClient and verifies zero external map tile URLs in GIS', async () => {
    const client = await import('../lib/backendClient');
    client.setBackendBaseUrlForTests(null);
    expect(client.isOfflineOnlyRuntime()).toBe(true);
    expect(() => client.setBackendBaseUrlForTests('https://api.example.com')).toThrow(/rejected/i);
    expect(() => client.setBackendBaseUrlForTests('http://10.0.0.5:8080')).toThrow(/rejected/i);

    const mapSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'OromiaMapView.tsx'),
      'utf8'
    );
    expect(mapSrc).not.toContain('L.tileLayer(');
    expect(mapSrc).not.toMatch(/https?:\/\/.*(openstreetmap|mapbox|arcgisonline|cartocdn|google\.com\/maps)/i);
  });

  it('v18.2.0: verifies native Android backup V2 encryption format and zero cloud/HTTP Gradle dependencies', () => {
    const backupKt = fs.readFileSync(
      path.join(process.cwd(), 'app', 'src', 'main', 'java', 'com', 'example', 'BqquBackupManager.kt'),
      'utf8'
    );
    expect(backupKt).toContain('BQQU_SMART_ENCRYPTED_BACKUP_V2');
    expect(backupKt).toContain('PBKDF2WithHmacSHA256');
    expect(backupKt).toContain('AES/GCM/NoPadding');
    expect(backupKt).toContain('updateAAD(header)');

    const appGradleNoComments = fs
      .readFileSync(path.join(process.cwd(), 'app', 'build.gradle.kts'), 'utf8')
      .replace(/\/\/.*$/gm, '');
    expect(appGradleNoComments).not.toMatch(/firebase|okhttp|retrofit|play-services/i);
  });
});
