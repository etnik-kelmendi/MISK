-- Up Migration
-- D140: referrals, "Give €10, get €10". Each customer has a personal link with a code. A new customer who signs up
-- through it gets the credit at once; the customer who invited them gets the same when that friend's first booking is
-- charged. Credit is used up on the next bookings, off the job price, and MISK pays it like a promo code (D139).

-- The amount for each side; 0 turns referrals off. Settings, Fees & payments.
ALTER TABLE settings
  ADD COLUMN referral_credit_cents integer NOT NULL DEFAULT 1000 CHECK (referral_credit_cents BETWEEN 0 AND 5000);

CREATE TABLE referral_codes (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  -- Eight letters and digits without the ones people mix up (0/O, 1/I/L).
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-HJKMNP-Z2-9]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- A customer is invited once at most.
  referred_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  -- The amount at the time of signing up, for both sides, so a later change in Settings never changes a promise.
  credit_cents integer NOT NULL CHECK (credit_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When the friend's first booking was charged and the inviter got their credit.
  rewarded_at timestamptz,
  reward_booking_id uuid REFERENCES bookings (id) ON DELETE SET NULL,
  CONSTRAINT referrals_not_self CHECK (referrer_id <> referred_id)
);
CREATE INDEX referrals_referrer_idx ON referrals (referrer_id);

-- Credit a customer was given; what bookings used of it is on the bookings (credit_cents).
CREATE TABLE customer_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  reason text NOT NULL CHECK (reason IN ('referral_welcome', 'referral_reward')),
  referral_id uuid NOT NULL REFERENCES referrals (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Each referral gives each side its credit once.
  CONSTRAINT customer_credits_once UNIQUE (referral_id, reason)
);
CREATE INDEX customer_credits_user_idx ON customer_credits (user_id);

-- What credit took off a booking's job price, and everything taken off it for the customer (promo code and credit),
-- which every total the customer pays uses.
ALTER TABLE bookings
  ADD COLUMN credit_cents integer NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  ADD COLUMN discount_cents integer GENERATED ALWAYS AS (promo_discount_cents + credit_cents) STORED,
  DROP CONSTRAINT bookings_promo_within_price,
  ADD CONSTRAINT bookings_discount_within_price CHECK (promo_discount_cents + credit_cents <= price_cents);
CREATE INDEX bookings_credit_idx ON bookings (customer_id) WHERE credit_cents > 0;

-- Down Migration
DROP INDEX bookings_credit_idx;
ALTER TABLE bookings
  DROP CONSTRAINT bookings_discount_within_price,
  DROP COLUMN discount_cents,
  DROP COLUMN credit_cents,
  ADD CONSTRAINT bookings_promo_within_price CHECK (promo_discount_cents <= price_cents);
DROP TABLE customer_credits;
DROP TABLE referrals;
DROP TABLE referral_codes;
ALTER TABLE settings DROP COLUMN referral_credit_cents;
