// Entry point of `prisma db seed` (pnpm db:seed). DATABASE_URL is already loaded by prisma.config.ts.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { assertSeedAllowed, runSeed } from './seed-data.js';

async function main(): Promise<void> {
  assertSeedAllowed(process.env);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] }) });
  try {
    await runSeed(prisma);
    console.log('Seed applied: 2 workspaces, 5 users, 6 memberships');
  } finally {
    await prisma.$disconnect();
  }
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
