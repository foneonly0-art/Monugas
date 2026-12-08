/**
 * BQQU Smart v23 — Institutional Design System Tokens & Status Semantics
 * Concept 4 60-30-10 Palette:
 * - 60% Crisp White (#FFFFFF) & Slate Neutral (#F8FAFC)
 * - 30% Institutional Navy (#0F2942)
 * - 10% Agricultural Forest Green (#15803D)
 */

export const DESIGN_TOKENS = {
  colors: {
    navy: '#0F2942',
    navyHover: '#163A5C',
    navySoft: '#EFF4F8',
    forest: '#15803D',
    forestHover: '#166534',
    forestSoft: '#ECFDF5',
    surface: '#FFFFFF',
    canvas: '#F8FAFC',
    subtle: '#F1F5F9',
    borderSubtle: '#E2E8F0',
    borderDefault: '#CBD5E1',
    textPrimary: '#0F172A',
    textSecondary: '#334155',
    textMuted: '#64748B',
  },
  layout: {
    maxContainerWidth: 1440,
    topBarHeightPx: 56,
    sidebarExpandedPx: 268,
    sidebarCollapsedPx: 68,
    minTouchTargetPx: 40,
    minMobileTouchTargetPx: 44,
    cardBorderRadiusPx: 12,
    controlBorderRadiusPx: 8,
  },
  typography: {
    displayStack: 'var(--bqqu-font-display)',
    bodyStack: 'var(--bqqu-font-sans)',
    monoStack: 'var(--bqqu-font-mono)',
    scalePx: {
      xs: 12,
      sm: 13,
      base: 14,
      lg: 16,
      xl: 20,
      '2xl': 24,
    },
  },
  spacingPx: {
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
  },
  breakpointsPx: {
    mobilePortrait: 360,
    mobileLandscape: 640,
    tablet: 768,
    desktop: 1024,
    wideDesktop: 1440,
  },
  accessibility: {
    minContrastNormalText: 4.5,
    minContrastLargeText: 3.0,
    skipLinkTargetId: 'bqqu-main-content',
  },
} as const;

export type StatusSemanticTone =
  | 'neutral'
  | 'info'
  | 'warning'
  | 'success'
  | 'danger'
  | 'confidential';

export interface StatusVisualConfig {
  label: string;
  tone: StatusSemanticTone;
  iconKey:
    | 'file-edit'
    | 'send'
    | 'eye'
    | 'shield-check'
    | 'check-circle'
    | 'rotate-ccw'
    | 'x-circle'
    | 'clock'
    | 'alert-triangle'
    | 'lock'
    | 'archive'
    | 'wifi'
    | 'wifi-off'
    | 'hard-drive';
}

const STATUS_MAP: Record<string, StatusVisualConfig> = {
  // Record / Indicator / Document / Report lifecycle
  DRAFT: { label: 'Draft', tone: 'neutral', iconKey: 'file-edit' },
  INCOMPLETE_DRAFT: { label: 'Incomplete Draft', tone: 'warning', iconKey: 'alert-triangle' },
  VALIDATED: { label: 'Validated', tone: 'info', iconKey: 'shield-check' },
  SAVED: { label: 'Saved Locally', tone: 'info', iconKey: 'hard-drive' },
  SUBMITTED: { label: 'Submitted', tone: 'info', iconKey: 'send' },
  UNDER_REVIEW: { label: 'Under Review', tone: 'warning', iconKey: 'eye' },
  DEPARTMENT_REVIEW: { label: 'Dept Review', tone: 'warning', iconKey: 'eye' },
  SUPERVISOR_REVIEW: { label: 'Supervisor Review', tone: 'warning', iconKey: 'eye' },
  BUDGET_REVIEW: { label: 'Budget Review', tone: 'warning', iconKey: 'eye' },
  VERIFIED: { label: 'Verified', tone: 'success', iconKey: 'shield-check' },
  APPROVED: { label: 'Approved', tone: 'success', iconKey: 'check-circle' },
  ACTIVE: { label: 'Active', tone: 'success', iconKey: 'check-circle' },
  IN_IMPLEMENTATION: { label: 'In Implementation', tone: 'info', iconKey: 'clock' },
  MONITORING: { label: 'Monitoring', tone: 'info', iconKey: 'eye' },
  EVALUATED: { label: 'Evaluated', tone: 'success', iconKey: 'shield-check' },
  DISTRIBUTED: { label: 'Distributed', tone: 'success', iconKey: 'send' },
  CLOSED: { label: 'Closed', tone: 'neutral', iconKey: 'archive' },
  ARCHIVED: { label: 'Archived', tone: 'neutral', iconKey: 'archive' },
  RETURNED: { label: 'Returned', tone: 'danger', iconKey: 'rotate-ccw' },
  RETURNED_FOR_CORRECTION: { label: 'Returned for Correction', tone: 'danger', iconKey: 'rotate-ccw' },
  RETURNED_FOR_REVISION: { label: 'Returned for Revision', tone: 'danger', iconKey: 'rotate-ccw' },
  REJECTED: { label: 'Rejected', tone: 'danger', iconKey: 'x-circle' },

  // Task / Corrective Action statuses
  OPEN: { label: 'Open', tone: 'info', iconKey: 'clock' },
  IN_PROGRESS: { label: 'In Progress', tone: 'warning', iconKey: 'clock' },
  IMPLEMENTED: { label: 'Implemented', tone: 'info', iconKey: 'shield-check' },
  COMPLETED: { label: 'Completed', tone: 'success', iconKey: 'check-circle' },
  NOT_STARTED: { label: 'Not Started', tone: 'neutral', iconKey: 'clock' },
  AT_RISK: { label: 'At Risk', tone: 'warning', iconKey: 'alert-triangle' },
  DELAYED: { label: 'Delayed', tone: 'danger', iconKey: 'alert-triangle' },
  ON_TRACK: { label: 'On Track', tone: 'success', iconKey: 'check-circle' },
  WARNING: { label: 'Warning', tone: 'warning', iconKey: 'alert-triangle' },
  CRITICAL: { label: 'Critical', tone: 'danger', iconKey: 'alert-triangle' },

  // Periods / Governance / Confidentiality / Stock
  UPCOMING: { label: 'Upcoming', tone: 'neutral', iconKey: 'clock' },
  GRACE_PERIOD: { label: 'Grace Period', tone: 'warning', iconKey: 'alert-triangle' },
  LOCKED: { label: 'Locked', tone: 'neutral', iconKey: 'lock' },
  LOW_STOCK: { label: 'Low Stock', tone: 'danger', iconKey: 'alert-triangle' },
  ADEQUATE: { label: 'Adequate', tone: 'success', iconKey: 'check-circle' },
  CONFIDENTIAL: { label: 'Confidential', tone: 'confidential', iconKey: 'lock' },
  CONFIDENTIAL_M15: { label: 'Confidential M15', tone: 'confidential', iconKey: 'lock' },
  CONFIDENTIAL_HR: { label: 'Confidential HR', tone: 'confidential', iconKey: 'lock' },
  RESTRICTED_OPERATIONAL: { label: 'Restricted', tone: 'warning', iconKey: 'lock' },
  PUBLIC_INTERNAL: { label: 'Internal', tone: 'neutral', iconKey: 'shield-check' },

  // Verification / Compliance
  PENDING_REVIEW: { label: 'Pending Review', tone: 'warning', iconKey: 'clock' },
  FLAGGED: { label: 'Flagged', tone: 'danger', iconKey: 'alert-triangle' },
  UNVERIFIED: { label: 'Unverified', tone: 'warning', iconKey: 'alert-triangle' },
  NEEDS_CORRECTION: { label: 'Needs Correction', tone: 'danger', iconKey: 'rotate-ccw' },
  CONTESTED: { label: 'Contested', tone: 'danger', iconKey: 'alert-triangle' },
  COMPLIANT: { label: 'Compliant', tone: 'success', iconKey: 'check-circle' },
  NEEDS_ATTENTION: { label: 'Needs Attention', tone: 'warning', iconKey: 'alert-triangle' },
  NON_COMPLIANT: { label: 'Non-Compliant', tone: 'danger', iconKey: 'x-circle' },

  // Connectivity, Persistence & Canonical Offline Sync
  ONLINE: { label: 'Online', tone: 'success', iconKey: 'wifi' },
  OFFLINE: { label: 'Offline Ready', tone: 'warning', iconKey: 'wifi-off' },
  PENDING_WRITE: { label: 'Syncing Local', tone: 'warning', iconKey: 'clock' },
  ERROR: { label: 'Storage Error', tone: 'danger', iconKey: 'alert-triangle' },
  LOCAL_SAVED: { label: 'Local Saved', tone: 'info', iconKey: 'hard-drive' },
  QUEUED: { label: 'Queued', tone: 'warning', iconKey: 'clock' },
  SYNCING: { label: 'Syncing', tone: 'info', iconKey: 'clock' },
  ACCEPTED: { label: 'Accepted', tone: 'success', iconKey: 'check-circle' },
  CONFLICT: { label: 'Conflict', tone: 'danger', iconKey: 'alert-triangle' },
  RETRY_REQUIRED: { label: 'Retry Required', tone: 'warning', iconKey: 'rotate-ccw' },
};

export function resolveStatusVisual(status: string | undefined | null): StatusVisualConfig {
  const normalized = String(status || 'DRAFT').trim().toUpperCase();
  if (STATUS_MAP[normalized]) {
    return STATUS_MAP[normalized];
  }
  const readable = normalized
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    label: readable || 'Unknown',
    tone: 'neutral',
    iconKey: 'clock',
  };
}

export const STATUS_TONE_CLASSES: Record<StatusSemanticTone, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-300',
  info: 'bg-blue-50 text-blue-800 border-blue-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  success: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  danger: 'bg-red-50 text-red-800 border-red-200',
  confidential: 'bg-[#0F2942]/10 text-[#0F2942] border-[#0F2942]/25',
};
