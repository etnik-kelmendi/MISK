/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { applyTheme, readChoice, resolveTheme, saveChoice, setThemeChoice, startTheme, THEME_BAR_COLORS, THEME_STORAGE_KEY } from './theme';

/** D136: light and dark mode, following the device unless chosen on this device. */

/** A device whose dark setting the test can flip, like a phone switching at sunset. */
function fakeDevice(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    get matches() {
      return dark;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal('matchMedia', (media: string) => {
    expect(media).toBe('(prefers-color-scheme: dark)');
    return query;
  });
  return {
    turn(next: boolean) {
      dark = next;
      listeners.forEach((listener) => listener());
    },
    listeners,
  };
}

const shown = () => document.documentElement.dataset.theme;
const barColor = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content;

describe('the saved choice', () => {
  it('is "system" when nothing, something unknown or nothing readable is saved', () => {
    expect(readChoice()).toBe('system');
    window.localStorage.setItem(THEME_STORAGE_KEY, 'purple');
    expect(readChoice()).toBe('system');
    expect(readChoice(null)).toBe('system');
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(readChoice(blocked)).toBe('system');
  });

  it('remembers light and dark, and forgets the choice for "system"', () => {
    saveChoice('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(readChoice()).toBe('dark');
    saveChoice('light');
    expect(readChoice()).toBe('light');
    saveChoice('system');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('keeps working when storage is blocked; the choice is just not remembered', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const blocked = {
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    expect(() => saveChoice('dark', blocked)).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('the mode shown', () => {
  it('follows the device for "system" and the choice otherwise', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('is set on <html>, on native controls and on the browser bar', () => {
    applyTheme('dark');
    expect(shown()).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(barColor()).toBe(THEME_BAR_COLORS.dark);
    applyTheme('light');
    expect(shown()).toBe('light');
    expect(barColor()).toBe(THEME_BAR_COLORS.light);
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  });

  it('is light where the browser cannot tell the device setting', () => {
    startTheme();
    expect(shown()).toBe('light');
  });
});

describe('following the device', () => {
  it('starts dark on a dark phone and switches when the phone does', () => {
    const device = fakeDevice(true);
    startTheme();
    expect(shown()).toBe('dark');
    device.turn(false);
    expect(shown()).toBe('light');
    device.turn(true);
    expect(shown()).toBe('dark');
  });

  it('keeps a chosen mode when the phone switches, until "Use device setting"', () => {
    const device = fakeDevice(true);
    startTheme();
    setThemeChoice('light');
    expect(shown()).toBe('light');
    device.turn(false);
    device.turn(true);
    expect(shown()).toBe('light');
    setThemeChoice('system');
    expect(shown()).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('applies the choice saved earlier on this device at start', () => {
    fakeDevice(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    startTheme();
    expect(shown()).toBe('dark');
  });

  it('listens to the device once, however often it is started', () => {
    const device = fakeDevice(false);
    startTheme();
    startTheme();
    expect(device.listeners.size).toBe(1);
  });

  it('follows a choice made in another tab of the app', () => {
    fakeDevice(false);
    startTheme();
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }));
    expect(shown()).toBe('dark');
  });
});

describe('before the app loads (index.html)', () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');
  const boot = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  const runBoot = () => new Function(boot)();

  it('has a boot script in <head>, before the stylesheet paints', () => {
    expect(boot).toContain(THEME_STORAGE_KEY);
    expect(html.indexOf(boot)).toBeLessThan(html.indexOf('</head>'));
  });

  it.each([
    { saved: null, deviceDark: true },
    { saved: null, deviceDark: false },
    { saved: 'dark', deviceDark: false },
    { saved: 'light', deviceDark: true },
    { saved: 'purple', deviceDark: true },
  ])('shows the same mode as the app for saved $saved on a device dark=$deviceDark', ({ saved, deviceDark }) => {
    fakeDevice(deviceDark);
    if (saved) window.localStorage.setItem(THEME_STORAGE_KEY, saved);
    document.documentElement.removeAttribute('data-theme');
    runBoot();
    const early = { theme: shown(), bar: barColor(), scheme: document.documentElement.style.colorScheme };
    startTheme();
    expect(early).toEqual({ theme: shown(), bar: barColor(), scheme: document.documentElement.style.colorScheme });
  });

  it('falls back to the device when storage is blocked', () => {
    fakeDevice(true);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    runBoot();
    expect(shown()).toBe('dark');
  });
});
