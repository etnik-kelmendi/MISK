import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IssueAction, SupportConversation, SupportConversationRow, SupportIssue, SupportMessage, User } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';

/**
 * D126, D133: Support's two tabs with their open cases, the three-line list, the person at the top of the chat with
 * "Manage issue", and the booking alone in the right column.
 */

const user = () => userEvent.setup();
const BOOKING = '11111111-1111-4111-8111-111111111111';

const GENERAL: SupportConversationRow = {
  id: 'c-chat',
  kind: 'general',
  firstName: 'Mila',
  lastName: 'Novak',
  photoId: null,
  account: 'active',
  accountType: 'customer',
  lastMessageId: '20',
  lastMessageAt: '2026-11-30T10:00:00.000Z',
  lastFrom: 'customer',
  preview: 'How do plans work?',
  unread: 1,
  issue: null,
};

const ISSUE_ROW: SupportConversationRow = {
  id: 'c-issue',
  kind: 'issue',
  firstName: 'Sara',
  lastName: 'Meier',
  photoId: null,
  account: 'active',
  accountType: 'customer',
  lastMessageId: '40',
  lastMessageAt: '2026-11-30T13:05:00.000Z',
  lastFrom: 'customer',
  preview: 'The hedge at the back was not trimmed',
  lastEvent: { type: 'report', reporter: 'customer' },
  unread: 1,
  issue: { bookingId: BOOKING, bookingNumber: 'B-1042', serviceName: 'Hedge trimming', reporter: 'customer', open: true },
};

const PRO_ROW: SupportConversationRow = {
  ...ISSUE_ROW,
  id: 'c-pro',
  firstName: 'Daniel',
  lastName: 'Kraus',
  accountType: 'pro',
  lastMessageId: '35',
  preview: null,
  lastEvent: { type: 'report', reporter: 'pro', reason: 'bigger_job' },
  unread: 0,
  issue: { bookingId: BOOKING, bookingNumber: 'B-1042', serviceName: 'Hedge trimming', reporter: 'pro', open: false },
};

function issue(overrides: Partial<SupportIssue> = {}): SupportIssue {
  return {
    open: true,
    reporter: 'customer',
    reason: null,
    booking: {
      id: BOOKING,
      number: 'B-1042',
      serviceName: 'Hedge trimming',
      startsAt: '2026-11-29T09:00:00.000Z',
      status: 'completed',
      customerId: 'u-sara',
      customerName: 'Sara Meier',
      proName: 'Daniel Kraus',
      totalCents: 4840,
      paymentStatus: 'held',
      refundedCents: 0,
      paymentHeldAt: null,
      revisitAt: null,
    },
    actions: ['refund', 'hold', 'revisit', 'resolve'],
    canHandleMoney: true,
    refundableCents: 4840,
    ...overrides,
  };
}

const REPORT: SupportMessage = {
  id: '40',
  from: 'customer',
  body: 'The hedge at the back was not trimmed',
  createdAt: '2026-11-30T13:05:00.000Z',
  authorName: null,
  event: { type: 'report', reporter: 'customer' },
  attachments: [
    { id: 'photo-1', mime: 'image/jpeg' },
    { id: 'quote-1', mime: 'application/pdf' },
  ],
};

/** The API with one "Chat with us" conversation and one reported issue; `current` is what the issue looks like now. */
function supportApi(options: { as?: User; current?: SupportIssue } = {}) {
  const api = fakeApi(options.as ?? users.admin);
  const state = { issue: options.current ?? issue(), messages: [REPORT] };
  api.on('GET /admin/badges', { body: { applications: 0 } });
  api.on('GET /admin/support/unread', {
    body: { unread: 4, unreadGeneral: 1, unreadIssues: 3, openGeneral: 4, openIssues: 2, newestId: '40', arrived: [] },
  });
  api.on('GET /admin/support/conversations', ({ url }) => ({
    body: { conversations: url.searchParams.get('kind') === 'issue' ? [ISSUE_ROW, PRO_ROW] : [GENERAL], hasMore: false },
  }));
  const person = (row: SupportConversationRow): SupportConversation => ({
    id: row.id,
    kind: row.kind,
    firstName: row.firstName,
    lastName: row.lastName,
    photoId: null,
    account: 'active',
    accountType: row.accountType,
    email: `${(row.firstName ?? '').toLowerCase()}@example.com`,
    phone: '+4915100000001',
  });
  api.on('GET /admin/support/conversations/c-issue', () => ({
    body: { conversation: { ...person(ISSUE_ROW), issue: state.issue }, messages: state.messages, hasMore: false, readUpTo: '40' },
  }));
  api.on('GET /admin/support/conversations/c-chat', {
    body: {
      conversation: { ...person(GENERAL), issue: null },
      messages: [{ id: '20', from: 'customer', body: 'How do plans work?', createdAt: GENERAL.lastMessageAt, authorName: null }],
      hasMore: false,
      readUpTo: '20',
    },
  });
  for (const id of ['c-issue', 'c-chat']) api.on(`POST /admin/support/conversations/${id}/read`, { status: 204 });
  return { api, state };
}

/** The open conversation: the chat with the person at its top. */
const chat = (name = 'Sara Meier') => screen.findByRole('region', { name: `Conversation with ${name}` });
/** The right column: the booking only (D133). */
const bookingColumn = () => screen.findByRole('complementary', { name: 'Booking B-1042' });
const manage = async () => within(await chat()).findByRole('button', { name: 'Manage issue' });
async function openMenu() {
  await user().click(await manage());
  return screen.getByRole('menu', { name: 'Issue actions' });
}
const menuItems = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

describe('Support tabs', () => {
  it('sit beside the heading with their open cases, the shown one selected, and list only that kind', async () => {
    supportApi();
    renderAt('/admin/support/issues');
    const tabs = await screen.findByRole('navigation', { name: 'Support sections' });
    const heading = screen.getByRole('heading', { level: 1, name: 'Support' });
    // Beside the heading, in the same row.
    expect(heading.parentElement).toBe(tabs.parentElement);
    const conversations = within(tabs).getByRole('link', { name: /^Conversations/ });
    const issues = within(tabs).getByRole('link', { name: /^Reported issues/ });
    expect(conversations).toHaveAttribute('href', '/admin/support');
    expect(issues).toHaveClass('on');
    expect(issues).toHaveAttribute('aria-current', 'page');
    expect(conversations).not.toHaveClass('on');
    await waitFor(() => expect(issues).toHaveTextContent('Reported issues · 2'));
    expect(conversations).toHaveTextContent('Conversations · 4');

    const list = await screen.findByRole('list', { name: 'Reported issues' });
    const rows = within(list).getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/admin/support/issues/c-issue', '/admin/support/issues/c-pro']);

    await user().click(conversations);
    expect(await screen.findByRole('list', { name: 'Support conversations' })).toBeInTheDocument();
    const after = screen.getByRole('navigation', { name: 'Support sections' });
    expect(within(after).getByRole('link', { name: /^Conversations/ })).toHaveClass('on');
    expect(within(after).getByRole('link', { name: /^Reported issues/ })).not.toHaveClass('on');
    expect(screen.queryByText('B-1042 · Hedge trimming')).not.toBeInTheDocument();
  });

  it('opens on Conversations', async () => {
    supportApi();
    renderAt('/admin/support');
    const tabs = await screen.findByRole('navigation', { name: 'Support sections' });
    expect(within(tabs).getByRole('link', { name: /^Conversations/ })).toHaveAttribute('aria-current', 'page');
    const list = await screen.findByRole('list', { name: 'Support conversations' });
    expect(within(list).getByRole('link', { name: /Mila Novak/ })).toHaveAttribute('href', '/admin/support/c-chat');
  });

  it('shows Finance reported issues only', async () => {
    supportApi({ as: { ...users.admin, adminRole: 'finance', areas: ['overview', 'bookings', 'fees', 'support'] } });
    renderAt('/admin/support');
    expect(await screen.findByRole('list', { name: 'Reported issues' })).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Support sections' });
    expect(within(tabs).queryByRole('link', { name: /^Conversations/ })).not.toBeInTheDocument();
  });
});

describe('the list of cases (D133)', () => {
  it('shows each case in three lines: name and time, booking and service, the latest message', async () => {
    supportApi();
    renderAt('/admin/support/issues');
    const list = await screen.findByRole('list', { name: 'Reported issues' });
    const [sara, daniel] = within(list).getAllByRole('link') as [HTMLElement, HTMLElement];
    const lines = (row: HTMLElement) => Array.from(row.children).filter((child) => !child.classList.contains('visually-hidden'));
    expect(lines(sara)).toHaveLength(3);
    const [first, second, third] = lines(sara) as [HTMLElement, HTMLElement, HTMLElement];
    expect(first.querySelector('.support-row-name')).toHaveTextContent('Sara Meier');
    expect(first.querySelector('time')).toHaveAttribute('dateTime', ISSUE_ROW.lastMessageAt);
    expect(second).toHaveTextContent('B-1042 · Hedge trimming');
    expect(third).toHaveClass('support-row-preview');
    expect(third).toHaveTextContent('The hedge at the back was not trimmed');

    // A customer gets no label; a pro gets "· Pro".
    expect(sara).not.toHaveTextContent('Customer');
    expect(within(daniel).getByText('· Pro', { exact: false })).toHaveClass('support-row-role');
    // No "Open" label; only another status, such as Resolved.
    expect(sara).not.toHaveTextContent(/\bOpen\b/);
    expect(daniel).toHaveTextContent('Resolved');
    // A pro's report without details says what was reported.
    expect(daniel).toHaveTextContent('Reported an issue: Job bigger than described');
  });

  it('marks unread cases with a green dot and a bold name only', async () => {
    supportApi();
    renderAt('/admin/support/issues');
    const list = await screen.findByRole('list', { name: 'Reported issues' });
    const [sara, daniel] = within(list).getAllByRole('link') as [HTMLElement, HTMLElement];
    expect(sara).toHaveClass('unread');
    expect(sara.querySelector('.support-dot')).toBeInTheDocument();
    expect(sara.querySelector('.nav-badge')).not.toBeInTheDocument();
    // Read out, not shown.
    expect(within(sara).getByText('1 unread message')).toHaveClass('visually-hidden');
    expect(daniel).not.toHaveClass('unread');
    expect(daniel.querySelector('.support-dot')).not.toBeInTheDocument();
  });

  it('marks the selected case', async () => {
    supportApi();
    renderAt('/admin/support/issues/c-issue');
    const list = await screen.findByRole('list', { name: 'Reported issues' });
    const [sara, daniel] = within(list).getAllByRole('link') as [HTMLElement, HTMLElement];
    expect(sara).toHaveClass('on');
    expect(sara).toHaveAttribute('aria-current', 'true');
    expect(daniel).not.toHaveClass('on');
  });

  it('searches by name or booking while typing', async () => {
    const { api } = supportApi();
    // The fake API records paths only, so the query each list request sends is kept here.
    const queries: string[] = [];
    api.on('GET /admin/support/conversations', ({ url }) => {
      queries.push(url.search);
      return { body: { conversations: [ISSUE_ROW, PRO_ROW], hasMore: false } };
    });
    renderAt('/admin/support/issues');
    const search = await screen.findByRole('searchbox', { name: 'Search name or booking' });
    expect(search).toHaveAttribute('placeholder', 'Search name or booking');
    await user().type(search, 'B-1042');
    await waitFor(() => expect(queries).toContain('?q=B-1042&kind=issue'));
  });
});

describe('a reported issue', () => {
  it('shows the person once, at the top of the chat, with the issue status and Manage issue at the right', async () => {
    supportApi();
    renderAt('/admin/support/issues/c-issue');
    const region = await chat();
    const head = region.querySelector('.support-head') as HTMLElement;
    expect(within(head).getByRole('heading', { name: 'Sara Meier · Customer' })).toBeInTheDocument();
    // A round avatar with the first letter.
    expect(head.querySelector('.av')).toHaveTextContent('S');
    expect(within(head).getByRole('link', { name: 'Email sara@example.com' })).toHaveAttribute('href', 'mailto:sara@example.com');
    expect(within(head).getByRole('link', { name: 'Call +4915100000001' })).toHaveAttribute('href', 'tel:+4915100000001');
    const state = within(head).getByText('Issue open');
    expect(state).toHaveClass('support-issue-state');
    expect(state.querySelector('.support-state-dot')).toBeInTheDocument();
    const button = await manage();
    expect(button).toHaveClass('abtn');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    // At the right: after the person.
    expect(state.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // The chat with the report and its files.
    const log = within(region).getByRole('log', { name: 'Conversation with Sara Meier' });
    expect(within(log).getByText('Reported a problem')).toBeInTheDocument();
    expect(within(log).getByText('The hedge at the back was not trimmed', { exact: false })).toBeInTheDocument();
    expect(within(log).getByRole('img').getAttribute('src')).toContain('/files/photo-1');
    expect(within(log).getByRole('link', { name: /PDF document 1/ })).toHaveAttribute('href', expect.stringContaining('/files/quote-1'));
  });

  it('shows only the booking on the right: its status, the facts, the total with the payment status, and the full booking', async () => {
    supportApi();
    renderAt('/admin/support/issues/c-issue');
    const column = await bookingColumn();
    expect(within(column).getByRole('heading', { name: /^Booking B-1042/ })).toHaveTextContent('Booking B-1042 Done');
    for (const text of ['Hedge trimming', 'Daniel Kraus', 'Held, not charged yet'])
      expect(within(column).getByText(text)).toBeInTheDocument();
    expect(within(column).getByText('€48.40')).toHaveClass('support-total-amount');
    expect(within(column).getByRole('link', { name: 'Sara Meier' })).toHaveAttribute('href', '/admin/users?open=u-sara');
    expect(within(column).getByRole('link', { name: 'View full booking →' })).toHaveAttribute('href', `/admin/bookings?open=b:${BOOKING}`);
    // The person's contact details and the issue's status are not repeated here.
    expect(within(column).queryByText('sara@example.com')).not.toBeInTheDocument();
    expect(within(column).queryByText('+4915100000001')).not.toBeInTheDocument();
    expect(within(column).queryByText('Issue open')).not.toBeInTheDocument();
    expect(within(column).queryByRole('button', { name: 'Manage issue' })).not.toBeInTheDocument();
  });

  it("shows the customer's name without a link to a teammate who cannot open Users", async () => {
    supportApi({ as: { ...users.admin, adminRole: 'support', areas: ['overview', 'bookings', 'providers', 'support'] } });
    renderAt('/admin/support/issues/c-issue');
    const column = await bookingColumn();
    expect(within(column).getByText('Sara Meier')).toBeInTheDocument();
    expect(within(column).queryByRole('link', { name: 'Sara Meier' })).not.toBeInTheDocument();
  });

  it.each<[string, IssueAction[], string[]]>([
    [
      'open, money held',
      ['refund', 'hold', 'revisit', 'resolve'],
      ['Issue refund', 'Place payment on hold', 'Arrange a revisit', 'Mark as resolved'],
    ],
    ['open, on hold', ['refund', 'release', 'resolve'], ['Issue refund', 'Release payment', 'Mark as resolved']],
    ['resolved', ['reopen'], ['Reopen issue']],
    ['resolved, still on hold', ['release', 'reopen'], ['Release payment', 'Reopen issue']],
  ])('lists only the actions that apply (%s)', async (_case, actions, expected) => {
    supportApi({ current: issue({ actions, open: actions.includes('resolve') }) });
    renderAt('/admin/support/issues/c-issue');
    const items = menuItems(await openMenu());
    expect(items).toEqual(expected);
    // Never both of a pair.
    expect(items.includes('Place payment on hold') && items.includes('Release payment')).toBe(false);
    expect(items.includes('Mark as resolved') && items.includes('Reopen issue')).toBe(false);
  });

  it('has no Manage issue when nothing applies to this role', async () => {
    supportApi({ current: issue({ actions: [], canHandleMoney: false }) });
    renderAt('/admin/support/issues/c-issue');
    expect(await within(await chat()).findByText('Issue open')).toBeInTheDocument();
    expect(within(await chat()).queryByRole('button', { name: 'Manage issue' })).not.toBeInTheDocument();
  });

  it('asks for the amount and a reason before a refund, then shows it in the chat and the booking', async () => {
    const { api, state } = supportApi();
    const after = issue({ booking: { ...issue().booking, refundedCents: 1250 }, refundableCents: 3590 });
    const refunded: SupportMessage = {
      id: '41',
      from: 'system',
      body: 'Refunded €12.50.',
      createdAt: '2026-11-30T13:20:00.000Z',
      authorName: 'Fiona Weiss',
      event: { type: 'refund', amountCents: 1250, full: false, reason: 'One corner missed' },
      attachments: [],
    };
    // Like the server, the refund changes what the conversation answers next: the page loads it again afterwards.
    api.on('POST /admin/support/conversations/c-issue/issue/refund', () => {
      state.issue = after;
      state.messages = [...state.messages, refunded];
      return { body: { issue: after, message: refunded } };
    });
    renderAt('/admin/support/issues/c-issue');
    await user().click(within(await openMenu()).getByRole('menuitem', { name: 'Issue refund' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Issue a refund' });
    const amount = within(dialog).getByRole('textbox', { name: 'Amount (€)' });
    expect(amount).toHaveValue('48.40');
    await user().clear(amount);
    await user().type(amount, '12,50');
    await user().click(within(dialog).getByRole('button', { name: 'Refund €12.50' }));
    expect(await within(dialog).findByText('Please give a reason.')).toBeInTheDocument();
    expect(api.calls).not.toContain('POST /admin/support/conversations/c-issue/issue/refund');

    await user().type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'One corner missed');
    await user().click(within(dialog).getByRole('button', { name: 'Refund €12.50' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.bodies['POST /admin/support/conversations/c-issue/issue/refund']).toEqual({
      amountCents: 1250,
      reason: 'One corner missed',
    });
    const log = screen.getByRole('log', { name: 'Conversation with Sara Meier' });
    expect(await within(log).findByText('MISK refunded €12.50.')).toBeInTheDocument();
    expect(within(log).getByText('Reason: One corner missed')).toBeInTheDocument();
    expect(within(await bookingColumn()).getByText('€12.50')).toBeInTheDocument();
    // A refund does not resolve the issue.
    expect(within(await chat()).getByText('Issue open')).toBeInTheDocument();
    expect(screen.getByText('Issue refund: done.')).toHaveAttribute('role', 'status');
  });

  it('refuses a refund over what can be refunded, and cancelling sends nothing', async () => {
    const { api } = supportApi();
    renderAt('/admin/support/issues/c-issue');
    await user().click(within(await openMenu()).getByRole('menuitem', { name: 'Issue refund' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Issue a refund' });
    const amount = within(dialog).getByRole('textbox', { name: 'Amount (€)' });
    await user().clear(amount);
    await user().type(amount, '99');
    await user().type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Too much');
    await user().click(within(dialog).getByRole('button', { name: 'Refund €99' }));
    expect(await within(dialog).findByText('Enter an amount from €0.01 to €48.40.')).toBeInTheDocument();
    await user().click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.calls.filter((call) => call.startsWith('POST /admin/support/conversations/c-issue/issue'))).toEqual([]);
  });

  it('marks as resolved after a confirmation, and then offers to reopen', async () => {
    const { api, state } = supportApi();
    const resolved: SupportMessage = {
      id: '42',
      from: 'system',
      body: 'Issue marked as resolved.',
      createdAt: '2026-11-30T13:30:00.000Z',
      authorName: null,
      event: { type: 'resolved' },
    };
    // Like the server, resolving changes what the conversation answers next: the page loads it again afterwards.
    api.on('POST /admin/support/conversations/c-issue/issue/resolve', () => {
      state.issue = issue({ open: false, actions: ['reopen'] });
      state.messages = [...state.messages, resolved];
      return { body: { issue: state.issue, message: resolved } };
    });
    renderAt('/admin/support/issues/c-issue');
    await user().click(within(await openMenu()).getByRole('menuitem', { name: 'Mark as resolved' }));
    await user().click(
      within(screen.getByRole('alertdialog', { name: 'Mark as resolved' })).getByRole('button', { name: 'Mark as resolved' }),
    );
    expect(await within(screen.getByRole('log')).findByText('Issue marked as resolved.')).toBeInTheDocument();
    expect(await within(await chat()).findByText('Issue resolved')).toHaveClass('resolved');
    expect(menuItems(await openMenu())).toEqual(['Reopen issue']);
  });
});

describe('the reply (D133)', () => {
  it('keeps the message, a labelled "Attach a file" and Send in one box, with no hint line under it (D163)', async () => {
    supportApi();
    renderAt('/admin/support/issues/c-issue');
    const field = await screen.findByRole('textbox', { name: 'Reply to Sara Meier' });
    expect(field).toHaveAttribute('placeholder', 'Write a reply…');
    const box = field.parentElement as HTMLElement;
    expect(box).toHaveClass('support-field');
    // A toolbar under the message: the file on the left, Send after it.
    const tools = field.nextElementSibling as HTMLElement;
    expect(tools).toHaveClass('support-tools');
    const file = within(tools).getByLabelText(/Attach a file/);
    expect(file).toHaveAttribute('type', 'file');
    // The paperclip now says what it does.
    const clip = within(tools).getByText('Attach a file');
    expect(clip).not.toHaveClass('visually-hidden');
    expect(clip.closest('label')).toHaveClass('support-clip');
    const send = within(tools).getByRole('button', { name: 'Send' });
    expect(send).toHaveClass('abtn', 'support-send');
    expect(file.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Enter sends, Shift + Enter starts a new line.')).toHaveClass('visually-hidden');
  });});

describe('a "Chat with us" conversation', () => {
  it('shows the person at the top of the chat, and no booking column or Manage issue', async () => {
    supportApi();
    renderAt('/admin/support/c-chat');
    const region = await chat('Mila Novak');
    expect(await within(region).findByRole('link', { name: 'Email mila@example.com' })).toBeInTheDocument();
    expect(within(region).queryByText('Issue open')).not.toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Manage issue' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    // The team can send a file here too.
    expect(screen.getByLabelText(/Attach a file/)).toHaveAttribute('type', 'file');
  });
});
