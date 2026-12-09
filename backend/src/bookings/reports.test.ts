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
import { median, monthRange, monthsBetween } from './reports.js';

let t: TestContext;
let market: Market;
beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.texts.length = 0;
  market = await seedMarket(t.pool);
});

let customers = 0;
async function customer(name = 'Customer'): Promise<string> {
  customers += 1;
  const found = await t.pool.query<{ id: string }>(`INSERT INTO users (phone, role, first_name) VALUES ($1, 'customer', $2) RETURNING id`, [
    `+4915200${String(customers).padStart(5, '0')}`,
    name,
  ]);
  return found.rows[0]?.id ?? '';
}

let payouts = 0;
/**
 * A finished, charged one-off job `daysAgo` days ago: the given services (each with its price), a €2.90 fee and the
 * pro's payout. Returns the booking id.
 */
async function job(input: {
  customerId: string;
  proId: string;
  daysAgo: number;
  services: { id: string; priceCents: number }[];
  postcode?: string;
  discountCents?: number;
  payoutCents?: number;
  status?: 'completed' | 'cancelled';
  /** Like bookings from before packages (and the demo data): no booking_services rows. */
  noServiceRows?: boolean;
}): Promise<string> {
  const price = input.services.reduce((sum, s) => sum + s.priceCents, 0);
  const first = input.services[0];
  const booking = await t.pool.query<{ id: string }>(
    `INSERT INTO bookings (customer_id, service_id, category_id, service_name, size, address, postcode,
       starts_at, ends_at, status, price_cents, fee_cents, credit_cents, pro_share_pct, pro_id, completed_at, payment_status)
     SELECT $1, s.id, s.category_id, s.name, 'M', 'Old Street 1', $3,
       now() - make_interval(days => $4), now() - make_interval(days => $4) + interval '1 hour', $8, $5, 290, $6, 82, $2,
       CASE WHEN $8 = 'completed' THEN now() - make_interval(days => $4) END, 'captured'
     FROM services s WHERE s.id = $7 RETURNING id`,
    [
      input.customerId,
      input.proId,
      input.postcode ?? '10115',
      input.daysAgo,
      price,
      input.discountCents ?? 0,
      first?.id,
      input.status ?? 'completed',
    ],
  );
  const id = booking.rows[0]?.id ?? '';
  for (const [position, service] of input.noServiceRows ? [] : input.services.entries()) {
    await t.pool.query(
      `INSERT INTO booking_services (booking_id, position, service_id, name, price_cents, duration_minutes)
       SELECT $1, $2, s.id, s.name, $3, s.duration_minutes FROM services s WHERE s.id = $4`,
      [id, position, service.priceCents, service.id],
    );
  }
  payouts += 1;
  await t.pool.query(
    `INSERT INTO payouts (booking_id, pro_id, payment_intent_id, charge_id, amount_cents, status) VALUES ($1, $2, $3, $4, $5, 'sent')`,
    [id, input.proId, `pi_report_${payouts}`, `ch_report_${payouts}`, input.payoutCents ?? Math.round(price * 0.82)],
  );
  return id;
}

async function reports(cookie: string, months = '3') {
  const response = await call(t, 'GET', `/admin/overview/reports?months=${months}`, { cookie });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('reports helpers', () => {
  it('finds the median, and counts months across a new year', () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    expect(median([9, 1, 4])).toBe(4);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(monthsBetween('2026-11', '2027-02')).toBe(3);
    expect(monthRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthRange('2026-12', '2026-12')).toEqual(['2026-12']);
  });
});

describe('GET /admin/overview/reports', () => {
  it('adds up revenue per area and per service, sharing a package by its prices', async () => {
    const { proId } = await approvedPro(t, '+4915100000099', { trades: [market.gardening, market.plumbing] });
    const sara = await customer('Sara');
    const tom = await customer('Tom');
    // €35 mowing in Mitte; a €35 + €45 package in Zehlendorf with €10 off; €59 leak repair in Mitte.
    await job({ customerId: sara, proId, daysAgo: 5, services: [{ id: market.mowing, priceCents: 3500 }], payoutCents: 2870 });
    await job({
      customerId: tom,
      proId,
      daysAgo: 6,
      postcode: '14167',
      discountCents: 1000,
      services: [
        { id: market.mowing, priceCents: 3500 },
        { id: market.hedge, priceCents: 4500 },
      ],
      payoutCents: 6560,
    });
    await job({ customerId: tom, proId, daysAgo: 7, services: [{ id: market.leak, priceCents: 5900 }], payoutCents: 4838 });
    // Not counted: cancelled, and finished before the period.
    await job({ customerId: sara, proId, daysAgo: 3, services: [{ id: market.leak, priceCents: 5900 }], status: 'cancelled' });
    await job({ customerId: sara, proId, daysAgo: 200, services: [{ id: market.leak, priceCents: 5900 }] });

    const admin = await signInAdmin(t);
    const report = await reports(admin);
    // 3790 + 7290 + 6190 = 17270 charged; payouts 2870 + 6560 + 4838 = 14268.
    expect(report.totals).toEqual({ jobs: 3, grossCents: 17270, miskCents: 3002 });
    expect(report.areas).toEqual([
      { postcode: '10115', name: 'Mitte', jobs: 2, grossCents: 9980, miskCents: 2272 },
      { postcode: '14167', name: 'Zehlendorf', jobs: 1, grossCents: 7290, miskCents: 730 },
    ]);
    // The package's 7290 is shared 35:45 → 3189.375 mowing, 4100.625 hedge.
    expect(report.services).toEqual([
      { service: 'Lawn mowing', trade: 'Gardening', jobs: 2, grossCents: 6979, miskCents: 1239 },
      { service: 'Leak repair', trade: 'Plumbing', jobs: 1, grossCents: 6190, miskCents: 1352 },
      { service: 'Hedge trimming', trade: 'Gardening', jobs: 1, grossCents: 4101, miskCents: 411 },
    ]);
  });

  it('counts a booking without service rows under its own service', async () => {
    const { proId } = await approvedPro(t, '+4915100000099', { trades: [market.plumbing] });
    await job({
      customerId: await customer(),
      proId,
      daysAgo: 2,
      services: [{ id: market.leak, priceCents: 5900 }],
      payoutCents: 4838,
      noServiceRows: true,
    });
    const admin = await signInAdmin(t);
    expect((await reports(admin)).services).toEqual([
      { service: 'Leak repair', trade: 'Plumbing', jobs: 1, grossCents: 6190, miskCents: 1352 },
    ]);
  });

  it('counts repeat and new customers, and builds monthly cohorts', async () => {
    const { proId } = await approvedPro(t, '+4915100000099', { trades: [market.gardening] });
    const mow = [{ id: market.mowing, priceCents: 3500 }];
    const sara = await customer('Sara');
    const tom = await customer('Tom');
    const ana = await customer('Ana');
    // Sara: an old customer back again. Tom: two jobs in the period. Ana: one job, new.
    await job({ customerId: sara, proId, daysAgo: 300, services: mow });
    await job({ customerId: sara, proId, daysAgo: 2, services: mow });
    await job({ customerId: tom, proId, daysAgo: 4, services: mow });
    await job({ customerId: tom, proId, daysAgo: 1, services: mow });
    await job({ customerId: ana, proId, daysAgo: 1, services: mow });

    const admin = await signInAdmin(t);
    const report = await reports(admin, '12');
    // Over 12 months Sara's first job (300 days ago) is in the period too, so all three are new; over 3 months only two are.
    expect(report.customers).toEqual({ active: 3, repeat: 2, new: 3, repeatPct: 67 });
    expect((await reports(admin, '3')).customers).toEqual({ active: 3, repeat: 2, new: 2, repeatPct: 67 });
    expect(report.cohorts).toHaveLength(12);
    for (const cohort of report.cohorts) {
      // One number per month from the cohort's month to this one; the first is the whole cohort.
      expect(cohort.active).toHaveLength(12 - report.cohorts.indexOf(cohort));
      expect(cohort.active[0]).toBe(cohort.customers);
    }
    const total = report.cohorts.reduce((sum: number, c: { customers: number }) => sum + c.customers, 0);
    expect(total).toBe(3);
    // Sara's cohort is about ten months old: herself in its first month, and back once since.
    const saras = report.cohorts.find((c: { customers: number; active: number[] }) => c.active.length > 4 && c.customers > 0);
    expect(saras.customers).toBe(1);
    expect(saras.active.slice(1).reduce((sum: number, n: number) => sum + n, 0)).toBe(1);
  });

  it('measures how fast newly approved pros finish their first job', async () => {
    const quick = await approvedPro(t, '+4915100000091', { trades: [market.gardening], firstName: 'Quick' });
    const slow = await approvedPro(t, '+4915100000092', { trades: [market.gardening], firstName: 'Slow' });
    const idle = await approvedPro(t, '+4915100000093', { trades: [market.gardening], firstName: 'Idle' });
    const old = await approvedPro(t, '+4915100000094', { trades: [market.gardening], firstName: 'Old' });
    const approve = (proId: string, daysAgo: number) =>
      t.pool.query(
        `INSERT INTO pro_admin_actions (pro_id, action, created_at) VALUES ($1, 'approved', now() - make_interval(days => $2))`,
        [proId, daysAgo],
      );
    await approve(quick.proId, 20);
    await approve(slow.proId, 30);
    await approve(idle.proId, 10);
    await approve(old.proId, 400);
    // Pros approved before the activity log existed count from their review time.
    await t.pool.query(`UPDATE pro_profiles SET reviewed_at = now() - interval '500 days'`);
    const sara = await customer();
    const mow = [{ id: market.mowing, priceCents: 3500 }];
    await job({ customerId: sara, proId: quick.proId, daysAgo: 18, services: mow });
    await job({ customerId: sara, proId: quick.proId, daysAgo: 5, services: mow });
    await job({ customerId: sara, proId: slow.proId, daysAgo: 20, services: mow });

    const admin = await signInAdmin(t);
    const { newPros } = await reports(admin, '3');
    expect(newPros).toMatchObject({ approved: 3, withFirstJob: 2, medianDays: 6 });
    expect(newPros.pros.map((p: { firstName: string; days: number | null }) => [p.firstName, p.days])).toEqual([
      ['Idle', null],
      ['Quick', 2],
      ['Slow', 10],
    ]);
  });

  it('refuses unknown periods and people outside the team', async () => {
    const admin = await signInAdmin(t);
    expect((await call(t, 'GET', '/admin/overview/reports?months=2', { cookie: admin })).statusCode).toBe(400);
    const empty = await reports(admin, '1');
    expect(empty).toMatchObject({ totals: { jobs: 0, grossCents: 0, miskCents: 0 }, customers: { active: 0, repeatPct: null } });
    expect(empty.newPros).toEqual({ approved: 0, withFirstJob: 0, medianDays: null, pros: [] });
    const sara = await signIn(t, '+4915100000001', 'customer');
    expect((await call(t, 'GET', '/admin/overview/reports', { cookie: sara })).statusCode).toBe(403);
  });
});
