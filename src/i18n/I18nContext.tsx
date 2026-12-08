import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import {
  formatInstitutionalTerm,
  type InstitutionalTranslationCatalog,
  type SupportedLanguage,
  translateKey,
} from './translations';

export interface I18nContextValue {
  language: SupportedLanguage;
  setLanguage: (lang: SupportedLanguage) => void;
  t: (key: keyof InstitutionalTranslationCatalog, vars?: Record<string, string | number>) => string;
  formatTerm: (params: {
    oromoLabel?: string | null;
    englishLabel?: string | null;
    amharicLabel?: string | null;
    unresolved?: boolean;
  }) => { label: string; isUnresolvedFallback: boolean };
}

const noopSetLanguage = () => {
  // Default context for standalone unit/SSR rendering without Provider
};

const DEFAULT_I18N_CONTEXT: I18nContextValue = {
  language: 'en',
  setLanguage: noopSetLanguage,
  t: (key, vars) => translateKey('en', key, vars),
  formatTerm: (params) => formatInstitutionalTerm({ language: 'en', ...params }),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_I18N_CONTEXT);

export interface I18nProviderProps {
  language: SupportedLanguage;
  onChangeLanguage: (lang: SupportedLanguage) => void;
  children: React.ReactNode;
}

export const I18nProvider: React.FC<I18nProviderProps> = ({
  language,
  onChangeLanguage,
  children,
}) => {
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
    }
  }, [language]);

  const t = useCallback(
    (key: keyof InstitutionalTranslationCatalog, vars?: Record<string, string | number>) =>
      translateKey(language, key, vars),
    [language]
  );

  const formatTerm = useCallback(
    (params: {
      oromoLabel?: string | null;
      englishLabel?: string | null;
      amharicLabel?: string | null;
      unresolved?: boolean;
    }) => formatInstitutionalTerm({ language, ...params }),
    [language]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      setLanguage: onChangeLanguage,
      t,
      formatTerm,
    }),
    [language, onChangeLanguage, t, formatTerm]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
