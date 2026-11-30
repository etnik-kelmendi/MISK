-- Up Migration
-- D115: the support chat between a customer and the MISK team. One conversation per account, made by the
-- customer's first message; the team only answers.
CREATE TABLE support_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The newest message, for the order of the team's list. 0 only while the first message is being saved.
  last_message_id bigint NOT NULL DEFAULT 0,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  last_customer_message_id bigint NOT NULL DEFAULT 0,
  -- The newest message each side has had on screen: later ones are unread. The team shares one mark.
  team_read_id bigint NOT NULL DEFAULT 0,
  customer_read_id bigint NOT NULL DEFAULT 0
);
CREATE INDEX support_conversations_latest_idx ON support_conversations (last_message_id DESC);
CREATE INDEX support_conversations_incoming_idx ON support_conversations (last_customer_message_id DESC);
CREATE INDEX support_conversations_unread_idx ON support_conversations (id) WHERE last_customer_message_id > team_read_id;

-- Messages are saved one at a time (an advisory lock), so a higher id is always a later message.
CREATE TABLE support_messages (
  id bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES support_conversations (id) ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('customer', 'team')),
  -- The team member who wrote a reply, for the team only; customers see "MISK support".
  author_id uuid REFERENCES users (id) ON DELETE SET NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT support_messages_author_check CHECK (sender = 'team' OR author_id IS NULL)
);
CREATE INDEX support_messages_conversation_idx ON support_messages (conversation_id, id);
CREATE INDEX support_messages_author_idx ON support_messages (author_id) WHERE author_id IS NOT NULL;

-- Whether a reply already texted or emailed the customer a moment ago.
CREATE INDEX notifications_support_reply_idx ON notifications (user_id, created_at) WHERE kind = 'support_reply';

-- Down Migration
DROP INDEX notifications_support_reply_idx;
DROP TABLE support_messages;
DROP TABLE support_conversations;
