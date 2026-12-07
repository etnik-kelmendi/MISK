-- Up Migration
-- D139: promo codes. The team creates codes with a percentage or a fixed euro discount, a last valid day and a usage
-- limit; customers enter one on Review & pay. A booking keeps the code and the discount it got, so receipts, refunds
-- and revenue stay right after the code changes or is turned off. The discount comes off the job price only (never
-- the service fee or extra work), and MISK pays it: the pro's share is still worked out from the full job price.
CREATE TABLE promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Upper case letters, digits and dashes, as customers type it in any case.
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{2,23}$'),
  discount_kind text NOT NULL CHECK (discount_kind IN ('percent', 'amount')),
  -- Percent: 1 to 100. Amount: cents.
  discount_value integer NOT NULL CHECK (discount_value > 0),
  -- The last day the code can be used, in the market's time zone.
  expires_on date NOT NULL,
  -- How many bookings may use it in all; each customer may use a code once.
  usage_limit integer NOT NULL CHECK (usage_limit > 0),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_percent_range CHECK (discount_kind <> 'percent' OR discount_value <= 100)
);
CREATE UNIQUE INDEX promo_codes_code_key ON promo_codes (code);

ALTER TABLE bookings
  ADD COLUMN promo_code_id uuid REFERENCES promo_codes (id),
  -- The code as it was entered, kept for receipts.
  ADD COLUMN promo_code text,
  ADD COLUMN promo_discount_cents integer NOT NULL DEFAULT 0 CHECK (promo_discount_cents >= 0),
  ADD CONSTRAINT bookings_promo_within_price CHECK (promo_discount_cents <= price_cents),
  ADD CONSTRAINT bookings_promo_complete CHECK ((promo_code_id IS NULL) = (promo_code IS NULL));
CREATE INDEX bookings_promo_code_idx ON bookings (promo_code_id, customer_id) WHERE promo_code_id IS NOT NULL;

-- Down Migration
DROP INDEX bookings_promo_code_idx;
ALTER TABLE bookings
  DROP CONSTRAINT bookings_promo_complete,
  DROP CONSTRAINT bookings_promo_within_price,
  DROP COLUMN promo_discount_cents,
  DROP COLUMN promo_code,
  DROP COLUMN promo_code_id;
DROP TABLE promo_codes;
