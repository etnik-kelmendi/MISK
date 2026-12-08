-- Up Migration
-- D141: gift cards. A gift card IS a promo code (D139) with extra rules: a fixed euro amount, one use, and a trade
-- (garden or cleaning) its booking must be in. The team makes them in Settings; customers enter the code on Review & pay
-- like any promo code. A booking keeps the code and discount as before, so receipts and refunds work unchanged.
ALTER TABLE promo_codes
  ADD COLUMN kind text NOT NULL DEFAULT 'promo' CHECK (kind IN ('promo', 'gift_card')),
  -- The trade a gift card is for; promo codes work for any trade.
  ADD COLUMN category_id uuid REFERENCES categories (id),
  ADD CONSTRAINT promo_codes_gift_card_rules CHECK (
    (kind = 'promo' AND category_id IS NULL)
    OR (kind = 'gift_card' AND discount_kind = 'amount' AND usage_limit = 1 AND category_id IS NOT NULL)
  );

-- Down Migration
ALTER TABLE promo_codes
  DROP CONSTRAINT promo_codes_gift_card_rules,
  DROP COLUMN category_id,
  DROP COLUMN kind;
