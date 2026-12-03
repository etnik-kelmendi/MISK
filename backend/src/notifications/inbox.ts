import type { FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { ContentDictionary, loadContentDictionary } from '../i18n/content.js';
import { requestLanguage, SOURCE_LANGUAGE } from '../i18n/language.js';
import { Message } from './messages.js';

/** Messages shown in the app; older ones stay in the database but are not listed. */
export const INBOX_SIZE = 50;

interface InboxRow {
  id: string;
  kind: string;
  body: string;
  link: string | null;
  read: boolean;
  createdAt: Date;
  message: unknown;
}

/** A customer's or pro's messages in the app: newest first, with how many are unread. */
export async function inboxRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  // Each message is shown in the language the app asks for (D131), so switching the language shows every message in it
  // at once. A message kept before then, or one without its own wording (an account notice), shows its English text.
  app.get('/inbox', { preHandler: guards.signedIn }, async (request) => {
    const userId = currentUser(request).id;
    const language = requestLanguage(request);
    const [messages, unread] = await Promise.all([
      pool.query<InboxRow>(
        `SELECT id, kind, body, link, read_at IS NOT NULL AS read, created_at AS "createdAt", message
         FROM inbox WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT ${INBOX_SIZE}`,
        [userId],
      ),
      pool.query<{ n: number }>('SELECT count(*)::int AS n FROM inbox WHERE user_id = $1 AND read_at IS NULL', [userId]),
    ]);
    const translated = language !== SOURCE_LANGUAGE && messages.rows.some((row) => row.message !== null);
    const dictionary = translated ? await loadContentDictionary(pool, language) : ContentDictionary.empty;
    return {
      messages: messages.rows.map(({ message, ...row }) => {
        const kept = translated ? Message.fromRecord(message) : null;
        return kept ? { ...row, body: kept.text(language, dictionary) } : row;
      }),
      unread: unread.rows[0]?.n ?? 0,
    };
  });

  // The app checks this often while open (D87): only the unread count and the newest message, so it loads the
  // whole list only when something changed.
  app.get('/inbox/unread', { preHandler: guards.signedIn }, async (request) => {
    const found = await pool.query<{ unread: number; newestId: string | null }>(
      `SELECT (SELECT count(*)::int FROM inbox WHERE user_id = $1 AND read_at IS NULL) AS unread,
              (SELECT id FROM inbox WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT 1) AS "newestId"`,
      [currentUser(request).id],
    );
    return found.rows[0] ?? { unread: 0, newestId: null };
  });

  // Opening Messages marks everything there as read.
  app.post('/inbox/read', { preHandler: guards.signedIn }, async (request, reply) => {
    await pool.query('UPDATE inbox SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [currentUser(request).id]);
    return reply.code(204).send();
  });
}
