import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminPromoCode } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';
import { addYears, draftProblems } from './PromoCodesPage';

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

  it('makes a gift card: type, trade, amount and last day, with the code left to the server (D141)', async () => {
    const api = setUp([code()]);
    api.on('GET /admin/catalogue', {
      body: {
        categories: [
          { id: 'cat-g', slug: 'gardening', name: 'Gardening', active: true },
          { id: 'cat-c', slug: 'cleaning', name: 'Cleaning', active: true },
          { id: 'cat-d', slug: 'draft', name: 'Draft trade', active: false },
        ],
      },
    });
    const card = code({
      id: 'g1',
      code: 'GIFT-K7QM-4XRD',
      type: 'gift_card',
      kind: 'amount',
      value: 2500,
      usageLimit: 1,
      used: 0,
      discountGivenCents: 0,
      categoryId: 'cat-g',
      categoryName: 'Gardening',
    });
    api.on('POST /admin/settings/promo-codes', { status: 201, body: { promoCode: card } });
    renderAt('/admin/settings/promo-codes');
    const form = await screen.findByRole('form', { name: 'New promo code' });
    await user().click(within(form).getByRole('radio', { name: 'Gift card' }));
    expect(screen.getByRole('form', { name: 'New gift card' })).toBe(form);
    // A gift card has no discount type and no usage limit; its last day starts a year ahead.
    expect(within(form).queryByRole('textbox', { name: 'Usage limit' })).not.toBeInTheDocument();
    expect(within(form).queryByRole('radio', { name: '€ off' })).not.toBeInTheDocument();
    expect(within(form).getByLabelText('Last day')).not.toHaveValue('');
    expect(within(form).getByText(/the rest stays on the card for the next booking/)).toBeInTheDocument();

    await user().click(within(form).getByRole('button', { name: 'Create gift card' }));
    expect(api.calls).not.toContain('POST /admin/settings/promo-codes');
    expect(within(form).getByText('Enter an amount from €5 to €500.')).toBeInTheDocument();
    expect(within(form).getByText('Choose the trade.')).toBeInTheDocument();

    const trade = await within(form).findByRole('combobox', { name: 'Trade' });
    expect(within(trade).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a trade', 'Gardening', 'Cleaning']);
    await user().selectOptions(trade, 'Gardening');
    await user().type(within(form).getByRole('textbox', { name: 'Amount in euros' }), '4');
    await user().click(within(form).getByRole('button', { name: 'Create gift card' }));
    expect(within(form).getByText('Enter an amount from €5 to €500.')).toBeInTheDocument();
    await user().type(within(form).getByRole('textbox', { name: 'Amount in euros' }), '5');
    await user().click(within(form).getByRole('button', { name: 'Create gift card' }));
    const sent = await waitFor(() => {
      const body = api.bodies['POST /admin/settings/promo-codes'] as Record<string, unknown> | undefined;
      expect(body).toBeDefined();
      return body as Record<string, unknown>;
    });
    expect(sent).toMatchObject({ type: 'gift_card', value: 4500, categoryId: 'cat-g' });
    expect(sent).not.toHaveProperty('code');
    expect(sent).not.toHaveProperty('usageLimit');
    const rows = within(await screen.findByRole('table')).getAllByRole('row');
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')[1]).toHaveTextContent('GIFT-K7QM-4XRD'));
    expect(rows.length).toBeGreaterThan(1);
  });

  it('lists a gift card with its badge, trade and amount', async () => {
    setUp([
      code({
        id: 'g1',
        code: 'GIFT-GRDN-2026',
        type: 'gift_card',
        kind: 'amount',
        value: 2500,
        usageLimit: 1,
        used: 1,
        balanceCents: 1000,
        discountGivenCents: 1500,
        categoryId: 'cat-g',
        categoryName: 'Gardening',
      }),
      code(),
    ]);
    renderAt('/admin/settings/promo-codes');
    const rows = within(await screen.findByRole('table')).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('GIFT-GRDN-2026');
    expect(within(rows[0] as HTMLElement).getByText('Gift card')).toHaveClass('badge');
    expect(rows[0]).toHaveTextContent('Gardening');
    expect(rows[0]).toHaveTextContent('€25 off');
    // What is left of it, not a number of uses (D144).
    expect(rows[0]).toHaveTextContent('€10 left of €25');
    expect(rows[0]).not.toHaveTextContent('1 of 1');
    // A promo code has no badge.
    expect(within(rows[1] as HTMLElement).queryByText('Gift card')).not.toBeInTheDocument();
  });

  it('checks a gift card by its own rules', () => {
    const gift = { type: 'gift_card' as const, code: '', kind: 'amount' as const, value: '25', expiresOn: '2027-12-07', usageLimit: '', categoryId: 'cat-g' };
    const today = '2026-12-07';
    expect(draftProblems(gift, today)).toEqual({});
    expect(draftProblems({ ...gift, value: '4.99' }, today)).toEqual({ value: 'admin.promo.problem.giftAmount' });
    expect(draftProblems({ ...gift, value: '500.01' }, today)).toEqual({ value: 'admin.promo.problem.giftAmount' });
    expect(draftProblems({ ...gift, value: '500' }, today)).toEqual({});
    expect(draftProblems({ ...gift, categoryId: '' }, today)).toEqual({ categoryId: 'admin.promo.problem.trade' });
    expect(draftProblems({ ...gift, code: 'a b' }, today)).toEqual({ code: 'admin.promo.problem.giftCode' });
    expect(draftProblems({ ...gift, expiresOn: '2026-12-06' }, today)).toEqual({ expiresOn: 'admin.promo.problem.giftExpiresOn' });
    expect(draftProblems({ ...gift, expiresOn: '2029-12-07' }, today)).toEqual({});
    expect(draftProblems({ ...gift, expiresOn: '2029-12-08' }, today)).toEqual({ expiresOn: 'admin.promo.problem.giftExpiresOn' });
    expect(addYears('2028-02-29', 3)).toBe('2031-02-28');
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

describe('gift cards customers bought (D142)', () => {
  const bought = (overrides: Partial<AdminPromoCode> = {}) =>
    code({
      id: 'b1',
      code: 'GIFT-MUMS-K7QP',
      type: 'gift_card',
      kind: 'amount',
      value: 5000,
      usageLimit: 1,
      used: 0,
      discountGivenCents: 0,
      categoryId: 'cat-c',
      categoryName: 'Cleaning',
      createdBy: null,
      bought: true,
      boughtBy: 'Sara',
      paidAt: '2026-11-28T09:00:00.000Z',
      refundable: true,
      ...overrides,
    });

  it('names the buyer and the day it was paid, and offers a refund only while unused', async () => {
    setUp([bought(), bought({ id: 'b2', code: 'GIFT-USED-CARD', used: 1, status: 'used_up', refundable: false }), code()]);
    renderAt('/admin/settings/promo-codes');
    const rows = within(await screen.findByRole('table')).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Bought by Sara, paid 28 Nov 2026');
    expect(within(rows[0] as HTMLElement).getByRole('button', { name: 'Refund GIFT-MUMS-K7QP' })).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).queryByRole('button', { name: /Refund/ })).not.toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).queryByText(/Bought by/)).not.toBeInTheDocument();
  });

  it('asks first, then refunds and shows the card as refunded', async () => {
    const api = setUp([bought()]);
    api.on('POST /admin/settings/promo-codes/b1/refund', {
      body: { promoCode: bought({ active: false, status: 'refunded', refundable: false }) },
    });
    renderAt('/admin/settings/promo-codes');
    await user().click(await screen.findByRole('button', { name: 'Refund GIFT-MUMS-K7QP' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Refund gift card GIFT-MUMS-K7QP?' });
    expect(dialog).toHaveTextContent('€50 goes back to the card Sara paid with, and the code stops working.');
    // Cancel sends nothing.
    await user().click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.calls).not.toContain('POST /admin/settings/promo-codes/b1/refund');

    await user().click(screen.getByRole('button', { name: 'Refund GIFT-MUMS-K7QP' }));
    await user().click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Refund €50' }));
    await waitFor(() => expect(api.calls).toContain('POST /admin/settings/promo-codes/b1/refund'));
    expect(await screen.findByText('Refunded')).toHaveClass('badge', 'grey');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Refund GIFT/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn on GIFT/ })).not.toBeInTheDocument();
  });

  it('says why a refund was refused', async () => {
    const api = setUp([bought()]);
    api.on('POST /admin/settings/promo-codes/b1/refund', { status: 409, body: { error: 'gift_card_used' } });
    renderAt('/admin/settings/promo-codes');
    await user().click(await screen.findByRole('button', { name: 'Refund GIFT-MUMS-K7QP' }));
    await user().click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Refund €50' }));
    expect(await screen.findByText('This gift card was used on a booking, so it cannot be refunded.')).toBeInTheDocument();
  });
});
