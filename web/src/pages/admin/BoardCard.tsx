import type { TFunction } from 'i18next';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AdminBookingListItem, AdminListAlert } from '../../api/types';
import { Icon } from '../../components/Icon';
import { dateTime, euro } from '../../lib/format';
import { ISSUES_PATH } from '../../support/SupportInboxContext';

/** Most alert lines a card shows; the rest become "+N more". */
export const MAX_CARD_ALERTS = 2;

/** "1 h 30 min", "45 min" */
function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function alertText(t: TFunction, alert: AdminListAlert): string {
  const params = alert.params ?? {};
  switch (alert.key) {
    case 'issue':
      return t('admin.bookings.alert.issue', {
        reason: t(`issue.reasons.${String(params.reason)}`, { defaultValue: String(params.reason) }),
      });
    case 'problemWithReason':
      return t('admin.bookings.alert.problemWithReason', { reason: String(params.reason ?? '') });
    case 'searching':
      return t('admin.bookings.alert.searching', { time: duration(Number(params.minutes ?? 0)) });
    default:
      return t(`admin.bookings.alert.${alert.key}`);
  }
}

/** The alert lines of a reported problem; with its conversation in Support they become its marker (D126). */
const ISSUE_ALERTS = new Set<AdminListAlert['key']>(['issue', 'problem', 'problemWithReason']);

/**
 * The marker of a booking with an open reported problem (D126): a link to its conversation under Support, Reported
 * issues, where the problem is handled. It is gone once every issue of the booking is resolved, and back when one is
 * reopened.
 */
export function IssueMarker({
  item,
  className = 'issue-link small',
  children,
}: {
  item: Pick<AdminBookingListItem, 'number' | 'issueConversationId'>;
  className?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  if (!item.issueConversationId) return null;
  return (
    <Link
      className={className}
      to={`${ISSUES_PATH}/${encodeURIComponent(item.issueConversationId)}`}
      aria-label={t('admin.bookings.issueMarker.label', { number: item.number })}
      onClick={(event) => event.stopPropagation()}
    >
      <Icon name="alert" /> {children ?? t('admin.bookings.issueMarker.text')}
    </Link>
  );
}

/**
 * One compact board card (D96, D156): number, trade and price; the service; the customer and the postcode; the
 * problems in red and the warnings in orange; and at the bottom the date and time with the pro's initials. A card with
 * a problem or a warning has a thin edge in that colour. The whole card opens the booking; a reported problem shows
 * as a red strip under it that opens its conversation in Support (D126).
 */
export function BoardCard({
  item,
  timezone,
  onOpen,
}: {
  item: AdminBookingListItem;
  timezone: string;
  onOpen: (item: AdminBookingListItem, from: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const when = dateTime(item.startsAt, timezone);
  // With a marker, the reported problem's lines are on the marker, not in the card.
  const issueAlerts = item.issueConversationId ? (item.alerts ?? []).filter((alert) => ISSUE_ALERTS.has(alert.key)) : [];
  const alerts = item.issueConversationId ? (item.alerts ?? []).filter((alert) => !ISSUE_ALERTS.has(alert.key)) : (item.alerts ?? []);
  const shown = alerts.slice(0, MAX_CARD_ALERTS);
  const hidden = alerts.length - shown.length;
  // The label names the booking; the warnings and the pro are its description, so screen readers hear them too.
  const id = useId();
  const alertsId = `${id}-alerts`;
  const tradeId = `${id}-trade`;
  const whoId = `${id}-who`;
  const priceId = `${id}-price`;
  const proId = `${id}-pro`;
  const who = [item.customer, item.postcode].filter(Boolean).join(' · ');
  const describedBy = [alerts.length > 0 ? alertsId : '', tradeId, who ? whoId : '', priceId, proId].filter(Boolean).join(' ');
  // The edge shows the worst signal on the booking, including a reported problem shown on the strip below.
  const signals = item.alerts ?? [];
  const tone = signals.some((alert) => alert.level === 'problem') ? 'problem' : signals.length > 0 ? 'warning' : '';
  const proLabel = item.pro ? t('admin.bookings.card.pro', { name: item.pro }) : t('admin.bookings.card.noPro');
  const marker = issueAlerts.map((alert) => alertText(t, alert)).join(' · ');
  return (
    <div className={['kcard-wrap', item.issueConversationId ? 'with-issue' : '', tone].filter(Boolean).join(' ')}>
      <button
        type="button"
        className="kcard"
        aria-label={t('admin.bookings.card.name', { number: item.number, service: item.service, when: when.replace(', ', ' ') })}
        aria-describedby={describedBy}
        onClick={(event) => onOpen(item, event.currentTarget)}
      >
        <span className="ktop">
          <span className="kno">{item.number}</span>
          <span id={tradeId} className="ktrade">
            {item.trade}
          </span>
          <span id={priceId} className="kprice">
            {euro(item.valueCents)}
          </span>
        </span>
        <span className="ksvc">{item.service}</span>
        {who && (
          <span id={whoId} className="kwho">
            {who}
          </span>
        )}
        {alerts.length > 0 && (
          <span id={alertsId} className="kalerts">
            {shown.map((alert) => {
              const text = alertText(t, alert);
              return (
                <span
                  key={`${alert.key}-${String(alert.params?.reason ?? '')}`}
                  className={`kalert ${alert.level === 'problem' ? 'red' : 'orange'}`}
                  // Long lines are cut to two; the whole text shows on hover.
                  title={text}
                >
                  {text}
                </span>
              );
            })}
            {hidden > 0 && <span className="kmore">{t('admin.bookings.card.more', { count: hidden })}</span>}
          </span>
        )}
        <span className="kfoot">
          <span className="kwhen">
            <Icon name="clock" />
            {when.replace(', ', ' · ')}
          </span>
          {item.pro ? (
            <span id={proId} className="kav" role="img" aria-label={proLabel} title={proLabel}>
              {item.proInitials || item.pro.slice(0, 2).toUpperCase()}
            </span>
          ) : (
            <span id={proId} className="kav empty" role="img" aria-label={proLabel} title={proLabel} />
          )}
        </span>
      </button>
      <IssueMarker item={item} className="kissue">
        <span className="kissue-text" title={marker || undefined}>
          {marker || t('admin.bookings.issueMarker.text')}
        </span>
      </IssueMarker>
    </div>
  );
}
