import { MIN_CHARGE_CENTS } from '../promo/promo-codes.js';

/**
 * A discount the team adds to a one-off booking (D153): a fixed amount or a percentage of the job price, with a reason.
 *
 * - Like a promo code (D139) it comes off the job price only, never the service fee or extra work, and MISK pays it: the
 *   pro's share stays on the full job price.
 * - While the money is held, the booking is charged that much less ('charge'). Once it was taken, the amount goes back
 *   to the customer's card ('refund'). Either way the booking's price is lower (bookings.admin_discount_cents is part of
 *   discount_cents), so the receipt, a later invoice, the lists and revenue all show the lower price.
 * - At least €0.50 (the payment provider's minimum, as for promo codes) is always left to pay for the job, and the
 *   discounts of a booking together never exceed its job price.
 * - Not for a booking that is cancelled, not paid yet, released or refunded in full, nor once its VAT invoice was issued:
 *   an issued invoice never changes (D146), and only a full refund has a credit note.
 */

/** What one discount's reason may hold. */
export const DISCOUNT_REASON_MAX = 200;
/** The largest fixed discount at once, like a promo code's (€1,000), so a slip of the keyboard cannot give €100,000. */
export const DISCOUNT_MAX_AMOUNT_CENTS = 100_000;

export type DiscountKind = 'amount' | 'percent';
/** How a discount reaches the customer: the held money is charged less, or taken money goes back to the card. */
export type DiscountTarget = 'charge' | 'refund';

export interface DiscountMoney {
  status: string;
  paymentStatus: string;
  priceCents: number;
  feeCents: number;
  /** Everything already off the job price: promo code, credit and the team's discounts. */
  discountCents: number;
  refundedCents: number;
  /** The booking's VAT invoice was issued (D146). */
  invoiced: boolean;
}

export interface DiscountLimit {
  /** The largest discount the booking can take now, in cents; 0 when nothing more can come off. */
  maxCents: number;
  appliesTo: DiscountTarget;
}

/** What a discount takes off: a percentage of the job price rounded to the cent (like a promo code), or the amount. */
export function discountCents(kind: DiscountKind, value: number, priceCents: number): number {
  return kind === 'percent' ? Math.round((priceCents * value) / 100) : value;
}

/** How much more the team can take off a booking now and how it reaches the customer; null when it cannot get one. */
export function discountLimit(booking: DiscountMoney): DiscountLimit | null {
  if (booking.invoiced || booking.status === 'cancelled' || booking.status === 'awaiting_payment') return null;
  const appliesTo: DiscountTarget | null =
    booking.paymentStatus === 'held' ? 'charge' : booking.paymentStatus === 'captured' ? 'refund' : null;
  if (!appliesTo) return null;
  // Off the job price only, and at least the minimum stays paid for the job after earlier refunds.
  const offPrice = booking.priceCents - booking.discountCents;
  const leftToPay = booking.priceCents + booking.feeCents - booking.discountCents - booking.refundedCents - MIN_CHARGE_CENTS;
  return { maxCents: Math.max(0, Math.min(offPrice, leftToPay)), appliesTo };
}
