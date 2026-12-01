import swSource from '../public/sw.js?raw';

/**
 * D122: the push service worker. Its file is plain script with no imports, so it is run here against a fake worker scope
 * (`self`, its windows and its registration) and its listeners are called like the browser would.
 */

const ORIGIN = 'https://app.misk.test';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const EDGE = `${CHROME} Edg/130.0.0.0`;
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_HOME_SCREEN = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

interface FakeClient {
  url: string;
  visibilityState: 'visible' | 'hidden';
  focused?: boolean;
  postMessage: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  navigate?: ReturnType<typeof vi.fn>;
}

interface FakeNotification {
  close: ReturnType<typeof vi.fn>;
}

type Handler = (event: unknown) => void;

/** How a window reacts to the question: it answers over the port it got, or not at all, or throws. */
type Reaction = 'handled' | 'not-handled' | 'garbage' | 'silent' | 'throws';

function client(overrides: Partial<FakeClient> = {}, reaction: Reaction = 'silent'): FakeClient {
  return {
    url: `${ORIGIN}/pro/week`,
    visibilityState: 'visible',
    postMessage: vi.fn((_message: unknown, ports: { postMessage: (data: unknown) => void }[]) => {
      if (reaction === 'throws') throw new Error('The window is gone');
      if (reaction === 'handled') ports[0]?.postMessage({ handled: true });
      if (reaction === 'not-handled') ports[0]?.postMessage({ handled: false });
      if (reaction === 'garbage') ports[0]?.postMessage('yes');
    }),
    focus: vi.fn(async () => undefined),
    ...overrides,
  };
}

function world(options: { windows?: FakeClient[]; userAgent?: string; matchAll?: () => Promise<FakeClient[]> } = {}) {
  const listeners = new Map<string, Handler>();
  const timers: { run: () => void; cleared: boolean }[] = [];
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const open: FakeNotification[] = [];
  const registration = {
    showNotification: vi.fn(async (title: string, notificationOptions: Record<string, unknown>) => {
      shown.push({ title, options: notificationOptions });
      open.push({ close: vi.fn() });
    }),
    getNotifications: vi.fn(async () => open),
  };
  const clients = {
    matchAll: vi.fn(options.matchAll ?? (async () => options.windows ?? [])),
    openWindow: vi.fn(async () => null),
    claim: vi.fn(async () => undefined),
  };
  /** A message channel that delivers what is posted on port2 to port1, like the real one. */
  class FakeChannel {
    port1: { onmessage: ((event: { data: unknown }) => void) | null; close: () => void } = { onmessage: null, close: () => undefined };
    port2 = { postMessage: (data: unknown) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
  }
  const scope = {
    addEventListener: (type: string, handler: Handler) => listeners.set(type, handler),
    registration,
    clients,
    skipWaiting: vi.fn(),
    location: { origin: ORIGIN },
    navigator: { userAgent: options.userAgent ?? CHROME },
    MessageChannel: FakeChannel,
    setTimeout: (run: () => void) => {
      timers.push({ run, cleared: false });
      return timers.length - 1;
    },
    clearTimeout: (id: number) => {
      const timer = timers[id];
      if (timer) timer.cleared = true;
    },
  };
  new Function('self', swSource)(scope);

  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  /** Lets the worker ask its windows, then lets the 500 ms for the answer run out when nobody answered. */
  async function waitForAnswers() {
    await settle();
    for (const timer of timers) if (!timer.cleared) timer.run();
    await settle();
  }

  /** A push as the browser delivers it; `data` is what the server sent. Resolves when the worker is done with it. */
  async function push(data: unknown, { answers = true }: { answers?: boolean } = {}) {
    const waiting: Promise<unknown>[] = [];
    const event = {
      data:
        typeof data === 'string'
          ? { json: () => JSON.parse(data) as unknown, text: () => data }
          : { json: () => data, text: () => JSON.stringify(data) },
      waitUntil: (promise: Promise<unknown>) => waiting.push(promise),
    };
    listeners.get('push')?.(event);
    if (answers) await waitForAnswers();
    await Promise.all(waiting);
  }

  async function click(url: unknown) {
    const waiting: Promise<unknown>[] = [];
    const notification = { close: vi.fn(), data: url === undefined ? undefined : { url } };
    listeners.get('notificationclick')?.({ notification, waitUntil: (promise: Promise<unknown>) => waiting.push(promise) });
    await Promise.all(waiting);
    return notification;
  }

  return { scope, listeners, shown, open, registration, clients, push, click, timers };
}

const request = { title: 'MISK', body: 'MISK: new job, Lawn mowing.', url: '/pro', offer: { sound: true, request: true, to: 'u-pro' } };
const teamJob = { title: 'MISK', body: 'MISK: the team gave you a job.', offer: { sound: true } };

describe('a push about a new job request', () => {
  it('shows nothing when a visible window of the app says it shows the request', async () => {
    const win = client({}, 'handled');
    const w = world({ windows: [win] });
    await w.push(request);
    expect(win.postMessage).toHaveBeenCalledTimes(1);
    expect(win.postMessage.mock.calls[0]?.[0]).toEqual({ type: 'misk-job-request', to: 'u-pro' });
    expect(win.postMessage.mock.calls[0]?.[1]).toHaveLength(1);
    expect(w.registration.showNotification).not.toHaveBeenCalled();
    expect(w.clients.matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
  });

  it('shows it when the window does not answer within the time', async () => {
    const win = client({}, 'silent');
    const w = world({ windows: [win] });
    await w.push(request);
    expect(w.shown).toEqual([
      {
        title: 'MISK',
        options: {
          body: 'MISK: new job, Lawn mowing.',
          tag: 'misk-offer',
          renotify: true,
          requireInteraction: true,
          silent: false,
          data: { url: '/pro' },
        },
      },
    ]);
  });

  it('waits for the answer, and not past the 500 ms the worker allows', async () => {
    const w = world({ windows: [client({}, 'silent')] });
    const done = w.push(request, { answers: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(w.shown).toHaveLength(0);
    expect(w.timers).toHaveLength(1);
    for (const timer of w.timers) timer.run();
    await done;
    expect(w.shown).toHaveLength(1);
  });

  it.each([
    ['answers "not handled"', 'not-handled'],
    ['answers something else', 'garbage'],
    ['cannot be asked', 'throws'],
  ] as const)('shows it when the window %s', async (_name, reaction) => {
    const w = world({ windows: [client({}, reaction)] });
    await w.push(request);
    expect(w.shown).toHaveLength(1);
  });

  it('shows it when the windows cannot be listed, so a request is never lost', async () => {
    const w = world({
      matchAll: async () => {
        throw new Error('no clients');
      },
    });
    await w.push(request);
    expect(w.shown).toHaveLength(1);
  });

  it('shows it, without asking, when no window is on screen or none is of this site', async () => {
    const hidden = client({ visibilityState: 'hidden' }, 'handled');
    const foreign = client({ url: 'https://elsewhere.test/pro' }, 'handled');
    const broken = client({ url: 'not a url' }, 'handled');
    const w = world({ windows: [hidden, foreign, broken] });
    await w.push(request);
    for (const other of [hidden, foreign, broken]) expect(other.postMessage).not.toHaveBeenCalled();
    expect(w.shown).toHaveLength(1);
    const none = world();
    await none.push(request);
    expect(none.shown).toHaveLength(1);
  });

  it('asks only the visible windows, and one answer from them is enough', async () => {
    const hidden = client({ visibilityState: 'hidden' }, 'handled');
    const silent = client({}, 'silent');
    const answering = client({}, 'handled');
    const w = world({ windows: [hidden, silent, answering] });
    await w.push(request);
    expect(hidden.postMessage).not.toHaveBeenCalled();
    expect(silent.postMessage).toHaveBeenCalled();
    expect(answering.postMessage).toHaveBeenCalled();
    expect(w.shown).toHaveLength(0);
  });

  it('keeps the sound choice: no offer sound makes it silent', async () => {
    const w = world();
    await w.push({ ...request, offer: { ...request.offer, sound: false } });
    expect(w.shown[0]?.options).toMatchObject({ tag: 'misk-offer', silent: true });
  });

  it('shows it without asking when the push does not name the user it is for', async () => {
    const win = client({}, 'handled');
    const w = world({ windows: [win] });
    for (const offer of [
      { sound: true, request: true },
      { sound: true, request: true, to: '' },
      { sound: true, request: 'yes', to: 'u-pro' },
    ]) {
      await w.push({ ...request, offer });
    }
    expect(win.postMessage).not.toHaveBeenCalled();
    expect(w.shown).toHaveLength(3);
  });
});

describe('every other push', () => {
  it('is always shown, and the windows are never asked: a job the team gave the pro, and any other message', async () => {
    const win = client({}, 'handled');
    const w = world({ windows: [win] });
    await w.push(teamJob);
    await w.push({ title: 'MISK', body: 'MISK: your pro is on the way.', url: '/bookings/b1/chat' });
    expect(win.postMessage).not.toHaveBeenCalled();
    expect(w.clients.matchAll).not.toHaveBeenCalled();
    expect(w.shown).toEqual([
      {
        title: 'MISK',
        options: {
          body: 'MISK: the team gave you a job.',
          tag: 'misk-offer',
          renotify: true,
          requireInteraction: true,
          silent: false,
          data: { url: '/' },
        },
      },
      {
        title: 'MISK',
        options: { body: 'MISK: your pro is on the way.', tag: 'misk', renotify: true, data: { url: '/bookings/b1/chat' } },
      },
    ]);
  });

  it('reads a text push, and keeps only addresses inside the app', async () => {
    const w = world();
    await w.push({ title: 'MISK', body: 'x', url: 'https://evil.test/' });
    await w.push({ title: 'MISK', body: 'y', url: '//evil.test' });
    expect(w.shown.map((n) => n.options.data)).toEqual([{ url: '/' }, { url: '/' }]);
    const text = world();
    const waiting: Promise<unknown>[] = [];
    text.listeners.get('push')?.({
      data: {
        json: () => {
          throw new SyntaxError('not json');
        },
        text: () => 'Plain words',
      },
      waitUntil: (promise: Promise<unknown>) => waiting.push(promise),
    });
    await Promise.all(waiting);
    expect(text.shown[0]).toMatchObject({ title: 'MISK', options: { body: 'Plain words', tag: 'misk' } });
  });
});

describe('Safari and iOS, which take away the permission of a site whose push shows nothing', () => {
  it.each([
    ['Safari on a Mac', MAC_SAFARI],
    ['Safari on an iPhone', IPHONE_SAFARI],
    ['a web app on the iPhone home screen', IPHONE_HOME_SCREEN],
  ])('shows a silent notification with its own tag and closes it at once: %s', async (_name, userAgent) => {
    const w = world({ userAgent, windows: [client({}, 'handled')] });
    await w.push(request);
    expect(w.shown).toEqual([
      { title: 'MISK', options: { body: 'MISK: new job, Lawn mowing.', tag: 'misk-request-handled', silent: true } },
    ]);
    expect(w.registration.getNotifications).toHaveBeenCalledWith({ tag: 'misk-request-handled' });
    expect(w.open).toHaveLength(1);
    expect(w.open[0]?.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Chrome', CHROME],
    ['Chrome on Android', ANDROID],
    ['Edge', EDGE],
    ['Firefox', FIREFOX],
  ])('shows nothing at all: %s', async (_name, userAgent) => {
    const w = world({ userAgent, windows: [client({}, 'handled')] });
    await w.push(request);
    expect(w.registration.showNotification).not.toHaveBeenCalled();
    expect(w.registration.getNotifications).not.toHaveBeenCalled();
  });

  it('shows the real notification when the silent one cannot be shown', async () => {
    const w = world({ userAgent: MAC_SAFARI, windows: [client({}, 'handled')] });
    const show = w.registration.showNotification;
    let refused = false;
    w.registration.showNotification = vi.fn(async (title: string, notificationOptions: Record<string, unknown>) => {
      if (!refused) {
        refused = true;
        throw new Error('refused');
      }
      await show(title, notificationOptions);
    });
    await w.push(request);
    expect(w.registration.showNotification).toHaveBeenCalledTimes(2);
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]?.options).toMatchObject({ tag: 'misk-offer' });
  });

  it('shows the normal notification, not the silent one, when nobody answers', async () => {
    const w = world({ userAgent: MAC_SAFARI, windows: [client({}, 'silent')] });
    await w.push(request);
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]?.options).toMatchObject({ tag: 'misk-offer', requireInteraction: true });
  });
});

describe('tapping a notification', () => {
  it('brings forward the window the person is looking at, and takes it to the page', async () => {
    const background = client({ visibilityState: 'hidden', navigate: vi.fn(async () => null) });
    const front = client({ visibilityState: 'visible' });
    front.navigate = vi.fn(async () => front);
    const w = world({ windows: [background, front] });
    const notification = await w.click('/pro');
    expect(notification.close).toHaveBeenCalled();
    expect(front.navigate).toHaveBeenCalledWith('/pro');
    expect(front.focus).toHaveBeenCalled();
    expect(background.navigate).not.toHaveBeenCalled();
    expect(w.clients.openWindow).not.toHaveBeenCalled();
  });

  it('prefers a focused window, then a visible one, then any', async () => {
    const hidden = client({ visibilityState: 'hidden' });
    const visible = client({ visibilityState: 'visible' });
    const focused = client({ visibilityState: 'hidden', focused: true });
    await world({ windows: [hidden, visible, focused] }).click('/');
    expect(focused.focus).toHaveBeenCalled();
    expect(visible.focus).not.toHaveBeenCalled();
    await world({ windows: [hidden, visible] }).click('/');
    expect(visible.focus).toHaveBeenCalled();
    expect(hidden.focus).not.toHaveBeenCalled();
    const only = client({ visibilityState: 'hidden' });
    await world({ windows: [only] }).click('/');
    expect(only.focus).toHaveBeenCalled();
  });

  it('only brings the window forward for the start page, and opens one when there is none', async () => {
    const open = client();
    open.navigate = vi.fn(async () => open);
    const w = world({ windows: [open] });
    await w.click('/');
    expect(open.navigate).not.toHaveBeenCalled();
    expect(open.focus).toHaveBeenCalled();
    const none = world();
    await none.click('/pro');
    expect(none.clients.openWindow).toHaveBeenCalledWith('/pro');
  });

  it('opens the page in a new window when a window the worker does not control refuses to be navigated', async () => {
    const stubborn = client();
    stubborn.navigate = vi.fn(async () => {
      throw new TypeError('Cannot navigate an uncontrolled client');
    });
    const w = world({ windows: [stubborn] });
    await w.click('/pro');
    expect(stubborn.navigate).toHaveBeenCalledWith('/pro');
    expect(w.clients.openWindow).toHaveBeenCalledWith('/pro');
  });

  it('opens a new window too when the window cannot be focused, and keeps to addresses inside the app', async () => {
    const stuck = client();
    stuck.focus = vi.fn(async () => {
      throw new Error('not allowed');
    });
    const w = world({ windows: [stuck] });
    await w.click('/');
    expect(w.clients.openWindow).toHaveBeenCalledWith('/');
    for (const bad of ['https://evil.test', '//evil.test', 42, undefined, 'javascript:alert(1)']) {
      const other = world();
      await other.click(bad);
      expect(other.clients.openWindow).toHaveBeenCalledWith('/');
    }
  });
});

describe('taking over', () => {
  it('skips waiting when installed, and claims the open windows when activated', async () => {
    const w = world();
    w.listeners.get('install')?.({});
    expect(w.scope.skipWaiting).toHaveBeenCalled();
    const waiting: Promise<unknown>[] = [];
    w.listeners.get('activate')?.({ waitUntil: (promise: Promise<unknown>) => waiting.push(promise) });
    await Promise.all(waiting);
    expect(w.clients.claim).toHaveBeenCalled();
    expect(waiting).toHaveLength(1);
  });
});
