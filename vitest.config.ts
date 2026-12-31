import { defineConfig } from 'vitest/config';

// Até 6 workers: o host é compartilhado com outras demos.
export default defineConfig({
  test: {
    include: ['server/test/**/*.test.ts', 'web/test/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    maxWorkers: 6,
    testTimeout: 15_000,
  },
});
