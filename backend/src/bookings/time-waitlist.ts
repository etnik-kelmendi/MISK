import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import { normalizePostcode, POSTCODE_INPUT_MAX_LENGTH } from '../catalogue/routes.js';
import type { AppContext } from '../context.js';
import { uuidParams } from '../http.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { withTransaction } from '../db.js';
import { formatSlot, formatTime, messages } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { assertBookableDay, bookingRange, findSlots, localDayHour, SLOT_HOLD_MINUTES } from './availability.js';
import type { BookingDeps } from './events.js';

/** How many waiting entries one pass checks, so a pass stays short. */
const TICK_LIMIT = 200;

export interface WaitlistEntry {
  id: string;
  day: string;
  startsAt: string | null;
  notifiedAt: string | null;
}

/** A time held for this customer because they waited for it (D74). */
export interface HeldTime {
  startsAt: string;
  expiresAt: string;
}

/** The times currently held for a customer in one trade and postcode. */
export async function heldFor(db: AppContext['pool'], customerId: string, categoryId: string, postcode: string): Promise<HeldTime[]> {
  const rows = await db.query<HeldTime>(
    `SELECT starts_at AS "startsAt", expires_at AS "expiresAt" FROM slot_holds
     WHERE customer_id = $1 AND category_id = $2 AND postcode = $3 AND expires_at > now() ORDER BY starts_at`,
    [customerId, categoryId, postcode],
  );
  return rows.rows;
}

/** The customer's waiting entries for one trade and postcode, for the Choose time page. */
export async function waitlistFor(db: AppContext['pool'], customerId: string, categoryId: string, postcode: string): Promise<WaitlistEntry[]> {
  const rows = await db.query<WaitlistEntry>(
    `SELECT id, to_char(day, 'YYYY-MM-DD') AS day, starts_at AS "startsAt", notified_at AS "notifiedAt"
     FROM time_waitlist WHERE customer_id = $1 AND category_id = $2 AND postcode = $3 ORDER BY day, starts_at NULLS FIRST`,
    [customerId, categoryId, postcode],
  );
  return rows.rows;
}

/** More times than a working day has. */
const MAX_TIMES = 24;

/**
 * The waiting list for full times (D70, D74): a customer waits for the times they choose on a day, in one trade
 * (D121; entries from before for a whole day still count). When a pro becomes free there, the time is held for them for 15 minutes and they are told by push
 * and in the app; customers waiting longest come first. Only full times
 * can be waited for (D119): otherwise the customer is told to choose a free time (409 waitlist_not_needed).
 */
export async function timeWaitlistRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards, config } = ctx;

  app.post<{ Body: { serviceIds: string[]; postcode: string; day: string; times: string[] } }>(
    '/time-waitlist',
    {
      preHandler: guards.customer,
      schema: {
        body: {
          type: 'object',
          required: ['serviceIds', 'postcode', 'day', 'times'],
          additionalProperties: false,
          properties: {
            serviceIds: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
            postcode: { type: 'string', minLength: 2, maxLength: POSTCODE_INPUT_MAX_LENGTH },
            day: { type: 'string', format: 'date' },
            times: { type: 'array', minItems: 1, maxItems: MAX_TIMES, uniqueItems: true, items: { type: 'string', format: 'date-time' } },
          },
        },
      },
    },
    async (request, reply) => {
      const customerId = currentUser(request).id;
      const { serviceIds, day } = request.body;
      const postcode = normalizePostcode(request.body.postcode);
      const services = await pool.query<{ category_id: string; duration_minutes: number }>(
        `SELECT s.category_id, s.duration_minutes FROM services s JOIN categories c ON c.id = s.category_id
         WHERE s.id = ANY($1::uuid[]) AND s.active AND c.active`,
        [serviceIds],
      );
      const categoryId = services.rows[0]?.category_id;
      // One trade, and every service still offered: the same rule the waiting list pass applies (D74).
      if (!categoryId || services.rows.some((row) => row.category_id !== categoryId) || services.rows.length !== serviceIds.length) {
        throw badRequest('invalid_services');
      }
      const served = await pool.query('SELECT 1 FROM postcodes WHERE code = $1 AND active', [postcode]);
      if (!served.rowCount) {
        throw badRequest('postcode_not_served');
      }
      // Only days the customer could book: today to the end of the booking horizon (D101).
      assertBookableDay(await bookingRange(pool, config.timezone), day);
      // Each time once, however it was written.
      const times = [...new Set(request.body.times.map((value) => new Date(value).getTime()))].sort((a, b) => a - b).map((ms) => new Date(ms));
      if (times.some((at) => Number.isNaN(at.getTime()) || localDayHour(at, config.timezone).day !== day || at.getTime() <= Date.now())) {
        throw badRequest('time_not_on_day');
      }
      // Waiting is for times that are full (D119). Times the customer already waits for are left as they are.
      const already = await pool.query<{ starts_at: Date }>(
        'SELECT starts_at FROM time_waitlist WHERE customer_id = $1 AND category_id = $2 AND day = $3 AND starts_at = ANY ($4::timestamptz[])',
        [customerId, categoryId, day, times],
      );
      const waiting = new Set(already.rows.map((row) => row.starts_at.getTime()));
      const wanted = times.filter((at) => !waiting.has(at.getTime()));
      if (wanted.length === 0) throw conflict('already_waiting');
      const durationMinutes = services.rows.reduce((total, row) => total + row.duration_minutes, 0);
      const slots = await findSlots(pool, { categoryId, postcode, durationMinutes, timezone: config.timezone, customerId, from: day, days: 1 });
      const availability = new Map(slots.map((slot) => [slot.startsAt.getTime(), slot.available]));
      // A time that is not a bookable time (wrong hour, too soon) is not one to wait for. All the times or none.
      if (wanted.some((at) => !availability.has(at.getTime()))) throw badRequest('time_not_on_day');
      if (wanted.some((at) => availability.get(at.getTime()))) throw conflict('waitlist_not_needed');
      const inserted = await pool.query<WaitlistEntry>(
        `INSERT INTO time_waitlist (customer_id, category_id, service_ids, postcode, day, starts_at)
         SELECT $1::uuid, $2::uuid, $3::uuid[], $4::text, $5::date, at FROM unnest($6::timestamptz[]) AS at
         ON CONFLICT DO NOTHING
         RETURNING id, to_char(day, 'YYYY-MM-DD') AS day, starts_at AS "startsAt", notified_at AS "notifiedAt"`,
        [customerId, categoryId, serviceIds, postcode, day, wanted],
      );
      // The same request sent twice at once: the other one added them.
      if (!inserted.rowCount) throw conflict('already_waiting');
      request.log.info({ event: 'time_waitlist_joined', customerId, day, times: inserted.rowCount });
      return reply.code(201).send({ entries: inserted.rows });
    },
  );

  app.delete<{ Params: { id: string } }>('/time-waitlist/:id', { preHandler: guards.customer, schema: { params: uuidParams } }, async (request, reply) => {
    const removed = await pool.query('DELETE FROM time_waitlist WHERE id = $1 AND customer_id = $2', [request.params.id, currentUser(request).id]);
    if (!removed.rowCount) throw notFound();
    return reply.code(204).send();
  });
}

/**
 * One pass over the waiting list: for each customer whose time (or day) now has a free pro, holds that time
 * for them for 15 minutes and tells them, once; drops entries for days that have passed and holds that ran
 * out. Returns how many were told.
 */
export async function timeWaitlistTick(deps: BookingDeps): Promise<number> {
  const tz = deps.config.timezone;
  await deps.pool.query('DELETE FROM time_waitlist WHERE day < (now() AT TIME ZONE $1)::date', [tz]);
  await deps.pool.query("DELETE FROM slot_holds WHERE expires_at < now() - interval '1 day'");
  const waiting = await deps.pool.query<{
    id: string;
    customer_id: string;
    category_id: string;
    postcode: string;
    day: string;
    starts_at: Date | null;
    names: string;
    duration: number;
    services_left: number;
    wanted: number;
  }>(
    `SELECT w.id, w.customer_id, w.category_id, w.postcode, to_char(w.day, 'YYYY-MM-DD') AS day, w.starts_at,
       string_agg(s.name, ' + ' ORDER BY array_position(w.service_ids, s.id)) AS names,
       COALESCE(sum(s.duration_minutes), 0)::int AS duration,
       count(s.id)::int AS services_left, cardinality(w.service_ids) AS wanted
     FROM time_waitlist w LEFT JOIN services s ON s.id = ANY (w.service_ids) AND s.active
     WHERE w.notified_at IS NULL AND (w.starts_at IS NULL OR w.starts_at > now())
     GROUP BY w.id
     ORDER BY w.created_at LIMIT $1`,
    [TICK_LIMIT],
  );
  let told = 0;
  for (const entry of waiting.rows) {
    // A service that is no longer offered ends the wait: the customer chooses again in the app.
    if (entry.services_left !== entry.wanted || entry.duration <= 0) {
      await deps.pool.query('DELETE FROM time_waitlist WHERE id = $1', [entry.id]);
      continue;
    }
    const slots = await findSlots(deps.pool, {
      categoryId: entry.category_id,
      postcode: entry.postcode,
      durationMinutes: entry.duration,
      timezone: tz,
      customerId: entry.customer_id,
      // Only the day waited for, however far ahead it is (D101); nothing past the booking horizon.
      from: entry.day,
      days: 1,
    });
    // A time already held for this customer is not held a second time.
    const already = await deps.pool.query<{ starts_at: Date }>(
      'SELECT starts_at FROM slot_holds WHERE customer_id = $1 AND category_id = $2 AND expires_at > now()',
      [entry.customer_id, entry.category_id],
    );
    const heldTimes = new Set(already.rows.map((row) => row.starts_at.getTime()));
    const free = slots.find(
      (slot) =>
        slot.available &&
        !heldTimes.has(slot.startsAt.getTime()) &&
        (entry.starts_at ? slot.startsAt.getTime() === entry.starts_at.getTime() : localDayHour(slot.startsAt, tz).day === entry.day),
    );
    if (!free) continue;
    // Claimed and held in one step, so two servers never tell the same customer twice or hold twice.
    const held = await withTransaction(deps.pool, async (client) => {
      const claimed = await client.query('UPDATE time_waitlist SET notified_at = now() WHERE id = $1 AND notified_at IS NULL', [entry.id]);
      if (!claimed.rowCount) return null;
      const inserted = await client.query<{ expires_at: Date }>(
        `INSERT INTO slot_holds (customer_id, category_id, postcode, starts_at, ends_at, expires_at, waitlist_id)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6), $7) RETURNING expires_at`,
        [entry.customer_id, entry.category_id, entry.postcode, free.startsAt, free.endsAt, SLOT_HOLD_MINUTES, entry.id],
      );
      const until = inserted.rows[0]?.expires_at ?? new Date(Date.now() + SLOT_HOLD_MINUTES * 60_000);
      await enqueue(client, entry.customer_id, 'time_free', messages.timeHeld(entry.names, formatSlot(free.startsAt, tz), formatTime(until, tz)));
      return until;
    });
    if (!held) continue;
    deps.log.info({ event: 'time_waitlist_told', entryId: entry.id });
    told += 1;
  }
  return told;
}
