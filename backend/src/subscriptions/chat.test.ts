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

let t: TestContext;
let market: Market;
let customer: string;
let pro: { cookie: string; proId: string };
let id: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  const admin = await signInAdmin(t);
  const plan = await call(t, 'POST', '/admin/plans', {
    cookie: admin,
    body: {
      name: 'Lawn care',
      categoryId: market.gardening,
      priceCents: 4900,
      frequency: 'weekly',
      visitMinutes: 60,
      tasks: ['Mow', 'Edge', 'Blow paths'],
      addonName: 'Hedge trimming',
      addonPriceCents: 1500,
      seasonal: false,
      pauseNoticeDays: 7,
      maxPauseWeeks: 4,
      minTermMonths: 3,
      proSharePct: 70,
    },
  });
  const planId = plan.json().plan.id;
  await call(t, 'POST', `/admin/plans/${planId}/status`, { cookie: admin, body: { published: true } });
  pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
  customer = await signIn(t, '+4915100000001', 'customer', 'Sara');
  const made = await call(t, 'POST', '/subscriptions', {
    cookie: customer,
    body: {
      planId,
      size: 'M',
      days: [2],
      timeWindow: 'morning',
      address: '12 Linden Street',
      postcode: '10115',
      withAddon: false,
      acceptTerms: true,
    },
  });
  id = made.json().subscription.id;
  await t.pool.query("UPDATE subscriptions SET status = 'active'");
});

const get = (url: string, cookie?: string) => call(t, 'GET', url, cookie ? { cookie } : {});
const say = (body: string, cookie = customer) => call(t, 'POST', `/subscriptions/${id}/messages`, { cookie, body: { body } });
const reply = (body: string, cookie = pro.cookie) => call(t, 'POST', `/pro/plan-chats/${id}/messages`, { cookie, body: { body } });

describe('the chat of a plan (D125)', () => {
  it('goes both ways, marks what is read, and links each side to its own chat', async () => {
    expect((await say('  Is the gate open? ')).json().message).toMatchObject({ from: 'customer', body: 'Is the gate open?', readAt: null });
    expect((await get(`/pro/plan-chats/${id}/chat`, pro.cookie)).json().chat).toEqual({
      planName: 'Lawn care',
      otherName: 'Sara',
      otherPhotoId: null,
    });
    const seen = (await get(`/pro/plan-chats/${id}/messages`, pro.cookie)).json();
    expect(seen.canWrite).toBe(true);
    expect(seen.messages).toHaveLength(1);
    expect((await reply('Yes')).statusCode).toBe(201);
    expect((await get(`/subscriptions/${id}`, customer)).json().subscription.unreadMessages).toBe(1);
    const all = (await get(`/subscriptions/${id}/messages`, customer)).json().messages as {
      from: string;
      body: string;
      readAt: string | null;
    }[];
    expect(all.map((m) => [m.from, m.body])).toEqual([
      ['customer', 'Is the gate open?'],
      ['pro', 'Yes'],
    ]);
    expect(all[0]?.readAt).toBeTruthy();
    expect((await get(`/subscriptions/${id}`, customer)).json().subscription.unreadMessages).toBe(0);
    const told = await t.pool.query<{ body: string; link: string }>(
      "SELECT body, link FROM inbox WHERE kind = 'chat_message' ORDER BY created_at, id",
    );
    expect(told.rows.map((row) => row.link).sort()).toEqual([`/my-plans/${id}/chat`, `/pro/plans/${id}/chat`].sort());
    // Never by text message or email.
    expect((await t.pool.query("SELECT 1 FROM notifications WHERE kind = 'chat_message' AND channel <> 'push'")).rowCount).toBe(0);
  });

  it("is only for the plan's customer and its regular pro", async () => {
    await say('Private');
    const otherCustomer = await signIn(t, '+4915100000002', 'customer');
    const otherPro = await approvedPro(t, '+4915100000102', { trades: [market.gardening] });
    const admin = await signInAdmin(t);
    for (const path of ['chat', 'messages']) {
      expect((await get(`/subscriptions/${id}/${path}`, otherCustomer)).statusCode).toBe(404);
      expect((await get(`/pro/plan-chats/${id}/${path}`, otherPro.cookie)).statusCode).toBe(404);
      expect((await get(`/subscriptions/${id}/${path}`)).statusCode).toBe(401);
      expect((await get(`/pro/plan-chats/${id}/${path}`, customer)).statusCode).toBe(403);
      expect((await get(`/subscriptions/${id}/${path}`, admin)).statusCode).toBe(403);
      // The pro is not the plan's customer, although a pro may book for themselves.
      expect((await get(`/subscriptions/${id}/${path}`, pro.cookie)).statusCode).toBe(404);
    }
    expect((await say('Hi', otherCustomer)).statusCode).toBe(404);
    expect((await reply('Hi', otherPro.cookie)).statusCode).toBe(404);
    expect((await t.pool.query('SELECT 1 FROM plan_messages')).rowCount).toBe(1);
  });

  it('shows a new regular pro nothing from before, and the old one nothing any more', async () => {
    await say('For Daniel only');
    await reply('A reply from the first pro');
    const next = await approvedPro(t, '+4915100000102', { trades: [market.gardening] });
    await t.pool.query('UPDATE subscriptions SET pro_id = $1', [next.proId]);
    expect((await get(`/pro/plan-chats/${id}/messages`, next.cookie)).json().messages).toEqual([]);
    expect((await get(`/pro/plan-chats/${id}/messages`, pro.cookie)).statusCode).toBe(404);
    expect((await reply('Still here', pro.cookie)).statusCode).toBe(404);
    expect((await get(`/subscriptions/${id}/messages`, customer)).json().messages).toHaveLength(2);
  });

  it('is read-only once the plan ended, and while it has no pro', async () => {
    await say('Hello');
    await t.pool.query("UPDATE subscriptions SET ends_at = now() - interval '1 minute'");
    expect((await get(`/subscriptions/${id}/messages`, customer)).json()).toMatchObject({ canWrite: false, messages: [{ body: 'Hello' }] });
    const closed = await say('Too late');
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toEqual({ error: 'plan_chat_closed' });
    expect((await reply('Too late')).json()).toEqual({ error: 'plan_chat_closed' });
    await t.pool.query('UPDATE subscriptions SET ends_at = NULL, pro_id = NULL');
    expect((await say('Anyone?')).json()).toEqual({ error: 'plan_chat_closed' });
  });

  it('does not exist for a plan whose sign-up is not finished', async () => {
    await t.pool.query("UPDATE subscriptions SET status = 'awaiting_payment'");
    expect((await say('Hello')).statusCode).toBe(404);
    expect((await get(`/pro/plan-chats/${id}/chat`, pro.cookie)).statusCode).toBe(404);
  });

  it('checks the text and limits how many messages one person sends', async () => {
    for (const body of ['', '   ', 'x'.repeat(1001)]) expect((await say(body)).statusCode).toBe(400);
    for (let n = 0; n < 60; n += 1) expect((await say(`Message ${n}`)).statusCode).toBe(201);
    expect((await say('One too many')).statusCode).toBe(429);
    expect((await reply('The pro still can')).statusCode).toBe(201);
  });

  it('lets only the regular pro of a plan, not a stand-in, open the chat from a visit', async () => {
    const visit = (await t.pool.query<{ id: string }>('SELECT id FROM subscription_visits ORDER BY starts_at LIMIT 1')).rows[0];
    expect((await get(`/pro/visits/${visit?.id}`, pro.cookie)).json().visit.canChat).toBe(true);
    const standIn = await approvedPro(t, '+4915100000102', { trades: [market.gardening] });
    await t.pool.query('UPDATE subscription_visits SET pro_id = $1 WHERE id = $2', [standIn.proId, visit?.id]);
    expect((await get(`/pro/visits/${visit?.id}`, standIn.cookie)).json().visit.canChat).toBe(false);
    expect((await get(`/pro/plan-chats/${id}/messages`, standIn.cookie)).statusCode).toBe(404);
  });
});

describe('My plan (D125)', () => {
  it("lists the paid months of one's own plan only", async () => {
    const ref = [...t.fake.subscriptions.keys()][0] ?? '';
    expect((await get(`/subscriptions/${id}/receipts`, customer)).json()).toEqual({ receipts: [] });
    t.fake.receipts.set(ref, [
      { id: 'in_1', number: 'M-1', paidAt: new Date('2026-12-01T09:00:00Z'), amountCents: 4900, pdfUrl: 'https://pay.example/1.pdf' },
    ]);
    const mine = await get(`/subscriptions/${id}/receipts`, customer);
    expect(mine.json().receipts).toEqual([
      { id: 'in_1', number: 'M-1', paidAt: '2026-12-01T09:00:00.000Z', amountCents: 4900, pdfUrl: 'https://pay.example/1.pdf' },
    ]);
    expect(mine.headers['cache-control']).toContain('no-store');
    expect((await get(`/subscriptions/${id}/receipts`, await signIn(t, '+4915100000002', 'customer'))).statusCode).toBe(404);
    expect((await get(`/subscriptions/${id}/receipts`)).statusCode).toBe(401);
    t.fake.failures.add('receipts');
    expect((await get(`/subscriptions/${id}/receipts`, customer)).json()).toEqual({ error: 'payment_unavailable' });
  });

  it("counts this year's pause weeks, not withdrawn ones or another year's, and names who comes", async () => {
    const year = Number((await t.pool.query<{ y: string }>("SELECT to_char(now() AT TIME ZONE 'Europe/Berlin', 'YYYY') AS y")).rows[0]?.y);
    const add = (day: string, weeks: number, status: string) =>
      t.pool.query(
        `INSERT INTO subscription_pauses (subscription_id, customer_id, starts_on, weeks, starts_at, ends_at, status)
         SELECT id, customer_id, $2::date, $3::int, $2::date, $2::date + $3::int * 7, $4 FROM subscriptions WHERE id = $1`,
        [id, day, weeks, status],
      );
    await add(`${year}-01-05`, 1, 'active');
    await add(`${year}-03-05`, 2, 'active');
    await add(`${year}-05-05`, 1, 'withdrawn');
    await add(`${year + 1}-01-05`, 1, 'active');
    const { subscription } = (await get(`/subscriptions/${id}`, customer)).json();
    expect(subscription.pauseWeeksUsedThisYear).toBe(3);
    expect(subscription.visits.length).toBeGreaterThan(0);
    expect(new Set(subscription.visits.map((v: { proName: string }) => v.proName))).toEqual(new Set([subscription.proName]));
  });
});
