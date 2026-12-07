import { useId } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { CustomerBooking, ProJob, ProVisit, Subscription, SubscriptionVisit } from '../api/types';
import { calendarEvent, googleCalendarUrl, icsFileName, icsHref, pageUrl, type CalendarEvent } from '../lib/addToCalendar';
import { useNow } from '../lib/useNow';
import { Icon } from './Icon';

/** Bookings a customer can still plan around (D137): paid and not yet under way. */
const CUSTOMER_UPCOMING = new Set<CustomerBooking['status']>(['searching', 'unassigned', 'accepted']);

function lines(...parts: (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => Boolean(part)).join('\n');
}

function place(address: string, postcode: string): string {
  return `${address}, ${postcode}`;
}

/**
 * The customer's booking as an event, or null while it has no time to put in a calendar: not paid yet, a flexible
 * booking whose time the pro has not confirmed, under way, done or cancelled.
 */
export function customerBookingEvent(booking: CustomerBooking, t: TFunction): CalendarEvent | null {
  if (!CUSTOMER_UPCOMING.has(booking.status)) return null;
  if (booking.flexibleWindow && !booking.timeConfirmed) return null;
  return {
    uid: `booking-${booking.id}@misk`,
    title: t('calendar.booking', { service: booking.serviceName }),
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    location: place(booking.address, booking.postcode),
    description: lines(
      t('calendar.number', { number: booking.number }),
      booking.pro?.firstName && t('calendar.pro', { name: booking.pro.firstName }),
    ),
    url: pageUrl(`/bookings/${encodeURIComponent(booking.id)}`),
  };
}

/** The pro's accepted job as an event; once they are on the way it is under way. */
export function proJobEvent(job: ProJob, t: TFunction): CalendarEvent | null {
  if (job.status !== 'accepted') return null;
  return {
    uid: `job-${job.id}@misk`,
    title: t('calendar.job', { service: job.serviceName }),
    startsAt: job.startsAt,
    endsAt: job.endsAt,
    location: place(job.address, job.postcode),
    description: lines(
      t('calendar.number', { number: job.number }),
      job.customer.firstName && t('calendar.customer', { name: job.customer.firstName }),
    ),
    url: pageUrl(`/pro/jobs/${encodeURIComponent(job.id)}`),
  };
}

/** A planned visit of the customer's monthly plan as an event, while the plan runs (paid, not cancelled). */
export function customerVisitEvent(subscription: Subscription, visit: SubscriptionVisit, t: TFunction): CalendarEvent | null {
  const running = subscription.status === 'active' || subscription.status === 'past_due';
  if (visit.status !== 'planned' || !running) return null;
  const pro = visit.proName ?? subscription.proName;
  return {
    uid: `visit-${visit.id}@misk`,
    title: t('calendar.visit', { plan: subscription.planName }),
    startsAt: visit.startsAt,
    endsAt: visit.endsAt,
    location: place(subscription.address, subscription.postcode),
    description: lines(
      pro && t('calendar.pro', { name: pro }),
      subscription.tasks.length > 0 && t('calendar.tasks', { tasks: subscription.tasks.join(', ') }),
    ),
    url: pageUrl(`/my-plans/${encodeURIComponent(subscription.id)}`),
  };
}

/** A planned plan visit as an event for the pro. */
export function proVisitEvent(visit: ProVisit, t: TFunction): CalendarEvent | null {
  if (visit.status !== 'planned') return null;
  return {
    uid: `pro-visit-${visit.id}@misk`,
    title: t('calendar.visit', { plan: visit.planName }),
    startsAt: visit.startsAt,
    endsAt: visit.endsAt,
    location: place(visit.address, visit.postcode),
    description: lines(
      visit.customerName && t('calendar.customer', { name: visit.customerName }),
      visit.tasks.length > 0 && t('calendar.tasks', { tasks: visit.tasks.join(', ') }),
    ),
    url: pageUrl(`/pro/visits/${encodeURIComponent(visit.id)}`),
  };
}

/**
 * "Add to calendar" (D137): a calendar file for Apple Calendar, Outlook and most apps, and a Google Calendar link.
 * Shows nothing when `event` is null or its start has passed.
 */
export function AddToCalendar({ event, fileName }: { event: CalendarEvent | null; fileName: string }) {
  const { t } = useTranslation();
  const headingId = useId();
  const now = useNow(60_000);
  const usable = event ? calendarEvent(event, now) : null;
  if (!usable) return null;
  const links = { ics: icsHref(usable, new Date(now)), google: googleCalendarUrl(usable) };
  return (
    <section className="add-calendar stack-tight" aria-labelledby={headingId}>
      <h3 id={headingId} className="small b row gap8">
        <Icon name="calendar" /> {t('calendar.add')}
      </h3>
      <div className="row gap8 wrap">
        <a className="mini-btn" href={links.ics} download={icsFileName(fileName)}>
          {t('calendar.ics')}
        </a>
        <a
          className="mini-btn"
          href={links.google}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${t('calendar.google')} ${t('calendar.newTab')}`}
        >
          {t('calendar.google')}
        </a>
      </div>
    </section>
  );
}
