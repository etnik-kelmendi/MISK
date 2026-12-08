import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReferralSummary } from '../../../api/types';
import { rememberedReferral, rememberReferral } from '../../../lib/referral';
import { fakeApi, renderAt, users } from '../../../test/harness';

/** D140: referrals, "Give €10, get €10": the link, the page it opens, signing up through it, and Invite friends. */

const user = () => userEvent.setup();

function summary(overrides: Partial<ReferralSummary> = {}): ReferralSummary {
  return {
    code: 'AB2CD3EF',
    link: 'http://app.test/r/AB2CD3EF',
    enabled: true,
    creditCents: 1000,
    balanceCents: 0,
    joined: 0,
    rewarded: 0,
    earnedCents: 0,
    ...overrides,
  };
}

beforeEach(() => localStorage.clear());

describe('the page a referral link opens', () => {
  it('says what the friend gives, remembers the code and leads to sign-up', async () => {
    const api = fakeApi(null);
    api.on('GET /referral-links/ab2cd3ef', { body: { link: { code: 'AB2CD3EF', valid: true, creditCents: 1000 } } });
    renderAt('/r/ab2cd3ef');
    expect(await screen.findByRole('heading', { name: 'Your friend gives you €10' })).toBeInTheDocument();
    expect(screen.getByText(/€10 comes off your first booking/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Sign up/ })).toHaveAttribute('href', '/signup');
    expect(screen.getByRole('link', { name: 'Or sign in with your phone number' })).toHaveAttribute('href', '/signin?method=phone');
    expect(rememberedReferral()).toBe('AB2CD3EF');
  });

  it('says a link that does not work does not, and forgets it', async () => {
    const api = fakeApi(null);
    api.on('GET /referral-links/ZZZZZZZZ', { body: { link: { code: 'ZZZZZZZZ', valid: false, creditCents: 0 } } });
    renderAt('/r/ZZZZZZZZ');
    expect(await screen.findByRole('heading', { name: 'This invitation link does not work' })).toBeInTheDocument();
    await waitFor(() => expect(rememberedReferral()).toBeNull());
    expect(screen.getByRole('link', { name: 'Go to MISK' })).toHaveAttribute('href', '/signin');
  });

  it('tells someone who already uses MISK that it is for new customers', async () => {
    const api = fakeApi(users.customer);
    api.on('GET /referral-links/AB2CD3EF', { body: { link: { code: 'AB2CD3EF', valid: true, creditCents: 1000 } } });
    renderAt('/r/AB2CD3EF');
    expect(await screen.findByRole('heading', { name: 'This invitation is for new customers' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to MISK' })).toHaveAttribute('href', '/');
  });
});

describe('signing up after opening a referral link', () => {
  it('sends the code with becoming a customer, says so first, and forgets it after', async () => {
    rememberReferral('AB2CD3EF');
    const api = fakeApi(users.new);
    api.on('POST /account/role', { body: { user: { ...users.new, role: 'customer', firstName: 'Tom' }, referred: true } });
    api.on('GET /bookings', { body: { bookings: [] } });
    renderAt('/signin');
    expect(await screen.findByText(/You came through a friend’s invitation/)).toBeInTheDocument();
    await user().type(screen.getByLabelText('Your first name'), 'Tom');
    await user().click(screen.getByRole('button', { name: /Open the customer app/ }));
    await waitFor(() => expect(api.bodies['POST /account/role']).toEqual({ role: 'customer', firstName: 'Tom', referralCode: 'AB2CD3EF' }));
    await waitFor(() => expect(rememberedReferral()).toBeNull());
  });

  it('does not send it for someone who becomes a pro, and keeps it', async () => {
    rememberReferral('AB2CD3EF');
    const api = fakeApi(users.new);
    api.on('POST /account/role', { body: { user: { ...users.new, role: 'pro', firstName: 'Ben' }, referred: false } });
    api.on('GET /pro/profile', { status: 404, body: { error: 'not_found' } });
    renderAt('/signin');
    await user().click(await screen.findByRole('radio', { name: /I'm a craftsman or gardener/ }));
    expect(screen.queryByText(/friend’s invitation/)).not.toBeInTheDocument();
    await user().type(screen.getByLabelText('Your first name'), 'Ben');
    await user().click(screen.getByRole('button', { name: /Open the pro app/ }));
    await waitFor(() => expect(api.bodies['POST /account/role']).toEqual({ role: 'pro', firstName: 'Ben' }));
  });
});

describe('Invite friends', () => {
  it('is in Profile for customers', async () => {
    fakeApi(users.customer);
    renderAt('/profile');
    const misk = await screen.findByRole('list', { name: 'MISK' });
    expect(within(misk).getByRole('link', { name: /Invite friends/ })).toHaveAttribute('href', '/profile/invite');
  });

  it('shows the link to copy, how it works and what the invitations brought', async () => {
    const api = fakeApi(users.customer);
    api.on('GET /referrals', { body: { referral: summary({ balanceCents: 1000, joined: 3, rewarded: 1, earnedCents: 1000 }) } });
    renderAt('/profile/invite');
    expect(await screen.findByRole('heading', { name: 'Give €10, get €10' })).toBeInTheDocument();
    expect(screen.getByText('You have €10 credit. It comes off your next booking by itself.')).toBeInTheDocument();
    const link = screen.getByLabelText('Your invitation link');
    expect(link).toHaveValue('http://app.test/r/AB2CD3EF');
    expect(screen.getByText('Your code: AB2CD3EF')).toBeInTheDocument();

    const steps = screen.getByRole('list', { name: 'How it works' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3);

    const yours = screen.getByRole('region', { name: 'Your invitations' });
    expect(within(yours).getByText('Friends who signed up').nextSibling).toHaveTextContent('3');
    expect(within(yours).getByText('Friends who had their first job').nextSibling).toHaveTextContent('1');
    expect(within(yours).getByText('Credit earned').nextSibling).toHaveTextContent('€10');
    expect(yours).toHaveTextContent('2 friends have not had a first job yet.');

    await user().click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByText('Link copied. Paste it into a message to a friend.')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('http://app.test/r/AB2CD3EF');
  });

  it('says when inviting is paused, and still shows the credit left', async () => {
    const api = fakeApi(users.customer);
    api.on('GET /referrals', {
      body: { referral: summary({ enabled: false, creditCents: 0, balanceCents: 500, joined: 1, rewarded: 1, earnedCents: 1000 }) },
    });
    renderAt('/profile/invite');
    expect(await screen.findByText(/Inviting friends is paused right now/)).toBeInTheDocument();
    expect(screen.getByText('You have €5 credit. It comes off your next booking by itself.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Your invitation link')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Your invitations' })).toBeInTheDocument();
  });
});
