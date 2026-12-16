import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useApi } from '../api/ApiContext';
import { useAuth, useUser } from '../auth/AuthContext';
import { DarkModeButton } from '../components/DarkModeSwitch';
import { Icon, type IconKey } from '../components/Icon';
import { usePolling } from '../lib/usePolling';
import { canOpen, firstSettingsTab } from '../auth/AreaGuard';
import { InboxProvider, useInbox } from '../inbox/InboxContext';
import { NewMessageBanner } from '../inbox/NewMessageBanner';
import { SUPPORT_PATH, SupportInboxProvider, useSupportInbox } from '../support/SupportInboxContext';
import { AdminLanguageMenu } from './AdminLanguageMenu';

interface Tab {
  to: string;
  icon: IconKey;
  label: string;
  end?: boolean;
  /** Unread messages, shown as a number on the tab. */
  badge?: number;
}

function TabBar({ tabs, label }: { tabs: Tab[]; label: string }) {
  return (
    <nav className="tabbar" aria-label={label}>
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => (isActive ? 'on' : '')}>
          <span className="tab-icon">
            <Icon name={tab.icon} />
            {tab.badge ? (
              <span className="tab-badge" aria-hidden="true">
                {tab.badge > 9 ? '9+' : tab.badge}
              </span>
            ) : null}
          </span>
          <span>{tab.label}</span>
          {tab.badge ? <span className="visually-hidden">{`, ${tab.badge}`}</span> : null}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * The customer menu (D89): Home, Bookings, Plans and Profile, for every account. Messages are opened from the
 * bell on Home and from Profile. A pro gets back to their pro app from the button at the top of Profile (D103).
 */
function CustomerTabs() {
  const { t } = useTranslation();
  return (
    <TabBar
      label={t('nav.customer')}
      tabs={[
        { to: '/', icon: 'home', label: t('nav.home'), end: true },
        { to: '/bookings', icon: 'list', label: t('nav.bookings') },
        { to: '/plans', icon: 'repeat', label: t('nav.plans') },
        { to: '/profile', icon: 'user', label: t('nav.profile') },
      ]}
    />
  );
}

/** The phone-first frame of the customer app. */
export function CustomerShell() {
  return (
    <InboxProvider>
      <div className="app-frame">
        <main className="app-body">
          <NewMessageBanner messagesPath="/messages" />
          <Outlet />
        </main>
        <CustomerTabs />
      </div>
    </InboxProvider>
  );
}

function ProTabs() {
  const { t } = useTranslation();
  const { inbox } = useInbox();
  return (
    <TabBar
      label={t('nav.pro')}
      tabs={[
        { to: '/pro', icon: 'list', label: t('nav.jobs'), end: true },
        { to: '/pro/week', icon: 'calendar', label: t('nav.week') },
        { to: '/pro/earnings', icon: 'euro', label: t('nav.earnings') },
        { to: '/pro/messages', icon: 'chat', label: t('nav.messages'), badge: inbox?.unread },
        { to: '/pro/profile', icon: 'user', label: t('nav.profile') },
      ]}
    />
  );
}

/** The phone-first frame of the pro app, with its dark header colour. */
export function ProShell() {
  return (
    <InboxProvider>
      <div className="app-frame pro">
        <main className="app-body">
          <NewMessageBanner messagesPath="/pro/messages" />
          <Outlet />
        </main>
        <ProTabs />
      </div>
    </InboxProvider>
  );
}

/** A page's header. `back` is the page its back button opens; `onBack` instead decides when it is tapped. */
export function AppHeader({ title, back, onBack, right }: { title: string; back?: string; onBack?: () => void; right?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <header className="appbar">
      {back && (
        <Link to={back} className="iconbtn" aria-label={t('common.back')}>
          <Icon name="chevL" />
        </Link>
      )}
      {onBack && (
        <button type="button" className="iconbtn" aria-label={t('common.back')} onClick={onBack}>
          <Icon name="chevL" />
        </button>
      )}
      <h1>{title}</h1>
      {right}
    </header>
  );
}

/** How often the menu checks for new pro applications. */
const BADGE_REFRESH_MS = 60_000;

/** Pro applications waiting for the team, for the red badge in the menu; 0 when it cannot be loaded. */
function useApplicationsWaiting() {
  const api = useApi();
  const location = useLocation();
  const [count, setCount] = useState(0);
  const refresh = useCallback(() => {
    api.get<{ applications: number }>('/admin/badges').then(
      (result) => setCount(result.applications),
      // The badge is a hint; the Providers page shows the real list, so a failed check is only logged.
      (error: unknown) => console.warn('Could not load the applications badge', error),
    );
  }, [api]);
  // Check again after every page change, so approving an application updates the badge.
  useEffect(refresh, [refresh, location.pathname, location.search]);
  usePolling(refresh, BADGE_REFRESH_MS);
  return count;
}

/** The desktop control panel for the MISK team. Every page announces new support messages (D115). */
export function AdminShell() {
  const user = useUser();
  return (
    <SupportInboxProvider active={canOpen(user, 'support')}>
      <AdminFrame />
    </SupportInboxProvider>
  );
}

/** One entry of the control panel menu. `badge` is the red number, with the text a screen reader hears instead. */
interface AdminLink extends Omit<Tab, 'badge'> {
  key: 'overview' | 'bookings' | 'providers' | 'users' | 'plans' | 'catalogue' | 'support' | 'settings';
  show: boolean;
  badge?: { text: string; label: string };
}

function AdminFrame() {
  const { t } = useTranslation();
  const { logout } = useAuth();
  const user = useUser();
  const navigate = useNavigate();
  const waiting = useApplicationsWaiting();
  const { unread } = useSupportInbox();
  const { pathname } = useLocation();
  const inSettings = pathname === '/admin/settings' || pathname.startsWith('/admin/settings/');
  // On a phone the menu is one row that scrolls sideways; the open page's entry is brought into view (D155).
  const menuRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = menuRow.current;
    const current = row?.querySelector<HTMLElement>('a.on');
    if (row && current && row.scrollWidth > row.clientWidth) {
      row.scrollLeft = current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2;
    }
  }, [pathname]);
  // Support fills the height of the screen, so its two columns end where the screen does.
  const inSupport = pathname === SUPPORT_PATH || pathname.startsWith(`${SUPPORT_PATH}/`);
  // Each team role sees only the parts it may open (D35); the API checks the same on every request.
  const settingsTab = firstSettingsTab(user);
  const links: AdminLink[] = [
    {
      key: 'overview',
      to: '/admin',
      icon: 'chart',
      label: t('admin.nav.overview'),
      end: true,
      show: canOpen(user, 'overview'),
    },
    {
      key: 'bookings',
      to: '/admin/bookings',
      icon: 'calendar',
      label: t('admin.nav.bookings'),
      show: canOpen(user, 'bookings'),
    },
    {
      key: 'providers',
      to: '/admin/providers',
      badge: waiting > 0 ? { text: String(waiting), label: t('admin.pros.menuBadge', { count: waiting }) } : undefined,
      icon: 'users',
      label: t('admin.nav.providers'),
      show: canOpen(user, 'providers'),
    },
    {
      key: 'users',
      to: '/admin/users',
      icon: 'user',
      label: t('admin.nav.users'),
      show: canOpen(user, 'users'),
    },
    {
      key: 'plans',
      to: '/admin/plans',
      icon: 'repeat',
      label: t('admin.nav.plans'),
      show: canOpen(user, 'plans'),
    },
    {
      key: 'catalogue',
      to: '/admin/catalogue',
      icon: 'grid',
      label: t('admin.nav.catalogue'),
      show: canOpen(user, 'catalogue'),
    },
    {
      key: 'support',
      to: SUPPORT_PATH,
      icon: 'chat',
      label: t('admin.nav.support'),
      show: canOpen(user, 'support'),
      badge:
        unread > 0 ? { text: unread > 99 ? '99+' : String(unread), label: t('admin.support.menuBadge', { count: unread }) } : undefined,
    },
    {
      key: 'settings',
      to: settingsTab ?? '/admin/settings',
      icon: 'sliders',
      label: t('admin.nav.settings'),
      show: settingsTab !== null,
    },
  ];
  return (
    <div className={inSupport ? 'admin fill' : 'admin'}>
      <nav className="aside" aria-label={t('admin.nav.label')}>
        <div className="logo">
          <span className="logo-mark">
            <Icon name="leaf" />
          </span>
          <span>{t('admin.title')}</span>
        </div>
        {/* One column on a desktop; one row that scrolls sideways on a phone, never the page (D155). */}
        <div ref={menuRow} className="aside-links">
          {links
            .filter((link) => link.show)
            .map((link) => (
              // Settings leads to the first tab the role may open, and stays marked on its other tabs.
              <NavLink
                key={link.key}
                to={link.to}
                end={link.end}
                className={({ isActive }) => (isActive || (link.key === 'settings' && inSettings) ? 'on' : '')}
              >
                <Icon name={link.icon} />
                <span>{link.label}</span>
                {link.badge && (
                  <>
                    <span className="nav-badge" aria-hidden="true">
                      {link.badge.text}
                    </span>
                    <span className="visually-hidden">{link.badge.label}</span>
                  </>
                )}
              </NavLink>
            ))}
        </div>
      </nav>
      <div className="admin-content">
        <header className="admin-top">
          <span className="badge b signed-in">
            <Icon name="user" /> {t('admin.signedIn', { name: user.email ?? user.username ?? '' })}
          </span>
          <AdminLanguageMenu />
          <DarkModeButton />
          <button type="button" className="abtn ghost" onClick={() => void logout().then(() => navigate('/admin/login'))}>
            <Icon name="logout" /> {t('common.signOut')}
          </button>
        </header>
        <main className="amain">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
