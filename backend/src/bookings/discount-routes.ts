import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { messages } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { canHandleMoney } from '../support/issues.js';
import { logAction } from './admin-routes.js';
import {
  DISCOUNT_MAX_AMOUNT_CENTS,
  DISCOUNT_REASON_MAX,
  discountCents,
  discountLimit,
  type DiscountKind,
  type DiscountTarget,
} from './discounts.js';
import { loadBooking } from './views.js';

interface DiscountBody {
  kind: DiscountKind;
  /** Cents for an amount, a whole percentage (1 to 100) of the job price for a percentage. */
  value: number;
  reason: string;
  sendToCustomer?: boolean;
  /** The form's id for one submit: the same id again adds nothing more. */
  requestId?: string;
}

interface LockedBooking {
  status: string;
  paymentStatus: string;
  intentId: string | null;
  priceCents: number;
  feeCents: number;
  discountCents: number;
  refundedCents: number;
  invoiced: boolean;
  customerId: string;
  number: string;
}

/**
 * Add discount in the booking panel (D153), for the roles that move money (Admin, Operations, Finance, as refunds in
 * Support, D126). The booking is locked while the discount is checked, recorded and, when the money was already taken,
 * refunded, so two discounts, a refund, the charge or an invoice can never act on the same amounts at once. The
 * payment provider's idempotency key names the discount, so a retried call never refunds twice; a repeated submit
 * with the same request id adds nothing.
 */
export async function adminDiscountRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards, gateway } = ctx;

  app.post<{ Params: { id: string }; Body: DiscountBody }>(
    '/admin/bookings/:id/discount',
    {
      preHandler: guards.admin,
      schema: {
        params: uuidParams,
        body: {
          type: 'object',
          required: ['kind', 'value', 'reason'],
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['amount', 'percent'] },
            value: { type: 'integer', minimum: 1, maximum: DISCOUNT_MAX_AMOUNT_CENTS },
            reason: { type: 'string', minLength: 1, maxLength: DISCOUNT_REASON_MAX },
            sendToCustomer: { type: 'boolean' },
            requestId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (request) => {
      const admin = currentUser(request);
      if (!canHandleMoney(admin.adminRole ?? null)) throw forbidden('no_money_access');
      const bookingId = request.params.id;
      const { kind, value } = request.body;
      const reason = request.body.reason.replace(/\0/g, '').trim();
      if (!reason) throw badRequest('reason_required');
      if (kind === 'percent' && value > 100) throw badRequest('promo_percent_invalid');
      const sendToCustomer = request.body.sendToCustomer === true;
      const requestId = request.body.requestId ?? null;

      // Set once the provider gave the money back, so a failure after it is logged loudly instead of lost.
      let refundedToCard = false;
      let outcome: { amountCents: number; appliesTo: DiscountTarget } | null;
      try {
        outcome = await withTransaction(pool, async (client) => {
          const found = await client.query<LockedBooking>(
            `SELECT b.status, b.payment_status AS "paymentStatus", b.payment_intent_id AS "intentId", b.price_cents AS "priceCents",
               b.fee_cents AS "feeCents", b.discount_cents AS "discountCents", b.refunded_cents AS "refundedCents",
               EXISTS (SELECT 1 FROM invoices i WHERE i.booking_id = b.id AND i.kind = 'invoice') AS invoiced,
               b.customer_id AS "customerId", 'B-' || b.number AS number
             FROM bookings b WHERE b.id = $1 FOR UPDATE OF b`,
            [bookingId],
          );
          const booking = found.rows[0];
          if (!booking) throw notFound();
          if (requestId) {
            // Checked under the booking's lock, so the same submit sent twice at once is added once.
            const seen = await client.query<{ bookingId: string }>(
              'SELECT booking_id AS "bookingId" FROM booking_discounts WHERE request_id = $1',
              [requestId],
            );
            if (seen.rows[0]) {
              if (seen.rows[0].bookingId !== bookingId) throw badRequest('validation_failed');
              return null;
            }
          }
          if (booking.invoiced) throw conflict('discount_after_invoice');
          const limit = discountLimit(booking);
          if (!limit || !booking.intentId) throw conflict('not_discountable');
          const amountCents = discountCents(kind, value, booking.priceCents);
          if (amountCents < 1) throw badRequest('validation_failed');
          if (amountCents > limit.maxCents) throw conflict('discount_too_large');

          const inserted = await client.query<{ id: string }>(
            `INSERT INTO booking_discounts (booking_id, admin_id, kind, value, amount_cents, reason, applied_to, told_customer, request_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
            [bookingId, admin.id, kind, value, amountCents, reason, limit.appliesTo, sendToCustomer, requestId],
          );
          const discountId = onlyRow(inserted).id;
          await client.query('UPDATE bookings SET admin_discount_cents = admin_discount_cents + $2, updated_at = now() WHERE id = $1', [
            bookingId,
            amountCents,
          ]);
          await logAction(client, bookingId, admin.id, 'discounted', {
            amountCents,
            kind,
            value,
            reason,
            appliedTo: limit.appliesTo,
            sentToCustomer: sendToCustomer,
          });
          if (limit.appliesTo === 'refund') {
            // Already taken: given back to the card now. The pro keeps their payout; MISK pays the discount.
            try {
              await gateway.refund(booking.intentId, { amountCents, idempotencyKey: `discount-${discountId}` });
            } catch (error) {
              request.log.error({ event: 'discount_refund_failed', bookingId, err: error });
              throw new ApiError(502, 'payment_unavailable');
            }
            refundedToCard = true;
          }
          if (sendToCustomer) {
            await enqueue(
              client,
              booking.customerId,
              'team_message',
              messages.bookingDiscounted(booking.number, amountCents, limit.appliesTo === 'refund'),
              { link: `/bookings/${bookingId}` },
            );
          }
          return { amountCents, appliesTo: limit.appliesTo };
        });
      } catch (error) {
        if (refundedToCard) {
          // The card got the money back but the discount could not be saved: the team must record it by hand.
          request.log.error({ event: 'discount_refund_unrecorded', bookingId, by: admin.id, err: error });
        }
        throw error;
      }
      if (outcome) {
        request.log.info({
          event: 'booking_discounted',
          bookingId,
          by: admin.id,
          amountCents: outcome.amountCents,
          appliedTo: outcome.appliesTo,
          sentToCustomer: sendToCustomer,
        });
      } else {
        request.log.info({ event: 'booking_discount_repeated', bookingId, by: admin.id });
      }
      const booking = await loadBooking(pool, bookingId, 'admin');
      if (!booking) throw notFound();
      return { booking };
    },
  );
}
