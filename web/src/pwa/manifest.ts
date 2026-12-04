/**
 * The web app manifest and the head tags that let phones install MISK on the home screen (D134).
 * Pure data: vite.config.ts serves and emits it per site, so it must not touch the DOM or Node.
 */

/** Which website a build is (the same split as `Site` in src/config.ts). */
export type ManifestSite = 'app' | 'admin';

/** The file name the manifest is served under, at the site root. */
export const MANIFEST_FILE = 'manifest.webmanifest';
export const MANIFEST_CONTENT_TYPE = 'application/manifest+json';

/** --brand and --bg in src/index.css: the title bar and the splash screen while the app starts. */
export const THEME_COLOR = '#0b7a55';
export const BACKGROUND_COLOR = '#eef3f0';

export interface ManifestIcon {
  src: string;
  sizes: string;
  type: 'image/png';
  purpose: 'any' | 'maskable';
}

export interface WebManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: string;
  dir: 'ltr';
  start_url: string;
  scope: string;
  display: 'standalone';
  theme_color: string;
  background_color: string;
  categories: string[];
  icons: ManifestIcon[];
}

/** Drawn by scripts/make-icons.mjs; src/pwa/manifest.test.ts checks every file exists at its size. */
export const MANIFEST_ICONS: readonly ManifestIcon[] = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

export const APPLE_TOUCH_ICON = { src: '/icons/apple-touch-icon.png', sizes: '180x180' } as const;
export const FAVICON_SVG = '/icons/favicon.svg';
export const FAVICON_PNG = { src: '/icons/favicon-32.png', sizes: '32x32' } as const;

/**
 * What each site installs as. The app opens on its home page, where customers and pros both start; the control
 * panel opens on its overview. Both keep the whole origin in scope so sign-in pages stay inside the installed app.
 */
const SITES: Record<ManifestSite, Pick<WebManifest, 'id' | 'name' | 'short_name' | 'description' | 'start_url' | 'categories'>> = {
  app: {
    id: '/',
    name: 'MISK',
    short_name: 'MISK',
    description: 'Book trusted craftsmen and gardeners at a fixed price.',
    start_url: '/',
    categories: ['lifestyle', 'shopping'],
  },
  admin: {
    id: '/admin',
    name: 'MISK Control panel',
    short_name: 'MISK Admin',
    description: 'The MISK team’s control panel for bookings, pros and payouts.',
    start_url: '/admin',
    categories: ['business', 'productivity'],
  },
};

export function webManifest(site: ManifestSite): WebManifest {
  return {
    ...SITES[site],
    lang: 'en',
    dir: 'ltr',
    scope: '/',
    display: 'standalone',
    theme_color: THEME_COLOR,
    background_color: BACKGROUND_COLOR,
    icons: MANIFEST_ICONS.map((icon) => ({ ...icon })),
  };
}

/** A tag for the page's <head>, in the shape Vite's transformIndexHtml takes. */
export interface HeadTag {
  tag: 'link' | 'meta';
  attrs: Record<string, string>;
}

/**
 * The manifest link plus the tags iPhones and iPads read instead of (or besides) the manifest: the home screen
 * icon, its title, and opening full screen. Web Push on iOS only works once the app is opened from the home screen.
 */
export function headTags(site: ManifestSite): HeadTag[] {
  return [
    { tag: 'link', attrs: { rel: 'manifest', href: `/${MANIFEST_FILE}` } },
    { tag: 'link', attrs: { rel: 'icon', href: FAVICON_SVG, type: 'image/svg+xml' } },
    { tag: 'link', attrs: { rel: 'icon', href: FAVICON_PNG.src, sizes: FAVICON_PNG.sizes, type: 'image/png' } },
    { tag: 'link', attrs: { rel: 'apple-touch-icon', href: APPLE_TOUCH_ICON.src, sizes: APPLE_TOUCH_ICON.sizes } },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: SITES[site].short_name } },
    { tag: 'meta', attrs: { name: 'mobile-web-app-capable', content: 'yes' } },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-capable', content: 'yes' } },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-status-bar-style', content: 'default' } },
  ];
}
