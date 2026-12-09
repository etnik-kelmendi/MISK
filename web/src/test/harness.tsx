import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { createApi } from '../api/client';
import { MarketProvider } from '../api/MarketContext';
import type { Catalogue, User } from '../api/types';
import { AppRoutes } from '../App';
import { AuthProvider } from '../auth/AuthContext';
import type { AppConfig } from '../config';
import i18n from '../i18n';

export const BASE = 'http://api.test';
export const config: AppConfig = { site: 'app', apiBaseUrl: BASE, termsUrl: null, privacyUrl: null };

export const catalogue: Catalogue = {
  timezone: 'Europe/Berlin',
  feeCents: 290,
  proSharePct: 82,
  categories: [
    {
      id: 'cat-garden',
      slug: 'gardening',
      name: 'Gardening',
      icon: 'leaf',
      approvedPros: 3,
      services: [
        {
          id: 'svc-mow',
          categoryId: 'cat-garden',
          name: 'Lawn mowing',
          description: 'Mow, edge and clear',
          priceCents: 3500,
          durationMinutes: 60,
          sizeSmallPct: 100,
          sizeMediumPct: 130,
          sizeLargePct: 170,
          sortOrder: 0,
          active: true,
          pricing: 'fixed',
          isNew: false,
        },
      ],
    },
  ],
};

export const users: Record<'customer' | 'pro' | 'admin' | 'new', User> = {
  customer: { id: 'u-customer', role: 'customer', phone: '+4915100000001', username: null, email: null, firstName: 'Sara', lastName: null },
  pro: { id: 'u-pro', role: 'pro', phone: '+4915100000002', username: null, email: null, firstName: 'Daniel', lastName: null },
  admin: {
    id: 'u-admin',
    role: 'admin',
    phone: null,
    username: 'admin',
    email: null,
    firstName: null,
    lastName: null,
    adminRole: 'admin',
    areas: ['overview', 'bookings', 'providers', 'users', 'plans', 'catalogue', 'fees', 'zones', 'notifications', 'team', 'support'],
  },
  new: { id: 'u-new', role: null, phone: '+4915100000003', username: null, email: null, firstName: null, lastName: null },
};

type Answer = { status?: number; body?: unknown };
/** A fixed answer, or a function of the request; a function may answer later (a Promise) to test "sending" states. */
type Reply = Answer | ((request: { body: unknown; url: URL }) => Answer | Promise<Answer>);

export interface FakeApi {
  /** Every call made, as "METHOD /path". */
  calls: string[];
  /** The Accept-Language of each call in `calls`, in the same order (D131). */
  languages: (string | null)[];
  bodies: Record<string, unknown>;
  on: (route: string, reply: Reply) => void;
}

/** The app's frequent unread check, answered from whatever the test's GET /inbox answers (D87). */
async function unreadFromInbox(inbox: Reply | undefined, url: URL): Promise<Answer> {
  const answer = await (typeof inbox === 'function' ? inbox({ body: undefined, url }) : (inbox ?? { body: { messages: [], unread: 0 } }));
  const data = answer.body as { messages?: { id: string }[]; unread?: number } | undefined;
  return answer.status && answer.status >= 400
    ? answer
    : { body: { unread: data?.unread ?? 0, newestId: data?.messages?.[0]?.id ?? null } };
}

/**
 * Replaces fetch with a router keyed by "METHOD /path" (query string ignored). Unknown routes answer
 * 404, so a test fails loudly when a page calls something unexpected.
 */
export function fakeApi(user: User | null): FakeApi {
  const routes = new Map<string, Reply>();
  const calls: string[] = [];
  const languages: (string | null)[] = [];
  const bodies: Record<string, unknown> = {};
  routes.set('GET /catalogue', { body: catalogue });
  // A first-time customer: no saved cards and no earlier choice (D73).
  routes.set('GET /payment-methods', { body: { cards: [], cardsAvailable: true, last: null, publishableKey: null } });
  routes.set('GET /inbox', { body: { messages: [], unread: 0 } });
  // Home (D89): no saved addresses, no plans banner and no pros near, unless a test says so.
  routes.set('GET /addresses', { body: { addresses: [], max: 10 } });
  routes.set('GET /home', { body: { plan: null, pros: [] } });
  // Profile (D92): English, no support contact set up and no favourite pros, unless a test says so.
  routes.set('GET /account/settings', { body: { language: 'en', languages: ['en', 'de', 'sq'], support: { email: null, phone: null } } });
  routes.set('GET /favourites/pros', { body: { pros: [] } });
  // No email change waiting (D97); an account with an email is taken to have a password.
  routes.set('GET /account/email', { body: { email: user?.email ?? null, hasPassword: Boolean(user?.email), pending: null } });
  // A pro has no requests to move a plan visit unless a test says so (D77).
  routes.set('GET /pro/visit-moves', { body: { moves: [] } });
  // No support messages (D115): the control panel checks on every page, the customer's chat is empty.
  routes.set('GET /admin/support/unread', { body: { unread: 0, newestId: '0', arrived: [] } });
  routes.set('GET /support/messages', { body: { messages: [], hasMore: false, readUpTo: '0' } });
  // No "You cancelled this job" notices on the Jobs page unless a test says so (D94).
  routes.set('GET /pro/cancellations', { body: { cancellations: [] } });
  // No referral credit (D140) on Review & pay unless a test says so.
  routes.set('GET /credit', { body: { balanceCents: 0 } });
  // Google and Apple sign-in are off (D147), and the team member has no saved views (D145), unless a test says so.
  routes.set('GET /auth/social/providers', { body: { google: null, apple: null } });
  routes.set('GET /admin/saved-views', { body: { views: [] } });
  routes.set('GET /auth/me', user ? { body: { user } } : { status: 401, body: { error: 'unauthenticated' } });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const key = `${init?.method ?? 'GET'} ${url.pathname}`;
      calls.push(key);
      languages.push(new Headers(init?.headers).get('Accept-Language'));
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body;
      bodies[key] = body;
      const reply = routes.get(key) ?? (key === 'GET /inbox/unread' ? unreadFromInbox(routes.get('GET /inbox'), url) : undefined);
      const resolved = await (typeof reply === 'function'
        ? reply({ body, url })
        : (reply ?? { status: 404, body: { error: 'not_found' } }));
      const status = resolved.status ?? 200;
      return new Response(status === 204 ? null : JSON.stringify(resolved.body ?? {}), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return { calls, languages, bodies, on: (route, reply) => routes.set(route, reply) };
}

/** Renders a page of the site it belongs to: /admin pages on the control panel, the rest in the app. */
export function renderAt(path: string, site: 'app' | 'admin' = path.startsWith('/admin') ? 'admin' : 'app') {
  return render(
    <ApiProvider api={createApi(BASE, { language: () => i18n.language })} config={config}>
      <AuthProvider>
        <MarketProvider>
          <RouterProvider router={createMemoryRouter([{ path: '*', element: <AppRoutes site={site} /> }], { initialEntries: [path] })} />
        </MarketProvider>
      </AuthProvider>
    </ApiProvider>,
  );
}
