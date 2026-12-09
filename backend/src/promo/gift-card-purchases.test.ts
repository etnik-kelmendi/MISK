import type { LightMyRequestResponse } from 'fastify';
import { hashPassword } from '../auth/passwords.js';
import {
  approvedPro,
  call,
  createTestContext,
  resetDatabase,
  seedMarket,
  sessionCookie,
  signIn,
  signInAdmin,
  type Market,
  type TestContext,
} from '../../test/helpers.js';
import { buildUserData } from '../users/data-export.js';
import { expireUnpaidGiftCards, MAX_PENDING_PURCHASES } from './gift-card-purchases.js';
import { MAX_GIFT_CENTS, MIN_GIFT_CENTS } from './promo-codes.js';

/** D142: customers buy gift cards in the app, paid at once, usable only once paid. */

let t: TestContext;
let market: Market;
let admin: string;
let sara: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  admin = await signInAdmin(t);
  sara = await signIn(t, '+4915100000001', 'customer', 'Sara');
  // Sara paid with a card before, so the fake's saved test card is hers (D73).
  await t.pool.query("UPDATE users SET stripe_customer_id = 'cus_sara' WHERE phone = '+4915100000001'");
});

// Lawn mowing, medium: €45.50 job + €2.90 service fee; the pro's share is 82% of the job.
const JOB = 4550;
const FEE = 290;
const PRO_SHARE = Math.floor(JOB * 0.82);
const CODE_FORMAT = /^GIFT-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;

const errorOf = (response: LightMyRequestResponse) => response.json().error as string;
const buy = (body: Record<string, unknown> = {}, cookie = sara) =>
  call(t, 'POST', '/gift-cards', {
    cookie,
    body: { categoryId: market.gardening, amountCents: 2500, paymentMethod: { type: 'card', cardId: 'pm_card_visa' }, ...body },
  });
const list = async (cookie = sara) => (await call(t, 'GET', '/gift-cards', { cookie })).json().giftCards as Record<string, unknown>[];
const check = (code: string, cookie = sara) =>
  call(t, 'POST', '/promo-codes/check', { cookie, body: { code, serviceIds: [market.mowing], size: 'M' } });
const codeOf = async (purchaseId: string) =>
  (
    await t.pool.query<{ code: string; active: boolean; expires: string; today: string }>(
      `SELECT p.code, p.active, to_char(p.expires_on, 'YYYY-MM-DD') AS expires,
         to_char((now() AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS today
       FROM gift_card_purchases g JOIN promo_codes p ON p.id = g.promo_code_id WHERE g.id = $1`,
      [purchaseId, t.config.timezone],
    )
  ).rows[0];

function webhook(eventId: string, event: unknown) {
  return t.app.inject({
    method: 'POST',
    url: '/payments/webhook',
    headers: { 'stripe-signature': 'fake-signature', 'content-type': 'application/json' },
    payload: JSON.stringify({ eventId, event }),
  });
}

/** A purchase paid with a new card, waiting for the browser to confirm it. */
async function waitingPurchase(cookie = sara) {
  t.fake.setInstantHolds(false);
  const response = await buy({ paymentMethod: { type: 'new_card' } }, cookie);
  expect(response.statusCode).toBe(201);
  const { giftCard, payment } = response.json();
  const intentId = (
    await t.pool.query<{ id: string }>('SELECT payment_intent_id AS id FROM gift_card_purchases WHERE id = $1', [giftCard.id])
  ).rows[0]?.id as string;
  return { id: giftCard.id as string, payment, intentId };
}

async function teammate(username: string, role: string) {
  await t.pool.query(`INSERT INTO users (username, password_hash, role, admin_role) VALUES ($1, $2, 'admin', $3)`, [
    username,
    await hashPassword('a long teammate password'),
    role,
  ]);
  return sessionCookie(await call(t, 'POST', '/auth/admin/login', { body: { username, password: 'a long teammate password' } }));
}

async function freeSlot(cookie: string): Promise<string> {
  const response = await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie });
  const free = (response.json().slots as { startsAt: string; available: boolean }[]).find((slot) => slot.available);
  if (!free) throw new Error('No free slot');
  return free.startsAt;
}

async function book(cookie: string, promoCode: string) {
  return call(t, 'POST', '/bookings', {
    cookie,
    body: {
      serviceId: market.mowing,
      size: 'M',
      address: '12 Linden Street',
      postcode: '10115',
      startsAt: await freeSlot(cookie),
      promoCode,
    },
  });
}

const refund = (promoId: string, cookie = admin) => call(t, 'POST', `/admin/settings/promo-codes/${promoId}/refund`, { cookie });
const promoIdOf = async (purchaseId: string) =>
  (await t.pool.query<{ id: string }>('SELECT promo_code_id AS id FROM gift_card_purchases WHERE id = $1', [purchaseId])).rows[0]
    ?.id as string;

describe('buying a gift card', () => {
  it('keeps the amount between €5 and €500 and the name and note short plain text', async () => {
    expect(errorOf(await buy({ amountCents: MIN_GIFT_CENTS - 1 }))).toBe('gift_card_amount_invalid');
    expect(errorOf(await buy({ amountCents: MAX_GIFT_CENTS + 1 }))).toBe('gift_card_amount_invalid');
    expect(errorOf(await buy({ amountCents: 25.5 }))).toBe('validation_failed');
    expect(errorOf(await buy({ recipientName: 'x'.repeat(41) }))).toBe('gift_card_text_invalid');
    expect(errorOf(await buy({ recipientName: 'Mum\nDad' }))).toBe('gift_card_text_invalid');
    expect(errorOf(await buy({ message: 'y'.repeat(201) }))).toBe('gift_card_text_invalid');
    expect(errorOf(await buy({ message: `bell${String.fromCharCode(7)}` }))).toBe('gift_card_text_invalid');
    expect(errorOf(await buy({ categoryId: undefined }))).toBe('validation_failed');
    expect(errorOf(await buy({ categoryId: crypto.randomUUID() }))).toBe('category_not_found');
    expect(errorOf(await buy({ paymentMethod: { type: 'card', cardId: 'pm_someone_else' } }))).toBe('card_not_found');
    await t.pool.query('UPDATE categories SET active = false WHERE id = $1', [market.plumbing]);
    expect(errorOf(await buy({ categoryId: market.plumbing }))).toBe('category_not_found');
    expect((await t.pool.query('SELECT 1 FROM gift_card_purchases')).rowCount).toBe(0);
    expect(t.fake.intents.size).toBe(0);

    const low = await buy({ amountCents: MIN_GIFT_CENTS, recipientName: '  Mum  ', message: '  Happy birthday!\nLove, Sara  ' });
    expect(low.statusCode).toBe(201);
    expect(low.json().giftCard).toMatchObject({ amountCents: 500, recipientName: 'Mum', message: 'Happy birthday!\nLove, Sara' });
    expect((await buy({ amountCents: MAX_GIFT_CENTS, recipientName: '   ', message: '' })).json().giftCard).toMatchObject({
      amountCents: MAX_GIFT_CENTS,
      recipientName: null,
      message: null,
    });
  });

  it('is for customers only', async () => {
    const pro = (await approvedPro(t, '+4915100000101', { trades: [market.gardening] })).cookie;
    expect(errorOf(await buy({}, pro))).toBe('gift_cards_customers_only');
    expect((await buy({}, admin)).statusCode).toBeGreaterThanOrEqual(401);
  });

  it('with a saved card takes the money at once, turns the card on for three years and tells the buyer', async () => {
    const response = await buy({ recipientName: 'Mum' });
    expect(response.statusCode).toBe(201);
    const { giftCard, payment } = response.json();
    expect(payment).toBeNull();
    expect(giftCard).toMatchObject({
      status: 'unused',
      categoryName: 'Gardening',
      amountCents: 2500,
      recipientName: 'Mum',
      paidAt: expect.any(String),
    });
    expect(giftCard.code).toMatch(CODE_FORMAT);
    expect([...t.fake.intents.values()]).toEqual([
      expect.objectContaining({ amountCents: 2500, status: 'captured', capturedCents: 2500, paymentMethodId: 'pm_card_visa' }),
    ]);
    const code = await codeOf(giftCard.id);
    expect(code?.active).toBe(true);
    const [year, monthDay] = [Number(code?.today.slice(0, 4)), code?.today.slice(4)];
    // 29 February has no match three years on; it becomes 28 February.
    expect(code?.expires).toBe(monthDay === '-02-29' ? `${year + 3}-02-28` : `${year + 3}${monthDay}`);
    expect(giftCard.expiresOn).toBe(code?.expires);
    const inbox = (await call(t, 'GET', '/inbox', { cookie: sara })).json().messages as { body: string; link: string }[];
    expect(inbox).toContainEqual(
      expect.objectContaining({
        body: `MISK: your gift card ${giftCard.code} for Gardening (€25) is ready. Find it in Profile, Gift cards.`,
        link: '/profile/gift-cards',
      }),
    );
    const receipt = (await call(t, 'GET', `/gift-cards/${giftCard.id}/receipt`, { cookie: sara })).json().receipt;
    expect(receipt).toMatchObject({
      code: giftCard.code,
      amountCents: 2500,
      paymentMethod: { brand: 'visa', last4: '4242', wallet: null },
    });
    // Asked once, then kept.
    await call(t, 'GET', `/gift-cards/${giftCard.id}/receipt`, { cookie: sara });
    expect(t.fake.methodLookups).toHaveLength(1);
  });

  it('with a new card is not usable until the payment is confirmed, then turns on exactly once', async () => {
    const { id, payment, intentId } = await waitingPurchase();
    expect(payment).toEqual({ clientSecret: `${intentId}_secret`, publishableKey: null });
    const waiting = (await call(t, 'GET', `/gift-cards/${id}`, { cookie: sara })).json().giftCard;
    expect(waiting).toMatchObject({ status: 'pending', code: null, expiresOn: null });
    const code = (await codeOf(id))?.code as string;
    expect((await codeOf(id))?.active).toBe(false);
    // Its code does nothing yet, and is not in Settings.
    expect(errorOf(await check(code))).toBe('promo_not_found');
    const codes = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(codes).toEqual([]);
    expect(errorOf(await call(t, 'GET', `/gift-cards/${id}/receipt`, { cookie: sara }))).toBe('gift_card_not_paid');

    t.fake.authorise(intentId);
    expect((await webhook('evt_1', { kind: 'hold_confirmed', intentId })).statusCode).toBe(200);
    // The same event again, and another event about the same payment: nothing more happens.
    expect((await webhook('evt_1', { kind: 'hold_confirmed', intentId })).statusCode).toBe(200);
    expect((await webhook('evt_2', { kind: 'hold_confirmed', intentId })).statusCode).toBe(200);
    expect(t.fake.intents.get(intentId)).toMatchObject({ status: 'captured', capturedCents: 2500 });
    const paid = (await call(t, 'GET', `/gift-cards/${id}`, { cookie: sara })).json().giftCard;
    expect(paid).toMatchObject({ status: 'unused', code });
    expect((await check(code)).statusCode).toBe(200);
    const told = await t.pool.query("SELECT 1 FROM inbox WHERE body LIKE 'MISK: your gift card %'");
    expect(told.rowCount).toBe(1);
  });

  it('confirmed twice at once is paid once', async () => {
    const { id, intentId } = await waitingPurchase();
    t.fake.authorise(intentId);
    const answers = await Promise.all([
      webhook('evt_a', { kind: 'hold_confirmed', intentId }),
      webhook('evt_b', { kind: 'hold_confirmed', intentId }),
    ]);
    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
    expect((await call(t, 'GET', `/gift-cards/${id}`, { cookie: sara })).json().giftCard.status).toBe('unused');
    expect((await t.pool.query("SELECT 1 FROM inbox WHERE body LIKE 'MISK: your gift card %'")).rowCount).toBe(1);
  });

  it('never turns on after a refused payment that is not finished in 30 minutes, nor when confirmed too late', async () => {
    const { id, intentId } = await waitingPurchase();
    expect((await webhook('evt_f', { kind: 'payment_failed', intentId })).statusCode).toBe(200);
    expect((await call(t, 'GET', `/gift-cards/${id}`, { cookie: sara })).json().giftCard).toMatchObject({
      status: 'pending',
      paymentFailed: true,
    });
    expect((await codeOf(id))?.active).toBe(false);

    // Not yet 30 minutes: it stays open for another try.
    expect(await expireUnpaidGiftCards(t.deps)).toBe(0);
    await t.pool.query("UPDATE gift_card_purchases SET created_at = now() - interval '31 minutes' WHERE id = $1", [id]);
    expect(await expireUnpaidGiftCards(t.deps)).toBe(1);
    expect(await expireUnpaidGiftCards(t.deps)).toBe(0);
    expect(t.fake.intents.get(intentId)?.status).toBe('released');
    expect((await call(t, 'GET', `/gift-cards/${id}`, { cookie: sara })).json().giftCard).toMatchObject({ status: 'unpaid', code: null });
    // Never paid: not in the list.
    expect(await list()).toEqual([]);

    // The bank confirms after all: the hold is let go again and the card stays off.
    t.fake.authorise(intentId);
    expect((await webhook('evt_late', { kind: 'hold_confirmed', intentId })).statusCode).toBe(200);
    expect(t.fake.intents.get(intentId)?.status).toBe('released');
    expect((await codeOf(id))?.active).toBe(false);
    expect((await call(t, 'GET', `/gift-cards/${id}`, { cookie: sara })).json().giftCard.status).toBe('unpaid');
  });

  it('closes the purchase and takes nothing when the money cannot be taken', async () => {
    t.fake.failures.add('capture');
    const response = await buy();
    expect(response.statusCode).toBe(402);
    expect(errorOf(response)).toBe('gift_card_payment_failed');
    expect([...t.fake.intents.values()][0]?.status).toBe('released');
    const purchase = await t.pool.query<{ status: string; active: boolean }>(
      'SELECT g.status, p.active FROM gift_card_purchases g JOIN promo_codes p ON p.id = g.promo_code_id',
    );
    expect(purchase.rows).toEqual([{ status: 'expired', active: false }]);

    t.fake.failures.clear();
    t.fake.failures.add('hold');
    expect(errorOf(await buy())).toBe('payment_unavailable');
  });

  it('ignores webhooks about payments it does not know', async () => {
    const response = await webhook('evt_x', { kind: 'hold_confirmed', intentId: 'pi_unknown' });
    expect(response.statusCode).toBe(200);
    expect((await webhook('evt_y', { kind: 'payment_failed', intentId: 'pi_unknown' })).statusCode).toBe(200);
  });

  it(`lets a customer have at most ${MAX_PENDING_PURCHASES} purchases waiting for payment`, async () => {
    for (let i = 0; i < MAX_PENDING_PURCHASES; i += 1) await waitingPurchase();
    const refused = await buy({ paymentMethod: { type: 'new_card' } });
    expect(refused.statusCode).toBe(429);
    expect(errorOf(refused)).toBe('gift_card_pending_limit');
    expect((await t.pool.query("SELECT 1 FROM promo_codes WHERE kind = 'gift_card'")).rowCount).toBe(MAX_PENDING_PURCHASES);
    // Someone else is not held back by Sara's.
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect((await buy({ paymentMethod: { type: 'new_card' } }, tom)).statusCode).toBe(201);
  });
});

describe("the buyer's gift cards", () => {
  it('are listed newest first with their status, and only to the buyer', async () => {
    const first = (await buy({ recipientName: 'Mum' })).json().giftCard;
    const second = (await buy({ amountCents: 4000, recipientName: 'Dad' })).json().giftCard;
    await t.pool.query(
      'UPDATE promo_codes SET expires_on = current_date - 400 WHERE id = (SELECT promo_code_id FROM gift_card_purchases WHERE id = $1)',
      [first.id],
    );
    expect(await list()).toEqual([
      expect.objectContaining({ id: second.id, recipientName: 'Dad', amountCents: 4000, status: 'unused' }),
      expect.objectContaining({ id: first.id, recipientName: 'Mum', status: 'expired' }),
    ]);

    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect(await list(tom)).toEqual([]);
    expect((await call(t, 'GET', `/gift-cards/${first.id}`, { cookie: tom })).statusCode).toBe(404);
    expect((await call(t, 'GET', `/gift-cards/${first.id}/receipt`, { cookie: tom })).statusCode).toBe(404);
  });

  it('work on a booking in their trade like any gift card (D141): the pro still earns their full share', async () => {
    const pro = (await approvedPro(t, '+4915100000101', { trades: [market.gardening] })).cookie;
    const card = (await buy()).json().giftCard;
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    const booked = await book(tom, card.code);
    expect(booked.statusCode).toBe(201);
    expect(booked.json().booking).toMatchObject({
      promoCode: card.code,
      promoKind: 'gift_card',
      promoDiscountCents: 2500,
      totalCents: JOB + FEE - 2500,
    });
    const offer = (await call(t, 'GET', '/pro/offers', { cookie: pro })).json().offers[0] as { earningsCents: number };
    expect(offer.earningsCents).toBe(PRO_SHARE);
    expect((await list()).map((row) => [row.status, row.balanceCents])).toEqual([['used', 0]]);
    // Used up for everyone, and refused for another trade.
    expect(errorOf(await book(sara, card.code))).toBe('promo_used_up');
    const other = (await buy({ categoryId: market.plumbing })).json().giftCard;
    expect(errorOf(await check(other.code))).toBe('promo_wrong_trade');
  });

  it("are in the copy of the buyer's data", async () => {
    const card = (await buy({ recipientName: 'Mum' })).json().giftCard;
    await waitingPurchase();
    const userId = (await t.pool.query<{ id: string }>("SELECT id FROM users WHERE phone = '+4915100000001'")).rows[0]?.id as string;
    const data = (await buildUserData(t.pool, userId, t.config.timezone)) as { asCustomer: { giftCardsBought: unknown[] } };
    expect(data.asCustomer.giftCardsBought).toEqual([
      expect.objectContaining({ status: 'waiting_for_payment', paidAt: null }),
      {
        code: card.code,
        trade: 'Gardening',
        amountCents: 2500,
        balanceCents: 2500,
        status: 'not_used',
        recipientName: 'Mum',
        paidAt: expect.any(Date),
        lastDay: card.expiresOn,
      },
    ]);
  });
});

describe('the team refunds a bought gift card', () => {
  it('lists it as bought by the customer, refunds it through the gateway, turns it off and logs it', async () => {
    const card = (await buy()).json().giftCard;
    const promoId = await promoIdOf(card.id);
    const listed = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(listed).toEqual([
      expect.objectContaining({
        code: card.code,
        type: 'gift_card',
        boughtBy: 'Sara',
        paidAt: expect.any(String),
        refundable: true,
        status: 'active',
      }),
    ]);

    const done = await refund(promoId);
    expect(done.statusCode).toBe(200);
    expect(done.json().promoCode).toMatchObject({ code: card.code, status: 'refunded', active: false, refundable: false });
    const intent = [...t.fake.intents.values()][0];
    expect(intent).toMatchObject({ status: 'refunded', refundedCents: 2500 });
    expect(errorOf(await check(card.code))).toBe('promo_not_found');
    expect((await list()).map((row) => row.status)).toEqual(['refunded']);
    const log = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity as { action: string; details: object }[];
    expect(log[0]).toMatchObject({ action: 'gift_card_refunded', details: { code: card.code, amount: 2500, trade: 'Gardening' } });
    const inbox = (await call(t, 'GET', '/inbox', { cookie: sara })).json().messages as { body: string }[];
    expect(inbox.map((message) => message.body)).toContainEqual(
      `MISK: your gift card ${card.code} was cancelled and €25 refunded to your card.`,
    );

    // Once only, and it cannot be turned on again.
    expect(errorOf(await refund(promoId))).toBe('gift_card_not_refundable');
    const turnOn = await call(t, 'PATCH', `/admin/settings/promo-codes/${promoId}`, { cookie: admin, body: { active: true } });
    expect(turnOn.statusCode).toBe(409);
    expect(errorOf(turnOn)).toBe('gift_card_not_paid');
  });

  it('gives back only what is left on a card a booking used part of (D144)', async () => {
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    const card = (await buy({ amountCents: 10_000 })).json().giftCard;
    expect((await book(sara, card.code)).json().booking).toMatchObject({ promoDiscountCents: JOB });
    expect(await list()).toEqual([expect.objectContaining({ status: 'partly_used', balanceCents: 10_000 - JOB })]);
    const promoId = await promoIdOf(card.id);
    const listed = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(listed[0]).toMatchObject({ balanceCents: 10_000 - JOB, refundable: true });

    expect((await refund(promoId)).statusCode).toBe(200);
    const paid = (await t.pool.query<{ id: string }>('SELECT payment_intent_id AS id FROM gift_card_purchases')).rows[0]?.id ?? '';
    expect(t.fake.intents.get(paid)).toMatchObject({ refundedCents: 10_000 - JOB });
    expect(await list()).toEqual([expect.objectContaining({ status: 'refunded', balanceCents: 0 })]);
    const log = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity as { action: string; details: object }[];
    expect(log[0]).toMatchObject({ action: 'gift_card_refunded', details: { amount: 10_000 - JOB, cardAmount: 10_000 } });
    // The booking that used part of it keeps its discount.
    expect((await t.pool.query('SELECT promo_discount_cents AS cents FROM bookings')).rows[0]).toEqual({ cents: JOB });
  });

  it('refuses a card with nothing left, and a code the team made', async () => {
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    const card = (await buy()).json().giftCard;
    expect((await book(sara, card.code)).statusCode).toBe(201);
    const refused = await refund(await promoIdOf(card.id));
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused)).toBe('gift_card_used');
    expect(
      t.fake.intents.get((await t.pool.query<{ id: string }>('SELECT payment_intent_id AS id FROM gift_card_purchases')).rows[0]?.id ?? ''),
    ).toMatchObject({
      status: 'captured',
    });
    const made = await call(t, 'POST', '/admin/settings/promo-codes', {
      cookie: admin,
      body: { type: 'gift_card', value: 2500, expiresOn: `${new Date().getUTCFullYear() + 1}-12-31`, categoryId: market.gardening },
    });
    expect(errorOf(await refund(made.json().promoCode.id))).toBe('promo_not_found');
  });

  it('keeps the money when the gateway refuses, and leaves the card on', async () => {
    const card = (await buy()).json().giftCard;
    t.fake.failures.add('refund');
    expect(errorOf(await refund(await promoIdOf(card.id)))).toBe('payment_unavailable');
    expect((await list()).map((row) => row.status)).toEqual(['unused']);
    expect((await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity).toEqual([]);
  });

  it('is for Admin and Finance, not Support', async () => {
    const card = (await buy()).json().giftCard;
    const promoId = await promoIdOf(card.id);
    expect((await refund(promoId, await teammate('sam', 'support'))).statusCode).toBe(403);
    expect((await refund(promoId, sara)).statusCode).toBeGreaterThanOrEqual(401);
    expect((await refund(promoId, await teammate('fiona', 'finance'))).statusCode).toBe(200);
  });
});
