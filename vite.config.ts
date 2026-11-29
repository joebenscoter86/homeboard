import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Two pages, built to dist/display/ and dist/app/, and the display's service worker, built to
// dist/display/sw.js. The display runs in Android WebView 106: the JS target is chrome106 and
// cssTarget chrome61 keeps minified CSS WebView-safe. Source CSS still must not use oklch(),
// color-mix(), nesting, :has() or 8-digit hex (vite won't lower them).
export default defineConfig({
  root: 'web',
  plugins: [preact()],
  // `@shared/*` is src/shared/*, what the pages share with the Worker; `@time/*` is src/time/*, the
  // timezone arithmetic the display shares with it. Keep in step with the `paths` in
  // tsconfig.web.json and the aliases in vitest.config.ts.
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@time': resolve(import.meta.dirname, 'src/time'),
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'chrome106',
    cssTarget: 'chrome61',
    rollupOptions: {
      input: {
        display: resolve(import.meta.dirname, 'web/display/index.html'),
        app: resolve(import.meta.dirname, 'web/app/index.html'),
        // The worker keeps a fixed name and imports nothing the pages share, so it stays one
        // classic script; its scope is /display/ because that is where the file is served.
        sw: resolve(import.meta.dirname, 'web/display/sw.ts'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'display/sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
