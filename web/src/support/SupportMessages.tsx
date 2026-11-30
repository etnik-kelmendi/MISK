import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useMarket } from '../api/MarketContext';
import type { SupportMessage } from '../api/types';
import { dayKey, longDate, time } from '../lib/format';

/** The messages of a support conversation (D115), grouped by day, in the bubbles of the booking chat. */
export function SupportMessages({
  messages,
  side,
  nameOf,
}: {
  messages: SupportMessage[];
  /** Whose screen this is: their own messages are on the right. */
  side: SupportMessage['from'];
  /** Who wrote a message, for screen readers; on the team's side also shown with a reply. */
  nameOf: (message: SupportMessage) => string;
}) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  return (
    <>
      {messages.map((message, index) => {
        const previous = messages[index - 1];
        const newDay = !previous || dayKey(previous.createdAt, timezone) !== dayKey(message.createdAt, timezone);
        const own = message.from === side;
        const at = time(message.createdAt, timezone);
        return (
          <Fragment key={message.id}>
            {newDay && <p className="support-day">{longDate(message.createdAt, timezone)}</p>}
            <div className={`bubble ${own ? 'me' : ''}`}>
              <span className="visually-hidden">{nameOf(message)}: </span>
              {message.body}
              <time className="bt" dateTime={message.createdAt}>
                {side === 'team' && own ? t('admin.support.authorTime', { name: nameOf(message), time: at }) : at}
              </time>
            </div>
          </Fragment>
        );
      })}
    </>
  );
}
