import { describe, expect, it } from 'vitest';
import { pdfString } from '../bookings/pdf.js';
import { LANGUAGES } from '../i18n/language.js';
import { STATEMENT_COLUMNS, statementPdf, type Statement } from './earnings.js';
import { TAX_STATEMENT_COLUMNS, taxStatementPdf, type TaxStatement } from './bank-account.js';
import { statementDate, statementEuro, statementLanguage, statementTexts } from './statement-texts.js';

const inPdf = (pdf: Buffer, text: string) => pdf.toString('latin1').includes(pdfString(text).slice(1, -1));

/** Every character a PDF line can hold: printable ASCII, Latin-1 and the few WinAnsi extras pdfString maps. */
const WIN_ANSI = /^[\x20-\x7e\xa0-\xff€·•–’]*$/;

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value === 'function') return [];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

describe('statement PDFs in the app language (D132)', () => {
  it('keeps the English statement exactly as before', () => {
    const en = statementTexts('en');
    expect(en.earningsTitle('November 2026')).toBe('Earnings statement · November 2026');
    expect(en.status).toEqual({ pending: 'Pending', ready: 'Ready', paid: 'Paid', on_hold: 'On hold', stand_in: 'Stand-in' });
    expect(en.commissionPct(18)).toBe('MISK commission 18%');
    expect(en.taxTitle(2025)).toBe('Yearly statement for taxes · 2025');
    expect(statementEuro('en')(4000)).toBe('€40.00');
    expect(statementEuro('en')(-720)).toBe('-€7.20');
    expect(statementDate('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }, new Date('2026-11-05T12:00:00Z'))).toBe('5 Nov');
  });

  it('writes German and Albanian amounts, dates and words, all printable in the PDF', () => {
    expect(statementEuro('de')(4000)).toBe('40,00 €');
    expect(statementEuro('de')(-720)).toBe('-7,20 €');
    // Albanian groups thousands with a space or not at all, depending on the ICU version of Node.
    expect(statementEuro('sq')(123456)).toMatch(/^1[\s.]?234,56\s€$/u);
    expect(statementDate('de', { month: 'long', timeZone: 'UTC' }, new Date('2026-03-15T12:00:00Z'))).toBe('März');
    expect(statementTexts('de').status.paid).toBe('Bezahlt');
    expect(statementTexts('sq').status.paid).toBe('Paguar');
    for (const language of LANGUAGES) {
      const texts = statementTexts(language);
      const words = [
        ...strings(texts),
        texts.earningsTitle('x'),
        texts.page(2),
        texts.commissionPct(18),
        texts.toBank('3000'),
        texts.taxTitle(2025),
        texts.createdOn('x'),
        texts.total(2025),
        texts.earningsDocument('2026-11'),
        texts.taxDocument(2025),
        statementEuro(language)(-123456),
        ...Array.from({ length: 12 }, (_, m) =>
          statementDate(language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }, new Date(Date.UTC(2026, m, 15))),
        ),
      ];
      for (const word of words) expect(word, `${language}: ${word}`).toMatch(WIN_ANSI);
    }
  });

  it('takes the language the app asked for, otherwise the request language', () => {
    expect(statementLanguage('sq', 'de')).toBe('sq');
    expect(statementLanguage(undefined, 'de')).toBe('de');
    expect(statementLanguage('fr', 'en')).toBe('en');
  });

  it('renders both PDFs in German with the same layout', () => {
    const statement: Statement = {
      month: '2026-03',
      proName: 'Daniel',
      items: [],
      payouts: [{ id: 'p1', paidOn: '2026-03-13', amountCents: 3280, bankLast4: '3000' }],
    };
    const pdf = statementPdf(statement, 'Europe/Berlin', 'de');
    for (const text of ['Verdienstabrechnung · März 2026', 'Keine Aufträge oder Planbesuche in diesem Monat.', '32,80 €']) {
      expect(inPdf(pdf, text), text).toBe(true);
    }
    const tax = taxStatementPdf(
      {
        year: 2025,
        proName: '',
        months: [{ month: 3, grossCents: 4000, commissionCents: 720, tipsCents: 410, netCents: 3690 }],
        total: { grossCents: 4000, commissionCents: 720, tipsCents: 410, netCents: 3690 },
      } satisfies TaxStatement,
      '2026-01-02',
      'sq',
    );
    expect(inPdf(tax, statementTexts('sq').taxTitle(2025))).toBe(true);
    expect(inPdf(tax, statementTexts('sq').taxProFallback)).toBe(true);
    // The columns are where they were, so the PDFs look the same in every language.
    expect(TAX_STATEMENT_COLUMNS).toEqual({ month: 40, gross: 300, commission: 385, tips: 465, net: 555 });
    expect(STATEMENT_COLUMNS.youGet).toBe(555);
  });
});
