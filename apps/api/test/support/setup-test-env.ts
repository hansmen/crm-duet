// Vitest setupFiles for `pnpm test:e2e`: runs in every worker before the test file is imported,
// so ConfigModule (and PrismaService) in AppModule see the test database only (AC5.1, BR14).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFiles } from './load-env-files.js';
import { resolveTestDatabaseUrl } from './test-database.js';

loadEnvFiles();
process.env['DATABASE_URL'] = resolveTestDatabaseUrl(process.env);
process.env['NODE_ENV'] = 'test';
// CRM-008: suites that build AppModule themselves (not through createTestApp) must not create ./storage in the repository.
// createTestApp gives every app its own temporary directory; this only moves the default out of the working tree.
process.env['STORAGE_LOCAL_DIR'] = join(tmpdir(), 'crm-test-storage-default');
