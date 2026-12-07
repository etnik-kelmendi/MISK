/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPLE_TOUCH_ICON, FAVICON_PNG, FAVICON_SVG, headTags, MANIFEST_FILE, MANIFEST_ICONS, webManifest } from './manifest';

/** D134: the manifest that makes MISK installable, and the icons it points at. */

// Built from the file's own path: Vite rewrites `new URL(..., import.meta.url)` into an asset URL, not a file one.
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../public');

/** Width and height from a PNG's IHDR chunk, or null when the file is not a PNG. */
function pngSize(path: string): { width: number; height: number } | null {
  const bytes = readFileSync(path);
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((byte, i) => bytes[i] === byte) || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function publicFile(src: string): string {
  return join(PUBLIC_DIR, ...src.split('/').filter(Boolean));
}

describe('webManifest', () => {
  it.each(['app', 'admin'] as const)('has what browsers need to install the %s site', (site) => {
    const manifest = webManifest(site);
    expect(manifest.name).not.toBe('');
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
    expect(manifest.id.startsWith('/')).toBe(true);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/);
    // Chrome asks for a 192 and a 512 icon; Android crops maskable ones to its own shape.
    for (const size of ['192x192', '512x512']) {
      expect(manifest.icons).toContainEqual(expect.objectContaining({ sizes: size, purpose: 'any' }));
      expect(manifest.icons).toContainEqual(expect.objectContaining({ sizes: size, purpose: 'maskable' }));
    }
  });

  it('opens the app on its home page and the control panel on its overview, as separate apps', () => {
    const app = webManifest('app');
    const admin = webManifest('admin');
    expect(app).toMatchObject({ name: 'MISK', start_url: '/', scope: '/' });
    expect(admin).toMatchObject({ start_url: '/admin', scope: '/' });
    expect(admin.id).not.toBe(app.id);
    expect(admin.short_name).not.toBe(app.short_name);
  });

  it('gives every call its own copy of the icons', () => {
    const first = webManifest('app');
    for (const icon of first.icons) icon.src = '/changed.png';
    expect(webManifest('app').icons.map((icon) => icon.src)).toEqual(MANIFEST_ICONS.map((icon) => icon.src));
  });

  it('is valid JSON with the same content', () => {
    const manifest = webManifest('app');
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest);
  });
});

describe('icon files', () => {
  const pngs = [...MANIFEST_ICONS.map((icon) => ({ src: icon.src, sizes: icon.sizes })), APPLE_TOUCH_ICON, FAVICON_PNG];

  it.each(pngs)('$src is a PNG of $sizes', ({ src, sizes }) => {
    const path = publicFile(src);
    expect(existsSync(path)).toBe(true);
    const [width, height] = sizes.split('x').map(Number);
    expect(pngSize(path)).toEqual({ width, height });
  });

  it('has the SVG favicon', () => {
    expect(readFileSync(publicFile(FAVICON_SVG), 'utf8')).toMatch(/^<svg /);
  });
});

describe('headTags', () => {
  it('links the manifest and the home screen icon, and names the app on iPhones', () => {
    const tags = headTags('app');
    expect(tags).toContainEqual({ tag: 'link', attrs: { rel: 'manifest', href: `/${MANIFEST_FILE}` } });
    expect(tags).toContainEqual(
      expect.objectContaining({ attrs: expect.objectContaining({ rel: 'apple-touch-icon', href: APPLE_TOUCH_ICON.src }) }),
    );
    expect(tags).toContainEqual({ tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: 'MISK' } });
    expect(headTags('admin')).toContainEqual({ tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: 'MISK Admin' } });
  });

  it('only links to files under the site root', () => {
    for (const { attrs } of headTags('app')) {
      if (attrs.href !== undefined) expect(attrs.href).toMatch(/^\/[a-z0-9/._-]+$/);
    }
  });
});
