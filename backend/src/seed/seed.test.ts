import { call, createTestContext, FILES, lastCode, resetDatabase, sessionCookie, upload, type TestContext } from '../../test/helpers.js';
import { DEMO_ADMIN, DEMO_CUSTOMER_PASSWORD, seedDemoData, type SeedSummary } from './demo-data.js';
import { settleTick } from '../bookings/lifecycle.js';
import { emptyDatabase } from './reset.js';

let t: TestContext;
let summary: SeedSummary;

beforeAll(async () => {
  t = await createTestContext();
  await resetDatabase(t.pool);
  summary = await seedDemoData(t.pool, t.storage, { timezone: t.config.timezone });
  t.fake.addIntents(summary.intents);
}, 120_000);
afterAll(() => t.close());

async function adminCookie() {
  const response = await call(t, 'POST', '/auth/admin/login', { body: { username: DEMO_ADMIN.username, password: DEMO_ADMIN.password } });
  return sessionCookie(response);
}

async function phoneCookie(phone: string) {
  await call(t, 'POST', '/auth/phone/start', { body: { phone } });
  return sessionCookie(await call(t, 'POST', '/auth/phone/verify', { body: { phone, code: lastCode(t, phone) } }));
}

describe('demo data', () => {
  it('fills every part of the marketplace', async () => {
    expect(summary).toMatchObject({ postcodes: 8, categories: 6, services: 19, plans: 4, pros: 13, customers: 9 });
    expect(summary.bookings).toBeGreaterThan(60);
    expect(summary.ratings).toBeGreaterThan(40);
    const statuses = await t.pool.query<{ status: string }>('SELECT DISTINCT status FROM bookings ORDER BY status');
    expect(statuses.rows.map((r) => r.status)).toEqual([
      'accepted',
      'awaiting_payment',
      'cancelled',
      'completed',
      'on_the_way',
      'searching',
      'unassigned',
      'working',
    ]);
    const proStates = await t.pool.query<{ status: string }>('SELECT DISTINCT status FROM pro_profiles ORDER BY status');
    expect(proStates.rows.map((r) => r.status)).toEqual([
      'approved',
      'draft',
      'info_requested',
      'pending_approval',
      'rejected',
      'submitted',
      'suspended',
    ]);
  });

  it('gives the admin overview real numbers and things needing attention', async () => {
    const overview = (await call(t, 'GET', '/admin/overview?days=30', { cookie: await adminCookie() })).json();
    expect(overview.kpis.completed).toBeGreaterThan(20);
    expect(overview.kpis.grossCents).toBeGreaterThan(overview.kpis.payoutCents);
    expect(overview.kpis.ratingAverage).toBeGreaterThan(4);
    expect(overview.weekly.filter((w: { bookings: number }) => w.bookings > 0).length).toBeGreaterThan(4);
    expect(overview.attention).toMatchObject({ pendingApplications: 2, unassigned: 1 });
  });

  it('signs in the demo customers by email and by phone, with their bookings', async () => {
    const byEmail = await call(t, 'POST', '/auth/login', { body: { email: 'anna@example.com', password: DEMO_CUSTOMER_PASSWORD } });
    expect(byEmail.statusCode).toBe(200);
    const bookings = (await call(t, 'GET', '/bookings', { cookie: sessionCookie(byEmail) })).json().bookings;
    expect(bookings.length).toBeGreaterThan(3);

    const sara = await phoneCookie('+4915100000001');
    const saraBookings = (await call(t, 'GET', '/bookings', { cookie: sara })).json().bookings as { status: string }[];
    expect(saraBookings.some((b) => b.status === 'working')).toBe(true);
  });

  it('leaves free slots, so new bookings can be made straight away', async () => {
    const anna = sessionCookie(await call(t, 'POST', '/auth/login', { body: { email: 'anna@example.com', password: DEMO_CUSTOMER_PASSWORD } }));
    const service = await t.pool.query<{ id: string }>("SELECT id FROM services WHERE name = 'Lawn mowing'");
    const slots = (await call(t, 'GET', `/availability?serviceId=${service.rows[0]?.id}&postcode=10115`, { cookie: anna })).json().slots;
    expect(slots.some((s: { available: boolean }) => s.available)).toBe(true);
  });

  it('lets the pro finish the job in progress, charging the customer a day later', async () => {
    const daniel = await phoneCookie('+4915200000001');
    const working = await t.pool.query<{ id: string }>("SELECT id FROM bookings WHERE status = 'working'");
    const id = working.rows[0]?.id ?? '';
    expect((await upload(t, `/pro/jobs/${id}/photos`, daniel, FILES.png)).statusCode).toBe(201);
    const done = await call(t, 'POST', `/pro/jobs/${id}/complete`, { cookie: daniel });
    expect(done.json().job.status).toBe('completed');
    const held = await t.pool.query('SELECT payment_status FROM bookings WHERE id = $1', [id]);
    expect(held.rows[0].payment_status).toBe('held');
    await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [id]);
    await settleTick(t.deps);
    const paid = await t.pool.query('SELECT payment_status FROM bookings WHERE id = $1', [id]);
    expect(paid.rows[0].payment_status).toBe('captured');
  });

  it('fills every Providers tab, with a ready application, an expiring document and a quality warning', async () => {
    const admin = await adminCookie();
    const summary = (await call(t, 'GET', '/admin/pros/summary', { cookie: admin })).json();
    expect(summary.counts).toEqual({ applications: 3, active: 6, pending_approval: 1, suspended: 1 });
    expect(summary.kpis.documentsExpiring).toBeGreaterThan(0);
    const applications = (await call(t, 'GET', '/admin/pros?tab=applications', { cookie: admin })).json().pros;
    expect(applications.filter((p: { ready: boolean }) => p.ready).map((p: { firstName: string }) => p.firstName)).toEqual(['Erion']);
    const active = (await call(t, 'GET', '/admin/pros?tab=active', { cookie: admin })).json().pros;
    const faton = active.find((p: { firstName: string }) => p.firstName === 'Faton');
    expect(faton.qualityReasons).toContain('low_acceptance');
    expect(active.find((p: { firstName: string }) => p.firstName === 'Ina').expiringDocument).toBe(true);
    const valon = (await call(t, 'GET', '/admin/pros?tab=pending_approval', { cookie: admin })).json().pros[0];
    const detail = (await call(t, 'GET', `/admin/pros/${valon.id}`, { cookie: admin })).json().pro;
    expect(detail.checks.find((c: { kind: string }) => c.kind === 'insurance')).toMatchObject({ state: 'waiting_review' });
  });

  it('fills the Settings tabs, the activity log, tips, problems and late cancellations', async () => {
    const admin = await adminCookie();
    const zones = (await call(t, 'GET', '/admin/zones', { cookie: admin })).json();
    expect(zones.zones.filter((z: { live: boolean }) => !z.live).map((z: { code: string; waiting: number }) => [z.code, z.waiting])).toEqual([
      ['12047', 4],
      ['13347', 1],
    ]);
    expect(zones.elsewhere).toEqual([{ postcode: '14193', waiting: 1 }]);
    const team = (await call(t, 'GET', '/admin/team/members', { cookie: admin })).json().members;
    expect(team.map((m: { role: string }) => m.role).sort()).toEqual(['admin', 'finance', 'operations', 'operations', 'support']);
    const activity = (await call(t, 'GET', '/admin/activity', { cookie: admin })).json().activity;
    expect(new Set(activity.map((a: { area: string }) => a.area))).toEqual(
      new Set(['fees', 'zones', 'notifications', 'team', 'catalogue', 'bookings', 'providers']),
    );
    const needsAction = (await call(t, 'GET', '/admin/bookings?tab=needs_action', { cookie: admin })).json().bookings;
    expect(needsAction.some((b: { problem: boolean }) => b.problem)).toBe(true);
    const tips = await t.pool.query("SELECT count(*)::int AS n FROM tips WHERE status = 'captured'");
    expect(tips.rows[0]?.n).toBe(3);
    const late = await t.pool.query('SELECT count(*)::int AS n FROM bookings WHERE late_cancel');
    expect(late.rows[0]?.n).toBe(1);
    // A team member of each role can sign in with the demo password and sees only their part.
    const finance = sessionCookie(
      await call(t, 'POST', '/auth/admin/login', { body: { username: 'fiona.finance@example.com', password: DEMO_ADMIN.password } }),
    );
    expect((await call(t, 'GET', '/admin/settings', { cookie: finance })).statusCode).toBe(200);
    expect((await call(t, 'GET', '/admin/catalogue', { cookie: finance })).statusCode).toBe(403);
  });

  it('has support conversations to answer: unread ones on top, answered and read ones below (D115)', async () => {
    const admin = await adminCookie();
    const { conversations, hasMore } = (await call(t, 'GET', '/admin/support/conversations', { cookie: admin })).json();
    expect(hasMore).toBe(false);
    expect(
      conversations.map((c: { firstName: string; unread: number; lastFrom: string }) => [c.firstName, c.unread, c.lastFrom]),
    ).toEqual([
      ['Anna', 1, 'customer'],
      ['Clara', 2, 'customer'],
      ['Daniel', 0, 'team'],
      ['Ben', 0, 'customer'],
    ]);
    const clara = (await call(t, 'GET', `/admin/support/conversations/${conversations[1].id}`, { cookie: admin })).json();
    expect(clara.messages.map((m: { from: string }) => m.from)).toEqual(['customer', 'team', 'customer', 'customer']);
    expect(clara.messages[1].authorName).toBe('Sam Okafor');
    // The 3 unread "Chat with us" messages above; since D126 the total also counts unread messages of reported issues.
    const unread = (await call(t, 'GET', '/admin/support/unread', { cookie: admin })).json();
    expect(unread.unreadGeneral).toBe(3);
    expect(unread.unread).toBe(unread.unreadGeneral + unread.unreadIssues);
    expect(unread.unreadIssues).toBeGreaterThan(0);
  });

  it('lists plan visits next to one-off bookings for admins, with their details', async () => {
    const admin = await adminCookie();
    const visits = (await call(t, 'GET', '/admin/bookings?type=visit', { cookie: admin })).json();
    expect(visits.bookings.length).toBeGreaterThan(0);
    const first = visits.bookings[0];
    expect(first).toMatchObject({ kind: 'visit', number: expect.stringMatching(/^V-\d+$/), valueCents: expect.any(Number) });
    const detail = (await call(t, 'GET', `/admin/visits/${first.id}`, { cookie: admin })).json().visit;
    expect(detail).toMatchObject({ id: first.id, number: first.number, customer: { firstName: expect.any(String) } });
    expect(detail.proMonthlyCents + detail.miskMonthlyCents).toBe(detail.priceCents);
    const all = (await call(t, 'GET', '/admin/bookings', { cookie: admin })).json();
    expect(all.counts.all).toBe(all.counts.needs_action + all.counts.live + all.counts.upcoming + all.counts.done);
  });

  it('has the gift card Sara bought for her mum, paid and not used yet (D142)', async () => {
    const sara = await phoneCookie('+4915100000001');
    const cards = (await call(t, 'GET', '/gift-cards', { cookie: sara })).json().giftCards;
    expect(cards).toEqual([
      expect.objectContaining({ code: 'GIFT-MUMS-K7QP', categoryName: 'Cleaning', amountCents: 5000, recipientName: 'Mum', status: 'unused' }),
    ]);
    const receipt = (await call(t, 'GET', `/gift-cards/${cards[0].id}/receipt`, { cookie: sara })).json().receipt;
    expect(receipt).toMatchObject({ amountCents: 5000, paymentMethod: { brand: 'visa', last4: '4242' } });
    const codes = (await call(t, 'GET', '/admin/settings/promo-codes', { cookie: await adminCookie() })).json().promoCodes;
    expect(codes.find((code: { code: string }) => code.code === 'GIFT-MUMS-K7QP')).toMatchObject({
      type: 'gift_card',
      boughtBy: 'Sara',
      status: 'active',
      refundable: true,
    });
  });

  it('serves the seeded documents and photos', async () => {
    const admin = await adminCookie();
    const doc = await t.pool.query<{ upload_id: string }>('SELECT upload_id FROM pro_documents LIMIT 1');
    const file = await call(t, 'GET', `/files/${doc.rows[0]?.upload_id}`, { cookie: admin });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    const photo = await t.pool.query<{ upload_id: string }>("SELECT upload_id FROM booking_photos WHERE kind = 'completion' LIMIT 1");
    expect((await call(t, 'GET', `/files/${photo.rows[0]?.upload_id}`, { cookie: admin })).headers['content-type']).toBe('image/png');
  });

  it('refuses to seed a database that already has data, and seeds again once emptied', async () => {
    const storage = t.storage;
    await expect(seedDemoData(t.pool, storage, { timezone: t.config.timezone })).rejects.toThrow('already has users');
    await emptyDatabase(t.pool);
    const again = await seedDemoData(t.pool, storage, { timezone: t.config.timezone });
    expect(again.bookings).toBe(summary.bookings);
  }, 120_000);
});
