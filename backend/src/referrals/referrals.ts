import { randomInt } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { currentUser } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { onlyRow, type Queryable } from '../db.js';
import { forbidden } from '../errors.js';
import { messages } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { BOOKING_USES, MIN_CHARGE_CENTS } from '../promo/promo-codes.js';

/**
 * Referrals, "Give €10, get €10" (D140). Each customer has a personal link with a code. A new customer who signs up
 * through it gets the credit at once; the customer who invited them gets the same once that friend's first booking is
 * charged. Credit is used up on the next bookings, off the job price, and MISK pays it, as for promo codes (D139).
 */

/** Letters and digits people do not mix up: no 0/O, 1/I/L. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;
const CODE_REGEX = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
const MAX_CODE_TRIES = 5;

export function newReferralCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

/** A code as people type or paste it: any case, spaces around it ignored. */
export function normalizeReferralCode(input: string): string | null {
  const code = input.trim().toUpperCase();
  return CODE_REGEX.test(code) ? code : null;
}

/** The customer's own code, made the first time it is asked for. */
export async function referralCodeOf(db: Queryable, userId: string): Promise<string> {
  const existing = await db.query<{ code: string }>('SELECT code FROM referral_codes WHERE user_id = $1', [userId]);
  if (existing.rows[0]) return existing.rows[0].code;
  for (let attempt = 0; attempt < MAX_CODE_TRIES; attempt += 1) {
    // Another request may make the user's code at the same moment; then that one is kept. A code already taken by
    // someone else (very unlikely with 31^8 codes) is simply tried again.
    const made = await db.query<{ code: string }>(
      `INSERT INTO referral_codes (user_id, code) VALUES ($1, $2)
       ON CONFLICT DO NOTHING RETURNING code`,
      [userId, newReferralCode()],
    );
    if (made.rows[0]) return made.rows[0].code;
    const raced = await db.query<{ code: string }>('SELECT code FROM referral_codes WHERE user_id = $1', [userId]);
    if (raced.rows[0]) return raced.rows[0].code;
  }
  throw new Error('Could not make a referral code');
}

/** The amount each side gets now; 0 when the team turned referrals off. */
export async function referralCreditCents(db: Queryable): Promise<number> {
  return onlyRow(await db.query<{ cents: number }>('SELECT referral_credit_cents AS cents FROM settings')).cents;
}

/** Credit a customer has left: what they were given, less what bookings that count used (D140). */
export async function creditBalance(db: Queryable, userId: string): Promise<number> {
  const found = await db.query<{ cents: number }>(
    `SELECT ((SELECT COALESCE(sum(amount_cents), 0) FROM customer_credits WHERE user_id = $1)
           - (SELECT COALESCE(sum(b.credit_cents), 0) FROM bookings b WHERE b.customer_id = $1 AND b.credit_cents > 0 AND ${BOOKING_USES}))::int AS cents`,
    [userId],
  );
  return Math.max(0, onlyRow(found).cents);
}

/**
 * The credit a new booking uses: as much as is left, never more than the job price after a promo code, and never so
 * much that less than €0.50 is left to pay. Call it inside the booking's transaction: it locks the customer, so two
 * bookings made at once cannot both spend the same credit.
 */
export async function creditForBooking(
  client: Queryable,
  input: { customerId: string; jobCents: number; feeCents: number; promoCents: number },
): Promise<number> {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [input.customerId]);
  const balance = await creditBalance(client, input.customerId);
  const most = Math.min(input.jobCents - input.promoCents, input.jobCents + input.feeCents - input.promoCents - MIN_CHARGE_CENTS);
  return Math.max(0, Math.min(balance, most));
}

/**
 * Records that a new customer signed up through a friend's link and gives them the welcome credit. Call it in the same
 * transaction that makes them a customer. A code that does not fit (unknown, one's own, not a customer's, or
 * referrals turned off) is ignored: signing up never fails because of a link. Says whether the credit was given.
 */
export async function claimReferral(
  client: Queryable,
  input: { userId: string; code: string },
  log: Pick<FastifyBaseLogger, 'info'>,
): Promise<boolean> {
  const code = normalizeReferralCode(input.code);
  const credit = await referralCreditCents(client);
  if (!code || credit <= 0) {
    log.info({ event: 'referral_ignored', reason: code ? 'turned_off' : 'bad_code', userId: input.userId });
    return false;
  }
  const referrer = await client.query<{ id: string }>(
    `SELECT u.id FROM referral_codes rc JOIN users u ON u.id = rc.user_id
     WHERE rc.code = $1 AND u.role = 'customer' AND u.disabled_at IS NULL AND u.id <> $2`,
    [code, input.userId],
  );
  const referrerId = referrer.rows[0]?.id;
  if (!referrerId) {
    log.info({ event: 'referral_ignored', reason: 'no_referrer', userId: input.userId });
    return false;
  }
  const made = await client.query<{ id: string }>(
    `INSERT INTO referrals (referrer_id, referred_id, credit_cents) VALUES ($1, $2, $3)
     ON CONFLICT (referred_id) DO NOTHING RETURNING id`,
    [referrerId, input.userId, credit],
  );
  const referral = made.rows[0];
  if (!referral) return false;
  await client.query(`INSERT INTO customer_credits (user_id, amount_cents, reason, referral_id) VALUES ($1, $2, 'referral_welcome', $3)`, [
    input.userId,
    credit,
    referral.id,
  ]);
  log.info({ event: 'referral_claimed', referralId: referral.id, userId: input.userId, referrerId });
  return true;
}

/**
 * Gives the inviter their credit once the friend's first booking is charged, and tells them. Call it in the transaction
 * that marks the booking charged; it does nothing for any later booking, or for a customer nobody invited.
 */
export async function rewardReferral(client: Queryable, bookingId: string): Promise<void> {
  const rewarded = await client.query<{ id: string; referrerId: string; creditCents: number; friend: string | null }>(
    `UPDATE referrals r SET rewarded_at = now(), reward_booking_id = b.id
     FROM bookings b JOIN users f ON f.id = b.customer_id
     WHERE b.id = $1 AND b.payment_status = 'captured' AND r.referred_id = b.customer_id AND r.rewarded_at IS NULL
     RETURNING r.id, r.referrer_id AS "referrerId", r.credit_cents AS "creditCents", f.first_name AS friend`,
    [bookingId],
  );
  const referral = rewarded.rows[0];
  if (!referral) return;
  await client.query(
    `INSERT INTO customer_credits (user_id, amount_cents, reason, referral_id) VALUES ($1, $2, 'referral_reward', $3)
     ON CONFLICT (referral_id, reason) DO NOTHING`,
    [referral.referrerId, referral.creditCents, referral.id],
  );
  await enqueue(client, referral.referrerId, 'account', messages.referralRewarded(referral.friend ?? '', referral.creditCents), {
    channels: { push: true, sms: false, email: false },
    link: '/profile/invite',
  });
}

export async function referralRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pool, guards } = ctx;

  // Profile, Invite friends: the customer's link, the amount, their credit and what their invitations brought.
  app.get('/referrals', { preHandler: guards.customer }, async (request) => {
    const user = currentUser(request);
    // Customers invite (a pro's code would give the friend nothing, see claimReferral).
    if (user.role !== 'customer') throw forbidden('customers_only');
    const userId = user.id;
    const [code, creditCents, balanceCents, stats] = await Promise.all([
      referralCodeOf(pool, userId),
      referralCreditCents(pool),
      creditBalance(pool, userId),
      pool.query<{ joined: number; rewarded: number; earnedCents: number }>(
        `SELECT count(*)::int AS joined, count(*) FILTER (WHERE rewarded_at IS NOT NULL)::int AS rewarded,
           COALESCE(sum(credit_cents) FILTER (WHERE rewarded_at IS NOT NULL), 0)::int AS "earnedCents"
         FROM referrals WHERE referrer_id = $1`,
        [userId],
      ),
    ]);
    const { joined, rewarded, earnedCents } = onlyRow(stats);
    return {
      referral: {
        code,
        link: new URL(`/r/${code}`, ctx.config.webOrigin).toString(),
        enabled: creditCents > 0,
        creditCents,
        balanceCents,
        joined,
        rewarded,
        earnedCents,
      },
    };
  });

  // The page a referral link opens (/r/CODE), before anyone signs in: whether the link works and what it is worth.
  // It never says whose link it is. Guessing codes is no use: there are 31^8 of them and an answer names nobody.
  app.get<{ Params: { code: string } }>(
    '/referral-links/:code',
    { schema: { params: { type: 'object', required: ['code'], properties: { code: { type: 'string', minLength: 1, maxLength: 40 } } } } },
    async (request) => {
      const code = normalizeReferralCode(request.params.code);
      const creditCents = await referralCreditCents(pool);
      const found = code
        ? await pool.query(
            `SELECT 1 FROM referral_codes rc JOIN users u ON u.id = rc.user_id
             WHERE rc.code = $1 AND u.role = 'customer' AND u.disabled_at IS NULL`,
            [code],
          )
        : null;
      const valid = Boolean(found?.rowCount) && creditCents > 0;
      return { link: { code, valid, creditCents: valid ? creditCents : 0 } };
    },
  );

  // Review & pay: how much credit the next booking will use at most, before the price is known.
  app.get('/credit', { preHandler: guards.customer }, async (request) => ({
    balanceCents: await creditBalance(pool, currentUser(request).id),
  }));
}
