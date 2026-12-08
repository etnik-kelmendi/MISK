import { settleTick } from '../bookings/lifecycle.js';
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
import { buildUserData } from '../users/data-export.js';
import { CODE_ALPHABET, CODE_LENGTH, newReferralCode, normalizeReferralCode } from './referrals.js';

/** D140: referrals, "Give €10, get €10", applied as credit on the next booking. */

let t: TestContext;
let market: Market;
let sara: string;
let pro: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  sara = await signIn(t, '+4915100000001', 'customer', 'Sara');
  pro = (await approvedPro(t, '+4915100000101', { trades: [market.gardening] })).cookie;
});

// Lawn mowing, medium: €45.50 job + €2.90 service fee = €48.40; the pro's share is 82% of the job, €37.31.
const JOB = 4550;
const FEE = 290;
const PRO_SHARE = Math.floor(JOB * 0.82);

const referral = async (cookie = sara) => (await call(t, 'GET', '/referrals', { cookie })).json().referral;
const balance = async (cookie: string) => (await call(t, 'GET', '/credit', { cookie })).json().balanceCents as number;

/** A new person signs in by phone and chooses "customer", coming through a referral link with `code`. */
async function join(phone: string, firstName: string, code?: string) {
  const cookie = await signIn(t, phone);
  const chosen = await call(t, 'POST', '/account/role', {
    cookie,
    body: { role: 'customer', firstName, ...(code === undefined ? {} : { referralCode: code }) },
  });
  expect(chosen.statusCode).toBe(200);
  return { cookie, referred: chosen.json().referred as boolean };
}

async function freeSlot(cookie: string): Promise<string> {
  const response = await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie });
  const free = (response.json().slots as { startsAt: string; available: boolean }[]).find((slot) => slot.available);
  if (!free) throw new Error('No free slot');
  return free.startsAt;
}

async function book(cookie: string, extra: Record<string, unknown> = {}) {
  return call(t, 'POST', '/bookings', {
    cookie,
    body: {
      serviceId: market.mowing,
      size: 'M',
      address: '12 Linden Street',
      postcode: '10115',
      startsAt: await freeSlot(cookie),
      ...extra,
    },
  });
}

/** The pro accepts, does and finishes the job, and a day later it is charged. */
async function doAndCharge(bookingId: string) {
  const offers = (await call(t, 'GET', '/pro/offers', { cookie: pro })).json().offers as { id: string; bookingId: string }[];
  const offer = offers.find((o) => o.bookingId === bookingId);
  if (!offer) throw new Error('No offer');
  expect((await call(t, 'POST', `/pro/offers/${offer.id}/accept`, { cookie: pro })).statusCode).toBe(200);
  for (const status of ['on_the_way', 'working']) {
    expect((await call(t, 'POST', `/pro/jobs/${bookingId}/status`, { cookie: pro, body: { status } })).statusCode).toBe(200);
  }
  expect((await upload(t, `/pro/jobs/${bookingId}/photos`, pro, FILES.png)).statusCode).toBe(201);
  expect((await call(t, 'POST', `/pro/jobs/${bookingId}/complete`, { cookie: pro })).statusCode).toBe(200);
  await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [bookingId]);
  await settleTick(t.deps);
}

describe('the code', () => {
  it('is eight letters and digits people do not mix up', () => {
    for (let i = 0; i < 50; i += 1) {
      const code = newReferralCode();
      expect(code).toHaveLength(CODE_LENGTH);
      expect([...code].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    }
    expect(CODE_ALPHABET).not.toMatch(/[01ILO]/);
    expect(normalizeReferralCode(' ab2cd3ef ')).toBe('AB2CD3EF');
    expect(normalizeReferralCode('AB2CD3E0')).toBeNull();
    expect(normalizeReferralCode('short')).toBeNull();
  });

  it('gives each customer one link that stays the same, with what an invitation is worth', async () => {
    const first = await referral();
    expect(first).toMatchObject({ enabled: true, creditCents: 1000, balanceCents: 0, joined: 0, rewarded: 0, earnedCents: 0 });
    expect(first.code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    expect(first.link).toBe(`${t.config.webOrigin}/r/${first.code}`);
    expect((await referral()).code).toBe(first.code);
    // Only customers invite.
    expect((await call(t, 'GET', '/referrals', { cookie: pro })).statusCode).toBe(403);
  });
});

describe('a friend signs up through the link', () => {
  it('gets the credit at once, and the inviter sees them joined', async () => {
    const { code } = await referral();
    const friend = await join('+4915100000002', 'Tom', code.toLowerCase());
    expect(friend.referred).toBe(true);
    expect(await balance(friend.cookie)).toBe(1000);
    expect(await referral()).toMatchObject({ joined: 1, rewarded: 0, earnedCents: 0, balanceCents: 0 });
    // The friend has their own link to pass on.
    expect((await referral(friend.cookie)).code).not.toBe(code);
  });

  it('never stops anyone signing up: an unknown code, a pro, or referrals turned off simply give nothing', async () => {
    expect((await join('+4915100000002', 'Tom', 'ZZZZZZZZ')).referred).toBe(false);
    expect((await join('+4915100000003', 'Lea', 'not a code')).referred).toBe(false);
    const { code } = await referral();
    // Someone becoming a pro is not a referred customer.
    const asPro = await signIn(t, '+4915100000004');
    const chosen = await call(t, 'POST', '/account/role', { cookie: asPro, body: { role: 'pro', firstName: 'Ben', referralCode: code } });
    expect(chosen.json().referred).toBe(false);
    // A pro's code is no customer's invitation.
    await t.pool.query("INSERT INTO referral_codes (user_id, code) SELECT id, 'PRPRPRPR' FROM users WHERE phone = '+4915100000101'");
    expect((await join('+4915100000005', 'Mia', 'PRPRPRPR')).referred).toBe(false);
    await t.pool.query('UPDATE settings SET referral_credit_cents = 0');
    expect((await join('+4915100000006', 'Noa', code)).referred).toBe(false);
    expect(await referral()).toMatchObject({ enabled: false, joined: 0 });
  });

  it('opens a page that says, before signing in, whether the link works and what it is worth, never whose it is', async () => {
    const { code } = await referral();
    const open = async (c: string) => (await call(t, 'GET', `/referral-links/${encodeURIComponent(c)}`)).json().link;
    expect(await open(code.toLowerCase())).toEqual({ code, valid: true, creditCents: 1000 });
    expect(await open('ZZZZZZZZ')).toEqual({ code: 'ZZZZZZZZ', valid: false, creditCents: 0 });
    expect(await open('not a code')).toEqual({ code: null, valid: false, creditCents: 0 });
    await t.pool.query('UPDATE settings SET referral_credit_cents = 0');
    expect(await open(code)).toEqual({ code, valid: false, creditCents: 0 });
  });

  it('cannot be claimed by someone who is already a customer', async () => {
    const { code } = await referral();
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    const again = await call(t, 'POST', '/account/role', { cookie: tom, body: { role: 'customer', referralCode: code } });
    expect(again.statusCode).toBe(409);
    expect(await balance(tom)).toBe(0);
  });
});

describe('credit on the next booking', () => {
  async function friendWithCredit() {
    const { code } = await referral();
    return (await join('+4915100000002', 'Tom', code)).cookie;
  }

  it('comes off the first booking by itself, and only once', async () => {
    const tom = await friendWithCredit();
    const created = await book(tom);
    expect(created.statusCode).toBe(201);
    expect(created.json().booking).toMatchObject({ creditCents: 1000, totalCents: JOB + FEE - 1000 });
    expect([...t.fake.intents.values()][0]).toMatchObject({ amountCents: JOB + FEE - 1000 });
    expect(await balance(tom)).toBe(0);
    expect((await book(tom)).json().booking).toMatchObject({ creditCents: 0, totalCents: JOB + FEE });
  });

  it('adds to a promo code, and keeps what the job price cannot take for the next booking', async () => {
    await t.pool.query('UPDATE settings SET referral_credit_cents = 5000');
    const tom = await friendWithCredit();
    const admin = await signInAdmin(t);
    await call(t, 'POST', '/admin/settings/promo-codes', {
      cookie: admin,
      body: { code: 'SUMMER-10', kind: 'percent', value: 10, expiresOn: `${new Date().getUTCFullYear() + 1}-12-31`, usageLimit: 10 },
    });
    // 10% off the job (455), then credit up to the rest of the job price (4095); the service fee is still paid.
    const first = (await book(tom, { promoCode: 'SUMMER-10' })).json().booking;
    expect(first).toMatchObject({ promoDiscountCents: 455, creditCents: JOB - 455, totalCents: FEE });
    expect(await balance(tom)).toBe(5000 - (JOB - 455));
    expect((await book(tom)).json().booking).toMatchObject({ creditCents: 5000 - (JOB - 455) });
  });

  it('gives the credit back when the booking is cancelled with nothing charged', async () => {
    const tom = await friendWithCredit();
    const id = (await book(tom)).json().booking.id as string;
    expect(await balance(tom)).toBe(0);
    expect((await call(t, 'POST', `/bookings/${id}/cancel`, { cookie: tom })).statusCode).toBe(200);
    expect(await balance(tom)).toBe(1000);
  });

  it('is never spent twice by two bookings made at once', async () => {
    const tom = await friendWithCredit();
    const [a, b] = await Promise.all([book(tom), book(tom)]);
    const used = [a, b].filter((r) => r.statusCode === 201).map((r) => r.json().booking.creditCents as number);
    expect(used.reduce((sum, cents) => sum + cents, 0)).toBe(1000);
    expect(await balance(tom)).toBe(0);
  });
});

describe('the inviter is rewarded', () => {
  it("gets the same credit once the friend's first booking is charged, is told, and uses it next", async () => {
    const { code } = await referral();
    const tom = (await join('+4915100000002', 'Tom', code)).cookie;
    const first = (await book(tom)).json().booking.id as string;
    // Booked is not enough: the reward waits for the charge.
    expect(await balance(sara)).toBe(0);
    await doAndCharge(first);
    // MISK pays the credit: the pro is paid their share of the full price.
    expect(t.fake.transfers).toEqual([expect.objectContaining({ amountCents: PRO_SHARE })]);
    expect(await balance(sara)).toBe(1000);
    expect(await referral()).toMatchObject({ joined: 1, rewarded: 1, earnedCents: 1000, balanceCents: 1000 });
    const told = await t.pool.query<{ body: string; link: string | null; channel: string }>(
      "SELECT body, link, channel FROM notifications WHERE kind = 'account' AND user_id = (SELECT id FROM users WHERE phone = '+4915100000001')",
    );
    const inbox = (await call(t, 'GET', '/inbox', { cookie: sara })).json().messages as { body: string }[];
    expect(inbox.map((m) => m.body)).toContainEqual(expect.stringContaining('Tom had their first job done. €10 credit is now yours'));
    expect(told.rows.every((row) => row.channel === 'push')).toBe(true);

    // A second charged booking of the friend earns nothing more.
    const second = (await book(tom)).json().booking.id as string;
    await doAndCharge(second);
    expect(await balance(sara)).toBe(1000);

    // Sara's own next booking uses it; the receipt and the control panel show it.
    const own = (await book(sara)).json().booking;
    expect(own).toMatchObject({ creditCents: 1000, totalCents: JOB + FEE - 1000 });
    await doAndCharge(own.id);
    const receipt = (await call(t, 'GET', `/bookings/${own.id}/receipt`, { cookie: sara })).json().receipt;
    expect(receipt.lines).toContainEqual({ label: 'MISK credit', cents: -1000, kind: 'credit' });
    expect(receipt.totalCents).toBe(JOB + FEE - 1000);
    const admin = await signInAdmin(t);
    const seen = (await call(t, 'GET', `/admin/bookings/${own.id}`, { cookie: admin })).json().booking;
    expect(seen).toMatchObject({ creditCents: 1000, totalCents: JOB + FEE - 1000 });
    expect(seen.split).toEqual({ proCents: PRO_SHARE, miskCents: JOB + FEE - 1000 - PRO_SHARE });
    // Three bookings done and charged end to end.
  }, 30_000);
});

describe('the copy of your data', () => {
  it("holds the customer's code, the credit they were given and the friends who joined, by first name", async () => {
    const { code } = await referral();
    await join('+4915100000002', 'Tom', code);
    const idOf = async (phone: string) =>
      (await t.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', [phone])).rows[0]?.id ?? '';
    const saras = await buildUserData(t.pool, await idOf('+4915100000001'));
    expect(saras.asCustomer).toMatchObject({
      referrals: { code, credits: [], invited: [expect.objectContaining({ friendFirstName: 'Tom', rewardedAt: null })] },
    });
    const toms = await buildUserData(t.pool, await idOf('+4915100000002'));
    expect(toms.asCustomer).toMatchObject({
      referrals: { code: null, credits: [expect.objectContaining({ reason: 'referral_welcome', amountCents: 1000 })], invited: [] },
    });
  });
});

describe('the team sets the amount', () => {
  it('in Fees & payments, from €0 (off) to €50, and logs the change', async () => {
    const admin = await signInAdmin(t);
    expect((await call(t, 'GET', '/admin/settings', { cookie: admin })).json().settings.referralCreditCents).toBe(1000);
    const saved = await call(t, 'PATCH', '/admin/settings', { cookie: admin, body: { referralCreditCents: 1500 } });
    expect(saved.json().settings.referralCreditCents).toBe(1500);
    expect((await call(t, 'PATCH', '/admin/settings', { cookie: admin, body: { referralCreditCents: 5001 } })).statusCode).toBe(400);
    const log = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity as { action: string; details: object }[];
    expect(log[0]).toMatchObject({ action: 'referral_credit', details: { from: 1000, to: 1500 } });
    // A friend who signs up now gets the new amount, and so will the inviter.
    const friend = await join('+4915100000002', 'Tom', (await referral()).code);
    expect(await balance(friend.cookie)).toBe(1500);
  });
});
