import { createPublicKey, verify } from 'node:crypto';

/**
 * Checks ID tokens from Google and Apple (D147): an RS256 JSON Web Token signed with one of the provider's published
 * keys, issued by the provider, for MISK's client ID, not expired, and carrying the nonce MISK handed out for this
 * sign-in. Only Node's crypto is used: no token library to trust or update.
 */
export const SOCIAL_PROVIDERS = ['google', 'apple'] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

export const PROVIDER_INFO: Record<SocialProvider, { keysUrl: string; issuers: string[] }> = {
  google: { keysUrl: 'https://www.googleapis.com/oauth2/v3/certs', issuers: ['https://accounts.google.com', 'accounts.google.com'] },
  apple: { keysUrl: 'https://appleid.apple.com/auth/keys', issuers: ['https://appleid.apple.com'] },
};

/** Clock difference tolerated between MISK and the provider. */
export const CLOCK_SKEW_SECONDS = 60;
/** Published keys are read again after this long, or sooner when a token names a key MISK does not have yet. */
export const KEYS_TTL_MS = 60 * 60 * 1000;
/** A token naming an unknown key reads the keys again at most this often, so bad tokens cannot flood the provider. */
export const KEYS_REFRESH_MIN_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_TOKEN_LENGTH = 8192;

/** One published key as a JSON Web Key; only RSA keys are used. */
export interface PublishedKey {
  kty?: string;
  kid?: string;
  alg?: string;
  n?: string;
  e?: string;
}

/** Reads a provider's published signing keys. Throws when it cannot. */
export type KeyFetcher = (provider: SocialProvider) => Promise<PublishedKey[]>;

export const fetchPublishedKeys: KeyFetcher = async (provider) => {
  const response = await fetch(PROVIDER_INFO[provider].keysUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`${provider} keys answered ${response.status}`);
  }
  const body = (await response.json()) as { keys?: unknown };
  if (!Array.isArray(body.keys)) {
    throw new Error(`${provider} keys had no key list`);
  }
  return body.keys as PublishedKey[];
};

/** Caches each provider's keys, reading them again when old or when a token names a new one. */
export function createKeyStore(fetcher: KeyFetcher, now: () => number = Date.now) {
  const cache = new Map<SocialProvider, { keys: PublishedKey[]; fetchedAt: number }>();
  async function load(provider: SocialProvider): Promise<PublishedKey[]> {
    const keys = await fetcher(provider);
    cache.set(provider, { keys, fetchedAt: now() });
    return keys;
  }
  return async function keyFor(provider: SocialProvider, kid: string): Promise<PublishedKey | null> {
    const cached = cache.get(provider);
    let keys = cached && now() - cached.fetchedAt < KEYS_TTL_MS ? cached.keys : await load(provider);
    let key = keys.find((k) => k.kid === kid);
    if (!key && cached && now() - (cache.get(provider)?.fetchedAt ?? 0) >= KEYS_REFRESH_MIN_MS) {
      keys = await load(provider);
      key = keys.find((k) => k.kid === kid);
    }
    return key ?? null;
  };
}

export type KeyLookup = ReturnType<typeof createKeyStore>;

export interface VerifiedIdentity {
  subject: string;
  /** Lower-case email, only when the provider says it is verified. */
  email: string | null;
}

export class InvalidTokenError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'InvalidTokenError';
  }
}

function decodePart(part: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new InvalidTokenError('malformed');
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidTokenError('malformed');
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof InvalidTokenError) throw error;
    throw new InvalidTokenError('malformed');
  }
}

/** Apple sends booleans as "true" and "false" in some claims. */
const isTrue = (value: unknown) => value === true || value === 'true';

export async function verifyIdToken(
  token: string,
  input: { provider: SocialProvider; clientId: string; nonce: string; keyFor: KeyLookup; nowMs?: number },
): Promise<VerifiedIdentity> {
  if (token.length > MAX_TOKEN_LENGTH) throw new InvalidTokenError('too_long');
  const parts = token.split('.');
  if (parts.length !== 3) throw new InvalidTokenError('malformed');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodePart(headerPart);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new InvalidTokenError('unsupported_key');

  const jwk = await input.keyFor(input.provider, header.kid);
  if (!jwk || jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') throw new InvalidTokenError('unknown_key');
  let signed: boolean;
  try {
    const publicKey = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
    signed = verify('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), publicKey, Buffer.from(signaturePart, 'base64url'));
  } catch {
    throw new InvalidTokenError('bad_key');
  }
  if (!signed) throw new InvalidTokenError('bad_signature');

  const claims = decodePart(payloadPart);
  const now = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (typeof claims.iss !== 'string' || !PROVIDER_INFO[input.provider].issuers.includes(claims.iss))
    throw new InvalidTokenError('wrong_issuer');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(input.clientId)) throw new InvalidTokenError('wrong_audience');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now) throw new InvalidTokenError('expired');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SECONDS > now) throw new InvalidTokenError('not_yet_valid');
  if (typeof claims.nonce !== 'string' || claims.nonce !== input.nonce) throw new InvalidTokenError('wrong_nonce');
  if (typeof claims.sub !== 'string' || claims.sub.length < 1 || claims.sub.length > 255) throw new InvalidTokenError('no_subject');

  const email =
    typeof claims.email === 'string' && claims.email.length <= 254 && isTrue(claims.email_verified)
      ? claims.email.trim().toLowerCase()
      : null;
  return { subject: claims.sub, email };
}
