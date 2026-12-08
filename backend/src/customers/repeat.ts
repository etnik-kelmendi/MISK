import type { Queryable } from '../db.js';
import { marketToday } from '../pros/checks.js';
import type { Frequency } from '../plans/routes.js';
import { planPrice, type PlanSize } from '../subscriptions/service.js';

/**
 * A smarter "Book again" (D143): the repeat suggestions and the monthly plan nudge on the customer's Home page.
 * Both are worked out from the customer's completed bookings, and both can be dismissed ("Not now"): the server
 * remembers that until the customer's next completed booking of that service (or trade).
 */

/** Home shows at most this many repeat suggestions, the most overdue first. */
export const MAX_REPEAT_SUGGESTIONS = 2;
/** The plan nudge looks at this many days back and needs this many completed bookings of one trade in them. */
export const NUDGE_WINDOW_DAYS = 90;
export const NUDGE_MIN_BOOKINGS = 3;

/** A booking in one of these states still has to happen, so repeating it now would be a double booking. */
const OPEN_STATUSES = ['searching', 'unassigned', 'accepted', 'on_the_way', 'working'];
/** A plan that is running (or overdue) and has not ended covers its trade, as in the Plans pages (D66). */
const RUNNING_PLAN = `sub.status IN ('active', 'past_due') AND (sub.ends_at IS NULL OR sub.ends_at > now())`;

export interface RepeatSuggestion {
  serviceId: string;
  serviceName: string;
  categorySlug: string;
  /** Whole market days since the last completed booking of the service. */
  daysAgo: number;
  repeatDays: number;
  /** What the booking flow starts from: the last booking's size and address. */
  size: 'S' | 'M' | 'L';
  address: string;
  postcode: string;
}

export interface PlanNudge {
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  /** Completed bookings of the trade in the last 90 days. */
  bookings: number;
  plan: { id: string; name: string; monthlyCents: number };
  /** What the customer paid for the trade a month on average over those 90 days. */
  averageMonthlyCents: number;
  /** Only when the plan really costs less than that average; otherwise null and the card claims no saving. */
  savingCents: number | null;
}

/** Whether `month` (1-12) is inside a season; from > to wraps over New Year. No season means all year. */
export function inSeason(month: number, from: number | null, to: number | null): boolean {
  if (from === null || to === null) return true;
  return from <= to ? month >= from && month <= to : month >= from || month <= to;
}

/** Whole days between two market days ('YYYY-MM-DD'). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

interface LastCompleted {
  serviceId: string;
  serviceName: string;
  categorySlug: string;
  repeatDays: number;
  seasonFrom: number | null;
  seasonTo: number | null;
  lastAt: Date;
  size: 'S' | 'M' | 'L';
  address: string;
  postcode: string;
  dismissedAt: Date | null;
}

/**
 * Services the customer is due to book again: the last completed booking is at least the service's repeat interval
 * ago (counted in market days), the service is in season in the market's time zone, the customer has no open booking
 * of it and no running plan of its trade, the service and its trade are still on sale, and the customer has not
 * said "Not now" since that booking. The two most overdue come first.
 */
export async function repeatSuggestions(
  db: Queryable,
  customerId: string,
  timezone: string,
  now = new Date(),
): Promise<RepeatSuggestion[]> {
  const result = await db.query<LastCompleted>(
    `SELECT * FROM (
       SELECT DISTINCT ON (bs.service_id) bs.service_id AS "serviceId", s.name AS "serviceName", c.slug AS "categorySlug",
         s.repeat_days AS "repeatDays", s.season_from AS "seasonFrom", s.season_to AS "seasonTo",
         COALESCE(b.completed_at, b.starts_at) AS "lastAt", b.size, b.address, b.postcode,
         (SELECT d.dismissed_at FROM repeat_dismissals d WHERE d.customer_id = $1 AND d.service_id = bs.service_id) AS "dismissedAt"
       FROM bookings b
       JOIN booking_services bs ON bs.booking_id = b.id
       JOIN services s ON s.id = bs.service_id
       JOIN categories c ON c.id = s.category_id
       WHERE b.customer_id = $1 AND b.status = 'completed'
         AND s.repeat_days IS NOT NULL AND s.active AND s.removed_at IS NULL AND c.active
         AND NOT EXISTS (
           SELECT 1 FROM bookings o JOIN booking_services os ON os.booking_id = o.id
           WHERE o.customer_id = $1 AND os.service_id = bs.service_id
             AND (o.status = ANY($2::text[]) OR (o.status = 'awaiting_payment' AND o.starts_at > now())))
         AND NOT EXISTS (SELECT 1 FROM subscriptions sub WHERE sub.customer_id = $1 AND sub.category_id = s.category_id AND ${RUNNING_PLAN})
       ORDER BY bs.service_id, COALESCE(b.completed_at, b.starts_at) DESC
     ) last`,
    [customerId, OPEN_STATUSES],
  );
  const today = marketToday(timezone, now);
  const month = Number(today.slice(5, 7));
  return result.rows
    .filter((row) => !(row.dismissedAt && row.dismissedAt > row.lastAt) && inSeason(month, row.seasonFrom, row.seasonTo))
    .map((row) => ({ row, daysAgo: daysBetween(marketToday(timezone, row.lastAt), today) }))
    .filter(({ row, daysAgo }) => daysAgo >= row.repeatDays)
    .sort((a, b) => b.daysAgo - b.row.repeatDays - (a.daysAgo - a.row.repeatDays) || a.row.serviceName.localeCompare(b.row.serviceName))
    .slice(0, MAX_REPEAT_SUGGESTIONS)
    .map(({ row, daysAgo }) => ({
      serviceId: row.serviceId,
      serviceName: row.serviceName,
      categorySlug: row.categorySlug,
      daysAgo,
      repeatDays: row.repeatDays,
      size: row.size,
      address: row.address,
      postcode: row.postcode,
    }));
}

interface Busy {
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  bookings: number;
  spentCents: number;
  lastAt: Date;
  size: PlanSize;
  dismissedAt: Date | null;
}

/**
 * A monthly plan for a trade the customer books often: at least three completed bookings of it in the last 90 days,
 * no running plan of that trade, and a published plan for it (the cheapest one at the customer's usual size). The
 * saving is only stated when that plan's monthly price is below what the customer paid a month for the trade; the
 * busiest trade not dismissed since its last booking is the one nudged.
 */
export async function planNudge(db: Queryable, customerId: string): Promise<PlanNudge | null> {
  const busy = await db.query<Busy>(
    `SELECT c.id AS "categoryId", c.slug AS "categorySlug", c.name AS "categoryName", count(*)::int AS bookings,
       sum(b.price_cents - b.discount_cents)::int AS "spentCents",
       max(COALESCE(b.completed_at, b.starts_at)) AS "lastAt",
       (array_agg(b.size ORDER BY COALESCE(b.completed_at, b.starts_at) DESC))[1] AS size,
       (SELECT d.dismissed_at FROM repeat_dismissals d WHERE d.customer_id = $1 AND d.category_id = c.id) AS "dismissedAt"
     FROM bookings b JOIN categories c ON c.id = b.category_id
     WHERE b.customer_id = $1 AND b.status = 'completed' AND c.active
       AND COALESCE(b.completed_at, b.starts_at) > now() - make_interval(days => $2)
       AND NOT EXISTS (SELECT 1 FROM subscriptions sub WHERE sub.customer_id = $1 AND sub.category_id = c.id AND ${RUNNING_PLAN})
     GROUP BY c.id
     HAVING count(*) >= $3
     ORDER BY count(*) DESC, c.sort_order, c.name`,
    [customerId, NUDGE_WINDOW_DAYS, NUDGE_MIN_BOOKINGS],
  );
  for (const trade of busy.rows) {
    if (trade.dismissedAt && trade.dismissedAt > trade.lastAt) continue;
    const plans = await db.query<{ id: string; name: string; priceCents: number; frequency: Frequency }>(
      `SELECT id, name, price_cents AS "priceCents", frequency FROM plans
       WHERE category_id = $1 AND status = 'published' AND deleted_at IS NULL AND name IS NOT NULL AND price_cents IS NOT NULL`,
      [trade.categoryId],
    );
    const priced = plans.rows
      .map((plan) => ({ plan, monthlyCents: planPrice(plan, { frequency: plan.frequency, size: trade.size }) }))
      .sort((a, b) => a.monthlyCents - b.monthlyCents || a.plan.name.localeCompare(b.plan.name));
    const best = priced[0];
    if (!best) continue;
    const averageMonthlyCents = Math.round((trade.spentCents * 30) / NUDGE_WINDOW_DAYS);
    const saving = averageMonthlyCents - best.monthlyCents;
    return {
      categoryId: trade.categoryId,
      categorySlug: trade.categorySlug,
      categoryName: trade.categoryName,
      bookings: trade.bookings,
      plan: { id: best.plan.id, name: best.plan.name, monthlyCents: best.monthlyCents },
      averageMonthlyCents,
      savingCents: saving > 0 ? saving : null,
    };
  }
  return null;
}

/** "Not now" on a repeat suggestion: remembered until the customer's next completed booking of the service. */
export async function dismissSuggestion(db: Queryable, customerId: string, serviceId: string): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO repeat_dismissals (customer_id, service_id) SELECT $1, id FROM services WHERE id = $2 AND removed_at IS NULL
     ON CONFLICT (customer_id, service_id) WHERE service_id IS NOT NULL DO UPDATE SET dismissed_at = now()`,
    [customerId, serviceId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** "Not now" on the plan nudge: remembered until the customer's next completed booking of the trade. */
export async function dismissPlanNudge(db: Queryable, customerId: string, categoryId: string): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO repeat_dismissals (customer_id, category_id) SELECT $1, id FROM categories WHERE id = $2
     ON CONFLICT (customer_id, category_id) WHERE category_id IS NOT NULL DO UPDATE SET dismissed_at = now()`,
    [customerId, categoryId],
  );
  return (result.rowCount ?? 0) > 0;
}
