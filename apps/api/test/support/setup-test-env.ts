// Vitest setupFiles for `pnpm test:e2e`: runs in every worker before the test file is imported,
// so ConfigModule (and PrismaService) in AppModule see the test database only (AC5.1, BR14).
import { loadEnvFiles } from './load-env-files.js';
import { resolveTestDatabaseUrl } from './test-database.js';

loadEnvFiles();
process.env['DATABASE_URL'] = resolveTestDatabaseUrl(process.env);
process.env['NODE_ENV'] = 'test';
