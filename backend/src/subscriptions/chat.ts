import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import { recordAttempt } from '../auth/sessions.js';
import type { AppContext } from '../context.js';
import { withTransaction, type Queryable } from '../db.js';
import { ApiError, conflict, notFound } from '../errors.js';
import { uuidParams } from '../http.js';
import { messages as texts, term } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { readSingleFile, storeUpload } from '../uploads/uploads.js';

const MESSAGE_MAX = 1000;
/** Messages one person can send in plan chats in the attempts window (15 minutes). */
const SENDS = 60;

type Side = 'customer' | 'pro';

interface ChatPlan {
  id: string;
  customer_id: string;
  pro_id: string | null;
  plan_name: string;
  customer_name: string | null;
  pro_name: string | null;
  pro_photo: string | null;
  open: boolean;
}

/** The chat can be written in while the plan runs and has a regular pro; afterwards it stays readable. */
const OPEN = "(s.pro_id IS NOT NULL AND s.status IN ('active', 'past_due') AND (s.ends_at IS NULL OR s.ends_at > now()))";
const MESSAGE_COLUMNS = `id::text, sender_role AS "from", body, photo_id AS "photoId", created_at AS "createdAt", read_at AS "readAt"`;

/** Messages of the plan's regular pro that the customer has not seen yet. */
export async function unreadForCustomer(db: Queryable, subscriptionId: string): Promise<number> {
  const found = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM plan_messages WHERE subscription_id = $1 AND sender_role = 'pro' AND read_at IS NULL",
    [subscriptionId],
  );
  return found.rows[0]?.n ?? 0;
}

/**
 * Chat between the customer and the regular pro of a monthly plan (D125), with the rules of the booking chat
 * (D67, D83, D86): messages reach the other side in the app and by push, either side can send a photo, and a pro
 * sees only the messages from their own time on the plan. A stand-in for one visit is not part of it.
 */
export async function planChatRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  /** The plan when the signed-in person is its customer (or its regular pro), else 404. */
  async function chatPlan(id: string, userId: string, side: Side): Promise<ChatPlan> {
    const found = await pool.query<ChatPlan>(
      `SELECT s.id, s.customer_id, s.pro_id, s.plan_name, cu.first_name AS customer_name, pu.first_name AS pro_name,
         pp.photo_upload_id AS pro_photo, ${OPEN} AS open
       FROM subscriptions s JOIN users cu ON cu.id = s.customer_id
       LEFT JOIN users pu ON pu.id = s.pro_id LEFT JOIN pro_profiles pp ON pp.user_id = s.pro_id
       WHERE s.id = $1 AND ${side === 'customer' ? 's.customer_id' : 's.pro_id'} = $2 AND s.status <> 'awaiting_payment'`,
      [id, userId],
    );
    const plan = found.rows[0];
    if (!plan) throw notFound();
    return plan;
  }

  async function messages(plan: ChatPlan, side: Side) {
    const scope = side === 'pro' ? 'AND pro_id = $2' : '';
    const params = side === 'pro' ? [plan.id, plan.pro_id] : [plan.id];
    // Opening the chat marks what the other side wrote as read.
    await pool.query(
      `UPDATE plan_messages SET read_at = now()
       WHERE subscription_id = $1 AND sender_role = '${side === 'pro' ? 'customer' : 'pro'}' AND read_at IS NULL ${scope}`,
      params,
    );
    const rows = await pool.query(`SELECT ${MESSAGE_COLUMNS} FROM plan_messages WHERE subscription_id = $1 ${scope} ORDER BY id`, params);
    return { messages: rows.rows, canWrite: plan.open };
  }

  async function send(
    plan: ChatPlan,
    side: Side,
    sender: { id: string; firstName: string | null },
    content: { text: string | null; photo: Buffer | null },
  ) {
    if ((await recordAttempt(pool, `plan-chat:${sender.id}`, SENDS)).overLimit) throw new ApiError(429, 'too_many_attempts');
    const body = content.text?.trim() || null;
    return withTransaction(pool, async (client) => {
      // Checked again under the lock: the plan may have ended, or got another pro, a moment ago.
      const locked = await client.query<{ pro_id: string | null; open: boolean }>(
        `SELECT s.pro_id, ${OPEN} AS open FROM subscriptions s WHERE s.id = $1 FOR UPDATE`,
        [plan.id],
      );
      const row = locked.rows[0];
      if (!row?.open || !row.pro_id || (side === 'pro' && row.pro_id !== sender.id)) throw conflict('plan_chat_closed');
      const photo = content.photo
        ? await storeUpload(client, ctx.storage, { ownerId: sender.id, kind: 'photo', content: content.photo })
        : null;
      const inserted = await client.query(
        `INSERT INTO plan_messages (subscription_id, pro_id, sender_id, sender_role, body, photo_id) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${MESSAGE_COLUMNS}`,
        [plan.id, row.pro_id, sender.id, side, body, photo?.id ?? null],
      );
      const who = sender.firstName ?? term(side === 'customer' ? 'person.yourCustomer' : 'person.yourPro');
      await enqueue(
        client,
        side === 'customer' ? row.pro_id : plan.customer_id,
        'chat_message',
        body ? texts.chatMessage(who, plan.plan_name, body) : texts.chatPhoto(who, plan.plan_name),
        {
          channels: { push: true, sms: false, email: false },
          link: side === 'customer' ? `/pro/plans/${plan.id}/chat` : `/my-plans/${plan.id}/chat`,
        },
      );
      return inserted.rows[0];
    });
  }

  for (const side of ['customer', 'pro'] as const) {
    const base = side === 'customer' ? '/subscriptions/:id' : '/pro/plan-chats/:id';
    const options = { preHandler: side === 'customer' ? guards.customer : guards.pro, schema: { params: uuidParams } };

    // Who the chat is with, for its header.
    app.get<{ Params: { id: string } }>(`${base}/chat`, options, async (request) => {
      const plan = await chatPlan(request.params.id, currentUser(request).id, side);
      return {
        chat: {
          planName: plan.plan_name,
          otherName: side === 'customer' ? plan.pro_name : plan.customer_name,
          otherPhotoId: side === 'customer' ? plan.pro_photo : null,
        },
      };
    });

    app.get<{ Params: { id: string } }>(`${base}/messages`, options, async (request) =>
      messages(await chatPlan(request.params.id, currentUser(request).id, side), side),
    );

    app.post<{ Params: { id: string }; Body: { body: string } }>(
      `${base}/messages`,
      {
        ...options,
        schema: {
          params: uuidParams,
          body: {
            type: 'object',
            required: ['body'],
            additionalProperties: false,
            properties: { body: { type: 'string', minLength: 1, maxLength: MESSAGE_MAX, pattern: '\\S' } },
          },
        },
      },
      async (request, reply) => {
        const user = currentUser(request);
        const plan = await chatPlan(request.params.id, user.id, side);
        const message = await send(plan, side, user, { text: request.body.body, photo: null });
        request.log.info({ event: 'plan_chat_message_sent', subscriptionId: plan.id, side });
        return reply.code(201).send({ message });
      },
    );

    // One JPEG or PNG of up to 8 MB, as multipart form data (as in D83).
    app.post<{ Params: { id: string } }>(`${base}/messages/photo`, options, async (request, reply) => {
      const user = currentUser(request);
      const plan = await chatPlan(request.params.id, user.id, side);
      const photo = await readSingleFile(request);
      const message = await send(plan, side, user, { text: null, photo });
      request.log.info({ event: 'plan_chat_photo_sent', subscriptionId: plan.id, side });
      return reply.code(201).send({ message });
    });
  }
}
