import type { FastifyInstance } from 'fastify';
import type { Queryable } from '../db.js';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import { bulkIdsSchema, runBulk } from '../bulk.js';
import { isExclusionViolation, uuidParams } from '../http.js';
import { bookingWhen, formatSlot, messages, term } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { offerNext } from './dispatch.js';
import { setStatus, type BookingDeps } from './events.js';
import { cancelBooking } from './lifecycle.js';
import { refundBooking } from './refunds.js';
import { loadBooking } from './views.js';

/** A cancellation note fits in one text message with the rest of the message (D63). */
export const CANCEL_NOTE_MAX = 300;
const REASSIGNABLE = ['searching', 'unassigned', 'accepted', 'on_the_way'];
/** The time can be changed until the pro sets off. */
const RESCHEDULABLE = ['searching', 'unassigned', 'accepted'];
/** What Bookings can do to many bookings at once (D145). */
export const BULK_BOOKING_ACTIONS = ['cancel', 'restart_search'] as const;
type BulkBookingAction = (typeof BULK_BOOKING_ACTIONS)[number];

export type AdminAction =
  | 'assigned'
  | 'restarted_search'
  | 'rescheduled'
  | 'cancelled'
  | 'refunded'
  | 'charged_after_problem'
  // What the pro did on the job (D86); these have no admin.
  | 'pro_cancelled'
  | 'issue_reported'
  | 'issue_resolved'
  | 'no_show'
  | 'waiting_paid'
  | 'late_warning'
  // Handling a reported issue in Support (D126).
  | 'payment_held'
  | 'payment_released'
  | 'revisit_arranged'
  | 'problem_resolved'
  | 'problem_reopened'
  | 'issue_reopened'
  // A discount the team added in the booking panel (D153).
  | 'discounted';

/** Every change the team makes to a booking is written down, with who made it. */
export async function logAction(
  db: Queryable,
  bookingId: string,
  /** Null when the pro, not the team, did it (D86). */
  adminId: string | null,
  action: AdminAction,
  details: Record<string, unknown> = {},
) {
  await db.query('INSERT INTO booking_admin_actions (booking_id, admin_id, action, details) VALUES ($1, $2, $3, $4)', [
    bookingId,
    adminId,
    action,
    JSON.stringify(details),
  ]);
}

export async function adminBookingRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards, gateway } = ctx;
  const deps = (): BookingDeps => ({
    pool,
    gateway,
    config: ctx.config,
    log: app.log,
  });

  async function adminView(bookingId: string) {
    const booking = await loadBooking(pool, bookingId, 'admin');
    if (!booking) {
      throw notFound();
    }
    return booking;
  }

  /** Cancels a booking for the team, with an optional note kept in the activity log (D63); shared by one and many (D145). */
  async function cancelByTeam(bookingId: string, adminId: string, note: string | null, sendToCustomer: boolean) {
    await cancelBooking(deps(), bookingId, 'admin', undefined, sendToCustomer && note ? { customerNote: note } : {});
    await logAction(pool, bookingId, adminId, 'cancelled', note ? { note, sentToCustomer: sendToCustomer } : {});
  }

  /**
   * Gives a booking to another pro, or with no pro starts the search again; shared by one and many (D145).
   */
  async function reassignByTeam(bookingId: string, adminId: string, targetPro: string | null) {
    const restart = await withTransaction(pool, async (client) => {
      const found = await client.query<{
        status: string;
        pro_id: string | null;
        category_id: string;
        customer_id: string;
        service_name: string;
        starts_at: Date;
        flexible_window: string | null;
        time_confirmed_at: Date | null;
        assignment_locked_at: Date | null;
      }>(
        `SELECT status, pro_id, category_id, customer_id, service_name, starts_at, flexible_window, time_confirmed_at,
           assignment_locked_at
         FROM bookings WHERE id = $1 FOR UPDATE`,
        [bookingId],
      );
      const booking = found.rows[0];
      if (!booking) {
        throw notFound();
      }
      if (!REASSIGNABLE.includes(booking.status)) {
        throw conflict('invalid_status');
      }
      // A pro the team confirmed stays (D88): checked under the row lock, so two admins cannot both assign.
      if (booking.assignment_locked_at) {
        throw conflict('assignment_locked');
      }
      if (targetPro && targetPro === booking.customer_id) {
        throw conflict('pro_is_customer');
      }
      // A flexible job has no time until one is set: the team sets it with "Change time" first (D70).
      if (targetPro && booking.flexible_window && !booking.time_confirmed_at) {
        throw conflict('flexible_needs_time');
      }
      const when = bookingWhen(booking, ctx.config.timezone);
      await client.query(
        "UPDATE booking_offers SET status = 'withdrawn', responded_at = now() WHERE booking_id = $1 AND status = 'pending'",
        [bookingId],
      );
      if (booking.pro_id && booking.pro_id !== targetPro) {
        await enqueue(client, booking.pro_id, 'booking_cancelled', messages.bookingCancelledForPro(booking.service_name, when));
      }

      if (!targetPro) {
        // Start the search again; pros who passed before may be asked again.
        await client.query("DELETE FROM booking_offers WHERE booking_id = $1 AND status <> 'withdrawn'", [bookingId]);
        await setStatus(client, bookingId, 'searching', ', pro_id = NULL');
        await logAction(client, bookingId, adminId, 'restarted_search', {
          previousPro: booking.pro_id,
        });
        return true;
      }

      const pro = await client.query<{ firstName: string | null }>(
        `SELECT u.first_name AS "firstName" FROM pro_profiles p JOIN users u ON u.id = p.user_id
         JOIN pro_trades t ON t.pro_id = p.user_id AND t.category_id = $2 AND t.approved
         WHERE p.user_id = $1 AND p.status = 'approved' AND p.payouts_enabled AND p.jobs_paused_at IS NULL AND u.disabled_at IS NULL`,
        [targetPro, booking.category_id],
      );
      if (!pro.rowCount) {
        throw conflict('pro_not_eligible');
      }
      await client.query('SAVEPOINT assign');
      try {
        await setStatus(client, bookingId, 'accepted', ', pro_id = $3, assignment_locked_at = now(), assignment_locked_by = $4', [
          targetPro,
          adminId,
        ]);
      } catch (error) {
        if (isExclusionViolation(error)) {
          throw conflict('pro_busy');
        }
        throw error;
      }
      await client.query(
        `INSERT INTO booking_offers (booking_id, pro_id, status, expires_at, responded_at)
         VALUES ($1, $2, 'accepted', now(), now())
         ON CONFLICT (booking_id, pro_id) DO UPDATE SET status = 'accepted', responded_at = now()`,
        [bookingId, targetPro],
      );
      await enqueue(
        client,
        booking.customer_id,
        'pro_assigned',
        messages.proAssigned(booking.service_name, when, onlyRow(pro).firstName ?? term('person.yourPro')),
      );
      await enqueue(client, targetPro, 'job_offer', messages.assignedByTeam(booking.service_name, when));
      await logAction(client, bookingId, adminId, 'assigned', {
        proId: targetPro,
        proName: onlyRow(pro).firstName,
        previousPro: booking.pro_id,
      });
      return false;
    });
    if (restart) {
      await offerNext(deps(), bookingId);
    }
  }

  app.get<{ Params: { id: string } }>(
    '/admin/bookings/:id',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request) => ({ booking: await adminView(request.params.id) }),
  );

  // Pros who could take the job now, for the reassign picker. Busy pros are left out.
  app.get<{ Params: { id: string } }>(
    '/admin/bookings/:id/candidates',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request) => {
      const result = await pool.query(
        `SELECT p.user_id AS id, u.first_name AS "firstName",
           round(distance_km(home.lat, home.lng, dest.lat, dest.lng)::numeric, 1)::float AS "distanceKm",
           (SELECT round(avg(stars)::numeric, 2)::float FROM ratings r WHERE r.pro_id = p.user_id) AS "ratingAverage"
         FROM bookings b
         JOIN pro_trades t ON t.category_id = b.category_id AND t.approved
         JOIN pro_profiles p ON p.user_id = t.pro_id
         JOIN users u ON u.id = p.user_id
         JOIN postcodes home ON home.code = p.home_postcode
         JOIN postcodes dest ON dest.code = b.postcode
         WHERE b.id = $1 AND p.status = 'approved' AND p.payouts_enabled AND p.jobs_paused_at IS NULL AND u.disabled_at IS NULL
           AND p.user_id IS DISTINCT FROM b.pro_id
           AND p.user_id <> b.customer_id
           AND NOT EXISTS (
             SELECT 1 FROM bookings busy WHERE busy.pro_id = p.user_id AND busy.id <> b.id
               AND busy.status IN ('accepted', 'on_the_way', 'working')
               AND tstzrange(busy.starts_at, busy.ends_at) && tstzrange(b.starts_at, b.ends_at))
         ORDER BY "distanceKm"
         LIMIT 50`,
        [request.params.id],
      );
      return { candidates: result.rows };
    },
  );

  // An optional note says why; it is kept in the activity log, and reaches the customer only when the admin
  // ticks "Send this note to the customer". The pro never gets it (D63).
  app.post<{ Params: { id: string }; Body: { note?: string; sendToCustomer?: boolean } | undefined }>(
    '/admin/bookings/:id/cancel',
    {
      preHandler: guards.admin,
      schema: {
        params: uuidParams,
        body: {
          type: ['object', 'null'],
          additionalProperties: false,
          properties: { note: { type: 'string', maxLength: CANCEL_NOTE_MAX }, sendToCustomer: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      const note = request.body?.note?.trim() || null;
      const sendToCustomer = request.body?.sendToCustomer === true;
      if (sendToCustomer && !note) {
        throw badRequest('note_required');
      }
      await cancelByTeam(request.params.id, currentUser(request).id, note, sendToCustomer);
      request.log.info({
        event: 'admin_cancelled_booking',
        bookingId: request.params.id,
        by: currentUser(request).id,
      });
      return { booking: await adminView(request.params.id) };
    },
  );

  app.post<{ Params: { id: string }; Body: { proId?: string } }>(
    '/admin/bookings/:id/reassign',
    {
      preHandler: guards.admin,
      schema: {
        params: uuidParams,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: { proId: { type: 'string', format: 'uuid' } },
        },
      },
    },
    async (request) => {
      const bookingId = request.params.id;
      const targetPro = request.body.proId ?? null;
      await reassignByTeam(bookingId, currentUser(request).id, targetPro);
      request.log.info({
        event: 'admin_reassigned_booking',
        bookingId,
        proId: targetPro,
        by: currentUser(request).id,
      });
      return { booking: await adminView(bookingId) };
    },
  );

  // Gives a finished job's money back: held money is released, taken money is refunded and the pro's payouts reversed.
  // A booking with a reported problem is refunded from its conversation in Support instead (D126), where the refund
  // is part of handling the issue; this stays for jobs nobody reported a problem with.
  app.post<{ Params: { id: string } }>(
    '/admin/bookings/:id/refund',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request) => {
      const bookingId = request.params.id;
      const reported = await pool.query("SELECT 1 FROM support_conversations WHERE booking_id = $1 AND kind = 'issue' LIMIT 1", [
        bookingId,
      ]);
      if (reported.rowCount) {
        throw conflict('issue_in_support');
      }
      const refund = await refundBooking(deps(), bookingId);
      await logAction(pool, bookingId, currentUser(request).id, 'refunded', {
        amountCents: refund.amountCents,
        wasCharged: refund.wasCharged,
      });
      request.log.info({
        event: 'admin_refunded_booking',
        bookingId,
        by: currentUser(request).id,
      });
      return { booking: await adminView(bookingId) };
    },
  );

  // Moves a booking that has not started yet to a new time; the length of the job stays the same.
  app.post<{ Params: { id: string }; Body: { startsAt: string } }>(
    '/admin/bookings/:id/reschedule',
    {
      preHandler: guards.admin,
      schema: {
        params: uuidParams,
        body: {
          type: 'object',
          required: ['startsAt'],
          additionalProperties: false,
          properties: { startsAt: { type: 'string', format: 'date-time' } },
        },
      },
    },
    async (request) => {
      const bookingId = request.params.id;
      const startsAt = new Date(request.body.startsAt);
      if (startsAt.getTime() <= Date.now()) {
        throw new ApiError(400, 'time_in_past');
      }
      await withTransaction(pool, async (client) => {
        const found = await client.query<{
          status: string;
          pro_id: string | null;
          customer_id: string;
          service_name: string;
          starts_at: Date;
        }>('SELECT status, pro_id, customer_id, service_name, starts_at FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
        const booking = found.rows[0];
        if (!booking) {
          throw notFound();
        }
        if (!RESCHEDULABLE.includes(booking.status)) {
          throw conflict('invalid_status');
        }
        await client.query('SAVEPOINT move');
        try {
          await client.query(
            // A flexible job still covering its whole window gets the length of its visit, and its time is now set.
            `UPDATE bookings SET
               ends_at = $2::timestamptz + CASE WHEN flexible_window IS NOT NULL AND time_confirmed_at IS NULL
                 THEN make_interval(mins => (SELECT sum(duration_minutes)::int FROM booking_services WHERE booking_id = $1))
                 ELSE ends_at - starts_at END,
               starts_at = $2,
               time_confirmed_at = CASE WHEN flexible_window IS NOT NULL THEN COALESCE(time_confirmed_at, now()) END,
               updated_at = now()
             WHERE id = $1`,
            [bookingId, startsAt],
          );
        } catch (error) {
          if (isExclusionViolation(error)) {
            throw conflict('pro_busy');
          }
          throw error;
        }
        const when = formatSlot(startsAt, ctx.config.timezone);
        await enqueue(client, booking.customer_id, 'booking_rescheduled', messages.bookingRescheduled(booking.service_name, when));
        if (booking.pro_id) {
          await enqueue(client, booking.pro_id, 'booking_rescheduled', messages.jobRescheduled(booking.service_name, when));
        }
        await logAction(client, bookingId, currentUser(request).id, 'rescheduled', {
          from: booking.starts_at.toISOString(),
          to: startsAt.toISOString(),
        });
      });
      request.log.info({
        event: 'admin_rescheduled_booking',
        bookingId,
        by: currentUser(request).id,
      });
      return { booking: await adminView(bookingId) };
    },
  );

  // Many bookings at once (D145): each goes through the same rules as one, and a row that cannot is skipped with why.
  app.post<{ Body: { action: BulkBookingAction; ids: string[]; note?: string; sendToCustomer?: boolean } }>(
    '/admin/bookings/bulk',
    {
      preHandler: guards.admin,
      schema: {
        body: {
          type: 'object',
          required: ['action', 'ids'],
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: BULK_BOOKING_ACTIONS },
            ids: bulkIdsSchema,
            note: { type: 'string', maxLength: CANCEL_NOTE_MAX },
            sendToCustomer: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => {
      const { action, ids } = request.body;
      const adminId = currentUser(request).id;
      const note = request.body.note?.trim() || null;
      const sendToCustomer = request.body.sendToCustomer === true;
      if (action === 'cancel' && sendToCustomer && !note) {
        throw badRequest('note_required');
      }
      if (action !== 'cancel' && (note || sendToCustomer)) {
        throw badRequest('validation_failed');
      }
      const outcome = await runBulk(
        ids,
        (id) => (action === 'cancel' ? cancelByTeam(id, adminId, note, sendToCustomer) : reassignByTeam(id, adminId, null)),
        request.log,
      );
      request.log.info({ event: 'admin_bulk_bookings', action, by: adminId, done: outcome.done, failed: outcome.failed });
      return outcome;
    },
  );

  // Handling what a customer or pro reported (charging after a problem, resolving a pro's issue) moved to Support,
  // Reported issues (D126): see support/issue-routes.ts.
}
