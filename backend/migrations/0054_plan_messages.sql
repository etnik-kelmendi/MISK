-- Up Migration
-- D125: the customer and the regular pro of a monthly plan write to each other (My plan, "Chat"). Like the booking
-- chat: each message remembers which pro the plan had, so a new regular pro sees only their own time on it, and a
-- message is text, a photo or both.
CREATE TABLE plan_messages (
  id bigserial PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  pro_id uuid REFERENCES users (id) ON DELETE SET NULL,
  sender_id uuid REFERENCES users (id) ON DELETE SET NULL,
  sender_role text NOT NULL CHECK (sender_role IN ('customer', 'pro')),
  body text CHECK (char_length(body) BETWEEN 1 AND 1000),
  photo_id uuid REFERENCES uploads (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When the other side first saw it.
  read_at timestamptz,
  CONSTRAINT plan_messages_has_content CHECK (body IS NOT NULL OR photo_id IS NOT NULL)
);
CREATE INDEX plan_messages_subscription_idx ON plan_messages (subscription_id, id);
CREATE INDEX plan_messages_photo_idx ON plan_messages (photo_id) WHERE photo_id IS NOT NULL;

-- Down Migration
DROP TABLE plan_messages;
