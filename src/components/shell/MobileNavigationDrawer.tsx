import React, { useEffect } from 'react';
import { Lock, X } from 'lucide-react';
import type { RouteKey, UserAccount } from '../../types/bqqu';
import { getRoleProfile } from '../../lib/permissions';
import {
  getPrimaryDestinationNavGroups,
  getRestrictedAdminNavItems,
  MODULE_ROUTE_TO_CODE,
} from '../../lib/navigation';
import { useI18n } from '../../i18n';
import { IconButton, LanguageAndA11yControls, OfflineStatusIndicator } from '../ui';
import { renderNavIcon } from './navIcons';

export interface MobileNavigationDrawerProps {
  open: boolean;
  onClose: () => void;
  route: RouteKey;
  currentUser: UserAccount;
  activeAlertsCount: number;
  isOnline: boolean;
  lastSavedAt: number;
  onNavigate: (route: RouteKey, subTab?: string) => void;
  textScale?: 'standard' | 'large';
  onChangeTextScale?: (scale: 'standard' | 'large') => void;
  highContrast?: boolean;
  onChangeHighContrast?: (hc: boolean) => void;
}

export const MobileNavigationDrawer: React.FC<MobileNavigationDrawerProps> = ({
  open,
  onClose,
  route,
  currentUser,
  activeAlertsCount,
  isOnline,
  lastSavedAt,
  onNavigate,
  textScale = 'standard',
  onChangeTextScale,
  highContrast = false,
  onChangeHighContrast,
}) => {
  const { language, setLanguage, t } = useI18n();
  const groups = getPrimaryDestinationNavGroups(currentUser, activeAlertsCount);
  const { restrictedAdminItems, deviceSystemItems } = getRestrictedAdminNavItems(currentUser);
  const roleProfile = getRoleProfile(currentUser.roleCode);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex lg:hidden no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Workspace mobile navigation"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer Panel */}
      <div className="relative z-10 flex h-full w-[84vw] max-w-[320px] flex-col bg-white shadow-2xl pt-safe pb-safe">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <div className="text-sm font-bold text-[#0F2942]">{t('app.name')}</div>
            <div className="text-[11px] text-slate-500">{t('app.tagline')}</div>
          </div>
          <IconButton aria-label="Close navigation menu" size="sm" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </IconButton>
        </div>

        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 space-y-2">
          <OfflineStatusIndicator
            isOnline={isOnline}
            lastSavedAt={lastSavedAt}
            onClick={() => {
              onNavigate('storage');
              onClose();
            }}
          />
          {onChangeTextScale && onChangeHighContrast && (
            <LanguageAndA11yControls
              language={language}
              onChangeLanguage={setLanguage}
              textScale={textScale}
              onChangeTextScale={onChangeTextScale}
              highContrast={highContrast}
              onChangeHighContrast={onChangeHighContrast}
              compact
            />
          )}
        </div>

        <nav className="flex-1 space-y-4 overflow-y-auto bqqu-scroll p-3">
          {groups.map((group) => (
            <div key={group.id} className="space-y-1">
              <div className="px-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {group.title}
              </div>
              {group.items.map((item) => {
                const isActive =
                  route === item.route ||
                  (item.route === 'apps' && route in MODULE_ROUTE_TO_CODE && route !== 'm14');
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => {
                      onNavigate(item.route, item.subTab);
                      onClose();
                    }}
                    className={`flex min-h-[44px] w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-[#0F2942] text-white'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      {renderNavIcon(item.iconKey)}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                      <span className="font-mono text-[11px] font-bold tabular-nums">
                        {item.badgeCount}
                      </span>
                    )}
                  </button>
                );
              })}

              {group.moduleSubItems && group.moduleSubItems.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5 pt-1 pl-1">
                  {group.moduleSubItems.map((modItem) => {
                    const modActive = route === modItem.route;
                    return (
                      <button
                        key={modItem.id}
                        type="button"
                        onClick={() => {
                          onNavigate(modItem.route);
                          onClose();
                        }}
                        className={`flex min-h-[40px] items-center gap-1.5 rounded-md border px-2 py-1 text-left text-[11px] font-medium cursor-pointer ${
                          modActive
                            ? 'border-[#15803D] bg-emerald-50 text-[#15803D] font-semibold'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="font-mono font-bold text-[#0F2942]">{modItem.shortLabel}</span>
                        <span className="truncate">{modItem.label.replace(`${modItem.shortLabel} · `, '')}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}

          {restrictedAdminItems.length > 0 && (
            <div className="border-t border-slate-200 pt-3 space-y-1">
              <div className="flex items-center gap-1.5 px-2 text-[10px] font-bold uppercase tracking-wider text-amber-700">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>{t('nav.restrictedAdmin')}</span>
              </div>
              {restrictedAdminItems.map((item) => {
                const isActive = route === item.route;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.route, item.subTab);
                      onClose();
                    }}
                    className={`flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-[#0F2942] text-white'
                        : 'text-slate-700 hover:bg-amber-50/70'
                    }`}
                  >
                    {renderNavIcon(item.iconKey)}
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {deviceSystemItems.length > 0 && (
            <div className="border-t border-slate-100 pt-2.5 space-y-1">
              <div className="px-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {t('nav.systemStorage')}
              </div>
              {deviceSystemItems.map((item) => {
                const isActive = route === item.route;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.route, item.subTab);
                      onClose();
                    }}
                    className={`flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer ${
                      isActive
                        ? 'bg-[#0F2942] text-white'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {renderNavIcon(item.iconKey)}
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </nav>

        <div className="border-t border-slate-200 p-3 text-xs">
          <div className="font-semibold text-[#0F2942] truncate">{currentUser.name}</div>
          <div className="text-[11px] text-slate-500 truncate">{roleProfile.label}</div>
          <button
            type="button"
            onClick={() => {
              onNavigate('profile');
              onClose();
            }}
            className="mt-1.5 text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
          >
            {t('nav.roleMatrix')}
          </button>
        </div>
      </div>
    </div>
  );
};
