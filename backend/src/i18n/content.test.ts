import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, createTestContext, resetDatabase, seedMarket, signIn, signInAdmin, type TestContext } from '../../test/helpers.js';
import { formatSlot, messages } from '../notifications/messages.js';
import { enqueue } from '../notifications/outbox.js';
import { buildDictionary, cleanTranslations, ContentDictionary, hasContentFields, localizeContent } from './content.js';
import { languageOf } from './language.js';
import { STANDARD_TEXTS, standardTranslations } from './standard-content.js';

describe('the language a request asks for (D131)', () => {
  it('reads the first supported language of Accept-Language, by weight, and falls back to English', () => {
    expect(languageOf('de')).toBe('de');
    expect(languageOf('sq-AL,sq;q=0.9,en;q=0.8')).toBe('sq');
    expect(languageOf('fr-FR,fr;q=0.9,de;q=0.7,en;q=0.5')).toBe('de');
    expect(languageOf('en;q=0.4,de;q=0.8')).toBe('de');
    expect(languageOf('fr, it')).toBe('en');
    expect(languageOf('de;q=0')).toBe('en');
    expect(languageOf(undefined)).toBe('en');
    expect(languageOf('')).toBe('en');
  });
});

describe('localizing catalogue content (D131)', () => {
  const dictionary = buildDictionary(
    [
      { name: 'Gardening', description: null, addon_name: null, tr: { name: 'Gartenarbeit' } },
      {
        name: 'Lawn mowing',
        description: 'Mow, edge and clear',
        addon_name: null,
        tr: { name: 'Rasenmähen', description: 'Mähen und Kanten schneiden', tasks: { 'Mow the lawn': 'Rasen mähen' } },
      },
      { name: 'Hedge trimming', description: null, addon_name: null, tr: { name: 'Heckenschnitt' } },
      {
        name: 'Lawn care',
        description: null,
        addon_name: 'Seasonal pruning',
        tr: { name: 'Rasenpflege', addonName: 'Saisonaler Rückschnitt' },
      },
    ],
    'de',
  );

  it('translates exact catalogue texts, packages part by part, and leaves anything else as it is', () => {
    expect(dictionary.text('Lawn mowing')).toBe('Rasenmähen');
    expect(dictionary.text('Lawn mowing + Hedge trimming')).toBe('Rasenmähen + Heckenschnitt');
    expect(dictionary.text('Lawn mowing + Pool cleaning')).toBe('Rasenmähen + Pool cleaning');
    expect(dictionary.text('lawn mowing')).toBe('lawn mowing');
    // A text the API writes itself (D86) is translated too.
    expect(dictionary.text('Extra 30 minutes of work')).toBe('30 Minuten zusätzliche Arbeit');
  });

  it('changes only the fields that hold catalogue content, never names, addresses or messages', () => {
    const createdAt = new Date('2026-11-06T09:00:00Z');
    const payload = {
      job: {
        serviceName: 'Lawn mowing + Hedge trimming',
        categoryName: 'Gardening',
        customerName: 'Lawn mowing',
        address: 'Lawn mowing',
        tasks: [{ key: 't0', label: 'Mow the lawn', done: false }],
        pro: { name: 'Hedge trimming' },
        createdAt,
      },
      categories: [
        { name: 'Gardening', services: [{ name: 'Lawn mowing', description: 'Mow, edge and clear', tasks: ['Mow the lawn', 'Rake'] }] },
      ],
      plans: [{ name: 'Lawn care', addonName: 'Seasonal pruning', tradeNames: ['Gardening'] }],
      addresses: [{ label: 'Lawn mowing' }],
      messages: [{ body: 'Lawn mowing' }],
    };
    const localized = localizeContent(payload, dictionary);
    expect(localized.job).toEqual({
      serviceName: 'Rasenmähen + Heckenschnitt',
      categoryName: 'Gartenarbeit',
      customerName: 'Lawn mowing',
      address: 'Lawn mowing',
      tasks: [{ key: 't0', label: 'Rasen mähen', done: false }],
      pro: { name: 'Hedge trimming' },
      createdAt,
    });
    expect(localized.job.createdAt).toBeInstanceOf(Date);
    expect(localized.categories[0]).toEqual({
      name: 'Gartenarbeit',
      services: [{ name: 'Rasenmähen', description: 'Mähen und Kanten schneiden', tasks: ['Rasen mähen', 'Rake'] }],
    });
    expect(localized.plans[0]).toEqual({ name: 'Rasenpflege', addonName: 'Saisonaler Rückschnitt', tradeNames: ['Gartenarbeit'] });
    expect(localized.addresses).toEqual([{ label: 'Lawn mowing' }]);
    expect(localized.messages).toEqual([{ body: 'Lawn mowing' }]);
    // The answer itself is left alone.
    expect(payload.job.serviceName).toBe('Lawn mowing + Hedge trimming');
  });

  it('knows when an answer has no content to translate, so no dictionary is loaded for it', () => {
    expect(hasContentFields({ unread: 3, newestId: 'x' })).toBe(false);
    expect(hasContentFields({ error: 'not_found' })).toBe(false);
    expect(hasContentFields({ user: { firstName: 'Sara', name: 'x' } })).toBe(false);
    expect(hasContentFields({ jobs: [{ serviceName: 'Lawn mowing' }] })).toBe(true);
    expect(hasContentFields({ categories: [{ name: 'Gardening' }] })).toBe(true);
    expect(localizeContent({ a: 1 }, ContentDictionary.empty)).toEqual({ a: 1 });
  });

  it('finds the English tasks behind the ones a pro ticked off in the app language, each once (D132)', () => {
    const stored = ['Mow the lawn', 'Rake', 'Rake'];
    expect(dictionary.englishOf(['Rasen mähen', 'Rake'], stored)).toEqual(['Mow the lawn', 'Rake']);
    // A task sent in English still matches, as from an app that has not reloaded yet.
    expect(dictionary.englishOf(['Mow the lawn'], stored)).toEqual(['Mow the lawn']);
    expect(dictionary.englishOf(['Rake', 'Rake'], stored)).toEqual(['Rake', 'Rake']);
    expect(dictionary.englishOf(['Rake', 'Rake', 'Rake'], stored)).toBeNull();
    expect(dictionary.englishOf(['Rasen mähen', 'Rasen mähen'], stored)).toBeNull();
    expect(dictionary.englishOf(['Unknown'], stored)).toBeNull();
    expect(dictionary.englishOf([], stored)).toEqual([]);
    expect(localizeContent({ visit: { tasksDone: ['Mow the lawn'] } }, dictionary)).toEqual({ visit: { tasksDone: ['Rasen mähen'] } });
  });

  it('cleans the team input: trimmed, no blanks, and tasks only for the English tasks the row has', () => {
    expect(
      cleanTranslations(
        {
          de: { name: '  Rasenmähen ', description: ' ', tasks: { 'Mow the lawn': ' Rasen mähen ', Gone: 'Weg', 'Edge the borders': '' } },
          sq: { name: '' },
        },
        ['Mow the lawn', 'Edge the borders'],
      ),
    ).toEqual({ de: { name: 'Rasenmähen', tasks: { 'Mow the lawn': 'Rasen mähen' } } });
  });

  it('ships translations for the standard catalogue, and migration 0056 lists exactly the same texts', () => {
    expect(
      standardTranslations({ name: 'Lawn mowing', description: 'Mow, edge and clear the clippings', tasks: ['Mow the lawn', 'Own task'] }),
    ).toEqual({
      de: { name: 'Rasenmähen', description: 'Mähen, Kanten schneiden und Schnittgut entfernen', tasks: { 'Mow the lawn': 'Rasen mähen' } },
      sq: {
        name: 'Kositja e barit',
        description: 'Kositje, prerje e skajeve dhe pastrim i barit të prerë',
        tasks: { 'Mow the lawn': 'Kositja e lëndinës' },
      },
    });
    const sql = readFileSync(join(import.meta.dirname, '../../migrations/0056_content_translations.sql'), 'utf8');
    const rows = [...sql.matchAll(/^ {2}\('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)'\)[,;]$/gm)].map(([, en, de, sq]) =>
      [en, de, sq].map((text) => (text ?? '').replace(/''/g, "'")),
    );
    expect(Object.fromEntries(rows.map(([en, de, sq]) => [en, { de, sq }]))).toEqual(STANDARD_TEXTS);
  });
});

describe('content in the reader language through the API (D131)', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestContext();
  });
  afterAll(() => t.close());
  beforeEach(() => resetDatabase(t.pool));

  const getIn = (url: string, language: string | null, cookie?: string) =>
    t.app.inject({
      method: 'GET',
      url,
      headers: { ...(language ? { 'accept-language': language } : {}), ...(cookie ? { cookie } : {}) },
    });

  it('answers the catalogue in German where the team translated it, English elsewhere, and keeps /admin as stored', async () => {
    const market = await seedMarket(t.pool);
    const admin = await signInAdmin(t);
    const saved = await call(t, 'PATCH', `/admin/services/${market.mowing}`, {
      cookie: admin,
      body: {
        tasks: ['Mow the lawn', 'Edge the borders'],
        translations: {
          de: { name: 'Rasenmähen', description: 'Mähen und Kanten', tasks: { 'Mow the lawn': 'Rasen mähen', Gone: 'Weg' } },
        },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().service.translations).toEqual({
      de: { name: 'Rasenmähen', description: 'Mähen und Kanten', tasks: { 'Mow the lawn': 'Rasen mähen' } },
    });
    await call(t, 'PATCH', `/admin/categories/${market.gardening}`, {
      cookie: admin,
      body: { translations: { de: { name: 'Gartenarbeit' } } },
    });

    const german = (await getIn('/catalogue', 'de')).json();
    const gardening = german.categories.find((c: { id: string }) => c.id === market.gardening);
    expect(gardening.name).toBe('Gartenarbeit');
    expect(gardening.services.find((s: { id: string }) => s.id === market.mowing)).toMatchObject({
      name: 'Rasenmähen',
      description: 'Mähen und Kanten',
      tasks: ['Rasen mähen', 'Edge the borders'],
    });
    // Not translated yet: English.
    expect(gardening.services.find((s: { id: string }) => s.id === market.hedge).name).toBe('Hedge trimming');
    // Albanian has no translation: English, and so is a request without a language.
    expect((await getIn('/catalogue', 'sq')).json().categories[0].name).toBe('Gardening');
    expect((await getIn('/catalogue', null)).json().categories[0].name).toBe('Gardening');

    const panel = (await getIn('/admin/catalogue', 'de', admin)).json();
    expect(panel.categories.find((c: { id: string }) => c.id === market.gardening)).toMatchObject({
      name: 'Gardening',
      translations: { de: { name: 'Gartenarbeit' } },
    });

    // Changing the English tasks drops the translations of tasks the service no longer has.
    const retasked = await call(t, 'PATCH', `/admin/services/${market.mowing}`, { cookie: admin, body: { tasks: ['Edge the borders'] } });
    expect(retasked.json().service.translations).toEqual({ de: { name: 'Rasenmähen', description: 'Mähen und Kanten' } });
  });

  it('shows a message in the inbox in the language the app asks for, and keeps text messages in English', async () => {
    const market = await seedMarket(t.pool);
    await t.pool.query(`UPDATE services SET translations = '{"de": {"name": "Rasenmähen"}}' WHERE id = $1`, [market.mowing]);
    const cookie = await signIn(t, '+4915200000099', 'pro', 'Daniel');
    const user = await t.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', ['+4915200000099']);
    const userId = user.rows[0]?.id ?? '';
    const when = formatSlot(new Date('2026-11-06T09:00:00Z'), 'Europe/Berlin');
    // A kind whose channels the team does not choose goes by text message to anyone with a phone.
    await enqueue(t.pool, userId, 'pro_account', messages.jobOffer('Lawn mowing', when, 3731));

    const english = `MISK: new job, Lawn mowing on ${when.in('en')}. You earn €37.31. Open the app within 15 minutes to accept.`;
    expect((await getIn('/inbox', null, cookie)).json().messages[0].body).toBe(english);
    const german = (await getIn('/inbox', 'de', cookie)).json().messages[0].body as string;
    expect(german).toContain('MISK: neuer Auftrag, Rasenmähen am ');
    expect(german).toContain('37,31');
    expect(german).not.toContain('Lawn mowing');

    const sms = await t.pool.query<{ body: string }>("SELECT body FROM notifications WHERE user_id = $1 AND channel = 'sms'", [userId]);
    expect(sms.rows.map((row) => row.body)).toEqual([english]);
  });

  it('keeps a plan translations when the control panel saves the plan without them', async () => {
    const market = await seedMarket(t.pool);
    const admin = await signInAdmin(t);
    const body = {
      name: 'Lawn care',
      categoryId: market.gardening,
      priceCents: 4900,
      frequency: 'weekly',
      visitMinutes: 60,
      tasks: ['Mow', 'Edge'],
      addonName: null,
      addonPriceCents: null,
      seasonal: false,
      minTermMonths: 3,
      pauseNoticeDays: 7,
      maxPauseWeeks: 4,
      proSharePct: 70,
    };
    const created = await call(t, 'POST', '/admin/plans', {
      cookie: admin,
      body: { ...body, translations: { sq: { name: 'Kujdesi për lëndinën', tasks: { Mow: 'Kositja', Edge: 'Prerja e skajeve' } } } },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().plan.id as string;
    const saved = await call(t, 'PUT', `/admin/plans/${id}`, { cookie: admin, body: { ...body, tasks: ['Mow'] } });
    expect(saved.json().plan.translations).toEqual({ sq: { name: 'Kujdesi për lëndinën', tasks: { Mow: 'Kositja' } } });
  });
});
