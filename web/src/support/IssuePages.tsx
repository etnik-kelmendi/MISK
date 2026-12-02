import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useParams } from 'react-router';
import { useApi } from '../api/ApiContext';
import { useMarket } from '../api/MarketContext';
import type { OwnIssue, OwnIssueThread, SupportMessage } from '../api/types';
import { useResource } from '../api/useResource';
import { ErrorText } from '../components/ErrorText';
import { Icon } from '../components/Icon';
import { ResourceState } from '../components/ResourceState';
import { dateTime } from '../lib/format';
import { useAction } from '../lib/useAction';
import { AppHeader } from '../shells/Shells';
import { messageDate } from './messages';
import { SupportMessages } from './SupportMessages';
import { SUPPORT_MESSAGE_MAX, useThread } from './useThread';

/** Help & support in each app; "Chat with us" is at <base>/chat, reported issues at <base>/issues (D126). */
export const CUSTOMER_HELP_PATH = '/profile/help';
export const PRO_HELP_PATH = '/pro/profile/help';

/** Where a reported issue's booking opens in this app. */
const bookingLink = (base: string, bookingId: string) =>
  base === PRO_HELP_PATH ? `/pro/jobs/${encodeURIComponent(bookingId)}` : `/bookings/${encodeURIComponent(bookingId)}`;

/** Conversations ("Chat with us") and Reported issues, the two parts of the person's support (D126). */
export function SupportCenterTabs({ base }: { base: string }) {
  const { t } = useTranslation();
  return (
    <nav className="seg seg-full support-center-tabs" aria-label={t('supportCenter.tabs')}>
      <NavLink to={`${base}/chat`} className={({ isActive }) => (isActive ? 'on' : '')}>
        {t('supportCenter.conversations')}
      </NavLink>
      <NavLink to={`${base}/issues`} className={({ isActive }) => (isActive ? 'on' : '')}>
        {t('supportCenter.issues')}
      </NavLink>
    </nav>
  );
}

/** "Open" or "Resolved". */
function IssueState({ open }: { open: boolean }) {
  const { t } = useTranslation();
  return <span className={`badge ${open ? 'r' : 'g'}`}>{t(open ? 'supportCenter.open' : 'supportCenter.resolved')}</span>;
}

/**
 * Reported issues (D126): the problems the person reported, each a conversation of its own with MISK support, newest
 * message first, with what the team wrote that they have not read.
 */
export function IssueListPage({ base = CUSTOMER_HELP_PATH }: { base?: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const load = useCallback(() => api.get<{ issues: OwnIssue[] }>('/support/issues'), [api]);
  const { state, reload } = useResource(load);
  return (
    <>
      <AppHeader title={t('supportCenter.title')} back={base} />
      <div className="body">
        <SupportCenterTabs base={base} />
        <p className="small muted">{t('supportCenter.issuesIntro')}</p>
        <ResourceState state={state} reload={reload}>
          {({ issues }) =>
            issues.length === 0 ? (
              <p className="card small muted center" role="status">
                {t('supportCenter.issuesEmpty')}
              </p>
            ) : (
              <ul className="lgroup plist" aria-label={t('supportCenter.issues')}>
                {issues.map((issue) => (
                  <li key={issue.id}>
                    <Link className="lrow support-issue-row" to={`${base}/issues/${encodeURIComponent(issue.id)}`}>
                      <span className="grow">
                        <span className="block">
                          {issue.bookingNumber} · {issue.serviceName}
                        </span>
                        <span className="block tiny muted">
                          {issue.lastMessageAt ? messageDate(issue.lastMessageAt, timezone) : dateTime(issue.startsAt, timezone)}
                        </span>
                      </span>
                      {(issue.unread ?? 0) > 0 && (
                        <>
                          <span className="nav-badge" aria-hidden="true">
                            {issue.unread}
                          </span>
                          <span className="visually-hidden">{t('supportCenter.unread', { count: issue.unread })}</span>
                        </>
                      )}
                      <IssueState open={issue.open} />
                      <Icon name="chevR" />
                    </Link>
                  </li>
                ))}
              </ul>
            )
          }
        </ResourceState>
      </div>
    </>
  );
}

/**
 * One reported issue's conversation with MISK support (D126): the report with its photos first, the team's replies and
 * what it did (a refund, a revisit, resolved), and a reply field, so no separate support chat is needed. It stays open
 * to read and answer once resolved. Opened from Reported issues, the booking, or a notification.
 */
export function IssueChatPage({ base = CUSTOMER_HELP_PATH }: { base?: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const { id = '' } = useParams();
  const path = `/support/issues/${encodeURIComponent(id)}`;
  const { state, reload, add, loadOlder, older } = useThread<OwnIssueThread>({ side: 'customer', path, readPath: `${path}/read` });
  const [text, setText] = useState('');
  const action = useAction();
  const sending = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const lastId = state.status === 'ready' ? state.data.messages.at(-1)?.id : undefined;
  const issue = state.status === 'ready' ? state.data.issue : null;

  // New messages scroll into view; earlier ones loaded above do not.
  useEffect(() => {
    if (lastId) end.current?.scrollIntoView?.({ block: 'end' });
  }, [lastId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = text.trim();
    if (!body || sending.current) return;
    sending.current = true;
    const result = await action.run(() => api.post<{ message: SupportMessage }>(`${path}/messages`, { body }));
    sending.current = false;
    // Kept when sending failed, and when something else was typed meanwhile.
    if (!result) return;
    setText((current) => (current === text ? '' : current));
    add(result.message);
  }

  if (state.status === 'error' && state.missing) {
    return (
      <>
        <AppHeader title={t('supportCenter.issues')} back={`${base}/issues`} />
        <div className="body">
          <p role="alert">{t('supportCenter.notFound')}</p>
          <Link to={`${base}/issues`}>{t('supportCenter.backToIssues')}</Link>
        </div>
      </>
    );
  }

  return (
    <div className="chat support-app">
      <AppHeader title={issue ? issue.bookingNumber : t('supportCenter.issues')} back={`${base}/issues`} />
      <ResourceState state={state} reload={reload}>
        {({ messages, hasMore, issue: current }) => (
          <>
            <div className="chat-body" role="log" aria-live="polite" aria-label={t('chat.conversation', { name: t('supportChat.name') })}>
              <div className="card row gap8 support-issue-head">
                <span className="grow">
                  <span className="b block">{current.serviceName}</span>
                  <Link className="small" to={bookingLink(base, current.bookingId)}>
                    {t('supportCenter.viewBooking')}
                  </Link>
                </span>
                <IssueState open={current.open} />
              </div>
              {!current.open && <p className="tiny muted center">{t('supportCenter.resolvedNote')}</p>}
              {hasMore && (
                <button type="button" className="mini-btn support-earlier" disabled={older.busy} onClick={() => void loadOlder()}>
                  {t('supportChat.earlier')}
                </button>
              )}
              <ErrorText error={older.error} />
              <SupportMessages
                messages={messages}
                side="customer"
                nameOf={(message) => (message.from === 'customer' ? t('chat.you') : t('supportChat.name'))}
              />
              <div ref={end} />
            </div>
            <div className="chat-foot">
              <form className="row gap8" onSubmit={(event) => void submit(event)}>
                <label htmlFor="issue-input" className="visually-hidden">
                  {t('chat.message', { name: t('supportChat.name') })}
                </label>
                <input
                  id="issue-input"
                  className="chat-input"
                  maxLength={SUPPORT_MESSAGE_MAX}
                  autoComplete="off"
                  placeholder={t('chat.placeholder', { name: t('supportChat.name') })}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
                <button type="submit" className="iconbtn send" aria-label={t('chat.send')} disabled={action.busy || !text.trim()}>
                  <Icon name="arrowR" />
                </button>
              </form>
              <ErrorText error={action.error} />
            </div>
          </>
        )}
      </ResourceState>
    </div>
  );
}
