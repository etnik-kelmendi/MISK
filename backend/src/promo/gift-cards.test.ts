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
import { generateGiftCode, MAX_GIFT_CENTS, MIN_GIFT_CENTS } from './promo-codes.js';

/** D141: gift cards are promo codes for one trade and a fixed amount; D144: they keep what a booking does not use. */

let t: TestContext;
let market: Market;
let admin: string;
let customer: string;
let gardening: string;
let plumbing: string;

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
  const trades = await t.pool.query<{ id: string; slug: string }>('SELECT id, slug FROM categories');
  gardening = trades.rows.find((row) => row.slug === 'gardening')?.id ?? '';
  plumbing = trades.rows.find((row) => row.slug === 'plumbing')?.id ?? '';
});

// Lawn mowing, medium: €45.50 job + €2.90 service fee; the pro's share is 82% of the job.
const JOB = 4550;
const FEE = 290;
const PRO_SHARE = Math.floor(JOB * 0.82);
const NEXT_YEAR = `${new Date().getUTCFullYear() + 1}-12-31`;

const errorOf = (response: LightMyRequestResponse) => response.json().error as string;
const createCard = (body: Record<string, unknown>, cookie = admin) =>
  call(t, 'POST', '/admin/settings/promo-codes', {
    cookie,
    body: { type: 'gift_card', value: 2500, expiresOn: NEXT_YEAR, categoryId: gardening, ...body },
  });
const check = (code: string, cookie = customer) =>
  call(t, 'POST', '/promo-codes/check', { cookie, body: { code, serviceIds: [market.mowing], size: 'M' } });

async function freeSlots(cookie: string): Promise<string[]> {
  const response = await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie });
  const free = (response.json().slots as { startsAt: string; available: boolean }[]).filter((slot) => slot.available);
  if (free.length === 0) throw new Error('No free slot');
  return free.map((slot) => slot.startsAt);
}

async function book(cookie: string, promoCode: string, startsAt?: string) {
  return call(t, 'POST', '/bookings', {
    cookie,
    body: {
      serviceId: market.mowing,
      size: 'M',
      address: '12 Linden Street',
      postcode: '10115',
      startsAt: startsAt ?? (await freeSlots(cookie))[0],
      promoCode,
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

describe('the code the server makes', () => {
  it('is GIFT-XXXX-XXXX without the letters and digits people mix up', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateGiftCode()).toMatch(/^GIFT-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    }
  });
});

describe('the team makes gift cards in Settings', () => {
  it('makes a code when none is given, lists the card with its trade, and logs it', async () => {
    const created = await createCard({});
    expect(created.statusCode).toBe(201);
    const card = created.json().promoCode;
    expect(card.code).toMatch(/^GIFT-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(card).toMatchObject({
      type: 'gift_card',
      kind: 'amount',
      value: 2500,
      usageLimit: 1,
      categoryId: gardening,
      categoryName: 'Gardening',
      used: 0,
      status: 'active',
      createdBy: 'admin',
    });
    const list = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(list).toHaveLength(1);
    const log = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity as { action: string; details: object }[];
    expect(log[0]).toMatchObject({ action: 'gift_card_created', details: { code: card.code, amount: 2500, trade: 'Gardening' } });
  });

  it('keeps a code the team typed, and refuses one that is taken', async () => {
    expect((await createCard({ code: 'gift-mum' })).json().promoCode.code).toBe('GIFT-MUM');
    expect(errorOf(await createCard({ code: 'GIFT-MUM' }))).toBe('promo_code_taken');
    expect(errorOf(await createCard({ code: 'no spaces' }))).toBe('promo_code_invalid');
  });

  it('keeps the amount between €5 and €500, needs a trade, and a last day within three years', async () => {
    expect(errorOf(await createCard({ value: MIN_GIFT_CENTS - 1 }))).toBe('gift_card_amount_invalid');
    expect(errorOf(await createCard({ value: MAX_GIFT_CENTS + 1 }))).toBe('gift_card_amount_invalid');
    expect((await createCard({ value: MIN_GIFT_CENTS })).statusCode).toBe(201);
    expect((await createCard({ value: MAX_GIFT_CENTS })).statusCode).toBe(201);
    expect(errorOf(await createCard({ categoryId: undefined }))).toBe('gift_card_trade_required');
    expect((await createCard({ categoryId: crypto.randomUUID() })).statusCode).toBe(404);
    expect(errorOf(await createCard({ expiresOn: '2020-01-01' }))).toBe('promo_expiry_past');
    const far = `${new Date().getUTCFullYear() + 4}-01-01`;
    expect(errorOf(await createCard({ expiresOn: far }))).toBe('gift_card_expiry_far');
    // Always a fixed amount, spent until nothing is left (D144): the team sets no number of uses.
    expect(errorOf(await createCard({ usageLimit: 5 }))).toBe('validation_failed');
    expect(errorOf(await createCard({ kind: 'percent' }))).toBe('validation_failed');
  });

  it('refuses a trade that is switched off, and a promo code with a trade', async () => {
    await t.pool.query('UPDATE categories SET active = false WHERE id = $1', [plumbing]);
    expect((await createCard({ categoryId: plumbing })).statusCode).toBe(404);
    const promo = await call(t, 'POST', '/admin/settings/promo-codes', {
      cookie: admin,
      body: { code: 'PROMO-X', kind: 'percent', value: 10, expiresOn: NEXT_YEAR, usageLimit: 5, categoryId: gardening },
    });
    expect(promo.statusCode).toBe(400);
    const noCode = await call(t, 'POST', '/admin/settings/promo-codes', {
      cookie: admin,
      body: { kind: 'percent', value: 10, expiresOn: NEXT_YEAR, usageLimit: 5 },
    });
    expect(errorOf(noCode)).toBe('promo_code_invalid');
  });

  it('lets Finance make gift cards and keeps Support out', async () => {
    const finance = await teammate('fiona', 'finance');
    expect((await createCard({}, finance)).statusCode).toBe(201);
    const support = await teammate('sam', 'support');
    expect((await createCard({}, support)).statusCode).toBe(403);
    expect((await createCard({}, customer)).statusCode).toBeGreaterThanOrEqual(401);
  });

  it('is held to its rules by the database too', async () => {
    const bad = (sql: string) => t.pool.query(sql);
    const base = `INSERT INTO promo_codes (code, kind, discount_kind, discount_value, expires_on, usage_limit, category_id)`;
    await expect(bad(`${base} VALUES ('DB-ONE', 'gift_card', 'amount', 500, current_date + 5, 1, NULL)`)).rejects.toThrow();
    await expect(bad(`${base} VALUES ('DB-THREE', 'gift_card', 'percent', 5, current_date + 5, 1, '${gardening}')`)).rejects.toThrow();
    await expect(bad(`${base} VALUES ('DB-FOUR', 'promo', 'amount', 500, current_date + 5, 1, '${gardening}')`)).rejects.toThrow();
  });
});

describe('a customer uses a gift card on Review & pay', () => {
  let pro: string;
  beforeEach(async () => {
    pro = (await approvedPro(t, '+4915100000101', { trades: [market.gardening] })).cookie;
  });

  it('answers what it takes off, and which trade it is for', async () => {
    await createCard({ code: 'GIFT-GRDN' });
    const checked = await check(' gift-grdn ');
    expect(checked.statusCode).toBe(200);
    expect(checked.json().promo).toEqual({
      code: 'GIFT-GRDN',
      type: 'gift_card',
      kind: 'amount',
      value: 2500,
      discountCents: 2500,
      balanceCents: 2500,
      categoryName: 'Gardening',
    });
    // A card worth more than the job gives the job price; the rest stays on it (D144).
    await createCard({ code: 'GIFT-BIG', value: 20_000 });
    expect((await check('GIFT-BIG')).json().promo).toMatchObject({ discountCents: JOB, balanceCents: 20_000 });
  });

  it('refuses a card for another trade, on check and on booking, and books nothing', async () => {
    await createCard({ code: 'GIFT-PIPES', categoryId: plumbing });
    const checked = await check('GIFT-PIPES');
    expect(checked.statusCode).toBe(409);
    expect(errorOf(checked)).toBe('promo_wrong_trade');
    const booked = await book(customer, 'GIFT-PIPES');
    expect(booked.statusCode).toBe(409);
    expect(errorOf(booked)).toBe('promo_wrong_trade');
    expect((await t.pool.query('SELECT 1 FROM bookings')).rowCount).toBe(0);
    expect(t.fake.intents.size).toBe(0);
  });

  it('takes its amount off the booking, then is used up for everyone', async () => {
    await createCard({ code: 'GIFT-GRDN' });
    const created = await book(customer, 'gift-grdn');
    expect(created.statusCode).toBe(201);
    expect(created.json().booking).toMatchObject({
      promoCode: 'GIFT-GRDN',
      promoKind: 'gift_card',
      promoDiscountCents: 2500,
      totalCents: JOB + FEE - 2500,
    });
    expect([...t.fake.intents.values()][0]).toMatchObject({ amountCents: JOB + FEE - 2500, status: 'held' });
    const list = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(list[0]).toMatchObject({ type: 'gift_card', used: 1, balanceCents: 0, status: 'used_up' });
    // Nothing is left: Sara and Tom are both told it is used up.
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect(errorOf(await check('GIFT-GRDN', tom))).toBe('promo_used_up');
    expect(errorOf(await book(tom, 'GIFT-GRDN'))).toBe('promo_used_up');
    expect(errorOf(await check('GIFT-GRDN'))).toBe('promo_used_up');
  });

  it("keeps what a booking does not use for the next bookings, anyone's, until nothing is left (D144)", async () => {
    await createCard({ code: 'GIFT-KEEP', value: 10_000 });
    const first = (await book(customer, 'GIFT-KEEP')).json().booking;
    expect(first).toMatchObject({ promoDiscountCents: JOB, totalCents: FEE });
    const listed = async () => (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes[0];
    expect(await listed()).toMatchObject({ used: 1, balanceCents: 10_000 - JOB, status: 'active' });
    // The same customer may use the rest, and so may someone they gave the code to.
    expect((await check('GIFT-KEEP')).json().promo).toMatchObject({ discountCents: JOB, balanceCents: 10_000 - JOB });
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect((await book(tom, 'GIFT-KEEP')).json().booking).toMatchObject({ promoDiscountCents: JOB });
    // €9.00 is left: the next booking takes only that, and then the card is used up.
    const rest = 10_000 - 2 * JOB;
    expect((await book(customer, 'GIFT-KEEP')).json().booking).toMatchObject({ promoDiscountCents: rest, totalCents: JOB + FEE - rest });
    expect(await listed()).toMatchObject({ used: 3, balanceCents: 0, status: 'used_up' });
    expect(errorOf(await check('GIFT-KEEP', tom))).toBe('promo_used_up');
  });

  it('never lets two customers booking at once spend the same part of it', async () => {
    await createCard({ code: 'GIFT-RACE' });
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    const [one, two] = (await freeSlots(tom)).slice(0, 2) as [string, string];
    const results = await Promise.all([book(customer, 'GIFT-RACE', one), book(tom, 'GIFT-RACE', two)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.map((r) => (r.statusCode === 409 ? errorOf(r) : 'booked')).sort()).toEqual(['booked', 'promo_used_up']);
    // A card that covers more than one job: together the two bookings take exactly its amount.
    await createCard({ code: 'GIFT-RACE-2', value: 6000 });
    const lea = await signIn(t, '+4915100000003', 'customer', 'Lea');
    const noah = await signIn(t, '+4915100000004', 'customer', 'Noah');
    // Two different times, so only the card is shared.
    const [later, latest] = (await freeSlots(lea)).slice(1, 3) as [string, string];
    const both = await Promise.all([book(lea, 'GIFT-RACE-2', later), book(noah, 'GIFT-RACE-2', latest)]);
    expect(both.map((r) => r.statusCode)).toEqual([201, 201]);
    const taken = both.map((r) => r.json().booking.promoDiscountCents as number).sort((a, b) => a - b);
    expect(taken).toEqual([6000 - JOB, JOB]);
  });

  it('gives the card back when the booking is cancelled with nothing charged', async () => {
    await createCard({ code: 'GIFT-BACK' });
    const id = (await book(customer, 'GIFT-BACK')).json().booking.id as string;
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect(errorOf(await check('GIFT-BACK', tom))).toBe('promo_used_up');
    expect((await call(t, 'POST', `/bookings/${id}/cancel`, { cookie: customer })).statusCode).toBe(200);
    expect((await check('GIFT-BACK', tom)).statusCode).toBe(200);
    const list = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: admin })).json().promoCodes;
    expect(list[0]).toMatchObject({ used: 0, balanceCents: 2500, status: 'active' });
  });

  it('lets referral credit come off after the card (D140)', async () => {
    const invite = (await call(t, 'GET', '/referrals', { cookie: customer })).json().referral.code as string;
    const tom = await signIn(t, '+4915100000002');
    const joined = await call(t, 'POST', '/account/role', {
      cookie: tom,
      body: { role: 'customer', firstName: 'Tom', referralCode: invite },
    });
    expect(joined.statusCode).toBe(200);
    await createCard({ code: 'GIFT-GRDN', value: 2500 });
    const booked = (await book(tom, 'GIFT-GRDN')).json().booking;
    expect(booked).toMatchObject({ promoDiscountCents: 2500, creditCents: 1000, totalCents: JOB + FEE - 2500 - 1000 });
  });

  it('pays the pro their share of the full price, and names the card on the receipt', async () => {
    await createCard({ code: 'GIFT-GRDN' });
    const bookingId = (await book(customer, 'GIFT-GRDN')).json().booking.id as string;
    const offer = (await call(t, 'GET', '/pro/offers', { cookie: pro })).json().offers[0] as { id: string; earningsCents: number };
    expect(offer.earningsCents).toBe(PRO_SHARE);
    expect((await call(t, 'POST', `/pro/offers/${offer.id}/accept`, { cookie: pro })).statusCode).toBe(200);
    for (const status of ['on_the_way', 'working']) {
      expect((await call(t, 'POST', `/pro/jobs/${bookingId}/status`, { cookie: pro, body: { status } })).statusCode).toBe(200);
    }
    expect((await upload(t, `/pro/jobs/${bookingId}/photos`, pro, FILES.png)).statusCode).toBe(201);
    expect((await call(t, 'POST', `/pro/jobs/${bookingId}/complete`, { cookie: pro })).statusCode).toBe(200);
    await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [bookingId]);
    await settleTick(t.deps);

    const total = JOB + FEE - 2500;
    expect(t.fake.transfers).toEqual([expect.objectContaining({ amountCents: PRO_SHARE })]);
    const receipt = (await call(t, 'GET', `/bookings/${bookingId}/receipt`, { cookie: customer })).json().receipt;
    expect(receipt.promoKind).toBe('gift_card');
    expect(receipt.lines).toContainEqual({ label: 'Gift card GIFT-GRDN', cents: -2500, kind: 'promo' });
    expect(receipt.totalCents).toBe(total);
    const seen = (await call(t, 'GET', `/admin/bookings/${bookingId}`, { cookie: admin })).json().booking;
    expect(seen).toMatchObject({ promoCode: 'GIFT-GRDN', promoKind: 'gift_card', totalCents: total });
    expect(seen.split).toEqual({ proCents: PRO_SHARE, miskCents: total - PRO_SHARE });
  });
});
