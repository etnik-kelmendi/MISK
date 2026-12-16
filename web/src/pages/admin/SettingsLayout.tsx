import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useLocation } from 'react-router';
import type { AdminArea } from '../../api/types';
import { useUser } from '../../auth/AuthContext';
import { Icon, type IconKey } from '../../components/Icon';
import { SaveStatusProvider } from './settings/SaveStatus';

const TABS: { to: string; key: 'fees' | 'promo' | 'area' | 'notifications' | 'team'; area: AdminArea; icon: IconKey; end?: boolean }[] = [
  { to: '/admin/settings', key: 'fees', area: 'fees', icon: 'euro', end: true },
  // Promo codes (D139) are money, so the roles that may change fees make them.
  { to: '/admin/settings/promo-codes', key: 'promo', area: 'fees', icon: 'tag' },
  { to: '/admin/settings/area', key: 'area', area: 'zones', icon: 'pin' },
  { to: '/admin/settings/notifications', key: 'notifications', area: 'notifications', icon: 'bell' },
  { to: '/admin/settings/team', key: 'team', area: 'team', icon: 'users' },
];

/**
 * The platform's rules in four sections, as in the product demo: a menu on the left, the section on the
 * right. Every change saves by itself, shown by one label at the top. Support (D115) used to be a fifth section;
 * it has its own entry in the main menu now (D123).
 */
export function SettingsLayout() {
  const { t } = useTranslation();
  const user = useUser();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  // On a narrow screen the sections are a row that scrolls sideways: the open one is moved into view.
  useEffect(() => {
    const element = nav.current;
    const current = element?.querySelector<HTMLElement>('a.on');
    if (element && current) element.scrollLeft = current.offsetLeft - (element.clientWidth - current.offsetWidth) / 2;
  }, [pathname]);
  const tabs = TABS.filter((tab) => user.areas?.includes(tab.area) ?? true);
  return (
    <SaveStatusProvider>
      {(label) => (
        <>
          <div className="page-head settings-head">
            <div className="page-title">
              <h1>{t('admin.settings.title')}</h1>
              <p className="page-sub">{t('admin.settings.subtitle')}</p>
            </div>
            {label}
          </div>
          <div className="sgrid">
            <nav ref={nav} className="snav panel" aria-label={t('admin.settings.tabs.label')}>
              {tabs.map((tab) => (
                <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => (isActive ? 'on' : '')}>
                  <Icon name={tab.icon} />
                  {t(`admin.settings.tabs.${tab.key}`)}
                </NavLink>
              ))}
            </nav>
            <div className="stack">
              <Outlet />
            </div>
          </div>
        </>
      )}
    </SaveStatusProvider>
  );
}
