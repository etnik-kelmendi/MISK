import type { PoolClient } from 'pg';
import type { AdminRole } from '../auth/access.js';
import { onlyRow, type Queryable } from '../db.js';
import { addAttachments, addMessage, lockMessages, type AddedMessage } from './conversations.js';

/**
 * Reported issues in Support (D126). A customer's "Report a problem" and a pro's "Report an issue" open a conversation
 * about the booking with the person who reported it; the team answers there and manages the issue with "Manage issue".
 * Whether the issue is open is read from where it always was (bookings.problem_resolved_at for the customer's report,
 * booking_issues.resolved_at for the pro's), so the Bookings list, the charge and the pro app follow on their own.
 */

export const ISSUE_ACTIONS = ['refund', 'hold', 'release', 'revisit', 'resolve', 'reopen'] as const;
export type IssueAction = (typeof ISSUE_ACTIONS)[number];
/** Actions that move money. */
export const MONEY_ACTIONS: readonly IssueAction[] = ['refund', 'hold', 'release'];
/**
 * Team roles that may move money from a reported issue: refunds and payment holds. Support answers, arranges revisits
 * and resolves; Finance handles money (D35).
 */
export const MONEY_ROLES: readonly AdminRole[] = ['admin', 'operations', 'finance'];
export const canHandleMoney = (role: AdminRole | null) => role !== null && MONEY_ROLES.includes(role);

/** A revisit can be arranged up to this far ahead. */
export const REVISIT_MAX_DAYS = 60;
export const REVISIT_NOTE_MAX = 300;
export const ACTION_REASON_MAX = 300;

export type Reporter = 'customer' | 'pro';

/** SQL: whether the issue of conversation `c` is open, read from the booking's own columns. */
export const ISSUE_OPEN = `CASE c.reporter
  WHEN 'customer' THEN EXISTS (SELECT 1 FROM bookings ob WHERE ob.id = c.booking_id
    AND ob.problem_reported_at IS NOT NULL AND ob.problem_resolved_at IS NULL)
  ELSE EXISTS (SELECT 1 FROM booking_issues oi WHERE oi.booking_id = c.booking_id AND oi.pro_id = c.user_id AND oi.resolved_at IS NULL)
  END`;

/** Where a reported issue's conversation opens in the app of the person who reported it. */
export function issueLink(reporter: Reporter, conversationId: string): string {
  return reporter === 'pro' ? `/pro/profile/help/issues/${conversationId}` : `/profile/help/issues/${conversationId}`;
}

/** Everything the actions of one reported issue depend on. */
export interface IssueState {
  conversationId: string;
  userId: string;
  reporter: Reporter;
  bookingId: string;
  bookingNumber: string;
  serviceName: string;
  customerId: string;
  proId: string | null;
  bookingStatus: string;
  paymentStatus: string;
  paymentIntentId: string | null;
  /** The job's own payment: price and fee. */
  jobCents: number;
  refundedCents: number;
  /** Extra work paid or held, given back only by a full refund. */
  extrasCents: number;
  onHold: boolean;
  /** A payout of the booking is not sent yet. */
  payoutsUnpaid: boolean;
  open: boolean;
  /** Resolved before and can be opened again: for a pro, while no other issue of the job is open. */
  canReopen: boolean;
  /** A revisit is arranged and still to come. */
  revisitPlanned: boolean;
}

/** One reported issue; null when the conversation is not one. `lock` holds the booking until the transaction ends. */
export async function loadIssue(db: Queryable, conversationId: string, lock = false): Promise<IssueState | null> {
  const found = await db.query<IssueState>(
    `SELECT c.id AS "conversationId", c.user_id AS "userId", c.reporter, b.id AS "bookingId", 'B-' || b.number AS "bookingNumber",
       b.service_name AS "serviceName", b.customer_id AS "customerId", b.pro_id AS "proId", b.status AS "bookingStatus",
       b.payment_status AS "paymentStatus", b.payment_intent_id AS "paymentIntentId",
       (b.price_cents + b.fee_cents - b.promo_discount_cents)::int AS "jobCents",
       b.refunded_cents AS "refundedCents",
       COALESCE((SELECT sum(e.price_cents) FROM extra_requests e
         WHERE e.booking_id = b.id AND e.payment_status IN ('held', 'captured')), 0)::int AS "extrasCents",
       b.payment_hold_at IS NOT NULL AS "onHold",
       EXISTS (SELECT 1 FROM payouts p WHERE p.booking_id = b.id AND p.status IN ('pending', 'failed')) AS "payoutsUnpaid",
       ${ISSUE_OPEN} AS open,
       CASE c.reporter
         WHEN 'customer' THEN b.problem_resolved_at IS NOT NULL
         ELSE EXISTS (SELECT 1 FROM booking_issues i WHERE i.booking_id = b.id AND i.pro_id = c.user_id AND i.resolved_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM booking_issues i WHERE i.booking_id = b.id AND i.resolved_at IS NULL)
       END AS "canReopen",
       EXISTS (SELECT 1 FROM booking_revisits r WHERE r.booking_id = b.id AND r.starts_at > now()) AS "revisitPlanned"
     FROM support_conversations c JOIN bookings b ON b.id = c.booking_id
     WHERE c.id = $1 AND c.kind = 'issue'
     ${lock ? 'FOR UPDATE OF b' : ''}`,
    [conversationId],
  );
  return found.rows[0] ?? null;
}

/** What can still be refunded: everything before any partial refund (extra work too), else what is left of the job. */
export function refundableCents(state: IssueState): number {
  const refundable =
    state.bookingStatus === 'completed' && state.paymentIntentId !== null && ['held', 'captured'].includes(state.paymentStatus);
  if (!refundable) return 0;
  return state.jobCents - state.refundedCents + (state.refundedCents === 0 ? state.extrasCents : 0);
}

/**
 * The actions that apply now, in the order "Manage issue" lists them. Never both Place on hold and Release, never both
 * Mark as resolved and Reopen. An open issue can be refunded, held, revisited and resolved; a resolved one only
 * reopened, and money still on hold released. Money actions need a role that handles money.
 */
export function issueActions(state: IssueState, role: AdminRole | null): IssueAction[] {
  const money = canHandleMoney(role);
  const actions: IssueAction[] = [];
  if (state.open && money && refundableCents(state) > 0) actions.push('refund');
  if (money && state.onHold) {
    actions.push('release');
  } else if (
    state.open &&
    money &&
    !['cancelled', 'awaiting_payment'].includes(state.bookingStatus) &&
    (state.paymentStatus === 'held' || state.payoutsUnpaid)
  ) {
    actions.push('hold');
  }
  if (state.open && state.bookingStatus === 'completed' && state.proId !== null && !state.revisitPlanned) actions.push('revisit');
  if (state.open) actions.push('resolve');
  else if (state.canReopen) actions.push('reopen');
  return actions;
}

/**
 * Starts the conversation of a report, or continues it when the same person reported on this booking before, with the
 * report as a message from them (D126). Call it in the transaction that saves the report, after locking the booking.
 */
export async function addReport(
  client: PoolClient,
  input: { bookingId: string; userId: string; reporter: Reporter; text: string | null; reason?: string },
): Promise<{ conversationId: string; message: AddedMessage }> {
  await lockMessages(client);
  const conversation = onlyRow(
    await client.query<{ id: string }>(
      `INSERT INTO support_conversations (user_id, kind, booking_id, reporter) VALUES ($1, 'issue', $2, $3)
       ON CONFLICT (booking_id, user_id) WHERE kind = 'issue' DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
      [input.userId, input.bookingId, input.reporter],
    ),
  );
  const message = await addMessage(client, {
    conversationId: conversation.id,
    sender: 'customer',
    authorId: null,
    body: input.text,
    event: { type: 'report', reporter: input.reporter, ...(input.reason ? { reason: input.reason } : {}) },
  });
  return { conversationId: conversation.id, message };
}

/** A photo the customer adds to their report later goes with the report in the conversation (D126). */
export async function attachToReport(db: Queryable, input: { bookingId: string; userId: string; uploadId: string }): Promise<void> {
  const report = await db.query<{ id: string }>(
    `SELECT m.id::text FROM support_messages m JOIN support_conversations c ON c.id = m.conversation_id
     WHERE c.kind = 'issue' AND c.booking_id = $1 AND c.user_id = $2 AND m.event->>'type' = 'report'
     ORDER BY m.id DESC LIMIT 1`,
    [input.bookingId, input.userId],
  );
  const messageId = report.rows[0]?.id;
  if (messageId) await addAttachments(db, messageId, [input.uploadId]);
}

/** The booking as the right column of a reported issue shows it (D126). */
export interface IssueBooking {
  id: string;
  number: string;
  serviceName: string;
  startsAt: Date;
  status: string;
  /** For the link to their profile in Users (D133). */
  customerId: string;
  customerName: string | null;
  proName: string | null;
  totalCents: number;
  paymentStatus: string;
  refundedCents: number;
  paymentHeldAt: Date | null;
  /** The next revisit still to come. */
  revisitAt: Date | null;
}

/**
 * A reported issue for the team: whether it is open, what was reported, the booking, and the actions this teammate may
 * take now. Null when the conversation is not a reported issue.
 */
export async function loadIssueDetails(db: Queryable, conversationId: string, role: AdminRole | null) {
  const state = await loadIssue(db, conversationId);
  if (!state) return null;
  const [booking, report] = await Promise.all([
    db.query<IssueBooking>(
      `SELECT b.id, 'B-' || b.number AS number, b.service_name AS "serviceName", b.starts_at AS "startsAt", b.status, b.customer_id AS "customerId",
         CASE WHEN cu.disabled_at IS NULL THEN NULLIF(concat_ws(' ', cu.first_name, cu.last_name), '') END AS "customerName",
         CASE WHEN pu.disabled_at IS NULL THEN NULLIF(concat_ws(' ', pu.first_name, pu.last_name), '') END AS "proName",
         (b.price_cents + b.fee_cents - b.promo_discount_cents + COALESCE((SELECT sum(e.price_cents) FROM extra_requests e
           WHERE e.booking_id = b.id AND e.status = 'approved' AND e.funded_by = 'customer'), 0))::int AS "totalCents",
         b.payment_status AS "paymentStatus", b.refunded_cents AS "refundedCents", b.payment_hold_at AS "paymentHeldAt",
         (SELECT r.starts_at FROM booking_revisits r WHERE r.booking_id = b.id AND r.starts_at > now()
          ORDER BY r.starts_at LIMIT 1) AS "revisitAt"
       FROM bookings b JOIN users cu ON cu.id = b.customer_id LEFT JOIN users pu ON pu.id = b.pro_id WHERE b.id = $1`,
      [state.bookingId],
    ),
    // The reason of the newest report, for a pro's report (the customer's has only their words).
    db.query<{ reason: string | null }>(
      `SELECT m.event->>'reason' AS reason FROM support_messages m
       WHERE m.conversation_id = $1 AND m.event->>'type' = 'report' ORDER BY m.id DESC LIMIT 1`,
      [conversationId],
    ),
  ]);
  return {
    open: state.open,
    reporter: state.reporter,
    reason: report.rows[0]?.reason ?? null,
    booking: onlyRow(booking),
    actions: issueActions(state, role),
    canHandleMoney: canHandleMoney(role),
    refundableCents: refundableCents(state),
  };
}

/** Team roles that open Support for reported issues only, never someone's "Chat with us" (D126). */
export const ISSUES_ONLY_ROLES: readonly AdminRole[] = ['finance'];
export const seesConversations = (role: AdminRole | null) => role !== null && !ISSUES_ONLY_ROLES.includes(role);
