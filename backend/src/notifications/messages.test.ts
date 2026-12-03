import { buildDictionary } from '../i18n/content.js';
import { LANGUAGES } from '../i18n/language.js';
import { bookingWhen, calendarDate, calendarDay, documentName, formatSlot, formatTime, Message, messages, term } from './messages.js';

const TZ = 'Europe/Berlin';
const friday = new Date('2026-11-06T09:00:00Z');

/** English dates exactly as the messages wrote them before D131, whatever the ICU version of Node writes. */
const englishSlot = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}).format(friday);
const englishDay = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(date);

describe('messages (D131)', () => {
  it('writes English exactly as text messages and emails always read', () => {
    expect(messages.jobOffer('Lawn mowing', formatSlot(friday, TZ), 3731).text()).toBe(
      `MISK: new job, Lawn mowing on ${englishSlot}. You earn €37.31. Open the app within 15 minutes to accept.`,
    );
    expect(String(messages.payoutSent(3500, 'Lawn mowing', calendarDay('2026-11-13')))).toBe(
      `MISK: we sent you €35 for Lawn mowing. It reaches your bank with the payout on ${englishDay(new Date('2026-11-13T12:00:00Z'), 'UTC')}.`,
    );
    expect(messages.bookingConfirmed('Planting', bookingWhen({ starts_at: friday, flexible_window: 'morning', time_confirmed_at: null }, TZ)).text()).toBe(
      `MISK: your Planting on ${englishDay(friday, TZ)} (morning) is booked. We are finding your pro now.`,
    );
    expect(messages.documentsExpired([documentName('id'), documentName('insurance')]).text()).toBe(
      'MISK: your ID card or passport and liability insurance ran out, so you get no new jobs for now. Upload the new one in the app and we check it quickly.',
    );
    expect(messages.applicationRejected(calendarDate('2026-12-05')).text()).toContain('apply again from 5 Dec 2026.');
    expect(messages.proOnTheWay(term('person.yourPro')).text()).toBe('MISK: Your pro is on the way to you.');
    expect(messages.tradeDeclined('Painting', 'No certificate!').text()).toBe(
      'MISK could not add Painting to your trades: No certificate. Questions? Contact pro support in the app.',
    );
    // Written into a longer English text, a moment reads as before.
    expect(`Revisit arranged for ${formatSlot(friday, TZ)}.`).toBe(`Revisit arranged for ${englishSlot}.`);
  });

  it('writes German and Albanian with their own dates, amounts, words and catalogue names', () => {
    const dictionary = buildDictionary([{ name: 'Lawn mowing', description: null, addon_name: null, tr: { name: 'Rasenmähen' } }], 'de');
    const german = messages.jobOffer('Lawn mowing', formatSlot(friday, TZ), 3731).text('de', dictionary);
    expect(german).toMatch(/^MISK: neuer Auftrag, Rasenmähen am Fr\.?,? 6\. Nov\.?,? 10:00\. Du verdienst 37,31\s€\./);
    expect(messages.proOnTheWay(term('person.yourPro')).text('de')).toBe('MISK: Dein Profi ist auf dem Weg zu dir.');
    expect(messages.documentReminder(documentName('insurance')).text('sq')).toContain('sigurimi i përgjegjësisë');
    expect(messages.proRunningLate('Daniel', 20, formatTime(friday, TZ)).text('sq')).toContain('në 10:00');
    expect(messages.flexibleJobOffer('Planting', formatSlot(friday, TZ), 'afternoon', 500).text('de')).toContain('(nachmittags)');
  });

  it('never looks up what people wrote themselves as catalogue content', () => {
    const dictionary = buildDictionary([{ name: 'Lawn mowing', description: null, addon_name: null, tr: { name: 'Rasenmähen' } }], 'de');
    expect(messages.chatMessage('Sara', 'Lawn mowing', 'Lawn mowing').text('de', dictionary)).toBe('MISK: Sara zu Rasenmähen: Lawn mowing');
    expect(messages.fromTeam('Lawn mowing').text('de', dictionary)).toBe('MISK team: Lawn mowing');
  });

  it('keeps a message as its key and values, and shows the kept message the same in every language', () => {
    const message = messages.planPausedForPro(term('person.yourCustomer'), 'Lawn care', formatSlot(friday, TZ), calendarDay('2026-11-20'), [
      formatSlot(friday, TZ),
    ]);
    const kept = Message.fromRecord(JSON.parse(JSON.stringify(message.toRecord())));
    expect(kept).not.toBeNull();
    for (const language of LANGUAGES) expect(kept?.text(language)).toBe(message.text(language));
    // A row this version cannot read shows its English text instead.
    expect(Message.fromRecord({ key: 'noSuchMessage', args: [] })).toBeNull();
    expect(Message.fromRecord({ key: 'jobOffer', args: [{ $when: { at: 'never', tz: TZ, style: 'slot' } }] })).toBeNull();
    expect(Message.fromRecord('jobOffer')).toBeNull();
  });
});
