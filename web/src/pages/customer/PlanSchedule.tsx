import { useEffect, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { FieldError } from '../../components/FieldError';
import { Icon } from '../../components/Icon';
import { ADDRESS_MAX, NOTES_MAX, WINDOWS } from '../../lib/planDraft';
import { DAYS_PER_WEEK, monthAndYear } from '../../lib/plans';
import { useValidation } from '../../lib/useValidation';
import { AppHeader } from '../../shells/Shells';
import { RadioSeg } from './PlanBuilder';
import { PlanSteps, usePlanDraft, usePlanStart, weekdayName } from './SubscribePage';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/**
 * The second step of subscribing (D128): preferred days, time of day, start, the address with its postcode and the
 * notes for the pro. "Continue to payment" checks the address and opens the payment page; Back returns to the plan
 * with everything kept, as the draft is shared by all three steps.
 */
export function PlanSchedule() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { plan, postcodes, draft, update } = usePlanDraft();
  const needed = DAYS_PER_WEEK[draft.frequency];
  // Out of season the plan starts by itself with the next one (D124): there is no start to choose.
  const { waitsUntil, starts, start } = usePlanStart(plan, draft.start);
  const form = useValidation(
    {
      address: !draft.address.trim() ? t('validation.addressMissing') : draft.address.trim().length < 3 && t('validation.addressShort'),
      postcode: !draft.postcode && t('validation.postcodeMissing'),
    },
    { address: 'sub-address', postcode: 'sub-postcode' },
  );
  const builder = `/plans/${plan.id}`;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  function toggleDay(day: number) {
    update({ days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day].sort((a, b) => a - b) });
  }

  function back() {
    // Back to the plan step this page was opened from, rather than a second one in the history.
    const fromBuilder = (location.state as { fromBuilder?: unknown } | null)?.fromBuilder === true;
    if (fromBuilder) navigate(-1);
    else navigate(builder, { replace: true });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.check()) return;
    update({ ready: true, start });
    navigate(`/plans/${plan.id}/payment`, { state: { fromBuilder: true } });
  }

  return (
    <>
      <AppHeader title={t('subscribe.title')} onBack={back} />
      <PlanSteps step="schedule" />
      <form onSubmit={submit} noValidate>
        <div className="body">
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
              {/* With as many days ticked as the plan needs, or more, the pro comes on them; "No preference?" would be wrong. */}
              {draft.days.length >= needed ? t('subscribe.daysMore', { count: needed }) : t('subscribe.daysHint')}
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
        </div>
        <div className="cta-bar">
          <div className="row gap8 cta-pair">
            <button className="cta ghost" type="button" onClick={back}>
              {t('common.back')}
            </button>
            <button className="cta" type="submit">
              {t('subscribe.toPayment')} <Icon name="arrowR" />
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
