import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import { PAYMENT_CHOICES, type PaymentChoice } from '../bookings/customer-routes.js';
import type { BookingDeps } from '../bookings/events.js';
import { PAYMENT_WINDOW_MINUTES } from '../bookings/lifecycle.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction, type Queryable } from '../db.js';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { messages } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { logActivity } from '../settings/activity.js';
import { adminPromos, generateGiftCode, GIFT_CODE_TRIES, MAX_GIFT_CENTS, MAX_GIFT_YEARS, MIN_GIFT_CENTS, spentSql } from './promo-codes.js';

/**
 * Customers buy gift cards in the app (D142). The card is a gift card promo code (D141), made turned off together with
 * its purchase, and turned on only once the payment is confirmed: at once for a saved card, otherwise by the payment
 * provider's webhook after the browser confirmed it. The money is taken straight away (held, then captured), and is
 * prepaid money, not job revenue: the Overview's revenue only counts bookings. A purchase not paid within 30 minutes
 * expires and its code never turns on.
 */

/** Purchases waiting for their payment one customer may have at once, so nobody fills the system with unpaid cards. */
export const MAX_PENDING_PURCHASES = 5;
/** Purchases one customer may start in 24 hours, so a stolen card cannot be tried over and over. */
export const MAX_PURCHASES_PER_DAY = 10;
export const MAX_RECIPIENT_LENGTH = 40;
export const MAX_MESSAGE_LENGTH = 200;
/** Where the buyer finds their cards. */
export const GIFT_CARDS_LINK = '/profile/gift-cards';

/** Control characters other than a line break, which a plain-text name or note never needs. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000B-\u001F\u007F]/;

/**
 * A name or note the buyer typed, trimmed; null when left empty. Plain text only: a control character, a line break in
 * a name, or more than `max` characters is refused.
 */
export function cleanText(input: string | undefined, max: number, lineBreaks: boolean): string | null {
  if (input === undefined) return null;
  const text = input.trim();
  if (text === '') return null;
  if ([...text].length > max || CONTROL_CHARACTERS.test(text) || (!lineBreaks && text.includes('\n'))) {
    throw badRequest('gift_card_text_invalid');
  }
  return text;
}

/**
 * What the buyer sees of a card: 'pending' while the payment is under way, 'unpaid' when it never was (the card does
 * not exist), then 'unused', 'partly_used' (something is left, D144), 'used' (nothing is left), 'expired' (its last
 * day passed), 'off' (the team turned it off) or 'refunded'.
 */
export type GiftCardStatus = 'pending' | 'unpaid' | 'unused' | 'partly_used' | 'used' | 'expired' | 'off' | 'refunded';

interface PurchaseRow {
  id: string;
  code: string;
  categoryId: string;
  categoryName: string;
  amountCents: number;
  recipientName: string | null;
  message: string | null;
  purchaseStatus: 'pending' | 'failed' | 'paid' | 'expired' | 'refunded';
  expiresOn: string;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  active: boolean;
  expired: boolean;
  /** What bookings took off the card (D144). */
  spentCents: number;
}

function statusOf(row: PurchaseRow): GiftCardStatus {
  if (row.purchaseStatus === 'pending' || row.purchaseStatus === 'failed') return 'pending';
  if (row.purchaseStatus === 'expired') return 'unpaid';
  if (row.purchaseStatus === 'refunded') return 'refunded';
  if (row.spentCents >= row.amountCents) return 'used';
  if (row.expired) return 'expired';
  if (!row.active) return 'off';
  return row.spentCents > 0 ? 'partly_used' : 'unused';
}

/** A purchase as the buyer sees it; the code only once it is paid, as before that it is not a card. */
function view(row: PurchaseRow) {
  const paid = row.purchaseStatus === 'paid' || row.purchaseStatus === 'refunded';
  return {
    id: row.id,
    code: paid ? row.code : null,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    amountCents: row.amountCents,
    // What is left on the card for bookings (D144); nothing once it was refunded.
    balanceCents: paid && row.purchaseStatus !== 'refunded' ? Math.max(0, row.amountCents - row.spentCents) : 0,
    recipientName: row.recipientName,
    message: row.message,
    status: statusOf(row),
    // The refused try of a payment that can still be finished, so the page can say so.
    paymentFailed: row.purchaseStatus === 'failed',
    expiresOn: paid ? row.expiresOn : null,
    createdAt: row.createdAt,
    paidAt: row.paidAt,
  };
}

/** The buyer's purchases, newest first; one id only with `id`. Purchases never paid are left out of the list. */
async function purchasesOf(db: Queryable, buyerId: string, timezone: string, id?: string): Promise<PurchaseRow[]> {
  const rows = await db.query<PurchaseRow>(
    `SELECT g.id, p.code, g.category_id AS "categoryId", c.name AS "categoryName", g.amount_cents AS "amountCents",
       g.recipient_name AS "recipientName", g.message, g.status AS "purchaseStatus",
       to_char(p.expires_on, 'YYYY-MM-DD') AS "expiresOn", g.created_at AS "createdAt", g.paid_at AS "paidAt",
       g.refunded_at AS "refundedAt", p.active, p.expires_on < (now() AT TIME ZONE $2)::date AS expired,
       ${spentSql('p.id')} AS "spentCents"
     FROM gift_card_purchases g JOIN promo_codes p ON p.id = g.promo_code_id JOIN categories c ON c.id = g.category_id
     WHERE g.buyer_id = $1 AND ${id ? 'g.id = $3' : "g.status <> 'expired'"}
     ORDER BY g.created_at DESC
     LIMIT 100`,
    id ? [buyerId, timezone, id] : [buyerId, timezone],
  );
  return rows.rows;
}

/**
 * The payment of a gift card is in place (webhook or instant): the money is taken and the card turned on, once. The
 * purchase stays locked while the provider takes the money, so a second confirmation (the webhook after the instant
 * answer) or the 30-minute expiry waits and then finds it paid. A payment confirmed after its purchase expired is
 * released, never taken. Returns false when the payment is not a gift card's, so the caller can try bookings.
 */
export async function confirmGiftCardPayment(deps: BookingDeps, intentId: string): Promise<boolean> {
  const outcome = await withTransaction(deps.pool, async (client) => {
    const found = await client.query<{
      id: string;
      status: string;
      buyer_id: string;
      promo_code_id: string;
      amount_cents: number;
      code: string;
      trade: string;
    }>(
      `SELECT g.id, g.status, g.buyer_id, g.promo_code_id, g.amount_cents, p.code, c.name AS trade
       FROM gift_card_purchases g JOIN promo_codes p ON p.id = g.promo_code_id JOIN categories c ON c.id = g.category_id
       WHERE g.payment_intent_id = $1 FOR UPDATE OF g`,
      [intentId],
    );
    const purchase = found.rows[0];
    if (!purchase) return null;
    if (purchase.status === 'expired') return { purchaseId: purchase.id, result: 'late' as const };
    if (purchase.status !== 'pending' && purchase.status !== 'failed') return { purchaseId: purchase.id, result: 'done' as const };
    // Taken in full now; the provider's idempotency key makes a retry after a lost answer take it once.
    const { chargeId } = await deps.gateway.capture(intentId);
    await client.query(`UPDATE gift_card_purchases SET status = 'paid', paid_at = now(), charge_id = $2 WHERE id = $1`, [
      purchase.id,
      chargeId,
    ]);
    // Three years from the day it is paid, in the market's time zone.
    await client.query(
      `UPDATE promo_codes SET active = true, updated_at = now(),
         expires_on = ((now() AT TIME ZONE $2)::date + make_interval(years => $3))::date
       WHERE id = $1`,
      [purchase.promo_code_id, deps.config.timezone, MAX_GIFT_YEARS],
    );
    await enqueue(client, purchase.buyer_id, 'account', messages.giftCardReady(purchase.code, purchase.trade, purchase.amount_cents), {
      channels: { push: true, sms: false, email: false },
      link: GIFT_CARDS_LINK,
    });
    return { purchaseId: purchase.id, result: 'paid' as const };
  });
  if (!outcome) return false;
  if (outcome.result === 'paid') {
    deps.log.info({ event: 'gift_card_paid', purchaseId: outcome.purchaseId });
  } else if (outcome.result === 'late') {
    deps.log.warn({ event: 'gift_card_paid_after_expiry', purchaseId: outcome.purchaseId });
    await releaseQuietly(deps, intentId);
  }
  return true;
}

/** The card was refused. The buyer may try again until the 30 minutes are over. False when it is not a gift card's. */
export async function markGiftCardPaymentFailed(deps: BookingDeps, intentId: string): Promise<boolean> {
  const updated = await deps.pool.query<{ id: string }>(
    `UPDATE gift_card_purchases SET status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END
     WHERE payment_intent_id = $1 RETURNING id`,
    [intentId],
  );
  const row = updated.rows[0];
  if (row) deps.log.info({ event: 'gift_card_payment_failed', purchaseId: row.id });
  return Boolean(row);
}

/** Releases a hold; one that fails lapses by itself within seven days, and is logged. */
async function releaseQuietly(deps: BookingDeps, intentId: string): Promise<void> {
  try {
    await deps.gateway.release(intentId);
  } catch (error) {
    deps.log.error({ event: 'gift_card_release_failed', intentId, err: error });
  }
}

/**
 * Purchases not paid within 30 minutes expire: their code never turns on and any hold is released. One being
 * confirmed right now is locked and skipped; the next run finds it paid.
 */
export async function expireUnpaidGiftCards(deps: BookingDeps): Promise<number> {
  const expired = await deps.pool.query<{ id: string; payment_intent_id: string | null }>(
    `UPDATE gift_card_purchases SET status = 'expired', expired_at = now()
     WHERE id IN (
       SELECT id FROM gift_card_purchases
       WHERE status IN ('pending', 'failed') AND created_at < now() - make_interval(mins => $1)
       ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED)
     RETURNING id, payment_intent_id`,
    [PAYMENT_WINDOW_MINUTES],
  );
  for (const row of expired.rows) {
    deps.log.info({ event: 'gift_card_expired_unpaid', purchaseId: row.id });
    if (row.payment_intent_id) await releaseQuietly(deps, row.payment_intent_id);
  }
  return expired.rows.length;
}

interface BuyBody {
  categoryId: string;
  amountCents: number;
  recipientName?: string;
  message?: string;
  paymentMethod?: { type: PaymentChoice; cardId?: string };
}

const paymentUnavailable = () => new ApiError(502, 'payment_unavailable');

export async function giftCardRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards, gateway } = ctx;
  const timezone = ctx.config.timezone;
  const deps = (): BookingDeps => ({ pool, gateway, config: ctx.config, log: app.log });

  /** Gift cards are bought by customers (a pro booking for themselves has none, like Invite friends). */
  function buyerOf(request: Parameters<typeof currentUser>[0]) {
    const user = currentUser(request);
    if (user.role !== 'customer') throw forbidden('gift_cards_customers_only');
    return user;
  }

  async function onePurchase(buyerId: string, id: string): Promise<PurchaseRow> {
    const [row] = await purchasesOf(pool, buyerId, timezone, id);
    // Someone else's purchase answers like one that does not exist.
    if (!row) throw notFound('gift_card_not_found');
    return row;
  }

  // Profile, Gift cards: the cards this customer bought, newest first, and the amounts a card may have.
  app.get('/gift-cards', { preHandler: guards.customer }, async (request) => {
    const buyer = buyerOf(request);
    const rows = await purchasesOf(pool, buyer.id, timezone);
    return { giftCards: rows.map(view), minCents: MIN_GIFT_CENTS, maxCents: MAX_GIFT_CENTS };
  });

  app.get<{ Params: { id: string } }>(
    '/gift-cards/:id',
    { preHandler: guards.customer, schema: { params: uuidParams } },
    async (request) => {
      const buyer = buyerOf(request);
      return { giftCard: view(await onePurchase(buyer.id, request.params.id)) };
    },
  );

  // A receipt for a paid card: what, when, how much, and the card or wallet it was paid with.
  app.get<{ Params: { id: string } }>(
    '/gift-cards/:id/receipt',
    { preHandler: guards.customer, schema: { params: uuidParams } },
    async (request) => {
      const buyer = buyerOf(request);
      const row = await onePurchase(buyer.id, request.params.id);
      if (row.purchaseStatus !== 'paid' && row.purchaseStatus !== 'refunded') throw conflict('gift_card_not_paid');
      const stored = onlyRow(
        await pool.query<{ intent: string | null; brand: string | null; last4: string | null; wallet: string | null }>(
          `SELECT payment_intent_id AS intent, payment_method_brand AS brand, payment_method_last4 AS last4,
             payment_method_wallet AS wallet
           FROM gift_card_purchases WHERE id = $1`,
          [row.id],
        ),
      );
      let method = stored.brand ? { brand: stored.brand, last4: stored.last4, wallet: stored.wallet } : null;
      if (!method && stored.intent) {
        try {
          method = await gateway.paymentMethodOf(stored.intent);
          if (method) {
            // Kept, so the provider is asked once.
            await pool.query(
              `UPDATE gift_card_purchases SET payment_method_brand = $2, payment_method_last4 = $3, payment_method_wallet = $4
               WHERE id = $1`,
              [row.id, method.brand, method.last4, method.wallet],
            );
          }
        } catch (error) {
          // The receipt still shows everything else.
          request.log.error({ event: 'gift_card_method_lookup_failed', purchaseId: row.id, err: error });
        }
      }
      return {
        receipt: {
          id: row.id,
          code: row.code,
          categoryName: row.categoryName,
          amountCents: row.amountCents,
          recipientName: row.recipientName,
          paidAt: row.paidAt,
          refundedAt: row.refundedAt,
          paymentMethod: method,
        },
      };
    },
  );

  // Buying a card: the purchase and its turned-off code are made together, then the payment starts.
  app.post<{ Body: BuyBody }>(
    '/gift-cards',
    {
      preHandler: guards.customer,
      schema: {
        body: {
          type: 'object',
          required: ['categoryId', 'amountCents'],
          additionalProperties: false,
          properties: {
            categoryId: { type: 'string', format: 'uuid' },
            // The bounds are checked below, so the answer can say what they are.
            amountCents: { type: 'integer' },
            recipientName: { type: 'string', maxLength: 200 },
            message: { type: 'string', maxLength: 1000 },
            paymentMethod: {
              type: 'object',
              required: ['type'],
              additionalProperties: false,
              properties: {
                type: { type: 'string', enum: PAYMENT_CHOICES },
                cardId: { type: 'string', minLength: 1, maxLength: 255 },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const buyer = buyerOf(request);
      const body = request.body;
      if (body.amountCents < MIN_GIFT_CENTS || body.amountCents > MAX_GIFT_CENTS) throw badRequest('gift_card_amount_invalid');
      const recipientName = cleanText(body.recipientName, MAX_RECIPIENT_LENGTH, false);
      const note = cleanText(body.message, MAX_MESSAGE_LENGTH, true);
      const trade = await pool.query<{ name: string }>('SELECT name FROM categories WHERE id = $1 AND active', [body.categoryId]);
      const tradeName = trade.rows[0]?.name;
      if (!tradeName) throw notFound('category_not_found');

      // A saved card must be one of this customer's cards, as on Review & pay (D73).
      const choice: PaymentChoice = body.paymentMethod?.type ?? 'new_card';
      const cardId = choice === 'card' ? (body.paymentMethod?.cardId ?? null) : null;
      if (choice === 'card') {
        if (!cardId) throw badRequest('card_not_found');
        const owner = await pool.query<{ ref: string | null }>('SELECT stripe_customer_id AS ref FROM users WHERE id = $1', [buyer.id]);
        const ref = owner.rows[0]?.ref ?? null;
        let cards: { id: string }[] = [];
        try {
          cards = ref ? await gateway.listCards(ref) : [];
        } catch (error) {
          request.log.error({ event: 'card_list_failed', err: error });
          throw paymentUnavailable();
        }
        if (!cards.some((card) => card.id === cardId)) throw badRequest('card_not_found');
      }

      const created = await withTransaction(pool, async (client) => {
        // The buyer is locked, so two purchases at once cannot both slip under the limits.
        await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [buyer.id]);
        const counts = onlyRow(
          await client.query<{ waiting: number; today: number }>(
            `SELECT count(*) FILTER (WHERE status IN ('pending', 'failed'))::int AS waiting,
               count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS today
             FROM gift_card_purchases WHERE buyer_id = $1`,
            [buyer.id],
          ),
        );
        if (counts.waiting >= MAX_PENDING_PURCHASES) throw new ApiError(429, 'gift_card_pending_limit');
        if (counts.today >= MAX_PURCHASES_PER_DAY) throw new ApiError(429, 'gift_card_daily_limit');
        // Turned off until paid; the last day is set again when it is paid.
        let code: { id: string; code: string } | undefined;
        for (let attempt = 0; attempt < GIFT_CODE_TRIES && !code; attempt += 1) {
          const candidate = generateGiftCode();
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO promo_codes (code, kind, discount_kind, discount_value, expires_on, usage_limit, category_id, active)
             VALUES ($1, 'gift_card', 'amount', $2, ((now() AT TIME ZONE $3)::date + make_interval(years => $4))::date, 1, $5, false)
             ON CONFLICT (code) DO NOTHING RETURNING id`,
            [candidate, body.amountCents, timezone, MAX_GIFT_YEARS, body.categoryId],
          );
          const row = inserted.rows[0];
          if (row) code = { id: row.id, code: candidate };
        }
        if (!code) throw new Error('No free gift card code after several tries');
        const purchase = await client.query<{ id: string }>(
          `INSERT INTO gift_card_purchases (buyer_id, promo_code_id, category_id, amount_cents, recipient_name, message, payment_choice)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [buyer.id, code.id, body.categoryId, body.amountCents, recipientName, note, choice],
        );
        return { id: onlyRow(purchase).id };
      });

      // The payment provider is called outside the transaction, so a slow provider never holds the buyer's lock.
      let clientSecret: string | null = null;
      let intentId: string | null = null;
      let held = false;
      try {
        const existing = await pool.query<{ stripe_customer_id: string | null }>('SELECT stripe_customer_id FROM users WHERE id = $1', [
          buyer.id,
        ]);
        const customerRef = await gateway.ensureCustomer({ userId: buyer.id, existing: existing.rows[0]?.stripe_customer_id ?? null });
        await pool.query('UPDATE users SET stripe_customer_id = $2 WHERE id = $1 AND stripe_customer_id IS NULL', [buyer.id, customerRef]);
        const hold = await gateway.createHold({
          customerRef,
          amountCents: body.amountCents,
          description: `MISK gift card, ${tradeName}`.slice(0, 200),
          idempotencyKey: `gift-card-${created.id}`,
          metadata: { giftCardPurchaseId: created.id },
          ...(cardId ? { paymentMethodId: cardId } : {}),
        });
        intentId = hold.intentId;
        await pool.query('UPDATE gift_card_purchases SET payment_intent_id = $2 WHERE id = $1', [created.id, hold.intentId]);
        clientSecret = hold.clientSecret;
        held = hold.held;
      } catch (error) {
        request.log.error({ event: 'gift_card_payment_start_failed', purchaseId: created.id, err: error });
        await closeUnpaid(created.id, intentId);
        throw paymentUnavailable();
      }
      if (held && intentId) {
        try {
          await confirmGiftCardPayment(deps(), intentId);
        } catch (error) {
          // Nothing is taken: the hold is let go and the card never turns on.
          request.log.error({ event: 'gift_card_capture_failed', purchaseId: created.id, err: error });
          await closeUnpaid(created.id, intentId);
          throw new ApiError(402, 'gift_card_payment_failed');
        }
      }
      request.log.info({ event: 'gift_card_bought', purchaseId: created.id, buyerId: buyer.id, held });
      return reply.code(201).send({
        giftCard: view(await onePurchase(buyer.id, created.id)),
        payment: clientSecret && !held ? { clientSecret, publishableKey: gateway.publishableKey } : null,
      });
    },
  );

  /** A purchase whose payment could not start or be taken: closed at once, its hold let go. */
  async function closeUnpaid(purchaseId: string, intentId: string | null): Promise<void> {
    await pool.query(
      `UPDATE gift_card_purchases SET status = 'expired', expired_at = now() WHERE id = $1 AND status IN ('pending', 'failed')`,
      [purchaseId],
    );
    if (intentId) await releaseQuietly(deps(), intentId);
  }

  // Settings, Promo codes: the team gives the money of a bought card back while nobody has used it (Admin and Finance,
  // like everything under /admin/settings). The code is turned off in the same transaction.
  app.post<{ Params: { id: string } }>(
    '/admin/settings/promo-codes/:id/refund',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request) => {
      const adminId = currentUser(request).id;
      const refunded = await withTransaction(pool, async (client) => {
        // Both rows are locked: a booking takes the code with its row locked (D139), so none can use it meanwhile.
        const found = await client.query<{
          id: string;
          status: string;
          payment_intent_id: string | null;
          amount_cents: number;
          buyer_id: string;
          code: string;
          trade: string;
        }>(
          `SELECT g.id, g.status, g.payment_intent_id, g.amount_cents, g.buyer_id, p.code, c.name AS trade
           FROM promo_codes p JOIN gift_card_purchases g ON g.promo_code_id = p.id JOIN categories c ON c.id = g.category_id
           WHERE p.id = $1 FOR UPDATE OF p, g`,
          [request.params.id],
        );
        const purchase = found.rows[0];
        // Only a card a customer bought can be refunded; a code the team made answers like an unknown one.
        if (!purchase) throw notFound('promo_not_found');
        if (purchase.status !== 'paid' || !purchase.payment_intent_id) throw conflict('gift_card_not_refundable');
        // What is left on the card goes back; a card with nothing left cannot be refunded (D144).
        const spent = onlyRow(await client.query<{ cents: number }>(`SELECT ${spentSql('$1')} AS cents`, [request.params.id])).cents;
        const refundCents = purchase.amount_cents - spent;
        if (refundCents <= 0) throw conflict('gift_card_used');
        await client.query('UPDATE promo_codes SET active = false, updated_at = now() WHERE id = $1', [request.params.id]);
        await client.query(`UPDATE gift_card_purchases SET status = 'refunded', refunded_at = now(), refunded_by = $2 WHERE id = $1`, [
          purchase.id,
          adminId,
        ]);
        await logActivity(client, {
          adminId,
          area: 'fees',
          action: 'gift_card_refunded',
          details: { code: purchase.code, amount: refundCents, cardAmount: purchase.amount_cents, trade: purchase.trade },
        });
        await enqueue(client, purchase.buyer_id, 'account', messages.giftCardRefunded(purchase.code, refundCents), {
          channels: { push: true, sms: false, email: false },
          link: GIFT_CARDS_LINK,
        });
        // Last, so the money goes back only with every change above; if it fails they are all undone. The key makes
        // a retry after a lost answer refund once.
        try {
          await gateway.refund(purchase.payment_intent_id, {
            amountCents: refundCents,
            idempotencyKey: `gift-card-refund-${purchase.id}`,
          });
        } catch (error) {
          request.log.error({ event: 'gift_card_refund_failed', purchaseId: purchase.id, err: error });
          throw paymentUnavailable();
        }
        return purchase.id;
      });
      request.log.info({ event: 'gift_card_refunded', purchaseId: refunded, adminId });
      const [promo] = await adminPromos(pool, timezone, request.params.id);
      return { promoCode: promo };
    },
  );
}
