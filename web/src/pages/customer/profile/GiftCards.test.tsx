import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { GiftCard } from '../../../api/types';
import { catalogue, fakeApi, renderAt, users } from '../../../test/harness';
import { giftAmountCents, giftDraftProblems, type GiftDraft } from './GiftCardsPage';

/** D142: customers buy gift cards in the app. */

const user = () => userEvent.setup();

function card(overrides: Partial<GiftCard> = {}): GiftCard {
  return {
    id: 'g1',
    code: 'GIFT-ABCD-EFGH',
    categoryId: 'cat-garden',
    categoryName: 'Gardening',
    amountCents: 5000,
    balanceCents: 5000,
    recipientName: 'Mum',
    message: null,
    status: 'unused',
    paymentFailed: false,
    expiresOn: '2029-12-08',
    createdAt: '2026-12-08T10:00:00.000Z',
    paidAt: '2026-12-08T10:00:05.000Z',
    ...overrides,
  };
}

const SAVED_CARD = { id: 'pm_card_visa', brand: 'visa', last4: '4242', expMonth: 8, expYear: 2030 };

function setUp(cards: GiftCard[] = []) {
  const api = fakeApi(users.customer);
  api.on('GET /gift-cards', { body: { giftCards: cards, minCents: 500, maxCents: 50_000 } });
  api.on('GET /payment-methods', { body: { cards: [SAVED_CARD], cardsAvailable: true, last: null, publishableKey: null } });
  return api;
}

describe('the buy form checks', () => {
  const valid: GiftDraft = { categoryId: 'cat-garden', amount: 5000, other: '', recipientName: '', message: '' };

  it('takes a quick pick or a typed amount from €5 to €500, in whole euros or with cents', () => {
    expect(giftAmountCents(valid)).toBe(5000);
    expect(giftAmountCents({ amount: 'other', other: '12,50' })).toBe(1250);
    expect(giftDraftProblems(valid)).toEqual({});
    for (const other of ['5', '500', '42.5', '99,99']) expect(giftDraftProblems({ ...valid, amount: 'other', other })).toEqual({});
    for (const other of ['', '4.99', '500.01', 'abc', '10.555']) {
      expect(giftDraftProblems({ ...valid, amount: 'other', other })).toEqual({ amount: 'giftCards.problem.amount' });
    }
  });

  it('needs a service and keeps the name and message short', () => {
    expect(Object.keys(giftDraftProblems({ ...valid, categoryId: '', recipientName: 'x'.repeat(41), message: 'y'.repeat(201) }))).toEqual([
      'categoryId',
      'recipientName',
      'message',
    ]);
    // Spaces around them do not count.
    expect(giftDraftProblems({ ...valid, recipientName: `  ${'x'.repeat(40)}  `, message: ` ${'y'.repeat(200)} ` })).toEqual({});
  });
});

describe('Gift cards (D142)', () => {
  it('is in Profile for customers', async () => {
    setUp();
    renderAt('/profile');
    const misk = await screen.findByRole('list', { name: 'MISK' });
    expect(within(misk).getByRole('link', { name: /Gift cards/ })).toHaveAttribute('href', '/profile/gift-cards');
  });

  it('says what is wrong before paying anything', async () => {
    const api = setUp();
    api.on('GET /catalogue', {
      body: {
        ...catalogue,
        categories: [...catalogue.categories, { ...catalogue.categories[0], id: 'cat-clean', slug: 'cleaning', name: 'Cleaning' }],
      },
    });
    renderAt('/profile/gift-cards');
    await user().click(await screen.findByRole('radio', { name: 'Other' }));
    await user().type(screen.getByLabelText('Other amount (€5 to €500)'), '4');
    await user().click(screen.getByRole('button', { name: /Pay/ }));
    expect(await screen.findByText('Choose the service.')).toBeInTheDocument();
    expect(screen.getByText('Enter an amount from €5 to €500, in whole euros or with cents.')).toBeInTheDocument();
    expect(screen.getByLabelText('Other amount (€5 to €500)')).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls).not.toContain('POST /gift-cards');
  });

  it('pays with the saved card and shows the code to copy, the trade, amount, last day and how to use it', async () => {
    const api = setUp();
    api.on('POST /gift-cards', { status: 201, body: { giftCard: card({ recipientName: 'Mum' }), payment: null } });
    renderAt('/profile/gift-cards');
    expect(await screen.findByText('You have not bought a gift card yet.')).toBeInTheDocument();
    // The only trade is chosen; €50 is the first choice and the other picks are there.
    expect(screen.getByRole('radio', { name: 'Gardening' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '€50' })).toBeChecked();
    await user().click(screen.getByRole('radio', { name: '€100' }));
    expect(screen.getByRole('button', { name: /Pay €100/ })).toBeInTheDocument();
    await user().click(screen.getByRole('radio', { name: '€25' }));
    await user().click(screen.getByRole('radio', { name: 'Other' }));
    await user().type(screen.getByLabelText('Other amount (€5 to €500)'), '50');
    await user().type(screen.getByLabelText('Who is it for? (optional)'), '  Mum ');
    await user().type(screen.getByLabelText('A short message (optional)'), 'Happy birthday!');
    expect(screen.getByText('15 of 200')).toBeInTheDocument();
    expect(screen.getByText('Gift card for Gardening')).toBeInTheDocument();
    expect(screen.getByText('No service fee')).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: /Pay €50/ }));

    expect(await screen.findByRole('heading', { name: 'Your gift card is ready' })).toBeInTheDocument();
    expect(api.bodies['POST /gift-cards']).toEqual({
      categoryId: 'cat-garden',
      amountCents: 5000,
      recipientName: 'Mum',
      message: 'Happy birthday!',
      paymentMethod: { type: 'card', cardId: 'pm_card_visa' },
    });
    expect(screen.getByLabelText('Gift card code')).toHaveValue('GIFT-ABCD-EFGH');
    expect(screen.getByText('€50 for Gardening · For Mum')).toBeInTheDocument();
    expect(screen.getByText('Last day: 8 Dec 2029')).toBeInTheDocument();
    expect(screen.getByText(/How to use it: book Gardening in the MISK app/)).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Copy code' }));
    expect(await screen.findByText('Code copied.')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('GIFT-ABCD-EFGH');
    // The list is loaded again, so the new card is in it.
    await waitFor(() => expect(api.calls.filter((call) => call === 'GET /gift-cards')).toHaveLength(2));
  });

  it('waits for a payment the bank asked to confirm, then shows the code', async () => {
    const api = setUp();
    api.on('POST /gift-cards', {
      status: 201,
      body: {
        giftCard: card({ status: 'pending', code: null, expiresOn: null, paidAt: null }),
        payment: { clientSecret: 'pi_1_secret', publishableKey: null },
      },
    });
    let looks = 0;
    api.on('GET /gift-cards/g1', () => {
      looks += 1;
      return { body: { giftCard: looks === 1 ? card({ status: 'pending', code: null, expiresOn: null, paidAt: null }) : card() } };
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderAt('/profile/gift-cards');
    await user().click(await screen.findByRole('button', { name: /Pay €50/ }));
    expect(await screen.findByText('Finishing your payment…')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Your gift card is ready' }, { timeout: 5000 })).toBeInTheDocument();
    expect(looks).toBe(2);
  });

  it('says when a payment was not finished', async () => {
    const api = setUp();
    api.on('POST /gift-cards', {
      status: 201,
      body: {
        giftCard: card({ status: 'pending', code: null, expiresOn: null, paidAt: null }),
        payment: { clientSecret: 'pi_1_secret', publishableKey: null },
      },
    });
    api.on('GET /gift-cards/g1', { body: { giftCard: card({ status: 'unpaid', code: null, expiresOn: null, paidAt: null }) } });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderAt('/profile/gift-cards');
    await user().click(await screen.findByRole('button', { name: /Pay €50/ }));
    expect(await screen.findByText('The payment was not finished. Nothing was charged.')).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Buy a gift card' })).toBeInTheDocument();
  });

  it('shows the server’s answer when the payment is refused', async () => {
    const api = setUp();
    api.on('POST /gift-cards', { status: 402, body: { error: 'gift_card_payment_failed' } });
    renderAt('/profile/gift-cards');
    await user().click(await screen.findByRole('button', { name: /Pay €50/ }));
    expect(await screen.findByText('The payment did not go through. Nothing was charged. Please try again.')).toBeInTheDocument();
  });

  it('lists the cards bought with their status, and a receipt for a paid one', async () => {
    const api = setUp([
      card({ id: 'g3', code: null, status: 'pending', recipientName: null, amountCents: 2500, expiresOn: null, paidAt: null }),
      card({ id: 'g2', code: 'GIFT-USED-CARD', status: 'used', balanceCents: 0, recipientName: 'Dad' }),
      card({ id: 'g1', status: 'unused' }),
      card({ id: 'g5', code: 'GIFT-HALF-USED', status: 'partly_used', balanceCents: 1250, recipientName: null }),
      card({ id: 'g0', code: 'GIFT-OLD0-CARD', status: 'expired', categoryName: 'Cleaning' }),
    ]);
    api.on('GET /gift-cards/g1/receipt', {
      body: {
        receipt: {
          id: 'g1',
          code: 'GIFT-ABCD-EFGH',
          categoryName: 'Gardening',
          amountCents: 5000,
          recipientName: 'Mum',
          paidAt: '2026-12-08T10:00:05.000Z',
          refundedAt: null,
          paymentMethod: { brand: 'visa', last4: '4242', wallet: 'apple_pay' },
        },
      },
    });
    renderAt('/profile/gift-cards');
    const list = await screen.findByRole('list', { name: 'Your gift cards' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Code once paid.*Gardening · €25.*Waiting for payment$/),
      expect.stringMatching(/^GIFT-USED-CARD.*For Dad.*Used/),
      expect.stringMatching(/^GIFT-ABCD-EFGH.*For Mum.*Last day: 8 Dec 2029.*Not used/),
      // Part of it was used (D144): what is left, and its last day.
      expect.stringMatching(/^GIFT-HALF-USED.*€12.50 left on the card.*Last day: 8 Dec 2029.*Partly used/),
      expect.stringMatching(/^GIFT-OLD0-CARD.*Cleaning.*Expired/),
    ]);
    expect(within(rows[0] as HTMLElement).queryByRole('button', { name: /Receipt/ })).not.toBeInTheDocument();
    await user().click(within(list).getByRole('button', { name: 'Receipt for gift card GIFT-ABCD-EFGH' }));
    const sheet = await screen.findByRole('dialog', { name: 'Gift card receipt' });
    expect(await within(sheet).findByText('Gift card GIFT-ABCD-EFGH')).toBeInTheDocument();
    expect(sheet).toHaveTextContent('Apple Pay (Visa ending 4242)');
    expect(sheet).toHaveTextContent('Total paid€50');
  });
});
