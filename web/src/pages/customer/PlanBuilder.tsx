import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Icon } from '../../components/Icon';
import { SizeSheet } from '../../components/SizeSheet';
import { euro } from '../../lib/format';
import { FREQUENCIES, SIZES } from '../../lib/planDraft';
import { builderPrice, planRuleTexts, seasonText, SKIPS_PER_MONTH, VISITS_PER_MONTH } from '../../lib/plans';
import { sizeGroup } from '../../lib/sizes';
import { AppHeader } from '../../shells/Shells';
import { OffSeasonBanner } from './OffSeasonBanner';
import { PlanPicker } from './PlanPicker';
import { PlanSteps, usePlanDraft, usePlanStart } from './SubscribePage';

/** A row of choices that are radio buttons, styled as a segmented control. */
export function RadioSeg<T extends string>({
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
 * The Plan builder, first of three steps (D90, D120, D128): the plan, how often, size and extra, with the live price
 * from the server's own price table. "Continue" opens the schedule step (days, time, start, address and notes), and
 * paying is on its own page after that.
 */
export function PlanBuilder() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { plans, plan, draft, update } = usePlanDraft();
  const [showSizes, setShowSizes] = useState(false);

  const total = builderPrice(plan, draft);
  const visits = VISITS_PER_MONTH[draft.frequency];
  // Out of season the plan starts by itself with the next one (D124), which the banner says.
  const { waitsUntil } = usePlanStart(plan, draft.start);
  const rules = planRuleTexts(t, plan);

  function changePlan(id: string) {
    const next = plans.find((p) => p.id === id);
    if (!next) return;
    // The new plan starts with its own frequency and no extra; everything else chosen stays.
    update({ planId: id, frequency: next.frequency, withAddon: false, ready: false });
    navigate(`/plans/${id}`, { replace: true });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    navigate(`/plans/${plan.id}/schedule`, { state: { fromBuilder: true } });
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
            {t('subscribe.continue')} <Icon name="arrowR" />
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
