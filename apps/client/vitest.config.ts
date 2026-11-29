import { defineConfig } from 'vitest/config';

/**
 * Scoped config for `npm run test -w @autopolis/client` — keeps package-level
 * runs independent of the root workspace config (see vitest.config.mts).
 *
 * jsdom + the shared setup file (React act environment, rAF polyfill).
 * Tests live in `src/**` (files ending `.test.ts` / `.test.tsx`).
 */
export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
