import React from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Eye,
  FileEdit,
  HardDrive,
  Lock,
  RotateCcw,
  Send,
  ShieldCheck,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  resolveStatusVisual,
  STATUS_TONE_CLASSES,
  type StatusSemanticTone,
  type StatusVisualConfig,
} from '../../lib/designTokens';

function renderStatusIcon(iconKey: StatusVisualConfig['iconKey'], className: string): React.ReactNode {
  switch (iconKey) {
    case 'file-edit':
      return <FileEdit className={className} aria-hidden="true" />;
    case 'send':
      return <Send className={className} aria-hidden="true" />;
    case 'eye':
      return <Eye className={className} aria-hidden="true" />;
    case 'shield-check':
      return <ShieldCheck className={className} aria-hidden="true" />;
    case 'check-circle':
      return <CheckCircle2 className={className} aria-hidden="true" />;
    case 'rotate-ccw':
      return <RotateCcw className={className} aria-hidden="true" />;
    case 'x-circle':
      return <XCircle className={className} aria-hidden="true" />;
    case 'alert-triangle':
      return <AlertTriangle className={className} aria-hidden="true" />;
    case 'lock':
      return <Lock className={className} aria-hidden="true" />;
    case 'archive':
      return <Archive className={className} aria-hidden="true" />;
    case 'wifi':
      return <Wifi className={className} aria-hidden="true" />;
    case 'wifi-off':
      return <WifiOff className={className} aria-hidden="true" />;
    case 'hard-drive':
      return <HardDrive className={className} aria-hidden="true" />;
    case 'clock':
    default:
      return <Clock className={className} aria-hidden="true" />;
  }
}

export interface StatusBadgeProps {
  status: string;
  label?: string;
  tone?: StatusSemanticTone;
  size?: 'sm' | 'md';
  showIcon?: boolean;
  className?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  label,
  tone,
  size = 'sm',
  showIcon = true,
  className = '',
}) => {
  const resolved = resolveStatusVisual(status);
  const effectiveTone = tone || resolved.tone;
  const effectiveLabel = label || resolved.label;
  const sizeCls = size === 'md' ? 'px-2.5 py-1 text-xs gap-1.5' : 'px-2 py-0.5 text-[11px] gap-1';

  return (
    <span
      className={`inline-flex items-center rounded-md border font-semibold whitespace-nowrap shrink-0 ${STATUS_TONE_CLASSES[effectiveTone]} ${sizeCls} ${className}`}
    >
      {showIcon && renderStatusIcon(resolved.iconKey, 'h-3 w-3 shrink-0')}
      <span>{effectiveLabel}</span>
    </span>
  );
};
