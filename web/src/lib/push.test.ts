import type { Api } from '../api/client';
import { needsHomeScreen, pushState, type DeviceInfo } from './push';

/** D134: iPhones and iPads offer Web Push only to MISK added to the Home Screen, and the app says so. */

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

function device(overrides: Partial<DeviceInfo>): DeviceInfo {
  return { userAgent: IPHONE, maxTouchPoints: 5, matchMedia: () => ({ matches: false }), ...overrides };
}

function fakeApi(publicKey: string | null): Api & { get: ReturnType<typeof vi.fn> } {
  return { get: vi.fn(async () => ({ publicKey })) } as unknown as Api & { get: ReturnType<typeof vi.fn> };
}

describe('needsHomeScreen', () => {
  it('is true for an iPhone with MISK open in Safari or another browser', () => {
    expect(needsHomeScreen(device({}))).toBe(true);
    expect(needsHomeScreen(device({ userAgent: IPHONE_CHROME }))).toBe(true);
  });

  it('is true for an iPad that asks for the desktop site', () => {
    expect(needsHomeScreen(device({ userAgent: IPAD_DESKTOP, maxTouchPoints: 5 }))).toBe(true);
  });

  it('is false for a Mac, which has no touch screen and supports push in the browser', () => {
    expect(needsHomeScreen(device({ userAgent: IPAD_DESKTOP, maxTouchPoints: 0 }))).toBe(false);
  });

  it('is false once MISK is opened from the Home Screen', () => {
    expect(needsHomeScreen(device({ standalone: true }))).toBe(false);
    expect(needsHomeScreen(device({ matchMedia: (query) => ({ matches: query === '(display-mode: standalone)' }) }))).toBe(false);
  });

  it('is false on Android and without a browser', () => {
    expect(needsHomeScreen(device({ userAgent: ANDROID }))).toBe(false);
    expect(needsHomeScreen(null)).toBe(false);
  });

  it('works when the browser has no matchMedia', () => {
    expect(needsHomeScreen(device({ matchMedia: undefined }))).toBe(true);
  });
});

describe('pushState in a browser without Web Push', () => {
  // jsdom has no PushManager, like Safari on an iPhone outside the Home Screen.
  it('asks an iPhone to add MISK to the Home Screen when the server sends push', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    const api = fakeApi('server-key');
    await expect(pushState(api)).resolves.toBe('install_first');
    expect(api.get).toHaveBeenCalledWith('/push/key');
  });

  it('does not send an iPhone to the Home Screen when push is not set up on the server', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    await expect(pushState(fakeApi(null))).resolves.toBe('not_set_up');
  });

  it('says unsupported elsewhere, without asking the server', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID);
    const api = fakeApi('server-key');
    await expect(pushState(api)).resolves.toBe('unsupported');
    expect(api.get).not.toHaveBeenCalled();
  });
});
