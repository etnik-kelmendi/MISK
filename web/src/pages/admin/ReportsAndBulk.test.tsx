import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminBookingListItem, BulkOutcome, Reports } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';
import { cohortPct, monthName } from './ReportsPage';
import { sameFilters } from './SavedViews';
import { parseVatRate } from './SettingsPage';

/** D145: revenue and cohort reports, bulk actions and saved views in the control panel; D146: invoice settings. */

const user = () => userEvent.setup();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const counts = { all: 2, needs_action: 2, live: 0, upcoming: 0, done: 0 };

function row(id: string, number: string, overrides: Partial<AdminBookingListItem> = {}): AdminBookingListItem {
  return {
    kind: 'booking',
    id,
    number,
    startsAt: '2026-11-09T09:00:00.000Z',
    endsAt: '2026-11-09T10:00:00.000Z',
    service: 'Lawn mowing',
    categoryId: 'cat-garden',
    trade: 'Gardening',
    customer: 'Sara',
    address: '12 Linden Street',
    postcode: '10115',
    pro: null,
    status: 'unassigned',
    valueCents: 4840,
    paymentStatus: 'held',
    problem: false,
    tab: 'needs_action',
    ...overrides,
  };
}

const report: Reports = {
  months: 3,
  from: null,
  to: null,
  since: '2026-09-09T10:00:00.000Z',
  until: '2026-12-09T10:00:00.000Z',
  timezone: 'Europe/Berlin',
  totals: { jobs: 3, grossCents: 17270, miskCents: 3002 },
  customers: { active: 3, repeat: 2, new: 2, repeatPct: 67 },
  areas: [
    { postcode: '10115', name: 'Mitte', jobs: 2, grossCents: 9980, miskCents: 2272 },
    { postcode: '14167', name: 'Zehlendorf', jobs: 1, grossCents: 7290, miskCents: 730 },
  ],
  services: [{ service: 'Lawn mowing', trade: 'Gardening', jobs: 2, grossCents: 6979, miskCents: 1239 }],
  cohorts: [
    { month: '2026-10', customers: 4, active: [4, 1, 0] },
    { month: '2026-11', customers: 0, active: [0, 0] },
    { month: '2026-12', customers: 2, active: [2] },
  ],
  newPros: {
    approved: 2,
    withFirstJob: 1,
    medianDays: 2,
    pros: [
      {
        id: 'p1',
        firstName: 'Quick',
        lastName: 'Q',
        approvedAt: '2026-11-19T10:00:00.000Z',
        firstJobAt: '2026-11-21T10:00:00.000Z',
        days: 2,
      },
      { id: 'p2', firstName: 'Idle', lastName: null, approvedAt: '2026-11-29T10:00:00.000Z', firstJobAt: null, days: null },
    ],
  },
};

describe('report helpers', () => {
  it('names months and works out cohort shares', () => {
    expect(monthName('2026-11')).toBe('Nov 2026');
    expect(cohortPct(1, 4)).toBe(25);
    expect(cohortPct(0, 0)).toBeNull();
  });

  it('compares saved filters without order or empty values, and reads VAT rates', () => {
    expect(sameFilters({ tab: 'live', q: '' }, { tab: 'live' })).toBe(true);
    expect(sameFilters({ tab: 'live', trade: 'x' }, { trade: 'x', tab: 'live' })).toBe(true);
    expect(sameFilters({ tab: 'live' }, { tab: 'done' })).toBe(false);
    expect(parseVatRate('19')).toBe(1900);
    expect(parseVatRate('8,1 %')).toBe(810);
    expect(parseVatRate('7.25')).toBe(725);
    expect(parseVatRate('0')).toBe(0);
    for (const bad of ['', '28', 'abc', '19.123', '-1']) expect(parseVatRate(bad)).toBeNull();
  });
});

describe('Reports (D145)', () => {
  it('is linked from the Overview and shows revenue, repeat customers, cohorts and new pros', async () => {
    const api = fakeApi(users.admin);
    api.on('GET /admin/overview/reports', ({ url }) => ({ body: { ...report, months: Number(url.searchParams.get('months')) } }));
    renderAt('/admin/reports');
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeInTheDocument();
    expect(await screen.findByText('67%')).toBeInTheDocument();
    expect(screen.getByText('2 of 3 customers had booked before')).toBeInTheDocument();
    expect(screen.getByText('2 days')).toBeInTheDocument();

    const areas = screen.getByRole('region', { name: 'Revenue per area' });
    expect(
      within(areas)
        .getAllByRole('row')
        .map((r) => r.textContent),
    ).toEqual(['AreaJobsRevenueMISK share', '10115 Mitte2€99.80€22.72', '14167 Zehlendorf1€72.90€7.30']);

    const cohorts = screen.getByRole('table', { name: /Customers by the month of their first job/ });
    const october = within(cohorts).getByRole('row', { name: /Oct 2026/ });
    expect(
      within(october)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['4', '100%', '25%', '0%']);
    expect(within(october).getByText('25%')).toHaveAttribute('title', 'Oct 2026, +1 months: 1 customer (25%)');
    // An empty cohort has no shares to show.
    expect(within(within(cohorts).getByRole('row', { name: /Nov 2026/ })).queryByText('%')).toBeNull();

    const pros = screen.getByRole('region', { name: 'Time to first job' });
    expect(within(pros).getByRole('link', { name: 'Quick Q' })).toHaveAttribute('href', '/admin/providers?open=p1');
    expect(within(pros).getByText('No job yet')).toBeInTheDocument();

    await user().click(screen.getByRole('button', { name: '12 months' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '12 months' })).toHaveAttribute('aria-pressed', 'true'));
  });
});

describe('Reports custom range (D149)', () => {
  function setUp() {
    const api = fakeApi(users.admin);
    api.on('GET /admin/overview/reports', ({ url }) => {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      return {
        body:
          from && to
            ? { ...report, months: null, from, to, since: '2026-10-31T23:00:00.000Z', until: '2025-12-15T23:00:00.000Z' }
            : { ...report, months: Number(url.searchParams.get('months')), from: null, to: null },
      };
    });
    return api;
  }
  const requests = () =>
    (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls
      .map(([input]) => new URL(input))
      .filter((url) => url.pathname === '/admin/overview/reports')
      .map((url) => url.search);

  it('applies two days: asks for the range, shows it and presses no preset', async () => {
    setUp();
    renderAt('/admin/reports');
    await screen.findByText('67%');
    await user().type(screen.getByLabelText('From'), '2025-11-01');
    await user().type(screen.getByLabelText('To'), '2025-12-15');
    await user().click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('1 Nov 2025 – 15 Dec 2025')).toBeInTheDocument();
    expect(requests().at(-1)).toBe('?from=2025-11-01&to=2025-12-15');
    for (const name of ['Last month', '3 months', '6 months', '12 months']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
    }
    expect(screen.getByLabelText('From')).toHaveValue('2025-11-01');
    expect(screen.getByLabelText('To')).toHaveAttribute('min', '2025-11-01');
  });

  it('reads the range from the address and goes back to months when a preset is chosen', async () => {
    setUp();
    renderAt('/admin/reports?from=2025-11-01&to=2025-12-15');
    expect(await screen.findByText('1 Nov 2025 – 15 Dec 2025')).toBeInTheDocument();
    expect(requests()).toEqual(['?from=2025-11-01&to=2025-12-15']);
    expect(screen.getByLabelText('From')).toHaveValue('2025-11-01');
    await user().click(screen.getByRole('button', { name: '6 months' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '6 months' })).toHaveAttribute('aria-pressed', 'true'));
    expect(requests().at(-1)).toBe('?months=6');
    expect(screen.getByLabelText('From')).toHaveValue('');
    expect(screen.queryByText('1 Nov 2025 – 15 Dec 2025')).toBeNull();
  });

  it('ignores a range in the address that is not real and uses the months', async () => {
    setUp();
    renderAt('/admin/reports?from=2025-12-15&to=2025-11-01');
    await screen.findByText('67%');
    expect(requests()).toEqual(['?months=3']);
  });

  it('says what is wrong with a range before asking the API', async () => {
    setUp();
    renderAt('/admin/reports');
    await screen.findByText('67%');
    const from = screen.getByLabelText('From');
    const to = screen.getByLabelText('To');
    await user().click(screen.getByRole('button', { name: 'Apply' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Pick both a first and a last day.');
    expect(from).toHaveAttribute('aria-invalid', 'true');
    expect(from).toHaveAttribute('aria-describedby', alert.id);
    expect(to).toHaveAttribute('aria-describedby', alert.id);

    await user().type(from, '2025-12-15');
    await user().type(to, '2025-11-01');
    await user().click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The first day cannot be after the last day.');
    expect(requests()).toEqual(['?months=3']);
  });

  it('shows the usual load error, with the fields still there, when the API refuses the range', async () => {
    const api = setUp();
    api.on('GET /admin/overview/reports', ({ url }) =>
      url.searchParams.get('from') ? { status: 400, body: { error: 'invalid_report_range' } } : { body: report },
    );
    renderAt('/admin/reports?from=2025-11-01&to=2025-12-15');
    expect(await screen.findByText('This could not be loaded.')).toBeInTheDocument();
    expect(screen.getByLabelText('From')).toHaveValue('2025-11-01');
  });
});

describe('Bulk actions and saved views on Bookings (D145)', () => {
  function setUp() {
    const api = fakeApi(users.admin);
    api.on('GET /admin/bookings', {
      body: { bookings: [row(A, 'B-1001'), row(B, 'B-1002'), row('v1', 'V-7', { kind: 'visit' })], counts, truncated: false },
    });
    api.on('GET /admin/catalogue', { body: { categories: [] } });
    return api;
  }

  it('cancels the picked bookings with one note and says which were skipped and why', async () => {
    const api = setUp();
    const outcome: BulkOutcome = {
      results: [
        { id: A, ok: true },
        { id: B, ok: false, error: 'invalid_status' },
      ],
      done: 1,
      failed: 1,
    };
    api.on('POST /admin/bookings/bulk', { body: outcome });
    renderAt('/admin/bookings');
    await user().click(await screen.findByRole('checkbox', { name: 'Select all shown' }));
    // Plan visits cannot be picked.
    expect(screen.queryByRole('checkbox', { name: 'Select V-7' })).toBeNull();
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();

    await user().click(within(bar).getByRole('button', { name: 'Cancel bookings' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Cancel 2 bookings?');
    await user().click(within(dialog).getByRole('checkbox', { name: 'Send this note to each customer' }));
    await user().click(within(dialog).getByRole('button', { name: 'Cancel bookings' }));
    expect(await within(dialog).findByText('Write the note to send it, or untick "Send this note to each customer".')).toBeInTheDocument();
    expect(api.calls).not.toContain('POST /admin/bookings/bulk');

    await user().type(within(dialog).getByLabelText(/Note/), 'Storm warning');
    await user().click(within(dialog).getByRole('button', { name: 'Cancel bookings' }));
    expect(await screen.findByText('1 of 2 done.')).toBeInTheDocument();
    expect(screen.getByText(/B-1002 skipped: This is not possible at this stage/)).toBeInTheDocument();
    expect(api.bodies['POST /admin/bookings/bulk']).toEqual({ action: 'cancel', ids: [A, B], note: 'Storm warning', sendToCustomer: true });
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('saves the filters on screen under a name and opens them again', async () => {
    const api = setUp();
    api.on('POST /admin/saved-views', {
      status: 201,
      body: { view: { id: 'sv1', name: 'Gardening', filters: { tab: 'needs_action' }, createdAt: '' } },
    });
    renderAt('/admin/bookings?tab=needs_action');
    await user().click(await screen.findByRole('button', { name: 'Save this view' }));
    await user().click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Give the view a name.')).toBeInTheDocument();
    await user().type(screen.getByLabelText('Name of the view'), 'Gardening');
    api.on('GET /admin/saved-views', {
      body: { views: [{ id: 'sv1', name: 'Gardening', filters: { tab: 'needs_action' }, createdAt: '' }] },
    });
    await user().click(screen.getByRole('button', { name: 'Save' }));
    expect(api.bodies['POST /admin/saved-views']).toEqual({ page: 'bookings', name: 'Gardening', filters: { tab: 'needs_action' } });
    const chip = await screen.findByRole('button', { name: 'Gardening' });
    expect(chip).toHaveAttribute('aria-pressed', 'true');

    await user().click(screen.getByRole('button', { name: /^All/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gardening' })).toHaveAttribute('aria-pressed', 'false'));
    await user().click(screen.getByRole('button', { name: 'Gardening' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gardening' })).toHaveAttribute('aria-pressed', 'true'));
  });
});

describe('Invoice settings (D146)', () => {
  it('checks the rate and VAT number, then saves the company details', async () => {
    const api = fakeApi(users.admin);
    const settings = {
      serviceFeeCents: 290,
      commissionPct: 18,
      proSharePct: 82,
      payoutInterval: 'weekly',
      nextPayoutOn: '2026-12-14',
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
    api.on('GET /admin/settings', { body: { settings } });
    api.on('PATCH /admin/settings', ({ body }) => ({ body: { settings: { ...settings, ...(body as object) } } }));
    renderAt('/admin/settings');
    const panel = await screen.findByRole('region', { name: 'Invoices' });
    expect(within(panel).getByText(/Fill in the company name/)).toBeInTheDocument();
    await user().clear(within(panel).getByLabelText('VAT rate'));
    await user().type(within(panel).getByLabelText('VAT rate'), '30');
    await user().type(within(panel).getByLabelText('VAT number'), '123');
    await user().click(within(panel).getByRole('button', { name: 'Save invoice settings' }));
    expect(within(panel).getByText('Enter a rate from 0 to 27, such as 19 or 8.1.')).toBeInTheDocument();
    expect(api.calls).not.toContain('PATCH /admin/settings');

    await user().clear(within(panel).getByLabelText('VAT rate'));
    await user().type(within(panel).getByLabelText('VAT rate'), '8.1');
    await user().clear(within(panel).getByLabelText('VAT number'));
    await user().type(within(panel).getByLabelText('VAT number'), 'che-123.456.789');
    await user().type(within(panel).getByLabelText('Company name'), 'MISK AG');
    await user().type(within(panel).getByLabelText('Company address'), ' Bahnhofstrasse 1 {enter}{enter}8001 Zürich');
    await user().click(within(panel).getByRole('button', { name: 'Save invoice settings' }));
    await waitFor(() =>
      expect(api.bodies['PATCH /admin/settings']).toEqual({
        vatRateBp: 810,
        invoiceIssuerName: 'MISK AG',
        invoiceIssuerAddress: 'Bahnhofstrasse 1\n8001 Zürich',
        vatNumber: 'CHE-123.456.789',
      }),
    );
    expect(await within(panel).findByText(/Customers can download a VAT invoice/)).toBeInTheDocument();
  });
});
