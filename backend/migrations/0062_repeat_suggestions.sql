-- Up Migration
-- D143: a smarter "Book again". The team says how often a service usually repeats and in which months it makes sense;
-- Home then suggests booking it again once the customer is due, and nudges a monthly plan for a trade they book a lot.

-- repeat_days: how many days after a finished booking the service is usually needed again; NULL = never suggested.
-- season_from / season_to: the months (1-12, in the market's time zone) the service is suggested in, like a plan's
-- season (D124): from > to wraps over New Year (11 to 2 is November to February). Both NULL = all year.
ALTER TABLE services
  ADD COLUMN repeat_days smallint CHECK (repeat_days BETWEEN 7 AND 365),
  ADD COLUMN season_from smallint CHECK (season_from BETWEEN 1 AND 12),
  ADD COLUMN season_to smallint CHECK (season_to BETWEEN 1 AND 12),
  ADD CONSTRAINT services_season_complete CHECK ((season_from IS NULL) = (season_to IS NULL));

-- "Not now" on a Home card, remembered on the server. A dismissal counts until the customer's next completed
-- booking of that service (or of that trade, for the plan nudge): it is older than that booking, so the card may come back.
CREATE TABLE repeat_dismissals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  service_id uuid REFERENCES services (id) ON DELETE CASCADE,
  category_id uuid REFERENCES categories (id) ON DELETE CASCADE,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  -- A repeat suggestion is for one service, a plan nudge for one trade.
  CONSTRAINT repeat_dismissals_one_target CHECK ((service_id IS NULL) <> (category_id IS NULL))
);
CREATE UNIQUE INDEX repeat_dismissals_service_idx ON repeat_dismissals (customer_id, service_id) WHERE service_id IS NOT NULL;
CREATE UNIQUE INDEX repeat_dismissals_category_idx ON repeat_dismissals (customer_id, category_id) WHERE category_id IS NOT NULL;

-- Down Migration
DROP TABLE repeat_dismissals;
ALTER TABLE services
  DROP CONSTRAINT services_season_complete,
  DROP COLUMN season_to,
  DROP COLUMN season_from,
  DROP COLUMN repeat_days;
