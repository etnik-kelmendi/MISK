-- Up Migration
-- D144: a gift card keeps what a booking does not use. Its balance is its amount less what the bookings that used it
-- took (promo_discount_cents of bookings that count, D139), so it can pay for several bookings until nothing is left.
-- A gift card is no longer limited to one use; its usage_limit stays 1 and is not read for gift cards.
ALTER TABLE promo_codes
  DROP CONSTRAINT promo_codes_gift_card_rules,
  ADD CONSTRAINT promo_codes_gift_card_rules CHECK (
    (kind = 'promo' AND category_id IS NULL)
    OR (kind = 'gift_card' AND discount_kind = 'amount' AND category_id IS NOT NULL)
  );

-- Down Migration
ALTER TABLE promo_codes
  DROP CONSTRAINT promo_codes_gift_card_rules,
  ADD CONSTRAINT promo_codes_gift_card_rules CHECK (
    (kind = 'promo' AND category_id IS NULL)
    OR (kind = 'gift_card' AND discount_kind = 'amount' AND usage_limit = 1 AND category_id IS NOT NULL)
  );
