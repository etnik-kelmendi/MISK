import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import { recordAttempt } from '../auth/sessions.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import {
  addMessage,
  cleanMessage,
  loadThread,
  lockMessages,
  markRead,
  messageBody,
  readBody,
  threadQuery,
  type Sender,
} from './conversations.js';

/** Messages one account may send in the attempts window (15 minutes). */
export const MAX_SUPPORT_MESSAGES = 30;

/** What a customer sees of a message: who on the team wrote a reply is not part of it. */
const CUSTOMER_COLUMNS = `m.id::text, m.sender AS "from", m.body, m.created_at AS "createdAt"`;

interface CustomerMessage {
  id: string;
  from: Sender;
  body: string;
  createdAt: Date;
}

/**
 * "Chat with us" in the customer app (D115). Everything is found by the signed-in account, so nobody can name, read
 * or write in another account's conversation. Pros booking for themselves (D64) have it too.
 */
export async function supportCustomerRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  app.get<{ Querystring: { before?: string; after?: string } }>(
    '/support/messages',
    { preHandler: guards.customer, schema: { querystring: threadQuery } },
    async (request) => {
      const found = await pool.query<{ id: string; readUpTo: string }>(
        'SELECT id, customer_read_id::text AS "readUpTo" FROM support_conversations WHERE user_id = $1',
        [currentUser(request).id],
      );
      const conversation = found.rows[0];
      if (!conversation) return { messages: [], hasMore: false, readUpTo: '0' };
      const thread = await loadThread<CustomerMessage>(pool, conversation.id, CUSTOMER_COLUMNS, request.query);
      return { ...thread, readUpTo: conversation.readUpTo };
    },
  );

  // The only way a conversation comes to be: the customer's first message makes it, in the same transaction.
  app.post<{ Body: { body: string } }>(
    '/support/messages',
    { preHandler: guards.customer, schema: { body: messageBody } },
    async (request, reply) => {
      const userId = currentUser(request).id;
      const body = cleanMessage(request.body.body);
      if ((await recordAttempt(pool, `support-chat:${userId}`, MAX_SUPPORT_MESSAGES)).overLimit) {
        request.log.warn({ event: 'support_message_limited', userId });
        throw new ApiError(429, 'support_limited');
      }
      const { conversationId, message } = await withTransaction(pool, async (client) => {
        await lockMessages(client);
        // Checked again under a lock: the account may have been suspended or closed a moment ago.
        const account = await client.query(
          'SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL AND suspended_at IS NULL FOR SHARE',
          [userId],
        );
        if (!account.rowCount) throw new ApiError(401, 'unauthenticated');
        // Two first messages at the same moment share one conversation.
        const conversation = onlyRow(
          await client.query<{ id: string }>(
            `INSERT INTO support_conversations (user_id) VALUES ($1)
             ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING id`,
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
}
