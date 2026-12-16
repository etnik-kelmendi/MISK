import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ActivityEntry, NotificationSettings, PlatformSettings, TeamMember, Zone } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';

vi.mock('./settings/ZoneMapView', () => import('../../test/zoneMapMock'));

const user = () => userEvent.setup();

const settings: PlatformSettings = {
  serviceFeeCents: 290,
  commissionPct: 18,
  proSharePct: 82,
  payoutInterval: 'weekly',
  nextPayoutOn: '2026-11-13',
  freeCancelHours: 24,
  chargeDelayHours: 24,
  noShowFeeCents: 1500,
  waitingCapMinutes: 30,
  bookingHorizonDays: 60,
  referralCreditCents: 1000,
  vatRateBp: 1900,
  invoiceIssuerName: null,
  invoiceIssuerAddress: null,
  vatNumber: null,
};

function adminApi() {
  const api = fakeApi(users.admin);
  api.on('GET /admin/badges', { body: { applications: 0 } });
  api.on('GET /admin/settings', { body: { settings } });
  return api;
}

describe('settings: fees and payments', () => {
  it('saves the call-out fee and the most paid waiting at a locked door (D94)', async () => {
    const api = adminApi();
    api.on('PATCH /admin/settings', ({ body }) => ({ body: { settings: { ...settings, ...(body as object) } } }));
    renderAt('/admin/settings');
    const fee = await screen.findByLabelText('Call-out fee (customer not home)');
    expect(fee).toHaveValue('15.00');
    await user().clear(fee);
    await user().type(fee, '20');
    fireEvent.blur(fee);
    await waitFor(() => expect(api.bodies['PATCH /admin/settings']).toEqual({ noShowFeeCents: 2000 }));

    const cap = screen.getByLabelText('Paid waiting at a locked door, at most');
    await user().clear(cap);
    await user().type(cap, '500');
    fireEvent.blur(cap);
    expect(await screen.findByText('Enter whole minutes from 0 to 120.')).toBeInTheDocument();
    await user().clear(cap);
    await user().type(cap, '20');
    fireEvent.blur(cap);
    await waitFor(() => expect(api.bodies['PATCH /admin/settings']).toEqual({ waitingCapMinutes: 20 }));
  });

  it('saves the invite-a-friend credit, from €0 (off) to €50 (D140)', async () => {
    const api = adminApi();
    api.on('PATCH /admin/settings', ({ body }) => ({ body: { settings: { ...settings, ...(body as object) } } }));
    renderAt('/admin/settings');
    const credit = await screen.findByLabelText('Invite friends: credit for each side');
    expect(credit).toHaveValue('10.00');
    expect(credit).toHaveAccessibleDescription(/€0 turns invitations off/);
    await user().clear(credit);
    await user().type(credit, '50.01');
    fireEvent.blur(credit);
    expect(await screen.findByText('Enter an amount from €0 to €50, e.g. 10.00.')).toBeInTheDocument();
    expect(api.calls).not.toContain('PATCH /admin/settings');
    await user().clear(credit);
    await user().type(credit, '15{Enter}');
    await waitFor(() => expect(api.bodies['PATCH /admin/settings']).toEqual({ referralCreditCents: 1500 }));
    await waitFor(() => expect(screen.getByLabelText('Invite friends: credit for each side')).toHaveValue('15.00'));
  });

  it('saves how far ahead customers can book, from 7 to 180 days (D101)', async () => {
    const api = adminApi();
    api.on('PATCH /admin/settings', ({ body }) => ({ body: { settings: { ...settings, ...(body as object) } } }));
    renderAt('/admin/settings');
    const horizon = await screen.findByLabelText('How far ahead customers can book');
    expect(horizon).toHaveValue('60');
    expect(horizon).toHaveAccessibleDescription(/from today up to this many days ahead/);
    for (const wrong of ['6', '181', 'soon']) {
      await user().clear(horizon);
      await user().type(horizon, wrong);
      fireEvent.blur(horizon);
      expect(await screen.findByText('Enter whole days from 7 to 180.')).toBeInTheDocument();
    }
    expect(api.calls).not.toContain('PATCH /admin/settings');
    await user().clear(horizon);
    await user().type(horizon, '90{Enter}');
    await waitFor(() => expect(api.bodies['PATCH /admin/settings']).toEqual({ bookingHorizonDays: 90 }));
    expect(await screen.findByDisplayValue('90')).toBeInTheDocument();
    expect(screen.queryByText('Enter whole days from 7 to 180.')).not.toBeInTheDocument();
  });

  it('saves the service fee when the field is left and says all changes are saved', async () => {
    const api = adminApi();
    api.on('PATCH /admin/settings', ({ body }) => ({ body: { settings: { ...settings, ...(body as object) } } }));
    renderAt('/admin/settings');
    const fee = await screen.findByLabelText('Customer service fee');
    expect(screen.getByText('All changes saved', { exact: false })).toBeInTheDocument();
    await user().clear(fee);
    await user().type(fee, '3,50');
    fireEvent.blur(fee);
    await waitFor(() => expect(api.bodies['PATCH /admin/settings']).toEqual({ serviceFeeCents: 350 }));
    expect(await screen.findByText('All changes saved', { exact: false })).toBeInTheDocument();
    // The field starts afresh with the saved price.
    const saved = await screen.findByDisplayValue('3.50');
    await user().clear(saved);
    await user().type(saved, 'lots{Enter}');
    expect(await screen.findByText(/Enter an amount from €0 to €100/)).toBeInTheDocument();
  });

  it('shows the MISK and pro share on the commission slider and saves it', async () => {
    const api = adminApi();
    api.on('PATCH /admin/settings', ({ body }) => ({
      body: { settings: { ...settings, commissionPct: 25, proSharePct: 75, ...(body as object) } },
    }));
    renderAt('/admin/settings');
    const slider = await screen.findByRole('slider', { name: 'MISK commission: 18%' });
    expect(slider).toHaveAttribute('min', '10');
    expect(slider).toHaveAttribute('max', '30');
    expect(slider).toHaveAttribute('aria-valuetext', 'MISK 18% · Pro 82%');
    expect(screen.getByText('Pro 82%')).toBeInTheDocument();
    expect(screen.getByText('Pro 82% · MISK 18%', { selector: '.badge' })).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: '25' } });
    expect(screen.getByText('Pro 75%')).toBeInTheDocument();
    // The cancellation and tip splits follow the slider straight away.
    expect(screen.getByText('Pro 75% · MISK 25%', { selector: '.badge' })).toBeInTheDocument();
    expect(screen.getByText(/the pro earns €34.12 and MISK keeps €11.38/)).toBeInTheDocument();
    await waitFor(() => expect(api.bodies['PATCH /admin/settings']).toEqual({ commissionPct: 25 }));
  });

  it('chooses how often pros are paid and explains charging, cancellations and tips', async () => {
    const api = adminApi();
    api.on('PATCH /admin/settings', { body: { settings: { ...settings, payoutInterval: 'biweekly', nextPayoutOn: '2026-11-20' } } });
    renderAt('/admin/settings');
    await user().click(await screen.findByRole('radio', { name: /Every 2 weeks/ }));
    expect(api.bodies['PATCH /admin/settings']).toEqual({ payoutInterval: 'biweekly' });
    expect(await screen.findByText(/Next payout: 20 Nov 2026/)).toBeInTheDocument();
    const flow = screen.getByRole('list', { name: 'When customers are charged' });
    expect(
      within(flow)
        .getAllByRole('listitem')
        .map((step) => step.querySelector('b')?.textContent),
    ).toEqual(['Job marked done', '24 hours to review', 'Payment goes through']);
    expect(screen.getByText(/the payment is put on hold/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bookings → Needs action' })).toHaveAttribute('href', '/admin/bookings?tab=needs_action');
    expect(screen.getByText(/Up to 24 hours before the visit. After that the customer pays the full price/)).toBeInTheDocument();
    expect(screen.getByText(/Paid to the bank account the pro added in the app/)).toBeInTheDocument();
    expect(screen.getByText(/of a €5 tip the pro gets €4.10 and MISK €0.90/)).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Plans' })).toHaveAttribute('href', '/admin/plans');
  });
});

describe('settings: service area', () => {
  const zones: Zone[] = [
    { code: '10115', name: 'Mitte', lat: 52.53, lng: 13.38, live: true, pros: 4, bookingsPerWeek: 12.5, waiting: 0 },
    { code: '10178', name: 'Alexanderplatz', lat: 52.52, lng: 13.41, live: false, pros: 2, bookingsPerWeek: 0, waiting: 7 },
  ];

  it('draws live zones green and waitlist zones yellow, with their numbers', async () => {
    const api = adminApi();
    api.on('GET /admin/zones', { body: { zones, elsewhere: [{ postcode: '99999', waiting: 3 }] } });
    renderAt('/admin/settings/area');
    expect(await screen.findByRole('region', { name: /Map of service zones/ })).toBeInTheDocument();
    expect(screen.getByTestId('marker-10115')).toHaveAttribute('data-live', 'true');
    expect(screen.getByTestId('marker-10178')).toHaveAttribute('data-live', 'false');
    expect(screen.getByText('4 pros · 12.5 bookings a week')).toBeInTheDocument();
    expect(screen.getByText('7 waiting · 2 pros nearby')).toBeInTheDocument();
    expect(screen.getByText('99999: 3 waiting')).toBeInTheDocument();
  });

  it('goes live and tells how many were notified; pausing asks first', async () => {
    const api = adminApi();
    api.on('GET /admin/zones', { body: { zones, elsewhere: [] } });
    api.on('POST /admin/zones/10178/go-live', { body: { notified: 7 } });
    api.on('POST /admin/zones/10115/pause', { body: { paused: true } });
    renderAt('/admin/settings/area');
    await user().click(await screen.findByRole('button', { name: 'Go live in 10178' }));
    expect(await screen.findByText('10178 is live. 7 people waiting were told.')).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Pause 10115' }));
    expect(api.calls).not.toContain('POST /admin/zones/10115/pause');
    await user().click(screen.getByRole('button', { name: 'Pause zone' }));
    expect(await screen.findByText(/10115 is paused/)).toBeInTheDocument();
  });

  it('says under the field what is wrong when latitude and longitude are the same, and sends nothing', async () => {
    const api = adminApi();
    api.on('GET /admin/zones', { body: { zones, elsewhere: [] } });
    renderAt('/admin/settings/area');
    await user().type(await screen.findByLabelText('Postcode'), '10179');
    await user().type(screen.getByLabelText('Area name'), 'Mitte East');
    await user().type(screen.getByLabelText('Latitude'), '52.5115');
    await user().type(screen.getByLabelText('Longitude'), '52.5115');
    await user().click(screen.getByRole('button', { name: 'Add zone' }));

    const longitude = screen.getByLabelText('Longitude');
    expect(longitude).toHaveAttribute('aria-invalid', 'true');
    expect(longitude).toHaveAccessibleDescription('Longitude cannot be the same as latitude. Copy both numbers from the map again.');
    expect(longitude).toHaveFocus();
    expect(screen.getByLabelText('Latitude')).toHaveAttribute('aria-invalid', 'false');
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });

  it('no longer blocks a point far from the other zones (D84)', async () => {
    const api = adminApi();
    api.on('GET /admin/zones', { body: { zones, elsewhere: [] } });
    api.on('PUT /admin/zones/10179', ({ body }) => ({
      body: { zone: { code: '10179', ...(body as object), live: false, pros: 0, bookingsPerWeek: 0, waiting: 0 } },
    }));
    renderAt('/admin/settings/area');
    await user().type(await screen.findByLabelText('Postcode'), '10179');
    await user().type(screen.getByLabelText('Area name'), 'Far away');
    await user().type(screen.getByLabelText('Latitude'), '13.4167');
    await user().type(screen.getByLabelText('Longitude'), '52.5115');
    await user().click(screen.getByRole('button', { name: 'Add zone' }));
    expect(await screen.findByText('Zone 10179 added to the waitlist.')).toBeInTheDocument();
    expect(screen.queryByText(/km from your nearest zone/)).not.toBeInTheDocument();
    expect(api.bodies['PUT /admin/zones/10179']).toEqual({ name: 'Far away', lat: 13.4167, lng: 52.5115 });
  });

  it('fills both fields from coordinates pasted from a map, then saves the zone', async () => {
    const api = adminApi();
    api.on('GET /admin/zones', { body: { zones, elsewhere: [] } });
    api.on('PUT /admin/zones/10179', ({ body }) => ({
      body: { zone: { code: '10179', ...(body as object), live: false, pros: 0, bookingsPerWeek: 0, waiting: 0 } },
    }));
    renderAt('/admin/settings/area');
    await user().type(await screen.findByLabelText('Postcode'), '10179');
    await user().type(screen.getByLabelText('Area name'), 'Mitte East');
    await user().click(screen.getByLabelText('Latitude'));
    await user().paste('52.5115, 13.4167');
    expect(screen.getByLabelText('Latitude')).toHaveValue('52.5115');
    expect(screen.getByLabelText('Longitude')).toHaveValue('13.4167');
    await user().click(screen.getByRole('button', { name: 'Add zone' }));
    expect(await screen.findByText('Zone 10179 added to the waitlist.')).toBeInTheDocument();
    expect(api.bodies['PUT /admin/zones/10179']).toEqual({ name: 'Mitte East', lat: 52.5115, lng: 13.4167 });
  });

  it('adds a zone outside Germany, far from the other zones, with its postcode tidied', async () => {
    const api = adminApi();
    api.on('GET /admin/zones', { body: { zones: [], elsewhere: [] } });
    api.on('PUT /admin/zones/SW1A%201AA', ({ body }) => ({
      body: { zone: { code: 'SW1A 1AA', ...(body as object), live: false, pros: 0, bookingsPerWeek: 0, waiting: 0 } },
    }));
    renderAt('/admin/settings/area');
    await user().type(await screen.findByLabelText('Postcode'), ' sw1a  1aa');
    await user().type(screen.getByLabelText('Area name'), 'Westminster');
    await user().type(screen.getByLabelText('Latitude'), '51.501');
    await user().type(screen.getByLabelText('Longitude'), '-0.1419');
    await user().click(screen.getByRole('button', { name: 'Add zone' }));
    expect(await screen.findByText('Zone SW1A 1AA added to the waitlist.')).toBeInTheDocument();
    expect(api.bodies['PUT /admin/zones/SW1A%201AA']).toEqual({ name: 'Westminster', lat: 51.501, lng: -0.1419 });
  });
});

describe('settings: notifications', () => {
  const data: NotificationSettings = {
    messages: [
      { kind: 'booking_confirmed', audience: 'customer', push: true, sms: true, email: true },
      { kind: 'booking_reminder', audience: 'customer', push: true, sms: true, email: false },
      { kind: 'pro_on_the_way', audience: 'customer', push: true, sms: true, email: false },
      { kind: 'extra_requested', audience: 'customer', push: true, sms: true, email: false },
      { kind: 'job_completed', audience: 'customer', push: true, sms: true, email: true },
      { kind: 'rating_request', audience: 'customer', push: true, sms: true, email: true },
      { kind: 'job_offer', audience: 'pro', push: true, sms: true, email: false },
      { kind: 'payout_sent', audience: 'pro', push: true, sms: true, email: true },
    ],
    ready: { push: true, sms: true, email: true },
    me: { phone: null, email: 'me@misk.app', push: false },
  };

  it('lists the eight messages with who receives them and a checkbox per channel', async () => {
    const api = adminApi();
    api.on('GET /admin/notifications', { body: data });
    api.on('GET /push/key', { body: { publicKey: null } });
    api.on('PATCH /admin/notifications/job_offer', {
      body: { ...data, messages: data.messages.map((m) => (m.kind === 'job_offer' ? { ...m, email: true } : m)) },
    });
    renderAt('/admin/settings/notifications');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]?.textContent)).toEqual([
      'Booking confirmed',
      'Reminder the evening before',
      'Pro is on the way',
      'Extra work needs approval',
      'Job done with photos',
      'Ask for a rating',
      'New job offer',
      'Payout sent',
    ]);
    expect(rows[6]).toHaveTextContent('Pro');
    expect(rows[0]).toHaveTextContent('Customer');
    const email = screen.getByRole('checkbox', { name: 'Email for New job offer' });
    expect(email).not.toBeChecked();
    await user().click(email);
    expect(api.bodies['PATCH /admin/notifications/job_offer']).toEqual({ email: true });
    expect(await screen.findByRole('checkbox', { name: 'Email for New job offer' })).toBeChecked();
  });

  it('sends a test to the admin and says what is missing', async () => {
    const api = adminApi();
    api.on('GET /admin/notifications', { body: data });
    api.on('GET /push/key', { body: { publicKey: null } });
    api.on('POST /admin/notifications/booking_confirmed/test', {
      body: { sent: { sms: false, email: true, push: 0 }, missing: ['phone', 'push'] },
    });
    api.on('PATCH /admin/me/phone', { body: { phone: '+4915123456789' } });
    renderAt('/admin/settings/notifications');
    await user().click(await screen.findByRole('button', { name: 'Send me a test of Booking confirmed' }));
    expect(await screen.findByText(/Test sent: email\. Add your phone number below for SMS tests\./)).toBeInTheDocument();
    const phone = screen.getByLabelText('Your phone for test messages');
    await user().type(phone, '+49 151 23456789');
    fireEvent.blur(phone);
    await waitFor(() => expect(api.bodies['PATCH /admin/me/phone']).toEqual({ phone: '+49 151 23456789' }));
  });

  const queued = { id: 'n-1', to: 'tester@example.com', status: 'queued', done: false, error: null };

  it('sends the chosen message as a test email to a typed address and follows it until it is sent', async () => {
    const api = adminApi();
    api.on('GET /admin/notifications', { body: data });
    api.on('GET /push/key', { body: { publicKey: null } });
    api.on('POST /admin/notifications/job_offer/test-email', { status: 202, body: { email: queued } });
    api.on('GET /admin/notifications/test-email/n-1', { body: { email: { ...queued, status: 'sent', done: true } } });
    renderAt('/admin/settings/notifications');
    await user().selectOptions(await screen.findByRole('combobox', { name: 'Message to test' }), 'New job offer');
    const field = screen.getByLabelText('Email address for the test');
    const send = screen.getByRole('button', { name: 'Send test email of New job offer' });

    // Checked before anything is sent.
    await user().click(send);
    expect(screen.getByText('Enter the email address to send the test to.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();
    await user().type(field, 'tester@example');
    await user().click(send);
    expect(screen.getByText('Enter a valid email address, for example name@example.com.')).toBeInTheDocument();
    expect(api.calls).not.toContain('POST /admin/notifications/job_offer/test-email');

    await user().type(field, '.com');
    await user().click(send);
    expect(api.bodies['POST /admin/notifications/job_offer/test-email']).toEqual({ email: 'tester@example.com' });
    expect(await screen.findByText(/Test email queued to tester@example.com/)).toBeInTheDocument();
    // The page asks again on its own and then says it went out.
    expect(
      await screen.findByText(/Test email sent to tester@example.com\. Check the inbox and the spam folder/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('says honestly when the test email could not be sent', async () => {
    const api = adminApi();
    api.on('GET /admin/notifications', { body: data });
    api.on('GET /push/key', { body: { publicKey: null } });
    api.on('POST /admin/notifications/booking_confirmed/test-email', {
      status: 202,
      body: { email: { ...queued, status: 'failed', done: true, error: '550 mailbox unavailable' } },
    });
    renderAt('/admin/settings/notifications');
    await user().type(await screen.findByLabelText('Email address for the test'), 'tester@example.com');
    await user().click(screen.getByRole('button', { name: 'Send test email of Booking confirmed' }));
    expect(await screen.findByText('The test email to tester@example.com could not be sent: 550 mailbox unavailable')).toBeInTheDocument();
  });

  it('shows the server’s answer when the address is refused or too many tests were sent', async () => {
    const api = adminApi();
    api.on('GET /admin/notifications', { body: data });
    api.on('GET /push/key', { body: { publicKey: null } });
    api.on('POST /admin/notifications/booking_confirmed/test-email', { status: 429, body: { error: 'too_many_attempts' } });
    renderAt('/admin/settings/notifications');
    await user().type(await screen.findByLabelText('Email address for the test'), 'tester@example.com');
    await user().click(screen.getByRole('button', { name: 'Send test email of Booking confirmed' }));
    expect(await screen.findByText(/Too many tries/)).toBeInTheDocument();
  });
});

describe('settings: team and access', () => {
  const member = (overrides: Partial<TeamMember>): TeamMember => ({
    id: 'u-admin',
    username: 'admin',
    email: 'admin@misk.app',
    firstName: 'Elion',
    lastName: 'Thaqi',
    role: 'admin',
    createdAt: '2026-11-01T00:00:00.000Z',
    invitedAt: null,
    disabled: false,
    pending: false,
    lastActive: '2026-11-09T09:00:00.000Z',
    ...overrides,
  });
  const access = {
    admin: [],
    operations: ['overview', 'bookings', 'providers', 'plans', 'catalogue', 'zones', 'notifications'],
    support: ['overview', 'bookings', 'providers'],
    finance: ['overview', 'bookings', 'fees'],
  };
  const activity: ActivityEntry[] = [
    {
      id: 'settings-2',
      area: 'fees',
      action: 'commission',
      details: { from: 18, to: 20 },
      createdAt: '2026-11-09T10:00:00.000Z',
      subject: null,
      adminName: 'admin@misk.app',
      adminFullName: 'Elion Thaqi',
    },
    {
      id: 'catalogue-1',
      area: 'catalogue',
      action: 'price_changed',
      details: { from: 3500, to: 3900 },
      createdAt: '2026-11-09T09:00:00.000Z',
      subject: 'Lawn mowing',
      adminName: 'sam@misk.app',
      adminFullName: 'Sam',
    },
  ];

  function teamApi() {
    const api = adminApi();
    api.on('GET /admin/team', { body: { admins: [] } });
    api.on('GET /admin/team/members', {
      body: {
        members: [
          member({}),
          member({
            id: 'u-sam',
            username: 'sam@misk.app',
            email: 'sam@misk.app',
            firstName: 'Sam',
            lastName: null,
            role: 'support',
            lastActive: null,
          }),
        ],
        access,
      },
    });
    api.on('GET /admin/activity', { body: { activity } });
    return api;
  }

  it('shows name, role, access and last active, and changes a role', async () => {
    const api = teamApi();
    api.on('PATCH /admin/team/u-sam/role', { body: { member: member({ id: 'u-sam', role: 'finance' }) } });
    renderAt('/admin/settings/team');
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent)
        .slice(0, 4),
    ).toEqual(['Name', 'Role', 'Can access', 'Last active']);
    const sam = within(table).getByText('Sam').closest('tr') as HTMLElement;
    expect(sam).toHaveTextContent('Overview, Bookings, Providers');
    expect(sam).toHaveTextContent('Never');
    const role = within(sam).getByRole('combobox', { name: 'Role of Sam' });
    expect([...(role as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Admin', 'Operations', 'Support', 'Finance']);
    await user().selectOptions(role, 'Finance');
    expect(api.bodies['PATCH /admin/team/u-sam/role']).toEqual({ role: 'finance' });
  });

  it('shows the Setup checklist as set or not set, and warns when issue alerts cannot be emailed (D98)', async () => {
    const api = teamApi();
    api.on('GET /admin/team/setup', {
      body: {
        checklist: [
          { key: 'support_email', set: false },
          { key: 'support_phone', set: true },
          { key: 'email_sender', set: true },
          { key: 'sms_sender', set: false },
          { key: 'push', set: true },
          { key: 'stripe_webhook', set: true },
        ],
        issueAlertsEmailable: false,
      },
    });
    renderAt('/admin/settings/team');
    const card = await screen.findByRole('region', { name: 'Setup checklist' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Issue alerts from pros can't be emailed: add an email to a team member or set SUPPORT_EMAIL.",
    );
    const rows = within(card).getAllByRole('listitem');
    const row = (label: string) => rows.find((r) => r.textContent?.startsWith(label)) as HTMLElement;
    expect(row('Support email (SUPPORT_EMAIL)')).toHaveTextContent('Not set');
    expect(row('Support email (SUPPORT_EMAIL)')).toHaveTextContent('The "Email us" contact buttons are hidden');
    expect(row('Support phone (SUPPORT_PHONE)')).toHaveTextContent(/Set$/);
    expect(row('Support phone (SUPPORT_PHONE)')).not.toHaveTextContent('hidden');
    expect(row('SMS sender (Twilio settings)')).toHaveTextContent('Not set');
    // The control panel's own build: no privacy address and the free map tiles in tests.
    expect(row('Privacy Policy address (VITE_PRIVACY_URL)')).toHaveTextContent('Coming soon');
    expect(row('Map tiles (VITE_MAP_TILE_URL)')).toHaveTextContent('OpenStreetMap tiles, which are for testing only');
    expect(rows).toHaveLength(8);
  });

  it('shows no warning when issue alerts can be emailed, and leaves the page as it is when the checklist cannot load', async () => {
    const api = teamApi();
    api.on('GET /admin/team/setup', { body: { checklist: [{ key: 'support_email', set: true }], issueAlertsEmailable: true } });
    const { unmount } = renderAt('/admin/settings/team');
    expect(await screen.findByRole('region', { name: 'Setup checklist' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    unmount();

    api.on('GET /admin/team/setup', { status: 500, body: { error: 'internal' } });
    renderAt('/admin/settings/team');
    expect(await screen.findByRole('table')).toBeInTheDocument();
    await waitFor(() => expect(api.calls).toContain('GET /admin/team/setup'));
    expect(screen.queryByRole('region', { name: 'Setup checklist' })).not.toBeInTheDocument();
  });

  it('creates a shareable invitation link for a role, copies it, and lists it until it is used or withdrawn', async () => {
    const api = teamApi();
    const open = {
      id: 'inv-1',
      role: 'operations',
      createdAt: '2026-11-12T10:00:00.000Z',
      expiresAt: '2026-11-19T10:00:00.000Z',
      createdBy: 'Elion Thaqi',
    };
    let invites: (typeof open)[] = [];
    api.on('GET /admin/team/invites', () => ({ body: { invites } }));
    api.on('POST /admin/team/invites', () => {
      invites = [open];
      return {
        status: 201,
        body: { invite: open, link: 'http://localhost:5174/admin/join#token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' },
      };
    });
    api.on('DELETE /admin/team/invites/inv-1', () => {
      invites = [];
      return { status: 204 };
    });
    renderAt('/admin/settings/team');
    await user().click(await screen.findByRole('button', { name: 'Invite teammate' }));
    const form = screen.getByRole('form', { name: 'Invite a teammate' });
    expect(within(form).queryByLabelText(/email/i)).not.toBeInTheDocument();
    await user().selectOptions(within(form).getByLabelText('Role'), 'Operations');
    await user().click(within(form).getByRole('button', { name: 'Create invitation link' }));
    expect(api.bodies['POST /admin/team/invites']).toEqual({ role: 'operations' });

    const link = await screen.findByRole('textbox', { name: 'Invitation link' });
    expect(link).toHaveValue('http://localhost:5174/admin/join#token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG');
    expect(screen.getByText(/works once, for 7 days/)).toBeInTheDocument();
    // user-event gives the page a clipboard to write to; read back what was copied.
    const clipboardUser = user();
    await clipboardUser.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe('http://localhost:5174/admin/join#token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG');
    expect(await screen.findByText(/Link copied/)).toBeInTheDocument();

    const list = await screen.findByRole('region', { name: 'Open invitation links' });
    expect(list).toHaveTextContent('Operations · created by Elion Thaqi');
    await user().click(within(list).getByRole('button', { name: 'Withdraw the Operations invitation link' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Open invitation links' })).not.toBeInTheDocument());
    expect(api.calls).toContain('DELETE /admin/team/invites/inv-1');
  });

  /** The activity log starts closed; its whole header is a button that opens it. */
  async function openLog() {
    const log = await screen.findByRole('region', { name: 'Activity log' });
    await user().click(within(log).getByRole('button', { name: /Activity log/ }));
    return log;
  }

  it('keeps the activity log closed until its header is clicked, loads it once, and closes it again', async () => {
    const api = teamApi();
    renderAt('/admin/settings/team');
    const log = await screen.findByRole('region', { name: 'Activity log' });
    const toggle = within(log).getByRole('button', { name: /Activity log/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).not.toHaveAttribute('aria-controls');
    expect(within(log).queryByRole('listitem')).not.toBeInTheDocument();
    expect(api.calls).not.toContain('GET /admin/activity');

    await user().click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-controls', 'activity-body');
    expect(await within(log).findAllByRole('listitem')).toHaveLength(2);
    expect(window.localStorage.getItem('misk.admin.team.activityOpen')).toBe('open');

    // The keyboard works too, and closing keeps what was loaded.
    toggle.focus();
    await user().keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(log).queryByRole('listitem')).not.toBeInTheDocument();
    await user().keyboard(' ');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(log).getAllByRole('listitem')).toHaveLength(2);
    expect(api.calls.filter((c) => c === 'GET /admin/activity')).toHaveLength(1);
    window.localStorage.removeItem('misk.admin.team.activityOpen');
  });

  it('remembers in this browser that the activity log was left open', async () => {
    window.localStorage.setItem('misk.admin.team.activityOpen', 'open');
    teamApi();
    renderAt('/admin/settings/team');
    const log = await screen.findByRole('region', { name: 'Activity log' });
    expect(within(log).getByRole('button', { name: /Activity log/ })).toHaveAttribute('aria-expanded', 'true');
    expect(await within(log).findAllByRole('listitem')).toHaveLength(2);
    window.localStorage.removeItem('misk.admin.team.activityOpen');
  });

  it('names a refunded gift card with its amount and trade (D142)', async () => {
    const api = teamApi();
    api.on('GET /admin/activity', {
      body: {
        activity: [
          {
            id: 'settings-9',
            area: 'fees',
            action: 'gift_card_refunded',
            details: { code: 'GIFT-MUMS-K7QP', amount: 5000, trade: 'Cleaning' },
            createdAt: '2026-12-08T10:00:00.000Z',
            subject: null,
            adminName: 'fiona@misk.app',
            adminFullName: 'Fiona Weiss',
          },
        ],
      },
    });
    renderAt('/admin/settings/team');
    const log = await openLog();
    const [item] = await within(log).findAllByRole('listitem');
    expect(item).toHaveTextContent('Fiona Weiss: Refunded gift card GIFT-MUMS-K7QP for €50 (Cleaning)');
  });

  it('shows who did what and when, newest first', async () => {
    teamApi();
    renderAt('/admin/settings/team');
    const log = await openLog();
    const items = await within(log).findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Changed the commission from 18% to 20%');
    expect(items[0]).toHaveTextContent('Elion Thaqi');
    expect(items[1]).toHaveTextContent('Lawn mowing: price changed');
    expect(items[1]).toHaveTextContent('Sam');
  });

  it('names the teammate in account changes', async () => {
    const api = teamApi();
    const line = (id: string, action: string, name: string): ActivityEntry => ({
      id,
      area: 'team',
      action,
      details: { name },
      createdAt: '2026-11-12T10:00:00.000Z',
      subject: null,
      adminName: 'admin@misk.app',
      adminFullName: 'Elion Thaqi',
    });
    api.on('GET /admin/activity', {
      body: {
        activity: [
          line('settings-6', 'request_declined', 'Arta Berisha'),
          line('settings-5', 'request_approved', 'Lina Hoxha'),
          line('settings-4', 'request_approved_by_link', 'Ina Krasniqi'),
          line('settings-3', 'account_created', 'drita'),
          line('settings-2', 'password_reset', 'drita'),
          line('settings-1', 'email_changed', 'drita@misk.app'),
          { ...line('settings-0', 'invite_signed_up', 'Nora Berisha'), details: { name: 'Nora Berisha', role: 'operations' } },
          { ...line('settings-a', 'invite_approved', 'Nora Berisha'), details: { name: 'Nora Berisha', role: 'support' } },
          { ...line('settings-b', 'invite_approved_by_link', 'Ina Krasniqi'), details: { name: 'Ina Krasniqi', role: 'finance' } },
          { ...line('settings-c', 'invite_declined', 'Dren Morina'), details: { name: 'Dren Morina', role: 'admin' } },
          {
            ...line('settings-d', 'test_email_sent', ''),
            area: 'notifications',
            details: { message: 'job_offer', email: 'tester@example.com' },
          },
        ],
      },
    });
    renderAt('/admin/settings/team');
    const log = await openLog();
    const items = await within(log).findAllByRole('listitem');
    [
      'Declined the account request from Arta Berisha',
      'Approved the account request from Lina Hoxha',
      'Approved the account request from Ina Krasniqi with the email link',
      'Created an admin account for drita',
      'Set a new password for drita',
      'Changed the email of drita@misk.app',
      'Nora Berisha signed up as Operations with an invitation link and is waiting for approval',
      'Approved Nora Berisha, who joined with an invitation link, as Support',
      'Approved Ina Krasniqi, who joined with an invitation link, as Finance with the email link',
      'Declined Dren Morina, who signed up as Admin with an invitation link',
      'Sent a test email of New job offer to tester@example.com',
    ].forEach((text, index) => expect(items[index]).toHaveTextContent(text));
  });

  it('opens the invite form right under its button, with the cursor in the role field', async () => {
    const api = teamApi();
    api.on('GET /admin/team/invites', { body: { invites: [] } });
    renderAt('/admin/settings/team');
    const button = await screen.findByRole('button', { name: 'Invite teammate' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user().click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const form = screen.getByRole('form', { name: 'Invite a teammate' });
    // Inside the Team panel, between its header and the table, not further down the page.
    const panel = screen.getByRole('region', { name: 'Team' });
    expect(panel).toContainElement(form);
    const table = within(panel).getByRole('table');
    expect(form.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(form).getByLabelText('Role')).toHaveFocus();

    await user().click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form', { name: 'Invite a teammate' })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('lists people waiting for approval, with the invited role chosen, and approves with the role picked', async () => {
    const api = teamApi();
    const nora = {
      id: 'u-nora',
      username: 'nora@example.com',
      email: 'nora@example.com',
      firstName: 'Nora',
      lastName: 'Berisha',
      pending: true,
      adminRole: 'operations' as const,
      invitedAt: '2026-11-19T10:00:00.000Z',
      createdAt: '2026-11-19T10:00:00.000Z',
      disabled: false,
    };
    api.on('GET /admin/team', { body: { admins: [nora] } });
    api.on('POST /admin/team/u-nora/approve', { body: { approved: true } });
    renderAt('/admin/settings/team');
    const requests = await screen.findByRole('region', { name: '1 account request' });
    expect(requests).toHaveTextContent('Nora Berisha');
    expect(requests).toHaveTextContent('Signed up with an invitation link');
    const role = within(requests).getByRole('combobox', { name: 'Role for Nora Berisha' });
    expect(role).toHaveValue('operations');
    await user().selectOptions(role, 'Support');
    await user().click(within(requests).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.bodies['POST /admin/team/u-nora/approve']).toEqual({ role: 'support' }));
    expect(await screen.findByText('nora@example.com can sign in now.')).toBeInTheDocument();
  });

  it('declines a person who signed up with an invitation link', async () => {
    const api = teamApi();
    api.on('GET /admin/team', {
      body: {
        admins: [
          {
            id: 'u-dren',
            username: 'dren@example.com',
            email: 'dren@example.com',
            firstName: 'Dren',
            lastName: 'Morina',
            pending: true,
            adminRole: 'admin',
            invitedAt: '2026-11-19T10:00:00.000Z',
            createdAt: '2026-11-19T10:00:00.000Z',
            disabled: false,
          },
        ],
      },
    });
    api.on('POST /admin/team/u-dren/decline', { status: 204 });
    renderAt('/admin/settings/team');
    const requests = await screen.findByRole('region', { name: '1 account request' });
    await user().click(within(requests).getByRole('button', { name: 'Decline' }));
    expect(await screen.findByText('Request from dren@example.com declined.')).toBeInTheDocument();
    expect(api.calls).toContain('POST /admin/team/u-dren/decline');
  });
});
