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
 */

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
}

/** "summer-10 " → "SUMMER-10": codes are matched without regard to case or surrounding spaces. */
export function normalizeCode(input: string): string {
  return input.trim().toUpperCase();
}

export function isValidCode(code: string): boolean {
  return CODE_REGEX.test(code);
}

/**
 * The discount a code gives on a job: a percentage of the job price rounded to the cent, or a fixed amount, never more
 * than the job price and never so much that less than €0.50 is left to pay with the service fee.
 */
export function discountFor(promo: Pick<PromoCode, 'kind' | 'value'>, jobCents: number, feeCents: number): number {
  const raw = promo.kind === 'percent' ? Math.round((jobCents * promo.value) / 100) : promo.value;
  const most = Math.min(jobCents, jobCents + feeCents - MIN_CHARGE_CENTS);
  return Math.max(0, Math.min(raw, most));
}

/**
 * A booking that uses up a code: anything except a booking cancelled with nothing charged (payment never finished,
 * a free cancellation, or MISK cancelling it), which gives the use back.
 */
export const BOOKING_USES = `NOT (b.status = 'cancelled' AND b.payment_status <> 'captured')`;

const PROMO_COLUMNS = `p.id, p.code, p.discount_kind AS kind, p.discount_value AS value, to_char(p.expires_on, 'YYYY-MM-DD') AS "expiresOn",
  p.usage_limit AS "usageLimit", p.active`;

/**
 * The code a customer may use now, or the reason they may not. Inside a transaction it locks the code first, so two
 * customers booking at once cannot both take its last use.
 */
export async function usablePromo(
  db: Queryable,
  input: { code: string; customerId: string; timezone: string; lock?: boolean },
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
  const uses = await db.query<{ total: number; mine: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE b.customer_id = $2)::int AS mine
     FROM bookings b WHERE b.promo_code_id = $1 AND ${BOOKING_USES}`,
    [promo.id, input.customerId],
  );
  const { total, mine } = onlyRow(uses);
  if (mine > 0) throw conflict('promo_already_used');
  if (total >= promo.usageLimit) throw conflict('promo_used_up');
  return {
    id: promo.id,
    code: promo.code,
    kind: promo.kind,
    value: promo.value,
    expiresOn: promo.expiresOn,
    usageLimit: promo.usageLimit,
    active: promo.active,
  };
}

/** Counts a check of a code, and refuses once a customer has tried too many in 15 minutes. */
async function countCheck(db: Queryable, customerId: string): Promise<void> {
  const attempt = await recordAttempt(db, `promo:${customerId}`, MAX_CHECKS);
  if (attempt.overLimit) throw new ApiError(429, 'too_many_attempts');
}

export type PromoStatus = 'active' | 'off' | 'expired' | 'used_up';

interface AdminPromoRow extends PromoCode {
  used: number;
  expired: boolean;
  discountGivenCents: number;
  createdAt: string;
  createdBy: string | null;
}

function statusOf(row: Pick<AdminPromoRow, 'active' | 'expired' | 'used' | 'usageLimit'>): PromoStatus {
  if (!row.active) return 'off';
  if (row.expired) return 'expired';
  if (row.used >= row.usageLimit) return 'used_up';
  return 'active';
}

async function adminPromos(db: Queryable, timezone: string, id?: string) {
  const rows = await db.query<AdminPromoRow>(
    `SELECT ${PROMO_COLUMNS}, p.created_at AS "createdAt",
       p.expires_on < (now() AT TIME ZONE $1)::date AS expired,
       (SELECT count(*)::int FROM bookings b WHERE b.promo_code_id = p.id AND ${BOOKING_USES}) AS used,
       (SELECT COALESCE(sum(b.promo_discount_cents), 0)::int FROM bookings b
         WHERE b.promo_code_id = p.id AND b.payment_status = 'captured') AS "discountGivenCents",
       COALESCE(NULLIF(concat_ws(' ', u.first_name, u.last_name), ''), u.email, u.username) AS "createdBy"
     FROM promo_codes p LEFT JOIN users u ON u.id = p.created_by
     ${id ? 'WHERE p.id = $2' : ''}
     ORDER BY p.created_at DESC, p.code`,
    id ? [timezone, id] : [timezone],
  );
  return rows.rows.map(({ expired, ...row }) => ({ ...row, status: statusOf({ ...row, expired }) }));
}

interface CheckBody {
  code: string;
  serviceIds: string[];
  size: 'S' | 'M' | 'L';
}

interface CreateBody {
  code: string;
  kind: DiscountKind;
  value: number;
  expiresOn: string;
  usageLimit: number;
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
      const promo = await usablePromo(pool, { code: request.body.code, customerId, timezone });
      const services = await pool.query<{
        id: string;
        categoryId: string;
        name: string;
        priceCents: number;
        durationMinutes: number;
        sizeSmallPct: number;
        sizeMediumPct: number;
        sizeLargePct: number;
        pricing: 'fixed' | 'hourly';
      }>(
        `SELECT s.id, s.category_id AS "categoryId", s.name, s.price_cents AS "priceCents", s.duration_minutes AS "durationMinutes",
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
      const fee = onlyRow(await pool.query<{ fee: number }>('SELECT service_fee_cents AS fee FROM settings')).fee;
      const jobCents = packagePrice(list, request.body.size).jobCents;
      return { promo: { code: promo.code, kind: promo.kind, value: promo.value, discountCents: discountFor(promo, jobCents, fee) } };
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
          required: ['code', 'kind', 'value', 'expiresOn', 'usageLimit'],
          additionalProperties: false,
          properties: {
            code: { type: 'string', minLength: 1, maxLength: 40 },
            kind: { type: 'string', enum: DISCOUNT_KINDS },
            value: { type: 'integer', minimum: 1, maximum: MAX_AMOUNT_CENTS },
            expiresOn: { type: 'string', format: 'date' },
            usageLimit: { type: 'integer', minimum: 1, maximum: MAX_USAGE_LIMIT },
          },
        },
      },
    },
    async (request, reply) => {
      const adminId = currentUser(request).id;
      const { kind, value, expiresOn, usageLimit } = request.body;
      const code = normalizeCode(request.body.code);
      if (!isValidCode(code)) throw badRequest('promo_code_invalid');
      if (kind === 'percent' && value > 100) throw badRequest('promo_percent_invalid');
      const id = await withTransaction(pool, async (client) => {
        const today = onlyRow(
          await client.query<{ today: string }>(`SELECT to_char((now() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS today`, [timezone]),
        ).today;
        // A code that ends before today could never be used.
        if (expiresOn < today) throw badRequest('promo_expiry_past');
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO promo_codes (code, discount_kind, discount_value, expires_on, usage_limit, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (code) DO NOTHING RETURNING id`,
          [code, kind, value, expiresOn, usageLimit, adminId],
        );
        const created = inserted.rows[0];
        if (!created) throw conflict('promo_code_taken');
        await logActivity(client, {
          adminId,
          area: 'fees',
          action: 'promo_created',
          details: { code, kind, value, expiresOn, usageLimit },
        });
        return created.id;
      });
      request.log.info({ event: 'promo_code_created', promoId: id, adminId });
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
