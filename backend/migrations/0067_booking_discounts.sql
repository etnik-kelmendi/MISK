-- Up Migration
-- D153: the team adds a discount to a one-off booking from its panel in Bookings: a fixed amount or a percentage of the
-- job price, with a reason. Like a promo code (D139) it comes off the job price only and MISK pays it: the pro's share
-- stays on the full price. Every discount is kept here; the booking keeps their sum, which joins promo code and
-- credit in discount_cents, so every total the customer pays (the charge, lists, receipt, invoice, revenue) uses it.
CREATE TABLE booking_discounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  admin_id uuid REFERENCES users (id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('amount', 'percent')),
  -- Amount: cents. Percent: 1 to 100 of the job price.
  value integer NOT NULL CHECK (value > 0),
  -- What it took off, in cents (a percentage rounded to the cent).
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  -- 'charge': the money was still held and is taken that much less; 'refund': it was already taken, so the amount went
  -- back to the customer's card.
  applied_to text NOT NULL CHECK (applied_to IN ('charge', 'refund')),
  told_customer boolean NOT NULL DEFAULT false,
  -- The form's id for one submit, so sending it twice adds the discount once.
  request_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_discounts_percent_range CHECK (kind <> 'percent' OR value <= 100)
);
CREATE INDEX booking_discounts_booking_idx ON booking_discounts (booking_id, created_at);

-- discount_cents is generated, so it is made again with the team's discounts in it; the check keeps everything taken
-- off within the job price.
ALTER TABLE bookings
  ADD COLUMN admin_discount_cents integer NOT NULL DEFAULT 0 CHECK (admin_discount_cents >= 0),
  DROP CONSTRAINT bookings_discount_within_price,
  DROP COLUMN discount_cents;
ALTER TABLE bookings
  ADD COLUMN discount_cents integer GENERATED ALWAYS AS (promo_discount_cents + credit_cents + admin_discount_cents) STORED,
  ADD CONSTRAINT bookings_discount_within_price CHECK (promo_discount_cents + credit_cents + admin_discount_cents <= price_cents);

ALTER TABLE booking_admin_actions DROP CONSTRAINT booking_admin_actions_action_check;
ALTER TABLE booking_admin_actions ADD CONSTRAINT booking_admin_actions_action_check CHECK (action IN (
  'assigned', 'restarted_search', 'rescheduled', 'cancelled', 'refunded', 'charged_after_problem',
  'pro_cancelled', 'issue_reported', 'issue_resolved', 'no_show', 'waiting_paid', 'late_warning',
  'payment_held', 'payment_released', 'revisit_arranged', 'problem_resolved', 'problem_reopened', 'issue_reopened',
  'discounted'
));

-- Down Migration
DELETE FROM booking_admin_actions WHERE action = 'discounted';
ALTER TABLE booking_admin_actions DROP CONSTRAINT booking_admin_actions_action_check;
ALTER TABLE booking_admin_actions ADD CONSTRAINT booking_admin_actions_action_check CHECK (action IN (
  'assigned', 'restarted_search', 'rescheduled', 'cancelled', 'refunded', 'charged_after_problem',
  'pro_cancelled', 'issue_reported', 'issue_resolved', 'no_show', 'waiting_paid', 'late_warning',
  'payment_held', 'payment_released', 'revisit_arranged', 'problem_resolved', 'problem_reopened', 'issue_reopened'
));
ALTER TABLE bookings
  DROP CONSTRAINT bookings_discount_within_price,
  DROP COLUMN discount_cents;
ALTER TABLE bookings
  DROP COLUMN admin_discount_cents,
  ADD COLUMN discount_cents integer GENERATED ALWAYS AS (promo_discount_cents + credit_cents) STORED,
  ADD CONSTRAINT bookings_discount_within_price CHECK (promo_discount_cents + credit_cents <= price_cents);
DROP TABLE booking_discounts;
