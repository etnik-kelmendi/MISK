import type { TFunction } from 'i18next';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type {
  AdminSupportThread,
  IssueAction,
  SupportConversation,
  SupportConversationRow,
  SupportIssue,
  SupportIssueBooking,
  SupportKind,
  SupportMessage,
} from '../../api/types';
import { useApiErrorHandler } from '../../api/useResource';
import { canOpen } from '../../auth/AreaGuard';
import { useUser } from '../../auth/AuthContext';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { MenuButton } from '../../components/MenuButton';
import { Avatar, DOCUMENT_TYPES, FileButton } from '../../components/Photos';
import { ResourceState } from '../../components/ResourceState';
import { StatusBadge } from '../../components/StatusBadge';
import { dateTime, euro, zonedParts, zonedToIso } from '../../lib/format';
import { useAction } from '../../lib/useAction';
import { usePolling } from '../../lib/usePolling';
import {
  conversationPath,
  ISSUES_PATH,
  seesConversations,
  SUPPORT_PATH,
  SUPPORT_REFRESH_MS,
  useSupportInbox,
} from '../../support/SupportInboxContext';
import { previewText, SupportMessages } from '../../support/SupportMessages';
import { messageDate, refreshList, type ConversationPage } from '../../support/messages';
import { SUPPORT_MESSAGE_MAX, useThread } from '../../support/useThread';
import { fullName } from './UsersPage';

const SEARCH_DELAY_MS = 250;
/** The longest name search the API takes. */
const SEARCH_MAX = 100;
/** Scrolled this close to the end of the messages counts as reading along. */
const NEAR_END_PX = 80;
/** Must match the API: a reason is kept with the booking's log (D126). */
const REASON_MAX = 300;
/** The API arranges revisits up to this many days ahead (D126). */
const REVISIT_MAX_DAYS = 60;

function personName(person: Pick<SupportConversation, 'firstName' | 'lastName' | 'account'>, t: TFunction): string {
  return fullName(person) || t(person.account === 'closed' ? 'admin.users.closedAccount' : 'admin.users.noName');
}

/** Where a tab lives: "Chat with us" at /admin/support, reported issues under it (D126). */
const basePath = (kind: SupportKind) => (kind === 'issue' ? ISSUES_PATH : SUPPORT_PATH);

type ListState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; q: string; data: ConversationPage };

/** The conversations of one tab that match `q`, newest message first, kept fresh; "Show more" adds older ones below. */
function useConversations(q: string, kind: SupportKind) {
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
      if (kind === 'issue') search.set('kind', kind);
      return api.get<ConversationPage>(`/admin/support/conversations?${search.toString()}`);
    },
    [api, q, kind],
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

/**
 * One case in the list, in three lines (D133): the name (with "· Pro" for a pro, nothing for a customer) and the time of
 * the latest message; the booking and service, or "Chat with us"; the start of the latest message. Unread: a green dot
 * and the name in bold. Only a status other than open is shown: "Resolved".
 */
function ConversationRow({ row, selected, kind }: { row: SupportConversationRow; selected: boolean; kind: SupportKind }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const name = personName(row, t);
  const preview = previewText(t, row, timezone);
  const unread = row.unread > 0;
  return (
    <li>
      <Link
        to={conversationPath(kind, row.id)}
        id={`support-row-${row.id}`}
        className={`support-row ${selected ? 'on' : ''} ${unread ? 'unread' : ''}`}
        aria-current={selected ? 'true' : undefined}
      >
        <span className="support-row-line">
          {unread && <span className="support-dot" aria-hidden="true" />}
          <span className="support-row-name">
            {name}
            {row.accountType === 'pro' && (
              <>
                {' '}
                <span className="support-row-role">· {t('admin.support.accountType.pro')}</span>
              </>
            )}
          </span>
          <time className="support-row-time" dateTime={row.lastMessageAt}>
            {messageDate(row.lastMessageAt, timezone)}
          </time>
        </span>
        {unread && <span className="visually-hidden">{t('admin.support.unread', { count: row.unread })}</span>}
        <span className="support-row-line">
          <span className="support-row-issue">
            {row.issue
              ? t('admin.support.bookingLine', { number: row.issue.bookingNumber, service: row.issue.serviceName })
              : t('admin.support.generalLine')}
          </span>
          {row.issue && !row.issue.open && <span className="support-row-status">{t('admin.support.issueResolved')}</span>}
        </span>
        <span className="support-row-preview">{row.lastFrom === 'team' ? t('admin.support.fromTeam', { text: preview }) : preview}</span>
      </Link>
    </li>
  );
}

/** What the team is writing to one person. It stays while other conversations are looked at. */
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

/**
 * The message field, a file to attach (D126) and Send. Enter sends and Shift + Enter starts a new line; an empty message
 * cannot be sent.
 */
function Composer({
  name,
  draft,
  account,
  onText,
  onSend,
  onFile,
}: {
  name: string;
  draft: Draft;
  account: SupportConversation['account'];
  onText: (text: string) => void;
  onSend: () => Promise<void>;
  onFile: (file: File) => Promise<void>;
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
      <label htmlFor={id} className="visually-hidden">
        {t('admin.support.message', { name })}
      </label>
      {/* One box (D163): the message on top, a toolbar under it with the file on the left and Send on the right. */}
      <div className="support-field">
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
        <div className="support-tools">
          {!closed && (
            <FileButton
              label={t('admin.support.attach')}
              target={name}
              accept={DOCUMENT_TYPES}
              icon="clip"
              className="support-clip"
              onFile={onFile}
            />
          )}
          <button type="submit" className="abtn support-send" disabled={closed || empty || draft.busy}>
            {t('chat.send')} <Icon name="arrowR" />
          </button>
        </div>
      </div>
      {/* Not shown (D133), but read out with the field. */}
      {!closed && (
        <p id={`${id}-hint`} className="visually-hidden">
          {t('admin.support.hint')}
        </p>
      )}
      <ErrorText error={draft.error} />
    </form>
  );
}

/** "12,50" or "12.50" in euros as cents; null when it is not an amount. */
export function parseEuros(text: string): number | null {
  const cleaned = text.trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

/**
 * The confirmation of one "Manage issue" action (D126), with what it needs: the amount and the reason of a refund, an
 * optional reason for a hold, the time and an optional note of a revisit. Nothing happens until it is confirmed.
 */
function IssueActionDialog({
  action,
  conversationId,
  issue,
  returnFocusTo,
  onClose,
  onDone,
}: {
  action: IssueAction;
  conversationId: string;
  issue: SupportIssue;
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
  onDone: (result: { issue: SupportIssue; message: SupportMessage }) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const run = useAction();
  const ids = useId();
  const max = issue.refundableCents;
  const [amount, setAmount] = useState((max / 100).toFixed(2));
  const [reason, setReason] = useState('');
  // Tomorrow, in the market's time zone.
  const [date, setDate] = useState(() => zonedParts(new Date(Date.now() + 24 * 3600 * 1000).toISOString(), timezone).date);
  const [clock, setClock] = useState('09:00');
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState<'amount' | 'reason' | 'when' | null>(null);

  function body(): Record<string, unknown> | undefined | null {
    switch (action) {
      case 'refund': {
        const cents = parseEuros(amount);
        if (cents === null || cents < 1 || cents > max) {
          setInvalid('amount');
          return null;
        }
        if (!reason.trim()) {
          setInvalid('reason');
          return null;
        }
        return { amountCents: cents, reason: reason.trim() };
      }
      case 'hold':
        return reason.trim() ? { reason: reason.trim() } : undefined;
      case 'revisit': {
        const startsAt = zonedToIso(date, clock, timezone);
        const at = startsAt ? Date.parse(startsAt) : NaN;
        if (!startsAt || !(at > Date.now()) || at > Date.now() + REVISIT_MAX_DAYS * 24 * 3600 * 1000) {
          setInvalid('when');
          return null;
        }
        return note.trim() ? { startsAt, note: note.trim() } : { startsAt };
      }
      default:
        return undefined;
    }
  }

  async function confirm() {
    if (run.busy) return;
    setInvalid(null);
    const payload = body();
    if (payload === null) return;
    const result = await run.run(() =>
      api.post<{ issue: SupportIssue; message: SupportMessage }>(
        `/admin/support/conversations/${encodeURIComponent(conversationId)}/issue/${action}`,
        payload,
      ),
    );
    if (result) onDone(result);
  }

  const pro = issue.booking.proName ?? t('admin.support.details.noPro');
  const confirmLabel =
    action === 'refund' && parseEuros(amount) !== null
      ? t('admin.support.manage.refund.do', { amount: euro(parseEuros(amount) ?? 0) })
      : t(`admin.support.manage.${action}.do`);
  return (
    <ConfirmDialog
      title={t(`admin.support.manage.${action}.title`)}
      cancelLabel={t('admin.support.manage.cancel')}
      confirmLabel={confirmLabel}
      busy={run.busy}
      returnFocusTo={returnFocusTo}
      onCancel={onClose}
      onConfirm={() => void confirm()}
    >
      <p>{t(`admin.support.manage.${action}.text`, { max: euro(max), name: pro })}</p>
      {action === 'refund' && (
        <div className="af">
          <label htmlFor={`${ids}-amount`}>{t('admin.support.manage.refund.amount')}</label>
          <input
            id={`${ids}-amount`}
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            aria-invalid={invalid === 'amount' ? true : undefined}
            aria-describedby={`${ids}-amount-hint`}
            onChange={(event) => setAmount(event.target.value)}
          />
          {invalid === 'amount' ? (
            <span id={`${ids}-amount-hint`} className="error-text small" role="alert">
              {t('admin.support.manage.refund.amountInvalid', { max: euro(max) })}
            </span>
          ) : (
            <span id={`${ids}-amount-hint`} className="hint">
              {t('admin.support.manage.refund.amountHint', { max: euro(max) })}
            </span>
          )}
        </div>
      )}
      {(action === 'refund' || action === 'hold') && (
        <div className="af">
          <label htmlFor={`${ids}-reason`}>
            {t(action === 'refund' ? 'admin.support.manage.reason' : 'admin.support.manage.reasonOptional')}
          </label>
          <textarea
            id={`${ids}-reason`}
            rows={3}
            maxLength={REASON_MAX}
            value={reason}
            aria-invalid={invalid === 'reason' ? true : undefined}
            aria-describedby={`${ids}-reason-hint`}
            onChange={(event) => setReason(event.target.value)}
          />
          {invalid === 'reason' ? (
            <span id={`${ids}-reason-hint`} className="error-text small" role="alert">
              {t('admin.support.manage.reasonMissing')}
            </span>
          ) : (
            <span id={`${ids}-reason-hint`} className="hint">
              {t('admin.support.manage.reasonHint')}
            </span>
          )}
        </div>
      )}
      {action === 'revisit' && (
        <>
          <div className="row gap8 wrap">
            <div className="af">
              <label htmlFor={`${ids}-date`}>{t('admin.support.manage.revisit.date')}</label>
              <input id={`${ids}-date`} type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            </div>
            <div className="af">
              <label htmlFor={`${ids}-time`}>{t('admin.support.manage.revisit.time')}</label>
              <input id={`${ids}-time`} type="time" step={900} value={clock} onChange={(event) => setClock(event.target.value)} />
            </div>
          </div>
          {invalid === 'when' && (
            <p className="error-text small" role="alert">
              {t('admin.support.manage.revisit.invalid', { days: REVISIT_MAX_DAYS })}
            </p>
          )}
          <div className="af">
            <label htmlFor={`${ids}-note`}>{t('admin.support.manage.revisit.note')}</label>
            <textarea id={`${ids}-note`} rows={2} maxLength={REASON_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </>
      )}
      <ErrorText error={run.error} />
    </ConfirmDialog>
  );
}

/**
 * "Manage issue" (D126): a green button at the right of the chat's top section (D133) that opens the actions that apply now. The API
 * sends only those (never Place on hold with Release, never Mark as resolved with Reopen), and money actions only to
 * roles that handle money. Each opens its confirmation first.
 */
export function ManageIssue({
  conversationId,
  issue,
  onDone,
}: {
  conversationId: string;
  issue: SupportIssue;
  onDone: (result: { issue: SupportIssue; message: SupportMessage }) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<IssueAction | null>(null);
  const [returnTo, setReturnTo] = useState<HTMLElement | null>(null);
  const [done, setDone] = useState<IssueAction | null>(null);
  if (issue.actions.length === 0) return null;
  return (
    <div className="manage-issue">
      <MenuButton
        className="abtn manage-issue-button"
        menuLabel={t('admin.support.manage.menu')}
        items={issue.actions.map((action) => ({
          key: action,
          label: t(`admin.support.manage.${action}.label`),
          onSelect: () => {
            setDone(null);
            setReturnTo(document.activeElement instanceof HTMLElement ? document.activeElement : null);
            setOpen(action);
          },
        }))}
      >
        {t('admin.support.manage.button')} <Icon name="chevD" />
      </MenuButton>
      {/* Seen as the new line in the chat; read out here (D133: the header stays one row). */}
      {done && (
        <p className="visually-hidden" role="status">
          {t('admin.support.manage.done', { action: t(`admin.support.manage.${done}.label`) })}
        </p>
      )}
      {open && (
        <IssueActionDialog
          action={open}
          conversationId={conversationId}
          issue={issue}
          returnFocusTo={returnTo}
          onClose={() => setOpen(null)}
          onDone={(result) => {
            setDone(open);
            setOpen(null);
            onDone(result);
          }}
        />
      )}
    </div>
  );
}

/** One line of the details column; "–" when there is nothing to show. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children ?? '–'}</dd>
    </>
  );
}

/**
 * The right column of a reported issue (D133): only its booking, so the booking's status is never taken for the issue's.
 * The person is at the top of the chat, and "Manage issue" there too. Refunds, holds and a revisit made here show as well.
 */
function BookingColumn({ booking }: { booking: SupportIssueBooking }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const user = useUser();
  const headingId = useId();
  return (
    <aside className="panel support-details" aria-labelledby={headingId}>
      <h2 className="support-booking-head">
        <span id={headingId}>{t('admin.support.details.bookingTitle', { number: booking.number })}</span>{' '}
        <StatusBadge status={booking.status} />
      </h2>
      <dl className="kv support-kv">
        <Fact label={t('admin.support.details.service')}>{booking.serviceName}</Fact>
        <Fact label={t('admin.support.details.when')}>{dateTime(booking.startsAt, timezone)}</Fact>
        <Fact label={t('admin.support.details.customer')}>
          {booking.customerName && canOpen(user, 'users') ? (
            <Link to={`/admin/users?open=${encodeURIComponent(booking.customerId)}`}>{booking.customerName}</Link>
          ) : (
            booking.customerName
          )}
        </Fact>
        <Fact label={t('admin.support.details.pro')}>{booking.proName ?? t('admin.support.details.noPro')}</Fact>
        {booking.refundedCents > 0 && <Fact label={t('admin.support.details.refunded')}>{euro(booking.refundedCents)}</Fact>}
        {booking.revisitAt && <Fact label={t('admin.support.details.revisit')}>{dateTime(booking.revisitAt, timezone)}</Fact>}
      </dl>
      <div className="support-total">
        <span className="visually-hidden">{t('admin.support.details.total')}: </span>
        <span className="support-total-amount">{euro(booking.totalCents)}</span>
        <span className="small muted">
          <span className="visually-hidden">{t('admin.support.details.payment')}: </span>
          {t(`admin.support.paymentStatus.${booking.paymentStatus}`)}
        </span>
        {booking.paymentHeldAt && <span className="small warn-text">{t('admin.support.details.onHold')}</span>}
      </div>
      <Link className="support-view" to={`/admin/bookings?open=b:${encodeURIComponent(booking.id)}`}>
        {t('admin.support.details.viewFullBooking')}
      </Link>
    </aside>
  );
}

/**
 * The top of the chat (D133): everything about the person, once. A round avatar with their first letter, the name and
 * the role, the email and phone (both clickable) and, for a reported issue, its status as a coloured dot with text, and
 * "Manage issue" at the right.
 */
function ChatHead({
  kind,
  person,
  conversation,
  name,
  onIssue,
}: {
  kind: SupportKind;
  person: Pick<SupportConversation, 'firstName' | 'lastName' | 'account' | 'accountType'> | undefined;
  conversation: SupportConversation | null;
  name: string;
  onIssue: (result: { issue: SupportIssue; message: SupportMessage }) => void;
}) {
  const { t } = useTranslation();
  const issue = conversation?.issue ?? null;
  const role = person?.accountType === 'customer' || person?.accountType === 'pro' ? person.accountType : null;
  return (
    <header className="support-head">
      <Link to={basePath(kind)} className="iconbtn support-back" aria-label={t('admin.support.back')}>
        <Icon name="chevL" />
      </Link>
      {person && <Avatar name={name} />}
      <div className="support-who grow">
        <h2>
          {name}
          {/* The space sits outside the span, so screen readers read "Sara Meier · Customer", not "Meier·". */}
          {role && (
            <>
              {' '}
              <span className="support-role">· {t(`admin.support.accountType.${role}`)}</span>
            </>
          )}
          {person && person.account !== 'active' && fullName(person) !== '' && (
            <span className="badge a">{t(person.account === 'closed' ? 'admin.support.closed' : 'admin.support.suspended')}</span>
          )}
        </h2>
        {conversation && (conversation.email || conversation.phone) && (
          <p className="support-contact small">
            {conversation.email && (
              <a href={`mailto:${conversation.email}`} aria-label={t('admin.support.emailTo', { email: conversation.email })}>
                {conversation.email}
              </a>
            )}
            {conversation.phone && (
              <a href={`tel:${conversation.phone}`} aria-label={t('admin.support.call', { phone: conversation.phone })}>
                {conversation.phone}
              </a>
            )}
          </p>
        )}
        {issue && (
          <p className={`support-issue-state small ${issue.open ? 'open' : 'resolved'}`}>
            <span className="support-state-dot" aria-hidden="true" />
            {t(issue.open ? 'admin.support.issueStatus.open' : 'admin.support.issueStatus.resolved')}
          </p>
        )}
      </div>
      {conversation && issue && <ManageIssue key={conversation.id} conversationId={conversation.id} issue={issue} onDone={onIssue} />}
    </header>
  );
}

/**
 * One open conversation: who it is, all messages with earlier ones on demand, and the reply field below; beside it the
 * person and, for a reported issue, the booking and "Manage issue" (D126).
 */
function Conversation({
  id,
  kind,
  row,
  draft,
  chatRef,
  chatLabel,
  onText,
  onSend,
  onRead,
  onChanged,
}: {
  id: string;
  kind: SupportKind;
  /** Its row in the list, to show the name while it loads; missing for one that is not listed. */
  row: SupportConversationRow | undefined;
  draft: Draft;
  chatRef: RefObject<HTMLElement | null>;
  chatLabel: string;
  onText: (text: string) => void;
  onSend: (text: string) => Promise<SupportMessage | null>;
  onRead: () => void;
  /** Something the team did changed the list: a file sent, an issue resolved. */
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const path = `/admin/support/conversations/${encodeURIComponent(id)}`;
  const thread = useThread<AdminSupportThread>({ side: 'team', path, readPath: `${path}/read`, onRead });
  const attach = useAction();
  const { state } = thread;
  const ready = state.status === 'ready' ? state.data : null;
  const person: Pick<SupportConversation, 'firstName' | 'lastName' | 'account' | 'photoId' | 'accountType'> | undefined =
    ready?.conversation ?? row;
  const name = person ? personName(person, t) : '';
  const box = useRef<HTMLDivElement>(null);
  const readingAlong = useRef(true);
  const before = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  const first = ready?.messages[0]?.id;
  const last = ready?.messages.at(-1);
  const lastId = last?.id;
  const lastIsOwn = last?.from === 'team' || last?.from === 'system';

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

  async function sendFile(file: File) {
    const result = await attach.run(() => api.upload<{ message: SupportMessage }>(`${path}/attachments`, file));
    if (!result) return;
    thread.add(result.message);
    onChanged();
  }

  const { update, add } = thread;
  const onIssue = useCallback(
    (result: { issue: SupportIssue; message: SupportMessage }) => {
      update((data) => ({ ...data, conversation: { ...data.conversation, issue: result.issue } }));
      add(result.message);
      onChanged();
    },
    [update, add, onChanged],
  );

  const chat = (
    <section ref={chatRef} className="panel support-chat" tabIndex={-1} aria-label={chatLabel}>
      {state.status === 'error' && state.missing ? (
        <div className="support-note">
          <p role="alert">{t('admin.support.notFound')}</p>
          <Link to={basePath(kind)}>{t('admin.support.back')}</Link>
        </div>
      ) : (
        <>
          <ChatHead kind={kind} person={person} conversation={ready?.conversation ?? null} name={name} onIssue={onIssue} />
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
                <Composer name={name} draft={draft} account={conversation.account} onText={onText} onSend={send} onFile={sendFile} />
                {attach.error !== null && (
                  <div className="support-attach-error">
                    <ErrorText error={attach.error} />
                  </div>
                )}
              </>
            )}
          </ResourceState>
        </>
      )}
    </section>
  );
  return (
    <>
      {chat}
      {ready?.conversation.issue && <BookingColumn booking={ready.conversation.issue.booking} />}
    </>
  );
}

/** The earlier address of Support, inside Settings (D115): opens the same page, and the same conversation. */
export function SupportRedirect() {
  const { id } = useParams();
  return <Navigate to={id ? `${SUPPORT_PATH}/${encodeURIComponent(id)}` : SUPPORT_PATH} replace />;
}

/**
 * Conversations and Reported issues (D126), at the right of the heading, each with its open cases: "Conversations · 4"
 * (D133). The tab shown is the page's own kind, so an open conversation keeps its tab selected.
 */
function SupportTabs({ kind, showConversations }: { kind: SupportKind; showConversations: boolean }) {
  const { t } = useTranslation();
  const { openGeneral, openIssues } = useSupportInbox();
  const tab = (tabKind: SupportKind, label: string, count: number) => (
    <Link to={basePath(tabKind)} className={kind === tabKind ? 'on' : ''} aria-current={kind === tabKind ? 'page' : undefined}>
      {t('admin.support.tabs.withCount', { label, count })}
    </Link>
  );
  return (
    <nav className="support-tabs" aria-label={t('admin.support.tabs.label')}>
      {showConversations && tab('general', t('admin.support.tabs.conversations'), openGeneral)}
      {tab('issue', t('admin.support.tabs.issues'), openIssues)}
    </nav>
  );
}

/**
 * Support (D115, own entry in the menu since D123): two tabs since D126, Conversations ("Chat with us") and Reported
 * issues, in the same chat layout: the list on the left, the open conversation in the middle and, beside it, the person
 * and for a reported issue its booking with "Manage issue". On a narrow screen the list or the conversation. The open
 * conversation is part of the address. The team can only answer here: there is no way to start a conversation.
 */
export function SupportPage({ kind = 'general' }: { kind?: SupportKind }) {
  const { t } = useTranslation();
  const { id } = useParams();
  const user = useUser();
  const showConversations = seesConversations(user);
  const { newestId, refresh: refreshInbox, dismiss } = useSupportInbox();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const { state, refresh, retry, showMore, more } = useConversations(q, kind);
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

  // Finance sees reported issues only (D126).
  if (kind === 'general' && !showConversations) {
    return <Navigate to={ISSUES_PATH} replace />;
  }

  const rows = state.status === 'ready' ? state.data.conversations : [];
  const selected = rows.find((row) => row.id === id);
  const issues = kind === 'issue';

  const heading = (
    <div className="page-head support-top">
      <h1>{t('admin.support.title')}</h1>
      <SupportTabs kind={kind} showConversations={showConversations} />
    </div>
  );

  if (!id && state.status === 'ready' && state.q === '' && q === '' && rows.length === 0) {
    return (
      <>
        {heading}
        <section className="panel support-empty" aria-labelledby="support-title">
          <h2 id="support-title" className="visually-hidden">
            {t(issues ? 'admin.support.issues.list' : 'admin.support.list')}
          </h2>
          <div className="support-note">
            <Icon name={issues ? 'alert' : 'chat'} />
            <p className="b">{t(issues ? 'admin.support.issues.emptyTitle' : 'admin.support.emptyTitle')}</p>
            <p className="small muted">{t(issues ? 'admin.support.issues.emptyText' : 'admin.support.emptyText')}</p>
          </div>
        </section>
      </>
    );
  }

  const chatLabel = selected
    ? t('chat.conversation', { name: personName(selected, t) })
    : t(id ? 'admin.support.list' : 'admin.support.chooseTitle');
  return (
    <>
      {heading}
      <div className={`support ${id ? 'open' : ''} ${id && issues ? 'with-booking' : ''}`}>
        <section className="panel support-list" aria-labelledby="support-title">
          <h2 id="support-title" className="visually-hidden">
            {t(issues ? 'admin.support.issues.list' : 'admin.support.list')}
          </h2>
          <div className="af">
            <label htmlFor={searchId} className="visually-hidden">
              {t('admin.support.searchCases')}
            </label>
            <input
              id={searchId}
              type="search"
              maxLength={SEARCH_MAX}
              autoComplete="off"
              placeholder={t('admin.support.searchCases')}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <ResourceState state={state} reload={retry}>
            {({ conversations, hasMore }) => (
              <div className="support-rows">
                {conversations.length === 0 ? (
                  <p className="small muted" role="status">
                    {t(
                      state.status === 'ready' && state.q === ''
                        ? issues
                          ? 'admin.support.issues.emptyTitle'
                          : 'admin.support.emptyTitle'
                        : 'admin.support.none',
                    )}
                  </p>
                ) : (
                  <ul aria-label={t(issues ? 'admin.support.issues.list' : 'admin.support.list')}>
                    {conversations.map((row) => (
                      <ConversationRow key={row.id} row={row} selected={row.id === id} kind={kind} />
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
        {id ? (
          <Conversation
            key={id}
            id={id}
            kind={kind}
            row={selected}
            draft={drafts[id] ?? NO_DRAFT}
            chatRef={chat}
            chatLabel={chatLabel}
            onText={(text) => change(id, (draft) => ({ ...draft, text }))}
            onSend={(text) => send(id, text)}
            onRead={onRead}
            onChanged={onRead}
          />
        ) : (
          <section ref={chat} className="panel support-chat" tabIndex={-1} aria-label={chatLabel}>
            <div className="support-note">
              <Icon name={issues ? 'alert' : 'chat'} />
              <p className="b">{t('admin.support.chooseTitle')}</p>
              <p className="small muted">{t(issues ? 'admin.support.issues.chooseText' : 'admin.support.chooseText')}</p>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
