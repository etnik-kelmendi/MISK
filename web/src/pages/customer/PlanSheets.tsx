import { useTranslation } from 'react-i18next';
import type { PublicPlan } from '../../api/types';
import { Sheet } from '../../components/Sheet';
import { planRuleTexts, seasonText, SKIPS_PER_MONTH } from '../../lib/plans';

/** The subscription terms of one plan, with its own rules from the control panel (D77, D85, D90). */
export function TermsSheet({ plan, onClose }: { plan: PublicPlan; onClose: () => void }) {
  const { t } = useTranslation();
  const rules = planRuleTexts(t, plan);
  const items: [string, string][] = [
    [t('subscribe.terms.billing'), t('subscribe.terms.billingText')],
    [t('subscribe.terms.minimum'), rules.term],
    [t('subscribe.terms.skips'), t('subscribe.terms.skipsText', { count: SKIPS_PER_MONTH })],
    [t('subscribe.terms.pauses'), rules.pause],
    [t('subscribe.terms.moves'), t('subscribe.terms.movesText')],
    [t('subscribe.terms.season'), plan.seasonal ? t('subscribe.terms.seasonText', { season: seasonText(t, plan) }) : t('plans.allYear')],
    [t('subscribe.terms.pro'), t('subscribe.terms.proText')],
  ];
  return (
    <Sheet title={t('subscribe.terms.title')} closeLabel={t('common.close')} onClose={onClose} stillPage>
      <dl className="stack terms-list">
        {items.map(([title, text]) => (
          <div key={title}>
            <dt className="b">{title}</dt>
            <dd className="small">{text}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}
