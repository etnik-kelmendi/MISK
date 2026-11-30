import { call, createTestContext, resetDatabase, sessionCookie, type TestContext } from '../../test/helpers.js';
import { passwordProblems } from './email-accounts.js';
import { FAILED_LOGIN_DELAY_MS } from './passwords.js';

let t: TestContext;
beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.emails.length = 0;
});

const valid = { firstName: 'Sara', lastName: 'Meier', email: 'sara@example.com', password: 'garden42', acceptTerms: true };
const register = (body: Record<string, unknown>) => call(t, 'POST', '/auth/register', { body });
const login = (email = 'sara@example.com', password = 'garden42') => call(t, 'POST', '/auth/login', { body: { email, password } });

/** The token in the newest confirmation link emailed to this address. */
function linkToken(to = 'sara@example.com'): string {
  const email = [...t.emails].reverse().find((e) => e.to === to);
  const token = email?.text.match(/\/verify-email#token=([\w-]+)/)?.[1];
  if (!token) {
    throw new Error(`No confirmation link was emailed to ${to}`);
  }
  return token;
}

const verify = (token: string) => call(t, 'POST', '/auth/verify-email', { body: { token } });

/** Registers and opens the emailed link, which signs the person in. */
async function registerAndVerify(body: Record<string, unknown> = valid) {
  expect((await register(body)).statusCode).toBe(201);
  return verify(linkToken(String(body.email).trim().toLowerCase()));
}

describe('password rules', () => {
  it('needs 8 characters, a letter and a number', () => {
    expect(passwordProblems('garden42')).toEqual([]);
    expect(passwordProblems('g4')).toEqual(['length']);
    expect(passwordProblems('12345678')).toEqual(['letter']);
    expect(passwordProblems('gardening')).toEqual(['number']);
    expect(passwordProblems('')).toEqual(['length', 'letter', 'number']);
  });
});

describe('registration', () => {
  it('creates the account without signing in, records the terms, and emails a confirmation link', async () => {
    const response = await register({ ...valid, email: ' Sara@Example.com ' });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ status: 'verification_sent', email: 'sara@example.com' });
    expect(response.cookies).toEqual([]);
    const stored = await t.pool.query('SELECT password_hash, terms_accepted_at, email_verified_at FROM users');
    expect(stored.rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(stored.rows[0].terms_accepted_at).not.toBeNull();
    expect(stored.rows[0].email_verified_at).toBeNull();

    const email = t.emails.at(-1);
    expect(email).toMatchObject({ to: 'sara@example.com', subject: 'Confirm your email for MISK' });
    expect(email?.text).toContain('Hello Sara,');
    expect(email?.text).toContain('http://localhost:5173/verify-email#token=');
    // Only a hash of the token is stored.
    const tokens = await t.pool.query<{ token_hash: Buffer }>('SELECT token_hash FROM email_verifications');
    expect(tokens.rows[0]?.token_hash.toString('base64url')).not.toBe(linkToken());
  });

  it('confirms the email once from the link, signs the person in, and lets them choose to be a customer', async () => {
    await register(valid);
    const token = linkToken();
    const verified = await verify(token);
    expect(verified.statusCode).toBe(200);
    expect(verified.json().user).toMatchObject({
      email: 'sara@example.com',
      firstName: 'Sara',
      lastName: 'Meier',
      role: null,
      phone: null,
    });
    const cookie = sessionCookie(verified);
    expect((await call(t, 'GET', '/auth/me', { cookie })).json().user.email).toBe('sara@example.com');
    // The name from registration is used; the person is not asked for it again (D117).
    const chosen = await call(t, 'POST', '/account/role', { cookie, body: { role: 'customer' } });
    expect(chosen.json().user).toMatchObject({ role: 'customer', email: 'sara@example.com', firstName: 'Sara' });

    expect((await verify(token)).json()).toEqual({ error: 'invalid_verification_link' });
    expect((await verify('x'.repeat(43))).json()).toEqual({ error: 'invalid_verification_link' });
  });

  it('keeps the registered name when a role is chosen, even if another name is sent, and works for a pro', async () => {
    const cookie = sessionCookie(await registerAndVerify());
    const chosen = await call(t, 'POST', '/account/role', { cookie, body: { role: 'pro', firstName: 'Mallory' } });
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json().user).toMatchObject({ role: 'pro', firstName: 'Sara' });
    const stored = await t.pool.query('SELECT first_name FROM users');
    expect(stored.rows).toEqual([{ first_name: 'Sara' }]);
    expect((await t.pool.query('SELECT 1 FROM pro_profiles')).rowCount).toBe(1);

    const again = await call(t, 'POST', '/account/role', { cookie, body: { role: 'customer' } });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'role_already_chosen' });
  });

  it('chooses a pro role from the registered name alone', async () => {
    const cookie = sessionCookie(await registerAndVerify());
    const chosen = await call(t, 'POST', '/account/role', { cookie, body: { role: 'pro' } });
    expect(chosen.json().user).toMatchObject({ role: 'pro', firstName: 'Sara' });
    expect((await t.pool.query('SELECT 1 FROM pro_profiles')).rowCount).toBe(1);
  });

  it('refuses an expired link', async () => {
    await register(valid);
    await t.pool.query("UPDATE email_verifications SET expires_at = now() - interval '1 second'");
    expect((await verify(linkToken())).json()).toEqual({ error: 'invalid_verification_link' });
    expect((await login()).json()).toEqual({ error: 'email_not_verified' });
  });

  it('sends a new link on request, which replaces the old one, and answers the same for unknown emails', async () => {
    await register(valid);
    const first = linkToken();
    const resent = await call(t, 'POST', '/auth/verify-email/resend', { body: { email: 'SARA@example.com' } });
    expect(resent.statusCode).toBe(202);
    const second = linkToken();
    expect(second).not.toBe(first);
    expect((await verify(first)).json()).toEqual({ error: 'invalid_verification_link' });
    expect((await verify(second)).statusCode).toBe(200);

    const sent = t.emails.length;
    const unknown = await call(t, 'POST', '/auth/verify-email/resend', { body: { email: 'nobody@example.com' } });
    expect(unknown.statusCode).toBe(202);
    // Already confirmed: nothing more is sent either.
    expect((await call(t, 'POST', '/auth/verify-email/resend', { body: { email: 'sara@example.com' } })).statusCode).toBe(202);
    expect(t.emails.length).toBe(sent);
    expect((await call(t, 'POST', '/auth/verify-email/resend', { body: { email: 'sara@example' } })).json()).toEqual({
      error: 'invalid_email',
    });
  });

  it('limits how often a link can be sent again', async () => {
    await register(valid);
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      statuses.push((await call(t, 'POST', '/auth/verify-email/resend', { body: { email: 'sara@example.com' } })).statusCode);
    }
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429]);
  });

  it('says when the email is already registered', async () => {
    await register(valid);
    const again = await register({ ...valid, email: 'SARA@example.com', firstName: 'Other' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'email_taken' });
  });

  it('refuses invalid emails, weak passwords and unaccepted terms', async () => {
    expect((await register({ ...valid, email: 'sara@example' })).json()).toEqual({ error: 'invalid_email' });
    expect((await register({ ...valid, password: 'gardening' })).json()).toEqual({ error: 'weak_password' });
    expect((await register({ ...valid, password: '1234567' })).json()).toEqual({ error: 'weak_password' });
    expect((await register({ ...valid, acceptTerms: false })).json()).toEqual({ error: 'terms_not_accepted' });
  });

  it('refuses empty and missing fields', async () => {
    expect((await register({ ...valid, firstName: '   ' })).statusCode).toBe(400);
    const { lastName: _omit, ...withoutLastName } = valid;
    void _omit;
    expect((await register(withoutLastName)).json()).toEqual({ error: 'validation_failed', field: 'lastName' });
    expect((await register({ ...valid, firstName: '   ' })).json()).toEqual({ error: 'validation_failed', field: 'firstName' });
    expect((await register({ ...valid, email: 'x'.repeat(300) })).json()).toEqual({ error: 'validation_failed', field: 'email' });
  });
});

describe('email log-in', () => {
  it('refuses to sign in until the email is confirmed, and only says so after the right password', async () => {
    await register(valid);
    const unverified = await login();
    expect(unverified.statusCode).toBe(403);
    expect(unverified.json()).toEqual({ error: 'email_not_verified' });
    expect(unverified.cookies).toEqual([]);
    expect((await login('sara@example.com', 'garden43')).json()).toEqual({ error: 'invalid_login' });
    await verify(linkToken());
    expect((await login()).statusCode).toBe(200);
  });

  it('signs in with email and password, and refuses a wrong password', async () => {
    await registerAndVerify();
    const ok = await call(t, 'POST', '/auth/login', { body: { email: 'SARA@example.com', password: 'garden42' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.email).toBe('sara@example.com');
    const wrong = await call(t, 'POST', '/auth/login', { body: { email: 'sara@example.com', password: 'garden43' } });
    expect(wrong.json()).toEqual({ error: 'invalid_login' });
    const unknown = await call(t, 'POST', '/auth/login', { body: { email: 'nobody@example.com', password: 'garden42' } });
    expect(unknown.json()).toEqual({ error: 'invalid_login' });
  });

  it('never locks an account, however many wrong passwords, but answers them slowly', async () => {
    await registerAndVerify();
    for (let i = 0; i < 7; i += 1) {
      const started = Date.now();
      const wrong = await call(t, 'POST', '/auth/login', { body: { email: 'sara@example.com', password: 'wrong123' } });
      expect(wrong.json()).toEqual({ error: 'invalid_login' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(FAILED_LOGIN_DELAY_MS - 50);
    }
    const right = await call(t, 'POST', '/auth/login', { body: { email: 'sara@example.com', password: 'garden42' } });
    expect(right.statusCode).toBe(200);
  }, 30_000);

  it('never lets an admin in through the customer log-in', async () => {
    await t.pool.query(
      `INSERT INTO users (username, email, password_hash, role)
       SELECT 'boss', 'boss@misk.app', password_hash, 'admin' FROM (SELECT $1::text AS password_hash) p`,
      ['$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$aGFzaA'],
    );
    const response = await call(t, 'POST', '/auth/login', { body: { email: 'boss@misk.app', password: 'anything1' } });
    expect(response.json()).toEqual({ error: 'invalid_login' });
  });
});

describe('forgot password', () => {
  const forgot = (email: string) => call(t, 'POST', '/auth/forgot-password', { body: { email } });
  const reset = (token: string, password: string) => call(t, 'POST', '/auth/reset-password', { body: { token, password } });
  /** The token in the newest reset link emailed to this address. */
  function resetToken(to = 'sara@example.com'): string {
    const email = [...t.emails].reverse().find((e) => e.to === to && e.subject === 'Reset your MISK password');
    const token = email?.text.match(/\/reset-password#token=([\w-]+)/)?.[1];
    if (!token) throw new Error(`No reset link was emailed to ${to}`);
    return token;
  }

  it('emails a 30-minute link that sets a new password, after which only the new one signs in', async () => {
    await registerAndVerify();
    expect((await forgot(' Sara@Example.com ')).statusCode).toBe(202);
    const email = t.emails.at(-1);
    expect(email).toMatchObject({ to: 'sara@example.com', subject: 'Reset your MISK password' });
    expect(email?.text).toContain('within 30 minutes');
    expect(email?.text).toContain('http://localhost:5173/reset-password#token=');

    expect((await reset(resetToken(), 'meadow77')).statusCode).toBe(204);
    expect((await login('sara@example.com', 'garden42')).json()).toEqual({ error: 'invalid_login' });
    expect((await login('sara@example.com', 'meadow77')).statusCode).toBe(200);
  });

  it('works once, and a newer link replaces an older one', async () => {
    await registerAndVerify();
    await forgot('sara@example.com');
    const first = resetToken();
    await forgot('sara@example.com');
    const second = resetToken();
    expect((await reset(first, 'meadow77')).json()).toEqual({ error: 'invalid_reset_link' });
    expect((await reset(second, 'meadow77')).statusCode).toBe(204);
    expect((await reset(second, 'another99')).json()).toEqual({ error: 'invalid_reset_link' });
  });

  it('stops working after 30 minutes', async () => {
    await registerAndVerify();
    await forgot('sara@example.com');
    await t.pool.query("UPDATE password_resets SET expires_at = now() - interval '1 second'");
    expect((await reset(resetToken(), 'meadow77')).json()).toEqual({ error: 'invalid_reset_link' });
    expect((await login()).statusCode).toBe(200);
  });

  it('keeps the password rules and leaves the link usable after a weak password', async () => {
    await registerAndVerify();
    await forgot('sara@example.com');
    for (const weak of ['short1', 'onlyletters', '1234567890']) {
      expect((await reset(resetToken(), weak)).json()).toEqual({ error: 'weak_password' });
    }
    expect((await reset(resetToken(), 'meadow77')).statusCode).toBe(204);
  });

  it('checks the email format, and answers the same whether or not the account exists', async () => {
    expect((await forgot('not-an-email')).json()).toEqual({ error: 'invalid_email' });
    expect(t.emails).toEqual([]);
    const unknown = await forgot('nobody@example.com');
    expect(unknown.statusCode).toBe(202);
    expect(unknown.json()).toEqual({});
    // Only the inbox owner learns that no account uses the address, with a way to sign up (D61).
    expect(t.emails).toEqual([
      expect.objectContaining({
        to: 'nobody@example.com',
        subject: 'Your MISK password reset request',
        text: expect.stringContaining('no MISK account uses it'),
      }),
    ]);
    expect(t.emails[0]?.text).toContain('http://localhost:5173/signup');
    expect(t.emails[0]?.text).not.toContain('reset-password#token=');
  });

  it('tells a phone-only account that there is no password, and stays silent for a disabled one', async () => {
    await t.pool.query(`INSERT INTO users (phone, email, role, first_name) VALUES ('+4915100000099', 'phone@example.com', 'customer', 'Pia')`);
    await t.pool.query(
      `INSERT INTO users (phone, email, password_hash, role, first_name, disabled_at) VALUES ('+4915100000098', 'gone@example.com', 'x', 'customer', 'Gil', now())`,
    );
    expect((await forgot('phone@example.com')).statusCode).toBe(202);
    expect(t.emails.at(-1)).toMatchObject({ to: 'phone@example.com', subject: 'Log in to MISK with your phone' });
    expect(t.emails.at(-1)?.text).toContain('http://localhost:5173/signin?method=phone');
    const before = t.emails.length;
    expect((await forgot('gone@example.com')).statusCode).toBe(202);
    expect(t.emails).toHaveLength(before);
  });

  it('signs the account out everywhere and confirms an unconfirmed email', async () => {
    const session = sessionCookie(await registerAndVerify(), 'misk_session');
    expect((await call(t, 'GET', '/auth/me', { cookie: session })).statusCode).toBe(200);
    await forgot('sara@example.com');
    await reset(resetToken(), 'meadow77');
    expect((await call(t, 'GET', '/auth/me', { cookie: session })).statusCode).toBe(401);

    expect((await register({ ...valid, email: 'ben@example.com' })).statusCode).toBe(201);
    await forgot('ben@example.com');
    expect((await reset(resetToken('ben@example.com'), 'meadow77')).statusCode).toBe(204);
    expect((await login('ben@example.com', 'meadow77')).statusCode).toBe(200);
  });

  it('never resets an admin account from the app, and limits how often a link can be asked for', async () => {
    await t.pool.query(`INSERT INTO users (username, email, password_hash, role) VALUES ('boss', 'boss@example.com', 'x', 'admin')`);
    expect((await forgot('boss@example.com')).statusCode).toBe(202);
    // The team member is pointed to the control panel instead, and no reset link is made (D61).
    expect(t.emails).toEqual([expect.objectContaining({ to: 'boss@example.com', subject: 'Reset your MISK team password on the control panel' })]);
    expect(t.emails[0]?.text).not.toContain('reset-password#token=');
    expect((await t.pool.query('SELECT count(*)::int AS n FROM password_resets')).rows[0]?.n).toBe(0);
    t.emails.length = 0;

    await registerAndVerify();
    t.emails.length = 0;
    for (let i = 0; i < 3; i += 1) expect((await forgot('sara@example.com')).statusCode).toBe(202);
    expect((await forgot('sara@example.com')).json()).toEqual({ error: 'too_many_attempts' });
    expect(t.emails).toHaveLength(3);
  });
});
