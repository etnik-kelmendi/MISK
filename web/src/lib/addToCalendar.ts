/**
 * "Add to calendar" for bookings and plan visits (D137): an iCalendar file (RFC 5545) that Apple Calendar, Outlook
 * and most calendar apps open, and a Google Calendar link. Both are made in the browser from what the page already
 * shows; nothing is sent to MISK. Times are written in UTC, so every calendar shows them in its own time zone.
 */

export interface CalendarEvent {
  /** Stable per booking or visit, so adding it again updates the event instead of adding a second one. */
  uid: string;
  title: string;
  /** ISO 8601 instants. */
  startsAt: string;
  endsAt: string;
  location: string;
  /** Plain text; lines are separated by "\n". */
  description: string;
  /** The page in MISK, absolute. */
  url: string;
}

const PRODUCT_ID = '-//MISK//Add to calendar//EN';
/** The reminder in the file; Google Calendar links cannot carry one and use the user's default. */
const REMINDER = '-PT1H';
const MAX_LINE_OCTETS = 75;

function validInstant(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The event, or null when it is not worth adding: times that cannot be read, an end that is not after the start, or
 * a start that has passed (the job is under way or over, so there is nothing left to plan).
 */
export function calendarEvent(event: CalendarEvent, now: number = Date.now()): CalendarEvent | null {
  const start = validInstant(event.startsAt);
  const end = validInstant(event.endsAt);
  if (!start || !end || end <= start || start.getTime() <= now) return null;
  return event;
}

/** "20261208T090000Z": an instant in UTC, the form both iCalendar and Google Calendar take. */
export function utcStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
}

/** TEXT value escaping (RFC 5545 3.3.11): backslash, semicolon, comma and line breaks. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

const encoder = new TextEncoder();

/**
 * Folds a content line to at most 75 octets per line (RFC 5545 3.1), continuing with CRLF and a space. Lines are cut
 * between characters, never inside a multi-byte one, so umlauts and "ë" survive.
 */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    // Continuation lines start with a space, which counts towards their 75 octets.
    const limit = parts.length === 0 ? MAX_LINE_OCTETS : MAX_LINE_OCTETS - 1;
    if (octets + size > limit) {
      parts.push(current);
      current = '';
      octets = 0;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/** The whole .ics file for one event, with CRLF line ends as the standard asks. */
export function buildIcs(event: CalendarEvent, now: Date = new Date()): string {
  const start = validInstant(event.startsAt);
  const end = validInstant(event.endsAt);
  if (!start || !end) throw new Error('A calendar event needs a valid start and end');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODUCT_ID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeText(event.uid)}`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(start)}`,
    `DTEND:${utcStamp(end)}`,
    `SUMMARY:${escapeText(event.title)}`,
    `LOCATION:${escapeText(event.location)}`,
    // The link is in the text too: Outlook and Google Calendar ignore URL when importing.
    `DESCRIPTION:${escapeText(`${event.description}\n${event.url}`)}`,
    `URL:${event.url}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(event.title)}`,
    `TRIGGER:${REMINDER}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

/** The file as a link target, so "Calendar file (.ics)" is an ordinary download link. */
export function icsHref(event: CalendarEvent, now: Date = new Date()): string {
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(buildIcs(event, now))}`;
}

/** A Google Calendar page with the event filled in, for the user to save to their own calendar. */
export function googleCalendarUrl(event: CalendarEvent): string {
  const start = validInstant(event.startsAt);
  const end = validInstant(event.endsAt);
  if (!start || !end) throw new Error('A calendar event needs a valid start and end');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${utcStamp(start)}/${utcStamp(end)}`,
    details: `${event.description}\n${event.url}`,
    location: event.location,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** "misk-B-1042.ics": only letters, digits and dashes, so every system accepts the name. */
export function icsFileName(name: string): string {
  const safe = name
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return `misk-${safe || 'event'}.ics`;
}

/** An absolute link to a page of the app, for the event's URL and description. */
export function pageUrl(path: string, origin: string = window.location.origin): string {
  return new URL(path, origin).toString();
}
