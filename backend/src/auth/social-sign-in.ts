import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { onlyRow, withTransaction } from '../db.js';
import { ApiError, conflict, notFound } from '../errors.js';
import { isUniqueViolation } from '../http.js';
import { cookieOptionsFor, publicUser, refuseWrongSite, startSessionCookie } from './routes.js';
import { createSession, recordAttempt, USER_COLUMNS, type User } from './sessions.js';
import { InvalidTokenError, SOCIAL_PROVIDERS, verifyIdToken, type SocialProvider } from './social-tokens.js';
import { suspendedAnswer } from './suspension.js';
import { isEmailHeld } from './email-holds.js';

/**
 * Sign in with Google or Apple (D147, answers Q1), for customers and pros in the app; the team signs in on the control
 * panel with a username and password as before.
 *
 * 1. The app asks for a nonce, which is also set in a short-lived cookie only the API can read.
 * 2. The provider's button signs the person in and hands the app an ID token carrying that nonce.
 * 3. The app sends the token here. It is checked (social-tokens.ts) against the cookie's nonce, which is then cleared,
 *    so a token works once and only in the browser that asked for it.
 *
 * The person is found by the provider's own id for them. The first time, an account with the same email is used when
 * both the provider and MISK have confirmed that email; otherwise a new account is made, which chooses customer or pro
 * like a new phone account. A team account's email is never used.
 */
export const NONCE_COOKIE = 'misk_social_nonce';
export const NONCE_TTL_SECONDS = 10 * 60;
/** Sign-in attempts per IP address in the attempts window (15 minutes). */
export const MAX_SOCIAL_ATTEMPTS_PER_IP = 30;
const NAME_MAX = 60;

type Outcome =
  | { outcome: 'success'; user: User; token: string; isNew: boolean }
  | { outcome: 'account_disabled' }
  | { outcome: 'account_suspended'; userId: string };

/** A name from Apple's first sign-in, trimmed to one line; null when empty. */
function cleanName(value: string | undefined): string | null {
  const name = value?.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) ?? '';
  return name ? name : null;
}

export async function socialSignInRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, config } = ctx;
  const cookieOptions = cookieOptionsFor(config);

  function clientIdOf(provider: SocialProvider): string | null {
    return config.social[provider]?.clientId ?? null;
  }

  // Which buttons the sign-in page shows, and what they need.
  app.get('/auth/social/providers', async () => ({
    google: config.social.google ? { clientId: config.social.google.clientId } : null,
    apple: config.social.apple ? { clientId: config.social.apple.clientId, redirectUri: config.social.apple.redirectUri } : null,
  }));

  app.post('/auth/social/nonce', async (request, reply) => {
    if (refuseWrongSite(request, reply, config, 'app')) {
      return reply;
    }
    if (!config.social.google && !config.social.apple) {
      throw notFound('social_sign_in_off');
    }
    const nonce = randomBytes(32).toString('base64url');
    reply.setCookie(NONCE_COOKIE, nonce, { ...cookieOptions, path: '/auth/social', maxAge: NONCE_TTL_SECONDS });
    return { nonce };
  });

  async function signInWith(
    provider: SocialProvider,
    identity: { subject: string; email: string | null },
    names: { first: string | null; last: string | null },
  ): Promise<Outcome> {
    return withTransaction(pool, async (client) => {
      type Row = User & { disabled: boolean; suspended: boolean; emailVerified: boolean; external: boolean };
      const columns = `${USER_COLUMNS}, users.disabled_at IS NOT NULL AS disabled, users.suspended_at IS NOT NULL AS suspended,
        users.email_verified_at IS NOT NULL AS "emailVerified", users.external_sign_in AS external`;
      const linked = await client.query<Row>(
        `SELECT ${columns} FROM user_identities i JOIN users ON users.id = i.user_id WHERE i.provider = $1 AND i.subject = $2 FOR UPDATE OF users`,
        [provider, identity.subject],
      );
      let row = linked.rows[0];
      let isNew = false;
      if (row) {
        await client.query('UPDATE user_identities SET last_used_at = now() WHERE provider = $1 AND subject = $2', [
          provider,
          identity.subject,
        ]);
      } else {
        const sameEmail = identity.email
          ? (await client.query<Row>(`SELECT ${columns} FROM users WHERE users.email = $1 FOR UPDATE`, [identity.email])).rows[0]
          : undefined;
        if (sameEmail) {
          if (sameEmail.role === 'admin') throw conflict('social_email_team');
          // Only an address MISK confirmed too, so nobody takes over an account by registering its email elsewhere.
          if (!sameEmail.emailVerified) throw conflict('social_email_unconfirmed');
          if (!sameEmail.disabled) {
            const other = await client.query('SELECT 1 FROM user_identities WHERE user_id = $1 AND provider = $2', [
              sameEmail.id,
              provider,
            ]);
            // The account is already linked to another Google or Apple login of the same provider.
            if (other.rowCount) throw conflict('social_other_login');
          }
          row = sameEmail;
        } else {
          // A new account may not take an address another account moved away from in the last 30 days (D171).
          if (identity.email && (await isEmailHeld(client, identity.email))) throw conflict('social_email_held');
          const created = await client.query<Row>(
            `INSERT INTO users (email, email_verified_at, first_name, last_name, external_sign_in)
             VALUES ($1, CASE WHEN $1::text IS NULL THEN NULL ELSE now() END, $2, $3, true)
             RETURNING ${columns}`,
            [identity.email, names.first, names.last],
          );
          row = onlyRow(created);
          isNew = true;
        }
        if (row.disabled) return { outcome: 'account_disabled' } as const;
        await client.query('INSERT INTO user_identities (user_id, provider, subject, email) VALUES ($1, $2, $3, $4)', [
          row.id,
          provider,
          identity.subject,
          identity.email,
        ]);
        if (!row.external) await client.query('UPDATE users SET external_sign_in = true WHERE id = $1', [row.id]);
      }
      const { disabled, suspended } = row;
      const user: User = {
        id: row.id,
        role: row.role,
        phone: row.phone,
        username: row.username,
        email: row.email,
        firstName: row.firstName,
        lastName: row.lastName,
        adminRole: row.adminRole,
        language: row.language,
      };
      if (disabled) return { outcome: 'account_disabled' } as const;
      if (suspended) return { outcome: 'account_suspended', userId: user.id } as const;
      return { outcome: 'success', user, token: await createSession(client, user.id), isNew } as const;
    });
  }

  app.post<{ Params: { provider: SocialProvider }; Body: { idToken: string; firstName?: string; lastName?: string } }>(
    '/auth/social/:provider',
    {
      schema: {
        params: { type: 'object', required: ['provider'], properties: { provider: { type: 'string', enum: SOCIAL_PROVIDERS } } },
        body: {
          type: 'object',
          required: ['idToken'],
          additionalProperties: false,
          properties: {
            idToken: { type: 'string', minLength: 20, maxLength: 8192 },
            // Apple gives the name only on the first sign-in, to the page, not in the token.
            firstName: { type: 'string', maxLength: 200 },
            lastName: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (request, reply) => {
      if (refuseWrongSite(request, reply, config, 'app')) {
        return reply;
      }
      const { provider } = request.params;
      const clientId = clientIdOf(provider);
      if (!clientId) {
        throw notFound('social_sign_in_off');
      }
      const nonce = request.cookies[NONCE_COOKIE];
      // One try per nonce, whatever happens.
      reply.clearCookie(NONCE_COOKIE, { ...cookieOptions, path: '/auth/social' });
      if ((await recordAttempt(pool, `social-ip:${request.ip}`, MAX_SOCIAL_ATTEMPTS_PER_IP)).overLimit) {
        request.log.warn({ event: 'social_sign_in_limited', provider });
        throw new ApiError(429, 'too_many_attempts');
      }
      if (!nonce) {
        throw new ApiError(401, 'social_sign_in_expired');
      }
      let identity;
      try {
        identity = await verifyIdToken(request.body.idToken, { provider, clientId, nonce, keyFor: ctx.socialKeys });
      } catch (error) {
        if (error instanceof InvalidTokenError) {
          request.log.warn({ event: 'social_sign_in_rejected', provider, reason: error.message });
          throw new ApiError(401, 'social_sign_in_failed');
        }
        // The provider's keys could not be read: not the person's fault.
        request.log.error({ event: 'social_keys_unavailable', provider, err: error });
        throw new ApiError(502, 'social_sign_in_unavailable');
      }
      const names = { first: cleanName(request.body.firstName), last: cleanName(request.body.lastName) };
      let result: Outcome;
      try {
        result = await signInWith(provider, identity, names);
      } catch (error) {
        // Two first sign-ins of the same person at once: the other one made the account, so this one finds it.
        if (!isUniqueViolation(error)) throw error;
        result = await signInWith(provider, identity, names);
      }
      if (result.outcome === 'account_suspended') {
        request.log.warn({ event: 'sign_in_rejected', reason: result.outcome, userId: result.userId, provider });
        return reply.code(403).send(await suspendedAnswer(pool, config.support, result.userId));
      }
      if (result.outcome === 'account_disabled') {
        request.log.warn({ event: 'sign_in_rejected', reason: result.outcome, provider });
        return reply.code(403).send({ error: 'account_disabled' });
      }
      await startSessionCookie(request, reply, pool, config, result.token);
      request.log.info({ event: 'sign_in_succeeded', userId: result.user.id, isNew: result.isNew, provider });
      return { user: publicUser(result.user) };
    },
  );
}
