import type { ContentDictionary } from '../i18n/content.js';
import { SOURCE_LANGUAGE, type Language } from '../i18n/language.js';

/**
 * The messages MISK sends: text messages, emails, push and the inbox in the app. Kept short: one SMS segment holds 160
 * characters.
 *
 * Each message is a key and its values, and is written out in a language only when it is shown (D131): text messages and
 * emails in English (D110), push in the person's account language, and the inbox in the language the app is in when it
 * is read. Times are kept as moments (When) and names of documents or "your pro" as terms (Term), so they too are written
 * in that language; trade, service and plan names are looked up in the catalogue's translations.
 */

const LOCALES: Record<Language, string> = { en: 'en-GB', de: 'de-DE', sq: 'sq-AL' };

/** Some locales put a narrow no-break space in amounts and times; a plain no-break space reads the same everywhere. */
const plainSpaces = (text: string) => text.replace(/\u202f/g, '\u00a0');

type WhenStyle = 'slot' | 'day' | 'time' | 'date';

const WHEN_FORMATS: Record<WhenStyle, Intl.DateTimeFormatOptions> = {
  // "Fri 6 Nov, 10:00"
  slot: { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  // "Fri 6 Nov"
  day: { weekday: 'short', day: 'numeric', month: 'short' },
  // "10:35"
  time: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  // "5 Dec 2026"
  date: { day: 'numeric', month: 'short', year: 'numeric' },
};

/** The part of the day a flexible job happens in (D70), as each language says it. */
const WINDOW_TEXT: Record<Language, Record<string, string>> = {
  en: { morning: 'morning', afternoon: 'afternoon', any: 'any time' },
  de: { morning: 'vormittags', afternoon: 'nachmittags', any: 'jederzeit' },
  sq: { morning: 'paradite', afternoon: 'pasdite', any: 'në çdo orë' },
};

/** A moment a message names, written in the reader's language, in the market's time zone. */
export class When {
  constructor(
    readonly at: Date,
    readonly timezone: string,
    readonly style: WhenStyle,
    /** A flexible job's part of the day, said after the day (D70). */
    readonly window: string | null = null,
  ) {}

  in(language: Language): string {
    const text = plainSpaces(
      new Intl.DateTimeFormat(LOCALES[language], { timeZone: this.timezone, ...WHEN_FORMATS[this.style] }).format(this.at),
    );
    return this.window ? `${text} (${WINDOW_TEXT[language][this.window] ?? this.window})` : text;
  }

  /** English, so a moment written into a longer English text reads as before. */
  toString(): string {
    return this.in(SOURCE_LANGUAGE);
  }

  toJSON(): string {
    return this.toString();
  }
}

/** A day and time, e.g. "Fri 6 Nov, 10:00" in English. */
export const formatSlot = (date: Date, timezone: string) => new When(date, timezone, 'slot');
/** A local time of day, e.g. "10:35". */
export const formatTime = (date: Date, timezone: string) => new When(date, timezone, 'time');
/** A local day, e.g. "Fri 6 Nov", for flexible jobs whose time is not fixed yet (D70). */
export const formatDay = (date: Date, timezone: string) => new When(date, timezone, 'day');
/** A calendar day such as "2026-11-13" as a weekday, e.g. "Fri 13 Nov". */
export const calendarDay = (day: string) => new When(new Date(`${day}T12:00:00Z`), 'UTC', 'day');
/** A calendar day such as "2026-12-05" with its year, e.g. "5 Dec 2026". */
export const calendarDate = (day: string) => new When(new Date(`${day}T12:00:00Z`), 'UTC', 'date');
/** A flexible job's day and part of the day, e.g. "Fri 6 Nov (morning)" (D70). */
export const flexibleWhen = (date: Date, timezone: string, window: string) => new When(date, timezone, 'day', window);

/** When a booking happens, as messages say it: the day and window while a flexible job waits for its time (D70). */
export function bookingWhen(
  booking: { starts_at: Date; flexible_window?: string | null; time_confirmed_at?: Date | null },
  timezone: string,
): When {
  return booking.flexible_window && !booking.time_confirmed_at
    ? flexibleWhen(booking.starts_at, timezone, booking.flexible_window)
    : formatSlot(booking.starts_at, timezone);
}

/** Words a message uses for something it does not name itself, in each language. */
const TERMS = {
  'document.id': { en: 'ID card or passport', de: 'Personalausweis oder Reisepass', sq: 'letërnjoftimi ose pasaporta' },
  'document.certificate': { en: 'trade certificate', de: 'Gewerbezertifikat', sq: 'certifikata profesionale' },
  'document.insurance': { en: 'liability insurance', de: 'Haftpflichtversicherung', sq: 'sigurimi i përgjegjësisë' },
  'document.background': { en: 'background check', de: 'Hintergrundprüfung', sq: 'kontrolli i së kaluarës' },
  // A person whose first name is not known, at the start of a sentence and inside one.
  'person.yourPro': { en: 'Your pro', de: 'Dein Profi', sq: 'Profesionisti yt' },
  'person.yourProInText': { en: 'your pro', de: 'dein Profi', sq: 'profesionisti yt' },
  'person.yourCustomer': { en: 'Your customer', de: 'Dein Kunde', sq: 'Klienti yt' },
  'person.anotherPro': { en: 'Another pro', de: 'Ein anderer Profi', sq: 'Një profesionist tjetër' },
  'person.newPro': { en: 'A new pro', de: 'Ein neuer Profi', sq: 'Një profesionist i ri' },
} as const satisfies Record<string, Record<Language, string>>;
export type TermKey = keyof typeof TERMS;

/** A word a message uses, written in the reader's language. */
export class Term {
  constructor(readonly key: TermKey) {}

  in(language: Language): string {
    return TERMS[this.key][language];
  }

  toString(): string {
    return this.in(SOURCE_LANGUAGE);
  }

  toJSON(): string {
    return this.toString();
  }
}

export const term = (key: TermKey) => new Term(key);
/** A pro's document by its kind, e.g. "liability insurance". */
export const documentName = (kind: 'id' | 'certificate' | 'insurance' | 'background') => term(`document.${kind}`);

export function formatEuro(cents: number): string {
  return `€${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** An amount as each language writes it; English as it always was ("€35", "€35.50"). */
function euroIn(language: Language): (cents: number) => string {
  if (language === SOURCE_LANGUAGE) return formatEuro;
  return (cents) =>
    plainSpaces(
      new Intl.NumberFormat(LOCALES[language], {
        style: 'currency',
        currency: 'EUR',
        minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
      }).format(cents / 100),
    );
}

/** A reply in the support chat is shown this far in the text message; the rest is in the app (D115). */
const SUPPORT_REPLY_EXCERPT = 240;

/** The beginning of a text; never cuts a character such as an emoji in half. */
function excerpt(text: string, length: number): string {
  const characters = [...text];
  return characters.length <= length ? text : `${characters.slice(0, length - 1).join('')}…`;
}

const declineNote = (note: string | null) => (note ? `: ${note.replace(/[.!?]+$/, '')}.` : '.');

// ---------- Account notices (D87), in the inbox and push in the reader's language (D132) ----------

/** How the MISK team can be reached, joined with each language's "or"; null when the team set no contact. */
const contactLine = (email: string | null, phone: string | null, or: string): string | null =>
  [email, phone].filter((way): way is string => Boolean(way)).join(` ${or} `) || null;

/** What a suspension cancelled, as each language says it; null when it cancelled nothing. */
interface EndedWorkWords {
  bookings: (count: number) => string;
  plans: (count: number) => string;
  and: string;
  released: string;
  handedOver: string;
}

const ENDED_WORK: Record<Language, EndedWorkWords> = {
  en: {
    bookings: (n) => `${n} ${n === 1 ? 'upcoming booking was' : 'upcoming bookings were'} cancelled`,
    plans: (n) => `${n} ${n === 1 ? 'plan has' : 'plans have'} ended`,
    and: 'and',
    released: 'any money held on your card is released.',
    handedOver: 'Your upcoming jobs go to other pros.',
  },
  de: {
    bookings: (n) => `${n} ${n === 1 ? 'bevorstehende Buchung wurde' : 'bevorstehende Buchungen wurden'} storniert`,
    plans: (n) => `${n} ${n === 1 ? 'Plan wurde' : 'Pläne wurden'} beendet`,
    and: 'und',
    released: 'auf deiner Karte reserviertes Geld wird freigegeben.',
    handedOver: 'Deine bevorstehenden Aufträge gehen an andere Profis.',
  },
  sq: {
    bookings: (n) => (n === 1 ? `${n} rezervim i ardhshëm u anulua` : `${n} rezervime të ardhshme u anuluan`),
    plans: (n) => (n === 1 ? `${n} plan përfundoi` : `${n} plane përfunduan`),
    and: 'dhe',
    released: 'çdo shumë e bllokuar në kartën tënde lirohet.',
    handedOver: 'Punët e tua të ardhshme u kalojnë profesionistëve të tjerë.',
  },
};

/** "2 upcoming bookings were cancelled and 1 plan has ended; any money held on your card is released." */
export function endedWorkText(language: Language, bookings: number, plans: number, handedOver: boolean): string | null {
  const words = ENDED_WORK[language];
  const parts: string[] = [];
  if (bookings > 0) parts.push(words.bookings(bookings));
  if (plans > 0) parts.push(words.plans(plans));
  const sentences: string[] = [];
  if (parts.length) {
    const joined = parts.join(` ${words.and} `);
    sentences.push(`${joined.charAt(0).toUpperCase()}${joined.slice(1)}; ${words.released}`);
  }
  if (handedOver) sentences.push(words.handedOver);
  return sentences.length ? sentences.join(' ') : null;
}

/** "Questions? Contact the MISK team at help@misk.app or +4930123456." */
export function contactText(language: Language, email: string | null, phone: string | null): string {
  if (language === 'de') {
    const line = contactLine(email, phone, 'oder');
    return line ? `Fragen? Wende dich an das MISK-Team: ${line}.` : 'Fragen? Bitte wende dich an das MISK-Team.';
  }
  if (language === 'sq') {
    const line = contactLine(email, phone, 'ose');
    return line ? `Pyetje? Kontakto ekipin e MISK në ${line}.` : 'Pyetje? Kontakto ekipin e MISK.';
  }
  const line = contactLine(email, phone, 'or');
  return line ? `Questions? Contact the MISK team at ${line}.` : 'Questions? Please contact the MISK team.';
}

/** The English sentence about a phone number change, as the notice's email says it too. */
export function phoneChangeText(change: string, masked: string): string {
  return change === 'phone_removed'
    ? 'The phone number was removed from your MISK account. You sign in with your email and password, and we no longer text you.'
    : change === 'phone_added'
      ? `The phone number ending ${masked} was added to your MISK account. You can now also sign in with it, and we text you about your bookings.`
      : `The phone number of your MISK account was changed to the one ending ${masked}. You now sign in with it, and we text you there.`;
}

/** The English sentence about an email change that is waiting for its confirmation (D97). */
export const emailStartedText = (hadEmail: boolean, masked: string) =>
  hadEmail
    ? `Your MISK email is being changed to ${masked}. The change applies once the new address is confirmed.`
    : `The email ${masked} is being added to your MISK account. It is added once the address is confirmed.`;

/** The English sentence about an email change that applies now (D97). */
export const emailChangedText = (hadEmail: boolean, masked: string) =>
  hadEmail
    ? `The email of your MISK account is now ${masked}. From now on you log in and get our emails there, not at this address.`
    : `The email ${masked} is now on your MISK account. You can log in with it, and we send our emails there.`;

const enIn = (line: string | null) => (line ? ` at ${line}` : '');
const deIn = (line: string | null) => (line ? `: ${line}` : '');
const sqIn = (line: string | null) => (line ? ` në ${line}` : '');

const euro = euroIn('en');
const en = {
  // Choose time (D70).
  flexibleJobOffer: (service: string, day: string, window: string, earnCents: number) =>
    `MISK: new flexible job, ${service} on ${day} (${WINDOW_TEXT.en[window] ?? window}), you pick the time. You earn ${euro(earnCents)}. Open the app within 15 minutes to accept.`,
  holdRenewFailed: (service: string, when: string) =>
    `MISK: your bank did not renew the payment reservation for ${service} on ${when}. Our team will contact you.`,
  timeHeld: (service: string, when: string, until: string) =>
    `MISK: ${service} on ${when} is free. We hold it for you until ${until}. Book it in the app.`,
  signInCode: (code: string) => `${code} is your MISK code. It works for 10 minutes. Never share it.`,
  jobOffer: (service: string, when: string, earnCents: number) =>
    `MISK: new job, ${service} on ${when}. You earn ${euro(earnCents)}. Open the app within 15 minutes to accept.`,
  assignedByTeam: (service: string, when: string) => `MISK: the team gave you a job, ${service} on ${when}. See the app for details.`,
  bookingConfirmed: (service: string, when: string) => `MISK: your ${service} on ${when} is booked. We are finding your pro now.`,
  proAssigned: (service: string, when: string, proName: string) => `MISK: ${proName} will do your ${service} on ${when}.`,
  proOnTheWay: (proName: string) => `MISK: ${proName} is on the way to you.`,
  bookingReminder: (service: string, when: string) =>
    `MISK: reminder, your ${service} is tomorrow, ${when}. Please make sure your pro can get in.`,
  ratingRequest: (proName: string) => `MISK: how did ${proName} do? Rate the job in the app; it takes 10 seconds.`,
  payoutSent: (amountCents: number, service: string, bankDay: string) =>
    `MISK: we sent you ${euro(amountCents)} for ${service}. It reaches your bank with the payout on ${bankDay}.`,
  waitlistOpen: (postcode: string) => `MISK: good news, MISK now serves ${postcode}. Open the app to book a pro.`,
  lateCancelCharged: (service: string, priceCents: number) =>
    `MISK: your ${service} was cancelled less than 24 hours before, so ${euro(priceCents)} was charged.`,
  lateCancelForPro: (service: string, earnCents: number) =>
    `MISK: the customer cancelled the ${service} job late. You still earn ${euro(earnCents)}.`,
  // D140: the friend a customer invited had their first booking charged.
  referralRewarded: (friend: string, creditCents: number) =>
    `MISK: ${friend || 'Your friend'} had their first job done. ${euro(creditCents)} credit is now yours and comes off your next booking.`,
  // D142: a gift card the customer bought is paid and works; or the team refunded it.
  giftCardReady: (code: string, trade: string, amountCents: number) =>
    `MISK: your gift card ${code} for ${trade} (${euro(amountCents)}) is ready. Find it in Profile, Gift cards.`,
  giftCardRefunded: (code: string, amountCents: number) =>
    `MISK: your gift card ${code} was cancelled and ${euro(amountCents)} refunded to your card.`,
  jobCompleted: (service: string) =>
    `MISK: your ${service} is done. We charge your card in 24 hours. Something wrong? Report it in the app before then.`,
  extraRequested: (description: string, priceCents: number) =>
    `MISK: your pro asks to add "${description}" for ${euro(priceCents)}. Approve or decline in the app.`,
  bookingCancelled: (service: string, when: string) =>
    `MISK: your ${service} on ${when} was cancelled. Any money held on your card is released.`,
  // The team's note goes to the customer only when the admin chose to send it (D63).
  bookingCancelledWithNote: (service: string, when: string, note: string) =>
    `MISK: your ${service} on ${when} was cancelled. Note from the MISK team: ${note} Any money held on your card is released.`,
  bookingCancelledForPro: (service: string, when: string) => `MISK: the ${service} job on ${when} was cancelled.`,
  bookingRescheduled: (service: string, when: string) => `MISK: your ${service} has moved to ${when}.`,
  jobRescheduled: (service: string, when: string) => `MISK: the ${service} job has moved to ${when}. See the app.`,
  bookingUnassigned: (service: string, when: string) =>
    `MISK: we have not found a pro for your ${service} on ${when} yet. Our team is on it and will contact you.`,
  applicationApproved: () => 'MISK: you are approved! Set up payouts in the app to start getting jobs.',
  // The pro's application, one message per change of its status (D93).
  applicationSent: () =>
    'MISK: we got your application. We check your documents and run the background check, usually within 48 hours. You get a message with each step.',
  applicationResumed: () => 'MISK: thanks, we got what we asked for. The review of your application carries on where it stopped.',
  applicationDocumentsChecked: () => 'MISK: your documents are checked. Next is the background check.',
  applicationBackgroundDone: () => 'MISK: your background check is back. The MISK team now decides on your application.',
  applicationRejected: (reapplyOn: string) =>
    `MISK: we could not approve your application this time. See the app for the reason. You can apply again from ${reapplyOn}.`,
  backgroundConsentReminder: () => 'MISK: please agree to the background check in the app, so we can finish your application.',
  // The Users page (D65): one account, whether customer, pro or both. The app recognises the "MISK team:" start (D87).
  fromTeam: (text: string) => `MISK team: ${text}`,
  // A reply in the support chat (D115): its beginning, or as much as a text holds (`full`) to someone who cannot open the app.
  supportReply: (text: string, full: boolean) => `MISK: our support team replied: ${full ? text : excerpt(text, SUPPORT_REPLY_EXCERPT)}`,
  supportFile: () => 'MISK: our support team sent you a file. Open the app to see it.',
  // What the team did about a reported issue (D126), told to the person who reported it; each app words it in its own
  // language in the conversation, this is the text and push.
  issueRefunded: (number: string, amountCents: number, charged: boolean) =>
    charged
      ? `MISK: we refunded ${euro(amountCents)} for ${number}. It reaches your card in a few days.`
      : `MISK: we refunded ${euro(amountCents)} for ${number}: that much less is taken from your card.`,
  // D153: the team added a discount to a booking; the money was already taken (refunded) or is still held (taken less).
  bookingDiscounted: (number: string, amountCents: number, refunded: boolean) =>
    refunded
      ? `MISK: we gave you a discount of ${euro(amountCents)} on ${number}. It goes back to your card in a few days.`
      : `MISK: we gave you a discount of ${euro(amountCents)} on ${number}: that much less is taken from your card.`,
  issueRevisit: (number: string, when: string) => `MISK: a free revisit for ${number} is arranged on ${when}. See the app.`,
  issueResolved: (number: string) => `MISK: we marked the issue with ${number} as resolved. Reply in the app if something is still wrong.`,
  issueReopened: (number: string) => `MISK: we reopened the issue with ${number} and are looking into it again.`,
  revisitForPro: (service: string, address: string, when: string) =>
    `MISK: please go back to the ${service} job at ${address} on ${when} to put it right. The customer is not charged again.`,
  // Notices about the account itself (suspended, active again, closed) are in account-notices.ts (D87).
  planEndedByTeam: (plan: string) => `MISK: the ${plan} plan has ended. Its visits are taken off your week.`,
  accountSuspended: () => 'MISK: your pro account is suspended, so you get no new jobs. Please contact the MISK team.',
  accountReinstated: () => 'MISK: your pro account is active again. New jobs will reach you as before.',
  reinstatedNeedsDocuments: () =>
    'MISK: your pro account is no longer suspended. A document ran out meanwhile: upload the new one in the app to get jobs again.',
  infoRequested: (message: string) => `MISK: we need more for your application: ${message} Please update it in the app.`,
  documentRejected: (document: string, note: string) => `MISK: please upload a new copy of your ${document}. ${note}`,
  documentReminder: (document: string) => `MISK: please upload your ${document} in the app, so you keep getting jobs.`,
  documentsExpired: (documents: readonly string[]) =>
    `MISK: your ${documents.join(' and ')} ran out, so you get no new jobs for now. Upload the new one in the app and we check it quickly.`,
  // The reminder before a document runs out (D59, D100).
  documentExpiring: (document: string, day: string) =>
    `MISK: your ${document} runs out on ${day}. Please upload the new one in the app before then. ` +
    'Once it has run out, you get no new jobs until the new one is accepted.',
  backToActive: () => 'MISK: your documents are checked. You get new jobs again.',
  jobsPaused: () => 'MISK: the team has paused new jobs for you for now. Your booked jobs stay. We will contact you.',
  jobsResumed: () => 'MISK: new jobs are switched on again for you.',
  coachingCall: (when: string) => `MISK: we booked a short call with you on ${when} to help with your jobs. We will phone you then.`,
  setOfflineAfterMissedOffers: (missed: number) =>
    `MISK: you missed ${missed} job offers in a row, so you are now offline and get no new offers. Go online in the app when you are ready.`,
  // A trade a pro added later, once the team checked it (D100).
  tradeApproved: (trade: string) => `MISK: ${trade} is now one of your trades. You get job offers in it from now on.`,
  tradeDeclined: (trade: string, note: string | null) =>
    `MISK could not add ${trade} to your trades${declineNote(note)} Questions? Contact pro support in the app.`,
  // A new message in the chat of a job (D67) or a plan (D125).
  chatMessage: (who: string, about: string, body: string) => `MISK: ${who} about ${about}: ${body}`,
  chatPhoto: (who: string, about: string) => `MISK: ${who} sent a photo about ${about}.`,
  proCancelledJob: (service: string, when: string, proName: string) =>
    `MISK: ${proName} can no longer do your ${service} on ${when}. We are finding you another pro now; you do not need to do anything.`,
  proWaitingAtDoor: (proName: string, service: string, address: string) =>
    `MISK: ${proName} is at ${address} for your ${service} but cannot get in. Please reply in the chat in the MISK app.`,
  proReplaced: (service: string, when: string) =>
    `MISK: your pro can no longer do your ${service} on ${when}. We are finding you another pro now.`,
  planProReplaced: (plan: string, proName: string) => `MISK: ${proName} is your new regular pro for ${plan}.`,
  planProMissing: (plan: string) => `MISK: your regular pro for ${plan} has changed. We are finding a new one and will contact you.`,
  newRegularCustomer: (plan: string) => `MISK: you are the new regular pro for a ${plan} customer. See My week.`,
  // Moving one plan visit within its week (D77).
  visitMoveRequested: (customer: string, plan: string, from: string, to: string) =>
    `MISK: ${customer} asks to move the ${plan} visit from ${from} to ${to}. Accept or decline in the app.`,
  visitMoveAccepted: (pro: string, plan: string, to: string) => `MISK: ${pro} confirmed. Your ${plan} visit moves to ${to}.`,
  visitMoveDeclined: (pro: string, plan: string, to: string, from: string) =>
    `MISK: ${pro} cannot come on ${to}. Your ${plan} visit stays at ${from}.`,
  visitMoveExpired: (pro: string, plan: string, from: string) =>
    `MISK: ${pro} did not confirm the new time in time. Your ${plan} visit stays at ${from}.`,
  visitMoveWithdrawn: (customer: string, plan: string, from: string) =>
    `MISK: ${customer} withdrew the request to move the ${plan} visit. It stays at ${from}.`,
  // A plan visit on the pro's day off or holiday (D99): moved by the pro, or done by a stand-in.
  visitMovedByPro: (pro: string, plan: string, from: string, to: string) =>
    `MISK: ${pro} is off on ${from}. Your ${plan} visit moves to ${to}, at the same time. Need another day? Move it in the app.`,
  visitStandIn: (pro: string, standIn: string, plan: string, when: string) =>
    `MISK: ${pro} is off on ${when}. ${standIn}, a verified MISK pro, does your ${plan} visit then. ${pro} is back for the next one.`,
  standInFound: (standIn: string, plan: string, when: string) =>
    `MISK: ${standIn} stands in for you at the ${plan} visit on ${when}. You are not expected then.`,
  standInVisit: (plan: string, when: string, address: string) =>
    `MISK: you have a new ${plan} plan visit on ${when} at ${address}, standing in for another pro. See My week.`,
  // Skipping one plan visit (D90): the pro is not expected then, and is told when the customer wants it back.
  visitSkipped: (customer: string, plan: string, when: string) =>
    `MISK: ${customer} skipped the ${plan} visit on ${when}. You are not expected then.`,
  visitUnskipped: (customer: string, plan: string, when: string) =>
    `MISK: ${customer} wants the ${plan} visit on ${when} after all. It is back in your plan.`,
  // Pausing a plan (D78).
  planPaused: (plan: string, from: string, to: string, creditCents: number) =>
    creditCents > 0
      ? `MISK: your ${plan} is paused from ${from} to ${to}. ${euro(creditCents)} is credited to your next bill.`
      : `MISK: your ${plan} is paused from ${from} to ${to}. No visits fall in this time, so nothing is credited.`,
  planPausedForPro: (customer: string, plan: string, from: string, to: string, visits: readonly string[]) =>
    visits.length > 0
      ? `MISK: ${customer} paused the ${plan} plan from ${from} to ${to}. These visits are called off: ${visits.join('; ')}.`
      : `MISK: ${customer} paused the ${plan} plan from ${from} to ${to}. No visits are planned for you in this time.`,
  planPauseCalledOff: (plan: string, reversedCents: number, notBack: readonly string[]) =>
    [
      `MISK: the pause of your ${plan} is called off.`,
      notBack.length === 0
        ? 'All visits take place as planned.'
        : `Your pro is not free on ${notBack.join('; ')}, so ${notBack.length === 1 ? 'this visit stays' : 'these visits stay'} cancelled and credited.`,
      reversedCents > 0 ? `${euro(reversedCents)} of the credit is taken back for the visits that take place.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  planPauseCalledOffForPro: (customer: string, plan: string, visits: readonly string[]) =>
    `MISK: ${customer} called off the pause of the ${plan} plan. These visits are back: ${visits.join('; ')}.`,
  // The first month of a plan billed from its first visit day (D91) was not paid: its visits wait for the payment.
  planFirstPaymentFailed: (plan: string) =>
    `MISK: the first monthly payment for your ${plan} has not gone through, so your visits are on hold until it does. Please check your card in the app.`,
  // The Job page keeps its promises (D94).
  proRunningLate: (proName: string, minutes: number, arrival: string) =>
    `MISK: sorry, ${proName} is running about ${minutes} minutes late and now expects to arrive at ${arrival}. Follow them live in the app.`,
  supportAlert: (number: string, reason: string, address: string, urgent: boolean) =>
    `${urgent ? 'URGENT ' : ''}MISK support: the pro on ${number} at ${address} reports "${reason}". ${
      urgent ? 'Call the pro now.' : 'See Bookings, Needs action.'
    }`,
  noShowCustomer: (service: string, when: string, chargedCents: number) =>
    `MISK: your pro waited for you for your ${service} on ${when} but could not get in, so the job is cancelled. A call-out fee of ${euro(chargedCents)} is charged and the rest of the held money released.`,
  noShowPro: (service: string, earnCents: number) =>
    `MISK: the ${service} job is closed as a customer no-show. You get ${euro(earnCents)} with your next payout.`,
  waitingCharged: (service: string, minutes: number, cents: number) =>
    `MISK: your pro waited ${minutes} minutes to get in for your ${service}. As your booking terms say, this waiting time (${euro(cents)}) is added to the job.`,
  // Account notices (D87): the short text of SMS, push and the inbox; the longer email is in account-notices.ts.
  accountNoticeSuspended: (
    bookings: number,
    plans: number,
    handedOver: boolean,
    note: string | null,
    email: string | null,
    phone: string | null,
  ) =>
    [
      'MISK: your account is suspended, so you cannot sign in for now.',
      endedWorkText('en', bookings, plans, handedOver),
      note ? `Message from the MISK team: ${note}` : null,
      contactText('en', email, phone),
    ]
      .filter(Boolean)
      .join(' '),
  accountNoticeReinstated: () => 'MISK: your account is active again. You can sign in as before.',
  accountNoticeClosed: (email: string | null, phone: string | null) =>
    `MISK: your account has been closed by the MISK team. Upcoming bookings and plans are cancelled and any held money released. ${contactText('en', email, phone)}`,
  accountNoticeSelfClosed: (email: string | null, phone: string | null) =>
    `MISK: your account is deleted, as you asked. Thank you for using MISK. ${contactText('en', email, phone)}`,
  accountNoticePhone: (change: string, masked: string, email: string | null, phone: string | null) => {
    const what = phoneChangeText(change, masked);
    return `MISK: ${what.charAt(0).toLowerCase()}${what.slice(1)} If this was not you, contact the MISK team${enIn(contactLine(email, phone, 'or'))} at once.`;
  },
  accountNoticeEmailStarted: (hadEmail: boolean, masked: string, email: string | null, phone: string | null) =>
    `MISK: ${emailStartedText(hadEmail, masked)} If this wasn't you, contact support${enIn(contactLine(email, phone, 'or'))} at once.`,
  accountNoticeEmailChanged: (hadEmail: boolean, masked: string, email: string | null, phone: string | null) =>
    `MISK: ${emailChangedText(hadEmail, masked)} If this wasn't you, contact support${enIn(contactLine(email, phone, 'or'))} at once.`,
};

type Templates = typeof en;
export type MessageKey = keyof Templates;

const deEuro = euroIn('de');
const de: Templates = {
  flexibleJobOffer: (service, day, window, earnCents) =>
    `MISK: neuer flexibler Auftrag, ${service} am ${day} (${WINDOW_TEXT.de[window] ?? window}), du wählst die Uhrzeit. Du verdienst ${deEuro(earnCents)}. Öffne die App innerhalb von 15 Minuten, um ihn anzunehmen.`,
  holdRenewFailed: (service, when) =>
    `MISK: deine Bank hat die Zahlungsreservierung für ${service} am ${when} nicht verlängert. Unser Team meldet sich bei dir.`,
  timeHeld: (service, when, until) =>
    `MISK: ${service} am ${when} ist frei. Wir halten den Termin bis ${until} für dich. Buche ihn in der App.`,
  signInCode: (code) => `${code} ist dein MISK-Code. Er gilt 10 Minuten. Gib ihn niemals weiter.`,
  jobOffer: (service, when, earnCents) =>
    `MISK: neuer Auftrag, ${service} am ${when}. Du verdienst ${deEuro(earnCents)}. Öffne die App innerhalb von 15 Minuten, um ihn anzunehmen.`,
  assignedByTeam: (service, when) => `MISK: das Team hat dir einen Auftrag gegeben, ${service} am ${when}. Details findest du in der App.`,
  bookingConfirmed: (service, when) => `MISK: deine Buchung ${service} am ${when} ist bestätigt. Wir suchen jetzt deinen Profi.`,
  proAssigned: (service, when, proName) => `MISK: ${proName} übernimmt deine Buchung ${service} am ${when}.`,
  proOnTheWay: (proName) => `MISK: ${proName} ist auf dem Weg zu dir.`,
  bookingReminder: (service, when) =>
    `MISK: Erinnerung, deine Buchung ${service} ist morgen, ${when}. Bitte sorge dafür, dass dein Profi hineinkommt.`,
  ratingRequest: (proName) => `MISK: Wie war ${proName}? Bewerte den Auftrag in der App, es dauert nur 10 Sekunden.`,
  payoutSent: (amountCents, service, bankDay) =>
    `MISK: wir haben dir ${deEuro(amountCents)} für ${service} gesendet. Das Geld kommt mit der Auszahlung am ${bankDay} auf deinem Konto an.`,
  waitlistOpen: (postcode) => `MISK: gute Nachricht, MISK ist jetzt in ${postcode} verfügbar. Öffne die App, um einen Profi zu buchen.`,
  lateCancelCharged: (service, priceCents) =>
    `MISK: deine Buchung ${service} wurde weniger als 24 Stunden vorher storniert, daher wurden ${deEuro(priceCents)} berechnet.`,
  lateCancelForPro: (service, earnCents) =>
    `MISK: der Kunde hat den Auftrag ${service} kurzfristig storniert. Du verdienst trotzdem ${deEuro(earnCents)}.`,
  referralRewarded: (friend, creditCents) =>
    `MISK: ${friend ? `Der erste Auftrag von ${friend}` : 'Der erste Auftrag deines Freundes'} ist erledigt. ${deEuro(creditCents)} Guthaben gehören jetzt dir und werden von deiner nächsten Buchung abgezogen.`,
  giftCardReady: (code, trade, amountCents) =>
    `MISK: dein Geschenkgutschein ${code} für ${trade} (${deEuro(amountCents)}) ist bereit. Du findest ihn unter Profil, Geschenkgutscheine.`,
  giftCardRefunded: (code, amountCents) =>
    `MISK: dein Geschenkgutschein ${code} wurde storniert und ${deEuro(amountCents)} wurden auf deine Karte erstattet.`,
  jobCompleted: (service) =>
    `MISK: ${service} ist erledigt. Wir belasten deine Karte in 24 Stunden. Stimmt etwas nicht? Melde es vorher in der App.`,
  extraRequested: (description, priceCents) =>
    `MISK: dein Profi möchte „${description}“ für ${deEuro(priceCents)} hinzufügen. Stimme in der App zu oder lehne ab.`,
  bookingCancelled: (service, when) =>
    `MISK: deine Buchung ${service} am ${when} wurde storniert. Auf deiner Karte reserviertes Geld wird freigegeben.`,
  bookingCancelledWithNote: (service, when, note) =>
    `MISK: deine Buchung ${service} am ${when} wurde storniert. Nachricht vom MISK-Team: ${note} Auf deiner Karte reserviertes Geld wird freigegeben.`,
  bookingCancelledForPro: (service, when) => `MISK: der Auftrag ${service} am ${when} wurde storniert.`,
  bookingRescheduled: (service, when) => `MISK: deine Buchung ${service} wurde auf ${when} verschoben.`,
  jobRescheduled: (service, when) => `MISK: der Auftrag ${service} wurde auf ${when} verschoben. Details in der App.`,
  bookingUnassigned: (service, when) =>
    `MISK: wir haben für ${service} am ${when} noch keinen Profi gefunden. Unser Team kümmert sich darum und meldet sich bei dir.`,
  applicationApproved: () => 'MISK: du bist freigeschaltet! Richte in der App deine Auszahlungen ein, um Aufträge zu erhalten.',
  applicationSent: () =>
    'MISK: wir haben deine Bewerbung erhalten. Wir prüfen deine Dokumente und führen die Hintergrundprüfung durch, meist innerhalb von 48 Stunden. Du bekommst bei jedem Schritt eine Nachricht.',
  applicationResumed: () =>
    'MISK: danke, wir haben erhalten, worum wir gebeten haben. Die Prüfung deiner Bewerbung geht dort weiter, wo sie aufgehört hat.',
  applicationDocumentsChecked: () => 'MISK: deine Dokumente sind geprüft. Als Nächstes kommt die Hintergrundprüfung.',
  applicationBackgroundDone: () =>
    'MISK: deine Hintergrundprüfung ist abgeschlossen. Das MISK-Team entscheidet jetzt über deine Bewerbung.',
  applicationRejected: (reapplyOn) =>
    `MISK: wir konnten deine Bewerbung diesmal nicht annehmen. Den Grund findest du in der App. Du kannst dich ab ${reapplyOn} erneut bewerben.`,
  backgroundConsentReminder: () => 'MISK: bitte stimme in der App der Hintergrundprüfung zu, damit wir deine Bewerbung abschließen können.',
  fromTeam: (text) => `MISK team: ${text}`,
  supportReply: (text, full) => `MISK: unser Support-Team hat geantwortet: ${full ? text : excerpt(text, SUPPORT_REPLY_EXCERPT)}`,
  supportFile: () => 'MISK: unser Support-Team hat dir eine Datei gesendet. Öffne die App, um sie anzusehen.',
  issueRefunded: (number, amountCents, charged) =>
    charged
      ? `MISK: wir haben dir ${deEuro(amountCents)} für ${number} erstattet. Das Geld ist in ein paar Tagen auf deiner Karte.`
      : `MISK: wir haben dir ${deEuro(amountCents)} für ${number} erstattet: So viel weniger wird von deiner Karte abgebucht.`,
  bookingDiscounted: (number, amountCents, refunded) =>
    refunded
      ? `MISK: wir haben dir einen Rabatt von ${deEuro(amountCents)} auf ${number} gegeben. Das Geld ist in ein paar Tagen wieder auf deiner Karte.`
      : `MISK: wir haben dir einen Rabatt von ${deEuro(amountCents)} auf ${number} gegeben: So viel weniger wird von deiner Karte abgebucht.`,
  issueRevisit: (number, when) => `MISK: ein kostenloser zweiter Besuch für ${number} ist für ${when} vereinbart. Details in der App.`,
  issueResolved: (number) =>
    `MISK: wir haben das Problem mit ${number} als gelöst markiert. Antworte in der App, falls noch etwas nicht stimmt.`,
  issueReopened: (number) => `MISK: wir haben das Problem mit ${number} wieder geöffnet und sehen es uns erneut an.`,
  revisitForPro: (service, address, when) =>
    `MISK: bitte geh am ${when} noch einmal zum Auftrag ${service} in ${address}, um ihn in Ordnung zu bringen. Dem Kunden wird nichts erneut berechnet.`,
  planEndedByTeam: (plan) => `MISK: der Plan ${plan} ist beendet. Seine Besuche sind aus deiner Woche entfernt.`,
  accountSuspended: () => 'MISK: dein Profi-Konto ist gesperrt, daher bekommst du keine neuen Aufträge. Bitte wende dich an das MISK-Team.',
  accountReinstated: () => 'MISK: dein Profi-Konto ist wieder aktiv. Neue Aufträge erreichen dich wie bisher.',
  reinstatedNeedsDocuments: () =>
    'MISK: dein Profi-Konto ist nicht mehr gesperrt. In der Zwischenzeit ist ein Dokument abgelaufen: Lade das neue in der App hoch, um wieder Aufträge zu bekommen.',
  infoRequested: (message) => `MISK: wir brauchen noch etwas für deine Bewerbung: ${message} Bitte ergänze es in der App.`,
  documentRejected: (document, note) => `MISK: bitte lade eine neue Kopie hoch: ${document}. ${note}`,
  documentReminder: (document) => `MISK: bitte lade dieses Dokument in der App hoch, damit du weiter Aufträge bekommst: ${document}.`,
  documentsExpired: (documents) =>
    `MISK: abgelaufen: ${documents.join(' und ')}. Daher bekommst du vorerst keine neuen Aufträge. Lade das neue Dokument in der App hoch, wir prüfen es schnell.`,
  documentExpiring: (document, day) =>
    `MISK: dieses Dokument läuft am ${day} ab: ${document}. Bitte lade vorher das neue in der App hoch. ` +
    'Danach bekommst du keine neuen Aufträge, bis das neue akzeptiert ist.',
  backToActive: () => 'MISK: deine Dokumente sind geprüft. Du bekommst wieder neue Aufträge.',
  jobsPaused: () => 'MISK: das Team hat neue Aufträge für dich vorerst pausiert. Deine gebuchten Aufträge bleiben. Wir melden uns bei dir.',
  jobsResumed: () => 'MISK: neue Aufträge sind für dich wieder eingeschaltet.',
  coachingCall: (when) =>
    `MISK: wir haben für ${when} ein kurzes Gespräch mit dir vereinbart, um dir bei deinen Aufträgen zu helfen. Wir rufen dich dann an.`,
  setOfflineAfterMissedOffers: (missed) =>
    `MISK: du hast ${missed} Auftragsangebote nacheinander verpasst, deshalb bist du jetzt offline und bekommst keine neuen Angebote. Geh in der App online, wenn du bereit bist.`,
  tradeApproved: (trade) => `MISK: ${trade} ist jetzt eines deiner Gewerke. Ab sofort bekommst du darin Auftragsangebote.`,
  tradeDeclined: (trade, note) =>
    `MISK konnte ${trade} nicht zu deinen Gewerken hinzufügen${declineNote(note)} Fragen? Wende dich in der App an den Profi-Support.`,
  chatMessage: (who, about, body) => `MISK: ${who} zu ${about}: ${body}`,
  chatPhoto: (who, about) => `MISK: ${who} hat ein Foto zu ${about} gesendet.`,
  proCancelledJob: (service, when, proName) =>
    `MISK: ${proName} kann deine Buchung ${service} am ${when} leider nicht mehr übernehmen. Wir suchen jetzt einen anderen Profi für dich, du musst nichts tun.`,
  proWaitingAtDoor: (proName, service, address) =>
    `MISK: ${proName} ist für ${service} in ${address}, kommt aber nicht hinein. Bitte antworte im Chat in der MISK-App.`,
  proReplaced: (service, when) =>
    `MISK: dein Profi kann deine Buchung ${service} am ${when} nicht mehr übernehmen. Wir suchen jetzt einen anderen Profi für dich.`,
  planProReplaced: (plan, proName) => `MISK: ${proName} ist dein neuer fester Profi für ${plan}.`,
  planProMissing: (plan) => `MISK: dein fester Profi für ${plan} hat gewechselt. Wir suchen einen neuen und melden uns bei dir.`,
  newRegularCustomer: (plan) => `MISK: du bist der neue feste Profi für einen Kunden mit dem Plan ${plan}. Siehe Meine Woche.`,
  visitMoveRequested: (customer, plan, from, to) =>
    `MISK: ${customer} möchte den Besuch (${plan}) von ${from} auf ${to} verschieben. Nimm in der App an oder lehne ab.`,
  visitMoveAccepted: (pro, plan, to) => `MISK: ${pro} hat bestätigt. Dein Besuch (${plan}) wird auf ${to} verschoben.`,
  visitMoveDeclined: (pro, plan, to, from) => `MISK: ${pro} kann am ${to} nicht kommen. Dein Besuch (${plan}) bleibt am ${from}.`,
  visitMoveExpired: (pro, plan, from) =>
    `MISK: ${pro} hat die neue Zeit nicht rechtzeitig bestätigt. Dein Besuch (${plan}) bleibt am ${from}.`,
  visitMoveWithdrawn: (customer, plan, from) =>
    `MISK: ${customer} hat die Anfrage zurückgezogen, den Besuch (${plan}) zu verschieben. Er bleibt am ${from}.`,
  visitMovedByPro: (pro, plan, from, to) =>
    `MISK: ${pro} hat am ${from} frei. Dein Besuch (${plan}) wird auf ${to} verschoben, zur gleichen Uhrzeit. Brauchst du einen anderen Tag? Verschiebe ihn in der App.`,
  visitStandIn: (pro, standIn, plan, when) =>
    `MISK: ${pro} hat am ${when} frei. ${standIn}, ein geprüfter MISK-Profi, übernimmt dann deinen Besuch (${plan}). ${pro} ist beim nächsten Mal wieder da.`,
  standInFound: (standIn, plan, when) => `MISK: ${standIn} vertritt dich beim Besuch (${plan}) am ${when}. Du wirst dann nicht erwartet.`,
  standInVisit: (plan, when, address) =>
    `MISK: du hast einen neuen Plan-Besuch (${plan}) am ${when} in ${address}, als Vertretung für einen anderen Profi. Siehe Meine Woche.`,
  visitSkipped: (customer, plan, when) => `MISK: ${customer} hat den Besuch (${plan}) am ${when} ausgesetzt. Du wirst dann nicht erwartet.`,
  visitUnskipped: (customer, plan, when) => `MISK: ${customer} möchte den Besuch (${plan}) am ${when} doch. Er ist wieder in deinem Plan.`,
  planPaused: (plan, from, to, creditCents) =>
    creditCents > 0
      ? `MISK: dein Plan ${plan} ist vom ${from} bis ${to} pausiert. ${deEuro(creditCents)} werden deiner nächsten Rechnung gutgeschrieben.`
      : `MISK: dein Plan ${plan} ist vom ${from} bis ${to} pausiert. In dieser Zeit sind keine Besuche geplant, daher gibt es keine Gutschrift.`,
  planPausedForPro: (customer, plan, from, to, visits) =>
    visits.length > 0
      ? `MISK: ${customer} hat den Plan ${plan} vom ${from} bis ${to} pausiert. Diese Besuche fallen aus: ${visits.join('; ')}.`
      : `MISK: ${customer} hat den Plan ${plan} vom ${from} bis ${to} pausiert. In dieser Zeit sind keine Besuche für dich geplant.`,
  planPauseCalledOff: (plan, reversedCents, notBack) =>
    [
      `MISK: die Pause deines Plans ${plan} ist aufgehoben.`,
      notBack.length === 0
        ? 'Alle Besuche finden wie geplant statt.'
        : `Dein Profi hat am ${notBack.join('; ')} keine Zeit, daher ${notBack.length === 1 ? 'bleibt dieser Besuch' : 'bleiben diese Besuche'} storniert und gutgeschrieben.`,
      reversedCents > 0 ? `${deEuro(reversedCents)} der Gutschrift werden für die stattfindenden Besuche zurückgenommen.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  planPauseCalledOffForPro: (customer, plan, visits) =>
    `MISK: ${customer} hat die Pause des Plans ${plan} aufgehoben. Diese Besuche finden wieder statt: ${visits.join('; ')}.`,
  planFirstPaymentFailed: (plan) =>
    `MISK: die erste Monatszahlung für deinen Plan ${plan} ist nicht durchgegangen, deshalb sind deine Besuche angehalten, bis sie klappt. Bitte prüfe deine Karte in der App.`,
  proRunningLate: (proName, minutes, arrival) =>
    `MISK: Entschuldigung, ${proName} verspätet sich um etwa ${minutes} Minuten und kommt voraussichtlich um ${arrival} an. Verfolge es live in der App.`,
  supportAlert: (number, reason, address, urgent) =>
    `${urgent ? 'DRINGEND ' : ''}MISK-Support: der Profi bei ${number} in ${address} meldet „${reason}“. ${
      urgent ? 'Ruf den Profi jetzt an.' : 'Siehe Buchungen, Handlungsbedarf.'
    }`,
  noShowCustomer: (service, when, chargedCents) =>
    `MISK: dein Profi hat für ${service} am ${when} auf dich gewartet, kam aber nicht hinein, daher ist der Auftrag storniert. Eine Anfahrtspauschale von ${deEuro(chargedCents)} wird berechnet und der Rest des reservierten Betrags freigegeben.`,
  noShowPro: (service, earnCents) =>
    `MISK: der Auftrag ${service} ist abgeschlossen, weil der Kunde nicht da war. Du bekommst ${deEuro(earnCents)} mit deiner nächsten Auszahlung.`,
  waitingCharged: (service, minutes, cents) =>
    `MISK: dein Profi hat ${minutes} Minuten gewartet, um für ${service} hineinzukommen. Wie in deinen Buchungsbedingungen steht, wird diese Wartezeit (${deEuro(cents)}) dem Auftrag hinzugefügt.`,
  accountNoticeSuspended: (bookings, plans, handedOver, note, email, phone) =>
    [
      'MISK: dein Konto ist gesperrt, daher kannst du dich vorerst nicht anmelden.',
      endedWorkText('de', bookings, plans, handedOver),
      note ? `Nachricht vom MISK-Team: ${note}` : null,
      contactText('de', email, phone),
    ]
      .filter(Boolean)
      .join(' '),
  accountNoticeReinstated: () => 'MISK: dein Konto ist wieder aktiv. Du kannst dich wie bisher anmelden.',
  accountNoticeClosed: (email, phone) =>
    `MISK: dein Konto wurde vom MISK-Team geschlossen. Bevorstehende Buchungen und Pläne sind storniert, reserviertes Geld ist freigegeben. ${contactText('de', email, phone)}`,
  accountNoticeSelfClosed: (email, phone) =>
    `MISK: dein Konto ist gelöscht, wie du es wolltest. Danke, dass du MISK genutzt hast. ${contactText('de', email, phone)}`,
  accountNoticePhone: (change, masked, email, phone) => {
    const what =
      change === 'phone_removed'
        ? 'die Telefonnummer wurde aus deinem MISK-Konto entfernt. Du meldest dich mit deiner E-Mail und deinem Passwort an, und wir schicken dir keine SMS mehr.'
        : change === 'phone_added'
          ? `die Telefonnummer mit der Endung ${masked} wurde deinem MISK-Konto hinzugefügt. Du kannst dich jetzt auch damit anmelden, und wir schicken dir SMS zu deinen Buchungen.`
          : `die Telefonnummer deines MISK-Kontos wurde auf die Nummer mit der Endung ${masked} geändert. Du meldest dich jetzt damit an, und wir schicken dir SMS dorthin.`;
    return `MISK: ${what} Warst du das nicht, wende dich sofort an das MISK-Team${deIn(contactLine(email, phone, 'oder'))}.`;
  },
  accountNoticeEmailStarted: (hadEmail, masked, email, phone) =>
    `MISK: ${
      hadEmail
        ? `deine MISK-E-Mail wird in ${masked} geändert. Die Änderung gilt, sobald die neue Adresse bestätigt ist.`
        : `die E-Mail ${masked} wird deinem MISK-Konto hinzugefügt, sobald die Adresse bestätigt ist.`
    } Warst du das nicht, wende dich sofort an den Support${deIn(contactLine(email, phone, 'oder'))}.`,
  accountNoticeEmailChanged: (hadEmail, masked, email, phone) =>
    `MISK: ${
      hadEmail
        ? `die E-Mail deines MISK-Kontos ist jetzt ${masked}. Ab sofort meldest du dich damit an und bekommst unsere E-Mails dorthin, nicht mehr an die alte Adresse.`
        : `die E-Mail ${masked} ist jetzt in deinem MISK-Konto. Du kannst dich damit anmelden, und wir schicken unsere E-Mails dorthin.`
    } Warst du das nicht, wende dich sofort an den Support${deIn(contactLine(email, phone, 'oder'))}.`,
};

const sqEuro = euroIn('sq');
const sq: Templates = {
  flexibleJobOffer: (service, day, window, earnCents) =>
    `MISK: punë e re fleksibël, ${service} më ${day} (${WINDOW_TEXT.sq[window] ?? window}), ti zgjedh orën. Fiton ${sqEuro(earnCents)}. Hap aplikacionin brenda 15 minutave për ta pranuar.`,
  holdRenewFailed: (service, when) =>
    `MISK: banka jote nuk e rinovoi rezervimin e pagesës për ${service} më ${when}. Ekipi ynë do të të kontaktojë.`,
  timeHeld: (service, when, until) => `MISK: ${service} më ${when} është e lirë. Ta mbajmë deri në ${until}. Rezervoje në aplikacion.`,
  signInCode: (code) => `${code} është kodi yt i MISK. Vlen 10 minuta. Mos ia jep askujt.`,
  jobOffer: (service, when, earnCents) =>
    `MISK: punë e re, ${service} më ${when}. Fiton ${sqEuro(earnCents)}. Hap aplikacionin brenda 15 minutave për ta pranuar.`,
  assignedByTeam: (service, when) => `MISK: ekipi të caktoi një punë, ${service} më ${when}. Detajet i gjen në aplikacion.`,
  bookingConfirmed: (service, when) => `MISK: rezervimi yt ${service} më ${when} u krye. Po të gjejmë profesionistin tani.`,
  proAssigned: (service, when, proName) => `MISK: ${proName} do ta kryejë ${service} më ${when}.`,
  proOnTheWay: (proName) => `MISK: ${proName} është rrugës për te ti.`,
  bookingReminder: (service, when) => `MISK: kujtesë, ${service} është nesër, ${when}. Sigurohu që profesionisti të mund të hyjë.`,
  ratingRequest: (proName) => `MISK: si ia doli ${proName}? Vlerëso punën në aplikacion, zgjat vetëm 10 sekonda.`,
  payoutSent: (amountCents, service, bankDay) =>
    `MISK: të dërguam ${sqEuro(amountCents)} për ${service}. Shuma mbërrin në bankën tënde me pagesën e ${bankDay}.`,
  waitlistOpen: (postcode) => `MISK: lajm i mirë, MISK tani shërben në ${postcode}. Hap aplikacionin për të rezervuar një profesionist.`,
  lateCancelCharged: (service, priceCents) =>
    `MISK: ${service} u anulua më pak se 24 orë përpara, prandaj u tarifuan ${sqEuro(priceCents)}.`,
  lateCancelForPro: (service, earnCents) => `MISK: klienti e anuloi vonë punën ${service}. Përsëri fiton ${sqEuro(earnCents)}.`,
  referralRewarded: (friend, creditCents) =>
    `MISK: ${friend || 'Shoku yt'} e kreu punën e parë. ${sqEuro(creditCents)} kredit janë tani të tuat dhe zbriten nga rezervimi yt i ardhshëm.`,
  giftCardReady: (code, trade, amountCents) =>
    `MISK: karta jote dhuratë ${code} për ${trade} (${sqEuro(amountCents)}) është gati. E gjen te Profili, Kartat dhuratë.`,
  giftCardRefunded: (code, amountCents) =>
    `MISK: karta jote dhuratë ${code} u anulua dhe ${sqEuro(amountCents)} u kthyen në kartën tënde.`,
  jobCompleted: (service) =>
    `MISK: ${service} përfundoi. Do ta tarifojmë kartën tënde pas 24 orësh. Diçka nuk shkon? Raportoje në aplikacion para kësaj.`,
  extraRequested: (description, priceCents) =>
    `MISK: profesionisti yt kërkon të shtojë "${description}" për ${sqEuro(priceCents)}. Prano ose refuzo në aplikacion.`,
  bookingCancelled: (service, when) => `MISK: ${service} më ${when} u anulua. Çdo shumë e bllokuar në kartën tënde lirohet.`,
  bookingCancelledWithNote: (service, when, note) =>
    `MISK: ${service} më ${when} u anulua. Shënim nga ekipi i MISK: ${note} Çdo shumë e bllokuar në kartën tënde lirohet.`,
  bookingCancelledForPro: (service, when) => `MISK: puna ${service} më ${when} u anulua.`,
  bookingRescheduled: (service, when) => `MISK: ${service} u zhvendos në ${when}.`,
  jobRescheduled: (service, when) => `MISK: puna ${service} u zhvendos në ${when}. Shiko aplikacionin.`,
  bookingUnassigned: (service, when) =>
    `MISK: ende nuk kemi gjetur profesionist për ${service} më ${when}. Ekipi ynë po merret me këtë dhe do të të kontaktojë.`,
  applicationApproved: () => 'MISK: u miratove! Konfiguro pagesat në aplikacion për të filluar të marrësh punë.',
  applicationSent: () =>
    'MISK: e morëm aplikimin tënd. Kontrollojmë dokumentet dhe bëjmë kontrollin e së kaluarës, zakonisht brenda 48 orësh. Merr një mesazh në çdo hap.',
  applicationResumed: () => 'MISK: faleminderit, morëm atë që kërkuam. Shqyrtimi i aplikimit tënd vazhdon aty ku u ndal.',
  applicationDocumentsChecked: () => 'MISK: dokumentet e tua u kontrolluan. Hapi i radhës është kontrolli i së kaluarës.',
  applicationBackgroundDone: () => 'MISK: kontrolli i së kaluarës përfundoi. Ekipi i MISK tani vendos për aplikimin tënd.',
  applicationRejected: (reapplyOn) =>
    `MISK: këtë herë nuk mundëm ta miratojmë aplikimin tënd. Arsyen e gjen në aplikacion. Mund të aplikosh sërish nga ${reapplyOn}.`,
  backgroundConsentReminder: () => 'MISK: pranoje kontrollin e së kaluarës në aplikacion, që ta përfundojmë aplikimin tënd.',
  fromTeam: (text) => `MISK team: ${text}`,
  supportReply: (text, full) => `MISK: ekipi ynë i mbështetjes u përgjigj: ${full ? text : excerpt(text, SUPPORT_REPLY_EXCERPT)}`,
  supportFile: () => 'MISK: ekipi ynë i mbështetjes të dërgoi një skedar. Hap aplikacionin për ta parë.',
  issueRefunded: (number, amountCents, charged) =>
    charged
      ? `MISK: të rimbursuam ${sqEuro(amountCents)} për ${number}. Shuma kthehet në kartën tënde brenda pak ditësh.`
      : `MISK: të rimbursuam ${sqEuro(amountCents)} për ${number}: do të tërhiqet aq më pak nga karta jote.`,
  bookingDiscounted: (number, amountCents, refunded) =>
    refunded
      ? `MISK: të dhamë një zbritje prej ${sqEuro(amountCents)} për ${number}. Shuma kthehet në kartën tënde brenda pak ditësh.`
      : `MISK: të dhamë një zbritje prej ${sqEuro(amountCents)} për ${number}: do të tërhiqet aq më pak nga karta jote.`,
  issueRevisit: (number, when) => `MISK: një rivizitë falas për ${number} është caktuar më ${when}. Shiko aplikacionin.`,
  issueResolved: (number) => `MISK: e shënuam problemin me ${number} si të zgjidhur. Përgjigju në aplikacion nëse diçka ende nuk shkon.`,
  issueReopened: (number) => `MISK: e rihapëm problemin me ${number} dhe po e shqyrtojmë sërish.`,
  revisitForPro: (service, address, when) =>
    `MISK: të lutem kthehu te puna ${service} në ${address} më ${when} për ta rregulluar. Klienti nuk tarifohet sërish.`,
  planEndedByTeam: (plan) => `MISK: plani ${plan} ka përfunduar. Vizitat e tij u hoqën nga java jote.`,
  accountSuspended: () => 'MISK: llogaria jote si profesionist është pezulluar, prandaj nuk merr punë të reja. Kontakto ekipin e MISK.',
  accountReinstated: () => 'MISK: llogaria jote si profesionist është sërish aktive. Punët e reja do të vijnë si më parë.',
  reinstatedNeedsDocuments: () =>
    'MISK: llogaria jote si profesionist nuk është më e pezulluar. Ndërkohë një dokument ka skaduar: ngarko të riun në aplikacion për të marrë sërish punë.',
  infoRequested: (message) => `MISK: na duhet diçka më shumë për aplikimin tënd: ${message} Përditësoje në aplikacion.`,
  documentRejected: (document, note) => `MISK: ngarko një kopje të re të dokumentit: ${document}. ${note}`,
  documentReminder: (document) => `MISK: ngarko në aplikacion këtë dokument, që të vazhdosh të marrësh punë: ${document}.`,
  documentsExpired: (documents) =>
    `MISK: ka skaduar: ${documents.join(' dhe ')}, prandaj tani për tani nuk merr punë të reja. Ngarko dokumentin e ri në aplikacion dhe e kontrollojmë shpejt.`,
  documentExpiring: (document, day) =>
    `MISK: ky dokument skadon më ${day}: ${document}. Ngarko të riun në aplikacion para kësaj date. ` +
    'Pasi të skadojë, nuk merr punë të reja derisa të pranohet i riu.',
  backToActive: () => 'MISK: dokumentet e tua u kontrolluan. Merr sërish punë të reja.',
  jobsPaused: () => 'MISK: ekipi i ka pezulluar përkohësisht punët e reja për ty. Punët e rezervuara mbeten. Do të të kontaktojmë.',
  jobsResumed: () => 'MISK: punët e reja janë aktivizuar sërish për ty.',
  coachingCall: (when) =>
    `MISK: caktuam një telefonatë të shkurtër me ty më ${when} për të të ndihmuar me punët. Do të të telefonojmë atëherë.`,
  setOfflineAfterMissedOffers: (missed) =>
    `MISK: humbe ${missed} oferta pune radhazi, prandaj tani je jashtë linje dhe nuk merr oferta të reja. Kalo në linjë në aplikacion kur të jesh gati.`,
  tradeApproved: (trade) => `MISK: ${trade} tani është një nga profesionet e tua. Që tani merr oferta pune për të.`,
  tradeDeclined: (trade, note) =>
    `MISK nuk mundi ta shtonte ${trade} te profesionet e tua${declineNote(note)} Pyetje? Kontakto mbështetjen për profesionistët në aplikacion.`,
  chatMessage: (who, about, body) => `MISK: ${who} për ${about}: ${body}`,
  chatPhoto: (who, about) => `MISK: ${who} dërgoi një foto për ${about}.`,
  proCancelledJob: (service, when, proName) =>
    `MISK: ${proName} nuk mund ta kryejë më ${service} më ${when}. Po të gjejmë një profesionist tjetër tani; nuk ke nevojë të bësh asgjë.`,
  proWaitingAtDoor: (proName, service, address) =>
    `MISK: ${proName} është në ${address} për ${service}, por nuk mund të hyjë. Të lutem përgjigju në bisedë te aplikacioni MISK.`,
  proReplaced: (service, when) =>
    `MISK: profesionisti yt nuk mund ta kryejë më ${service} më ${when}. Po të gjejmë një profesionist tjetër tani.`,
  planProReplaced: (plan, proName) => `MISK: ${proName} është profesionisti yt i ri i rregullt për ${plan}.`,
  planProMissing: (plan) => `MISK: profesionisti yt i rregullt për ${plan} ka ndryshuar. Po gjejmë një të ri dhe do të të kontaktojmë.`,
  newRegularCustomer: (plan) => `MISK: je profesionisti i ri i rregullt për një klient me planin ${plan}. Shiko Java ime.`,
  visitMoveRequested: (customer, plan, from, to) =>
    `MISK: ${customer} kërkon ta zhvendosë vizitën e planit ${plan} nga ${from} në ${to}. Prano ose refuzo në aplikacion.`,
  visitMoveAccepted: (pro, plan, to) => `MISK: ${pro} konfirmoi. Vizita jote e planit ${plan} zhvendoset në ${to}.`,
  visitMoveDeclined: (pro, plan, to, from) => `MISK: ${pro} nuk mund të vijë më ${to}. Vizita jote e planit ${plan} mbetet më ${from}.`,
  visitMoveExpired: (pro, plan, from) => `MISK: ${pro} nuk e konfirmoi orën e re në kohë. Vizita jote e planit ${plan} mbetet më ${from}.`,
  visitMoveWithdrawn: (customer, plan, from) =>
    `MISK: ${customer} e tërhoqi kërkesën për të zhvendosur vizitën e planit ${plan}. Mbetet më ${from}.`,
  visitMovedByPro: (pro, plan, from, to) =>
    `MISK: ${pro} nuk punon më ${from}. Vizita jote e planit ${plan} zhvendoset në ${to}, në të njëjtën orë. Të duhet një ditë tjetër? Zhvendose në aplikacion.`,
  visitStandIn: (pro, standIn, plan, when) =>
    `MISK: ${pro} nuk punon më ${when}. ${standIn}, një profesionist i verifikuar i MISK, e kryen atëherë vizitën tënde të planit ${plan}. ${pro} kthehet për vizitën e radhës.`,
  standInFound: (standIn, plan, when) => `MISK: ${standIn} të zëvendëson në vizitën e planit ${plan} më ${when}. Atëherë nuk pritesh.`,
  standInVisit: (plan, when, address) =>
    `MISK: ke një vizitë të re plani (${plan}) më ${when} në ${address}, si zëvendësues për një profesionist tjetër. Shiko Java ime.`,
  visitSkipped: (customer, plan, when) => `MISK: ${customer} e anashkaloi vizitën e planit ${plan} më ${when}. Atëherë nuk pritesh.`,
  visitUnskipped: (customer, plan, when) => `MISK: ${customer} e do sërish vizitën e planit ${plan} më ${when}. U rikthye në planin tënd.`,
  planPaused: (plan, from, to, creditCents) =>
    creditCents > 0
      ? `MISK: plani yt ${plan} është pezulluar nga ${from} deri më ${to}. ${sqEuro(creditCents)} kreditohen në faturën tënde të radhës.`
      : `MISK: plani yt ${plan} është pezulluar nga ${from} deri më ${to}. Në këtë periudhë nuk ka vizita, prandaj nuk kreditohet asgjë.`,
  planPausedForPro: (customer, plan, from, to, visits) =>
    visits.length > 0
      ? `MISK: ${customer} e pezulloi planin ${plan} nga ${from} deri më ${to}. Këto vizita anulohen: ${visits.join('; ')}.`
      : `MISK: ${customer} e pezulloi planin ${plan} nga ${from} deri më ${to}. Në këtë periudhë nuk ke vizita të planifikuara.`,
  planPauseCalledOff: (plan, reversedCents, notBack) =>
    [
      `MISK: pezullimi i planit tënd ${plan} u anulua.`,
      notBack.length === 0
        ? 'Të gjitha vizitat bëhen sipas planit.'
        : `Profesionisti yt nuk është i lirë më ${notBack.join('; ')}, prandaj ${
            notBack.length === 1 ? 'kjo vizitë mbetet e anuluar dhe e kredituar' : 'këto vizita mbeten të anuluara dhe të kredituara'
          }.`,
      reversedCents > 0 ? `${sqEuro(reversedCents)} nga krediti merren mbrapsht për vizitat që bëhen.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  planPauseCalledOffForPro: (customer, plan, visits) =>
    `MISK: ${customer} e anuloi pezullimin e planit ${plan}. Këto vizita rikthehen: ${visits.join('; ')}.`,
  planFirstPaymentFailed: (plan) =>
    `MISK: pagesa e parë mujore për planin tënd ${plan} nuk kaloi, prandaj vizitat janë pezulluar derisa të kalojë. Kontrollo kartën në aplikacion.`,
  proRunningLate: (proName, minutes, arrival) =>
    `MISK: na vjen keq, ${proName} po vonohet rreth ${minutes} minuta dhe pritet të mbërrijë në ${arrival}. Ndiqe drejtpërdrejt në aplikacion.`,
  supportAlert: (number, reason, address, urgent) =>
    `${urgent ? 'URGJENTE ' : ''}Mbështetja MISK: profesionisti te ${number} në ${address} raporton "${reason}". ${
      urgent ? 'Telefono profesionistin tani.' : 'Shiko Rezervimet, Kërkon veprim.'
    }`,
  noShowCustomer: (service, when, chargedCents) =>
    `MISK: profesionisti yt të priti për ${service} më ${when}, por nuk mundi të hynte, prandaj puna u anulua. Tarifohet një tarifë daljeje prej ${sqEuro(chargedCents)} dhe pjesa tjetër e shumës së bllokuar lirohet.`,
  noShowPro: (service, earnCents) =>
    `MISK: puna ${service} u mbyll si mungesë e klientit. Merr ${sqEuro(earnCents)} me pagesën tënde të radhës.`,
  waitingCharged: (service, minutes, cents) =>
    `MISK: profesionisti yt priti ${minutes} minuta për të hyrë për ${service}. Siç thonë kushtet e rezervimit, kjo kohë pritjeje (${sqEuro(cents)}) i shtohet punës.`,
  accountNoticeSuspended: (bookings, plans, handedOver, note, email, phone) =>
    [
      'MISK: llogaria jote është pezulluar, prandaj tani për tani nuk mund të hysh.',
      endedWorkText('sq', bookings, plans, handedOver),
      note ? `Mesazh nga ekipi i MISK: ${note}` : null,
      contactText('sq', email, phone),
    ]
      .filter(Boolean)
      .join(' '),
  accountNoticeReinstated: () => 'MISK: llogaria jote është sërish aktive. Mund të hysh si më parë.',
  accountNoticeClosed: (email, phone) =>
    `MISK: llogaria jote u mbyll nga ekipi i MISK. Rezervimet dhe planet e ardhshme janë anuluar dhe çdo shumë e bllokuar është liruar. ${contactText('sq', email, phone)}`,
  accountNoticeSelfClosed: (email, phone) =>
    `MISK: llogaria jote u fshi, siç kërkove. Faleminderit që përdore MISK. ${contactText('sq', email, phone)}`,
  accountNoticePhone: (change, masked, email, phone) => {
    const what =
      change === 'phone_removed'
        ? 'numri i telefonit u hoq nga llogaria jote MISK. Hyn me email-in dhe fjalëkalimin, dhe nuk të dërgojmë më SMS.'
        : change === 'phone_added'
          ? `numri i telefonit që mbaron me ${masked} u shtua në llogarinë tënde MISK. Tani mund të hysh edhe me të, dhe të dërgojmë SMS për rezervimet e tua.`
          : `numri i telefonit i llogarisë tënde MISK u ndryshua në atë që mbaron me ${masked}. Tani hyn me të, dhe SMS-të t'i dërgojmë atje.`;
    return `MISK: ${what} Nëse nuk e bëre ti, kontakto menjëherë ekipin e MISK${sqIn(contactLine(email, phone, 'ose'))}.`;
  },
  accountNoticeEmailStarted: (hadEmail, masked, email, phone) =>
    `MISK: ${
      hadEmail
        ? `email-i yt MISK po ndryshohet në ${masked}. Ndryshimi vlen sapo të konfirmohet adresa e re.`
        : `email-i ${masked} po shtohet në llogarinë tënde MISK. Shtohet sapo të konfirmohet adresa.`
    } Nëse nuk e bëre ti, kontakto menjëherë mbështetjen${sqIn(contactLine(email, phone, 'ose'))}.`,
  accountNoticeEmailChanged: (hadEmail, masked, email, phone) =>
    `MISK: ${
      hadEmail
        ? `email-i i llogarisë tënde MISK tani është ${masked}. Tani e tutje hyn dhe merr email-et tona atje, jo në adresën e vjetër.`
        : `email-i ${masked} tani është në llogarinë tënde MISK. Mund të hysh me të, dhe email-et tona i dërgojmë atje.`
    } Nëse nuk e bëre ti, kontakto menjëherë mbështetjen${sqIn(contactLine(email, phone, 'ose'))}.`,
};

const TEMPLATES: Record<Language, Templates> = { en, de, sq };

/** Values people wrote themselves, by message and position: never looked up as catalogue content. */
const FREE_TEXT: Partial<Record<MessageKey, readonly number[]>> = {
  bookingCancelledWithNote: [2],
  fromTeam: [0],
  supportReply: [0],
  infoRequested: [0],
  documentRejected: [1],
  supportAlert: [1, 2],
  tradeDeclined: [1],
  chatMessage: [2],
  revisitForPro: [1],
  proWaitingAtDoor: [2],
  standInVisit: [2],
  // Account notices (D132): the team's note, masked numbers and addresses, and the team's own contact details.
  accountNoticeSuspended: [3, 4, 5],
  accountNoticeClosed: [0, 1],
  accountNoticeSelfClosed: [0, 1],
  accountNoticePhone: [0, 1, 2, 3],
  accountNoticeEmailStarted: [1, 2, 3],
  accountNoticeEmailChanged: [1, 2, 3],
  // A gift card's code (D142) is never a catalogue name.
  giftCardReady: [0],
  giftCardRefunded: [0],
};

/** A value in a message: plain text and numbers, moments and terms written in the reader's language, or a list. */
export type MessageArg = string | number | boolean | null | When | Term | readonly MessageArg[];
type Text = string | When | Term;
type Loose<T> = T extends string ? Text : T extends readonly string[] ? readonly Text[] : T;
type LooseArgs<P extends readonly unknown[]> = { [K in keyof P]: Loose<P[K]> };

/** How a message is kept in the inbox (migration 0056): its key and values, so it can be shown in any language. */
export interface MessageRecord {
  key: string;
  args: unknown[];
}

function record(arg: MessageArg): unknown {
  if (arg instanceof When) return { $when: { at: arg.at.toISOString(), tz: arg.timezone, style: arg.style, window: arg.window } };
  if (arg instanceof Term) return { $term: arg.key };
  if (Array.isArray(arg)) return arg.map((item: MessageArg) => record(item));
  return arg;
}

const WHEN_STYLES = new Set<string>(Object.keys(WHEN_FORMATS));

function revive(value: unknown): MessageArg | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const items = value.map(revive);
    return items.every((item) => item !== undefined) ? (items as MessageArg[]) : undefined;
  }
  if (typeof value !== 'object') return undefined;
  const object = value as Record<string, unknown>;
  if (typeof object.$term === 'string') return object.$term in TERMS ? new Term(object.$term as TermKey) : undefined;
  const when = object.$when as Record<string, unknown> | undefined;
  if (when && typeof when === 'object') {
    const at = new Date(String(when.at));
    const window = typeof when.window === 'string' ? when.window : null;
    if (Number.isNaN(at.getTime()) || typeof when.tz !== 'string' || typeof when.style !== 'string' || !WHEN_STYLES.has(when.style))
      return undefined;
    return new When(at, when.tz, when.style as WhenStyle, window);
  }
  return undefined;
}

/** One message: its key and values, written out in a language when it is shown. */
export class Message {
  constructor(
    readonly key: MessageKey,
    readonly args: readonly MessageArg[],
  ) {}

  /**
   * The message in `language`. With a dictionary, trade, service and plan names among its values are written in that
   * language too (D131); what people wrote themselves is left as it is.
   */
  text(language: Language = SOURCE_LANGUAGE, dictionary?: ContentDictionary): string {
    const free = FREE_TEXT[this.key] ?? [];
    const localize = (arg: MessageArg, lookUp: boolean): unknown => {
      if (arg instanceof When || arg instanceof Term) return arg.in(language);
      if (typeof arg === 'string') return lookUp && dictionary ? dictionary.text(arg) : arg;
      if (Array.isArray(arg)) return arg.map((item: MessageArg) => localize(item, lookUp));
      return arg;
    };
    const values = this.args.map((arg, index) => localize(arg, !free.includes(index)));
    return (TEMPLATES[language][this.key] as (...values: unknown[]) => string)(...values);
  }

  /** English, as text messages and emails are sent (D110). */
  toString(): string {
    return this.text();
  }

  toJSON(): string {
    return this.toString();
  }

  toRecord(): MessageRecord {
    return { key: this.key, args: this.args.map(record) };
  }

  /** The message an inbox row keeps, or null when the row holds something this version cannot show. */
  static fromRecord(value: unknown): Message | null {
    if (typeof value !== 'object' || value === null) return null;
    const { key, args } = value as Record<string, unknown>;
    if (typeof key !== 'string' || !Object.hasOwn(en, key) || !Array.isArray(args)) return null;
    const revived = args.map(revive);
    if (revived.some((arg) => arg === undefined)) return null;
    return new Message(key as MessageKey, revived as MessageArg[]);
  }
}

type Builders = { [K in MessageKey]: (...args: LooseArgs<Parameters<Templates[K]>>) => Message };

/** Every message MISK sends, e.g. `messages.jobOffer(service, formatSlot(startsAt, timezone), earnCents)`. */
export const messages = Object.fromEntries(
  (Object.keys(en) as MessageKey[]).map((key) => [key, (...args: MessageArg[]) => new Message(key, args)]),
) as unknown as Builders;
