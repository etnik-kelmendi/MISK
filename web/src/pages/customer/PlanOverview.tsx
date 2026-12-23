import type { TFunction } from 'i18next';
import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type { PlanReceipt, Subscription } from '../../api/types';
import { useResource } from '../../api/useResource';
import { Icon } from '../../components/Icon';
import { ResourceState } from '../../components/ResourceState';
import { Sheet } from '../../components/Sheet';
import { dayKey, dayName, euro, longDate } from '../../lib/format';
import { planRuleTexts, waitsForSeason } from '../../lib/plans';
import { useNow } from '../../lib/useNow';
import { brandName } from '../../payments/PaymentOptions';
import { formatDuration } from './BookingPage';
import { CATEGORY_COLORS } from './categoryColors';

/** "Visa •••• 4242", "Apple Pay (Visa •••• 4242)" for a wallet, "SEPA •••• 3000", or just "Link" without an account number (D168). */
export function cardText(t: TFunction, method: NonNullable<Subscription['paymentMethod']>): string {
  const card = method.last4 ? t('review.card', { brand: brandName(method.brand), last4: method.last4 }) : brandName(method.brand);
  if (method.wallet === 'apple_pay') return t('subscription.walletCard', { wallet: t('review.applePay'), card });
  if (method.wallet === 'google_pay') return t('subscription.walletCard', { wallet: t('review.googlePay'), card });
  return card;
}

/** The plan's paid months, each with the payment provider's PDF (D125). */
function ReceiptsSheet({ subscriptionId, onClose }: { subscriptionId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const load = useCallback(() => api.get<{ receipts: PlanReceipt[] }>(`/subscriptions/${subscriptionId}/receipts`), [api, subscriptionId]);
  const { state, reload } = useResource(load);
  return (
    <Sheet title={t('subscription.overview.receipts')} closeLabel={t('common.close')} onClose={onClose} stillPage>
      <ResourceState state={state} reload={reload}>
        {({ receipts }) =>
          receipts.length === 0 ? (
            <p className="small muted">{t('subscription.overview.noReceipts')}</p>
          ) : (
            <ul className="plan-rows">
              {receipts.map((receipt) => {
                const date = longDate(receipt.paidAt, timezone);
                return (
                  <li key={receipt.id} className="row between">
                    <span>
                      <span className="b small block">{date}</span>
                      <span className="tiny muted">{[euro(receipt.amountCents), receipt.number].filter(Boolean).join(' · ')}</span>
                    </span>
                    {receipt.pdfUrl && (
                      <a
                        href={receipt.pdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mini-btn"
                        aria-label={t('subscription.overview.openReceipt', { date })}
                      >
                        <Icon name="file" /> {t('subscription.overview.pdf')}
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        }
      </ResourceState>
    </Sheet>
  );
}

/** The plan at a glance (D125): what it is at the top, then one row for each thing to know. */
export function PlanOverview({ subscription, pauseText }: { subscription: Subscription; pauseText: ReactNode }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const now = useNow();
  const [receipts, setReceipts] = useState(false);
  const running = subscription.status === 'active' || subscription.status === 'past_due';
  const ending = running && subscription.endsAt !== null;
  // A plan waiting for its season (D124): its dates are months ahead, so they are shown with their year.
  const date = waitsForSeason(subscription, dayKey(new Date(now).toISOString(), timezone), now) ? longDate : dayName;
  const icon = subscription.categoryIcon ?? 'leaf';
  const color = CATEGORY_COLORS[icon];
  const days = subscription.days.map((d) => t(`weekday.${d as 1 | 2 | 3 | 4 | 5 | 6 | 7}`)).join(' & ');
  const rules = planRuleTexts(t, subscription);
  const included = [...subscription.tasks, ...(subscription.withAddon && subscription.addonName ? [subscription.addonName] : [])];
  const back = { back: `/my-plans/${subscription.id}` };

  return (
    <section className="plan-overview" aria-labelledby="plan-name">
      <div className="row">
        <span className="ci" style={{ color: color.fg }} aria-hidden="true">
          <Icon name={icon} />
        </span>
        <h2 id="plan-name" className="b grow">
          {subscription.planName}
        </h2>
        <p className="right plan-overview-price">
          <span className="b block">{euro(subscription.priceCents)}</span>
          <span className="tiny">{t('admin.plans.perMonthSuffix')}</span>
        </p>
      </div>
      <p className="small plan-overview-when">
        {t(`admin.plans.frequency.${subscription.frequency}`)} · {formatDuration(subscription.visitMinutes, t)} · {days} ·{' '}
        {t(`subscribe.windowShort.${subscription.timeWindow}`)}
      </p>
      <dl className="plan-rows">
        <div>
          <dt>{t('subscription.overview.included')}</dt>
          <dd>{included.join(', ')}</dd>
        </div>
        {subscription.currentPeriodEnd && !ending && (
          <div>
            <dt>{t('subscription.overview.nextCharge')}</dt>
            <dd>{subscription.billingPaused ? t('subscription.seasonPaused') : date(subscription.currentPeriodEnd, timezone)}</dd>
          </div>
        )}
        <div>
          <dt>{t('subscription.overview.paidWith')}</dt>
          <dd className="plan-row-action">
            <span>{subscription.paymentMethod ? cardText(t, subscription.paymentMethod) : '–'}</span>
            {running && (
              <Link to="/profile/payments" state={back} className="mini-btn" aria-label={t('subscription.overview.changeLabel')}>
                {t('subscription.overview.change')}
              </Link>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('subscription.overview.minTerm')}</dt>
          <dd>
            {subscription.minTermEndsAt
              ? t('subscription.overview.until', { date: longDate(subscription.minTermEndsAt, timezone) })
              : t('plans.termMonths', { count: subscription.minTermMonths })}
            <span className="tiny block plan-row-note">{rules.term}</span>
          </dd>
        </div>
        <div>
          <dt>{t('subscription.holiday.title')}</dt>
          <dd>
            {subscription.maxPauseWeeks > 0 &&
              t('subscription.overview.weeksUsed', { used: subscription.pauseWeeksUsedThisYear ?? 0, count: subscription.maxPauseWeeks })}
            <span className={subscription.maxPauseWeeks > 0 ? 'tiny block plan-row-note' : undefined}>{pauseText}</span>
          </dd>
        </div>
        <div>
          <dt>{t('subscription.overview.receipts')}</dt>
          <dd className="plan-row-action">
            <span />
            <button
              type="button"
              className="mini-btn"
              aria-haspopup="dialog"
              aria-label={t('subscription.overview.viewLabel')}
              onClick={() => setReceipts(true)}
            >
              {t('subscription.overview.view')}
            </button>
          </dd>
        </div>
      </dl>
      {receipts && <ReceiptsSheet subscriptionId={subscription.id} onClose={() => setReceipts(false)} />}
    </section>
  );
}
