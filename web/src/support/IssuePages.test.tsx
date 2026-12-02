import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OwnIssue, SupportMessage } from '../api/types';
import { fakeApi, renderAt, users } from '../test/harness';

/** D126: the person's reported issues, each a conversation with MISK support, in the customer and the pro app. */

const user = () => userEvent.setup();

const OWN: OwnIssue = {
  id: 'c1',
  bookingId: 'b1',
  bookingNumber: 'B-1042',
  serviceName: 'Lawn mowing',
  startsAt: '2026-11-29T09:00:00.000Z',
  reporter: 'customer',
  open: false,
  lastMessageAt: '2026-11-30T13:30:00.000Z',
  unread: 1,
};

const THREAD: SupportMessage[] = [
  {
    id: '40',
    from: 'customer',
    body: 'The back corner was not mowed',
    createdAt: '2026-11-30T13:05:00.000Z',
    event: { type: 'report', reporter: 'customer' },
    attachments: [{ id: 'photo-1', mime: 'image/jpeg' }],
  },
  { id: '41', from: 'team', body: 'Sorry about that, we are on it.', createdAt: '2026-11-30T13:10:00.000Z', event: null, attachments: [] },
  {
    id: '42',
    from: 'system',
    body: 'Refunded €10.00.',
    createdAt: '2026-11-30T13:20:00.000Z',
    event: { type: 'refund', amountCents: 1000, full: false },
  },
  { id: '43', from: 'system', body: 'Issue marked as resolved.', createdAt: '2026-11-30T13:30:00.000Z', event: { type: 'resolved' } },
];

function issueApi(as = users.customer, issue: OwnIssue = OWN, messages: SupportMessage[] = THREAD) {
  const api = fakeApi(as);
  api.on('GET /support/issues', { body: { issues: [issue] } });
  api.on(`GET /support/issues/${issue.id}`, { body: { issue, messages, hasMore: false, readUpTo: '0' } });
  api.on(`POST /support/issues/${issue.id}/read`, { status: 204 });
  api.on(`POST /support/issues/${issue.id}/messages`, ({ body }) => ({
    status: 201,
    body: {
      message: {
        id: '50',
        from: 'customer',
        body: (body as { body: string }).body,
        createdAt: '2026-11-30T14:00:00.000Z',
        event: null,
        attachments: [],
      },
    },
  }));
  return api;
}

describe('the customer app', () => {
  it('lists reported problems under Reported issues, beside Conversations', async () => {
    issueApi();
    renderAt('/profile/help/issues');
    const tabs = await screen.findByRole('navigation', { name: 'Support sections' });
    expect(within(tabs).getByRole('link', { name: 'Conversations' })).toHaveAttribute('href', '/profile/help/chat');
    expect(within(tabs).getByRole('link', { name: 'Reported issues' })).toHaveClass('on');
    const list = await screen.findByRole('list', { name: 'Reported issues' });
    const row = within(list).getByRole('link');
    expect(row).toHaveAttribute('href', '/profile/help/issues/c1');
    expect(row).toHaveTextContent('B-1042 · Lawn mowing');
    expect(row).toHaveTextContent('Resolved');
    expect(within(row).getByText('1 unread message')).toBeInTheDocument();
  });

  it('keeps "Chat with us" under Conversations', async () => {
    fakeApi(users.customer);
    renderAt('/profile/help/chat');
    const tabs = await screen.findByRole('navigation', { name: 'Support sections' });
    expect(within(tabs).getByRole('link', { name: 'Conversations' })).toHaveClass('on');
    expect(within(tabs).getByRole('link', { name: 'Reported issues' })).toHaveAttribute('href', '/profile/help/issues');
  });

  it('opens a reported problem with the report and photos first, what MISK did, and answers in the same conversation', async () => {
    const api = issueApi();
    renderAt('/profile/help/issues/c1');
    const log = await screen.findByRole('log', { name: 'Conversation with MISK support' });
    expect(within(log).getByText('Reported a problem')).toBeInTheDocument();
    expect(within(log).getByText('The back corner was not mowed', { exact: false })).toBeInTheDocument();
    expect(within(log).getByRole('img').getAttribute('src')).toContain('/files/photo-1');
    expect(within(log).getByText('MISK refunded €10.')).toBeInTheDocument();
    expect(within(log).getByText('Issue marked as resolved.')).toBeInTheDocument();
    expect(within(log).getByText('This issue is resolved. You can still write to us if something is not right.')).toBeInTheDocument();
    expect(within(log).getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/bookings/b1');
    await waitFor(() => expect(api.bodies['POST /support/issues/c1/read']).toEqual({ upTo: '43' }));

    await user().type(screen.getByRole('textbox', { name: 'Message to MISK support' }), 'Still not right');
    await user().click(screen.getByRole('button', { name: 'Send' }));
    expect(api.bodies['POST /support/issues/c1/messages']).toEqual({ body: 'Still not right' });
    expect(await within(log).findByText('Still not right', { exact: false })).toBeInTheDocument();
    // No separate support chat is started.
    expect(api.calls).not.toContain('POST /support/messages');
  });

  it('links the booking to its conversation, and shows a refund and a revisit there', async () => {
    const api = fakeApi(users.customer);
    api.on('GET /bookings/b1', {
      body: {
        booking: {
          id: 'b1',
          number: 'B-1042',
          status: 'completed',
          serviceName: 'Lawn mowing',
          categoryId: 'cat-garden',
          categoryName: 'Gardening',
          size: 'M',
          address: '12 Linden Street',
          postcode: '10115',
          notes: '',
          startsAt: '2026-11-29T09:00:00.000Z',
          endsAt: '2026-11-29T10:00:00.000Z',
          createdAt: '2026-11-20T09:00:00.000Z',
          completedAt: '2026-11-29T10:00:00.000Z',
          events: [],
          photos: [],
          extras: [],
          rating: null,
          tasks: [],
          noShow: null,
          priceCents: 4550,
          packageDiscountCents: 0,
          feeCents: 290,
          extrasCents: 0,
          totalCents: 4840,
          paymentStatus: 'held',
          pro: null,
          canCancel: false,
          canRate: false,
          canReportProblem: false,
          lateCancelCents: null,
          lateCancel: false,
          services: [],
          canReschedule: false,
          tip: null,
          canTip: false,
          problemReportedAt: '2026-11-29T12:00:00.000Z',
          problemNote: 'The back corner was not mowed',
          problemResolvedAt: null,
          chargeAt: '2026-11-30T10:00:00.000Z',
          refundedCents: 1000,
          issueConversationId: 'c1',
          revisits: [{ startsAt: '2026-12-04T09:00:00.000Z' }],
        },
      },
    });
    renderAt('/bookings/b1');
    expect(await screen.findByRole('link', { name: /Open the conversation with MISK/ })).toHaveAttribute('href', '/profile/help/issues/c1');
    expect(screen.getByText(/Free revisit on .*You are not charged again\./)).toBeInTheDocument();
    expect(screen.getByText('Refunded by MISK').nextElementSibling).toHaveTextContent('−€10');
  });
});

describe('the pro app', () => {
  it('opens the issue the pro reported, with its reason, the booking in the pro app, and a reply', async () => {
    const reported: OwnIssue = { ...OWN, id: 'c2', bookingId: 'b2', reporter: 'pro', open: true, unread: 0 };
    const api = issueApi(users.pro, reported, [
      {
        id: '60',
        from: 'customer',
        body: null,
        createdAt: '2026-11-30T09:00:00.000Z',
        event: { type: 'report', reporter: 'pro', reason: 'bigger_job' },
      },
      {
        id: '61',
        from: 'system',
        body: 'Revisit arranged.',
        createdAt: '2026-11-30T09:30:00.000Z',
        event: { type: 'revisit', startsAt: '2026-12-04T09:00:00.000Z' },
      },
    ]);
    renderAt('/pro/profile/help/issues/c2');
    const log = await screen.findByRole('log', { name: 'Conversation with MISK support' });
    expect(within(log).getByText('Reported an issue: Job bigger than described')).toBeInTheDocument();
    expect(within(log).getByText(/A free revisit is arranged for/)).toBeInTheDocument();
    expect(within(log).getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/pro/jobs/b2');
    expect(within(log).getByText('Open')).toBeInTheDocument();
    await user().type(screen.getByRole('textbox', { name: 'Message to MISK support' }), 'Thanks');
    await user().click(screen.getByRole('button', { name: 'Send' }));
    expect(api.bodies['POST /support/issues/c2/messages']).toEqual({ body: 'Thanks' });
  });

  it('has the same two tabs, with "Chat with us" in the app', async () => {
    issueApi(users.pro, { ...OWN, reporter: 'pro' });
    renderAt('/pro/profile/help/issues');
    const tabs = await screen.findByRole('navigation', { name: 'Support sections' });
    expect(within(tabs).getByRole('link', { name: 'Conversations' })).toHaveAttribute('href', '/pro/profile/help/chat');
    expect(within(await screen.findByRole('list', { name: 'Reported issues' })).getByRole('link')).toHaveAttribute(
      'href',
      '/pro/profile/help/issues/c1',
    );
  });
});
