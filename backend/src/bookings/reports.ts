import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { AppContext } from '../context.js';
import { badRequest } from '../errors.js';

/**
 * Revenue and cohort reports for the control panel (D145). They sit under the Overview (/admin/overview/reports), so
 * the team members who already see the Overview's revenue see them, and nobody else.
 *
 * Money counts one-off bookings that were finished and charged, in the month they were finished, exactly like the
 * Overview's gross: job price and service fee less promo, gift card and referral discounts, plus captured extras.
 */
export const REPORT_MONTHS = ['1', '3', '6', '12'] as const;
export type ReportMonths = (typeof REPORT_MONTHS)[number];
/** A custom range may cover at most this many days, both ends included (D149). */
export const MAX_RANGE_DAYS = 731;
/** Pros listed under "Time to first job", newest approval first; the median counts all of them. */
export const LISTED_NEW_PROS = 50;
/** Areas and services listed, highest revenue first; the totals count all of them. */
export const LISTED_ROWS = 50;

const DONE = `done AS (
  SELECT b.id, b.customer_id, b.postcode, b.completed_at,
    (b.price_cents + b.fee_cents - b.discount_cents
      + COALESCE((SELECT sum(e.price_cents) FROM extra_requests e WHERE e.booking_id = b.id AND e.payment_status = 'captured'), 0))::bigint AS gross,
    COALESCE((SELECT sum(p.amount_cents) FROM payouts p WHERE p.booking_id = b.id), 0)::bigint AS payout
  FROM bookings b
  WHERE b.status = 'completed' AND b.payment_status = 'captured' AND b.completed_at >= $1 AND b.completed_at < $2
)`;

export interface MoneyRow {
  jobs: number;
  grossCents: number;
  miskCents: number;
}

export interface CohortRow {
  /** The month of the customers' first finished booking, YYYY-MM in the market time zone. */
  month: string;
  customers: number;
  /** Customers of the cohort with a finished booking in each month since, the first month (all of them) included. */
  active: number[];
}

export interface NewPro {
  id: string;
  firstName: string | null;
  lastName: string | null;
  approvedAt: string;
  firstJobAt: string | null;
  /** Whole and tenth days from approval to the first finished job; null while there is none. */
  days: number | null;
}

/** The middle value, the mean of the two middle ones for an even count; null for none. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
  return Math.round(value * 10) / 10;
}

/** Months between two YYYY-MM months, the second one later or the same. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/** Every month from `first` to `last`, both included, as YYYY-MM. */
export function monthRange(first: string, last: string): string[] {
  const months: string[] = [];
  let [year, month] = first.split('-').map(Number) as [number, number];
  for (let i = 0; i <= monthsBetween(first, last); i += 1) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

const money = (row: { jobs: number; gross: string | number; misk: string | number }): MoneyRow => ({
  jobs: Number(row.jobs),
  grossCents: Number(row.gross),
  miskCents: Number(row.misk),
});

/** The time window every report uses: finished between `since` and `until`, cohorts from `firstMonth` to `lastMonth`. */
export interface ReportPeriod {
  since: Date;
  until: Date;
  /** YYYY-MM in the market time zone. */
  firstMonth: string;
  lastMonth: string;
  /** The preset behind the period, or null for a custom range. */
  months: number | null;
  /** The custom range's first and last day (YYYY-MM-DD, both included), or null for a preset. */
  from: string | null;
  to: string | null;
}

export interface ReportQuery {
  months?: ReportMonths;
  from?: string;
  to?: string;
}

/** True for a real calendar date written YYYY-MM-DD ("2026-02-30" is not one). */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Whole days from one calendar date to a later one. */
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Works out the period of a request (D149). `months` counts back from `now`. A custom range is whole days in the market
 * time zone: it starts at the beginning of `from` and ends at the beginning of the day after `to` (done in SQL, so the
 * clock changes are right). It needs both ends, not together with `months`, `from` <= `to`, no day after today, and at
 * most MAX_RANGE_DAYS days.
 */
export async function resolvePeriod(pool: Pool, timezone: string, query: ReportQuery, now: Date = new Date()): Promise<ReportPeriod> {
  const { months, from, to } = query;
  if (from === undefined && to === undefined) {
    const monthCount = Number(months ?? '3');
    const window = await pool.query<{ since: Date; firstMonth: string; lastMonth: string }>(
      `SELECT $1::timestamptz - make_interval(months => $2) AS since,
         to_char(date_trunc('month', $1::timestamptz AT TIME ZONE $3) - make_interval(months => $2 - 1), 'YYYY-MM') AS "firstMonth",
         to_char($1::timestamptz AT TIME ZONE $3, 'YYYY-MM') AS "lastMonth"`,
      [now, monthCount, timezone],
    );
    const row = window.rows[0] as { since: Date; firstMonth: string; lastMonth: string };
    return { ...row, until: now, months: monthCount, from: null, to: null };
  }
  if (months !== undefined || from === undefined || to === undefined || !isCalendarDate(from) || !isCalendarDate(to)) {
    throw badRequest('invalid_report_range');
  }
  const today = await pool.query<{ today: string }>(`SELECT to_char($1::timestamptz AT TIME ZONE $2, 'YYYY-MM-DD') AS today`, [
    now,
    timezone,
  ]);
  if (from > to || to > (today.rows[0] as { today: string }).today || daysBetween(from, to) + 1 > MAX_RANGE_DAYS) {
    throw badRequest('invalid_report_range');
  }
  const window = await pool.query<{ since: Date; until: Date }>(
    `SELECT $1::date::timestamp AT TIME ZONE $3 AS since, ($2::date + 1)::timestamp AT TIME ZONE $3 AS until`,
    [from, to, timezone],
  );
  const row = window.rows[0] as { since: Date; until: Date };
  return { ...row, firstMonth: from.slice(0, 7), lastMonth: to.slice(0, 7), months: null, from, to };
}

export async function loadReports(pool: Pool, timezone: string, period: ReportPeriod) {
  const { since, until, firstMonth, lastMonth } = period;
  const range = [since, until];

  const [totals, customers, areas, services, cohorts, pros] = await Promise.all([
    pool.query<{ jobs: number; gross: string; misk: string }>(
      `WITH ${DONE} SELECT count(*)::int AS jobs, COALESCE(sum(gross), 0) AS gross, COALESCE(sum(gross - payout), 0) AS misk FROM done`,
      range,
    ),
    // A repeat customer finished a job in the period and at least one other job before its end (in or before the period).
    pool.query<{ active: number; repeat: number; first: number }>(
      `WITH ${DONE}, active AS (SELECT DISTINCT customer_id FROM done)
       SELECT count(*)::int AS active,
         count(*) FILTER (WHERE (SELECT count(*) FROM bookings b WHERE b.customer_id = a.customer_id
           AND b.status = 'completed' AND b.completed_at < $2) >= 2)::int AS repeat,
         count(*) FILTER (WHERE (SELECT min(b.completed_at) FROM bookings b WHERE b.customer_id = a.customer_id
           AND b.status = 'completed') >= $1)::int AS first
       FROM active a`,
      range,
    ),
    pool.query<{ postcode: string; name: string | null; jobs: number; gross: string; misk: string }>(
      `WITH ${DONE}
       SELECT d.postcode, pc.name, count(*)::int AS jobs, sum(d.gross) AS gross, sum(d.gross - d.payout) AS misk
       FROM done d LEFT JOIN postcodes pc ON pc.code = d.postcode
       GROUP BY d.postcode, pc.name ORDER BY sum(d.gross) DESC, d.postcode LIMIT ${LISTED_ROWS}`,
      range,
    ),
    // A package's money is shared between its services by their prices, so each service gets its own part.
    pool.query<{ service: string; trade: string; jobs: number; gross: string; misk: string }>(
      `WITH ${DONE}
       SELECT s.name AS service, cat.name AS trade, count(*)::int AS jobs,
         round(sum(d.gross * s.share))::bigint AS gross, round(sum((d.gross - d.payout) * s.share))::bigint AS misk
       FROM done d
       JOIN bookings b ON b.id = d.id
       JOIN categories cat ON cat.id = b.category_id
       CROSS JOIN LATERAL (
         SELECT bs.name, CASE WHEN sum(bs.price_cents) OVER () = 0 THEN 1.0 / count(*) OVER ()
                              ELSE bs.price_cents::numeric / sum(bs.price_cents) OVER () END AS share
         FROM booking_services bs WHERE bs.booking_id = d.id
         UNION ALL
         -- A single-service booking may have no service rows (as job-tasks.ts allows): it is its own service.
         SELECT b.service_name, 1.0 WHERE NOT EXISTS (SELECT 1 FROM booking_services x WHERE x.booking_id = d.id)
       ) s
       GROUP BY s.name, cat.name ORDER BY gross DESC, s.name LIMIT ${LISTED_ROWS}`,
      range,
    ),
    pool.query<{ cohort: string; month: string; customers: number }>(
      `WITH firsts AS (
         SELECT customer_id, to_char(min(completed_at) AT TIME ZONE $1, 'YYYY-MM') AS cohort
         FROM bookings WHERE status = 'completed' AND completed_at < $3 GROUP BY customer_id
       ), activity AS (
         SELECT DISTINCT customer_id, to_char(completed_at AT TIME ZONE $1, 'YYYY-MM') AS month
         FROM bookings WHERE status = 'completed' AND completed_at < $3
       )
       SELECT f.cohort, a.month, count(*)::int AS customers
       FROM firsts f JOIN activity a ON a.customer_id = f.customer_id
       WHERE f.cohort >= $2
       GROUP BY f.cohort, a.month`,
      [timezone, firstMonth, until],
    ),
    // Approval is the first "approved" in the pro's activity log, or the review time for pros approved before it existed.
    pool.query<{ id: string; firstName: string | null; lastName: string | null; approvedAt: Date; firstJobAt: Date | null }>(
      `WITH approved AS (
         SELECT p.user_id AS id,
           COALESCE((SELECT min(a.created_at) FROM pro_admin_actions a WHERE a.pro_id = p.user_id AND a.action = 'approved'),
                    p.reviewed_at) AS approved_at
         FROM pro_profiles p
         WHERE p.status IN ('approved', 'pending_approval', 'suspended')
       )
       SELECT ap.id, u.first_name AS "firstName", u.last_name AS "lastName", ap.approved_at AS "approvedAt",
         (SELECT min(t) FROM (
            SELECT min(b.completed_at) AS t FROM bookings b WHERE b.pro_id = ap.id AND b.status = 'completed' AND b.completed_at < $2
            UNION ALL
            SELECT min(v.completed_at) FROM subscription_visits v WHERE v.pro_id = ap.id AND v.status = 'completed' AND v.completed_at < $2
          ) jobs WHERE t >= ap.approved_at) AS "firstJobAt"
       FROM approved ap JOIN users u ON u.id = ap.id
       WHERE ap.approved_at >= $1 AND ap.approved_at < $2
       ORDER BY ap.approved_at DESC, ap.id`,
      range,
    ),
  ]);

  const total = totals.rows[0] ? money(totals.rows[0]) : { jobs: 0, grossCents: 0, miskCents: 0 };
  const c = customers.rows[0] ?? { active: 0, repeat: 0, first: 0 };

  const sizes = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const row of cohorts.rows) {
    if (row.month === row.cohort) sizes.set(row.cohort, row.customers);
    counts.set(`${row.cohort}|${row.month}`, row.customers);
  }
  const cohortRows: CohortRow[] = monthRange(firstMonth, lastMonth).map((month) => ({
    month,
    customers: sizes.get(month) ?? 0,
    active: monthRange(month, lastMonth).map((later) => counts.get(`${month}|${later}`) ?? 0),
  }));

  const newPros: NewPro[] = pros.rows.map((row) => ({
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    approvedAt: row.approvedAt.toISOString(),
    firstJobAt: row.firstJobAt ? row.firstJobAt.toISOString() : null,
    days: row.firstJobAt ? Math.round(((row.firstJobAt.getTime() - row.approvedAt.getTime()) / 86_400_000) * 10) / 10 : null,
  }));
  const withJob = newPros.filter((pro) => pro.days !== null).map((pro) => pro.days as number);

  return {
    months: period.months,
    from: period.from,
    to: period.to,
    since: since.toISOString(),
    until: until.toISOString(),
    timezone,
    totals: total,
    customers: {
      active: c.active,
      repeat: c.repeat,
      new: c.first,
      repeatPct: c.active ? Math.round((c.repeat * 100) / c.active) : null,
    },
    areas: areas.rows.map((row) => ({ postcode: row.postcode, name: row.name, ...money(row) })),
    services: services.rows.map((row) => ({ service: row.service, trade: row.trade, ...money(row) })),
    cohorts: cohortRows,
    newPros: {
      approved: newPros.length,
      withFirstJob: withJob.length,
      medianDays: median(withJob),
      pros: newPros.slice(0, LISTED_NEW_PROS),
    },
  };
}

export async function reportRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;
  app.get<{ Querystring: ReportQuery }>(
    '/admin/overview/reports',
    {
      preHandler: guards.admin,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          // from and to are checked as real dates in resolvePeriod, so a bad one answers invalid_report_range like the other rules.
          properties: {
            months: { type: 'string', enum: REPORT_MONTHS },
            from: { type: 'string', maxLength: 10 },
            to: { type: 'string', maxLength: 10 },
          },
        },
      },
    },
    async (request) => loadReports(pool, ctx.config.timezone, await resolvePeriod(pool, ctx.config.timezone, request.query)),
  );
}
