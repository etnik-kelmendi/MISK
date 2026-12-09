import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { useApi } from '../../api/ApiContext';
import type { JobSize, PromoCheck } from '../../api/types';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { euro } from '../../lib/format';
import { useAction } from '../../lib/useAction';

/** The longest code the API takes; codes themselves are at most 24 characters (D139). */
const MAX_LENGTH = 40;

/** Whether a booking was refused because of its promo code, so the page drops the code and says why. */
export function isPromoError(error: unknown): boolean {
  return error instanceof ApiError && typeof error.code === 'string' && error.code.startsWith('promo_');
}

/**
 * "Promo code" on Review & pay (D139): the customer types a code and applies it; the API answers what it takes off this
 * job, which the price and the pay button then show. Booking checks the code again. A gift card (D141) goes in the same
 * field and is for one trade.
 */
export function PromoCodeField({
  serviceIds,
  size,
  applied,
  onChange,
}: {
  serviceIds: string[];
  size: JobSize;
  applied: PromoCheck | null;
  onChange: (promo: PromoCheck | null) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const inputId = useId();
  const [code, setCode] = useState('');
  const check = useAction();

  async function apply() {
    const typed = code.trim();
    if (!typed) return;
    const result = await check.run(() => api.post<{ promo: PromoCheck }>('/promo-codes/check', { code: typed, serviceIds, size }));
    if (result) {
      onChange(result.promo);
      setCode('');
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // The field is not in a form: Enter applies the code instead of doing nothing.
    if (event.key === 'Enter') {
      event.preventDefault();
      void apply();
    }
  }

  if (applied) {
    const gift = applied.type === 'gift_card';
    // What is on the card now, and what stays on it after this booking (D144).
    const balance = applied.balanceCents ?? applied.value;
    const after = Math.max(0, balance - applied.discountCents);
    return (
      <section className="card promo-applied" aria-label={t('promo.title')}>
        <p className="row">
          <Icon name="tag" />
          <span className="grow">
            <span className="b block">{applied.code}</span>
            {gift && <span className="badge g">{t('giftCard.title')}</span>}
            <span className="small muted block">
              {gift
                ? t(after > 0 ? 'giftCard.applied' : 'giftCard.appliedAll', {
                    left: euro(balance),
                    trade: applied.categoryName ?? '',
                    used: euro(applied.discountCents),
                    after: euro(after),
                  })
                : applied.kind === 'percent'
                  ? t('promo.percentOff', { pct: applied.value, amount: euro(applied.discountCents) })
                  : t('promo.amountOff', { amount: euro(applied.discountCents) })}
            </span>
          </span>
          <button type="button" className="link" onClick={() => onChange(null)} aria-label={t(gift ? 'giftCard.removeLabel' : 'promo.removeLabel', { code: applied.code })}>
            {t('promo.remove')}
          </button>
        </p>
      </section>
    );
  }

  return (
    <section className="card stack-tight promo-field" aria-label={t('promo.title')}>
      <label htmlFor={inputId} className="small b">
        {t('promo.title')}
      </label>
      <div className="row gap8">
        <input
          id={inputId}
          className="grow"
          value={code}
          maxLength={MAX_LENGTH}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          placeholder={t('promo.placeholder')}
          aria-invalid={check.error ? true : undefined}
          onChange={(event) => {
            setCode(event.target.value);
            if (check.error) check.clearError();
          }}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="btn btn-ghost" disabled={check.busy || code.trim() === ''} onClick={() => void apply()}>
          {check.busy ? t('promo.checking') : t('promo.apply')}
        </button>
      </div>
      <p className="tiny muted">{t('promo.hint')}</p>
      <ErrorText error={check.error} />
    </section>
  );
}
