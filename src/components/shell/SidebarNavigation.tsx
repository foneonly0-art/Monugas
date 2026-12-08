import React, { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import type { RouteKey, UserAccount } from '../../types/bqqu';
import type { PrimaryDestinationId } from '../../lib/informationArchitecture';
import { getRoleProfile } from '../../lib/permissions';
import {
  getPrimaryDestinationNavGroups,
  getRestrictedAdminNavItems,
  MODULE_ROUTE_TO_CODE,
} from '../../lib/navigation';
import { useI18n } from '../../i18n';
import { renderNavIcon } from './navIcons';

export interface SidebarNavigationProps {
  route: RouteKey;
  currentUser: UserAccount;
  activeAlertsCount: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onNavigate: (route: RouteKey, subTab?: string) => void;
}

const DEST_TITLE_KEYS: Record<PrimaryDestinationId, keyof import('../../i18n/translations').InstitutionalTranslationCatalog> = {
  'DEST-01': 'nav.dest.home',
  'DEST-02': 'nav.dest.activities',
  'DEST-03': 'nav.dest.planningReports',
  'DEST-04': 'nav.dest.approvals',
  'DEST-05': 'nav.dest.performance',
};

export const SidebarNavigation: React.FC<SidebarNavigationProps> = ({
  route,
  currentUser,
  activeAlertsCount,
  collapsed,
  onToggleCollapsed,
  onNavigate,
}) => {
  const { t } = useI18n();
  const groups = getPrimaryDestinationNavGroups(currentUser, activeAlertsCount);
  const { restrictedAdminItems, deviceSystemItems } = getRestrictedAdminNavItems(currentUser);
  const roleProfile = getRoleProfile(currentUser.roleCode);

  const [openGroups, setOpenGroups] = useState<Record<PrimaryDestinationId, boolean>>({
    'DEST-01': true,
    'DEST-02': true,
    'DEST-03': true,
    'DEST-04': true,
    'DEST-05': true,
  });
  const [modulesExpanded, setModulesExpanded] = useState<boolean>(
    () => route in MODULE_ROUTE_TO_CODE && route !== 'm14'
  );

  const toggleGroup = (id: PrimaryDestinationId) => {
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <aside
      aria-label="Workspace sidebar navigation"
      className={`hidden lg:flex flex-col shrink-0 border-r border-slate-200 bg-white no-print transition-[width] duration-150 ${
        collapsed ? 'w-[68px]' : 'w-[268px]'
      }`}
    >
      <div className="flex h-[calc(100vh-56px)] sticky top-14 flex-col justify-between p-2.5">
        {/* Collapse Toggle */}
        <div className={`mb-2 flex items-center ${collapsed ? 'justify-center' : 'justify-between px-1.5'}`}>
          {!collapsed && (
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {t('nav.navigationHeader')}
            </span>
          )}
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar navigation' : 'Collapse sidebar navigation'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-[#0F2942] cursor-pointer"
          >
            {collapsed ? (
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Scrollable Primary Destinations + Separate Restricted Administration */}
        <nav className="flex-1 space-y-3 overflow-y-auto bqqu-scroll pr-0.5">
          {groups.map((group, gIdx) => {
            const groupOpen = openGroups[group.id];
            const localizedGroupTitle = `${gIdx + 1} · ${t(DEST_TITLE_KEYS[group.id])}`;
            return (
              <div key={group.id} className="space-y-0.5">
                {!collapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={groupOpen}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 hover:bg-slate-50 hover:text-[#0F2942] cursor-pointer"
                  >
                    <span>{localizedGroupTitle}</span>
                    <ChevronDown
                      className={`h-3 w-3 transition-transform ${groupOpen ? '' : '-rotate-90'}`}
                      aria-hidden="true"
                    />
                  </button>
                )}

                {(collapsed || groupOpen) && (
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const isActive =
                        route === item.route ||
                        (item.route === 'apps' && route in MODULE_ROUTE_TO_CODE && route !== 'm14');
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => onNavigate(item.route, item.subTab)}
                          title={collapsed ? item.label : undefined}
                          className={`flex w-full items-center ${
                            collapsed ? 'justify-center px-0' : 'justify-between px-2.5'
                          } min-h-[36px] rounded-lg py-1.5 text-left text-xs font-medium cursor-pointer ${
                            isActive
                              ? 'bg-[#0F2942] text-white'
                              : 'text-slate-700 hover:bg-slate-100 hover:text-[#0F2942]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            {renderNavIcon(item.iconKey)}
                            {!collapsed && <span className="truncate">{item.label}</span>}
                          </span>
                          {!collapsed && typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                                isActive ? 'bg-white/20 text-white' : 'bg-emerald-50 text-[#15803D]'
                              }`}
                            >
                              {item.badgeCount}
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {/* Collapsible Individual M01–M15 Subtree inside My Activities */}
                    {!collapsed && group.moduleSubItems && group.moduleSubItems.length > 0 && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => setModulesExpanded((v) => !v)}
                          aria-expanded={modulesExpanded}
                          className="flex w-full items-center justify-between rounded-md px-2.5 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-50 hover:text-[#0F2942] cursor-pointer"
                        >
                          <span>Individual Modules ({group.moduleSubItems.length})</span>
                          <ChevronDown
                            className={`h-3 w-3 transition-transform ${modulesExpanded ? '' : '-rotate-90'}`}
                            aria-hidden="true"
                          />
                        </button>
                        {modulesExpanded && (
                          <div className="mt-0.5 ml-2.5 space-y-0.5 border-l border-slate-200 pl-2">
                            {group.moduleSubItems.map((modItem) => {
                              const modActive = route === modItem.route;
                              return (
                                <button
                                  key={modItem.id}
                                  type="button"
                                  aria-current={modActive ? 'page' : undefined}
                                  onClick={() => onNavigate(modItem.route)}
                                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-medium cursor-pointer ${
                                    modActive
                                      ? 'bg-emerald-50 text-[#15803D] font-semibold'
                                      : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F2942]'
                                  }`}
                                >
                                  {renderNavIcon(modItem.iconKey, 'h-3.5 w-3.5 shrink-0')}
                                  <span className="truncate">{modItem.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Separate Restricted Administration Section (rendered only if user holds admin/governance clearance) */}
          {restrictedAdminItems.length > 0 && (
            <div className="mt-3 border-t border-slate-200 pt-2.5 space-y-0.5">
              {!collapsed && (
                <div className="flex items-center gap-1.5 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-700">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <span>{t('nav.restrictedAdmin')}</span>
                </div>
              )}
              {restrictedAdminItems.map((item) => {
                const isActive = route === item.route;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onNavigate(item.route, item.subTab)}
                    title={collapsed ? item.label : undefined}
                    className={`flex w-full items-center ${
                      collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
                    } min-h-[36px] rounded-lg py-1.5 text-left text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-[#0F2942] text-white'
                        : 'text-slate-700 hover:bg-amber-50/70 hover:text-[#0F2942]'
                    }`}
                  >
                    {renderNavIcon(item.iconKey)}
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          )}

          {/* Device Storage & Profile Utilities */}
          {deviceSystemItems.length > 0 && (
            <div className="mt-2 border-t border-slate-100 pt-2 space-y-0.5">
              {!collapsed && (
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {t('nav.systemStorage')}
                </div>
              )}
              {deviceSystemItems.map((item) => {
                const isActive = route === item.route;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onNavigate(item.route, item.subTab)}
                    title={collapsed ? item.label : undefined}
                    className={`flex w-full items-center ${
                      collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
                    } min-h-[36px] rounded-lg py-1.5 text-left text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-[#0F2942] text-white'
                        : 'text-slate-700 hover:bg-slate-100 hover:text-[#0F2942]'
                    }`}
                  >
                    {renderNavIcon(item.iconKey)}
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </nav>

        {/* Active Operator Footer */}
        <div className="mt-2 border-t border-slate-200 pt-2.5 text-xs">
          {collapsed ? (
            <button
              type="button"
              onClick={() => onNavigate('profile')}
              title={`${currentUser.name} (${roleProfile.label})`}
              className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 font-bold text-[#0F2942] hover:bg-slate-200 cursor-pointer"
            >
              {currentUser.name.slice(0, 2).toUpperCase()}
            </button>
          ) : (
            <div className="px-1">
              <div className="font-semibold text-[#0F2942] truncate">{currentUser.name}</div>
              <div className="text-[11px] text-slate-500 truncate">{roleProfile.label}</div>
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="mt-1.5 text-[11px] font-semibold text-[#15803D] hover:underline cursor-pointer"
              >
                {t('nav.roleMatrix')}
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
