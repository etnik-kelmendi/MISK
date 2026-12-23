import type { Queryable } from '../db.js';

/** How long an old address stays with its account after an email change (D171). */
export const EMAIL_HOLD_DAYS = 30;

/**
 * Holds an account's previous email for `EMAIL_HOLD_DAYS` days (D171). Called in the transaction that changes the
 * email. Holding the same address again (it moved away a second time) starts the 30 days again; a hold the account
 * had on its new address ends, since the address is its own again. Expired holds are cleared on the way.
 */
export async function holdOldEmail(db: Queryable, userId: string, oldEmail: string, newEmail: string): Promise<void> {
  await db.query('DELETE FROM email_holds WHERE held_until <= now() OR (user_id = $1 AND email = $2)', [userId, newEmail]);
  await db.query(
    `INSERT INTO email_holds (email, user_id, held_until) VALUES ($1, $2, now() + make_interval(days => $3))
     ON CONFLICT (email) DO UPDATE SET user_id = EXCLUDED.user_id, held_until = EXCLUDED.held_until, created_at = now()`,
    [oldEmail, userId, EMAIL_HOLD_DAYS],
  );
}

/**
 * Whether an address is held for another account (D171), so it may not open an account or become another account's
 * email. `userId` is the account asking, if any: an account is never held off its own old address.
 */
export async function isEmailHeld(db: Queryable, email: string, userId: string | null = null): Promise<boolean> {
  const found = await db.query(
    'SELECT 1 FROM email_holds WHERE email = $1 AND held_until > now() AND ($2::uuid IS NULL OR user_id <> $2::uuid)',
    [email, userId],
  );
  return Boolean(found.rowCount);
}
