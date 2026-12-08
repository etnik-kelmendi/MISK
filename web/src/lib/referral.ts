/**
 * A friend's referral link (D140) opens /r/CODE. The code is remembered on this device until the person signs up and
 * chooses "customer", even when they confirm their email in another tab or come back a few days later. It is kept
 * for REMEMBER_DAYS at most; the newest link opened wins.
 */
const KEY = 'misk.referral';
export const REMEMBER_DAYS = 30;
const DAY_MS = 86_400_000;

/** The code alphabet of the API: letters and digits without 0/O and 1/I/L, eight long. */
const CODE = /^[A-HJKMNP-Z2-9]{8}$/;

/** A code as people type or paste it: any case, spaces around it ignored; null when it cannot be a code. */
export function normalizeReferralCode(input: string): string | null {
  const code = input.trim().toUpperCase();
  return CODE.test(code) ? code : null;
}

export function rememberReferral(code: string, now = Date.now()) {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ code: normalized, at: now }));
  } catch {
    // Storage can be blocked (private mode); the person then signs up without the friend's credit.
  }
}

/** The remembered code, or null when there is none, it is too old or storage cannot be read. */
export function rememberedReferral(now = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { code?: unknown; at?: unknown };
    const fresh = typeof saved.at === 'number' && now - saved.at < REMEMBER_DAYS * DAY_MS;
    return fresh && typeof saved.code === 'string' ? normalizeReferralCode(saved.code) : null;
  } catch {
    return null;
  }
}

/** Forgets the code once it was sent with the role choice: a link is used once. */
export function forgetReferral() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to forget when storage is blocked.
  }
}
