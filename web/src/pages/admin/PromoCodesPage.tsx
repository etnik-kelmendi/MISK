import type { TFunction } from 'i18next';
import { useCallback, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type { AdminCategory, AdminPromoCode, PromoStatus } from '../../api/types';
import { useResource } from '../../api/useResource';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { ResourceState } from '../../components/ResourceState';
import { dayKey, euro, longDate, parseEuroToCents } from '../../lib/format';
import { useAction } from '../../lib/useAction';

/** As the API takes them (D139): letters, digits and dashes, 3 to 24 long. */
const CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,23}$/;
const MAX_AMOUNT_CENTS = 100_000;
const MAX_USAGE_LIMIT = 100_000;
/** What a gift card may be worth, and how far ahead it may last (D141). */
const MIN_GIFT_CENTS = 500;
const MAX_GIFT_CENTS = 50_000;
const MAX_GIFT_YEARS = 3;

const STATUS_BADGE: Record<PromoStatus, string> = { active: 'g', off: 'grey', expired: 'grey', used_up: 'a', refunded: 'grey' };

type Kind = AdminPromoCode['kind'];
type Field = 'code' | 'value' | 'expiresOn' | 'usageLimit' | 'categoryId';

interface Draft {
  /** Promo code unless a gift card (D141) is chosen. */
  type?: 'promo' | 'gift_card';
  code: string;
  kind: Kind;
  value: string;
  expiresOn: string;
  usageLimit: string;
  /** The trade a gift card is for. */
  categoryId?: string;
}

/** A day (YYYY-MM-DD) some whole years on, as the API counts them: 29 February becomes 28 February. */
export function addYears(day: string, years: number): string {
  const [year = '0', month = '01', date = '01'] = day.split('-');
  const leapDay = month === '02' && date === '29';
  return `${Number(year) + years}-${month}-${leapDay ? '28' : date}`;
}

/** What is wrong with each field, by its translation key; an empty object when the code can be made. */
export function draftProblems(draft: Draft, today: string): Partial<Record<Field, string>> {
  const problems: Partial<Record<Field, string>> = {};
  if (draft.type === 'gift_card') {
    // A gift card is a fixed amount for one use in one trade; its code may be left empty for the server to make.
    if (draft.code.trim() !== '' && !CODE_PATTERN.test(draft.code.trim().toUpperCase())) problems.code = 'admin.promo.problem.giftCode';
    const cents = parseEuroToCents(draft.value);
    if (cents === null || cents < MIN_GIFT_CENTS || cents > MAX_GIFT_CENTS) problems.value = 'admin.promo.problem.giftAmount';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expiresOn) || draft.expiresOn < today || draft.expiresOn > addYears(today, MAX_GIFT_YEARS))
      problems.expiresOn = 'admin.promo.problem.giftExpiresOn';
    if (!draft.categoryId) problems.categoryId = 'admin.promo.problem.trade';
    return problems;
  }
  if (!CODE_PATTERN.test(draft.code.trim().toUpperCase())) problems.code = 'admin.promo.problem.code';
  if (draft.kind === 'percent') {
    const pct = Number(draft.value);
    if (!/^\d{1,3}$/.test(draft.value.trim()) || pct < 1 || pct > 100) problems.value = 'admin.promo.problem.percent';
  } else {
    const cents = parseEuroToCents(draft.value);
    if (cents === null || cents < 1 || cents > MAX_AMOUNT_CENTS) problems.value = 'admin.promo.problem.amount';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expiresOn) || draft.expiresOn < today) problems.expiresOn = 'admin.promo.problem.expiresOn';
  const limit = Number(draft.usageLimit);
  if (!/^\d{1,6}$/.test(draft.usageLimit.trim()) || limit < 1 || limit > MAX_USAGE_LIMIT)
    problems.usageLimit = 'admin.promo.problem.usageLimit';
  return problems;
}

function discountText(code: Pick<AdminPromoCode, 'kind' | 'value'>, t: TFunction): string {
  return code.kind === 'percent' ? t('admin.promo.percent', { pct: code.value }) : t('admin.promo.amount', { amount: euro(code.value) });
}

/** The active trades of the catalogue, for the trade a gift card is for (D141). */
function TradeSelect({ id, value, error, onChange }: { id: string; value: string; error: string | null; onChange: (id: string) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const load = useCallback(() => api.get<{ categories: AdminCategory[] }>('/admin/catalogue'), [api]);
  const { state, reload } = useResource(load);
  return (
    <div className="field">
      <label htmlFor={id}>{t('admin.promo.trade')}</label>
      <ResourceState state={state} reload={reload}>
        {({ categories }) => {
          const active = categories.filter((category) => category.active);
          return active.length === 0 ? (
            <p className="small muted">{t('admin.promo.tradesNone')}</p>
          ) : (
            <select
              id={id}
              value={value}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(event) => onChange(event.target.value)}
            >
              <option value="">{t('admin.promo.tradeChoose')}</option>
              {active.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          );
        }}
      </ResourceState>
      {error && (
        <p id={`${id}-error`} className="error-text">
          {error}
        </p>
      )}
    </div>
  );
}

function CreateForm({ onCreated }: { onCreated: (code: AdminPromoCode) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const today = dayKey(new Date().toISOString(), timezone);
  const empty: Draft = { type: 'promo', code: '', kind: 'percent', value: '', expiresOn: '', usageLimit: '', categoryId: '' };
  const [draft, setDraft] = useState<Draft>(empty);
  const [shown, setShown] = useState(false);
  const create = useAction();
  const ids = { code: useId(), value: useId(), expiresOn: useId(), usageLimit: useId(), categoryId: useId() };
  const gift = draft.type === 'gift_card';
  const problems = shown ? draftProblems(draft, today) : {};
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShown(true);
    if (Object.keys(draftProblems(draft, today)).length > 0) return;
    const value = !gift && draft.kind === 'percent' ? Number(draft.value) : (parseEuroToCents(draft.value) ?? 0);
    const code = draft.code.trim().toUpperCase();
    const body = gift
      ? // The server makes the code when it is left empty.
        { type: 'gift_card', ...(code ? { code } : {}), value, expiresOn: draft.expiresOn, categoryId: draft.categoryId }
      : { code, kind: draft.kind, value, expiresOn: draft.expiresOn, usageLimit: Number(draft.usageLimit) };
    const result = await create.run(() => api.post<{ promoCode: AdminPromoCode }>('/admin/settings/promo-codes', body));
    if (result) {
      onCreated(result.promoCode);
      setDraft(empty);
      setShown(false);
    }
  }

  const fieldError = (field: Field) =>
    problems[field] ? (
      <p id={`${ids[field]}-error`} className="error-text">
        {t(problems[field] as 'admin.promo.problem.code')}
      </p>
    ) : null;
  const describedBy = (field: Field) => (problems[field] ? `${ids[field]}-error` : undefined);
  const chooseType = (type: 'promo' | 'gift_card') =>
    // A gift card lasts a year unless the team picks another day.
    set({ type, value: '', ...(type === 'gift_card' && !draft.expiresOn ? { expiresOn: addYears(today, 1) } : {}) });

  return (
    <form className="panel stack promo-form" onSubmit={(event) => void submit(event)} noValidate aria-labelledby="promo-new-heading">
      <h2 id="promo-new-heading">{t(gift ? 'admin.promo.newGift' : 'admin.promo.new')}</h2>
      <div className="promo-grid">
        <fieldset className="field">
          <legend className="small b">{t('admin.promo.type')}</legend>
          <div className="seg">
            {(['promo', 'gift_card'] as const).map((type) => (
              <label key={type} className={draft.type === type ? 'on' : ''}>
                <input
                  type="radio"
                  className="visually-hidden"
                  name="promo-type"
                  checked={draft.type === type}
                  onChange={() => chooseType(type)}
                />
                {t(`admin.promo.types.${type}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor={ids.code}>{t(gift ? 'admin.promo.codeOptional' : 'admin.promo.code')}</label>
          <input
            id={ids.code}
            value={draft.code}
            maxLength={24}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={problems.code ? true : undefined}
            aria-describedby={describedBy('code')}
            onChange={(event) => set({ code: event.target.value.toUpperCase() })}
          />
          {fieldError('code')}
          {gift && <p className="tiny muted">{t('admin.promo.codeOptionalHint')}</p>}
        </div>
        {gift && (
          <TradeSelect
            id={ids.categoryId}
            value={draft.categoryId ?? ''}
            error={problems.categoryId ? t(problems.categoryId as 'admin.promo.problem.trade') : null}
            onChange={(categoryId) => set({ categoryId })}
          />
        )}
        {!gift && (
          <fieldset className="field">
            <legend className="small b">{t('admin.promo.kind')}</legend>
            <div className="seg">
              {(['percent', 'amount'] as const).map((kind) => (
                <label key={kind} className={draft.kind === kind ? 'on' : ''}>
                  <input
                    type="radio"
                    className="visually-hidden"
                    name="promo-kind"
                    checked={draft.kind === kind}
                    onChange={() => set({ kind, value: '' })}
                  />
                  {t(`admin.promo.kinds.${kind}`)}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="field">
          <label htmlFor={ids.value}>
            {gift ? t('admin.promo.valueGift') : draft.kind === 'percent' ? t('admin.promo.valuePercent') : t('admin.promo.valueAmount')}
          </label>
          <input
            id={ids.value}
            inputMode={!gift && draft.kind === 'percent' ? 'numeric' : 'decimal'}
            value={draft.value}
            aria-invalid={problems.value ? true : undefined}
            aria-describedby={describedBy('value')}
            onChange={(event) => set({ value: event.target.value })}
          />
          {fieldError('value')}
        </div>
        <div className="field">
          <label htmlFor={ids.expiresOn}>{t('admin.promo.expiresOn')}</label>
          <input
            id={ids.expiresOn}
            type="date"
            min={today}
            max={gift ? addYears(today, MAX_GIFT_YEARS) : undefined}
            value={draft.expiresOn}
            aria-invalid={problems.expiresOn ? true : undefined}
            aria-describedby={describedBy('expiresOn')}
            onChange={(event) => set({ expiresOn: event.target.value })}
          />
          {fieldError('expiresOn')}
        </div>
        {!gift && (
          <div className="field">
            <label htmlFor={ids.usageLimit}>{t('admin.promo.usageLimit')}</label>
            <input
              id={ids.usageLimit}
              inputMode="numeric"
              value={draft.usageLimit}
              aria-invalid={problems.usageLimit ? true : undefined}
              aria-describedby={describedBy('usageLimit')}
              onChange={(event) => set({ usageLimit: event.target.value })}
            />
            {fieldError('usageLimit')}
          </div>
        )}
      </div>
      <p className="tiny muted">{t(gift ? 'admin.promo.giftRules' : 'admin.promo.rules')}</p>
      <ErrorText error={create.error} />
      <div>
        <button type="submit" className="abtn" disabled={create.busy}>
          <Icon name="plus" /> {create.busy ? t('admin.promo.creating') : t(gift ? 'admin.promo.createGift' : 'admin.promo.create')}
        </button>
      </div>
    </form>
  );
}

/**
 * Refunding a gift card a customer bought (D142): asked first, as the money goes back and the code stops working for
 * good. Only offered while nobody has used the card.
 */
function RefundButton({ code, onRefunded }: { code: AdminPromoCode; onRefunded: (code: AdminPromoCode) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const refund = useAction();
  const [asking, setAsking] = useState<HTMLElement | null>(null);
  const amount = euro(code.value);

  async function confirm() {
    const result = await refund.run(() =>
      api.post<{ promoCode: AdminPromoCode }>(`/admin/settings/promo-codes/${encodeURIComponent(code.id)}/refund`),
    );
    setAsking(null);
    if (result) onRefunded(result.promoCode);
  }

  return (
    <>
      <button
        type="button"
        className="abtn ghost"
        disabled={refund.busy}
        aria-label={t('admin.promo.refundLabel', { code: code.code })}
        onClick={(event) => setAsking(event.currentTarget)}
      >
        {t('admin.promo.refund')}
      </button>
      <ErrorText error={refund.error} />
      {asking && (
        <ConfirmDialog
          title={t('admin.promo.refundTitle', { code: code.code })}
          cancelLabel={t('common.cancel')}
          confirmLabel={refund.busy ? t('admin.promo.refunding') : t('admin.promo.refundConfirm', { amount })}
          busy={refund.busy}
          returnFocusTo={asking}
          onCancel={() => setAsking(null)}
          onConfirm={() => void confirm()}
        >
          <p>{t('admin.promo.refundText', { amount, name: code.boughtBy ?? '' })}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function CodeRow({ code, onChanged }: { code: AdminPromoCode; onChanged: (code: AdminPromoCode) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const toggle = useAction();
  async function setActive(active: boolean) {
    const result = await toggle.run(() => api.patch<{ promoCode: AdminPromoCode }>(`/admin/settings/promo-codes/${code.id}`, { active }));
    if (result) onChanged(result.promoCode);
  }
  return (
    <tr className={code.status === 'active' ? undefined : 'faded'}>
      <td>
        <span className="b">{code.code}</span>
        {code.type === 'gift_card' && (
          <>
            {' '}
            <span className="badge a">{t('admin.promo.types.gift_card')}</span>
            {code.categoryName && <span className="tiny muted block">{code.categoryName}</span>}
            {/* Bought in the app by a customer (D142). */}
            {code.bought && code.boughtBy && code.paidAt && (
              <span className="tiny muted block">{t('admin.promo.bought', { name: code.boughtBy, date: longDate(code.paidAt, timezone) })}</span>
            )}
          </>
        )}
      </td>
      <td>{discountText(code, t)}</td>
      <td>{longDate(code.expiresOn, timezone)}</td>
      <td>
        {/* A gift card is spent until nothing is left (D144); a promo code has a number of uses. */}
        {code.type === 'gift_card' && code.balanceCents !== null && code.balanceCents !== undefined
          ? t('admin.promo.leftOf', { left: euro(code.balanceCents), amount: euro(code.value) })
          : t('admin.promo.usedOf', { used: code.used, limit: code.usageLimit })}
        {code.discountGivenCents > 0 && (
          <span className="tiny muted block">{t('admin.promo.given', { amount: euro(code.discountGivenCents) })}</span>
        )}
      </td>
      <td>
        <span className={`badge ${STATUS_BADGE[code.status]}`}>{t(`admin.promo.status.${code.status}`)}</span>
      </td>
      <td>
        <div className="row gap8">
          {/* A refunded card stays off: its money is back with the buyer. */}
          {code.status !== 'refunded' && (
            <button
              type="button"
              className="abtn ghost"
              disabled={toggle.busy}
              aria-label={t(code.active ? 'admin.promo.turnOffLabel' : 'admin.promo.turnOnLabel', { code: code.code })}
              onClick={() => void setActive(!code.active)}
            >
              {code.active ? t('admin.promo.turnOff') : t('admin.promo.turnOn')}
            </button>
          )}
          {code.refundable && <RefundButton code={code} onRefunded={onChanged} />}
        </div>
        <ErrorText error={toggle.error} />
      </td>
    </tr>
  );
}

/** Settings, Promo codes (D139): the codes the team made, and a form to make one. */
export function PromoCodesPage() {
  const { t } = useTranslation();
  const api = useApi();
  const load = useCallback(() => api.get<{ promoCodes: AdminPromoCode[] }>('/admin/settings/promo-codes'), [api]);
  const { state, reload, update } = useResource(load);
  const replace = useCallback(
    (code: AdminPromoCode) => update((data) => ({ promoCodes: data.promoCodes.map((row) => (row.id === code.id ? code : row)) })),
    [update],
  );
  const add = useCallback((code: AdminPromoCode) => update((data) => ({ promoCodes: [code, ...data.promoCodes] })), [update]);

  return (
    <>
      <CreateForm onCreated={add} />
      <section className="panel stack" aria-labelledby="promo-list-heading">
        <h2 id="promo-list-heading">{t('admin.settings.tabs.promo')}</h2>
        <p className="small muted">{t('admin.promo.intro')}</p>
        <ResourceState state={state} reload={reload}>
          {({ promoCodes }) =>
            promoCodes.length === 0 ? (
              <p className="small muted">{t('admin.promo.none')}</p>
            ) : (
              <div className="scroll-x">
                <table className="t promo-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('admin.promo.code')}</th>
                      <th scope="col">{t('admin.promo.discount')}</th>
                      <th scope="col">{t('admin.promo.lastDay')}</th>
                      <th scope="col">{t('admin.promo.uses')}</th>
                      <th scope="col">{t('admin.promo.state')}</th>
                      <th scope="col">
                        <span className="visually-hidden">{t('admin.promo.actions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {promoCodes.map((code) => (
                      <CodeRow key={code.id} code={code} onChanged={replace} />
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </ResourceState>
      </section>
    </>
  );
}
