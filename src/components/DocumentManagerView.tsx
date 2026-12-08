import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Camera,
  CheckCircle2,
  Clipboard,
  Copy,
  Download,
  Eye,
  FilePlus2,
  History,
  Paperclip,
  Printer,
  QrCode,
  RotateCcw,
  Send,
  Share2,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  CentralAppState,
  ConfidentialityTier,
  DocumentAttachmentMeta,
  DocumentDistributionRecord,
  DocumentRecord,
  DocumentStatus,
  DocumentTemplateType,
  ModuleCode,
  RoleCode,
  SaveOperationResult,
  UserAccount,
} from '../types/bqqu';
import {
  canReadConfidential,
  canVerifyOrApproveEntity,
  filterReadableDocuments,
  getRoleProfile,
} from '../lib/permissions';
import {
  MODULE_METADATA,
  cloneDocumentForDuplicate,
  escapeHtml,
  triggerBinaryDownload,
  triggerFileDownload,
  validateDocumentRecord,
} from '../lib/validation';
import { dispatchInstitutionalPrint } from '../lib/planningReportingEngine';
import {
  deleteAttachmentBlob,
  loadAttachmentBlob,
  saveAttachmentBlob,
} from '../lib/offlineStorage';
import { CascadingLocationSelector } from './CascadingLocationSelector';
import { CameraScannerModal, QrCodePreview } from './QrComponents';
import {
  Button,
  Card,
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  FilterToolbar,
  FormField,
  InlineAlert,
  PageHeader,
  StandardInput,
  StandardSelect,
  StandardTabs,
  StandardTextarea,
  StatusBadge,
} from './ui';

interface DocumentManagerViewProps {
  state: CentralAppState;
  currentUser: UserAccount;
  initialMode?: string;
  onSaveDocument: (doc: DocumentRecord, isNew: boolean) => Promise<SaveOperationResult> | void;
  onDeleteDocument: (docId: string) => Promise<SaveOperationResult> | void;
  onDistributeDocument: (doc: DocumentRecord, dist: DocumentDistributionRecord) => Promise<SaveOperationResult> | void;
  onAttachmentSaved?: (doc: DocumentRecord, meta: DocumentAttachmentMeta) => Promise<SaveOperationResult> | void;
}

const TEMPLATES: Record<DocumentTemplateType, { label: string; scaffold: string }> = {
  FIELD_REPORT: {
    label: 'Field Operations Report',
    scaffold: '1. FIELD OBSERVATIONS\n2. FARMER ADVISORY ISSUED\n3. NEXT STEPS & FOLLOW-UP',
  },
  IPC_MEMO: {
    label: 'Construction IPC Memo',
    scaffold: '1. SCHEME & CONTRACTOR\n2. VERIFIED MILESTONE %\n3. CERTIFIED PAYMENT AMOUNT (ETB)',
  },
  ME_BRIEF: {
    label: 'M&E Verification Brief',
    scaffold: '1. INDICATOR SUMMARY\n2. VARIANCE EXPLANATION\n3. EVIDENCE VERIFICATION',
  },
  STOCK_DISPATCH: {
    label: 'Warehouse Stock Dispatch',
    scaffold: '1. SKU & LOT DETAILS\n2. ORIGIN & DESTINATION WAREHOUSE\n3. STOREKEEPER SIGN-OFF',
  },
  WUA_MINUTES: {
    label: 'WUA Meeting Minutes',
    scaffold: '1. ATTENDANCE & QUORUM\n2. FEE RECOVERY & MAINTENANCE DECISIONS\n3. ACTION OWNERS',
  },
  TRAINING_DOSSIER: {
    label: 'Training & Adoption Dossier',
    scaffold: '1. CURRICULUM & DEMONSTRATION\n2. GENDER-DISAGGREGATED ATTENDANCE\n3. ADOPTION CHECK',
  },
  GRIEVANCE_CASE: {
    label: 'Confidential Safeguard Case (M15)',
    scaffold: 'CONFIDENTIAL INTAKE & INVESTIGATION LOG\n1. ISSUE CATEGORY\n2. FACT-FINDING\n3. RESOLUTION PLAN',
  },
  HR_DIRECTIVE: {
    label: 'Confidential HR Directive',
    scaffold: 'CONFIDENTIAL HUMAN RESOURCE DIRECTIVE\n1. DEPLOYMENT / ACTION\n2. DUTY STATION\n3. EFFECTIVE DATE',
  },
};

export const DocumentManagerView: React.FC<DocumentManagerViewProps> = ({
  state,
  currentUser,
  initialMode,
  onSaveDocument,
  onDeleteDocument,
  onDistributeDocument,
  onAttachmentSaved,
}) => {
  const roleProfile = getRoleProfile(currentUser.roleCode);
  const locMap = useMemo(() => new Map(state.locations.map((l) => [l.id, l])), [state.locations]);

  const readableDocs = useMemo(
    () =>
      filterReadableDocuments(
        currentUser,
        state.documents,
        state.locations,
        state.config.enforceStrictLocationScope
      ),
    [currentUser, state.documents, state.locations, state.config.enforceStrictLocationScope]
  );

  const readableDistributions = useMemo(
    () =>
      state.documentDistributions.filter((d) =>
        canReadConfidential(currentUser, d.docConfidentiality)
      ),
    [state.documentDistributions, currentUser]
  );

  const [subTab, setSubTab] = useState<'register' | 'editor' | 'preview' | 'diff' | 'distributions'>(
    initialMode === 'create' ? 'editor' : 'register'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [confFilter, setConfFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'title_asc' | 'code_asc'>('newest');
  const [selectedId, setSelectedId] = useState<string>(readableDocs[0]?.id || '');

  const [errors, setErrors] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [clipboardBuffer, setClipboardBuffer] = useState<string>('');
  const [changeNote, setChangeNote] = useState<string>('Updated content offline');
  const [returnReason, setReturnReason] = useState<string>('');
  const [recipientInput, setRecipientInput] = useState<string>('');
  const [distChannel, setDistChannel] = useState<DocumentDistributionRecord['channel']>('LOCAL_DISPATCH_LOG');
  const [cameraMode, setCameraMode] = useState<'photo_capture' | 'qr_scan' | null>(null);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);

  // Diff comparison state
  const [diffV1, setDiffV1] = useState<number>(1);
  const [diffV2, setDiffV2] = useState<number>(2);

  useEffect(() => {
    if (initialMode === 'create') {
      setSubTab('editor');
    }
  }, [initialMode]);

  const buildEmptyDoc = (): DocumentRecord => {
    const now = Date.now();
    return {
      id: `doc-${now}`,
      docCode: `BQQU-DOC-${String(now).slice(-5)}`,
      title: '',
      summary: '',
      templateType: 'FIELD_REPORT',
      module: 'M02',
      locationId: currentUser.assignedLocationId || 'loc-oromia',
      reportingPeriod: state.config.activeReportingPeriod || '2026-Q4',
      confidentiality: 'PUBLIC_INTERNAL',
      status: 'DRAFT',
      content: TEMPLATES.FIELD_REPORT.scaffold,
      currentVersion: 1,
      versions: [
        {
          versionNumber: 1,
          savedAt: now,
          savedByUserId: currentUser.id,
          changeNote: 'Initial draft',
          title: '',
          summary: '',
          content: TEMPLATES.FIELD_REPORT.scaffold,
        },
      ],
      attachments: [],
      recipients: [],
      organizationUnitId: state.config.organizationUnitId,
      createdByUserId: currentUser.id,
      createdAt: now,
      updatedAt: now,
    };
  };

  const [draft, setDraft] = useState<DocumentRecord>(buildEmptyDoc);

  const filteredDocs = useMemo(() => {
    return readableDocs
      .filter((d) => (statusFilter === 'ALL' ? true : d.status === statusFilter))
      .filter((d) => (confFilter === 'ALL' ? true : d.confidentiality === confFilter))
      .filter((d) => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        return (
          d.title.toLowerCase().includes(q) ||
          d.docCode.toLowerCase().includes(q) ||
          d.summary.toLowerCase().includes(q) ||
          d.content.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'oldest') return a.updatedAt - b.updatedAt;
        if (sortBy === 'title_asc') return a.title.localeCompare(b.title);
        if (sortBy === 'code_asc') return a.docCode.localeCompare(b.docCode);
        return b.updatedAt - a.updatedAt;
      });
  }, [readableDocs, statusFilter, confFilter, searchQuery, sortBy]);

  const activeDoc = useMemo(
    () => readableDocs.find((d) => d.id === selectedId) || filteredDocs[0] || null,
    [readableDocs, filteredDocs, selectedId]
  );

  const notify = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 4500);
  };

  const handleSave = async (targetStatus: DocumentStatus, asNewVersion = false) => {
    const now = Date.now();
    const nextVersion = asNewVersion ? draft.currentVersion + 1 : draft.currentVersion;
    const updatedVersions = asNewVersion
      ? [
          ...draft.versions,
          {
            versionNumber: nextVersion,
            savedAt: now,
            savedByUserId: currentUser.id,
            changeNote: changeNote || `Saved version v${nextVersion}`,
            title: draft.title,
            summary: draft.summary,
            content: draft.content,
          },
        ]
      : draft.versions.map((v) =>
          v.versionNumber === draft.currentVersion
            ? { ...v, title: draft.title, summary: draft.summary, content: draft.content, savedAt: now }
            : v
        );

    const candidate: DocumentRecord = {
      ...draft,
      status: targetStatus,
      currentVersion: nextVersion,
      versions: updatedVersions,
      qrPayload: JSON.stringify({
        sys: 'BQQU_DOC',
        code: draft.docCode,
        v: nextVersion,
        status: targetStatus,
      }),
      updatedAt: now,
    };

    const validation = validateDocumentRecord(candidate);
    setErrors(validation.errors);
    if (!validation.valid) return;

    const isNew = !state.documents.some((d) => d.id === candidate.id);
    const saveRes = await onSaveDocument(candidate, isNew);
    if (saveRes && saveRes.ok === false) {
      setErrors([saveRes.error || 'Offline persistence failed. Document draft preserved.']);
      return;
    }
    setSelectedId(candidate.id);
    setDraft(candidate);
    setSubTab('register');
    notify(
      asNewVersion
        ? `Saved ${candidate.docCode} as Version v${nextVersion} locally.`
        : `Saved ${candidate.docCode} (${targetStatus}) locally.`
    );
  };

  const handleTransitionStatus = async (doc: DocumentRecord, nextStatus: DocumentStatus) => {
    if (nextStatus === 'APPROVED' || nextStatus === 'REJECTED' || nextStatus === 'RETURNED') {
      const check = canVerifyOrApproveEntity(
        currentUser,
        doc,
        nextStatus === 'APPROVED' ? 'APPROVE' : 'REJECT'
      );
      if (!check.allowed) {
        setErrors([check.reason || 'Action not permitted.']);
        return;
      }
    }
    const updated: DocumentRecord = {
      ...doc,
      status: nextStatus,
      approvedByUserId: nextStatus === 'APPROVED' ? currentUser.id : doc.approvedByUserId,
      returnReason: nextStatus === 'RETURNED' || nextStatus === 'REJECTED' ? returnReason || 'Revision requested.' : doc.returnReason,
      updatedAt: Date.now(),
    };
    const res = await onSaveDocument(updated, false);
    if (res && res.ok === false) {
      setErrors([res.error || 'Offline persistence failed. Transition was not saved.']);
      return;
    }
    setErrors([]);
    notify(`Document ${doc.docCode} transitioned to ${nextStatus}.`);
  };

  const handleDuplicate = async (doc: DocumentRecord) => {
    const copy = cloneDocumentForDuplicate(doc, currentUser.id);
    const res = await onSaveDocument(copy, true);
    if (res && res.ok === false) {
      setErrors([res.error || 'Offline persistence failed. Duplicate copy was not saved.']);
      return;
    }
    setSelectedId(copy.id);
    notify(`Duplicated ${doc.docCode} as ${copy.docCode} (Draft).`);
  };

  const handleCopyBody = async (doc: DocumentRecord) => {
    setClipboardBuffer(doc.content);
    try {
      await navigator.clipboard?.writeText(doc.content);
    } catch {
      // Offline clipboard fallback via internal buffer
    }
    notify(`Copied ${doc.docCode} body to clipboard buffer.`);
  };

  const handlePasteIntoDraft = async () => {
    let text = clipboardBuffer;
    try {
      const sysText = await navigator.clipboard?.readText();
      if (sysText) text = sysText;
    } catch {
      // Use internal buffer
    }
    if (!text) {
      setErrors(['Clipboard buffer is empty. Copy a document body first.']);
      return;
    }
    setDraft((d) => ({ ...d, content: `${d.content}\n\n${text}`.trim() }));
    notify('Pasted content into document editor.');
  };

  const handleUploadAttachment = async (file: File) => {
    if (draft.attachments.length >= 15) {
      setErrors(['Maximum 15 attachments per document reached.']);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrors(['Attachment exceeds 5 MB offline limit.']);
      return;
    }
    const prevDraft = draft;
    const attId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read local file.'));
        reader.readAsDataURL(file);
      });
      const confidential =
        draft.confidentiality === 'CONFIDENTIAL_M15' || draft.confidentiality === 'CONFIDENTIAL_HR';
      const { checksum } = await saveAttachmentBlob({
        id: attId,
        docId: draft.id,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        dataUrl,
        confidential,
      });
      const meta: DocumentAttachmentMeta = {
        id: attId,
        docId: draft.id,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        checksum,
        confidential,
        source: 'UPLOAD',
        addedAt: Date.now(),
        addedByUserId: currentUser.id,
      };
      const updated = { ...draft, attachments: [...draft.attachments, meta], updatedAt: Date.now() };
      if (state.documents.some((d) => d.id === draft.id)) {
        const docSave = await onSaveDocument(updated, false);
        if (docSave && docSave.ok === false) {
          await deleteAttachmentBlob(attId).catch(() => {});
          setDraft(prevDraft);
          setErrors([docSave.error || 'Failed to persist attachment metadata to document.']);
          return;
        }
      }
      if (onAttachmentSaved) {
        const attRes = await onAttachmentSaved(updated, meta);
        if (attRes && attRes.ok === false) {
          await deleteAttachmentBlob(attId).catch(() => {});
          setDraft(prevDraft);
          setErrors([attRes.error || 'Failed to queue attachment persistently for offline sync.']);
          return;
        }
      }
      setDraft(updated);
      setErrors([]);
      notify(`Attached ${file.name} (${confidential ? 'Encrypted Vault' : 'IndexedDB Local'}).`);
    } catch (err) {
      await deleteAttachmentBlob(attId).catch(() => {});
      setDraft(prevDraft);
      setErrors([err instanceof Error ? err.message : 'Attachment persistence failed.']);
    }
  };

  const handleCameraPhotoAttach = async (dataUrl: string, fileName: string) => {
    const prevDraft = draft;
    const attId = `att-cam-${Date.now()}`;
    try {
      const confidential =
        draft.confidentiality === 'CONFIDENTIAL_M15' || draft.confidentiality === 'CONFIDENTIAL_HR';
      const { checksum } = await saveAttachmentBlob({
        id: attId,
        docId: draft.id,
        fileName,
        mimeType: 'image/jpeg',
        sizeBytes: Math.round((dataUrl.length * 3) / 4),
        dataUrl,
        confidential,
      });
      const meta: DocumentAttachmentMeta = {
        id: attId,
        docId: draft.id,
        fileName,
        mimeType: 'image/jpeg',
        sizeBytes: Math.round((dataUrl.length * 3) / 4),
        checksum,
        confidential,
        source: 'CAMERA_CAPTURE',
        addedAt: Date.now(),
        addedByUserId: currentUser.id,
      };
      const updated = {
        ...draft,
        attachments: [...draft.attachments, meta],
        updatedAt: Date.now(),
      };
      if (state.documents.some((d) => d.id === draft.id)) {
        const docSave = await onSaveDocument(updated, false);
        if (docSave && docSave.ok === false) {
          await deleteAttachmentBlob(attId).catch(() => {});
          setDraft(prevDraft);
          setErrors([docSave.error || 'Failed to persist camera attachment to document.']);
          return;
        }
      }
      if (onAttachmentSaved) {
        const attRes = await onAttachmentSaved(updated, meta);
        if (attRes && attRes.ok === false) {
          await deleteAttachmentBlob(attId).catch(() => {});
          setDraft(prevDraft);
          setErrors([attRes.error || 'Failed to queue camera attachment for offline sync.']);
          return;
        }
      }
      setDraft(updated);
      setErrors([]);
      notify(`Camera capture ${fileName} attached locally.`);
    } catch (err) {
      await deleteAttachmentBlob(attId).catch(() => {});
      setDraft(prevDraft);
      setErrors([err instanceof Error ? err.message : 'Camera attachment persistence failed.']);
    }
  };

  const handleDetach = async (attId: string) => {
    const prevDraft = draft;
    const updated = {
      ...draft,
      attachments: draft.attachments.filter((a) => a.id !== attId),
    };
    if (state.documents.some((d) => d.id === draft.id)) {
      const docSave = await onSaveDocument(updated, false);
      if (docSave && docSave.ok === false) {
        setDraft(prevDraft);
        setErrors([docSave.error || 'Failed to persist attachment removal.']);
        return;
      }
    }
    try {
      await deleteAttachmentBlob(attId);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : 'Failed to delete local attachment binary.']);
      return;
    }
    setDraft(updated);
    notify('Attachment removed from local storage.');
  };

  const handleDownloadAttachment = async (att: DocumentAttachmentMeta) => {
    try {
      const dataUrl = await loadAttachmentBlob(att.id, att.checksum);
      if (!dataUrl) {
        setErrors(['Attachment binary not found in local attachment store.']);
        return;
      }
      triggerBinaryDownload(att.fileName, dataUrl, att.mimeType);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : 'Attachment verification failed.']);
    }
  };

  const handleDistribute = (doc: DocumentRecord) => {
    if (!roleProfile.canDistributeDocs) {
      setErrors(['Your role is not authorized to distribute documents.']);
      return;
    }
    const recipients = recipientInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const finalRecipients = recipients.length > 0 ? recipients : doc.recipients;
    if (finalRecipients.length === 0) {
      setErrors(['Specify at least one recipient before recording local distribution.']);
      return;
    }
    const dist: DocumentDistributionRecord = {
      id: `dist-${Date.now()}`,
      docId: doc.id,
      docCode: doc.docCode,
      docTitle: doc.title,
      docConfidentiality: doc.confidentiality,
      recipientNames: finalRecipients,
      recipientRoleCodes: [currentUser.roleCode] as RoleCode[],
      channel: distChannel,
      note:
        distChannel === 'LOCAL_DISPATCH_LOG'
          ? 'Local offline dispatch record logged (not transmitted over internet).'
          : `Prepared via ${distChannel}.`,
      dispatchedByUserId: currentUser.id,
      dispatchedAt: Date.now(),
    };
    onDistributeDocument({ ...doc, recipients: finalRecipients, status: 'DISTRIBUTED', updatedAt: Date.now() }, dist);
    setRecipientInput('');
    notify(`Recorded local distribution (${distChannel}) for ${doc.docCode}.`);
  };

  const handleShare = async (doc: DocumentRecord) => {
    const shareText = `${doc.docCode}: ${doc.title}\n\n${doc.summary}\n\n${doc.content}`;
    const rnWebView = (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } })
      .ReactNativeWebView;
    if (rnWebView && typeof rnWebView.postMessage === 'function') {
      rnWebView.postMessage(
        JSON.stringify({
          type: 'BQQU_SHARE_FILE',
          title: doc.title,
          fileName: `${doc.docCode}.txt`,
          content: shareText,
        })
      );
      notify(`Dispatched ${doc.docCode} to Android native share sheet.`);
      return;
    }
    if (navigator.share) {
      try {
        await navigator.share({ title: doc.title, text: shareText });
        notify(`Shared ${doc.docCode} via native device share sheet.`);
        return;
      } catch {
        // User cancelled or unsupported
      }
    }
    triggerFileDownload(`${doc.docCode}.txt`, shareText);
    notify(`Offline share fallback: downloaded ${doc.docCode}.txt for manual handoff.`);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(String(reader.result || '')) as Partial<DocumentRecord>;
        if (!imported.title || !imported.content) {
          setErrors(['Invalid document JSON: missing title or content.']);
          return;
        }
        const now = Date.now();
        const doc: DocumentRecord = {
          ...buildEmptyDoc(),
          ...imported,
          id: `doc-imp-${now}`,
          docCode: (imported.docCode || `IMP-${String(now).slice(-5)}`).slice(0, 48),
          status: 'DRAFT',
          createdByUserId: currentUser.id,
          createdAt: now,
          updatedAt: now,
        };
        onSaveDocument(doc, true);
        setSelectedId(doc.id);
        notify(`Imported document ${doc.docCode} as DRAFT.`);
      } catch {
        setErrors(['Failed to parse imported JSON document.']);
      }
    };
    reader.readAsText(file);
  };

  const diffLines = useMemo(() => {
    if (!activeDoc) return [];
    const verA = activeDoc.versions.find((v) => v.versionNumber === diffV1) || activeDoc.versions[0];
    const verB =
      activeDoc.versions.find((v) => v.versionNumber === diffV2) ||
      activeDoc.versions[activeDoc.versions.length - 1];
    if (!verA || !verB) return [];
    const linesA = verA.content.split('\n');
    const linesB = verB.content.split('\n');
    const max = Math.max(linesA.length, linesB.length);
    const out: Array<{ idx: number; a: string; b: string; changed: boolean }> = [];
    for (let i = 0; i < max; i += 1) {
      const a = linesA[i] ?? '';
      const b = linesB[i] ?? '';
      out.push({ idx: i + 1, a, b, changed: a !== b });
    }
    return out;
  }, [activeDoc, diffV1, diffV2]);

  const docTabs = [
    { id: 'register' as const, label: 'Register', count: filteredDocs.length },
    { id: 'editor' as const, label: 'New', icon: <FilePlus2 className="h-3.5 w-3.5" /> },
    ...(activeDoc
      ? [
          { id: 'preview' as const, label: 'Preview', icon: <Eye className="h-3.5 w-3.5" /> },
          { id: 'diff' as const, label: 'Versions', icon: <History className="h-3.5 w-3.5" /> },
        ]
      : []),
    { id: 'distributions' as const, label: 'Dispatch Log', count: readableDistributions.length },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="no-print">
        <PageHeader
          eyebrow="DOCUMENT REPOSITORY & DOSSIERS"
          title="Document Control & Official Dossiers"
          subtitle="Offline authoring, version history, line diff, encrypted attachments, QR integrity & controlled local dispatch."
          actions={
            <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" /> Import JSON
              <input type="file" accept=".json,application/json" onChange={handleImportJson} className="hidden" />
            </label>
          }
          meta={
            <StandardTabs
              tabs={docTabs}
              activeTab={subTab}
              onChange={(nextTab) => {
                if (nextTab === 'editor' && subTab !== 'editor') {
                  setDraft(buildEmptyDoc());
                  setErrors([]);
                }
                if (nextTab === 'diff' && activeDoc) {
                  setDiffV1(activeDoc.versions[0]?.versionNumber || 1);
                  setDiffV2(activeDoc.currentVersion);
                }
                setSubTab(nextTab);
              }}
              ariaLabel="Document control tabs"
            />
          }
        />
      </div>

      {feedback && (
        <div className="no-print">
          <InlineAlert tone="success" title="Document Action Completed">
            {feedback}
          </InlineAlert>
        </div>
      )}
      {errors.length > 0 && (
        <div className="no-print">
          <InlineAlert tone="danger" title="Validation Error">
            <ul className="list-disc pl-4 space-y-0.5">
              {errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </InlineAlert>
        </div>
      )}

      {/* REGISTER VIEW */}
      {subTab === 'register' && (
        <div className="space-y-4">
          <FilterToolbar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search document code, title or content..."
          >
            <StandardSelect
              aria-label="Filter documents by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-auto min-w-[140px]"
            >
              <option value="ALL">All Statuses</option>
              <option value="DRAFT">DRAFT</option>
              <option value="SAVED">SAVED</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="UNDER_REVIEW">UNDER_REVIEW</option>
              <option value="APPROVED">APPROVED</option>
              <option value="RETURNED">RETURNED</option>
              <option value="DISTRIBUTED">DISTRIBUTED</option>
              <option value="ARCHIVED">ARCHIVED</option>
            </StandardSelect>
            <StandardSelect
              aria-label="Filter documents by confidentiality tier"
              value={confFilter}
              onChange={(e) => setConfFilter(e.target.value)}
              className="w-auto min-w-[165px]"
            >
              <option value="ALL">All Confidentiality</option>
              <option value="PUBLIC_INTERNAL">PUBLIC_INTERNAL</option>
              <option value="RESTRICTED_OPERATIONAL">RESTRICTED_OPERATIONAL</option>
              {roleProfile.canAccessHrPii && <option value="CONFIDENTIAL_HR">CONFIDENTIAL_HR</option>}
              {roleProfile.canAccessM15Confidential && <option value="CONFIDENTIAL_M15">CONFIDENTIAL_M15</option>}
            </StandardSelect>
            <StandardSelect
              aria-label="Sort documents"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="w-auto min-w-[140px]"
            >
              <option value="newest">Sort: Newest</option>
              <option value="oldest">Sort: Oldest</option>
              <option value="title_asc">Sort: Title A–Z</option>
              <option value="code_asc">Sort: Code A–Z</option>
            </StandardSelect>
            <Button
              type="button"
              variant="outline"
              size="sm"
              icon={<QrCode className="h-3.5 w-3.5" />}
              onClick={() => setCameraMode('qr_scan')}
            >
              Scan Doc QR
            </Button>
          </FilterToolbar>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <DataTableContainer
                title="Controlled Document Register"
                subtitle={`${filteredDocs.length} dossier(s) visible`}
              >
                {filteredDocs.length === 0 ? (
                  <EmptyState
                    title="No matching documents"
                    description="Adjust your filters or create a new offline document dossier."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Code</th>
                          <th className="px-4 py-2.5 font-semibold">Title</th>
                          <th className="px-4 py-2.5 font-semibold">Tier</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredDocs.map((doc) => (
                          <tr
                            key={doc.id}
                            onClick={() => setSelectedId(doc.id)}
                            className={`cursor-pointer transition-colors ${
                              activeDoc?.id === doc.id ? 'bg-slate-100' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-4 py-2.5 font-mono text-[11px] font-semibold text-[#0F2942] whitespace-nowrap">
                              {doc.docCode}
                            </td>
                            <td className="px-4 py-2.5 font-medium text-slate-900">
                              {doc.title}
                              <div className="text-[11px] text-slate-500">
                                v{doc.currentVersion} · {doc.attachments.length} files
                              </div>
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                              <StatusBadge status={doc.confidentiality} size="sm" />
                            </td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <StatusBadge status={doc.status} size="sm" />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </DataTableContainer>
            </div>

            <Card padding="md" className="lg:col-span-6">
              {activeDoc ? (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#15803D]">
                        <span className="font-bold">{activeDoc.docCode}</span>
                        <span>· v{activeDoc.currentVersion}</span>
                        <StatusBadge status={activeDoc.status} size="sm" />
                      </div>
                      <h2 className="mt-1 text-base font-bold text-[#0F2942]">{activeDoc.title}</h2>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">{activeDoc.summary}</p>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                    <div>
                      <span className="text-slate-500">Location:</span>{' '}
                      <strong className="text-slate-800">{locMap.get(activeDoc.locationId)?.name || activeDoc.locationId}</strong>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-slate-500">Confidentiality:</span>
                      <StatusBadge status={activeDoc.confidentiality} size="sm" />
                    </div>
                    <div>
                      <span className="text-slate-500">Recipients:</span>{' '}
                      <strong className="text-slate-800">{activeDoc.recipients.join(', ') || 'None assigned'}</strong>
                    </div>
                  </div>

                  {/* Action Toolbar */}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setDraft({ ...activeDoc });
                        setErrors([]);
                        setSubTab('editor');
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      icon={<Copy className="h-3.5 w-3.5" />}
                      onClick={() => handleDuplicate(activeDoc)}
                    >
                      Duplicate
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      icon={<Clipboard className="h-3.5 w-3.5" />}
                      onClick={() => handleCopyBody(activeDoc)}
                    >
                      Copy Body
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      icon={<Download className="h-3.5 w-3.5" />}
                      onClick={() => triggerFileDownload(`${activeDoc.docCode}.json`, JSON.stringify(activeDoc, null, 2), 'application/json')}
                    >
                      Export JSON
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      icon={<Share2 className="h-3.5 w-3.5" />}
                      onClick={() => handleShare(activeDoc)}
                    >
                      Share
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      icon={<Printer className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setSubTab('preview');
                        const html = `<!doctype html><html><head><meta charset="utf-8"/><title>${escapeHtml(activeDoc.docCode)} — ${escapeHtml(activeDoc.title)}</title></head><body style="font-family:sans-serif;padding:24px;"><h2>${escapeHtml(activeDoc.title)}</h2><p><strong>${escapeHtml(activeDoc.docCode)}</strong> · v${escapeHtml(activeDoc.currentVersion)} · ${escapeHtml(activeDoc.status)}</p><p>${escapeHtml(activeDoc.summary)}</p><pre style="white-space:pre-wrap;border:1px solid #cbd5e1;padding:12px;">${escapeHtml(activeDoc.content)}</pre></body></html>`;
                        const mode = dispatchInstitutionalPrint(
                          html,
                          `${activeDoc.docCode}.html`,
                          `${activeDoc.docCode} — ${activeDoc.title}`
                        );
                        if (mode === 'ANDROID_PRINT') {
                          notify(`Sent ${activeDoc.docCode} to Android print / PDF service.`);
                        }
                      }}
                    >
                      Print
                    </Button>
                    {activeDoc.status !== 'ARCHIVED' ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={<Archive className="h-3.5 w-3.5" />}
                        onClick={() => handleTransitionStatus(activeDoc, 'ARCHIVED')}
                      >
                        Archive
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={<RotateCcw className="h-3.5 w-3.5 text-[#15803D]" />}
                        onClick={() => handleTransitionStatus(activeDoc, 'SAVED')}
                      >
                        Restore
                      </Button>
                    )}
                    {(roleProfile.canDeleteOperational || (activeDoc.status === 'DRAFT' && activeDoc.createdByUserId === currentUser.id)) && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        onClick={() => setConfirmDeleteDocId(activeDoc.id)}
                      >
                        Delete
                      </Button>
                    )}
                  </div>

                  {/* Workflow Approvals */}
                  <div className="border-t border-slate-100 pt-3 space-y-2">
                    <div className="flex flex-wrap gap-2">
                      {(activeDoc.status === 'DRAFT' || activeDoc.status === 'SAVED' || activeDoc.status === 'RETURNED') && (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => handleTransitionStatus(activeDoc, 'SUBMITTED')}
                        >
                          Submit for Review
                        </Button>
                      )}
                      {roleProfile.canApprove &&
                        (activeDoc.status === 'SUBMITTED' || activeDoc.status === 'UNDER_REVIEW') && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                            onClick={() => handleTransitionStatus(activeDoc, 'APPROVED')}
                          >
                            Approve
                          </Button>
                        )}
                    </div>

                    {roleProfile.canReject &&
                      (activeDoc.status === 'SUBMITTED' || activeDoc.status === 'UNDER_REVIEW') && (
                        <div className="flex flex-wrap gap-2">
                          <StandardInput
                            type="text"
                            value={returnReason}
                            onChange={(e) => setReturnReason(e.target.value)}
                            placeholder="Correction / rejection reason..."
                            className="flex-1 min-w-[180px] text-xs"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleTransitionStatus(activeDoc, 'RETURNED')}
                          >
                            Return
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            icon={<XCircle className="h-3.5 w-3.5" />}
                            onClick={() => handleTransitionStatus(activeDoc, 'REJECTED')}
                          >
                            Reject
                          </Button>
                        </div>
                      )}
                  </div>

                  {/* Controlled Local Distribution */}
                  {roleProfile.canDistributeDocs && (
                    <div className="border-t border-slate-100 pt-3 space-y-2">
                      <div className="text-xs font-semibold text-[#0F2942]">
                        Controlled Distribution & Recipient Tracking
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <StandardInput
                          type="text"
                          value={recipientInput}
                          onChange={(e) => setRecipientInput(e.target.value)}
                          placeholder="Recipients (comma-separated)..."
                          className="flex-1 min-w-[160px] text-xs"
                        />
                        <StandardSelect
                          aria-label="Distribution channel"
                          value={distChannel}
                          onChange={(e) => setDistChannel(e.target.value as DocumentDistributionRecord['channel'])}
                          className="w-auto min-w-[175px]"
                        >
                          <option value="LOCAL_DISPATCH_LOG">Local Dispatch Log</option>
                          <option value="ANDROID_SHARE_INTENT">Android Share Handoff</option>
                          <option value="PRINT_HANDOFF">Print Sign-off Handoff</option>
                        </StandardSelect>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          icon={<Send className="h-3.5 w-3.5" />}
                          onClick={() => handleDistribute(activeDoc)}
                        >
                          Log Distribute
                        </Button>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Offline honesty policy: Logging a local dispatch records custody locally and does not transmit externally over the internet.
                      </p>
                    </div>
                  )}

                  {/* Attachments List */}
                  <div className="border-t border-slate-100 pt-3">
                    <div className="text-xs font-semibold text-[#0F2942] mb-2">
                      Attachments ({activeDoc.attachments.length}/15)
                    </div>
                    {activeDoc.attachments.length === 0 ? (
                      <div className="text-xs text-slate-500">No files attached. Edit document to upload or capture photo.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {activeDoc.attachments.map((att) => (
                          <div key={att.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs">
                            <span className="truncate font-medium text-slate-800">
                              <Paperclip className="inline h-3.5 w-3.5 mr-1 text-slate-500" aria-hidden="true" />
                              {att.fileName} ({Math.round(att.sizeBytes / 1024)} KB)
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDownloadAttachment(att)}
                            >
                              Download
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <EmptyState
                  title="No Document Selected"
                  description="Select a dossier from the register or create a new document."
                />
              )}
            </Card>
          </div>
        </div>
      )}

      {/* EDITOR VIEW */}
      {subTab === 'editor' && (
        <Card padding="lg" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#0F2942]">
              Document Editor · {draft.docCode} (v{draft.currentVersion})
            </h2>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                icon={<Clipboard className="h-3.5 w-3.5" />}
                onClick={handlePasteIntoDraft}
              >
                Paste Clipboard
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                icon={<Camera className="h-3.5 w-3.5" />}
                onClick={() => setCameraMode('photo_capture')}
              >
                Camera Capture
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Document Code (max 48)" htmlFor="doc-code" required>
              <StandardInput
                id="doc-code"
                type="text"
                maxLength={48}
                value={draft.docCode}
                onChange={(e) => setDraft({ ...draft, docCode: e.target.value })}
                className="font-mono text-xs"
              />
            </FormField>
            <FormField label="Template" htmlFor="doc-template">
              <StandardSelect
                id="doc-template"
                value={draft.templateType}
                onChange={(e) => {
                  const tpl = e.target.value as DocumentTemplateType;
                  setDraft({ ...draft, templateType: tpl, content: TEMPLATES[tpl].scaffold });
                }}
              >
                {(Object.keys(TEMPLATES) as DocumentTemplateType[]).map((k) => (
                  <option key={k} value={k}>
                    {TEMPLATES[k].label}
                  </option>
                ))}
              </StandardSelect>
            </FormField>
            <FormField label="Confidentiality Tier" htmlFor="doc-conf">
              <StandardSelect
                id="doc-conf"
                value={draft.confidentiality}
                onChange={(e) => setDraft({ ...draft, confidentiality: e.target.value as ConfidentialityTier })}
              >
                <option value="PUBLIC_INTERNAL">PUBLIC_INTERNAL</option>
                <option value="RESTRICTED_OPERATIONAL">RESTRICTED_OPERATIONAL</option>
                {roleProfile.canAccessHrPii && <option value="CONFIDENTIAL_HR">CONFIDENTIAL_HR</option>}
                {roleProfile.canAccessM15Confidential && <option value="CONFIDENTIAL_M15">CONFIDENTIAL_M15</option>}
              </StandardSelect>
            </FormField>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <FormField label="Title" htmlFor="doc-title" required>
                <StandardInput
                  id="doc-title"
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </FormField>
            </div>
            <FormField label="Module" htmlFor="doc-module">
              <StandardSelect
                id="doc-module"
                value={draft.module}
                onChange={(e) => setDraft({ ...draft, module: e.target.value as ModuleCode })}
              >
                {Object.keys(MODULE_METADATA).map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </StandardSelect>
            </FormField>
          </div>

          <CascadingLocationSelector
            locations={state.locations}
            value={draft.locationId}
            onChange={(sel) => setDraft({ ...draft, locationId: sel.effectiveLocationId })}
            compact
          />

          <FormField label="Executive Summary" htmlFor="doc-summary">
            <StandardInput
              id="doc-summary"
              type="text"
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              className="text-xs"
            />
          </FormField>

          <FormField label="Document Body" htmlFor="doc-body" required>
            <StandardTextarea
              id="doc-body"
              rows={8}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              className="font-mono text-xs"
            />
          </FormField>

          {/* Attachments Manager inside Editor */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">
                Local Attachments ({draft.attachments.length}/15, max 5 MB each)
              </span>
              <label className="cursor-pointer inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                <Paperclip className="h-3 w-3" aria-hidden="true" /> Attach File
                <input
                  type="file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadAttachment(f);
                  }}
                  className="hidden"
                />
              </label>
            </div>
            {draft.attachments.map((att) => (
              <div key={att.id} className="flex items-center justify-between text-xs bg-white rounded-lg border border-slate-200 px-3 py-2">
                <span>{att.fileName} ({Math.round(att.sizeBytes / 1024)} KB)</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => handleDetach(att.id)}>
                  Detach
                </Button>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-slate-100 pt-3">
            <StandardInput
              type="text"
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
              placeholder="Version change note..."
              className="text-xs"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleSave('SAVED', false)}
              >
                Save Current
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleSave('SAVED', true)}
              >
                Save as New Version
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleSave('SUBMITTED', false)}
              >
                Submit
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* PREVIEW & PRINT SHEET */}
      {subTab === 'preview' && activeDoc && (
        <Card padding="lg" className="space-y-6">
          <div className="flex items-start justify-between border-b-2 border-[#0F2942] pb-4 gap-4">
            <div>
              <div className="text-xs font-semibold text-[#15803D]">{state.config.organizationName}</div>
              <h2 className="mt-1 text-xl font-bold text-[#0F2942]">{activeDoc.title}</h2>
              <div className="mt-1 text-xs text-slate-600 font-mono">
                Code: {activeDoc.docCode} · Version v{activeDoc.currentVersion} · Status: {activeDoc.status} · Tier: {activeDoc.confidentiality}
              </div>
            </div>
            <QrCodePreview
              payload={activeDoc.qrPayload || activeDoc.docCode}
              label={activeDoc.docCode}
              fileNamePrefix={activeDoc.docCode}
              size={104}
            />
          </div>
          <p className="text-sm font-medium text-slate-700">{activeDoc.summary}</p>
          <pre className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-4 font-sans text-sm text-slate-900">
            {activeDoc.content}
          </pre>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 border-t border-slate-200 pt-6 text-xs text-slate-600">
            <div>
              <div className="font-semibold text-slate-800">Prepared By</div>
              <div className="mt-6 border-t border-slate-400 pt-1">
                {state.users.find((u) => u.id === activeDoc.createdByUserId)?.name || activeDoc.createdByUserId}
              </div>
            </div>
            <div>
              <div className="font-semibold text-slate-800">Approved By</div>
              <div className="mt-6 border-t border-slate-400 pt-1">
                {activeDoc.approvedByUserId
                  ? state.users.find((u) => u.id === activeDoc.approvedByUserId)?.name || activeDoc.approvedByUserId
                  : 'Pending Approval'}
              </div>
            </div>
            <div>
              <div className="font-semibold text-slate-800">Timestamp</div>
              <div className="mt-6 border-t border-slate-400 pt-1 font-mono">
                {new Date(activeDoc.updatedAt).toLocaleString()}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* VERSION HISTORY & LINE DIFF */}
      {subTab === 'diff' && activeDoc && (
        <Card padding="lg" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-[#0F2942]">
              Version History & Diff — {activeDoc.docCode}
            </h2>
            <div className="flex items-center gap-2 text-xs">
              <span>Compare</span>
              <StandardSelect
                aria-label="Base version"
                value={diffV1}
                onChange={(e) => setDiffV1(Number(e.target.value))}
                className="w-auto min-w-[80px]"
              >
                {activeDoc.versions.map((v) => (
                  <option key={v.versionNumber} value={v.versionNumber}>v{v.versionNumber}</option>
                ))}
              </StandardSelect>
              <span>vs</span>
              <StandardSelect
                aria-label="Target version"
                value={diffV2}
                onChange={(e) => setDiffV2(Number(e.target.value))}
                className="w-auto min-w-[80px]"
              >
                {activeDoc.versions.map((v) => (
                  <option key={v.versionNumber} value={v.versionNumber}>v{v.versionNumber}</option>
                ))}
              </StandardSelect>
            </div>
          </div>

          <div className="divide-y divide-slate-100 text-xs">
            {activeDoc.versions.map((v) => (
              <div key={v.versionNumber} className="py-2 flex justify-between">
                <span>
                  <strong className="font-mono text-[#0F2942]">v{v.versionNumber}</strong> — {v.changeNote}
                </span>
                <span className="font-mono text-slate-500">{new Date(v.savedAt).toLocaleString()}</span>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-slate-200 overflow-hidden font-mono text-xs">
            {diffLines.map((line) => (
              <div
                key={line.idx}
                className={`grid grid-cols-2 gap-2 border-b border-slate-100 px-3 py-1.5 ${
                  line.changed ? 'bg-amber-50' : 'bg-white'
                }`}
              >
                <div className="text-slate-600">
                  <span className="text-slate-400 mr-2">{line.idx}</span>
                  {line.a}
                </div>
                <div className={line.changed ? 'font-semibold text-emerald-800' : 'text-slate-800'}>
                  {line.b}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* DISTRIBUTION REGISTER */}
      {subTab === 'distributions' && (
        <DataTableContainer
          title="Controlled Document Distribution Register"
          subtitle={`${readableDistributions.length} local dispatch record(s)`}
        >
          {readableDistributions.length === 0 ? (
            <EmptyState
              title="No Distribution Records Logged"
              description="Distribute an approved dossier from the Register tab to record local custody."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Doc Code</th>
                    <th className="px-4 py-2.5 font-semibold">Title</th>
                    <th className="px-4 py-2.5 font-semibold">Recipients</th>
                    <th className="px-4 py-2.5 font-semibold">Channel</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Logged At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {readableDistributions.map((dist) => (
                    <tr key={dist.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-2.5 font-mono font-semibold text-[#0F2942]">{dist.docCode}</td>
                      <td className="px-4 py-2.5 text-slate-900">{dist.docTitle}</td>
                      <td className="px-4 py-2.5 text-slate-600">{dist.recipientNames.join(', ')}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">{dist.channel}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                        {new Date(dist.dispatchedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DataTableContainer>
      )}

      <CameraScannerModal
        isOpen={cameraMode !== null}
        mode={cameraMode || 'photo_capture'}
        onClose={() => setCameraMode(null)}
        onPhotoCaptured={handleCameraPhotoAttach}
        onQrDetected={(payload) => {
          setSearchQuery(payload);
          notify(`Filtered documents by scanned QR payload: ${payload}`);
        }}
      />

      <ConfirmDialog
        open={confirmDeleteDocId !== null}
        onClose={() => setConfirmDeleteDocId(null)}
        onConfirm={() => {
          if (confirmDeleteDocId) {
            onDeleteDocument(confirmDeleteDocId);
          }
        }}
        title="Delete Document Dossier"
        message={`Are you sure you want to permanently delete ${activeDoc?.docCode || 'this document'} and its offline attachments?`}
        confirmLabel="Delete Document"
        destructive
      />
    </div>
  );
};
