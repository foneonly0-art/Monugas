import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('leaflet', () => ({ default: {} }));

import { runPhase7WorkflowMigration } from '../../scripts/migrate_phase7_workflow';
import { createBackendApp, type BackendAppInstance } from '../../server/app';
import { runDatabaseMigrations } from '../../server/db/migrations';
import { ensurePhase3BaselineSeeded } from '../../server/db/phase3SeedAndMigration';
import { ensureDatabaseSeeded } from '../../server/db/seed';
import { ApprovalsWorkspace } from '../components/ApprovalsWorkspace';
import { GovernanceAndCommandCentre } from '../components/GovernanceAndCommandCentre';
import { createInitialSeedState } from '../data/seedData';
import type { ApiResponse, AuthLoginResult, OfflineSyncPushResult } from '../lib/apiContracts';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  CANONICAL_WORKFLOW_INVENTORY,
  INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER,
  WORKFLOW_POLICY_REGISTER,
  WORKFLOW_SOD_MATRIX,
  assertPolicyActivationAllowed,
  computeWorkflowOverdueDays,
  isExplicitTransitionValid,
} from '../lib/workflowEngine';
import type { DocumentRecord, IndicatorRecord, OperationalRecord, StrategicPlan, TaskRecord } from '../types/bqqu';

async function httpJson<T>(
  baseUrl: string,
  route: string,
  options: RequestInit & { token?: string; idempotencyKey?: string } = {}
): Promise<{ status: number; body: ApiResponse<T> }> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }
  const res = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers,
  });
  const body = (await res.json()) as ApiResponse<T>;
  return { status: res.status, body };
}

describe('BQQU SMART Phase 7 — Canonical Workflow Engine, Policy Guards, Delegations, Escalations & Immutability', () => {
  let instance: BackendAppInstance;
  let baseUrl = '';
  let tempDir = '';
  let adminToken = '';
  let supervisorToken = '';
  let daToken = '';
  let engToken = '';
  let caseToken = '';
  let hrToken = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bqqu-phase7-test-'));
    instance = createBackendApp({
      dbPath: ':memory:',
      uploadDir: path.join(tempDir, 'uploads'),
    });
    await new Promise<void>((resolve) => {
      const server = instance.app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        (instance as unknown as { _httpServer: typeof server })._httpServer = server;
        resolve();
      });
    });

    const claim = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/claim-first-run', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-admin-01', passcode: 'AdminPhase7#2026' }),
    });
    if (!claim.body.ok) {
      throw new Error('Failed to claim admin session for Phase 7 test suite.');
    }
    adminToken = claim.body.data.token;

    const issueToken = async (userId: string, passcode: string) => {
      await httpJson(baseUrl, `/api/v1/users/${userId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ passcode }),
      });
      const login = await httpJson<AuthLoginResult>(baseUrl, '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ userId, passcode }),
      });
      if (!login.body.ok) throw new Error(`Failed login for ${userId}`);
      return login.body.data.token;
    };

    supervisorToken = await issueToken('usr-supervisor-01', 'SupPhase7#2026');
    daToken = await issueToken('usr-da-01', 'DaPhase7#2026');
    engToken = await issueToken('usr-eng-01', 'EngPhase7#2026');
    caseToken = await issueToken('usr-case-01', 'CasePhase7#2026');
    hrToken = await issueToken('usr-hr-01', 'HrPhase7#2026');
  });

  afterAll(async () => {
    const httpServer = (instance as unknown as { _httpServer?: { close: (cb: () => void) => void } })._httpServer;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    instance.close();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Validates canonical workflow inventory (WF-01..WF-10), explicit transitions, policy lock, and SLA tracking without auto-approval', () => {
    expect(CANONICAL_WORKFLOW_INVENTORY).toHaveLength(10);
    expect(WORKFLOW_SOD_MATRIX).toHaveLength(7);
    expect(INSTITUTIONAL_WORKFLOW_AUTHORIZATION_REGISTER).toHaveLength(7);

    const activePol = WORKFLOW_POLICY_REGISTER.find((p) => p.id === ACTIVE_WORKFLOW_DEFINITION_ID);
    const draftV04 = WORKFLOW_POLICY_REGISTER.find((p) => p.policyCode === 'BQQU-5-TIER-DEFAULT-2026-12');
    const draftReopen = WORKFLOW_POLICY_REGISTER.find((p) => p.policyCode === 'BQQU-POST-CLOSURE-REOPEN-2026');
    expect(activePol?.isActive).toBe(true);
    expect(activePol?.autoApproveAllowed).toBe(false);
    expect(draftV04?.isActive).toBe(false);
    expect(draftV04?.status).toBe('DRAFT_NOT_ACTIVATED');
    expect(draftReopen?.isActive).toBe(false);
    expect(assertPolicyActivationAllowed().code).toBe('POLICY_ACTIVATION_BLOCKED');

    // Explicit transitions across all canonical entities
    expect(isExplicitTransitionValid('RECORD', 'DRAFT', 'SUBMITTED')).toBe(true);
    expect(isExplicitTransitionValid('RECORD', 'DRAFT', 'APPROVED')).toBe(false);
    expect(isExplicitTransitionValid('RECORD', 'RETURNED', 'SUBMITTED')).toBe(true);
    expect(isExplicitTransitionValid('RECORD', 'APPROVED', 'RETURNED')).toBe(false);
    expect(isExplicitTransitionValid('PLAN', 'DRAFT', 'APPROVED')).toBe(false);
    expect(isExplicitTransitionValid('PLAN', 'SUPERVISOR_REVIEW', 'APPROVED')).toBe(true);
    expect(isExplicitTransitionValid('TASK', 'OPEN', 'COMPLETED')).toBe(false);
    expect(isExplicitTransitionValid('TASK', 'APPROVED', 'COMPLETED')).toBe(true);
    expect(isExplicitTransitionValid('DOCUMENT', 'DRAFT', 'DISTRIBUTED')).toBe(false);
    expect(isExplicitTransitionValid('DOCUMENT', 'APPROVED', 'DISTRIBUTED')).toBe(true);
    expect(isExplicitTransitionValid('STANDARDIZED_REPORT', 'DRAFT', 'APPROVED')).toBe(false);
    expect(isExplicitTransitionValid('STANDARDIZED_REPORT', 'VERIFIED', 'APPROVED')).toBe(true);

    // SLA check computes overdue days without auto-approval
    const tenDaysAgo = Date.now() - 10 * 24 * 60 * 60 * 1000;
    const overdue = computeWorkflowOverdueDays(tenDaysAgo, 'SUBMITTED', 3);
    expect(overdue.isPendingReview).toBe(true);
    expect(overdue.isOverdue).toBe(true);
    expect(overdue.overdueDays).toBeGreaterThanOrEqual(6);
  });

  it('2. Executes Phase 7 SQLite migration (dry-run, apply, verify, rollback, re-apply) and enforces DB-level immutability & draft locks', () => {
    const db = new DatabaseSync(':memory:');
    runDatabaseMigrations(db, 5);
    ensureDatabaseSeeded(db);
    ensurePhase3BaselineSeeded(db);

    const dry = runPhase7WorkflowMigration(db, { mode: 'dry-run', dbPath: ':memory:' });
    expect(dry.schemaVersionBefore).toBe(5);
    expect(dry.appliedVersions).toEqual([6]);

    const apply = runPhase7WorkflowMigration(db, { mode: 'apply', dbPath: ':memory:' });
    expect(apply.schemaVersionAfter).toBe(6);
    expect(apply.verifiedTables).toEqual([
      'workflow_definitions',
      'workflow_delegations',
      'workflow_escalations',
    ]);
    expect(apply.verifiedTriggers).toEqual([
      'trg_approvals_immutable_delete',
      'trg_approvals_immutable_update',
      'trg_audit_events_immutable_delete',
      'trg_audit_events_immutable_update',
    ]);
    expect(apply.activePolicyId).toBe(ACTIVE_WORKFLOW_DEFINITION_ID);
    expect(apply.draftPolicyActiveFlag).toBe(0);

    // DB CHECK constraint blocks activation of draft workflow policy v0.4 and reopening draft v0.1
    expect(() =>
      db
        .prepare("UPDATE workflow_definitions SET is_active = 1 WHERE policy_code = 'BQQU-5-TIER-DEFAULT-2026-12'")
        .run()
    ).toThrow();
    expect(() =>
      db
        .prepare("UPDATE workflow_definitions SET is_active = 1 WHERE policy_code = 'BQQU-POST-CLOSURE-REOPEN-2026'")
        .run()
    ).toThrow();

    // DB Triggers enforce append-only immutability on audit_events and approvals
    db.prepare(
      `INSERT INTO audit_events (id, timestamp, user_id, user_name, role_code, action, entity_type, entity_id, confidentiality, summary)
       VALUES ('aud-trig-1', 1000, 'usr-admin-01', 'Lensa Girma', 'ADMIN', 'TEST_EVT', 'WORKFLOW', 'wf-1', 'PUBLIC_INTERNAL', 'Test')`
    ).run();
    expect(() =>
      db.prepare("UPDATE audit_events SET summary = 'Tampered' WHERE id = 'aud-trig-1'").run()
    ).toThrow(/append-only and immutable/i);
    expect(() => db.prepare("DELETE FROM audit_events WHERE id = 'aud-trig-1'").run()).toThrow(
      /cannot be deleted/i
    );

    db.prepare(
      `INSERT INTO approvals (id, entity_type, entity_id, from_status, to_status, action, actor_user_id, actor_name, actor_role, comment, created_by_user_id, created_at)
       VALUES ('apr-trig-1', 'RECORD', 'rec-1', 'SUBMITTED', 'APPROVED', 'APPROVE', 'usr-admin-01', 'Lensa Girma', 'ADMIN', 'ok', 'usr-da-01', 1000)`
    ).run();
    expect(() =>
      db.prepare("UPDATE approvals SET comment = 'Altered' WHERE id = 'apr-trig-1'").run()
    ).toThrow(/append-only and immutable/i);
    expect(() => db.prepare("DELETE FROM approvals WHERE id = 'apr-trig-1'").run()).toThrow(
      /cannot be deleted/i
    );

    // Rollback to v5 and re-apply cleanly to v6
    const rb = runPhase7WorkflowMigration(db, { mode: 'rollback', dbPath: ':memory:' });
    expect(rb.rolledBackVersions).toEqual([6]);
    expect(rb.schemaVersionAfter).toBe(5);

    const reapply = runPhase7WorkflowMigration(db, { mode: 'apply', dbPath: ':memory:' });
    expect(reapply.schemaVersionAfter).toBe(6);
    db.close();
  });

  it('3. Enforces explicit transition validation, SoD (author & submitter), justification, and optimistic concurrency via canonical workflow routes', async () => {
    const defsRes = await httpJson<{
      activeDefinitionId: string;
      policyRegister: Array<{ policyCode: string; isActive: boolean }>;
    }>(baseUrl, '/api/v1/workflows/definitions', { token: supervisorToken });
    expect(defsRes.status).toBe(200);
    if (!defsRes.body.ok) throw new Error('Expected workflow definitions');
    expect(defsRes.body.data.activeDefinitionId).toBe(ACTIVE_WORKFLOW_DEFINITION_ID);
    expect(defsRes.body.data.policyRegister.find((p) => p.policyCode === 'BQQU-5-TIER-DEFAULT-2026-12')?.isActive).toBe(false);

    // Create a fresh DRAFT operational record as DA
    const now = Date.now();
    const rec: OperationalRecord = {
      id: 'rec-wf7-01',
      module: 'M01',
      referenceCode: 'BQQU-M01-WF701',
      title: 'Adaa Field Cadastre Lot WF7',
      summary: 'Phase 7 canonical workflow verification test record.',
      status: 'DRAFT',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const createRec = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-rec-create-1',
      body: JSON.stringify(rec),
    });
    expect(createRec.status).toBe(201);

    // Invalid state jump DRAFT -> APPROVED must be rejected
    const badJump = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-bad-jump-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'APPROVED',
      }),
    });
    expect(badJump.status).toBe(400);
    expect(badJump.body.ok).toBe(false);
    if (!badJump.body.ok) expect(badJump.body.error.code).toBe('VALIDATION_ERROR');

    // Submit by DA: DRAFT -> SUBMITTED (revision 1 -> 2)
    const submitRes = await httpJson<{ status: string; revisionNumber: number }>(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-submit-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'SUBMITTED',
        expectedRevision: 1,
        comment: 'Field inspection completed.',
      }),
    });
    expect(submitRes.status).toBe(200);
    if (!submitRes.body.ok) throw new Error('Expected submit success');
    expect(submitRes.body.data.status).toBe('SUBMITTED');
    expect(submitRes.body.data.revisionNumber).toBe(2);

    // Stale expectedRevision (1 instead of 2) triggers 409 CONFLICT
    const staleRev = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-stale-rev-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'VERIFIED',
        expectedRevision: 1,
      }),
    });
    expect(staleRev.status).toBe(409);
    if (!staleRev.body.ok) expect(staleRev.body.error.code).toBe('CONFLICT');

    // DA trying to approve own submission is blocked by RBAC / SoD (403)
    const selfApprove = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-self-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'APPROVED',
      }),
    });
    expect(selfApprove.status).toBe(403);

    // Returning without >= 4 char justification is rejected with 400 VALIDATION_ERROR
    const emptyReturn = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-empty-return-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'RETURNED',
        comment: 'no',
      }),
    });
    expect(emptyReturn.status).toBe(400);

    // Supervisor returns with valid reason -> RETURNED (rev 3), DA resubmits -> SUBMITTED (rev 4), Supervisor approves -> APPROVED (rev 5)
    const retRes = await httpJson<{ status: string; revisionNumber: number }>(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-return-ok-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'RETURNED',
        expectedRevision: 2,
        comment: 'Attach GPS parcel verification coordinate note.',
      }),
    });
    expect(retRes.status).toBe(200);

    const resubRes = await httpJson<{ status: string; revisionNumber: number }>(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-resubmit-1',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: rec.id,
        nextStatus: 'SUBMITTED',
        expectedRevision: 3,
        comment: 'Resubmitted with verified plot coordinates.',
      }),
    });
    expect(resubRes.status).toBe(200);

    const approveRes = await httpJson<{ status: string; revisionNumber: number; workflowVersion: string }>(
      baseUrl,
      '/api/v1/approvals/decision',
      {
        method: 'POST',
        token: supervisorToken,
        idempotencyKey: 'wf7-approve-1',
        body: JSON.stringify({
          entityType: 'RECORD',
          entityId: rec.id,
          nextStatus: 'APPROVED',
          expectedRevision: 4,
          comment: 'Verified and approved.',
        }),
      }
    );
    expect(approveRes.status).toBe(200);
    if (!approveRes.body.ok) throw new Error('Expected approval');
    expect(approveRes.body.data.status).toBe('APPROVED');
    expect(approveRes.body.data.workflowVersion).toBe(ACTIVE_WORKFLOW_VERSION);

    // Check creator SoD when Supervisor creates an item and tries to approve it
    const supRec: OperationalRecord = {
      ...rec,
      id: 'rec-wf7-sup-own',
      referenceCode: 'BQQU-M01-SUPOWN',
      status: 'DRAFT',
      createdByUserId: 'usr-supervisor-01',
    };
    const supCreateRes = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sup-own-create',
      body: JSON.stringify(supRec),
    });
    expect(supCreateRes.status).toBe(201);
    const supSubRes = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sup-own-sub',
      body: JSON.stringify({ entityType: 'RECORD', entityId: supRec.id, nextStatus: 'SUBMITTED' }),
    });
    expect(supSubRes.status).toBe(200);
    const supSelfApprove = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sup-own-app',
      body: JSON.stringify({ entityType: 'RECORD', entityId: supRec.id, nextStatus: 'APPROVED' }),
    });
    expect(supSelfApprove.status).toBe(403);
    if (!supSelfApprove.body.ok) expect(supSelfApprove.body.error.code).toBe('SOD_VIOLATION');

    // Distinct submitter SoD: Admin created item, Supervisor submitted it, Supervisor cannot approve what Supervisor submitted!
    const adminRec: OperationalRecord = {
      ...rec,
      id: 'rec-wf7-sub-sod',
      referenceCode: 'BQQU-M01-SUBSOD',
      status: 'DRAFT',
      createdByUserId: 'usr-admin-01',
    };
    await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: adminToken,
      idempotencyKey: 'wf7-sub-sod-create',
      body: JSON.stringify(adminRec),
    });
    await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sub-sod-submit',
      body: JSON.stringify({ entityType: 'RECORD', entityId: adminRec.id, nextStatus: 'SUBMITTED' }),
    });
    const submitterSelfApprove = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sub-sod-approve',
      body: JSON.stringify({ entityType: 'RECORD', entityId: adminRec.id, nextStatus: 'APPROVED' }),
    });
    expect(submitterSelfApprove.status).toBe(403);
    if (!submitterSelfApprove.body.ok) expect(submitterSelfApprove.body.error.code).toBe('SOD_VIOLATION');
  });

  it('4. Verifies Plan, Task, Document, and Indicator workflows + enriched approvals & audit trail logs', async () => {
    const now = Date.now();
    // Plan transition: DRAFT -> DEPARTMENT_REVIEW -> SUPERVISOR_REVIEW -> APPROVED
    const plan: StrategicPlan = {
      id: 'pln-wf7-strat-1',
      planCode: 'SP-WF7-2026',
      title: 'Adaa Watershed Strategic Plan WF7',
      horizonStartYear: '2026',
      horizonEndYear: '2028',
      ethiopianHorizonLabel: 'EFY 2019–2021',
      vision: 'Resilient watershed and smallholder irrigation productivity.',
      mission: 'Expand soil conservation and irrigated cluster coverage.',
      mandateAlignment: 'Oromia Regional BQQU Directorate',
      department: 'Natural Resource Management',
      locationId: 'loc-wr-adaa',
      status: 'DRAFT',
      versionNumber: 1,
      objectives: [],
      risksAndMitigation: [],
      approvals: [],
      revisions: [],
      attachmentIds: [],
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const savePlan = await httpJson(baseUrl, '/api/v1/plans', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-plan-create',
      body: JSON.stringify({ tier: 'STRATEGIC', plan }),
    });
    expect(savePlan.status).toBe(201);

    const pStep1 = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-plan-s1',
      body: JSON.stringify({ entityType: 'PLAN', entityId: plan.id, nextStatus: 'DEPARTMENT_REVIEW' }),
    });
    expect(pStep1.status).toBe(200);

    const pStep2 = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: engToken,
      idempotencyKey: 'wf7-plan-s2',
      body: JSON.stringify({ entityType: 'PLAN', entityId: plan.id, nextStatus: 'SUPERVISOR_REVIEW' }),
    });
    expect(pStep2.status).toBe(200);

    const pStep3 = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-plan-s3',
      body: JSON.stringify({ entityType: 'PLAN', entityId: plan.id, nextStatus: 'APPROVED' }),
    });
    expect(pStep3.status).toBe(200);

    // Document workflow
    const doc: DocumentRecord = {
      id: 'doc-wf7-01',
      docCode: 'DOC-WF7-01',
      title: 'Adaa Technical Dossier WF7',
      summary: 'Technical attachment verification dossier',
      templateType: 'FIELD_REPORT',
      module: 'M01',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      confidentiality: 'PUBLIC_INTERNAL',
      status: 'DRAFT',
      content: 'Verified engineering measurements and beneficiary signatures.',
      currentVersion: 1,
      versions: [],
      attachments: [],
      recipients: [],
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const saveDoc = await httpJson(baseUrl, '/api/v1/documents', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-doc-create',
      body: JSON.stringify(doc),
    });
    expect(saveDoc.status).toBe(201);

    const subDoc = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-doc-sub',
      body: JSON.stringify({ entityType: 'DOCUMENT', entityId: doc.id, nextStatus: 'SUBMITTED' }),
    });
    expect(subDoc.status).toBe(200);

    const appDoc = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-doc-app',
      body: JSON.stringify({ entityType: 'DOCUMENT', entityId: doc.id, nextStatus: 'APPROVED' }),
    });
    expect(appDoc.status).toBe(200);

    // Indicator workflow
    const ind: IndicatorRecord = {
      id: 'ind-wf7-01',
      code: 'KPI-WF7-01',
      name: 'Adaa Registered Parcel Coverage',
      module: 'M01',
      formula: '(actual / target) * 100',
      formulaLocked: false,
      baseline: 50,
      target: 100,
      actual: 82,
      unit: 'percent',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      status: 'DRAFT',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const indSave = await httpJson(baseUrl, '/api/v1/indicators', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-ind-create',
      body: JSON.stringify(ind),
    });
    expect(indSave.status).toBe(201);
    const indSub = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-ind-sub',
      body: JSON.stringify({ entityType: 'INDICATOR', entityId: ind.id, nextStatus: 'SUBMITTED' }),
    });
    expect(indSub.status).toBe(200);
    const indApp = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-ind-app',
      body: JSON.stringify({ entityType: 'INDICATOR', entityId: ind.id, nextStatus: 'APPROVED' }),
    });
    expect(indApp.status).toBe(200);

    // Check unified approvals log contains enriched workflow metadata
    const approvalsRes = await httpJson<Array<{ entityId: string; workflowDefinitionId: string; workflowVersion: string; decision: string }>>(
      baseUrl,
      `/api/v1/approvals?entityId=${plan.id}`,
      { token: adminToken }
    );
    expect(approvalsRes.status).toBe(200);
    if (!approvalsRes.body.ok) throw new Error('Expected approvals list');
    expect(approvalsRes.body.data.length).toBeGreaterThanOrEqual(3);
    expect(approvalsRes.body.data[0].workflowDefinitionId).toBe(ACTIVE_WORKFLOW_DEFINITION_ID);
    expect(approvalsRes.body.data[0].workflowVersion).toBe(ACTIVE_WORKFLOW_VERSION);
  });

  it('5. Enforces Admin-only bounded delegations, SoD inheritance, scope bounds, M15 non-escalation, and revocation', async () => {
    // Non-admin Supervisor cannot create delegation
    const now = Date.now();
    const nonAdminDel = await httpJson(baseUrl, '/api/v1/workflows/delegations', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({
        delegatorUserId: 'usr-supervisor-01',
        delegateUserId: 'usr-eng-01',
        scopeType: 'GEOGRAPHIC',
        scopeLocationId: 'loc-wr-adaa',
        reason: 'Field supervision trip.',
        effectiveFrom: now - 60000,
        effectiveTo: now + 86400000,
      }),
    });
    expect(nonAdminDel.status).toBe(403);

    // Admin authorizes bounded delegation from Supervisor -> Engineer in Adaa Woreda
    const delRes = await httpJson<{ id: string; status: string }>(baseUrl, '/api/v1/workflows/delegations', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        delegatorUserId: 'usr-supervisor-01',
        delegateUserId: 'usr-eng-01',
        scopeType: 'GEOGRAPHIC',
        scopeLocationId: 'loc-wr-adaa',
        reason: 'Authorized acting supervisor authority for Adaa Woreda field cycle.',
        effectiveFrom: now - 60000,
        effectiveTo: now + 86400000,
      }),
    });
    expect(delRes.status).toBe(201);
    if (!delRes.body.ok) throw new Error('Expected delegation creation');
    const delegationId = delRes.body.data.id;

    // Engineer approves DA's Adaa record using bounded delegation -> approvals tracks onBehalfOfUserId
    const adaaRec: OperationalRecord = {
      id: 'rec-wf7-del-adaa',
      module: 'M01',
      referenceCode: 'BQQU-M01-DEL01',
      title: 'Delegated Adaa Approval Target',
      summary: 'Created by DA for delegated peer approval test.',
      status: 'DRAFT',
      confidentiality: 'PUBLIC_INTERNAL',
      locationId: 'loc-wr-adaa',
      reportingPeriod: '2026-Q4',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };
    const createAdaa = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-del-rec-1',
      body: JSON.stringify(adaaRec),
    });
    expect(createAdaa.status).toBe(201);
    const subAdaa = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-del-rec-sub',
      body: JSON.stringify({ entityType: 'RECORD', entityId: adaaRec.id, nextStatus: 'SUBMITTED' }),
    });
    expect(subAdaa.status).toBe(200);

    const delApprove = await httpJson<{ status: string }>(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: engToken,
      idempotencyKey: 'wf7-del-rec-app',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: adaaRec.id,
        nextStatus: 'APPROVED',
        delegationId,
        comment: 'Approved under acting delegation.',
      }),
    });
    expect(delApprove.status).toBe(200);

    const delAuditCheck = await httpJson<Array<{ delegationId?: string; onBehalfOfUserId?: string }>>(
      baseUrl,
      `/api/v1/approvals?entityId=${adaaRec.id}`,
      { token: adminToken }
    );
    expect(delAuditCheck.body.ok).toBe(true);
    if (delAuditCheck.body.ok) {
      expect(delAuditCheck.body.data.some((a) => a.delegationId === delegationId && a.onBehalfOfUserId === 'usr-supervisor-01')).toBe(true);
    }

    // Delegation SoD bypass test: Engineer CANNOT approve Supervisor's own item using Supervisor's delegation!
    const sodBypassAttempt = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: engToken,
      idempotencyKey: 'wf7-del-sod-bypass',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: 'rec-wf7-sup-own',
        nextStatus: 'APPROVED',
        delegationId,
      }),
    });
    expect(sodBypassAttempt.status).toBe(403);
    if (!sodBypassAttempt.body.ok) expect(sodBypassAttempt.body.error.code).toBe('SOD_VIOLATION');

    // Scope containment: Adaa delegation cannot approve Ambo record
    const amboRec: OperationalRecord = {
      ...adaaRec,
      id: 'rec-wf7-del-ambo',
      referenceCode: 'BQQU-M01-AMBO1',
      locationId: 'loc-wr-ambo',
      createdByUserId: 'usr-da-01',
      status: 'DRAFT',
    };
    const createAmbo = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: adminToken,
      idempotencyKey: 'wf7-ambo-create',
      body: JSON.stringify(amboRec),
    });
    expect(createAmbo.status).toBe(201);
    const subAmbo = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: adminToken,
      idempotencyKey: 'wf7-ambo-sub',
      body: JSON.stringify({ entityType: 'RECORD', entityId: amboRec.id, nextStatus: 'SUBMITTED' }),
    });
    expect(subAmbo.status).toBe(200);
    const outOfScopeDel = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: engToken,
      idempotencyKey: 'wf7-ambo-del-app',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: amboRec.id,
        nextStatus: 'APPROVED',
        delegationId,
      }),
    });
    expect(outOfScopeDel.status).toBe(403);

    // M15 Non-Escalation: even if Admin delegates to DA, DA still gets CONFIDENTIALITY_VIOLATION on M15!
    const m15Case: OperationalRecord = {
      ...adaaRec,
      id: 'rec-wf7-m15-01',
      module: 'M15',
      referenceCode: 'BQQU-M15-WF701',
      title: 'Confidential Safeguard Complaint WF7',
      summary: 'Protected M15 safeguard statement.',
      confidentiality: 'CONFIDENTIAL_M15',
      createdByUserId: 'usr-case-01',
      status: 'DRAFT',
    };
    const createM15 = await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: caseToken,
      idempotencyKey: 'wf7-m15-create',
      body: JSON.stringify(m15Case),
    });
    expect(createM15.status).toBe(201);
    const subM15 = await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: caseToken,
      idempotencyKey: 'wf7-m15-sub',
      body: JSON.stringify({ entityType: 'RECORD', entityId: m15Case.id, nextStatus: 'SUBMITTED' }),
    });
    expect(subM15.status).toBe(200);

    const daDel = await httpJson<{ id: string }>(baseUrl, '/api/v1/workflows/delegations', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        delegatorUserId: 'usr-admin-01',
        delegateUserId: 'usr-da-01',
        scopeType: 'GEOGRAPHIC',
        scopeLocationId: 'loc-wr-adaa',
        reason: 'Test confidentiality non-escalation rule.',
        effectiveFrom: now - 60000,
        effectiveTo: now + 86400000,
      }),
    });
    expect(daDel.status).toBe(201);
    if (daDel.body.ok) {
      const m15EscalationTry = await httpJson(baseUrl, '/api/v1/approvals/decision', {
        method: 'POST',
        token: daToken,
        idempotencyKey: 'wf7-m15-da-del-try',
        body: JSON.stringify({
          entityType: 'RECORD',
          entityId: m15Case.id,
          nextStatus: 'APPROVED',
          delegationId: daDel.body.data.id,
        }),
      });
      expect(m15EscalationTry.status).toBe(403);
    }

    // Revoke Supervisor -> Engineer delegation and verify it can no longer be used
    const revokeRes = await httpJson<{ status: string }>(
      baseUrl,
      `/api/v1/workflows/delegations/${delegationId}/revoke`,
      {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ reason: 'Supervisor resumed active duty.' }),
      }
    );
    expect(revokeRes.status).toBe(200);

    const recAfterRevoke: OperationalRecord = {
      ...adaaRec,
      id: 'rec-wf7-after-rev',
      referenceCode: 'BQQU-M01-REV1',
    };
    await httpJson(baseUrl, '/api/v1/records', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-rev-rec',
      body: JSON.stringify(recAfterRevoke),
    });
    await httpJson(baseUrl, '/api/v1/workflows/transition', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-rev-sub',
      body: JSON.stringify({ entityType: 'RECORD', entityId: recAfterRevoke.id, nextStatus: 'SUBMITTED' }),
    });
    const useRevoked = await httpJson(baseUrl, '/api/v1/approvals/decision', {
      method: 'POST',
      token: engToken,
      idempotencyKey: 'wf7-rev-use',
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: recAfterRevoke.id,
        nextStatus: 'APPROVED',
        delegationId,
      }),
    });
    expect(useRevoked.status).toBe(403);
  });

  it('6. Blocks unapproved draft policy activation, executes manual escalation without auto-approval, and isolates M15 notifications', async () => {
    const actTry = await httpJson(baseUrl, '/api/v1/workflow-policies/activate', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ policyId: 'BQQU-5-TIER-DEFAULT-2026-12' }),
    });
    expect(actTry.status).toBe(403);
    if (!actTry.body.ok) expect(actTry.body.error.code).toBe('POLICY_ACTIVATION_BLOCKED');

    // Non-M15 Supervisor cannot access/escalate M15 confidential safeguard cases
    const supM15Esc = await httpJson(baseUrl, '/api/v1/workflows/escalate', {
      method: 'POST',
      token: supervisorToken,
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: 'rec-wf7-m15-01',
        escalatedToRole: 'CASE_OFFICER',
        reason: 'Pending SLA exceeded for safeguard triage.',
      }),
    });
    expect(supM15Esc.status).toBe(403);
    if (!supM15Esc.body.ok) expect(supM15Esc.body.error.code).toBe('CONFIDENTIALITY_VIOLATION');

    // Authorized Case Officer manual escalation raises alert & logs escalation without changing item status or auto-approving
    const escRes = await httpJson<{
      escalation: { id: string; status: string };
      autoApproved: false;
      statusUnchanged: string;
    }>(baseUrl, '/api/v1/workflows/escalate', {
      method: 'POST',
      token: caseToken,
      body: JSON.stringify({
        entityType: 'RECORD',
        entityId: 'rec-wf7-m15-01',
        escalatedToRole: 'CASE_OFFICER',
        reason: 'Pending SLA exceeded for safeguard triage.',
      }),
    });
    expect(escRes.status).toBe(201);
    if (!escRes.body.ok) throw new Error('Expected escalation created');
    expect(escRes.body.data.autoApproved).toBe(false);
    expect(escRes.body.data.statusUnchanged).toBe('SUBMITTED');

    // Confidential M15 notifications must ONLY appear for ADMIN and CASE_OFFICER
    const adminNotifs = await httpJson<Array<{ targetEntityId?: string; confidentiality?: string }>>(
      baseUrl,
      '/api/v1/notifications',
      { token: adminToken }
    );
    const caseNotifs = await httpJson<Array<{ targetEntityId?: string }>>(baseUrl, '/api/v1/notifications', {
      token: caseToken,
    });
    const daNotifs = await httpJson<Array<{ targetEntityId?: string }>>(baseUrl, '/api/v1/notifications', {
      token: daToken,
    });
    const supNotifs = await httpJson<Array<{ targetEntityId?: string }>>(baseUrl, '/api/v1/notifications', {
      token: supervisorToken,
    });
    const hrNotifs = await httpJson<Array<{ targetEntityId?: string }>>(baseUrl, '/api/v1/notifications', {
      token: hrToken,
    });

    if (adminNotifs.body.ok) {
      expect(adminNotifs.body.data.some((n) => n.targetEntityId === 'rec-wf7-m15-01')).toBe(true);
    }
    if (caseNotifs.body.ok) {
      expect(caseNotifs.body.data.some((n) => n.targetEntityId === 'rec-wf7-m15-01')).toBe(true);
    }
    if (daNotifs.body.ok) {
      expect(daNotifs.body.data.some((n) => n.targetEntityId === 'rec-wf7-m15-01')).toBe(false);
    }
    if (supNotifs.body.ok) {
      expect(supNotifs.body.data.some((n) => n.targetEntityId === 'rec-wf7-m15-01')).toBe(false);
    }
    if (hrNotifs.body.ok) {
      expect(hrNotifs.body.data.some((n) => n.targetEntityId === 'rec-wf7-m15-01')).toBe(false);
    }
  });

  it('7. Routes offline sync TRANSITION mutations through the canonical workflow engine with revision conflict checks', async () => {
    const now = Date.now();
    const task: TaskRecord = {
      id: 'tsk-wf7-sync-1',
      title: 'Adaa Field Parcel Verification',
      description: 'Verify kebele land parcel boundaries.',
      horizon: 'WEEKLY',
      module: 'M01',
      locationId: 'loc-wr-adaa',
      assigneeUserId: 'usr-da-01',
      dueDate: '2026-12-30',
      priority: 'HIGH',
      status: 'OPEN',
      organizationUnitId: 'org-oromia-bqqu',
      createdByUserId: 'usr-da-01',
      createdAt: now,
      updatedAt: now,
    };

    const push1 = await httpJson<OfflineSyncPushResult>(baseUrl, '/api/v1/sync/push', {
      method: 'POST',
      token: daToken,
      idempotencyKey: 'wf7-sync-push-1',
      body: JSON.stringify({
        deviceId: 'test-device-wf7',
        baseServerRevision: 1,
        mutations: [
          {
            clientMutationId: 'mut-wf7-1',
            entityType: 'TASK',
            operation: 'UPSERT',
            entityId: task.id,
            payload: task,
          },
          {
            clientMutationId: 'mut-wf7-2',
            entityType: 'TASK',
            operation: 'TRANSITION',
            entityId: task.id,
            payload: { status: 'SUBMITTED', comment: 'Submitted offline from field' },
            baseVersion: 1,
          },
        ],
      }),
    });
    expect(push1.status).toBe(200);
    if (!push1.body.ok) throw new Error('Expected sync push success');
    expect(push1.body.data.appliedIds).toEqual(['mut-wf7-1', 'mut-wf7-2']);
    expect(push1.body.data.rejectedCount).toBe(0);

    // Stale baseVersion = 1 on Supervisor approval via offline sync must yield CONFLICT
    const pushStale = await httpJson<OfflineSyncPushResult>(baseUrl, '/api/v1/sync/push', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sync-push-stale',
      body: JSON.stringify({
        deviceId: 'test-device-sup',
        baseServerRevision: 1,
        mutations: [
          {
            clientMutationId: 'mut-wf7-3',
            entityType: 'TASK',
            operation: 'TRANSITION',
            entityId: task.id,
            payload: { status: 'APPROVED' },
            baseVersion: 1,
          },
        ],
      }),
    });
    expect(pushStale.status).toBe(200);
    if (pushStale.body.ok) {
      expect(pushStale.body.data.rejectedCount).toBe(1);
      expect(pushStale.body.data.conflicts[0].code).toBe('CONFLICT');
    }

    // Current baseVersion = 2 succeeds
    const pushFresh = await httpJson<OfflineSyncPushResult>(baseUrl, '/api/v1/sync/push', {
      method: 'POST',
      token: supervisorToken,
      idempotencyKey: 'wf7-sync-push-fresh',
      body: JSON.stringify({
        deviceId: 'test-device-sup',
        baseServerRevision: 1,
        mutations: [
          {
            clientMutationId: 'mut-wf7-4',
            entityType: 'TASK',
            operation: 'TRANSITION',
            entityId: task.id,
            payload: { status: 'APPROVED', comment: 'Synced offline approval.' },
            baseVersion: 2,
          },
        ],
      }),
    });
    expect(pushFresh.status).toBe(200);
    if (pushFresh.body.ok) {
      expect(pushFresh.body.data.appliedIds).toEqual(['mut-wf7-4']);
      expect(pushFresh.body.data.receipts?.[0]?.serverVersion).toBe(3);
    }
  });

  it('8. Renders upgraded ApprovalsWorkspace and GovernanceAndCommandCentre cleanly in SSR without exposing confidential data', () => {
    const seed = createInitialSeedState();
    const admin = seed.users.find((u) => u.roleCode === 'ADMIN')!;
    const da = seed.users.find((u) => u.roleCode === 'EXTENSION_OFFICER')!;
    const noop = () => {};

    const approvalsAdminHtml = renderToStaticMarkup(
      React.createElement(ApprovalsWorkspace, {
        state: seed,
        currentUser: admin,
        onNavigate: noop,
        onTransitionRecord: noop,
        onTransitionIndicator: noop,
        onSaveTask: noop,
        onSaveDocument: noop,
        onSaveStrategicPlan: noop,
        onSaveAnnualPlan: noop,
        onSaveQuarterlyPlan: noop,
        onSaveMonthlyPlan: noop,
        onSaveWeeklyPlan: noop,
        onSaveReport: noop,
        onSaveO4Report: noop,
        onSaveStandardizedReport: noop,
        onEscalateItem: noop,
      })
    );
    expect(approvalsAdminHtml).toContain('BQQU-ACTIVE-WF-SPEC-1.2');
    expect(approvalsAdminHtml).toContain('Overdue Pending SLA');
    expect(approvalsAdminHtml).toContain('Workflow Policies &amp; SoD');
    expect(approvalsAdminHtml).toContain('Inspect');

    const approvalsDaHtml = renderToStaticMarkup(
      React.createElement(ApprovalsWorkspace, {
        state: seed,
        currentUser: da,
        onNavigate: noop,
        onTransitionRecord: noop,
        onTransitionIndicator: noop,
        onSaveTask: noop,
        onSaveDocument: noop,
        onSaveStrategicPlan: noop,
        onSaveAnnualPlan: noop,
        onSaveQuarterlyPlan: noop,
        onSaveMonthlyPlan: noop,
        onSaveWeeklyPlan: noop,
        onSaveReport: noop,
        onSaveO4Report: noop,
        onSaveStandardizedReport: noop,
      })
    );
    expect(approvalsDaHtml).toContain('Read-Only Submission Tracker (Permission Enforced)');
    expect(approvalsDaHtml).not.toContain('Confidential Safeguard');

    const govConfigHtml = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'configuration',
        state: seed,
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
    expect(govConfigHtml).toContain('Institutional Configuration Centre');

    const govAuditHtml = renderToStaticMarkup(
      React.createElement(GovernanceAndCommandCentre, {
        mode: 'audit',
        state: seed,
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
    expect(govAuditHtml).toContain('Institutional Audit Trail');
  });
});
