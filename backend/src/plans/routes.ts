import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { isForeignKeyViolation, uuidParams } from '../http.js';
import { cleanTranslations, translationsSchema, type ContentTranslations } from '../i18n/content.js';
import { logActivity } from '../settings/activity.js';
import { planPriceTable } from '../subscriptions/service.js';

export const FREQUENCIES = ['every_2_weeks', 'weekly', 'twice_weekly', 'three_times_weekly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

/** Average visits per month for each frequency (4.33 weeks a month). */
export const VISITS_PER_MONTH: Record<Frequency, number> = {
  every_2_weeks: 2.2,
  weekly: 4.3,
  twice_weekly: 8.7,
  three_times_weekly: 13,
};

/** Days a customer picks per week for each frequency. */
export const DAYS_PER_WEEK: Record<Frequency, number> = {
  every_2_weeks: 1,
  weekly: 1,
  twice_weekly: 2,
  three_times_weekly: 3,
};

/** Seasonal plans run from April to October and pause in winter (from the design). */
export const SEASON_FROM = 4;
export const SEASON_TO = 10;
export const MIN_PLAN_PRICE_CENTS = 500;
/** The minimum terms an admin can choose, in months (D77). */
export const MIN_TERMS = [1, 3, 6, 12] as const;
export type MinTerm = (typeof MIN_TERMS)[number];
/** After the minimum term a customer can cancel with this much notice (D77). */
export const CANCEL_NOTICE_DAYS = 30;

export interface PlanBody {
  name: string | null;
  categoryId: string | null;
  priceCents: number | null;
  frequency: Frequency;
  visitMinutes: number;
  tasks: string[];
  addonName: string | null;
  addonPriceCents: number | null;
  seasonal: boolean;
  minTermMonths: MinTerm;
  pauseNoticeDays: number;
  maxPauseWeeks: number;
  proSharePct: number;
  /** Name, tasks and extra in German and Albanian (D131). Left out, the plan keeps the translations it has. */
  translations?: ContentTranslations;
}

export type MissingField = 'name' | 'category' | 'price' | 'tasks' | 'addonPrice' | 'addonName';

const nullable = <T extends object>(schema: T) => ({ anyOf: [schema, { type: 'null' }] });
const planProperties = {
  name: nullable({ type: 'string', maxLength: 80 }),
  categoryId: nullable({ type: 'string', format: 'uuid' }),
  priceCents: nullable({ type: 'integer', minimum: 0, maximum: 99_900 }),
  frequency: { type: 'string', enum: FREQUENCIES },
  visitMinutes: { type: 'integer', minimum: 15, maximum: 600, multipleOf: 15 },
  tasks: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S' } },
  addonName: nullable({ type: 'string', maxLength: 80 }),
  addonPriceCents: nullable({ type: 'integer', minimum: 0, maximum: 99_900 }),
  seasonal: { type: 'boolean' },
  minTermMonths: { type: 'integer', enum: MIN_TERMS },
  pauseNoticeDays: { type: 'integer', minimum: 1, maximum: 30 },
  maxPauseWeeks: { type: 'integer', minimum: 0, maximum: 8 },
  proSharePct: { type: 'integer', minimum: 50, maximum: 90 },
} as const;
const translationProperty = translationsSchema({ name: 80, addonName: 80, tasks: { max: 12, length: 60 } });

export const PLAN_COLUMNS = `p.id, p.name, p.category_id AS "categoryId", c.name AS "categoryName", c.icon AS "categoryIcon",
  p.price_cents AS "priceCents", p.frequency, p.visit_minutes AS "visitMinutes", p.tasks,
  p.addon_name AS "addonName", p.addon_price_cents AS "addonPriceCents", p.seasonal,
  p.season_from AS "seasonFrom", p.season_to AS "seasonTo",
  p.min_term_months AS "minTermMonths", p.pause_notice_days AS "pauseNoticeDays", p.max_pause_weeks AS "maxPauseWeeks",
  p.pro_share_pct AS "proSharePct", p.status,
  p.published_at AS "publishedAt", p.updated_at AS "updatedAt"`;
export const PLAN_FROM = 'plans p LEFT JOIN categories c ON c.id = p.category_id';
/** The control panel also edits the plan's German and Albanian (D131). */
const ADMIN_PLAN_COLUMNS = `${PLAN_COLUMNS}, p.translations`;

/**
 * A plan is in use while someone has it: an active (or overdue) subscription that has not ended, or one of
 * its visits happening right now. A plan in use cannot be deleted (D66).
 */
const IN_USE_COLUMNS = `
  (SELECT count(*)::int FROM subscriptions s
   WHERE s.plan_id = p.id AND s.status IN ('active', 'past_due') AND (s.ends_at IS NULL OR s.ends_at > now())) AS subscribers,
  EXISTS (
    SELECT 1 FROM subscription_visits v JOIN subscriptions s ON s.id = v.subscription_id
    WHERE s.plan_id = p.id AND v.status = 'planned' AND v.starts_at <= now() AND v.ends_at > now()
  ) AS "visitInProgress"`;

/** Cleans a body for storing: trimmed text, no blank names, no duplicate tasks, the fixed season. */
function clean(body: PlanBody) {
  const seen = new Set<string>();
  const tasks = body.tasks.map((task) => task.trim()).filter((task) => {
    const key = task.toLowerCase();
    if (!task || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  return {
    name: body.name?.trim() || null,
    categoryId: body.categoryId,
    priceCents: body.priceCents,
    frequency: body.frequency,
    visitMinutes: body.visitMinutes,
    tasks,
    addonName: body.addonName?.trim() || null,
    addonPriceCents: body.addonPriceCents,
    seasonal: body.seasonal,
    seasonFrom: body.seasonal ? SEASON_FROM : null,
    seasonTo: body.seasonal ? SEASON_TO : null,
    minTermMonths: body.minTermMonths,
    pauseNoticeDays: body.pauseNoticeDays,
    maxPauseWeeks: body.maxPauseWeeks,
    proSharePct: body.proSharePct,
    // Task translations are kept only for the tasks the plan lists.
    translations: body.translations === undefined ? undefined : cleanTranslations(body.translations, tasks),
  };
}

/** What a plan still needs before it can be published, in the order the form shows the fields. */
export function missingFields(plan: ReturnType<typeof clean>): MissingField[] {
  const missing: MissingField[] = [];
  if (!plan.name) missing.push('name');
  if (!plan.categoryId) missing.push('category');
  if (plan.priceCents === null || plan.priceCents < MIN_PLAN_PRICE_CENTS) missing.push('price');
  if (plan.tasks.length === 0) missing.push('tasks');
  if (plan.addonName !== null && plan.addonPriceCents === null) missing.push('addonPrice');
  if (plan.addonName === null && plan.addonPriceCents !== null) missing.push('addonName');
  return missing;
}

const values = (p: ReturnType<typeof clean>) => [
  p.name,
  p.categoryId,
  p.priceCents,
  p.frequency,
  p.visitMinutes,
  p.tasks,
  p.addonName,
  p.addonName === null ? null : p.addonPriceCents,
  p.seasonal,
  p.seasonFrom,
  p.seasonTo,
  p.minTermMonths,
  p.pauseNoticeDays,
  p.maxPauseWeeks,
  p.proSharePct,
];

export async function planRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;
  const planSchema = {
    type: 'object',
    required: Object.keys(planProperties),
    additionalProperties: false,
    properties: { ...planProperties, translations: translationProperty },
  } as const;

  async function loadPlan(id: string) {
    const found = await pool.query(
      `SELECT ${ADMIN_PLAN_COLUMNS}, ${IN_USE_COLUMNS}
       FROM ${PLAN_FROM} WHERE p.id = $1 AND p.deleted_at IS NULL`,
      [id],
    );
    if (!found.rows[0]) {
      throw notFound();
    }
    return found.rows[0];
  }

  // Published plans of active categories, for the customer and pro apps, with every price the Plan builder can
  // show (D90): the server's own pricing rule, so the live price is exactly what a subscription is charged.
  app.get('/plans', async () => {
    const result = await pool.query<{ priceCents: number; frequency: Frequency }>(
      `SELECT ${PLAN_COLUMNS} FROM ${PLAN_FROM}
       WHERE p.status = 'published' AND p.deleted_at IS NULL AND c.active ORDER BY c.sort_order, p.name`,
    );
    return {
      plans: result.rows.map((plan) => {
        const prices = planPriceTable(plan);
        return { ...plan, prices, fromCents: prices[plan.frequency].S };
      }),
    };
  });

  app.get('/admin/plans', { preHandler: guards.admin }, async () => {
    const result = await pool.query(
      `SELECT ${ADMIN_PLAN_COLUMNS}, ${IN_USE_COLUMNS}
       FROM ${PLAN_FROM} WHERE p.deleted_at IS NULL ORDER BY p.status DESC, p.name NULLS LAST`,
    );
    return { plans: result.rows };
  });

  app.get<{ Params: { id: string } }>(
    '/admin/plans/:id',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request) => ({ plan: await loadPlan(request.params.id) }),
  );

  // Drafts are saved however incomplete; the admin finishes them later.
  app.post<{ Body: PlanBody }>(
    '/admin/plans',
    { preHandler: guards.admin, schema: { body: planSchema } },
    async (request, reply) => {
      try {
        const plan = clean(request.body);
        const created = await pool.query<{ id: string }>(
          `INSERT INTO plans (name, category_id, price_cents, frequency, visit_minutes, tasks, addon_name,
             addon_price_cents, seasonal, season_from, season_to, min_term_months, pause_notice_days, max_pause_weeks,
             pro_share_pct, translations)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
          [...values(plan), plan.translations ?? {}],
        );
        const id = created.rows[0]?.id ?? '';
        request.log.info({ event: 'plan_created', planId: id, by: currentUser(request).id });
        return reply.code(201).send({ plan: await loadPlan(id) });
      } catch (error) {
        if (isForeignKeyViolation(error)) {
          throw notFound('category_not_found');
        }
        throw error;
      }
    },
  );

  app.put<{ Params: { id: string }; Body: PlanBody }>(
    '/admin/plans/:id',
    { preHandler: guards.admin, schema: { params: uuidParams, body: planSchema } },
    async (request, reply) => {
      const plan = clean(request.body);
      const current = await loadPlan(request.params.id);
      // A live plan stays complete: customers can subscribe to it at any moment.
      const missing = missingFields(plan);
      if (current.status === 'published' && missing.length) {
        return reply.code(400).send({ error: 'plan_incomplete', missing });
      }
      try {
        // Without new translations the plan keeps its own, for the tasks it still lists.
        const translations = plan.translations ?? cleanTranslations(current.translations as ContentTranslations, plan.tasks);
        await pool.query(
          `UPDATE plans SET name = $2, category_id = $3, price_cents = $4, frequency = $5, visit_minutes = $6,
             tasks = $7, addon_name = $8, addon_price_cents = $9, seasonal = $10, season_from = $11, season_to = $12,
             min_term_months = $13, pause_notice_days = $14, max_pause_weeks = $15, pro_share_pct = $16,
             translations = $17, updated_at = now()
           WHERE id = $1`,
          [request.params.id, ...values(plan), translations],
        );
      } catch (error) {
        if (isForeignKeyViolation(error)) {
          throw notFound('category_not_found');
        }
        throw error;
      }
      request.log.info({ event: 'plan_updated', planId: request.params.id, by: currentUser(request).id });
      return { plan: await loadPlan(request.params.id) };
    },
  );

  app.post<{ Params: { id: string }; Body: { published: boolean } }>(
    '/admin/plans/:id/status',
    {
      preHandler: guards.admin,
      schema: {
        params: uuidParams,
        body: { type: 'object', required: ['published'], additionalProperties: false, properties: { published: { type: 'boolean' } } },
      },
    },
    async (request, reply) => {
      const { published } = request.body;
      const plan = await loadPlan(request.params.id);
      if ((plan.status === 'published') === published) {
        throw conflict(published ? 'already_published' : 'not_published');
      }
      if (published) {
        const missing = missingFields(clean({ ...plan, tasks: plan.tasks }));
        if (missing.length) {
          return reply.code(400).send({ error: 'plan_incomplete', missing });
        }
      }
      await pool.query(
        `UPDATE plans SET status = $2, published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END,
           updated_at = now()
         WHERE id = $1`,
        [request.params.id, published ? 'published' : 'draft'],
      );
      await logActivity(pool, {
        adminId: currentUser(request).id,
        area: 'plans',
        action: published ? 'plan_published' : 'plan_unpublished',
        details: { name: plan.name ?? '' },
      });
      request.log.info({ event: published ? 'plan_published' : 'plan_unpublished', planId: request.params.id });
      return { plan: await loadPlan(request.params.id) };
    },
  );

  // Deletes a plan nobody has ever subscribed to. Subscriptions keep their plan, so those plans can only be unpublished.
  // Deleting hides a plan that nobody is using; it is never erased, so its records keep its name (D66).
  app.delete<{ Params: { id: string } }>(
    '/admin/plans/:id',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request, reply) => {
      const planId = request.params.id;
      const adminId = currentUser(request).id;
      await withTransaction(pool, async (client) => {
        // Locked, so a customer cannot subscribe while the plan is being deleted.
        const found = await client.query<{ name: string | null; subscribers: number; visitInProgress: boolean }>(
          `SELECT p.name, ${IN_USE_COLUMNS} FROM plans p WHERE p.id = $1 AND p.deleted_at IS NULL FOR UPDATE OF p`,
          [planId],
        );
        const plan = found.rows[0];
        if (!plan) {
          throw notFound();
        }
        if (plan.subscribers > 0 || plan.visitInProgress) {
          throw conflict('plan_in_use');
        }
        await client.query(
          "UPDATE plans SET deleted_at = now(), deleted_by = $2, status = 'draft', updated_at = now() WHERE id = $1",
          [planId, adminId],
        );
        await logActivity(client, { adminId, area: 'plans', action: 'plan_deleted', details: { name: plan.name ?? '' } });
      });
      request.log.info({ event: 'plan_deleted', planId, by: adminId });
      return reply.code(204).send();
    },
  );
}
