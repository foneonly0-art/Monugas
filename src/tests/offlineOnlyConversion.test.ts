import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('leaflet', () => ({ default: {} }));

import { createInitialSeedState } from '../data/seedData';
import {
  SQLITE_RECONCILED_INSTITUTIONAL_DECISIONS,
  SQLITE_RECONCILED_ROLE_RECONCILIATION,
  SQLITE_RECONCILED_USER_ROLE_GRANTS,
} from '../data/consolidatedSqliteSeed';
import {
  fetchAuthBootstrapStatusViaBackend,
  isHttpApiAvailable,
  isOfflineOnlyRuntime,
  loginViaBackend,
  setBackendBaseUrlForTests,
} from '../lib/backendClient';
import { createPasscodeCredential, verifyPasscodeCredential } from '../lib/cryptoVault';
import {
  appendLocalEscalationRecord,
  createLocalDelegation,
  issueLocalUserRoleGrant,
  publishLocalConfigurationVersion,
  reconcileAllPendingProposedRoles,
  reconcileLocalProposedRole,
  resolveLocalInstitutionalDecision,
  revokeLocalDelegation,
  revokeLocalUserRoleGrant,
  rollbackLocalConfigurationVersion,
  validateLocalDelegationForEntity,
  verifyAllPendingLocationUnits,
  verifyOrUpdateLocalLocationUnit,
} from '../lib/localOfflineService';
import {
  canDeleteOperationalRecord,
  canMutateDocumentRecord,
  canMutateIndicatorRecord,
  canMutateOperationalRecord,
  canMutateTaskRecord,
  isReadOnlyAccount,
} from '../lib/permissions';
import { APPROVED_CANONICAL_ACTIVITIES } from '../lib/reportingEngine';
import { getSeededUnkaaRows } from '../data/standardizedWorkbookSeed';
import {
  APPROVED_DEPARTMENTS_18,
  AUTHORITATIVE_BASELINE_TOTALS,
  CONFIRMED_DUPLICATE_GROUPS_264,
  INSTITUTIONAL_DECISION_REGISTER,
  PROPOSED_ROLE_RECOMMENDED_MAPPINGS,
} from '../data/approvedBaseline/referenceRegisters';
import { validateLocationHierarchy } from '../lib/oromiaGeoValidator';
import { runCanonicalSyncCycle } from '../lib/syncEngine';
import { GovernanceAndCommandCentre } from '../components/GovernanceAndCommandCentre';
import { LocationAdministrationView } from '../components/PlanningHrLocationsReports';

describe('BQQU Smart 100% Offline-Only Conversion Verification', () => {
  afterEach(() => {
    setBackendBaseUrlForTests(null);
    vi.restoreAllMocks();
  });

  it('enforces offline-only runtime boundary with zero network fetch attempts', async () => {
    setBackendBaseUrlForTests(null);
    const fetchSpy = vi.fn(() => {
      throw new Error('Unexpected network fetch in offline-only mode');
    });
    vi.stubGlobal('fetch', fetchSpy);

    expect(isHttpApiAvailable()).toBe(false);
    expect(isOfflineOnlyRuntime()).toBe(true);

    const authStatus = await fetchAuthBootstrapStatusViaBackend();
    expect(authStatus).toBeNull();

    const loginRes = await loginViaBackend('usr-admin-01', '123456');
    expect(loginRes).toBeNull();

    const syncRes = await runCanonicalSyncCycle({ includePull: true, forceRetry: true });
    expect(syncRes.skippedReason).toBe('HTTP_UNAVAILABLE');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('preserves full institutional baseline and reference data in initial seed state', async () => {
    const seed = createInitialSeedState();

    expect(seed.locations.length).toBeGreaterThanOrEqual(149);
    expect(seed.geoJsonBoundaries.features.length).toBe(25);
    expect(seed.reportingPeriods.length).toBeGreaterThanOrEqual(15);
    expect(seed.users.filter((u) => u.active).length).toBe(7);
    expect(APPROVED_DEPARTMENTS_18.length).toBe(18);
    expect(INSTITUTIONAL_DECISION_REGISTER.length).toBe(11);
    expect(AUTHORITATIVE_BASELINE_TOTALS.departmentsCount).toBe(18);
    expect(AUTHORITATIVE_BASELINE_TOTALS.canonicalActivitiesCount).toBe(3256);
    expect(getSeededUnkaaRows().length).toBeGreaterThan(0);
    expect(APPROVED_CANONICAL_ACTIVITIES.length).toBe(3256);
    expect(CONFIRMED_DUPLICATE_GROUPS_264.length).toBe(264);

    // Local PBKDF2-SHA256 credential verification works completely offline
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const cred = await createPasscodeCredential('Oromia#2026');
    expect(cred.hash.length).toBeGreaterThan(20);
    expect(await verifyPasscodeCredential('Oromia#2026', cred.hash, cred.salt)).toBe(true);
    expect(await verifyPasscodeCredential('WrongPasscode', cred.hash, cred.salt)).toBe(false);
    expect(admin.active).toBe(true);
  });

  it('executes local configuration versioning, delegations, and escalations with RBAC & SoD enforcement', async () => {
    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const extOfficer = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const caseOfficer = seed.users.find((u) => u.roleCode === 'CASE_OFFICER')!;

    // 1. Non-admin cannot publish config snapshot
    const deniedPub = await publishLocalConfigurationVersion(seed, extOfficer, {
      config: { activeReportingPeriod: '2026-Q3' },
      effectiveFrom: '2026-07-08',
      changeReason: 'Unauthorized config edit',
    });
    expect(deniedPub.ok).toBe(false);

    // 2. Admin publishes config v+1 cleanly and can roll back to prior snapshot
    const pub1 = await publishLocalConfigurationVersion(seed, admin, {
      config: { activeReportingPeriod: '2026-Q3', minimumStockThreshold: 350 },
      effectiveFrom: '2026-07-08',
      changeReason: 'Approved Q3 institutional offline cutoff update',
    });
    expect(pub1.ok).toBe(true);
    if (!pub1.ok) return;
    expect(pub1.version.sha256Checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(pub1.nextState.config.minimumStockThreshold).toBe(350);

    const priorVersion = pub1.nextState.configurationVersions?.find(
      (v) => v.versionNumber !== pub1.version.versionNumber
    );
    expect(priorVersion).toBeDefined();

    const rb = await rollbackLocalConfigurationVersion(
      pub1.nextState,
      admin,
      priorVersion!.versionNumber,
      'Revert to baseline stock threshold policy'
    );
    expect(rb.ok).toBe(true);
    if (!rb.ok) return;
    expect(rb.restoredVersion.versionNumber).toBe(priorVersion!.versionNumber);
    expect(rb.nextState.config.minimumStockThreshold).toBe(
      priorVersion!.snapshot.organizationConfig.minimumStockThreshold
    );

    // 3. Delegation guards: SoD & confidential non-escalation
    const selfDel = createLocalDelegation(rb.nextState, admin, {
      delegatorUserId: supervisor.id,
      delegateUserId: supervisor.id,
      scopeType: 'GEOGRAPHIC',
      scopeLocationId: supervisor.assignedLocationId,
      reason: 'Invalid self delegation',
      effectiveFrom: Date.now() - 1000,
      effectiveTo: Date.now() + 86400000,
    });
    expect(selfDel.ok).toBe(false);

    const m15CrossDel = createLocalDelegation(rb.nextState, admin, {
      delegatorUserId: caseOfficer.id,
      delegateUserId: extOfficer.id,
      scopeType: 'GEOGRAPHIC',
      scopeLocationId: 'loc-reg-oromia',
      reason: 'Invalid cross-clearance M15 delegation',
      effectiveFrom: Date.now() - 1000,
      effectiveTo: Date.now() + 86400000,
    });
    expect(m15CrossDel.ok).toBe(false);

    const validDel = createLocalDelegation(rb.nextState, admin, {
      delegatorUserId: admin.id,
      delegateUserId: supervisor.id,
      scopeType: 'GEOGRAPHIC',
      scopeLocationId: 'loc-reg-oromia',
      reason: 'Annual leave acting approval authority per directive BQQU-12',
      effectiveFrom: Date.now() - 60_000,
      effectiveTo: Date.now() + 7 * 86_400_000,
    });
    expect(validDel.ok).toBe(true);
    if (!validDel.ok) return;

    // Delegate cannot approve CONFIDENTIAL_M15 without M15 clearance
    const m15Blocked = validateLocalDelegationForEntity({
      state: validDel.nextState,
      delegateUser: supervisor,
      delegationId: validDel.delegation.id,
      entityCreatedByUserId: extOfficer.id,
      entityLocationId: supervisor.assignedLocationId,
      confidentiality: 'CONFIDENTIAL_M15',
    });
    expect(m15Blocked.ok).toBe(false);

    // Delegate cannot approve own submission even under delegation (SoD)
    const ownBlocked = validateLocalDelegationForEntity({
      state: validDel.nextState,
      delegateUser: supervisor,
      delegationId: validDel.delegation.id,
      entityCreatedByUserId: supervisor.id,
      entityLocationId: supervisor.assignedLocationId,
      confidentiality: 'PUBLIC_INTERNAL',
    });
    expect(ownBlocked.ok).toBe(false);

    // Valid delegated decision check passes for peer submission
    const peerAllowed = validateLocalDelegationForEntity({
      state: validDel.nextState,
      delegateUser: supervisor,
      delegationId: validDel.delegation.id,
      entityCreatedByUserId: extOfficer.id,
      entityLocationId: supervisor.assignedLocationId,
      confidentiality: 'PUBLIC_INTERNAL',
    });
    expect(peerAllowed.ok).toBe(true);

    // Revoking delegation immediately blocks further delegated execution
    const rev = revokeLocalDelegation(
      validDel.nextState,
      admin,
      validDel.delegation.id,
      'Admin returned from duty leave'
    );
    expect(rev.ok).toBe(true);
    if (!rev.ok) return;

    const afterRevoke = validateLocalDelegationForEntity({
      state: rev.nextState,
      delegateUser: supervisor,
      delegationId: validDel.delegation.id,
      entityCreatedByUserId: extOfficer.id,
      entityLocationId: supervisor.assignedLocationId,
      confidentiality: 'PUBLIC_INTERNAL',
    });
    expect(afterRevoke.ok).toBe(false);

    // 4. Manual SLA escalation preserves audit trail without auto-approval
    const esc = appendLocalEscalationRecord(rev.nextState, supervisor, {
      entityType: 'RECORD',
      entityId: 'rec-test-sla',
      escalatedToRole: 'ADMIN',
      overdueDays: 5,
      reason: 'Exceeds 72h review window',
    });
    expect(esc.status).toBe('OPEN');
    expect(esc.overdueDays).toBe(5);
  });

  it('verifies consolidated SQLite v9 bundled APK DB asset and single-owner binding integrity', () => {
    const repoRoot = process.cwd();
    const bundledDbPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'db', 'bqqu_smart.sqlite');
    expect(fs.existsSync(bundledDbPath)).toBe(true);

    const db = new DatabaseSync(bundledDbPath);
    try {
      const integrity = db.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
      expect(integrity.integrity_check).toBe('ok');

      const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
      expect(fkViolations.length).toBe(0);

      const userVersion = db.prepare('PRAGMA user_version;').get() as { user_version: number };
      expect(userVersion.user_version).toBe(9);

      const countOf = (table: string) =>
        (db.prepare(`SELECT COUNT(*) AS cnt FROM ${table};`).get() as { cnt: number }).cnt;

      expect(countOf('activities')).toBe(4345);
      expect(countOf('canonical_activities')).toBe(3256);
      expect(countOf('activity_duplicate_groups')).toBe(264);
      expect(countOf('departments')).toBe(12);
      expect(countOf('institutional_departments')).toBe(18);
      expect(countOf('institutional_decisions')).toBe(0);
      expect(countOf('legacy_institutional_decisions_archive')).toBe(11);
      expect(countOf('org_units')).toBe(19);
      expect(countOf('fiscal_periods')).toBe(15);
      expect(countOf('locations')).toBe(7257);
      expect(countOf('location_boundaries')).toBe(25);
      expect(countOf('users')).toBe(7);
      const activeUsers = (
        db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE active = 1;').get() as { cnt: number }
      ).cnt;
      expect(activeUsers).toBe(1);
      expect(countOf('sessions')).toBe(0);
      expect(countOf('local_app_state')).toBeGreaterThanOrEqual(2);
      expect(countOf('schema_migrations')).toBe(9);

      // Singleton installation binding table exists and starts empty so each Android device binds its own UUID
      expect(countOf('local_installation_binding')).toBe(0);

      const primaryRow = db
        .prepare(
          "SELECT state_json, save_revision, checksum_sha256 FROM local_app_state WHERE state_key = 'primary';"
        )
        .get() as { state_json: string; save_revision: number; checksum_sha256: string };
      const computedSha = crypto.createHash('sha256').update(primaryRow.state_json, 'utf8').digest('hex');
      expect(primaryRow.checksum_sha256).toBe(computedSha);
      const parsedPrimary = JSON.parse(primaryRow.state_json) as {
        locations?: unknown[];
        locationsHydratedFromSqlite?: boolean;
        users?: Array<{ id: string; active: boolean }>;
      };
      expect(Array.isArray(parsedPrimary.locations)).toBe(true);
      expect(
        parsedPrimary.locations!.length === 7257 || parsedPrimary.locationsHydratedFromSqlite === true
      ).toBe(true);
      expect(Array.isArray(parsedPrimary.users)).toBe(true);
      expect(parsedPrimary.users!.length).toBe(7);
      expect(parsedPrimary.users!.filter((u) => u.active).length).toBe(1);
    } finally {
      db.close();
    }
  });

  it('verifies native Android host and SPA source code have no hidden network/server runtime dependencies', () => {
    const repoRoot = process.cwd();

    const manifest = fs.readFileSync(
      path.join(repoRoot, 'app', 'src', 'main', 'AndroidManifest.xml'),
      'utf8'
    );
    expect(manifest).toContain('android.permission.INTERNET" tools:node="remove"');
    expect(manifest).toContain('android.permission.ACCESS_NETWORK_STATE" tools:node="remove"');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');

    const appGradle = fs
      .readFileSync(path.join(repoRoot, 'app', 'build.gradle.kts'), 'utf8')
      .replace(/\/\/.*$/gm, '');
    expect(appGradle).not.toMatch(/firebase|retrofit|okhttp|google-services/i);

    const srcAppTsx = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
    expect(srcAppTsx).not.toContain('./lib/backendClient');
    expect(srcAppTsx).not.toContain('navigator.onLine');
    expect(srcAppTsx).toContain('isOnline={false}');
  });

  it('completes offline User & Role Administration: proposed role mappings, DEC-005/007/011 sign-offs, role grants, read-only guards, and SSR controls', () => {
    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const supervisor = seed.users.find((u) => u.roleCode === 'SUPERVISOR')!;
    const extOfficer = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;

    // 1. Consolidated SQLite seed & initial state preserve userRoleGrants (7), roleReconciliation (15), and institutionalDecisions (11)
    expect(SQLITE_RECONCILED_USER_ROLE_GRANTS.length).toBe(7);
    expect(SQLITE_RECONCILED_ROLE_RECONCILIATION.length).toBe(15);
    expect(SQLITE_RECONCILED_INSTITUTIONAL_DECISIONS.length).toBe(11);
    expect(seed.userRoleGrants?.length).toBe(7);
    expect(seed.roleReconciliation?.length).toBe(15);
    expect(seed.institutionalDecisions?.length).toBe(11);

    const proposedCodes = [
      'EXPERT',
      'TEAM_LEADER',
      'DEPARTMENT_HEAD',
      'PLANNING_OFFICER',
      'ME_OFFICER',
      'DIRECTORATE_HEAD',
      'AUDITOR',
      'READ_ONLY_MGMT',
    ];
    for (const code of proposedCodes) {
      expect(PROPOSED_ROLE_RECOMMENDED_MAPPINGS[code]).toBeDefined();
    }

    // 2. Individual reconciliation requires ADMIN & valid authorization reference, updates single proposed role with immutable audit entry
    const deniedSingle = reconcileLocalProposedRole(seed, extOfficer, {
      code: 'EXPERT',
      mappedRuntimeRole: 'EXTENSION_OFFICER',
      approvalStatus: 'RECONCILED_RUNTIME_MAPPED',
      authorizationNote: 'Unauthorized attempt',
    });
    expect(deniedSingle.ok).toBe(false);

    const singleOk = reconcileLocalProposedRole(seed, admin, {
      code: 'EXPERT',
      mappedRuntimeRole: 'EXTENSION_OFFICER',
      approvalStatus: 'RECONCILED_RUNTIME_MAPPED',
      authorizationNote: 'BPR-DEC-005-2026-01',
    });
    expect(singleOk.ok).toBe(true);
    if (!singleOk.ok) return;
    expect(singleOk.entry.approvalStatus).toBe('RECONCILED_RUNTIME_MAPPED');
    expect(singleOk.entry.mappedRuntimeRole).toBe('EXTENSION_OFFICER');
    expect(singleOk.entry.authorizationNote).toBe('BPR-DEC-005-2026-01');
    expect(singleOk.nextState.auditLog[0].action).toBe('ROLE_RECONCILIATION_UPDATED');

    // 3. Batch reconciliation maps all 8 PROPOSED_SOURCE rows cleanly and signs DEC-005, DEC-007, DEC-011 offline
    const batchOk = reconcileAllPendingProposedRoles(singleOk.nextState, admin, {
      authorizationNote: 'BQQU-MGT-DIR-2026-09',
      resolveDecisions: true,
    });
    expect(batchOk.ok).toBe(true);
    if (!batchOk.ok) return;
    expect(batchOk.reconciledCount).toBe(7); // EXPERT already mapped in step 2, remaining 7 mapped now

    const allProposedAfter = (batchOk.nextState.roleReconciliation || []).filter(
      (r) => r.sourceLayer === 'PROPOSED_SOURCE'
    );
    expect(allProposedAfter).toHaveLength(8);
    expect(allProposedAfter.every((r) => r.approvalStatus === 'RECONCILED_RUNTIME_MAPPED')).toBe(true);
    expect(allProposedAfter.every((r) => Boolean(r.mappedRuntimeRole))).toBe(true);

    const decsAfter = batchOk.nextState.institutionalDecisions || [];
    for (const decId of ['DEC-005', 'DEC-007', 'DEC-011']) {
      const dec = decsAfter.find((d) => d.decision_id === decId);
      expect(dec?.status).toBe('APPROVED');
      expect(dec?.approval_attachment).toBe('BQQU-MGT-DIR-2026-09');
    }

    // Individual decision toggle back & re-approve works cleanly with audit trail
    const decReopen = resolveLocalInstitutionalDecision(batchOk.nextState, admin, {
      decisionId: 'DEC-007',
      status: 'REQUIRES_INSTITUTIONAL_DECISION',
      approvalAttachment: '',
    });
    expect(decReopen.ok).toBe(true);
    if (!decReopen.ok) return;
    expect(decReopen.decision.status).toBe('REQUIRES_INSTITUTIONAL_DECISION');

    // 4. Effective-dated Role Grants: date range guard, issuance, user profile sync, and revocation
    const now = Date.now();
    const invalidGrant = issueLocalUserRoleGrant(decReopen.nextState, admin, {
      userId: supervisor.id,
      roleCode: 'SUPERVISOR',
      proposedRoleCode: 'DIRECTORATE_HEAD',
      scopeType: 'DEPARTMENT',
      scopeDepartmentId: 'D01',
      scopeLocationId: supervisor.assignedLocationId,
      effectiveFrom: now + 86_400_000,
      effectiveTo: now,
      grantReason: 'Invalid date inversion check',
    });
    expect(invalidGrant.ok).toBe(false);

    const issuedGrant = issueLocalUserRoleGrant(decReopen.nextState, admin, {
      userId: supervisor.id,
      roleCode: 'SUPERVISOR',
      proposedRoleCode: 'AUDITOR',
      scopeType: 'DEPARTMENT',
      scopeDepartmentId: 'D02',
      scopeLocationId: supervisor.assignedLocationId,
      effectiveFrom: now - 10_000,
      effectiveTo: now + 30 * 86_400_000,
      grantReason: 'Assigned internal audit oversight under DEC-005',
    });
    expect(issuedGrant.ok).toBe(true);
    if (!issuedGrant.ok) return;

    const updatedSup = issuedGrant.nextState.users.find((u) => u.id === supervisor.id)!;
    expect(updatedSup.proposedRoleCode).toBe('AUDITOR');
    expect(updatedSup.readOnlyMode).toBe(true);
    expect(updatedSup.scopeType).toBe('DEPARTMENT');
    expect(updatedSup.departmentId).toBe('D02');
    expect(isReadOnlyAccount(updatedSup)).toBe(true);

    // 5. Read-only enforcement blocks mutations for AUDITOR and READ_ONLY_MGMT accounts
    const readOnlyAuditor = {
      ...supervisor,
      proposedRoleCode: 'AUDITOR',
      readOnlyMode: true,
    };
    const readOnlyMgmt = {
      ...extOfficer,
      proposedRoleCode: 'READ_ONLY_MGMT',
      readOnlyMode: false, // Even without flag, proposedRoleCode enforces read-only
    };
    expect(isReadOnlyAccount(readOnlyAuditor)).toBe(true);
    expect(isReadOnlyAccount(readOnlyMgmt)).toBe(true);

    const sampleRecord = seed.records[0];
    expect(
      canMutateOperationalRecord(readOnlyAuditor, sampleRecord, false, sampleRecord, seed.locations, false).allowed
    ).toBe(false);
    expect(
      canDeleteOperationalRecord(readOnlyAuditor, sampleRecord, seed.locations, false).allowed
    ).toBe(false);
    expect(
      canMutateIndicatorRecord(readOnlyMgmt, seed.indicators[0], seed.locations, false).allowed
    ).toBe(false);
    expect(
      canMutateDocumentRecord(readOnlyMgmt, seed.documents[0], false, seed.documents[0], seed.locations, false).allowed
    ).toBe(false);
    expect(
      canMutateTaskRecord(readOnlyAuditor, seed.tasks[0], false, seed.tasks[0], seed.locations, false).allowed
    ).toBe(false);

    const revokedGrant = revokeLocalUserRoleGrant(
      issuedGrant.nextState,
      admin,
      issuedGrant.grant.id,
      'Quarterly audit rotation concluded'
    );
    expect(revokedGrant.ok).toBe(true);
    if (!revokedGrant.ok) return;
    expect(revokedGrant.grant.active).toBe(false);
    expect(revokedGrant.nextState.auditLog[0].action).toBe('USER_ROLE_GRANT_REVOKED');

    // 6. SSR rendering of GovernanceAndCommandCentre mode='users' exposes all completed offline User & Role Admin controls
    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'users',
        state: batchOk.nextState,
        currentUser: admin,
        onNavigate: noop,
        onSaveUser: noop,
        onUpdateConfig: noop,
        onDismissNotification: noop,
        onSnoozeNotification: noop,
        onRestoreState: noop,
        onResetFactorySeed: noop,
      })
    );
    expect(html).toContain('Role Reconciliation Register (7 Active Runtime Roles vs 8 Proposed Workflow Roles)');
    expect(html).toContain('Complete Pending Proposed Role Mappings');
    expect(html).toContain('Effective-Dated Role Grants &amp; Scope Authorizations');
    expect(html).toContain('Edit Role/Scope');
    expect(html).toContain('RECONCILED_RUNTIME_MAPPED');
  });

  it('completes the unverified Administrative Units Register: individual/batch OPDB P-code verification, hierarchy guards, and SSR controls', () => {
    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const extOfficer = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;

    // 1. Seed preserves all UNVERIFIED administrative units (East Borena Zone + provisional town admins/woredas awaiting P-codes)
    const initialReport = validateLocationHierarchy(seed.locations, seed.geoJsonBoundaries);
    expect(initialReport.unverifiedUnits).toBeGreaterThanOrEqual(17);
    const pendingCount = initialReport.unverifiedUnits;

    // 2. SSR rendering of Hierarchy Registry & Completeness & Provenance exposes verification workflows
    const noop = () => {};
    const hierarchyHtml = renderToStaticMarkup(
      React.createElement(LocationAdministrationView, {
        state: seed,
        currentUser: admin,
        initialSubTab: 'hierarchy',
        onAddLocation: noop,
        onDeleteLocation: noop,
        onUpdateLocationUnit: () => ({ ok: false as const, error: 'noop' }),
        onVerifyAllPendingLocations: () => ({ ok: false as const, error: 'noop' }),
        onCommitGeoImport: noop,
      })
    );
    expect(hierarchyHtml).toContain(`Pending Administrative Unit Verification (${pendingCount} units)`);
    expect(hierarchyHtml).toContain('Verify &amp; Reconcile All Pending Units');
    expect(hierarchyHtml).toContain('Administrative Units Register');
    expect(hierarchyHtml).toContain('Filter by verification status');
    expect(hierarchyHtml).toContain('Verify');
    expect(hierarchyHtml).toContain('Edit');

    const qualityHtml = renderToStaticMarkup(
      React.createElement(LocationAdministrationView, {
        state: seed,
        currentUser: admin,
        initialSubTab: 'quality',
        onAddLocation: noop,
        onDeleteLocation: noop,
        onUpdateLocationUnit: () => ({ ok: false as const, error: 'noop' }),
        onVerifyAllPendingLocations: () => ({ ok: false as const, error: 'noop' }),
        onCommitGeoImport: noop,
      })
    );
    expect(qualityHtml).toContain('Review &amp; Verify in Register');

    // 3. Non-admin and read-only accounts are blocked from verifying administrative units
    const nonAdminDenied = verifyOrUpdateLocalLocationUnit(seed, extOfficer, {
      locationId: 'loc-zn-east-borena',
      officialCode: 'ET0423',
      verificationStatus: 'VERIFIED',
      verificationNote: 'Unauthorized attempt',
    });
    expect(nonAdminDenied.ok).toBe(false);

    const readOnlyAdminDenied = verifyOrUpdateLocalLocationUnit(
      seed,
      { ...admin, readOnlyMode: true },
      {
        locationId: 'loc-zn-east-borena',
        officialCode: 'ET0423',
        verificationStatus: 'VERIFIED',
        verificationNote: 'Read-only attempt',
      }
    );
    expect(readOnlyAdminDenied.ok).toBe(false);

    // 4. Guards block duplicate officialCode and out-of-bounds coordinates
    const dupCodeBlocked = verifyOrUpdateLocalLocationUnit(seed, admin, {
      locationId: 'loc-zn-east-borena',
      officialCode: 'ET0407', // already East Shewa Zone
      verificationStatus: 'VERIFIED',
      verificationNote: 'OPDB-TEST-DUP',
    });
    expect(dupCodeBlocked.ok).toBe(false);

    const outOfBoundsBlocked = verifyOrUpdateLocalLocationUnit(seed, admin, {
      locationId: 'loc-zn-east-borena',
      officialCode: 'ET0423',
      latitude: 24.0,
      longitude: 50.0,
      verificationStatus: 'VERIFIED',
      verificationNote: 'OPDB-TEST-OOB',
    });
    expect(outOfBoundsBlocked.ok).toBe(false);

    // 5. Individual verification reconciles East Borena Zone cleanly with provenance & audit entry
    const singleVerify = verifyOrUpdateLocalLocationUnit(seed, admin, {
      locationId: 'loc-zn-east-borena',
      officialCode: 'ET0423',
      verificationStatus: 'VERIFIED',
      verificationNote: 'OPDB-BOUNDARY-2026-04',
    });
    expect(singleVerify.ok).toBe(true);
    if (!singleVerify.ok) return;
    expect(singleVerify.location.verificationStatus).toBe('VERIFIED');
    expect(singleVerify.location.officialCode).toBe('ET0423');
    expect(singleVerify.location.hierarchyVerified).toBe(true);
    expect(singleVerify.location.qualityWarning).toBeUndefined();
    expect(singleVerify.location.verifiedByUserId).toBe(admin.id);
    expect(singleVerify.nextState.auditLog[0].action).toBe('VERIFY_LOCATION_UNIT');

    // 6. Batch reconciliation verifies all remaining pending administrative units cleanly
    const batchVerify = verifyAllPendingLocationUnits(singleVerify.nextState, admin, {
      authorizationNote: 'OPDB-TOWNS-PCODE-2026',
    });
    expect(batchVerify.ok).toBe(true);
    if (!batchVerify.ok) return;
    expect(batchVerify.verifiedCount).toBe(pendingCount - 1);
    expect(batchVerify.nextState.auditLog[0].action).toBe('VERIFY_ALL_PENDING_LOCATIONS');

    const finalReport = validateLocationHierarchy(
      batchVerify.nextState.locations,
      batchVerify.nextState.geoJsonBoundaries
    );
    expect(finalReport.isValid).toBe(true);
    expect(finalReport.unverifiedUnits).toBe(0);
    expect(finalReport.verifiedUnits).toBe(batchVerify.nextState.locations.length);
  });
});
