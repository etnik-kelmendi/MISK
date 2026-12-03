import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, matchPath, useLocation } from 'react-router';
import { useApi } from '../api/ApiContext';
import type { SupportArrival, SupportKind, SupportUnread, User } from '../api/types';
import { Icon } from '../components/Icon';
import { Avatar } from '../components/Photos';
import { usePolling } from '../lib/usePolling';
import { fullName } from '../pages/admin/UsersPage';
import { isNewer } from './messages';

/** How often an open page of the control panel checks for new support messages. */
export const SUPPORT_REFRESH_MS = 15_000;
/** How long a notification stays, unless the pointer or the focus is on it. */
export const NOTICE_MS = 10_000;
const MAX_NOTICES = 3;
/** Where Support lives in the menu (D123). The earlier /admin/settings/support addresses redirect here. */
export const SUPPORT_PATH = '/admin/support';
/** The Reported issues tab of Support (D126); "Chat with us" conversations are at SUPPORT_PATH. */
export const ISSUES_PATH = `${SUPPORT_PATH}/issues`;

/** Where a conversation opens in the control panel. */
export const conversationPath = (kind: SupportKind | undefined, id: string) =>
  `${kind === 'issue' ? ISSUES_PATH : SUPPORT_PATH}/${encodeURIComponent(id)}`;

/** Finance opens Support for reported issues only (D126); the API checks the same. */
export const seesConversations = (user: User) => user.adminRole !== 'finance';

interface SupportInbox {
  /** Unread messages from customers and pros, for the menu, and per tab of Support (D126). */
  unread: number;
  unreadGeneral: number;
  unreadIssues: number;
  /** Open cases per tab of Support (D133): conversations waiting for the team, reported issues not resolved. */
  openGeneral: number;
  openIssues: number;
  /** The newest message a customer sent: when it changes, there is something new to load. */
  newestId: string;
  /** Checks again at once, e.g. after a conversation was marked read. */
  refresh: () => void;
  /** Takes away the notification of a conversation that is open now. */
  dismiss: (conversationId: string) => void;
}

const NOTHING: SupportInbox = {
  unread: 0,
  unreadGeneral: 0,
  unreadIssues: 0,
  openGeneral: 0,
  openIssues: 0,
  newestId: '0',
  refresh: () => undefined,
  dismiss: () => undefined,
};
const SupportInboxContext = createContext<SupportInbox>(NOTHING);

export const useSupportInbox = () => useContext(SupportInboxContext);

/** The conversation open in the control panel, from the address; undefined on every other page. */
function useOpenConversation(): string | undefined {
  const { pathname } = useLocation();
  const issue = matchPath(`${ISSUES_PATH}/:id`, pathname)?.params.id;
  if (issue) return issue;
  const general = matchPath(`${SUPPORT_PATH}/:id`, pathname)?.params.id;
  return general === 'issues' ? undefined : general;
}

/** One new message: who wrote, how it begins, and a way to open or close it. */
function Notice({ arrival, onDismiss }: { arrival: SupportArrival; onDismiss: (conversationId: string) => void }) {
  const { t } = useTranslation();
  const [held, setHeld] = useState(false);
  const { conversationId } = arrival;
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => onDismiss(conversationId), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [held, conversationId, onDismiss]);
  const name = fullName(arrival) || t('admin.users.noName');
  // A reported issue (D126) says so, so the team knows at once which tab it is in.
  const title = t(arrival.kind === 'issue' ? 'admin.support.noticeIssue' : 'admin.support.notice', { name });
  return (
    <div
      className="admin-notice"
      role="status"
      aria-label={title}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <Avatar name={name} photoId={arrival.photoId} size="sm" />
      <Link to={conversationPath(arrival.kind, conversationId)} className="grow" onClick={() => onDismiss(conversationId)}>
        <span className="b small">{title}</span>
        <span className="small admin-notice-text">{arrival.preview ?? t('admin.support.reportWithoutText')}</span>
      </Link>
      <button
        type="button"
        className="iconbtn"
        aria-label={t('admin.support.noticeClose', { name })}
        onClick={() => onDismiss(conversationId)}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}

/**
 * Keeps the team's unread support messages fresh on every page of the control panel (D115) and announces new ones:
 * never those that were there when the panel was opened, and not the conversation on screen. Only for team roles
 * that may open Support (`active`); the others do not check at all.
 */
export function SupportInboxProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const api = useApi();
  const open = useOpenConversation();
  const [latest, setLatest] = useState({ unread: 0, unreadGeneral: 0, unreadIssues: 0, openGeneral: 0, openIssues: 0, newestId: '0' });
  const [notices, setNotices] = useState<SupportArrival[]>([]);
  const openId = useRef(open);
  const known = useRef<string | null>(null);
  const running = useRef(false);
  const again = useRef(false);

  useEffect(() => {
    openId.current = open;
  }, [open]);

  const refresh = useCallback(() => {
    if (!active) return;
    // Asked for while a check runs (a conversation was just read): that answer may be the old one, so check once more.
    again.current = true;
    if (running.current) return;
    running.current = true;
    const run = async () => {
      while (again.current) {
        again.current = false;
        const after = known.current;
        const answer = await api.get<SupportUnread>(`/admin/support/unread${after === null ? '' : `?after=${after}`}`);
        setLatest({
          unread: answer.unread,
          unreadGeneral: answer.unreadGeneral ?? answer.unread,
          unreadIssues: answer.unreadIssues ?? 0,
          openGeneral: answer.openGeneral ?? 0,
          openIssues: answer.openIssues ?? 0,
          newestId: answer.newestId,
        });
        // The first answer is what was there already.
        if (after !== null) {
          const arrived = answer.arrived.filter((a) => a.conversationId !== openId.current);
          if (arrived.length > 0) {
            setNotices((current) =>
              [...arrived, ...current.filter((n) => !arrived.some((a) => a.conversationId === n.conversationId))].slice(0, MAX_NOTICES),
            );
          }
        }
        if (after === null || isNewer(answer.newestId, after)) known.current = answer.newestId;
      }
    };
    run()
      // The badge is a hint and the next check tries again; a page that loads data notices an ended session.
      .catch((error: unknown) => console.warn('Could not check for new support messages', error))
      .finally(() => {
        running.current = false;
      });
  }, [api, active]);

  useEffect(refresh, [refresh]);
  usePolling(refresh, SUPPORT_REFRESH_MS, active);
  // Coming back to the tab checks at once.
  useEffect(() => {
    if (!active) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [active, refresh]);

  const dismiss = useCallback(
    (conversationId: string) => setNotices((current) => current.filter((n) => n.conversationId !== conversationId)),
    [],
  );

  const value = useMemo(() => ({ ...latest, refresh, dismiss }), [latest, refresh, dismiss]);
  const shown = notices.filter((notice) => notice.conversationId !== open);
  return (
    <SupportInboxContext.Provider value={value}>
      {children}
      {active && (
        // Always there, so screen readers announce what is put into it.
        <div className="admin-notices" aria-live="polite">
          {shown.map((notice) => (
            <Notice key={notice.id} arrival={notice} onDismiss={dismiss} />
          ))}
        </div>
      )}
    </SupportInboxContext.Provider>
  );
}
