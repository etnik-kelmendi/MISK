import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GOOGLE_SCRIPT } from '../../../auth/SocialSignIn';
import { fakeApi, renderAt, users } from '../../../test/harness';
import { minutesUntil } from '../BookingPage';
import { addressLines, VAT_ID } from './InvoiceDetailsPage';

/** D146: VAT invoices and invoice details; D147: sign in with Google or Apple; D148: minutes until the pro arrives. */

const user = () => userEvent.setup();

const receipt = {
  number: 'R-1042',
  bookingNumber: 'B-1042',
  date: '2026-11-06T10:00:00.000Z',
  serviceName: 'Lawn mowing',
  proName: 'Daniel',
  address: '12 Linden Street, 10115',
  lines: [
    { label: 'Lawn mowing, medium job', cents: 4550, kind: 'job' },
    { label: 'Service fee', cents: 290, kind: 'fee' },
  ],
  promoCode: null,
  promoKind: null,
  totalCents: 4840,
  state: 'paid',
  chargeAt: null,
  paymentMethod: null,
};

describe('helpers', () => {
  it('counts minutes until the arrival, at least one while it is ahead', () => {
    const now = Date.parse('2026-12-09T10:00:00.000Z');
    expect(minutesUntil('2026-12-09T10:08:00.000Z', now)).toBe(8);
    expect(minutesUntil('2026-12-09T10:00:20.000Z', now)).toBe(1);
    expect(minutesUntil('2026-12-09T09:59:00.000Z', now)).toBe(0);
  });

  it('tidies the invoice address and checks VAT numbers like the API', () => {
    expect(addressLines(' Hauptstraße 5 \n\n 10117 Berlin ')).toEqual(['Hauptstraße 5', '10117 Berlin']);
    for (const ok of ['DE123456789', 'CHE-123.456.789', 'ATU12345678']) expect(VAT_ID.test(ok)).toBe(true);
    for (const bad of ['123', 'D1', 'de123456789']) expect(VAT_ID.test(bad)).toBe(false);
  });
});

describe('VAT invoices (D146)', () => {
  function setUp(invoiceAvailable: boolean) {
    const api = fakeApi(users.customer);
    api.on('GET /bookings', {
      body: {
        bookings: [
          {
            id: 'b-0',
            status: 'completed',
            serviceName: 'Lawn mowing',
            categoryId: 'cat-garden',
            categorySlug: 'garden',
            categoryActive: true,
            startsAt: '2026-11-06T09:00:00.000Z',
            totalCents: 4840,
            proName: 'Daniel',
            canRate: false,
            hasReceipt: true,
          },
        ],
      },
    });
    api.on('GET /bookings/b-0/receipt', { body: { receipt, invoiceAvailable } });
    return api;
  }

  it('offers the VAT invoice on the receipt of a paid booking, with a link to the invoice details', async () => {
    setUp(true);
    renderAt('/bookings?tab=past');
    await user().click(await screen.findByRole('button', { name: 'Receipt' }));
    const sheet = await screen.findByRole('dialog', { name: 'Receipt' });
    const link = await within(sheet).findByRole('link', { name: 'Download VAT invoice' });
    expect(link).toHaveAttribute('href', 'http://api.test/bookings/b-0/invoice.pdf');
    expect(within(sheet).getByRole('link', { name: 'Invoice details' })).toHaveAttribute('href', '/profile/invoice-details');
  });

  it('has no invoice button when invoices are not available', async () => {
    setUp(false);
    renderAt('/bookings?tab=past');
    await user().click(await screen.findByRole('button', { name: 'Receipt' }));
    const sheet = await screen.findByRole('dialog', { name: 'Receipt' });
    await within(sheet).findByText('Receipt #R-1042');
    expect(within(sheet).queryByRole('link', { name: 'Download VAT invoice' })).toBeNull();
  });

  it('saves invoice details from Profile, checking the VAT number first', async () => {
    const api = fakeApi(users.customer);
    api.on('GET /account/billing', {
      body: { billing: { billingName: null, billingAddress: null, billingVatId: null }, invoicesAvailable: true },
    });
    api.on('PUT /account/billing', {
      body: {
        billing: { billingName: 'Acme GmbH', billingAddress: 'Hauptstraße 5\n10117 Berlin', billingVatId: 'DE999999999' },
        invoicesAvailable: true,
      },
    });
    renderAt('/profile');
    await user().click(await screen.findByRole('link', { name: /Invoice details/ }));
    const vat = await screen.findByLabelText(/VAT number/);
    await user().type(screen.getByLabelText(/Name on invoices/), 'Acme GmbH');
    await user().type(screen.getByLabelText(/Invoice address/), 'Hauptstraße 5{enter}{enter}10117 Berlin');
    await user().type(vat, '999');
    await user().click(screen.getByRole('button', { name: 'Save invoice details' }));
    expect(await screen.findByText(/Enter a VAT number that starts with the country code/)).toBeInTheDocument();
    expect(api.calls).not.toContain('PUT /account/billing');

    await user().clear(vat);
    await user().type(vat, 'de999999999');
    await user().click(screen.getByRole('button', { name: 'Save invoice details' }));
    expect(await screen.findByText('Invoice details saved.')).toBeInTheDocument();
    expect(api.bodies['PUT /account/billing']).toEqual({
      billingName: 'Acme GmbH',
      billingAddress: 'Hauptstraße 5\n10117 Berlin',
      billingVatId: 'DE999999999',
    });
  });
});

describe('Sign in with Google or Apple (D147)', () => {
  afterEach(() => {
    document.head.querySelectorAll('script[src^="https://"]').forEach((s) => s.remove());
    delete window.google;
  });

  it('shows no buttons while both are off', async () => {
    fakeApi(null);
    renderAt('/signin');
    expect(await screen.findByRole('heading', { name: 'Log in to MISK' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue with Apple' })).toBeNull();
    expect(document.head.querySelector(`script[src="${GOOGLE_SCRIPT}"]`)).toBeNull();
  });

  it('signs in with the token Google gives, after getting a nonce', async () => {
    const api = fakeApi(null);
    api.on('GET /auth/social/providers', {
      body: { google: { clientId: 'id.apps.googleusercontent.com' }, apple: { clientId: 'app.misk', redirectUri: 'https://x/signin' } },
    });
    api.on('POST /auth/social/nonce', { body: { nonce: 'n-1' } });
    api.on('POST /auth/social/google', { body: { user: users.new } });
    let callback: ((response: { credential?: string }) => void) | undefined;
    const initialize = vi.fn((options: { nonce: string; callback: typeof callback }) => {
      callback = options.callback;
    });
    window.google = { accounts: { id: { initialize, renderButton: vi.fn() } } };
    renderAt('/signin');
    expect(await screen.findByRole('button', { name: 'Continue with Apple' })).toBeInTheDocument();
    const script = await waitFor(() => {
      const found = document.head.querySelector<HTMLScriptElement>(`script[src="${GOOGLE_SCRIPT}"]`);
      expect(found).not.toBeNull();
      return found as HTMLScriptElement;
    });
    script.dispatchEvent(new Event('load'));
    await waitFor(() =>
      expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'id.apps.googleusercontent.com', nonce: 'n-1' })),
    );
    callback?.({ credential: 'header.payload.signature' });
    await waitFor(() => expect(api.bodies['POST /auth/social/google']).toEqual({ idToken: 'header.payload.signature' }));
    // A new account chooses customer or pro next, like a new phone account.
    expect(await screen.findByRole('radio', { name: /I need help at home/ })).toBeInTheDocument();
  });
});
