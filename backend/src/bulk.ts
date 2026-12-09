import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from './errors.js';

/**
 * Bulk actions in the control panel (D145): the team picks rows on Bookings or Providers and applies one action to all
 * of them. Each row goes through exactly the same code and rules as the action on one row, one after another, so a
 * row that cannot take the action (already cancelled, a confirmed pro) is skipped with its reason while the others go
 * through.
 */
export const BULK_MAX = 50;

export const bulkIdsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: BULK_MAX,
  uniqueItems: true,
  items: { type: 'string', format: 'uuid' },
} as const;

export interface BulkResult {
  id: string;
  ok: boolean;
  /** Why this row was skipped, the same error code the action on one row answers. */
  error?: string;
}

export interface BulkOutcome {
  results: BulkResult[];
  done: number;
  failed: number;
}

/**
 * Runs `each` for every id in order. An ApiError skips that row with its code; anything else is logged and the row is
 * reported as "internal_error", so one broken row never hides what happened to the rest.
 */
export async function runBulk(ids: readonly string[], each: (id: string) => Promise<void>, log: FastifyBaseLogger): Promise<BulkOutcome> {
  const results: BulkResult[] = [];
  for (const id of ids) {
    try {
      await each(id);
      results.push({ id, ok: true });
    } catch (error) {
      if (error instanceof ApiError) {
        results.push({ id, ok: false, error: error.code });
      } else {
        log.error({ err: error, id }, 'bulk_action_row_failed');
        results.push({ id, ok: false, error: 'internal_error' });
      }
    }
  }
  const done = results.filter((r) => r.ok).length;
  return { results, done, failed: results.length - done };
}
