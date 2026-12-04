import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { headTags, MANIFEST_CONTENT_TYPE, MANIFEST_FILE, webManifest, type ManifestSite } from './src/pwa/manifest';

/**
 * Makes each site installable (D134): serves /manifest.webmanifest in development, writes it into the build, and
 * adds the manifest and home screen tags to index.html. `--mode admin` builds the control panel's own manifest.
 */
function webAppManifest(): Plugin {
  let site: ManifestSite = 'app';
  const body = () => JSON.stringify(webManifest(site), null, 2);
  return {
    name: 'misk-web-app-manifest',
    configResolved(config) {
      site = config.mode === 'admin' ? 'admin' : 'app';
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        if (path !== `/${MANIFEST_FILE}` || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
        res.setHeader('Content-Type', MANIFEST_CONTENT_TYPE);
        res.end(req.method === 'HEAD' ? undefined : body());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: MANIFEST_FILE, source: body() });
    },
    transformIndexHtml() {
      return headTags(site).map((tag) => ({ ...tag, injectTo: 'head' as const }));
    },
  };
}

export default defineConfig({
  plugins: [react(), webAppManifest()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.ts',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
});
