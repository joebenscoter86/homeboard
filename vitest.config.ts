import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  resolve: { // as in vite.config.ts
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@time': resolve(import.meta.dirname, 'src/time'),
    },
  },
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    environment: 'node',
    // Vitest turns every stylesheet into an empty string unless it is listed here. Tests that read the
    // CSS as text (`import css from '.../styles.css?raw'`) to lint it or check its sizes need the text.
    css: { include: [/\.css\?raw$/] },
  },
});
