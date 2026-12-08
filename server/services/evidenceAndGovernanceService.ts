import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  EvidenceAttachmentRecord,
  UnifiedApprovalRecord,
} from '../../src/lib/apiContracts.ts';
import {
  canDistributeDocumentRecord,
  canMutateDocumentRecord,
  canReadConfidential,
  getRoleProfile,
  isWithinUserScope,
} from '../../src/lib/permissions.ts';
import type {
  AuditEntry,
  ConfidentialityTier,
  DocumentRecord,
  ModuleCode,
  NotificationAlert,
  RoleCode,
  UserAccount,
  WorkflowNotificationEventType,
} from '../../src/types/bqqu';
import {
  ACTIVE_WORKFLOW_DEFINITION_ID,
  ACTIVE_WORKFLOW_VERSION,
  buildEscalationNotificationPayload,
  buildWorkflowNotificationPayload,
  classifyWorkflowActionName,
  type WorkflowNotificationParams,
} from '../../src/lib/workflowEngine.ts';
import {
  DEFAULT_UPLOAD_DIR,
  bumpServerRevision,
  resolveConfinedPath,
  runInTransaction,
} from '../db/database.ts';
import {
  assertEntityScope,
  assertLocationScope,
  isEntityWithinScope,
  loadLocationsForScope,
  loadOrgUnitParentMap,
} from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';

export interface WorkflowExecutionContext {
  delegationId?: string;
  onBehalfOfUserId?: string;
  onBehalfOfUserName?: string;
  scopeType?: string;
  effectiveActor?: UserAccount;
  periodOverrideReason?: string;
  requestId?: string;
  idempotencyKey?: string;
}

export function appendAuditEvent(
  db: DatabaseSync,
  entry: {
    userId: string;
    userName: string;
    roleCode: RoleCode;
    action: string;
    entityType: string;
    entityId: string;
    confidentiality: ConfidentialityTier;
    summary: string;
    previousState?: string;
    newState?: string;
    revisionNumber?: number;
    decision?: string;
    justification?: string;
    workflowDefinitionId?: string;
    workflowVersion?: string;
    requestId?: string;
    idempotencyKey?: string;
  }
): AuditEntry {
  const id = `aud-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const timestamp = Date.now();
  db.prepare(
    `INSERT INTO audit_events (
      id, timestamp, user_id, user_name, role_code, action, entity_type, entity_id,
      confidentiality, summary, previous_state, new_state, revision_number,
      decision, justification, workflow_definition_id, workflow_version,
      request_id, idempotency_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    timestamp,
    entry.userId,
    entry.userName,
    entry.roleCode,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.confidentiality,
    entry.summary,
    entry.previousState ?? null,
    entry.newState ?? null,
    entry.revisionNumber ?? null,
    entry.decision ?? null,
    entry.justification ?? null,
    entry.workflowDefinitionId ?? null,
    entry.workflowVersion ?? null,
    entry.requestId ?? null,
    entry.idempotencyKey ?? null
  );
  return {
    id,
    timestamp,
    userId: entry.userId,
    userName: entry.userName,
    roleCode: entry.roleCode,
    action: entry.action,
    entityType: entry.entityType as AuditEntry['entityType'],
    entityId: entry.entityId,
    confidentiality: entry.confidentiality,
    summary: entry.summary,
    ...(entry.previousState !== undefined ? { previousState: entry.previousState } : {}),
    ...(entry.newState !== undefined ? { newState: entry.newState } : {}),
    ...(entry.revisionNumber !== undefined ? { revisionNumber: entry.revisionNumber } : {}),
    ...(entry.decision !== undefined ? { decision: entry.decision } : {}),
    ...(entry.justification !== undefined ? { justification: entry.justification } : {}),
    ...(entry.workflowDefinitionId !== undefined ? { workflowDefinitionId: entry.workflowDefinitionId } : {}),
    ...(entry.workflowVersion !== undefined ? { workflowVersion: entry.workflowVersion } : {}),
  };
}

export function listAuditEvents(
  db: DatabaseSync,
  caller: UserAccount,
  limit = 100
): AuditEntry[] {
  const profile = getRoleProfile(caller.roleCode);
  if (!profile.canViewAudit) {
    throw new AppError(403, 'FORBIDDEN', `Role ${profile.label} is not authorized to inspect the audit log.`);
  }
  const safeLimit = Math.max(1, Math.min(500, limit));
  const rows = db
    .prepare(
      `SELECT id, timestamp, user_id, user_name, role_code, action, entity_type, entity_id,
              confidentiality, summary, previous_state, new_state, revision_number,
              decision, justification, workflow_definition_id, workflow_version
       FROM audit_events
       ORDER BY timestamp DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<Record<string, unknown>>;

  return rows
    .filter((r) => canReadConfidential(caller, r.confidentiality as ConfidentialityTier))
    .map((r) => ({
      id: String(r.id),
      timestamp: Number(r.timestamp),
      userId: String(r.user_id),
      userName: String(r.user_name),
      roleCode: r.role_code as RoleCode,
      action: String(r.action),
      entityType: r.entity_type as AuditEntry['entityType'],
      entityId: String(r.entity_id),
      confidentiality: r.confidentiality as ConfidentialityTier,
      summary: String(r.summary),
      ...(r.previous_state ? { previousState: String(r.previous_state) } : {}),
      ...(r.new_state ? { newState: String(r.new_state) } : {}),
      ...(typeof r.revision_number === 'number' ? { revisionNumber: r.revision_number } : {}),
      ...(r.decision ? { decision: String(r.decision) } : {}),
      ...(r.justification ? { justification: String(r.justification) } : {}),
      ...(r.workflow_definition_id ? { workflowDefinitionId: String(r.workflow_definition_id) } : {}),
      ...(r.workflow_version ? { workflowVersion: String(r.workflow_version) } : {}),
    }));
}

export function insertNotificationAlert(db: DatabaseSync, alert: NotificationAlert): void {
  db.prepare(
    `INSERT OR IGNORE INTO notifications (
      id, title, message, severity, category, target_route, target_entity_id,
      required_roles_json, dismissed, snoozed_until, created_at,
      event_type, actor_user_id, workflow_version, confidentiality
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    alert.id,
    alert.title,
    alert.message,
    alert.severity,
    alert.category,
    alert.targetRoute ?? null,
    alert.targetEntityId ?? null,
    JSON.stringify(alert.requiredRoles || []),
    alert.dismissed ? 1 : 0,
    alert.snoozedUntil ?? null,
    alert.createdAt,
    alert.eventType ?? 'ALERT',
    alert.actorUserId ?? null,
    alert.workflowVersion ?? null,
    alert.confidentiality ?? 'PUBLIC_INTERNAL'
  );
}

export function emitWorkflowNotification(
  db: DatabaseSync,
  params: WorkflowNotificationParams
): NotificationAlert | null {
  const payload = buildWorkflowNotificationPayload(params);
  if (!payload) return null;
  insertNotificationAlert(db, payload);
  return payload;
}

export function emitEscalationNotification(
  db: DatabaseSync,
  input: Parameters<typeof buildEscalationNotificationPayload>[0]
): NotificationAlert {
  const payload = buildEscalationNotificationPayload(input);
  insertNotificationAlert(db, payload);
  return payload;
}

export function listNotificationsForUser(db: DatabaseSync, caller: UserAccount): NotificationAlert[] {
  const rows = db
    .prepare(
      `SELECT id, title, message, severity, category, target_route, target_entity_id,
              required_roles_json, dismissed, snoozed_until, created_at,
              event_type, actor_user_id, workflow_version, confidentiality
       FROM notifications
       ORDER BY created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const profile = getRoleProfile(caller.roleCode);
  return rows
    .map((r) => {
      const reqRoles = JSON.parse(String(r.required_roles_json || '[]')) as RoleCode[];
      const conf = (r.confidentiality as ConfidentialityTier | null) || 'PUBLIC_INTERNAL';
      return {
        id: String(r.id),
        title: String(r.title),
        message: String(r.message),
        severity: r.severity as NotificationAlert['severity'],
        category: r.category as NotificationAlert['category'],
        eventType: (r.event_type as WorkflowNotificationEventType | null) ?? undefined,
        targetRoute: (r.target_route as NotificationAlert['targetRoute']) ?? undefined,
        targetEntityId: (r.target_entity_id as string | null) ?? undefined,
        requiredRoles: reqRoles.length > 0 ? reqRoles : undefined,
        confidentiality: conf,
        actorUserId: (r.actor_user_id as string | null) ?? undefined,
        workflowVersion: (r.workflow_version as string | null) ?? undefined,
        dismissed: Number(r.dismissed) === 1,
        snoozedUntil: typeof r.snoozed_until === 'number' ? r.snoozed_until : undefined,
        createdAt: Number(r.created_at),
      };
    })
    .filter((n) => {
      if (n.requiredRoles && !n.requiredRoles.includes(caller.roleCode)) return false;
      if (n.confidentiality && !canReadConfidential(caller, n.confidentiality)) return false;
      if (n.targetRoute === 'm15' && !profile.canAccessM15Confidential) return false;
      if (n.targetRoute === 'hr' && !profile.canAccessHrPii) return false;
      return true;
    });
}

export function updateNotificationState(
  db: DatabaseSync,
  caller: UserAccount,
  notificationId: string,
  patch: { dismissed?: boolean; snoozedUntil?: number | null }
): NotificationAlert {
  const existing = db.prepare('SELECT id FROM notifications WHERE id = ?').get(notificationId) as
    | { id: string }
    | undefined;
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', `Notification "${notificationId}" not found.`);
  }
  db.prepare('UPDATE notifications SET dismissed = COALESCE(?, dismissed), snoozed_until = ? WHERE id = ?').run(
    patch.dismissed === undefined ? null : patch.dismissed ? 1 : 0,
    patch.snoozedUntil === undefined ? null : patch.snoozedUntil,
    notificationId
  );
  const found = listNotificationsForUser(db, caller).find((n) => n.id === notificationId);
  if (!found) {
    throw new AppError(403, 'FORBIDDEN', 'Notification is outside your role permissions.');
  }
  return found;
}

// ---------- Evidence & Attachment Ownership Service (SVC-10) ----------

export function computeSha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function mapAttachmentRow(r: Record<string, unknown>): EvidenceAttachmentRecord {
  return {
    id: String(r.id),
    entityType: r.entity_type as EvidenceAttachmentRecord['entityType'],
    entityId: String(r.entity_id),
    module: (r.module as ModuleCode | 'ALL') || 'ALL',
    locationId: String(r.location_id),
    fileName: String(r.file_name),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    sha256Checksum: String(r.sha256_checksum),
    confidentiality: r.confidentiality as ConfidentialityTier,
    source: r.source as EvidenceAttachmentRecord['source'],
    versionNumber: Number(r.version_number),
    verifiedIntegrity: Number(r.verified_integrity) === 1,
    uploadedByUserId: String(r.uploaded_by_user_id),
    uploadedAt: Number(r.uploaded_at),
  };
}

export function listAttachments(
  db: DatabaseSync,
  caller: UserAccount,
  filter?: { entityType?: string; entityId?: string }
): EvidenceAttachmentRecord[] {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const sql =
    filter?.entityType && filter?.entityId
      ? `SELECT * FROM evidence_attachments WHERE deleted_at IS NULL AND entity_type = ? AND entity_id = ? ORDER BY uploaded_at DESC`
      : `SELECT * FROM evidence_attachments WHERE deleted_at IS NULL ORDER BY uploaded_at DESC`;
  const rows = (
    filter?.entityType && filter?.entityId
      ? db.prepare(sql).all(filter.entityType, filter.entityId)
      : db.prepare(sql).all()
  ) as Array<Record<string, unknown>>;

  return rows
    .filter((r) => {
      const conf = r.confidentiality as ConfidentialityTier;
      const mod = String(r.module);
      if (!canReadConfidential(caller, conf)) return false;
      if (mod === 'M15' && !getRoleProfile(caller.roleCode).canAccessM15Confidential) return false;
      return isWithinUserScope(caller, String(r.location_id), locations, enforceStrictLocationScope);
    })
    .map(mapAttachmentRow);
}

export function uploadEvidenceAttachment(
  db: DatabaseSync,
  caller: UserAccount,
  input: {
    id?: string;
    entityType: EvidenceAttachmentRecord['entityType'];
    entityId: string;
    module?: ModuleCode | 'ALL';
    locationId: string;
    fileName: string;
    mimeType: string;
    contentDataUrl: string;
    expectedChecksum?: string;
    confidentiality?: ConfidentialityTier;
    source?: EvidenceAttachmentRecord['source'];
  },
  uploadDir: string = DEFAULT_UPLOAD_DIR
): EvidenceAttachmentRecord {
  if (!input.fileName?.trim() || !input.contentDataUrl || !input.entityId?.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'fileName, entityId, and contentDataUrl are required.');
  }

  const mod = input.module || 'ALL';
  const conf: ConfidentialityTier =
    mod === 'M15' ? 'CONFIDENTIAL_M15' : input.confidentiality || 'PUBLIC_INTERNAL';

  if (!canReadConfidential(caller, conf) || (mod === 'M15' && !getRoleProfile(caller.roleCode).canAccessM15Confidential)) {
    throw new AppError(403, 'CONFIDENTIALITY_VIOLATION', 'Insufficient confidentiality clearance for this attachment.');
  }
  assertLocationScope(db, caller, input.locationId);

  const computedChecksum = computeSha256Hex(input.contentDataUrl);
  let rawBytesChecksum: string | null = null;
  const b64Idx = input.contentDataUrl.indexOf(';base64,');
  if (b64Idx !== -1) {
    const rawBuf = Buffer.from(input.contentDataUrl.slice(b64Idx + 8), 'base64');
    rawBytesChecksum = crypto.createHash('sha256').update(rawBuf).digest('hex');
  }
  if (
    input.expectedChecksum &&
    input.expectedChecksum !== computedChecksum &&
    input.expectedChecksum !== rawBytesChecksum
  ) {
    throw new AppError(
      400,
      'CHECKSUM_MISMATCH',
      `Uploaded attachment checksum mismatch for "${input.fileName}".`
    );
  }

  const id = input.id?.trim() || `att-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  // Deduplicate repeated offline attachment sync attempts cleanly without creating duplicate rows/versions
  const existingById = db
    .prepare('SELECT * FROM evidence_attachments WHERE id = ? AND deleted_at IS NULL')
    .get(id) as Record<string, unknown> | undefined;
  if (existingById) {
    if (String(existingById.sha256_checksum) === computedChecksum) {
      return mapAttachmentRow(existingById);
    }
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      `Attachment ID "${id}" already exists with a different SHA-256 checksum.`
    );
  }

  const existingByChecksum = db
    .prepare(
      `SELECT * FROM evidence_attachments
       WHERE entity_type = ? AND entity_id = ? AND sha256_checksum = ? AND deleted_at IS NULL
       LIMIT 1`
    )
    .get(input.entityType, input.entityId, computedChecksum) as Record<string, unknown> | undefined;
  if (existingByChecksum) {
    return mapAttachmentRow(existingByChecksum);
  }

  const sizeBytes = Buffer.byteLength(input.contentDataUrl, 'utf8');
  const safeFileKey = `${id.replace(/[^a-zA-Z0-9_-]/g, '_')}-${computedChecksum.slice(0, 12)}.b64`;

  fs.mkdirSync(path.resolve(uploadDir), { recursive: true });
  const diskPath = resolveConfinedPath(uploadDir, safeFileKey);
  fs.writeFileSync(diskPath, input.contentDataUrl, 'utf8');

  const existingMax = db
    .prepare(
      `SELECT COALESCE(MAX(version_number), 0) AS ver FROM evidence_attachments
       WHERE entity_type = ? AND entity_id = ? AND file_name = ?`
    )
    .get(input.entityType, input.entityId, input.fileName.trim()) as { ver: number };

  const versionNumber = existingMax.ver + 1;
  const uploadedAt = Date.now();

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO evidence_attachments (
        id, entity_type, entity_id, module, location_id, file_name, mime_type, size_bytes,
        sha256_checksum, confidentiality, source, version_number, storage_key, verified_integrity,
        uploaded_by_user_id, uploaded_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`
    ).run(
      id,
      input.entityType,
      input.entityId,
      mod,
      input.locationId,
      input.fileName.trim(),
      input.mimeType || 'application/octet-stream',
      sizeBytes,
      computedChecksum,
      conf,
      input.source || 'UPLOAD',
      versionNumber,
      safeFileKey,
      caller.id,
      uploadedAt
    );

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'ATTACHMENT_UPLOADED',
      entityType: 'DOCUMENT',
      entityId: id,
      confidentiality: conf,
      summary: `Uploaded "${input.fileName.trim()}" (${sizeBytes} bytes, sha256:${computedChecksum.slice(0, 12)}) linked to ${input.entityType}:${input.entityId}.`,
    });
    bumpServerRevision(db);
  });

  const saved = db.prepare('SELECT * FROM evidence_attachments WHERE id = ?').get(id) as Record<string, unknown>;
  return mapAttachmentRow(saved);
}

function assertAttachmentReadable(
  db: DatabaseSync,
  caller: UserAccount,
  attachmentId: string
): Record<string, unknown> {
  const row = db
    .prepare('SELECT * FROM evidence_attachments WHERE id = ? AND deleted_at IS NULL')
    .get(attachmentId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', `Attachment "${attachmentId}" not found.`);
  }
  const conf = row.confidentiality as ConfidentialityTier;
  const mod = String(row.module);
  if (!canReadConfidential(caller, conf) || (mod === 'M15' && !getRoleProfile(caller.roleCode).canAccessM15Confidential)) {
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'ATTACHMENT_DOWNLOAD_DENIED',
      entityType: 'DOCUMENT',
      entityId: attachmentId,
      confidentiality: conf,
      summary: `Denied attachment access to ${attachmentId} (${conf}) for role ${caller.roleCode}.`,
    });
    throw new AppError(403, 'CONFIDENTIALITY_VIOLATION', 'Confidentiality clearance denied for this attachment.');
  }
  assertLocationScope(db, caller, String(row.location_id));
  return row;
}

export function getAttachmentMetadata(
  db: DatabaseSync,
  caller: UserAccount,
  attachmentId: string
): EvidenceAttachmentRecord {
  return mapAttachmentRow(assertAttachmentReadable(db, caller, attachmentId));
}

export function getAuthorizedAttachmentContent(
  db: DatabaseSync,
  caller: UserAccount,
  attachmentId: string,
  uploadDir: string = DEFAULT_UPLOAD_DIR
): { meta: EvidenceAttachmentRecord; contentDataUrl: string } {
  const row = assertAttachmentReadable(db, caller, attachmentId);
  const meta = mapAttachmentRow(row);
  const diskPath = resolveConfinedPath(uploadDir, String(row.storage_key));
  if (!fs.existsSync(diskPath)) {
    throw new AppError(404, 'NOT_FOUND', 'Attachment binary blob missing from confined storage.');
  }
  const contentDataUrl = fs.readFileSync(diskPath, 'utf8');
  const actualHash = computeSha256Hex(contentDataUrl);
  if (actualHash !== meta.sha256Checksum) {
    throw new AppError(500, 'CHECKSUM_MISMATCH', 'Stored attachment failed SHA-256 integrity verification.');
  }
  return { meta, contentDataUrl };
}

export function verifyAttachmentChecksum(
  db: DatabaseSync,
  caller: UserAccount,
  attachmentId: string,
  uploadDir: string = DEFAULT_UPLOAD_DIR
): { id: string; verified: boolean; expectedChecksum: string; actualChecksum: string } {
  const row = assertAttachmentReadable(db, caller, attachmentId);
  const diskPath = resolveConfinedPath(uploadDir, String(row.storage_key));
  const content = fs.existsSync(diskPath) ? fs.readFileSync(diskPath, 'utf8') : '';
  const actualChecksum = computeSha256Hex(content);
  const expectedChecksum = String(row.sha256_checksum);
  const verified = fs.existsSync(diskPath) && actualChecksum === expectedChecksum;

  db.prepare('UPDATE evidence_attachments SET verified_integrity = ? WHERE id = ?').run(
    verified ? 1 : 0,
    attachmentId
  );
  appendAuditEvent(db, {
    userId: caller.id,
    userName: caller.name,
    roleCode: caller.roleCode,
    action: 'ATTACHMENT_VERIFIED',
    entityType: 'DOCUMENT',
    entityId: attachmentId,
    confidentiality: row.confidentiality as ConfidentialityTier,
    summary: `Verified attachment ${attachmentId} integrity: ${verified ? 'PASS' : 'MISMATCH'}.`,
  });

  return { id: attachmentId, verified, expectedChecksum, actualChecksum };
}

// ---------- Controlled Documents & Approvals (SVC-11) ----------

export function listDocuments(db: DatabaseSync, caller: UserAccount): DocumentRecord[] {
  const scopeCtx = {
    ...loadLocationsForScope(db),
    orgUnitParentMap: loadOrgUnitParentMap(db),
  };
  const rows = db
    .prepare(
      'SELECT id, payload_json, confidentiality, module, location_id, organization_unit_id, created_by_user_id FROM documents ORDER BY updated_at DESC'
    )
    .all() as Array<{
    id: string;
    payload_json: string;
    confidentiality: ConfidentialityTier;
    module: string;
    location_id: string;
    organization_unit_id: string;
    created_by_user_id: string;
  }>;

  return rows
    .filter((r) => {
      if (!canReadConfidential(caller, r.confidentiality)) return false;
      if (r.module === 'M15' && !getRoleProfile(caller.roleCode).canAccessM15Confidential) return false;
      const parsed = JSON.parse(r.payload_json) as DocumentRecord & { departmentId?: string; orgUnitId?: string };
      return isEntityWithinScope(
        db,
        caller,
        {
          locationId: r.location_id,
          organizationUnitId: r.organization_unit_id,
          departmentId: parsed.departmentId,
          orgUnitId: parsed.orgUnitId ?? parsed.departmentId,
          createdByUserId: r.created_by_user_id,
          entityId: r.id,
        },
        scopeCtx
      );
    })
    .map((r) => JSON.parse(r.payload_json) as DocumentRecord);
}

export function upsertDocument(
  db: DatabaseSync,
  caller: UserAccount,
  doc: DocumentRecord & { departmentId?: string; orgUnitId?: string },
  requestId?: string,
  idempotencyKey?: string,
  workflowCtx?: WorkflowExecutionContext
): DocumentRecord {
  const { locations, enforceStrictLocationScope } = loadLocationsForScope(db);
  const permActor = workflowCtx?.effectiveActor ?? caller;
  const normalized: DocumentRecord & { departmentId?: string; orgUnitId?: string } =
    doc.module === 'M15' ? { ...doc, confidentiality: 'CONFIDENTIAL_M15' } : doc;

  const existingRow = db.prepare('SELECT payload_json FROM documents WHERE id = ?').get(normalized.id) as
    | { payload_json: string }
    | undefined;
  const existing = existingRow
    ? (JSON.parse(existingRow.payload_json) as DocumentRecord & { departmentId?: string; orgUnitId?: string })
    : undefined;
  const isNew = !existing;

  const guard = canMutateDocumentRecord(
    permActor,
    normalized,
    isNew,
    existing,
    locations,
    enforceStrictLocationScope
  );
  if (!guard.allowed) {
    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: 'PERMISSION_DENIED_DOCUMENT',
      entityType: 'DOCUMENT',
      entityId: normalized.id,
      confidentiality: normalized.confidentiality,
      summary: guard.reason || 'Document mutation denied.',
      requestId,
      idempotencyKey,
    });
    const code = guard.reason?.includes('Segregation of Duties')
      ? 'SOD_VIOLATION'
      : guard.reason?.includes('Geographic')
        ? 'SCOPE_VIOLATION'
        : guard.reason?.includes('Confidentiality')
          ? 'CONFIDENTIALITY_VIOLATION'
          : 'FORBIDDEN';
    throw new AppError(403, code, guard.reason || 'Document operation denied.');
  }

  assertEntityScope(db, permActor, {
    locationId: normalized.locationId,
    organizationUnitId: normalized.organizationUnitId || permActor.organizationUnitId,
    departmentId: normalized.departmentId ?? existing?.departmentId ?? permActor.departmentId ?? null,
    orgUnitId: normalized.orgUnitId ?? existing?.orgUnitId ?? permActor.orgUnitId ?? null,
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    entityId: normalized.id,
  });

  if (existing && existing.status === 'DISTRIBUTED' && normalized.status === 'DISTRIBUTED') {
    const distGuard = canDistributeDocumentRecord(permActor, existing, locations, enforceStrictLocationScope);
    if (!distGuard.allowed) {
      throw new AppError(403, 'FORBIDDEN', distGuard.reason || 'Distribution denied.');
    }
  }

  const now = Date.now();
  const nextVer = isNew ? normalized.currentVersion || 1 : (existing?.currentVersion || 1) + 1;
  const storedDoc: DocumentRecord = {
    ...normalized,
    currentVersion: nextVer,
    createdByUserId: existing ? existing.createdByUserId : caller.id,
    updatedAt: now,
    createdAt: existing ? existing.createdAt : normalized.createdAt || now,
  };

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO documents (
        id, doc_code, title, summary, template_type, module, location_id, reporting_period,
        confidentiality, status, content, linked_record_id, encrypted_payload, current_version,
        payload_json, organization_unit_id, created_by_user_id, approved_by_user_id, return_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, summary = excluded.summary, status = excluded.status,
        content = excluded.content, current_version = excluded.current_version,
        payload_json = excluded.payload_json, approved_by_user_id = excluded.approved_by_user_id,
        return_reason = excluded.return_reason, updated_at = excluded.updated_at`
    ).run(
      storedDoc.id,
      storedDoc.docCode,
      storedDoc.title,
      storedDoc.summary,
      storedDoc.templateType,
      storedDoc.module,
      storedDoc.locationId,
      storedDoc.reportingPeriod,
      storedDoc.confidentiality,
      storedDoc.status,
      storedDoc.content,
      storedDoc.linkedRecordId ?? null,
      storedDoc.encryptedPayload ?? null,
      storedDoc.currentVersion,
      JSON.stringify(storedDoc),
      storedDoc.organizationUnitId || caller.organizationUnitId,
      storedDoc.createdByUserId,
      storedDoc.approvedByUserId ?? null,
      storedDoc.returnReason ?? null,
      storedDoc.createdAt,
      storedDoc.updatedAt
    );

    db.prepare(
      `INSERT OR IGNORE INTO document_versions (
        id, doc_id, version_number, saved_by_user_id, change_note, title, summary, content, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `${storedDoc.id}-v${storedDoc.currentVersion}`,
      storedDoc.id,
      storedDoc.currentVersion,
      caller.id,
      isNew ? 'Initial document creation' : 'Document update/transition',
      storedDoc.title,
      storedDoc.summary,
      storedDoc.content,
      now
    );

    const prevStatus = existing ? existing.status : 'NEW';
    const decisionName = existing && existing.status !== storedDoc.status
      ? classifyWorkflowActionName(existing.status, storedDoc.status)
      : isNew
        ? 'CREATE'
        : 'UPDATE';

    if (existing && existing.status !== storedDoc.status) {
      recordUnifiedApproval(db, {
        entityType: 'DOCUMENT',
        entityId: storedDoc.id,
        entityRevision: storedDoc.currentVersion,
        fromStatus: existing.status,
        toStatus: storedDoc.status,
        action: storedDoc.status,
        decision: decisionName,
        justification: storedDoc.returnReason || '',
        workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
        workflowVersion: ACTIVE_WORKFLOW_VERSION,
        onBehalfOfUserId: workflowCtx?.onBehalfOfUserId ?? null,
        delegationId: workflowCtx?.delegationId ?? null,
        scopeType: workflowCtx?.scopeType ?? caller.scopeType ?? null,
        actorUserId: caller.id,
        actorName: caller.name,
        actorRole: caller.roleCode,
        comment: storedDoc.returnReason || `Document ${existing.status} -> ${storedDoc.status}`,
        createdByUserId: storedDoc.createdByUserId,
      });

      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: 'DOCUMENT',
        entityId: storedDoc.id,
        entityCode: storedDoc.docCode,
        entityTitle: storedDoc.title,
        module: storedDoc.module,
        confidentiality: storedDoc.confidentiality,
        fromStatus: existing.status,
        toStatus: storedDoc.status,
        comment: storedDoc.returnReason,
        targetRoute: 'documents',
      });
    } else if (isNew && storedDoc.status === 'SUBMITTED') {
      emitWorkflowNotification(db, {
        actor: caller,
        entityKind: 'DOCUMENT',
        entityId: storedDoc.id,
        entityCode: storedDoc.docCode,
        entityTitle: storedDoc.title,
        module: storedDoc.module,
        confidentiality: storedDoc.confidentiality,
        fromStatus: 'DRAFT',
        toStatus: 'SUBMITTED',
        targetRoute: 'documents',
      });
    }

    appendAuditEvent(db, {
      userId: caller.id,
      userName: caller.name,
      roleCode: caller.roleCode,
      action: isNew ? 'DOCUMENT_CREATED' : existing && existing.status !== storedDoc.status ? `DOCUMENT_TRANSITION_${storedDoc.status}` : 'DOCUMENT_UPDATED',
      entityType: 'DOCUMENT',
      entityId: storedDoc.id,
      confidentiality: storedDoc.confidentiality,
      summary: `${isNew ? 'Created' : 'Updated'} document ${storedDoc.docCode} (v${storedDoc.currentVersion}, status=${storedDoc.status})${workflowCtx?.delegationId ? ` [delegated via ${workflowCtx.delegationId} for ${workflowCtx.onBehalfOfUserName || workflowCtx.onBehalfOfUserId}]` : ''}.`,
      previousState: prevStatus,
      newState: storedDoc.status,
      revisionNumber: storedDoc.currentVersion,
      decision: decisionName,
      justification: storedDoc.returnReason,
      workflowDefinitionId: ACTIVE_WORKFLOW_DEFINITION_ID,
      workflowVersion: ACTIVE_WORKFLOW_VERSION,
      requestId: requestId ?? workflowCtx?.requestId,
      idempotencyKey: idempotencyKey ?? workflowCtx?.idempotencyKey,
    });
    bumpServerRevision(db);
  });

  return storedDoc;
}

export function recordUnifiedApproval(
  db: DatabaseSync,
  input: Omit<UnifiedApprovalRecord, 'id' | 'createdAt'>
): UnifiedApprovalRecord {
  const id = `apr-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = Date.now();
  const decision = input.decision || classifyWorkflowActionName(input.fromStatus, input.toStatus);
  const entityRevision = input.entityRevision ?? 1;
  const workflowDefinitionId = input.workflowDefinitionId || ACTIVE_WORKFLOW_DEFINITION_ID;
  const workflowVersion = input.workflowVersion || ACTIVE_WORKFLOW_VERSION;
  const justification = input.justification ?? '';
  db.prepare(
    `INSERT INTO approvals (
      id, entity_type, entity_id, entity_revision, from_status, to_status, action,
      decision, justification, workflow_definition_id, workflow_version,
      on_behalf_of_user_id, delegation_id, scope_type,
      actor_user_id, actor_name, actor_role, comment, created_by_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.entityType,
    input.entityId,
    entityRevision,
    input.fromStatus,
    input.toStatus,
    input.action,
    decision,
    justification,
    workflowDefinitionId,
    workflowVersion,
    input.onBehalfOfUserId ?? null,
    input.delegationId ?? null,
    input.scopeType ?? null,
    input.actorUserId,
    input.actorName,
    input.actorRole,
    input.comment,
    input.createdByUserId,
    createdAt
  );
  return {
    id,
    ...input,
    entityRevision,
    decision,
    justification,
    workflowDefinitionId,
    workflowVersion,
    createdAt,
  };
}

export function listUnifiedApprovals(
  db: DatabaseSync,
  caller: UserAccount,
  filter?: { entityType?: string; entityId?: string }
): UnifiedApprovalRecord[] {
  const sql =
    filter?.entityType && filter?.entityId
      ? 'SELECT * FROM approvals WHERE entity_type = ? AND entity_id = ? ORDER BY created_at DESC'
      : 'SELECT * FROM approvals ORDER BY created_at DESC LIMIT 200';
  const rows = (
    filter?.entityType && filter?.entityId
      ? db.prepare(sql).all(filter.entityType, filter.entityId)
      : db.prepare(sql).all()
  ) as Array<Record<string, unknown>>;

  const profile = getRoleProfile(caller.roleCode);
  const canM15 = profile.canAccessM15Confidential;
  const canHr = profile.canAccessHrPii;

  const isEntityConfidentialAllowed = (entityType: string, entityId: string): boolean => {
    if (!canM15 && entityId.toLowerCase().includes('m15')) return false;
    if (entityType === 'RECORD') {
      const rec = db.prepare('SELECT confidentiality, module FROM implementation_records WHERE id = ?').get(entityId) as
        | { confidentiality: ConfidentialityTier; module: string }
        | undefined;
      if (rec) {
        if (!canReadConfidential(caller, rec.confidentiality)) return false;
        if (rec.module === 'M15' && !canM15) return false;
      }
    } else if (entityType === 'DOCUMENT') {
      const doc = db.prepare('SELECT confidentiality, module FROM documents WHERE id = ?').get(entityId) as
        | { confidentiality: ConfidentialityTier; module: string }
        | undefined;
      if (doc) {
        if (!canReadConfidential(caller, doc.confidentiality)) return false;
        if (doc.module === 'M15' && !canM15) return false;
      }
    } else if (!canHr && entityId.toLowerCase().includes('-hr-')) {
      return false;
    }
    return true;
  };

  return rows
    .filter((r) => isEntityConfidentialAllowed(String(r.entity_type), String(r.entity_id)))
    .map((r) => ({
      id: String(r.id),
      entityType: r.entity_type as UnifiedApprovalRecord['entityType'],
      entityId: String(r.entity_id),
      entityRevision: typeof r.entity_revision === 'number' ? r.entity_revision : 1,
      fromStatus: String(r.from_status),
      toStatus: String(r.to_status),
      action: String(r.action),
      decision: (r.decision as string | null) ?? undefined,
      justification: (r.justification as string | null) ?? undefined,
      workflowDefinitionId: (r.workflow_definition_id as string | null) ?? undefined,
      workflowVersion: (r.workflow_version as string | null) ?? undefined,
      onBehalfOfUserId: (r.on_behalf_of_user_id as string | null) ?? null,
      delegationId: (r.delegation_id as string | null) ?? null,
      scopeType: (r.scope_type as string | null) ?? null,
      actorUserId: String(r.actor_user_id),
      actorName: String(r.actor_name),
      actorRole: r.actor_role as RoleCode,
      comment: String(r.comment),
      createdByUserId: String(r.created_by_user_id),
      createdAt: Number(r.created_at),
    }));
}
