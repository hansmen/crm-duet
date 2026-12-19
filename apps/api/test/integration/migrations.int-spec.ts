// S2: migrations applied with `prisma migrate deploy` (global setup already ran it once on the test database).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
      'activities',
      'attachments',
      'audit_events',
      'companies',
      'contacts',
      'deals',
      'idempotency_keys',
      'memberships',
      'password_reset_tokens',
      'pipelines',
      'refresh_tokens',
      'sessions',
      'stages',
      'tasks',
      'users',
      'workspaces',
    ]);

    const roles = await rows(prisma.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'membership_role' ORDER BY e.enumsortorder`);
    expect(roles.map((r) => r.label)).toEqual(['owner', 'admin', 'member']);

    const [email] = await rows(prisma.$queryRaw<
      { udt_name: string; is_nullable: string }[]
    >`
      SELECT udt_name, is_nullable FROM information_schema.columns
      WHERE table_name = 'users' AND column_name = 'email'`);
    expect(email).toEqual({ udt_name: 'citext', is_nullable: 'NO' });

    const indexes = await rows(prisma.$queryRaw<
      { indexname: string; indexdef: string }[]
    >`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname`);
    const byName = Object.fromEntries(
      indexes.map((i) => [i.indexname, i.indexdef]),
    );
    expect(byName['users_email_key']).toMatch(/UNIQUE INDEX .* \(email\)/);
    expect(byName['memberships_workspace_id_user_id_key']).toMatch(
      /UNIQUE INDEX .* \(workspace_id, user_id\)/,
    );
    expect(byName['memberships_user_id_idx']).toMatch(/INDEX .* \(user_id\)/);
    expect(byName['sessions_user_id_idx']).toMatch(/INDEX .* \(user_id\)/);
    expect(byName['refresh_tokens_session_id_idx']).toMatch(
      /INDEX .* \(session_id\)/,
    );
    expect(byName['refresh_tokens_token_hash_key']).toMatch(
      /UNIQUE INDEX .* \(token_hash\)/,
    );

    const fks = await rows(prisma.$queryRaw<
      { constraint_name: string; delete_rule: string }[]
    >`
      SELECT constraint_name, delete_rule FROM information_schema.referential_constraints
      WHERE constraint_schema = 'public' ORDER BY constraint_name`);
    expect(fks).toEqual([
      { constraint_name: 'activities_author_id_fkey', delete_rule: 'SET NULL' },
      {
        constraint_name: 'activities_workspace_id_company_id_fkey',
        delete_rule: 'NO ACTION',
      },
      {
        constraint_name: 'activities_workspace_id_contact_id_fkey',
        delete_rule: 'NO ACTION',
      },
      {
        constraint_name: 'activities_workspace_id_deal_id_fkey',
        delete_rule: 'NO ACTION',
      },
      { constraint_name: 'activities_workspace_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'attachments_uploader_id_fkey', delete_rule: 'SET NULL' },
      { constraint_name: 'attachments_workspace_id_company_id_fkey', delete_rule: 'NO ACTION' },
      { constraint_name: 'attachments_workspace_id_contact_id_fkey', delete_rule: 'NO ACTION' },
      { constraint_name: 'attachments_workspace_id_deal_id_fkey', delete_rule: 'NO ACTION' },
      { constraint_name: 'attachments_workspace_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'audit_events_workspace_id_fkey', delete_rule: 'CASCADE' },
      {
        constraint_name: 'companies_workspace_id_fkey',
        delete_rule: 'CASCADE',
      },
      {
        constraint_name: 'contacts_workspace_id_company_id_fkey',
        delete_rule: 'NO ACTION',
      },
      { constraint_name: 'contacts_workspace_id_fkey', delete_rule: 'CASCADE' },
      {
        constraint_name: 'deals_workspace_id_company_id_fkey',
        delete_rule: 'NO ACTION',
      },
      {
        constraint_name: 'deals_workspace_id_contact_id_fkey',
        delete_rule: 'NO ACTION',
      },
      { constraint_name: 'deals_workspace_id_fkey', delete_rule: 'CASCADE' },
      {
        constraint_name: 'deals_workspace_id_pipeline_id_stage_id_fkey',
        delete_rule: 'NO ACTION',
      },
      { constraint_name: 'idempotency_keys_user_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'idempotency_keys_workspace_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'memberships_user_id_fkey', delete_rule: 'CASCADE' },
      {
        constraint_name: 'memberships_workspace_id_fkey',
        delete_rule: 'CASCADE',
      },
      { constraint_name: 'password_reset_tokens_user_id_fkey', delete_rule: 'CASCADE' },
      {
        constraint_name: 'pipelines_workspace_id_fkey',
        delete_rule: 'CASCADE',
      },
      {
        constraint_name: 'refresh_tokens_session_id_fkey',
        delete_rule: 'CASCADE',
      },
      { constraint_name: 'sessions_user_id_fkey', delete_rule: 'CASCADE' },
      { constraint_name: 'stages_workspace_id_fkey', delete_rule: 'CASCADE' },
      {
        constraint_name: 'stages_workspace_id_pipeline_id_fkey',
        delete_rule: 'NO ACTION',
      },
      { constraint_name: 'tasks_assignee_fkey', delete_rule: 'SET NULL' },
      {
        constraint_name: 'tasks_workspace_id_company_id_fkey',
        delete_rule: 'NO ACTION',
      },
      {
        constraint_name: 'tasks_workspace_id_contact_id_fkey',
        delete_rule: 'NO ACTION',
      },
      {
        constraint_name: 'tasks_workspace_id_deal_id_fkey',
        delete_rule: 'NO ACTION',
      },
      { constraint_name: 'tasks_workspace_id_fkey', delete_rule: 'CASCADE' },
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

  describe('backfill of the default pipeline (CRM-037, ADR 0009)', () => {
    const MIGRATION = join(
      import.meta.dirname,
      '../../prisma/migrations/20261214103000_add_pipelines_and_stages/migration.sql',
    );
    const DEFAULT_STAGES = [
      ['Lead', 'open'],
      ['Qualified', 'open'],
      ['Proposal', 'open'],
      ['Negotiation', 'open'],
      ['Won', 'won'],
      ['Lost', 'lost'],
    ];

    function backfillBlock(): string {
      const sql = readFileSync(MIGRATION, 'utf8');
      const m =
        /-- crm:backfill-default-pipeline:begin[^\n]*\n([\s\S]*?)-- crm:backfill-default-pipeline:end/.exec(
          sql,
        );
      if (!m) throw new Error('backfill markers not found in migration.sql');
      return m[1]!;
    }

    const counts = async () => {
      const [r] = await prisma.$queryRaw<{ p: number; s: number }[]>`
        SELECT (SELECT count(*) FROM pipelines)::int AS p, (SELECT count(*) FROM stages)::int AS s`;
      return r!;
    };

    it('adds Sales with the six template stages to workspaces without pipelines, twice with the same result', async () => {
      await resetDatabase(prisma);
      const [w1, w2, w3] = await Promise.all(
        ['W1', 'W2', 'W3'].map((name) =>
          prisma.workspace.create({ data: { name } }),
        ),
      );
      const company = await prisma.company.create({
        data: { workspaceId: w1!.id, name: 'Acme' },
      });
      const companyBefore = await prisma.company.findMany();

      await prisma.$executeRawUnsafe(backfillBlock());

      expect(await counts()).toEqual({ p: 3, s: 18 });
      for (const w of [w1!, w2!, w3!]) {
        const pipes = await prisma.pipeline.findMany({
          where: { workspaceId: w.id },
        });
        expect(pipes.map((p) => p.name)).toEqual(['Sales']);
        expect(pipes[0]!.deletedAt).toBeNull();
        const stages = await prisma.stage.findMany({
          where: { workspaceId: w.id, pipelineId: pipes[0]!.id },
          orderBy: { position: 'asc' },
        });
        expect(stages.map((s) => [s.name, s.type])).toEqual(DEFAULT_STAGES);
        expect(stages.map((s) => s.position)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(stages.every((s) => s.deletedAt === null)).toBe(true);
      }
      expect(await prisma.company.findMany()).toEqual(companyBefore);
      expect(company.id).toBeDefined();

      const before = await prisma.pipeline.findMany({ orderBy: { id: 'asc' } });
      await prisma.$executeRawUnsafe(backfillBlock());
      expect(await counts()).toEqual({ p: 3, s: 18 });
      expect(
        await prisma.pipeline.findMany({ orderBy: { id: 'asc' } }),
      ).toEqual(before);
    });

    it('does not resurrect a deleted Sales and skips workspaces that already have a pipeline', async () => {
      await resetDatabase(prisma);
      const deleted = await prisma.workspace.create({
        data: { name: 'Deleted' },
      });
      const custom = await prisma.workspace.create({
        data: { name: 'Custom' },
      });
      const fresh = await prisma.workspace.create({ data: { name: 'Fresh' } });
      await prisma.pipeline.create({
        data: { workspaceId: deleted.id, name: 'Sales', deletedAt: new Date() },
      });
      await prisma.pipeline.create({
        data: { workspaceId: custom.id, name: 'Hiring' },
      });

      await prisma.$executeRawUnsafe(backfillBlock());

      expect(
        await prisma.pipeline.count({ where: { workspaceId: deleted.id } }),
      ).toBe(1);
      expect(
        await prisma.pipeline.count({
          where: { workspaceId: deleted.id, deletedAt: null },
        }),
      ).toBe(0);
      expect(
        await prisma.pipeline.findMany({ where: { workspaceId: custom.id } }),
      ).toHaveLength(1);
      expect(
        await prisma.stage.count({
          where: { workspaceId: { in: [deleted.id, custom.id] } },
        }),
      ).toBe(0);
      expect(
        await prisma.pipeline.count({ where: { workspaceId: fresh.id } }),
      ).toBe(1);
      expect(
        await prisma.stage.count({ where: { workspaceId: fresh.id } }),
      ).toBe(6);
    });
  });
});
