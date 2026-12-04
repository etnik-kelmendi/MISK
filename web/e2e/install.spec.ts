import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ADMIN_PORT } from '../playwright.config';

/** D134: both built sites link a manifest that a phone can install, with icons that load. */

interface Manifest {
  name: string;
  start_url: string;
  display: string;
  icons: { src: string; sizes: string; purpose: string }[];
}

async function installable(page: Page, request: APIRequestContext, origin: string): Promise<Manifest> {
  await page.goto(`${origin}/`);
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBe('/manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/apple-touch-icon.png');

  const response = await request.get(`${origin}${href}`);
  expect(response.ok()).toBe(true);
  const manifest = (await response.json()) as Manifest;
  expect(manifest.display).toBe('standalone');
  for (const icon of manifest.icons) {
    const image = await request.get(`${origin}${icon.src}`);
    expect(image.ok(), icon.src).toBe(true);
    expect(image.headers()['content-type']).toContain('image/png');
  }
  return manifest;
}

test('the app can be added to the home screen as MISK', async ({ page, request, baseURL }) => {
  const manifest = await installable(page, request, baseURL ?? '');
  expect(manifest).toMatchObject({ name: 'MISK', start_url: '/' });
});

test('the control panel installs as its own app', async ({ page, request }) => {
  const manifest = await installable(page, request, `http://localhost:${ADMIN_PORT}`);
  expect(manifest).toMatchObject({ name: 'MISK Control panel', start_url: '/admin' });
});
