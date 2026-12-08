import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { Config } from '../config.js';
import type { AppContext } from '../context.js';
import { withTransaction } from '../db.js';
import { badRequest, conflict, forbidden } from '../errors.js';
import { isUniqueViolation } from '../http.js';
import { phoneChangedNotice, type PhoneChange } from '../notifications/account-notices.js';
import { enqueue } from '../notifications/outbox.js';
import { normalizePhone } from '../notifications/phone.js';
import { logUserAction } from '../users/actions.js';
import { adminLogin } from './admin-sign-in.js';
import { currentUser, sessionCookieFor, siteOf, sitesAreSeparate, type Site } from './guard.js';
import { startPhoneChange, startPhoneSignIn, verifyPhoneChange, verifyPhoneSignIn } from './phone-sign-in.js';
import { deleteSession, findUser, SESSION_MAX_AGE_SECONDS, type User } from './sessions.js';
import { suspendedAnswer } from './suspension.js';
import { claimReferral } from '../referrals/referrals.js';
import { ACCESS } from './access.js';

const phoneProperty = { type: 'string', minLength: 6, maxLength: 32 } as const;
const firstNameProperty = { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S' } as const;

export function publicUser({ id, role, phone, username, email, firstName, lastName, adminRole, language }: User) {
  // The control panel shows only what the team role may open; the API checks it again on every request.
  // The language lets the app show itself in the person's language straight after sign-in (D110).
  const areas = adminRole ? ACCESS[adminRole] : [];
  return { id, role, phone, username, email, firstName, lastName, adminRole, areas, language: language ?? 'en' };
}

export const cookieOptionsFor = (config: Config) => ({ path: '/', httpOnly: true, secure: config.secureCookies, sameSite: 'lax' }) as const;

/** Sets the session cookie after any successful sign-in. */
export async function startSessionCookie(request: FastifyRequest, reply: FastifyReply, pool: Pool, config: Config, token: string) {
  const name = sessionCookieFor(config, siteOf(request, config));
  // Replacing any earlier session means a session planted before sign-in is never upgraded.
  const previous = request.cookies[name];
  if (previous) {
    await deleteSession(pool, previous);
  }
  reply.setCookie(name, token, { ...cookieOptionsFor(config), maxAge: SESSION_MAX_AGE_SECONDS });
}

/**
 * When the control panel is its own site, admins sign in only there and everyone else only in the
 * app. Returns true, after answering 403, when a sign-in came from the wrong site.
 */
export function refuseWrongSite(request: FastifyRequest, reply: FastifyReply, config: Config, expected: Site): boolean {
  if (!sitesAreSeparate(config) || siteOf(request, config) === expected) {
    return false;
  }
  void reply.code(403).send({ error: 'wrong_site' });
  return true;
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, config, guards } = ctx;
  const cookieOptions = cookieOptionsFor(config);
  const startSession = (request: FastifyRequest, reply: FastifyReply, token: string) =>
    startSessionCookie(request, reply, pool, config, token);

  async function requireUser(userId: string): Promise<User> {
    const found = await findUser(pool, userId);
    if (!found) {
      throw new Error(`User ${userId} vanished during the request`);
    }
    return found;
  }

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  app.post<{ Body: { phone: string } }>(
    '/auth/phone/start',
    {
      schema: {
        body: { type: 'object', required: ['phone'], additionalProperties: false, properties: { phone: phoneProperty } },
      },
    },
    async (request, reply) => {
      if (refuseWrongSite(request, reply, config, 'app')) {
        return reply;
      }
      const phone = normalizePhone(request.body.phone);
      if (!phone) {
        return reply.code(400).send({ error: 'invalid_phone' });
      }
      const result = await startPhoneSignIn(pool, ctx.deliverCode, { phone, ip: request.ip });
      if (result.outcome === 'too_many_attempts') {
        request.log.warn({ event: 'sign_in_code_limited' });
        return reply.code(429).send({ error: 'too_many_attempts' });
      }
      return reply.code(202).send({ phone });
    },
  );

  app.post<{ Body: { phone: string; code: string } }>(
    '/auth/phone/verify',
    {
      schema: {
        body: {
          type: 'object',
          required: ['phone', 'code'],
          additionalProperties: false,
          properties: { phone: phoneProperty, code: { type: 'string', pattern: '^[0-9]{6}$' } },
        },
      },
    },
    async (request, reply) => {
      if (refuseWrongSite(request, reply, config, 'app')) {
        return reply;
      }
      const phone = normalizePhone(request.body.phone);
      if (!phone) {
        return reply.code(400).send({ error: 'invalid_phone' });
      }
      const result = await verifyPhoneSignIn(pool, { phone, code: request.body.code, ip: request.ip });
      if (result.outcome === 'account_suspended') {
        request.log.warn({ event: 'sign_in_rejected', reason: result.outcome, userId: result.userId });
        return reply.code(403).send(await suspendedAnswer(pool, config.support, result.userId));
      }
      if (result.outcome !== 'success') {
        request.log.warn({ event: 'sign_in_rejected', reason: result.outcome });
        const status = { invalid_code: 401, too_many_attempts: 429, account_disabled: 403 }[result.outcome];
        return reply.code(status).send({ error: result.outcome });
      }
      await startSession(request, reply, result.token);
      request.log.info({ event: 'sign_in_succeeded', userId: result.user.id, isNew: result.isNew });
      return { user: publicUser(result.user) };
    },
  );

  app.post<{ Body: { username: string; password: string } }>(
    '/auth/admin/login',
    {
      schema: {
        body: {
          type: 'object',
          required: ['username', 'password'],
          additionalProperties: false,
          properties: {
            username: { type: 'string', minLength: 3, maxLength: 254 },
            // The upper limit stops very long inputs from being used to overload password hashing.
            password: { type: 'string', minLength: 1, maxLength: 1024 },
          },
        },
      },
    },
    async (request, reply) => {
      if (refuseWrongSite(request, reply, config, 'admin')) {
        return reply;
      }
      const result = await adminLogin(pool, { ...request.body, ip: request.ip });
      if (result.outcome !== 'success') {
        request.log.warn({ event: 'admin_login_rejected', reason: result.outcome });
        return reply.code(result.outcome === 'pending_approval' ? 403 : 401).send({ error: result.outcome });
      }
      await startSession(request, reply, result.token);
      request.log.info({ event: 'admin_login_succeeded', userId: result.user.id });
      return { user: publicUser(result.user) };
    },
  );

  app.post('/auth/logout', async (request, reply) => {
    const name = sessionCookieFor(config, siteOf(request, config));
    const token = request.cookies[name];
    if (token) {
      await deleteSession(pool, token);
    }
    return reply.clearCookie(name, cookieOptions).code(204).send();
  });

  app.get('/auth/me', { preHandler: guards.signedIn }, async (request) => ({
    user: publicUser(currentUser(request)),
  }));

  // First sign-in: the person says whether they need help or offer it. The choice is final (QUESTIONS Q10).
  // A name already on the account (given at email sign-up) is kept as it is; only an account without one (phone
  // sign-up) takes the name sent here (D117).
  app.post<{ Body: { role: 'customer' | 'pro'; firstName?: string; referralCode?: string } }>(
    '/account/role',
    {
      preHandler: guards.signedIn,
      schema: {
        body: {
          type: 'object',
          required: ['role'],
          additionalProperties: false,
          properties: {
            role: { type: 'string', enum: ['customer', 'pro'] },
            firstName: firstNameProperty,
            // A friend's referral link this person came through (D140); only a new customer can use one.
            referralCode: { type: 'string', minLength: 1, maxLength: 40 },
          },
        },
      },
    },
    async (request) => {
      const user = currentUser(request);
      const { role } = request.body;
      let referred = false;
      const sentName = request.body.firstName?.trim() || null;
      await withTransaction(pool, async (client) => {
        // The stored name is checked inside the statement itself, so a name saved a moment ago is never overwritten.
        const updated = await client.query<{ first_name: string | null }>(
          `UPDATE users SET role = $2, first_name = COALESCE(NULLIF(btrim(first_name), ''), $3)
           WHERE id = $1 AND role IS NULL RETURNING first_name`,
          [user.id, role, sentName],
        );
        if (!updated.rowCount) {
          throw conflict('role_already_chosen');
        }
        if (!updated.rows[0]?.first_name) {
          // No name on the account and none sent: the rollback leaves the role unset.
          throw badRequest('validation_failed');
        }
        if (role === 'pro') {
          await client.query('INSERT INTO pro_profiles (user_id) VALUES ($1)', [user.id]);
        } else if (request.body.referralCode) {
          // In the same transaction as becoming a customer, which happens once: only new customers are referred.
          referred = await claimReferral(client, { userId: user.id, code: request.body.referralCode }, request.log);
        }
      });
      request.log.info({ event: 'role_chosen', userId: user.id, role });
      return { user: publicUser(await requireUser(user.id)), referred };
    },
  );

  app.patch<{ Body: { firstName: string } }>(
    '/account',
    {
      preHandler: guards.signedIn,
      schema: {
        body: {
          type: 'object',
          required: ['firstName'],
          additionalProperties: false,
          properties: { firstName: firstNameProperty },
        },
      },
    },
    async (request) => {
      const user = currentUser(request);
      await pool.query('UPDATE users SET first_name = $2 WHERE id = $1', [user.id, request.body.firstName.trim()]);
      return { user: publicUser(await requireUser(user.id)) };
    },
  );

  // ---------- The phone number of one's own account (D87) ----------

  /** Customers and pros only: a team account never has a phone. */
  function accountHolder(request: FastifyRequest): User {
    const user = currentUser(request);
    if (user.role === 'admin') {
      throw forbidden();
    }
    return user;
  }

  /** Tells the person by email (and in the app) that the phone of their account changed, and logs it. */
  async function phoneChanged(user: User, change: PhoneChange, phone: string | null) {
    const notice = phoneChangedNotice({ change, phone, firstName: user.firstName, support: config.support });
    await enqueue(pool, user.id, 'account', notice.text, { channels: { push: false, sms: false, email: true }, email: notice.email });
    // Only what happened: the numbers stay out of the log, which outlives a closed account.
    await logUserAction(pool, user.id, null, change);
  }

  // Texts a code to the number to add. Whether another account uses it is only said after the right code.
  app.post<{ Body: { phone: string } }>(
    '/account/phone/start',
    {
      preHandler: guards.signedIn,
      schema: {
        body: { type: 'object', required: ['phone'], additionalProperties: false, properties: { phone: phoneProperty } },
      },
    },
    async (request, reply) => {
      if (refuseWrongSite(request, reply, config, 'app')) {
        return reply;
      }
      const user = accountHolder(request);
      const phone = normalizePhone(request.body.phone);
      if (!phone) {
        return reply.code(400).send({ error: 'invalid_phone' });
      }
      if (phone === user.phone) {
        return reply.code(409).send({ error: 'phone_unchanged' });
      }
      const result = await startPhoneChange(pool, ctx.deliverCode, { userId: user.id, phone, ip: request.ip });
      if (result.outcome === 'too_many_attempts') {
        request.log.warn({ event: 'phone_change_code_limited', userId: user.id });
        return reply.code(429).send({ error: 'too_many_attempts' });
      }
      request.log.info({ event: 'phone_change_code_sent', userId: user.id });
      return reply.code(202).send({ phone });
    },
  );

  app.post<{ Body: { phone: string; code: string } }>(
    '/account/phone/verify',
    {
      preHandler: guards.signedIn,
      schema: {
        body: {
          type: 'object',
          required: ['phone', 'code'],
          additionalProperties: false,
          properties: { phone: phoneProperty, code: { type: 'string', pattern: '^[0-9]{6}$' } },
        },
      },
    },
    async (request, reply) => {
      if (refuseWrongSite(request, reply, config, 'app')) {
        return reply;
      }
      const user = accountHolder(request);
      const phone = normalizePhone(request.body.phone);
      if (!phone) {
        return reply.code(400).send({ error: 'invalid_phone' });
      }
      let result;
      try {
        result = await verifyPhoneChange(pool, { userId: user.id, phone, code: request.body.code, ip: request.ip });
      } catch (error) {
        // A sign-in made an account for this phone between the check and the update.
        if (!isUniqueViolation(error)) throw error;
        result = { outcome: 'phone_taken' } as const;
      }
      if (result.outcome !== 'success') {
        request.log.warn({ event: 'phone_change_rejected', userId: user.id, reason: result.outcome });
        // Not 401: the person is signed in, only the code is wrong.
        const status = { invalid_code: 400, too_many_attempts: 429, phone_taken: 409 }[result.outcome];
        return reply.code(status).send({ error: result.outcome });
      }
      const change: PhoneChange = result.previous ? 'phone_changed' : 'phone_added';
      await phoneChanged(user, change, phone);
      request.log.info({ event: 'phone_changed', userId: user.id, change });
      return { user: publicUser(await requireUser(user.id)) };
    },
  );

  // Only an account that can still sign in with its email and password may remove its phone. A pro may only
  // change it: job offers are texted, and an application is only sent with a phone (D135).
  app.delete('/account/phone', { preHandler: guards.signedIn }, async (request, reply) => {
    if (refuseWrongSite(request, reply, config, 'app')) {
      return reply;
    }
    const user = accountHolder(request);
    const removed = await pool.query(
      `UPDATE users SET phone = NULL
       WHERE id = $1 AND phone IS NOT NULL AND email IS NOT NULL AND password_hash IS NOT NULL AND email_verified_at IS NOT NULL
         AND role IS DISTINCT FROM 'pro'`,
      [user.id],
    );
    if (!removed.rowCount) {
      const reason = !user.phone ? 'no_phone' : user.role === 'pro' ? 'phone_needed_for_offers' : 'phone_needed_to_sign_in';
      return reply.code(409).send({ error: reason });
    }
    await phoneChanged(user, 'phone_removed', null);
    request.log.info({ event: 'phone_changed', userId: user.id, change: 'phone_removed' });
    return { user: publicUser(await requireUser(user.id)) };
  });
}
