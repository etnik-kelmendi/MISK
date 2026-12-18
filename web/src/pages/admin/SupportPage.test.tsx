import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SupportArrival, SupportConversationRow, SupportMessage, User } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';

/** D115, D123: Support, an entry of the main menu, and the new-message notification on every page of the control panel. */

const user = () => userEvent.setup();

const row = (overrides: Partial<SupportConversationRow>): SupportConversationRow => ({
  id: 'c-sara',
  firstName: 'Sara',
  lastName: 'Meier',
  photoId: null,
  account: 'active',
  lastMessageId: '20',
  lastMessageAt: '2026-11-30T13:05:00.000Z',
  lastFrom: 'customer',
  preview: 'Does that cost me anything?',
  unread: 2,
  ...overrides,
});
const SARA = row({});
const DANIEL = row({
  id: 'c-daniel',
  firstName: 'Daniel',
  lastName: null,
  photoId: 'photo-1',
  lastMessageId: '15',
  lastMessageAt: '2026-11-29T08:00:00.000Z',
  lastFrom: 'team',
  preview: 'Yes, Daniel.',
  unread: 0,
});

const message = (id: string, from: SupportMessage['from'], body: string, createdAt: string): SupportMessage => ({
  id,
  from,
  body,
  createdAt,
  authorName: from === 'team' ? 'Sam Okafor' : null,
});
const MESSAGES = [
  message('11', 'customer', 'The hedge was not trimmed.', '2026-11-29T09:00:00.000Z'),
  message('12', 'team', 'Sorry about that, Sara.', '2026-11-29T09:20:00.000Z'),
  message('19', 'customer', 'Thank you.', '2026-11-30T13:00:00.000Z'),
  message('20', 'customer', 'Does that cost me anything?', '2026-11-30T13:05:00.000Z'),
];

/** The API with these conversations; messages of Sara's unless a test says otherwise. */
function supportApi(rows: SupportConversationRow[] = [SARA, DANIEL], as: User = users.admin) {
  const state = { rows, messages: MESSAGES, readUpTo: '12', hasMore: false, unread: 2, newestId: '20', arrived: [] as SupportArrival[] };
  const api = fakeApi(as);
  api.on('GET /admin/badges', { body: { applications: 0 } });
  api.on('GET /admin/support/unread', ({ url }) => ({
    // Like the API: nothing has "arrived" for a page that was just opened.
    body: { unread: state.unread, newestId: state.newestId, arrived: url.searchParams.has('after') ? state.arrived : [] },
  }));
  api.on('GET /admin/support/conversations', ({ url }) => {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const found = state.rows.filter((r) => `${r.firstName ?? ''} ${r.lastName ?? ''}`.toLowerCase().includes(q));
    return { body: { conversations: found, hasMore: false } };
  });
  for (const { id } of rows) {
    const path = `/admin/support/conversations/${id}`;
    api.on(`GET ${path}`, ({ url }) => {
      const current = state.rows.find((r) => r.id === id);
      const after = Number(url.searchParams.get('after') ?? 0);
      const before = url.searchParams.get('before');
      const messages = before ? [message('3', 'customer', 'An earlier message', '2026-11-20T09:00:00.000Z')] : state.messages;
      return {
        body: {
          conversation: {
            id,
            firstName: current?.firstName ?? null,
            lastName: current?.lastName ?? null,
            photoId: current?.photoId ?? null,
            account: current?.account ?? 'active',
          },
          messages: messages.filter((m) => Number(m.id) > after),
          hasMore: before ? false : state.hasMore,
          readUpTo: state.readUpTo,
        },
      };
    });
    api.on(`POST ${path}/read`, ({ body }) => {
      state.readUpTo = (body as { upTo: string }).upTo;
      state.rows = state.rows.map((r) => (r.id === id ? { ...r, unread: 0 } : r));
      state.unread = 0;
      return { status: 204 };
    });
    api.on(`POST ${path}/messages`, ({ body }) => {
      const sent = message('30', 'team', (body as { body: string }).body, '2026-11-30T13:10:00.000Z');
      state.messages = [...state.messages, sent];
      return { status: 201, body: { message: sent } };
    });
  }
  return { api, state };
}

/** What happens every few seconds, at once: coming back to the tab checks for everything new. */
async function checkNow() {
  // The page listens once its effects have run.
  await act(() => Promise.resolve());
  await act(async () => {
    fireEvent(document, new Event('visibilitychange'));
    await Promise.resolve();
  });
}

const list = () => screen.findByRole('list', { name: 'Support conversations' });
const log = () => screen.findByRole('log', { name: 'Conversation with Sara Meier' });
const field = () => screen.findByRole('textbox', { name: 'Reply to Sara Meier' });
const sendButton = () => screen.getByRole('button', { name: 'Send' });
const role = (adminRole: 'operations' | 'support' | 'finance', areas: User['areas']): User => ({ ...users.admin, adminRole, areas });

const menuLinks = () => within(screen.getByRole('navigation', { name: 'Control panel' })).getAllByRole('link');
const menuLink = (name: RegExp | string) => within(screen.getByRole('navigation', { name: 'Control panel' })).getByRole('link', { name });
/** The menu entries' labels, without a badge that may follow them. */
const menuLabels = () => menuLinks().map((link) => link.querySelector('span:not(.nav-badge):not(.visually-hidden)')?.textContent);
const OPERATIONS = role('operations', [
  'overview',
  'bookings',
  'providers',
  'users',
  'plans',
  'catalogue',
  'zones',
  'notifications',
  'support',
]);
const SUPPORT_ROLE = role('support', ['overview', 'bookings', 'providers', 'users', 'support']);
const FINANCE = role('finance', ['overview', 'bookings', 'fees']);

describe('the Support entry in the menu', () => {
  it('is directly above Settings and opens the Support page', async () => {
    supportApi();
    renderAt('/admin/support');
    await list();
    expect(menuLabels()).toEqual(['Overview', 'Bookings', 'Providers', 'Users', 'Plans', 'Catalogue', 'Support', 'Settings']);
    expect(menuLink(/^Support/)).toHaveAttribute('href', '/admin/support');
    expect(screen.getByRole('heading', { level: 1, name: 'Support' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it.each([
    ['operations', OPERATIONS, ['Overview', 'Bookings', 'Providers', 'Users', 'Plans', 'Catalogue', 'Support', 'Settings']],
    ['support', SUPPORT_ROLE, ['Overview', 'Bookings', 'Providers', 'Users', 'Support']],
    ['finance', FINANCE, ['Overview', 'Bookings', 'Settings']],
  ] as const)('is shown to the %s role only if it may open Support', async (_name, as, expected) => {
    supportApi([SARA], as);
    renderAt('/admin/support');
    await screen.findByRole('navigation', { name: 'Control panel' });
    await checkNow();
    expect(menuLabels()).toEqual(expected);
  });

  it('counts the unread messages on Support, not on Settings', async () => {
    supportApi();
    renderAt('/admin/support');
    await list();
    const entry = menuLink(/^Support/);
    expect(await within(entry).findByText('2 unread support messages')).toBeInTheDocument();
    expect(within(entry).getByText('2')).toHaveClass('nav-badge');
    expect(menuLink('Settings')).toHaveTextContent(/^Settings$/);
  });

  it('shows no number when nothing is unread, and 99+ for a hundred or more', async () => {
    const { api, state } = supportApi();
    state.unread = 0;
    api.on('GET /admin/users', { body: { users: [], matching: 0, total: 0 } });
    renderAt('/admin/users');
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    await checkNow();
    expect(menuLink('Support')).toHaveTextContent(/^Support$/);
    state.unread = 1;
    await checkNow();
    expect(await within(menuLink(/^Support/)).findByText('1 unread support message')).toBeInTheDocument();
    state.unread = 120;
    await checkNow();
    expect(await within(menuLink(/^Support/)).findByText('120 unread support messages')).toBeInTheDocument();
    expect(within(menuLink(/^Support/)).getByText('99+')).toHaveClass('nav-badge');
    expect(menuLink('Settings')).toHaveTextContent(/^Settings$/);
  });

  it('is marked, and Settings is not, also while a conversation is open', async () => {
    supportApi();
    renderAt('/admin/support/c-sara');
    await log();
    expect(menuLink(/^Support/)).toHaveAttribute('aria-current', 'page');
    expect(menuLink('Settings')).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 1, name: 'Support' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Sara Meier' })).toBeInTheDocument();
  });

  it('opens the earlier address inside Settings as the new page', async () => {
    supportApi();
    renderAt('/admin/settings/support');
    await list();
    expect(menuLink(/^Support/)).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).not.toBeInTheDocument();
    expect(screen.getByText('Choose a conversation')).toBeInTheDocument();
  });

  it('opens the earlier address of a conversation as the same conversation', async () => {
    supportApi();
    renderAt('/admin/settings/support/c-sara');
    await log();
    expect(menuLink(/^Support/)).toHaveAttribute('aria-current', 'page');
    expect(menuLink('Settings')).not.toHaveAttribute('aria-current');
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).not.toBeInTheDocument();
    expect(await field()).toBeInTheDocument();
  });

  it('is closed to finance, whose pages do not even check for messages', async () => {
    const { api } = supportApi([SARA], FINANCE);
    renderAt('/admin/support');
    expect(await screen.findByText('Your team role does not open this part of the control panel.')).toBeInTheDocument();
    await checkNow();
    expect(api.calls.filter((call) => call.includes('/admin/support'))).toEqual([]);
  });

  it('is closed to finance at the earlier address too', async () => {
    supportApi([SARA], FINANCE);
    renderAt('/admin/settings/support/c-sara');
    expect(await screen.findByText('Your team role does not open this part of the control panel.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('is no Settings tab: a role with only Support has no Settings, and Settings leads it to the Overview', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = supportApi([SARA], SUPPORT_ROLE);
    api.on('GET /admin/overview', { status: 500, body: { error: 'internal_error' } });
    renderAt('/admin/settings');
    await screen.findByRole('navigation', { name: 'Control panel' });
    await waitFor(() => expect(menuLink('Overview')).toHaveAttribute('aria-current', 'page'));
    expect(
      within(screen.getByRole('navigation', { name: 'Control panel' })).queryByRole('link', { name: 'Settings' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).not.toBeInTheDocument();
    expect(api.calls).not.toContain('GET /admin/settings');
  });

  it('leaves the Settings tabs without Support for the admin', async () => {
    const { api } = supportApi();
    api.on('GET /admin/zones', { body: { zones: [], elsewhere: [] } });
    renderAt('/admin/settings/area');
    const tabs = await screen.findByRole('navigation', { name: 'Settings sections' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Fees & payments', 'Promo codes', 'Service area', 'Notifications', 'Team & access']);
    expect(within(tabs).queryByText(/unread/)).not.toBeInTheDocument();
  });

  it('keeps Settings, leading to Fees, for finance', async () => {
    supportApi([SARA], FINANCE);
    renderAt('/admin/support');
    await screen.findByRole('navigation', { name: 'Control panel' });
    expect(menuLink('Settings')).toHaveAttribute('href', '/admin/settings');
  });
});

describe('the list of conversations', () => {
  it('shows name, time, "Chat with us" and the latest message, and what is unread, in the order of the API (D133)', async () => {
    supportApi();
    const { container } = renderAt('/admin/support');
    const rows = within(await list()).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const [sara, daniel] = rows.map((r) => within(r));
    expect(sara?.getByText('Sara Meier')).toBeInTheDocument();
    expect(sara?.getByText('Does that cost me anything?')).toBeInTheDocument();
    expect(sara?.getByText('Mon 30 Nov, 14:05')).toBeInTheDocument();
    expect(sara?.getByText('2 unread messages')).toBeInTheDocument();
    expect(sara?.getByRole('link')).toHaveClass('unread');
    // The team's own last message says so, and a read conversation has no dot. Three lines, without pictures.
    expect(daniel?.getByText('MISK: Yes, Daniel.')).toBeInTheDocument();
    expect(daniel?.queryByText(/unread/)).not.toBeInTheDocument();
    expect(daniel?.getByRole('link')).not.toHaveClass('unread');
    expect(container.querySelectorAll('.support-row .support-dot')).toHaveLength(1);
    expect(container.querySelectorAll('.support-row img')).toHaveLength(0);
    expect(sara?.getByText('Chat with us')).toBeInTheDocument();
    // Nothing is open yet.
    expect(screen.getByText('Choose a conversation')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('finds conversations by the customer\x27s name, and says when there are none', async () => {
    supportApi();
    renderAt('/admin/support');
    await list();
    const search = screen.getByRole('searchbox', { name: 'Search name or booking' });
    await user().type(search, 'dan');
    await waitFor(() => expect(screen.queryByText('Sara Meier')).not.toBeInTheDocument());
    expect(screen.getByText('Daniel')).toBeInTheDocument();
    await user().type(search, 'xyz');
    expect(await screen.findByText('No case matches this name or booking.')).toBeInTheDocument();
    await user().clear(search);
    expect(await screen.findByText('Sara Meier')).toBeInTheDocument();
  });

  it('has an empty state when nobody has written yet', async () => {
    supportApi([]);
    renderAt('/admin/support');
    expect(await screen.findByText('No support conversations yet')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('says when it cannot be loaded, and tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = supportApi();
    api.on('GET /admin/support/conversations', { status: 500, body: { error: 'internal_error' } });
    renderAt('/admin/support');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    api.on('GET /admin/support/conversations', { body: { conversations: [SARA], hasMore: false } });
    await user().click(retry);
    expect(await screen.findByText('Sara Meier')).toBeInTheDocument();
  });

  it('shows more, after the last row of the page before', async () => {
    const { api } = supportApi();
    api.on('GET /admin/support/conversations', ({ url }) =>
      url.searchParams.get('before') === '20'
        ? { body: { conversations: [DANIEL], hasMore: false } }
        : { body: { conversations: [SARA], hasMore: true } },
    );
    renderAt('/admin/support');
    await user().click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Daniel')).toBeInTheDocument();
    expect(screen.getByText('Sara Meier')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('names a closed account and a person without a name', async () => {
    supportApi([row({ firstName: null, lastName: null, account: 'closed' }), row({ id: 'c-new', firstName: null, lastName: null })]);
    renderAt('/admin/support');
    expect(await screen.findByText('Closed account')).toBeInTheDocument();
    expect(screen.getByText('No name yet')).toBeInTheDocument();
  });
});

describe('an open conversation', () => {
  it('opens with a click: marked in the list, all messages with their times, and read up to the newest one', async () => {
    const { api, state } = supportApi();
    renderAt('/admin/support');
    await user().click(within(await list()).getByRole('link', { name: /Sara Meier/ }));
    const messages = await log();
    expect(within(await list()).getByRole('link', { name: /Sara Meier/ })).toHaveAttribute('aria-current', 'true');
    expect(within(await list()).getByRole('link', { name: /Daniel/ })).not.toHaveAttribute('aria-current');
    for (const [text, time] of [
      ['The hedge was not trimmed.', '10:00'],
      ['Sorry about that, Sara.', 'Sam Okafor · 10:20'],
      ['Thank you.', '14:00'],
    ] as const) {
      const bubble = within(messages).getByText(text, { exact: false }).closest('.bubble');
      expect(bubble).toHaveTextContent(time);
    }
    // Days between them, the customer's messages on one side and the team's on the other.
    expect(within(messages).getByText('29 Nov 2026')).toBeInTheDocument();
    expect(within(messages).getByText('30 Nov 2026')).toBeInTheDocument();
    expect(within(messages).getByText('Sorry about that, Sara.', { exact: false }).closest('.bubble')).toHaveClass('me');
    expect(within(messages).getByText('Thank you.', { exact: false }).closest('.bubble')).not.toHaveClass('me');

    await waitFor(() => expect(api.bodies['POST /admin/support/conversations/c-sara/read']).toEqual({ upTo: '20' }));
    // The list, the tab and the menu no longer count it.
    await waitFor(() => expect(screen.queryByText(/unread/)).not.toBeInTheDocument());
    expect(state.readUpTo).toBe('20');
  });

  it('can be opened by its address, and says when there is no such conversation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    supportApi();
    renderAt('/admin/support/c-nobody');
    expect(await screen.findByText('This conversation could not be found.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Reply/ })).not.toBeInTheDocument();
    await user().click(screen.getByRole('link', { name: 'Back to all conversations' }));
    expect(await screen.findByText('Choose a conversation')).toBeInTheDocument();
  });

  it('loads earlier messages on demand', async () => {
    const { state } = supportApi();
    state.hasMore = true;
    renderAt('/admin/support/c-sara');
    await user().click(await screen.findByRole('button', { name: 'Show earlier messages' }));
    expect(await screen.findByText('An earlier message')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument();
    expect(within(await log()).getByText('Thank you.', { exact: false })).toBeInTheDocument();
  });

  it('shows and marks read what arrives while it is open', async () => {
    const { api, state } = supportApi();
    renderAt('/admin/support/c-sara');
    await log();
    await waitFor(() => expect(state.readUpTo).toBe('20'));
    state.messages = [...state.messages, message('25', 'customer', 'One more thing', '2026-11-30T13:07:00.000Z')];
    await checkNow();
    expect(await screen.findByText('One more thing')).toBeInTheDocument();
    await waitFor(() => expect(api.bodies['POST /admin/support/conversations/c-sara/read']).toEqual({ upTo: '25' }));
  });

  it('marks nothing read while the tab is in the background', async () => {
    const { api } = supportApi();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    renderAt('/admin/support/c-sara');
    await log();
    expect(api.calls).not.toContain('POST /admin/support/conversations/c-sara/read');
    visible.mockReturnValue('visible');
    await checkNow();
    await waitFor(() => expect(api.calls).toContain('POST /admin/support/conversations/c-sara/read'));
  });

  it('marks nothing again that is read already', async () => {
    const { api, state } = supportApi();
    state.readUpTo = '20';
    renderAt('/admin/support/c-sara');
    await log();
    await checkNow();
    expect(api.calls).not.toContain('POST /admin/support/conversations/c-sara/read');
  });

  it('puts the focus on the conversation when it opens, and back on its row', async () => {
    supportApi();
    renderAt('/admin/support');
    await user().click(within(await list()).getByRole('link', { name: /Sara Meier/ }));
    expect(await screen.findByRole('region', { name: 'Conversation with Sara Meier' })).toHaveFocus();
    await user().click(await screen.findByRole('link', { name: 'Back to all conversations' }));
    await waitFor(() => expect(screen.getByRole('link', { name: /Sara Meier/ })).toHaveFocus());
  });
});

describe('searching while a conversation is open', () => {
  it('leaves the open conversation as it is, and a reply sent then does not undo the search', async () => {
    const { api, state } = supportApi();
    state.hasMore = true;
    renderAt('/admin/support/c-sara');
    await user().click(await screen.findByRole('button', { name: 'Show earlier messages' }));
    await screen.findByText('An earlier message');
    let answer: (value: { status: number; body: unknown }) => void = () => undefined;
    api.on('POST /admin/support/conversations/c-sara/messages', () => new Promise((resolve) => (answer = resolve)));
    await user().type(await field(), 'On its way{Enter}');
    await user().type(screen.getByRole('searchbox', { name: 'Search name or booking' }), 'dan');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Sara Meier/ })).not.toBeInTheDocument());
    await act(async () => answer({ status: 201, body: { message: message('30', 'team', 'On its way', '2026-11-30T13:10:00.000Z') } }));
    expect(await within(await log()).findByText('On its way', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('An earlier message')).toBeInTheDocument();
    await checkNow();
    expect(screen.queryByRole('link', { name: /Sara Meier/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Daniel/ })).toBeInTheDocument();
  });
});

describe('replying', () => {
  it('can only send a message that is not empty', async () => {
    const { api } = supportApi();
    renderAt('/admin/support/c-sara');
    const reply = await field();
    expect(sendButton()).toBeDisabled();
    await user().type(reply, '   ');
    expect(sendButton()).toBeDisabled();
    await user().type(reply, '{Enter}');
    expect(api.calls).not.toContain('POST /admin/support/conversations/c-sara/messages');
    await user().type(reply, 'Hello');
    expect(sendButton()).toBeEnabled();
    await user().clear(reply);
    expect(sendButton()).toBeDisabled();
  });

  it('sends with the button, trimmed, and shows it in the conversation', async () => {
    const { api } = supportApi();
    renderAt('/admin/support/c-sara');
    const reply = await field();
    await user().type(reply, '  No, it is free.  ');
    await user().click(sendButton());
    expect(await within(await log()).findByText('No, it is free.', { exact: false })).toBeInTheDocument();
    expect(api.bodies['POST /admin/support/conversations/c-sara/messages']).toEqual({ body: 'No, it is free.' });
    expect(reply).toHaveValue('');
    expect(reply).toHaveFocus();
    expect(sendButton()).toBeDisabled();
  });

  it('sends with Enter; Shift + Enter starts a new line', async () => {
    const { api } = supportApi();
    renderAt('/admin/support/c-sara');
    await user().type(await field(), 'Hello Sara{Shift>}{Enter}{/Shift}all done{Enter}');
    await waitFor(() => expect(api.bodies['POST /admin/support/conversations/c-sara/messages']).toEqual({ body: 'Hello Sara\nall done' }));
  });

  it('sends a message once, however often Send is pressed', async () => {
    const { api } = supportApi();
    let answer: (value: { status: number; body: unknown }) => void = () => undefined;
    api.on('POST /admin/support/conversations/c-sara/messages', () => new Promise((resolve) => (answer = resolve)));
    renderAt('/admin/support/c-sara');
    await user().type(await field(), 'Hello{Enter}{Enter}');
    expect(sendButton()).toBeDisabled();
    expect(api.calls.filter((call) => call === 'POST /admin/support/conversations/c-sara/messages')).toHaveLength(1);
    await act(async () => answer({ status: 201, body: { message: message('30', 'team', 'Hello', '2026-11-30T13:10:00.000Z') } }));
    expect(await within(await log()).findByText('Hello', { exact: false })).toBeInTheDocument();
  });

  it('keeps the text and shows why when sending fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = supportApi();
    api.on('POST /admin/support/conversations/c-sara/messages', { status: 500, body: { error: 'internal_error' } });
    renderAt('/admin/support/c-sara');
    const reply = await field();
    await user().type(reply, 'Please keep this');
    await user().click(sendButton());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(reply).toHaveValue('Please keep this');
    expect(sendButton()).toBeEnabled();
  });

  it('keeps what was typed while another conversation is looked at', async () => {
    supportApi();
    renderAt('/admin/support/c-sara');
    await user().type(await field(), 'Half a sentence');
    await user().click(within(await list()).getByRole('link', { name: /Daniel/ }));
    expect(await screen.findByRole('textbox', { name: 'Reply to Daniel' })).toHaveValue('');
    await user().click(within(await list()).getByRole('link', { name: /Sara Meier/ }));
    expect(await field()).toHaveValue('Half a sentence');
  });

  it('is not possible for a closed account, whose conversation can still be read', async () => {
    supportApi([row({ firstName: null, lastName: null, account: 'closed' })]);
    renderAt('/admin/support/c-sara');
    expect(await screen.findByText('This account is closed, so you can read the conversation but no longer reply.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Reply to Closed account' })).toBeDisabled();
    expect(sendButton()).toBeDisabled();
    // The toolbar keeps the disabled Send but drops the file button (D163).
    expect(sendButton().closest('.support-tools')).not.toBeNull();
    expect(screen.queryByLabelText(/Attach a file/)).not.toBeInTheDocument();
    expect(screen.getByText('The hedge was not trimmed.', { exact: false })).toBeInTheDocument();
  });

  it('notices an account that was closed a moment ago', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api, state } = supportApi();
    api.on('POST /admin/support/conversations/c-sara/messages', { status: 409, body: { error: 'support_closed' } });
    renderAt('/admin/support/c-sara');
    await user().type(await field(), 'Hello');
    state.rows = [row({ firstName: null, lastName: null, account: 'closed', unread: 0 })];
    await user().click(sendButton());
    expect(await screen.findByText('This account was closed, so it can no longer be answered.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Reply to Closed account' })).toBeDisabled());
  });

  it('explains how a reply reaches a suspended customer', async () => {
    supportApi([row({ account: 'suspended' })]);
    renderAt('/admin/support/c-sara');
    expect(await screen.findByText(/This account is suspended/)).toBeInTheDocument();
    expect(await field()).toBeEnabled();
  });

  it('offers no way to start a conversation', async () => {
    supportApi();
    renderAt('/admin/support');
    await list();
    const main = within(screen.getByRole('main'));
    expect(main.queryAllByRole('button')).toEqual([]);
    expect(main.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('the notification of a new message', () => {
  const arrival = (overrides: Partial<SupportArrival> = {}): SupportArrival => ({
    id: '21',
    conversationId: 'c-sara',
    firstName: 'Sara',
    lastName: 'Meier',
    photoId: null,
    preview: 'Are you there?',
    ...overrides,
  });
  const notices = () => screen.queryAllByRole('status', { name: /^New message from/ });

  async function openUsers() {
    const { api, state } = supportApi();
    state.arrived = [arrival({ id: '20', preview: 'Was there before' })];
    api.on('GET /admin/users', { body: { users: [], matching: 0, total: 0 } });
    renderAt('/admin/users');
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    await screen.findByText('2 unread support messages');
    return { api, state };
  }

  it('says nothing about messages that were there when the panel was opened', async () => {
    await openUsers();
    expect(notices()).toEqual([]);
  });

  it('announces a new one on every page, with the name and the beginning, and opens the conversation', async () => {
    const { state } = await openUsers();
    Object.assign(state, { unread: 3, newestId: '21', arrived: [arrival()] });
    await checkNow();
    const notice = within(await screen.findByRole('status', { name: 'New message from Sara Meier' })).getByRole('link');
    expect(notice).toHaveTextContent('Are you there?');
    expect(await screen.findByText('3 unread support messages')).toBeInTheDocument();
    await user().click(notice);
    expect(await log()).toBeInTheDocument();
    expect(notices()).toEqual([]);
  });

  it('can be closed', async () => {
    const { state } = await openUsers();
    Object.assign(state, { newestId: '21', arrived: [arrival()] });
    await checkNow();
    await user().click(await screen.findByRole('button', { name: 'Close the message from Sara Meier' }));
    expect(notices()).toEqual([]);
    // The next check asks only for what is newer still.
    state.arrived = [];
    await checkNow();
    expect(notices()).toEqual([]);
  });

  it('asks for what is newer than the newest message it knows', async () => {
    const { api, state } = await openUsers();
    const asked: (string | null)[] = [];
    api.on('GET /admin/support/unread', ({ url }) => {
      asked.push(url.searchParams.get('after'));
      return { body: { unread: 2, newestId: state.newestId, arrived: [] } };
    });
    await checkNow();
    state.newestId = '40';
    await checkNow();
    await checkNow();
    expect(asked).toEqual(['20', '20', '40']);
  });

  it('leaves out the conversation on screen, not the others', async () => {
    const { state } = supportApi();
    renderAt('/admin/support/c-sara');
    await log();
    await waitFor(() => expect(state.readUpTo).toBe('20'));
    Object.assign(state, {
      newestId: '22',
      arrived: [arrival({ id: '22', conversationId: 'c-daniel', firstName: 'Daniel', lastName: null }), arrival()],
    });
    await checkNow();
    expect(await screen.findByText('New message from Daniel')).toBeInTheDocument();
    expect(screen.queryByText('New message from Sara Meier')).not.toBeInTheDocument();
  });
});
