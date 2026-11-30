import type { PoolClient } from 'pg';
import { onlyRow, type Queryable } from '../db.js';
import { badRequest } from '../errors.js';

/**
 * The support chat (D115): one conversation per account, started by the customer's first message and answered by
 * the team under Settings, Support. What the customer's and the team's routes share is here.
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

export type Sender = 'customer' | 'team';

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

/** Adds a message to a conversation and moves the conversation to the top. Call it under lockMessages. */
export async function addMessage(
  client: PoolClient,
  input: { conversationId: string; sender: Sender; authorId: string | null; body: string },
): Promise<{ id: string; from: Sender; body: string; createdAt: Date }> {
  const message = onlyRow(
    await client.query<{ id: string; from: Sender; body: string; createdAt: Date }>(
      `INSERT INTO support_messages (conversation_id, sender, author_id, body) VALUES ($1, $2, $3, $4)
       RETURNING id::text, sender AS "from", body, created_at AS "createdAt"`,
      [input.conversationId, input.sender, input.authorId, input.body],
    ),
  );
  await client.query(
    `UPDATE support_conversations c SET last_message_id = m.id, last_message_at = m.created_at,
       last_customer_message_id = CASE WHEN m.sender = 'customer' THEN m.id ELSE c.last_customer_message_id END
     FROM support_messages m WHERE c.id = m.conversation_id AND m.id = $1::bigint`,
    [message.id],
  );
  return message;
}

/**
 * One page of a conversation, oldest first: the newest messages, those `before` a message (earlier history), or
 * those `after` one (new since the last check). `columns` is what this side may see of a message.
 */
export async function loadThread<T extends object>(
  db: Queryable,
  conversationId: string,
  columns: string,
  page: { before?: string; after?: string },
): Promise<{ messages: T[]; hasMore: boolean }> {
  if (page.before !== undefined && page.after !== undefined) throw badRequest('validation_failed');
  if (page.after !== undefined) {
    const newer = await db.query<T>(
      `SELECT ${columns} FROM support_messages m WHERE m.conversation_id = $1 AND m.id > $2::bigint
       ORDER BY m.id LIMIT ${NEW_MESSAGES_LIMIT}`,
      [conversationId, page.after],
    );
    return { messages: newer.rows, hasMore: false };
  }
  const rows = await db.query<T>(
    `SELECT ${columns} FROM support_messages m
     WHERE m.conversation_id = $1 AND ($2::bigint IS NULL OR m.id < $2::bigint)
     ORDER BY m.id DESC LIMIT ${THREAD_PAGE_SIZE + 1}`,
    [conversationId, page.before ?? null],
  );
  return { messages: rows.rows.slice(0, THREAD_PAGE_SIZE).reverse(), hasMore: rows.rows.length > THREAD_PAGE_SIZE };
}

/**
 * Marks a conversation read up to the newest message that side had on screen. It never goes back, and never past
 * the conversation's own messages, so a message arriving meanwhile stays unread. False when there is none.
 */
export async function markRead(
  db: Queryable,
  side: Sender,
  where: { conversationId: string } | { userId: string },
  upTo: string,
): Promise<boolean> {
  const column = side === 'team' ? 'team_read_id' : 'customer_read_id';
  const [key, value] = 'conversationId' in where ? ['id', where.conversationId] : ['user_id', where.userId];
  const marked = await db.query(
    `UPDATE support_conversations SET ${column} = GREATEST(${column}, LEAST($2::bigint, last_message_id)) WHERE ${key} = $1`,
    [value, upTo],
  );
  return Boolean(marked.rowCount);
}
