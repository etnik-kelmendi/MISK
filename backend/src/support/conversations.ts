import type { PoolClient } from 'pg';
import { onlyRow, type Queryable } from '../db.js';
import { badRequest } from '../errors.js';

/**
 * The support chat (D115): one conversation per account, started by the customer's first message and answered by
 * the team under Support. Since D126 a reported problem is a conversation too, one per booking and person who reported
 * it (kind 'issue'). What the customer's and the team's routes share is here.
 */
export const SUPPORT_MESSAGE_MAX = 2000;
/** Messages loaded at once; earlier ones are loaded page by page. */
export const THREAD_PAGE_SIZE = 50;
/** New messages an open chat takes at once; the next check takes the rest. */
const NEW_MESSAGES_LIMIT = 100;

/** A message id in a request: at most 18 digits, so it always fits the database's bigint. */
export const messageId = { type: 'string', pattern: '^[0-9]{1,18}$' } as const;

export const messageBody = {
  type: 'object',
  required: ['body'],
  additionalProperties: false,
  properties: { body: { type: 'string', minLength: 1, maxLength: SUPPORT_MESSAGE_MAX, pattern: '\\S' } },
} as const;

export const readBody = {
  type: 'object',
  required: ['upTo'],
  additionalProperties: false,
  properties: { upTo: messageId },
} as const;

export const threadQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { before: messageId, after: messageId },
} as const;

/** 'customer' is the account the conversation is with, customer or pro; 'system' says what the team did (D126). */
export type Sender = 'customer' | 'team' | 'system';
export type ConversationKind = 'general' | 'issue';

/**
 * What a report or a system message is about (D126), worded by each app in its own language: the report that started
 * a reported issue, and what the team did about it. Amounts are euro cents.
 */
export type SupportEvent =
  | { type: 'report'; reporter: 'customer' | 'pro'; reason?: string }
  | { type: 'refund'; amountCents: number; full: boolean; reason?: string }
  | { type: 'hold'; reason?: string }
  | { type: 'release' }
  | { type: 'revisit'; startsAt: string; note?: string }
  | { type: 'resolved' }
  | { type: 'reopened' };

export interface Attachment {
  id: string;
  mime: string;
}

/** A message's photos and files, oldest first. `m` is the message. */
export const ATTACHMENTS = `COALESCE((
  SELECT json_agg(json_build_object('id', a.upload_id, 'mime', up.mime) ORDER BY a.created_at, a.upload_id)
  FROM support_message_attachments a JOIN uploads up ON up.id = a.upload_id WHERE a.message_id = m.id), '[]'::json)`;

/** Plain text without the NUL character, which the database cannot store. */
export const withoutNul = (text: string) => text.replaceAll('\0', '');

/** The message as it is saved: trimmed, and never empty. */
export function cleanMessage(text: string): string {
  const body = withoutNul(text).trim();
  if (!body) throw badRequest('validation_failed');
  return body;
}

/**
 * Saves messages one after the other, so a message with a higher id is always a later one: the team's list, the
 * read marks and "what is new since" all rely on it. Held until the transaction ends.
 */
export async function lockMessages(client: PoolClient): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('support_messages'))");
}

export interface AddedMessage {
  id: string;
  from: Sender;
  body: string | null;
  createdAt: Date;
  event: SupportEvent | null;
  attachments: Attachment[];
}

/**
 * Adds a message to a conversation and moves the conversation to the top. Call it under lockMessages. A system
 * message or a report has an `event`; `teamOnly` keeps a message from the person (D126); `attachments` are uploads
 * already stored.
 */
export async function addMessage(
  client: PoolClient,
  input: {
    conversationId: string;
    sender: Sender;
    authorId: string | null;
    body: string | null;
    event?: SupportEvent | null;
    teamOnly?: boolean;
    attachments?: string[];
  },
): Promise<AddedMessage> {
  const message = onlyRow(
    await client.query<Omit<AddedMessage, 'attachments'>>(
      `INSERT INTO support_messages (conversation_id, sender, author_id, body, event, team_only) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id::text, sender AS "from", body, created_at AS "createdAt", event`,
      [
        input.conversationId,
        input.sender,
        input.authorId,
        input.body,
        input.event ? JSON.stringify(input.event) : null,
        input.teamOnly ?? false,
      ],
    ),
  );
  const attachments = await addAttachments(client, message.id, input.attachments ?? []);
  await client.query(
    `UPDATE support_conversations c SET last_message_id = m.id, last_message_at = m.created_at,
       last_customer_message_id = CASE WHEN m.sender = 'customer' THEN m.id ELSE c.last_customer_message_id END
     FROM support_messages m WHERE c.id = m.conversation_id AND m.id = $1::bigint`,
    [message.id],
  );
  return { ...message, attachments };
}

/** Adds stored uploads to a message, e.g. a photo the customer adds to their report later (D126). */
export async function addAttachments(db: Queryable, messageId: string, uploadIds: string[]): Promise<Attachment[]> {
  if (uploadIds.length === 0) return [];
  const added = await db.query<Attachment>(
    `WITH added AS (
       INSERT INTO support_message_attachments (message_id, upload_id) SELECT $1::bigint, unnest($2::uuid[])
       ON CONFLICT DO NOTHING RETURNING upload_id, created_at
     )
     SELECT a.upload_id AS id, up.mime FROM added a JOIN uploads up ON up.id = a.upload_id ORDER BY a.created_at, a.upload_id`,
    [messageId, uploadIds],
  );
  return added.rows;
}

/**
 * One page of a conversation, oldest first: the newest messages, those `before` a message (earlier history), or
 * those `after` one (new since the last check). `columns` is what this side may see of a message; the person never
 * gets the team's own notes (team_only, D126).
 */
export async function loadThread<T extends object>(
  db: Queryable,
  conversationId: string,
  columns: string,
  page: { before?: string; after?: string },
  side: 'customer' | 'team' = 'team',
): Promise<{ messages: T[]; hasMore: boolean }> {
  if (page.before !== undefined && page.after !== undefined) throw badRequest('validation_failed');
  const visible = side === 'customer' ? 'AND NOT m.team_only' : '';
  if (page.after !== undefined) {
    const newer = await db.query<T>(
      `SELECT ${columns} FROM support_messages m WHERE m.conversation_id = $1 AND m.id > $2::bigint ${visible}
       ORDER BY m.id LIMIT ${NEW_MESSAGES_LIMIT}`,
      [conversationId, page.after],
    );
    return { messages: newer.rows, hasMore: false };
  }
  const rows = await db.query<T>(
    `SELECT ${columns} FROM support_messages m
     WHERE m.conversation_id = $1 AND ($2::bigint IS NULL OR m.id < $2::bigint) ${visible}
     ORDER BY m.id DESC LIMIT ${THREAD_PAGE_SIZE + 1}`,
    [conversationId, page.before ?? null],
  );
  return { messages: rows.rows.slice(0, THREAD_PAGE_SIZE).reverse(), hasMore: rows.rows.length > THREAD_PAGE_SIZE };
}

/**
 * Marks a conversation read up to the newest message that side had on screen. It never goes back, and never past
 * the conversation's own messages, so a message arriving meanwhile stays unread. False when there is none. A person
 * names their conversation: their "Chat with us" (`userId` only), or one of their reported issues (both, D126).
 */
export async function markRead(
  db: Queryable,
  side: 'customer' | 'team',
  where: { conversationId: string; userId?: string } | { userId: string },
  upTo: string,
): Promise<boolean> {
  const column = side === 'team' ? 'team_read_id' : 'customer_read_id';
  let condition: string;
  let values: string[];
  if (!('conversationId' in where)) {
    condition = "user_id = $1 AND kind = 'general'";
    values = [where.userId];
  } else if (where.userId === undefined) {
    condition = 'id = $1';
    values = [where.conversationId];
  } else {
    condition = "id = $1 AND user_id = $3 AND kind = 'issue'";
    values = [where.conversationId, where.userId];
  }
  const marked = await db.query(
    `UPDATE support_conversations SET ${column} = GREATEST(${column}, LEAST($2::bigint, last_message_id)) WHERE ${condition}`,
    [values[0], upTo, ...values.slice(1)],
  );
  return Boolean(marked.rowCount);
}
