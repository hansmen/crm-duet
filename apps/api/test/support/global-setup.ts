// Vitest globalSetup for `pnpm test:e2e`: refuse to start without a valid test database,
// then bring it up to date with `prisma migrate deploy` (AC5.6).
import { migrateTestDatabase } from './prisma-cli.js';
import { loadEnvFiles } from './load-env-files.js';
import { resolveTestDatabaseUrl } from './test-database.js';

export default function setup(): void {
  loadEnvFiles();
  resolveTestDatabaseUrl(process.env);
  const result = migrateTestDatabase();
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy on the test database failed:\n${result.stdout}\n${result.stderr}`);
  }
}
