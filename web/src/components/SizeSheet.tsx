import { useTranslation } from 'react-i18next';
import type { JobSize } from '../api/types';
import type { SizeGuideGroup } from '../lib/sizes';
import { Sheet } from './Sheet';

const SIZES: readonly JobSize[] = ['S', 'M', 'L'];
const SIZES_TITLE = { garden: 'sizesGarden', home: 'sizesHome', job: 'sizesJob' } as const;
const HOW = { garden: 'howGarden', home: 'howHome', job: 'howJob' } as const;

/**
 * "Which size should I choose?" (D120, D121): each size's measurements, how to find the right one, and what a wrong
 * size means, for a monthly plan or a one-off booking.
 */
export function SizeSheet({ group, purpose, onClose }: { group: SizeGuideGroup; purpose: 'plan' | 'booking'; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Sheet title={t('subscribe.sizeGuide.title')} closeLabel={t('common.close')} onClose={onClose} stillPage>
      <div className="stack size-guide-text">
        <section className="card" aria-labelledby="size-guide-sizes">
          <h3 id="size-guide-sizes" className="b small">
            {t(`subscribe.sizeGuide.${SIZES_TITLE[group]}`)}
          </h3>
          <dl className="kv">
            {SIZES.map((size) => (
              <div key={size}>
                <dt>{t(`book.size.${size}`)}</dt>
                <dd className="b">{group === 'garden' ? t(`book.sizeHint.garden.${size}`) : t(`subscribe.sizeGuide.${group}.${size}`)}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section aria-labelledby="size-guide-how">
          <h3 id="size-guide-how" className="b small">
            {t('subscribe.sizeGuide.howTitle')}
          </h3>
          <p className="small">{t(`subscribe.sizeGuide.${HOW[group]}`)}</p>
          <p className="small">{t('subscribe.sizeGuide.between')}</p>
        </section>
        <section aria-labelledby="size-guide-wrong">
          <h3 id="size-guide-wrong" className="b small">
            {t('subscribe.sizeGuide.wrongTitle')}
          </h3>
          <p className="small">{t(purpose === 'plan' ? 'subscribe.sizeGuide.wrongText' : 'subscribe.sizeGuide.wrongBooking')}</p>
        </section>
      </div>
    </Sheet>
  );
}
