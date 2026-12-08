import React from 'react';
import { Accessibility, CheckCircle2, Globe, Loader2 } from 'lucide-react';
import { LANGUAGE_META, type SupportedLanguage, useI18n } from '../../i18n';
import type { FunctionalAreaId } from '../../lib/informationArchitecture';
import { SIX_FUNCTIONAL_AREAS } from '../../lib/informationArchitecture';
import { APPROVED_DEPARTMENTS_18 } from '../../data/approvedBaseline/referenceRegisters';
import type { RouteKey } from '../../types/bqqu';

export interface LoadingStateProps {
  label?: string;
  rows?: number;
  className?: string;
}

export const LoadingState: React.FC<LoadingStateProps> = ({
  label,
  rows = 3,
  className = '',
}) => {
  const { t } = useI18n();
  const displayLabel = label || t('common.loading');
  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={`rounded-xl border border-slate-200 bg-white p-5 space-y-3 ${className}`}
    >
      <div className="flex items-center gap-2 text-xs font-semibold text-[#0F2942]">
        <Loader2 className="h-4 w-4 animate-spin text-[#15803D]" aria-hidden="true" />
        <span>{displayLabel}</span>
      </div>
      <div className="space-y-2" aria-hidden="true">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className={`h-3.5 rounded bg-slate-100 animate-pulse ${
              i === rows - 1 ? 'w-2/3' : 'w-full'
            }`}
          />
        ))}
      </div>
    </div>
  );
};

export interface LiveAnnouncementRegionProps {
  message: string | null;
  politeness?: 'polite' | 'assertive';
}

export const LiveAnnouncementRegion: React.FC<LiveAnnouncementRegionProps> = ({
  message,
  politeness = 'polite',
}) => (
  <div aria-live={politeness} aria-atomic="true" className="sr-only">
    {message || ''}
  </div>
);

export interface LanguageAndA11yControlsProps {
  language: SupportedLanguage;
  onChangeLanguage: (lang: SupportedLanguage) => void;
  textScale: 'standard' | 'large';
  onChangeTextScale: (scale: 'standard' | 'large') => void;
  highContrast: boolean;
  onChangeHighContrast: (enabled: boolean) => void;
  compact?: boolean;
}

export const LanguageAndA11yControls: React.FC<LanguageAndA11yControlsProps> = ({
  language,
  onChangeLanguage,
  textScale,
  onChangeTextScale,
  highContrast,
  onChangeHighContrast,
  compact = false,
}) => {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t('a11y.displaySettings')}
      className={`flex flex-wrap items-center gap-1.5 ${compact ? 'text-[11px]' : 'text-xs'}`}
    >
      <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1">
        <Globe className="h-3.5 w-3.5 text-[#0F2942]" aria-hidden="true" />
        <label htmlFor="bqqu-lang-switcher" className="sr-only">
          {t('a11y.languageLabel')}
        </label>
        <select
          id="bqqu-lang-switcher"
          aria-label={t('a11y.languageLabel')}
          value={language}
          onChange={(e) => onChangeLanguage(e.target.value as SupportedLanguage)}
          className="bg-transparent font-semibold text-[#0F2942] focus:outline-none cursor-pointer min-h-[28px]"
        >
          {(Object.keys(LANGUAGE_META) as SupportedLanguage[]).map((code) => (
            <option key={code} value={code}>
              {compact ? LANGUAGE_META[code].shortLabel : LANGUAGE_META[code].nativeName}
            </option>
          ))}
        </select>
      </div>

      <button
        type="button"
        onClick={() => onChangeTextScale(textScale === 'large' ? 'standard' : 'large')}
        aria-pressed={textScale === 'large'}
        title={textScale === 'large' ? t('a11y.textSizeStandard') : t('a11y.textSizeLarge')}
        className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 font-semibold cursor-pointer ${
          textScale === 'large'
            ? 'border-[#0F2942] bg-[#0F2942] text-white'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        <Accessibility className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{textScale === 'large' ? 'A+' : 'A'}</span>
      </button>

      <button
        type="button"
        onClick={() => onChangeHighContrast(!highContrast)}
        aria-pressed={highContrast}
        title={highContrast ? t('a11y.contrastStandard') : t('a11y.contrastHigh')}
        className={`inline-flex min-h-[34px] items-center rounded-lg border px-2.5 py-1 font-semibold cursor-pointer ${
          highContrast
            ? 'border-[#15803D] bg-[#15803D] text-white'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        <span>{highContrast ? 'HC On' : 'HC'}</span>
      </button>
    </div>
  );
};

export interface DepartmentSelectorProps {
  value: string;
  onChange: (departmentCode: string) => void;
  id?: string;
  allowAll?: boolean;
  className?: string;
}

export const DepartmentSelector: React.FC<DepartmentSelectorProps> = ({
  value,
  onChange,
  id = 'bqqu-dept-selector',
  allowAll = true,
  className = '',
}) => {
  const { t } = useI18n();
  return (
    <select
      id={id}
      aria-label={t('home.contextDepartment')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F2942] ${className}`}
    >
      {allowAll && <option value="ALL">{t('home.allDepartments')}</option>}
      {APPROVED_DEPARTMENTS_18.map((dept) => (
        <option key={dept.code} value={dept.code}>
          {dept.code} · {dept.name}
        </option>
      ))}
    </select>
  );
};

export interface SixAreaContextStripProps {
  activeAreaId: FunctionalAreaId;
  activeDepartmentCode?: string;
  activeActivityLabel?: string;
  onSelectAreaRoute?: (route: RouteKey) => void;
}

export const SixAreaContextStrip: React.FC<SixAreaContextStripProps> = ({
  activeAreaId,
  activeDepartmentCode,
  activeActivityLabel,
  onSelectAreaRoute,
}) => {
  const { t } = useI18n();
  const activeArea = SIX_FUNCTIONAL_AREAS.find((a) => a.id === activeAreaId) || SIX_FUNCTIONAL_AREAS[0];

  return (
    <div
      role="region"
      aria-label="Six functional areas institutional context"
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs no-print"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span className="font-mono text-[11px] font-bold text-[#0F2942]">{activeArea.id}</span>
        <span className="font-semibold text-slate-800">{t(`area.${activeArea.id}` as const)}</span>
        {activeDepartmentCode && activeDepartmentCode !== 'ALL' && (
          <>
            <span className="text-slate-300" aria-hidden="true">|</span>
            <span className="font-medium text-[#15803D] truncate">{activeDepartmentCode}</span>
          </>
        )}
        {activeActivityLabel && (
          <>
            <span className="text-slate-300" aria-hidden="true">|</span>
            <span className="text-slate-600 truncate max-w-[260px]" title={activeActivityLabel}>
              {activeActivityLabel}
            </span>
          </>
        )}
      </div>

      {onSelectAreaRoute && (
        <div className="flex flex-wrap items-center gap-1" aria-label="Cross-area quick switches">
          {SIX_FUNCTIONAL_AREAS.map((area) => {
            const isCurrent = area.id === activeAreaId;
            const targetRoute = area.primaryScreens[0] || 'home';
            return (
              <button
                key={area.id}
                type="button"
                onClick={() => onSelectAreaRoute(targetRoute)}
                title={`${area.id} · ${area.name}`}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold cursor-pointer transition-colors ${
                  isCurrent
                    ? 'bg-[#0F2942] text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F2942]'
                }`}
              >
                {area.id}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export interface EndToEndJourneyStep {
  id: string;
  label: string;
  route: RouteKey;
  subTab?: string;
  completed?: boolean;
  count?: number;
}

export interface EndToEndJourneyBarProps {
  title: string;
  subtitle?: string;
  steps: EndToEndJourneyStep[];
  onStepClick: (step: EndToEndJourneyStep) => void;
}

export const EndToEndJourneyBar: React.FC<EndToEndJourneyBarProps> = ({
  title,
  subtitle,
  steps,
  onStepClick,
}) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-[var(--bqqu-shadow-card)]">
    <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
      <div>
        <h2 className="text-sm font-bold text-[#0F2942]">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
    </div>
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
      {steps.map((step, idx) => (
        <li key={step.id}>
          <button
            type="button"
            onClick={() => onStepClick(step)}
            className="flex h-full w-full flex-col justify-between rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 text-left hover:border-[#0F2942] hover:bg-white cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942]"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono text-[10px] font-bold text-[#0F2942]">
                0{idx + 1}
              </span>
              {step.completed && (
                <CheckCircle2 className="h-3.5 w-3.5 text-[#15803D]" aria-hidden="true" />
              )}
            </div>
            <div className="mt-1.5 text-xs font-semibold text-slate-800 leading-snug">
              {step.label}
            </div>
            {typeof step.count === 'number' && (
              <div className="mt-1 font-mono text-[11px] tabular-nums text-slate-500">
                {step.count}
              </div>
            )}
          </button>
        </li>
      ))}
    </ol>
  </div>
);
