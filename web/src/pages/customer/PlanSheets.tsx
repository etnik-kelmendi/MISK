import { useTranslation } from 'react-i18next';
import type { PublicPlan } from '../../api/types';
import { Sheet } from '../../components/Sheet';
import { planRuleTexts, seasonText, SKIPS_PER_MONTH } from '../../lib/plans';
import { SIZES } from '../../lib/planDraft';
import { sizeGroup } from './JobDetailsStep';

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

/** "Which size should I choose?" (D120): each size's measurements, how to measure, and what a wrong size means. */
export function SizeSheet({ plan, onClose }: { plan: PublicPlan; onClose: () => void }) {
  const { t } = useTranslation();
  // Gardens by the plot, every other trade by the home, as on Job details.
  const group = sizeGroup({ icon: plan.categoryIcon ?? 'leaf' });
  return (
    <Sheet title={t('subscribe.sizeGuide.title')} closeLabel={t('common.close')} onClose={onClose} stillPage>
      <div className="stack size-guide-text">
        <section className="card" aria-labelledby="size-guide-sizes">
          <h3 id="size-guide-sizes" className="b small">
            {t(`subscribe.sizeGuide.${group === 'garden' ? 'sizesGarden' : 'sizesHome'}`)}
          </h3>
          <dl className="kv">
            {SIZES.map((size) => (
              <div key={size}>
                <dt>{t(`book.size.${size}`)}</dt>
                <dd className="b">{group === 'garden' ? t(`book.sizeHint.garden.${size}`) : t(`subscribe.sizeGuide.home.${size}`)}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section aria-labelledby="size-guide-how">
          <h3 id="size-guide-how" className="b small">
            {t('subscribe.sizeGuide.howTitle')}
          </h3>
          <p className="small">{t(`subscribe.sizeGuide.${group === 'garden' ? 'howGarden' : 'howHome'}`)}</p>
          <p className="small">{t('subscribe.sizeGuide.between')}</p>
        </section>
        <section aria-labelledby="size-guide-wrong">
          <h3 id="size-guide-wrong" className="b small">
            {t('subscribe.sizeGuide.wrongTitle')}
          </h3>
          <p className="small">{t('subscribe.sizeGuide.wrongText')}</p>
        </section>
      </div>
    </Sheet>
  );
}
