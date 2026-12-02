-- Up Migration
-- D126: reported problems are conversations in Support. A customer's "Report a problem" and a pro's on-site "Report an
-- issue" each open a conversation about that booking with the person who reported it (a second report by the same
-- person on the same booking continues it), listed under Support, Reported issues, where the team answers and manages
-- the issue. Whether an issue is open stays where it was, in bookings.problem_resolved_at and booking_issues.resolved_at,
-- so the Bookings list, the 24-hour charge and the pro app keep working from them.
ALTER TABLE support_conversations DROP CONSTRAINT support_conversations_user_id_key;
ALTER TABLE support_conversations
  ADD COLUMN kind text NOT NULL DEFAULT 'general' CHECK (kind IN ('general', 'issue')),
  ADD COLUMN booking_id uuid REFERENCES bookings (id) ON DELETE CASCADE,
  -- Who reported: the booking's customer, or a pro on site.
  ADD COLUMN reporter text CHECK (reporter IN ('customer', 'pro')),
  ADD CONSTRAINT support_conversations_issue_check CHECK ((kind = 'issue') = (booking_id IS NOT NULL AND reporter IS NOT NULL));
-- "Chat with us" stays one conversation per account; a reported issue is one per booking and person.
CREATE UNIQUE INDEX support_conversations_general_idx ON support_conversations (user_id) WHERE kind = 'general';
CREATE UNIQUE INDEX support_conversations_issue_idx ON support_conversations (booking_id, user_id) WHERE kind = 'issue';
CREATE INDEX support_conversations_kind_idx ON support_conversations (kind, last_message_id DESC);

-- System messages say what the team did (a refund, a revisit, resolved, reopened); `event` holds what each app words in
-- its own language, and the first message of a reported issue says it is the report. A message the team sent may be
-- only a file. Some system messages (payment holds) are for the team only.
ALTER TABLE support_messages DROP CONSTRAINT support_messages_sender_check;
ALTER TABLE support_messages ADD CONSTRAINT support_messages_sender_check CHECK (sender IN ('customer', 'team', 'system'));
ALTER TABLE support_messages DROP CONSTRAINT support_messages_author_check;
ALTER TABLE support_messages ADD CONSTRAINT support_messages_author_check CHECK (sender <> 'customer' OR author_id IS NULL);
ALTER TABLE support_messages ALTER COLUMN body DROP NOT NULL;
ALTER TABLE support_messages
  ADD COLUMN event jsonb CHECK (event IS NULL OR jsonb_typeof(event) = 'object'),
  ADD COLUMN team_only boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT support_messages_content_check CHECK (body IS NOT NULL OR event IS NOT NULL OR sender = 'team');

-- Photos and files of a message: the photos of a report, and what the team sends.
CREATE TABLE support_message_attachments (
  message_id bigint NOT NULL REFERENCES support_messages (id) ON DELETE CASCADE,
  upload_id uuid NOT NULL REFERENCES uploads (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, upload_id)
);
CREATE INDEX support_message_attachments_upload_idx ON support_message_attachments (upload_id);

-- Money the team handles from a reported issue. A hold stops the charge and the pro's payouts until it is released;
-- refunded_cents is what was given back of the job's own payment (a full refund also gives back extra work).
ALTER TABLE bookings
  ADD COLUMN payment_hold_at timestamptz,
  ADD COLUMN payment_hold_by uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0);

-- A free visit to put right work that was not finished or not done well. The customer is not charged again.
CREATE TABLE booking_revisits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  pro_id uuid REFERENCES users (id) ON DELETE SET NULL,
  starts_at timestamptz NOT NULL,
  note text CHECK (char_length(note) BETWEEN 1 AND 300),
  arranged_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_revisits_booking_idx ON booking_revisits (booking_id, starts_at);
CREATE INDEX booking_revisits_pro_idx ON booking_revisits (pro_id, starts_at);

-- Every issue action is in the booking's log, with who did it, when, and the amount or reason.
ALTER TABLE booking_admin_actions DROP CONSTRAINT booking_admin_actions_action_check;
ALTER TABLE booking_admin_actions ADD CONSTRAINT booking_admin_actions_action_check CHECK (action IN (
  'assigned', 'restarted_search', 'rescheduled', 'cancelled', 'refunded', 'charged_after_problem',
  'pro_cancelled', 'issue_reported', 'issue_resolved', 'no_show', 'waiting_paid', 'late_warning',
  'payment_held', 'payment_released', 'revisit_arranged', 'problem_resolved', 'problem_reopened', 'issue_reopened'
));

-- Every problem reported so far gets its conversation, oldest first, with the report's text and photos as its first
-- message. Resolved ones count as read by the team; open ones wait for it.
DO $$
DECLARE
  report record;
  conversation uuid;
  message bigint;
BEGIN
  FOR report IN
    SELECT * FROM (
      SELECT b.id AS booking_id, b.customer_id AS user_id, 'customer' AS reporter, b.problem_reported_at AS reported_at,
        b.problem_note AS body, NULL::text AS reason, b.problem_resolved_at IS NOT NULL AS resolved
      FROM bookings b WHERE b.problem_reported_at IS NOT NULL
      UNION ALL
      SELECT i.booking_id, i.pro_id, 'pro', i.created_at, i.details, i.reason, i.resolved_at IS NOT NULL
      FROM booking_issues i
    ) r
    ORDER BY r.reported_at, r.booking_id
  LOOP
    INSERT INTO support_conversations (user_id, kind, booking_id, reporter, created_at)
    VALUES (report.user_id, 'issue', report.booking_id, report.reporter, report.reported_at)
    ON CONFLICT (booking_id, user_id) WHERE kind = 'issue' DO UPDATE SET kind = EXCLUDED.kind
    RETURNING id INTO conversation;
    INSERT INTO support_messages (conversation_id, sender, body, event, created_at)
    VALUES (
      conversation, 'customer', NULLIF(btrim(report.body), ''),
      jsonb_strip_nulls(jsonb_build_object('type', 'report', 'reporter', report.reporter, 'reason', report.reason)),
      report.reported_at
    )
    RETURNING id INTO message;
    IF report.reporter = 'customer' THEN
      INSERT INTO support_message_attachments (message_id, upload_id, created_at)
      SELECT message, p.upload_id, p.created_at FROM booking_photos p WHERE p.booking_id = report.booking_id AND p.kind = 'problem';
    END IF;
    UPDATE support_conversations
    SET last_message_id = message, last_message_at = report.reported_at, last_customer_message_id = message,
      customer_read_id = message, team_read_id = CASE WHEN report.resolved THEN message ELSE team_read_id END
    WHERE id = conversation;
  END LOOP;
END $$;

-- Down Migration
DELETE FROM support_conversations WHERE kind = 'issue';
DELETE FROM support_messages WHERE sender = 'system' OR body IS NULL;
UPDATE booking_admin_actions SET action = 'issue_resolved' WHERE action = 'problem_resolved';
DELETE FROM booking_admin_actions WHERE action IN ('payment_held', 'payment_released', 'revisit_arranged', 'problem_reopened', 'issue_reopened');
ALTER TABLE booking_admin_actions DROP CONSTRAINT booking_admin_actions_action_check;
ALTER TABLE booking_admin_actions ADD CONSTRAINT booking_admin_actions_action_check CHECK (action IN (
  'assigned', 'restarted_search', 'rescheduled', 'cancelled', 'refunded', 'charged_after_problem',
  'pro_cancelled', 'issue_reported', 'issue_resolved', 'no_show', 'waiting_paid', 'late_warning'
));
DROP TABLE booking_revisits;
ALTER TABLE bookings DROP COLUMN refunded_cents, DROP COLUMN payment_hold_by, DROP COLUMN payment_hold_at;
DROP TABLE support_message_attachments;
ALTER TABLE support_messages DROP CONSTRAINT support_messages_content_check;
ALTER TABLE support_messages DROP COLUMN team_only, DROP COLUMN event;
ALTER TABLE support_messages ALTER COLUMN body SET NOT NULL;
ALTER TABLE support_messages DROP CONSTRAINT support_messages_author_check;
ALTER TABLE support_messages ADD CONSTRAINT support_messages_author_check CHECK (sender = 'team' OR author_id IS NULL);
ALTER TABLE support_messages DROP CONSTRAINT support_messages_sender_check;
ALTER TABLE support_messages ADD CONSTRAINT support_messages_sender_check CHECK (sender IN ('customer', 'team'));
DROP INDEX support_conversations_kind_idx;
DROP INDEX support_conversations_issue_idx;
DROP INDEX support_conversations_general_idx;
ALTER TABLE support_conversations DROP CONSTRAINT support_conversations_issue_check;
ALTER TABLE support_conversations DROP COLUMN reporter, DROP COLUMN booking_id, DROP COLUMN kind;
ALTER TABLE support_conversations ADD CONSTRAINT support_conversations_user_id_key UNIQUE (user_id);
