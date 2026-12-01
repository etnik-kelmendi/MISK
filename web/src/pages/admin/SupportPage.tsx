import type { TFunction } from 'i18next';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type { AdminSupportThread, SupportConversation, SupportConversationRow, SupportMessage } from '../../api/types';
import { useApiErrorHandler } from '../../api/useResource';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { Avatar } from '../../components/Photos';
import { ResourceState } from '../../components/ResourceState';
import { useAction } from '../../lib/useAction';
import { usePolling } from '../../lib/usePolling';
import { SUPPORT_PATH, SUPPORT_REFRESH_MS, useSupportInbox } from '../../support/SupportInboxContext';
import { SupportMessages } from '../../support/SupportMessages';
import { messageDate, refreshList, type ConversationPage } from '../../support/messages';
import { SUPPORT_MESSAGE_MAX, useThread } from '../../support/useThread';
import { fullName } from './UsersPage';

const SEARCH_DELAY_MS = 250;
/** The longest name search the API takes. */
const SEARCH_MAX = 100;
/** Scrolled this close to the end of the messages counts as reading along. */
const NEAR_END_PX = 80;

function personName(person: Pick<SupportConversation, 'firstName' | 'lastName' | 'account'>, t: TFunction): string {
  return fullName(person) || t(person.account === 'closed' ? 'admin.users.closedAccount' : 'admin.users.noName');
}

type ListState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; q: string; data: ConversationPage };

/** The conversations that match `q`, newest message first, kept fresh; "Show more" adds older ones below. */
function useConversations(q: string) {
  const api = useApi();
  const handleError = useApiErrorHandler();
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const more = useAction();
  const ticket = useRef(0);

  const page = useCallback(
    (before?: string) => {
      const search = new URLSearchParams();
      if (q) search.set('q', q);
      if (before) search.set('before', before);
      return api.get<ConversationPage>(`/admin/support/conversations?${search.toString()}`);
    },
    [api, q],
  );

  const refresh = useCallback(() => {
    ticket.current += 1;
    const mine = ticket.current;
    page().then(
      (data) => {
        if (mine !== ticket.current) return;
        setState((previous) => ({
          status: 'ready',
          q,
          data: previous.status === 'ready' && previous.q === q ? refreshList(previous.data, data) : data,
        }));
      },
      (error: unknown) => {
        if (mine !== ticket.current) return;
        handleError(error);
        // A list that is already shown stays; the next check tries again.
        setState((previous) => (previous.status === 'ready' && previous.q === q ? previous : { status: 'error' }));
      },
    );
  }, [page, q, handleError]);

  useEffect(refresh, [refresh]);
  // An answer still under way when the page is left is dropped.
  useEffect(
    () => () => {
      ticket.current += 1;
    },
    [],
  );
  usePolling(refresh, SUPPORT_REFRESH_MS);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    refresh();
  }, [refresh]);

  const last = state.status === 'ready' ? state.data.conversations.at(-1)?.lastMessageId : undefined;
  async function showMore() {
    if (!last || more.busy) return;
    const next = await more.run(() => page(last));
    if (!next) return;
    setState((previous) => {
      // Only below the row it was asked for: the list may have been searched or loaded again meanwhile.
      if (previous.status !== 'ready' || previous.q !== q || previous.data.conversations.at(-1)?.lastMessageId !== last) return previous;
      const shown = new Set(previous.data.conversations.map((row) => row.id));
      const added = next.conversations.filter((row) => !shown.has(row.id));
      return { ...previous, data: { conversations: [...previous.data.conversations, ...added], hasMore: next.hasMore } };
    });
  }

  return { state, refresh, retry, showMore, more };
}

/** One conversation in the list: picture, name, time and beginning of the latest message, and what is unread. */
function ConversationRow({ row, selected }: { row: SupportConversationRow; selected: boolean }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const name = personName(row, t);
  return (
    <li>
      <Link
        to={`${SUPPORT_PATH}/${row.id}`}
        id={`support-row-${row.id}`}
        className={`support-row ${selected ? 'on' : ''} ${row.unread > 0 ? 'unread' : ''}`}
        aria-current={selected ? 'true' : undefined}
      >
        <Avatar name={name} photoId={row.photoId} size="sm" />
        <span className="grow">
          <span className="support-row-line">
            <span className="support-row-name">{name}</span>
            {row.unread > 0 && (
              <>
                <span className="nav-badge" aria-hidden="true">
                  {row.unread > 99 ? '99+' : row.unread}
                </span>
                <span className="visually-hidden">{t('admin.support.unread', { count: row.unread })}</span>
              </>
            )}
          </span>
          <span className="support-row-preview">
            {row.lastFrom === 'team' ? t('admin.support.fromTeam', { text: row.preview }) : row.preview}
          </span>
          <time className="support-row-time" dateTime={row.lastMessageAt}>
            {messageDate(row.lastMessageAt, timezone)}
          </time>
        </span>
      </Link>
    </li>
  );
}

/** What the team is writing to one customer. It stays while other conversations are looked at. */
interface Draft {
  text: string;
  busy: boolean;
  error: unknown;
}
const NO_DRAFT: Draft = { text: '', busy: false, error: null };

/** The replies being written, one per conversation, and sending them: each once, and kept when sending fails. */
function useDrafts(onSent: () => void) {
  const api = useApi();
  const handleError = useApiErrorHandler();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const sending = useRef(new Set<string>());

  const change = useCallback(
    (id: string, edit: (draft: Draft) => Draft) => setDrafts((current) => ({ ...current, [id]: edit(current[id] ?? NO_DRAFT) })),
    [],
  );

  /** The message the API saved, or null when it was not sent. */
  const send = useCallback(
    async (id: string, text: string): Promise<SupportMessage | null> => {
      const body = text.trim();
      if (!body || sending.current.has(id)) return null;
      sending.current.add(id);
      change(id, (draft) => ({ ...draft, busy: true, error: null }));
      try {
        const { message } = await api.post<{ message: SupportMessage }>(`/admin/support/conversations/${id}/messages`, { body });
        // What was typed meanwhile stays.
        change(id, (draft) => ({ text: draft.text === text ? '' : draft.text, busy: false, error: null }));
        onSent();
        return message;
      } catch (error) {
        handleError(error);
        change(id, (draft) => ({ ...draft, busy: false, error }));
        return null;
      } finally {
        sending.current.delete(id);
      }
    },
    [api, change, handleError, onSent],
  );

  return { drafts, change, send };
}

/** The message field and Send. Enter sends and Shift + Enter starts a new line; an empty message cannot be sent. */
function Composer({
  name,
  draft,
  account,
  onText,
  onSend,
}: {
  name: string;
  draft: Draft;
  account: SupportConversation['account'];
  onText: (text: string) => void;
  onSend: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const closed = account === 'closed';
  const empty = !draft.text.trim();

  async function submit() {
    if (closed || empty || draft.busy) return;
    await onSend();
    field.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while composing a character (e.g. Japanese) confirms it instead of sending.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void submit();
  }

  return (
    <form
      className="support-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {account !== 'active' && <p className="small muted">{t(closed ? 'admin.support.closedNote' : 'admin.support.suspendedNote')}</p>}
      <div className="af support-reply">
        <label htmlFor={id} className="visually-hidden">
          {t('admin.support.message', { name })}
        </label>
        <textarea
          ref={field}
          id={id}
          rows={2}
          maxLength={SUPPORT_MESSAGE_MAX}
          placeholder={t('admin.support.placeholder')}
          value={draft.text}
          disabled={closed}
          aria-describedby={closed ? undefined : `${id}-hint`}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="abtn" disabled={closed || empty || draft.busy}>
          <Icon name="arrowR" /> {t('chat.send')}
        </button>
      </div>
      {!closed && (
        <p id={`${id}-hint`} className="tiny muted support-hint">
          {t('admin.support.hint')}
        </p>
      )}
      <ErrorText error={draft.error} />
    </form>
  );
}

/** One open conversation: who it is, all messages with earlier ones on demand, and the reply field below. */
function Conversation({
  id,
  row,
  draft,
  onText,
  onSend,
  onRead,
}: {
  id: string;
  /** Its row in the list, to show the name while it loads; missing for one that is not listed. */
  row: SupportConversationRow | undefined;
  draft: Draft;
  onText: (text: string) => void;
  onSend: (text: string) => Promise<SupportMessage | null>;
  onRead: () => void;
}) {
  const { t } = useTranslation();
  const path = `/admin/support/conversations/${encodeURIComponent(id)}`;
  const thread = useThread<AdminSupportThread>({ side: 'team', path, readPath: `${path}/read`, onRead });
  const { state } = thread;
  const ready = state.status === 'ready' ? state.data : null;
  const person: SupportConversation | undefined = ready?.conversation ?? row;
  const name = person ? personName(person, t) : '';
  const box = useRef<HTMLDivElement>(null);
  const readingAlong = useRef(true);
  const before = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  const first = ready?.messages[0]?.id;
  const last = ready?.messages.at(-1);
  const lastId = last?.id;
  const lastIsOwn = last?.from === 'team';

  // Opens at the newest message and follows new ones, unless the team scrolled up to read; earlier messages loaded
  // above do not move what is on screen.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || !lastId) return;
    const known = before.current;
    if (known.last === lastId) {
      if (known.first !== first) element.scrollTop += element.scrollHeight - known.height;
    } else if (readingAlong.current || lastIsOwn || known.last === undefined) {
      element.scrollTop = element.scrollHeight;
    }
    before.current = { first, last: lastId, height: element.scrollHeight };
  }, [first, lastId, lastIsOwn]);

  function onScroll() {
    const element = box.current;
    if (element) readingAlong.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END_PX;
  }

  async function send() {
    const message = await onSend(draft.text);
    if (message) thread.add(message);
    // Not sent: the account may just have been closed, which the next answer says.
    else thread.check();
  }

  if (state.status === 'error' && state.missing) {
    return (
      <div className="support-note">
        <p role="alert">{t('admin.support.notFound')}</p>
        <Link to={SUPPORT_PATH}>{t('admin.support.back')}</Link>
      </div>
    );
  }
  return (
    <>
      <header className="support-head">
        <Link to={SUPPORT_PATH} className="iconbtn support-back" aria-label={t('admin.support.back')}>
          <Icon name="chevL" />
        </Link>
        {person && <Avatar name={name} photoId={person.photoId} size="sm" />}
        <h2 className="grow">{name}</h2>
        {person && person.account !== 'active' && fullName(person) !== '' && (
          <span className="badge a">{t(person.account === 'closed' ? 'admin.support.closed' : 'admin.support.suspended')}</span>
        )}
      </header>
      <ResourceState state={state} reload={thread.reload}>
        {({ conversation, messages, hasMore }) => (
          <>
            {/* Focusable, so it can be scrolled with the keyboard. */}
            <div
              ref={box}
              className="support-messages"
              role="log"
              aria-live="polite"
              aria-label={t('chat.conversation', { name })}
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
              tabIndex={0}
              onScroll={onScroll}
            >
              {hasMore && (
                <button
                  type="button"
                  className="abtn ghost sm support-earlier"
                  disabled={thread.older.busy}
                  onClick={() => void thread.loadOlder()}
                >
                  {t('admin.support.earlier')}
                </button>
              )}
              <ErrorText error={thread.older.error} />
              <SupportMessages
                messages={messages}
                side="team"
                nameOf={(message) => (message.from === 'customer' ? name : (message.authorName ?? t('admin.support.team')))}
              />
            </div>
            <Composer name={name} draft={draft} account={conversation.account} onText={onText} onSend={send} />
          </>
        )}
      </ResourceState>
    </>
  );
}

/** The earlier address of Support, inside Settings (D115): opens the same page, and the same conversation. */
export function SupportRedirect() {
  const { id } = useParams();
  return <Navigate to={id ? `${SUPPORT_PATH}/${encodeURIComponent(id)}` : SUPPORT_PATH} replace />;
}

/**
 * Support (D115, own entry in the menu since D123): the conversations customers started with "Chat with us" on the
 * left, the open one on the right; on a narrow screen one or the other. The open conversation is part of the address.
 * The team can only answer here: there is no way to start a conversation.
 */
export function SupportPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { newestId, refresh: refreshInbox, dismiss } = useSupportInbox();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const { state, refresh, retry, showMore, more } = useConversations(q);
  // The list as it is searched now, for what finishes later: a reply on its way, a conversation being marked read.
  const currentRefresh = useRef(refresh);
  useEffect(() => {
    currentRefresh.current = refresh;
  }, [refresh]);
  const refreshNow = useCallback(() => currentRefresh.current(), []);
  const { drafts, change, send } = useDrafts(refreshNow);
  const searchId = useId();
  const chat = useRef<HTMLElement>(null);
  const opened = useRef(id);

  useEffect(() => {
    const trimmed = typed.trim();
    if (trimmed === q) return;
    const timer = setTimeout(() => setQ(trimmed), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed, q]);

  // A new message anywhere moves its conversation to the top at once.
  const seen = useRef(newestId);
  useEffect(() => {
    if (seen.current === newestId) return;
    seen.current = newestId;
    refresh();
  }, [newestId, refresh]);

  // Opening a conversation puts the keyboard and screen readers there; going back, on the row it came from.
  useEffect(() => {
    const previous = opened.current;
    opened.current = id;
    if (id === previous) return;
    if (id) {
      dismiss(id);
      chat.current?.focus();
      chat.current?.scrollIntoView?.({ block: 'nearest' });
    } else if (previous) {
      document.getElementById(`support-row-${previous}`)?.focus();
    }
  }, [id, dismiss]);

  const onRead = useCallback(() => {
    refreshNow();
    refreshInbox();
  }, [refreshNow, refreshInbox]);

  const rows = state.status === 'ready' ? state.data.conversations : [];
  const selected = rows.find((row) => row.id === id);

  const heading = (
    <>
      <h1>{t('admin.support.title')}</h1>
      <p className="muted small">{t('admin.support.intro')}</p>
    </>
  );

  if (!id && state.status === 'ready' && state.q === '' && q === '' && rows.length === 0) {
    return (
      <>
        {heading}
        <section className="panel support-empty" aria-labelledby="support-title">
          <h2 id="support-title" className="visually-hidden">
            {t('admin.support.list')}
          </h2>
          <div className="support-note">
            <Icon name="chat" />
            <p className="b">{t('admin.support.emptyTitle')}</p>
            <p className="small muted">{t('admin.support.emptyText')}</p>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      {heading}
      <div className={`support ${id ? 'open' : ''}`}>
        <section className="panel support-list" aria-labelledby="support-title">
          <h2 id="support-title" className="visually-hidden">
            {t('admin.support.list')}
          </h2>
          <div className="af">
            <label htmlFor={searchId} className="visually-hidden">
              {t('admin.support.search')}
            </label>
            <input
              id={searchId}
              type="search"
              maxLength={SEARCH_MAX}
              autoComplete="off"
              placeholder={t('admin.support.search')}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <ResourceState state={state} reload={retry}>
            {({ conversations, hasMore }) => (
              <div className="support-rows">
                {conversations.length === 0 ? (
                  <p className="small muted" role="status">
                    {t(state.status === 'ready' && state.q === '' ? 'admin.support.emptyTitle' : 'admin.support.none')}
                  </p>
                ) : (
                  <ul aria-label={t('admin.support.list')}>
                    {conversations.map((row) => (
                      <ConversationRow key={row.id} row={row} selected={row.id === id} />
                    ))}
                  </ul>
                )}
                {hasMore && (
                  <button type="button" className="abtn ghost sm" disabled={more.busy} onClick={() => void showMore()}>
                    {t('admin.support.more')}
                  </button>
                )}
                <ErrorText error={more.error} />
              </div>
            )}
          </ResourceState>
        </section>
        <section
          ref={chat}
          className="panel support-chat"
          tabIndex={-1}
          aria-label={
            selected
              ? t('chat.conversation', { name: personName(selected, t) })
              : t(id ? 'admin.support.list' : 'admin.support.chooseTitle')
          }
        >
          {id ? (
            <Conversation
              key={id}
              id={id}
              row={selected}
              draft={drafts[id] ?? NO_DRAFT}
              onText={(text) => change(id, (draft) => ({ ...draft, text }))}
              onSend={(text) => send(id, text)}
              onRead={onRead}
            />
          ) : (
            <div className="support-note">
              <Icon name="chat" />
              <p className="b">{t('admin.support.chooseTitle')}</p>
              <p className="small muted">{t('admin.support.chooseText')}</p>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
