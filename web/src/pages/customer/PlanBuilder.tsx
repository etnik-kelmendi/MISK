import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useMarket } from '../../api/MarketContext';
import { FieldError } from '../../components/FieldError';
import { Icon } from '../../components/Icon';
import { SizeSheet } from '../../components/SizeSheet';
import { dayKey, euro } from '../../lib/format';
import { ADDRESS_MAX, FREQUENCIES, NOTES_MAX, SIZES, STARTS, WINDOWS } from '../../lib/planDraft';
import {
  builderPrice,
  DAYS_PER_WEEK,
  monthAndYear,
  planRuleTexts,
  seasonStart,
  seasonText,
  SKIPS_PER_MONTH,
  startInSeason,
  VISITS_PER_MONTH,
} from '../../lib/plans';
import { sizeGroup } from '../../lib/sizes';
import { useValidation } from '../../lib/useValidation';
import { AppHeader } from '../../shells/Shells';
import { OffSeasonBanner } from './OffSeasonBanner';
import { PlanPicker } from './PlanPicker';
import { PlanSteps, usePlanDraft, weekdayName } from './SubscribePage';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** A row of choices that are radio buttons, styled as a segmented control. */
function RadioSeg<T extends string>({
  legend,
  name,
  value,
  options,
  label,
  onChange,
  wrap = false,
}: {
  legend: string;
  name: string;
  value: T;
  options: readonly T[];
  label: (option: T) => string;
  onChange: (option: T) => void;
  wrap?: boolean;
}) {
  return (
    <fieldset>
      <legend className="h-sm">{legend}</legend>
      <div className={`seg radio-seg ${wrap ? 'wrap-2' : ''}`}>
        {options.map((option) => (
          <label key={option} className={option === value ? 'on' : ''}>
            <input type="radio" name={name} className="visually-hidden" checked={option === value} onChange={() => onChange(option)} />
            {label(option)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The Plan builder (D90, D120): the plan, how often, size, extra, preferred days, time of day, start and address,
 * with the live price from the server's own price table. Paying is on its own page: "Continue to payment" checks
 * the address and opens it.
 */
export function PlanBuilder() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { timezone } = useMarket();
  const { plans, plan, postcodes, draft, update } = usePlanDraft();
  const [showSizes, setShowSizes] = useState(false);

  const needed = DAYS_PER_WEEK[draft.frequency];
  const total = builderPrice(plan, draft);
  const visits = VISITS_PER_MONTH[draft.frequency];
  const [today] = useState(() => dayKey(new Date().toISOString(), timezone));
  // Out of season the plan starts by itself with the next one (D124): there is no start to choose.
  const waitsUntil = seasonStart(today, plan);
  // In season, a start after its end cannot be chosen.
  const starts = STARTS.filter((option) => startInSeason(today, plan, option));
  const start = waitsUntil === null && starts.includes(draft.start) ? draft.start : 'asap';
  const rules = planRuleTexts(t, plan);
  const form = useValidation(
    {
      address: !draft.address.trim() ? t('validation.addressMissing') : draft.address.trim().length < 3 && t('validation.addressShort'),
      postcode: !draft.postcode && t('validation.postcodeMissing'),
    },
    { address: 'sub-address', postcode: 'sub-postcode' },
  );

  function changePlan(id: string) {
    const next = plans.find((p) => p.id === id);
    if (!next) return;
    // The new plan starts with its own frequency and no extra; everything else chosen stays.
    update({ planId: id, frequency: next.frequency, withAddon: false, ready: false });
    navigate(`/plans/${id}`, { replace: true });
  }

  function toggleDay(day: number) {
    update({ days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day].sort((a, b) => a - b) });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.check()) return;
    update({ ready: true, start });
    navigate(`/plans/${plan.id}/payment`, { state: { fromBuilder: true } });
  }

  return (
    <>
      <AppHeader title={t('subscribe.title')} back="/plans" />
      <PlanSteps step="plan" />
      <form className={waitsUntil ? 'off-season' : undefined} onSubmit={submit} noValidate>
        <div className="body">
          {waitsUntil && <OffSeasonBanner plan={plan} startsOn={waitsUntil} />}
          <PlanPicker plans={plans} value={plan.id} onChange={changePlan} />
          <p className="small muted">{t('subscribe.included', { tasks: plan.tasks.join(' · ') })}</p>

          <RadioSeg
            legend={t('subscribe.howOften')}
            name="frequency"
            value={draft.frequency}
            options={FREQUENCIES}
            label={(f) => t(`admin.plans.frequency.${f}`)}
            onChange={(frequency) => update({ frequency })}
            wrap
          />
          <div>
            <RadioSeg
              legend={t('subscribe.size')}
              name="size"
              value={draft.size}
              options={SIZES}
              label={(s) => t(`book.size.${s}`)}
              onChange={(size) => update({ size })}
            />
            <button type="button" className="link size-help" aria-haspopup="dialog" onClick={() => setShowSizes(true)}>
              {t('subscribe.sizeGuide.link')}
            </button>
          </div>

          <fieldset className="stack tight">
            <legend className="h-sm">{t('subscribe.extras')}</legend>
            {plan.addonName ? (
              <label className={`addon ${draft.withAddon ? 'on' : ''}`}>
                <input type="checkbox" checked={draft.withAddon} onChange={(e) => update({ withAddon: e.target.checked })} />
                <span className="grow b small">{plan.addonName}</span>
                <span className="b small">{t('subscribe.extraPrice', { price: euro(plan.addonPriceCents ?? 0) })}</span>
              </label>
            ) : (
              <p className="small muted">{t('plans.noExtras')}</p>
            )}
          </fieldset>

          <fieldset aria-describedby="sub-days-hint">
            <legend className="h-sm">{t('subscribe.days')}</legend>
            <div className="wk plan-days">
              {WEEKDAYS.map((day) => (
                <label key={day} className={draft.days.includes(day) ? 'on' : ''}>
                  <input type="checkbox" className="visually-hidden" checked={draft.days.includes(day)} onChange={() => toggleDay(day)} />
                  {t(weekdayName(day))}
                </label>
              ))}
            </div>
            <p id="sub-days-hint" className="tiny muted days-hint">
              {draft.days.length > needed ? t('subscribe.daysMore', { count: needed }) : t('subscribe.daysHint')}
            </p>
          </fieldset>
          <RadioSeg
            legend={t('subscribe.window')}
            name="window"
            value={draft.timeWindow}
            options={WINDOWS}
            label={(w) => t(`subscribe.windows.${w}`)}
            onChange={(timeWindow) => update({ timeWindow })}
          />
          {waitsUntil ? (
            <section aria-labelledby="sub-start">
              <h2 id="sub-start" className="h-sm">
                {t('subscribe.start')}
              </h2>
              <p className="card small season-start">
                <Icon name="calendar" />
                <span>{t('subscribe.season.startsWith', { month: monthAndYear(waitsUntil) })}</span>
              </p>
            </section>
          ) : (
            <RadioSeg
              legend={t('subscribe.start')}
              name="start"
              value={start}
              options={starts}
              label={(s) => t(`subscribe.starts.${s}`)}
              onChange={(next) => update({ start: next })}
            />
          )}

          <fieldset className="stack tight">
            <legend className="h-sm">{t('subscribe.where')}</legend>
            <div className="field">
              <label htmlFor="sub-address">{t('book.address')}</label>
              <input
                id="sub-address"
                autoComplete="street-address"
                required
                maxLength={ADDRESS_MAX}
                value={draft.address}
                {...form.describe('address')}
                onChange={(e) => update({ address: e.target.value })}
              />
              <FieldError id="sub-address" message={form.message('address')} />
            </div>
            <div className="field">
              <label htmlFor="sub-postcode">{t('book.postcode')}</label>
              <select
                id="sub-postcode"
                required
                value={draft.postcode}
                {...form.describe('postcode')}
                onChange={(e) => update({ postcode: e.target.value })}
              >
                <option value="">{t('book.choosePostcode')}</option>
                {postcodes.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
              <FieldError id="sub-postcode" message={form.message('postcode')} />
            </div>
            <div className="field">
              <label htmlFor="sub-notes">{t('book.notes')}</label>
              <textarea
                id="sub-notes"
                rows={2}
                maxLength={NOTES_MAX}
                value={draft.notes}
                onChange={(e) => update({ notes: e.target.value })}
              />
            </div>
          </fieldset>

          <section className="sumbox" aria-label={t('subscribe.summary')}>
            <div className="row between">
              <div>
                <p className="sub">{t('subscribe.monthly')}</p>
                <p className="big-price" aria-live="polite">
                  {euro(total)}
                  <span className="small">{t('admin.plans.perMonthSuffix')}</span>
                </p>
              </div>
              <p className="right">
                <span className="sub block">{t('subscribe.about')}</span>
                <span className="b block">{euro(Math.round(total / visits))}</span>
                <span className="sub block">{t('subscribe.perVisit')}</span>
              </p>
            </div>
            <ul className="small sub stack tight">
              <li>✓ {t('subscribe.regularPro', { visits })}</li>
              <li>✓ {plan.seasonal ? t('subscribe.seasonLine', { season: seasonText(t, plan) }) : t('subscribe.allYear')}</li>
              <li>✓ {t('subscribe.skipsLine', { count: SKIPS_PER_MONTH })}</li>
              <li>✓ {rules.pause}</li>
              <li>✓ {rules.term}</li>
            </ul>
          </section>
        </div>
        <div className="cta-bar">
          <button className="cta" type="submit">
            {t('subscribe.toPayment')} <Icon name="arrowR" />
          </button>
        </div>
        {showSizes && (
          <SizeSheet
            // Gardens by the plot, every other plan by the home.
            group={sizeGroup({ icon: plan.categoryIcon ?? 'leaf' }) === 'garden' ? 'garden' : 'home'}
            purpose="plan"
            onClose={() => setShowSizes(false)}
          />
        )}
      </form>
    </>
  );
}
