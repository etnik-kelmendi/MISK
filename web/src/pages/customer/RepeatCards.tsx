import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '../../api/ApiContext';
import type { PlanNudge, RepeatSuggestion } from '../../api/types';
import { ErrorText } from '../../components/ErrorText';
import { Icon } from '../../components/Icon';
import { euro } from '../../lib/format';
import { agoText } from '../../lib/repeat';
import { useAction } from '../../lib/useAction';

/** The booking flow for a suggestion: the same service, with the last booking's size and address filled in (D143). */
export function bookAgainTo(suggestion: RepeatSuggestion): string {
  return `/book?services=${encodeURIComponent(suggestion.serviceId)}`;
}

/** One card: a title and text, what it offers, and "Not now", which the server remembers (D143). */
function Card({
  title,
  text,
  offer,
  dismissPath,
  onDismissed,
}: {
  title: string;
  text: string;
  offer: ReactNode;
  dismissPath: string;
  onDismissed: () => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const dismiss = useAction();
  return (
    <li className="card repeat-card">
      <div className="row">
        <span className="plan-hint-icon" aria-hidden="true">
          <Icon name="repeat" />
        </span>
        <div className="grow min0">
          <p className="b small">{title}</p>
          <p className="tiny muted">{text}</p>
        </div>
      </div>
      <div className="row gap6 booking-actions">
        {offer}
        <button
          type="button"
          className="mini-btn"
          disabled={dismiss.busy}
          onClick={() =>
            // The answer has no body (204), so success is what the call returns here.
            void dismiss
              .run(async () => {
                await api.post(dismissPath);
                return true;
              })
              .then((done) => done && onDismissed())
          }
        >
          {t('repeat.notNow')}
        </button>
      </div>
      <ErrorText error={dismiss.error} />
    </li>
  );
}

/** Home's "Book again?" cards for services the customer is due for, and the monthly plan nudge (D143). */
export function RepeatCards({
  suggestions,
  nudge,
  onChanged,
}: {
  suggestions: RepeatSuggestion[];
  nudge: PlanNudge | null;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  if (suggestions.length === 0 && !nudge) return null;
  return (
    <ul className="repeat-cards" aria-label={t('repeat.title')}>
      {suggestions.map((suggestion) => (
        <Card
          key={suggestion.serviceId}
          title={t('repeat.suggestTitle', { service: suggestion.serviceName })}
          text={t('repeat.suggestText', { ago: agoText(t, suggestion.daysAgo), address: suggestion.address })}
          dismissPath={`/home/repeat-suggestions/${suggestion.serviceId}/dismiss`}
          onDismissed={onChanged}
          offer={
            <Link
              to={bookAgainTo(suggestion)}
              state={{ prefill: { size: suggestion.size, address: suggestion.address, postcode: suggestion.postcode } }}
              className="mini-btn green"
            >
              {t('bookings.bookAgain')}
              <span className="visually-hidden"> {suggestion.serviceName}</span>
            </Link>
          }
        />
      ))}
      {nudge && (
        <Card
          title={t('repeat.nudgeTitle', { trade: nudge.categoryName })}
          text={
            nudge.savingCents !== null
              ? t('repeat.nudgeSaving', { saving: euro(nudge.savingCents), plan: nudge.plan.name, price: euro(nudge.plan.monthlyCents) })
              : t('repeat.nudgeNeutral', { plan: nudge.plan.name, price: euro(nudge.plan.monthlyCents) })
          }
          dismissPath={`/home/plan-nudge/${nudge.categoryId}/dismiss`}
          onDismissed={onChanged}
          offer={
            <Link to="/plans" className="mini-btn green">
              {t('repeat.seePlans')}
            </Link>
          }
        />
      )}
    </ul>
  );
}
