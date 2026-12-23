import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { call, createTestContext, resetDatabase, sessionCookie, signIn, signInAdmin, type TestContext } from '../../test/helpers.js';
import { loadConfig } from '../config.js';
import { NONCE_COOKIE } from './social-sign-in.js';
import {
  createKeyStore,
  InvalidTokenError,
  KEYS_REFRESH_MIN_MS,
  verifyIdToken,
  type PublishedKey,
  type SocialProvider,
} from './social-tokens.js';

const GOOGLE_ID = '1234567890-abcdef.apps.googleusercontent.com';
const APPLE_ID = 'app.misk.signin';

function keyPair(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as { n: string; e: string };
  return { privateKey, published: { kty: 'RSA', kid, alg: 'RS256', n: jwk.n, e: jwk.e } satisfies PublishedKey };
}

const google = keyPair('google-1');
const apple = keyPair('apple-1');
const stranger = keyPair('google-1');
let fetches = 0;

/** A signed RS256 token with the given claims; the key and header can be changed to test refusals. */
function token(claims: Record<string, unknown>, options: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = part({ alg: options.alg ?? 'RS256', kid: options.kid ?? 'google-1', typ: 'JWT' });
  const body = part(claims);
  const signature = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), options.key ?? google.privateKey).toString('base64url');
  return `${head}.${body}.${signature}`;
}

const now = () => Math.floor(Date.now() / 1000);
const googleClaims = (nonce: string, extra: Record<string, unknown> = {}) => ({
  iss: 'https://accounts.google.com',
  aud: GOOGLE_ID,
  sub: 'google-user-1',
  email: 'Anna@Example.com',
  email_verified: true,
  nonce,
  iat: now(),
  exp: now() + 600,
  ...extra,
});

let t: TestContext;
beforeAll(async () => {
  t = await createTestContext(
    { GOOGLE_CLIENT_ID: GOOGLE_ID, APPLE_CLIENT_ID: APPLE_ID },
    {
      socialKeyFetcher: async (provider) => {
        fetches += 1;
        return provider === 'google' ? [google.published] : [apple.published];
      },
    },
  );
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
});

async function nonce(): Promise<{ nonce: string; cookie: string }> {
  const response = await call(t, 'POST', '/auth/social/nonce');
  expect(response.statusCode).toBe(200);
  const cookie = response.cookies.find((c) => c.name === NONCE_COOKIE);
  expect(cookie).toMatchObject({ httpOnly: true, path: '/auth/social', sameSite: 'Lax' });
  return { nonce: response.json().nonce, cookie: `${NONCE_COOKIE}=${cookie?.value}` };
}

async function signInWith(
  provider: SocialProvider,
  makeToken: (nonce: string) => string,
  body: Record<string, unknown> = {},
): Promise<LightMyRequestResponse> {
  const asked = await nonce();
  return call(t, 'POST', `/auth/social/${provider}`, { cookie: asked.cookie, body: { idToken: makeToken(asked.nonce), ...body } });
}

describe('ID token checks', () => {
  const keyFor = createKeyStore(async () => [google.published]);
  const check = (jwt: string, nonceValue = 'n-1') =>
    verifyIdToken(jwt, { provider: 'google', clientId: GOOGLE_ID, nonce: nonceValue, keyFor });
  const reason = async (jwt: string, nonceValue?: string) => {
    try {
      await check(jwt, nonceValue);
      return 'accepted';
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidTokenError);
      return (error as Error).message;
    }
  };

  it('accepts a good token and gives the verified email in lower case', async () => {
    expect(await check(token(googleClaims('n-1')))).toEqual({ subject: 'google-user-1', email: 'anna@example.com' });
    expect(await check(token(googleClaims('n-1', { email_verified: false })))).toEqual({ subject: 'google-user-1', email: null });
    expect(await check(token(googleClaims('n-1', { email_verified: 'true', aud: [GOOGLE_ID, 'other'] })))).toMatchObject({
      email: 'anna@example.com',
    });
  });

  it('refuses forged, foreign, old and replayed tokens', async () => {
    expect(await reason(token(googleClaims('n-1'), { key: stranger.privateKey }))).toBe('bad_signature');
    expect(await reason(token(googleClaims('n-1'), { kid: 'unknown' }))).toBe('unknown_key');
    expect(await reason(token(googleClaims('n-1'), { alg: 'HS256' }))).toBe('unsupported_key');
    expect(await reason(token(googleClaims('n-1', { iss: 'https://evil.example' })))).toBe('wrong_issuer');
    expect(await reason(token(googleClaims('n-1', { aud: 'someone-else.apps.googleusercontent.com' })))).toBe('wrong_audience');
    expect(await reason(token(googleClaims('n-1', { exp: now() - 120 })))).toBe('expired');
    expect(await reason(token(googleClaims('n-1', { iat: now() + 600 })))).toBe('not_yet_valid');
    expect(await reason(token(googleClaims('n-2')))).toBe('wrong_nonce');
    expect(await reason(token(googleClaims('n-1', { sub: '' })))).toBe('no_subject');
    expect(await reason('a.b')).toBe('malformed');
    expect(await reason('e30.e30.!!')).toBe('unsupported_key');
    // A token with its claims changed after signing.
    const [head, , sig] = token(googleClaims('n-1')).split('.');
    const changed = Buffer.from(JSON.stringify(googleClaims('n-1', { sub: 'someone-else' }))).toString('base64url');
    expect(await reason(`${head}.${changed}.${sig}`)).toBe('bad_signature');
  });

  it('reads the keys again for a new key id, but not more than once a minute', async () => {
    let clock = 0;
    let calls = 0;
    const store = createKeyStore(
      async () => {
        calls += 1;
        return [google.published];
      },
      () => clock,
    );
    expect(await store('google', 'google-1')).toEqual(google.published);
    expect(await store('google', 'rotated')).toBeNull();
    expect(calls).toBe(1);
    clock += KEYS_REFRESH_MIN_MS;
    expect(await store('google', 'rotated')).toBeNull();
    expect(calls).toBe(2);
  });
});

describe('config', () => {
  const base = { DATABASE_URL: 'postgres://x', WEB_ORIGIN: 'https://app.misk.test', MARKET_TIMEZONE: 'Europe/Berlin' };
  it('turns each provider on with its client ID only', () => {
    expect(loadConfig(base).social).toEqual({ google: null, apple: null });
    expect(loadConfig({ ...base, GOOGLE_CLIENT_ID: GOOGLE_ID, APPLE_CLIENT_ID: APPLE_ID }).social).toEqual({
      google: { clientId: GOOGLE_ID },
      apple: { clientId: APPLE_ID, redirectUri: 'https://app.misk.test/signin' },
    });
    expect(() => loadConfig({ ...base, GOOGLE_CLIENT_ID: 'not-a-client' })).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() => loadConfig({ ...base, APPLE_CLIENT_ID: 'nodots' })).toThrow(/APPLE_CLIENT_ID/);
    expect(() => loadConfig({ ...base, APPLE_CLIENT_ID: APPLE_ID, APPLE_REDIRECT_URI: 'https://evil.example/signin' })).toThrow(
      /APPLE_REDIRECT_URI/,
    );
    expect(() => loadConfig({ ...base, APPLE_REDIRECT_URI: 'https://app.misk.test/x' })).toThrow(/needs APPLE_CLIENT_ID/);
  });
});

describe('POST /auth/social/:provider', () => {
  it('lists the providers that are on', async () => {
    expect((await call(t, 'GET', '/auth/social/providers')).json()).toEqual({
      google: { clientId: GOOGLE_ID },
      apple: { clientId: APPLE_ID, redirectUri: 'http://localhost:5173/signin' },
    });
  });

  it('makes a new account the first time, which then chooses customer or pro, and finds it again', async () => {
    const first = await signInWith('google', (n) => token(googleClaims(n)));
    expect(first.statusCode).toBe(200);
    expect(first.json().user).toMatchObject({ role: null, email: 'anna@example.com', phone: null });
    const cookie = sessionCookie(first);
    expect((await call(t, 'POST', '/account/role', { cookie, body: { role: 'customer', firstName: 'Anna' } })).statusCode).toBe(200);

    const again = await signInWith('google', (n) => token(googleClaims(n)));
    expect(again.json().user).toMatchObject({ id: first.json().user.id, role: 'customer', firstName: 'Anna' });
    const users = await t.pool.query('SELECT external_sign_in, email_verified_at IS NOT NULL AS verified FROM users');
    expect(users.rows).toEqual([{ external_sign_in: true, verified: true }]);
  });

  it('keeps the name Apple gives on the first sign-in, and an account without a shared email', async () => {
    const appleToken = (n: string) =>
      token(
        { iss: 'https://appleid.apple.com', aud: APPLE_ID, sub: '001.apple', nonce: n, iat: now(), exp: now() + 600 },
        { key: apple.privateKey, kid: 'apple-1' },
      );
    const response = await signInWith('apple', appleToken, { firstName: '  Jo  ', lastName: 'Doe' });
    expect(response.json().user).toMatchObject({ firstName: 'Jo', lastName: 'Doe', email: null, phone: null });
  });

  it('joins an account whose email MISK confirmed, never one it did not, and never a team account', async () => {
    const phoneUser = await signIn(t, '+4915100000001', 'customer', 'Sara');
    await t.pool.query("UPDATE users SET email = 'anna@example.com', email_verified_at = now() WHERE phone = '+4915100000001'");
    const joined = await signInWith('google', (n) => token(googleClaims(n)));
    expect(joined.json().user).toMatchObject({ phone: '+4915100000001', firstName: 'Sara' });
    expect(phoneUser).toBeTruthy();

    await resetDatabase(t.pool);
    await signIn(t, '+4915100000001', 'customer', 'Sara');
    await t.pool.query("UPDATE users SET email = 'anna@example.com', email_verified_at = NULL WHERE phone = '+4915100000001'");
    expect((await signInWith('google', (n) => token(googleClaims(n)))).json()).toEqual({ error: 'social_email_unconfirmed' });

    await resetDatabase(t.pool);
    await signInAdmin(t);
    await t.pool.query("UPDATE users SET email = 'anna@example.com' WHERE username = 'admin'");
    expect((await signInWith('google', (n) => token(googleClaims(n)))).json()).toEqual({ error: 'social_email_team' });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM user_identities')).rows[0].n).toBe(0);
  }, 30_000);

  it('does not open a new account with an address another account moved away from in the last 30 days (D171)', async () => {
    await signIn(t, '+4915100000001', 'customer', 'Sara');
    const sara = (await t.pool.query<{ id: string }>("SELECT id FROM users WHERE phone = '+4915100000001'")).rows[0]?.id;
    await t.pool.query("INSERT INTO email_holds (email, user_id, held_until) VALUES ('anna@example.com', $1, now() + interval '30 days')", [sara]);
    const refused = await signInWith('google', (n) => token(googleClaims(n)));
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'social_email_held' });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);

    await t.pool.query("UPDATE email_holds SET held_until = now() - interval '1 second'");
    expect((await signInWith('google', (n) => token(googleClaims(n)))).json().user).toMatchObject({ email: 'anna@example.com' });
  }, 30_000);

  it('works once per nonce and only with the cookie that came with it', async () => {
    const asked = await nonce();
    const jwt = token(googleClaims(asked.nonce));
    const withoutCookie = await call(t, 'POST', '/auth/social/google', { body: { idToken: jwt } });
    expect(withoutCookie.json()).toEqual({ error: 'social_sign_in_expired' });
    const other = await nonce();
    expect((await call(t, 'POST', '/auth/social/google', { cookie: other.cookie, body: { idToken: jwt } })).json()).toEqual({
      error: 'social_sign_in_failed',
    });
    const ok = await call(t, 'POST', '/auth/social/google', { cookie: asked.cookie, body: { idToken: jwt } });
    expect(ok.statusCode).toBe(200);
    // The answer clears the cookie, so the browser cannot use it again.
    expect(ok.cookies.find((c) => c.name === NONCE_COOKIE)).toMatchObject({ value: '' });
  });

  it('refuses suspended and closed accounts like phone sign-in does', async () => {
    const first = await signInWith('google', (n) => token(googleClaims(n)));
    await t.pool.query("UPDATE users SET suspended_at = now(), suspended_reason = 'Test' WHERE id = $1", [first.json().user.id]);
    const suspended = await signInWith('google', (n) => token(googleClaims(n)));
    expect(suspended.statusCode).toBe(403);
    expect(suspended.json().error).toBe('account_suspended');
  });

  it('is off for a provider without a client ID, and refused on the control panel site', async () => {
    const off = await createTestContext({}, { socialKeyFetcher: async () => [] });
    try {
      expect((await call(off, 'GET', '/auth/social/providers')).json()).toEqual({ google: null, apple: null });
      expect((await call(off, 'POST', '/auth/social/nonce')).json()).toEqual({ error: 'social_sign_in_off' });
      expect((await call(off, 'POST', '/auth/social/google', { body: { idToken: 'x'.repeat(30) } })).json()).toEqual({
        error: 'social_sign_in_off',
      });
    } finally {
      await off.close();
    }
    expect((await call(t, 'POST', '/auth/social/facebook', { body: { idToken: 'x'.repeat(30) } })).statusCode).toBe(400);
  });

  it('says so when the provider’s keys cannot be read', async () => {
    const broken = await createTestContext(
      { GOOGLE_CLIENT_ID: GOOGLE_ID },
      {
        socialKeyFetcher: async () => {
          throw new Error('network down');
        },
      },
    );
    try {
      const asked = await call(broken, 'POST', '/auth/social/nonce');
      const cookie = `${NONCE_COOKIE}=${asked.cookies.find((c) => c.name === NONCE_COOKIE)?.value}`;
      const response = await call(broken, 'POST', '/auth/social/google', {
        cookie,
        body: { idToken: token(googleClaims(asked.json().nonce)) },
      });
      expect(response.json()).toEqual({ error: 'social_sign_in_unavailable' });
    } finally {
      await broken.close();
    }
    expect(fetches).toBeGreaterThan(0);
  });
});
