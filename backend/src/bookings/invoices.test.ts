import {
  approvedPro,
  call,
  createTestContext,
  FILES,
  resetDatabase,
  seedMarket,
  signIn,
  signInAdmin,
  upload,
  type Market,
  type TestContext,
} from '../../test/helpers.js';
import { invoiceAmounts, invoiceNumber, invoicePage, normalizeVatId, vatInside, type InvoiceContent } from './invoices.js';
import { settleTick } from './lifecycle.js';

let t: TestContext;
let market: Market;
let customer: string;
let admin: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  customer = await signIn(t, '+4915100000001', 'customer', 'Sara');
  admin = await signInAdmin(t);
});

const ISSUER = { invoiceIssuerName: 'MISK GmbH', invoiceIssuerAddress: 'Linienstraße 1\n10115 Berlin\nGermany', vatNumber: 'DE123456789' };

async function setUpInvoices(body: Record<string, unknown> = ISSUER) {
  const response = await call(t, 'PATCH', '/admin/settings', { cookie: admin, body });
  expect(response.statusCode).toBe(200);
  return response.json().settings;
}

/** A mowing job (€45.50 + €2.90 fee) finished and charged a day later. */
async function chargedJob(): Promise<string> {
  const pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
  const slots = (await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie: customer })).json().slots as {
    startsAt: string;
    available: boolean;
  }[];
  const startsAt = slots.find((s) => s.available)?.startsAt;
  const booked = await call(t, 'POST', '/bookings', {
    cookie: customer,
    body: { serviceId: market.mowing, size: 'M', address: '12 Linden Street', postcode: '10115', startsAt },
  });
  expect(booked.statusCode).toBe(201);
  const offer = (await call(t, 'GET', '/pro/offers', { cookie: pro.cookie })).json().offers[0];
  await call(t, 'POST', `/pro/offers/${offer.id}/accept`, { cookie: pro.cookie });
  const bookingId = offer.bookingId as string;
  for (const status of ['on_the_way', 'working'])
    await call(t, 'POST', `/pro/jobs/${bookingId}/status`, { cookie: pro.cookie, body: { status } });
  await upload(t, `/pro/jobs/${bookingId}/photos`, pro.cookie, FILES.png);
  await call(t, 'POST', `/pro/jobs/${bookingId}/complete`, { cookie: pro.cookie });
  await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [bookingId]);
  await settleTick(t.deps);
  return bookingId;
}

const invoices = async (bookingId: string) =>
  (
    await t.pool.query<{ kind: string; number: string; content: InvoiceContent }>(
      'SELECT kind, number::text, content FROM invoices WHERE booking_id = $1 ORDER BY number',
      [bookingId],
    )
  ).rows;

describe('invoice amounts', () => {
  it('finds the VAT inside a price that includes it', () => {
    expect(vatInside(11900, 1900)).toEqual({ netCents: 10000, vatCents: 1900 });
    expect(vatInside(4840, 1900)).toEqual({ netCents: 4067, vatCents: 773 });
    expect(vatInside(1000, 810)).toEqual({ netCents: 925, vatCents: 75 });
    expect(vatInside(1000, 0)).toEqual({ netCents: 1000, vatCents: 0 });
  });

  it('leaves out the tip, takes promo codes off the price and treats a gift card as a payment', () => {
    const lines = [
      { label: 'Lawn mowing, medium job', cents: 4550, kind: 'job' as const },
      { label: 'Gift card GIFT-ABCD-EFGH', cents: -2500, kind: 'promo' as const },
      { label: 'Service fee', cents: 290, kind: 'fee' as const },
      { label: 'Tip', cents: 500, kind: 'tip' as const },
    ];
    const gift = invoiceAmounts({ lines, promoCode: 'GIFT-ABCD-EFGH', promoKind: 'gift_card' }, 1900);
    expect(gift.lines.map((l) => l.label)).toEqual(['Lawn mowing, medium job', 'Service fee']);
    expect(gift).toMatchObject({
      totalCents: 4840,
      vatCents: 773,
      netCents: 4067,
      giftCard: { code: 'GIFT-ABCD-EFGH', cents: 2500 },
      paidCents: 2340,
    });

    const promo = invoiceAmounts(
      { lines: lines.map((l) => (l.kind === 'promo' ? { ...l, label: 'Promo code SPRING' } : l)), promoCode: 'SPRING', promoKind: 'promo' },
      1900,
    );
    expect(promo).toMatchObject({ totalCents: 2340, giftCard: null, paidCents: 2340 });
  });

  it('numbers invoices and credit notes and tidies VAT IDs', () => {
    expect(invoiceNumber('invoice', 42)).toBe('INV-000042');
    expect(invoiceNumber('credit_note', '1234567')).toBe('CN-1234567');
    expect(normalizeVatId('  de123456789 ')).toBe('DE123456789');
    expect(normalizeVatId('   ')).toBeNull();
  });

  it('prints a credit note with negative amounts and the invoice it cancels', () => {
    const content: InvoiceContent = {
      number: 'CN-000002',
      kind: 'credit_note',
      credits: 'INV-000001',
      issuedAt: '2026-12-09T10:00:00.000Z',
      serviceDate: '2026-12-08T10:00:00.000Z',
      bookingNumber: 'B-1001',
      serviceName: 'Lawn mowing',
      issuer: { name: 'MISK GmbH', address: 'Street 1\nBerlin', vatNumber: 'DE123456789' },
      customer: { name: 'Acme GmbH', address: 'Road 2', vatId: 'DE999999999' },
      lines: [{ label: 'Lawn mowing, medium job', cents: 4550 }],
      vatRateBp: 1900,
      totalCents: 4550,
      netCents: 3824,
      vatCents: 726,
      giftCard: null,
      paidCents: 4550,
      paymentMethod: 'Visa •••• 4242',
    };
    const texts = invoicePage(content, 'Europe/Berlin').map((line) => line.text);
    expect(texts).toEqual(
      expect.arrayContaining(['Credit note CN-000002', 'Cancels invoice INV-000001', '-€45.50', 'VAT 19%', 'VAT ID: DE999999999']),
    );
  });
});

describe('VAT invoices', () => {
  it('is not offered until Settings has the company name, address and VAT number', async () => {
    const bookingId = await chargedJob();
    expect((await call(t, 'GET', '/account/billing', { cookie: customer })).json()).toMatchObject({ invoicesAvailable: false });
    expect((await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer })).json()).toEqual({
      error: 'invoices_not_set_up',
    });
    expect(await invoices(bookingId)).toEqual([]);
    expect((await call(t, 'GET', `/bookings/${bookingId}/receipt`, { cookie: customer })).json().invoiceAvailable).toBe(false);
    await setUpInvoices();
    expect((await call(t, 'GET', `/bookings/${bookingId}/receipt`, { cookie: customer })).json().invoiceAvailable).toBe(true);
  });

  it('issues one invoice with the customer’s invoice details, the same on every download', async () => {
    await setUpInvoices();
    const saved = await call(t, 'PUT', '/account/billing', {
      cookie: customer,
      body: { billingName: '  Acme   GmbH ', billingAddress: ' Hauptstraße 5 \n\n 10117 Berlin ', billingVatId: ' de 999 999 999' },
    });
    expect(saved.json()).toEqual({
      billing: { billingName: 'Acme GmbH', billingAddress: 'Hauptstraße 5\n10117 Berlin', billingVatId: 'DE 999 999 999' },
      invoicesAvailable: true,
    });
    const bookingId = await chargedJob();

    const first = await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('application/pdf');
    expect(first.headers['content-disposition']).toBe('attachment; filename="misk-INV-000001.pdf"');
    expect(first.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');

    const [invoice] = await invoices(bookingId);
    expect(invoice?.content).toMatchObject({
      number: 'INV-000001',
      kind: 'invoice',
      issuer: { name: 'MISK GmbH', vatNumber: 'DE123456789' },
      customer: { name: 'Acme GmbH', address: 'Hauptstraße 5\n10117 Berlin', vatId: 'DE 999 999 999' },
      vatRateBp: 1900,
      totalCents: 4840,
      netCents: 4067,
      vatCents: 773,
      giftCard: null,
    });

    // Later changes never touch an issued invoice.
    await call(t, 'PUT', '/account/billing', { cookie: customer, body: { billingName: null, billingAddress: null, billingVatId: null } });
    await setUpInvoices({ vatRateBp: 700 });
    await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer });
    const again = await invoices(bookingId);
    expect(again).toHaveLength(1);
    expect(again[0]?.content).toEqual(invoice?.content);
  });

  it('uses the customer’s own name and the booking’s address without invoice details', async () => {
    await setUpInvoices();
    const bookingId = await chargedJob();
    await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer });
    expect((await invoices(bookingId))[0]?.content.customer).toEqual({ name: 'Sara', address: '12 Linden Street, 10115', vatId: null });
  });

  it('adds a credit note when the booking is refunded after the invoice, and the team can download both', async () => {
    await setUpInvoices();
    const bookingId = await chargedJob();
    await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer });
    expect((await call(t, 'POST', `/admin/bookings/${bookingId}/refund`, { cookie: admin })).statusCode).toBe(200);

    const both = await call(t, 'GET', `/admin/bookings/${bookingId}/invoice.pdf`, { cookie: admin });
    expect(both.statusCode).toBe(200);
    expect(both.headers['content-disposition']).toBe('attachment; filename="misk-CN-000002.pdf"');
    const rows = await invoices(bookingId);
    expect(rows.map((r) => [r.kind, r.content.number, r.content.credits])).toEqual([
      ['invoice', 'INV-000001', null],
      ['credit_note', 'CN-000002', 'INV-000001'],
    ]);
    expect(rows[1]?.content.totalCents).toBe(4840);
    expect((await call(t, 'GET', `/bookings/${bookingId}/receipt`, { cookie: customer })).json().invoiceAvailable).toBe(true);
    // Downloading again issues nothing new, even after the company details are cleared: they are on the invoice.
    await setUpInvoices({ vatNumber: null });
    expect((await call(t, 'GET', `/bookings/${bookingId}/receipt`, { cookie: customer })).json().invoiceAvailable).toBe(true);
    await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer });
    expect(await invoices(bookingId)).toHaveLength(2);
  });

  it('has nothing to invoice before payment, after a refund with no invoice, or for another customer', async () => {
    await setUpInvoices();
    const bookingId = await chargedJob();
    const other = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect((await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: other })).statusCode).toBe(404);

    await t.pool.query("UPDATE bookings SET payment_status = 'held' WHERE id = $1", [bookingId]);
    expect((await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer })).json()).toEqual({ error: 'not_invoiceable' });
    await t.pool.query("UPDATE bookings SET payment_status = 'refunded' WHERE id = $1", [bookingId]);
    expect((await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer })).json()).toEqual({ error: 'not_invoiceable' });
    expect(await invoices(bookingId)).toEqual([]);
  });

  it('checks invoice details and the settings', async () => {
    const put = (body: unknown) => call(t, 'PUT', '/account/billing', { cookie: customer, body });
    expect((await put({ billingName: null, billingAddress: null, billingVatId: '12345' })).json()).toEqual({ error: 'invalid_vat_id' });
    expect((await put({ billingName: null, billingAddress: '1\n2\n3\n4\n5\n6\n7', billingVatId: null })).json()).toEqual({
      error: 'billing_address_lines',
    });
    expect((await put({ billingName: 'x'.repeat(121), billingAddress: null, billingVatId: null })).statusCode).toBe(400);
    expect((await put({ billingName: 'Acme' })).statusCode).toBe(400);

    const patch = (body: unknown) => call(t, 'PATCH', '/admin/settings', { cookie: admin, body });
    expect((await patch({ vatRateBp: 2701 })).statusCode).toBe(400);
    expect((await patch({ vatNumber: '123 not valid' })).json()).toEqual({ error: 'invalid_vat_id' });
    const settings = await setUpInvoices({ ...ISSUER, vatNumber: ' de123456789 ', vatRateBp: 810 });
    expect(settings).toMatchObject({
      vatRateBp: 810,
      vatNumber: 'DE123456789',
      invoiceIssuerAddress: 'Linienstraße 1\n10115 Berlin\nGermany',
    });
    expect((await setUpInvoices({ vatNumber: null })).vatNumber).toBeNull();
    const logged = await t.pool.query("SELECT action FROM admin_activity WHERE action IN ('vat_rate', 'invoice_details') ORDER BY id");
    expect(logged.rows.map((r) => r.action)).toEqual(['invoice_details', 'vat_rate', 'invoice_details']);
  });
});
