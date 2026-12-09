-- Up Migration
-- D147: customers and pros can sign in with Google or Apple (answers Q1). Each is turned on only when its client ID is
-- set on the server. An identity is the provider's own, unchanging id for the person ("sub"), never their email.
CREATE TABLE user_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google', 'apple')),
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  -- The email the provider gave when the identity was linked, for the person's own information only.
  email text CHECK (char_length(email) <= 254),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject),
  UNIQUE (user_id, provider)
);

-- An account may now have no phone and no password when it signs in with Google or Apple. The flag says so, because a
-- check constraint cannot look at another table; it is set when an identity is linked and cleared when the account is
-- closed (which also removes the identities).
ALTER TABLE users ADD COLUMN external_sign_in boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_external_not_admin CHECK (NOT external_sign_in OR role IS DISTINCT FROM 'admin');
ALTER TABLE users DROP CONSTRAINT users_sign_in_method;
ALTER TABLE users ADD CONSTRAINT users_sign_in_method CHECK (
  (role = 'admin' AND username IS NOT NULL AND password_hash IS NOT NULL AND phone IS NULL)
  OR (
    (role IS NULL OR role <> 'admin') AND username IS NULL
    AND (phone IS NOT NULL OR (email IS NOT NULL AND password_hash IS NOT NULL) OR external_sign_in)
    -- A password always belongs to an email address, never to a phone-only account.
    AND (password_hash IS NULL OR email IS NOT NULL)
  )
  OR (
    (role IS NULL OR role <> 'admin') AND disabled_at IS NOT NULL AND NOT external_sign_in
    AND phone IS NULL AND email IS NULL AND username IS NULL AND password_hash IS NULL
  )
);

-- Down Migration
-- Accounts that only sign in with Google or Apple cannot meet the old rule; they are closed like D65's closed accounts.
UPDATE users SET disabled_at = COALESCE(disabled_at, now()), email = NULL, external_sign_in = false
WHERE external_sign_in AND phone IS NULL AND password_hash IS NULL;
ALTER TABLE users DROP CONSTRAINT users_sign_in_method;
ALTER TABLE users ADD CONSTRAINT users_sign_in_method CHECK (
  (role = 'admin' AND username IS NOT NULL AND password_hash IS NOT NULL AND phone IS NULL)
  OR (
    (role IS NULL OR role <> 'admin') AND username IS NULL
    AND (phone IS NOT NULL OR (email IS NOT NULL AND password_hash IS NOT NULL))
    AND (password_hash IS NULL OR email IS NOT NULL)
  )
  OR (
    (role IS NULL OR role <> 'admin') AND disabled_at IS NOT NULL
    AND phone IS NULL AND email IS NULL AND username IS NULL AND password_hash IS NULL
  )
);
ALTER TABLE users DROP CONSTRAINT users_external_not_admin;
ALTER TABLE users DROP COLUMN external_sign_in;
DROP TABLE user_identities;
