import React from 'react';
import { AlertTriangle, CheckCircle2, Inbox, Info, Search, XCircle } from 'lucide-react';

export interface DataTableContainerProps {
  title?: string;
  subtitle?: string;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export const DataTableContainer: React.FC<DataTableContainerProps> = ({
  title,
  subtitle,
  toolbar,
  footer,
  children,
  className = '',
}) => (
  <div
    className={`rounded-xl border border-slate-200 bg-white shadow-[var(--bqqu-shadow-card)] overflow-hidden ${className}`}
  >
    {(title || toolbar) && (
      <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        {title && (
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#0F2942]">{title}</h3>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
        )}
        {toolbar && <div className="flex flex-wrap items-center gap-2 shrink-0">{toolbar}</div>}
      </div>
    )}
    <div className="overflow-x-auto bqqu-scroll">{children}</div>
    {footer && (
      <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs text-slate-600">
        {footer}
      </div>
    )}
  </div>
);

export interface FilterToolbarProps {
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  searchPlaceholder?: string;
  children?: React.ReactNode;
  className?: string;
}

export const FilterToolbar: React.FC<FilterToolbarProps> = ({
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Filter records…',
  children,
  className = '',
}) => (
  <div
    className={`flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:flex-wrap sm:items-center ${className}`}
  >
    {onSearchChange && (
      <div className="relative flex-1 min-w-[200px]">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
          aria-hidden="true"
        />
        <input
          type="search"
          value={searchValue || ''}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-1.5 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F2942]"
        />
      </div>
    )}
    {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
  </div>
);

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  title,
  description,
  icon,
  action,
  className = '',
}) => (
  <div
    className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center ${className}`}
  >
    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
      {icon || <Inbox className="h-5 w-5" aria-hidden="true" />}
    </div>
    <h3 className="mt-3 text-sm font-semibold text-slate-900">{title}</h3>
    {description && <p className="mt-1 max-w-md text-xs text-slate-600">{description}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title = 'Unable to Complete Operation',
  message,
  onRetry,
  retryLabel = 'Retry',
  className = '',
}) => (
  <div
    role="alert"
    className={`rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-900 ${className}`}
  >
    <div className="flex items-start gap-2.5">
      <XCircle className="h-4 w-4 shrink-0 text-red-700 mt-0.5" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-red-900">{title}</div>
        <p className="mt-0.5 text-red-800">{message}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-2.5 inline-flex items-center rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
          >
            {retryLabel}
          </button>
        )}
      </div>
    </div>
  </div>
);

export interface InlineAlertProps {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  title?: string;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}

const ALERT_STYLES = {
  info: 'border-blue-200 bg-blue-50 text-blue-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-950',
  danger: 'border-red-200 bg-red-50 text-red-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-950',
};

export const InlineAlert: React.FC<InlineAlertProps> = ({
  tone = 'info',
  title,
  children,
  action,
  className = '',
}) => {
  const Icon =
    tone === 'warning'
      ? AlertTriangle
      : tone === 'danger'
        ? XCircle
        : tone === 'success'
          ? CheckCircle2
          : Info;

  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-3 text-xs ${ALERT_STYLES[tone]} ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <Icon className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          {title && <div className="font-semibold">{title}</div>}
          <div className={title ? 'mt-0.5' : ''}>{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};
