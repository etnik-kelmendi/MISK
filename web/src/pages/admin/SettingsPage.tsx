import { useCallback, useEffect, useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '../../api/ApiContext';
import type { PayoutInterval, PlatformSettings } from '../../api/types';
import { useResource } from '../../api/useResource';
import { Icon } from '../../components/Icon';
import { ResourceState } from '../../components/ResourceState';
import { euro, longDate, parseEuroToCents, proShare } from '../../lib/format';
import { useSave } from './settings/SaveStatus';

const COMMISSION_MIN = 10;
const COMMISSION_MAX = 30;
const MAX_FEE_CENTS = 10_000;
/** Example amounts for the explanations: a medium lawn mowing and a €5 tip. */
const EXAMPLE_JOB_CENTS = 4550;
const EXAMPLE_TIP_CENTS = 500;
const SLIDER_SAVE_DELAY_MS = 500;
const INTERVALS: PayoutInterval[] = ['weekly', 'biweekly', 'monthly'];

type Patch = Partial<
  Pick<
    PlatformSettings,
    | 'serviceFeeCents'
    | 'commissionPct'
    | 'payoutInterval'
    | 'noShowFeeCents'
    | 'waitingCapMinutes'
    | 'bookingHorizonDays'
    | 'referralCreditCents'
    | 'vatRateBp'
    | 'invoiceIssuerName'
    | 'invoiceIssuerAddress'
    | 'vatNumber'
  >
>;
/** The highest VAT rate the API allows, in hundredths of a percent (27%). */
const MAX_VAT_BP = 2_700;
const VAT_NUMBER = /^[A-Z]{2}[A-Z0-9 .-]{2,18}$/;

/** "19", "8.1" or "7.25" percent as hundredths of a percent; null when it is not a rate from 0 to 27. */
export function parseVatRate(text: string): number | null {
  const typed = text.trim().replace(',', '.').replace(/%$/, '').trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(typed)) return null;
  const bp = Math.round(Number(typed) * 100);
  return bp <= MAX_VAT_BP ? bp : null;
}

/**
 * Invoices (D146): the VAT rate in the prices and what each VAT invoice shows of MISK. Customers can download
 * invoices only once the name, address and VAT number are all set; an issued invoice never changes.
 */
function InvoiceSettings({ settings, save }: { settings: PlatformSettings; save: (patch: Patch) => Promise<void> }) {
  const { t } = useTranslation();
  const [rate, setRate] = useState(String(settings.vatRateBp / 100));
  const [name, setName] = useState(settings.invoiceIssuerName ?? '');
  const [address, setAddress] = useState(settings.invoiceIssuerAddress ?? '');
  const [vatNumber, setVatNumber] = useState(settings.vatNumber ?? '');
  const [checked, setChecked] = useState(false);
  const bp = parseVatRate(rate);
  const number = vatNumber.trim().toUpperCase();
  const lines = address
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errors = {
    rate: bp === null ? t('admin.settings.invoices.rateInvalid') : null,
    vatNumber: number && !VAT_NUMBER.test(number) ? t('errors.invalid_vat_id') : null,
    address: lines.length > 6 ? t('invoice.addressLines', { count: 6 }) : null,
  };
  const ready = Boolean(settings.invoiceIssuerName && settings.invoiceIssuerAddress && settings.vatNumber);

  function submit(event: FormEvent) {
    event.preventDefault();
    setChecked(true);
    if (errors.rate || errors.vatNumber || errors.address || bp === null) return;
    void save({
      vatRateBp: bp,
      invoiceIssuerName: name.trim() || null,
      invoiceIssuerAddress: lines.join('\n') || null,
      vatNumber: number || null,
    });
  }

  const describe = (field: keyof typeof errors, id: string) =>
    checked && errors[field] ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {};
  const fieldError = (field: keyof typeof errors, id: string) =>
    checked && errors[field] ? (
      <span id={`${id}-error`} className="error-text small" role="alert">
        {errors[field]}
      </span>
    ) : null;

  return (
    <section className="panel" aria-labelledby="invoices-heading">
      <h2 id="invoices-heading">{t('admin.settings.invoices.title')}</h2>
      <p className="sd">{ready ? t('admin.settings.invoices.on') : t('admin.settings.invoices.off')}</p>
      <form className="stack" onSubmit={submit} noValidate>
        <div className="af">
          <label htmlFor="vat-rate">{t('admin.settings.invoices.rate')}</label>
          <span className="price-input">
            <input
              id="vat-rate"
              inputMode="decimal"
              value={rate}
              {...describe('rate', 'vat-rate')}
              onChange={(e) => setRate(e.target.value)}
            />
            <span aria-hidden="true">%</span>
          </span>
          {fieldError('rate', 'vat-rate')}
          <span className="hint">{t('admin.settings.invoices.rateHint')}</span>
        </div>
        <div className="af">
          <label htmlFor="issuer-name">{t('admin.settings.invoices.name')}</label>
          <input id="issuer-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="af">
          <label htmlFor="issuer-address">{t('admin.settings.invoices.address')}</label>
          <textarea
            id="issuer-address"
            rows={3}
            maxLength={300}
            value={address}
            {...describe('address', 'issuer-address')}
            onChange={(e) => setAddress(e.target.value)}
          />
          {fieldError('address', 'issuer-address')}
        </div>
        <div className="af">
          <label htmlFor="vat-number">{t('admin.settings.invoices.vatNumber')}</label>
          <input
            id="vat-number"
            maxLength={24}
            value={vatNumber}
            {...describe('vatNumber', 'vat-number')}
            onChange={(e) => setVatNumber(e.target.value)}
          />
          {fieldError('vatNumber', 'vat-number')}
        </div>
        <p className="sd">{t('admin.settings.invoices.rules')}</p>
        <div>
          <button type="submit" className="abtn">
            {t('admin.settings.invoices.save')}
          </button>
        </div>
      </form>
    </section>
  );
}
/** The most the "Give X, get X" credit can be, as the API allows it (D140). */
const MAX_REFERRAL_CENTS = 5_000;
/** The most waiting at a locked door the team can choose to pay (D94). */
const MAX_WAITING_MINUTES = 120;
/** How far ahead customers may book, in days, as the API allows it (D101). */
const MIN_HORIZON_DAYS = 7;
const MAX_HORIZON_DAYS = 180;

/** One setting: what it is and what it does on the left, its control on the right. */
function SettingRow({
  label,
  labelFor,
  children,
  control,
}: {
  label: string;
  labelFor?: string;
  children?: ReactNode;
  control: ReactNode;
}) {
  return (
    <div className="srow">
      <div>
        {labelFor ? (
          <label className="sl" htmlFor={labelFor}>
            {label}
          </label>
        ) : (
          <span className="sl">{label}</span>
        )}
        {children}
      </div>
      <div className="ctrl">{control}</div>
    </div>
  );
}

function FeeInput({
  cents,
  onSave,
  id = 'service-fee',
  label,
  hint,
  maxCents = MAX_FEE_CENTS,
  invalidText,
}: {
  cents: number;
  onSave: (cents: number) => void;
  id?: string;
  label?: string;
  hint?: string;
  maxCents?: number;
  /** Says which amounts are allowed, under the field. */
  invalidText?: string;
}) {
  const { t } = useTranslation();
  const errorId = useId();
  const [text, setText] = useState((cents / 100).toFixed(2));
  const [invalid, setInvalid] = useState(false);

  function commit() {
    const value = parseEuroToCents(text);
    if (value === null || value > maxCents) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setText((value / 100).toFixed(2));
    if (value !== cents) onSave(value);
  }

  return (
    <SettingRow
      label={label ?? t('admin.settings.fees.fee')}
      labelFor={id}
      control={
        <>
          <span className="price-input">
            <span aria-hidden="true">€</span>
            <input
              id={id}
              inputMode="decimal"
              value={text}
              aria-invalid={invalid}
              aria-describedby={invalid ? errorId : `${id}-hint`}
              onChange={(e) => setText(e.target.value)}
              onBlur={commit}
              onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </span>
          {invalid && (
            <span id={errorId} className="error-text small" role="alert">
              {invalidText ?? t('admin.settings.fees.feeInvalid')}
            </span>
          )}
        </>
      }
    >
      <p id={`${id}-hint`} className="sd">
        {hint ?? t('admin.settings.fees.feeHint')}
      </p>
    </SettingRow>
  );
}

/** A whole number setting, saved when the field is left: minutes of paid waiting, days customers can book ahead. */
function WholeNumberInput({
  id,
  label,
  hint,
  invalidText,
  unit,
  min,
  max,
  value,
  onSave,
}: {
  id: string;
  label: string;
  hint: string;
  /** Says which numbers are allowed, under the field. */
  invalidText: string;
  unit: string;
  min: number;
  max: number;
  value: number;
  onSave: (value: number) => void;
}) {
  const errorId = useId();
  const [text, setText] = useState(String(value));
  const [invalid, setInvalid] = useState(false);

  function commit() {
    const typed = text.trim();
    const number = Number(typed);
    if (!/^\d{1,3}$/.test(typed) || number < min || number > max) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (number !== value) onSave(number);
  }

  return (
    <SettingRow
      label={label}
      labelFor={id}
      control={
        <>
          <span className="price-input">
            <input
              id={id}
              inputMode="numeric"
              value={text}
              aria-invalid={invalid}
              aria-describedby={invalid ? errorId : `${id}-hint`}
              onChange={(e) => setText(e.target.value)}
              onBlur={commit}
              onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
            <span aria-hidden="true">{unit}</span>
          </span>
          {invalid && (
            <span id={errorId} className="error-text small" role="alert">
              {invalidText}
            </span>
          )}
        </>
      }
    >
      <p id={`${id}-hint`} className="sd">
        {hint}
      </p>
    </SettingRow>
  );
}

/** The commission slider saves itself a moment after the admin stops moving it. */
function CommissionSlider({
  value,
  saved,
  onChange,
  onSave,
}: {
  value: number;
  saved: number;
  onChange: (pct: number) => void;
  onSave: (pct: number) => void;
}) {
  const { t } = useTranslation();
  const pro = 100 - value;

  useEffect(() => {
    if (value === saved) return;
    const timer = setTimeout(() => onSave(value), SLIDER_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value, saved, onSave]);

  return (
    <SettingRow
      label={t('admin.settings.fees.commissionTitle')}
      labelFor="commission"
      control={
        <div className="commission-ctrl">
          <div className="row between small">
            <span>
              {t('admin.settings.fees.miskShare')} <b>{value}%</b>
            </span>
            <span className="muted">{t('admin.settings.fees.proShare', { pct: pro })}</span>
          </div>
          <input
            id="commission"
            type="range"
            min={COMMISSION_MIN}
            max={COMMISSION_MAX}
            step={1}
            value={value}
            aria-label={t('admin.settings.fees.commission', { pct: value })}
            aria-valuetext={t('admin.settings.fees.split', { misk: value, pro })}
            onChange={(e) => onChange(Number(e.target.value))}
          />
        </div>
      }
    >
      <p className="sd">
        {t('admin.settings.fees.commissionHint')}{' '}
        {t('admin.settings.fees.splitExample', {
          price: euro(EXAMPLE_JOB_CENTS),
          pro: euro(proShare(EXAMPLE_JOB_CENTS, pro)),
          misk: euro(EXAMPLE_JOB_CENTS - proShare(EXAMPLE_JOB_CENTS, pro)),
        })}
      </p>
      <p className="sd">
        {t('admin.settings.fees.plansNote')} <Link to="/admin/plans">{t('admin.settings.fees.plansLink')}</Link>.
      </p>
    </SettingRow>
  );
}

/** How a one-off job is paid: reserved, 24 hours to review, then charged. */
function ChargeFlow({ hours }: { hours: number }) {
  const { t } = useTranslation();
  const steps = [
    { icon: 'check' as const, title: t('admin.settings.fees.flow.doneTitle'), text: t('admin.settings.fees.flow.doneText') },
    { icon: 'clock' as const, title: t('admin.settings.fees.flow.reviewTitle', { hours }), text: t('admin.settings.fees.flow.reviewText') },
    { icon: 'card' as const, title: t('admin.settings.fees.flow.paidTitle'), text: t('admin.settings.fees.flow.paidText') },
  ];
  return (
    <div className="srow block">
      <span className="sl">{t('admin.settings.fees.paymentTitle')}</span>
      <p className="sd">{t('admin.settings.fees.paymentHeld')}</p>
      <ol className="flowx" aria-label={t('admin.settings.fees.paymentTitle')}>
        {steps.map((step, index) => (
          <li key={step.icon} className="flowstep">
            <div className="fx">
              <span className="fxi" aria-hidden="true">
                <Icon name={step.icon} />
              </span>
              <b>{step.title}</b>
              <span>{step.text}</span>
            </div>
            {index < steps.length - 1 && (
              <span className="fxa" aria-hidden="true">
                <Icon name="arrowR" />
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="info amber flow-note">
        <Icon name="bell" />
        <div>
          {t('admin.settings.fees.paymentProblem', { hours })}{' '}
          <Link to="/admin/bookings?tab=needs_action">{t('admin.settings.fees.needsAction')}</Link>.
        </div>
      </div>
    </div>
  );
}

function FeesForm({ settings, onSaved }: { settings: PlatformSettings; onSaved: (s: PlatformSettings) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { track } = useSave();
  // The slider's position, so the splits below follow it while it moves.
  const [commission, setCommission] = useState(settings.commissionPct);
  // When a saved commission comes back, the slider moves to it (React's "adjust state on prop change").
  const [savedCommission, setSavedCommission] = useState(settings.commissionPct);
  if (settings.commissionPct !== savedCommission) {
    setSavedCommission(settings.commissionPct);
    setCommission(settings.commissionPct);
  }
  const pro = 100 - commission;
  const split = t('admin.settings.fees.splitShort', { pro, misk: commission });

  const save = useCallback(
    async (patch: Patch) => {
      const result = await track(() => api.patch<{ settings: PlatformSettings }>('/admin/settings', patch));
      if (result) onSaved(result.settings);
    },
    [api, track, onSaved],
  );
  const saveCommission = useCallback((commissionPct: number) => void save({ commissionPct }), [save]);

  return (
    <>
      <section className="panel" aria-labelledby="fees-heading">
        <h2 id="fees-heading">{t('admin.settings.tabs.fees')}</h2>
        <FeeInput
          key={settings.serviceFeeCents}
          cents={settings.serviceFeeCents}
          onSave={(serviceFeeCents) => void save({ serviceFeeCents })}
        />
        <CommissionSlider value={commission} saved={settings.commissionPct} onChange={setCommission} onSave={saveCommission} />
        <ChargeFlow hours={settings.chargeDelayHours} />
        <FeeInput
          key={`no-show-${settings.noShowFeeCents}`}
          id="no-show-fee"
          cents={settings.noShowFeeCents}
          label={t('admin.settings.fees.noShowFee')}
          hint={t('admin.settings.fees.noShowFeeHint')}
          onSave={(noShowFeeCents) => void save({ noShowFeeCents })}
        />
        <WholeNumberInput
          key={`waiting-${settings.waitingCapMinutes}`}
          id="waiting-cap"
          label={t('admin.settings.fees.waitingCap')}
          hint={t('admin.settings.fees.waitingCapHint')}
          invalidText={t('admin.settings.fees.waitingCapInvalid', { max: MAX_WAITING_MINUTES })}
          unit={t('admin.settings.fees.minutesShort')}
          min={0}
          max={MAX_WAITING_MINUTES}
          value={settings.waitingCapMinutes}
          onSave={(waitingCapMinutes) => void save({ waitingCapMinutes })}
        />
        <WholeNumberInput
          key={`horizon-${settings.bookingHorizonDays}`}
          id="booking-horizon"
          label={t('admin.settings.fees.horizon')}
          hint={t('admin.settings.fees.horizonHint')}
          invalidText={t('admin.settings.fees.horizonInvalid', { min: MIN_HORIZON_DAYS, max: MAX_HORIZON_DAYS })}
          unit={t('admin.settings.fees.daysShort')}
          min={MIN_HORIZON_DAYS}
          max={MAX_HORIZON_DAYS}
          value={settings.bookingHorizonDays}
          onSave={(bookingHorizonDays) => void save({ bookingHorizonDays })}
        />
        <FeeInput
          key={`referral-${settings.referralCreditCents}`}
          id="referral-credit"
          cents={settings.referralCreditCents}
          label={t('admin.settings.fees.referralCredit')}
          hint={t('admin.settings.fees.referralCreditHint')}
          maxCents={MAX_REFERRAL_CENTS}
          invalidText={t('admin.settings.fees.referralCreditInvalid')}
          onSave={(referralCreditCents) => void save({ referralCreditCents })}
        />

        <SettingRow
          label={t('admin.settings.fees.payoutTitle')}
          control={
            <fieldset className="seg" aria-label={t('admin.settings.fees.payoutTitle')}>
              {INTERVALS.map((interval) => (
                <label key={interval} className={settings.payoutInterval === interval ? 'on' : ''}>
                  <input
                    type="radio"
                    className="visually-hidden"
                    name="payout-interval"
                    checked={settings.payoutInterval === interval}
                    aria-label={t(`admin.settings.fees.payout.${interval}`)}
                    onChange={() => void save({ payoutInterval: interval })}
                  />
                  {t(`admin.settings.fees.payout.${interval}Short`)}
                </label>
              ))}
            </fieldset>
          }
        >
          <p className="sd">{t('admin.settings.fees.payoutBank')}</p>
          <p className="sd">
            {t('admin.settings.fees.payoutNext', {
              date: longDate(settings.nextPayoutOn, 'UTC'),
              when: t(`admin.settings.fees.payout.${settings.payoutInterval}Hint`),
            })}
          </p>
        </SettingRow>

        <SettingRow
          label={t('admin.settings.fees.cancelTitle')}
          control={
            <span className="badge g">
              <Icon name="clock" /> {t('admin.settings.fees.hoursBadge', { hours: settings.freeCancelHours })}
            </span>
          }
        >
          <p className="sd">
            <Trans i18nKey="admin.settings.fees.cancelText" values={{ hours: settings.freeCancelHours, split }} components={{ b: <b /> }} />
          </p>
          <p className="sd">
            {t('admin.settings.fees.cancelSplit', {
              price: euro(EXAMPLE_JOB_CENTS),
              pro: euro(proShare(EXAMPLE_JOB_CENTS, pro)),
              misk: euro(EXAMPLE_JOB_CENTS - proShare(EXAMPLE_JOB_CENTS, pro)),
            })}
          </p>
        </SettingRow>

        <SettingRow label={t('admin.settings.fees.tipsTitle')} control={<span className="badge g">{split}</span>}>
          <p className="sd">{t('admin.settings.fees.tipsText')}</p>
          <p className="sd">
            {t('admin.settings.fees.tipsSplit', {
              tip: euro(EXAMPLE_TIP_CENTS),
              pro: euro(proShare(EXAMPLE_TIP_CENTS, pro)),
              misk: euro(EXAMPLE_TIP_CENTS - proShare(EXAMPLE_TIP_CENTS, pro)),
            })}
          </p>
        </SettingRow>
      </section>
      <InvoiceSettings settings={settings} save={save} />
    </>
  );
}

/** Settings → Fees & payments. */
export function SettingsPage() {
  const api = useApi();
  const load = useCallback(() => api.get<{ settings: PlatformSettings }>('/admin/settings'), [api]);
  const { state, reload, update } = useResource(load);
  const onSaved = useCallback((settings: PlatformSettings) => update(() => ({ settings })), [update]);

  return (
    <ResourceState state={state} reload={reload}>
      {({ settings }) => <FeesForm settings={settings} onSaved={onSaved} />}
    </ResourceState>
  );
}
