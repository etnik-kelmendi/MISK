import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { conflict, forbidden, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { messages as texts } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { MEMBER_NAME } from '../settings/activity.js';
import { readSingleFile, storeUpload } from '../uploads/uploads.js';
import {
  addMessage,
  ATTACHMENTS,
  cleanMessage,
  loadThread,
  lockMessages,
  markRead,
  messageBody,
  messageId,
  readBody,
  threadQuery,
  withoutNul,
  type AddedMessage,
  type Attachment,
  type ConversationKind,
  type Sender,
  type SupportEvent,
} from './conversations.js';
import { ISSUE_OPEN, issueLink, loadIssueDetails, seesConversations, type Reporter } from './issues.js';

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
/** Where a reply leads in the pro app (D126): pros have "Chat with us" in the app too. */
export const PRO_SUPPORT_CHAT_LINK = '/pro/profile/help/chat';

const AUTHOR_NAME = `(SELECT ${MEMBER_NAME} FROM users a WHERE a.id = m.author_id)`;
const TEAM_COLUMNS = `m.id::text, m.sender AS "from", m.body, m.created_at AS "createdAt", ${AUTHOR_NAME} AS "authorName",
  m.event, m.team_only AS "teamOnly", ${ATTACHMENTS} AS attachments`;

interface TeamMessage {
  id: string;
  from: Sender;
  body: string | null;
  createdAt: Date;
  authorName: string | null;
  event: SupportEvent | null;
  teamOnly: boolean;
  attachments: Attachment[];
}

/**
 * The person behind a conversation: a closed account has no name or picture left (D87). Their account type tells
 * customers from pros (D126).
 */
const PERSON = `
  u.first_name AS "firstName",
  u.last_name AS "lastName",
  CASE WHEN u.disabled_at IS NULL THEN pp.photo_upload_id END AS "photoId",
  CASE WHEN u.disabled_at IS NOT NULL THEN 'closed' WHEN u.suspended_at IS NOT NULL THEN 'suspended' ELSE 'active' END AS account,
  u.role AS "accountType"`;
const PERSON_FROM = 'JOIN users u ON u.id = c.user_id LEFT JOIN pro_profiles pp ON pp.user_id = u.id';
const UNREAD = `(SELECT count(*)::int FROM support_messages n
  WHERE n.conversation_id = c.id AND n.sender = 'customer' AND n.id > c.team_read_id)`;
/** A reported issue's booking and whether it is open, for the list (D126); null for "Chat with us". */
const ISSUE_ROW = `CASE WHEN c.kind = 'issue' THEN json_build_object('bookingId', b.id, 'bookingNumber', 'B-' || b.number,
  'serviceName', b.service_name, 'reporter', c.reporter, 'open', ${ISSUE_OPEN}) END`;

/** The text to look for, with LIKE's own characters taken literally. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

const kindQuery = { type: 'string', enum: ['general', 'issue'] } as const;

/**
 * Support in the control panel (D115, D123): the conversations customers and pros started with "Chat with us" and,
 * since D126, the reported issues, each newest message first, and the team's replies. There is no way to start one
 * here: a reply needs a conversation that exists. Managing a reported issue is in issue-routes.ts.
 */
export async function supportAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  const role = (request: FastifyRequest) => currentUser(request).adminRole ?? null;

  /** Finance opens reported issues only (D126): someone's "Chat with us" stays with the roles that answer it. */
  async function mayOpen(request: FastifyRequest, conversationId: string) {
    if (seesConversations(role(request))) return;
    const found = await pool.query<{ kind: ConversationKind }>('SELECT kind FROM support_conversations WHERE id = $1', [conversationId]);
    const kind = found.rows[0]?.kind;
    if (!kind) throw notFound();
    if (kind !== 'issue') throw forbidden('no_access');
  }

  // Pages start after the last row of the previous one ("before" its newest message), so a conversation that moves
  // to the top meanwhile never makes another one appear twice or get lost. `kind` is the tab: Conversations or
  // Reported issues, where a booking number finds its issue too.
  app.get<{ Querystring: { q?: string; before?: string; kind?: ConversationKind } }>(
    '/admin/support/conversations',
    {
      preHandler: guards.admin,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { q: { type: 'string', maxLength: 100 }, before: messageId, kind: kindQuery },
        },
      },
    },
    async (request) => {
      const kind = request.query.kind ?? 'general';
      if (kind === 'general' && !seesConversations(role(request))) throw forbidden('no_access');
      const q = escapeLike(withoutNul(request.query.q ?? '').trim().replace(/\s+/g, ' '));
      const rows = await pool.query(
        `SELECT c.id, c.kind, ${PERSON}, c.last_message_id::text AS "lastMessageId", c.last_message_at AS "lastMessageAt",
           m.sender AS "lastFrom", left(m.body, ${PREVIEW_LENGTH}) AS preview, m.event AS "lastEvent", ${UNREAD} AS unread,
           ${ISSUE_ROW} AS issue
         FROM support_conversations c ${PERSON_FROM}
         JOIN support_messages m ON m.id = c.last_message_id
         LEFT JOIN bookings b ON b.id = c.booking_id
         WHERE c.kind = $3
           AND ($1::text = '' OR concat_ws(' ', u.first_name, u.last_name) ILIKE '%' || $1::text || '%'
             OR ('B-' || b.number) ILIKE '%' || $1::text || '%')
           AND ($2::bigint IS NULL OR c.last_message_id < $2::bigint)
         ORDER BY c.last_message_id DESC LIMIT ${SUPPORT_PAGE_SIZE + 1}`,
        [q, request.query.before ?? null, kind],
      );
      return { conversations: rows.rows.slice(0, SUPPORT_PAGE_SIZE), hasMore: rows.rows.length > SUPPORT_PAGE_SIZE };
    },
  );

  // Every open page of the control panel checks this: the unread count, also per tab (D126), the newest incoming
  // message, and, since the last check (`after`), the newest unread message of each conversation with one, for the
  // notification. A new report is a message from the person, so it is counted and announced once, like any other.
  app.get<{ Querystring: { after?: string } }>(
    '/admin/support/unread',
    {
      preHandler: guards.admin,
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { after: messageId } } },
    },
    async (request) =>
      onlyRow(
        // One statement, so the counts, the newest message and the arrivals belong to the same moment.
        await pool.query(
          // The tabs count open cases (D133): conversations waiting for the team (unread), and reported issues not resolved.
          `SELECT counts.general + counts.issues AS unread, counts.general AS "unreadGeneral", counts.issues AS "unreadIssues",
             (SELECT count(*)::int FROM support_conversations c
              WHERE $2 AND c.kind = 'general' AND c.last_customer_message_id > c.team_read_id) AS "openGeneral",
             (SELECT count(*)::int FROM support_conversations c WHERE c.kind = 'issue' AND ${ISSUE_OPEN}) AS "openIssues",
             (SELECT COALESCE(max(last_customer_message_id), 0)::text FROM support_conversations c WHERE $2 OR c.kind = 'issue') AS "newestId",
             COALESCE((
               SELECT json_agg(json_build_object('id', a.id::text, 'conversationId', a.conversation_id, 'kind', a.kind,
                 'firstName', a.first_name, 'lastName', a.last_name, 'photoId', a.photo_id, 'preview', a.preview) ORDER BY a.id DESC)
               FROM (
                 SELECT m.id, c.id AS conversation_id, c.kind, u.first_name, u.last_name,
                   CASE WHEN u.disabled_at IS NULL THEN pp.photo_upload_id END AS photo_id, left(m.body, ${PREVIEW_LENGTH}) AS preview
                 FROM support_conversations c ${PERSON_FROM}
                 JOIN support_messages m ON m.id = c.last_customer_message_id
                 WHERE c.last_customer_message_id > $1::bigint AND c.last_customer_message_id > c.team_read_id AND ($2 OR c.kind = 'issue')
                 ORDER BY m.id DESC LIMIT ${ARRIVED_LIMIT}
               ) a
             ), '[]'::json) AS arrived
           FROM (
             SELECT count(*) FILTER (WHERE c.kind = 'general')::int AS general, count(*) FILTER (WHERE c.kind = 'issue')::int AS issues
             FROM support_conversations c
             JOIN support_messages m ON m.conversation_id = c.id AND m.sender = 'customer' AND m.id > c.team_read_id
             WHERE c.last_customer_message_id > c.team_read_id AND ($2 OR c.kind = 'issue')
           ) counts`,
          [request.query.after ?? null, seesConversations(role(request))],
        ),
      ),
  );

  // One conversation: who it is with and how to reach them, and for a reported issue its booking and what the team
  // may do about it now (D126).
  app.get<{ Params: { id: string }; Querystring: { before?: string; after?: string } }>(
    '/admin/support/conversations/:id',
    { preHandler: guards.admin, schema: { params: uuidParams, querystring: threadQuery } },
    async (request) => {
      await mayOpen(request, request.params.id);
      const found = await pool.query<{ readUpTo: string; kind: ConversationKind }>(
        `SELECT c.id, c.kind, ${PERSON},
           CASE WHEN u.disabled_at IS NULL THEN u.email END AS email, CASE WHEN u.disabled_at IS NULL THEN u.phone END AS phone,
           c.team_read_id::text AS "readUpTo"
         FROM support_conversations c ${PERSON_FROM} WHERE c.id = $1`,
        [request.params.id],
      );
      const row = found.rows[0];
      if (!row) throw notFound();
      const { readUpTo, ...conversation } = row;
      const [thread, issue] = await Promise.all([
        loadThread<TeamMessage>(pool, request.params.id, TEAM_COLUMNS, request.query),
        row.kind === 'issue' ? loadIssueDetails(pool, request.params.id, role(request)) : null,
      ]);
      return { conversation: { ...conversation, issue }, ...thread, readUpTo };
    },
  );

  app.post<{ Params: { id: string }; Body: { upTo: string } }>(
    '/admin/support/conversations/:id/read',
    { preHandler: guards.admin, schema: { params: uuidParams, body: readBody } },
    async (request, reply) => {
      await mayOpen(request, request.params.id);
      if (!(await markRead(pool, 'team', { conversationId: request.params.id }, request.body.upTo))) throw notFound();
      return reply.code(204).send();
    },
  );

  /**
   * Saves the team's message (text, or a file) and tells the person. Call it under lockMessages. The app and push for
   * every message; a text (or an email without a phone) for the first of several in a row, so a conversation does not
   * cost a text each (like the booking chat, D67). A suspended person cannot open the app, so every message goes out to
   * them by text and by email.
   */
  async function sendTeamMessage(
    client: PoolClient,
    conversationId: string,
    adminId: string,
    content: { body: string; attachments?: undefined } | { body: null; attachments: string[] },
  ): Promise<AddedMessage & { authorName: string | null }> {
    const found = await client.query<{
      userId: string;
      firstName: string | null;
      hasPhone: boolean;
      suspended: boolean;
      closed: boolean;
      kind: ConversationKind;
      reporter: Reporter | null;
      role: string | null;
    }>(
      `SELECT u.id AS "userId", u.first_name AS "firstName", u.phone IS NOT NULL AS "hasPhone",
         u.suspended_at IS NOT NULL AS suspended, u.disabled_at IS NOT NULL AS closed, c.kind, c.reporter, u.role
       FROM support_conversations c JOIN users u ON u.id = c.user_id WHERE c.id = $1 FOR SHARE OF u`,
      [conversationId],
    );
    const person = found.rows[0];
    if (!person) throw notFound();
    if (person.closed) throw conflict('support_closed');
    const added = await addMessage(client, {
      conversationId,
      sender: 'team',
      authorId: adminId,
      body: content.body,
      attachments: content.attachments ?? [],
    });
    const recent = await client.query(
      `SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'support_reply' AND channel IN ('sms', 'email')
         AND created_at > now() - make_interval(mins => $2) LIMIT 1`,
      [person.userId, REPLY_NOTICE_MINUTES],
    );
    const tell = person.suspended || !recent.rowCount;
    const link =
      person.kind === 'issue' && person.reporter
        ? issueLink(person.reporter, conversationId)
        : person.role === 'pro'
          ? PRO_SUPPORT_CHAT_LINK
          : SUPPORT_CHAT_LINK;
    const text = content.body === null ? texts.supportFile() : texts.supportReply(content.body, person.suspended);
    await enqueue(client, person.userId, 'support_reply', text, {
      channels: { push: !person.suspended, sms: tell && person.hasPhone, email: tell && (!person.hasPhone || person.suspended) },
      email: {
        subject: 'MISK support replied',
        text: replyEmail(content.body, person.firstName, person.suspended, person.kind === 'issue' ? 'issue' : 'chat'),
      },
      link,
    });
    const author = await client.query<{ name: string | null }>(`SELECT ${MEMBER_NAME} AS name FROM users WHERE id = $1`, [adminId]);
    return { ...added, authorName: author.rows[0]?.name ?? null };
  }

  app.post<{ Params: { id: string }; Body: { body: string } }>(
    '/admin/support/conversations/:id/messages',
    { preHandler: guards.admin, schema: { params: uuidParams, body: messageBody } },
    async (request, reply) => {
      const admin = currentUser(request);
      const body = cleanMessage(request.body.body);
      await mayOpen(request, request.params.id);
      const message = await withTransaction(pool, async (client) => {
        await lockMessages(client);
        return sendTeamMessage(client, request.params.id, admin.id, { body });
      });
      // Never the text itself: conversations are private and do not belong in the server's log.
      request.log.info({ event: 'support_reply_sent', conversationId: request.params.id, by: admin.id });
      return reply.code(201).send({ message });
    },
  );

  // A file the team sends (D126): one photo (JPEG or PNG) or PDF of up to 8 MB, as multipart form data. Only the team
  // and the person of the conversation can open it.
  app.post<{ Params: { id: string } }>(
    '/admin/support/conversations/:id/attachments',
    { preHandler: guards.admin, schema: { params: uuidParams } },
    async (request, reply) => {
      const admin = currentUser(request);
      await mayOpen(request, request.params.id);
      const content = await readSingleFile(request);
      const message = await withTransaction(pool, async (client) => {
        await lockMessages(client);
        const exists = await client.query('SELECT 1 FROM support_conversations WHERE id = $1', [request.params.id]);
        if (!exists.rowCount) throw notFound();
        const upload = await storeUpload(client, ctx.storage, { ownerId: admin.id, kind: 'document', content });
        return sendTeamMessage(client, request.params.id, admin.id, { body: null, attachments: [upload.id] });
      });
      request.log.info({ event: 'support_file_sent', conversationId: request.params.id, by: admin.id });
      return reply.code(201).send({ message });
    },
  );
}

/** The email version of a message, in full. A suspended person cannot answer in the app, so it does not say so. */
function replyEmail(body: string | null, firstName: string | null, suspended: boolean, where: 'chat' | 'issue'): string {
  const answer =
    where === 'issue'
      ? 'You can answer in the MISK app under Profile, Help & support, Reported issues.'
      : 'You can answer in the MISK app under Profile, Help & support, Chat with us.';
  return [
    `Hello ${firstName?.trim() || 'there'},`,
    body === null ? 'MISK support sent you a file. Open the MISK app to see it.' : `MISK support replied to your message:\n\n${body}`,
    ...(suspended ? [] : [answer]),
    'MISK support',
  ].join('\n\n');
}
