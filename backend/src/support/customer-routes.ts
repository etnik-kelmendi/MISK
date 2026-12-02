import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { currentUser } from '../auth/guard.js';
import { recordAttempt } from '../auth/sessions.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { ApiError, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import {
  addMessage,
  ATTACHMENTS,
  cleanMessage,
  loadThread,
  lockMessages,
  markRead,
  messageBody,
  readBody,
  threadQuery,
  type Attachment,
  type Sender,
  type SupportEvent,
} from './conversations.js';
import { ISSUE_OPEN } from './issues.js';

/** Messages one account may send in the attempts window (15 minutes), in all its conversations together. */
export const MAX_SUPPORT_MESSAGES = 30;

/**
 * What a customer sees of a message: who on the team wrote a reply is not part of it, nor the reason the team gave for
 * a refund or a hold (D126). Notes for the team only are never loaded on this side.
 */
const CUSTOMER_COLUMNS = `m.id::text, m.sender AS "from", m.body, m.created_at AS "createdAt", m.event - 'reason' AS event,
  ${ATTACHMENTS} AS attachments`;

interface CustomerMessage {
  id: string;
  from: Sender;
  body: string | null;
  createdAt: Date;
  event: SupportEvent | null;
  attachments: Attachment[];
}

/** One of the person's reported issues: the booking it is about and whether it is still open (D126). */
const ISSUE_SUMMARY = `c.id, 'B-' || b.number AS "bookingNumber", b.id AS "bookingId", b.service_name AS "serviceName",
  b.starts_at AS "startsAt", c.reporter, ${ISSUE_OPEN} AS open`;

/**
 * "Chat with us" in the customer app (D115), and in the pro app since D126; pros booking for themselves (D64) have it
 * in both. Since D126 also the person's reported issues, each a conversation of its own. Everything is found by the
 * signed-in account, so nobody can name, read or write in another account's conversation.
 */
export async function supportCustomerRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  /** Refuses a person who wrote too much in a short time, in every conversation together. */
  async function limit(userId: string, log: { warn: (data: object) => void }) {
    if ((await recordAttempt(pool, `support-chat:${userId}`, MAX_SUPPORT_MESSAGES)).overLimit) {
      log.warn({ event: 'support_message_limited', userId });
      throw new ApiError(429, 'support_limited');
    }
  }

  /** Checked again under a lock: the account may have been suspended or closed a moment ago. */
  async function stillActive(client: PoolClient, userId: string) {
    const account = await client.query('SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL AND suspended_at IS NULL FOR SHARE', [
      userId,
    ]);
    if (!account.rowCount) throw new ApiError(401, 'unauthenticated');
  }

  app.get<{ Querystring: { before?: string; after?: string } }>(
    '/support/messages',
    { preHandler: guards.customer, schema: { querystring: threadQuery } },
    async (request) => {
      const found = await pool.query<{ id: string; readUpTo: string }>(
        `SELECT id, customer_read_id::text AS "readUpTo" FROM support_conversations WHERE user_id = $1 AND kind = 'general'`,
        [currentUser(request).id],
      );
      const conversation = found.rows[0];
      if (!conversation) return { messages: [], hasMore: false, readUpTo: '0' };
      const thread = await loadThread<CustomerMessage>(pool, conversation.id, CUSTOMER_COLUMNS, request.query, 'customer');
      return { ...thread, readUpTo: conversation.readUpTo };
    },
  );

  // The only way a "Chat with us" conversation comes to be: the person's first message makes it, in the same transaction.
  app.post<{ Body: { body: string } }>(
    '/support/messages',
    { preHandler: guards.customer, schema: { body: messageBody } },
    async (request, reply) => {
      const userId = currentUser(request).id;
      const body = cleanMessage(request.body.body);
      await limit(userId, request.log);
      const { conversationId, message } = await withTransaction(pool, async (client) => {
        await lockMessages(client);
        await stillActive(client, userId);
        // Two first messages at the same moment share one conversation.
        const conversation = onlyRow(
          await client.query<{ id: string }>(
            `INSERT INTO support_conversations (user_id) VALUES ($1)
             ON CONFLICT (user_id) WHERE kind = 'general' DO UPDATE SET user_id = EXCLUDED.user_id RETURNING id`,
            [userId],
          ),
        );
        const added = await addMessage(client, { conversationId: conversation.id, sender: 'customer', authorId: null, body });
        return { conversationId: conversation.id, message: added };
      });
      request.log.info({ event: 'support_message_received', conversationId });
      return reply.code(201).send({ message });
    },
  );

  app.post<{ Body: { upTo: string } }>(
    '/support/read',
    { preHandler: guards.customer, schema: { body: readBody } },
    async (request, reply) => {
      // Without a conversation there is nothing to mark.
      await markRead(pool, 'customer', { userId: currentUser(request).id }, request.body.upTo);
      return reply.code(204).send();
    },
  );

  // ---------- Reported issues (D126) ----------

  // The person's reported issues, newest message first, with what the team wrote that they have not read.
  app.get('/support/issues', { preHandler: guards.customer }, async (request) => {
    const rows = await pool.query(
      `SELECT ${ISSUE_SUMMARY}, c.last_message_at AS "lastMessageAt",
         (SELECT count(*)::int FROM support_messages n
          WHERE n.conversation_id = c.id AND n.sender <> 'customer' AND NOT n.team_only AND n.id > c.customer_read_id) AS unread
       FROM support_conversations c JOIN bookings b ON b.id = c.booking_id
       WHERE c.user_id = $1 AND c.kind = 'issue'
       ORDER BY c.last_message_id DESC LIMIT 100`,
      [currentUser(request).id],
    );
    return { issues: rows.rows };
  });

  /** One of the person's reported issues, or 404: nobody can name another account's conversation. */
  async function ownIssue(conversationId: string, userId: string) {
    const found = await pool.query<{ id: string; readUpTo: string; bookingId: string }>(
      `SELECT ${ISSUE_SUMMARY}, c.customer_read_id::text AS "readUpTo"
       FROM support_conversations c JOIN bookings b ON b.id = c.booking_id
       WHERE c.id = $1 AND c.user_id = $2 AND c.kind = 'issue'`,
      [conversationId, userId],
    );
    const issue = found.rows[0];
    if (!issue) throw notFound();
    return issue;
  }

  app.get<{ Params: { id: string }; Querystring: { before?: string; after?: string } }>(
    '/support/issues/:id',
    { preHandler: guards.customer, schema: { params: uuidParams, querystring: threadQuery } },
    async (request) => {
      const { readUpTo, ...issue } = await ownIssue(request.params.id, currentUser(request).id);
      const thread = await loadThread<CustomerMessage>(pool, request.params.id, CUSTOMER_COLUMNS, request.query, 'customer');
      return { issue, ...thread, readUpTo };
    },
  );

  // A reply in a reported issue's conversation: no separate support chat is needed. Resolved issues can still be
  // answered; the team reopens one when it needs to.
  app.post<{ Params: { id: string }; Body: { body: string } }>(
    '/support/issues/:id/messages',
    { preHandler: guards.customer, schema: { params: uuidParams, body: messageBody } },
    async (request, reply) => {
      const userId = currentUser(request).id;
      const body = cleanMessage(request.body.body);
      await ownIssue(request.params.id, userId);
      await limit(userId, request.log);
      const message = await withTransaction(pool, async (client) => {
        await lockMessages(client);
        await stillActive(client, userId);
        return addMessage(client, { conversationId: request.params.id, sender: 'customer', authorId: null, body });
      });
      request.log.info({ event: 'support_message_received', conversationId: request.params.id });
      return reply.code(201).send({ message });
    },
  );

  app.post<{ Params: { id: string }; Body: { upTo: string } }>(
    '/support/issues/:id/read',
    { preHandler: guards.customer, schema: { params: uuidParams, body: readBody } },
    async (request, reply) => {
      if (!(await markRead(pool, 'customer', { conversationId: request.params.id, userId: currentUser(request).id }, request.body.upTo))) {
        throw notFound();
      }
      return reply.code(204).send();
    },
  );
}
