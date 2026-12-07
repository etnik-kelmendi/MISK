import { isLanguage, SOURCE_LANGUAGE, type Language } from '../i18n/language.js';
import type { EarningStatus } from './earnings.js';

/**
 * The words of the PDFs a pro downloads (D132): the month's earnings statement and the yearly statement for taxes,
 * in the language the app is shown in. English is the source and reads exactly as before; amounts and dates follow
 * each language's way of writing them. The PDFs use the WinAnsi character set, which holds every German and Albanian
 * letter.
 */
export interface StatementTexts {
  // The month's earnings statement.
  earningsTitle: (month: string) => string;
  page: (number: number) => string;
  head: { date: string; job: string; customer: string; status: string; price: string; commission: string; tip: string; youGet: string };
  status: Record<EarningStatus, string>;
  noItems: string;
  standIn: string;
  planVisit: string;
  noShow: string;
  waitingTime: string;
  commissionPct: (pct: number) => string;
  totals: { prices: string; commission: string; tips: string; visits: string };
  youGet: string;
  payoutsTitle: string;
  noPayouts: string;
  toBank: (last4: string) => string;
  toYourBank: string;
  paid: string;
  earningsDocument: (month: string) => string;
  // The yearly statement for taxes.
  taxTitle: (year: number) => string;
  taxProFallback: string;
  createdOn: (day: string) => string;
  taxHead: { month: string; gross: string; commission: string; tips: string; net: string };
  total: (year: number) => string;
  taxNotes: readonly string[];
  taxDocument: (year: number) => string;
}

/** A non-breaking space, written out so the source shows it. */
const NBSP = String.fromCharCode(0xa0);

const en: StatementTexts = {
  earningsTitle: (month) => `Earnings statement · ${month}`,
  page: (number) => `Page ${number}`,
  head: {
    date: 'Date',
    job: 'Job',
    customer: 'Customer',
    status: 'Status',
    price: 'Job price',
    commission: 'MISK',
    tip: 'Tip',
    youGet: 'You get',
  },
  status: { pending: 'Pending', ready: 'Ready', paid: 'Paid', on_hold: 'On hold', stand_in: 'Stand-in' },
  noItems: 'No jobs or plan visits this month.',
  standIn: 'Done by a stand-in · not paid to you',
  planVisit: 'Plan visit · fixed payout per visit',
  noShow: 'Call-out fee · customer not home',
  waitingTime: 'Waiting time',
  commissionPct: (pct) => `MISK commission ${pct}%`,
  totals: { prices: 'Job prices (one-off jobs)', commission: 'MISK commission', tips: 'Tips', visits: 'Plan visits' },
  youGet: 'You get',
  payoutsTitle: 'Payouts this month',
  noPayouts: 'No payouts this month.',
  toBank: (last4) => `To •••• ${last4}`,
  toYourBank: 'To your bank account',
  paid: 'Paid',
  earningsDocument: (month) => `MISK earnings statement ${month}`,
  taxTitle: (year) => `Yearly statement for taxes · ${year}`,
  taxProFallback: 'MISK pro',
  createdOn: (day) => `Created on ${day}`,
  taxHead: { month: 'Month', gross: 'Job prices', commission: 'MISK commission', tips: 'Tips', net: 'Net paid to you' },
  total: (year) => `Total ${year}`,
  taxNotes: [
    'Job prices are what customers paid for your jobs and plan visits, including approved extra work, without tips.',
    'Tips are your share of the tips customers gave. Net paid to you = job prices - MISK commission + tips.',
    'Months follow the day of each job or visit. Only money released to you is included.',
    'MISK does not give tax advice. Please check with your tax adviser what applies to you.',
  ],
  taxDocument: (year) => `MISK yearly statement for taxes ${year}`,
};

const de: StatementTexts = {
  earningsTitle: (month) => `Verdienstabrechnung · ${month}`,
  page: (number) => `Seite ${number}`,
  head: {
    date: 'Datum',
    job: 'Auftrag',
    customer: 'Kunde',
    status: 'Status',
    price: 'Preis',
    commission: 'MISK',
    tip: 'Trinkg.',
    youGet: 'Für dich',
  },
  status: { pending: 'Ausstehend', ready: 'Bereit', paid: 'Bezahlt', on_hold: 'Angehalten', stand_in: 'Vertretung' },
  noItems: 'Keine Aufträge oder Planbesuche in diesem Monat.',
  standIn: 'Von einer Vertretung erledigt · nicht an dich ausgezahlt',
  planVisit: 'Planbesuch · feste Auszahlung pro Besuch',
  noShow: 'Anfahrtspauschale · Kunde nicht zu Hause',
  waitingTime: 'Wartezeit',
  // German writes a space before %, a non-breaking one, so "18" and "%" never part at a line end.
  commissionPct: (pct) => `MISK-Provision ${pct}${NBSP}%`,
  totals: { prices: 'Auftragspreise (einmalige Aufträge)', commission: 'MISK-Provision', tips: 'Trinkgeld', visits: 'Planbesuche' },
  youGet: 'Du erhältst',
  payoutsTitle: 'Auszahlungen in diesem Monat',
  noPayouts: 'Keine Auszahlungen in diesem Monat.',
  toBank: (last4) => `An •••• ${last4}`,
  toYourBank: 'An dein Bankkonto',
  paid: 'Bezahlt',
  earningsDocument: (month) => `MISK Verdienstabrechnung ${month}`,
  taxTitle: (year) => `Jahresübersicht für die Steuer · ${year}`,
  taxProFallback: 'MISK-Profi',
  createdOn: (day) => `Erstellt am ${day}`,
  taxHead: { month: 'Monat', gross: 'Auftragspreise', commission: 'MISK-Provision', tips: 'Trinkgeld', net: 'Netto an dich' },
  total: (year) => `Summe ${year}`,
  taxNotes: [
    'Auftragspreise sind, was Kunden für deine Aufträge und Planbesuche gezahlt haben, mit genehmigter Zusatzarbeit, ohne Trinkgeld.',
    'Trinkgeld ist dein Anteil am Trinkgeld der Kunden. Netto an dich = Auftragspreise - MISK-Provision + Trinkgeld.',
    'Die Monate richten sich nach dem Tag des Auftrags oder Besuchs. Enthalten ist nur Geld, das an dich freigegeben wurde.',
    'MISK gibt keine Steuerberatung. Bitte kläre mit deiner Steuerberatung, was für dich gilt.',
  ],
  taxDocument: (year) => `MISK Jahresübersicht für die Steuer ${year}`,
};

const sq: StatementTexts = {
  earningsTitle: (month) => `Pasqyra e fitimeve · ${month}`,
  page: (number) => `Faqja ${number}`,
  head: {
    date: 'Data',
    job: 'Puna',
    customer: 'Klienti',
    status: 'Statusi',
    price: 'Çmimi',
    commission: 'MISK',
    tip: 'Baksh.',
    youGet: 'Ti merr',
  },
  status: { pending: 'Në pritje', ready: 'Gati', paid: 'Paguar', on_hold: 'E mbajtur', stand_in: 'Zëvendësues' },
  noItems: 'Asnjë punë apo vizitë plani këtë muaj.',
  standIn: 'Bërë nga një zëvendësues · nuk të paguhet ty',
  planVisit: 'Vizitë plani · pagesë fikse për vizitë',
  noShow: 'Tarifë daljeje · klienti nuk ishte në shtëpi',
  waitingTime: 'Kohë pritjeje',
  commissionPct: (pct) => `Komisioni i MISK ${pct}%`,
  totals: { prices: 'Çmimet e punëve (punë të njëhershme)', commission: 'Komisioni i MISK', tips: 'Bakshishe', visits: 'Vizita plani' },
  youGet: 'Ti merr',
  payoutsTitle: 'Pagesat këtë muaj',
  noPayouts: 'Asnjë pagesë këtë muaj.',
  toBank: (last4) => `Te •••• ${last4}`,
  toYourBank: 'Te llogaria jote bankare',
  paid: 'Paguar',
  earningsDocument: (month) => `MISK pasqyra e fitimeve ${month}`,
  taxTitle: (year) => `Pasqyra vjetore për tatimet · ${year}`,
  taxProFallback: 'Profesionist MISK',
  createdOn: (day) => `Krijuar më ${day}`,
  taxHead: { month: 'Muaji', gross: 'Çmimet e punëve', commission: 'Komisioni MISK', tips: 'Bakshishe', net: 'Neto për ty' },
  total: (year) => `Gjithsej ${year}`,
  taxNotes: [
    'Çmimet e punëve janë ato që klientët paguan për punët dhe vizitat e planit, me punën shtesë të miratuar, pa bakshishe.',
    'Bakshishet janë pjesa jote e bakshisheve të klientëve. Neto për ty = çmimet e punëve - komisioni i MISK + bakshishet.',
    'Muajt ndjekin ditën e çdo pune apo vizite. Përfshihen vetëm paratë e liruara për ty.',
    'MISK nuk jep këshilla tatimore. Pyet këshilltarin tënd tatimor se çfarë vlen për ty.',
  ],
  taxDocument: (year) => `MISK pasqyra vjetore për tatimet ${year}`,
};

const TEXTS: Record<Language, StatementTexts> = { en, de, sq };

/** Locales for dates and amounts; English keeps the British dates the statements always had. */
const LOCALES: Record<Language, string> = { en: 'en-GB', de: 'de-DE', sq: 'sq-AL' };

export const statementTexts = (language: Language): StatementTexts => TEXTS[language];

/** The PDF's language: the `lang` the app asks for in the link, else the request's Accept-Language (D131). */
export function statementLanguage(lang: string | undefined, fallback: Language): Language {
  return isLanguage(lang) ? lang : fallback;
}

/** Characters some locales write that WinAnsi lacks, and what the PDF shows instead. */
const NARROW_NO_BREAK_SPACE = String.fromCharCode(0x202f);
const NO_BREAK_SPACE = String.fromCharCode(0xa0);
const MINUS_SIGN = String.fromCharCode(0x2212);

/** The narrow no-break space becomes a plain no-break space, which reads the same. */
const winAnsiSpaces = (text: string) => text.split(NARROW_NO_BREAK_SPACE).join(NO_BREAK_SPACE);

/** An amount as the statements write it: "€40.00" in English as always, "40,00 €" in German, "40,00 €" in Albanian. */
export function statementEuro(language: Language): (cents: number) => string {
  if (language === SOURCE_LANGUAGE) return (cents) => `${cents < 0 ? '-' : ''}€${(Math.abs(cents) / 100).toFixed(2)}`;
  const format = new Intl.NumberFormat(LOCALES[language], {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  // Intl may write the minus sign (U+2212), which WinAnsi lacks; a hyphen reads the same.
  return (cents) =>
    winAnsiSpaces(format.format(cents / 100))
      .split(MINUS_SIGN)
      .join('-');
}

/** A date in the statement's language, e.g. "5 Dec 2026" or "5. Dez. 2026". */
export function statementDate(language: Language, options: Intl.DateTimeFormatOptions, date: Date): string {
  return winAnsiSpaces(new Intl.DateTimeFormat(LOCALES[language], options).format(date));
}
