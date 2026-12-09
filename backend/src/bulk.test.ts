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
} from '../test/helpers.js';
import { cleanFilters, MAX_VIEWS } from './settings/saved-views.js';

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

/** A team member with the given role (D35). */
async function teamMember(username: string, role: 'operations' | 'support' | 'finance') {
  const cookie = await signInAdmin(t, username);
  await t.pool.query('UPDATE users SET admin_role = $2 WHERE username = $1', [username, role]);
  return cookie;
}

/** Books the given number of different free slots for the customer; the pro makes them bookable. */
async function bookings(count: number): Promise<string[]> {
  const slots = (await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie: customer })).json().slots as {
    startsAt: string;
    available: boolean;
  }[];
  const free = slots.filter((s) => s.available).slice(0, count);
  const ids: string[] = [];
  for (const slot of free) {
    const response = await call(t, 'POST', '/bookings', {
      cookie: customer,
      body: { serviceId: market.mowing, size: 'M', address: '12 Linden Street', postcode: '10115', startsAt: slot.startsAt },
    });
    expect(response.statusCode).toBe(201);
    ids.push(response.json().booking.id);
  }
  expect(ids).toHaveLength(count);
  return ids;
}

const status = async (id: string) =>
  (await t.pool.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [id])).rows[0]?.status;

describe('POST /admin/bookings/bulk', () => {
  it('cancels many bookings with one note, skipping one that cannot be cancelled, and logs each', async () => {
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    const [a, b, c] = await bookings(3);
    await call(t, 'POST', `/admin/bookings/${c}/cancel`, { cookie: admin });

    const response = await call(t, 'POST', '/admin/bookings/bulk', {
      cookie: admin,
      body: { action: 'cancel', ids: [a, b, c], note: 'Storm warning for the whole city', sendToCustomer: true },
    });
    expect(response.statusCode).toBe(200);
    const outcome = response.json();
    expect(outcome).toMatchObject({ done: 2, failed: 1 });
    expect(outcome.results.slice(0, 2)).toEqual([
      { id: a, ok: true },
      { id: b, ok: true },
    ]);
    expect(outcome.results[2]).toMatchObject({ id: c, ok: false, error: expect.any(String) });
    expect(await status(a ?? '')).toBe('cancelled');
    expect(await status(b ?? '')).toBe('cancelled');
    const logged = await t.pool.query(
      `SELECT details FROM booking_admin_actions WHERE booking_id = ANY($1) AND action = 'cancelled' ORDER BY id`,
      [[a, b]],
    );
    expect(logged.rows.map((r) => r.details)).toEqual([
      { note: 'Storm warning for the whole city', sentToCustomer: true },
      { note: 'Storm warning for the whole city', sentToCustomer: true },
    ]);
  });

  it('restarts the search for many bookings and reports a missing one', async () => {
    const pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    const [a] = await bookings(1);
    // The only pro passed, so nobody has the job.
    const offers = (await call(t, 'GET', '/pro/offers', { cookie: pro.cookie })).json().offers as { id: string }[];
    for (const offer of offers) await call(t, 'POST', `/pro/offers/${offer.id}/decline`, { cookie: pro.cookie });
    expect(await status(a ?? '')).toBe('unassigned');
    const missing = '00000000-0000-4000-8000-000000000000';

    const outcome = (
      await call(t, 'POST', '/admin/bookings/bulk', { cookie: admin, body: { action: 'restart_search', ids: [a, missing] } })
    ).json();
    expect(outcome).toEqual({
      results: [
        { id: a, ok: true },
        { id: missing, ok: false, error: 'not_found' },
      ],
      done: 1,
      failed: 1,
    });
    expect(await status(a ?? '')).toBe('searching');
  });

  it('checks the request: a note to send needs words, no duplicates, at most 50, and only the team', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const post = (body: unknown, cookie = admin) => call(t, 'POST', '/admin/bookings/bulk', { cookie, body });
    expect((await post({ action: 'cancel', ids: [id], note: ' ', sendToCustomer: true })).json()).toEqual({ error: 'note_required' });
    expect((await post({ action: 'restart_search', ids: [id], note: 'Why' })).statusCode).toBe(400);
    expect((await post({ action: 'cancel', ids: [id, id] })).statusCode).toBe(400);
    expect((await post({ action: 'cancel', ids: [] })).statusCode).toBe(400);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect((await post({ action: 'cancel', ids: many })).statusCode).toBe(400);
    expect((await post({ action: 'delete', ids: [id] })).statusCode).toBe(400);
    expect((await post({ action: 'cancel', ids: [id] }, customer)).statusCode).toBe(403);
  });
});

describe('POST /admin/pros/bulk', () => {
  it('pauses and resumes many pros, skipping one already in that state', async () => {
    const one = await approvedPro(t, '+4915100000101', { trades: [market.gardening], firstName: 'One' });
    const two = await approvedPro(t, '+4915100000102', { trades: [market.gardening], firstName: 'Two' });
    await call(t, 'POST', `/admin/pros/${two.proId}/pause`, { cookie: admin });

    const paused = (
      await call(t, 'POST', '/admin/pros/bulk', { cookie: admin, body: { action: 'pause', ids: [one.proId, two.proId] } })
    ).json();
    expect(paused).toEqual({
      results: [
        { id: one.proId, ok: true },
        { id: two.proId, ok: false, error: 'invalid_status' },
      ],
      done: 1,
      failed: 1,
    });
    const pausedRows = await t.pool.query('SELECT count(*)::int AS n FROM pro_profiles WHERE jobs_paused_at IS NOT NULL');
    expect(pausedRows.rows[0].n).toBe(2);
    const actions = await t.pool.query(`SELECT count(*)::int AS n FROM pro_admin_actions WHERE pro_id = $1 AND action = 'jobs_paused'`, [
      one.proId,
    ]);
    expect(actions.rows[0].n).toBe(1);

    const resumed = (
      await call(t, 'POST', '/admin/pros/bulk', { cookie: admin, body: { action: 'resume', ids: [one.proId, two.proId] } })
    ).json();
    expect(resumed).toMatchObject({ done: 2, failed: 0 });
  });

  it('is only for team members who may open Providers', async () => {
    const finance = await teamMember('fin', 'finance');
    const response = await call(t, 'POST', '/admin/pros/bulk', {
      cookie: finance,
      body: { action: 'pause', ids: ['00000000-0000-4000-8000-000000000001'] },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe('saved views', () => {
  it('keeps only the filters a page knows, trimmed and without empty ones', () => {
    expect(cleanFilters('bookings', { tab: 'needs_action', q: ' B-10 ', trade: '', layout: 'board' })).toEqual({
      tab: 'needs_action',
      q: 'B-10',
      layout: 'board',
    });
    expect(cleanFilters('bookings', { tab: 'nonsense' })).toBeNull();
    expect(cleanFilters('bookings', { trade: 'not-a-uuid' })).toBeNull();
    expect(cleanFilters('bookings', { open: 'booking:x' })).toBeNull();
    expect(cleanFilters('providers', { tab: 'suspended', q: 'Anna' })).toEqual({ tab: 'suspended', q: 'Anna' });
    expect(cleanFilters('providers', { layout: 'board' })).toBeNull();
    expect(cleanFilters('providers', { q: 5 })).toBeNull();
  });

  it('saves, lists and removes a member’s own views, one name once per page', async () => {
    const save = (body: unknown, cookie = admin) => call(t, 'POST', '/admin/saved-views', { cookie, body });
    const created = await save({
      page: 'bookings',
      name: '  Needs   action, gardening ',
      filters: { tab: 'needs_action', trade: market.gardening },
    });
    expect(created.statusCode).toBe(201);
    const view = created.json().view;
    expect(view).toMatchObject({ name: 'Needs action, gardening', filters: { tab: 'needs_action', trade: market.gardening } });
    expect((await save({ page: 'bookings', name: 'needs ACTION, gardening', filters: {} })).json()).toEqual({
      error: 'saved_view_name_taken',
    });
    // The same name on another page is fine.
    expect((await save({ page: 'providers', name: 'Needs action, gardening', filters: { tab: 'applications' } })).statusCode).toBe(201);
    expect((await save({ page: 'bookings', name: 'Bad', filters: { tab: 'nope' } })).json()).toEqual({ error: 'invalid_filters' });
    expect((await save({ page: 'bookings', name: '   ', filters: {} })).statusCode).toBe(400);

    const list = async (cookie = admin, page = 'bookings') => call(t, 'GET', `/admin/saved-views?page=${page}`, { cookie });
    expect((await list()).json().views).toEqual([view]);

    // Another member sees none of them and cannot remove them.
    const other = await teamMember('ops', 'operations');
    expect((await list(other)).json().views).toEqual([]);
    expect((await call(t, 'DELETE', `/admin/saved-views/${view.id}`, { cookie: other })).statusCode).toBe(404);

    expect((await call(t, 'DELETE', `/admin/saved-views/${view.id}`, { cookie: admin })).statusCode).toBe(204);
    expect((await list()).json().views).toEqual([]);
  });

  it(`allows at most ${MAX_VIEWS} views per page`, async () => {
    for (let i = 0; i < MAX_VIEWS; i += 1) {
      expect(
        (await call(t, 'POST', '/admin/saved-views', { cookie: admin, body: { page: 'bookings', name: `View ${i}`, filters: {} } }))
          .statusCode,
      ).toBe(201);
    }
    const over = await call(t, 'POST', '/admin/saved-views', { cookie: admin, body: { page: 'bookings', name: 'One more', filters: {} } });
    expect(over.json()).toEqual({ error: 'saved_views_limit' });
  });

  it('is only for pages the member may open, and only for the team', async () => {
    const finance = await teamMember('fin', 'finance');
    expect((await call(t, 'GET', '/admin/saved-views?page=providers', { cookie: finance })).statusCode).toBe(403);
    expect((await call(t, 'GET', '/admin/saved-views?page=bookings', { cookie: finance })).statusCode).toBe(200);
    expect((await call(t, 'GET', '/admin/saved-views?page=bookings', { cookie: customer })).statusCode).toBe(403);
  });
});
