// CLI config for the test database: `prisma <command> --config prisma.test.config.ts`.
// Same as prisma.config.ts, but the datasource is the guarded TEST_DATABASE_URL (name must end with _test).
import { defineConfig } from 'prisma/config';
import base from './prisma.config.js';
import { resolveTestDatabaseUrl } from './test/support/test-database.js';

export default defineConfig({ ...base, datasource: { url: resolveTestDatabaseUrl(process.env) } });
