import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminPromoCode } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';
import { draftProblems } from './PromoCodesPage';

/** D139: promo codes in Settings. */

const user = () => userEvent.setup();

function code(overrides: Partial<AdminPromoCode> = {}): AdminPromoCode {
  return {
    id: 'p1',
    code: 'SUMMER-10',
    kind: 'percent',
    value: 10,
    expiresOn: '2027-08-31',
    usageLimit: 100,
    used: 12,
    discountGivenCents: 5460,
    active: true,
    status: 'active',
    createdAt: '2026-12-01T09:00:00.000Z',
    createdBy: 'Fiona Weiss',
    ...overrides,
  };
}

function setUp(codes: AdminPromoCode[] = [code()]) {
  const api = fakeApi(users.admin);
  api.on('GET /admin/badges', { body: { applications: 0 } });
  api.on('GET /admin/settings/promo-codes', { body: { promoCodes: codes } });
  return api;
}

describe('the form checks', () => {
  const today = '2026-12-07';
  const valid = { code: 'SUMMER-10', kind: 'percent' as const, value: '10', expiresOn: '2026-12-31', usageLimit: '100' };

  it('accepts a good code', () => {
    expect(draftProblems(valid, today)).toEqual({});
    expect(draftProblems({ ...valid, kind: 'amount', value: '5,50' }, today)).toEqual({});
    expect(draftProblems({ ...valid, expiresOn: today }, today)).toEqual({});
  });

  it('names each field that is wrong', () => {
    expect(Object.keys(draftProblems({ code: 'a b', kind: 'percent', value: '101', expiresOn: '2026-12-06', usageLimit: '0' }, today))).toEqual([
      'code',
      'value',
      'expiresOn',
      'usageLimit',
    ]);
    expect(draftProblems({ ...valid, kind: 'amount', value: '1000.01' }, today)).toEqual({ value: 'admin.promo.problem.amount' });
    expect(draftProblems({ ...valid, value: '2.5' }, today)).toEqual({ value: 'admin.promo.problem.percent' });
  });
});

describe('Settings, Promo codes (D139)', () => {
  it('is a Settings tab listing each code with its discount, last day, uses and status', async () => {
    setUp([code(), code({ id: 'p2', code: 'FIVE-OFF', kind: 'amount', value: 500, used: 50, usageLimit: 50, discountGivenCents: 0, status: 'used_up' })]);
    renderAt('/admin/settings/promo-codes');
    const tabs = await screen.findByRole('navigation', { name: 'Settings sections' });
    expect(within(tabs).getByRole('link', { name: 'Promo codes' })).toHaveClass('on');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('SUMMER-10');
    expect(rows[0]).toHaveTextContent('10% off');
    expect(rows[0]).toHaveTextContent('12 of 100');
    expect(rows[0]).toHaveTextContent('€54.60 given');
    expect(within(rows[0] as HTMLElement).getByText('Active')).toHaveClass('badge', 'g');
    expect(rows[1]).toHaveTextContent('€5 off');
    expect(within(rows[1] as HTMLElement).getByText('Used up')).toBeInTheDocument();
    expect(screen.getByText(/Codes apply to one-off bookings, not to monthly plans/)).toBeInTheDocument();
  });

  it('says when there are no codes yet', async () => {
    setUp([]);
    renderAt('/admin/settings/promo-codes');
    expect(await screen.findByText('No promo codes yet.')).toBeInTheDocument();
  });

  it('checks the fields before creating, then creates the code and lists it first', async () => {
    const api = setUp([code()]);
    const created = code({ id: 'p3', code: 'WINTER', kind: 'amount', value: 750, expiresOn: '2027-01-31', usageLimit: 20, used: 0, discountGivenCents: 0 });
    api.on('POST /admin/settings/promo-codes', { status: 201, body: { promoCode: created } });
    renderAt('/admin/settings/promo-codes');
    const form = await screen.findByRole('form', { name: 'New promo code' });
    await user().click(within(form).getByRole('button', { name: 'Create code' }));
    expect(api.calls).not.toContain('POST /admin/settings/promo-codes');
    expect(within(form).getByText('Use 3 to 24 letters, digits or dashes.')).toBeInTheDocument();
    expect(within(form).getByRole('textbox', { name: 'Code' })).toHaveAttribute('aria-invalid', 'true');

    await user().type(within(form).getByRole('textbox', { name: 'Code' }), 'winter');
    expect(within(form).getByRole('textbox', { name: 'Code' })).toHaveValue('WINTER');
    await user().click(within(form).getByRole('radio', { name: '€ off' }));
    await user().type(within(form).getByRole('textbox', { name: 'Euros off' }), '7,50');
    await user().type(within(form).getByLabelText('Last day'), '2027-01-31');
    await user().type(within(form).getByRole('textbox', { name: 'Usage limit' }), '20');
    await user().click(within(form).getByRole('button', { name: 'Create code' }));
    await waitFor(() =>
      expect(api.bodies['POST /admin/settings/promo-codes']).toEqual({ code: 'WINTER', kind: 'amount', value: 750, expiresOn: '2027-01-31', usageLimit: 20 }),
    );
    const rows = within(await screen.findByRole('table')).getAllByRole('row').slice(1);
    await waitFor(() => expect(rows.length).toBeGreaterThan(0));
    expect(within(screen.getByRole('table')).getAllByRole('row')[1]).toHaveTextContent('WINTER');
    // The form is empty again for the next code.
    expect(within(form).getByRole('textbox', { name: 'Code' })).toHaveValue('');
  });

  it('shows why the server refused a code', async () => {
    const api = setUp([]);
    api.on('POST /admin/settings/promo-codes', { status: 409, body: { error: 'promo_code_taken' } });
    renderAt('/admin/settings/promo-codes');
    const form = await screen.findByRole('form', { name: 'New promo code' });
    await user().type(within(form).getByRole('textbox', { name: 'Code' }), 'SUMMER-10');
    await user().type(within(form).getByRole('textbox', { name: 'Percent off' }), '10');
    await user().type(within(form).getByLabelText('Last day'), '2099-12-31');
    await user().type(within(form).getByRole('textbox', { name: 'Usage limit' }), '5');
    await user().click(within(form).getByRole('button', { name: 'Create code' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('There is already a code with this name.');
  });

  it('turns a code off and shows it as off', async () => {
    const api = setUp([code()]);
    api.on('PATCH /admin/settings/promo-codes/p1', { body: { promoCode: code({ active: false, status: 'off' }) } });
    renderAt('/admin/settings/promo-codes');
    await user().click(await screen.findByRole('button', { name: 'Turn off SUMMER-10' }));
    expect(api.bodies['PATCH /admin/settings/promo-codes/p1']).toEqual({ active: false });
    expect(await screen.findByRole('button', { name: 'Turn on SUMMER-10' })).toBeInTheDocument();
    expect(screen.getByText('Off')).toHaveClass('badge', 'grey');
  });
});
