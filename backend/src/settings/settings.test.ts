import { hashPassword } from '../auth/passwords.js';
import { reminderTick, ratingRequestTick } from '../bookings/reminders.js';
import { dispatchOnce, enqueue } from '../notifications/outbox.js';
import { nextPayoutDate, payoutScheduleTick } from '../payments/payouts.js';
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

let t: TestContext;
let market: Market;
let admin: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  t.emails.length = 0;
  market = await seedMarket(t.pool);
  admin = await signInAdmin(t);
});

const get = (url: string, cookie = admin) => call(t, 'GET', url, { cookie });
const patch = (url: string, body: unknown, cookie = admin) => call(t, 'PATCH', url, { cookie, body });
const post = (url: string, body?: unknown, cookie = admin) => call(t, 'POST', url, { cookie, ...(body === undefined ? {} : { body }) });
const activity = async () => (await get('/admin/activity')).json().activity as { area: string; action: string; details: Record<string, unknown> }[];
const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;

async function teammate(username: string, role: string) {
  await t.pool.query(`INSERT INTO users (username, password_hash, role, admin_role) VALUES ($1, $2, 'admin', $3)`, [
    username,
    await hashPassword('a long teammate password'),
    role,
  ]);
  const response = await call(t, 'POST', '/auth/admin/login', { body: { username, password: 'a long teammate password' } });
  return sessionCookie(response);
}

describe('fees and payments', () => {
  it('sets the service fee, the commission between 10% and 30%, and the payout interval, and logs each change', async () => {
    const before = (await get('/admin/settings')).json().settings;
    expect(before).toMatchObject({ serviceFeeCents: 290, commissionPct: 18, proSharePct: 82, payoutInterval: 'weekly', freeCancelHours: 24 });
    const saved = await patch('/admin/settings', { serviceFeeCents: 350, commissionPct: 20, payoutInterval: 'monthly' });
    expect(saved.json().settings).toMatchObject({ serviceFeeCents: 350, commissionPct: 20, proSharePct: 80, payoutInterval: 'monthly' });
    for (const commissionPct of [9, 31]) {
      expect((await patch('/admin/settings', { commissionPct })).statusCode).toBe(400);
    }
    expect((await patch('/admin/settings', { proSharePct: 80 })).statusCode).toBe(400);
    expect((await activity()).map((a) => [a.action, a.details])).toEqual([
      ['payout_interval', { from: 'weekly', to: 'monthly' }],
      ['commission', { from: 18, to: 20 }],
      ['service_fee', { from: 290, to: 350 }],
    ]);
    const app = (await t.app.inject({ method: 'GET', url: '/catalogue' })).json();
    expect(app).toMatchObject({ feeCents: 350, proSharePct: 80 });
  });

  it('applies a new fee and commission to new bookings only', async () => {
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    const customer = await signIn(t, '+4915100000001', 'customer');
    const book = async () => {
      const slots = (await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=10115`, { cookie: customer })).json().slots;
      const startsAt = slots.filter((s: { available: boolean }) => s.available).at(-1).startsAt;
      return (
        await call(t, 'POST', '/bookings', {
          cookie: customer,
          body: { serviceId: market.mowing, size: 'M', address: '12 Linden Street', postcode: '10115', startsAt },
        })
      ).json().booking;
    };
    const first = await book();
    await patch('/admin/settings', { serviceFeeCents: 500, commissionPct: 25 });
    const second = await book();
    const shares = await t.pool.query<{ id: string; fee_cents: number; pro_share_pct: number }>(
      'SELECT id, fee_cents, pro_share_pct FROM bookings',
    );
    const byId = Object.fromEntries(shares.rows.map((r) => [r.id, [r.fee_cents, r.pro_share_pct]]));
    expect(byId[first.id]).toEqual([290, 82]);
    expect(byId[second.id]).toEqual([500, 75]);
  });

  it('works out the next payout day for each interval', () => {
    // 2026-11-09 is a Monday.
    expect(nextPayoutDate('weekly', '2026-11-09')).toBe('2026-11-13');
    expect(nextPayoutDate('weekly', '2026-11-13')).toBe('2026-11-13');
    // Every other Friday counted from Friday 2 January 2026: 20 November, 4 December, …
    expect(nextPayoutDate('biweekly', '2026-11-09')).toBe('2026-11-20');
    expect(nextPayoutDate('biweekly', '2026-11-21')).toBe('2026-12-04');
    expect(nextPayoutDate('monthly', '2026-11-09')).toBe('2026-12-01');
    expect(nextPayoutDate('monthly', '2026-12-15')).toBe('2027-01-01');
    expect(nextPayoutDate('monthly', '2026-12-01')).toBe('2026-12-01');
  });

  it('sets every pro’s Stripe payout schedule to match, and shows the pro their next payout', async () => {
    const pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    expect(await payoutScheduleTick(t.deps)).toBe(1);
    expect([...t.fake.schedules.values()]).toEqual(['weekly']);
    await patch('/admin/settings', { payoutInterval: 'biweekly' });
    await payoutScheduleTick(t.deps);
    expect([...t.fake.schedules.values()]).toEqual(['manual']);
    expect(await payoutScheduleTick(t.deps)).toBeLessThanOrEqual(1);

    const mine = (await get('/pro/payouts', pro.cookie)).json().payouts;
    expect(mine).toMatchObject({ sharePct: 82, interval: 'biweekly', bankLast4: '3000', nextPayoutOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });
});

describe('service area', () => {
  it('shows live zones with pros and bookings a week, and waitlist zones with people waiting', async () => {
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    await post('/admin/zones/10117', undefined);
    const added = await call(t, 'PUT', '/admin/zones/10178', { cookie: admin, body: { name: 'Alexanderplatz', lat: 52.5219, lng: 13.4132 } });
    expect(added.json().zone).toMatchObject({ code: '10178', live: false });
    const customer = await signIn(t, '+4915100000001', 'customer');
    expect((await post('/waitlist', { postcode: ' 10178 ' }, customer)).statusCode).toBe(201);
    expect((await post('/waitlist', { postcode: '10178' }, customer)).statusCode).toBe(201);
    expect((await post('/waitlist', { postcode: '99999' }, customer)).statusCode).toBe(201);
    expect((await post('/waitlist', { postcode: '10115' }, customer)).json()).toEqual({ error: 'postcode_served' });

    const zones = (await get('/admin/zones')).json();
    const live = zones.zones.find((z: { code: string }) => z.code === '10115');
    expect(live).toMatchObject({ live: true, pros: 1, bookingsPerWeek: 0 });
    const waiting = zones.zones.find((z: { code: string }) => z.code === '10178');
    expect(waiting).toMatchObject({ live: false, waiting: 1, pros: 1 });
    expect(zones.elsewhere).toEqual([{ postcode: '99999', waiting: 1 }]);
  });

  it('opens a zone and tells the people waiting, and pausing sends new customers to the waitlist', async () => {
    await call(t, 'PUT', '/admin/zones/10178', { cookie: admin, body: { name: 'Alexanderplatz', lat: 52.5219, lng: 13.4132 } });
    const customer = await signIn(t, '+4915100000001', 'customer');
    await post('/waitlist', { postcode: '10178' }, customer);
    const opened = await post('/admin/zones/10178/go-live');
    expect(opened.json()).toEqual({ notified: 1 });
    const text = await t.pool.query("SELECT body FROM notifications WHERE kind = 'waitlist_open'");
    expect(text.rows[0]?.body).toContain('MISK now serves 10178');
    expect((await post('/admin/zones/10178/go-live')).json()).toEqual({ error: 'zone_already_live' });
    const listed = (await t.app.inject({ method: 'GET', url: '/postcodes' })).json().postcodes.map((p: { code: string }) => p.code);
    expect(listed).toContain('10178');

    expect((await post('/admin/zones/10178/pause')).json()).toEqual({ paused: true });
    const after = (await t.app.inject({ method: 'GET', url: '/postcodes' })).json().postcodes.map((p: { code: string }) => p.code);
    expect(after).not.toContain('10178');
    expect((await post('/waitlist', { postcode: '10178' }, customer)).statusCode).toBe(201);
    expect((await post('/admin/zones/00000/pause')).json()).toEqual({ error: 'zone_not_found' });
    expect((await activity()).map((a) => a.action)).toEqual(['zone_paused', 'zone_live', 'zone_added']);
  });

  it('refuses the same number as latitude and longitude and out-of-range values, and writes nothing', async () => {
    const put = (code: string, body: unknown) => call(t, 'PUT', `/admin/zones/${code}`, { cookie: admin, body });
    const same = await put('10178', { name: 'Alexanderplatz', lat: 52.5219, lng: 52.5219 });
    expect(same.statusCode).toBe(400);
    expect(same.json()).toEqual({ error: 'coordinates_identical' });
    expect((await put('10178', { name: 'Null Island', lat: 0, lng: 0 })).json()).toEqual({ error: 'coordinates_identical' });
    expect((await put('10178', { name: 'Alexanderplatz', lat: 91, lng: 13.4 })).statusCode).toBe(400);
    expect((await put('10178', { name: 'Alexanderplatz', lat: -91, lng: 13.4 })).statusCode).toBe(400);
    expect((await put('10178', { name: 'Alexanderplatz', lat: 52.5, lng: 181 })).statusCode).toBe(400);
    expect((await put('10178', { name: 'Alexanderplatz', lat: 52.5, lng: -181 })).statusCode).toBe(400);
    expect((await put('10178', { name: 'Alexanderplatz', lat: 'north', lng: 13.4 })).statusCode).toBe(400);

    const zones = await t.pool.query("SELECT count(*)::int AS n FROM postcodes WHERE code = '10178'");
    expect(zones.rows[0]?.n).toBe(0);
    expect(await activity()).toEqual([]);

    expect((await put('10178', { name: 'Alexanderplatz', lat: 52.5219, lng: 13.4132 })).statusCode).toBe(200);
  });

  it('accepts zones anywhere in the world, however far from the other zones (D84)', async () => {
    const put = (code: string, body: unknown) => call(t, 'PUT', `/admin/zones/${encodeURIComponent(code)}`, { cookie: admin, body });
    const london = await put('SW1A 1AA', { name: 'Westminster', lat: 51.501, lng: -0.1419 });
    expect(london.statusCode).toBe(200);
    expect(london.json().zone).toMatchObject({ code: 'SW1A 1AA', live: false });
    expect((await put('2000', { name: 'Sydney', lat: -33.8688, lng: 151.2093 })).statusCode).toBe(200);
    expect((await put('100-0001', { name: 'Chiyoda', lat: 35.6852, lng: 139.7528 })).statusCode).toBe(200);
    // Swapped coordinates are no longer refused: they are a valid point, just far away.
    expect((await put('10179', { name: 'Swapped', lat: 13.4132, lng: 52.5219 })).statusCode).toBe(200);
    expect((await activity()).map((a) => a.action)).toEqual(['zone_added', 'zone_added', 'zone_added', 'zone_added']);
  });

  it('accepts postcodes from any country, for zones and for the waitlist, and refuses junk', async () => {
    const put = (code: string, lat: number) =>
      call(t, 'PUT', `/admin/zones/${encodeURIComponent(code)}`, { cookie: admin, body: { name: 'Test', lat, lng: 13.41 } });
    const good = ['10115', 'sw1a 1aa', '75008', '1010', '00-950', '1000-001', 'K1A 0B1', '100-0001', 'D02 X285', '  ec1a   1bb '];
    for (const [i, code] of good.entries()) {
      expect((await put(code, 40 + i)).statusCode, code).toBe(200);
    }
    const stored = (await t.pool.query<{ code: string }>('SELECT code FROM postcodes')).rows.map((r) => r.code);
    expect(stored).toEqual(expect.arrayContaining(['SW1A 1AA', 'K1A 0B1', 'D02 X285', 'EC1A 1BB', '00-950']));
    for (const code of ['---', 'A', '1', 'HELLO', 'AB', '12345678901', '-1234', '1234-', '12--34', '12 - 34', '12_34', '12.34']) {
      expect((await put(code, 20)).json(), code).toEqual({ error: 'invalid_postcode' });
    }

    const customer = await signIn(t, '+4915100000001', 'customer');
    expect((await post('/waitlist', { postcode: 'ABC' }, customer)).json()).toEqual({ error: 'invalid_postcode' });
    expect((await post('/waitlist', { postcode: '---' }, customer)).json()).toEqual({ error: 'invalid_postcode' });
    const joined = await post('/waitlist', { postcode: ' m1  1ae ' }, customer);
    expect(joined.statusCode).toBe(201);
    expect(joined.json()).toEqual({ postcode: 'M1 1AE' });
    expect((await post('/waitlist', { postcode: '00999' }, customer)).statusCode).toBe(201);
  });

  it('lets customers book in a zone outside Germany', async () => {
    await call(t, 'PUT', '/admin/zones/SW1A%201AA', { cookie: admin, body: { name: 'Westminster', lat: 51.501, lng: -0.1419, live: true } });
    await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    // The pro lives there and covers it.
    const pro = (await t.pool.query<{ user_id: string }>('SELECT user_id FROM pro_profiles')).rows[0]?.user_id;
    await t.pool.query("UPDATE pro_profiles SET home_postcode = 'SW1A 1AA' WHERE user_id = $1", [pro]);
    const customer = await signIn(t, '+4915100000001', 'customer');
    const slots = await call(t, 'GET', `/availability?serviceId=${market.mowing}&postcode=${encodeURIComponent(' sw1a 1aa ')}`, { cookie: customer });
    expect(slots.statusCode).toBe(200);
    const startsAt = slots.json().slots.filter((s: { available: boolean }) => s.available).at(-1)?.startsAt;
    expect(startsAt).toEqual(expect.any(String));
    const booked = await call(t, 'POST', '/bookings', {
      cookie: customer,
      body: { serviceId: market.mowing, size: 'M', address: '1 Palace Street', postcode: 'sw1a 1aa', startsAt },
    });
    expect(booked.statusCode).toBe(201);
    expect(booked.json().booking).toMatchObject({ postcode: 'SW1A 1AA' });
  });

  it('refuses a zone placed on the same coordinates as another zone', async () => {
    const copied = await call(t, 'PUT', '/admin/zones/10179', { cookie: admin, body: { name: 'Copy', lat: 52.5323, lng: 13.3846 } });
    expect(copied.json()).toEqual({ error: 'coordinates_taken' });
    // Editing a zone may keep its own point.
    expect((await call(t, 'PUT', '/admin/zones/10115', { cookie: admin, body: { name: 'Mitte', lat: 52.5323, lng: 13.3846 } })).statusCode).toBe(200);
  });

  it('accepts the first zone anywhere, since there is nothing to compare it with', async () => {
    await t.pool.query('DELETE FROM postcodes');
    const first = await call(t, 'PUT', '/admin/zones/80331', { cookie: admin, body: { name: 'Munich Altstadt', lat: 48.1374, lng: 11.5755 } });
    expect(first.statusCode).toBe(200);
  });
});

describe('notifications', () => {
  it('lists the eight messages with who receives them and their channels, and saves a change', async () => {
    const body = (await get('/admin/notifications')).json();
    expect(body.messages.map((m: { kind: string; audience: string }) => `${m.kind}:${m.audience}`)).toEqual([
      'booking_confirmed:customer',
      'booking_reminder:customer',
      'pro_on_the_way:customer',
      'extra_requested:customer',
      'job_completed:customer',
      'rating_request:customer',
      'job_offer:pro',
      'payout_sent:pro',
    ]);
    expect(body.ready).toEqual({ push: false, sms: false, email: true });
    const changed = await patch('/admin/notifications/job_offer', { email: true, sms: false });
    expect(changed.json().messages.find((m: { kind: string }) => m.kind === 'job_offer')).toMatchObject({ push: true, sms: false, email: true });
    expect((await patch('/admin/notifications/sign_in_code', { sms: false })).statusCode).toBe(400);
    expect((await activity()).map((a) => [a.action, a.details])).toEqual([
      ['channel_on', { message: 'job_offer', channel: 'email' }],
      ['channel_off', { message: 'job_offer', channel: 'sms' }],
    ]);
  });

  it('queues a message once per chosen channel the person can be reached on', async () => {
    const customer = await signIn(t, '+4915100000001', 'customer');
    const id = (await get('/auth/me', customer)).json().user.id;
    await t.pool.query("UPDATE users SET email = 'sara@example.com' WHERE id = $1", [id]);
    await post('/push/subscriptions', { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'BKey', auth: 'auth1' } }, customer);
    await enqueue(t.pool, id, 'booking_confirmed', 'Booked');
    const rows = await t.pool.query<{ channel: string }>("SELECT channel FROM notifications WHERE kind = 'booking_confirmed' ORDER BY channel");
    expect(rows.rows.map((r) => r.channel)).toEqual(['email', 'push', 'sms']);

    await patch('/admin/notifications/booking_confirmed', { push: false, sms: false, email: false });
    await t.pool.query('DELETE FROM notifications');
    expect(await enqueue(t.pool, id, 'booking_confirmed', 'Booked')).toBe(false);
    // Messages not on the Settings page go by SMS as before.
    await enqueue(t.pool, id, 'booking_rescheduled', 'Moved');
    expect((await t.pool.query("SELECT channel FROM notifications WHERE kind = 'booking_rescheduled'")).rows).toEqual([{ channel: 'sms' }]);
    // A cancelled job also goes out by push.
    await enqueue(t.pool, id, 'booking_cancelled', 'Cancelled');
    const cancelled = await t.pool.query<{ channel: string }>(
      "SELECT channel FROM notifications WHERE kind = 'booking_cancelled' ORDER BY channel",
    );
    expect(cancelled.rows.map((r) => r.channel)).toEqual(['push', 'sms']);
    // Every message is also in the person's Messages in the app.
    const inbox = (await get('/inbox', customer)).json().messages.map((m: { kind: string }) => m.kind);
    expect(inbox).toEqual(expect.arrayContaining(['booking_confirmed', 'booking_rescheduled', 'booking_cancelled']));
  });

  it('sends each channel with its own sender, and forgets a browser that no longer takes push', async () => {
    const customer = await signIn(t, '+4915100000001', 'customer');
    const id = (await get('/auth/me', customer)).json().user.id;
    await t.pool.query("UPDATE users SET email = 'sara@example.com' WHERE id = $1", [id]);
    await post('/push/subscriptions', { endpoint: 'https://push.example.com/gone', keys: { p256dh: 'BKey', auth: 'auth1' } }, customer);
    await enqueue(t.pool, id, 'booking_confirmed', 'Your mowing is booked');
    const sent: string[] = [];
    const { PushGoneError } = await import('../notifications/push.js');
    await dispatchOnce(
      t.pool,
      {
        sms: async (to) => {
          sent.push(`sms:${to}`);
          return { providerId: 'SM1' };
        },
        email: async (message) => {
          sent.push(`email:${message.to}:${message.subject}`);
        },
        push: async () => {
          throw new PushGoneError('gone');
        },
      },
      silentLog,
    );
    expect(sent.sort()).toEqual(['email:sara@example.com:Your MISK booking is confirmed', 'sms:+4915100000001']);
    expect((await t.pool.query('SELECT 1 FROM push_subscriptions')).rowCount).toBe(0);
    const statuses = await t.pool.query<{ status: string }>('SELECT status FROM notifications ORDER BY channel');
    expect(statuses.rows.map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it('sends the admin a test of a message to their own phone and email', async () => {
    const first = (await post('/admin/notifications/booking_confirmed/test')).json();
    expect(first).toMatchObject({ sent: { sms: false, email: false, push: 0 }, missing: ['phone', 'email', 'push'] });
    expect((await patch('/admin/me/phone', { phone: 'not a phone' })).json()).toEqual({ error: 'invalid_phone' });
    expect((await patch('/admin/me/phone', { phone: '+49 151 23456789' })).json()).toEqual({ phone: '+4915123456789' });
    await t.pool.query("UPDATE users SET email = 'me@misk.app' WHERE username = 'admin'");
    const second = (await post('/admin/notifications/booking_confirmed/test')).json();
    expect(second).toMatchObject({ sent: { sms: true, email: true }, missing: ['push'] });
    const rows = await t.pool.query<{ channel: string; phone: string | null; email: string | null; body: string }>(
      "SELECT channel, phone, email, body FROM notifications WHERE kind = 'admin_test' ORDER BY channel",
    );
    expect(rows.rows).toEqual([
      expect.objectContaining({ channel: 'email', email: 'me@misk.app', body: expect.stringContaining('[Test] MISK: your Lawn mowing') }),
      expect.objectContaining({ channel: 'sms', phone: '+4915123456789' }),
    ]);
  });

  describe('a test email to any address', () => {
    const sendTo = (email: unknown, kind = 'job_offer', cookie = admin) => post(`/admin/notifications/${kind}/test-email`, { email }, cookie);
    const statusOf = async (id: string, cookie = admin) => (await get(`/admin/notifications/test-email/${id}`, cookie)).json();

    it('queues the chosen message for the typed address through the outbox, and reports when it was sent', async () => {
      // Sent even when email is off for this message: the point is to test email delivery.
      await patch('/admin/notifications/job_offer', { email: false });
      const queued = await sendTo('  Tester@Example.com ');
      expect(queued.statusCode).toBe(202);
      const { email } = queued.json();
      expect(email).toMatchObject({ to: 'tester@example.com', status: 'queued', done: false, error: null });

      const row = await t.pool.query<{ channel: string; email: string; subject: string; body: string }>(
        "SELECT channel, email, subject, body FROM notifications WHERE kind = 'admin_test'",
      );
      expect(row.rows).toEqual([
        { channel: 'email', email: 'tester@example.com', subject: '[Test] New job offer on MISK', body: expect.stringContaining('[Test]') },
      ]);
      expect((await activity())[0]).toMatchObject({ action: 'test_email_sent', details: { message: 'job_offer', email: 'tester@example.com' } });

      const sent: string[] = [];
      await dispatchOnce(t.pool, { sms: null, push: null, email: async (m) => void sent.push(m.to) }, silentLog);
      expect(sent).toEqual(['tester@example.com']);
      expect(await statusOf(email.id)).toMatchObject({ email: { status: 'sent', done: true, error: null } });
    });

    it('reports a failed delivery, and only calls it final after the last try', async () => {
      const { email } = (await sendTo('bounce@example.com')).json();
      const failing = {
        sms: null,
        push: null,
        email: async () => {
          throw new Error('550 mailbox unavailable');
        },
      };
      await dispatchOnce(t.pool, failing, silentLog);
      expect((await statusOf(email.id)).email).toMatchObject({ status: 'failed', done: false, error: '550 mailbox unavailable' });
      await t.pool.query('UPDATE notifications SET attempts = 3 WHERE id = $1', [email.id]);
      expect((await statusOf(email.id)).email).toMatchObject({ status: 'failed', done: true });
      // Says so honestly when the server cannot send email at all.
      const other = (await sendTo('nobody@example.com')).json().email;
      await dispatchOnce(t.pool, { sms: null, push: null, email: null }, silentLog);
      expect((await statusOf(other.id)).email).toMatchObject({ status: 'not_configured', done: true });
    });

    it('checks the address the same way as the rest of the API', async () => {
      for (const bad of ['not-an-email', 'a@b', 'two words@example.com', '@example.com', `${'x'.repeat(250)}@example.com`]) {
        expect((await sendTo(bad)).json(), bad).toEqual({ error: 'invalid_email' });
      }
      expect((await sendTo('')).statusCode).toBe(400);
      expect((await sendTo(42)).statusCode).toBe(400);
      expect((await post('/admin/notifications/sign_in_code/test-email', { email: 'tester@example.com' })).statusCode).toBe(400);
      expect((await t.pool.query("SELECT 1 FROM notifications WHERE kind = 'admin_test'")).rowCount).toBe(0);
    });

    it('shares the test limit with the other tests, and shows each admin only their own emails', async () => {
      const { email } = (await sendTo('tester@example.com')).json();
      const other = await teammate('second.admin', 'admin');
      expect((await get(`/admin/notifications/test-email/${email.id}`, other)).json()).toEqual({ error: 'test_email_not_found' });
      expect((await get('/admin/notifications/test-email/not-a-uuid')).statusCode).toBe(400);
      for (let i = 1; i < 20; i += 1) {
        await post('/admin/notifications/booking_confirmed/test');
      }
      expect((await sendTo('tester@example.com')).json()).toEqual({ error: 'too_many_attempts' });
      expect((await sendTo('tester@example.com', 'job_offer', other)).statusCode).toBe(202);
      // Only admins with the notifications area may send one.
      const support = await teammate('support.sam', 'support');
      expect((await sendTo('tester@example.com', 'job_offer', support)).statusCode).toBe(403);
    });
  });
});

describe('team and access', () => {
  it('lists the team with role and last active, and lets each role open only its areas', async () => {
    const support = await teammate('support.sam', 'support');
    const finance = await teammate('finance.fay', 'finance');
    const members = (await get('/admin/team/members')).json();
    expect(members.members.find((m: { username: string }) => m.username === 'support.sam')).toMatchObject({
      role: 'support',
      lastActive: expect.any(String),
    });
    expect(members.access.finance).toEqual(['overview', 'bookings', 'fees', 'support']);
    expect(members.access.support).toEqual(['overview', 'bookings', 'providers', 'users', 'support']);

    expect((await get('/admin/bookings', support)).statusCode).toBe(200);
    expect((await get('/admin/catalogue', support)).json()).toEqual({ error: 'no_access' });
    expect((await get('/admin/settings', support)).statusCode).toBe(403);
    expect((await get('/admin/settings', finance)).statusCode).toBe(200);
    expect((await get('/admin/team/members', finance)).statusCode).toBe(403);
    expect((await get('/auth/me', support)).json().user.adminRole).toBe('support');
  });

  describe('invitation links', () => {
    const tokenOf = (link: string) => link.match(/\/admin\/join#token=([A-Za-z0-9_-]+)$/)?.[1] ?? '';
    const join = (token: string, body: Record<string, unknown> = {}) =>
      call(t, 'POST', '/auth/admin/invite/accept', {
        body: { token, firstName: 'Nora', lastName: 'Berisha', email: ' Nora@Example.com ', password: 'my own password 42', ...body },
      });

    const signInAs = (username: string, password = 'my own password 42') =>
      call(t, 'POST', '/auth/admin/login', { body: { username, password } });
    const idOf = async (email: string) =>
      (await t.pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0]?.id ?? '';
    /** Signs up with a new link for the role and returns the waiting account's id. */
    async function joinAs(role: string, body: Record<string, unknown> = {}) {
      const token = tokenOf((await post('/admin/team/invites', { role })).json().link);
      const joined = await join(token, body);
      expect(joined.statusCode).toBe(201);
      return idOf(joined.json().email);
    }

    it('makes a shareable link for a role; the person signs up and waits for an admin before signing in', async () => {
      const made = await post('/admin/team/invites', { role: 'operations' });
      expect(made.statusCode).toBe(201);
      const { invite, link } = made.json();
      expect(invite).toMatchObject({ role: 'operations', expiresAt: expect.any(String) });
      expect(link).toMatch(/^http:\/\/localhost:5173\/admin\/join#token=[A-Za-z0-9_-]{40,}$/);
      // Nothing is emailed: the admin shares the link themselves.
      expect(t.emails).toEqual([]);
      expect((await get('/admin/team/invites')).json().invites).toMatchObject([{ id: invite.id, role: 'operations' }]);

      const token = tokenOf(link);
      expect((await call(t, 'POST', '/auth/admin/invite/check', { body: { token } })).json()).toMatchObject({ invite: { role: 'operations' } });
      const joined = await join(token);
      expect(joined.statusCode).toBe(201);
      expect(joined.json()).toEqual({ email: 'nora@example.com', role: 'operations', status: 'pending_approval' });
      // Joining never signs the person in.
      expect(joined.cookies).toEqual([]);

      // Not yet: the right password gets "waiting for approval", a wrong one the usual answer.
      const early = await signInAs('nora@example.com');
      expect(early.statusCode).toBe(403);
      expect(early.json()).toEqual({ error: 'pending_approval' });
      expect((await signInAs('nora@example.com', 'a wrong password 1')).json()).toEqual({ error: 'invalid_credentials' });

      const waiting = (await get('/admin/team')).json().admins as { email: string; pending: boolean; adminRole: string; invitedAt: string }[];
      expect(waiting.find((a) => a.email === 'nora@example.com')).toMatchObject({ pending: true, adminRole: 'operations', invitedAt: expect.any(String) });
      const members = (await get('/admin/team/members')).json().members as { email: string; role: string; pending: boolean }[];
      expect(members.find((m) => m.email === 'nora@example.com')).toMatchObject({ role: 'operations', pending: true });
      expect((await get('/admin/team/invites')).json().invites).toEqual([]);

      const nora = await idOf('nora@example.com');
      expect((await post(`/admin/team/${nora}/approve`)).json()).toEqual({ approved: true });
      const login = await signInAs('nora@example.com');
      expect(login.statusCode).toBe(200);
      expect(login.json().user).toMatchObject({ adminRole: 'operations', firstName: 'Nora', lastName: 'Berisha' });
      expect((await get('/auth/me', sessionCookie(login))).json().user.adminRole).toBe('operations');
      expect((await activity()).slice(0, 3)).toMatchObject([
        { area: 'team', action: 'invite_approved', details: { name: 'Nora Berisha', role: 'operations' } },
        { area: 'team', action: 'invite_signed_up', details: { name: 'Nora Berisha', role: 'operations' } },
        { area: 'team', action: 'invite_link_created', details: { role: 'operations' } },
      ]);
    });

    it('emails the admins about the waiting account with a one-click approval link', async () => {
      await t.pool.query("UPDATE users SET email = 'owner@example.com' WHERE username = 'admin'");
      await joinAs('finance');
      const email = t.emails.find((e) => e.to === 'owner@example.com');
      expect(email).toMatchObject({ subject: 'New MISK team member waiting for approval' });
      expect(email?.text).toContain('"finance"');
      const token = email?.text.match(/\/admin\/approve#token=([A-Za-z0-9_-]+)/)?.[1] ?? '';
      expect((await call(t, 'POST', '/auth/admin/approve', { body: { token } })).statusCode).toBe(200);
      expect((await signInAs('nora@example.com')).json().user).toMatchObject({ adminRole: 'finance' });
      expect(t.emails.find((e) => e.to === 'nora@example.com')).toMatchObject({ subject: 'Your MISK admin account is ready' });
      expect((await activity())[0]).toMatchObject({ action: 'invite_approved_by_link', details: { role: 'finance' } });
    });

    it('lets the approving admin give another role', async () => {
      const id = await joinAs('admin');
      expect((await post(`/admin/team/${id}/approve`, { role: 'owner' })).json()).toEqual({ error: 'invalid_role' });
      expect((await post(`/admin/team/${id}/approve`, { role: 'support', extra: true })).json()).toEqual({ error: 'invalid_body' });
      expect((await post(`/admin/team/${id}/approve`, { role: 'support' })).statusCode).toBe(200);
      expect((await signInAs('nora@example.com')).json().user).toMatchObject({ adminRole: 'support' });
      expect((await activity())[0]).toMatchObject({ action: 'invite_approved', details: { role: 'support' } });
    });

    it('declining removes the account, so the person can never sign in', async () => {
      const id = await joinAs('support');
      expect((await post(`/admin/team/${id}/decline`)).statusCode).toBe(204);
      expect((await signInAs('nora@example.com')).json()).toEqual({ error: 'invalid_credentials' });
      expect((await post(`/admin/team/${id}/approve`)).statusCode).toBe(404);
      expect((await activity())[0]).toMatchObject({ action: 'invite_declined', details: { name: 'Nora Berisha', role: 'support' } });
      // The used link stays used.
      expect((await get('/admin/team/invites')).json().invites).toEqual([]);
    });

    it('answers only the first of two decisions made at the same time', async () => {
      const id = await joinAs('operations');
      const second = await teammate('second.admin', 'admin');
      const answers = await Promise.all([post(`/admin/team/${id}/approve`), post(`/admin/team/${id}/decline`, undefined, second)]);
      const codes = answers.map((a) => a.statusCode).sort();
      expect([[200, 409], [204, 409]]).toContainEqual(codes);
      const decisions = (await activity()).filter((a) => ['invite_approved', 'invite_declined'].includes(a.action));
      expect(decisions).toHaveLength(1);
      // A second approval of the same person changes nothing.
      if (codes.includes(200)) {
        expect((await post(`/admin/team/${id}/approve`, undefined, second)).json()).toEqual({ error: 'not_pending' });
      }
    });

    it('never lets a waiting account through the admin guard, even with a session', async () => {
      const id = await joinAs('admin');
      // A session made behind the login's back (for example before an approval was taken away) is not enough.
      const { createSession } = await import('../auth/sessions.js');
      const token = await createSession(t.pool, id);
      const cookie = `misk_session=${token}`;
      expect((await get('/admin/team', cookie)).statusCode).toBe(401);
      expect((await get('/auth/me', cookie)).statusCode).toBe(401);
      // A waiting admin does not count as the remaining admin.
      const me = (await get('/auth/me')).json().user.id;
      expect((await patch(`/admin/team/${me}/role`, { role: 'support' })).json()).toEqual({ error: 'last_admin' });
    });

    it('works once, runs out after 7 days, and can be withdrawn', async () => {
      const once = tokenOf((await post('/admin/team/invites', { role: 'support' })).json().link);
      expect((await join(once)).statusCode).toBe(201);
      expect((await join(once, { email: 'second@example.com' })).json()).toEqual({ error: 'invalid_invite_link' });

      const old = tokenOf((await post('/admin/team/invites', { role: 'support' })).json().link);
      await t.pool.query("UPDATE team_invites SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
      expect((await call(t, 'POST', '/auth/admin/invite/check', { body: { token: old } })).json()).toEqual({ error: 'invalid_invite_link' });
      expect((await join(old, { email: 'late@example.com' })).json()).toEqual({ error: 'invalid_invite_link' });

      const made = (await post('/admin/team/invites', { role: 'finance' })).json();
      expect((await call(t, 'DELETE', `/admin/team/invites/${made.invite.id}`, { cookie: admin })).statusCode).toBe(204);
      expect((await join(tokenOf(made.link), { email: 'gone@example.com' })).json()).toEqual({ error: 'invalid_invite_link' });
      expect((await call(t, 'DELETE', `/admin/team/invites/${made.invite.id}`, { cookie: admin })).statusCode).toBe(404);
      expect((await activity())[0]).toMatchObject({ action: 'invite_link_revoked', details: { role: 'finance' } });
    });

    it('checks the email and password, and keeps the link for a second try when the email is taken', async () => {
      const token = tokenOf((await post('/admin/team/invites', { role: 'support' })).json().link);
      expect((await join(token, { email: 'not-an-email' })).json()).toEqual({ error: 'invalid_email' });
      for (const weak of ['abcdefgh', '12345678', 'abc1', 'short']) {
        expect((await join(token, { password: weak })).json()).toEqual({ error: 'weak_password' });
      }
      await t.pool.query("UPDATE users SET email = 'taken@example.com' WHERE username = 'admin'");
      expect((await join(token, { email: 'taken@example.com' })).json()).toEqual({ error: 'email_taken' });
      expect((await join(token)).statusCode).toBe(201);
    });

    it('uses the customer password rule: 8 characters, a letter and a number, special characters allowed', async () => {
      const short = tokenOf((await post('/admin/team/invites', { role: 'support' })).json().link);
      expect((await join(short, { password: 'garden42' })).statusCode).toBe(201);
      const special = tokenOf((await post('/admin/team/invites', { role: 'support' })).json().link);
      const joined = await join(special, { email: 'special@example.com', password: 'pässwört!9' });
      expect(joined.statusCode).toBe(201);
      await post(`/admin/team/${await idOf('special@example.com')}/approve`);
      const login = await signInAs('special@example.com', 'pässwört!9');
      expect(login.statusCode).toBe(200);
    });

    it('lets only admins make or see links', async () => {
      const support = await teammate('sam', 'support');
      expect((await post('/admin/team/invites', { role: 'admin' }, support)).statusCode).toBe(403);
      expect((await get('/admin/team/invites', support)).statusCode).toBe(403);
      expect((await call(t, 'POST', '/admin/team/invites', { body: { role: 'admin' } })).statusCode).toBe(401);
      expect((await post('/admin/team/invites', { role: 'owner' })).statusCode).toBe(400);
    });
  });

  it('changes roles but never takes away the last admin', async () => {
    const me = (await get('/auth/me')).json().user.id;
    expect((await patch(`/admin/team/${me}/role`, { role: 'support' })).json()).toEqual({ error: 'last_admin' });
    await teammate('second.admin', 'admin');
    const changed = await patch(`/admin/team/${me}/role`, { role: 'finance' });
    expect(changed.json().member.role).toBe('finance');
    // Now a finance member, this admin may no longer manage the team.
    expect((await get('/admin/team/members')).statusCode).toBe(403);
  });

  it('shows who did what and when across the control panel, newest first', async () => {
    await patch('/admin/settings', { serviceFeeCents: 300 });
    await call(t, 'PATCH', `/admin/services/${market.mowing}`, { cookie: admin, body: { priceCents: 3900 } });
    const feed = (await get('/admin/activity')).json().activity;
    expect(feed.map((a: { area: string; action: string; subject: string | null; adminName: string }) => [a.area, a.action, a.subject, a.adminName])).toEqual([
      ['catalogue', 'price_changed', 'Lawn mowing', 'admin'],
      ['fees', 'service_fee', null, 'admin'],
    ]);
  });
});

describe('reminders', () => {
  it('reminds customers the evening before, once, and asks for a rating after the job', async () => {
    const pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening] });
    const customer = await signIn(t, '+4915100000001', 'customer');
    const customerId = (await get('/auth/me', customer)).json().user.id;
    const job = await t.pool.query<{ id: string }>(
      `INSERT INTO bookings (customer_id, service_id, category_id, service_name, size, address, postcode, starts_at, ends_at,
         status, price_cents, fee_cents, pro_share_pct, pro_id, payment_status)
       VALUES ($1, $2, $3, 'Lawn mowing', 'M', '12 Linden Street', '10115',
         ((now() AT TIME ZONE 'Europe/Berlin')::date + 1 + time '10:00') AT TIME ZONE 'Europe/Berlin',
         ((now() AT TIME ZONE 'Europe/Berlin')::date + 1 + time '11:00') AT TIME ZONE 'Europe/Berlin',
         'accepted', 4550, 290, 82, $4, 'held') RETURNING id`,
      [customerId, market.mowing, market.gardening, pro.proId],
    );
    const berlinHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    const sent = await reminderTick(t.deps);
    expect(sent).toBe(berlinHour >= 18 ? 1 : 0);
    if (sent) {
      expect(await reminderTick(t.deps)).toBe(0);
    }

    await t.pool.query("UPDATE bookings SET status = 'completed', completed_at = now() - interval '3 hours' WHERE id = $1", [job.rows[0]?.id]);
    expect(await ratingRequestTick(t.deps)).toBe(1);
    expect(await ratingRequestTick(t.deps)).toBe(0);
    const text = await t.pool.query("SELECT body FROM notifications WHERE kind = 'rating_request'");
    expect(text.rows[0]?.body).toContain('how did Daniel do?');
  });
});
