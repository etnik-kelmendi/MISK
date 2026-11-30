import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useLocation } from 'react-router';
import type { AdminArea } from '../../api/types';
import { useUser } from '../../auth/AuthContext';
import { Icon, type IconKey } from '../../components/Icon';
import { SUPPORT_PATH, useSupportInbox } from '../../support/SupportInboxContext';
import { SaveStatusProvider } from './settings/SaveStatus';

const TABS: { to: string; key: 'fees' | 'area' | 'notifications' | 'team' | 'support'; area: AdminArea; icon: IconKey; end?: boolean }[] = [
  { to: '/admin/settings', key: 'fees', area: 'fees', icon: 'euro', end: true },
  { to: '/admin/settings/area', key: 'area', area: 'zones', icon: 'pin' },
  { to: '/admin/settings/notifications', key: 'notifications', area: 'notifications', icon: 'bell' },
  { to: '/admin/settings/team', key: 'team', area: 'team', icon: 'users' },
  { to: SUPPORT_PATH, key: 'support', area: 'support', icon: 'chat' },
];

/**
 * The platform's rules in four sections, as in the product demo: a menu on the left, the section on the
 * right. Every change saves by itself, shown by one label at the top. The fifth, Support (D115), has nothing to
 * save, so it goes without that label.
 */
export function SettingsLayout() {
  const { t } = useTranslation();
  const user = useUser();
  const { pathname } = useLocation();
  const { unread } = useSupportInbox();
  const support = pathname.startsWith(SUPPORT_PATH);
  const nav = useRef<HTMLElement>(null);
  // On a narrow screen the sections are a row that scrolls sideways: the open one is moved into view.
  useEffect(() => {
    const element = nav.current;
    const current = element?.querySelector<HTMLElement>('a.on');
    if (element && current) element.scrollLeft = current.offsetLeft - (element.clientWidth - current.offsetWidth) / 2;
  }, [pathname, unread]);
  const tabs = TABS.filter((tab) => user.areas?.includes(tab.area) ?? true);
  return (
    <SaveStatusProvider>
      {(label) => (
        <>
          <div className="settings-head">
            <div>
              <h1>{t('admin.settings.title')}</h1>
              <p className="small muted">{t(support ? 'admin.support.intro' : 'admin.settings.subtitle')}</p>
            </div>
            {!support && label}
          </div>
          <div className="sgrid">
            <nav ref={nav} className="snav panel" aria-label={t('admin.settings.tabs.label')}>
              {tabs.map((tab) => (
                <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => (isActive ? 'on' : '')}>
                  <Icon name={tab.icon} />
                  {t(`admin.settings.tabs.${tab.key}`)}
                  {tab.key === 'support' && unread > 0 && (
                    <>
                      <span className="nav-badge" aria-hidden="true">
                        {unread > 99 ? '99+' : unread}
                      </span>
                      <span className="visually-hidden">{t('admin.support.unread', { count: unread })}</span>
                    </>
                  )}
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
