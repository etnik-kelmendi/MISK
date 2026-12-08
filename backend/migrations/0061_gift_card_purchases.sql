-- Up Migration
-- D142: customers buy gift cards in the app. The card itself is a promo code of kind 'gift_card' (D141), made turned off
-- (active = false) in the same transaction as the purchase, and turned on only once the payment is confirmed (by the
-- webhook or at once for a saved card). A purchase not paid within 30 minutes expires and its code never turns on.
CREATE TABLE gift_card_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id uuid NOT NULL REFERENCES users (id),
  -- One purchase per card; the card is never shared between purchases.
  promo_code_id uuid NOT NULL UNIQUE REFERENCES promo_codes (id),
  category_id uuid NOT NULL REFERENCES categories (id),
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 500 AND 50000),
  -- Plain text the buyer typed, trimmed: who the card is for, and a short note.
  recipient_name text CHECK (recipient_name IS NULL OR char_length(recipient_name) BETWEEN 1 AND 40),
  message text CHECK (message IS NULL OR char_length(message) BETWEEN 1 AND 200),
  -- pending: waiting for the payment; failed: the last try was refused (it may still be paid within the 30 minutes);
  -- paid: the card works; expired: never paid; refunded: the team gave the money back.
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'paid', 'expired', 'refunded')),
  payment_choice text NOT NULL CHECK (payment_choice IN ('card', 'new_card', 'apple_pay', 'google_pay')),
  payment_intent_id text UNIQUE,
  charge_id text,
  -- How it was paid, kept for the receipt once the payment provider has said (like bookings, migration 0036).
  payment_method_brand text,
  payment_method_last4 text,
  payment_method_wallet text,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  expired_at timestamptz,
  refunded_at timestamptz,
  refunded_by uuid REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT gift_card_purchases_paid CHECK ((paid_at IS NOT NULL) = (status IN ('paid', 'refunded'))),
  CONSTRAINT gift_card_purchases_refunded CHECK ((refunded_at IS NOT NULL) = (status = 'refunded')),
  CONSTRAINT gift_card_purchases_expired CHECK ((expired_at IS NOT NULL) = (status = 'expired'))
);
CREATE INDEX gift_card_purchases_buyer_idx ON gift_card_purchases (buyer_id, created_at DESC);
-- The 30-minute expiry looks only at purchases still waiting.
CREATE INDEX gift_card_purchases_waiting_idx ON gift_card_purchases (created_at) WHERE status IN ('pending', 'failed');

-- Down Migration
DROP TABLE gift_card_purchases;
