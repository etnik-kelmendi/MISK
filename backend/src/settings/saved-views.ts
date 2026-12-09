import type { FastifyInstance } from 'fastify';
import { canOpen, type Area } from '../auth/access.js';
import { currentUser } from '../auth/guard.js';
import { TABS } from '../bookings/admin-list.js';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { isUniqueViolation, uuidParams } from '../http.js';
import { PRO_TABS } from '../pros/admin-routes.js';

/**
 * Saved views (D145): a team member names the filters of Bookings or Providers and opens them again in one click.
 * They are personal, at most MAX_VIEWS per page, and only for pages the member's team role may open.
 */
export const SAVED_VIEW_PAGES = ['bookings', 'providers'] as const;
export type SavedViewPage = (typeof SAVED_VIEW_PAGES)[number];
export const MAX_VIEWS = 20;
export const VIEW_NAME_MAX = 40;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_MAX = 60;

/** What each page's web address may hold, and the check of each value. Anything else is refused. */
const FILTER_RULES: Record<SavedViewPage, Record<string, (value: string) => boolean>> = {
  bookings: {
    tab: (v) => (TABS as readonly string[]).includes(v),
    q: (v) => v.length <= SEARCH_MAX,
    trade: (v) => UUID.test(v),
    type: (v) => v === 'booking' || v === 'visit',
    layout: (v) => v === 'list' || v === 'board',
    view: (v) => v === 'all',
  },
  providers: {
    tab: (v) => (PRO_TABS as readonly string[]).includes(v),
    q: (v) => v.length <= SEARCH_MAX,
  },
};

const AREA_OF: Record<SavedViewPage, Area> = { bookings: 'bookings', providers: 'providers' };

/** The filters, trimmed and without empty values, or null when one is not allowed on the page. */
export function cleanFilters(page: SavedViewPage, filters: Record<string, unknown>): Record<string, string> | null {
  const rules = FILTER_RULES[page];
  const clean: Record<string, string> = {};
  for (const [key, raw] of Object.entries(filters)) {
    const rule = rules[key];
    if (!rule || typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!value) continue;
    if (!rule(value)) return null;
    clean[key] = value;
  }
  return clean;
}

export async function savedViewRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  function requirePage(role: Parameters<typeof canOpen>[0], page: SavedViewPage) {
    if (!canOpen(role, AREA_OF[page])) {
      throw forbidden();
    }
  }

  app.get<{ Querystring: { page: SavedViewPage } }>(
    '/admin/saved-views',
    {
      preHandler: guards.admin,
      schema: {
        querystring: {
          type: 'object',
          required: ['page'],
          additionalProperties: false,
          properties: { page: { type: 'string', enum: SAVED_VIEW_PAGES } },
        },
      },
    },
    async (request) => {
      const user = currentUser(request);
      requirePage(user.adminRole, request.query.page);
      const found = await pool.query(
        `SELECT id, name, filters, created_at AS "createdAt" FROM admin_saved_views
         WHERE admin_id = $1 AND page = $2 ORDER BY lower(name), id`,
        [user.id, request.query.page],
      );
      return { views: found.rows };
    },
  );

  app.post<{ Body: { page: SavedViewPage; name: string; filters: Record<string, unknown> } }>(
    '/admin/saved-views',
    {
      preHandler: guards.admin,
      schema: {
        body: {
          type: 'object',
          required: ['page', 'name', 'filters'],
          additionalProperties: false,
          properties: {
            page: { type: 'string', enum: SAVED_VIEW_PAGES },
            name: { type: 'string', minLength: 1, maxLength: VIEW_NAME_MAX, pattern: '\\S' },
            filters: { type: 'object', maxProperties: 8 },
          },
        },
      },
    },
    async (request, reply) => {
      const user = currentUser(request);
      const { page } = request.body;
      requirePage(user.adminRole, page);
      // One line, so a name never breaks the menu it is listed in.
      const name = request.body.name.trim().replace(/\s+/g, ' ');
      const filters = cleanFilters(page, request.body.filters);
      if (!filters) {
        throw badRequest('invalid_filters');
      }
      try {
        const view = await withTransaction(pool, async (client) => {
          // Locks the member's row, so two saves at once cannot both slip under the limit.
          await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [user.id]);
          const count = await client.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM admin_saved_views WHERE admin_id = $1 AND page = $2',
            [user.id, page],
          );
          if ((count.rows[0]?.n ?? 0) >= MAX_VIEWS) {
            throw conflict('saved_views_limit');
          }
          const inserted = await client.query(
            `INSERT INTO admin_saved_views (admin_id, page, name, filters) VALUES ($1, $2, $3, $4)
             RETURNING id, name, filters, created_at AS "createdAt"`,
            [user.id, page, name, JSON.stringify(filters)],
          );
          return inserted.rows[0];
        });
        request.log.info({ event: 'saved_view_created', by: user.id, page });
        return reply.code(201).send({ view });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict('saved_view_name_taken');
        }
        throw error;
      }
    },
  );

  // Only the member who saved a view can remove it; another member's view answers like a missing one.
  app.delete<{ Params: { id: string } }>(
    '/admin/saved-views/:id',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request, reply) => {
      const deleted = await pool.query('DELETE FROM admin_saved_views WHERE id = $1 AND admin_id = $2', [
        request.params.id,
        currentUser(request).id,
      ]);
      if (!deleted.rowCount) {
        throw notFound();
      }
      return reply.code(204).send();
    },
  );
}
