import { useCallback, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { canOpen } from '../../auth/AreaGuard';
import { useUser } from '../../auth/AuthContext';
import { ISSUES_PATH } from '../../support/SupportInboxContext';
import { ApiError } from '../../api/client';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useMarket } from '../../api/MarketContext';
import type { AdminAction, AdminBooking, AdminVisit, BookingStatus, IssueReason, ProCancelReason } from '../../api/types';
import { useResource } from '../../api/useResource';
import { Drawer } from '../../components/Drawer';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { PhotoGrid } from '../../components/Photos';
import { ResourceState } from '../../components/ResourceState';
import { StatusBadge } from '../../components/StatusBadge';
import { dateTime, dayName, euro, zonedParts, zonedToIso } from '../../lib/format';
import { useAction } from '../../lib/useAction';
import { usePolling } from '../../lib/usePolling';
import { AddDiscount } from './AddDiscount';
import { CustomerProfileCard } from './CustomerProfileCard';
import type { CustomerProfile } from '../../api/types';

/** The customer's full name, with a jump to their profile further down the panel. */
function CustomerLink({ profile }: { profile: CustomerProfile }) {
  const { t } = useTranslation();
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ') || t('admin.customer.noName');
  return (
    <>
      <span className="b">{name}</span>
      {' · '}
      <button
        type="button"
        className="link"
        onClick={() => {
          const card = document.getElementById('customer-profile');
          if (!card) return;
          card.focus({ preventScroll: true });
          // Not every environment can scroll smoothly (or at all); the focus alone still takes the reader there.
          if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
      >
        {t('admin.booking.viewProfile')}
      </button>
    </>
  );
}

/** Open bookings and the list refresh themselves this often, so statuses change on screen as pros work. */
export const REFRESH_MS = 15_000;

export interface OpenItem {
  kind: 'booking' | 'visit';
  id: string;
}

interface Candidate {
  id: string;
  firstName: string | null;
  distanceKm: number;
  ratingAverage: number | null;
}

const STEPS = ['booked', 'confirmed', 'on_the_way', 'working', 'done'] as const;
const STEP_OF: Record<BookingStatus, number> = {
  awaiting_payment: 0,
  searching: 0,
  unassigned: 0,
  accepted: 1,
  on_the_way: 2,
  working: 3,
  completed: 4,
  cancelled: -1,
};
const REASSIGNABLE = new Set<BookingStatus>(['searching', 'unassigned', 'accepted', 'on_the_way']);
const RESCHEDULABLE = new Set<BookingStatus>(['searching', 'unassigned', 'accepted']);

/** Booked → Pro confirmed → On the way → Working → Done. */
function Progress({ step }: { step: number }) {
  const { t } = useTranslation();
  return (
    <ol className="steps" aria-label={t('admin.booking.progress')}>
      {STEPS.map((key, index) => {
        const state = index < step || step === STEPS.length - 1 ? 'done' : index === step ? 'current' : 'todo';
        return (
          <li key={key} className={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="dot" aria-hidden="true" />
            {t(`admin.booking.steps.${key}`)}
            <span className="visually-hidden"> ({t(`admin.booking.stepState.${state}`)})</span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The way from a booking to its reported problem in Support (D151): one button per conversation, the open ones first.
 * Team roles that cannot open Support get none, and a booking without a problem has none.
 */
function ProblemLinks({ booking }: { booking: AdminBooking }) {
  const { t } = useTranslation();
  const user = useUser();
  const chats = booking.issueConversations ?? [];
  if (chats.length === 0 || !canOpen(user, 'support')) return null;
  return (
    <div className="row gap8 wrap">
      {chats.map((chat) => {
        // With two reports the button names who made it.
        const who = chats.length < 2 ? '' : chat.reportedBy === 'pro' ? 'Pro' : 'Customer';
        const label = t(`admin.booking.problemLink.${chat.open ? 'open' : 'resolved'}${who}`);
        return (
          <Link
            key={chat.id}
            className="abtn danger"
            to={`${ISSUES_PATH}/${encodeURIComponent(chat.id)}`}
            aria-label={t('admin.booking.problemLink.aria', { label, number: booking.number })}
          >
            {chat.open && <Icon name="alert" />} {label}
          </Link>
        );
      })}
    </div>
  );
}

function MoneyRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <>
      <dt className={strong ? 'b' : undefined}>{label}</dt>
      <dd className={strong ? 'b' : undefined}>{value}</dd>
    </>
  );
}

/**
 * When the money is taken. A reported problem, its photos and everything done about it are in its conversation under
 * Support, Reported issues (D126); what that changed (a hold, a refund, a revisit) shows here as well.
 */
function ChargeNote({ booking }: { booking: AdminBooking }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const problemOpen = Boolean(booking.problemReportedAt) && !booking.problemResolvedAt;
  return (
    <>
      {booking.paymentOnHold && (
        <p className="small warn-text" role="status">
          {t('admin.booking.paymentOnHold')}
        </p>
      )}
      {problemOpen && <p className="small muted">{t('admin.booking.problemWaits')}</p>}
      {(booking.revisits ?? []).map((revisit) => (
        <p key={revisit.startsAt} className="small">
          {t('admin.booking.revisit', { date: dateTime(revisit.startsAt, timezone) })}
          {revisit.note && <span className="block muted">“{revisit.note}”</span>}
        </p>
      ))}
      {!problemOpen && !booking.paymentOnHold && booking.paymentStatus === 'held' && booking.status === 'completed' && booking.chargeAt && (
        <p className="small">{t('admin.booking.chargeAt', { date: dateTime(booking.chargeAt, timezone) })}</p>
      )}
      {booking.paymentStatus === 'held' && booking.status !== 'completed' && booking.status !== 'cancelled' && (
        <p className="small muted">{t('admin.booking.chargeWhenDone')}</p>
      )}
    </>
  );
}

function LogLine({ entry }: { entry: AdminAction }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const amount = euro(entry.details.amountCents ?? 0);
  const text = (() => {
    switch (entry.action) {
      case 'assigned':
        return t('admin.booking.logAction.assigned', { name: entry.details.proName ?? '' });
      case 'rescheduled':
        return t('admin.booking.logAction.rescheduled', {
          from: entry.details.from ? dateTime(entry.details.from, timezone) : '',
          to: entry.details.to ? dateTime(entry.details.to, timezone) : '',
        });
      case 'refunded':
        if (entry.details.full === false) return t('admin.booking.logAction.refundedPart', { amount });
        return entry.details.wasCharged
          ? t('admin.booking.logAction.refunded', { amount })
          : t('admin.booking.logAction.refundedHold', { amount });
      // A discount the team added (D153): charged that much less, or given back to the card.
      case 'discounted':
        return t(
          entry.details.appliedTo === 'refund' ? 'admin.booking.logAction.discountedRefund' : 'admin.booking.logAction.discountedCharge',
          { amount: entry.details.kind === 'percent' ? `${amount} (${entry.details.value ?? 0}%)` : amount },
        );
      // From Support, Reported issues (D126).
      case 'revisit_arranged':
        return t('admin.booking.logAction.revisit_arranged', {
          date: entry.details.startsAt ? dateTime(entry.details.startsAt, timezone) : '',
        });
      case 'issue_reopened':
        return t('admin.booking.logAction.issue_reopened', {
          reason: t(`issue.reasons.${(entry.details.reason ?? 'other') as IssueReason}`),
        });
      // What the pro did on the job (D86).
      case 'pro_cancelled':
        return t(entry.details.late ? 'admin.booking.logAction.pro_cancelled_late' : 'admin.booking.logAction.pro_cancelled', {
          name: entry.details.proName ?? '',
          reason: t(`proCancel.reasons.${(entry.details.reason ?? 'other') as ProCancelReason}`),
        });
      case 'issue_reported':
        return t('admin.booking.logAction.issue_reported', {
          name: entry.details.proName ?? '',
          reason: t(`issue.reasons.${(entry.details.reason ?? 'other') as IssueReason}`),
        });
      case 'issue_resolved':
        return t('admin.booking.logAction.issue_resolved', {
          reason: t(`issue.reasons.${(entry.details.reason ?? 'other') as IssueReason}`),
        });
      // On site (D94).
      case 'no_show':
        return t('admin.booking.logAction.no_show', {
          reason: t(`issue.reasons.${(entry.details.reason ?? 'customer_not_home') as IssueReason}`),
          charged: euro(entry.details.chargeCents ?? 0),
          paid: euro(entry.details.proCents ?? 0),
        });
      case 'waiting_paid':
        return t(entry.details.fundedBy === 'misk' ? 'admin.booking.logAction.waiting_paid_misk' : 'admin.booking.logAction.waiting_paid', {
          amount: euro(entry.details.cents ?? 0),
        });
      case 'late_warning':
        return t('admin.booking.logAction.late_warning', { minutes: entry.details.lateMinutes ?? 0 });
      default:
        return t(`admin.booking.logAction.${entry.action}`);
    }
  })();
  return (
    <li>
      {text}
      {entry.action === 'pro_cancelled' && entry.details.assignmentUnlocked && (
        <div className="small log-note">{t('admin.booking.assign.unlocked')}</div>
      )}
      {(entry.action === 'pro_cancelled' || entry.action === 'issue_reported') && entry.details.note && (
        <div className="small log-note">{t('admin.booking.proNote', { note: entry.details.note })}</div>
      )}
      {(entry.action === 'refunded' || entry.action === 'payment_held' || entry.action === 'discounted') && entry.details.reason && (
        <div className="small log-note">{t('admin.booking.logReason', { reason: entry.details.reason })}</div>
      )}
      {entry.action === 'revisit_arranged' && entry.details.note && (
        <div className="small log-note">{t('admin.booking.proNote', { note: entry.details.note })}</div>
      )}
      {entry.action === 'discounted' && (
        <div className="small log-note muted">
          {entry.details.sentToCustomer ? t('admin.booking.discount.toldCustomer') : t('admin.booking.discount.notTold')}
        </div>
      )}
      {entry.action === 'cancelled' && entry.details.note && (
        <div className="small log-note">
          {t('admin.booking.cancelNote.logged', { note: entry.details.note })}{' '}
          <span className="muted">
            {entry.details.sentToCustomer ? t('admin.booking.cancelNote.sentToCustomer') : t('admin.booking.cancelNote.teamOnly')}
          </span>
        </div>
      )}
      <div className="small muted">
        {t('admin.booking.logBy', { name: entry.adminName ?? '–', date: dateTime(entry.createdAt, timezone) })}
      </div>
    </li>
  );
}

/**
 * The jobs pros gave back (D86). What a pro reported on site is handled in its conversation under Support, Reported
 * issues (D126), which the booking's marker in the list and on the board opens.
 */
function ProReports({ booking }: { booking: AdminBooking }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const cancellations = booking.proCancellations ?? [];
  if (cancellations.length === 0) return null;

  return (
    <section className="stack" aria-labelledby="pro-reports-heading">
      <h3 id="pro-reports-heading">{t('admin.booking.proReports')}</h3>
      {cancellations.map((entry) => (
        <p key={entry.createdAt} className="small">
          {t(entry.late ? 'admin.booking.proCancelledLate' : 'admin.booking.proCancelled', {
            name: entry.proName ?? '',
            reason: t(`proCancel.reasons.${entry.reason}`),
            date: dateTime(entry.createdAt, timezone),
          })}
          {entry.note && <span className="block muted">“{entry.note}”</span>}
        </p>
      ))}
    </section>
  );
}

/** Once the team has confirmed a pro the assignment is final (D88): no list, no buttons, only who and when. */
function AssignmentFinal({ booking }: { booking: AdminBooking }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  return (
    <p className="note small" role="status">
      {t('admin.booking.assign.final', {
        name: booking.assignmentLockedBy ?? t('admin.booking.assign.theTeam'),
        date: booking.assignmentLockedAt ? dateTime(booking.assignmentLockedAt, timezone) : '',
      })}
    </p>
  );
}

/**
 * Pros free at the booking's time, nearest first, each with an Assign button. Assign only opens a pop-up; the
 * pro is chosen when the admin confirms there, and the choice is final (D88).
 */
function AssignPro({ booking, onChanged }: { booking: AdminBooking; onChanged: (b: AdminBooking) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const action = useAction();
  const [pending, setPending] = useState<Candidate | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const load = useCallback(() => api.get<{ candidates: Candidate[] }>(`/admin/bookings/${booking.id}/candidates`), [api, booking.id]);
  const candidates = useResource(load);
  const headingId = useId();

  function ask(candidate: Candidate, button: HTMLElement) {
    action.clearError();
    setOpener(button);
    setPending(candidate);
  }

  async function close() {
    const wasLocked = action.error instanceof ApiError && action.error.code === 'assignment_locked';
    setPending(null);
    action.clearError();
    if (wasLocked) {
      // Someone else confirmed a pro first: show the booking as it is now, without the assign section.
      try {
        onChanged((await api.get<{ booking: AdminBooking }>(`/admin/bookings/${booking.id}`)).booking);
      } catch {
        // The drawer refreshes itself every few seconds anyway.
      }
    }
  }

  async function confirm() {
    if (!pending) return;
    const proId = pending.id;
    const result = await action.run(() => api.post<{ booking: AdminBooking }>(`/admin/bookings/${booking.id}/reassign`, { proId }));
    if (result) {
      setPending(null);
      onChanged(result.booking);
    }
  }

  return (
    <section className="stack" aria-labelledby={headingId}>
      <h3 id={headingId} className={booking.pro ? undefined : 'unassigned'}>
        {booking.pro ? t('admin.booking.assign.titleChange') : t('admin.booking.assign.titleNoPro')}
      </h3>
      {candidates.state.status === 'loading' && <p className="small muted">{t('admin.booking.assign.loading')}</p>}
      {candidates.state.status === 'ready' &&
        (candidates.state.data.candidates.length === 0 ? (
          <p className="small muted">{t('admin.booking.assign.none')}</p>
        ) : (
          <ul className="pick-list">
            {candidates.state.data.candidates.map((c) => (
              <li key={c.id} className="row between gap8">
                <div>
                  <div className="b">{c.firstName}</div>
                  <div className="small muted">
                    {t('admin.booking.assign.line', {
                      km: c.distanceKm,
                      rating: c.ratingAverage === null ? '–' : c.ratingAverage.toFixed(1),
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className="abtn"
                  aria-haspopup="dialog"
                  aria-label={t('admin.booking.assign.buttonLabel', { name: c.firstName ?? '' })}
                  onClick={(event) => ask(c, event.currentTarget)}
                >
                  {t('admin.booking.assign.button')}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {pending && (
        <ConfirmDialog
          title={t('admin.booking.assign.confirmTitle', { name: pending.firstName ?? '' })}
          cancelLabel={t('admin.booking.assign.cancel')}
          confirmLabel={t('admin.booking.assign.confirm')}
          busy={action.busy}
          returnFocusTo={opener}
          onCancel={() => void close()}
          onConfirm={() => void confirm()}
        >
          <dl className="kv">
            <dt>{t('admin.booking.assign.factPro')}</dt>
            <dd>{pending.firstName}</dd>
            <dt>{t('admin.booking.assign.factNearby')}</dt>
            <dd>
              {t('admin.booking.assign.line', {
                km: pending.distanceKm,
                rating: pending.ratingAverage === null ? '–' : pending.ratingAverage.toFixed(1),
              })}
            </dd>
            <dt>{t('admin.booking.assign.factJob')}</dt>
            <dd>{booking.serviceName}</dd>
            <dt>{t('admin.booking.when')}</dt>
            <dd>{dateTime(booking.startsAt, timezone)}</dd>
          </dl>
          {booking.pro && <p className="small">{t('admin.booking.assign.replaces', { name: booking.pro.firstName ?? '' })}</p>}
          <p className="small muted">{t('admin.booking.assign.finalWarning')}</p>
          <ErrorText error={action.error} />
        </ConfirmDialog>
      )}
    </section>
  );
}

function MoveBooking({ booking, onChanged }: { booking: AdminBooking; onChanged: (b: AdminBooking) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const action = useAction();
  const current = zonedParts(booking.startsAt, timezone);
  const [date, setDate] = useState(current.date);
  const [time, setTime] = useState(current.time);
  const [invalid, setInvalid] = useState(false);
  const [done, setDone] = useState(false);
  const headingId = useId();

  async function move() {
    setDone(false);
    const startsAt = zonedToIso(date, time, timezone);
    setInvalid(startsAt === null);
    if (!startsAt) {
      return;
    }
    const result = await action.run(() => api.post<{ booking: AdminBooking }>(`/admin/bookings/${booking.id}/reschedule`, { startsAt }));
    if (result) {
      setDone(true);
      onChanged(result.booking);
    }
  }

  return (
    <section className="stack" aria-labelledby={headingId}>
      <h3 id={headingId}>{t('admin.booking.move.title')}</h3>
      <div className="row gap8 wrap filters">
        <div className="af">
          <label htmlFor="move-date">{t('admin.booking.move.date')}</label>
          <input id="move-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="af">
          <label htmlFor="move-time">{t('admin.booking.move.time')}</label>
          <input id="move-time" type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
        <button type="button" className="abtn" disabled={action.busy} onClick={() => void move()}>
          {t('admin.booking.move.button')}
        </button>
      </div>
      {invalid && (
        <p className="error-text" role="alert">
          {t('admin.booking.move.invalid')}
        </p>
      )}
      {done && (
        <p className="small ok" role="status">
          {t('admin.booking.move.done')}
        </p>
      )}
      <ErrorText error={action.error} />
    </section>
  );
}

/** Charging after a reported problem and refunding a reported booking are handled in Support since D126. */
type Confirmable = 'cancel' | 'refund';
/** Must match CANCEL_NOTE_MAX in the API: the note fits in one text message with the rest (D63). */
const CANCEL_NOTE_MAX = 300;

function MoneyActions({ booking, onChanged }: { booking: AdminBooking; onChanged: (b: AdminBooking) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const action = useAction();
  const [confirm, setConfirm] = useState<Confirmable | null>(null);
  const [note, setNote] = useState('');
  const [sendNote, setSendNote] = useState(false);
  const [noteMissing, setNoteMissing] = useState(false);
  const noteId = useId();
  const available: Confirmable[] = [];
  if (booking.status !== 'completed' && booking.status !== 'cancelled') available.push('cancel');
  const reported = Boolean(booking.problemReportedAt) || (booking.issues ?? []).length > 0;
  if (!reported && booking.status === 'completed' && (booking.paymentStatus === 'held' || booking.paymentStatus === 'captured'))
    available.push('refund');
  if (available.length === 0) {
    return null;
  }

  function open(kind: Confirmable) {
    action.clearError();
    setNote('');
    setSendNote(false);
    setNoteMissing(false);
    setConfirm(kind);
  }

  async function act(kind: Confirmable) {
    // Sending the note needs a note; the field says so and nothing is sent (D42).
    if (kind === 'cancel' && sendNote && !note.trim()) {
      setNoteMissing(true);
      document.getElementById(noteId)?.focus();
      return;
    }
    const body = kind === 'cancel' ? { note: note.trim() || undefined, sendToCustomer: sendNote } : undefined;
    const result = await action.run(() => api.post<{ booking: AdminBooking }>(`/admin/bookings/${booking.id}/${kind}`, body));
    if (result) {
      setConfirm(null);
      onChanged(result.booking);
    }
  }

  return (
    <section className="stack">
      {confirm ? (
        <div role="alertdialog" aria-labelledby="confirm-text" className="stack confirm">
          <p id="confirm-text">{t(`admin.booking.confirm.${confirm}`)}</p>
          {confirm === 'cancel' && (
            <div className="stack tight">
              <div className="af">
                <label htmlFor={noteId}>{t('admin.booking.cancelNote.label')}</label>
                <textarea
                  id={noteId}
                  rows={3}
                  maxLength={CANCEL_NOTE_MAX}
                  value={note}
                  aria-invalid={noteMissing && !note.trim() ? true : undefined}
                  aria-describedby={noteMissing && !note.trim() ? `${noteId}-error` : `${noteId}-hint`}
                  onChange={(e) => setNote(e.target.value)}
                />
                {noteMissing && !note.trim() ? (
                  <span id={`${noteId}-error`} className="error-text small" role="alert">
                    {t('admin.booking.cancelNote.missing')}
                  </span>
                ) : (
                  <span id={`${noteId}-hint`} className="hint">
                    {t('admin.booking.cancelNote.hint', { left: CANCEL_NOTE_MAX - note.length })}
                  </span>
                )}
              </div>
              <label className="row gap8 small">
                <input type="checkbox" checked={sendNote} onChange={(e) => setSendNote(e.target.checked)} />
                {t('admin.booking.cancelNote.send')}
              </label>
              <p className="tiny muted">{t('admin.booking.cancelNote.proNever')}</p>
            </div>
          )}
          <div className="row gap8">
            <button type="button" className="abtn ghost" onClick={() => setConfirm(null)}>
              {t('admin.booking.keep')}
            </button>
            <button type="button" className="abtn danger" disabled={action.busy} onClick={() => void act(confirm)}>
              {t(`admin.booking.do.${confirm}`)}
            </button>
          </div>
        </div>
      ) : (
        <div className="row gap8 wrap">
          {available.map((kind) => (
            <button key={kind} type="button" className="abtn ghost" aria-haspopup="dialog" onClick={() => open(kind)}>
              {t(`admin.booking.do.${kind}`)}
            </button>
          ))}
        </div>
      )}
      <ErrorText error={action.error} />
    </section>
  );
}

function BookingDetails({ booking, onChanged }: { booking: AdminBooking; onChanged: (b: AdminBooking) => void }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const step = STEP_OF[booking.status];

  return (
    <>
      <div className="row between gap8">
        <div>
          <div className="b">{booking.serviceName}</div>
          <div className="small muted">{booking.categoryName}</div>
        </div>
        <StatusBadge status={booking.status} />
      </div>
      {step >= 0 ? (
        <Progress step={step} />
      ) : (
        <p className="note">
          {t('admin.booking.cancelledNote', {
            by: t(`admin.booking.cancelledBy.${(booking.cancelledBy ?? 'unknown') as 'customer' | 'admin' | 'system' | 'unknown'}`),
          })}
        </p>
      )}

      <dl className="kv">
        <dt>{t('admin.booking.when')}</dt>
        <dd>{dateTime(booking.startsAt, timezone)}</dd>
        <dt>{t('admin.booking.where')}</dt>
        <dd>
          {booking.address}, {booking.postcode}
        </dd>
        <dt>{t('admin.booking.customer')}</dt>
        <dd>
          {booking.customerProfile ? <CustomerLink profile={booking.customerProfile} /> : booking.customer.firstName}
          {/* Phone, email and history are in the customer profile below; without one, the phone is shown here. */}
          {!booking.customerProfile && booking.customer.phone && (
            <>
              {' · '}
              <a href={`tel:${booking.customer.phone}`}>{booking.customer.phone}</a>
            </>
          )}
        </dd>
        <dt>{t('admin.booking.pro')}</dt>
        <dd>
          {booking.pro ? (
            <>
              <Link to={`/admin/providers/${booking.pro.id}`}>{booking.pro.firstName}</Link>
              {booking.pro.phone && (
                <>
                  {' · '}
                  <a href={`tel:${booking.pro.phone}`}>{booking.pro.phone}</a>
                </>
              )}
            </>
          ) : (
            <span className="unassigned">{t('admin.booking.noPro')}</span>
          )}
        </dd>
        <dt>{t('admin.booking.notes')}</dt>
        <dd>{booking.notes || '–'}</dd>
      </dl>
      {booking.customerProfile && <CustomerProfileCard profile={booking.customerProfile} />}
      {booking.customerRating && (
        <p className="small">
          {t('admin.booking.customerRated', { stars: booking.customerRating.stars, name: booking.pro?.firstName ?? '' })}
          {booking.customerRating.tags.length > 0 &&
            ` · ${booking.customerRating.tags.map((tag) => t(`customerRating.tags.${tag}`)).join(', ')}`}
        </p>
      )}
      <ProReports booking={booking} />

      <section className="stack" aria-label={t('admin.booking.money')}>
        <h3>{t('admin.booking.money')}</h3>
        <dl className="kv money">
          <MoneyRow label={t('admin.booking.price')} value={euro(booking.priceCents)} />
          {/* MISK pays a promo code's discount (D139): it is off the total and MISK's part, never the pro's. */}
          {booking.promoCode && (booking.promoDiscountCents ?? 0) > 0 && (
            <MoneyRow
              label={t(booking.promoKind === 'gift_card' ? 'giftCard.line' : 'promo.line', { code: booking.promoCode })}
              value={`−${euro(booking.promoDiscountCents ?? 0)}`}
            />
          )}
          {/* Referral credit (D140), paid by MISK the same way. */}
          {(booking.creditCents ?? 0) > 0 && <MoneyRow label={t('referral.creditLine')} value={`−${euro(booking.creditCents ?? 0)}`} />}
          {/* The team's discounts (D153), together; each one is in the activity log. MISK pays them too. */}
          {(booking.adminDiscountCents ?? 0) > 0 && (
            <MoneyRow label={t('admin.booking.discount.line')} value={`−${euro(booking.adminDiscountCents ?? 0)}`} />
          )}
          <MoneyRow label={t('admin.booking.fee')} value={euro(booking.feeCents)} />
          {booking.extrasCents > 0 && <MoneyRow label={t('admin.booking.extras')} value={euro(booking.extrasCents)} />}
          <MoneyRow label={t('admin.booking.total')} value={euro(booking.totalCents)} strong />
          <MoneyRow label={t('admin.booking.splitPro', { pct: booking.proSharePct })} value={euro(booking.split.proCents)} />
          <MoneyRow label={t('admin.booking.splitMisk')} value={euro(booking.split.miskCents)} />
          <MoneyRow label={t('admin.booking.payment')} value={t(`payment.${booking.paymentStatus}`)} />
          {(booking.refundedCents ?? 0) > 0 && <MoneyRow label={t('admin.booking.refunded')} value={euro(booking.refundedCents ?? 0)} />}
        </dl>
        <ChargeNote booking={booking} />
      </section>
      {/* Right under the money, where the charge note says a problem holds the payment (D161). */}
      <ProblemLinks booking={booking} />

      {booking.assignmentLocked && booking.pro && <AssignmentFinal booking={booking} />}
      {REASSIGNABLE.has(booking.status) && !booking.assignmentLocked && (
        <AssignPro key={`${booking.status}-${booking.pro?.id ?? ''}`} booking={booking} onChanged={onChanged} />
      )}
      {RESCHEDULABLE.has(booking.status) && <MoveBooking key={booking.id} booking={booking} onChanged={onChanged} />}
      <MoneyActions booking={booking} onChanged={onChanged} />
      <AddDiscount key={`discount-${booking.id}`} booking={booking} onChanged={onChanged} />

      <PhotoGrid ids={booking.photos.filter((p) => p.kind !== 'problem').map((p) => p.id)} label={t('admin.booking.photos')} />

      <section className="stack">
        <h3>{t('admin.booking.log')}</h3>
        {booking.actions.length === 0 ? (
          <p className="small muted">{t('admin.booking.noLog')}</p>
        ) : (
          <ul className="history">
            {booking.actions.map((entry) => (
              <LogLine key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
      </section>

      <section className="stack">
        <h3>{t('admin.booking.history')}</h3>
        <ol className="history">
          {booking.events.map((e, i) => (
            <li key={`${e.status}-${i}`}>
              <StatusBadge status={e.status} /> <span className="small muted">{dateTime(e.at, timezone)}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="stack">
        <h3>{t('admin.booking.offers')}</h3>
        {booking.preferredPro && (
          <p className="small row gap6">
            <Icon name="heart" /> {t('admin.booking.preferredPro', { name: booking.preferredPro.firstName ?? '' })}
          </p>
        )}
        {booking.offers.length === 0 ? (
          <p className="muted small">{t('admin.booking.noOffers')}</p>
        ) : (
          <ul className="history">
            {booking.offers.map((o) => (
              <li key={o.id}>
                {o.proName} · {t(`offerStatus.${o.status}`, { defaultValue: o.status })} ·{' '}
                <span className="small muted">{dateTime(o.offeredAt, timezone)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {booking.payouts.length > 0 && (
        <section className="stack">
          <h3>{t('admin.booking.payouts')}</h3>
          <ul className="history">
            {booking.payouts.map((p, i) => (
              <li key={i}>
                {euro(p.amountCents)} · {t(`payoutStatus.${p.status}`, { defaultValue: p.status })}
                {p.error && <span className="error-text small"> {p.error}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/**
 * "Assign a stand-in" (D99): for a plan visit whose pro is off that day and found nobody, the free pros of the
 * trade nearby, each with an Assign button that opens the same confirmation as D88 (Cancel / Confirm Assignment).
 */
function AssignStandIn({ visit, onAssigned }: { visit: AdminVisit; onAssigned: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const action = useAction();
  const [pending, setPending] = useState<Candidate | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const load = useCallback(() => api.get<{ candidates: Candidate[] }>(`/admin/visits/${visit.id}/stand-in-candidates`), [api, visit.id]);
  const candidates = useResource(load);
  const headingId = useId();

  async function confirm() {
    if (!pending) return;
    const proId = pending.id;
    const done = await action.run(async () => {
      await api.post(`/admin/visits/${visit.id}/stand-in`, { proId });
      return true;
    });
    if (done) {
      setPending(null);
      onAssigned();
    }
  }

  return (
    <section className="stack" aria-labelledby={headingId}>
      <h3 id={headingId} className="unassigned">
        {t('admin.booking.standIn.title')}
      </h3>
      <p className="small muted">{t('admin.booking.standIn.hint', { name: visit.pro.firstName ?? '' })}</p>
      {candidates.state.status === 'loading' && <p className="small muted">{t('admin.booking.assign.loading')}</p>}
      {candidates.state.status === 'error' && <p className="small error-text">{t('admin.booking.standIn.failed')}</p>}
      {candidates.state.status === 'ready' &&
        (candidates.state.data.candidates.length === 0 ? (
          <p className="small muted">{t('admin.booking.standIn.none')}</p>
        ) : (
          <ul className="pick-list">
            {candidates.state.data.candidates.map((c) => (
              <li key={c.id} className="row between gap8">
                <div>
                  <div className="b">{c.firstName}</div>
                  <div className="small muted">
                    {t('admin.booking.assign.line', {
                      km: c.distanceKm,
                      rating: c.ratingAverage === null ? '–' : c.ratingAverage.toFixed(1),
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className="abtn"
                  aria-haspopup="dialog"
                  aria-label={t('admin.booking.assign.buttonLabel', { name: c.firstName ?? '' })}
                  onClick={(event) => {
                    action.clearError();
                    setOpener(event.currentTarget);
                    setPending(c);
                  }}
                >
                  {t('admin.booking.assign.button')}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {pending && (
        <ConfirmDialog
          title={t('admin.booking.standIn.confirmTitle', { name: pending.firstName ?? '' })}
          cancelLabel={t('admin.booking.assign.cancel')}
          confirmLabel={t('admin.booking.assign.confirm')}
          busy={action.busy}
          returnFocusTo={opener}
          onCancel={() => {
            setPending(null);
            action.clearError();
          }}
          onConfirm={() => void confirm()}
        >
          <dl className="kv">
            <dt>{t('admin.booking.assign.factPro')}</dt>
            <dd>{pending.firstName}</dd>
            <dt>{t('admin.booking.assign.factNearby')}</dt>
            <dd>
              {t('admin.booking.assign.line', {
                km: pending.distanceKm,
                rating: pending.ratingAverage === null ? '–' : pending.ratingAverage.toFixed(1),
              })}
            </dd>
            <dt>{t('admin.booking.standIn.factVisit')}</dt>
            <dd>{visit.planName}</dd>
            <dt>{t('admin.booking.when')}</dt>
            <dd>{dateTime(visit.startsAt, timezone)}</dd>
          </dl>
          <p className="small muted">{t('admin.booking.standIn.warning', { name: visit.pro.firstName ?? '' })}</p>
          <ErrorText error={action.error} />
        </ConfirmDialog>
      )}
    </section>
  );
}

function VisitDetails({ visit, onAssigned }: { visit: AdminVisit; onAssigned: () => void }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const live = visit.status === 'planned' && new Date(visit.startsAt) <= new Date();
  const step = visit.status === 'completed' ? 4 : live ? 3 : 1;

  return (
    <>
      <div className="row between gap8">
        <div>
          <div className="b">{visit.planName}</div>
          <div className="small muted">
            {visit.categoryName} · {t('admin.bookings.typeVisit')}
          </div>
        </div>
        <span className="badge b">{t(`admin.bookings.visitStatus.${visit.status}`)}</span>
      </div>
      {visit.status === 'skipped' || visit.status === 'cancelled' ? null : <Progress step={step} />}
      <dl className="kv">
        <dt>{t('admin.booking.when')}</dt>
        <dd>{dateTime(visit.startsAt, timezone)}</dd>
        <dt>{t('admin.booking.where')}</dt>
        <dd>
          {visit.address}, {visit.postcode}
        </dd>
        <dt>{t('admin.booking.customer')}</dt>
        <dd>
          {visit.customerProfile ? (
            <CustomerLink profile={visit.customerProfile} />
          ) : (
            [visit.customer.firstName, visit.customer.lastName].filter(Boolean).join(' ')
          )}
          {!visit.customerProfile && visit.customer.phone && (
            <>
              {' · '}
              <a href={`tel:${visit.customer.phone}`}>{visit.customer.phone}</a>
            </>
          )}
          {!visit.customerProfile && visit.customer.email && (
            <>
              {' · '}
              <a href={`mailto:${visit.customer.email}`}>{visit.customer.email}</a>
            </>
          )}
        </dd>
        <dt>{t('admin.booking.pro')}</dt>
        <dd>
          <Link to={`/admin/providers/${visit.pro.id}`}>{visit.pro.firstName}</Link>
          {visit.standInFor && (
            <span className="small muted"> · {t('admin.booking.standIn.standingInFor', { name: visit.standInFor.firstName ?? '' })}</span>
          )}
          {visit.pro.phone && (
            <>
              {' · '}
              <a href={`tel:${visit.pro.phone}`}>{visit.pro.phone}</a>
            </>
          )}
        </dd>
        <dt>{t('admin.booking.visit.tasks')}</dt>
        <dd>
          {visit.tasks.join(', ')}
          {visit.status === 'completed' && (
            <div className="small muted">
              {t('admin.booking.visit.tasksDone', { done: visit.tasksDone.length, total: visit.tasks.length })}
            </div>
          )}
        </dd>
        <dt>{t('admin.booking.notes')}</dt>
        <dd>{visit.notes || '–'}</dd>
        {visit.pause && (
          <>
            <dt>{t('admin.booking.visit.paused')}</dt>
            <dd>
              {t('admin.booking.visit.pausedBy', {
                from: dayName(`${visit.pause.startsOn}T12:00:00Z`, 'UTC'),
                to: dayName(`${visit.pause.endsOn}T12:00:00Z`, 'UTC'),
                credit: euro(visit.pause.creditCents),
                count: visit.pause.visitsCalledOff,
              })}
            </dd>
          </>
        )}
      </dl>
      {visit.standInNeeded && <AssignStandIn visit={visit} onAssigned={onAssigned} />}
      {visit.customerProfile && <CustomerProfileCard profile={visit.customerProfile} />}
      <section className="stack" aria-label={t('admin.booking.money')}>
        <h3>{t('admin.booking.money')}</h3>
        <dl className="kv money">
          <MoneyRow label={t('admin.booking.visit.perVisit')} value={euro(visit.perVisitCents)} strong />
          <MoneyRow label={t('admin.booking.visit.monthly')} value={euro(visit.priceCents)} />
          <MoneyRow label={t('admin.booking.visit.proMonthly', { pct: visit.proSharePct })} value={euro(visit.proMonthlyCents)} />
          <MoneyRow label={t('admin.booking.visit.miskMonthly')} value={euro(visit.miskMonthlyCents)} />
          <MoneyRow
            label={t('admin.booking.visit.billing')}
            value={t(`admin.bookings.subscription.${visit.subscriptionStatus as 'active'}`)}
          />
        </dl>
        <p className="small muted">{t('admin.booking.visit.billingNote')}</p>
      </section>
    </>
  );
}

type Loaded = { booking: AdminBooking; visit: null } | { booking: null; visit: AdminVisit };

export function AdminBookingDrawer({ item, onClose, onChanged }: { item: OpenItem; onClose: () => void; onChanged: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const load = useCallback(
    (): Promise<Loaded> =>
      item.kind === 'booking'
        ? api.get<{ booking: AdminBooking }>(`/admin/bookings/${item.id}`).then((r) => ({ booking: r.booking, visit: null }))
        : api.get<{ visit: AdminVisit }>(`/admin/visits/${item.id}`).then((r) => ({ booking: null, visit: r.visit })),
    [api, item.kind, item.id],
  );
  const { state, reload, update } = useResource(load);
  usePolling(reload, REFRESH_MS);
  const title = state.status === 'ready' ? (state.data.booking?.number ?? state.data.visit?.number ?? '') : t('admin.booking.loading');

  const changed = useCallback(
    (booking: AdminBooking) => {
      update(() => ({ booking, visit: null }));
      onChanged();
    },
    [update, onChanged],
  );

  return (
    <Drawer title={title} closeLabel={t('admin.booking.close')} onClose={onClose}>
      <ResourceState state={state} reload={reload}>
        {({ booking, visit }) =>
          booking ? (
            <BookingDetails booking={booking} onChanged={changed} />
          ) : visit ? (
            <VisitDetails
              visit={visit}
              onAssigned={() => {
                reload();
                onChanged();
              }}
            />
          ) : null
        }
      </ResourceState>
    </Drawer>
  );
}
