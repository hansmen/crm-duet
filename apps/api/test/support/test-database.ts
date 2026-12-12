import { postgresUrl } from '../../src/config/env.schema.js';

/**
 * The only source of the test database rules (BR14): tests, the Vitest setup and
 * `prisma.test.config.ts` all go through this guard. There is no fallback to
 * DATABASE_URL, and the URL itself is never printed (it contains a password).
 */
export function resolveTestDatabaseUrl(env: Record<string, string | undefined>): string {
  const url = env['TEST_DATABASE_URL'];
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set: integration and e2e tests need a separate database whose name ends with _test',
    );
  }
  if (!postgresUrl.safeParse(url).success) {
    throw new Error('TEST_DATABASE_URL must be a postgresql:// URL');
  }
  const database = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!database.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL must point to a database whose name ends with _test');
  }
  return url;
}
