-- Up Migration
-- D145: a team member saves the filters of Bookings or Providers under a name and opens them again in one click.
-- Saved views are personal: each belongs to one team member and goes with their account.
CREATE TABLE admin_saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  page text NOT NULL CHECK (page IN ('bookings', 'providers')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  -- The page's filters as its web address keeps them, e.g. {"tab": "needs_action", "trade": "<id>"}; checked by the API.
  filters jsonb NOT NULL CHECK (jsonb_typeof(filters) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_saved_views_name_idx ON admin_saved_views (admin_id, page, lower(name));

-- Down Migration
DROP TABLE admin_saved_views;
