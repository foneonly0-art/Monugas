import React from 'react';
import { ChevronRight } from 'lucide-react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
  subtle?: boolean;
}

const PADDING_MAP = {
  none: '',
  sm: 'p-3.5',
  md: 'p-4 sm:p-5',
  lg: 'p-5 sm:p-6',
};

export const Card: React.FC<CardProps> = ({
  padding = 'md',
  subtle = false,
  className = '',
  children,
  ...rest
}) => {
  return (
    <div
      className={`rounded-xl border border-slate-200 ${subtle ? 'bg-slate-50/80' : 'bg-white'} shadow-[var(--bqqu-shadow-card)] ${PADDING_MAP[padding]} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
};

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  actions?: React.ReactNode;
  meta?: React.ReactNode;
  className?: string;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  eyebrow,
  actions,
  meta,
  className = '',
}) => {
  return (
    <div
      className={`rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-[var(--bqqu-shadow-card)] ${className}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {eyebrow && (
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {eyebrow}
            </div>
          )}
          <h1 className="mt-0.5 text-lg sm:text-xl font-bold tracking-tight text-[#0F2942]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-1 text-xs sm:text-sm text-slate-600 max-w-3xl">{subtitle}</p>
          )}
          {meta && <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">{meta}</div>}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
        )}
      </div>
    </div>
  );
};

export interface SectionHeaderProps {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  className?: string;
}

export const SectionHeader: React.FC<SectionHeaderProps> = ({
  title,
  subtitle,
  actions,
  className = '',
}) => (
  <div className={`flex flex-wrap items-center justify-between gap-3 ${className}`}>
    <div className="min-w-0">
      <h2 className="text-sm sm:text-base font-bold text-[#0F2942]">{title}</h2>
      {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
  </div>
);

export interface MetricCardProps {
  label: string;
  value: string | number;
  detail?: string;
  icon?: React.ReactNode;
  tone?: 'default' | 'navy' | 'green' | 'warning' | 'danger';
  onClick?: () => void;
  className?: string;
}

const METRIC_ICON_BG: Record<NonNullable<MetricCardProps['tone']>, string> = {
  default: 'bg-slate-100 text-[#0F2942]',
  navy: 'bg-[#0F2942] text-white',
  green: 'bg-emerald-50 text-[#15803D] border border-emerald-200',
  warning: 'bg-amber-50 text-amber-800 border border-amber-200',
  danger: 'bg-red-50 text-red-700 border border-red-200',
};

export const MetricCard: React.FC<MetricCardProps> = ({
  label,
  value,
  detail,
  icon,
  tone = 'default',
  onClick,
  className = '',
}) => {
  const inner = (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 truncate">
          {label}
        </div>
        <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums tracking-tight text-[#0F2942]">
          {value}
        </div>
        {detail && <div className="mt-1 text-xs text-slate-600 truncate">{detail}</div>}
      </div>
      {icon && (
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${METRIC_ICON_BG[tone]}`}
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`w-full text-left rounded-xl border border-slate-200 bg-white p-4 shadow-[var(--bqqu-shadow-card)] hover:border-[#0F2942]/40 hover:bg-slate-50/40 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] ${className}`}
      >
        {inner}
      </button>
    );
  }

  return (
    <div
      className={`rounded-xl border border-slate-200 bg-white p-4 shadow-[var(--bqqu-shadow-card)] ${className}`}
    >
      {inner}
    </div>
  );
};

export interface ModuleCardProps {
  code: string;
  name: string;
  category?: string;
  count: number;
  countLabel?: string;
  confidential?: boolean;
  onClick: () => void;
  className?: string;
}

export const ModuleCard: React.FC<ModuleCardProps> = ({
  code,
  name,
  category,
  count,
  countLabel = 'records',
  confidential = false,
  onClick,
  className = '',
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`group flex flex-col justify-between rounded-xl border p-3.5 text-left cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] ${
      confidential
        ? 'border-[#0F2942]/30 bg-slate-50 hover:border-[#0F2942] hover:bg-slate-100/70'
        : 'border-slate-200 bg-white hover:border-[#15803D] hover:bg-emerald-50/20'
    } ${className}`}
  >
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs font-bold tracking-wide text-[#0F2942]">{code}</span>
        <span className="font-mono text-xs font-semibold tabular-nums text-slate-600">
          {count} {countLabel}
        </span>
      </div>
      <div className="mt-1.5 text-xs font-semibold text-slate-900 group-hover:text-[#0F2942] line-clamp-2">
        {name}
      </div>
    </div>
    <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
      <span className="truncate">{category || 'Operational Module'}</span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-[#15803D]" aria-hidden="true" />
    </div>
  </button>
);
