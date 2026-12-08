import {
  approvedPro,
  call,
  createTestContext,
  resetDatabase,
  seedMarket,
  signIn,
  signInAdmin,
  type Market,
  type TestContext,
} from '../../test/helpers.js';
import { inSeason, MAX_REPEAT_SUGGESTIONS, planNudge, repeatSuggestions } from './repeat.js';

/** D143: the smarter "Book again": repeat suggestions, the monthly plan nudge, and the catalogue fields behind them. */

const TIMEZONE = 'Europe/Berlin';
const DAY = 24 * 3600 * 1000;

let t: TestContext;
let market: Market;
let customer: string;
let customerId: string;
let proId: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  customer = await signIn(t, '+4915100000001', 'customer', 'Sara');
  customerId = (await t.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', ['+4915100000001'])).rows[0]?.id ?? '';
  proId = (await approvedPro(t, '+4915100000101', { trades: [market.gardening, market.plumbing] })).proId;
});

const get = (url: string, cookie = customer) => call(t, 'GET', url, { cookie });
const post = (url: string, body?: unknown, cookie = customer) => call(t, 'POST', url, { cookie, ...(body === undefined ? {} : { body }) });

/** Sets how often a service repeats and its season (null: all year). */
async function setRepeat(serviceId: string, repeatDays: number | null, season: [number, number] | null = null) {
  await t.pool.query('UPDATE services SET repeat_days = $2, season_from = $3, season_to = $4 WHERE id = $1', [
    serviceId,
    repeatDays,
    season?.[0] ?? null,
    season?.[1] ?? null,
  ]);
}

/** A booking of one service for the customer; `at` is when it was completed (or starts, for open ones). */
async function book(
  serviceId: string,
  categoryId: string,
  at: Date,
  status: string = 'completed',
  options: { size?: string; priceCents?: number } = {},
) {
  const service = (await t.pool.query<{ name: string }>('SELECT name FROM services WHERE id = $1', [serviceId])).rows[0];
  const open = status !== 'completed';
  const inserted = await t.pool.query<{ id: string }>(
    `INSERT INTO bookings (customer_id, service_id, category_id, service_name, size, address, postcode, starts_at, ends_at, status,
       price_cents, fee_cents, pro_share_pct, pro_id, completed_at)
     VALUES ($1, $2, $3, $4, $5, '12 Linden Street', '10115', $6, $6::timestamptz + interval '1 hour', $7, $8, 0, 82,
       $9, $10) RETURNING id`,
    [
      customerId,
      serviceId,
      categoryId,
      service?.name,
      options.size ?? 'M',
      at,
      status,
      options.priceCents ?? 4000,
      open ? null : proId,
      open ? null : at,
    ],
  );
  const id = inserted.rows[0]?.id ?? '';
  await t.pool.query(
    `INSERT INTO booking_services (booking_id, position, service_id, name, price_cents, duration_minutes) VALUES ($1, 0, $2, $3, $4, 60)`,
    [id, serviceId, service?.name, options.priceCents ?? 4000],
  );
  return id;
}

const ago = (days: number, from = new Date()) => new Date(from.getTime() - days * DAY);
const names = async (now: Date) => (await repeatSuggestions(t.pool, customerId, TIMEZONE, now)).map((s) => s.serviceName);

describe('seasons', () => {
  it('counts months in a season, wrapping over New Year', () => {
    expect(inSeason(7, null, null)).toBe(true);
    expect(inSeason(3, 3, 10)).toBe(true);
    expect(inSeason(10, 3, 10)).toBe(true);
    expect(inSeason(2, 3, 10)).toBe(false);
    expect(inSeason(11, 3, 10)).toBe(false);
    expect(inSeason(12, 11, 2)).toBe(true);
    expect(inSeason(1, 11, 2)).toBe(true);
    expect(inSeason(6, 11, 2)).toBe(false);
  });
});

describe('repeat suggestions', () => {
  const NOW = new Date('2026-06-20T10:00:00Z');

  it('suggests a service once its repeat interval has passed, with what the booking flow starts from', async () => {
    await setRepeat(market.mowing, 14);
    await book(market.mowing, market.gardening, ago(14, NOW), 'completed', { size: 'L' });
    expect(await repeatSuggestions(t.pool, customerId, TIMEZONE, NOW)).toEqual([
      {
        serviceId: market.mowing,
        serviceName: 'Lawn mowing',
        categorySlug: 'gardening',
        daysAgo: 14,
        repeatDays: 14,
        size: 'L',
        address: '12 Linden Street',
        postcode: '10115',
      },
    ]);
  });

  it('waits until the interval has passed and never suggests services without one', async () => {
    await setRepeat(market.mowing, 14);
    await book(market.mowing, market.gardening, ago(13, NOW));
    await book(market.hedge, market.gardening, ago(300, NOW));
    expect(await names(NOW)).toEqual([]);
    expect(await names(new Date(NOW.getTime() + DAY))).toEqual(['Lawn mowing']);
  });

  it('uses the last completed booking, and ignores cancelled ones', async () => {
    await setRepeat(market.mowing, 14);
    await book(market.mowing, market.gardening, ago(40, NOW));
    await book(market.mowing, market.gardening, ago(5, NOW));
    expect(await names(NOW)).toEqual([]);
    await t.pool.query(`UPDATE bookings SET status = 'cancelled', completed_at = NULL WHERE completed_at > $1`, [ago(10, NOW)]);
    expect(await names(NOW)).toEqual(['Lawn mowing']);
  });

  it('counts days and months in the market time zone', async () => {
    await setRepeat(market.mowing, 14, [3, 10]);
    // Completed 18 Oct 21:30 in Berlin (UTC+2): two weeks later is 1 Nov in Berlin, but still 31 Oct in UTC.
    await book(market.mowing, market.gardening, new Date('2026-10-18T19:30:00Z'));
    // 31 Oct 23:30 in Berlin (UTC+1): in season, 13 market days after the booking.
    expect(await names(new Date('2026-10-31T22:30:00Z'))).toEqual([]);
    await t.pool.query('UPDATE services SET repeat_days = 13 WHERE id = $1', [market.mowing]);
    expect(await names(new Date('2026-10-31T22:30:00Z'))).toEqual(['Lawn mowing']);
    // 1 Nov 00:30 in Berlin, still 31 Oct in UTC: November is out of season.
    expect(await names(new Date('2026-10-31T23:30:00Z'))).toEqual([]);
  });

  it('starts the season on the first day of its first month in the market time zone', async () => {
    await setRepeat(market.mowing, 14, [3, 10]);
    await book(market.mowing, market.gardening, new Date('2025-10-01T10:00:00Z'));
    // 1 Mar 00:30 in Berlin (UTC+1) is still 28 Feb in UTC.
    expect(await names(new Date('2026-02-28T22:30:00Z'))).toEqual([]);
    expect(await names(new Date('2026-02-28T23:30:00Z'))).toEqual(['Lawn mowing']);
  });

  it('keeps a season that wraps over New Year', async () => {
    await setRepeat(market.mowing, 14, [11, 2]);
    await book(market.mowing, market.gardening, new Date('2026-06-01T10:00:00Z'));
    expect(await names(new Date('2026-12-15T10:00:00Z'))).toEqual(['Lawn mowing']);
    expect(await names(new Date('2027-01-15T10:00:00Z'))).toEqual(['Lawn mowing']);
    expect(await names(new Date('2027-03-15T10:00:00Z'))).toEqual([]);
  });

  it('is suppressed by an upcoming booking of the same service only', async () => {
    await setRepeat(market.mowing, 14);
    await setRepeat(market.hedge, 14);
    const now = new Date();
    await book(market.mowing, market.gardening, ago(20, now));
    await book(market.hedge, market.gardening, ago(20, now));
    await book(market.mowing, market.gardening, new Date(now.getTime() + 3 * DAY), 'searching');
    expect(await names(now)).toEqual(['Hedge trimming']);
    // A cancelled one does not count.
    await t.pool.query(`UPDATE bookings SET status = 'cancelled' WHERE status = 'searching'`);
    expect((await names(now)).sort()).toEqual(['Hedge trimming', 'Lawn mowing']);
  });

  it('is suppressed by a running plan of the same trade', async () => {
    await setRepeat(market.mowing, 14);
    await setRepeat(market.leak, 14);
    const now = new Date();
    await book(market.mowing, market.gardening, ago(20, now));
    await book(market.leak, market.plumbing, ago(20, now));
    await subscribe('active');
    expect(await names(now)).toEqual(['Leak repair']);
    await t.pool.query(`UPDATE subscriptions SET status = 'cancelled'`);
    expect((await names(now)).sort()).toEqual(['Lawn mowing', 'Leak repair']);
  });

  it('stays away for a service or trade that is no longer on sale', async () => {
    await setRepeat(market.mowing, 14);
    await setRepeat(market.leak, 14);
    const now = new Date();
    await book(market.mowing, market.gardening, ago(20, now));
    await book(market.leak, market.plumbing, ago(20, now));
    await t.pool.query('UPDATE services SET active = false WHERE id = $1', [market.mowing]);
    expect(await names(now)).toEqual(['Leak repair']);
    await t.pool.query('UPDATE categories SET active = false WHERE id = $1', [market.plumbing]);
    expect(await names(now)).toEqual([]);
    await t.pool.query('UPDATE categories SET active = true WHERE id = $1', [market.plumbing]);
    await t.pool.query('UPDATE services SET active = false, removed_at = now() WHERE id = $1', [market.leak]);
    expect(await names(now)).toEqual([]);
  });

  it('shows at most two, the most overdue first', async () => {
    await setRepeat(market.mowing, 14); // 6 days overdue
    await setRepeat(market.hedge, 90); // 30 days overdue
    await setRepeat(market.leak, 30); // 10 days overdue
    await book(market.mowing, market.gardening, ago(20, NOW));
    await book(market.hedge, market.gardening, ago(120, NOW));
    await book(market.leak, market.plumbing, ago(40, NOW));
    expect(MAX_REPEAT_SUGGESTIONS).toBe(2);
    expect(await names(NOW)).toEqual(['Hedge trimming', 'Leak repair']);
  });

  it('only for the customer who booked', async () => {
    await setRepeat(market.mowing, 14);
    await book(market.mowing, market.gardening, ago(20));
    const other = await signIn(t, '+4915100000002', 'customer', 'Ben');
    expect((await get('/home', other)).json().repeatSuggestions).toEqual([]);
    expect((await get('/home')).json().repeatSuggestions).toHaveLength(1);
  });

  it('is dismissed with "Not now" until the next completed booking of that service', async () => {
    await setRepeat(market.mowing, 14);
    await setRepeat(market.hedge, 14);
    const now = new Date();
    await book(market.mowing, market.gardening, ago(20, now));
    await book(market.hedge, market.gardening, ago(20, now));
    expect((await get('/home')).json().repeatSuggestions).toHaveLength(2);

    expect((await post(`/home/repeat-suggestions/${market.mowing}/dismiss`)).statusCode).toBe(204);
    // Twice is fine.
    expect((await post(`/home/repeat-suggestions/${market.mowing}/dismiss`)).statusCode).toBe(204);
    expect((await get('/home')).json().repeatSuggestions.map((s: { serviceName: string }) => s.serviceName)).toEqual(['Hedge trimming']);
    expect(await names(new Date(now.getTime() + 60 * DAY))).toEqual(['Hedge trimming']);

    // Mowing is done again after the dismissal; two weeks later it is due again.
    await book(market.mowing, market.gardening, new Date(now.getTime() + 60_000));
    expect((await names(new Date(now.getTime() + 20 * DAY))).sort()).toEqual(['Hedge trimming', 'Lawn mowing']);
  });

  it('rejects dismissing a service that does not exist, and signed-out calls', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await post(`/home/repeat-suggestions/${missing}/dismiss`)).json()).toEqual({ error: 'service_not_found' });
    expect((await post('/home/repeat-suggestions/nope/dismiss')).statusCode).toBe(400);
    expect((await call(t, 'POST', `/home/repeat-suggestions/${market.mowing}/dismiss`)).statusCode).toBe(401);
  });

  it('adds the interval to the Bookings list for the "Usually every 2 weeks" hint', async () => {
    await setRepeat(market.mowing, 14);
    await book(market.mowing, market.gardening, ago(2));
    await book(market.leak, market.plumbing, ago(3));
    const rows = (await get('/bookings')).json().bookings as { serviceName: string; repeatDays: number | null }[];
    expect(rows.map((r) => [r.serviceName, r.repeatDays])).toEqual([
      ['Lawn mowing', 14],
      ['Leak repair', null],
    ]);
  });
});

/** A running (or other) plan of the gardening trade for the customer. */
async function subscribe(status: string, categoryId = market.gardening) {
  const plan = await t.pool.query<{ id: string }>(
    `INSERT INTO plans (name, category_id, price_cents, frequency, visit_minutes, tasks, status, published_at)
     VALUES ('Sub plan', $1, 3000, 'weekly', 60, '{Mow}', 'published', now()) RETURNING id`,
    [categoryId],
  );
  await t.pool.query(
    `INSERT INTO subscriptions (customer_id, plan_id, category_id, plan_name, tasks, size, frequency, days, time_window,
       visit_minutes, address, postcode, with_addon, price_cents, pro_share_pct, seasonal, skips_per_month, min_term_months, status)
     VALUES ($1, $2, $3, 'Sub plan', '{Mow}', 'M', 'weekly', '{2}', 'morning', 60, '12 Linden Street', '10115',
       false, 3000, 70, false, 2, 3, $4)`,
    [customerId, plan.rows[0]?.id, categoryId, status],
  );
}

describe('monthly plan nudge', () => {
  async function plan(name: string, priceCents: number, status: 'draft' | 'published' = 'published', categoryId = market.gardening) {
    const result = await t.pool.query<{ id: string }>(
      `INSERT INTO plans (name, category_id, price_cents, frequency, visit_minutes, tasks, status, published_at)
       VALUES ($1, $2, $3, 'weekly', 60, '{Mow}', $4, CASE WHEN $4 = 'published' THEN now() END) RETURNING id`,
      [name, categoryId, priceCents, status],
    );
    return result.rows[0]?.id ?? '';
  }
  async function threeBookings(priceCents = 4000) {
    for (const days of [5, 30, 60]) await book(market.mowing, market.gardening, ago(days), 'completed', { priceCents });
  }

  it('suggests the cheapest published plan after three bookings of a trade in 90 days, with an honest saving', async () => {
    await threeBookings();
    const cheap = await plan('Lawn care', 3000);
    await plan('Garden care', 5000);
    await plan('Draft care', 1000, 'draft');
    // 3 x EUR 40 in 90 days is EUR 40 a month; the plan costs EUR 30 a month for a medium garden.
    expect(await planNudge(t.pool, customerId)).toEqual({
      categoryId: market.gardening,
      categorySlug: 'gardening',
      categoryName: 'Gardening',
      bookings: 3,
      plan: { id: cheap, name: 'Lawn care', monthlyCents: 3000 },
      averageMonthlyCents: 4000,
      savingCents: 1000,
    });
    expect((await get('/home')).json().planNudge).toMatchObject({ plan: { name: 'Lawn care' }, savingCents: 1000 });
  });

  it('prices the plan for the size the customer books and claims no saving when it is not cheaper', async () => {
    for (const days of [5, 30, 60]) await book(market.mowing, market.gardening, ago(days), 'completed', { size: 'L' });
    await plan('Lawn care', 3000);
    const nudge = await planNudge(t.pool, customerId);
    // A large garden costs 35% more: EUR 40.50, above the EUR 40 the bookings cost a month.
    expect(nudge).toMatchObject({ plan: { monthlyCents: 4050 }, averageMonthlyCents: 4000, savingCents: null });
  });

  it('needs three bookings of one trade, within 90 days, and a published plan for it', async () => {
    await plan('Lawn care', 3000);
    await book(market.mowing, market.gardening, ago(5));
    await book(market.mowing, market.gardening, ago(30));
    // Two in the window, one too old, and one of another trade.
    await book(market.mowing, market.gardening, ago(95));
    await book(market.leak, market.plumbing, ago(10));
    expect(await planNudge(t.pool, customerId)).toBeNull();
    await book(market.hedge, market.gardening, ago(45));
    expect(await planNudge(t.pool, customerId)).toMatchObject({ bookings: 3 });
    await t.pool.query(`UPDATE plans SET status = 'draft'`);
    expect(await planNudge(t.pool, customerId)).toBeNull();
  });

  it('does not count cancelled bookings, and stays away from customers with a running plan of the trade', async () => {
    await plan('Lawn care', 3000);
    await threeBookings();
    await t.pool.query(`UPDATE bookings SET status = 'cancelled', completed_at = NULL WHERE id = (SELECT id FROM bookings LIMIT 1)`);
    expect(await planNudge(t.pool, customerId)).toBeNull();
    await book(market.mowing, market.gardening, ago(2));
    expect(await planNudge(t.pool, customerId)).not.toBeNull();
    await subscribe('past_due');
    expect(await planNudge(t.pool, customerId)).toBeNull();
    await t.pool.query(`UPDATE subscriptions SET status = 'cancelled'`);
    expect(await planNudge(t.pool, customerId)).not.toBeNull();
  });

  it('is dismissed with "Not now" until the next completed booking of the trade', async () => {
    await threeBookings();
    await plan('Lawn care', 3000);
    expect((await post(`/home/plan-nudge/${market.gardening}/dismiss`)).statusCode).toBe(204);
    expect((await get('/home')).json().planNudge).toBeNull();
    await book(market.hedge, market.gardening, new Date(Date.now() + 60_000));
    expect((await get('/home')).json().planNudge).toMatchObject({ bookings: 4 });
  });

  it('rejects dismissing a trade that does not exist', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await post(`/home/plan-nudge/${missing}/dismiss`)).json()).toEqual({ error: 'trade_not_found' });
  });
});

describe('repeat interval and season in the catalogue', () => {
  const patch = (serviceId: string, body: unknown, cookie: string) => call(t, 'PATCH', `/admin/services/${serviceId}`, { cookie, body });

  it('lets an admin set and clear how often a service repeats and its season, and shows them to everyone', async () => {
    const admin = await signInAdmin(t);
    const set = await patch(market.mowing, { repeatDays: 14, seasonFrom: 3, seasonTo: 10 }, admin);
    expect(set.statusCode).toBe(200);
    expect(set.json().service).toMatchObject({ repeatDays: 14, seasonFrom: 3, seasonTo: 10 });
    const row = (await call(t, 'GET', '/catalogue')).json().categories[0].services.find((s: { id: string }) => s.id === market.mowing);
    expect(row).toMatchObject({ repeatDays: 14, seasonFrom: 3, seasonTo: 10 });
    // Setting one field leaves the others.
    expect((await patch(market.mowing, { repeatDays: 21 }, admin)).json().service).toMatchObject({
      repeatDays: 21,
      seasonFrom: 3,
      seasonTo: 10,
    });
    expect((await patch(market.mowing, { repeatDays: null, seasonFrom: null, seasonTo: null }, admin)).json().service).toMatchObject({
      repeatDays: null,
      seasonFrom: null,
      seasonTo: null,
    });
    const log = await t.pool.query(`SELECT details FROM catalogue_changes WHERE action = 'service_edited' ORDER BY id`);
    expect(log.rows[0]?.details).toEqual({ fields: ['repeatDays', 'seasonFrom', 'seasonTo'] });
  });

  it('takes the fields on a new service too', async () => {
    const admin = await signInAdmin(t);
    const created = await call(t, 'POST', '/admin/services', {
      cookie: admin,
      body: {
        categoryId: market.gardening,
        name: 'Leaf clearing',
        priceCents: 5000,
        durationMinutes: 60,
        repeatDays: 30,
        seasonFrom: 10,
        seasonTo: 12,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().service).toMatchObject({ repeatDays: 30, seasonFrom: 10, seasonTo: 12 });
  });

  it('checks the interval and the months', async () => {
    const admin = await signInAdmin(t);
    for (const body of [
      { repeatDays: 6 },
      { repeatDays: 366 },
      { repeatDays: 14.5 },
      { seasonFrom: 0, seasonTo: 5 },
      { seasonFrom: 3, seasonTo: 13 },
    ]) {
      expect((await patch(market.mowing, body, admin)).statusCode).toBe(400);
    }
    // A season needs both months, whichever way it is changed.
    expect((await patch(market.mowing, { seasonFrom: 3 }, admin)).json()).toEqual({ error: 'season_incomplete' });
    expect((await patch(market.mowing, { seasonFrom: 3, seasonTo: 10 }, admin)).statusCode).toBe(200);
    expect((await patch(market.mowing, { seasonTo: null }, admin)).json()).toEqual({ error: 'season_incomplete' });
    const created = await call(t, 'POST', '/admin/services', {
      cookie: admin,
      body: { categoryId: market.gardening, name: 'Leaf clearing', priceCents: 5000, durationMinutes: 60, seasonTo: 12 },
    });
    expect(created.json()).toEqual({ error: 'season_incomplete' });
    const stored = await t.pool.query('SELECT repeat_days, season_from, season_to FROM services WHERE id = $1', [market.mowing]);
    expect(stored.rows[0]).toEqual({ repeat_days: null, season_from: 3, season_to: 10 });
  });

  it('is for admins only', async () => {
    expect((await patch(market.mowing, { repeatDays: 14 }, customer)).statusCode).toBe(403);
    expect((await call(t, 'PATCH', `/admin/services/${market.mowing}`, { body: { repeatDays: 14 } })).statusCode).toBe(401);
    const pro = (await approvedPro(t, '+4915100000103', { trades: [market.gardening] })).cookie;
    expect((await patch(market.mowing, { repeatDays: 14 }, pro)).statusCode).toBe(403);
    expect((await t.pool.query('SELECT repeat_days FROM services WHERE id = $1', [market.mowing])).rows[0]).toEqual({ repeat_days: null });
  });
});
