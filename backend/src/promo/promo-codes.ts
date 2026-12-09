import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import { recordAttempt } from '../auth/sessions.js';
import { packagePrice } from '../catalogue/pricing.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction, type Queryable } from '../db.js';
import { ApiError, badRequest, conflict, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { logActivity } from '../settings/activity.js';

/**
 * Promo codes (D139). The team creates codes with a percentage or a fixed euro discount, a last valid day and a usage
 * limit; customers enter one on Review & pay. The discount comes off the job price only, never the service fee or
 * extra work, and MISK pays it: the pro's share is still worked out from the full job price.
 *
 * A gift card (D141) is a promo code with extra rules: a fixed euro amount, one use, and a trade (garden or cleaning) the
 * booking must be in. Whatever part of the amount a booking cannot take is not kept.
 */

export const CODE_TYPES = ['promo', 'gift_card'] as const;
export type CodeType = (typeof CODE_TYPES)[number];
/** What a gift card may be worth: €5 to €500. */
export const MIN_GIFT_CENTS = 500;
export const MAX_GIFT_CENTS = 50_000;
/** The furthest ahead a gift card may last, in years from today. */
export const MAX_GIFT_YEARS = 3;
/** Letters and digits without the ones people mix up (0/O, 1/I/L), for the codes the server makes. */
const GIFT_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const GIFT_CODE_TRIES = 10;

export const DISCOUNT_KINDS = ['percent', 'amount'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

/** What a code may look like once normalised: letters, digits and dashes, 3 to 24 long, starting with a letter or digit. */
export const CODE_PATTERN = '^[A-Z0-9][A-Z0-9-]{2,23}$';
const CODE_REGEX = new RegExp(CODE_PATTERN);
/** The most a fixed discount may be, so a slip of the keyboard cannot make a €100,000 code. */
export const MAX_AMOUNT_CENTS = 100_000;
export const MAX_USAGE_LIMIT = 100_000;
/** Stripe cannot hold less than €0.50, so a discount always leaves at least this to pay. */
export const MIN_CHARGE_CENTS = 50;
/** Checks of a code a customer may make in 15 minutes, so codes cannot be guessed by trying many. */
export const MAX_CHECKS = 20;

export interface PromoCode {
  id: string;
  code: string;
  kind: DiscountKind;
  value: number;
  expiresOn: string;
  usageLimit: number;
  active: boolean;
  /** A gift card (D141) or a promo code. */
  type: CodeType;
  /** The trade a gift card is for; null for a promo code. */
  categoryId: string | null;
  /** What is left on a gift card (D144): its amount less what bookings took; null for a promo code. */
  balanceCents: number | null;
}

/** "summer-10 " → "SUMMER-10": codes are matched without regard to case or surrounding spaces. */
export function normalizeCode(input: string): string {
  return input.trim().toUpperCase();
}

export function isValidCode(code: string): boolean {
  return CODE_REGEX.test(code);
}

/** A new gift card code: GIFT-XXXX-XXXX, from letters and digits that are hard to mix up. */
export function generateGiftCode(): string {
  const block = () => Array.from({ length: 4 }, () => GIFT_ALPHABET[randomInt(GIFT_ALPHABET.length)]).join('');
  return `GIFT-${block()}-${block()}`;
}

/**
 * The discount a code gives on a job: a percentage of the job price rounded to the cent, or a fixed amount, never more
 * than the job price and never so much that less than €0.50 is left to pay with the service fee. A gift card gives at
 * most what is left on it (D144); the rest stays on the card for the next booking.
 */
export function discountFor(
  promo: Pick<PromoCode, 'kind' | 'value'> & { balanceCents?: number | null },
  jobCents: number,
  feeCents: number,
): number {
  const full = promo.kind === 'percent' ? Math.round((jobCents * promo.value) / 100) : promo.value;
  const raw = promo.balanceCents === null || promo.balanceCents === undefined ? full : Math.min(full, promo.balanceCents);
  const most = Math.min(jobCents, jobCents + feeCents - MIN_CHARGE_CENTS);
  return Math.max(0, Math.min(raw, most));
}

/**
 * A booking that uses up a code: anything except a booking cancelled with nothing charged (payment never finished,
 * a free cancellation, or MISK cancelling it), which gives the use back.
 */
export const BOOKING_USES = `NOT (b.status = 'cancelled' AND b.payment_status <> 'captured')`;

/** What the bookings that count took off a code (D144): for a gift card, the part of its amount already spent. */
export const spentSql = (promoId: string) =>
  `(SELECT COALESCE(sum(b.promo_discount_cents), 0)::int FROM bookings b WHERE b.promo_code_id = ${promoId} AND ${BOOKING_USES})`;

const PROMO_COLUMNS = `p.id, p.code, p.discount_kind AS kind, p.discount_value AS value, to_char(p.expires_on, 'YYYY-MM-DD') AS "expiresOn",
  p.usage_limit AS "usageLimit", p.active, p.kind AS type, p.category_id AS "categoryId"`;

/**
 * The code a customer may use now, or the reason they may not. Inside a transaction it locks the code first, so two
 * customers booking at once cannot both take its last use, nor both spend the same part of a gift card (D144).
 */
export async function usablePromo(
  db: Queryable,
  input: { code: string; customerId: string; timezone: string; lock?: boolean; categoryId?: string },
): Promise<PromoCode> {
  const code = normalizeCode(input.code);
  if (!isValidCode(code)) throw notFound('promo_not_found');
  const found = await db.query<PromoCode & { expired: boolean }>(
    `SELECT ${PROMO_COLUMNS}, p.expires_on < (now() AT TIME ZONE $2)::date AS expired
     FROM promo_codes p WHERE p.code = $1 ${input.lock ? 'FOR UPDATE' : ''}`,
    [code, input.timezone],
  );
  const promo = found.rows[0];
  // A code that was turned off says the same as one that never existed, so nobody learns which codes there were.
  if (!promo || !promo.active) throw notFound('promo_not_found');
  if (promo.expired) throw conflict('promo_expired');
  // A gift card only pays for its own trade (D141); every service of the booking is in one trade.
  if (promo.type === 'gift_card' && input.categoryId !== undefined && promo.categoryId !== input.categoryId) {
    throw conflict('promo_wrong_trade');
  }
  let balanceCents: number | null = null;
  if (promo.type === 'gift_card') {
    // A gift card pays for bookings, anyone's, until its amount is spent (D144).
    const spent = onlyRow(await db.query<{ cents: number }>(`SELECT ${spentSql('$1')} AS cents`, [promo.id])).cents;
    balanceCents = Math.max(0, promo.value - spent);
    if (balanceCents === 0) throw conflict('promo_used_up');
  } else {
    const uses = await db.query<{ total: number; mine: number }>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE b.customer_id = $2)::int AS mine
       FROM bookings b WHERE b.promo_code_id = $1 AND ${BOOKING_USES}`,
      [promo.id, input.customerId],
    );
    const { total, mine } = onlyRow(uses);
    if (mine > 0) throw conflict('promo_already_used');
    if (total >= promo.usageLimit) throw conflict('promo_used_up');
  }
  return {
    id: promo.id,
    code: promo.code,
    kind: promo.kind,
    value: promo.value,
    expiresOn: promo.expiresOn,
    usageLimit: promo.usageLimit,
    active: promo.active,
    type: promo.type,
    categoryId: promo.categoryId,
    balanceCents,
  };
}

/** Counts a check of a code, and refuses once a customer has tried too many in 15 minutes. */
async function countCheck(db: Queryable, customerId: string): Promise<void> {
  const attempt = await recordAttempt(db, `promo:${customerId}`, MAX_CHECKS);
  if (attempt.overLimit) throw new ApiError(429, 'too_many_attempts');
}

/** 'refunded': a gift card a customer bought whose money the team gave back (D142). */
export type PromoStatus = 'active' | 'off' | 'expired' | 'used_up' | 'refunded';

interface AdminPromoRow extends Omit<PromoCode, 'balanceCents'> {
  used: number;
  /** What bookings that count took off the code. */
  spentCents: number;
  expired: boolean;
  discountGivenCents: number;
  createdAt: string;
  createdBy: string | null;
  /** The trade of a gift card (D141). */
  categoryName: string | null;
  /** A gift card a customer bought in the app (D142): its purchase's state, the buyer's first name and when it was paid. */
  purchaseStatus: 'paid' | 'refunded' | null;
  boughtBy: string | null;
  paidAt: string | null;
}

function statusOf(
  row: Pick<AdminPromoRow, 'active' | 'expired' | 'used' | 'usageLimit' | 'purchaseStatus' | 'type' | 'value' | 'spentCents'>,
): PromoStatus {
  if (row.purchaseStatus === 'refunded') return 'refunded';
  if (!row.active) return 'off';
  if (row.expired) return 'expired';
  // A gift card is used up once nothing is left on it (D144); a promo code once its uses are taken.
  if (row.type === 'gift_card' ? row.spentCents >= row.value : row.used >= row.usageLimit) return 'used_up';
  return 'active';
}

/**
 * The codes as Settings lists them. A bought gift card (D142) is listed once it is paid, with who bought it; one still
 * waiting for its payment, or never paid, is not a card yet.
 */
export async function adminPromos(db: Queryable, timezone: string, id?: string) {
  const rows = await db.query<AdminPromoRow>(
    `SELECT ${PROMO_COLUMNS}, p.created_at AS "createdAt",
       p.expires_on < (now() AT TIME ZONE $1)::date AS expired,
       (SELECT count(*)::int FROM bookings b WHERE b.promo_code_id = p.id AND ${BOOKING_USES}) AS used,
       ${spentSql('p.id')} AS "spentCents",
       (SELECT COALESCE(sum(b.promo_discount_cents), 0)::int FROM bookings b
         WHERE b.promo_code_id = p.id AND b.payment_status = 'captured') AS "discountGivenCents",
       COALESCE(NULLIF(concat_ws(' ', u.first_name, u.last_name), ''), u.email, u.username) AS "createdBy",
       cat.name AS "categoryName",
       gp.status AS "purchaseStatus", bu.first_name AS "boughtBy", gp.paid_at AS "paidAt"
     FROM promo_codes p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN categories cat ON cat.id = p.category_id
       LEFT JOIN gift_card_purchases gp ON gp.promo_code_id = p.id LEFT JOIN users bu ON bu.id = gp.buyer_id
     WHERE (gp.id IS NULL OR gp.status IN ('paid', 'refunded')) ${id ? 'AND p.id = $2' : ''}
     ORDER BY p.created_at DESC, p.code`,
    id ? [timezone, id] : [timezone],
  );
  return rows.rows.map(({ expired, spentCents, ...row }) => {
    // What is left on a gift card (D144); a refunded card has nothing left.
    const balanceCents = row.type === 'gift_card' && row.purchaseStatus !== 'refunded' ? Math.max(0, row.value - spentCents) : null;
    return {
      ...row,
      balanceCents,
      status: statusOf({ ...row, expired, spentCents }),
      bought: row.purchaseStatus !== null,
      // A bought card can be refunded while something is left on it: that part goes back (D142, D144).
      refundable: row.purchaseStatus === 'paid' && (balanceCents ?? 0) > 0,
    };
  });
}

interface CheckBody {
  code: string;
  serviceIds: string[];
  size: 'S' | 'M' | 'L';
}

interface CreateBody {
  /** A promo code by default; a gift card (D141) has no kind or usage limit, only an amount and a trade. */
  type?: CodeType;
  /** Left out for a gift card to have the server make one. */
  code?: string;
  kind?: DiscountKind;
  value: number;
  expiresOn: string;
  usageLimit?: number;
  categoryId?: string;
}

export async function promoCodeRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;
  const timezone = ctx.config.timezone;

  // Review & pay: what a code takes off this job, before booking. Booking checks the code again (POST /bookings).
  app.post<{ Body: CheckBody }>(
    '/promo-codes/check',
    {
      preHandler: guards.customer,
      schema: {
        body: {
          type: 'object',
          required: ['code', 'serviceIds', 'size'],
          additionalProperties: false,
          properties: {
            code: { type: 'string', minLength: 1, maxLength: 40 },
            serviceIds: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
            size: { type: 'string', enum: ['S', 'M', 'L'] },
          },
        },
      },
    },
    async (request) => {
      const customerId = currentUser(request).id;
      await countCheck(pool, customerId);
      const services = await pool.query<{
        id: string;
        categoryId: string;
        categoryName: string;
        name: string;
        priceCents: number;
        durationMinutes: number;
        sizeSmallPct: number;
        sizeMediumPct: number;
        sizeLargePct: number;
        pricing: 'fixed' | 'hourly';
      }>(
        `SELECT s.id, s.category_id AS "categoryId", c.name AS "categoryName", s.name, s.price_cents AS "priceCents", s.duration_minutes AS "durationMinutes",
           s.size_small_pct AS "sizeSmallPct", s.size_medium_pct AS "sizeMediumPct", s.size_large_pct AS "sizeLargePct", s.pricing
         FROM services s JOIN categories c ON c.id = s.category_id
         WHERE s.id = ANY($1::uuid[]) AND s.active AND c.active`,
        [request.body.serviceIds],
      );
      // In the order chosen, as the booking prices them.
      const byId = new Map(services.rows.map((service) => [service.id, service]));
      const chosen = request.body.serviceIds.map((id) => byId.get(id));
      if (chosen.some((service) => !service)) throw notFound('service_not_found');
      const list = chosen as NonNullable<(typeof chosen)[number]>[];
      if (list.some((service) => service.categoryId !== list[0]?.categoryId)) throw badRequest('services_mixed_trades');
      // Checked once the services are known, as a gift card is for one trade only (D141).
      const promo = await usablePromo(pool, { code: request.body.code, customerId, timezone, categoryId: list[0]?.categoryId });
      const fee = onlyRow(await pool.query<{ fee: number }>('SELECT service_fee_cents AS fee FROM settings')).fee;
      const jobCents = packagePrice(list, request.body.size).jobCents;
      return {
        promo: {
          code: promo.code,
          type: promo.type,
          kind: promo.kind,
          value: promo.value,
          discountCents: discountFor(promo, jobCents, fee),
          // What is left on a gift card before this booking (D144); null for a promo code.
          balanceCents: promo.balanceCents,
          // The trade a gift card is for, so Review & pay can name it.
          categoryName: promo.type === 'gift_card' ? (list[0]?.categoryName ?? null) : null,
        },
      };
    },
  );

  app.get('/admin/settings/promo-codes', { preHandler: guards.admin }, async () => ({ promoCodes: await adminPromos(pool, timezone) }));

  app.post<{ Body: CreateBody }>(
    '/admin/settings/promo-codes',
    {
      preHandler: guards.admin,
      schema: {
        body: {
          type: 'object',
          required: ['value', 'expiresOn'],
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: CODE_TYPES },
            code: { type: 'string', minLength: 1, maxLength: 40 },
            kind: { type: 'string', enum: DISCOUNT_KINDS },
            // A gift card may be worth more than a promo code's fixed discount; its own bounds are checked below.
            value: { type: 'integer', minimum: 1, maximum: Math.max(MAX_AMOUNT_CENTS, MAX_GIFT_CENTS) },
            expiresOn: { type: 'string', format: 'date' },
            usageLimit: { type: 'integer', minimum: 1, maximum: MAX_USAGE_LIMIT },
            categoryId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (request, reply) => {
      const adminId = currentUser(request).id;
      const { value, expiresOn } = request.body;
      const type = request.body.type ?? 'promo';
      const giftCard = type === 'gift_card';
      // A gift card is always a fixed amount for one use; a promo code has no trade.
      const kind = giftCard ? 'amount' : request.body.kind;
      const usageLimit = giftCard ? 1 : request.body.usageLimit;
      if (giftCard ? request.body.kind !== undefined && request.body.kind !== 'amount' : request.body.categoryId !== undefined) {
        throw badRequest('validation_failed');
      }
      if (giftCard && request.body.usageLimit !== undefined && request.body.usageLimit !== 1) throw badRequest('validation_failed');
      if (!kind || !usageLimit) throw badRequest('validation_failed');
      if (giftCard) {
        if (!request.body.categoryId) throw badRequest('gift_card_trade_required');
        if (value < MIN_GIFT_CENTS || value > MAX_GIFT_CENTS) throw badRequest('gift_card_amount_invalid');
      } else if (value > MAX_AMOUNT_CENTS && kind === 'amount') {
        throw badRequest('validation_failed');
      }
      // A gift card's code is made by the server when left empty; one the team typed must still be a valid code.
      const typed = request.body.code === undefined ? null : normalizeCode(request.body.code);
      if (typed === null && !giftCard) throw badRequest('promo_code_invalid');
      if (typed !== null && !isValidCode(typed)) throw badRequest('promo_code_invalid');
      if (kind === 'percent' && value > 100) throw badRequest('promo_percent_invalid');
      const created = await withTransaction(pool, async (client) => {
        const days = onlyRow(
          await client.query<{ today: string; latest: string }>(
            `SELECT to_char((now() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS today,
               to_char((now() AT TIME ZONE $1)::date + interval '${MAX_GIFT_YEARS} years', 'YYYY-MM-DD') AS latest`,
            [timezone],
          ),
        );
        // A code that ends before today could never be used.
        if (expiresOn < days.today) throw badRequest('promo_expiry_past');
        let trade: string | null = null;
        if (giftCard) {
          if (expiresOn > days.latest) throw badRequest('gift_card_expiry_far');
          const category = await client.query<{ name: string }>('SELECT name FROM categories WHERE id = $1 AND active', [
            request.body.categoryId,
          ]);
          trade = category.rows[0]?.name ?? null;
          if (!trade) throw notFound('category_not_found');
        }
        let made: { id: string; code: string } | undefined;
        for (let attempt = 0; attempt < (typed === null ? GIFT_CODE_TRIES : 1) && !made; attempt += 1) {
          const code = typed ?? generateGiftCode();
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO promo_codes (code, kind, discount_kind, discount_value, expires_on, usage_limit, category_id, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING RETURNING id`,
            [code, type, kind, value, expiresOn, usageLimit, giftCard ? request.body.categoryId : null, adminId],
          );
          const row = inserted.rows[0];
          if (row) made = { id: row.id, code };
        }
        if (!made) throw conflict('promo_code_taken');
        await logActivity(client, {
          adminId,
          area: 'fees',
          action: giftCard ? 'gift_card_created' : 'promo_created',
          details: giftCard
            ? { code: made.code, amount: value, trade, expiresOn }
            : { code: made.code, kind, value, expiresOn, usageLimit },
        });
        return made;
      });
      const id = created.id;
      request.log.info({ event: giftCard ? 'gift_card_created' : 'promo_code_created', promoId: id, adminId });
      const [promo] = await adminPromos(pool, timezone, id);
      return reply.code(201).send({ promoCode: promo });
    },
  );

  // Turning a code off stops new bookings using it; bookings that used it keep their discount.
  app.patch<{ Params: { id: string }; Body: { active: boolean } }>(
    '/admin/settings/promo-codes/:id',
    {
      preHandler: guards.admin,
      schema: {
        params: uuidParams,
        body: { type: 'object', required: ['active'], additionalProperties: false, properties: { active: { type: 'boolean' } } },
      },
    },
    async (request) => {
      const adminId = currentUser(request).id;
      const { active } = request.body;
      await withTransaction(pool, async (client) => {
        // A bought gift card works only while its payment stands (D142): never turned on before it is paid or after a refund.
        const purchase = await client.query<{ status: string }>(
          'SELECT status FROM gift_card_purchases WHERE promo_code_id = $1 FOR UPDATE',
          [request.params.id],
        );
        const bought = purchase.rows[0];
        if (active && bought && bought.status !== 'paid') throw conflict('gift_card_not_paid');
        const changed = await client.query<{ code: string; was: boolean }>(
          `UPDATE promo_codes p SET active = $2, updated_at = now()
           FROM (SELECT id, active AS was FROM promo_codes WHERE id = $1 FOR UPDATE) old
           WHERE p.id = old.id RETURNING p.code, old.was`,
          [request.params.id, active],
        );
        const row = changed.rows[0];
        if (!row) throw notFound('promo_not_found');
        if (row.was !== active) {
          await logActivity(client, {
            adminId,
            area: 'fees',
            action: active ? 'promo_turned_on' : 'promo_turned_off',
            details: { code: row.code },
          });
        }
      });
      const [promo] = await adminPromos(pool, timezone, request.params.id);
      return { promoCode: promo };
    },
  );
}
