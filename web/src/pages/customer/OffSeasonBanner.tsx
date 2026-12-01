import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import type { PublicPlan } from '../../api/types';
import { monthAndYear, monthName } from '../../lib/plans';

/**
 * Says that the plan is out of season (D124): the months it runs, when it starts and when the customer pays. Its first
 * lines stay at the top of the screen while the plan is put together; the details scroll away with the page.
 */
export function OffSeasonBanner({ plan, startsOn }: { plan: Pick<PublicPlan, 'seasonFrom' | 'seasonTo'>; startsOn: string }) {
  const { t } = useTranslation();
  const month = monthAndYear(startsOn);
  return (
    <>
      <div className="info amber season-head" role="status">
        <Icon name="calendar" />
        <span>
          <b className="block">{t('subscribe.season.title')}</b>
          {t('subscribe.season.short', { month })}
        </span>
      </div>
      <p className="info amber season-text">
        {t('subscribe.season.text', { from: monthName(plan.seasonFrom ?? 1), to: monthName(plan.seasonTo ?? 12), month })}
      </p>
    </>
  );
}
