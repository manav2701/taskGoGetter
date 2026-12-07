import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Most suites boot an in-process Postgres (PGlite) per test and run every
    // migration. Running the files in parallel puts ~10 Postgres instances on one
    // machine at once, which thrashes rather than speeds anything up — sequentially the
    // whole suite is far quicker and does not time out.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
