import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

const API = 'http://localhost:3100';
const CUSTOMER_PHONE = '+4915100000001';
const PRO_PHONE = '+4915100000002';
// A 1×1 PNG, standing in for a photo of the finished lawn.
const PHOTO = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cf00000301010018dd8db40000000049454e44ae426082',
  'hex',
);

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const found = results.violations.map(
    (v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
  );
  expect(found).toEqual([]);
}

async function signInByPhone(browser: Browser, phone: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/signin?method=phone');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: /Send me a sign-in code/ }).click();
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  const response = await page.request.get(`${API}/test/last-code?phone=${encodeURIComponent(phone)}`);
  const { code } = (await response.json()) as { code: string };
  await page.getByLabel('6-digit code').fill(code);
  // Wait for the session before the test moves on, or a quick next navigation finds nobody signed in.
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/auth/phone/verify') && response.ok()),
    page.getByRole('button', { name: 'Sign in' }).click(),
  ]);
  return page;
}

test.describe.serial('MISK marketplace', () => {
  let bookingUrl = '';

  test('a new customer books and pays for a lawn mowing', async ({ browser }) => {
    const page = await signInByPhone(browser, CUSTOMER_PHONE);
    await expect(page.getByRole('heading', { name: 'Welcome!' })).toBeVisible();
    await expectAccessible(page);
    // A phone sign-up has no name yet, so the page still asks for it.
    await page.getByLabel('Your first name').fill('Sara');
    await page.getByRole('button', { name: /Open the customer app/ }).click();

    await expect(page.getByRole('heading', { name: 'Sara' })).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('link', { name: 'Gardening' }).click();
    await page.getByText('Lawn mowing').click();
    await page.getByRole('button', { name: /Continue · from €35/ }).click();

    await page.getByLabel('Street and house number').fill('12 Linden Street');
    await page.getByLabel('Postcode').fill('10115');
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Continue · €45.50' }).click();

    const freeSlot = page.locator('.slot:not([disabled])').first();
    await expect(freeSlot).toBeVisible();
    await expectAccessible(page);
    await freeSlot.click();
    await page.getByRole('button', { name: /^Continue · / }).click();

    await expect(page.getByRole('region', { name: 'Price' }).getByText('€48.40')).toBeVisible();
    await page.getByRole('button', { name: 'Book & pay €48.40' }).click();
    await expect(page.getByRole('heading', { name: 'Lawn mowing' })).toBeVisible();
    bookingUrl = page.url();
    expect(bookingUrl).toMatch(/\/bookings\/[0-9a-f-]{36}$/);
    await expectAccessible(page);
    await page.context().close();
  });

  test('the pro accepts the offer and does the job', async ({ browser }) => {
    const page = await signInByPhone(browser, PRO_PHONE);
    const offer = page.getByRole('article', { name: 'New job request' });
    await expect(offer).toBeVisible();
    await expect(offer.getByText('€37.31')).toBeVisible();
    await expectAccessible(page);
    await offer.getByRole('button', { name: 'Accept job' }).click();

    // The pro stays on Jobs with a short confirmation, and opens the job from it.
    await expect(offer).toBeHidden();
    await expect(page.getByText(/^Job accepted · Lawn mowing/)).toBeVisible();
    await page.getByRole('link', { name: 'View job' }).click();
    await page.getByRole('button', { name: /Start driving/ }).click();
    await page.getByRole('button', { name: /I've arrived/ }).click();

    // Extra work comes from the MISK price list (D86): 30 more minutes at the job's own rate.
    await page.getByRole('button', { name: 'Add extra work' }).click();
    const extra = page.getByRole('dialog', { name: 'Add extra work' });
    await extra.getByText('Extra 30 minutes of work').click();
    await extra.getByRole('button', { name: 'Send to customer for approval' }).click();
    await expect(page.getByText('Waiting for the customer to approve Extra 30 minutes of work +€22.75')).toBeVisible();

    // The main button asks for the photos of the finished work first.
    await page.locator('.cta-bar input[type="file"]').setInputFiles({ name: 'lawn.png', mimeType: 'image/png', buffer: PHOTO });
    await expect(page.getByRole('img', { name: /Photos of the finished work 1/ })).toBeVisible();
    await expectAccessible(page);
    await page.context().close();
  });

  test('the customer approves the extra work, the pro completes, and the customer rates', async ({ browser }) => {
    const customer = await signInByPhone(browser, CUSTOMER_PHONE);
    await customer.goto(bookingUrl);
    await customer.getByRole('button', { name: 'Approve +€22.75' }).click();
    await expect(customer.getByText('Approved by you', { exact: true })).toBeVisible();
    await expect(customer.getByText('€71.15')).toBeVisible();

    const pro = await signInByPhone(browser, PRO_PHONE);
    await pro.goto(bookingUrl.replace('/bookings/', '/pro/jobs/'));
    await pro.getByRole('button', { name: /^Complete/ }).click();
    await expect(pro.getByText("You'll earn")).toBeVisible();
    await expect(pro.getByText('€55.96')).toBeVisible();
    await pro.context().close();

    await customer.reload();
    // The card is charged 24 hours after the job, unless the customer reports a problem first.
    await expect(customer.getByRole('button', { name: 'Report' })).toBeVisible();
    await expect(customer.getByText('The amount is held on your card.')).toBeVisible();

    // Rating has a page of its own, opened from the finished booking.
    await customer.getByRole('link', { name: 'Rate Daniel' }).click();
    await expect(customer.getByRole('heading', { name: 'How was Daniel?' })).toBeVisible();
    await customer.getByRole('radio', { name: '5 stars' }).check({ force: true });
    await expect(customer.getByRole('radio', { name: '5 stars' })).toBeChecked();
    await customer.getByRole('checkbox', { name: 'Tidy work' }).check({ force: true });
    await customer.getByRole('button', { name: 'Send review' }).click();
    await expect(customer.getByText('Review sent')).toBeVisible();
    await expectAccessible(customer);
    await customer.context().close();
  });

  test('a new customer signs up with email and password', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('/signin');
    await page.getByRole('button', { name: 'Sign up', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await page.getByLabel(/^First name/).fill('Lena');
    await page.getByLabel(/^Last name/).fill('Berg');
    await page.getByLabel(/^Email address/).fill('lena@example.com');
    await page.getByRole('textbox', { name: 'Password (required)', exact: true }).fill('garden42');
    await page.getByLabel(/^Confirm password/).fill('garden42');
    await page.getByRole('checkbox', { name: /I accept the terms/ }).check();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Create account' }).click();
    // Signing up does not sign in: the email has to be confirmed first, with the link that was emailed.
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('We sent a link to lena@example.com.');
    await expectAccessible(page);
    const email = await (await page.request.get(`${API}/test/last-email?to=lena@example.com`)).json();
    const link = String(email.text).match(/https?:\/\/\S+\/verify-email#token=[\w-]+/)?.[0];
    expect(link, 'confirmation link in the email').toBeTruthy();
    await page.goto(link ?? '');
    await expect(page.getByRole('heading', { name: 'Welcome!' })).toBeVisible();
    // The name from sign-up is used as it is: no name field, no "cannot change this later" note (D117).
    await expect(page.getByLabel('Your first name')).toHaveCount(0);
    await expect(page.getByText(/cannot change this later/i)).toHaveCount(0);
    await expectAccessible(page);
    await page.getByRole('button', { name: /Open the customer app/ }).click();
    await expect(page.getByRole('heading', { name: 'Lena' })).toBeVisible();
    await context.close();
  });

  test('a new team member requests an admin account on the control panel', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: 'http://localhost:4174' });
    const page = await context.newPage();
    await page.goto('/admin/login');
    await page.getByRole('link', { name: 'Request an account' }).click();
    await page.getByLabel(/^First name/).fill('Lina');
    await page.getByLabel(/^Last name/).fill('Hoxha');
    await page.getByLabel(/^Work email address/).fill('lina@misk.test');
    await page.getByLabel(/^Password/).fill('a long new admin password');
    await page.getByLabel(/^Confirm password/).fill('a long new admin password');
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Request account' }).click();
    await expect(page.getByRole('status')).toContainText('Your request is with the MISK team');
    await page.goto('/admin/login');
    await page.getByLabel('Username or email').fill('lina@misk.test');
    await page.getByLabel('Password').fill('a long new admin password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('waiting for approval by an admin');
    await context.close();
  });

  test('the MISK team sees the job and the money on the overview', async ({ browser }) => {
    // The control panel is its own website, with its own login.
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: 'http://localhost:4174' });
    const page = await context.newPage();
    // A day later: the job is charged and the pro paid.
    expect((await page.request.post(`${API}/test/pass-charge-delay`, { headers: { origin: 'http://localhost:4174' } })).ok()).toBe(true);
    await page.goto('/admin');
    await page.getByLabel('Username or email').fill('admin');
    await page.getByLabel('Password').fill('e2e admin password');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Control panel' });
    // The money shows in the revenue tile and again on the job's row in the ten most recent bookings.
    await expect(page.getByText('Revenue (gross)').locator('..')).toContainText('€71.15');
    await expect(page.getByRole('cell', { name: '€71.15' })).toBeVisible();
    await expectAccessible(page);

    await nav.getByRole('link', { name: 'Bookings', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Done (1)' })).toBeVisible();
    await page.getByLabel('Search').fill('sara');
    await page.getByRole('button', { name: /^Open B-\d+$/ }).click();
    const panel = page.getByRole('dialog');
    await expect(panel.getByText('Sara', { exact: false }).first()).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Progress' })).toBeVisible();
    await expect(panel.getByText('Paid.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Refund in full' })).toBeVisible();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await page.getByLabel('Search').fill('nobody here');
    await expect(page.getByText('No bookings match these filters')).toBeVisible();

    await nav.getByRole('link', { name: 'Providers', exact: true }).click();
    await expect(page.getByText('Active pros')).toBeVisible();
    await page.getByRole('button', { name: 'Active (1)' }).click();
    await page.getByRole('button', { name: 'Open Daniel' }).click();
    const proPanel = page.getByRole('dialog', { name: 'Daniel' });
    await expect(proPanel.getByText('ID verified')).toBeVisible();
    await expect(proPanel.getByRole('button', { name: 'Pause jobs' })).toBeVisible();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(proPanel).toBeHidden();
    await nav.getByRole('link', { name: 'Plans', exact: true }).click();
    await page.getByRole('link', { name: 'New plan' }).click();
    await page.getByLabel('Plan name').fill('Weekly lawn care');
    await page.getByLabel('Category').selectOption({ label: 'Gardening' });
    await page.getByLabel('Monthly price (€)').fill('49');
    await page.getByRole('textbox', { name: 'Add a task' }).fill('Mow');
    await page.getByRole('textbox', { name: 'Add a task' }).press('Enter');
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Publish plan' }).click();
    await expect(page.getByRole('heading', { name: 'Plan published' })).toBeVisible();
    await nav.getByRole('link', { name: 'Catalogue', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Gardening/ })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Visible to customers: Lawn mowing' })).toBeChecked();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'See in the app' }).click();
    await expect(page.getByRole('dialog', { name: 'Gardening in the customer app' }).getByText('Lawn mowing')).toBeVisible();
    await page.keyboard.press('Escape');

    // Support is its own entry above Settings. No customer has written to it yet (D115, D123).
    await nav.getByRole('link', { name: 'Support', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Support' })).toBeVisible();
    await expect(page.getByText('No support conversations yet')).toBeVisible();
    await expectAccessible(page);
    // Reported problems are the second tab (D126); nobody reported one in this run.
    await page.getByRole('navigation', { name: 'Support sections' }).getByRole('link', { name: 'Reported issues' }).click();
    await expect(page.getByText('No reported issues yet')).toBeVisible();
    await expectAccessible(page);

    await nav.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('All changes saved')).toBeVisible();
    await expect(page.getByRole('slider', { name: 'MISK commission: 18%' })).toBeVisible();
    await expectAccessible(page);
    const settingsTabs = page.getByRole('navigation', { name: 'Settings sections' });
    await settingsTabs.getByRole('link', { name: 'Service area' }).click();
    await expect(page.getByRole('img', { name: 'Map of service zones' })).toBeVisible();
    await expectAccessible(page);
    await settingsTabs.getByRole('link', { name: 'Notifications' }).click();
    await expect(page.getByRole('checkbox', { name: 'SMS for New job offer' })).toBeChecked();
    await expectAccessible(page);
    await settingsTabs.getByRole('link', { name: 'Team & access' }).click();
    await expect(page.getByRole('button', { name: 'Invite teammate' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Activity log' })).toBeVisible();
    await expectAccessible(page);
    // Settings has four tabs: Support left it for the menu (D123).
    await expect(settingsTabs.getByRole('link')).toHaveText(['Fees & payments', 'Service area', 'Notifications', 'Team & access']);
    await context.close();
  });
  test('a customer subscribes to the plan the team published, and the pro sees it', async ({ browser }) => {
    const customer = await signInByPhone(browser, CUSTOMER_PHONE);
    await customer.goto('/plans');
    await customer.getByRole('link', { name: /Choose weekly lawn care/ }).click();
    await expect(customer.getByRole('region', { name: 'Your monthly price' })).toContainText('€49');
    await expectAccessible(customer);
    // Which size: the pop-up leaves every choice as it is (D120).
    await customer.getByRole('button', { name: 'Which size should I choose?' }).click();
    await expect(customer.getByRole('dialog', { name: 'Which size should I choose?' })).toContainText('100 to 400 m²');
    await expectAccessible(customer);
    await customer.keyboard.press('Escape');
    // The plan dropdown, with the current plan selected.
    await customer.getByRole('combobox', { name: 'Plan' }).click();
    await expect(customer.getByRole('option', { name: /Weekly lawn care/ })).toHaveAttribute('aria-selected', 'true');
    await expectAccessible(customer);
    await customer.keyboard.press('Escape');
    // Days, time, start and address are the second step (D128).
    await customer.getByRole('button', { name: 'Continue', exact: true }).click();
    await customer.getByRole('checkbox', { name: 'Tue' }).check({ force: true });
    await customer.getByLabel('Street and house number').fill('12 Linden Street');
    await customer.getByLabel('Postcode').selectOption('10115');
    await expectAccessible(customer);
    // Paying is on its own page; going back keeps everything.
    await customer.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(customer.getByRole('region', { name: 'Weekly lawn care' })).toContainText('12 Linden Street, 10115');
    await customer.getByRole('button', { name: 'Edit plan' }).click();
    await expect(customer.getByRole('checkbox', { name: 'Tue' })).toBeChecked();
    await expect(customer.getByLabel('Street and house number')).toHaveValue('12 Linden Street');
    await customer.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(customer.getByRole('group', { name: 'Pay with' })).toBeVisible();
    await customer.getByRole('checkbox', { name: 'I agree to the subscription terms' }).check();
    await expectAccessible(customer);
    // "Subscribe · €49/month" when the first visit is tomorrow, else "Subscribe — first charge on …" (D91).
    await customer.getByRole('button', { name: /^Subscribe/ }).click();
    await expect(customer.getByText('Weekly lawn care is active')).toBeVisible();
    await customer.getByRole('button', { name: 'See my visits' }).click();
    await expect(customer.getByRole('button', { name: /^Move the visit on/ }).first()).toBeVisible();
    await expect(customer.getByRole('button', { name: /^Skip the visit on/ }).first()).toBeVisible();
    await expect(customer.getByRole('button', { name: 'Cancel subscription' })).toBeEnabled();
    await expectAccessible(customer);
    await customer.context().close();

    const pro = await signInByPhone(browser, PRO_PHONE);
    // The plans in the pro's trades are on My week.
    await pro.goto('/pro/week');
    const plans = pro.getByRole('region', { name: 'Monthly plans in your trades' });
    await expect(plans.getByText('Weekly lawn care')).toBeVisible();
    await expect(plans.getByText('1 of your customers')).toBeVisible();
    await expectAccessible(pro);
    await pro.context().close();
  });
});
