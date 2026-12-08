import React from 'react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import type { RouteKey } from '../../types/bqqu';
import { resolveBreadcrumbs } from '../../lib/navigation';

export interface BreadcrumbsProps {
  route: RouteKey;
  subTab?: string;
  canGoBack: boolean;
  onBack: () => void;
  onNavigate: (route: RouteKey, subTab?: string) => void;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  route,
  subTab,
  canGoBack,
  onBack,
  onNavigate,
}) => {
  if (route === 'home') return null;
  const crumbs = resolveBreadcrumbs(route, subTab);

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 no-print">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 min-w-0">
        {crumbs.map((c, idx) => {
          const isLast = idx === crumbs.length - 1;
          return (
            <React.Fragment key={`${c.label}-${idx}`}>
              {idx > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />}
              {c.route && !isLast ? (
                <button
                  type="button"
                  onClick={() => onNavigate(c.route!, c.subTab)}
                  className="font-medium text-slate-600 hover:text-[#0F2942] hover:underline cursor-pointer truncate"
                >
                  {c.label}
                </button>
              ) : (
                <span className={isLast ? 'font-semibold text-[#0F2942] truncate' : 'truncate'}>
                  {c.label}
                </span>
              )}
            </React.Fragment>
          );
        })}
      </nav>

      {canGoBack && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 hover:text-[#0F2942] cursor-pointer shrink-0"
        >
          <ArrowLeft className="h-3 w-3" aria-hidden="true" />
          Back
        </button>
      )}
    </div>
  );
};
