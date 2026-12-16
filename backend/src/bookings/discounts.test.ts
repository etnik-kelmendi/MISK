import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { proShareCents } from '../catalogue/pricing.js';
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
import { discountCents, discountLimit } from './discounts.js';
import type { InvoiceContent } from './invoices.js';
import { settleTick } from './lifecycle.js';
import { loadReceipt } from './receipt.js';

/** A mowing job, size M: €45.50, with the €2.90 service fee and the pro's 82% share (test/helpers.ts). */
const JOB = 4550;
const FEE = 290;
const PRO_SHARE = proShareCents(JOB, 82);

let t: TestContext;
let market: Market;
let customer: string;
let admin: string;
let pro: { cookie: string };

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
  pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
});

const discount = (bookingId: string, body: Record<string, unknown>, cookie = admin) =>
  call(t, 'POST', `/admin/bookings/${bookingId}/discount`, { cookie, body: { reason: 'Pro arrived late', ...body } });
const errorOf = (response: LightMyRequestResponse) => response.json().error as string;

async function teamMember(username: string, role: string) {
  const cookie = await signInAdmin(t, username);
  await t.pool.query('UPDATE users SET admin_role = $2 WHERE username = $1', [username, role]);
  return cookie;
}

/** A booking paid by a held card, still looking for a pro. */
async function book(): Promise<string> {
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
  return booked.json().booking.id as string;
}

/** A booking a pro accepted and finished; the money is still held for 24 hours. */
async function finishedJob(): Promise<string> {
  await book();
  const offer = (await call(t, 'GET', '/pro/offers', { cookie: pro.cookie })).json().offers[0];
  await call(t, 'POST', `/pro/offers/${offer.id}/accept`, { cookie: pro.cookie });
  const bookingId = offer.bookingId as string;
  for (const status of ['on_the_way', 'working'])
    await call(t, 'POST', `/pro/jobs/${bookingId}/status`, { cookie: pro.cookie, body: { status } });
  await upload(t, `/pro/jobs/${bookingId}/photos`, pro.cookie, FILES.png);
  await call(t, 'POST', `/pro/jobs/${bookingId}/complete`, { cookie: pro.cookie });
  return bookingId;
}

/** Lets the 24 hours pass and runs the charge. */
async function charge(bookingId: string) {
  await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [bookingId]);
  await settleTick(t.deps);
}

async function chargedJob(): Promise<string> {
  const bookingId = await finishedJob();
  await charge(bookingId);
  return bookingId;
}

const intentOf = async (bookingId: string) => {
  const id =
    (await t.pool.query<{ id: string }>('SELECT payment_intent_id AS id FROM bookings WHERE id = $1', [bookingId])).rows[0]?.id ?? '';
  const intent = t.fake.intents.get(id);
  if (!intent) throw new Error(`No payment for ${bookingId}`);
  return intent;
};
const payouts = async (bookingId: string) =>
  (
    await t.pool.query<{ amount: number; status: string }>('SELECT amount_cents AS amount, status FROM payouts WHERE booking_id = $1', [
      bookingId,
    ])
  ).rows;
const logged = async (bookingId: string) =>
  (
    await t.pool.query<{ details: Record<string, unknown>; adminId: string | null }>(
      'SELECT details, admin_id AS "adminId" FROM booking_admin_actions WHERE booking_id = $1 AND action = \'discounted\' ORDER BY id',
      [bookingId],
    )
  ).rows;
const customerTexts = async () =>
  (await t.pool.query<{ body: string }>("SELECT body FROM notifications WHERE kind = 'team_message' ORDER BY created_at")).rows;
const teamDiscount = async (bookingId: string) =>
  (await t.pool.query<{ cents: number }>('SELECT admin_discount_cents AS cents FROM bookings WHERE id = $1', [bookingId])).rows[0]?.cents;

describe('discount rules', () => {
  const money = {
    status: 'completed',
    paymentStatus: 'held',
    priceCents: JOB,
    feeCents: FEE,
    discountCents: 0,
    refundedCents: 0,
    invoiced: false,
  };

  it('takes a percentage of the job price rounded to the cent, or the amount', () => {
    expect(discountCents('percent', 15, JOB)).toBe(683);
    expect(discountCents('percent', 10, 4555)).toBe(456);
    expect(discountCents('percent', 100, JOB)).toBe(JOB);
    expect(discountCents('amount', 500, JOB)).toBe(500);
  });

  it('keeps it off the job price and leaves at least €0.50 to pay', () => {
    expect(discountLimit(money)).toEqual({ maxCents: JOB, appliesTo: 'charge' });
    expect(discountLimit({ ...money, feeCents: 0 })).toEqual({ maxCents: JOB - 50, appliesTo: 'charge' });
    expect(discountLimit({ ...money, discountCents: 1000, paymentStatus: 'captured' })).toEqual({
      maxCents: JOB - 1000,
      appliesTo: 'refund',
    });
    expect(discountLimit({ ...money, refundedCents: JOB })).toEqual({ maxCents: FEE - 50, appliesTo: 'charge' });
  });

  it('is not for unpaid, cancelled, released, refunded or invoiced bookings', () => {
    expect(discountLimit({ ...money, status: 'awaiting_payment', paymentStatus: 'pending' })).toBeNull();
    expect(discountLimit({ ...money, status: 'cancelled' })).toBeNull();
    expect(discountLimit({ ...money, paymentStatus: 'released' })).toBeNull();
    expect(discountLimit({ ...money, paymentStatus: 'refunded' })).toBeNull();
    expect(discountLimit({ ...money, paymentStatus: 'captured', invoiced: true })).toBeNull();
  });
});

describe('adding a discount to a booking (D153)', () => {
  it('before the charge lowers what is taken, and the pro still gets their share of the full price', async () => {
    const bookingId = await finishedJob();
    const response = await discount(bookingId, { kind: 'amount', value: 500 });
    expect(response.statusCode).toBe(200);
    expect(response.json().booking).toMatchObject({
      adminDiscountCents: 500,
      totalCents: JOB + FEE - 500,
      paymentStatus: 'held',
      refundedCents: 0,
      split: { proCents: PRO_SHARE, miskCents: JOB + FEE - 500 - PRO_SHARE },
      discountLimit: { maxCents: JOB - 500, appliesTo: 'charge' },
    });
    await charge(bookingId);
    const intent = await intentOf(bookingId);
    expect(intent).toMatchObject({ status: 'captured', capturedCents: JOB + FEE - 500 });
    expect(await payouts(bookingId)).toEqual([{ amount: PRO_SHARE, status: 'sent' }]);
    // The receipt and the customer's booking show the discount as its own line.
    const receipt = await loadReceipt(
      t.pool,
      bookingId,
      (await t.pool.query('SELECT customer_id FROM bookings WHERE id = $1', [bookingId])).rows[0].customer_id,
    );
    expect(receipt?.lines).toContainEqual({ label: 'MISK discount', cents: -500, kind: 'admin_discount' });
    expect(receipt?.totalCents).toBe(JOB + FEE - 500);
    const seen = (await call(t, 'GET', `/bookings/${bookingId}`, { cookie: customer })).json().booking;
    expect(seen).toMatchObject({ adminDiscountCents: 500, totalCents: JOB + FEE - 500 });
    expect(seen.discountLimit).toBeUndefined();
  });

  it('before a pro is found lowers the hold that is charged later', async () => {
    const bookingId = await book();
    expect((await discount(bookingId, { kind: 'percent', value: 15 })).json().booking).toMatchObject({ adminDiscountCents: 683 });
    expect((await logged(bookingId))[0]?.details).toMatchObject({ amountCents: 683, kind: 'percent', value: 15, appliedTo: 'charge' });
  });

  it('after the charge gives the amount back to the card, keeps the pro paid and lets a later full refund give back the rest', async () => {
    const bookingId = await chargedJob();
    const response = await discount(bookingId, { kind: 'percent', value: 10 });
    expect(response.statusCode).toBe(200);
    expect(response.json().booking).toMatchObject({
      adminDiscountCents: 455,
      totalCents: JOB + FEE - 455,
      paymentStatus: 'captured',
      discountLimit: { maxCents: JOB - 455, appliesTo: 'refund' },
    });
    expect(await intentOf(bookingId)).toMatchObject({ status: 'captured', capturedCents: JOB + FEE, refundedCents: 455 });
    expect(await payouts(bookingId)).toEqual([{ amount: PRO_SHARE, status: 'sent' }]);
    expect((await logged(bookingId))[0]?.details).toMatchObject({ amountCents: 455, appliedTo: 'refund' });
    const stored = await t.pool.query('SELECT applied_to, amount_cents FROM booking_discounts WHERE booking_id = $1', [bookingId]);
    expect(stored.rows).toEqual([{ applied_to: 'refund', amount_cents: 455 }]);

    // A full refund afterwards gives back what is still taken: nothing twice.
    const refund = await call(t, 'POST', `/admin/bookings/${bookingId}/refund`, { cookie: admin });
    expect(refund.json().booking).toMatchObject({ paymentStatus: 'refunded', refundedCents: JOB + FEE - 455 });
    expect((await intentOf(bookingId)).status).toBe('refunded');
    expect((await discount(bookingId, { kind: 'amount', value: 100 })).json()).toEqual({ error: 'not_discountable' });
  });

  it('after a partial refund leaves at least €0.50 of the job paid', async () => {
    const bookingId = await chargedJob();
    // A partial refund of €40 from a reported issue (D126), recorded as the refund path does.
    await t.pool.query('UPDATE bookings SET refunded_cents = 4000 WHERE id = $1', [bookingId]);
    const most = JOB + FEE - 4000 - 50;
    expect(errorOf(await discount(bookingId, { kind: 'amount', value: most + 1 }))).toBe('discount_too_large');
    expect((await discount(bookingId, { kind: 'amount', value: most })).statusCode).toBe(200);
  });

  it('refuses more than the job price, or so much that less than €0.50 is left, also over several discounts', async () => {
    const bookingId = await finishedJob();
    expect(errorOf(await discount(bookingId, { kind: 'amount', value: JOB + 1 }))).toBe('discount_too_large');
    await t.pool.query('UPDATE bookings SET fee_cents = 0 WHERE id = $1', [bookingId]);
    expect(errorOf(await discount(bookingId, { kind: 'percent', value: 100 }))).toBe('discount_too_large');
    expect((await discount(bookingId, { kind: 'amount', value: 4000 })).statusCode).toBe(200);
    expect(errorOf(await discount(bookingId, { kind: 'amount', value: JOB - 4000 - 49 }))).toBe('discount_too_large');
    const last = await discount(bookingId, { kind: 'amount', value: JOB - 4000 - 50 });
    expect(last.json().booking).toMatchObject({ adminDiscountCents: JOB - 50, totalCents: 50, discountLimit: { maxCents: 0 } });
    expect(await logged(bookingId)).toHaveLength(2);
    await charge(bookingId);
    expect((await intentOf(bookingId)).capturedCents).toBe(50);
  });

  it('is not for cancelled, unpaid or unknown bookings, such as a plan visit', async () => {
    const cancelled = await book();
    await call(t, 'POST', `/admin/bookings/${cancelled}/cancel`, { cookie: admin, body: {} });
    expect(errorOf(await discount(cancelled, { kind: 'amount', value: 100 }))).toBe('not_discountable');

    t.fake.setInstantHolds(false);
    const unpaid = await book();
    const refused = await discount(unpaid, { kind: 'amount', value: 100 });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused)).toBe('not_discountable');
    // A plan visit is no one-off booking: its id is not a booking's (visits have their own table).
    expect((await discount(randomUUID(), { kind: 'amount', value: 100 })).statusCode).toBe(404);
    expect(await t.pool.query('SELECT 1 FROM booking_discounts')).toMatchObject({ rowCount: 0 });
  });

  it('is for the roles that may refund: Admin, Operations and Finance, not Support', async () => {
    const bookingId = await book();
    const support = await teamMember('sam.support', 'support');
    const refused = await discount(bookingId, { kind: 'amount', value: 100 }, support);
    expect(refused.statusCode).toBe(403);
    expect(errorOf(refused)).toBe('no_money_access');
    const finance = await teamMember('fiona.finance', 'finance');
    expect((await discount(bookingId, { kind: 'amount', value: 100 }, finance)).statusCode).toBe(200);
    const operations = await teamMember('otto.ops', 'operations');
    expect((await discount(bookingId, { kind: 'amount', value: 100 }, operations)).statusCode).toBe(200);
    expect(await teamDiscount(bookingId)).toBe(200);
    expect(
      (
        await call(t, 'POST', `/admin/bookings/${bookingId}/discount`, {
          cookie: customer,
          body: { kind: 'amount', value: 1, reason: 'x' },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('checks the form: a reason, a percentage up to 100, a known kind', async () => {
    const bookingId = await book();
    expect(errorOf(await discount(bookingId, { kind: 'amount', value: 100, reason: '   ' }))).toBe('reason_required');
    expect(errorOf(await discount(bookingId, { kind: 'percent', value: 101 }))).toBe('promo_percent_invalid');
    expect((await discount(bookingId, { kind: 'amount', value: 100, reason: 'x'.repeat(201) })).statusCode).toBe(400);
    expect((await discount(bookingId, { kind: 'amount', value: 0 })).statusCode).toBe(400);
    expect((await discount(bookingId, { kind: 'fixed', value: 100 })).statusCode).toBe(400);
    expect((await discount(bookingId, { kind: 'amount', value: 10.5 })).statusCode).toBe(400);
    expect(await teamDiscount(bookingId)).toBe(0);
  });

  it('never goes beyond the limits when two are sent at once', async () => {
    const bookingId = await finishedJob();
    const results = await Promise.all([
      discount(bookingId, { kind: 'amount', value: 3000 }),
      discount(bookingId, { kind: 'amount', value: 3000 }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await teamDiscount(bookingId)).toBe(3000);
    expect(await logged(bookingId)).toHaveLength(1);
  });

  it('adds a submit sent twice once, also after the charge', async () => {
    const bookingId = await chargedJob();
    const requestId = randomUUID();
    const results = await Promise.all([
      discount(bookingId, { kind: 'amount', value: 700, requestId }),
      discount(bookingId, { kind: 'amount', value: 700, requestId }),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(results[1]?.json().booking).toMatchObject({ adminDiscountCents: 700 });
    expect(await teamDiscount(bookingId)).toBe(700);
    expect((await intentOf(bookingId)).refundedCents).toBe(700);
    // The same id on another booking is a mistake, not a repeat.
    const other = await book();
    expect((await discount(other, { kind: 'amount', value: 700, requestId })).statusCode).toBe(400);
  });

  it('records nothing when the card cannot be refunded', async () => {
    const bookingId = await chargedJob();
    t.fake.failures.add('refund');
    const failed = await discount(bookingId, { kind: 'amount', value: 500 });
    expect(failed.statusCode).toBe(502);
    expect(errorOf(failed)).toBe('payment_unavailable');
    expect(await teamDiscount(bookingId)).toBe(0);
    expect(await logged(bookingId)).toEqual([]);
  });

  it('is logged with who, the amount and the reason, and tells the customer only when asked', async () => {
    const bookingId = await finishedJob();
    await discount(bookingId, { kind: 'amount', value: 500, reason: '  Pro arrived an hour late  ' });
    expect(await customerTexts()).toEqual([]);
    const adminId = (await t.pool.query("SELECT id FROM users WHERE username = 'admin'")).rows[0].id;
    expect(await logged(bookingId)).toEqual([
      {
        adminId,
        details: {
          amountCents: 500,
          kind: 'amount',
          value: 500,
          reason: 'Pro arrived an hour late',
          appliedTo: 'charge',
          sentToCustomer: false,
        },
      },
    ]);
    const shown = (await call(t, 'GET', `/admin/bookings/${bookingId}`, { cookie: admin })).json().booking;
    expect(shown.actions[0]).toMatchObject({ action: 'discounted', details: { amountCents: 500 } });

    await discount(bookingId, { kind: 'amount', value: 250, sendToCustomer: true });
    const texts = await customerTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]?.body).toContain('discount of €2.50 on B-');
    expect(texts[0]?.body).toContain('that much less is taken from your card');
    // The reason stays with the team.
    expect(texts[0]?.body).not.toContain('late');
  });

  it('takes a discount off a late cancellation charge', async () => {
    const bookingId = await finishedJob();
    // Back to an accepted job that starts in two hours, so the customer's cancellation is late (D34).
    await t.pool.query(
      `UPDATE bookings SET status = 'accepted', completed_at = NULL, starts_at = now() + interval '2 hours', ends_at = now() + interval '3 hours'
       WHERE id = $1`,
      [bookingId],
    );
    await discount(bookingId, { kind: 'amount', value: 1000 });
    const cancelled = await call(t, 'POST', `/bookings/${bookingId}/cancel`, { cookie: customer, body: { acceptLateCharge: true } });
    expect(cancelled.statusCode).toBe(200);
    expect((await intentOf(bookingId)).capturedCents).toBe(JOB + FEE - 1000);
  });
});

describe('discounts and VAT invoices (D146)', () => {
  const ISSUER = { invoiceIssuerName: 'MISK GmbH', invoiceIssuerAddress: 'Linienstraße 1\n10115 Berlin', vatNumber: 'DE123456789' };

  it('an invoice issued after a discount shows the lower price, and a discount after the invoice is refused', async () => {
    expect((await call(t, 'PATCH', '/admin/settings', { cookie: admin, body: ISSUER })).statusCode).toBe(200);
    const bookingId = await finishedJob();
    await discount(bookingId, { kind: 'amount', value: 500 });
    await charge(bookingId);
    await discount(bookingId, { kind: 'amount', value: 300 });
    const pdf = await call(t, 'GET', `/bookings/${bookingId}/invoice.pdf`, { cookie: customer });
    expect(pdf.statusCode).toBe(200);
    const invoice = (
      await t.pool.query<{ content: InvoiceContent }>("SELECT content FROM invoices WHERE booking_id = $1 AND kind = 'invoice'", [
        bookingId,
      ])
    ).rows[0]?.content;
    expect(invoice?.lines).toContainEqual({ label: 'MISK discount', cents: -800 });
    expect(invoice?.totalCents).toBe(JOB + FEE - 800);
    expect(invoice?.paidCents).toBe(JOB + FEE - 800);

    const refused = await discount(bookingId, { kind: 'amount', value: 100 });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused)).toBe('discount_after_invoice');
    expect((await call(t, 'GET', `/admin/bookings/${bookingId}`, { cookie: admin })).json().booking.discountLimit).toBeNull();
  });
});
