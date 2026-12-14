// S2: migrations applied with `prisma migrate deploy` (global setup already ran it once on the test database).
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { runSeed } from '../../prisma/seed-data.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';
import { migrateTestDatabase } from '../support/prisma-cli.js';

describe('migrations (S2)', () => {
  let prisma: PrismaService;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function rows<T>(query: Promise<T[]>): Promise<T[]> {
    return query;
  }

  it('AC2.1 AC2.6 creates the tables, the enum, citext, indexes and cascading FKs on PostgreSQL 16+', async () => {
    const [{ version }] = await prisma.$queryRaw<[{ version: number }]>`
      SELECT current_setting('server_version_num')::int AS version`;
    expect(version).toBeGreaterThanOrEqual(160000);

    const tables = await rows(prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`);
    expect(tables.map((t) => t.table_name)).toEqual([
      '_prisma_migrations',
      'companies',
      'contacts',
      'memberships',
      'refresh_tokens',
      'sessions',
      'users',
      'workspaces',
    ]);

    const roles = await rows(prisma.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'membership_role' ORDER BY e.enumsortorder`);
    expect(roles.map((r) => r.label)).toEqual(['owner', 'admin', 'member']);

    const [email] = await rows(prisma.$queryRaw<{ udt_name: string; is_nullable: string }[]>`
      SELECT udt_name, is_nullable FROM information_schema.columns
      WHERE table_name = 'users' AND column_name = 'email'`);
    expect(email).toEqual({ udt_name: 'citext', is_nullable: 'NO' });

    const indexes = await rows(prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname`);
    const byName = Object.fromEntries(indexes.map((i) => [i.indexname, i.indexdef]));
    expect(byName['users_email_key']).toMatch(/UNIQUE INDEX .* \(email\)/);
    expect(byName['memberships_workspace_id_user_id_key']).toMatch(/UNIQUE INDEX .* \(workspace_id, user_id\)/);
    expect(byName['memberships_user_id_idx']).toMatch(/INDEX .* \(user_id\)/);
    expect(byName['sessions_user_id_idx']).toMatch(/INDEX .* \(user_id\)/);
    expect(byName['refresh_tokens_session_id_idx']).toMatch(/INDEX .* \(session_id\)/);
    expect(byName['refresh_tokens_token_hash_key']).toMatch(/UNIQUE INDEX .* \(token_hash\)/);

    const fks = await rows(prisma.$queryRaw<{ constraint_name: string; delete_rule: string }[]>`
      SELECT constraint_name, delete_rule FROM information_schema.referential_constraints
      WHERE constraint_schema = 'public' ORDER BY constraint_name`);
    expect(fks).toEqual([
      { constraint_name: 'companies_workspace_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'contacts_workspace_id_company_id_fkey', delete_rule: 'NO ACTION' },
      { constraint_name: 'contacts_workspace_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'memberships_user_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'memberships_workspace_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'refresh_tokens_session_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'sessions_user_id_fkey', delete_rule: 'CASCADE' },
    ]);
  });

  it('AC2.2 AC2.3 a second migrate deploy is a no-op and keeps the data', async () => {
    await resetDatabase(prisma);
    await runSeed(prisma);
    const snapshot = async () => ({
      migrations: await prisma.$queryRaw<{ id: string; checksum: string }[]>`
        SELECT id, checksum FROM _prisma_migrations ORDER BY id`,
      users: await prisma.user.count(),
      workspaces: await prisma.workspace.count(),
      memberships: await prisma.membership.count(),
    });
    const before = await snapshot();

    const result = migrateTestDatabase();

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/No pending migrations to apply/);
    expect(await snapshot()).toEqual(before);
    expect(before).toMatchObject({ users: 5, workspaces: 2, memberships: 6 });
  }, 30_000);
});
