import type { FastifyInstance, FastifyReply } from 'fastify';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction, type Queryable } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { renderPdf, type PdfLine } from './pdf.js';
import { loadReceipt, type Receipt } from './receipt.js';

/**
 * VAT invoices for customers (D146, answers Q8). Prices are final consumer prices including VAT, so an invoice shows
 * each line as charged and works out the net amount and the VAT in it at the one rate set in Settings.
 *
 * - An invoice is issued the first time it is asked for, once the booking is paid, and never changes after: its
 *   content (MISK's details, the customer's invoice details, the lines and amounts) is kept as printed.
 * - A refund after that is a credit note referring to the invoice, issued the same way. A booking refunded before
 *   any invoice was issued has nothing to invoice.
 * - A tip goes to the pro in full and is not MISK's revenue, so it is not on the invoice.
 * - A gift card (D141) is a voucher for any service: VAT is due when it is used, on the full price, so the invoice
 *   shows it as a payment below the total. Promo codes and referral credit are real discounts and lower the price.
 */
export const BILLING_NAME_MAX = 120;
export const BILLING_ADDRESS_MAX = 300;
/** "DE123456789", "CHE-123.456.789", "ATU12345678": two letters, then letters, digits, spaces, dots or dashes. */
export const VAT_ID_PATTERN = /^[A-Z]{2}[A-Z0-9 .-]{2,18}$/;

export interface InvoiceLine {
  label: string;
  cents: number;
}

export interface InvoiceContent {
  number: string;
  kind: 'invoice' | 'credit_note';
  /** For a credit note: the number of the invoice it cancels. */
  credits: string | null;
  issuedAt: string;
  serviceDate: string;
  bookingNumber: string;
  serviceName: string;
  issuer: { name: string; address: string; vatNumber: string };
  customer: { name: string; address: string; vatId: string | null };
  lines: InvoiceLine[];
  vatRateBp: number;
  /** The price the VAT is in: the lines added up. */
  totalCents: number;
  netCents: number;
  vatCents: number;
  /** Paid with a gift card (a voucher, not a discount), and what was left to pay by card. */
  giftCard: { code: string; cents: number } | null;
  paidCents: number;
  paymentMethod: string | null;
}

/** Normalises a VAT ID as typed: upper case, without surrounding spaces. Null when empty. */
export function normalizeVatId(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toUpperCase() ?? '';
  return trimmed ? trimmed : null;
}

/** The VAT inside a price that includes it, rounded to the cent; the net amount is the rest. */
export function vatInside(totalCents: number, rateBp: number): { netCents: number; vatCents: number } {
  const vatCents = Math.round((totalCents * rateBp) / (10_000 + rateBp));
  return { netCents: totalCents - vatCents, vatCents };
}

/** The invoice's lines and amounts from the receipt: no tip, and a gift card as a payment rather than a discount. */
export function invoiceAmounts(receipt: Pick<Receipt, 'lines' | 'promoCode' | 'promoKind'>, rateBp: number) {
  const lines: InvoiceLine[] = [];
  let giftCard: InvoiceContent['giftCard'] = null;
  for (const line of receipt.lines) {
    if (line.kind === 'tip') continue;
    if (line.kind === 'promo' && receipt.promoKind === 'gift_card' && receipt.promoCode) {
      giftCard = { code: receipt.promoCode, cents: -line.cents };
      continue;
    }
    lines.push({ label: line.label, cents: line.cents });
  }
  const totalCents = lines.reduce((sum, line) => sum + line.cents, 0);
  return { lines, totalCents, ...vatInside(totalCents, rateBp), giftCard, paidCents: totalCents - (giftCard?.cents ?? 0) };
}

export const invoiceNumber = (kind: 'invoice' | 'credit_note', number: number | string) =>
  `${kind === 'invoice' ? 'INV' : 'CN'}-${String(number).padStart(6, '0')}`;

interface Issuer {
  vatRateBp: number;
  name: string | null;
  address: string | null;
  vatNumber: string | null;
}

async function loadIssuer(db: Queryable): Promise<Issuer> {
  return onlyRow(
    await db.query<Issuer>(
      `SELECT vat_rate_bp AS "vatRateBp", invoice_issuer_name AS name, invoice_issuer_address AS address, vat_number AS "vatNumber" FROM settings`,
    ),
  );
}

/** Whether Settings has what an invoice must show. */
export const invoicesReady = (issuer: Issuer) => Boolean(issuer.name && issuer.address && issuer.vatNumber);

/** Whether invoices can be downloaded at all; the app shows the Invoice button only then. */
export async function invoicesAvailable(db: Queryable): Promise<boolean> {
  return invoicesReady(await loadIssuer(db));
}

const money = (cents: number) => `${cents < 0 ? '-' : ''}€${(Math.abs(cents) / 100).toFixed(2)}`;
const day = (iso: string, timezone: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: timezone }).format(new Date(iso));
const percent = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : bp % 10 === 0 ? 1 : 2)}%`;

/** One A4 page for an invoice or a credit note. A credit note shows the same lines as negative amounts. */
export function invoicePage(content: InvoiceContent, timezone: string): PdfLine[] {
  const left = 56;
  const right = 539;
  const sign = content.kind === 'credit_note' ? -1 : 1;
  const title = content.kind === 'invoice' ? 'Invoice' : 'Credit note';
  const out: PdfLine[] = [
    { text: content.issuer.name, x: left, y: 72, size: 16, bold: true },
    ...content.issuer.address.split('\n').map((text, i) => ({ text, x: left, y: 90 + i * 13, size: 9 })),
    { text: `VAT number: ${content.issuer.vatNumber}`, x: left, y: 90 + content.issuer.address.split('\n').length * 13, size: 9 },
    { text: `${title} ${content.number}`, x: right, y: 72, size: 13, bold: true, align: 'right' },
    { text: `Date of issue: ${day(content.issuedAt, timezone)}`, x: right, y: 90, size: 9, align: 'right' },
    { text: `Date of service: ${day(content.serviceDate, timezone)}`, x: right, y: 103, size: 9, align: 'right' },
    { text: `Booking ${content.bookingNumber}`, x: right, y: 116, size: 9, align: 'right' },
    ...(content.credits ? [{ text: `Cancels invoice ${content.credits}`, x: right, y: 129, size: 9, align: 'right' as const }] : []),
  ];
  let y = 176;
  out.push({ text: 'Billed to', x: left, y, size: 9, bold: true });
  y += 15;
  for (const text of [content.customer.name, ...content.customer.address.split('\n')]) {
    out.push({ text, x: left, y, size: 10 });
    y += 14;
  }
  if (content.customer.vatId) {
    out.push({ text: `VAT ID: ${content.customer.vatId}`, x: left, y, size: 10 });
    y += 14;
  }
  y += 16;
  out.push(
    { text: content.serviceName, x: left, y, size: 12, bold: true },
    { text: 'Amount incl. VAT', x: right, y, size: 9, align: 'right' },
  );
  y += 8;
  out.push({ text: '', x: left, y, rule: true });
  y += 20;
  for (const line of content.lines) {
    out.push({ text: line.label, x: left, y, size: 10 }, { text: money(sign * line.cents), x: right, y, size: 10, align: 'right' });
    y += 18;
  }
  out.push({ text: '', x: left, y: y - 6, rule: true });
  y += 12;
  const summary: [string, number, boolean][] = [
    ['Net amount', content.netCents, false],
    [`VAT ${percent(content.vatRateBp)}`, content.vatCents, false],
    ['Total', content.totalCents, true],
  ];
  for (const [label, cents, bold] of summary) {
    out.push(
      { text: label, x: 340, y, size: bold ? 12 : 10, bold },
      { text: money(sign * cents), x: right, y, size: bold ? 12 : 10, bold, align: 'right' },
    );
    y += bold ? 22 : 16;
  }
  if (content.giftCard) {
    out.push(
      { text: `Paid with gift card ${content.giftCard.code}`, x: 340, y, size: 10 },
      { text: money(sign * content.giftCard.cents), x: right, y, size: 10, align: 'right' },
    );
    y += 16;
    out.push(
      { text: content.kind === 'invoice' ? 'Paid by card' : 'Refunded to card', x: 340, y, size: 10 },
      { text: money(sign * content.paidCents), x: right, y, size: 10, align: 'right' },
    );
    y += 16;
  }
  y += 14;
  if (content.paymentMethod) {
    out.push({ text: `Payment method: ${content.paymentMethod}`, x: left, y, size: 9 });
    y += 14;
  }
  out.push({
    text:
      content.kind === 'invoice'
        ? 'Paid in full. Prices include VAT.'
        : `The amount of invoice ${content.credits ?? ''} was refunded in full.`,
    x: left,
    y,
    size: 9,
  });
  return out;
}

interface Party {
  customerId: string;
  firstName: string | null;
  lastName: string | null;
  billingName: string | null;
  billingAddress: string | null;
  billingVatId: string | null;
  completedAt: Date | null;
  startsAt: Date;
}

/**
 * The invoice of a booking, and its credit note when it was refunded after the invoice, issuing what is missing.
 * Locks the booking, so two downloads at once never issue two invoices. Throws when there is nothing to invoice.
 */
export async function issueInvoices(
  ctx: Pick<AppContext, 'pool'>,
  bookingId: string,
  customerId: string | null,
): Promise<InvoiceContent[]> {
  return withTransaction(ctx.pool, async (client) => {
    const party = await client.query<Party>(
      `SELECT b.customer_id AS "customerId", u.first_name AS "firstName", u.last_name AS "lastName", u.billing_name AS "billingName",
         u.billing_address AS "billingAddress", u.billing_vat_id AS "billingVatId", b.completed_at AS "completedAt", b.starts_at AS "startsAt"
       FROM bookings b JOIN users u ON u.id = b.customer_id
       WHERE b.id = $1 AND ($2::uuid IS NULL OR b.customer_id = $2) FOR UPDATE OF b`,
      [bookingId, customerId],
    );
    const p = party.rows[0];
    if (!p) throw notFound();
    const issued = await client.query<{ id: string; kind: 'invoice' | 'credit_note'; content: InvoiceContent }>(
      'SELECT id, kind, content FROM invoices WHERE booking_id = $1 ORDER BY number',
      [bookingId],
    );
    const invoice = issued.rows.find((row) => row.kind === 'invoice');
    const creditNote = issued.rows.find((row) => row.kind === 'credit_note');
    // Read without a payment provider: an invoice never waits for one, and the method is on the booking once known.
    const receipt = await loadReceipt(client, bookingId, p.customerId);
    if (!receipt) throw conflict('not_invoiceable');
    if (!invoice && receipt.state !== 'paid') throw conflict('not_invoiceable');
    if (invoice && (creditNote || receipt.state !== 'refunded')) {
      return [invoice.content, ...(creditNote ? [creditNote.content] : [])];
    }

    async function issue(
      kind: 'invoice' | 'credit_note',
      base: Omit<InvoiceContent, 'number' | 'kind' | 'credits' | 'issuedAt'>,
      credits?: { id: string; number: string },
    ) {
      const inserted = await client.query<{ id: string; number: string; issuedAt: Date }>(
        `INSERT INTO invoices (booking_id, kind, credits, content) VALUES ($1, $2, $3, '{}') RETURNING id, number::text, issued_at AS "issuedAt"`,
        [bookingId, kind, credits?.id ?? null],
      );
      const row = onlyRow(inserted);
      const content: InvoiceContent = {
        ...base,
        number: invoiceNumber(kind, row.number),
        kind,
        credits: credits?.number ?? null,
        issuedAt: row.issuedAt.toISOString(),
      };
      await client.query('UPDATE invoices SET content = $2 WHERE id = $1', [row.id, JSON.stringify(content)]);
      return { id: row.id, content };
    }

    let first = invoice ? { id: invoice.id, content: invoice.content } : null;
    if (!first) {
      // Only a new invoice needs MISK's details; a credit note repeats the invoice as it was printed.
      const issuer = await loadIssuer(client);
      if (!invoicesReady(issuer)) throw conflict('invoices_not_set_up');
      const amounts = invoiceAmounts(receipt, issuer.vatRateBp);
      const ownName = [p.firstName, p.lastName].filter(Boolean).join(' ') || 'Customer';
      first = await issue('invoice', {
        serviceDate: (p.completedAt ?? p.startsAt).toISOString(),
        bookingNumber: receipt.bookingNumber,
        serviceName: receipt.serviceName,
        issuer: { name: issuer.name ?? '', address: issuer.address ?? '', vatNumber: issuer.vatNumber ?? '' },
        customer: { name: p.billingName ?? ownName, address: p.billingAddress ?? receipt.address, vatId: p.billingVatId },
        vatRateBp: issuer.vatRateBp,
        paymentMethod: receipt.paymentMethod?.label ?? null,
        ...amounts,
      });
    }
    if (receipt.state !== 'refunded') return [first.content];
    // A credit note repeats the invoice it cancels, as it was printed.
    const printed = first.content;
    const credit = await issue(
      'credit_note',
      {
        serviceDate: printed.serviceDate,
        bookingNumber: printed.bookingNumber,
        serviceName: printed.serviceName,
        issuer: printed.issuer,
        customer: printed.customer,
        lines: printed.lines,
        vatRateBp: printed.vatRateBp,
        totalCents: printed.totalCents,
        netCents: printed.netCents,
        vatCents: printed.vatCents,
        giftCard: printed.giftCard,
        paidCents: printed.paidCents,
        paymentMethod: printed.paymentMethod,
      },
      { id: first.id, number: printed.number },
    );
    return [first.content, credit.content];
  });
}

function sendPdf(reply: FastifyReply, pdf: Buffer, filename: string) {
  return reply
    .header('content-type', 'application/pdf')
    .header('content-disposition', `attachment; filename="${filename}"`)
    .header('cache-control', 'private, no-store')
    .send(pdf);
}

const billingBody = {
  type: 'object',
  required: ['billingName', 'billingAddress', 'billingVatId'],
  additionalProperties: false,
  properties: {
    billingName: { type: ['string', 'null'], maxLength: BILLING_NAME_MAX },
    billingAddress: { type: ['string', 'null'], maxLength: BILLING_ADDRESS_MAX },
    billingVatId: { type: ['string', 'null'], maxLength: 24 },
  },
} as const;

export async function invoiceRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards, config } = ctx;

  // The customer's invoice details, printed on invoices issued from then on (an issued invoice never changes).
  app.get('/account/billing', { preHandler: guards.customer }, async (request) => {
    const found = await pool.query(
      `SELECT billing_name AS "billingName", billing_address AS "billingAddress", billing_vat_id AS "billingVatId" FROM users WHERE id = $1`,
      [currentUser(request).id],
    );
    return { billing: onlyRow(found), invoicesAvailable: await invoicesAvailable(pool) };
  });

  app.put<{ Body: { billingName: string | null; billingAddress: string | null; billingVatId: string | null } }>(
    '/account/billing',
    { preHandler: guards.customer, schema: { body: billingBody } },
    async (request) => {
      const name = request.body.billingName?.trim().replace(/\s+/g, ' ') || null;
      const lines = (request.body.billingAddress ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length > 6) throw badRequest('billing_address_lines');
      const address = lines.length ? lines.join('\n') : null;
      const vatId = normalizeVatId(request.body.billingVatId);
      if (vatId && !VAT_ID_PATTERN.test(vatId)) throw badRequest('invalid_vat_id');
      const updated = await pool.query(
        `UPDATE users SET billing_name = $2, billing_address = $3, billing_vat_id = $4 WHERE id = $1
         RETURNING billing_name AS "billingName", billing_address AS "billingAddress", billing_vat_id AS "billingVatId"`,
        [currentUser(request).id, name, address, vatId],
      );
      request.log.info({ event: 'billing_details_changed', userId: currentUser(request).id });
      return { billing: onlyRow(updated), invoicesAvailable: await invoicesAvailable(pool) };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/bookings/:id/invoice.pdf',
    { preHandler: guards.customer, schema: { params: uuidParams } },
    async (request, reply) => {
      const pages = await issueInvoices(ctx, request.params.id, currentUser(request).id);
      const last = pages[pages.length - 1] as InvoiceContent;
      request.log.info({ event: 'invoice_downloaded', bookingId: request.params.id, number: last.number });
      return sendPdf(
        reply,
        renderPdf(
          pages.map((page) => invoicePage(page, config.timezone)),
          `MISK ${pages.map((p) => p.number).join(', ')}`,
        ),
        `misk-${last.number}.pdf`,
      );
    },
  );

  // The same document for the team, e.g. to send it again to a business that lost it.
  app.get<{ Params: { id: string } }>(
    '/admin/bookings/:id/invoice.pdf',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request, reply) => {
      const pages = await issueInvoices(ctx, request.params.id, null);
      const last = pages[pages.length - 1] as InvoiceContent;
      request.log.info({
        event: 'invoice_downloaded_by_team',
        bookingId: request.params.id,
        number: last.number,
        by: currentUser(request).id,
      });
      return sendPdf(
        reply,
        renderPdf(
          pages.map((page) => invoicePage(page, config.timezone)),
          `MISK ${pages.map((p) => p.number).join(', ')}`,
        ),
        `misk-${last.number}.pdf`,
      );
    },
  );
}
