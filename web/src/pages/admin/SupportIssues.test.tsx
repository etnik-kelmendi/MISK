import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IssueAction, SupportConversation, SupportConversationRow, SupportIssue, SupportMessage, User } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';

/** D126: Support's two tabs, the three columns of a conversation, and "Manage issue" for reported problems. */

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
  api.on('GET /admin/support/unread', { body: { unread: 4, unreadGeneral: 1, unreadIssues: 3, newestId: '40', arrived: [] } });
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

const details = () => screen.findByRole('complementary', { name: 'Details' });
const manage = async () => within(await details()).findByRole('button', { name: 'Manage issue' });
async function openMenu() {
  await user().click(await manage());
  return screen.getByRole('menu', { name: 'Issue actions' });
}
const menuItems = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

describe('Support tabs', () => {
  it('has Conversations and Reported issues, each with what needs attention, and lists the issues with their booking', async () => {
    supportApi();
    renderAt('/admin/support/issues');
    const tabs = await screen.findByRole('navigation', { name: 'Support sections' });
    const conversations = within(tabs).getByRole('link', { name: /^Conversations/ });
    const issues = within(tabs).getByRole('link', { name: /^Reported issues/ });
    expect(conversations).toHaveAttribute('href', '/admin/support');
    expect(issues).toHaveClass('on');
    expect(conversations).not.toHaveClass('on');
    await waitFor(() => expect(within(issues).getByText('3')).toHaveClass('nav-badge'));
    expect(within(conversations).getByText('1')).toHaveClass('nav-badge');

    const list = await screen.findByRole('list', { name: 'Reported issues' });
    const rows = within(list).getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/admin/support/issues/c-issue', '/admin/support/issues/c-pro']);
    expect(rows[0]).toHaveTextContent('Sara Meier');
    expect(rows[0]).toHaveTextContent('Customer');
    expect(rows[0]).toHaveTextContent('B-1042 · Hedge trimming');
    expect(rows[0]).toHaveTextContent('Open');
    // A pro's report without details says what was reported.
    expect(rows[1]).toHaveTextContent('Pro');
    expect(rows[1]).toHaveTextContent('Resolved');
    expect(rows[1]).toHaveTextContent('Reported an issue: Job bigger than described');
  });

  it('keeps "Chat with us" conversations under Conversations', async () => {
    supportApi();
    renderAt('/admin/support');
    const list = await screen.findByRole('list', { name: 'Support conversations' });
    expect(within(list).getByRole('link', { name: /Mila Novak/ })).toHaveAttribute('href', '/admin/support/c-chat');
    expect(screen.queryByText('B-1042 · Hedge trimming')).not.toBeInTheDocument();
  });

  it('shows Finance reported issues only', async () => {
    supportApi({ as: { ...users.admin, adminRole: 'finance', areas: ['overview', 'bookings', 'fees', 'support'] } });
    renderAt('/admin/support');
    expect(await screen.findByRole('list', { name: 'Reported issues' })).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Support sections' });
    expect(within(tabs).queryByRole('link', { name: /^Conversations/ })).not.toBeInTheDocument();
  });
});

describe('a reported issue', () => {
  it('shows the list, the chat with the report and its files, and the person and booking with View booking then Manage issue', async () => {
    supportApi();
    renderAt('/admin/support/issues/c-issue');
    const log = await screen.findByRole('log', { name: 'Conversation with Sara Meier' });
    expect(within(log).getByText('Reported a problem')).toBeInTheDocument();
    expect(within(log).getByText('The hedge at the back was not trimmed', { exact: false })).toBeInTheDocument();
    expect(within(log).getByRole('img').getAttribute('src')).toContain('/files/photo-1');
    expect(within(log).getByRole('link', { name: /PDF document 1/ })).toHaveAttribute('href', expect.stringContaining('/files/quote-1'));
    expect(screen.getByRole('list', { name: 'Reported issues' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Reported issues' })).getAllByRole('link')[0]).toHaveAttribute('aria-current', 'true');

    const panel = await details();
    const email = within(panel).getByRole('link', { name: 'sara@example.com' });
    expect(email).toHaveAttribute('href', 'mailto:sara@example.com');
    expect(within(panel).getByRole('link', { name: '+4915100000001' })).toHaveAttribute('href', 'tel:+4915100000001');
    for (const text of ['Sara Meier', 'B-1042', 'Hedge trimming', 'Daniel Kraus', '€48.40', 'Held, not charged yet']) {
      expect(within(panel).getAllByText(text).length).toBeGreaterThan(0);
    }
    const view = within(panel).getByRole('link', { name: 'View booking' });
    expect(view).toHaveAttribute('href', `/admin/bookings?open=b:${BOOKING}`);
    const button = await manage();
    expect(button).toHaveClass('abtn');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    // Directly below "View booking".
    expect(view.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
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
    expect(await within(await details()).findByRole('link', { name: 'View booking' })).toBeInTheDocument();
    expect(within(await details()).queryByRole('button', { name: 'Manage issue' })).not.toBeInTheDocument();
  });

  it('asks for the amount and a reason before a refund, then shows it in the chat and the booking', async () => {
    const { api } = supportApi();
    const after = issue({ booking: { ...issue().booking, refundedCents: 1250 }, refundableCents: 3590 });
    api.on('POST /admin/support/conversations/c-issue/issue/refund', {
      body: {
        issue: after,
        message: {
          id: '41',
          from: 'system',
          body: 'Refunded €12.50.',
          createdAt: '2026-11-30T13:20:00.000Z',
          authorName: 'Fiona Weiss',
          event: { type: 'refund', amountCents: 1250, full: false, reason: 'One corner missed' },
          attachments: [],
        },
      },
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
    expect(within(await details()).getByText('€12.50')).toBeInTheDocument();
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
    const { api } = supportApi();
    api.on('POST /admin/support/conversations/c-issue/issue/resolve', {
      body: {
        issue: issue({ open: false, actions: ['reopen'] }),
        message: {
          id: '42',
          from: 'system',
          body: 'Issue marked as resolved.',
          createdAt: '2026-11-30T13:30:00.000Z',
          event: { type: 'resolved' },
        },
      },
    });
    renderAt('/admin/support/issues/c-issue');
    await user().click(within(await openMenu()).getByRole('menuitem', { name: 'Mark as resolved' }));
    await user().click(
      within(screen.getByRole('alertdialog', { name: 'Mark as resolved' })).getByRole('button', { name: 'Mark as resolved' }),
    );
    expect(await within(screen.getByRole('log')).findByText('Issue marked as resolved.')).toBeInTheDocument();
    expect(within(await details()).getByText('Resolved')).toBeInTheDocument();
    expect(menuItems(await openMenu())).toEqual(['Reopen issue']);
  });
});

describe('a "Chat with us" conversation', () => {
  it('shows the person on the right, without a booking or Manage issue', async () => {
    supportApi();
    renderAt('/admin/support/c-chat');
    const panel = await details();
    expect(within(panel).getByRole('link', { name: 'mila@example.com' })).toBeInTheDocument();
    expect(within(panel).queryByRole('link', { name: 'View booking' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Manage issue' })).not.toBeInTheDocument();
    // The team can send a file here too.
    expect(screen.getByLabelText(/Attach a file/)).toHaveAttribute('type', 'file');
  });
});
