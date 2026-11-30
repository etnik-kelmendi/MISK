import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { Icon } from '../components/Icon';
import { isTeamMessage, messageText, useInbox } from './InboxContext';
import { OPENED_IN_APP } from './openedInApp';

/** How long the banner takes to slide back up off the screen when closed; matches `nm-out` in index.css. */
const EXIT_MS = 220;

/** True when the banner should appear and go without moving: the person turned motion off, or no browser styles. */
function withoutMotion(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The banner itself, mounted only while there is a message to announce. */
function Banner({ messagesPath }: { messagesPath: string }) {
  const { t } = useTranslation();
  const { fresh, dismissFresh } = useInbox();
  // Closing slides the banner back up past the top edge first, then removes it (D111).
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    // In case the animation end never comes (a background tab, styles not loaded), the banner still goes.
    const timer = window.setTimeout(dismissFresh, EXIT_MS + 80);
    return () => window.clearTimeout(timer);
  }, [leaving, dismissFresh]);
  const close = () => {
    if (withoutMotion()) dismissFresh();
    else setLeaving(true);
  };
  const newest = fresh[0];
  if (!newest) return null;
  return (
    <div className="new-message-layer">
      <div
        className={`new-message ${leaving ? 'leaving' : ''}`}
        role="status"
        aria-live="polite"
        onAnimationEnd={(event) => {
          if (leaving && event.animationName === 'nm-out') dismissFresh();
        }}
      >
        <Icon name="bell" />
        <div className="grow">
          {/* A message the team wrote is named as such, so it is not mistaken for an automatic one (D87). */}
          <p className="b small">{isTeamMessage(newest) ? t('inbox.newFromTeam') : t('inbox.newTitle')}</p>
          <p className="small pre-line">{messageText(newest)}</p>
          {fresh.length > 1 && <p className="tiny muted">{t('inbox.more', { count: fresh.length - 1 })}</p>}
          <Link to={messagesPath} state={OPENED_IN_APP} className="small b">
            {t('inbox.open')}
          </Link>
        </div>
        <button type="button" className="iconbtn" aria-label={t('inbox.dismiss')} onClick={close} disabled={leaving}>
          <Icon name="x" />
        </button>
      </div>
    </div>
  );
}

/**
 * Announces a message that just arrived, such as a job the team gave the pro or a cancelled job, like a push
 * notification on a phone (D111): pinned to the top edge of the screen, over the header and everything else,
 * until it is opened or closed, without moving the page. Hidden on the Messages page, which shows it anyway.
 */
export function NewMessageBanner({ messagesPath }: { messagesPath: string }) {
  const { pathname } = useLocation();
  const { fresh } = useInbox();
  if (fresh.length === 0 || pathname === messagesPath) return null;
  return <Banner messagesPath={messagesPath} />;
}
