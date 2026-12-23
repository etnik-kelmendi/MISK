import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import type { PlanQuote, PublicPlan, SavedAddress, Subscription, SubscriptionPause, SubscriptionVisit } from '../../api/types';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { ApiProvider } from '../../api/ApiContext';
import { createApi } from '../../api/client';
import { MarketProvider } from '../../api/MarketContext';
import { AppRoutes } from '../../App';
import { AuthProvider } from '../../auth/AuthContext';
import { BASE, config, fakeApi, renderAt, users } from '../../test/harness';
import { dayName, longDate } from '../../lib/format';
import { monthAndYear, monthName, seasonStart, startInSeason } from '../../lib/plans';
import { loadDraft, parseDraft, saveDraft, type PlanDraft } from '../../lib/planDraft';

/** Stripe.js stands in for the browser's card form: what was confirmed, a payment or only a card set-up (D91). */
const stripe = vi.hoisted(() => ({
  confirmPayment: vi.fn(async () => ({})),
  confirmSetup: vi.fn(async () => ({})),
  handleNextAction: vi.fn(async () => ({})),
}));
vi.mock('@stripe/stripe-js', () => ({ loadStripe: vi.fn(async () => stripe) }));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: ReactNode }) => children,
  PaymentElement: () => null,
  // The wallet sheet, approved at once.
  ExpressCheckoutElement: ({ onConfirm }: { onConfirm: () => void }) => (
    <button type="button" onClick={() => onConfirm()}>
      Pay with wallet
    </button>
  ),
  useStripe: () => stripe,
  useElements: () => ({ submit: async () => ({}) }),
}));
beforeEach(() => {
  stripe.confirmPayment.mockClear();
  stripe.confirmSetup.mockClear();
  stripe.handleNextAction.mockClear();
  window.sessionStorage.clear();
});

const user = () => userEvent.setup();
/** The page's top bar, which carries the plan's status badge on My plan. */
const appbar = () => document.querySelector('.appbar') as HTMLElement;

/** D90: the customer Plans page, the Plan builder and My plan. */

const DAY = 24 * 3600 * 1000;
const future = (days: number, hours = 0) => new Date(Date.now() + days * DAY + hours * 3600 * 1000).toISOString();

/** Weekly lawn care at €49 for a medium garden: the server's price table for every frequency and size. */
const lawn: PublicPlan = {
  id: 'plan-lawn',
  name: 'Lawn care',
  categoryId: 'cat-garden',
  categoryName: 'Gardening',
  categoryIcon: 'leaf',
  priceCents: 4900,
  frequency: 'weekly',
  visitMinutes: 60,
  tasks: ['Mow', 'Edge', 'Blow paths'],
  addonName: 'Hedge trimming',
  addonPriceCents: 1500,
  seasonal: false,
  seasonFrom: null,
  seasonTo: null,
  minTermMonths: 3,
  pauseNoticeDays: 7,
  maxPauseWeeks: 4,
  proSharePct: 70,
  status: 'published',
  publishedAt: '',
  updatedAt: '',
  prices: {
    every_2_weeks: { S: 2499, M: 2940, L: 3969 },
    weekly: { S: 4165, M: 4900, L: 6615 },
    twice_weekly: { S: 7497, M: 8820, L: 11907 },
    three_times_weekly: { S: 10413, M: 12250, L: 16538 },
  },
  fromCents: 4165,
};

/** Home cleaning every 2 weeks, April to October, with a 1-month term and no pauses. */
const cleaning: PublicPlan = {
  ...lawn,
  id: 'plan-clean',
  name: 'Home cleaning',
  categoryId: 'cat-clean',
  categoryIcon: 'sparkle',
  priceCents: 6900,
  frequency: 'every_2_weeks',
  tasks: ['Kitchen', 'Bathrooms'],
  addonName: null,
  addonPriceCents: null,
  seasonal: true,
  seasonFrom: 4,
  seasonTo: 10,
  minTermMonths: 1,
  maxPauseWeeks: 0,
  prices: {
    every_2_weeks: { S: 5865, M: 6900, L: 9315 },
    weekly: { S: 9775, M: 11500, L: 15525 },
    twice_weekly: { S: 17595, M: 20700, L: 27945 },
    three_times_weekly: { S: 24438, M: 28750, L: 38813 },
  },
  fromCents: 5865,
};

function visit(overrides: Partial<SubscriptionVisit> = {}): SubscriptionVisit {
  return {
    id: 'v1',
    startsAt: future(3),
    endsAt: future(3, 1),
    status: 'planned',
    tasksDone: [],
    movedFrom: null,
    pendingMove: null,
    pausedBy: null,
    skippedAt: null,
    skipsUsedInMonth: 0,
    ...overrides,
  };
}

function subscription(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: 'sub-1',
    planId: 'plan-lawn',
    planName: 'Lawn care',
    categoryId: 'cat-garden',
    categoryIcon: 'leaf',
    tasks: ['Mow', 'Edge', 'Blow paths'],
    size: 'M',
    frequency: 'weekly',
    days: [2],
    timeWindow: 'morning',
    visitMinutes: 60,
    address: '12 Linden Street',
    postcode: '10115',
    notes: '',
    withAddon: true,
    addonName: 'Hedge trimming',
    priceCents: 6400,
    seasonal: false,
    seasonFrom: null,
    seasonTo: null,
    minTermMonths: 3,
    pauseNoticeDays: 7,
    maxPauseWeeks: 4,
    status: 'active',
    billingPaused: false,
    startedAt: future(-10),
    currentPeriodEnd: '2027-01-12T09:00:00.000Z',
    endsAt: null,
    createdAt: future(-10),
    proName: 'Daniel',
    cancelableFrom: '2027-02-12T09:00:00.000Z',
    firstVisitOn: null,
    nextVisitAt: future(3),
    minTermEndsAt: '2027-02-12T09:00:00.000Z',
    cancelEndsAt: '2027-02-12T09:00:00.000Z',
    skipsPerMonth: 2,
    skipsLeftThisMonth: 2,
    paymentMethod: { brand: 'visa', last4: '4242', wallet: null },
    visits: [visit(), visit({ id: 'v2', startsAt: future(10), endsAt: future(10, 1) })],
    pauses: [],
    ...overrides,
  };
}

function pauseRow(overrides: Partial<SubscriptionPause> = {}): SubscriptionPause {
  return {
    id: 'p1',
    startsOn: '2027-03-01',
    endsOn: '2027-03-15',
    weeks: 2,
    startsAt: '2027-02-28T23:00:00.000Z',
    endsAt: '2027-03-14T23:00:00.000Z',
    status: 'upcoming',
    visitsCalledOff: 2,
    visitCreditCents: 1488,
    creditCents: 2976,
    visitsRestored: 0,
    reversedCents: 0,
    createdAt: '',
    withdrawnAt: null,
    ...overrides,
  };
}

const address: SavedAddress = {
  id: 'a-home',
  label: 'Home',
  address: '12 Linden Street',
  postcode: '10115',
  notes: null,
  areaName: 'Mitte',
  served: true,
  selected: true,
  createdAt: '2026-10-01T09:00:00.000Z',
};

describe('Plans page (D90)', () => {
  function plansApi(subscriptions: Subscription[] = [], plans: PublicPlan[] = [lawn, cleaning]) {
    const api = fakeApi(users.customer);
    api.on('GET /plans', { body: { plans } });
    api.on('GET /subscriptions', { body: { subscriptions } });
    return api;
  }

  it('shows each published plan with its icon, price a month, how often, months, tasks, extras and Choose', async () => {
    plansApi();
    renderAt('/plans');
    const card = (await screen.findByRole('heading', { name: 'Lawn care' })).closest('li') as HTMLElement;
    expect(card).toHaveTextContent('1× a week · All year');
    expect(card).toHaveTextContent('from€41.65/mo');
    expect(within(card).getByRole('list', { name: 'Done every visit of Lawn care' })).toHaveTextContent('Mow Edge Blow paths');
    expect(card).toHaveTextContent('Optional extras: Hedge trimming');
    expect(within(card).getByRole('link', { name: /Choose lawn care/ })).toHaveAttribute('href', '/plans/plan-lawn');

    const clean = (screen.getByRole('heading', { name: 'Home cleaning' }).closest('li') as HTMLElement);
    expect(clean).toHaveTextContent('Every 2 weeks · April – October');
    expect(clean).toHaveTextContent('Optional extras: No extras');
    expect(within(clean).getByRole('link', { name: /Choose home cleaning/ })).toHaveAttribute('href', '/plans/plan-clean');
    // No "My plan" card without a plan.
    expect(screen.queryByRole('link', { name: /My plan/ })).not.toBeInTheDocument();
  });

  it('has no side-by-side view and no switch: only the cards (D120)', async () => {
    plansApi();
    renderAt('/plans');
    await screen.findByRole('heading', { name: 'Lawn care' });
    expect(screen.queryByText(/side by side/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All plans' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Choose/ })).toHaveLength(2);
  });

  it("lists what every plan includes, with each plan's own term and pause rules where they differ", async () => {
    plansApi();
    renderAt('/plans');
    const box = await screen.findByRole('region', { name: 'Every plan includes' });
    expect(box).toHaveTextContent('The same verified pro every visit');
    expect(box).toHaveTextContent('Skip up to 2 visits a month');
    expect(box).toHaveTextContent("Holiday pause, by plan: Lawn care: up to 4 weeks a year, 7 days' notice · Home cleaning: not allowed");
    expect(box).toHaveTextContent("A minimum term, then cancel with 30 days' notice: Lawn care: 3 months · Home cleaning: 1 month");
    expect(box).toHaveTextContent('One monthly charge, never per visit');
  });

  it('gives the common rule once when every plan has the same terms', async () => {
    plansApi([], [lawn, { ...lawn, id: 'plan-2', name: 'Full garden care' }]);
    renderAt('/plans');
    const box = await screen.findByRole('region', { name: 'Every plan includes' });
    expect(box).toHaveTextContent("Holiday pause up to 4 weeks a year, 7 days' notice");
    expect(box).toHaveTextContent("Minimum 3 months, then cancel with 30 days' notice");
  });

  it('shows My plan at the top, with its status, opening My plan', async () => {
    plansApi([subscription()]);
    renderAt('/plans');
    const card = await screen.findByRole('link', { name: /My plan/ });
    expect(card).toHaveAttribute('href', '/my-plans/sub-1');
    expect(card).toHaveTextContent('Lawn care');
    expect(card).toHaveTextContent('€64/month');
    expect(within(card).getByText('Active')).toBeInTheDocument();
    const section = screen.getByRole('region', { name: 'My plan' });
    expect(section.compareDocumentPosition(screen.getByRole('heading', { name: 'Home cleaning' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says Ending and Paused on the My plan card', async () => {
    plansApi([
      subscription({ endsAt: '2027-02-12T09:00:00.000Z' }),
      subscription({ id: 'sub-2', pauses: [pauseRow({ status: 'running' })] }),
    ]);
    renderAt('/plans');
    const cards = await screen.findAllByRole('link', { name: /My plan/ });
    expect(within(cards[0] as HTMLElement).getByText('Ending')).toBeInTheDocument();
    expect(within(cards[1] as HTMLElement).getByText('Paused')).toBeInTheDocument();
  });
});

/** Both plans all year, so the tests do not depend on the season they run in. */
const homeAllYear: PublicPlan = { ...cleaning, seasonal: false, seasonFrom: null, seasonTo: null };

const quoted: PlanQuote = {
  days: [2, 4],
  firstVisitOn: '2030-06-04',
  chargeNow: false,
  billingStartsAt: '2030-06-03T22:00:00.000Z',
  priceCents: 13407,
  preferredDaysMet: true,
  seasonStartsOn: null,
};

const draftOf = (overrides: Partial<PlanDraft> = {}): PlanDraft => ({
  planId: 'plan-lawn',
  frequency: 'twice_weekly',
  size: 'L',
  withAddon: true,
  days: [2, 4],
  timeWindow: 'afternoon',
  start: 'in_2_weeks',
  address: '12 Linden Street',
  postcode: '10115',
  notes: 'Gate code 12',
  ready: true,
  ...overrides,
});

function builderApi(plans: PublicPlan[] = [lawn, homeAllYear]) {
  const api = fakeApi(users.customer);
  api.on('GET /plans', { body: { plans } });
  api.on('GET /postcodes', { body: { postcodes: [{ code: '10115', name: 'Mitte' }] } });
  api.on('GET /addresses', { body: { addresses: [address], max: 10 } });
  api.on('POST /subscriptions/quote', { body: quoted });
  return api;
}

/** The app with its router in hand, for the browser's Back and Forward. */
function renderWithRouter(...paths: string[]) {
  const router = createMemoryRouter([{ path: '*', element: <AppRoutes site="app" /> }], { initialEntries: paths, initialIndex: paths.length - 1 });
  const view = render(
    <ApiProvider api={createApi(BASE)} config={config}>
      <AuthProvider>
        <MarketProvider>
          <RouterProvider router={router} />
        </MarketProvider>
      </AuthProvider>
    </ApiProvider>,
  );
  return { router, ...view };
}

const price = () => screen.getByRole('region', { name: 'Your monthly price' });
const picker = () => screen.findByRole('combobox', { name: 'Plan' });
const ticked = () =>
  within(screen.getByRole('group', { name: 'Preferred days (optional)' }))
    .queryAllByRole('checkbox', { checked: true })
    .map((c) => c.closest('label')?.textContent);
const days = () => screen.findByRole('group', { name: 'Preferred days (optional)' });
/** "Continue" on the plan step opens the schedule step (D128). */
const toSchedule = async () => {
  await user().click(await screen.findByRole('button', { name: 'Continue' }));
  await days();
};
/** The Back button at the bottom of the schedule step, next to "Continue to payment". */
const backToPlan = async () => {
  const buttons = screen.getAllByRole('button', { name: 'Back' });
  await user().click(buttons[buttons.length - 1] as HTMLElement);
  await picker();
};
/** On to payment from the plan or the schedule step. */
const toPayment = async () => {
  if (!screen.queryByRole('button', { name: 'Continue to payment' })) await toSchedule();
  await user().click(await screen.findByRole('button', { name: 'Continue to payment' }));
};
const agree = async () => user().click(await screen.findByRole('checkbox', { name: 'I agree to the subscription terms' }));

describe('Plan builder (D90, D120)', () => {
  it('updates the price straight away and only has the plan: no schedule, payment, terms or first visit', async () => {
    const api = builderApi();
    renderAt('/plans/plan-lawn');
    await picker();
    expect(within(price()).getByText('€49')).toBeInTheDocument();
    expect(price()).toHaveTextContent('about€11.40per visit');
    expect(price()).toHaveTextContent('About 4.3 visits a month with one regular pro');
    const often = screen.getByRole('group', { name: 'How often' });
    expect(within(often).getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual(['Every 2 weeks', '1× a week', '2× a week', '3× a week']);
    await user().click(within(often).getByRole('radio', { name: '2× a week' }));
    expect(within(price()).getByText('€88.20')).toBeInTheDocument();
    await user().click(screen.getByRole('radio', { name: 'Large' }));
    expect(within(price()).getByText('€119.07')).toBeInTheDocument();
    await user().click(screen.getByRole('checkbox', { name: /Hedge trimming/ }));
    expect(within(price()).getByText('€134.07')).toBeInTheDocument();

    const steps = screen.getByRole('list', { name: 'Steps to subscribe' });
    expect(within(steps).getAllByRole('listitem').map((step) => step.textContent)).toEqual(['Plan', 'Schedule', 'Payment']);
    expect(within(steps).getByText('Plan')).toHaveAttribute('aria-current', 'step');
    // Days, time, start and address are on the next step.
    expect(screen.queryByRole('group', { name: 'Preferred days (optional)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Start' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Street and house number')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue to payment' })).not.toBeInTheDocument();
    expect(screen.queryByText(/First visit/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pick your days/)).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Pay with' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /I agree/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Your card is/)).not.toBeInTheDocument();
    expect(api.calls).not.toContain('GET /payment-methods');
    expect(api.calls).not.toContain('POST /subscriptions/quote');
  });

  it('takes none, one or many preferred days, each ticked and unticked, and keeps them when how often changes', async () => {
    builderApi();
    renderAt('/plans/plan-lawn');
    await picker();
    await toSchedule();
    expect(within(screen.getByRole('list', { name: 'Steps to subscribe' })).getByText('Schedule')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('radio', { name: 'As soon as possible' })).toBeChecked();
    await user().click(screen.getByRole('radio', { name: 'In 2 weeks' }));
    expect(screen.getByRole('radio', { name: 'In 2 weeks' })).toBeChecked();
    expect(ticked()).toEqual([]);
    expect(screen.getByText('No preference? We pick days when a pro is free.')).toBeInTheDocument();
    for (const day of ['Wed', 'Mon', 'Fri', 'Sun']) await user().click(screen.getByRole('checkbox', { name: day }));
    expect(ticked()).toEqual(['Mon', 'Wed', 'Fri', 'Sun']);
    expect(screen.getByText('Your pro comes on 1 of these days each week.')).toBeInTheDocument();
    await user().click(screen.getByRole('checkbox', { name: 'Wed' }));
    expect(ticked()).toEqual(['Mon', 'Fri', 'Sun']);
    // Back on the plan step, how often changes; the days and the start stay.
    await backToPlan();
    expect(within(price()).getByText('€49')).toBeInTheDocument();
    await user().click(screen.getByRole('radio', { name: 'Every 2 weeks' }));
    await user().click(screen.getByRole('radio', { name: '3× a week' }));
    await toSchedule();
    expect(ticked()).toEqual(['Mon', 'Fri', 'Sun']);
    expect(screen.getByRole('radio', { name: 'In 2 weeks' })).toBeChecked();
    expect(screen.getByText('Your pro comes on 3 of these days each week.')).toBeInTheDocument();
    for (const day of ['Mon', 'Fri', 'Sun']) await user().click(screen.getByRole('checkbox', { name: day }));
    expect(ticked()).toEqual([]);
  });

  it('switches the plan in the dropdown with the mouse: price and options follow, the rest stays', async () => {
    builderApi();
    const { router } = renderWithRouter('/plans', '/plans/plan-lawn');
    const combobox = await picker();
    expect(combobox).toHaveTextContent('Lawn care');
    expect(combobox).toHaveTextContent('from €41.65/mo');
    expect(combobox).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user().click(screen.getByRole('radio', { name: 'Small' }));
    await user().click(screen.getByRole('radio', { name: '3× a week' }));
    await user().click(screen.getByRole('checkbox', { name: /Hedge trimming/ }));
    await toSchedule();
    await user().click(screen.getByRole('checkbox', { name: 'Tue' }));
    await user().click(screen.getByRole('radio', { name: 'Afternoon' }));
    await user().click(screen.getByRole('radio', { name: 'Next week' }));
    await user().type(screen.getByLabelText('Notes for the pro'), 'Dog');
    await backToPlan();

    await user().click(screen.getByRole('combobox', { name: 'Plan' }));
    const options = within(screen.getByRole('listbox', { name: 'Plan' })).getAllByRole('option');
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    expect(options[1]).toHaveTextContent('Home cleaning');
    expect(options[1]).toHaveTextContent('from €58.65/mo');
    await user().click(options[1] as HTMLElement);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Plan' })).toHaveTextContent('Home cleaning'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Plan' })).toHaveFocus();
    expect(router.state.location.pathname).toBe('/plans/plan-clean');
    // Its own frequency, no extra; small every 2 weeks.
    expect(screen.getByRole('radio', { name: 'Every 2 weeks' })).toBeChecked();
    expect(within(price()).getByText('€58.65')).toBeInTheDocument();
    expect(screen.getByText('Included every visit: Kitchen · Bathrooms')).toBeInTheDocument();
    expect(screen.getByText('No extras')).toBeInTheDocument();
    await toSchedule();
    expect(ticked()).toEqual(['Tue']);
    expect(screen.getByRole('radio', { name: 'Afternoon' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Next week' })).toBeChecked();
    expect(screen.getByLabelText('Notes for the pro')).toHaveValue('Dog');
    await backToPlan();
    // Back to Lawn care: not the frequency and extra it had before.
    await user().click(screen.getByRole('combobox', { name: 'Plan' }));
    await user().click(screen.getByRole('option', { name: /Lawn care/ }));
    await waitFor(() => expect(screen.getByRole('radio', { name: '1× a week' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: /Hedge trimming/ })).not.toBeChecked();
    // Switching replaces the page, so Back still leads to Plans.
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/plans');
  });

  it('works by keyboard: arrows, Home, End, typing, Enter, Space and Esc, and closes with a click outside', async () => {
    const third: PublicPlan = { ...lawn, id: 'plan-hedge', name: 'Hedge care' };
    builderApi([lawn, homeAllYear, third]);
    renderAt('/plans/plan-lawn');
    const combobox = await picker();
    const marked = () => document.getElementById(combobox.getAttribute('aria-activedescendant') ?? '')?.textContent;
    combobox.focus();
    const press = (key: string) => fireEvent.keyDown(screen.getByRole('combobox', { name: 'Plan' }), { key });
    press('ArrowDown');
    expect(combobox).toHaveAttribute('aria-expanded', 'true');
    expect(marked()).toContain('Lawn care');
    press('ArrowDown');
    expect(marked()).toContain('Home cleaning');
    press('End');
    expect(marked()).toContain('Hedge care');
    press('ArrowDown');
    expect(marked()).toContain('Hedge care');
    press('Home');
    expect(marked()).toContain('Lawn care');
    press('h');
    press('e');
    expect(marked()).toContain('Hedge care');
    // Esc closes without picking.
    press('Escape');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(combobox).toHaveTextContent('Lawn care');
    expect(combobox).toHaveFocus();
    press(' ');
    press('ArrowDown');
    press('Enter');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Plan' })).toHaveTextContent('Home cleaning'));
    expect(screen.getByRole('combobox', { name: 'Plan' })).toHaveFocus();
    press('Enter');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('explains the sizes in a pop-up, for gardens and for homes, and keeps everything chosen', async () => {
    builderApi();
    renderAt('/plans/plan-lawn');
    await picker();
    await user().click(screen.getByRole('radio', { name: 'Large' }));
    await user().click(screen.getByRole('checkbox', { name: /Hedge trimming/ }));
    const help = screen.getByRole('button', { name: 'Which size should I choose?' });
    await user().click(help);
    let sheet = await screen.findByRole('dialog', { name: 'Which size should I choose?' });
    expect(sheet).toHaveTextContent('Smallunder 100 m²Medium100 to 400 m²Largeover 400 m²');
    expect(sheet).toHaveTextContent('Multiply the length by the width');
    expect(sheet).toHaveTextContent('choose the larger one');
    expect(sheet).toHaveTextContent('What if I choose the wrong size?');
    expect(sheet).toHaveTextContent('Your monthly price never changes by itself.');
    await user().click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(help).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Hedge trimming/ })).toBeChecked();

    await user().click(screen.getByRole('combobox', { name: 'Plan' }));
    await user().click(screen.getByRole('option', { name: /Home cleaning/ }));
    await user().click(await screen.findByRole('button', { name: 'Which size should I choose?' }));
    sheet = await screen.findByRole('dialog', { name: 'Which size should I choose?' });
    expect(sheet).toHaveTextContent('Smallup to 50 m²Medium51 to 100 m²Largeover 100 m²');
    expect(sheet).toHaveTextContent('living area');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked();
  });

  it('shows what is missing before going on, with the cursor in the first field', async () => {
    const api = builderApi();
    api.on('GET /addresses', { body: { addresses: [], max: 10 } });
    const { router } = renderWithRouter('/plans/plan-lawn');
    await picker();
    await toSchedule();
    const next = screen.getByRole('button', { name: 'Continue to payment' });
    expect(next).toBeEnabled();
    await user().click(next);
    expect(screen.getByText('Enter the street and house number where the job is.')).toBeInTheDocument();
    expect(screen.getByText('Choose your postcode.')).toBeInTheDocument();
    expect(screen.getByLabelText('Street and house number')).toHaveFocus();
    expect(router.state.location.pathname).toBe('/plans/plan-lawn/schedule');
    expect(api.calls).not.toContain('POST /subscriptions/quote');
    await user().type(screen.getByLabelText('Street and house number'), '5 Oak Road');
    await user().selectOptions(screen.getByLabelText('Postcode'), '10115');
    await user().click(next);
    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
  });

  /** A season of one month, three months from now, and its first day. */
  const laterSeason = () => {
    const now = new Date();
    const index = now.getUTCFullYear() * 12 + now.getUTCMonth() + 3;
    const month = (index % 12) + 1;
    const first = `${Math.floor(index / 12)}-${String(month).padStart(2, '0')}-01`;
    return { month, first, plan: { ...lawn, seasonal: true, seasonFrom: month, seasonTo: month } };
  };

  it('says clearly that a plan is out of season and lets the customer go on, without a start to choose (D124)', async () => {
    const { plan, first, month } = laterSeason();
    const api = builderApi([plan, homeAllYear]);
    const billingStartsAt = `${first}T10:00:00.000Z`;
    api.on('POST /subscriptions/quote', { body: { ...quoted, firstVisitOn: first, billingStartsAt, seasonStartsOn: first } });
    saveDraft('u-customer', draftOf({ start: 'in_2_weeks' }));
    renderAt('/plans/plan-lawn');
    await picker();
    expect(screen.getByText('This plan is currently out of season.')).toBeInTheDocument();
    const text = screen.getByText(/This plan is available from/);
    expect(text).toHaveTextContent(`from ${monthName(month)} to ${monthName(month)}`);
    expect(text).toHaveTextContent(`your plan will automatically start in ${monthAndYear(first)}. You will not be charged until your plan begins`);
    // Before everything else in the form.
    expect(screen.getByText('This plan is currently out of season.').compareDocumentPosition(screen.getByRole('combobox', { name: 'Plan' }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await toSchedule();
    expect(screen.queryByRole('group', { name: 'Start' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Start' })).toHaveTextContent(`Automatically, when the season begins in ${monthAndYear(first)}.`);

    await user().click(screen.getByRole('button', { name: 'Continue to payment' }));
    const card = await screen.findByRole('region', { name: 'Lawn care' });
    const date = longDate(billingStartsAt, 'Europe/Berlin');
    expect(api.bodies['POST /subscriptions/quote']).toMatchObject({ start: 'asap' });
    expect(card).toHaveTextContent(`Start date (first visit)${longDate(first, 'UTC')}`);
    expect(card).toHaveTextContent(`First payment${date}`);
    expect(screen.getByText(new RegExp(`Nothing is charged today; your first payment is on ${date}`))).toBeInTheDocument();
    const sub = subscription({ seasonal: true, seasonFrom: month, seasonTo: month, startedAt: null, billingStartsAt, firstVisitOn: first, nextVisitAt: billingStartsAt });
    api.on('POST /subscriptions', { status: 201, body: { subscription: sub, payment: null } });
    await agree();
    await user().click(screen.getByRole('button', { name: `Subscribe — first charge on ${date}` }));
    expect(await screen.findByRole('heading', { name: 'Lawn care is booked for the season' })).toBeInTheDocument();
    const done = screen.getByLabelText('Your new plan');
    expect(done).toHaveTextContent(`Start date (first visit)${date}`);
    expect(done).toHaveTextContent(`First payment${date}`);
    expect(screen.getByText(`Nothing is charged today. Your plan starts and your first payment is made on ${date}.`)).toBeInTheDocument();
  });

  it('shows the banner only for the plan that is out of season, when switching plans', async () => {
    const { plan } = laterSeason();
    builderApi([plan, homeAllYear]);
    renderAt('/plans/plan-clean');
    await picker();
    expect(screen.queryByText('This plan is currently out of season.')).not.toBeInTheDocument();
    await toSchedule();
    expect(screen.getByRole('group', { name: 'Start' })).toBeInTheDocument();
    await backToPlan();
    await user().click(await picker());
    await user().click(screen.getByRole('option', { name: /Lawn care/ }));
    expect(await screen.findByText('This plan is currently out of season.')).toBeInTheDocument();
    await toSchedule();
    expect(screen.queryByRole('group', { name: 'Start' })).not.toBeInTheDocument();
  });

  it('knows the next season and the starts inside it by the rule of the API (D124)', () => {
    const summer = { seasonal: true, seasonFrom: 4, seasonTo: 9 };
    for (const [today, start] of [
      ['2026-12-03', '2027-04-01'],
      ['2027-01-15', '2027-04-01'],
      ['2027-03-31', '2027-04-01'],
      ['2027-04-01', null],
      ['2027-09-29', null],
      ['2027-09-30', '2028-04-01'],
      ['2027-10-01', '2028-04-01'],
    ] as const) {
      expect([today, seasonStart(today, summer)]).toEqual([today, start]);
    }
    expect(seasonStart('2026-12-03', { seasonal: false, seasonFrom: null, seasonTo: null })).toBeNull();
    expect(startInSeason('2027-09-20', summer, 'next_week')).toBe(true);
    expect(startInSeason('2027-09-20', summer, 'in_2_weeks')).toBe(false);
    expect(startInSeason('2027-09-23', summer, 'next_week')).toBe(false);
  });

  it('shows a plan that waits for its season as Scheduled, with its start and first payment (D124)', async () => {
    const { month, first } = laterSeason();
    const at = `${first}T10:00:00.000Z`;
    const waiting = subscription({
      seasonal: true,
      seasonFrom: month,
      seasonTo: month,
      startedAt: null,
      billingStartsAt: at,
      currentPeriodEnd: at,
      nextVisitAt: at,
      visits: [visit({ startsAt: at, endsAt: `${first}T11:00:00.000Z` })],
    });
    const api = fakeApi(users.customer);
    api.on('GET /subscriptions/sub-1', { body: { subscription: waiting } });
    renderAt('/my-plans/sub-1');
    const date = longDate(at, 'Europe/Berlin');
    expect(await screen.findByText(`Your plan starts with the season, on ${date}. You will not be charged before then.`)).toBeInTheDocument();
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Skip the visit on/ })).toBeInTheDocument();
  });

  it('keeps everything through a reload, for the same account only', async () => {
    builderApi();
    const first = renderAt('/plans/plan-lawn');
    await picker();
    await user().click(screen.getByRole('radio', { name: 'Small' }));
    await toSchedule();
    await user().click(screen.getByRole('checkbox', { name: 'Fri' }));
    await user().type(screen.getByLabelText('Notes for the pro'), 'Dog');
    first.unmount();
    // A reload on the schedule step keeps it, and so does the plan step.
    const second = renderAt('/plans/plan-lawn/schedule');
    await days();
    expect(ticked()).toEqual(['Fri']);
    expect(screen.getByLabelText('Notes for the pro')).toHaveValue('Dog');
    await backToPlan();
    expect(screen.getByRole('radio', { name: 'Small' })).toBeChecked();
    second.unmount();

    // Nothing about paying or the terms is kept.
    expect(window.sessionStorage.getItem('misk.planDraft')).not.toMatch(/payment|terms|card|agree/i);
    saveDraft('someone-else', draftOf({ notes: 'Their gate code' }));
    renderAt('/plans/plan-lawn');
    await picker();
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked();
    await toSchedule();
    expect(screen.getByLabelText('Notes for the pro')).toHaveValue('');
    expect(window.sessionStorage.getItem('misk.planDraft')).toBeNull();
  });

  it('is forgotten on signing out', async () => {
    saveDraft('u-customer', draftOf());
    fakeApi(null);
    renderAt('/plans/plan-lawn');
    await waitFor(() => expect(window.sessionStorage.getItem('misk.planDraft')).toBeNull());
  });

  it('reads only a draft it could have written, and works without storage', async () => {
    const good = draftOf();
    expect(parseDraft(good)).toEqual(good);
    for (const bad of [
      null,
      'x',
      {},
      { ...good, size: 'XL' },
      { ...good, frequency: 'daily' },
      { ...good, days: [8] },
      { ...good, days: [1, 1] },
      { ...good, days: 'Mon' },
      { ...good, start: 'now' },
      { ...good, timeWindow: 'night' },
      { ...good, address: 'x'.repeat(201) },
      { ...good, withAddon: 1 },
      { ...good, ready: 'yes' },
    ]) {
      expect(parseDraft(bad)).toBeNull();
    }
    expect(parseDraft({ ...good, acceptTerms: true, paymentMethod: { type: 'card' } })).toEqual(good);
    window.sessionStorage.setItem('misk.planDraft', '{broken');
    expect(loadDraft('u-customer')).toBeNull();

    const broken = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('sessionStorage', { getItem: broken, setItem: broken, removeItem: broken });
    builderApi();
    renderAt('/plans/plan-lawn');
    await picker();
    await user().click(screen.getByRole('radio', { name: 'Small' }));
    await toPayment();
    await user().click(await screen.findByRole('button', { name: 'Edit plan' }));
    await days();
    await backToPlan();
    expect(screen.getByRole('radio', { name: 'Small' })).toBeChecked();
    vi.unstubAllGlobals();
  });
});

describe('Plan payment page (D120)', () => {
  const summary = () => screen.findByRole('region', { name: 'Lawn care' });
  const created = subscription({
    frequency: 'twice_weekly',
    days: [2, 4],
    priceCents: 13407,
    nextVisitAt: '2030-06-04T11:00:00.000Z',
    minTermEndsAt: '2030-09-03T10:00:00.000Z',
    billingStartsAt: quoted.billingStartsAt,
    startedAt: null,
  });

  it("shows the plan with the server's days, price and first charge, takes the terms, and subscribes to exactly that", async () => {
    const api = builderApi();
    api.on('POST /subscriptions', { status: 201, body: { subscription: created, payment: null } });
    const { router } = renderWithRouter('/plans', '/plans/plan-lawn');
    await picker();
    await user().click(screen.getByRole('radio', { name: '2× a week' }));
    await user().click(screen.getByRole('radio', { name: 'Large' }));
    await user().click(screen.getByRole('checkbox', { name: /Hedge trimming/ }));
    await toSchedule();
    for (const day of ['Tue', 'Thu', 'Sat']) await user().click(screen.getByRole('checkbox', { name: day }));
    await user().click(screen.getByRole('radio', { name: 'Afternoon' }));
    await user().click(screen.getByRole('radio', { name: 'In 2 weeks' }));
    await user().type(screen.getByLabelText('Notes for the pro'), 'Dog');
    await toPayment();

    const card = await summary();
    expect(router.state.location.pathname).toBe('/plans/plan-lawn/payment');
    expect(api.bodies['POST /subscriptions/quote']).toEqual({
      planId: 'plan-lawn',
      frequency: 'twice_weekly',
      size: 'L',
      preferredDays: [2, 4, 6],
      timeWindow: 'afternoon',
      start: 'in_2_weeks',
      postcode: '10115',
      withAddon: true,
    });
    for (const line of [
      'How often2× a week',
      'SizeLarge',
      'ExtrasHedge trimming',
      'Visit daysTue & Thu',
      'Time of dayAfternoon',
      'First visitTue 4 Jun',
      'Address12 Linden Street, 10115',
      'Price a month€134.07',
      'Price per visitabout €15.41',
      'First chargeTue 4 Jun',
      'Minimum term3 months',
      'Your card is charged on Tue 4 Jun, then every month on that date.',
    ]) {
      expect(card).toHaveTextContent(line);
    }
    expect(card).not.toHaveTextContent('Not all of your preferred days');
    const steps = screen.getByRole('list', { name: 'Steps to subscribe' });
    expect(within(steps).getByText('Payment')).toHaveAttribute('aria-current', 'step');
    const pay = screen.getByRole('group', { name: 'Pay with' });
    for (const way of [/Apple Pay/, /Google Pay/]) expect(within(pay).getByRole('radio', { name: way })).toBeInTheDocument();
    expect(within(pay).getByRole('radio', { name: /Another card/ })).toBeChecked();

    expect(screen.getByRole('button', { name: 'Accept the terms to subscribe' })).toBeDisabled();
    await user().click(screen.getByRole('button', { name: 'subscription terms' }));
    const terms = await screen.findByRole('dialog', { name: 'Subscription terms' });
    expect(terms).toHaveTextContent("Minimum term: 3 months, then cancel with 30 days' notice");
    expect(terms).toHaveTextContent('A skipped visit is still part of the monthly price: nothing is refunded.');
    await user().click(within(terms).getByRole('button', { name: 'Close' }));
    await agree();
    await user().click(screen.getByRole('button', { name: 'Subscribe — first charge on Tue 4 Jun' }));
    expect(await screen.findByRole('heading', { name: 'Lawn care is active' })).toBeInTheDocument();
    expect(api.bodies['POST /subscriptions']).toEqual({
      planId: 'plan-lawn',
      frequency: 'twice_weekly',
      size: 'L',
      days: [2, 4],
      timeWindow: 'afternoon',
      start: 'in_2_weeks',
      address: '12 Linden Street',
      postcode: '10115',
      notes: 'Dog',
      withAddon: true,
      paymentMethod: { type: 'new_card' },
      expected: { firstVisitOn: quoted.firstVisitOn, chargeNow: quoted.chargeNow, priceCents: quoted.priceCents },
      acceptTerms: true,
    });
    const done = screen.getByLabelText('Your new plan');
    expect(done).toHaveTextContent('First visitTue 4 Jun, morning');
    expect(done).toHaveTextContent('Your proDaniel');
    expect(done).toHaveTextContent('Billing€134.07 monthly · Card');
    expect(done).toHaveTextContent(`First charge${dayName(quoted.billingStartsAt, 'Europe/Berlin')}`);
    // The choices are forgotten, and neither Back nor Forward reaches a form that could subscribe again.
    expect(window.sessionStorage.getItem('misk.planDraft')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/plans');
    await act(() => router.navigate(-1));
    expect(await days()).toBeInTheDocument();
    expect(ticked()).toEqual([]);
    await act(() => router.navigate(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/plans/plan-lawn'));
    expect(api.calls.filter((c) => c === 'POST /subscriptions')).toHaveLength(1);
  });

  it('opens My plan from the summary', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('POST /subscriptions', { status: 201, body: { subscription: created, payment: null } });
    api.on('GET /subscriptions/sub-1', { body: { subscription: created } });
    renderAt('/plans/plan-lawn/payment');
    await agree();
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    await user().click(await screen.findByRole('button', { name: 'See my visits' }));
    expect(await screen.findByRole('heading', { name: 'My plan' })).toBeInTheDocument();
  });

  it('charges today when the first visit is tomorrow, at the price the server answers', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('POST /subscriptions/quote', { body: { ...quoted, chargeNow: true, priceCents: 14000 } });
    renderAt('/plans/plan-lawn/payment');
    const card = await summary();
    expect(card).toHaveTextContent('First chargeToday');
    expect(card).toHaveTextContent('Your card is charged today, as your first visit is tomorrow, then every month on that date.');
    expect(card).toHaveTextContent('Price a month€140');
    await agree();
    expect(screen.getByRole('button', { name: 'Subscribe · €140/month' })).toBeEnabled();
  });

  it('says so when the preferred days are not free, before paying', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf({ days: [1, 5] }));
    api.on('POST /subscriptions/quote', { body: { ...quoted, preferredDaysMet: false } });
    renderAt('/plans/plan-lawn/payment');
    expect(await summary()).toHaveTextContent('Not all of your preferred days are free. Your pro can come on these days instead.');
  });

  it('keeps every choice when going back to edit the plan, also with Back and Forward, and the way to pay', async () => {
    builderApi();
    const { router } = renderWithRouter('/plans', '/plans/plan-lawn');
    await picker();
    await user().click(screen.getByRole('radio', { name: 'Small' }));
    await toSchedule();
    for (const day of ['Mon', 'Fri']) await user().click(screen.getByRole('checkbox', { name: day }));
    await user().clear(screen.getByLabelText('Street and house number'));
    await user().type(screen.getByLabelText('Street and house number'), '5 Oak Road');
    await toPayment();
    await user().click(await screen.findByRole('radio', { name: /Google Pay/ }));
    const same = () => {
      expect(ticked()).toEqual(['Mon', 'Fri']);
      expect(screen.getByLabelText('Street and house number')).toHaveValue('5 Oak Road');
      expect(screen.getByLabelText('Postcode')).toHaveValue('10115');
    };
    // Edit plan and Back lead to the schedule step, the one before payment (D128).
    await user().click(screen.getByRole('button', { name: 'Edit plan' }));
    await days();
    same();
    await act(() => router.navigate(1));
    expect(await screen.findByRole('radio', { name: /Google Pay/ })).toBeChecked();
    await user().click(screen.getByRole('button', { name: 'Back' }));
    await days();
    same();
    await backToPlan();
    expect(screen.getByRole('radio', { name: 'Small' })).toBeChecked();
    // Each Back went back in the history rather than adding to it.
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/plans');
  });

  it('survives a reload on the payment page, with the terms to accept again', async () => {
    builderApi();
    saveDraft('u-customer', draftOf());
    renderAt('/plans/plan-lawn/payment');
    expect(await summary()).toHaveTextContent('Visit daysTue & Thu');
    expect(screen.getByRole('checkbox', { name: 'I agree to the subscription terms' })).not.toBeChecked();
  });

  for (const [name, draft, owner] of [
    ['without a draft', null, 'u-customer'],
    ['with a draft that never went on to payment', draftOf({ ready: false }), 'u-customer'],
    ['without an address', draftOf({ address: ' ' }), 'u-customer'],
    ['with a postcode no longer served', draftOf({ postcode: '99999' }), 'u-customer'],
    ['with a draft of another plan', draftOf({ planId: 'plan-clean' }), 'u-customer'],
    ["with another account's draft", draftOf(), 'someone-else'],
  ] as const) {
    it(`sends a direct visit ${name} to the builder`, async () => {
      const api = builderApi();
      if (draft) saveDraft(owner, draft);
      const { router } = renderWithRouter('/plans/plan-lawn/payment');
      await picker();
      expect(router.state.location.pathname).toBe('/plans/plan-lawn');
      expect(api.calls).not.toContain('POST /subscriptions/quote');
    });
  }

  it('shows a quote that could not be loaded, and tries again', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('POST /subscriptions/quote', { status: 500, body: { error: 'internal' } });
    renderAt('/plans/plan-lawn/payment');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    api.on('POST /subscriptions/quote', { body: quoted });
    await user().click(retry);
    expect(await summary()).toHaveTextContent('Visit daysTue & Thu');
  });

  it('says when no pro is free or the season ends first, with the way back to the plan', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('POST /subscriptions/quote', { status: 409, body: { error: 'no_pro_available' } });
    const first = renderAt('/plans/plan-lawn/payment');
    expect(await screen.findByRole('alert')).toHaveTextContent('No pro near you is free for this plan then.');
    expect(screen.queryByRole('group', { name: 'Pay with' })).not.toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Back to your plan' }));
    await days();
    expect(ticked()).toEqual(['Tue', 'Thu']);
    first.unmount();
    api.on('POST /subscriptions/quote', { status: 409, body: { error: 'off_season' } });
    renderAt('/plans/plan-lawn/payment');
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose another start.');
  });

  it('fetches new days when they were taken meanwhile, and never subscribes to them by itself', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    renderAt('/plans/plan-lawn/payment');
    await agree();
    api.on('POST /subscriptions', { status: 409, body: { error: 'no_pro_available' } });
    api.on('POST /subscriptions/quote', { body: { ...quoted, days: [3, 6], preferredDaysMet: false } });
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    expect(await screen.findByText('Those days were taken just now. Please check the new days before you subscribe.')).toBeInTheDocument();
    expect(await summary()).toHaveTextContent('Visit daysWed & Sat');
    expect(api.calls.filter((c) => c === 'POST /subscriptions')).toHaveLength(1);
    expect(api.calls.filter((c) => c === 'POST /subscriptions/quote')).toHaveLength(2);
    // The terms are asked for again, then the new days are sent.
    expect(screen.getByRole('button', { name: 'Accept the terms to subscribe' })).toBeDisabled();
    api.on('POST /subscriptions', { status: 201, body: { subscription: created, payment: null } });
    await agree();
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    await screen.findByRole('heading', { name: 'Lawn care is active' });
    expect(api.bodies['POST /subscriptions']).toMatchObject({ days: [3, 6] });
  });

  it('shows the new price and dates when they changed while the page was open, and asks for the terms again', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    renderAt('/plans/plan-lawn/payment');
    await agree();
    api.on('POST /subscriptions', { status: 409, body: { error: 'quote_changed' } });
    api.on('POST /subscriptions/quote', { body: { ...quoted, priceCents: 12345 } });
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    expect(await screen.findByText('The price or the dates have changed. Please check them before you subscribe.')).toBeInTheDocument();
    expect(api.bodies['POST /subscriptions']).toMatchObject({
      expected: { firstVisitOn: quoted.firstVisitOn, chargeNow: quoted.chargeNow, priceCents: quoted.priceCents },
    });
    expect(await summary()).toHaveTextContent('€123.45');
    expect(screen.getByRole('button', { name: 'Accept the terms to subscribe' })).toBeDisabled();
    expect(api.calls.filter((c) => c === 'POST /subscriptions')).toHaveLength(1);
  });

  it('subscribes once on a double click', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    let finish: () => void = () => undefined;
    api.on('POST /subscriptions', () => new Promise((resolve) => (finish = () => resolve({ status: 201, body: { subscription: created, payment: null } }))));
    renderAt('/plans/plan-lawn/payment');
    await agree();
    const form = screen.getByRole('button', { name: /^Subscribe/ }).closest('form') as HTMLFormElement;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    fireEvent.submit(form);
    await waitFor(() => expect(api.calls).toContain('POST /subscriptions'));
    act(() => finish());
    expect(await screen.findByRole('heading', { name: 'Lawn care is active' })).toBeInTheDocument();
    expect(api.calls.filter((c) => c === 'POST /subscriptions')).toHaveLength(1);
  });

  it('shows My plan when the customer went back while the plan was being made', async () => {
    const api = builderApi();
    api.on('GET /subscriptions/sub-1', { body: { subscription: created } });
    let finish: () => void = () => undefined;
    api.on('POST /subscriptions', () => new Promise((resolve) => (finish = () => resolve({ status: 201, body: { subscription: created, payment: null } }))));
    const { router } = renderWithRouter('/plans/plan-lawn');
    await picker();
    await toPayment();
    await agree();
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    await waitFor(() => expect(api.calls).toContain('POST /subscriptions'));
    await act(() => router.navigate(-1));
    act(() => finish());
    await waitFor(() => expect(router.state.location.pathname).toBe('/my-plans/sub-1'));
    expect(window.sessionStorage.getItem('misk.planDraft')).toBeNull();
  });

  const visa = { id: 'pm_card_visa', brand: 'visa', last4: '4242', expMonth: 8, expYear: 2030 };

  it('pays with a saved card and says so on the summary', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('GET /payment-methods', { body: { cards: [visa], cardsAvailable: true, last: null, publishableKey: null } });
    api.on('POST /subscriptions', { status: 201, body: { subscription: subscription(), payment: null } });
    renderAt('/plans/plan-lawn/payment');
    expect(await screen.findByRole('radio', { name: /Visa •••• 4242/ })).toBeChecked();
    await agree();
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    expect(await screen.findByText('€64 monthly · Visa •••• 4242')).toBeInTheDocument();
    expect(api.bodies['POST /subscriptions']).toMatchObject({ paymentMethod: { type: 'card', cardId: 'pm_card_visa' }, acceptTerms: true });
  });

  it('confirms a saved card with the bank, then asks the server to check it (D91)', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('GET /payment-methods', { body: { cards: [visa], cardsAvailable: true, last: null, publishableKey: 'pk_test_1' } });
    const waiting = subscription({ status: 'awaiting_payment', visits: [] });
    api.on('POST /subscriptions', {
      status: 201,
      body: { subscription: waiting, payment: { clientSecret: 'seti_1_secret', publishableKey: 'pk_test_1', confirm: 'setup' } },
    });
    api.on('POST /subscriptions/sub-1/payment/check', { body: { subscription: subscription() } });
    renderAt('/plans/plan-lawn/payment');
    await agree();
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    expect(await screen.findByRole('heading', { name: 'Lawn care is active' })).toBeInTheDocument();
    expect(stripe.handleNextAction).toHaveBeenCalledTimes(1);
    expect(api.calls).toContain('POST /subscriptions/sub-1/payment/check');
  });

  for (const confirm of ['setup', 'payment'] as const) {
    it(`${confirm === 'setup' ? 'only sets up' : 'pays with'} a new card when the first charge is ${confirm === 'setup' ? 'later' : 'today'} (D91)`, async () => {
      const api = builderApi();
      saveDraft('u-customer', draftOf());
      api.on('POST /subscriptions/quote', { body: { ...quoted, chargeNow: confirm === 'payment' } });
      const waiting = subscription({ status: 'awaiting_payment', startedAt: null, billingStartsAt: quoted.billingStartsAt, visits: [] });
      api.on('POST /subscriptions', {
        status: 201,
        body: { subscription: waiting, payment: { clientSecret: 'secret_1', publishableKey: 'pk_test_1', confirm } },
      });
      api.on('POST /subscriptions/sub-1/payment/check', { body: { subscription: subscription() } });
      renderAt('/plans/plan-lawn/payment');
      await agree();
      await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
      await user().click(await screen.findByRole('button', { name: confirm === 'setup' ? 'Save my card — first charge on Tue 4 Jun' : /€64\/month/ }));
      expect(await screen.findByRole('heading', { name: 'Lawn care is active' })).toBeInTheDocument();
      expect(stripe.confirmSetup).toHaveBeenCalledTimes(confirm === 'setup' ? 1 : 0);
      expect(stripe.confirmPayment).toHaveBeenCalledTimes(confirm === 'setup' ? 0 : 1);
    });

    it(`${confirm === 'setup' ? 'sets up' : 'pays with'} the wallet card as the first charge needs (D91)`, async () => {
      const api = builderApi();
      saveDraft('u-customer', draftOf());
      api.on('POST /subscriptions/quote', { body: { ...quoted, chargeNow: confirm === 'payment' } });
      api.on('GET /payment-methods', { body: { cards: [], cardsAvailable: true, last: null, publishableKey: 'pk_test_1' } });
      const waiting = subscription({ status: 'awaiting_payment', startedAt: null, visits: [] });
      api.on('POST /subscriptions', {
        status: 201,
        body: { subscription: waiting, payment: { clientSecret: 'secret_1', publishableKey: 'pk_test_1', confirm } },
      });
      api.on('POST /subscriptions/sub-1/payment/check', { body: { subscription: subscription() } });
      renderAt('/plans/plan-lawn/payment');
      await user().click(await screen.findByRole('radio', { name: /Apple Pay/ }));
      expect(screen.queryByRole('button', { name: 'Pay with wallet' })).not.toBeInTheDocument();
      await agree();
      await user().click(screen.getByRole('button', { name: 'Pay with wallet' }));
      expect(await screen.findByRole('heading', { name: 'Lawn care is active' })).toBeInTheDocument();
      expect(api.bodies['POST /subscriptions']).toMatchObject({ paymentMethod: { type: 'apple_pay' } });
      const [used, other] = confirm === 'setup' ? [stripe.confirmSetup, stripe.confirmPayment] : [stripe.confirmPayment, stripe.confirmSetup];
      expect(used).toHaveBeenCalledWith(expect.objectContaining({ clientSecret: 'secret_1' }));
      expect(other).not.toHaveBeenCalled();
    });
  }

  it('goes on with the same plan when the wallet failed after it was made', async () => {
    const api = builderApi();
    saveDraft('u-customer', draftOf());
    api.on('GET /payment-methods', { body: { cards: [], cardsAvailable: true, last: null, publishableKey: 'pk_test_1' } });
    const waiting = subscription({ status: 'awaiting_payment', startedAt: null, visits: [] });
    api.on('POST /subscriptions', {
      status: 201,
      body: { subscription: waiting, payment: { clientSecret: 'secret_1', publishableKey: 'pk_test_1', confirm: 'setup' } },
    });
    api.on('POST /subscriptions/sub-1/payment/check', { body: { subscription: subscription() } });
    stripe.confirmSetup.mockImplementationOnce(async () => ({ error: { message: 'Your card was declined.' } }));
    renderAt('/plans/plan-lawn/payment');
    await user().click(await screen.findByRole('radio', { name: /Apple Pay/ }));
    await agree();
    await user().click(screen.getByRole('button', { name: 'Pay with wallet' }));
    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit plan' })).not.toBeInTheDocument();
    await user().click(screen.getByRole('radio', { name: /Another card/ }));
    await user().click(screen.getByRole('button', { name: /^Subscribe/ }));
    await user().click(await screen.findByRole('button', { name: /^Save my card/ }));
    expect(await screen.findByRole('heading', { name: 'Lawn care is active' })).toBeInTheDocument();
    expect(api.calls.filter((c) => c === 'POST /subscriptions')).toHaveLength(1);
  });
});

describe('My plan (D90)', () => {
  function planApi(overrides: Partial<Subscription> = {}) {
    const api = fakeApi(users.customer);
    api.on('GET /subscriptions/sub-1', { body: { subscription: subscription(overrides) } });
    api.on('GET /subscriptions/sub-1/pause-options', {
      body: {
        earliestStartOn: '2027-03-01',
        latestStartOn: '2027-12-31',
        latestEndOn: '2028-01-28',
        noticeDays: 7,
        maxPauseWeeks: 4,
        weeksLeftThisYear: 4,
        weeksLeft: { '2027': 4 },
        visitCreditCents: 1488,
        visitStarts: ['2027-03-02T07:00:00.000Z', '2027-03-09T07:00:00.000Z'],
        reason: null,
      },
    });
    return api;
  }

  const row = (card: HTMLElement, name: string) =>
    within(card)
      .getAllByRole('term')
      .find((term) => term.textContent === name)?.nextElementSibling as HTMLElement;

  it('shows the plan at a glance: name, price, how often, length, days, and a row for everything else (D125)', async () => {
    planApi({ pauseWeeksUsedThisYear: 1 });
    renderAt('/my-plans/sub-1');
    const card = await screen.findByRole('region', { name: 'Lawn care' });
    expect(card).toHaveTextContent('€64/month');
    expect(card).toHaveTextContent('1× a week · 1 h · Tue · morning');
    expect(within(card).getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Included',
      'Next charge',
      'Paid with',
      'Minimum term',
      'Holiday pause',
      'Receipts',
    ]);
    expect(row(card, 'Included')).toHaveTextContent('Mow, Edge, Blow paths, Hedge trimming');
    expect(row(card, 'Next charge')).toHaveTextContent('Tue 12 Jan');
    expect(row(card, 'Paid with')).toHaveTextContent('Visa •••• 4242');
    expect(row(card, 'Minimum term')).toHaveTextContent("Until 12 Feb 2027Minimum term: 3 months, then cancel with 30 days' notice");
    expect(row(card, 'Holiday pause')).toHaveTextContent("1 of 4 weeks used this yearAway? Pause visits for up to 4 weeks a year, with 7 days' notice.");
    expect(appbar()).toHaveTextContent('Active');
  });

  it.each([
    ['a card in a wallet', { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' }, 'Apple Pay (Mastercard •••• 4444)'],
    ['Link, which has no card number', { brand: 'link', last4: null, wallet: null }, 'Link'],
    ['a SEPA Direct Debit account', { brand: 'sepa_debit', last4: '3000', wallet: null }, 'SEPA •••• 3000'],
    ['PayPal', { brand: 'paypal', last4: null, wallet: null }, 'PayPal'],
    ['nothing known yet', null, '–'],
  ] as const)('names %s under Paid with (D168)', async (_name, paymentMethod, text) => {
    planApi({ paymentMethod });
    renderAt('/my-plans/sub-1');
    const card = await screen.findByRole('region', { name: 'Lawn care' });
    expect(row(card, 'Paid with').querySelector('span')).toHaveTextContent(new RegExp(`^${text.replace(/[()•]/g, '\\$&')}$`));
  });

  it('changes the payment method and comes back to the plan', async () => {
    const api = planApi();
    api.on('GET /account/cards', { body: { cards: [], defaultCardId: null, planCardIds: [], publishableKey: null } });
    renderAt('/my-plans/sub-1');
    await user().click(await screen.findByRole('link', { name: 'Change the payment method' }));
    expect(await screen.findByRole('heading', { name: 'Payment methods' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/my-plans/sub-1');
  });

  it('lists the receipts of the plan, or says there are none or that they could not be loaded', async () => {
    const api = planApi();
    api.on('GET /subscriptions/sub-1/receipts', { status: 502, body: { error: 'payment_unavailable' } });
    renderAt('/my-plans/sub-1');
    const view = await screen.findByRole('button', { name: 'View the receipts' });
    await user().click(view);
    const sheet = screen.getByRole('dialog', { name: 'Receipts' });
    const retry = await within(sheet).findByRole('button', { name: 'Try again' });
    api.on('GET /subscriptions/sub-1/receipts', {
      body: {
        receipts: [
          { id: 'in_2', number: 'M-2', paidAt: '2026-12-12T09:00:00.000Z', amountCents: 6400, pdfUrl: 'https://pay.example/in_2.pdf' },
          { id: 'in_1', number: null, paidAt: '2026-11-12T09:00:00.000Z', amountCents: 4912, pdfUrl: null },
        ],
      },
    });
    await user().click(retry);
    const link = await within(sheet).findByRole('link', { name: 'Open the receipt of 12 Dec 2026 as a PDF' });
    expect(link).toHaveAttribute('href', 'https://pay.example/in_2.pdf');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(sheet).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('€64 · M-2'), '12 Nov 2026€49.12']);
    await user().click(within(sheet).getByRole('button', { name: 'Close' }));
    api.on('GET /subscriptions/sub-1/receipts', { body: { receipts: [] } });
    await user().click(view);
    expect(await screen.findByText('No month has been paid yet.')).toBeInTheDocument();
  });

  it('highlights the next visit with who comes, the chat, and Move, Skip and Pause side by side (D125)', async () => {
    planApi({ unreadMessages: 2, visits: [visit({ proName: 'Ben' }), visit({ id: 'v2', startsAt: future(10), endsAt: future(10, 1) })] });
    renderAt('/my-plans/sub-1');
    const card = await screen.findByRole('region', { name: 'Next visit' });
    expect(card).toHaveTextContent(dayName(future(3), 'Europe/Berlin'));
    expect(card).toHaveTextContent(/\d\d:\d\d – \d\d:\d\d/);
    // A stand-in comes this time; the chat is with the regular pro.
    expect(card).toHaveTextContent('Ben');
    expect(within(card).getByRole('link', { name: 'Chat with Daniel, 2 new messages' })).toHaveAttribute('href', '/my-plans/sub-1/chat');
    const buttons = within(card).getAllByRole('button');
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Move', 'Skip', 'Pause']);
    expect(new Set(buttons.map((b) => b.className.trim())).size).toBe(1);
    // It is not listed a second time.
    expect(within(screen.getByRole('region', { name: 'Upcoming visits' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('chats with the regular pro of the plan', async () => {
    const api = planApi();
    api.on('GET /subscriptions/sub-1/chat', { body: { chat: { planName: 'Lawn care', otherName: 'Daniel', otherPhotoId: null } } });
    api.on('GET /subscriptions/sub-1/messages', { body: { messages: [], canWrite: true } });
    api.on('POST /subscriptions/sub-1/messages', {
      status: 201,
      body: { message: { id: '1', from: 'customer', body: 'Hello', photoId: null, createdAt: '2026-12-03T09:00:00.000Z', readAt: null } },
    });
    renderAt('/my-plans/sub-1');
    await user().click(await screen.findByRole('link', { name: 'Chat with Daniel' }));
    await user().type(await screen.findByLabelText('Message to Daniel'), 'Hello');
    await user().click(screen.getByRole('button', { name: 'Send' }));
    expect(api.bodies['POST /subscriptions/sub-1/messages']).toEqual({ body: 'Hello' });
    expect(await within(screen.getByRole('log')).findByText('Hello')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/my-plans/sub-1');
  });

  it('keeps an ended chat readable', async () => {
    const api = planApi();
    api.on('GET /subscriptions/sub-1/chat', { body: { chat: { planName: 'Lawn care', otherName: 'Daniel', otherPhotoId: null } } });
    api.on('GET /subscriptions/sub-1/messages', { body: { messages: [], canWrite: false } });
    renderAt('/my-plans/sub-1/chat');
    expect(await screen.findByText(/This chat is closed: you can write while the plan is running/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Message to Daniel')).not.toBeInTheDocument();
  });

  it('says the visits are on hold when the first monthly payment failed (D91)', async () => {
    planApi({ status: 'past_due', startedAt: null });
    renderAt('/my-plans/sub-1');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your first monthly payment did not go through, so your visits are on hold until it does.',
    );
  });

  it('finishes a card set-up from My plan and asks the server to check the card (D91)', async () => {
    const api = planApi({ status: 'awaiting_payment', startedAt: null, billingStartsAt: '2026-12-01T23:00:00.000Z', visits: [] });
    api.on('GET /subscriptions/sub-1/payment', { body: { payment: { clientSecret: 'seti_1_secret', publishableKey: 'pk_test_1', confirm: 'setup' } } });
    api.on('POST /subscriptions/sub-1/payment/check', { body: { subscription: subscription() } });
    renderAt('/my-plans/sub-1');
    await user().click(await screen.findByRole('button', { name: 'Save my card — first charge on Wed 2 Dec' }));
    await waitFor(() => expect(api.calls).toContain('POST /subscriptions/sub-1/payment/check'));
    expect(stripe.confirmSetup).toHaveBeenCalledTimes(1);
    expect(stripe.confirmPayment).not.toHaveBeenCalled();
  });

  it('lists the other visits of the next 4 weeks in one list, and opens a scheduled one', async () => {
    const later = visit({ id: 'v2', startsAt: future(10), endsAt: future(10, 1) });
    const api = planApi({ visits: [visit(), later, visit({ id: 'far', startsAt: future(35), endsAt: future(35, 1) })], skipsLeftThisMonth: 1 });
    api.on('POST /subscriptions/sub-1/visits/v2/skip', { body: { subscription: subscription({ visits: [visit(), { ...later, status: 'skipped' }] }) } });
    renderAt('/my-plans/sub-1');
    const visits = await screen.findByRole('region', { name: 'Upcoming visits' });
    const item = within(visits).getByRole('listitem');
    expect(item).toHaveTextContent(/\d\d:\d\d – \d\d:\d\d · Daniel · Mow, Edge/);
    expect(visits).toHaveTextContent('Skips left this month: 1');
    expect(visits).toHaveTextContent('A skipped visit is still part of your monthly price: nothing is refunded.');
    await user().click(within(item).getByRole('button'));
    const sheet = screen.getByRole('dialog', { name: 'Plan visit' });
    expect(within(sheet).getByRole('button', { name: /^Move the visit on/ })).toBeEnabled();
    await user().click(within(sheet).getByRole('button', { name: /^Skip the visit on/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(visits).getByRole('listitem')).toHaveTextContent('Skipped');
    expect(within(visits).getByRole('button', { name: /^Undo skipping/ })).toBeInTheDocument();
  });

  it('shows why a visit of the list could not be skipped, in its pop-up', async () => {
    const api = planApi();
    api.on('POST /subscriptions/sub-1/visits/v2/skip', { status: 409, body: { error: 'no_skips_left' } });
    renderAt('/my-plans/sub-1');
    const visits = await screen.findByRole('region', { name: 'Upcoming visits' });
    await user().click(within(within(visits).getByRole('listitem')).getByRole('button'));
    const sheet = screen.getByRole('dialog', { name: 'Plan visit' });
    await user().click(within(sheet).getByRole('button', { name: /^Skip the visit on/ }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('You have already skipped 2 visits in that month.');
  });

  it('keeps a move waiting for the pro, with Withdraw, on the next visit and in the list', async () => {
    const pendingMove = { toStartsAt: future(4), toEndsAt: future(4, 1), respondBy: future(2) };
    const api = planApi({ visits: [visit({ pendingMove }), visit({ id: 'v2', startsAt: future(10), endsAt: future(10, 1), pendingMove })] });
    api.on('POST /subscriptions/sub-1/visits/v1/move/withdraw', { body: { subscription: subscription() } });
    renderAt('/my-plans/sub-1');
    const card = await screen.findByRole('region', { name: 'Next visit' });
    expect(card).toHaveTextContent('Waiting for Daniel to confirm');
    expect(within(card).getByRole('button', { name: /^Move the visit on/ })).toBeDisabled();
    expect(within(card).getByRole('button', { name: /^Skip the visit on/ })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Upcoming visits' })).toHaveTextContent('Waiting for Daniel to confirm');
    await user().click(within(card).getByRole('button', { name: /^Withdraw the request/ }));
    await waitFor(() => expect(card).not.toHaveTextContent('Waiting for Daniel'));
  });

  it('skips a visit, shows it faded with Undo, and undoes it', async () => {
    const api = planApi();
    api.on('POST /subscriptions/sub-1/visits/v1/skip', {
      body: { subscription: subscription({ skipsLeftThisMonth: 1, visits: [visit({ status: 'skipped', skipsUsedInMonth: 1 }), visit({ id: 'v2', startsAt: future(10), endsAt: future(10, 1) })] }) },
    });
    api.on('POST /subscriptions/sub-1/visits/v1/unskip', { body: { subscription: subscription() } });
    renderAt('/my-plans/sub-1');
    const [skip] = await screen.findAllByRole('button', { name: /^Skip the visit on/ });
    await user().click(skip as HTMLElement);
    const undo = await screen.findByRole('button', { name: /^Undo skipping the visit on/ });
    expect(undo.closest('li')).toHaveClass('muted-visit');
    expect(undo.closest('li')).toHaveTextContent('Skipped');
    // The row counts down to the last moment the skip can be undone, 24 hours before the visit (D169).
    expect(undo.closest('li')).toHaveTextContent(/Undo until .+ · (\d+ d \d+ h|\d+ h \d+ min|\d+ min) left/);
    expect(undo).toHaveAccessibleDescription(/^Undo until /);
    expect(screen.getByRole('region', { name: 'Upcoming visits' })).toHaveTextContent('Skips left this month: 1');
    // The visit after it is the next one now.
    expect(screen.getByRole('region', { name: 'Next visit' })).toHaveTextContent(dayName(future(10), 'Europe/Berlin'));
    await user().click(undo);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Undo skipping/ })).not.toBeInTheDocument());
    expect(api.calls).toEqual(expect.arrayContaining(['POST /subscriptions/sub-1/visits/v1/skip', 'POST /subscriptions/sub-1/visits/v1/unskip']));
  });

  it('turns Skip off when the month has 2 skips, and every change off within 24 hours', async () => {
    planApi({
      visits: [
        visit({ id: 'soon', startsAt: future(0, 20), endsAt: future(0, 21) }),
        visit({ id: 'full', startsAt: future(5), endsAt: future(5, 1), skipsUsedInMonth: 2 }),
        visit({ id: 'late-skip', status: 'skipped', startsAt: future(0, 22), endsAt: future(0, 23) }),
      ],
    });
    renderAt('/my-plans/sub-1');
    const card = await screen.findByRole('region', { name: 'Next visit' });
    const skip = within(card).getByRole('button', { name: /^Skip the visit on/ });
    expect(skip).toBeDisabled();
    expect(within(card).getByRole('button', { name: /^Move the visit on/ })).toBeDisabled();
    expect(skip).toHaveAccessibleDescription('Less than 24 hours to go: this visit can no longer be changed.');
    const lateUndo = screen.getByRole('button', { name: /^Undo skipping/ });
    expect(lateUndo).toBeDisabled();
    expect(lateUndo).toHaveAccessibleDescription('Less than 24 hours to go: this skip can no longer be undone.');
    const list = screen.getByRole('region', { name: 'Upcoming visits' });
    await user().click(within(list).getAllByRole('button', { name: /Daniel/ })[0] as HTMLElement);
    const sheet = screen.getByRole('dialog', { name: 'Plan visit' });
    const full = within(sheet).getByRole('button', { name: /^Skip the visit on/ });
    expect(full).toBeDisabled();
    expect(full).toHaveAccessibleDescription(/You have used both skips for/);
    expect(within(sheet).getByRole('button', { name: /^Move the visit on/ })).toBeEnabled();
  });

  it('moves a visit: nearby days with whether the pro is free, then marks it Moved', async () => {
    const api = planApi();
    const free = future(4);
    const busy = future(5);
    api.on('GET /subscriptions/sub-1/visits/v1/move-options', {
      body: {
        options: [{ startsAt: free, endsAt: free }],
        days: [
          { startsAt: free, endsAt: free, free: true },
          { startsAt: busy, endsAt: busy, free: false },
        ],
        reason: null,
      },
    });
    api.on('POST /subscriptions/sub-1/visits/v1/move', {
      body: { subscription: subscription({ visits: [visit({ startsAt: free, endsAt: future(4, 1), movedFrom: future(3) })] }) },
    });
    renderAt('/my-plans/sub-1');
    await user().click((await screen.findAllByRole('button', { name: /^Move the visit on/ }))[0] as HTMLElement);
    const sheet = await screen.findByRole('dialog', { name: 'Move this visit' });
    const [freeDay, busyDay] = await within(sheet).findAllByRole('radio');
    expect(freeDay?.closest('label')).toHaveTextContent('Daniel is free');
    expect(busyDay?.closest('label')).toHaveTextContent('Daniel is busy');
    expect(busyDay).toBeDisabled();
    await user().click(freeDay as HTMLElement);
    await user().click(within(sheet).getByRole('button', { name: 'Ask Daniel to confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.bodies['POST /subscriptions/sub-1/visits/v1/move']).toEqual({ startsAt: free });
    expect(screen.getByText('Moved')).toBeInTheDocument();
    expect(screen.getByText(/^Moved from/)).toBeInTheDocument();
  });

  it('pauses with the Pause button, in the plan rules, and calls an upcoming pause off', async () => {
    const api = planApi();
    api.on('POST /subscriptions/sub-1/pause', { body: { subscription: subscription({ pauses: [pauseRow()] }) } });
    api.on('POST /subscriptions/sub-1/pause/p1/cancel', { body: { subscription: subscription({ pauses: [pauseRow({ status: 'withdrawn', visitsRestored: 2 })] }) } });
    renderAt('/my-plans/sub-1');
    const toggle = await screen.findByRole('button', { name: 'Pause' });
    expect(screen.getByText("Away? Pause visits for up to 4 weeks a year, with 7 days' notice. No payment for paused weeks.")).toBeInTheDocument();
    await waitFor(() => expect(toggle).toBeEnabled());
    await user().click(toggle);
    const sheet = await screen.findByRole('dialog', { name: 'Pause your plan' });
    fireEvent.change(within(sheet).getByLabelText('First day of the pause'), { target: { value: '2027-03-01' } });
    await user().selectOptions(within(sheet).getByLabelText('How long'), '2');
    await user().click(within(sheet).getByRole('button', { name: 'Pause plan' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.bodies['POST /subscriptions/sub-1/pause']).toEqual({ startsOn: '2027-03-01', weeks: 2 });

    const on = screen.getByRole('button', { name: 'Call off pause' });
    expect(screen.getByText(/Paused from Mon 1 Mar to Mon 15 Mar\. No payment for these weeks\./)).toBeInTheDocument();
    expect(screen.getByText('€29.76 credited to your next bill')).toBeInTheDocument();
    await user().click(on);
    const confirm = screen.getByRole('alertdialog');
    await user().click(within(confirm).getByRole('button', { name: 'Yes, call off the pause' }));
    expect(await screen.findByText(/Pause called off\. 2 of 2 visits are back\./)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('shows a running pause as Paused, with paused visits marked and no switch-off', async () => {
    planApi({ pauses: [pauseRow({ status: 'running' })], visits: [visit({ status: 'cancelled', pausedBy: 'p1' })] });
    renderAt('/my-plans/sub-1');
    expect(await screen.findByRole('button', { name: 'Paused' })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Next visit' })).toHaveTextContent('No visit takes place in the next 4 weeks.');
    expect(screen.getByText(/Paused until Mon 15 Mar\. No payment for these weeks\./)).toBeInTheDocument();
    expect(appbar()).toHaveTextContent('Paused');
    const item = within(screen.getByRole('region', { name: 'Upcoming visits' })).getByRole('listitem');
    expect(item).toHaveTextContent('Paused');
    expect(within(item).queryByRole('button')).not.toBeInTheDocument();
  });

  it('has no Pause button on a plan whose rules allow no pauses', async () => {
    const api = planApi({ maxPauseWeeks: 0 });
    renderAt('/my-plans/sub-1');
    expect(await screen.findByText('This plan cannot be paused.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    expect(api.calls).not.toContain('GET /subscriptions/sub-1/pause-options');
  });

  it('shows the end of the minimum term before cancelling, then Ending with the end date, and Keep my plan undoes it', async () => {
    const api = planApi();
    api.on('POST /subscriptions/sub-1/cancel', { body: { subscription: subscription({ endsAt: '2027-02-12T09:00:00.000Z' }) } });
    // Actions answer without the card, which My plan keeps from the first read.
    api.on('POST /subscriptions/sub-1/keep', { body: { subscription: subscription({ paymentMethod: undefined }) } });
    renderAt('/my-plans/sub-1');
    await user().click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel your subscription?' });
    expect(dialog).toHaveTextContent('Your 3-month minimum term runs until 12 Feb 2027.');
    expect(dialog).toHaveTextContent('If you cancel now, your plan ends on 12 Feb 2027.');
    // Cancelling mid-plan refunds nothing already paid (D170).
    expect(dialog).toHaveTextContent('What you have already paid is not refunded.');
    expect(api.calls).not.toContain('POST /subscriptions/sub-1/cancel');
    await user().click(within(dialog).getByRole('button', { name: 'Yes, cancel' }));

    expect(await screen.findByText('Your plan ends 12 Feb 2027,')).toBeInTheDocument();
    expect(screen.getByText(/when the 3-month minimum is up/)).toBeInTheDocument();
    expect(appbar()).toHaveTextContent('Ending');
    expect(screen.queryByRole('button', { name: 'Cancel subscription' })).not.toBeInTheDocument();
    // No next charge while the plan is ending.
    expect(screen.queryByText('Next charge')).not.toBeInTheDocument();

    await user().click(screen.getByRole('button', { name: 'Keep my plan' }));
    expect(await screen.findByRole('button', { name: 'Cancel subscription' })).toBeInTheDocument();
    expect(appbar()).toHaveTextContent('Active');
    expect(screen.getByText(/Visa •••• 4242/)).toBeInTheDocument();
    expect(api.calls).toContain('POST /subscriptions/sub-1/keep');
  });
});

describe('pro app: skipped plan visits (D90)', () => {
  it('shows a skipped visit as skipped, with nothing to do', async () => {
    const api = fakeApi(users.pro);
    api.on('GET /pro/profile', {
      body: {
        profile: {
          status: 'approved',
          homePostcode: '10115',
          radiusKm: 12,
          workingDays: [1, 2, 3, 4, 5],
          reviewNote: null,
          payoutsEnabled: true,
          hasPayoutAccount: true,
          ratingAverage: 4.9,
          ratingCount: 10,
          trades: ['cat-garden'],
          documents: { id: null, certificate: null, insurance: null },
        },
      },
    });
    api.on('GET /pro/visits/v1', {
      body: {
        visit: {
          id: 'v1',
          subscriptionId: 'sub-1',
          startsAt: future(2),
          endsAt: future(2, 1),
          status: 'skipped',
          tasksDone: [],
          tasks: ['Mow', 'Edge'],
          planName: 'Lawn care',
          address: '12 Linden Street',
          postcode: '10115',
          notes: '',
          customerName: 'Sara',
          earningsCents: 798,
        },
      },
    });
    renderAt('/pro/visits/v1');
    expect(await screen.findByText('The customer skipped this visit. You are not expected then.')).toBeInTheDocument();
    expect(screen.getByText('Skipped')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Mow' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Complete/ })).not.toBeInTheDocument();
  });
});

describe('Add to calendar for plan visits (D137)', () => {
  const icsOf = (link: HTMLElement) => {
    const href = link.getAttribute('href') ?? '';
    return decodeURIComponent(href.slice(href.indexOf(',') + 1)).replace(/\r\n /g, '');
  };

  it('offers the next visit on My plan, and each later visit in its pop-up', async () => {
    const api = fakeApi(users.customer);
    api.on('GET /subscriptions/sub-1', { body: { subscription: subscription() } });
    renderAt('/my-plans/sub-1');
    const next = await screen.findByRole('region', { name: 'Next visit' });
    const file = within(next).getByRole('link', { name: 'Calendar file (.ics)' });
    expect(file.getAttribute('download')).toMatch(/^misk-visit-\d{4}-\d{2}-\d{2}\.ics$/);
    const ics = icsOf(file);
    expect(ics).toContain('UID:visit-v1@misk');
    expect(ics).toContain('SUMMARY:MISK plan visit: Lawn care');
    expect(ics).toContain('LOCATION:12 Linden Street\\, 10115');
    expect(ics).toContain('Pro: Daniel\\nTasks: Mow\\, Edge\\, Blow paths');
    expect(ics).toContain(`${window.location.origin}/my-plans/sub-1`);
    expect(within(next).getByRole('link', { name: 'Google Calendar (opens in a new tab)' })).toBeInTheDocument();

    const later = document.querySelector<HTMLButtonElement>('button.visit-row[aria-haspopup="dialog"]');
    expect(later).not.toBeNull();
    await user().click(later as HTMLButtonElement);
    const sheet = await screen.findByRole('dialog', { name: 'Plan visit' });
    expect(icsOf(within(sheet).getByRole('link', { name: 'Calendar file (.ics)' }))).toContain('UID:visit-v2@misk');
  });

  it('offers nothing for a plan that is not paid yet or was cancelled, or for a skipped visit', async () => {
    const api = fakeApi(users.customer);
    const plans = [
      subscription({ status: 'awaiting_payment' }),
      subscription({ status: 'cancelled' }),
      subscription({ visits: [visit({ status: 'skipped', skippedAt: new Date().toISOString() })] }),
    ];
    for (const plan of plans) {
      api.on('GET /subscriptions/sub-1', { body: { subscription: plan } });
      const { unmount } = renderAt('/my-plans/sub-1');
      expect(await screen.findAllByText('Lawn care')).not.toHaveLength(0);
      expect(screen.queryByRole('link', { name: 'Calendar file (.ics)' })).not.toBeInTheDocument();
      unmount();
    }
  });
});
