import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import {
  approvedPro,
  call,
  createTestContext,
  FILES,
  resetDatabase,
  seedMarket,
  signIn,
  signInAdmin,
  upload,
  type Market,
  type TestContext,
} from '../../test/helpers.js';
import { settleTick } from '../bookings/lifecycle.js';

/** D126: reported problems are conversations in Support, where the team answers and manages the issue. */

let t: TestContext;
let market: Market;
let customer: string;
let admin: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  customer = await signIn(t, '+4915100000001', 'customer', 'Sara');
  admin = await signInAdmin(t);
});

interface Message {
  id: string;
  from: string;
  body: string | null;
  event: Record<string, unknown> | null;
  attachments: { id: string; mime: string }[];
}

const get = (url: string, cookie = admin) => call(t, 'GET', url, { cookie });
const post = (url: string, body?: unknown, cookie = admin) => call(t, 'POST', url, { cookie, ...(body === undefined ? {} : { body }) });
const errorOf = (response: LightMyRequestResponse) => response.json().error;
const conversationPath = (id: string) => `/admin/support/conversations/${id}`;
const act = (id: string, action: string, body?: unknown, cookie = admin) => post(`${conversationPath(id)}/issue/${action}`, body, cookie);
const issueOf = async (id: string) => (await get(conversationPath(id))).json().conversation.issue;
const adminId = async (username = 'admin') =>
  (await t.pool.query<{ id: string }>('SELECT id FROM users WHERE username = $1', [username])).rows[0]?.id ?? '';

async function teamMember(username: string, role: string) {
  const cookie = await signInAdmin(t, username);
  await t.pool.query('UPDATE users SET admin_role = $2 WHERE username = $1', [username, role]);
  return cookie;
}

async function book(): Promise<string> {
  const slots = (await get(`/availability?serviceId=${market.mowing}&postcode=10115`, customer)).json().slots as {
    startsAt: string;
    available: boolean;
  }[];
  const free = slots.find((slot) => slot.available);
  if (!free) throw new Error('No free slot');
  const booked = await post(
    '/bookings',
    { serviceId: market.mowing, size: 'M', address: '12 Linden Street', postcode: '10115', startsAt: free.startsAt },
    customer,
  );
  expect(booked.statusCode).toBe(201);
  return booked.json().booking.id as string;
}

/** A job the pro accepted. */
async function assignedJob() {
  const pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening], firstName: 'Daniel' });
  const bookingId = await book();
  const offer = (await get('/pro/offers', pro.cookie)).json().offers[0] as { id: string };
  expect((await post(`/pro/offers/${offer.id}/accept`, undefined, pro.cookie)).statusCode).toBe(200);
  return { bookingId, pro };
}

/** A finished job, its money held until the 24 hours are over (D25). */
async function completedJob() {
  const job = await assignedJob();
  for (const status of ['on_the_way', 'working']) {
    expect((await post(`/pro/jobs/${job.bookingId}/status`, { status }, job.pro.cookie)).statusCode).toBe(200);
  }
  await upload(t, `/pro/jobs/${job.bookingId}/photos`, job.pro.cookie, FILES.png);
  expect((await post(`/pro/jobs/${job.bookingId}/complete`, undefined, job.pro.cookie)).statusCode).toBe(200);
  return job;
}

/** The customer reports a problem; the conversation it started. */
async function reportProblem(bookingId: string, note = 'The hedge at the back was not trimmed'): Promise<string> {
  expect((await post(`/bookings/${bookingId}/problem`, { note }, customer)).statusCode).toBe(200);
  const [row] = (await get('/admin/support/conversations?kind=issue')).json().conversations;
  return row.id as string;
}

async function afterChargeDelay(bookingId: string) {
  await t.pool.query("UPDATE bookings SET completed_at = now() - interval '25 hours' WHERE id = $1", [bookingId]);
  await settleTick(t.deps);
}

const payment = async (bookingId: string) =>
  (
    await t.pool.query<{ payment_status: string; refunded_cents: number; payment_intent_id: string; problem_resolved_at: Date | null }>(
      'SELECT payment_status, refunded_cents, payment_intent_id, problem_resolved_at FROM bookings WHERE id = $1',
      [bookingId],
    )
  ).rows[0];

async function adminLog(bookingId: string) {
  const rows = await t.pool.query<{ action: string; admin_id: string | null; details: Record<string, unknown>; created_at: Date }>(
    'SELECT action, admin_id, details, created_at FROM booking_admin_actions WHERE booking_id = $1 ORDER BY id',
    [bookingId],
  );
  return rows.rows;
}

const listed = async (bookingId: string) =>
  ((await get('/admin/bookings')).json().bookings as { id: string; problem: boolean; issueConversationId: string | null }[]).find(
    (item) => item.id === bookingId,
  );

describe('a reported problem', () => {
  it('starts a conversation under Reported issues, with the report and its photos as the first message', async () => {
    const { bookingId, pro } = await completedJob();
    const id = await reportProblem(bookingId);
    for (let i = 0; i < 2; i += 1) {
      expect((await upload(t, `/bookings/${bookingId}/problem/photos`, customer, FILES.jpeg)).statusCode).toBe(201);
    }

    const [row] = (await get('/admin/support/conversations?kind=issue')).json().conversations;
    expect(row).toMatchObject({
      id,
      kind: 'issue',
      firstName: 'Sara',
      accountType: 'customer',
      unread: 1,
      lastFrom: 'customer',
      lastEvent: { type: 'report', reporter: 'customer' },
      issue: { bookingId, bookingNumber: expect.stringMatching(/^B-\d+$/), reporter: 'customer', open: true },
    });
    // "Chat with us" stays apart; the tab counts tell them apart too.
    expect((await get('/admin/support/conversations')).json().conversations).toEqual([]);
    expect((await get('/admin/support/unread')).json()).toMatchObject({
      unread: 1,
      unreadGeneral: 0,
      unreadIssues: 1,
      openGeneral: 0,
      openIssues: 1,
    });

    const opened = (await get(conversationPath(id))).json();
    const [first] = opened.messages as Message[];
    expect(first).toMatchObject({
      from: 'customer',
      body: 'The hedge at the back was not trimmed',
      event: { type: 'report', reporter: 'customer' },
    });
    expect(first?.attachments).toHaveLength(2);
    expect(opened.conversation).toMatchObject({ kind: 'issue', phone: '+4915100000001', accountType: 'customer' });
    expect(opened.conversation.issue).toMatchObject({
      open: true,
      reporter: 'customer',
      booking: {
        id: bookingId,
        serviceName: 'Lawn mowing',
        status: 'completed',
        paymentStatus: 'held',
        totalCents: 4840,
        customerName: 'Sara',
        customerId: (await t.pool.query<{ customer_id: string }>('SELECT customer_id FROM bookings WHERE id = $1', [bookingId])).rows[0]
          ?.customer_id,
      },
      actions: ['refund', 'hold', 'revisit', 'resolve'],
      canHandleMoney: true,
      refundableCents: 4840,
    });

    // The customer finds it under their reported issues, with their photos; the pro never sees them.
    expect((await get('/support/issues', customer)).json().issues).toEqual([
      expect.objectContaining({ id, bookingId, open: true, unread: 0, reporter: 'customer' }),
    ]);
    const photoId = first?.attachments[0]?.id ?? '';
    expect((await get(`/files/${photoId}`, customer)).statusCode).toBe(200);
    expect((await get(`/files/${photoId}`, pro.cookie)).statusCode).toBe(404);
    expect((await get('/support/messages', customer)).json().messages).toEqual([]);
    // The booking links to it.
    expect((await get(`/bookings/${bookingId}`, customer)).json().booking.issueConversationId).toBe(id);
  });

  it('is one conversation per booking and person: a pro reporting again on the same job continues it', async () => {
    const { bookingId, pro } = await assignedJob();
    expect((await post(`/pro/jobs/${bookingId}/issue`, { reason: 'bigger_job', details: 'Twice the size' }, pro.cookie)).statusCode).toBe(
      201,
    );
    await t.pool.query('UPDATE booking_issues SET resolved_at = now() WHERE booking_id = $1', [bookingId]);
    expect((await post(`/pro/jobs/${bookingId}/issue`, { reason: 'no_access' }, pro.cookie)).statusCode).toBe(201);

    const rows = (await get('/admin/support/conversations?kind=issue')).json().conversations;
    expect(rows).toEqual([
      expect.objectContaining({ accountType: 'pro', firstName: 'Daniel', issue: expect.objectContaining({ reporter: 'pro', open: true }) }),
    ]);
    const { messages } = (await get(conversationPath(rows[0].id))).json();
    expect(messages.map((m: Message) => [m.body, m.event])).toEqual([
      ['Twice the size', { type: 'report', reporter: 'pro', reason: 'bigger_job' }],
      [null, { type: 'report', reporter: 'pro', reason: 'no_access' }],
    ]);
    expect((await issueOf(rows[0].id)).reason).toBe('no_access');
    expect((await get(`/pro/jobs/${bookingId}`, pro.cookie)).json().job.issueConversationId).toBe(rows[0].id);
  });

  it('gets its conversation for reports made before Support had them (the backfill of migration 0055)', async () => {
    const { bookingId, pro } = await completedJob();
    // Reports saved the old way, straight into the booking: the customer's with a photo, and the pro's resolved issue.
    const customerId = (await t.pool.query<{ customer_id: string }>('SELECT customer_id FROM bookings WHERE id = $1', [bookingId])).rows[0]
      ?.customer_id;
    await t.pool.query(
      "UPDATE bookings SET problem_reported_at = now() - interval '1 hour', problem_note = 'Grass left everywhere' WHERE id = $1",
      [bookingId],
    );
    const photo = await t.pool.query<{ id: string }>(
      `INSERT INTO uploads (owner_id, kind, mime, size_bytes, storage_key) VALUES ($1, 'photo', 'image/png', 10, 'legacy-key') RETURNING id`,
      [customerId],
    );
    await t.pool.query("INSERT INTO booking_photos (upload_id, booking_id, kind) VALUES ($1, $2, 'problem')", [
      photo.rows[0]?.id,
      bookingId,
    ]);
    await t.pool.query(
      `INSERT INTO booking_issues (booking_id, pro_id, reason, details, created_at, resolved_at)
       VALUES ($1, $2, 'unsafe', 'Loose wires', now() - interval '2 hours', now() - interval '90 minutes')`,
      [bookingId, pro.proId],
    );
    expect((await t.pool.query("SELECT 1 FROM support_conversations WHERE kind = 'issue'")).rowCount).toBe(0);

    const migration = readFileSync(join(import.meta.dirname, '../../migrations/0055_support_issues.sql'), 'utf8');
    const up = migration.split('-- Down Migration')[0] ?? '';
    await t.pool.query(up.slice(up.indexOf('DO $$')));

    type Row = { id: string; accountType: string };
    const rows = (await get('/admin/support/conversations?kind=issue')).json().conversations as Row[];
    expect(rows).toHaveLength(2);
    // Oldest report first, so the newest is on top.
    expect(rows.map((r) => r.accountType)).toEqual(['customer', 'pro']);
    const problem = rows.find((r) => r.accountType === 'customer') as Row;
    expect(problem).toMatchObject({ unread: 1, issue: { open: true, reporter: 'customer' } });
    const [first] = (await get(conversationPath(problem.id))).json().messages as Message[];
    expect(first).toMatchObject({ body: 'Grass left everywhere', event: { type: 'report', reporter: 'customer' } });
    expect(first?.attachments.map((a) => a.id)).toEqual([photo.rows[0]?.id]);
    // A resolved one counts as read and can be reopened.
    const proIssue = rows.find((r) => r.accountType === 'pro') as Row;
    expect(proIssue).toMatchObject({ unread: 0, preview: 'Loose wires', issue: { open: false, reporter: 'pro' } });
    expect((await issueOf(proIssue.id)).actions).toEqual(['reopen']);
    expect((await get('/admin/support/unread')).json()).toMatchObject({ unreadIssues: 1 });
  });
});

describe('the team in a reported issue', () => {
  it('answers there, with files, and the person is told with a link to the conversation', async () => {
    const { bookingId } = await completedJob();
    const id = await reportProblem(bookingId);
    expect((await post(`${conversationPath(id)}/messages`, { body: 'Sorry, we will sort it out.' })).statusCode).toBe(201);
    const inbox = await t.pool.query<{ body: string; link: string }>("SELECT body, link FROM inbox WHERE kind = 'support_reply'");
    expect(inbox.rows).toEqual([
      { body: 'MISK: our support team replied: Sorry, we will sort it out.', link: `/profile/help/issues/${id}` },
    ]);

    const sent = await upload(t, `${conversationPath(id)}/attachments`, admin, FILES.pdf, 'quote.pdf');
    expect(sent.statusCode).toBe(201);
    expect(sent.json().message).toMatchObject({ from: 'team', body: null, attachments: [{ mime: 'application/pdf' }] });
    expect((await upload(t, `${conversationPath(id)}/attachments`, admin, FILES.text)).statusCode).toBe(400);
    const fileId = sent.json().message.attachments[0].id as string;
    expect((await get(`/files/${fileId}`, customer)).statusCode).toBe(200);
    const mila = await signIn(t, '+4915100000002', 'customer', 'Mila');
    expect((await get(`/files/${fileId}`, mila)).statusCode).toBe(404);

    // The customer reads and answers in the same conversation, without a separate support chat.
    const thread = (await get(`/support/issues/${id}`, customer)).json();
    expect(thread.messages.map((m: Message) => m.from)).toEqual(['customer', 'team', 'team']);
    expect(JSON.stringify(thread)).not.toContain('authorName');
    expect((await post(`/support/issues/${id}/messages`, { body: 'Thank you' }, customer)).statusCode).toBe(201);
    expect((await get('/admin/support/unread')).json()).toMatchObject({ unreadIssues: 2 });
    expect((await get('/support/messages', customer)).json().messages).toEqual([]);
    // Nobody else can read or answer it.
    expect((await get(`/support/issues/${id}`, mila)).statusCode).toBe(404);
    expect((await post(`/support/issues/${id}/messages`, { body: 'Hi' }, mila)).statusCode).toBe(404);
    expect((await post(`/support/issues/${id}/read`, { upTo: '99' }, mila)).statusCode).toBe(404);
  });

  it('refunds part of a held payment with a reason, logs who did it, and leaves the issue open', async () => {
    const { bookingId } = await completedJob();
    const id = await reportProblem(bookingId);
    expect(errorOf(await act(id, 'refund', { amountCents: 1000 }))).toBe('validation_failed');
    expect(errorOf(await act(id, 'refund', { amountCents: 999999, reason: 'Too much' }))).toBe('refund_too_large');

    const refunded = await act(id, 'refund', { amountCents: 1000, reason: 'One corner not mowed' });
    expect(refunded.statusCode).toBe(200);
    expect(refunded.json().issue).toMatchObject({
      open: true,
      refundableCents: 3840,
      booking: { refundedCents: 1000, paymentStatus: 'held' },
    });
    expect(refunded.json().message).toMatchObject({ from: 'system', event: { type: 'refund', amountCents: 1000, full: false } });
    // A refund never resolves the issue.
    expect(await payment(bookingId)).toMatchObject({ refunded_cents: 1000, problem_resolved_at: null });
    expect((await listed(bookingId))?.issueConversationId).toBe(id);

    const [entry] = (await adminLog(bookingId)).filter((row) => row.action === 'refunded');
    expect(entry).toMatchObject({
      admin_id: await adminId(),
      details: { amountCents: 1000, wasCharged: false, full: false, reason: 'One corner not mowed', conversationId: id },
      created_at: expect.any(Date),
    });
    // The customer sees the refund in the conversation and on the booking, without the team's reason.
    const last = (await get(`/support/issues/${id}`, customer)).json().messages.at(-1);
    expect(last.event).toEqual({ type: 'refund', amountCents: 1000, full: false });
    expect((await get(`/bookings/${bookingId}`, customer)).json().booking.refundedCents).toBe(1000);
    const told = await t.pool.query<{ link: string }>("SELECT link FROM inbox WHERE kind = 'support_reply'");
    expect(told.rows).toEqual([{ link: `/profile/help/issues/${id}` }]);

    // Once resolved, the charge takes that much less and the pro is paid no more than is taken.
    expect((await act(id, 'resolve')).statusCode).toBe(200);
    await afterChargeDelay(bookingId);
    const intent = t.fake.intents.get((await payment(bookingId))?.payment_intent_id ?? '');
    expect(intent?.capturedCents).toBe(3840);
    expect((await payment(bookingId))?.payment_status).toBe('captured');
  });

  it('refunds part of money already taken, after reopening, and keeps the pro paid', async () => {
    const { bookingId } = await completedJob();
    const id = await reportProblem(bookingId);
    await act(id, 'resolve');
    await afterChargeDelay(bookingId);
    expect((await payment(bookingId))?.payment_status).toBe('captured');
    expect((await act(id, 'reopen')).json().issue.actions).toEqual(['refund', 'revisit', 'resolve']);

    expect((await act(id, 'refund', { amountCents: 500, reason: 'Goodwill' })).statusCode).toBe(200);
    expect(await payment(bookingId)).toMatchObject({ payment_status: 'captured', refunded_cents: 500 });
    expect(t.fake.intents.get((await payment(bookingId))?.payment_intent_id ?? '')?.refundedCents).toBe(500);
    expect(t.fake.transfers.every((transfer) => !transfer.reversed)).toBe(true);
    // The rest can still be given back, but no more than that.
    expect((await issueOf(id)).refundableCents).toBe(4340);
    expect(errorOf(await act(id, 'refund', { amountCents: 4341, reason: 'Too much' }))).toBe('refund_too_large');
  });

  it('holds and releases the payment, never offering both, and keeps the hold from the customer', async () => {
    const { bookingId } = await completedJob();
    const id = await reportProblem(bookingId);
    const held = await act(id, 'hold', { reason: 'Checking the photos with the pro' });
    expect(held.json().issue.actions).toEqual(['refund', 'release', 'revisit', 'resolve']);
    expect(errorOf(await act(id, 'hold'))).toBe('action_not_available');

    // Resolved but still on hold: nothing is taken when the 24 hours are over.
    expect((await act(id, 'resolve')).json().issue.actions).toEqual(['release', 'reopen']);
    await afterChargeDelay(bookingId);
    expect((await payment(bookingId))?.payment_status).toBe('held');
    expect((await listed(bookingId))?.issueConversationId).toBeNull();

    const released = await act(id, 'release');
    expect(released.json().issue.actions).toEqual(['reopen']);
    expect((await payment(bookingId))?.payment_status).toBe('captured');
    expect((await adminLog(bookingId)).map((row) => row.action)).toEqual(
      expect.arrayContaining(['payment_held', 'problem_resolved', 'payment_released']),
    );
    const holdEntry = (await adminLog(bookingId)).find((row) => row.action === 'payment_held');
    expect(holdEntry).toMatchObject({
      admin_id: await adminId(),
      details: { reason: 'Checking the photos with the pro', conversationId: id },
    });
    // Holds are the team's own notes.
    const seen = (await get(`/support/issues/${id}`, customer)).json().messages.map((m: Message) => m.event?.type ?? null);
    expect(seen).toEqual(['report', 'resolved']);
    const team = (await get(conversationPath(id))).json().messages.map((m: Message) => m.event?.type ?? null);
    expect(team).toEqual(['report', 'hold', 'resolved', 'release']);
  });

  it('lets only the roles that handle money refund or hold; support resolves and arranges revisits', async () => {
    const { bookingId } = await completedJob();
    const id = await reportProblem(bookingId);
    const support = await teamMember('sam.support', 'support');
    const asSupport = (await get(conversationPath(id), support)).json().conversation.issue;
    expect(asSupport).toMatchObject({ canHandleMoney: false, actions: ['revisit', 'resolve'] });
    expect(errorOf(await act(id, 'refund', { amountCents: 100, reason: 'x' }, support))).toBe('no_money_access');
    expect(errorOf(await act(id, 'hold', undefined, support))).toBe('no_money_access');

    const finance = await teamMember('fiona.finance', 'finance');
    expect((await get(conversationPath(id), finance)).json().conversation.issue.actions).toEqual(['refund', 'hold', 'revisit', 'resolve']);
    expect((await act(id, 'hold', undefined, finance)).statusCode).toBe(200);
    expect((await adminLog(bookingId)).find((row) => row.action === 'payment_held')?.admin_id).toBe(await adminId('fiona.finance'));
    // Customers and pros never reach the team's actions.
    expect((await act(id, 'resolve', undefined, customer)).statusCode).toBe(403);
  });

  it('arranges a free revisit that the customer and the pro see, without resolving the issue', async () => {
    const { bookingId, pro } = await completedJob();
    const id = await reportProblem(bookingId);
    const startsAt = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    expect(errorOf(await act(id, 'revisit', { startsAt: new Date(Date.now() - 60_000).toISOString() }))).toBe('revisit_time');

    const arranged = await act(id, 'revisit', { startsAt, note: 'Mow the back corner' });
    expect(arranged.json().issue).toMatchObject({ open: true, actions: ['refund', 'hold', 'resolve'], booking: { revisitAt: startsAt } });
    expect(arranged.json().message.event).toEqual({ type: 'revisit', startsAt });
    expect((await get(`/bookings/${bookingId}`, customer)).json().booking.revisits).toEqual([{ startsAt }]);
    expect((await get(`/pro/jobs/${bookingId}`, pro.cookie)).json().job.revisits).toEqual([{ startsAt, note: 'Mow the back corner' }]);
    const proTold = await t.pool.query<{ link: string }>("SELECT link FROM inbox WHERE kind = 'booking_rescheduled' AND user_id = $1", [
      pro.proId,
    ]);
    expect(proTold.rows).toEqual([{ link: `/pro/jobs/${bookingId}` }]);
    expect((await adminLog(bookingId)).find((row) => row.action === 'revisit_arranged')?.details).toMatchObject({
      startsAt,
      note: 'Mow the back corner',
      conversationId: id,
    });
    expect((await payment(bookingId))?.problem_resolved_at).toBeNull();
    // The customer is not charged again: nothing new is held.
    expect(t.fake.intents.size).toBe(1);
  });

  it('resolves and reopens, never offering both, and the Bookings marker goes and comes back with it', async () => {
    const { bookingId } = await completedJob();
    const id = await reportProblem(bookingId);
    expect(await listed(bookingId)).toMatchObject({ problem: true, issueConversationId: id });
    expect(errorOf(await act(id, 'reopen'))).toBe('action_not_available');

    const resolved = await act(id, 'resolve');
    expect(resolved.json().issue).toMatchObject({ open: false, actions: ['reopen'] });
    expect(await listed(bookingId)).toMatchObject({ problem: false, issueConversationId: null });
    // A handled case needs no attention, but stays open to read and to answer.
    expect((await get('/admin/support/unread')).json()).toMatchObject({ unreadIssues: 0, openIssues: 0 });
    expect((await get(conversationPath(id))).statusCode).toBe(200);
    expect((await post(`/support/issues/${id}/messages`, { body: 'Still not right' }, customer)).statusCode).toBe(201);
    expect((await get('/admin/support/conversations?kind=issue')).json().conversations[0]).toMatchObject({
      unread: 1,
      issue: { open: false },
    });

    const reopened = await act(id, 'reopen');
    expect(reopened.json().issue).toMatchObject({ open: true, actions: ['refund', 'hold', 'revisit', 'resolve'] });
    expect(await listed(bookingId)).toMatchObject({ problem: true, issueConversationId: id });
    // The Reported issues tab counts it as open again (D133).
    expect((await get('/admin/support/unread')).json()).toMatchObject({ openIssues: 1 });
    expect((await adminLog(bookingId)).map((row) => row.action)).toEqual(expect.arrayContaining(['problem_resolved', 'problem_reopened']));
    const inbox = await t.pool.query<{ body: string }>("SELECT body FROM inbox WHERE kind = 'support_reply' ORDER BY created_at");
    expect(inbox.rows.map((row) => row.body)).toEqual([expect.stringContaining('as resolved'), expect.stringContaining('reopened')]);
  });

  it('gives the admin booking its issue conversations, open ones first, for the link in the booking (D151)', async () => {
    const { bookingId, pro } = await assignedJob();
    const adminBooking = async () => (await get(`/admin/bookings/${bookingId}`)).json().booking;
    expect((await adminBooking()).issueConversations).toEqual([]);

    // The pro reports on site, then finishes; the customer reports afterwards.
    for (const status of ['on_the_way', 'working']) {
      expect((await post(`/pro/jobs/${bookingId}/status`, { status }, pro.cookie)).statusCode).toBe(200);
    }
    expect((await post(`/pro/jobs/${bookingId}/issue`, { reason: 'no_access' }, pro.cookie)).statusCode).toBe(201);
    const proChat = (await get('/admin/support/conversations?kind=issue')).json().conversations[0].id as string;
    expect((await adminBooking()).issueConversations).toEqual([{ id: proChat, reportedBy: 'pro', open: true }]);

    await upload(t, `/pro/jobs/${bookingId}/photos`, pro.cookie, FILES.png);
    expect((await post(`/pro/jobs/${bookingId}/complete`, undefined, pro.cookie)).statusCode).toBe(200);
    expect((await post(`/bookings/${bookingId}/problem`, { note: 'Not trimmed' }, customer)).statusCode).toBe(200);
    const customerChat = (
      await t.pool.query<{ id: string }>("SELECT id FROM support_conversations WHERE kind = 'issue' AND id <> $1", [proChat])
    ).rows[0]?.id;
    const both = (await adminBooking()).issueConversations;
    expect(both).toHaveLength(2);
    expect(both).toEqual(
      expect.arrayContaining([
        { id: proChat, reportedBy: 'pro', open: true },
        { id: customerChat, reportedBy: 'customer', open: true },
      ]),
    );

    // Resolving the customer's problem sends it after the one still open; the other views are unchanged.
    expect((await act(customerChat as string, 'resolve')).statusCode).toBe(200);
    expect((await adminBooking()).issueConversations).toEqual([
      { id: proChat, reportedBy: 'pro', open: true },
      { id: customerChat, reportedBy: 'customer', open: false },
    ]);
    expect((await get(`/bookings/${bookingId}`, customer)).json().booking.issueConversations).toBeUndefined();
    expect((await get(`/pro/jobs/${bookingId}`, pro.cookie)).json().job.issueConversations).toBeUndefined();
  });

  it('keeps refunds of a reported booking in Support, not in Bookings', async () => {
    const { bookingId } = await completedJob();
    await reportProblem(bookingId);
    expect(errorOf(await post(`/admin/bookings/${bookingId}/refund`))).toBe('issue_in_support');
    expect((await post(`/admin/bookings/${bookingId}/charge`)).statusCode).toBe(404);
  });
});
