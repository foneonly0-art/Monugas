import React from 'react';
import { BarChart3, ClipboardCheck, FileText, Home, LayoutGrid } from 'lucide-react';
import type { RouteKey, UserAccount } from '../../types/bqqu';
import {
  getContextualDestinationTabs,
  isTopBarDestinationActive,
  resolveActiveFunctionalArea,
  TOP_BAR_LINKS,
} from '../../lib/navigation';
import { canAccessRoute } from '../../lib/permissions';
import { useI18n } from '../../i18n';
import { SixAreaContextStrip } from '../ui';
import { AppHeader } from './AppHeader';
import { SidebarNavigation } from './SidebarNavigation';
import { MobileNavigationDrawer } from './MobileNavigationDrawer';
import { Breadcrumbs } from './Breadcrumbs';

export interface AppShellProps {
  route: RouteKey;
  subTab?: string;
  currentUser: UserAccount;
  isOnline: boolean;
  lastSavedAt: number;
  activeAlertsCount: number;
  sidebarCollapsed: boolean;
  onToggleSidebarCollapsed: () => void;
  mobileMenuOpen: boolean;
  onSetMobileMenuOpen: (open: boolean) => void;
  canGoBack: boolean;
  onBack: () => void;
  onNavigate: (route: RouteKey, subTab?: string) => void;
  onLockSession?: () => void;
  activeDepartmentCode?: string;
  activeActivityLabel?: string;
  textScale?: 'standard' | 'large';
  onChangeTextScale?: (scale: 'standard' | 'large') => void;
  highContrast?: boolean;
  onChangeHighContrast?: (hc: boolean) => void;
  children: React.ReactNode;
}

const MOBILE_DESTINATION_ICONS: Record<string, React.ReactNode> = {
  home: <Home className="h-4 w-4" aria-hidden="true" />,
  apps: <LayoutGrid className="h-4 w-4" aria-hidden="true" />,
  reports: <FileText className="h-4 w-4" aria-hidden="true" />,
  approvals: <ClipboardCheck className="h-4 w-4" aria-hidden="true" />,
  dashboard: <BarChart3 className="h-4 w-4" aria-hidden="true" />,
};

const CONTEXT_TAB_I18N_MAP: Record<string, Parameters<ReturnType<typeof useI18n>['t']>[0]> = {
  'apps': 'nav.contextTabs.modules',
  'tasks': 'nav.contextTabs.tasks',
  'agtools': 'nav.contextTabs.agtools',
  'reports': 'nav.contextTabs.reports',
  'planning': 'nav.contextTabs.planning',
  'documents': 'nav.contextTabs.documents',
  'dashboard': 'nav.contextTabs.dashboard',
  'm14': 'nav.contextTabs.m14',
  'locations': 'nav.contextTabs.gis',
};

export const AppShell: React.FC<AppShellProps> = ({
  route,
  subTab,
  currentUser,
  isOnline,
  lastSavedAt,
  activeAlertsCount,
  sidebarCollapsed,
  onToggleSidebarCollapsed,
  mobileMenuOpen,
  onSetMobileMenuOpen,
  canGoBack,
  onBack,
  onNavigate,
  onLockSession,
  activeDepartmentCode,
  activeActivityLabel,
  textScale = 'standard',
  onChangeTextScale,
  highContrast = false,
  onChangeHighContrast,
  children,
}) => {
  const { t } = useI18n();
  const contextualTabs = getContextualDestinationTabs(route, currentUser);
  const activeFunctionalArea = resolveActiveFunctionalArea(route);

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col">
      <a href="#bqqu-main-content" className="bqqu-skip-link">
        {t('app.skipToContent')}
      </a>

      <AppHeader
        route={route}
        currentUser={currentUser}
        mobileMenuOpen={mobileMenuOpen}
        onToggleMobileMenu={() => onSetMobileMenuOpen(!mobileMenuOpen)}
        onNavigate={onNavigate}
        isOnline={isOnline}
        lastSavedAt={lastSavedAt}
        activeAlertsCount={activeAlertsCount}
        onLockSession={onLockSession}
      />

      <div className="mx-auto flex w-full max-w-[1440px] flex-1">
        <SidebarNavigation
          route={route}
          currentUser={currentUser}
          activeAlertsCount={activeAlertsCount}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={onToggleSidebarCollapsed}
          onNavigate={onNavigate}
        />

        <MobileNavigationDrawer
          open={mobileMenuOpen}
          onClose={() => onSetMobileMenuOpen(false)}
          route={route}
          currentUser={currentUser}
          activeAlertsCount={activeAlertsCount}
          isOnline={isOnline}
          lastSavedAt={lastSavedAt}
          onNavigate={onNavigate}
          textScale={textScale}
          onChangeTextScale={onChangeTextScale}
          highContrast={highContrast}
          onChangeHighContrast={onChangeHighContrast}
        />

        <main
          id="bqqu-main-content"
          tabIndex={-1}
          className="min-w-0 flex-1 p-3.5 pb-24 sm:p-6 lg:pb-8 focus:outline-none"
        >
          <Breadcrumbs
            route={route}
            subTab={subTab}
            canGoBack={canGoBack}
            onBack={onBack}
            onNavigate={onNavigate}
          />
          <SixAreaContextStrip
            activeAreaId={activeFunctionalArea}
            activeDepartmentCode={activeDepartmentCode}
            activeActivityLabel={activeActivityLabel}
            onSelectAreaRoute={(targetRoute) => onNavigate(targetRoute)}
          />
          {contextualTabs.length > 0 && (
            <nav
              aria-label="Destination sub-workspaces"
              className="mb-4 flex items-center gap-1.5 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1.5 bqqu-scroll no-print"
            >
              {contextualTabs.map((tab) => {
                const i18nKey = CONTEXT_TAB_I18N_MAP[tab.route];
                const label = i18nKey ? t(i18nKey) : tab.label;
                return (
                  <button
                    key={`${tab.route}-${tab.subTab || ''}`}
                    type="button"
                    aria-current={tab.active ? 'page' : undefined}
                    onClick={() => onNavigate(tab.route, tab.subTab)}
                    className={`min-h-[40px] sm:min-h-[34px] rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      tab.active
                        ? 'bg-[#0F2942] text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F2942]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </nav>
          )}
          {children}
        </main>
      </div>

      {/* Mobile / Android WebView Bottom Quick Navigation Bar — Unified 5 Primary Destinations */}
      <nav
        aria-label="Mobile quick navigation"
        className="fixed bottom-0 inset-x-0 z-40 grid grid-cols-5 border-t border-slate-200 bg-white pb-safe lg:hidden no-print"
      >
        {TOP_BAR_LINKS.filter((l) => canAccessRoute(currentUser, l.route)).map((item) => {
          const isActive = isTopBarDestinationActive(item.route, route);
          return (
            <button
              key={item.destinationId}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onNavigate(item.route, item.subTab)}
              className={`flex min-h-[52px] flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium cursor-pointer ${
                isActive ? 'bg-slate-50 font-bold text-[#0F2942]' : 'text-slate-600'
              }`}
            >
              {MOBILE_DESTINATION_ICONS[item.route] || <Home className="h-4 w-4" aria-hidden="true" />}
              <span className="truncate max-w-full px-0.5">{t(item.mobileLabelKey)}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
