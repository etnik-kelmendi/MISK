import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../../api/ApiContext';
import type { ReferralSummary } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { Icon } from '../../../components/Icon';
import { ResourceState } from '../../../components/ResourceState';
import { euro } from '../../../lib/format';
import { AppHeader } from '../../../shells/Shells';

const STEPS = ['share', 'join', 'book'] as const;
const LINK_ID = 'referral-link';

type Feedback = 'copied' | 'copyByHand' | null;

/** Whether this device can hand the link to another app (WhatsApp, Messages, …) through the share sheet. */
function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

/**
 * Profile, Invite friends (D140): "Give €10, get €10". The customer's personal link to copy or share, how it works,
 * the credit they have for their next bookings, and what their invitations brought so far.
 */
export function InviteFriendsPage() {
  const { t } = useTranslation();
  const api = useApi();
  const load = useCallback(() => api.get<{ referral: ReferralSummary }>('/referrals'), [api]);
  const { state, reload } = useResource(load);

  return (
    <>
      <AppHeader title={t('referral.title')} back="/profile" />
      <div className="body">
        <ResourceState state={state} reload={reload}>
          {({ referral }) => <InviteContent referral={referral} />}
        </ResourceState>
      </div>
    </>
  );
}

function InviteContent({ referral }: { referral: ReferralSummary }) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState<Feedback>(null);
  const amount = euro(referral.creditCents);

  async function copy() {
    try {
      await navigator.clipboard.writeText(referral.link);
      setFeedback('copied');
    } catch {
      // Clipboard access can be refused; the link is selected so it can be copied by hand.
      const field = document.getElementById(LINK_ID) as HTMLInputElement | null;
      field?.focus();
      field?.select();
      setFeedback('copyByHand');
    }
  }

  async function share() {
    try {
      await navigator.share({ title: t('referral.shareTitle'), text: t('referral.shareText', { amount }), url: referral.link });
    } catch (caught) {
      // Closing the share sheet is not an error; anything else falls back to copying.
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      await copy();
    }
  }

  return (
    <>
      {referral.balanceCents > 0 && (
        <p className="info" role="status">
          <Icon name="tag" />
          <span>{t('referral.balance', { amount: euro(referral.balanceCents) })}</span>
        </p>
      )}

      {referral.enabled ? (
        <>
          <section className="card center-text referral-hero" aria-labelledby="referral-heading">
            <span className="referral-icon" aria-hidden="true">
              <Icon name="gift" />
            </span>
            <h2 id="referral-heading" className="referral-title">
              {t('referral.headline', { amount })}
            </h2>
            <p className="small muted">{t('referral.text', { amount })}</p>
          </section>

          <div className="card stack-tight">
            <label htmlFor={LINK_ID} className="small b">
              {t('referral.linkLabel')}
            </label>
            <input
              id={LINK_ID}
              className="link-box referral-link"
              readOnly
              value={referral.link}
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="row gap8">
              <button type="button" className="btn btn-ghost grow" onClick={() => void copy()}>
                <Icon name="copy" /> {t('referral.copy')}
              </button>
              {canShare() && (
                <button type="button" className="btn btn-primary grow" onClick={() => void share()}>
                  <Icon name="share" /> {t('referral.share')}
                </button>
              )}
            </div>
            <p className="small muted" role="status">
              {feedback === 'copied'
                ? t('referral.copied')
                : feedback === 'copyByHand'
                  ? t('referral.copyByHand')
                  : t('referral.code', { code: referral.code })}
            </p>
          </div>

          <h2 className="h-sm">{t('referral.how')}</h2>
          <div className="card">
            <ol className="tl" aria-label={t('referral.how')}>
              {STEPS.map((step) => (
                <li key={step} className="tl-item">
                  <span className="tdot" aria-hidden="true" />
                  <span className="tt">{t(`referral.steps.${step}.title`)}</span>
                  <span className="small muted">{t(`referral.steps.${step}.text`, { amount })}</span>
                </li>
              ))}
            </ol>
          </div>
        </>
      ) : (
        <p className="info amber">
          <Icon name="clock" />
          <span>{t('referral.paused')}</span>
        </p>
      )}

      {(referral.joined > 0 || referral.enabled) && (
        <>
          <h2 className="h-sm">{t('referral.yours')}</h2>
          <section className="card" aria-label={t('referral.yours')}>
            <p className="line">
              <span className="muted">{t('referral.joined')}</span>
              <span>{referral.joined}</span>
            </p>
            <p className="line">
              <span className="muted">{t('referral.rewarded')}</span>
              <span>{referral.rewarded}</span>
            </p>
            <p className="line total">
              <span>{t('referral.earned')}</span>
              <span>{euro(referral.earnedCents)}</span>
            </p>
            {referral.joined > referral.rewarded && (
              <p className="tiny muted">{t('referral.waiting', { count: referral.joined - referral.rewarded })}</p>
            )}
          </section>
        </>
      )}
      <p className="tiny muted">{t('referral.terms')}</p>
    </>
  );
}
