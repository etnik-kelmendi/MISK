import type { LightMyRequestResponse } from 'fastify';
import { hashPassword } from '../auth/passwords.js';
import { settleTick } from '../bookings/lifecycle.js';
import {
  approvedPro,
  call,
  createTestContext,
  FILES,
  resetDatabase,
  seedMarket,
  sessionCookie,
  signIn,
  signInAdmin,
  upload,
  type Market,
  type TestContext,
} from '../../test/helpers.js';
import { discountFor, MAX_CHECKS, normalizeCode } from './promo-codes.js';

/** D139: promo codes made in Settings, entered on Review & pay, paid for by MISK. */

let t: TestContext;
let market: Market;
let admin: string;
let customer: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  admin = await signInAdmin(t);
  customer = await signIn(t, '+4915100000001', 'customer', 'Sara');
});

// Lawn mowing, medium: €45.50 job + €2.90 service fee = €48.40; the pro's share is 82% of the job, €37.31.
const JOB = 4550;
const FEE = 290;
const PRO_SHARE = Math.floor(JOB * 0.82);
const NEXT_YEAR = `${new Date().getUTCFullYear() + 1}-12-31`;

const errorOf = (response: LightMyRequestResponse) => response.json().error as string;
const createCode = (body: Record<string, unknown>, cookie = admin) =>
  call(t, 'POST', '/admin/settings/promo-codes', {
    cookie,
    body: { kind: 'percent', value: 10, expiresOn: NEXT_YEAR, usageLimit: 100, ...body },
  });
const check = (code: string, cookie = customer) =>
  call(t, 'POST', '/promo-codes/check', { cookie, body: { code, serviceIds: [market.mowing], size: 'M' } });

async function freeSlot(cookie: string): Promise<string> {
  const response = await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie });
  const free = (response.json().slots as { startsAt: string; available: boolean }[]).find((slot) => slot.available);
  if (!free) throw new Error('No free slot');
  return free.startsAt;
}

async function book(cookie: string, promoCode?: string) {
  return call(t, 'POST', '/bookings', {
    cookie,
    body: {
      serviceId: market.mowing,
      size: 'M',
      address: '12 Linden Street',
      postcode: '10115',
      startsAt: await freeSlot(cookie),
      ...(promoCode ? { promoCode } : {}),
    },
  });
}

async function teammate(username: string, role: string) {
  await t.pool.query(`INSERT INTO users (username, password_hash, role, admin_role) VALUES ($1, $2, 'admin', $3)`, [
    username,
    await hashPassword('a long teammate password'),
    role,
  ]);
  return sessionCookie(await call(t, 'POST', '/auth/admin/login', { body: { username, password: 'a long teammate password' } }));
}

describe('the discount', () => {
  it('takes a percentage of the job, rounded to the cent, or a fixed amount', () => {
    expect(discountFor({ kind: 'percent', value: 10 }, JOB, FEE)).toBe(455);
    expect(discountFor({ kind: 'percent', value: 15 }, 3333, FEE)).toBe(500);
    expect(discountFor({ kind: 'amount', value: 1000 }, JOB, FEE)).toBe(1000);
  });

  it('never takes more than the job price, nor so much that less than €0.50 is left to pay', () => {
    expect(discountFor({ kind: 'amount', value: 100_000 }, JOB, FEE)).toBe(JOB);
    expect(discountFor({ kind: 'percent', value: 100 }, JOB, FEE)).toBe(JOB);
    // No service fee: 50 cents of the job are still paid.
    expect(discountFor({ kind: 'percent', value: 100 }, JOB, 0)).toBe(JOB - 50);
    expect(discountFor({ kind: 'amount', value: 500 }, 30, 0)).toBe(0);
  });

  it('matches codes whatever their case and surrounding spaces', () => {
    expect(normalizeCode('  summer-10 ')).toBe('SUMMER-10');
  });
});

describe('the team makes codes in Settings', () => {
  it('creates a code, lists it with its uses and status, and logs it', async () => {
    const created = await createCode({ code: 'summer-10' });
    expect(created.statusCode).toBe(201);
    expect(created.json().promoCode).toMatchObject({
      code: 'SUMMER-10',
      kind: 'percent',
      value: 10,
      expiresOn: NEXT_YEAR,
      usageLimit: 100,
      used: 0,
      discountGivenCents: 0,
      active: true,
      status: 'active',
      createdBy: 'admin',
    });
    const list = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(list.map((code: { code: string }) => code.code)).toEqual(['SUMMER-10']);
    const log = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity as { action: string; details: object }[];
    expect(log[0]).toMatchObject({ action: 'promo_created', details: { code: 'SUMMER-10', kind: 'percent', value: 10, usageLimit: 100 } });
  });

  it('refuses a bad code, a percentage over 100, a past last day and a code that exists in any case', async () => {
    expect(errorOf(await createCode({ code: 'no spaces' }))).toBe('promo_code_invalid');
    expect(errorOf(await createCode({ code: 'AB' }))).toBe('promo_code_invalid');
    expect(errorOf(await createCode({ code: 'TOO-MUCH', value: 101 }))).toBe('promo_percent_invalid');
    expect((await createCode({ code: 'NOTHING', value: 0 })).statusCode).toBe(400);
    expect((await createCode({ code: 'NO-LIMIT', usageLimit: 0 })).statusCode).toBe(400);
    expect(errorOf(await createCode({ code: 'OLD', expiresOn: '2020-01-01' }))).toBe('promo_expiry_past');
    expect((await createCode({ code: 'TAKEN' })).statusCode).toBe(201);
    const again = await createCode({ code: 'taken' });
    expect(again.statusCode).toBe(409);
    expect(errorOf(again)).toBe('promo_code_taken');
  });

  it('lets Finance make codes and keeps Support out', async () => {
    const finance = await teammate('fiona', 'finance');
    expect((await createCode({ code: 'FINANCE' }, finance)).statusCode).toBe(201);
    const support = await teammate('sam', 'support');
    expect((await createCode({ code: 'SUPPORT' }, support)).statusCode).toBe(403);
    expect((await call(t, 'GET', '/admin/settings/promo-codes', { cookie: support })).statusCode).toBe(403);
    // Customers never reach the team's list.
    expect((await call(t, 'GET', '/admin/settings/promo-codes', { cookie: customer })).statusCode).toBeGreaterThanOrEqual(401);
  });

  it('turns a code off and on again, which customers see at once', async () => {
    const id = (await createCode({ code: 'SPRING' })).json().promoCode.id as string;
    const off = await call(t, 'PATCH', `/admin/settings/promo-codes/${id}`, { cookie: admin, body: { active: false } });
    expect(off.json().promoCode).toMatchObject({ active: false, status: 'off' });
    expect(errorOf(await check('SPRING'))).toBe('promo_not_found');
    await call(t, 'PATCH', `/admin/settings/promo-codes/${id}`, { cookie: admin, body: { active: true } });
    expect((await check('spring')).statusCode).toBe(200);
    const log = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity as { action: string }[];
    expect(log.slice(0, 2).map((line) => line.action)).toEqual(['promo_turned_on', 'promo_turned_off']);
    expect((await call(t, 'PATCH', `/admin/settings/promo-codes/${crypto.randomUUID()}`, { cookie: admin, body: { active: false } })).statusCode).toBe(404);
  });
});

describe('a customer checks a code on Review & pay', () => {
  it('answers what it takes off this job', async () => {
    await createCode({ code: 'SUMMER-10' });
    const checked = await check(' summer-10 ');
    expect(checked.statusCode).toBe(200);
    expect(checked.json().promo).toEqual({
      code: 'SUMMER-10',
      type: 'promo',
      kind: 'percent',
      value: 10,
      discountCents: 455,
      balanceCents: null,
      categoryName: null,
    });
    await createCode({ code: 'FIVE-OFF', kind: 'amount', value: 500 });
    expect((await check('FIVE-OFF')).json().promo.discountCents).toBe(500);
  });

  it('says why a code cannot be used: unknown, expired or used up', async () => {
    expect(errorOf(await check('NOPE'))).toBe('promo_not_found');
    expect(errorOf(await check('?!'))).toBe('promo_not_found');
    await createCode({ code: 'OVER' });
    await t.pool.query("UPDATE promo_codes SET expires_on = current_date - 1 WHERE code = 'OVER'");
    expect(errorOf(await check('OVER'))).toBe('promo_expired');
    await createCode({ code: 'ONCE', usageLimit: 1 });
    const other = await signIn(t, '+4915100000002', 'customer', 'Tom');
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    expect((await book(other, 'ONCE')).statusCode).toBe(201);
    expect(errorOf(await check('ONCE'))).toBe('promo_used_up');
  });

  it('stops a customer trying many codes', async () => {
    for (let i = 0; i < MAX_CHECKS; i += 1) {
      expect((await check(`GUESS-${i}`)).statusCode).toBe(404);
    }
    const blocked = await check('GUESS-LAST');
    expect(blocked.statusCode).toBe(429);
    expect(errorOf(blocked)).toBe('too_many_attempts');
  });
});

describe('booking with a code', () => {
  let pro: string;
  beforeEach(async () => {
    pro = (await approvedPro(t, '+4915100000101', { trades: [market.gardening] })).cookie;
  });

  it('holds the discounted total, while the pro still earns their share of the full price', async () => {
    await createCode({ code: 'SUMMER-10' });
    const created = await book(customer, 'summer-10');
    expect(created.statusCode).toBe(201);
    expect(created.json().booking).toMatchObject({
      priceCents: JOB,
      feeCents: FEE,
      promoCode: 'SUMMER-10',
      promoDiscountCents: 455,
      totalCents: JOB + FEE - 455,
    });
    expect([...t.fake.intents.values()][0]).toMatchObject({ amountCents: JOB + FEE - 455, status: 'held' });
    const list = (await call(t, 'GET', '/bookings', { cookie: customer })).json();
    expect(list.bookings[0]).toMatchObject({ totalCents: JOB + FEE - 455 });
  });

  it('gives at most the job price, so the service fee is still paid', async () => {
    await createCode({ code: 'FREE-JOB', kind: 'amount', value: 100_000 });
    const created = (await book(customer, 'FREE-JOB')).json().booking;
    expect(created).toMatchObject({ promoDiscountCents: JOB, totalCents: FEE });
  });

  it('books nothing when the code cannot be used', async () => {
    const refused = await book(customer, 'NOPE');
    expect(refused.statusCode).toBe(404);
    expect(errorOf(refused)).toBe('promo_not_found');
    expect((await t.pool.query('SELECT 1 FROM bookings')).rowCount).toBe(0);
    expect(t.fake.intents.size).toBe(0);
  });

  it('lets each customer use a code once, and keeps to the usage limit', async () => {
    await createCode({ code: 'TWICE', usageLimit: 2 });
    expect((await book(customer, 'TWICE')).statusCode).toBe(201);
    const again = await book(customer, 'TWICE');
    expect(again.statusCode).toBe(409);
    expect(errorOf(again)).toBe('promo_already_used');
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect((await book(tom, 'TWICE')).statusCode).toBe(201);
    const lea = await signIn(t, '+4915100000003', 'customer', 'Lea');
    expect(errorOf(await book(lea, 'TWICE'))).toBe('promo_used_up');
    const list = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(list[0]).toMatchObject({ used: 2, status: 'used_up' });
  });

  it('never lets two customers booking at once take the last use', async () => {
    await createCode({ code: 'LAST-ONE', usageLimit: 1 });
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    const [first, second] = await Promise.all([book(customer, 'LAST-ONE'), book(tom, 'LAST-ONE')]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([201, 409]);
    const used = await t.pool.query("SELECT 1 FROM bookings WHERE promo_code = 'LAST-ONE'");
    expect(used.rowCount).toBe(1);
  });

  it('gives the use back when the booking is cancelled with nothing charged', async () => {
    await createCode({ code: 'ONCE', usageLimit: 1 });
    const id = (await book(customer, 'ONCE')).json().booking.id as string;
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect(errorOf(await check('ONCE', tom))).toBe('promo_used_up');
    expect((await call(t, 'POST', `/bookings/${id}/cancel`, { cookie: customer })).statusCode).toBe(200);
    expect((await check('ONCE', tom)).statusCode).toBe(200);
    // Sara may use it again too: her cancelled booking took nothing.
    expect((await check('ONCE')).statusCode).toBe(200);
  });

  it('charges, receipts, splits and refunds the discounted total', async () => {
    await createCode({ code: 'SUMMER-10' });
    const bookingId = (await book(customer, 'SUMMER-10')).json().booking.id as string;
    const offer = (await call(t, 'GET', '/pro/offers', { cookie: pro })).json().offers[0] as { id: string; earningsCents: number };
    // The pro's offer is their share of the full price: MISK pays the discount.
    expect(offer.earningsCents).toBe(PRO_SHARE);
    expect((await call(t, 'POST', `/pro/offers/${offer.id}/accept`, { cookie: pro })).statusCode).toBe(200);
    for (const status of ['on_the_way', 'working']) {
      expect((await call(t, 'POST', `/pro/jobs/${bookingId}/status`, { cookie: pro, body: { status } })).statusCode).toBe(200);
    }
    expect((await upload(t, `/pro/jobs/${bookingId}/photos`, pro, FILES.png)).statusCode).toBe(201);
    expect((await call(t, 'POST', `/pro/jobs/${bookingId}/complete`, { cookie: pro })).statusCode).toBe(200);
    await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [bookingId]);
    await settleTick(t.deps);

    const intent = [...t.fake.intents.values()][0];
    expect(intent).toMatchObject({ amountCents: JOB + FEE - 455 });
    expect(intent?.capturedCents ?? intent?.amountCents).toBe(JOB + FEE - 455);
    expect(t.fake.transfers).toEqual([expect.objectContaining({ amountCents: PRO_SHARE })]);

    const receipt = (await call(t, 'GET', `/bookings/${bookingId}/receipt`, { cookie: customer })).json().receipt;
    expect(receipt.promoCode).toBe('SUMMER-10');
    expect(receipt.lines).toContainEqual({ label: 'Promo code SUMMER-10', cents: -455, kind: 'promo' });
    expect(receipt.totalCents).toBe(JOB + FEE - 455);

    const seen = (await call(t, 'GET', `/admin/bookings/${bookingId}`, { cookie: admin })).json().booking;
    expect(seen).toMatchObject({ promoCode: 'SUMMER-10', promoDiscountCents: 455, totalCents: JOB + FEE - 455 });
    expect(seen.split).toEqual({ proCents: PRO_SHARE, miskCents: JOB + FEE - 455 - PRO_SHARE });
    const codes = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(codes[0]).toMatchObject({ used: 1, discountGivenCents: 455 });

    const refunded = await call(t, 'POST', `/admin/bookings/${bookingId}/refund`, { cookie: admin });
    expect(refunded.statusCode).toBe(200);
    const after = await t.pool.query<{ refunded: number; status: string }>(
      'SELECT refunded_cents AS refunded, payment_status AS status FROM bookings WHERE id = $1',
      [bookingId],
    );
    expect(after.rows[0]).toEqual({ refunded: JOB + FEE - 455, status: 'refunded' });
  });
});
