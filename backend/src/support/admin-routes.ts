import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { messages as texts } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { MEMBER_NAME } from '../settings/activity.js';
import {
  addMessage,
  cleanMessage,
  loadThread,
  lockMessages,
  markRead,
  messageBody,
  messageId,
  readBody,
  threadQuery,
  withoutNul,
  type Sender,
} from './conversations.js';

/** Conversations the list loads at once; "Show more" loads the next ones. */
export const SUPPORT_PAGE_SIZE = 25;
/** The list and the notification show this much of a message. */
const PREVIEW_LENGTH = 160;
/** A notification is shown for at most this many conversations at a time. */
const ARRIVED_LIMIT = 5;
/** Several replies in a row text or email the customer once in this time; each still reaches the app. */
export const REPLY_NOTICE_MINUTES = 30;
/** Where a reply leads in the customer app. */
export const SUPPORT_CHAT_LINK = '/profile/help/chat';

const AUTHOR_NAME = `(SELECT ${MEMBER_NAME} FROM users a WHERE a.id = m.author_id)`;
const TEAM_COLUMNS = `m.id::text, m.sender AS "from", m.body, m.created_at AS "createdAt", ${AUTHOR_NAME} AS "authorName"`;

interface TeamMessage {
  id: string;
  from: Sender;
  body: string;
  createdAt: Date;
  authorName: string | null;
}

/** The person behind a conversation: a closed account has no name or picture left (D87). */
const PERSON = `
  u.first_name AS "firstName",
  u.last_name AS "lastName",
  CASE WHEN u.disabled_at IS NULL THEN pp.photo_upload_id END AS "photoId",
  CASE WHEN u.disabled_at IS NOT NULL THEN 'closed' WHEN u.suspended_at IS NOT NULL THEN 'suspended' ELSE 'active' END AS account`;
const PERSON_FROM = 'JOIN users u ON u.id = c.user_id LEFT JOIN pro_profiles pp ON pp.user_id = u.id';
const UNREAD = `(SELECT count(*)::int FROM support_messages n
  WHERE n.conversation_id = c.id AND n.sender = 'customer' AND n.id > c.team_read_id)`;

/** The text to look for, with LIKE's own characters taken literally. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

/**
 * Settings, Support in the control panel (D115): the conversations customers started, newest message first, and the
 * team's replies. There is no way to start one here: a reply needs a conversation that exists.
 */
export async function supportAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  // Pages start after the last row of the previous one ("before" its newest message), so a conversation that moves
  // to the top meanwhile never makes another one appear twice or get lost.
  app.get<{ Querystring: { q?: string; before?: string } }>(
    '/admin/support/conversations',
    {
      preHandler: guards.admin,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { q: { type: 'string', maxLength: 100 }, before: messageId },
        },
      },
    },
    async (request) => {
      const q = escapeLike(withoutNul(request.query.q ?? '').trim().replace(/\s+/g, ' '));
      const rows = await pool.query(
        `SELECT c.id, ${PERSON}, c.last_message_id::text AS "lastMessageId", c.last_message_at AS "lastMessageAt",
           m.sender AS "lastFrom", left(m.body, ${PREVIEW_LENGTH}) AS preview, ${UNREAD} AS unread
         FROM support_conversations c ${PERSON_FROM}
         JOIN support_messages m ON m.id = c.last_message_id
         WHERE ($1::text = '' OR concat_ws(' ', u.first_name, u.last_name) ILIKE '%' || $1::text || '%')
           AND ($2::bigint IS NULL OR c.last_message_id < $2::bigint)
         ORDER BY c.last_message_id DESC LIMIT ${SUPPORT_PAGE_SIZE + 1}`,
        [q, request.query.before ?? null],
      );
      return { conversations: rows.rows.slice(0, SUPPORT_PAGE_SIZE), hasMore: rows.rows.length > SUPPORT_PAGE_SIZE };
    },
  );

  // Every open page of the control panel checks this: the unread count, the newest incoming message, and, since the
  // last check (`after`), the newest unread message of each conversation with one, for the notification.
  app.get<{ Querystring: { after?: string } }>(
    '/admin/support/unread',
    {
      preHandler: guards.admin,
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { after: messageId } } },
    },
    async (request) =>
      onlyRow(
        // One statement, so the count, the newest message and the arrivals belong to the same moment.
        await pool.query(
          `SELECT
             (SELECT count(*)::int FROM support_conversations c
                JOIN support_messages m ON m.conversation_id = c.id AND m.sender = 'customer' AND m.id > c.team_read_id
              WHERE c.last_customer_message_id > c.team_read_id) AS unread,
             (SELECT COALESCE(max(last_customer_message_id), 0)::text FROM support_conversations) AS "newestId",
             COALESCE((
               SELECT json_agg(json_build_object('id', a.id::text, 'conversationId', a.conversation_id, 'firstName', a.first_name,
                 'lastName', a.last_name, 'photoId', a.photo_id, 'preview', a.preview) ORDER BY a.id DESC)
               FROM (
                 SELECT m.id, c.id AS conversation_id, u.first_name, u.last_name,
                   CASE WHEN u.disabled_at IS NULL THEN pp.photo_upload_id END AS photo_id, left(m.body, ${PREVIEW_LENGTH}) AS preview
                 FROM support_conversations c ${PERSON_FROM}
                 JOIN support_messages m ON m.id = c.last_customer_message_id
                 WHERE c.last_customer_message_id > $1::bigint AND c.last_customer_message_id > c.team_read_id
                 ORDER BY m.id DESC LIMIT ${ARRIVED_LIMIT}
               ) a
             ), '[]'::json) AS arrived`,
          [request.query.after ?? null],
        ),
      ),
  );

  app.get<{ Params: { id: string }; Querystring: { before?: string; after?: string } }>(
    '/admin/support/conversations/:id',
    { preHandler: guards.admin, schema: { params: uuidParams, querystring: threadQuery } },
    async (request) => {
      const found = await pool.query<{ readUpTo: string }>(
        `SELECT c.id, ${PERSON}, c.team_read_id::text AS "readUpTo"
         FROM support_conversations c ${PERSON_FROM} WHERE c.id = $1`,
        [request.params.id],
      );
      const row = found.rows[0];
      if (!row) throw notFound();
      const { readUpTo, ...conversation } = row;
      const thread = await loadThread<TeamMessage>(pool, request.params.id, TEAM_COLUMNS, request.query);
      return { conversation, ...thread, readUpTo };
    },
  );

  app.post<{ Params: { id: string }; Body: { upTo: string } }>(
    '/admin/support/conversations/:id/read',
    { preHandler: guards.admin, schema: { params: uuidParams, body: readBody } },
    async (request, reply) => {
      if (!(await markRead(pool, 'team', { conversationId: request.params.id }, request.body.upTo))) throw notFound();
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string }; Body: { body: string } }>(
    '/admin/support/conversations/:id/messages',
    { preHandler: guards.admin, schema: { params: uuidParams, body: messageBody } },
    async (request, reply) => {
      const admin = currentUser(request);
      const body = cleanMessage(request.body.body);
      const message = await withTransaction(pool, async (client) => {
        await lockMessages(client);
        const found = await client.query<{
          userId: string;
          firstName: string | null;
          hasPhone: boolean;
          suspended: boolean;
          closed: boolean;
        }>(
          `SELECT u.id AS "userId", u.first_name AS "firstName", u.phone IS NOT NULL AS "hasPhone",
             u.suspended_at IS NOT NULL AS suspended, u.disabled_at IS NOT NULL AS closed
           FROM support_conversations c JOIN users u ON u.id = c.user_id WHERE c.id = $1 FOR SHARE OF u`,
          [request.params.id],
        );
        const customer = found.rows[0];
        if (!customer) throw notFound();
        if (customer.closed) throw conflict('support_closed');
        const added = await addMessage(client, { conversationId: request.params.id, sender: 'team', authorId: admin.id, body });
        // The app and push for every reply; a text (or an email without a phone) for the first of several in a row,
        // so a conversation does not cost a text each (like the booking chat, D67). A suspended person cannot open
        // the app, so every reply goes out to them by text and by email.
        const recent = await client.query(
          `SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'support_reply' AND channel IN ('sms', 'email')
             AND created_at > now() - make_interval(mins => $2) LIMIT 1`,
          [customer.userId, REPLY_NOTICE_MINUTES],
        );
        const tell = customer.suspended || !recent.rowCount;
        await enqueue(client, customer.userId, 'support_reply', texts.supportReply(body, customer.suspended), {
          channels: { push: !customer.suspended, sms: tell && customer.hasPhone, email: tell && (!customer.hasPhone || customer.suspended) },
          email: { subject: 'MISK support replied', text: replyEmail(body, customer.firstName, customer.suspended) },
          link: SUPPORT_CHAT_LINK,
        });
        const author = await client.query<{ name: string | null }>(`SELECT ${MEMBER_NAME} AS name FROM users WHERE id = $1`, [admin.id]);
        return { ...added, authorName: author.rows[0]?.name ?? null };
      });
      // Never the text itself: conversations are private and do not belong in the server's log.
      request.log.info({ event: 'support_reply_sent', conversationId: request.params.id, by: admin.id });
      return reply.code(201).send({ message });
    },
  );
}

/** The email version of a reply, in full. A suspended person cannot answer in the app, so it does not say so. */
function replyEmail(body: string, firstName: string | null, suspended: boolean): string {
  return [
    `Hello ${firstName?.trim() || 'there'},`,
    `MISK support replied to your message:\n\n${body}`,
    ...(suspended ? [] : ['You can answer in the MISK app under Profile, Help & support, Chat with us.']),
    'MISK support',
  ].join('\n\n');
}
