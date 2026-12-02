import type { TFunction } from 'i18next';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../api/ApiContext';
import { useMarket } from '../api/MarketContext';
import type { SupportAttachment, SupportEvent, SupportMessage } from '../api/types';
import { Icon, type IconKey } from '../components/Icon';
import { PhotoGrid } from '../components/Photos';
import { dateTime, dayKey, euro, longDate, time } from '../lib/format';

const IS_IMAGE = /^image\//;

/** What a system message or a report says, in the reader's language (D126). */
export function eventText(t: TFunction, event: SupportEvent, timezone: string): string {
  switch (event.type) {
    case 'report':
      return event.reporter === 'pro' && event.reason
        ? t('supportEvents.reportPro', { reason: t(`issue.reasons.${event.reason}`) })
        : t('supportEvents.report');
    case 'refund':
      return t(event.full ? 'supportEvents.refundFull' : 'supportEvents.refund', { amount: euro(event.amountCents) });
    case 'hold':
      return t('supportEvents.hold');
    case 'release':
      return t('supportEvents.release');
    case 'revisit':
      return t('supportEvents.revisit', { date: dateTime(event.startsAt, timezone) });
    case 'resolved':
      return t('supportEvents.resolved');
    case 'reopened':
      return t('supportEvents.reopened');
  }
}

const EVENT_ICON: Record<SupportEvent['type'], IconKey> = {
  report: 'alert',
  refund: 'euro',
  hold: 'lock',
  release: 'euro',
  revisit: 'calendar',
  resolved: 'check',
  reopened: 'repeat',
};

/** A short line for a list: the message, what a system message says, or that a file was sent. */
export function previewText(t: TFunction, message: { preview: string | null; lastEvent?: SupportEvent | null }, timezone: string): string {
  if (message.preview) return message.preview;
  if (message.lastEvent) return eventText(t, message.lastEvent, timezone);
  return t('supportEvents.file');
}

/** A message's photos as a grid that opens full screen, and its other files (PDFs) as links. */
function Attachments({ attachments, label }: { attachments: SupportAttachment[]; label: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const photos = attachments.filter((a) => IS_IMAGE.test(a.mime)).map((a) => a.id);
  const files = attachments.filter((a) => !IS_IMAGE.test(a.mime));
  return (
    <span className="support-files">
      <PhotoGrid ids={photos} label={label} />
      {files.map((file, index) => (
        <a key={file.id} className="support-file" href={api.fileUrl(file.id)} target="_blank" rel="noopener noreferrer">
          <Icon name="file" /> {t('supportEvents.document', { n: index + 1 })}
        </a>
      ))}
    </span>
  );
}

/**
 * The messages of a support conversation (D115), grouped by day, in the bubbles of the booking chat. Since D126 a
 * message can carry photos and files, a report says it is one, and what the team did about a reported issue shows as a
 * line in the middle; the team also sees its own notes (a payment hold) and the reasons it gave.
 */
export function SupportMessages({
  messages,
  side,
  nameOf,
}: {
  messages: SupportMessage[];
  /** Whose screen this is: their own messages are on the right. */
  side: 'customer' | 'team';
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
        const at = time(message.createdAt, timezone);
        const day = newDay && <p className="support-day">{longDate(message.createdAt, timezone)}</p>;
        const event = message.event ?? null;
        if (message.from === 'system' && event) {
          const reason = side === 'team' && 'reason' in event ? event.reason : undefined;
          return (
            <Fragment key={message.id}>
              {day}
              <div className={`support-event ${message.teamOnly ? 'team-only' : ''}`} role="note">
                <Icon name={EVENT_ICON[event.type]} />
                <span>
                  <span className="b">{eventText(t, event, timezone)}</span>
                  {reason && <span className="block">{t('supportEvents.reason', { reason })}</span>}
                  <time className="block tiny muted" dateTime={message.createdAt}>
                    {side === 'team' ? t('admin.support.authorTime', { name: nameOf(message), time: at }) : at}
                    {message.teamOnly && ` · ${t('supportEvents.teamOnly')}`}
                  </time>
                </span>
              </div>
            </Fragment>
          );
        }
        const own = message.from === side;
        const attachments = message.attachments ?? [];
        return (
          <Fragment key={message.id}>
            {day}
            <div className={`bubble ${own ? 'me' : ''} ${event?.type === 'report' ? 'support-report' : ''}`}>
              <span className="visually-hidden">{nameOf(message)}: </span>
              {event?.type === 'report' && <span className="support-report-label">{eventText(t, event, timezone)}</span>}
              {message.body}
              {attachments.length > 0 && (
                <Attachments attachments={attachments} label={t('supportEvents.photos', { date: dateTime(message.createdAt, timezone) })} />
              )}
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
