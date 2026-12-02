import type { TFunction } from 'i18next';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { ApiError } from '../../api/client';
import { useMarket } from '../../api/MarketContext';
import type { PaymentStep, PlanQuote, PublicPlan, Subscription } from '../../api/types';
import { useApiErrorHandler, useResource } from '../../api/useResource';
import { ErrorText, errorKey } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { ResourceState } from '../../components/ResourceState';
import { dayKey, dayName, euro, longDate } from '../../lib/format';
import type { PlanDraft } from '../../lib/planDraft';
import { monthAndYear, planRuleTexts, seasonText, VISITS_PER_MONTH, waitsForSeason } from '../../lib/plans';
import { useAction } from '../../lib/useAction';
import { useNow } from '../../lib/useNow';
import { CardPayment, confirmSavedCard } from '../../payments/CardPayment';
import {
  brandName,
  initialOption,
  paymentMethodBody,
  PaymentOptionList,
  walletOf,
  type PaymentMethods,
  type PaymentOption,
} from '../../payments/PaymentOptions';
import { WalletButton, type Wallet } from '../../payments/WalletButton';
import { AppHeader } from '../../shells/Shells';
import { CATEGORY_COLORS } from './categoryColors';
import { TermsSheet } from './PlanSheets';
import { PlanSteps, usePlanDraft, weekdayName } from './SubscribePage';

/** "Tue 1 Dec" for a calendar day 'YYYY-MM-DD'. */
const calendarDay = (day: string) => dayName(`${day}T12:00:00Z`, 'UTC');

/** The day of the first charge; with the year when the plan waits for its season, months ahead (D124). */
const chargeDay = (quote: PlanQuote, timezone: string) => (quote.seasonStartsOn ? longDate : dayName)(quote.billingStartsAt, timezone);

/** What a payment option is called on the summary after subscribing. */
function methodLabel(t: TFunction, option: PaymentOption, methods: PaymentMethods): string {
  if (option.choice === 'card') {
    const card = methods.cards.find((c) => c.id === option.cardId);
    return card ? t('review.card', { brand: brandName(card.brand), last4: card.last4 }) : t('subscribe.methods.card');
  }
  return t(`subscribe.methods.${option.choice}`);
}

/** After subscribing (D90): the first visit, the regular pro, the monthly price and the end of the minimum term. */
function Subscribed({ subscription, method }: { subscription: Subscription; method: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { timezone } = useMarket();
  const now = useNow();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const days = subscription.days.map((d) => t(weekdayName(d))).join(' & ');
  // Billing starts on the first visit day (D91); a plan charged at sign-up starts billing now.
  const billingStart = subscription.billingStartsAt ?? null;
  const laterCharge = billingStart !== null && new Date(billingStart).getTime() > now;
  // Made out of season (D124): the dates are months ahead, so they are shown with their year.
  const scheduled = waitsForSeason(subscription, dayKey(new Date(now).toISOString(), timezone), now);
  const firstVisit = subscription.nextVisitAt
    ? `${(scheduled ? longDate : dayName)(subscription.nextVisitAt, timezone)}, ${t(`subscribe.windowShort.${subscription.timeWindow}`)}`
    : subscription.firstVisitOn
      ? `${calendarDay(subscription.firstVisitOn)}, ${t(`subscribe.windowShort.${subscription.timeWindow}`)}`
      : t('subscribe.done.planning');
  return (
    <>
      <div className="body">
        <section className="card center done-card" aria-labelledby="subscribed-heading">
          <span className="done-icon" aria-hidden="true">
            <Icon name="repeat" />
          </span>
          <h2 id="subscribed-heading" className="b big" tabIndex={-1} ref={heading}>
            {subscription.status === 'active'
              ? t(scheduled ? 'subscribe.done.scheduled' : 'subscribe.done.active', { plan: subscription.planName })
              : t(laterCharge ? 'subscribe.done.startingCard' : 'subscribe.done.starting', { plan: subscription.planName })}
          </h2>
          <p className="small muted">
            {t('plans.perMonth', { price: euro(subscription.priceCents) })} · {t(`admin.plans.frequency.${subscription.frequency}`)} ·{' '}
            {days} {t(`subscribe.windowShort.${subscription.timeWindow}`)}
          </p>
        </section>
        <dl className="card kv" aria-label={t('subscribe.done.summary')}>
          <dt>{t(scheduled ? 'subscribe.season.startDate' : 'subscribe.done.firstVisit')}</dt>
          <dd className="b">{firstVisit}</dd>
          <dt>{t('subscribe.done.pro')}</dt>
          <dd className="b">{subscription.proName ?? t('subscription.yourPro')}</dd>
          <dt>{t('subscribe.done.billing')}</dt>
          <dd className="b">{t('subscribe.done.billingValue', { price: euro(subscription.priceCents), method })}</dd>
          {billingStart && (
            <>
              <dt>{t(scheduled ? 'subscribe.season.firstPayment' : 'subscribe.done.firstCharge')}</dt>
              <dd className="b">
                {laterCharge ? (scheduled ? longDate : dayName)(billingStart, timezone) : t('subscribe.done.chargedToday')}
              </dd>
            </>
          )}
          <dt>{t('subscribe.done.minimum')}</dt>
          <dd className="b">
            {subscription.minTermEndsAt ? t('subscribe.done.until', { date: longDate(subscription.minTermEndsAt, timezone) }) : '–'}
          </dd>
        </dl>
        {scheduled && billingStart && (
          <p className="info amber">
            <Icon name="calendar" />
            <span>{t('subscribe.season.waits', { date: longDate(billingStart, timezone) })}</span>
          </p>
        )}
        <p className="info">
          <Icon name="user" />
          <span>{t('subscribe.done.note')}</span>
        </p>
      </div>
      <div className="cta-bar">
        <button type="button" className="cta" onClick={() => navigate(`/my-plans/${subscription.id}`, { replace: true })}>
          {t('subscribe.done.seeVisits')} <Icon name="arrowR" />
        </button>
      </div>
    </>
  );
}

/** Everything the customer is about to subscribe to, with the server's days, price and first charge. */
function PlanSummary({
  plan,
  draft,
  quote,
  onEdit,
}: {
  plan: PublicPlan;
  draft: PlanDraft;
  quote: PlanQuote;
  onEdit: (() => void) | null;
}) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const icon = plan.categoryIcon ?? 'leaf';
  const color = CATEGORY_COLORS[icon];
  const lines: [string, string][] = [
    [t('subscribe.howOften'), t(`admin.plans.frequency.${draft.frequency}`)],
    [t('subscribe.review.size'), t(`book.size.${draft.size}`)],
    [t('subscribe.extras'), draft.withAddon && plan.addonName ? plan.addonName : t('plans.noExtras')],
    [t('subscribe.review.days', { count: quote.days.length }), quote.days.map((day) => t(weekdayName(day))).join(' & ')],
    [t('subscribe.window'), t(`subscribe.windows.${draft.timeWindow}`)],
    quote.seasonStartsOn
      ? [t('subscribe.season.startDate'), longDate(quote.firstVisitOn, 'UTC')]
      : [t('subscribe.done.firstVisit'), calendarDay(quote.firstVisitOn)],
    [t('subscribe.where'), `${draft.address.trim()}, ${draft.postcode}`],
  ];
  const money: [string, string][] = [
    [t('subscribe.review.perMonth'), euro(quote.priceCents)],
    [
      t('subscribe.review.perVisit'),
      t('subscribe.review.aboutPrice', { price: euro(Math.round(quote.priceCents / VISITS_PER_MONTH[draft.frequency])) }),
    ],
    [
      t(quote.seasonStartsOn ? 'subscribe.season.firstPayment' : 'subscribe.done.firstCharge'),
      quote.chargeNow ? t('subscribe.done.chargedToday') : chargeDay(quote, timezone),
    ],
    [t('subscribe.done.minimum'), t('plans.termMonths', { count: plan.minTermMonths })],
  ];
  return (
    <section className="card plan-summary" aria-labelledby="plan-summary-heading">
      <div className="row">
        <span className="ci plan-icon" style={{ background: color.bg, color: color.fg }} aria-hidden="true">
          <Icon name={icon} />
        </span>
        <h2 id="plan-summary-heading" className="b grow">
          {plan.name}
        </h2>
        {onEdit && (
          <button type="button" className="link plan-edit" onClick={onEdit}>
            {t('subscribe.review.edit')}
          </button>
        )}
      </div>
      <dl className="kv">
        {lines.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {!quote.preferredDaysMet && (
        <p className="info amber" role="status">
          <Icon name="calendar" />
          <span>{t('subscribe.review.otherDays')}</span>
        </p>
      )}
      <dl className="kv money plan-money">
        {money.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="b">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="tiny muted">
        {quote.chargeNow ? t('subscribe.firstChargeToday') : t('subscribe.firstCharge', { date: chargeDay(quote, timezone) })}{' '}
        {planRuleTexts(t, plan).term}
      </p>
    </section>
  );
}

interface Created {
  subscription: Subscription;
  payment: PaymentStep | null;
}

/** Refusals saying that the quote on the page no longer holds. */
const STALE_CODES = ['no_pro_available', 'off_season', 'quote_changed'] as const;
type StaleCode = (typeof STALE_CODES)[number];
const isStale = (code: string | undefined): code is StaleCode => STALE_CODES.some((stale) => stale === code);

interface PayProps {
  plan: PublicPlan;
  draft: PlanDraft;
  quote: PlanQuote;
  methods: PaymentMethods;
  onEdit: () => void;
  /** The plan exists now: its draft is forgotten and Back no longer leads to a form that could make it again. */
  onCreated: () => void;
  /** The days were taken, the season ended, or the price or dates changed since the quote: it is asked for again. */
  onStale: (code: StaleCode) => void;
  onDone: (subscription: Subscription, method: string) => void;
}

function PayForm({ plan, draft, quote, methods, onEdit, onCreated, onStale, onDone }: PayProps) {
  const { t } = useTranslation();
  const api = useApi();
  const navigate = useNavigate();
  const { timezone } = useMarket();
  const { option: picked, setOption } = usePlanDraft();
  const { run, busy, error } = useAction();
  const termsId = useId();
  const agreeId = useId();
  const termsLinkId = useId();
  const [unavailable, setUnavailable] = useState<Wallet[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [cardStep, setCardStep] = useState<Created | null>(null);
  // The one plan this page makes: a second tap, or a wallet that failed after it was made, goes on with it.
  const [made, setMade] = useState(false);
  const created = useRef<Created | null>(null);
  const sending = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // A card removed since it was picked is no longer offered.
  const offered = picked && (picked.choice !== 'card' || methods.cards.some((card) => card.id === picked.cardId));
  const option = offered ? picked : initialOption(methods);
  const wallet = walletOf(option);
  const key = methods.publishableKey;
  const chargeDate = chargeDay(quote, timezone);

  async function createPlan(): Promise<Created> {
    if (created.current) return created.current;
    try {
      const result = await api.post<Created>('/subscriptions', {
        planId: draft.planId,
        frequency: draft.frequency,
        size: draft.size,
        days: quote.days,
        timeWindow: draft.timeWindow,
        start: draft.start,
        address: draft.address.trim(),
        postcode: draft.postcode,
        notes: draft.notes,
        withAddon: draft.withAddon,
        paymentMethod: paymentMethodBody(option),
        // The server refuses to charge anything other than what this page shows.
        expected: { firstVisitOn: quote.firstVisitOn, chargeNow: quote.chargeNow, priceCents: quote.priceCents },
        acceptTerms: true,
      });
      created.current = result;
      setMade(true);
      onCreated();
      // The customer went back while the plan was being made: My plan shows it, and how to finish paying.
      if (!here.current) navigate(`/my-plans/${result.subscription.id}`, { replace: true });
      return result;
    } catch (caught) {
      // Never subscribes to other days by itself: the customer sees the new ones first.
      if (caught instanceof ApiError && isStale(caught.code)) onStale(caught.code);
      throw caught;
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!agreed || sending.current) return;
    sending.current = true;
    const result = await run(async () => {
      const again = created.current !== null;
      const plan = await createPlan();
      if (plan.payment && option.choice === 'card' && !again) {
        // The bank wants the customer to confirm the saved card (3-D Secure). If that fails, My plan shows how
        // to finish paying.
        try {
          await confirmSavedCard(plan.payment);
        } catch (caught) {
          console.warn('Saved card confirmation did not finish', caught);
        }
        return { ...plan, payment: null };
      }
      return plan;
    });
    sending.current = false;
    if (!result) return;
    if (result.payment) setCardStep(result);
    // A saved card the bank asked the customer to confirm: the server checks it, so the plan can start (D91).
    else if (result.subscription.status === 'awaiting_payment') await showDone(result.subscription);
    else onDone(result.subscription, methodLabel(t, option, methods));
  }

  /**
   * The plan as the server has it now, e.g. once the first payment went through. After a card set-up (D91) the
   * server is asked to check the card, so the plan starts without waiting for the payment provider's webhook.
   */
  async function showDone(subscription: Subscription) {
    const method = methodLabel(t, option, methods);
    // The form is gone while the server checks, so nothing can be sent twice.
    try {
      const fresh =
        subscription.status === 'awaiting_payment'
          ? await api.post<{ subscription: Subscription }>(`/subscriptions/${subscription.id}/payment/check`)
          : await api.get<{ subscription: Subscription }>(`/subscriptions/${subscription.id}`);
      onDone(fresh.subscription, method);
    } catch (caught) {
      console.warn('Could not load the new plan', caught);
      onDone(subscription, method);
    }
  }

  if (cardStep?.payment) {
    const { subscription, payment } = cardStep;
    return (
      <div className="body">
        <section aria-label={t('pay.title')}>
          <h2 className="h-sm">{t('pay.title')}</h2>
          <CardPayment
            payment={payment}
            amountLabel={t('plans.perMonth', { price: euro(subscription.priceCents) })}
            setupLabel={t('subscribe.saveCard', {
              date: subscription.billingStartsAt
                ? (quote.seasonStartsOn ? longDate : dayName)(subscription.billingStartsAt, timezone)
                : chargeDate,
            })}
            onConfirmed={() => void showDone(subscription)}
          />
        </section>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="body">
        {quote.seasonStartsOn && (
          <p className="info amber" role="status">
            <Icon name="calendar" />
            <span>
              <b className="block">{t('subscribe.season.title')}</b>
              {t('subscribe.season.payment', {
                season: seasonText(t, plan),
                month: monthAndYear(quote.seasonStartsOn),
                date: longDate(quote.billingStartsAt, timezone),
              })}
            </span>
          </p>
        )}
        <PlanSummary plan={plan} draft={draft} quote={quote} onEdit={made || busy ? null : onEdit} />
        <PaymentOptionList
          methods={methods}
          option={option}
          onChange={setOption}
          unavailable={unavailable}
          legend={t('subscribe.payWith')}
        />
        <div className={`addon ${agreed ? 'on' : ''}`}>
          <input
            id={termsId}
            type="checkbox"
            aria-labelledby={`${agreeId} ${termsLinkId}`}
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <span className="small grow">
            <label id={agreeId} htmlFor={termsId}>
              {t('subscribe.agree')}
            </label>{' '}
            <button id={termsLinkId} type="button" className="link" aria-haspopup="dialog" onClick={() => setShowTerms(true)}>
              {t('subscribe.termsLink')}
            </button>
          </span>
        </div>
        <ErrorText error={error} />
      </div>
      <div className="cta-bar">
        {agreed && wallet && key ? (
          unavailable.includes(wallet) ? (
            <button className="cta" type="button" disabled>
              {t('review.walletUnavailable')}
            </button>
          ) : (
            <WalletButton
              // Paying now and only setting up the card are different wallet sheets (D91): a new one for each.
              key={`${wallet}-${quote.chargeNow ? 'pay' : 'setup'}`}
              publishableKey={key}
              wallet={wallet}
              amountCents={quote.priceCents}
              purpose={quote.chargeNow ? 'subscription' : 'subscription_setup'}
              onApproved={async () => {
                if (sending.current) throw new Error(t('common.sending'));
                sending.current = true;
                try {
                  return (await createPlan()).payment?.clientSecret ?? null;
                } catch (caught) {
                  // Said in the customer's words: the wallet button shows the message as it is.
                  throw new Error(t(`errors.${errorKey(caught)}`), { cause: caught });
                } finally {
                  sending.current = false;
                }
              }}
              onDone={() => {
                if (created.current) void showDone(created.current.subscription);
              }}
              onUnavailable={() => setUnavailable((current) => (current.includes(wallet) ? current : [...current, wallet]))}
            />
          )
        ) : (
          <button className="cta" type="submit" disabled={busy || !agreed}>
            <Icon name="repeat" />{' '}
            {!agreed
              ? t('subscribe.acceptFirst')
              : quote.chargeNow
                ? t('subscribe.submit', { price: euro(quote.priceCents) })
                : t('subscribe.submitLater', { date: chargeDate })}
          </button>
        )}
      </div>
      {showTerms && <TermsSheet plan={plan} onClose={() => setShowTerms(false)} />}
    </form>
  );
}

type Quote =
  | { status: 'loading' }
  | { status: 'ready'; quote: PlanQuote }
  | { status: 'refused'; code: string | undefined; error: ApiError }
  | { status: 'error' };

/** The refusals the customer can do something about in the builder. */
const REFUSALS = ['no_pro_available', 'off_season', 'postcode_not_served', 'plan_has_no_extra', 'plan_not_found'];

/**
 * The payment page of a new plan (D120): the plan as configured with the days, price and first charge the server
 * answers, the ways to pay and the subscription terms. It works on the draft as it was on opening.
 */
export function PlanPayment() {
  const { t } = useTranslation();
  const api = useApi();
  const navigate = useNavigate();
  const location = useLocation();
  const handleError = useApiErrorHandler();
  const { plan, draft: current, reset } = usePlanDraft();
  // Subscribing clears the draft, so the page keeps its own copy.
  const [draft] = useState(current);
  const [allowed] = useState(() => current.ready && current.address.trim().length >= 3 && current.postcode !== '');
  const [quote, setQuote] = useState<Quote>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [stale, setStale] = useState<StaleCode | null>(null);
  const [made, setMade] = useState(false);
  const [done, setDone] = useState<{ subscription: Subscription; method: string } | null>(null);
  const loadMethods = useCallback(() => api.get<PaymentMethods>('/payment-methods'), [api]);
  const methods = useResource(loadMethods);
  // Another plan's address was opened by hand: its builder comes first.
  const here = allowed && draft.planId === plan.id;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    if (!here) return;
    let live = true;
    api
      .post<PlanQuote>('/subscriptions/quote', {
        planId: draft.planId,
        frequency: draft.frequency,
        size: draft.size,
        preferredDays: draft.days,
        timeWindow: draft.timeWindow,
        start: draft.start,
        postcode: draft.postcode,
        withAddon: draft.withAddon,
      })
      .then(
        (result) => live && setQuote({ status: 'ready', quote: result }),
        (error: unknown) => {
          if (!live) return;
          if (error instanceof ApiError && error.code && REFUSALS.includes(error.code)) {
            setQuote({ status: 'refused', code: error.code, error });
            return;
          }
          handleError(error);
          setQuote({ status: 'error' });
        },
      );
    return () => {
      live = false;
    };
  }, [api, attempt, draft, here, handleError]);

  const builder = `/plans/${plan.id}`;
  const schedule = `${builder}/schedule`;
  if (!here) return <Navigate to={builder} replace />;

  function askAgain() {
    setQuote({ status: 'loading' });
    setAttempt((value) => value + 1);
  }

  function edit() {
    // Back to the schedule step this page was opened from (D128), rather than a second one in the history.
    const fromBuilder = (location.state as { fromBuilder?: unknown } | null)?.fromBuilder === true;
    if (fromBuilder) navigate(-1);
    else navigate(schedule, { replace: true });
  }

  function refusal(error: ApiError): string | null {
    if (error.code === 'no_pro_available') return t('subscribe.review.noPro');
    return error.code === 'off_season' ? t('subscribe.noFirstVisit') : null;
  }

  // Once the plan is made, Back goes to Plans, where My plan shows it: never to a form that could make it again.
  const header = made ? (
    <AppHeader title={t('subscribe.payment')} back="/plans" />
  ) : (
    <AppHeader title={t('subscribe.payment')} onBack={edit} />
  );
  if (done) {
    return (
      <>
        {header}
        <Subscribed subscription={done.subscription} method={done.method} />
      </>
    );
  }
  return (
    <>
      {header}
      <PlanSteps step="payment" />
      {stale && stale !== 'off_season' && quote.status !== 'refused' && (
        <div className="body">
          <p className="info amber" role="alert">
            <Icon name="calendar" />
            <span>{t(stale === 'quote_changed' ? 'subscribe.review.quoteChanged' : 'subscribe.review.daysTaken')}</span>
          </p>
        </div>
      )}
      {quote.status === 'refused' ? (
        <div className="body">
          <section className="card stack plan-refused">
            {refusal(quote.error) ? (
              <p className="error-text" role="alert">
                {refusal(quote.error)}
              </p>
            ) : (
              <ErrorText error={quote.error} />
            )}
            <button type="button" className="cta" onClick={edit}>
              {t('subscribe.review.backToPlan')}
            </button>
          </section>
        </div>
      ) : (
        <ResourceState state={quote.status === 'ready' ? { status: 'ready', data: quote.quote } : quote} reload={askAgain}>
          {(ready) => (
            <ResourceState state={methods.state} reload={methods.reload}>
              {(ways) => (
                <PayForm
                  plan={plan}
                  draft={draft}
                  quote={ready}
                  methods={ways}
                  onEdit={edit}
                  onCreated={() => {
                    setMade(true);
                    reset();
                  }}
                  onStale={(code) => {
                    setStale(code);
                    askAgain();
                  }}
                  onDone={(subscription, method) => setDone({ subscription, method })}
                />
              )}
            </ResourceState>
          )}
        </ResourceState>
      )}
    </>
  );
}
