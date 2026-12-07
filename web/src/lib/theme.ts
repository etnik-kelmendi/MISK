import { useSyncExternalStore } from 'react';

/**
 * Light and dark mode (D136). By default the app follows the device's own setting ("system") and switches when it
 * changes, e.g. when a phone turns dark at sunset. Choosing light or dark with the switch is remembered on this device
 * only (browser storage); "Use device setting" goes back to following the device.
 */
export type ThemeChoice = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'misk.theme';
export const DARK_QUERY = '(prefers-color-scheme: dark)';
/** The browser bar and phone status bar colour for each mode; light is the brand green of the manifest. */
export const THEME_BAR_COLORS: Record<Theme, string> = { light: '#0b7a55', dark: '#0e1411' };

export interface ThemeState {
  choice: ThemeChoice;
  theme: Theme;
}

function isChoice(value: unknown): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** The saved choice; "system" when nothing is saved or storage is blocked (private mode, blocked site data). */
export function readChoice(storage: Pick<Storage, 'getItem'> | null = safeStorage()): ThemeChoice {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY);
    return isChoice(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

/** Saves the choice; "system" removes it. A blocked storage only means the choice is not remembered. */
export function saveChoice(choice: ThemeChoice, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): void {
  try {
    if (choice === 'system') storage?.removeItem(THEME_STORAGE_KEY);
    else storage?.setItem(THEME_STORAGE_KEY, choice);
  } catch (error) {
    console.warn('Could not remember the colour mode', error);
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function darkQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null;
}

/** Whether the device is set to dark; false where the browser cannot tell. */
export function systemPrefersDark(): boolean {
  return darkQuery()?.matches ?? false;
}

export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): Theme {
  if (choice === 'system') return prefersDark ? 'dark' : 'light';
  return choice;
}

/** Puts the mode on <html> (the stylesheet's `[data-theme='dark']` tokens), native controls and the browser bar. */
export function applyTheme(theme: Theme, doc: Document = document): void {
  const root = doc.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  let bar = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!bar) {
    bar = doc.createElement('meta');
    bar.name = 'theme-color';
    doc.head.appendChild(bar);
  }
  bar.content = THEME_BAR_COLORS[theme];
}

// One shared state for the whole page, so every switch and the page itself always agree.
let state: ThemeState = { choice: 'system', theme: 'light' };
const listeners = new Set<() => void>();

function update(choice: ThemeChoice): void {
  const theme = resolveTheme(choice, systemPrefersDark());
  if (choice !== state.choice || theme !== state.theme) state = { choice, theme };
  applyTheme(state.theme);
  listeners.forEach((listener) => listener());
}

let watchedQuery: MediaQueryList | null = null;
let watchingStorage = false;
const onDeviceChange = () => update(state.choice);
const onStorage = (event: StorageEvent) => {
  if (event.key === THEME_STORAGE_KEY || event.key === null) update(readChoice());
};

/**
 * Applies the saved mode before the first render and keeps it current: when the device switches between light and
 * dark, and when another tab of the app changes the choice. Safe to call again; it then listens only once.
 */
export function startTheme(): void {
  const query = darkQuery();
  if (query !== watchedQuery) {
    watchedQuery?.removeEventListener('change', onDeviceChange);
    query?.addEventListener('change', onDeviceChange);
    watchedQuery = query;
  }
  if (!watchingStorage && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    watchingStorage = true;
  }
  update(readChoice());
}

/** Chooses light, dark or the device's setting, remembers it on this device and applies it at once. */
export function setThemeChoice(choice: ThemeChoice): void {
  saveChoice(choice);
  update(choice);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): ThemeState {
  return state;
}

/** The current choice and the mode shown, updating when either changes. */
export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
