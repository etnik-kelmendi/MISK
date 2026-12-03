import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { isUniqueViolation, uuidParams } from '../http.js';
import { formatSlot, messages as texts } from '../notifications/messages.js';
import { enqueue, type MessageBody } from '../notifications/outbox.js';
import { logAction, type AdminAction } from '../bookings/admin-routes.js';
import type { BookingDeps } from '../bookings/events.js';
import { settleBooking } from '../bookings/lifecycle.js';
import { refundBooking } from '../bookings/refunds.js';
import { addMessage, lockMessages, withoutNul, type SupportEvent } from './conversations.js';
import {
  ACTION_REASON_MAX,
  canHandleMoney,
  issueActions,
  issueLink,
  loadIssue,
  loadIssueDetails,
  MONEY_ACTIONS,
  refundableCents,
  REVISIT_MAX_DAYS,
  REVISIT_NOTE_MAX,
  type IssueAction,
  type IssueState,
} from './issues.js';

/** The largest refund the API takes at once, in cents; the booking's own amount is the real limit. */
const REFUND_MAX_CENTS = 10_000_000;

const reasonSchema = { type: 'string', minLength: 1, maxLength: ACTION_REASON_MAX, pattern: '\\S' } as const;

/** A reason or note as it is saved: trimmed, without NUL, and null when nothing is left. */
const cleanText = (text: string | undefined) => withoutNul(text ?? '').trim() || null;

interface Recorded {
  /** What the person (or the team, for a note) sees in the conversation. */
  event: SupportEvent;
  /** The English line kept with it, e.g. for "Download my data". */
  body: string;
  teamOnly: boolean;
  action: AdminAction;
  details: Record<string, unknown>;
  /** Told to the person of the conversation, unless the message is for the team only. */
  notify?: MessageBody;
}

/**
 * "Manage issue" in Support, Reported issues (D126): refund, hold or release the payment, arrange a revisit, resolve
 * and reopen. Each action is checked against what applies now (issueActions) under the booking's lock, money actions
 * also against the teammate's role, and each is written to the booking's log (who, what, when, amount and reason) and
 * shown in the conversation as a system message. A refund or a revisit never resolves the issue: that is its own action.
 */
export async function supportIssueRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards, gateway } = ctx;
  const deps = (): BookingDeps => ({ pool, gateway, config: ctx.config, log: app.log });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  /** Refuses an action this teammate may not take, or one that does not apply to the issue now. */
  function allow(request: FastifyRequest, action: IssueAction, state: IssueState | null): IssueState {
    if (!state) throw notFound();
    const role = currentUser(request).adminRole ?? null;
    if (MONEY_ACTIONS.includes(action) && !canHandleMoney(role)) throw forbidden('no_money_access');
    if (!issueActions(state, role).includes(action)) throw conflict('action_not_available');
    return state;
  }

  /** The system message, the booking's log entry and the person's notification of one action. */
  async function record(client: PoolClient, state: IssueState, adminId: string, input: Recorded) {
    await lockMessages(client);
    const message = await addMessage(client, {
      conversationId: state.conversationId,
      sender: 'system',
      authorId: adminId,
      body: input.body,
      event: input.event,
      teamOnly: input.teamOnly,
    });
    await logAction(client, state.bookingId, adminId, input.action, { ...input.details, conversationId: state.conversationId });
    if (input.notify && !input.teamOnly) {
      await enqueue(client, state.userId, 'support_reply', input.notify, { link: issueLink(state.reporter, state.conversationId) });
    }
    return message;
  }

  /** What the page shows after an action: the issue as it is now, and the system message. */
  async function answer(request: FastifyRequest<{ Params: { id: string } }>, message: unknown) {
    return { issue: await loadIssueDetails(pool, request.params.id, currentUser(request).adminRole ?? null), message };
  }

  /** Charges or pays out what is now due, e.g. after a release; the settlement worker retries what fails. */
  async function settleNow(bookingId: string, request: FastifyRequest) {
    try {
      await settleBooking(deps(), bookingId);
    } catch (error) {
      request.log.error({ event: 'settle_failed', bookingId, err: error });
    }
  }

  const params = { params: uuidParams };

  // Issue refund: all or part of what was paid, with the amount and a reason. Taken money is refunded; held money is
  // released, or taken that much less. The issue stays open.
  app.post<{ Params: { id: string }; Body: { amountCents: number; reason: string } }>(
    '/admin/support/conversations/:id/issue/refund',
    {
      preHandler: guards.admin,
      schema: {
        ...params,
        body: {
          type: 'object',
          required: ['amountCents', 'reason'],
          additionalProperties: false,
          properties: { amountCents: { type: 'integer', minimum: 1, maximum: REFUND_MAX_CENTS }, reason: reasonSchema },
        },
      },
    },
    async (request) => {
      const adminId = currentUser(request).id;
      const reason = cleanText(request.body.reason);
      if (!reason) throw badRequest('reason_required');
      const state = allow(request, 'refund', await loadIssue(pool, request.params.id));
      if (request.body.amountCents > refundableCents(state)) throw conflict('refund_too_large');
      // The payment provider is called outside a transaction, so a slow provider never holds locks; the refund claims
      // its amount in the database first.
      const refund = await refundBooking(deps(), state.bookingId, request.body.amountCents);
      const message = await withTransaction(pool, async (client) => {
        const current = (await loadIssue(client, request.params.id, true)) ?? state;
        const added = await record(client, current, adminId, {
          event: { type: 'refund', amountCents: refund.amountCents, full: refund.full, reason },
          body: `Refunded €${(refund.amountCents / 100).toFixed(2)}.`,
          // The refund is the customer's: a pro's conversation keeps it for the team.
          teamOnly: current.reporter !== 'customer',
          action: 'refunded',
          details: { amountCents: refund.amountCents, wasCharged: refund.wasCharged, full: refund.full, reason },
          notify: texts.issueRefunded(current.bookingNumber, refund.amountCents, refund.wasCharged),
        });
        if (current.reporter !== 'customer') {
          await enqueue(
            client,
            current.customerId,
            'support_reply',
            texts.issueRefunded(current.bookingNumber, refund.amountCents, refund.wasCharged),
            {
              link: `/bookings/${current.bookingId}`,
            },
          );
        }
        return added;
      });
      request.log.info({
        event: 'issue_refunded',
        conversationId: request.params.id,
        bookingId: state.bookingId,
        by: adminId,
        amountCents: refund.amountCents,
      });
      return answer(request, message);
    },
  );

  // Place payment on hold: the charge and the pro's payouts wait until it is released. For the team only.
  app.post<{ Params: { id: string }; Body: { reason?: string } | undefined }>(
    '/admin/support/conversations/:id/issue/hold',
    {
      preHandler: guards.admin,
      schema: { ...params, body: { type: ['object', 'null'], additionalProperties: false, properties: { reason: reasonSchema } } },
    },
    async (request) => {
      const adminId = currentUser(request).id;
      const reason = cleanText(request.body?.reason);
      const { message, bookingId } = await withTransaction(pool, async (client) => {
        const state = allow(request, 'hold', await loadIssue(client, request.params.id, true));
        await client.query('UPDATE bookings SET payment_hold_at = now(), payment_hold_by = $2, updated_at = now() WHERE id = $1', [
          state.bookingId,
          adminId,
        ]);
        const added = await record(client, state, adminId, {
          event: { type: 'hold', ...(reason ? { reason } : {}) },
          body: 'Payment put on hold.',
          teamOnly: true,
          action: 'payment_held',
          details: reason ? { reason } : {},
        });
        return { message: added, bookingId: state.bookingId };
      });
      request.log.info({ event: 'issue_payment_held', conversationId: request.params.id, bookingId, by: adminId });
      return answer(request, message);
    },
  );

  // Release payment: what the hold stopped goes ahead (the charge once due, the pro's payouts). For the team only.
  app.post<{ Params: { id: string } }>(
    '/admin/support/conversations/:id/issue/release',
    { preHandler: guards.admin, schema: params },
    async (request) => {
      const adminId = currentUser(request).id;
      const { message, bookingId } = await withTransaction(pool, async (client) => {
        const state = allow(request, 'release', await loadIssue(client, request.params.id, true));
        await client.query('UPDATE bookings SET payment_hold_at = NULL, payment_hold_by = NULL, updated_at = now() WHERE id = $1', [
          state.bookingId,
        ]);
        const added = await record(client, state, adminId, {
          event: { type: 'release' },
          body: 'Payment released.',
          teamOnly: true,
          action: 'payment_released',
          details: {},
        });
        return { message: added, bookingId: state.bookingId };
      });
      request.log.info({ event: 'issue_payment_released', conversationId: request.params.id, bookingId, by: adminId });
      await settleNow(bookingId, request);
      return answer(request, message);
    },
  );

  // Arrange a revisit: the pro goes back to put the work right; the customer is not charged again. Both are told.
  app.post<{ Params: { id: string }; Body: { startsAt: string; note?: string } }>(
    '/admin/support/conversations/:id/issue/revisit',
    {
      preHandler: guards.admin,
      schema: {
        ...params,
        body: {
          type: 'object',
          required: ['startsAt'],
          additionalProperties: false,
          properties: {
            startsAt: { type: 'string', format: 'date-time' },
            note: { type: 'string', maxLength: REVISIT_NOTE_MAX },
          },
        },
      },
    },
    async (request) => {
      const adminId = currentUser(request).id;
      const startsAt = new Date(request.body.startsAt);
      const note = cleanText(request.body.note);
      if (startsAt.getTime() <= Date.now() || startsAt.getTime() > Date.now() + REVISIT_MAX_DAYS * 24 * 3600 * 1000) {
        throw badRequest('revisit_time');
      }
      const { message, bookingId } = await withTransaction(pool, async (client) => {
        const state = allow(request, 'revisit', await loadIssue(client, request.params.id, true));
        const job = await client.query<{ service_name: string; address: string }>(
          'SELECT service_name, address FROM bookings WHERE id = $1',
          [state.bookingId],
        );
        await client.query('INSERT INTO booking_revisits (booking_id, pro_id, starts_at, note, arranged_by) VALUES ($1, $2, $3, $4, $5)', [
          state.bookingId,
          state.proId,
          startsAt,
          note,
          adminId,
        ]);
        const when = formatSlot(startsAt, ctx.config.timezone);
        const added = await record(client, state, adminId, {
          event: { type: 'revisit', startsAt: startsAt.toISOString() },
          body: `Revisit arranged for ${when}.`,
          teamOnly: false,
          action: 'revisit_arranged',
          details: { startsAt: startsAt.toISOString(), proId: state.proId, ...(note ? { note } : {}) },
          // A pro who reported is told below, as the one who goes back.
          ...(state.reporter === 'customer' ? { notify: texts.issueRevisit(state.bookingNumber, when) } : {}),
        });
        const service = job.rows[0]?.service_name ?? state.serviceName;
        if (state.proId) {
          await enqueue(client, state.proId, 'booking_rescheduled', texts.revisitForPro(service, job.rows[0]?.address ?? '', when), {
            link: `/pro/jobs/${state.bookingId}`,
          });
        }
        if (state.reporter !== 'customer') {
          await enqueue(client, state.customerId, 'support_reply', texts.issueRevisit(state.bookingNumber, when), {
            link: `/bookings/${state.bookingId}`,
          });
        }
        return { message: added, bookingId: state.bookingId };
      });
      request.log.info({ event: 'issue_revisit_arranged', conversationId: request.params.id, bookingId, by: adminId });
      return answer(request, message);
    },
  );

  // Mark as resolved: the issue is closed. A customer's reported problem then lets the charge go ahead as usual (unless
  // the payment is on hold); a pro's issue leaves Needs action. The conversation stays and can still be answered.
  app.post<{ Params: { id: string } }>(
    '/admin/support/conversations/:id/issue/resolve',
    { preHandler: guards.admin, schema: params },
    async (request) => {
      const adminId = currentUser(request).id;
      const { message, state } = await withTransaction(pool, async (client) => {
        const issue = allow(request, 'resolve', await loadIssue(client, request.params.id, true));
        let details: Record<string, unknown> = {};
        if (issue.reporter === 'customer') {
          const resolved = await client.query(
            `UPDATE bookings SET problem_resolved_at = now(), updated_at = now()
             WHERE id = $1 AND problem_reported_at IS NOT NULL AND problem_resolved_at IS NULL`,
            [issue.bookingId],
          );
          if (!resolved.rowCount) throw conflict('issue_not_open');
        } else {
          const resolved = await client.query<{ reason: string }>(
            `UPDATE booking_issues SET resolved_at = now(), resolved_by = $3
             WHERE booking_id = $1 AND pro_id = $2 AND resolved_at IS NULL RETURNING reason`,
            [issue.bookingId, issue.userId, adminId],
          );
          const first = resolved.rows[0];
          if (!first) throw conflict('issue_not_open');
          details = { reason: first.reason };
        }
        const added = await record(client, issue, adminId, {
          event: { type: 'resolved' },
          body: 'Issue marked as resolved.',
          teamOnly: false,
          action: issue.reporter === 'customer' ? 'problem_resolved' : 'issue_resolved',
          details,
          notify: texts.issueResolved(issue.bookingNumber),
        });
        // A handled case needs no more attention: what it had unread counts as read.
        await client.query('UPDATE support_conversations SET team_read_id = last_message_id WHERE id = $1', [issue.conversationId]);
        return { message: added, state: issue };
      });
      request.log.info({ event: 'issue_resolved', conversationId: request.params.id, bookingId: state.bookingId, by: adminId });
      if (state.reporter === 'customer') await settleNow(state.bookingId, request);
      return answer(request, message);
    },
  );

  // Reopen issue: a resolved issue is open again, with its marker in Bookings; a customer's reported problem stops the
  // charge again if the money is still held.
  app.post<{ Params: { id: string } }>(
    '/admin/support/conversations/:id/issue/reopen',
    { preHandler: guards.admin, schema: params },
    async (request) => {
      const adminId = currentUser(request).id;
      const { message, bookingId } = await withTransaction(pool, async (client) => {
        const issue = allow(request, 'reopen', await loadIssue(client, request.params.id, true));
        let details: Record<string, unknown> = {};
        if (issue.reporter === 'customer') {
          await client.query(
            `UPDATE bookings SET problem_resolved_at = NULL, updated_at = now()
             WHERE id = $1 AND problem_reported_at IS NOT NULL AND problem_resolved_at IS NOT NULL`,
            [issue.bookingId],
          );
        } else {
          try {
            const reopened = await client.query<{ reason: string }>(
              `UPDATE booking_issues SET resolved_at = NULL, resolved_by = NULL
               WHERE id = (SELECT id FROM booking_issues WHERE booking_id = $1 AND pro_id = $2 AND resolved_at IS NOT NULL
                           ORDER BY created_at DESC LIMIT 1)
               RETURNING reason`,
              [issue.bookingId, issue.userId],
            );
            details = { reason: reopened.rows[0]?.reason };
          } catch (error) {
            // One issue of a job can be open at a time.
            if (isUniqueViolation(error)) throw conflict('issue_already_open');
            throw error;
          }
        }
        const added = await record(client, issue, adminId, {
          event: { type: 'reopened' },
          body: 'Issue reopened.',
          teamOnly: false,
          action: issue.reporter === 'customer' ? 'problem_reopened' : 'issue_reopened',
          details,
          notify: texts.issueReopened(issue.bookingNumber),
        });
        return { message: added, bookingId: issue.bookingId };
      });
      request.log.info({ event: 'issue_reopened', conversationId: request.params.id, bookingId, by: adminId });
      return answer(request, message);
    },
  );
}
