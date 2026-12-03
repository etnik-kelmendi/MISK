import { approvedPro, call, createTestContext, resetDatabase, seedMarket, signIn, signInAdmin, type Market, type TestContext } from '../../test/helpers.js';
import { buildUserData } from '../users/data-export.js';
import { REPLY_NOTICE_MINUTES, SUPPORT_CHAT_LINK, SUPPORT_PAGE_SIZE } from './admin-routes.js';
import { SUPPORT_MESSAGE_MAX, THREAD_PAGE_SIZE } from './conversations.js';
import { MAX_SUPPORT_MESSAGES } from './customer-routes.js';

/** D115: the support chat between customers and the MISK team. */

let t: TestContext;
let market: Market;
let admin: string;
let sara: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  market = await seedMarket(t.pool);
  admin = await signInAdmin(t);
  sara = await signIn(t, '+4915100000001', 'customer', 'Sara');
});

interface Message {
  id: string;
  from: string;
  body: string;
  createdAt: string;
  authorName?: string | null;
}
interface Row {
  id: string;
  firstName: string | null;
  lastName: string | null;
  photoId: string | null;
  account: string;
  lastMessageId: string;
  lastMessageAt: string;
  lastFrom: string;
  preview: string;
  unread: number;
}

const get = (url: string, cookie: string) => call(t, 'GET', url, { cookie });
const post = (url: string, body: unknown, cookie: string) => call(t, 'POST', url, { cookie, body });

async function write(cookie: string, body: string): Promise<Message> {
  const sent = await post('/support/messages', { body }, cookie);
  expect(sent.statusCode).toBe(201);
  return sent.json().message;
}
const list = async (query = '', cookie = admin): Promise<Row[]> =>
  (await get(`/admin/support/conversations${query}`, cookie)).json().conversations;
const search = (q: string) => list(`?q=${encodeURIComponent(q)}`);
async function onlyConversation(): Promise<Row> {
  const [row] = await list();
  if (!row) throw new Error('No conversation');
  return row;
}
const reply = (id: string, body: string, cookie = admin) => post(`/admin/support/conversations/${id}/messages`, { body }, cookie);
const open = async (id: string, query = '') => (await get(`/admin/support/conversations/${id}${query}`, admin)).json();
const unread = async (after?: string, cookie = admin) => (await get(`/admin/support/unread${after ? `?after=${after}` : ''}`, cookie)).json();
const userId = async (phone: string) => (await t.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', [phone])).rows[0]?.id ?? '';
const count = async (table: 'support_conversations' | 'support_messages') =>
  (await t.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n;

async function teamMember(username: string, role: string) {
  const cookie = await signInAdmin(t, username);
  await t.pool.query('UPDATE users SET admin_role = $2 WHERE username = $1', [username, role]);
  return cookie;
}

/** A customer with a conversation, written straight to the database (a sign-in each would take long). */
async function seededConversation(index: number, firstName: string, lastName: string | null = null): Promise<string> {
  const created = await t.pool.query<{ id: string }>(
    `WITH person AS (INSERT INTO users (phone, role, first_name, last_name) VALUES ($1, 'customer', $2, $3) RETURNING id),
       conversation AS (INSERT INTO support_conversations (user_id) SELECT id FROM person RETURNING id)
     SELECT id FROM conversation`,
    [`+4915300${String(index).padStart(5, '0')}`, firstName, lastName],
  );
  const id = created.rows[0]?.id ?? '';
  await seededMessage(id, `Message of ${firstName}`);
  return id;
}

async function seededMessage(conversationId: string, body: string) {
  await t.pool.query(
    `WITH added AS (INSERT INTO support_messages (conversation_id, sender, body) VALUES ($1, 'customer', $2) RETURNING id, created_at)
     UPDATE support_conversations c SET last_message_id = a.id, last_message_at = a.created_at, last_customer_message_id = a.id
     FROM added a WHERE c.id = $1`,
    [conversationId, body],
  );
}

describe('the customer', () => {
  it('starts the conversation with their first message, sees it, and is answered by "the team" without a name', async () => {
    expect((await get('/support/messages', sara)).json()).toEqual({ messages: [], hasMore: false, readUpTo: '0' });
    // Reading, or marking read, makes no conversation.
    expect((await post('/support/read', { upTo: '5' }, sara)).statusCode).toBe(204);
    expect(await count('support_conversations')).toBe(0);

    const first = await write(sara, '  Hello, can you help me?\n  ');
    expect(first).toEqual({
      id: expect.any(String),
      from: 'customer',
      body: 'Hello, can you help me?',
      createdAt: expect.any(String),
      event: null,
      attachments: [],
    });
    await write(sara, 'It is about my booking.');
    expect(await count('support_conversations')).toBe(1);

    await t.pool.query("UPDATE users SET first_name = 'Olivia', last_name = 'Brandt' WHERE username = 'admin'");
    const { id } = await onlyConversation();
    expect((await reply(id, ' Of course. ')).statusCode).toBe(201);
    const answer = await get('/support/messages', sara);
    expect(answer.json().messages.map((m: Message) => [m.from, m.body])).toEqual([
      ['customer', 'Hello, can you help me?'],
      ['customer', 'It is about my booking.'],
      ['team', 'Of course.'],
    ]);
    // Who wrote the reply is for the team only.
    expect(answer.body).not.toContain('Olivia');
    expect(answer.body).not.toContain('author');
    expect(answer.headers['cache-control']).toBe('no-store');
  });

  it('gets one conversation even when two first messages arrive at the same moment', async () => {
    const sent = await Promise.all(Array.from({ length: 6 }, (_, i) => post('/support/messages', { body: `Message ${i}` }, sara)));
    expect(sent.map((s) => s.statusCode)).toEqual(Array.from({ length: 6 }, () => 201));
    expect(await count('support_conversations')).toBe(1);
    expect(await count('support_messages')).toBe(6);
    const row = await onlyConversation();
    const { messages } = await open(row.id);
    expect(row.lastMessageId).toBe(messages.at(-1).id);
    expect(row.unread).toBe(6);
  });

  it('never reaches another customer\x27s conversation, nor the team\x27s routes', async () => {
    const mila = await signIn(t, '+4915100000002', 'customer', 'Mila');
    await write(sara, 'Private to Sara');
    await write(mila, 'Private to Mila');
    expect((await get('/support/messages', mila)).json().messages.map((m: Message) => m.body)).toEqual(['Private to Mila']);
    const saras = (await list()).find((row) => row.firstName === 'Sara');
    // Not by naming another id either: the conversation is always the signed-in account's.
    expect((await get(`/support/messages?conversationId=${saras?.id}`, mila)).statusCode).toBe(400);
    expect((await post('/support/messages', { body: 'x', conversationId: saras?.id }, mila)).statusCode).toBe(400);
    for (const url of ['/admin/support/conversations', '/admin/support/unread', `/admin/support/conversations/${saras?.id}`]) {
      expect((await get(url, mila)).statusCode).toBe(403);
      expect((await call(t, 'GET', url)).statusCode).toBe(401);
    }
    expect((await reply(saras?.id ?? '', 'I am the team', mila)).statusCode).toBe(403);
    expect((await post(`/admin/support/conversations/${saras?.id}/read`, { upTo: '1' }, mila)).statusCode).toBe(403);
    expect((await call(t, 'POST', '/support/messages', { body: { body: 'x' } })).statusCode).toBe(401);
    // The team answers conversations; it has none of its own.
    expect((await post('/support/messages', { body: 'x' }, admin)).statusCode).toBe(403);
    expect(await count('support_messages')).toBe(2);
  });

  it('can be a pro booking for themselves, whose picture the team sees', async () => {
    const pro = await approvedPro(t, '+4915100000101', { trades: [market.gardening], firstName: 'Daniel' });
    const photo = await t.pool.query<{ id: string }>(
      `INSERT INTO uploads (owner_id, kind, mime, size_bytes, storage_key) VALUES ($1, 'photo', 'image/png', 10, 'key-1') RETURNING id`,
      [pro.proId],
    );
    await t.pool.query('UPDATE pro_profiles SET photo_upload_id = $2 WHERE user_id = $1', [pro.proId, photo.rows[0]?.id]);
    await write(pro.cookie, 'A question about my own booking');
    expect(await onlyConversation()).toMatchObject({ firstName: 'Daniel', photoId: photo.rows[0]?.id, account: 'active' });
  });

  it('writes 1 to 2000 characters of text', async () => {
    for (const body of ['', '   \n ', '\0', 'x'.repeat(SUPPORT_MESSAGE_MAX + 1)]) {
      expect((await post('/support/messages', { body }, sara)).json()).toMatchObject({ error: 'validation_failed' });
    }
    expect((await post('/support/messages', {}, sara)).statusCode).toBe(400);
    expect((await post('/support/messages', { body: 5 }, sara)).statusCode).toBe(400);
    expect(await count('support_conversations')).toBe(0);
    await write(sara, 'x'.repeat(SUPPORT_MESSAGE_MAX));
    // Emoji count as one character each, also in the database.
    await write(sara, '\u{1F600}'.repeat(SUPPORT_MESSAGE_MAX));
    // Kept exactly as written: it is shown as plain text, never as markup.
    expect((await write(sara, '<b>50% off_</b> \0\\')).body).toBe('<b>50% off_</b> \\');
    const { id } = await onlyConversation();
    for (const body of ['', ' ', 'x'.repeat(SUPPORT_MESSAGE_MAX + 1)]) expect((await reply(id, body)).statusCode).toBe(400);
  });

  it('may send a limited number of messages in a short time', async () => {
    for (let i = 0; i < MAX_SUPPORT_MESSAGES; i += 1) await write(sara, `Message ${i}`);
    const refused = await post('/support/messages', { body: 'One more' }, sara);
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: 'support_limited' });
    expect(await count('support_messages')).toBe(MAX_SUPPORT_MESSAGES);
    // Only theirs: another customer is not held up.
    await write(await signIn(t, '+4915100000002', 'customer', 'Mila'), 'Hello');
  });
});

describe('who on the team may open it', () => {
  it('is for the admin, operations and support roles; finance sees reported issues only (D126)', async () => {
    await write(sara, 'Hello');
    const { id } = await onlyConversation();
    for (const role of ['operations', 'support']) {
      const cookie = await teamMember(`${role}.one`, role);
      expect((await get('/auth/me', cookie)).json().user.areas).toContain('support');
      expect(await list('', cookie)).toHaveLength(1);
      expect((await get('/admin/support/unread', cookie)).statusCode).toBe(200);
      expect((await reply(id, `Hello from ${role}`, cookie)).statusCode).toBe(201);
    }
    const finance = await teamMember('fiona.finance', 'finance');
    expect((await get('/auth/me', finance)).json().user.areas).toContain('support');
    for (const url of ['/admin/support/conversations', '/admin/support/conversations?kind=general', `/admin/support/conversations/${id}`]) {
      expect((await get(url, finance)).json()).toEqual({ error: 'no_access' });
    }
    expect((await reply(id, 'Hello', finance)).statusCode).toBe(403);
    expect((await post(`/admin/support/conversations/${id}/read`, { upTo: '1' }, finance)).statusCode).toBe(403);
    // Someone's "Chat with us" is not counted or announced for finance; reported issues are.
    expect(await unread(undefined, finance)).toEqual({ unread: 0, unreadGeneral: 0, unreadIssues: 0, openGeneral: 0, openIssues: 0, newestId: '0', arrived: [] });
    expect((await get('/admin/support/conversations?kind=issue', finance)).json()).toEqual({ conversations: [], hasMore: false });
  });
});

describe('the list', () => {
  it('is empty until a customer writes', async () => {
    expect((await get('/admin/support/conversations', admin)).json()).toEqual({ conversations: [], hasMore: false });
    expect(await unread()).toEqual({ unread: 0, unreadGeneral: 0, unreadIssues: 0, openGeneral: 0, openIssues: 0, newestId: '0', arrived: [] });
  });

  it('shows name, latest message with its time, and unread count, newest message first', async () => {
    const mila = await signIn(t, '+4915100000002', 'customer', 'Mila');
    await write(sara, 'First question');
    await write(mila, 'Second question');
    expect((await list()).map((row) => row.firstName)).toEqual(['Mila', 'Sara']);
    const again = await write(sara, 'Still waiting');
    const [first, second] = await list();
    expect(first).toEqual({
      id: expect.any(String),
      kind: 'general',
      firstName: 'Sara',
      lastName: null,
      photoId: null,
      account: 'active',
      accountType: 'customer',
      lastEvent: null,
      issue: null,
      lastMessageId: again.id,
      lastMessageAt: again.createdAt,
      lastFrom: 'customer',
      preview: 'Still waiting',
      unread: 2,
    });
    expect(second).toMatchObject({ firstName: 'Mila', unread: 1 });
    // A reply moves the conversation to the top too.
    await reply(second?.id ?? '', 'On it');
    expect((await list())[0]).toMatchObject({ firstName: 'Mila', lastFrom: 'team', preview: 'On it' });
  });

  it('finds conversations by name, in any case, with % and _ taken literally', async () => {
    await seededConversation(1, 'Anna', 'Schmidt');
    await seededConversation(2, '100% Ben');
    await seededConversation(3, 'Clara_Wolf');
    await seededConversation(4, 'Back\\slash');
    const names = async (q: string) => (await search(q)).map((row) => row.firstName);
    expect(await names('anna')).toEqual(['Anna']);
    expect(await names('  ANNA   schm ')).toEqual(['Anna']);
    expect(await names('schmidt')).toEqual(['Anna']);
    expect(await names('%')).toEqual(['100% Ben']);
    expect(await names('_')).toEqual(['Clara_Wolf']);
    expect(await names('a%n')).toEqual([]);
    expect(await names('\\')).toEqual(['Back\\slash']);
    expect(await names("' OR 1=1 --")).toEqual([]);
    expect(await names('\0')).toHaveLength(4);
    expect((await get(`/admin/support/conversations?q=${'x'.repeat(101)}`, admin)).statusCode).toBe(400);
  });

  it('pages with "before", steady while new messages move conversations to the top', async () => {
    const ids: string[] = [];
    for (let i = 0; i < SUPPORT_PAGE_SIZE + 5; i += 1) ids.push(await seededConversation(i, `Customer ${i}`));
    const first = (await get('/admin/support/conversations', admin)).json() as { conversations: Row[]; hasMore: boolean };
    expect(first.hasMore).toBe(true);
    expect(first.conversations).toHaveLength(SUPPORT_PAGE_SIZE);
    // Someone on the second page writes, and someone new too, before it is loaded.
    await seededMessage(ids[0] ?? '', 'Me first');
    await seededConversation(99, 'Newcomer');
    const last = first.conversations.at(-1)?.lastMessageId;
    const second = (await get(`/admin/support/conversations?before=${last}`, admin)).json() as { conversations: Row[]; hasMore: boolean };
    expect(second.hasMore).toBe(false);
    expect(second.conversations.map((row) => row.id)).toEqual([ids[4], ids[3], ids[2], ids[1]]);
    expect((await list())[0]).toMatchObject({ firstName: 'Newcomer' });
    for (const before of ['abc', '-1', '1'.repeat(19)]) {
      expect((await get(`/admin/support/conversations?before=${before}`, admin)).statusCode).toBe(400);
    }
  });
});

describe('a conversation', () => {
  it('reaches its full history page by page, and what is new since a message', async () => {
    const id = await seededConversation(1, 'Anna');
    for (let i = 2; i <= THREAD_PAGE_SIZE + 10; i += 1) await seededMessage(id, `Message ${i}`);
    const newest = await open(id);
    expect(newest.conversation).toEqual({
      id,
      kind: 'general',
      firstName: 'Anna',
      lastName: null,
      photoId: null,
      account: 'active',
      accountType: 'customer',
      email: null,
      phone: '+491530000001',
      issue: null,
    });
    expect(newest.messages).toHaveLength(THREAD_PAGE_SIZE);
    expect(newest.hasMore).toBe(true);
    expect(newest.messages.at(-1)).toMatchObject({ body: `Message ${THREAD_PAGE_SIZE + 10}`, createdAt: expect.any(String), authorName: null });
    const earlier = await open(id, `?before=${newest.messages[0].id}`);
    expect(earlier.hasMore).toBe(false);
    expect(earlier.messages.map((m: Message) => m.body)).toEqual(['Message of Anna', ...Array.from({ length: 9 }, (_, i) => `Message ${i + 2}`)]);

    await seededMessage(id, 'Just now');
    expect((await open(id, `?after=${newest.messages.at(-1).id}`)).messages.map((m: Message) => m.body)).toEqual(['Just now']);
    expect((await get(`/admin/support/conversations/${id}?before=5&after=3`, admin)).statusCode).toBe(400);
  });

  it('marks read only up to the newest message shown, so one arriving meanwhile stays unread', async () => {
    await write(sara, 'First');
    const { id } = await onlyConversation();
    const shown = await open(id);
    const meanwhile = await write(sara, 'Arrived while it was opening');
    const upTo = shown.messages.at(-1).id;
    const read = (value: string) => post(`/admin/support/conversations/${id}/read`, { upTo: value }, admin);
    expect((await read(upTo)).statusCode).toBe(204);
    expect((await onlyConversation()).unread).toBe(1);
    await read(meanwhile.id);
    expect((await onlyConversation()).unread).toBe(0);
    // An older mark never makes messages unread again.
    await read(upTo);
    expect((await onlyConversation()).unread).toBe(0);
    // A mark far in the future cannot hide messages that are still to come.
    await read('9'.repeat(18));
    await write(sara, 'Later');
    expect((await onlyConversation()).unread).toBe(1);
    // Opening it alone, without the app saying what was shown, changes nothing.
    await open(id);
    expect((await onlyConversation()).unread).toBe(1);
    for (const value of ['abc', '', '1'.repeat(19)]) expect((await read(value)).statusCode).toBe(400);
  });

  it('is one read mark for the whole team', async () => {
    const message = await write(sara, 'Hello');
    const { id } = await onlyConversation();
    const support = await teamMember('sam.support', 'support');
    await post(`/admin/support/conversations/${id}/read`, { upTo: message.id }, support);
    expect((await onlyConversation()).unread).toBe(0);
    expect((await unread()).unread).toBe(0);
  });

  it('cannot be started by the team: a reply needs a conversation that exists', async () => {
    const nobody = '00000000-0000-4000-8000-000000000000';
    expect((await reply(nobody, 'Hello')).json()).toEqual({ error: 'not_found' });
    // A customer's account id is no conversation either.
    expect((await reply(await userId('+4915100000001'), 'Hello')).statusCode).toBe(404);
    expect((await get(`/admin/support/conversations/${nobody}`, admin)).statusCode).toBe(404);
    expect((await post(`/admin/support/conversations/${nobody}/read`, { upTo: '1' }, admin)).statusCode).toBe(404);
    expect((await post('/admin/support/conversations', { body: 'Hello' }, admin)).statusCode).toBe(404);
    expect((await get('/admin/support/conversations/not-an-id', admin)).statusCode).toBe(400);
    expect(await count('support_conversations')).toBe(0);
  });
});

describe('what is new', () => {
  it('tells the unread count and the newest unread message of each conversation since the last check', async () => {
    const before = await write(sara, 'Before the page was opened');
    const opened = await unread();
    // Never messages that were already there.
    expect(opened).toEqual({ unread: 1, unreadGeneral: 1, unreadIssues: 0, openGeneral: 1, openIssues: 0, newestId: before.id, arrived: [] });

    const mila = await signIn(t, '+4915100000002', 'customer', 'Mila');
    await write(sara, 'One');
    const two = await write(sara, 'Two');
    const three = await write(mila, 'Three');
    const rows = await list();
    const next = await unread(opened.newestId);
    expect(next).toMatchObject({ unread: 4, newestId: three.id });
    expect(next.arrived).toEqual([
      { id: three.id, conversationId: rows[0]?.id, kind: 'general', firstName: 'Mila', lastName: null, photoId: null, preview: 'Three' },
      { id: two.id, conversationId: rows[1]?.id, kind: 'general', firstName: 'Sara', lastName: null, photoId: null, preview: 'Two' },
    ]);
    // The team's own replies are not news, and what a teammate read meanwhile is not announced.
    await reply(rows[0]?.id ?? '', 'Hello Mila');
    await post(`/admin/support/conversations/${rows[0]?.id}/read`, { upTo: three.id }, admin);
    const later = await unread(opened.newestId);
    expect(later).toMatchObject({ unread: 3, newestId: three.id });
    expect(later.arrived.map((a: Message) => a.id)).toEqual([two.id]);
    expect((await unread(three.id)).arrived).toEqual([]);
  });
});

describe('a reply', () => {
  const noticed = async () =>
    (
      await t.pool.query<{ channel: string; body: string; email: string | null; subject: string | null }>(
        "SELECT channel, body, email, subject FROM notifications WHERE kind = 'support_reply' ORDER BY created_at",
      )
    ).rows;

  it('is told to the customer in the app and by text, leading to their chat; the next ones only in the app', async () => {
    await write(sara, 'Hello');
    const { id } = await onlyConversation();
    const sent = await reply(id, `${'a'.repeat(300)} end`);
    expect(sent.json().message).toMatchObject({ from: 'team', authorName: 'admin' });
    await reply(id, 'And one more thing');
    expect(await noticed()).toEqual([
      { channel: 'sms', body: `MISK: our support team replied: ${'a'.repeat(239)}…`, email: null, subject: null },
    ]);
    const inbox = await t.pool.query<{ body: string; link: string }>("SELECT body, link FROM inbox WHERE kind = 'support_reply' ORDER BY created_at");
    expect(inbox.rows).toEqual([
      { body: expect.stringContaining('replied: aaa'), link: SUPPORT_CHAT_LINK },
      { body: 'MISK: our support team replied: And one more thing', link: SUPPORT_CHAT_LINK },
    ]);
    // After a while a reply is texted again.
    await t.pool.query('UPDATE notifications SET created_at = created_at - make_interval(mins => $1)', [REPLY_NOTICE_MINUTES + 1]);
    await reply(id, 'Any news?');
    expect(await noticed()).toHaveLength(2);
  });

  it('goes by email, in full, to a customer without a phone, whatever topics they switched off', async () => {
    const anna = await t.pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role, first_name) VALUES ('anna@example.com', 'x', 'customer', 'Anna') RETURNING id`,
    );
    const conversation = await t.pool.query<{ id: string }>('INSERT INTO support_conversations (user_id) VALUES ($1) RETURNING id', [anna.rows[0]?.id]);
    const id = conversation.rows[0]?.id ?? '';
    await seededMessage(id, 'Hello');
    await t.pool.query(`INSERT INTO user_notification_prefs (user_id, topic, enabled) VALUES ($1, 'booking_updates', false)`, [anna.rows[0]?.id]);
    const long = 'x'.repeat(SUPPORT_MESSAGE_MAX);
    expect((await reply(id, long)).statusCode).toBe(201);
    const [email] = await noticed();
    expect(email).toMatchObject({ channel: 'email', email: 'anna@example.com', subject: 'MISK support replied' });
    expect(email?.body).toContain(long);
  });

  it('is refused for a closed account, whose history stays without the person\x27s name', async () => {
    await write(sara, 'Please close my account');
    const { id } = await onlyConversation();
    const closed = await post(`/admin/users/${await userId('+4915100000001')}/delete`, { reason: 'Asked for it' }, admin);
    expect(closed.statusCode).toBe(200);
    expect((await reply(id, 'Done')).json()).toEqual({ error: 'support_closed' });
    expect((await post('/support/messages', { body: 'Hello?' }, sara)).statusCode).toBe(401);
    const opened = await open(id);
    expect(opened.conversation).toMatchObject({ account: 'closed', firstName: null, lastName: null, photoId: null });
    expect(opened.messages.map((m: Message) => m.body)).toEqual(['Please close my account']);
    expect(await search('Sara')).toEqual([]);
    expect(await count('support_messages')).toBe(1);
  });

  it('reaches a suspended customer by text and email every time; they cannot write in the app', async () => {
    await write(sara, 'Why am I suspended?');
    await t.pool.query("UPDATE users SET email = 'sara@example.com' WHERE phone = '+4915100000001'");
    const { id } = await onlyConversation();
    await post(`/admin/users/${await userId('+4915100000001')}/suspend`, { reason: 'Under review' }, admin);
    const refused = await post('/support/messages', { body: 'Hello?' }, sara);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'account_suspended' });
    expect((await open(id)).conversation.account).toBe('suspended');
    const long = 'b'.repeat(1000);
    expect((await reply(id, long)).statusCode).toBe(201);
    expect((await reply(id, 'Second')).statusCode).toBe(201);
    const told = await noticed();
    // A text holds 640 characters; the email has all of it.
    expect(told.filter((n) => n.channel === 'sms').map((n) => n.body.length)).toEqual([640, 'MISK: our support team replied: Second'.length]);
    const emails = told.filter((n) => n.channel === 'email').map((n) => n.body);
    expect(emails).toHaveLength(2);
    expect(emails[0]).toContain(long);
    expect(emails[0]).not.toContain('You can answer');
  });
});

describe('the account\x27s own data', () => {
  it('keeps a reply without its author when a teammate leaves', async () => {
    await write(sara, 'A private question');
    const { id } = await onlyConversation();
    const support = await teamMember('sam.support', 'support');
    await reply(id, 'An answer', support);
    // The teammate's account is removed: the reply stays, without their name.
    await t.pool.query("DELETE FROM users WHERE username = 'sam.support'");
    expect((await open(id)).messages.map((m: Message) => [m.body, m.authorName])).toEqual([
      ['A private question', null],
      ['An answer', null],
    ]);
  });

  it('is part of "Download my data": only their own messages, oldest first, without who on the team replied (D116)', async () => {
    const tom = await signIn(t, '+4915100000002', 'customer', 'Tom');
    expect((await buildUserData(t.pool, await userId('+4915100000001'))).supportMessages).toEqual([]);
    await write(sara, 'A private question');
    const { id } = await onlyConversation();
    await write(tom, 'Something else entirely');
    const support = await teamMember('sam.support', 'support');
    await t.pool.query("UPDATE users SET first_name = 'Samuel', last_name = 'Okafor' WHERE username = 'sam.support'");
    await reply(id, 'An answer', support);
    await write(sara, 'Thank you');
    const data = await buildUserData(t.pool, await userId('+4915100000001'));
    expect(data.supportMessages).toEqual([
      { from: 'you', text: 'A private question', sentAt: expect.any(Date) },
      { from: 'MISK support', text: 'An answer', sentAt: expect.any(Date) },
      { from: 'you', text: 'Thank you', sentAt: expect.any(Date) },
    ]);
    const file = JSON.stringify(data);
    for (const secret of ['Something else entirely', 'Samuel', 'Okafor', 'sam.support']) expect(file).not.toContain(secret);
  });
});
