import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../api/ApiContext';
import type { AdminBooking, AdminRole } from '../../api/types';
import { useUser } from '../../auth/AuthContext';
import { ErrorText } from '../../components/ErrorText';
import { euro, parseEuroToCents } from '../../lib/format';
import { useAction } from '../../lib/useAction';

/** Must match the API (D153): the roles that move money, the reason's length and the largest fixed amount. */
const MONEY_ROLES: readonly AdminRole[] = ['admin', 'operations', 'finance'];
export const DISCOUNT_REASON_MAX = 200;
const DISCOUNT_MAX_AMOUNT_CENTS = 100_000;

type Kind = 'amount' | 'percent';
type Problem = 'valueMissing' | 'valueInvalid' | 'percentInvalid' | 'tooLarge' | 'reasonMissing';

/** What a discount takes off, as the API works it out: a percentage of the job price rounded to the cent, or the amount. */
export function discountPreview(kind: Kind, input: string, priceCents: number): number | null {
  const text = input.trim();
  if (kind === 'percent') {
    if (!/^\d{1,3}$/.test(text)) return null;
    const pct = Number(text);
    return pct >= 1 && pct <= 100 ? Math.round((priceCents * pct) / 100) : null;
  }
  const cents = parseEuroToCents(text);
  return cents !== null && cents >= 1 && cents <= DISCOUNT_MAX_AMOUNT_CENTS ? cents : null;
}

/**
 * Add discount in the booking panel (D153): a fixed amount or a percentage off the job price, with a reason for the
 * log and, if ticked, a message to the customer. It shows what comes off and the new total before it is confirmed.
 * Only the roles that may refund see it, and only while the booking can take one.
 */
export function AddDiscount({ booking, onChanged }: { booking: AdminBooking; onChanged: (b: AdminBooking) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const user = useUser();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>('amount');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [tell, setTell] = useState(false);
  const [checked, setChecked] = useState(false);
  // One id per opened form: sending it twice (a double click, a retry) adds the discount once.
  const [requestId, setRequestId] = useState('');
  const id = useId();
  const valueId = `${id}-value`;
  const reasonId = `${id}-reason`;

  const limit = booking.discountLimit;
  if (!limit || limit.maxCents < 1 || !user.adminRole || !MONEY_ROLES.includes(user.adminRole)) return null;

  const amount = discountPreview(kind, value, booking.priceCents);
  const problems: Partial<Record<'value' | 'reason', Problem>> = {};
  if (!value.trim()) problems.value = 'valueMissing';
  else if (amount === null) problems.value = kind === 'percent' ? 'percentInvalid' : 'valueInvalid';
  else if (amount > limit.maxCents) problems.value = 'tooLarge';
  if (!reason.trim()) problems.reason = 'reasonMissing';
  const shown = checked ? problems : {};

  function start() {
    action.clearError();
    setKind('amount');
    setValue('');
    setReason('');
    setTell(false);
    setChecked(false);
    setRequestId(crypto.randomUUID());
    setOpen(true);
  }

  async function submit() {
    // Nothing is sent while a field needs fixing; the first one gets the cursor (D42).
    if (problems.value || problems.reason || amount === null) {
      setChecked(true);
      document.getElementById(problems.value ? valueId : reasonId)?.focus();
      return;
    }
    const body = {
      kind,
      value: kind === 'percent' ? Number(value.trim()) : amount,
      reason: reason.trim(),
      sendToCustomer: tell,
      requestId,
    };
    const result = await action.run(() => api.post<{ booking: AdminBooking }>(`/admin/bookings/${booking.id}/discount`, body));
    if (result) {
      setOpen(false);
      onChanged(result.booking);
    }
  }

  const fieldError = (field: 'value' | 'reason', fieldId: string) =>
    shown[field] ? (
      <span id={`${fieldId}-error`} className="error-text small" role="alert">
        {t(`admin.booking.discount.problem.${shown[field]}`, { max: euro(limit.maxCents) })}
      </span>
    ) : null;

  if (!open) {
    return (
      <div className="row gap8 wrap">
        <button type="button" className="abtn warning" aria-haspopup="dialog" onClick={start}>
          {t('admin.booking.discount.open')}
        </button>
      </div>
    );
  }

  return (
    <section role="dialog" aria-labelledby={`${id}-title`} className="stack confirm discount-form">
      <h4 id={`${id}-title`} className="b">
        {t('admin.booking.discount.title')}
      </h4>
      <fieldset className="field">
        <legend className="small b">{t('admin.booking.discount.kind')}</legend>
        <div className="seg">
          {(['amount', 'percent'] as const).map((option) => (
            <label key={option} className={kind === option ? 'on' : ''}>
              <input
                type="radio"
                className="visually-hidden"
                name={`${id}-kind`}
                checked={kind === option}
                onChange={() => {
                  setKind(option);
                  setValue('');
                }}
              />
              {t(`admin.booking.discount.kinds.${option}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="af">
        <label htmlFor={valueId}>
          {t(kind === 'percent' ? 'admin.booking.discount.valuePercent' : 'admin.booking.discount.valueAmount')}
        </label>
        <input
          id={valueId}
          inputMode={kind === 'percent' ? 'numeric' : 'decimal'}
          autoComplete="off"
          value={value}
          aria-invalid={shown.value ? true : undefined}
          aria-describedby={shown.value ? `${valueId}-error` : `${valueId}-hint`}
          onChange={(event) => setValue(event.target.value)}
        />
        {fieldError('value', valueId) ?? (
          <span id={`${valueId}-hint`} className="hint">
            {t('admin.booking.discount.max', { max: euro(limit.maxCents) })}
          </span>
        )}
      </div>
      <div className="af">
        <label htmlFor={reasonId}>{t('admin.booking.discount.reason')}</label>
        <input
          id={reasonId}
          maxLength={DISCOUNT_REASON_MAX}
          autoComplete="off"
          value={reason}
          aria-invalid={shown.reason ? true : undefined}
          aria-describedby={shown.reason ? `${reasonId}-error` : `${reasonId}-hint`}
          onChange={(event) => setReason(event.target.value)}
        />
        {fieldError('reason', reasonId) ?? (
          <span id={`${reasonId}-hint`} className="hint">
            {t('admin.booking.discount.reasonHint', { left: DISCOUNT_REASON_MAX - reason.length })}
          </span>
        )}
      </div>
      <label className="row gap8 small">
        <input type="checkbox" checked={tell} onChange={(event) => setTell(event.target.checked)} />
        {t('admin.booking.discount.tell')}
      </label>
      {amount !== null && amount <= limit.maxCents && (
        <p className="small" role="status" data-testid="discount-preview">
          {t('admin.booking.discount.preview', { amount: euro(amount), total: euro(booking.totalCents - amount) })}{' '}
          <span className="muted">
            {t(limit.appliesTo === 'refund' ? 'admin.booking.discount.refundNote' : 'admin.booking.discount.chargeNote', {
              amount: euro(amount),
            })}
          </span>
        </p>
      )}
      <p className="tiny muted">{t('admin.booking.discount.miskPays')}</p>
      <div className="row gap8">
        <button type="button" className="abtn ghost" onClick={() => setOpen(false)}>
          {t('admin.booking.keep')}
        </button>
        <button type="button" className="abtn" disabled={action.busy} onClick={() => void submit()}>
          {amount !== null && amount <= limit.maxCents
            ? t('admin.booking.discount.confirmAmount', { amount: euro(amount) })
            : t('admin.booking.discount.confirm')}
        </button>
      </div>
      <ErrorText error={action.error} />
    </section>
  );
}
