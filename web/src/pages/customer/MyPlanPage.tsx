import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type { PaymentStep, Subscription, SubscriptionVisit, VisitMoveOptions } from '../../api/types';
import { useResource } from '../../api/useResource';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { ResourceState } from '../../components/ResourceState';
import { Sheet } from '../../components/Sheet';
import { dateTime, dayKey, dayName, euro, longDate, time } from '../../lib/format';
import { PLANNING_DAYS, SKIPS_PER_MONTH, waitsForSeason } from '../../lib/plans';
import { useAction } from '../../lib/useAction';
import { useNow } from '../../lib/useNow';
import { usePolling } from '../../lib/usePolling';
import { CardPayment } from '../../payments/CardPayment';
import { AppHeader } from '../../shells/Shells';
import { planStatus } from './CustomerPlansPage';
import { PlanOverview } from './PlanOverview';
import { openPause, usePlanPause } from './PlanPause';
import { NextVisitCard, VisitList, VisitSheet, type VisitActions } from './PlanVisits';

const DAY_MS = 24 * 3600 * 1000;

function FinishPayment({ subscription, onConfirmed }: { subscription: Subscription; onConfirmed: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const load = useCallback(() => api.get<{ payment: PaymentStep | null }>(`/subscriptions/${subscription.id}/payment`), [api, subscription.id]);
  const { state, reload } = useResource(load);

  /** After a card set-up (D91) the server checks the card, so the plan starts without waiting for the webhook. */
  async function confirmed(payment: PaymentStep) {
    if (payment.confirm === 'setup') {
      try {
        await api.post(`/subscriptions/${subscription.id}/payment/check`);
      } catch (error) {
        // The webhook starts the plan instead; the page keeps checking.
        console.warn('Could not check the card set-up', error);
      }
    }
    onConfirmed();
  }

  return (
    <section aria-label={t('pay.title')}>
      <h2 className="h-sm">{t('pay.finish')}</h2>
      <ResourceState state={state} reload={reload}>
        {({ payment }) =>
          payment ? (
            <CardPayment
              payment={payment}
              amountLabel={t('plans.perMonth', { price: euro(subscription.priceCents) })}
              setupLabel={
                subscription.billingStartsAt ? t('subscribe.saveCard', { date: dayName(subscription.billingStartsAt, timezone) }) : undefined
              }
              onConfirmed={() => void confirmed(payment)}
            />
          ) : (
            <p className="muted" role="status">
              {t('pay.checking')}
            </p>
          )
        }
      </ResourceState>
    </section>
  );
}

/**
 * Move one visit (D77, D90): the nearby days of the same week, each saying whether the pro is free then, or why
 * the visit cannot move. The pro confirms the new day; until then the visit keeps its time.
 */
function MoveSheet({
  subscription,
  visit,
  onClose,
  onRequested,
}: {
  subscription: Subscription;
  visit: SubscriptionVisit;
  onClose: () => void;
  onRequested: (next: Subscription) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const pro = subscription.proName ?? t('subscription.yourPro');
  const load = useCallback(
    () => api.get<VisitMoveOptions>(`/subscriptions/${subscription.id}/visits/${visit.id}/move-options`),
    [api, subscription.id, visit.id],
  );
  const { state, reload } = useResource(load);
  const [chosen, setChosen] = useState<string | null>(null);
  const { run, busy, error } = useAction();

  async function send() {
    if (!chosen) return;
    const result = await run(() =>
      api.post<{ subscription: Subscription }>(`/subscriptions/${subscription.id}/visits/${visit.id}/move`, { startsAt: chosen }),
    );
    if (result) onRequested(result.subscription);
  }

  const hasOptions = state.status === 'ready' && state.data.options.length > 0;
  return (
    <Sheet
      title={t('subscription.moveTitle')}
      closeLabel={t('common.close')}
      onClose={onClose}
      footer={
        hasOptions && (
          <button type="button" className="cta" disabled={busy || !chosen} onClick={() => void send()}>
            {t('subscription.moveSend', { pro })}
          </button>
        )
      }
    >
      <div className="stack">
        <p className="small muted">{t('subscription.moveNow', { date: dateTime(visit.startsAt, timezone) })}</p>
        <ResourceState state={state} reload={reload}>
          {({ options, days, reason }) => {
            if (reason && reason !== 'no_free_day') {
              return (
                <p className="info amber" role="status">
                  {t(`subscription.moveReasons.${reason}`, { pro })}
                </p>
              );
            }
            // Older answers list only the free days.
            const nearby = days ?? options.map((option) => ({ ...option, free: true }));
            return (
              <>
                <p className="small">{t('subscription.moveIntro', { pro, time: time(visit.startsAt, timezone) })}</p>
                {nearby.length > 0 && (
                  <fieldset className="choices">
                    <legend className="h-sm">{t('subscription.moveChoose')}</legend>
                    {nearby.map((day) => (
                      <label key={day.startsAt} className={`choice ${chosen === day.startsAt ? 'on' : ''} ${day.free ? '' : 'busy'}`}>
                        <input
                          type="radio"
                          name="move-day"
                          disabled={!day.free}
                          checked={chosen === day.startsAt}
                          onChange={() => setChosen(day.startsAt)}
                        />
                        <span className="grow b">{dateTime(day.startsAt, timezone)}</span>
                        <span className={`badge ${day.free ? 'g' : 'grey'}`}>
                          {day.free ? t('subscription.proFree', { pro }) : t('subscription.proBusy', { pro })}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {options.length === 0 ? (
                  <p className="info amber" role="status">
                    {t('subscription.moveReasons.no_free_day', { pro })}
                  </p>
                ) : (
                  <p className="tiny muted">{t('subscription.moveHelp', { pro })}</p>
                )}
              </>
            );
          }}
        </ResourceState>
        <ErrorText error={error} />
      </div>
    </Sheet>
  );
}

/** Cancel subscription (D90): first says when the minimum term ends and when the plan would end, then confirms. */
function CancelPlan({ subscription, onChanged }: { subscription: Subscription; onChanged: (s: Subscription) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const { run, busy, error } = useAction();
  const [asking, setAsking] = useState(false);
  const now = useNow();

  async function cancel() {
    const result = await run(() => api.post<{ subscription: Subscription }>(`/subscriptions/${subscription.id}/cancel`));
    if (result) {
      setAsking(false);
      onChanged(result.subscription);
    }
  }

  return (
    <section className="stack">
      <div className="lgroup">
        <button type="button" className="lrow danger-row" aria-haspopup="dialog" onClick={() => setAsking(true)}>
          <Icon name="x" /> <span className="grow">{t('subscription.cancelSubscription')}</span>
        </button>
      </div>
      {asking && (
        <Sheet
          title={t('subscription.cancelTitle')}
          closeLabel={t('common.close')}
          onClose={() => setAsking(false)}
          footer={
            <div className="row gap8">
              <button type="button" className="btn btn-ghost grow" onClick={() => setAsking(false)}>
                {t('subscription.cancelBack')}
              </button>
              <button type="button" className="btn btn-danger grow" disabled={busy} onClick={() => void cancel()}>
                {t('subscription.cancelConfirm')}
              </button>
            </div>
          }
        >
          <div className="stack">
            {subscription.minTermEndsAt && (
              <p className="info amber">
                <Icon name="calendar" />
                <span>
                  {new Date(subscription.minTermEndsAt).getTime() > now
                    ? t('subscription.cancelMinTerm', { count: subscription.minTermMonths, date: longDate(subscription.minTermEndsAt, timezone) })
                    : t('subscription.cancelMinTermOver', { count: subscription.minTermMonths, date: longDate(subscription.minTermEndsAt, timezone) })}
                </span>
              </p>
            )}
            {subscription.cancelEndsAt && <p>{t('subscription.cancelEnds', { date: longDate(subscription.cancelEndsAt, timezone) })}</p>}
            <p className="small muted">{t('subscription.cancelRule')}</p>
            <ErrorText error={error} />
          </div>
        </Sheet>
      )}
    </section>
  );
}

/** The plan is ending (D90): until when, why, and "Keep my plan" to take the cancellation back. */
function EndingNote({ subscription, onChanged }: { subscription: Subscription; onChanged: (s: Subscription) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const { run, busy, error } = useAction();
  if (!subscription.endsAt) return null;
  const endsAt = subscription.endsAt;
  const atTermEnd = subscription.minTermEndsAt !== undefined && Math.abs(new Date(subscription.minTermEndsAt).getTime() - new Date(endsAt).getTime()) < DAY_MS;
  return (
    <div className="info amber" role="status">
      <Icon name="calendar" />
      <span className="stack tight">
        <span>
          <b>{t('subscription.endsTitle', { date: longDate(endsAt, timezone) })}</b>{' '}
          {atTermEnd ? t('subscription.endsAtTerm', { count: subscription.minTermMonths }) : t('subscription.endsAfterNotice')}{' '}
          {t('subscription.endsVisits')}
        </span>
        <span>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() =>
              void run(() => api.post<{ subscription: Subscription }>(`/subscriptions/${subscription.id}/keep`)).then((result) => {
                if (result) onChanged(result.subscription);
              })
            }
          >
            {t('subscription.keepPlan')}
          </button>
        </span>
        <ErrorText error={error} />
      </span>
    </div>
  );
}

function PlanView({
  subscription,
  onChanged,
  reload,
}: {
  subscription: Subscription;
  onChanged: (s: Subscription) => void;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const visitAction = useAction();
  const [moving, setMoving] = useState<SubscriptionVisit | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const pause = usePlanPause(subscription, onChanged);
  const running = subscription.status === 'active' || subscription.status === 'past_due';
  const ending = running && subscription.endsAt !== null;
  const now = useNow();
  // Made out of season (D124): nothing is charged and no pro comes before the season starts.
  const scheduled = waitsForSeason(subscription, dayKey(new Date(now).toISOString(), timezone), now);
  const from = scheduled && subscription.billingStartsAt ? new Date(subscription.billingStartsAt).getTime() : now;
  // The next 4 weeks, or the first 4 of a plan that waits for its season; visits called off by a pause stay listed, marked Paused (D78).
  const upcoming = subscription.visits.filter((v) => {
    const at = new Date(v.startsAt).getTime();
    return at > now && at <= from + PLANNING_DAYS * DAY_MS && (v.status !== 'cancelled' || Boolean(v.pausedBy));
  });
  // The next one that takes place has its own card, so it is not listed again (D125).
  const next = upcoming.find((v) => v.status === 'planned') ?? null;
  const later = upcoming.filter((v) => v !== next);
  const opened = later.find((v) => v.id === openId && v.status === 'planned');

  async function visitCall(visit: SubscriptionVisit, action: 'skip' | 'unskip' | 'move/withdraw') {
    const result = await visitAction.run(() =>
      api.post<{ subscription: Subscription }>(`/subscriptions/${subscription.id}/visits/${visit.id}/${action}`),
    );
    if (!result) return;
    if (action === 'skip') setOpenId(null);
    onChanged(result.subscription);
  }
  const actions: VisitActions = {
    busy: visitAction.busy,
    onSkip: (visit) => void visitCall(visit, 'skip'),
    onUndo: (visit) => void visitCall(visit, 'unskip'),
    onMove: (visit) => {
      setOpenId(null);
      setMoving(visit);
    },
    onWithdraw: (visit) => void visitCall(visit, 'move/withdraw'),
  };

  return (
    <div className="body my-plan">
      <PlanOverview subscription={subscription} pauseText={pause.text} />

      {ending && <EndingNote subscription={subscription} onChanged={onChanged} />}

      {scheduled && !ending && subscription.billingStartsAt && (
        <p className="info amber" role="status">
          <Icon name="calendar" />
          <span>{t('subscription.waitsForSeason', { date: longDate(subscription.billingStartsAt, timezone) })}</span>
        </p>
      )}

      {subscription.status === 'awaiting_payment' && <FinishPayment subscription={subscription} onConfirmed={reload} />}
      {subscription.status === 'past_due' && (
        <p className="info amber" role="alert">
          {/* The first month never went through (D91): its visits are on hold until it does. */}
          {subscription.startedAt ? t('subscription.pastDue') : t('subscription.firstPaymentFailed')}
        </p>
      )}

      {running && (
        <NextVisitCard
          subscription={subscription}
          visit={next}
          emptyText={
            subscription.billingPaused
              ? t('subscription.noVisitsWinter')
              : upcoming.length > 0 || openPause(subscription)?.status === 'running'
                ? t('subscription.noNextVisit')
                : t('subscription.noVisits')
          }
          now={now}
          actions={actions}
          pause={pause}
        />
      )}

      {running && (
        <section aria-labelledby="visits-heading" className="stack">
          <div className="row between visits-head">
            <h2 id="visits-heading" className="h-sm">
              {t('subscription.upcoming')}
            </h2>
            <p className="small muted">
              {t('subscription.skipsLeft')} <b className="ink">{subscription.skipsLeftThisMonth ?? SKIPS_PER_MONTH}</b>
            </p>
          </div>
          <VisitList subscription={subscription} visits={later} now={now} actions={actions} onOpen={(visit) => setOpenId(visit.id)} />
          <p className="tiny muted">{t('subscription.skipNote', { count: subscription.skipsPerMonth ?? SKIPS_PER_MONTH })}</p>
          {!opened && <ErrorText error={visitAction.error} />}
        </section>
      )}

      {opened && (
        <VisitSheet
          subscription={subscription}
          visit={opened}
          now={now}
          actions={actions}
          error={visitAction.error}
          onClose={() => {
            visitAction.clearError();
            setOpenId(null);
          }}
        />
      )}
      {moving && (
        <MoveSheet
          subscription={subscription}
          visit={moving}
          onClose={() => setMoving(null)}
          onRequested={(changed) => {
            setMoving(null);
            onChanged(changed);
          }}
        />
      )}

      {running && !ending && <CancelPlan subscription={subscription} onChanged={onChanged} />}
    </div>
  );
}

/** My plan (D77, D78, D90, D125): the plan at a glance, the next visit, the rest of the next 4 weeks, and cancelling. */
export function MyPlanPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const api = useApi();
  const { timezone } = useMarket();
  const load = useCallback(() => api.get<{ subscription: Subscription }>(`/subscriptions/${encodeURIComponent(id)}`), [api, id]);
  const { state, reload, update } = useResource(load);
  // Picks up the first payment going through.
  usePolling(reload, 8_000, state.status === 'ready' && state.data.subscription.status === 'awaiting_payment');
  const status = state.status === 'ready' ? planStatus(state.data.subscription, timezone) : null;
  return (
    <>
      <AppHeader
        title={t('subscription.title')}
        back="/plans"
        right={status && <span className={`badge ${status.tone}`}>{t(`subscription.status.${status.label}`)}</span>}
      />
      <ResourceState state={state} reload={reload}>
        {({ subscription }) => (
          <PlanView
            subscription={subscription}
            reload={reload}
            // Actions answer without the card, which only the single-plan read asks the payment provider for.
            onChanged={(next) => update((current) => ({ subscription: { ...next, paymentMethod: next.paymentMethod ?? current.subscription.paymentMethod } }))}
          />
        )}
      </ResourceState>
    </>
  );
}
