import { describe, expect, it } from 'vitest';
import {
  buildIcs,
  calendarEvent,
  escapeText,
  foldLine,
  googleCalendarUrl,
  icsFileName,
  icsHref,
  pageUrl,
  utcStamp,
  type CalendarEvent,
} from './addToCalendar';

/** D137: "Add to calendar" for bookings and plan visits, as an .ics file and a Google Calendar link. */

const NOW = new Date('2026-12-07T10:00:00.000Z');

const event: CalendarEvent = {
  uid: 'booking-b1@misk',
  title: 'MISK: Garden clean-up',
  // Berlin time in, UTC out: 09:00 in Berlin in winter is 08:00 UTC.
  startsAt: '2026-12-10T09:00:00+01:00',
  endsAt: '2026-12-10T11:00:00+01:00',
  location: '12 Linden Street, 10115',
  description: 'Booking B-1042\nPro: Daniel',
  url: 'https://app.misk.test/bookings/b1',
};

/** The content lines of a file, with folded lines joined again as a calendar app reads them. */
function unfold(ics: string): string[] {
  return ics.replace(/\r\n /g, '').split('\r\n');
}

describe('the event', () => {
  it('is offered for a start that is still ahead', () => {
    expect(calendarEvent(event, NOW.getTime())).toBe(event);
  });

  it('is not offered once it has started, or with times that make no sense', () => {
    expect(calendarEvent(event, new Date('2026-12-10T08:00:00.000Z').getTime())).toBeNull();
    expect(calendarEvent(event, new Date('2026-12-10T09:30:00.000Z').getTime())).toBeNull();
    expect(calendarEvent({ ...event, startsAt: 'soon' }, NOW.getTime())).toBeNull();
    expect(calendarEvent({ ...event, endsAt: event.startsAt }, NOW.getTime())).toBeNull();
    expect(calendarEvent({ ...event, endsAt: '2026-12-10T07:00:00.000Z' }, NOW.getTime())).toBeNull();
  });
});

describe('the .ics file', () => {
  it('writes times in UTC without separators', () => {
    expect(utcStamp(new Date('2026-12-10T09:00:00+01:00'))).toBe('20261210T080000Z');
  });

  it('escapes backslashes, semicolons, commas and line breaks', () => {
    expect(escapeText('a\\b; c, d\ne\r\nf')).toBe('a\\\\b\\; c\\, d\\ne\\nf');
  });

  it('has the event, the reminder and CRLF line ends', () => {
    const ics = buildIcs(event, NOW);
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
    const lines = unfold(ics);
    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines).toEqual(
      expect.arrayContaining([
        'VERSION:2.0',
        'METHOD:PUBLISH',
        'UID:booking-b1@misk',
        'DTSTAMP:20261207T100000Z',
        'DTSTART:20261210T080000Z',
        'DTEND:20261210T100000Z',
        'SUMMARY:MISK: Garden clean-up',
        'LOCATION:12 Linden Street\\, 10115',
        'DESCRIPTION:Booking B-1042\\nPro: Daniel\\nhttps://app.misk.test/bookings/b1',
        'URL:https://app.misk.test/bookings/b1',
        'TRIGGER:-PT1H',
        'END:VEVENT',
        'END:VCALENDAR',
      ]),
    );
    expect(lines.indexOf('BEGIN:VALARM')).toBeGreaterThan(lines.indexOf('BEGIN:VEVENT'));
    expect(lines.indexOf('END:VALARM')).toBeLessThan(lines.indexOf('END:VEVENT'));
  });

  it('keeps every line to 75 octets, never cutting a character in two', () => {
    const long = `DESCRIPTION:${'Rasen mähen, Hecke schneiden, Laub räumen; Kjo vizitë është e planifikuar. '.repeat(4)}`;
    const folded = foldLine(long);
    const encoder = new TextEncoder();
    for (const line of folded.split('\r\n')) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
      expect(line).not.toContain('�');
    }
    expect(
      folded
        .split('\r\n')
        .slice(1)
        .every((line) => line.startsWith(' ')),
    ).toBe(true);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
    expect(foldLine('SHORT:line')).toBe('SHORT:line');
  });

  it('refuses an event whose times cannot be read', () => {
    expect(() => buildIcs({ ...event, endsAt: 'later' }, NOW)).toThrow('valid start and end');
  });

  it('is a download link holding the whole file', () => {
    const href = icsHref(event, NOW);
    expect(href.startsWith('data:text/calendar;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(href.slice(href.indexOf(',') + 1))).toBe(buildIcs(event, NOW));
  });

  it('is named after the booking with only safe characters', () => {
    expect(icsFileName('B-1042')).toBe('misk-B-1042.ics');
    expect(icsFileName('visit 2026/12/10')).toBe('misk-visit-2026-12-10.ics');
    expect(icsFileName('ë?')).toBe('misk-event.ics');
  });
});

describe('the Google Calendar link', () => {
  it('fills in the title, UTC times, details with the link back, and the place', () => {
    const url = new URL(googleCalendarUrl(event));
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe('MISK: Garden clean-up');
    expect(url.searchParams.get('dates')).toBe('20261210T080000Z/20261210T100000Z');
    expect(url.searchParams.get('details')).toBe('Booking B-1042\nPro: Daniel\nhttps://app.misk.test/bookings/b1');
    expect(url.searchParams.get('location')).toBe('12 Linden Street, 10115');
  });
});

describe('the link back to MISK', () => {
  it('is absolute, on the site the user is on', () => {
    expect(pageUrl('/bookings/b1', 'https://app.misk.test')).toBe('https://app.misk.test/bookings/b1');
    expect(pageUrl('/my-plans/sub-1')).toBe(`${window.location.origin}/my-plans/sub-1`);
  });
});
