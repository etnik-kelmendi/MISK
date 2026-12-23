import {
  call,
  createTestContext,
  FILES,
  resetDatabase,
  seedMarket,
  signIn,
  signInAdmin,
  upload,
  type Market,
  type TestContext,
} from '../../test/helpers.js';
import type { FastifyBaseLogger } from 'fastify';
import { applicationAlertEmail, emailTeamAboutApplication } from './application-alert.js';

let t: TestContext;
let market: Market;
let admin: string;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDatabase(t.pool);
  t.fake.reset();
  t.emails.length = 0;
  market = await seedMarket(t.pool);
  admin = await signInAdmin(t);
});

/** One team member per role, plus a closed admin account and one still waiting for approval. */
async function seedTeam() {
  await t.pool.query(
    `INSERT INTO users (username, email, role, admin_role, disabled_at, admin_requested_at, admin_approved_at, password_hash) SELECT *, 'not-used' FROM (VALUES
       ('lina', 'lina@misk.test', 'admin', 'admin', NULL, NULL, NULL),
       ('olivia', 'olivia@misk.test', 'admin', 'operations', NULL, now(), now()),
       ('sam', 'sam@misk.test', 'admin', 'support', NULL, NULL, NULL),
       ('fiona', 'fiona@misk.test', 'admin', 'finance', NULL, NULL, NULL),
       ('gone', 'gone@misk.test', 'admin', 'admin', now(), NULL, NULL),
       ('waiting', 'waiting@misk.test', 'admin', 'operations', NULL, now(), NULL)) AS team`,
  );
}

const REVIEWERS = ['lina@misk.test', 'olivia@misk.test'];

/** A complete application, sent (D174 is about what happens on send). */
async function apply(phone = '+4915111111111', firstName = 'Daniel') {
  const cookie = await signIn(t, phone, 'pro', firstName);
  await call(t, 'PATCH', '/pro/profile', {
    cookie,
    body: { trades: [market.gardening], homePostcode: '10115', homeAddress: 'Linden Street 4', radiusKm: 15, workingDays: [1, 2, 3], backgroundConsent: true },
  });
  await upload(t, '/pro/documents/id?expiresOn=2031-05-01', cookie, FILES.jpeg, 'passport.jpg');
  await upload(t, '/pro/documents/certificate', cookie, FILES.pdf, 'gardener-certificate.pdf');
  await upload(t, '/pro/documents/insurance?expiresOn=2030-01-31', cookie, FILES.png, 'insurance.png');
  const sent = await call(t, 'POST', '/pro/submit', { cookie });
  const { id } = (await call(t, 'GET', '/auth/me', { cookie })).json().user as { id: string };
  return { cookie, id, sent };
}

const alerts = () => t.emails.filter((email) => /pro application/i.test(email.subject));

describe('the team hears about pro applications (D174)', () => {
  it('emails the Admin and Operations members a link to a new application, and nobody else', async () => {
    await seedTeam();
    const { id, sent } = await apply();
    expect(sent.json().profile.status).toBe('submitted');
    const mails = alerts();
    expect(mails.map((m) => m.to).sort()).toEqual(REVIEWERS);
    for (const mail of mails) {
      expect(mail.subject).toBe('New pro application: Daniel');
      expect(mail.text).toContain('Daniel applied to work as a pro on MISK.');
      expect(mail.text).toContain('Trades: Gardening');
      expect(mail.text).toContain('Home postcode: 10115');
      expect(mail.text).toContain(`/admin/providers/${id}`);
    }
  });

  it('emails again, as an update, when the application comes back after "Request info"', async () => {
    await seedTeam();
    const { id, cookie } = await apply();
    t.emails.length = 0;
    const asked = await call(t, 'POST', `/admin/pros/${id}/request-info`, { cookie: admin, body: { message: 'Please send a sharper photo of your ID.' } });
    expect(asked.json()).toMatchObject({ pro: { status: 'info_requested' } });
    expect(alerts()).toEqual([]);
    expect((await call(t, 'POST', '/pro/submit', { cookie })).json().profile.status).toBe('submitted');
    expect(alerts().map((m) => m.subject)).toEqual(['Pro application updated: Daniel', 'Pro application updated: Daniel']);
    expect(alerts()[0]?.text).toContain('sent their pro application again with the information you asked for');
  });

  it('emails when the last document the team asked for is uploaded, which sends the application back', async () => {
    await seedTeam();
    const { id, cookie } = await apply();
    t.emails.length = 0;
    await call(t, 'POST', `/admin/pros/${id}/request-info`, {
      cookie: admin,
      body: { message: 'Your certificate is too blurry.', documents: ['certificate'] },
    });
    await upload(t, '/pro/documents/certificate', cookie, FILES.pdf, 'sharper-certificate.pdf');
    expect((await call(t, 'GET', '/pro/profile', { cookie })).json().profile.status).toBe('submitted');
    expect(alerts().map((m) => m.to).sort()).toEqual(REVIEWERS);
    expect(alerts()[0]?.subject).toBe('Pro application updated: Daniel');
  });

  it('sends nothing for a document upload that does not send the application back', async () => {
    await seedTeam();
    const { cookie } = await apply();
    t.emails.length = 0;
    await upload(t, '/pro/documents/insurance?expiresOn=2030-06-30', cookie, FILES.png, 'new-insurance.png');
    expect(alerts()).toEqual([]);
  });

  it('still saves the application when no reviewer has an email, and survives a failing mail server', async () => {
    // Only the test's own admin, who has no email address.
    expect((await apply()).sent.json().profile.status).toBe('submitted');
    expect(alerts()).toEqual([]);

    // A mail server that refuses every message: each failure is logged, none stops the others or the caller.
    await seedTeam();
    const { id } = await apply('+4915111111112', 'Erion');
    const errors: unknown[] = [];
    const log = { error: (entry: unknown) => errors.push(entry), info: () => undefined } as unknown as FastifyBaseLogger;
    const failing = { config: t.config, deliverEmail: () => Promise.reject(new Error('mail server down')) };
    await expect(emailTeamAboutApplication(failing, t.pool, log, id, false)).resolves.toBe(0);
    expect(errors).toEqual([
      expect.objectContaining({ event: 'application_alert_email_failed', proId: id }),
      expect.objectContaining({ event: 'application_alert_email_failed', proId: id }),
    ]);
    // No mail set up at all: nothing to send.
    await expect(emailTeamAboutApplication({ config: t.config, deliverEmail: null }, t.pool, log, id, false)).resolves.toBe(0);
  });
});

describe('the alert email', () => {
  it('names the pro, their trades and postcode, and leaves out what is unknown', () => {
    const link = 'https://admin.example/admin/providers/p1';
    expect(applicationAlertEmail({ proId: 'p1', name: 'Marta Kovač', trades: ['Handyman', 'Painting'], postcode: '10405', resumed: false }, link)).toEqual({
      subject: 'New pro application: Marta Kovač',
      text: [
        'Marta Kovač applied to work as a pro on MISK.',
        '',
        'Trades: Handyman, Painting',
        'Home postcode: 10405',
        '',
        'Review it in the control panel:',
        link,
      ].join('\n'),
    });
    expect(applicationAlertEmail({ proId: 'p1', name: 'A new pro', trades: [], postcode: null, resumed: true }, link).text).toBe(
      ['A new pro sent their pro application again with the information you asked for on MISK.', '', 'Review it in the control panel:', link].join('\n'),
    );
  });
});
