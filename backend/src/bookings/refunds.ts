import { ApiError, conflict, notFound } from '../errors.js';
import type { BookingDeps } from './events.js';

export interface RefundResult {
  /** What the customer gets back, in euro cents. */
  amountCents: number;
  /** The whole job and its extra work were given back. */
  full: boolean;
  /** The money had already been taken; otherwise (part of) the hold was released or will be taken less. */
  wasCharged: boolean;
}

interface RefundRow {
  status: string;
  payment_intent_id: string | null;
  payment_status: string;
  job_cents: number;
  refunded_cents: number;
  discount_cents: number;
  extras_cents: number;
}

/**
 * Gives a finished job's money back (moved here from the Bookings routes for D126, so Bookings and Support share it).
 * Without `amountCents`, or with all of what is left, it is the full refund it always was: held money is released,
 * taken money is refunded and the pro's payouts reversed, extra work included; tips stay with the pro.
 * A smaller amount is a partial refund of the job's own payment: taken money is refunded in part and the pro keeps
 * their payout; held money is taken that much less when it is charged. The amount is claimed in the database before
 * the payment provider is called, so two refunds can never give back more than was paid.
 */
export async function refundBooking(
  deps: Pick<BookingDeps, 'pool' | 'gateway' | 'log'>,
  bookingId: string,
  amountCents?: number,
): Promise<RefundResult> {
  const { pool, gateway } = deps;
  const found = await pool.query<RefundRow>(
    // What the customer paid for the job: a promo code (D139) and credit (D140) were never taken, so never given back.
    `SELECT b.status, b.payment_intent_id, b.payment_status, (b.price_cents + b.fee_cents - b.discount_cents)::int AS job_cents, b.refunded_cents,
       b.discount_cents,
       COALESCE((SELECT sum(e.price_cents) FROM extra_requests e
         WHERE e.booking_id = b.id AND e.payment_status IN ('held', 'captured')), 0)::int AS extras_cents
     FROM bookings b WHERE b.id = $1`,
    [bookingId],
  );
  const booking = found.rows[0];
  if (!booking) {
    throw notFound();
  }
  const intentId = booking.payment_intent_id;
  if (booking.status !== 'completed' || !intentId || !['held', 'captured'].includes(booking.payment_status)) {
    throw conflict('not_refundable');
  }
  const jobLeft = booking.job_cents - booking.refunded_cents;
  const fullCents = booking.refunded_cents === 0 ? jobLeft + booking.extras_cents : jobLeft;
  const wasCharged = booking.payment_status === 'captured';
  if (amountCents === undefined || (booking.refunded_cents === 0 && amountCents === fullCents)) {
    await refundInFull(deps, bookingId, intentId, booking.payment_status);
    return { amountCents: fullCents, full: true, wasCharged };
  }
  if (amountCents < 1 || amountCents > jobLeft) {
    throw conflict('refund_too_large');
  }
  // Claimed first: a second refund, a discount from the team (D153) or a change of the payment meanwhile finds nothing to
  // claim, so the amounts read above still hold.
  const claimed = await pool.query(
    `UPDATE bookings SET refunded_cents = refunded_cents + $2, updated_at = now()
     WHERE id = $1 AND payment_status = $3 AND refunded_cents = $4 AND discount_cents = $5`,
    [bookingId, amountCents, booking.payment_status, booking.refunded_cents, booking.discount_cents],
  );
  if (!claimed.rowCount) {
    throw conflict('not_refundable');
  }
  const rest = jobLeft - amountCents;
  try {
    if (wasCharged) {
      // The key names this claim: what was refunded before it and how much, so a retry never refunds twice.
      await gateway.refund(intentId, { amountCents, idempotencyKey: `refund-${intentId}-${booking.refunded_cents}-${amountCents}` });
      if (rest === 0) {
        await pool.query("UPDATE bookings SET payment_status = 'refunded', updated_at = now() WHERE id = $1", [bookingId]);
      }
    } else if (rest === 0) {
      // Nothing of the job is left to take: the hold is released at once instead of being charged later.
      const released = await pool.query(
        "UPDATE bookings SET payment_status = 'released', updated_at = now() WHERE id = $1 AND payment_status = 'held'",
        [bookingId],
      );
      if (released.rowCount) await gateway.release(intentId);
    }
  } catch (error) {
    // The provider gave nothing back: the claim is taken back, so the amount can be refunded again.
    await pool.query('UPDATE bookings SET refunded_cents = refunded_cents - $2, updated_at = now() WHERE id = $1', [
      bookingId,
      amountCents,
    ]);
    deps.log.error({ event: 'refund_failed', bookingId, err: error });
    throw new ApiError(502, 'payment_unavailable');
  }
  return { amountCents, full: false, wasCharged };
}

/** The full refund: everything of the job and its extra work, held or taken. */
async function refundInFull(
  deps: Pick<BookingDeps, 'pool' | 'gateway' | 'log'>,
  bookingId: string,
  intentId: string,
  paymentStatus: string,
) {
  const { pool, gateway } = deps;
  try {
    if (paymentStatus === 'held') {
      // Claim the hold first so the 24-hour charge cannot take it at the same time.
      const claimed = await pool.query(
        `UPDATE bookings SET payment_status = 'released', refunded_cents = price_cents + fee_cents - discount_cents, updated_at = now()
         WHERE id = $1 AND payment_status = 'held'`,
        [bookingId],
      );
      if (!claimed.rowCount) {
        throw conflict('not_refundable');
      }
      await gateway.release(intentId);
    } else {
      const transfers = await pool.query<{ transfer_id: string }>(
        // Tips stay with the pro: a refund gives back what the job cost, not what the customer gave.
        `SELECT transfer_id FROM payouts WHERE booking_id = $1 AND status = 'sent' AND transfer_id IS NOT NULL
           AND payment_intent_id NOT IN (SELECT payment_intent_id FROM tips WHERE booking_id = $1 AND payment_intent_id IS NOT NULL)`,
        [bookingId],
      );
      for (const { transfer_id } of transfers.rows) {
        await gateway.reverseTransfer(transfer_id);
        await pool.query("UPDATE payouts SET status = 'reversed', updated_at = now() WHERE transfer_id = $1", [transfer_id]);
      }
      // Payouts not sent yet must never be sent now.
      await pool.query(
        `UPDATE payouts SET status = 'reversed', updated_at = now() WHERE booking_id = $1 AND status IN ('pending', 'failed')
           AND payment_intent_id NOT IN (SELECT payment_intent_id FROM tips WHERE booking_id = $1 AND payment_intent_id IS NOT NULL)`,
        [bookingId],
      );
      await gateway.refund(intentId);
      await pool.query(
        "UPDATE bookings SET payment_status = 'refunded', refunded_cents = price_cents + fee_cents - discount_cents, updated_at = now() WHERE id = $1",
        [bookingId],
      );
    }
    const extras = await pool.query<{ payment_intent_id: string; payment_status: string }>(
      "SELECT payment_intent_id, payment_status FROM extra_requests WHERE booking_id = $1 AND payment_status IN ('held', 'captured')",
      [bookingId],
    );
    for (const extra of extras.rows) {
      if (extra.payment_status === 'held') {
        await gateway.release(extra.payment_intent_id);
        await pool.query("UPDATE extra_requests SET payment_status = 'released' WHERE payment_intent_id = $1", [extra.payment_intent_id]);
      } else {
        await gateway.refund(extra.payment_intent_id);
        await pool.query("UPDATE extra_requests SET payment_status = 'refunded' WHERE payment_intent_id = $1", [extra.payment_intent_id]);
      }
    }
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    deps.log.error({ event: 'refund_failed', bookingId, err: error });
    throw new ApiError(502, 'payment_unavailable');
  }
}
