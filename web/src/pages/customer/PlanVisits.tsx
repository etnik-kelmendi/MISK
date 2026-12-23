import type { TFunction } from 'i18next';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMarket } from '../../api/MarketContext';
import type { Subscription, SubscriptionVisit } from '../../api/types';
import { ErrorText } from '../../components/ErrorText';
import { AddToCalendar, customerVisitEvent } from '../../components/AddToCalendar';
import { Icon } from '../../components/Icon';
import { Sheet } from '../../components/Sheet';
import { dateTime, dayKey, dayName, dayParts, time } from '../../lib/format';
import { changeable, changeDeadline, SKIPS_PER_MONTH, timeLeft } from '../../lib/plans';
import type { PauseControl } from './PlanPause';

/** "2 d 4 h", "5 h 12 min" or "12 min" left (D169). */
export function leftText(t: TFunction, left: NonNullable<ReturnType<typeof timeLeft>>): string {
  if (left.unit === 'days') return t('subscription.leftDays', { days: left.days, hours: left.hours });
  if (left.unit === 'hours') return t('subscription.leftHours', { hours: left.hours, minutes: left.minutes });
  return t('subscription.leftMinutes', { minutes: left.minutes });
}

/** What the customer can do with a visit; the page asks the API and shows the answer. */
export interface VisitActions {
  busy: boolean;
  onSkip: (visit: SubscriptionVisit) => void;
  onUndo: (visit: SubscriptionVisit) => void;
  onMove: (visit: SubscriptionVisit) => void;
  onWithdraw: (visit: SubscriptionVisit) => void;
}

/** Whether a visit can be changed now, and why not (D90). */
function useVisitRules(subscription: Subscription, visit: SubscriptionVisit, now: number) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const open = changeable(visit.startsAt, now);
  const monthFull = (visit.skipsUsedInMonth ?? 0) >= (subscription.skipsPerMonth ?? SKIPS_PER_MONTH);
  const running = subscription.status === 'active' || subscription.status === 'past_due';
  const planned = visit.status === 'planned' && running;
  const free = planned && open && !visit.pendingMove;
  const note = !running
    ? null
    : !open
      ? t('subscription.tooLate')
      : planned && monthFull && !visit.pendingMove
        ? t('subscription.noSkipsInMonth', { month: dayParts(visit.startsAt, timezone).month })
        : null;
  return { running, planned, open, canMove: free, canSkip: free && !monthFull, note };
}

/** Who comes: the regular pro, or a stand-in for this visit. */
function usePro(subscription: Subscription, visit: SubscriptionVisit): string {
  const { t } = useTranslation();
  return visit.proName ?? subscription.proName ?? t('subscription.yourPro');
}

/** "Moved from …" and a move the pro has not answered yet, with Withdraw (D77). */
function MoveState({ subscription, visit, actions }: { subscription: Subscription; visit: SubscriptionVisit; actions: VisitActions }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const pro = subscription.proName ?? t('subscription.yourPro');
  return (
    <>
      {visit.movedFrom && <p className="tiny muted">{t('subscription.movedFrom', { date: dateTime(visit.movedFrom, timezone) })}</p>}
      {visit.pendingMove && (
        <p className="tiny move-waiting" role="status">
          {t('subscription.moveWaiting', { pro, date: dateTime(visit.pendingMove.toStartsAt, timezone) })}{' '}
          <button
            type="button"
            className="link"
            disabled={actions.busy}
            aria-label={t('subscription.withdrawLabel', { date: dateTime(visit.startsAt, timezone) })}
            onClick={() => actions.onWithdraw(visit)}
          >
            {t('subscription.withdraw')}
          </button>
        </p>
      )}
    </>
  );
}

function MoveButton({
  visit,
  enabled,
  noteId,
  onMove,
}: {
  visit: SubscriptionVisit;
  enabled: boolean;
  noteId?: string;
  onMove: () => void;
}) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  return (
    <button
      type="button"
      className="plan-action"
      aria-haspopup="dialog"
      disabled={!enabled}
      aria-describedby={enabled ? undefined : noteId}
      aria-label={t('subscription.moveLabel', { date: dateTime(visit.startsAt, timezone) })}
      onClick={onMove}
    >
      <Icon name="calendar" /> {t('subscription.move')}
    </button>
  );
}

function SkipButton({
  visit,
  enabled,
  noteId,
  onSkip,
}: {
  visit: SubscriptionVisit;
  enabled: boolean;
  noteId?: string;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  return (
    <button
      type="button"
      className="plan-action"
      disabled={!enabled}
      aria-describedby={enabled ? undefined : noteId}
      aria-label={t('subscription.skipLabel', { date: dateTime(visit.startsAt, timezone) })}
      onClick={onSkip}
    >
      <Icon name="arrowR" /> {t('subscription.skip')}
    </button>
  );
}

/**
 * The next scheduled visit (D125): when, who comes, the chat with the regular pro, and Move, Skip and Pause side by
 * side. Without a visit (a running pause, winter) the chat and Pause stay.
 */
export function NextVisitCard({
  subscription,
  visit,
  emptyText,
  now,
  actions,
  pause,
}: {
  subscription: Subscription;
  visit: SubscriptionVisit | null;
  emptyText: string;
  now: number;
  actions: VisitActions;
  pause: PauseControl;
}) {
  const { t } = useTranslation();
  const chatName = subscription.proName ?? t('subscription.yourPro');
  const unread = subscription.unreadMessages ?? 0;
  return (
    <section className="card next-visit" aria-labelledby="next-visit-heading">
      <div className="row between">
        <h2 id="next-visit-heading" className="h-sm">
          {t('subscription.nextVisit')}
        </h2>
        {visit?.movedFrom && <span className="badge b">{t('subscription.moved')}</span>}
      </div>
      <div className="row">
        {visit ? <NextVisitWhen subscription={subscription} visit={visit} /> : <p className="small muted grow">{emptyText}</p>}
        {subscription.proName && (
          <Link
            to={`/my-plans/${subscription.id}/chat`}
            className="iconbtn soft plan-chat"
            aria-label={
              unread ? t('subscription.chatUnread', { name: chatName, count: unread }) : t('subscription.chatWith', { name: chatName })
            }
          >
            <Icon name="chat" />
            {unread > 0 && (
              <span className="chat-dot" aria-hidden="true">
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </Link>
        )}
      </div>
      {visit && <MoveState subscription={subscription} visit={visit} actions={actions} />}
      {visit && <VisitCalendar subscription={subscription} visit={visit} />}
      {visit ? (
        <NextVisitActions subscription={subscription} visit={visit} now={now} actions={actions} pause={pause} />
      ) : (
        pause.button && <div className="plan-actions">{pause.button}</div>
      )}
      {pause.notes}
    </section>
  );
}

/** "Add to calendar" for a planned visit (D137). */
function VisitCalendar({ subscription, visit }: { subscription: Subscription; visit: SubscriptionVisit }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  return <AddToCalendar event={customerVisitEvent(subscription, visit, t)} fileName={`visit-${dayKey(visit.startsAt, timezone)}`} />;
}

function NextVisitWhen({ subscription, visit }: { subscription: Subscription; visit: SubscriptionVisit }) {
  const { timezone } = useMarket();
  const pro = usePro(subscription, visit);
  return (
    <p className="grow next-visit-when">
      <span className="b big block">{dayName(visit.startsAt, timezone)}</span>
      <span className="b small block">
        {time(visit.startsAt, timezone)} – {time(visit.endsAt, timezone)}
      </span>
      <span className="small muted block">{pro}</span>
    </p>
  );
}

function NextVisitActions({
  subscription,
  visit,
  now,
  actions,
  pause,
}: {
  subscription: Subscription;
  visit: SubscriptionVisit;
  now: number;
  actions: VisitActions;
  pause: PauseControl;
}) {
  const noteId = useId();
  const rules = useVisitRules(subscription, visit, now);
  return (
    <>
      <div className="plan-actions">
        <MoveButton visit={visit} enabled={rules.canMove} noteId={rules.note ? noteId : undefined} onMove={() => actions.onMove(visit)} />
        <SkipButton
          visit={visit}
          enabled={rules.canSkip && !actions.busy}
          noteId={rules.note ? noteId : undefined}
          onSkip={() => actions.onSkip(visit)}
        />
        {pause.button}
      </div>
      {rules.note && (
        <p id={noteId} className="tiny muted">
          {rules.note}
        </p>
      )}
    </>
  );
}

/** One later visit: a planned one opens its own pop-up, a skipped one can be undone, a paused one says so. */
function VisitRow({
  subscription,
  visit,
  now,
  actions,
  onOpen,
}: {
  subscription: Subscription;
  visit: SubscriptionVisit;
  now: number;
  actions: VisitActions;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const noteId = useId();
  const pro = usePro(subscription, visit);
  const rules = useVisitRules(subscription, visit, now);
  const skipped = visit.status === 'skipped';
  const paused = visit.status === 'cancelled' && Boolean(visit.pausedBy);
  const when = dateTime(visit.startsAt, timezone);
  // A skip can be undone until 24 hours before the visit: the row counts down to that moment (D169).
  const undoLeft = skipped && rules.running ? timeLeft(changeDeadline(visit.startsAt), now) : null;
  const text = (
    <span className="grow visit-row-text">
      <span className="b small block">{dayName(visit.startsAt, timezone)}</span>
      <span className="tiny block">
        {time(visit.startsAt, timezone)} – {time(visit.endsAt, timezone)}
        {skipped ? ` · ${t('subscription.skipped')}` : ` · ${pro} · ${subscription.tasks.slice(0, 2).join(', ')}`}
      </span>
      {skipped && rules.running && (
        <span id={noteId} className={`tiny block undo-countdown ${undoLeft ? '' : 'closed'}`}>
          {undoLeft
            ? t('subscription.undoCountdown', { date: dateTime(new Date(changeDeadline(visit.startsAt)).toISOString(), timezone), left: leftText(t, undoLeft) })
            : t('subscription.undoClosed')}
        </span>
      )}
      {visit.pendingMove && !skipped && (
        <span className="tiny block move-waiting">
          {t('subscription.moveWaiting', {
            pro: subscription.proName ?? t('subscription.yourPro'),
            date: dateTime(visit.pendingMove.toStartsAt, timezone),
          })}
        </span>
      )}
    </span>
  );
  if (rules.planned) {
    return (
      <li>
        <button type="button" className="visit-row" aria-haspopup="dialog" onClick={onOpen}>
          {text}
          {visit.movedFrom && <span className="badge b">{t('subscription.moved')}</span>}
          <Icon name="chevR" />
        </button>
      </li>
    );
  }
  return (
    <li className={`visit-row ${skipped || paused ? 'muted-visit' : ''}`}>
      {text}
      {paused && <span className="badge grey">{t('subscription.pause.visitPaused')}</span>}
      {skipped && rules.running && (
        <button
          type="button"
          className="mini-btn"
          disabled={actions.busy || !rules.open}
          aria-describedby={noteId}
          aria-label={t('subscription.undoLabel', { date: when })}
          onClick={() => actions.onUndo(visit)}
        >
          {t('subscription.undo')}
        </button>
      )}
    </li>
  );
}

/** The visits after the next one, in one list with a line between them (D125). */
export function VisitList({
  subscription,
  visits,
  now,
  actions,
  onOpen,
}: {
  subscription: Subscription;
  visits: SubscriptionVisit[];
  now: number;
  actions: VisitActions;
  onOpen: (visit: SubscriptionVisit) => void;
}) {
  const { t } = useTranslation();
  return visits.length === 0 ? (
    <p className="card small muted">{t('subscription.noMoreVisits')}</p>
  ) : (
    <ul className="card visit-list">
      {visits.map((visit) => (
        <VisitRow key={visit.id} subscription={subscription} visit={visit} now={now} actions={actions} onOpen={() => onOpen(visit)} />
      ))}
    </ul>
  );
}

/** One scheduled visit from the list, with Move and Skip (D125). */
export function VisitSheet({
  subscription,
  visit,
  now,
  actions,
  error,
  onClose,
}: {
  subscription: Subscription;
  visit: SubscriptionVisit;
  now: number;
  actions: VisitActions;
  error: unknown;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const noteId = useId();
  const rules = useVisitRules(subscription, visit, now);
  return (
    <Sheet title={t('subscription.visitTitle')} closeLabel={t('common.close')} onClose={onClose} stillPage>
      <div className="stack">
        <div className="row between">
          <NextVisitWhen subscription={subscription} visit={visit} />
          {visit.movedFrom && <span className="badge b">{t('subscription.moved')}</span>}
        </div>
        <p className="small muted">{subscription.tasks.join(', ')}</p>
        <MoveState subscription={subscription} visit={visit} actions={actions} />
        <VisitCalendar subscription={subscription} visit={visit} />
        <div className="plan-actions">
          <MoveButton visit={visit} enabled={rules.canMove} noteId={rules.note ? noteId : undefined} onMove={() => actions.onMove(visit)} />
          <SkipButton
            visit={visit}
            enabled={rules.canSkip && !actions.busy}
            noteId={rules.note ? noteId : undefined}
            onSkip={() => actions.onSkip(visit)}
          />
        </div>
        {rules.note && (
          <p id={noteId} className="tiny muted">
            {rules.note}
          </p>
        )}
        <ErrorText error={error} />
      </div>
    </Sheet>
  );
}
