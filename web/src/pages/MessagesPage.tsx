import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useMarket } from '../api/MarketContext';
import { Icon, type IconKey } from '../components/Icon';
import { isTeamMessage, messageText, useInbox } from '../inbox/InboxContext';
import { wasOpenedInApp } from '../inbox/openedInApp';
import { dateTime } from '../lib/format';
import { AppHeader } from '../shells/Shells';

const ICON_OF: Partial<Record<string, IconKey>> = {
  job_offer: 'bolt',
  booking_cancelled: 'x',
  document_expiring: 'file',
  booking_rescheduled: 'calendar',
  booking_confirmed: 'check',
  job_completed: 'check',
  payout_sent: 'euro',
  pro_on_the_way: 'pin',
  rating_request: 'star',
  chat_message: 'chat',
  support_reply: 'chat',
  team_message: 'users',
  account: 'shield',
};

/**
 * The customer's Notifications (D114), opened from the bell on Home or the new-message banner (D113): the back button returns
 * to the page they were on, or to Home when they came from outside the app.
 */
export function CustomerMessagesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const back = () => {
    if (wasOpenedInApp(location.state)) void navigate(-1);
    else void navigate('/', { replace: true });
  };
  return <MessagesPage title={t('profile.notifications')} onBack={back} />;
}

/**
 * Every message MISK sent the person, also when no text message or push reached them. In the pro app it is a tab
 * of the menu, so it has no back button there.
 */
export function MessagesPage({ title, onBack }: { title?: string; onBack?: () => void }) {
  const { t } = useTranslation();
  const heading = title ?? t('inbox.title');
  const { timezone } = useMarket();
  const { inbox, failed, reload, markRead } = useInbox();
  // Messages that were new when the page opened stay marked as new while it is open.
  const [fresh, setFresh] = useState<Set<string> | null>(null);
  const marking = useRef(false);

  if (inbox && fresh === null) {
    setFresh(new Set(inbox.messages.filter((m) => !m.read).map((m) => m.id)));
  }

  // Opening the page counts as reading what is there.
  useEffect(() => {
    if (inbox && inbox.unread > 0 && !marking.current) {
      marking.current = true;
      markRead()
        .catch((error: unknown) => console.warn('Could not mark messages as read', error))
        .finally(() => {
          marking.current = false;
        });
    }
  }, [inbox, markRead]);

  return (
    <>
      <AppHeader title={heading} onBack={onBack} />
      <div className="body">
        {!inbox ? (
          failed ? (
            <div className="card center stack">
              <p role="alert">{t('inbox.failed')}</p>
              <button type="button" className="btn btn-ghost" onClick={reload}>
                {t('common.retry')}
              </button>
            </div>
          ) : (
            <p className="muted center pad" role="status">
              {t('common.loading')}
            </p>
          )
        ) : inbox.messages.length === 0 ? (
          <p className="card center muted">{t('inbox.empty')}</p>
        ) : (
          <ul className="stack" aria-label={heading}>
            {inbox.messages.map((message) => {
              const isNew = fresh?.has(message.id) ?? !message.read;
              const team = isTeamMessage(message);
              return (
                <li key={message.id} className={`card row gap8 msg ${isNew ? 'new' : ''} ${team ? 'team' : ''}`}>
                  <span className="ci" aria-hidden="true">
                    <Icon name={ICON_OF[message.kind] ?? 'chat'} />
                  </span>
                  <span className="grow">
                    {/* Written by a person on the MISK team, not sent automatically (D87). */}
                    {team && <span className="msg-from">{t('inbox.fromTeam')}</span>}
                    {/* A message about a chat opens that chat (D83). */}
                    {message.link ? (
                      <Link to={message.link} className="block msg-link pre-line">
                        {messageText(message)}
                      </Link>
                    ) : (
                      <span className="block pre-line">{messageText(message)}</span>
                    )}
                    <span className="tiny muted">
                      {dateTime(message.createdAt, timezone)}
                      {isNew && <span className="badge g msg-new">{t('inbox.new')}</span>}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
