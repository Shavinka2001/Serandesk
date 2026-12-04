import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    // Every suite truncates the shared test database between cases, so files
    // must not run at the same time or they would wipe each other's fixtures.
    fileParallelism: false,
    sequence: { concurrent: false },
    // Real HTTP against a Neon branch in another region: the default 5s is
    // tight for the first connection of a suite.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
