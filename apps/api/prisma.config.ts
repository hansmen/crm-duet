import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Same lookup as ConfigModule (apps/api/.env, then the repository root .env); real env vars win.
for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) process.loadEnvFile(file);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
  // Optional on purpose: `prisma generate` (postinstall) must work on a clean checkout without .env.
  datasource: { url: process.env['DATABASE_URL'] },
});
