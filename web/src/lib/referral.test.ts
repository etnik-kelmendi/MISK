import { forgetReferral, normalizeReferralCode, rememberedReferral, rememberReferral, REMEMBER_DAYS } from './referral';

/** D140: the referral code a link opened is remembered on the device until the person signs up. */

const DAY = 86_400_000;

beforeEach(() => localStorage.clear());

describe('referral code', () => {
  it('takes a code in any case with spaces around it, and nothing that cannot be one', () => {
    expect(normalizeReferralCode(' ab2cd3ef ')).toBe('AB2CD3EF');
    expect(normalizeReferralCode('AB2CD3E0')).toBeNull();
    expect(normalizeReferralCode('ABCDEFGHJ')).toBeNull();
    expect(normalizeReferralCode('')).toBeNull();
  });

  it('is remembered for 30 days, the newest link winning, and forgotten once used', () => {
    const now = Date.UTC(2026, 11, 8);
    rememberReferral('ab2cd3ef', now);
    expect(rememberedReferral(now + DAY)).toBe('AB2CD3EF');
    rememberReferral('ZZZZ2222', now);
    expect(rememberedReferral(now)).toBe('ZZZZ2222');
    expect(rememberedReferral(now + REMEMBER_DAYS * DAY)).toBeNull();
    forgetReferral();
    expect(rememberedReferral(now)).toBeNull();
  });

  it('ignores a broken or made-up saved value', () => {
    rememberReferral('not a code');
    expect(rememberedReferral()).toBeNull();
    localStorage.setItem('misk.referral', '{oops');
    expect(rememberedReferral()).toBeNull();
    localStorage.setItem('misk.referral', JSON.stringify({ code: 'IIIIIIII', at: Date.now() }));
    expect(rememberedReferral()).toBeNull();
  });
});
