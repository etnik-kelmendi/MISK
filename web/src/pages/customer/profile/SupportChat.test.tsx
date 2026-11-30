import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SupportMessage } from '../../../api/types';
import { fakeApi, renderAt, users } from '../../../test/harness';

/** D115: "Chat with us" in the customer app. */

const user = () => userEvent.setup();

const message = (id: string, from: SupportMessage['from'], body: string): SupportMessage => ({
  id,
  from,
  body,
  createdAt: '2026-11-30T13:05:00.000Z',
});

function chatApi(messages: SupportMessage[] = [], who = users.customer) {
  const state = { messages, readUpTo: '0', hasMore: false };
  const api = fakeApi(who);
  api.on('GET /support/messages', ({ url }) => {
    const after = Number(url.searchParams.get('after') ?? 0);
    const page = url.searchParams.has('before') ? [message('1', 'customer', 'An earlier message')] : state.messages;
    return {
      body: {
        messages: page.filter((m) => Number(m.id) > after),
        hasMore: !url.searchParams.has('before') && state.hasMore,
        readUpTo: state.readUpTo,
      },
    };
  });
  api.on('POST /support/messages', ({ body }) => {
    const sent = message(String(50 + state.messages.length), 'customer', (body as { body: string }).body);
    state.messages = [...state.messages, sent];
    return { status: 201, body: { message: sent } };
  });
  api.on('POST /support/read', ({ body }) => {
    state.readUpTo = (body as { upTo: string }).upTo;
    return { status: 204 };
  });
  return { api, state };
}

const log = () => screen.findByRole('log', { name: 'Conversation with MISK support' });
const field = () => screen.findByRole('textbox', { name: 'Message to MISK support' });
const sendButton = () => screen.getByRole('button', { name: 'Send' });

describe('Chat with us', () => {
  it('opens from Help & support, and its back button leads there again', async () => {
    chatApi();
    renderAt('/profile/help');
    await user().click(await screen.findByRole('link', { name: 'Chat with us' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Chat with us' })).toBeInTheDocument();
    expect(await screen.findByText('No messages yet. How can we help?')).toBeInTheDocument();
    await user().click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Help & support' })).toBeInTheDocument();
  });

  it('sends a message, trimmed, only when there is one', async () => {
    const { api } = chatApi();
    renderAt('/profile/help/chat');
    const input = await field();
    expect(sendButton()).toBeDisabled();
    await user().type(input, '   ');
    expect(sendButton()).toBeDisabled();
    await user().type(input, 'Hello there  ');
    await user().click(sendButton());
    expect(await within(await log()).findByText('Hello there', { exact: false })).toBeInTheDocument();
    expect(api.bodies['POST /support/messages']).toEqual({ body: 'Hello there' });
    expect(input).toHaveValue('');
    expect(screen.queryByText('No messages yet. How can we help?')).not.toBeInTheDocument();
  });

  it('shows the team\x27s replies as "MISK support" and marks them read', async () => {
    const { state } = chatApi([message('7', 'customer', 'Hello'), message('8', 'team', 'How can we help?')]);
    renderAt('/profile/help/chat');
    const messages = await log();
    const reply = (await within(messages).findByText('How can we help?', { exact: false })).closest('.bubble');
    expect(reply).toHaveTextContent('MISK support: How can we help?');
    expect(reply).not.toHaveClass('me');
    expect(within(messages).getByText('Hello', { exact: false }).closest('.bubble')).toHaveClass('me');
    await waitFor(() => expect(state.readUpTo).toBe('8'));
  });

  it('never marks a reply read that came in before a message just sent and is not shown yet', async () => {
    const { api, state } = chatApi([message('7', 'customer', 'Hello')]);
    renderAt('/profile/help/chat');
    await log();
    // The team answers (8) while the customer writes on (51); the app sends without knowing.
    const sent = message('51', 'customer', 'Anyone?');
    api.on('POST /support/messages', () => {
      state.messages = [...state.messages, message('8', 'team', 'We are here'), sent];
      return { status: 201, body: { message: sent } };
    });
    await user().type(await field(), 'Anyone?{Enter}');
    expect(await screen.findByText('We are here', { exact: false })).toBeInTheDocument();
    const bubbles = within(await log()).getAllByText(/Hello|We are here|Anyone\?/);
    expect(bubbles.map((b) => b.textContent)).toEqual([
      expect.stringContaining('Hello'),
      expect.stringContaining('We are here'),
      expect.stringContaining('Anyone?'),
    ]);
    await waitFor(() => expect(state.readUpTo).toBe('51'));
  });

  it('keeps the text and shows why when sending fails', async () => {
    const { api } = chatApi();
    api.on('POST /support/messages', { status: 429, body: { error: 'support_limited' } });
    renderAt('/profile/help/chat');
    const input = await field();
    await user().type(input, 'Please keep this');
    await user().click(sendButton());
    expect(await screen.findByText('You sent many messages in a short time. Please wait 15 minutes and try again.')).toBeInTheDocument();
    expect(input).toHaveValue('Please keep this');
    expect(sendButton()).toBeEnabled();
  });

  it('shows a reply that arrives while it is open, and earlier messages on demand', async () => {
    const { state } = chatApi([message('7', 'customer', 'Hello')]);
    state.hasMore = true;
    renderAt('/profile/help/chat');
    await log();
    state.messages = [...state.messages, message('9', 'team', 'A new reply')];
    // The page listens once its effects have run.
    await act(() => Promise.resolve());
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(await screen.findByText('A new reply', { exact: false })).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Show earlier messages' }));
    expect(await screen.findByText('An earlier message', { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument();
  });

  it('says when it cannot be loaded, and tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = chatApi();
    api.on('GET /support/messages', { status: 500, body: { error: 'internal_error' } });
    renderAt('/profile/help/chat');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    api.on('GET /support/messages', { body: { messages: [], hasMore: false, readUpTo: '0' } });
    await user().click(retry);
    expect(await screen.findByText('No messages yet. How can we help?')).toBeInTheDocument();
  });

  it('is open to pros booking for themselves, with a reply leading there from their messages', async () => {
    const { api } = chatApi([message('8', 'team', 'How can we help?')], users.pro);
    api.on('GET /inbox', {
      body: {
        messages: [
          {
            id: 'n1',
            kind: 'support_reply',
            body: 'MISK: our support team replied: How can we help?',
            link: '/profile/help/chat',
            read: true,
            createdAt: '2026-11-30T13:05:00.000Z',
          },
        ],
        unread: 0,
      },
    });
    renderAt('/pro/messages');
    await user().click(await screen.findByRole('link', { name: 'Our support team replied: How can we help?' }));
    expect(await log()).toBeInTheDocument();
  });
});
