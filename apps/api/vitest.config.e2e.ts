import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    // Everything that needs PostgreSQL: integration tests and HTTP e2e tests, against TEST_DATABASE_URL only.
    include: ['test/**/*.e2e-spec.ts', 'test/**/*.int-spec.ts'],
    setupFiles: ['./test/support/setup-test-env.ts'],
    globalSetup: ['./test/support/global-setup.ts'],
    // One test database for all files: run files one at a time; each test prepares its own data.
    fileParallelism: false,
    hookTimeout: 30_000,
  },
});
