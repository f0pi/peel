import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Vitest 5 removed poolOptions. Files are run without parallelism: the
    // corpus test is CPU-heavy, and starving a timing-sensitive test in
    // another worker produces flakes that look like real failures.
    pool: 'threads',
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
