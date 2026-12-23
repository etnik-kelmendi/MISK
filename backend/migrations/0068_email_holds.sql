-- Up Migration
-- D171: when an account changes its email, the old address is held for that account for 30 days. Nobody else can
-- open an account with it or move their own email to it in that time, so a person whose email was changed by someone
-- else (a stolen session, a shared phone) can still get their account back; the account itself may always take its
-- own old address back. Expired rows mean nothing and are cleared as new ones are written. Closing the account
-- releases its holds (close-account.ts) along with its other sign-in data.
CREATE TABLE email_holds (
  email text PRIMARY KEY CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  held_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_holds_user_idx ON email_holds (user_id);
CREATE INDEX email_holds_until_idx ON email_holds (held_until);

-- Down Migration
DROP TABLE email_holds;
