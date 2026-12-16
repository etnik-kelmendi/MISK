import { proShareCents } from '../catalogue/pricing.js';
import { nextPayoutDate, type PayoutInterval } from '../payments/payouts.js';
import { marketToday } from '../pros/checks.js';
import { withTransaction } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { bookingWhen, calendarDay, formatSlot, messages } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { FREE_CANCEL_LATE_MINUTES, loadArrival } from './arrival.js';
import { offerNext } from './dispatch.js';
import { setStatus, type BookingDeps } from './events.js';
import { rewardReferral } from '../referrals/referrals.js';

/** An unpaid booking is dropped after this, so its slot is free again. */
export const PAYMENT_WINDOW_MINUTES = 30;
/** The customer is charged this long after the job is done, unless they report a problem first (D25). */
export const CHARGE_DELAY_HOURS = 24;

/**
 * SQL: a completed booking whose money may be taken now: its 24 hours are over, no problem the customer reported is
 * open, and the team has not put its payment on hold while it looks into an issue (D126).
 */
const READY_TO_CHARGE = `b.completed_at <= now() - make_interval(hours => ${CHARGE_DELAY_HOURS})
  AND (b.problem_reported_at IS NULL OR b.problem_resolved_at IS NOT NULL) AND b.payment_hold_at IS NULL`;

/** Customers may cancel an assigned job until this long before it starts (QUESTIONS Q3). */
export const FREE_CANCEL_HOURS = 24;
/** A customer can move a booking only before the pro sets off, and only more than FREE_CANCEL_HOURS ahead (D75). */
export const CUSTOMER_RESCHEDULABLE = ['searching', 'unassigned', 'accepted'];

/** The card hold for a booking or for approved extra work is in place (webhook or instant). */
export async function confirmHold(deps: BookingDeps, intentId: string): Promise<void> {
  const booking = await withTransaction(deps.pool, async (client) => {
    const held = await client.query<{
      id: string;
      customer_id: string;
      service_name: string;
      starts_at: Date;
      flexible_window: string | null;
      time_confirmed_at: Date | null;
    }>(
      `UPDATE bookings SET payment_status = 'held', hold_placed_at = now(), updated_at = now()
       WHERE payment_intent_id = $1 AND status = 'awaiting_payment' AND payment_status IN ('pending', 'failed')
       RETURNING id, customer_id, service_name, starts_at, flexible_window, time_confirmed_at`,
      [intentId],
    );
    const row = held.rows[0];
    if (row) {
      await setStatus(client, row.id, 'searching');
      await enqueue(
        client,
        row.customer_id,
        'booking_confirmed',
        messages.bookingConfirmed(row.service_name, bookingWhen(row, deps.config.timezone)),
      );
      return row;
    }
    await client.query(
      `UPDATE extra_requests SET status = 'approved', payment_status = 'held', decided_at = now()
       WHERE payment_intent_id = $1 AND status = 'awaiting_payment'`,
      [intentId],
    );
    return null;
  });
  if (booking) {
    deps.log.info({ event: 'booking_paid', bookingId: booking.id });
    await offerNext(deps, booking.id);
  }
}

/** The card was refused. The customer can try again until the payment window closes. */
export async function markPaymentFailed(deps: BookingDeps, intentId: string): Promise<void> {
  await deps.pool.query(
    `UPDATE bookings SET payment_status = 'failed', updated_at = now()
     WHERE payment_intent_id = $1 AND status = 'awaiting_payment'`,
    [intentId],
  );
  // Extra work goes back to waiting for the customer's answer.
  await deps.pool.query(
    `UPDATE extra_requests SET status = 'pending', payment_status = 'failed'
     WHERE payment_intent_id = $1 AND status = 'awaiting_payment'`,
    [intentId],
  );
}

/** Releases card holds; one that fails lapses by itself and is logged. */
export async function releaseHolds(deps: BookingDeps, holds: { intentId: string; table: 'bookings' | 'extra_requests' }[]) {
  for (const { intentId, table } of holds) {
    try {
      await deps.gateway.release(intentId);
      await deps.pool.query(`UPDATE ${table} SET payment_status = 'released' WHERE payment_intent_id = $1`, [intentId]);
    } catch (error) {
      // The hold lapses by itself within seven days; admins see it as still held until then.
      deps.log.error({ event: 'release_failed', intentId, err: error });
    }
  }
}

export type CancelledBy = 'customer' | 'admin' | 'system';

/**
 * Cancels a booking that is not finished, releases holds on the card, withdraws open offers and tells
 * the people involved. Customers cancel for free until a pro is assigned, and after that until
 * `FREE_CANCEL_HOURS` before the start. Later, once they accept it, the full price is charged and split
 * between the pro and MISK by the booking's commission (D34). The team's cancellations are always free.
 */
export async function cancelBooking(
  deps: BookingDeps,
  bookingId: string,
  by: CancelledBy,
  customerId?: string,
  options: { acceptLateCharge?: boolean; customerNote?: string } = {},
): Promise<void> {
  let late = false;
  let proVeryLate = false;
  const holds = await withTransaction(deps.pool, async (client) => {
    const found = await client.query<{
      status: string;
      customer_id: string;
      pro_id: string | null;
      payment_intent_id: string | null;
      payment_status: string;
      service_name: string;
      starts_at: Date;
      hours_left: number;
    }>(
      `SELECT status, customer_id, pro_id, payment_intent_id, payment_status, service_name, starts_at,
         flexible_window, time_confirmed_at,
         extract(epoch FROM starts_at - now()) / 3600 AS hours_left
       FROM bookings WHERE id = $1 FOR UPDATE`,
      [bookingId],
    );
    const booking = found.rows[0];
    if (!booking || (customerId && booking.customer_id !== customerId)) {
      throw notFound();
    }
    if (booking.status === 'completed' || booking.status === 'cancelled') {
      throw conflict('invalid_status');
    }
    if (by === 'customer') {
      const unassigned = ['awaiting_payment', 'searching', 'unassigned'].includes(booking.status);
      const assigned = booking.status === 'accepted' || booking.status === 'on_the_way';
      if (!unassigned && !assigned) {
        throw conflict('too_late_to_cancel');
      }
      // A pro running more than 30 minutes late (as the server works it out now) makes cancelling free (D83).
      const arrival = assigned ? await loadArrival(client, bookingId) : null;
      proVeryLate = arrival !== null && arrival.lateMinutes > FREE_CANCEL_LATE_MINUTES;
      late = assigned && !proVeryLate && booking.hours_left < FREE_CANCEL_HOURS && booking.payment_status === 'held';
      if (late && !options.acceptLateCharge) {
        throw conflict('late_cancel_charge');
      }
    }

    await setStatus(client, bookingId, 'cancelled', ', cancelled_by = $3, late_cancel = $4', [by, late]);
    await client.query(
      "UPDATE booking_offers SET status = 'withdrawn', responded_at = now() WHERE booking_id = $1 AND status = 'pending'",
      [bookingId],
    );
    await client.query(
      `UPDATE extra_requests SET status = 'cancelled', decided_at = now()
       WHERE booking_id = $1 AND status IN ('pending', 'awaiting_payment')`,
      [bookingId],
    );
    const heldExtras = await client.query<{ payment_intent_id: string }>(
      `SELECT payment_intent_id FROM extra_requests
       WHERE booking_id = $1 AND payment_intent_id IS NOT NULL AND payment_status IN ('pending', 'held', 'failed')`,
      [bookingId],
    );

    const when = bookingWhen(booking, deps.config.timezone);
    if (by !== 'customer') {
      const text = options.customerNote
        ? messages.bookingCancelledWithNote(booking.service_name, when, options.customerNote)
        : messages.bookingCancelled(booking.service_name, when);
      await enqueue(client, booking.customer_id, 'booking_cancelled', text);
    }
    if (booking.pro_id && !late) {
      await enqueue(client, booking.pro_id, 'booking_cancelled', messages.bookingCancelledForPro(booking.service_name, when));
    }

    const result: { intentId: string; table: 'bookings' | 'extra_requests' }[] = heldExtras.rows.map((row) => ({
      intentId: row.payment_intent_id,
      table: 'extra_requests',
    }));
    // A late cancellation keeps the job's hold: it is charged below instead of released.
    if (!late && booking.payment_intent_id && ['pending', 'held', 'failed'].includes(booking.payment_status)) {
      result.push({ intentId: booking.payment_intent_id, table: 'bookings' });
    }
    return result;
  });
  deps.log.info({ event: 'booking_cancelled', bookingId, by, late, ...(proVeryLate ? { freeBecauseProLate: true } : {}) });
  await releaseHolds(deps, holds);
  if (late) {
    try {
      await settleLateCancellation(deps, bookingId);
    } catch (error) {
      // The cancellation stands; the settlement worker charges and pays the pro.
      deps.log.error({ event: 'late_cancel_settle_failed', bookingId, err: error });
    }
  }
}

/**
 * Charges a late cancellation's full price and pays the pro their share of the job price, like a
 * finished job. Safe to call again: each step is recorded.
 */
export async function settleLateCancellation(deps: BookingDeps, bookingId: string): Promise<void> {
  const found = await deps.pool.query<{
    pro_id: string;
    customer_id: string;
    payment_intent_id: string;
    payment_status: string;
    price_cents: number;
    fee_cents: number;
    discount_cents: number;
    admin_discount_cents: number;
    pro_share_pct: number;
    service_name: string;
  }>(
    `SELECT pro_id, customer_id, payment_intent_id, payment_status, price_cents, fee_cents, discount_cents, admin_discount_cents,
       pro_share_pct, service_name
     FROM bookings WHERE id = $1 AND status = 'cancelled' AND late_cancel AND pro_id IS NOT NULL AND payment_hold_at IS NULL`,
    [bookingId],
  );
  const booking = found.rows[0];
  if (!booking) {
    return;
  }
  if (booking.payment_status === 'held') {
    // A discount the team added after the hold was placed (D153) is taken off: only the lower amount is captured.
    const { chargeId } = await deps.gateway.capture(
      booking.payment_intent_id,
      booking.admin_discount_cents > 0 ? booking.price_cents + booking.fee_cents - booking.discount_cents : undefined,
    );
    const share = proShareCents(booking.price_cents, booking.pro_share_pct);
    await withTransaction(deps.pool, async (client) => {
      await client.query("UPDATE bookings SET payment_status = 'captured' WHERE id = $1", [bookingId]);
      await client.query(
        `INSERT INTO payouts (booking_id, pro_id, payment_intent_id, charge_id, amount_cents)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (payment_intent_id) DO NOTHING`,
        [bookingId, booking.pro_id, booking.payment_intent_id, chargeId, share],
      );
      await enqueue(
        client,
        booking.customer_id,
        'booking_cancelled',
        // What was held, which is what is taken: a promo code (D139) and credit (D140) are already off it.
        messages.lateCancelCharged(booking.service_name, booking.price_cents + booking.fee_cents - booking.discount_cents),
      );
      await enqueue(client, booking.pro_id, 'booking_cancelled', messages.lateCancelForPro(booking.service_name, share));
    });
  }
  await payPro(deps, bookingId);
}

/**
 * What a customer no-show (D94) costs and pays: the call-out fee plus paid waiting at the door, never more than
 * the money held for the job. The pro gets the whole fee and their share of the waiting time.
 */
export function noShowAmounts(input: { feeCents: number; waitingCents: number; heldCents: number; proSharePct: number }) {
  const chargeCents = Math.min(input.feeCents + input.waitingCents, input.heldCents);
  const proCents = Math.min(input.feeCents + proShareCents(input.waitingCents, input.proSharePct), chargeCents);
  return { chargeCents, proCents };
}

/**
 * Takes the call-out fee of a customer no-show from the held money, releases the rest, and pays the pro (D94).
 * Safe to call again: each step is recorded.
 */
export async function settleNoShow(deps: BookingDeps, bookingId: string): Promise<void> {
  const found = await deps.pool.query<{
    payment_intent_id: string | null;
    payment_status: string;
    pro_id: string;
    price_cents: number;
    fee_cents: number;
    discount_cents: number;
    pro_share_pct: number;
    no_show_fee_cents: number;
    no_show_waiting_cents: number | null;
  }>(
    `SELECT payment_intent_id, payment_status, pro_id, price_cents, fee_cents, discount_cents, pro_share_pct, no_show_fee_cents, no_show_waiting_cents
     FROM bookings WHERE id = $1 AND status = 'cancelled' AND no_show_at IS NOT NULL AND pro_id IS NOT NULL AND payment_hold_at IS NULL`,
    [bookingId],
  );
  const booking = found.rows[0];
  if (!booking) {
    return;
  }
  if (booking.payment_status === 'held' && booking.payment_intent_id) {
    const { chargeCents, proCents } = noShowAmounts({
      feeCents: booking.no_show_fee_cents,
      waitingCents: booking.no_show_waiting_cents ?? 0,
      heldCents: booking.price_cents + booking.fee_cents - booking.discount_cents,
      proSharePct: booking.pro_share_pct,
    });
    if (chargeCents <= 0) {
      // A call-out fee of 0 set in Settings: nothing is taken.
      await releaseHolds(deps, [{ intentId: booking.payment_intent_id, table: 'bookings' }]);
      return;
    }
    const { chargeId } = await deps.gateway.capture(booking.payment_intent_id, chargeCents);
    await withTransaction(deps.pool, async (client) => {
      await client.query("UPDATE bookings SET payment_status = 'captured' WHERE id = $1", [bookingId]);
      await client.query(
        `INSERT INTO payouts (booking_id, pro_id, payment_intent_id, charge_id, amount_cents)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (payment_intent_id) DO NOTHING`,
        [bookingId, booking.pro_id, booking.payment_intent_id, chargeId, proCents],
      );
    });
    deps.log.info({ event: 'no_show_settled', bookingId, chargeCents, proCents });
  }
  await payPro(deps, bookingId);
}

/** Cancels bookings whose payment was never completed, freeing their slot. Returns how many. */
export async function expireUnpaid(deps: BookingDeps): Promise<number> {
  const stale = await deps.pool.query<{ id: string }>(
    `SELECT id FROM bookings
     WHERE status = 'awaiting_payment' AND created_at < now() - make_interval(mins => $1)
     LIMIT 100`,
    [PAYMENT_WINDOW_MINUTES],
  );
  for (const { id } of stale.rows) {
    try {
      await cancelBooking(deps, id, 'system');
    } catch (error) {
      deps.log.error({ event: 'expire_unpaid_failed', bookingId: id, err: error });
    }
  }
  return stale.rows.length;
}

interface Charge {
  intentId: string;
  table: 'bookings' | 'extra_requests';
  shareCents: number;
  /**
   * Less than the hold after a partial refund from a reported issue (D126) or a discount from the team (D153); the rest
   * of the hold is released.
   */
  amountCents?: number;
}

interface JobChargeRow {
  price_cents: number;
  fee_cents: number;
  discount_cents: number;
  admin_discount_cents: number;
  refunded_cents: number;
  pro_share_pct: number;
}

/** What a finished job's hold is charged, and what the pro gets of it. */
export function jobCharge(booking: JobChargeRow): Pick<Charge, 'shareCents' | 'amountCents'> {
  const share = proShareCents(booking.price_cents, booking.pro_share_pct);
  // A partial refund before the charge (D126) and the team's discount (D153) are taken off what is charged.
  const charged = booking.price_cents + booking.fee_cents - booking.discount_cents - booking.refunded_cents;
  // MISK pays a promo code (D139), credit (D140) and the team's discount (D153): never off the pro's share. After a
  // partial refund the pro never gets more than is taken for the job, the team's discount counted as MISK's.
  const shareCents = booking.refunded_cents > 0 ? Math.min(share, charged + booking.admin_discount_cents) : share;
  // Less than the hold: only that much is taken and the rest of the hold released.
  const lower = booking.refunded_cents > 0 || booking.admin_discount_cents > 0;
  return { shareCents, ...(lower ? { amountCents: charged } : {}) };
}

/**
 * Takes the held money of a completed booking (job and approved extra work) and pays the pro's share
 * to their Stripe account. Every step is recorded, so a failed run is finished by the next one.
 */
export async function settleBooking(deps: BookingDeps, bookingId: string): Promise<void> {
  const ready = await deps.pool.query(`SELECT 1 FROM bookings b WHERE b.id = $1 AND ${READY_TO_CHARGE}`, [bookingId]);
  if (!ready.rowCount) {
    return;
  }
  const found = await deps.pool.query<{
    pro_id: string;
    status: string;
    payment_intent_id: string;
    payment_status: string;
    pro_share_pct: number;
    stripe_account_id: string | null;
  }>(
    `SELECT b.pro_id, b.status, b.payment_intent_id, b.payment_status, b.pro_share_pct, p.stripe_account_id
     FROM bookings b JOIN pro_profiles p ON p.user_id = b.pro_id WHERE b.id = $1`,
    [bookingId],
  );
  const booking = found.rows[0];
  if (!booking || booking.status !== 'completed') {
    return;
  }
  const extras = await deps.pool.query<{ payment_intent_id: string; price_cents: number }>(
    `SELECT payment_intent_id, price_cents FROM extra_requests
     WHERE booking_id = $1 AND status = 'approved' AND payment_status = 'held'`,
    [bookingId],
  );
  const toCapture: Charge[] = [];
  if (booking.payment_status === 'held') {
    // The job's amounts are read again under the booking's lock just before the charge (below).
    toCapture.push({ intentId: booking.payment_intent_id, table: 'bookings', shareCents: 0 });
  }
  for (const extra of extras.rows) {
    toCapture.push({
      intentId: extra.payment_intent_id,
      table: 'extra_requests',
      shareCents: proShareCents(extra.price_cents, booking.pro_share_pct),
    });
  }

  for (const toTake of toCapture) {
    await withTransaction(deps.pool, async (client) => {
      let charge = toTake;
      if (charge.table === 'bookings') {
        // Locked while it is charged, so a discount (D153) or a refund added meanwhile waits and then finds the money
        // taken (and refunds), instead of the charge taking an amount read before it.
        const fresh = await client.query<JobChargeRow>(
          `SELECT price_cents, fee_cents, discount_cents, admin_discount_cents, refunded_cents, pro_share_pct FROM bookings
           WHERE id = $1 AND payment_intent_id = $2 AND payment_status = 'held' FOR UPDATE`,
          [bookingId, charge.intentId],
        );
        if (!fresh.rows[0]) return;
        charge = { intentId: charge.intentId, table: 'bookings', ...jobCharge(fresh.rows[0]) };
      }
      const { chargeId } = await deps.gateway.capture(charge.intentId, charge.amountCents);
      await client.query(`UPDATE ${charge.table} SET payment_status = 'captured' WHERE payment_intent_id = $1`, [charge.intentId]);
      await client.query(
        `INSERT INTO payouts (booking_id, pro_id, payment_intent_id, charge_id, amount_cents)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (payment_intent_id) DO NOTHING`,
        [bookingId, booking.pro_id, charge.intentId, chargeId, charge.shareCents],
      );
      // A friend's first charged booking earns the customer who invited them their credit (D140).
      if (charge.table === 'bookings') await rewardReferral(client, bookingId);
    });
  }

  // Waiting time the customer's card refused is paid to the pro by MISK (D94).
  await deps.pool.query(
    `INSERT INTO payouts (booking_id, pro_id, payment_intent_id, charge_id, amount_cents)
     SELECT e.booking_id, $2, 'misk-waiting-' || e.id, NULL, floor(e.price_cents * $3::numeric / 100)::int
     FROM extra_requests e
     WHERE e.booking_id = $1 AND e.kind = 'waiting' AND e.status = 'approved' AND e.funded_by = 'misk'
     ON CONFLICT (payment_intent_id) DO NOTHING`,
    [bookingId, booking.pro_id, booking.pro_share_pct],
  );

  await payPro(deps, bookingId);
}

/**
 * Sends the pro every payout of a booking that is still owed (job, extra work, tip, late cancellation),
 * and tells them when it reaches their bank. Failed transfers are retried by the settlement worker.
 */
export async function payPro(deps: BookingDeps, bookingId: string): Promise<void> {
  const found = await deps.pool.query<{
    pro_id: string;
    stripe_account_id: string | null;
    service_name: string;
    interval: PayoutInterval;
    on_hold: boolean;
  }>(
    `SELECT b.pro_id, p.stripe_account_id, b.service_name, (SELECT payout_interval FROM settings) AS interval,
       b.payment_hold_at IS NOT NULL AS on_hold
     FROM bookings b JOIN pro_profiles p ON p.user_id = b.pro_id WHERE b.id = $1`,
    [bookingId],
  );
  const booking = found.rows[0];
  if (!booking) {
    return;
  }
  // The team holds the payouts of a booking while it looks into a reported issue (D126); releasing pays them.
  if (booking.on_hold) {
    deps.log.info({ event: 'payout_on_hold', bookingId });
    return;
  }
  if (!booking.stripe_account_id) {
    deps.log.error({ event: 'payout_blocked', bookingId, reason: 'pro_has_no_payout_account' });
    return;
  }
  const pending = await deps.pool.query<{ id: string; charge_id: string | null; amount_cents: number }>(
    `SELECT id, charge_id, amount_cents FROM payouts WHERE booking_id = $1 AND status IN ('pending', 'failed')`,
    [bookingId],
  );
  for (const payout of pending.rows) {
    try {
      const { transferId } = await deps.gateway.transfer({
        accountId: booking.stripe_account_id,
        amountCents: payout.amount_cents,
        // A payout MISK funds itself (D94) has no charge and is paid from MISK's balance.
        ...(payout.charge_id ? { sourceChargeId: payout.charge_id } : {}),
        transferGroup: `booking-${bookingId}`,
        idempotencyKey: `payout-${payout.id}`,
      });
      await withTransaction(deps.pool, async (client) => {
        await client.query("UPDATE payouts SET status = 'sent', transfer_id = $2, error = NULL, updated_at = now() WHERE id = $1", [
          payout.id,
          transferId,
        ]);
        const bankDay = calendarDay(nextPayoutDate(booking.interval, marketToday(deps.config.timezone)));
        await enqueue(client, booking.pro_id, 'payout_sent', messages.payoutSent(payout.amount_cents, booking.service_name, bankDay));
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log.error({ event: 'payout_failed', bookingId, payoutId: payout.id, error: message });
      await deps.pool.query("UPDATE payouts SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [
        payout.id,
        message.slice(0, 500),
      ]);
    }
  }
}

/** Charges completed bookings once their 24 hours have passed without an open problem, and pays the pros. */
export async function settleTick(deps: BookingDeps): Promise<number> {
  const due = await deps.pool.query<{ id: string }>(
    `SELECT b.id FROM bookings b
     WHERE b.status = 'completed' AND ${READY_TO_CHARGE} AND (
       b.payment_status = 'held'
       OR EXISTS (SELECT 1 FROM extra_requests e WHERE e.booking_id = b.id AND e.status = 'approved' AND e.payment_status = 'held')
       OR EXISTS (SELECT 1 FROM extra_requests e WHERE e.booking_id = b.id AND e.kind = 'waiting' AND e.status = 'approved'
                  AND e.funded_by = 'misk' AND NOT EXISTS (SELECT 1 FROM payouts p WHERE p.payment_intent_id = 'misk-waiting-' || e.id))
       OR EXISTS (SELECT 1 FROM payouts p WHERE p.booking_id = b.id AND p.status IN ('pending', 'failed')
                  AND p.updated_at < now() - interval '10 minutes')
     )
     LIMIT 50`,
  );
  for (const { id } of due.rows) {
    try {
      await settleBooking(deps, id);
    } catch (error) {
      deps.log.error({ event: 'settle_failed', bookingId: id, err: error });
    }
  }
  const lateCancels = await deps.pool.query<{ id: string }>(
    `SELECT b.id FROM bookings b
     WHERE b.status = 'cancelled' AND b.late_cancel AND b.payment_hold_at IS NULL AND (
       b.payment_status = 'held'
       OR EXISTS (SELECT 1 FROM payouts p WHERE p.booking_id = b.id AND p.status IN ('pending', 'failed')
                  AND p.updated_at < now() - interval '10 minutes'))
     LIMIT 50`,
  );
  for (const { id } of lateCancels.rows) {
    try {
      await settleLateCancellation(deps, id);
    } catch (error) {
      deps.log.error({ event: 'late_cancel_settle_failed', bookingId: id, err: error });
    }
  }
  // Customer no-shows (D94): the call-out fee is taken and the pro paid.
  const noShows = await deps.pool.query<{ id: string }>(
    `SELECT b.id FROM bookings b
     WHERE b.status = 'cancelled' AND b.no_show_at IS NOT NULL AND b.payment_hold_at IS NULL AND (
       b.payment_status = 'held'
       OR EXISTS (SELECT 1 FROM payouts p WHERE p.booking_id = b.id AND p.status IN ('pending', 'failed')
                  AND p.updated_at < now() - interval '10 minutes'))
     LIMIT 50`,
  );
  for (const { id } of noShows.rows) {
    try {
      await settleNoShow(deps, id);
    } catch (error) {
      deps.log.error({ event: 'no_show_settle_failed', bookingId: id, err: error });
    }
  }
  return due.rows.length + lateCancels.rows.length + noShows.rows.length;
}

/** A card reservation is renewed once it is this old: they last about seven days (D74). */
export const HOLD_RENEW_AFTER_HOURS = 6 * 24;

/**
 * Renews the card reservation of bookings whose reservation would run out before the money is taken (24 h
 * after the job): the same amount is reserved again on the same card and the old reservation released. A
 * renewal the bank refuses is tried again after a day, and the customer is told. Returns how many were renewed.
 */
export async function renewHoldsTick(deps: BookingDeps): Promise<number> {
  const due = await deps.pool.query<{
    id: string;
    payment_intent_id: string;
    amount: number;
    customer_id: string;
    customer_ref: string | null;
    service_name: string;
    starts_at: Date;
  }>(
    `SELECT b.id, b.payment_intent_id, b.price_cents - b.discount_cents + CASE WHEN b.late_cancel THEN 0 ELSE b.fee_cents END AS amount,
       b.customer_id, u.stripe_customer_id AS customer_ref, b.service_name, b.starts_at
     FROM bookings b JOIN users u ON u.id = b.customer_id
     WHERE b.payment_status = 'held' AND b.payment_intent_id IS NOT NULL
       AND b.status IN ('searching', 'unassigned', 'accepted', 'on_the_way', 'working', 'completed')
       AND b.hold_placed_at < now() - make_interval(hours => $1)
       AND (b.hold_renew_failed_at IS NULL OR b.hold_renew_failed_at < now() - interval '1 day')
     ORDER BY b.hold_placed_at LIMIT 50`,
    [HOLD_RENEW_AFTER_HOURS],
  );
  let renewed = 0;
  for (const booking of due.rows) {
    if (!booking.customer_ref) continue;
    try {
      const hold = await deps.gateway.renewHold({
        fromIntentId: booking.payment_intent_id,
        customerRef: booking.customer_ref,
        amountCents: booking.amount,
        description: `MISK ${booking.service_name}`.slice(0, 200),
        idempotencyKey: `renew-${booking.payment_intent_id}`,
        metadata: { bookingId: booking.id },
      });
      // Only switch when the booking still uses the old reservation, then release that one.
      const switched = await deps.pool.query(
        `UPDATE bookings SET payment_intent_id = $2, hold_placed_at = now(), hold_renew_failed_at = NULL, updated_at = now()
         WHERE id = $1 AND payment_intent_id = $3 AND payment_status = 'held'`,
        [booking.id, hold.intentId, booking.payment_intent_id],
      );
      if (switched.rowCount) {
        await deps.gateway.release(booking.payment_intent_id);
        renewed += 1;
        deps.log.info({ event: 'hold_renewed', bookingId: booking.id });
      } else {
        await deps.gateway.release(hold.intentId);
      }
    } catch (error) {
      deps.log.warn({ event: 'hold_renew_failed', bookingId: booking.id, err: error });
      await deps.pool.query('UPDATE bookings SET hold_renew_failed_at = now() WHERE id = $1', [booking.id]);
      await enqueue(
        deps.pool,
        booking.customer_id,
        'payment_action_needed',
        messages.holdRenewFailed(booking.service_name, formatSlot(booking.starts_at, deps.config.timezone)),
      );
    }
  }
  return renewed;
}
