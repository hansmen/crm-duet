// S1: schema constraints of users / workspaces / memberships, checked against the real test database.
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import {
  caught,
  createTestPrisma,
  resetDatabase,
  sleep,
  sqlState,
} from '../support/db.js';

const MISSING_ID = '99999999-0000-4000-8000-000000000000';

function prismaCode(err: unknown): string | undefined {
  return err instanceof Prisma.PrismaClientKnownRequestError
    ? err.code
    : undefined;
}

describe('schema (S1)', () => {
  let prisma: PrismaService;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('users', () => {
    it('AC1.1 creates a user with generated id and timestamps and a null passwordHash', async () => {
      const user = await prisma.user.create({
        data: { email: 'alice@acme.test' },
      });
      expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(user.createdAt).toBeInstanceOf(Date);
      expect(user.updatedAt).toBeInstanceOf(Date);
      expect(user.passwordHash).toBeNull();
    });

    it('AC1.2 reads the same user back by id and by email', async () => {
      const created = await prisma.user.create({
        data: { email: 'alice@acme.test' },
      });
      expect(
        await prisma.user.findUnique({ where: { id: created.id } }),
      ).toEqual(created);
      expect(
        await prisma.user.findUnique({ where: { email: 'alice@acme.test' } }),
      ).toEqual(created);
    });

    it('AC1.3 rejects a user without email (not-null)', async () => {
      const err = await caught(
        () => prisma.$executeRaw`INSERT INTO users (email) VALUES (NULL)`,
      );
      expect(sqlState(err)).toBe('23502');
      expect(await prisma.user.count()).toBe(0);
    });

    it('AC1.4 rejects an exact duplicate email (P2002) and keeps the count', async () => {
      await prisma.user.create({ data: { email: 'alice@acme.test' } });
      const err = await caught(() =>
        prisma.user.create({ data: { email: 'alice@acme.test' } }),
      );
      expect(prismaCode(err)).toBe('P2002');
      expect(await prisma.user.count()).toBe(1);
    });

    it('AC1.5 rejects an email that differs only in case at the database level (raw SQL, 23505)', async () => {
      await prisma.user.create({ data: { email: 'alice@acme.test' } });
      const err = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO users (email) VALUES (${'ALICE@Acme.Test'})`,
      );
      expect(sqlState(err)).toBe('23505');
      expect(await prisma.user.count()).toBe(1);
      // citext: lookups are case-insensitive as well
      expect(
        await prisma.user.findUnique({ where: { email: 'ALICE@ACME.TEST' } }),
      ).not.toBeNull();
    });

    it('AC1.7 bumps updatedAt on update and keeps createdAt', async () => {
      const created = await prisma.user.create({
        data: { email: 'alice@acme.test' },
      });
      await sleep(10); // timestamptz(3): make sure the clock moved by more than a millisecond
      const updated = await prisma.user.update({
        where: { id: created.id },
        data: { passwordHash: 'not-a-real-hash' },
      });
      expect(updated.updatedAt.getTime()).toBeGreaterThan(
        created.updatedAt.getTime(),
      );
      expect(updated.createdAt).toEqual(created.createdAt);
    });

    it('AC1.8 accepts a 254-character email', async () => {
      const email = `${'a'.repeat(64)}@${'b'.repeat(184)}.test`;
      expect(email).toHaveLength(254);
      const user = await prisma.user.create({ data: { email } });
      expect(user.email).toBe(email);
    });
  });

  describe('workspaces', () => {
    it('AC1.9 creates a workspace with generated id and timestamps', async () => {
      const ws = await prisma.workspace.create({
        data: { name: 'Acme Sales' },
      });
      expect(ws).toMatchObject({ name: 'Acme Sales' });
      expect(ws.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(ws.createdAt).toBeInstanceOf(Date);
      expect(ws.updatedAt).toBeInstanceOf(Date);
    });

    it('AC1.10 rejects a workspace without name (not-null)', async () => {
      const err = await caught(
        () => prisma.$executeRaw`INSERT INTO workspaces (name) VALUES (NULL)`,
      );
      expect(sqlState(err)).toBe('23502');
      expect(await prisma.workspace.count()).toBe(0);
    });

    it('AC1.11 allows two workspaces with the same name', async () => {
      await prisma.workspace.create({ data: { name: 'Acme Sales' } });
      await prisma.workspace.create({ data: { name: 'Acme Sales' } });
      expect(
        await prisma.workspace.count({ where: { name: 'Acme Sales' } }),
      ).toBe(2);
    });
  });

  describe('memberships', () => {
    async function user(email: string) {
      return prisma.user.create({ data: { email } });
    }
    async function workspace(name: string) {
      return prisma.workspace.create({ data: { name } });
    }

    it('AC1.12 creates a membership and reads it by workspace', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      const m = await prisma.membership.create({
        data: { userId: u.id, workspaceId: w.id, role: 'owner' },
      });
      expect(m.createdAt).toBeInstanceOf(Date);
      const list = await prisma.membership.findMany({
        where: { workspaceId: w.id },
      });
      expect(list).toEqual([m]);
      expect(list[0]?.role).toBe('owner');
    });

    it('AC1.13 stores owner, admin and member', async () => {
      const w = await workspace('W');
      for (const role of ['owner', 'admin', 'member'] as const) {
        const u = await user(`${role}@x.test`);
        await prisma.membership.create({
          data: { userId: u.id, workspaceId: w.id, role },
        });
      }
      const roles = (
        await prisma.membership.findMany({ where: { workspaceId: w.id } })
      ).map((m) => m.role);
      expect(roles.sort()).toEqual(['admin', 'member', 'owner']);
    });

    it.each(['superadmin', 'OWNER', ''])(
      'AC1.14 rejects role %j at the database level (22P02)',
      async (role) => {
        const [u, w] = [await user('u@x.test'), await workspace('W')];
        const err = await caught(
          () =>
            prisma.$executeRaw`INSERT INTO memberships (user_id, workspace_id, role)
            VALUES (${u.id}::uuid, ${w.id}::uuid, ${role}::membership_role)`,
        );
        expect(sqlState(err)).toBe('22P02');
        expect(await prisma.membership.count()).toBe(0);
      },
    );

    it('AC1.15 requires role, user_id and workspace_id (no default role)', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      const attempts = [
        () =>
          prisma.$executeRaw`INSERT INTO memberships (user_id, workspace_id) VALUES (${u.id}::uuid, ${w.id}::uuid)`,
        () =>
          prisma.$executeRaw`INSERT INTO memberships (workspace_id, role) VALUES (${w.id}::uuid, 'member')`,
        () =>
          prisma.$executeRaw`INSERT INTO memberships (user_id, role) VALUES (${u.id}::uuid, 'member')`,
      ];
      for (const attempt of attempts) {
        expect(sqlState(await caught(attempt))).toBe('23502');
      }
      expect(await prisma.membership.count()).toBe(0);
    });

    it('AC1.16 rejects a second membership for the same user and workspace', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      await prisma.membership.create({
        data: { userId: u.id, workspaceId: w.id, role: 'member' },
      });
      const err = await caught(() =>
        prisma.membership.create({
          data: { userId: u.id, workspaceId: w.id, role: 'admin' },
        }),
      );
      expect(prismaCode(err)).toBe('P2002');
      const left = await prisma.membership.findMany({
        where: { userId: u.id, workspaceId: w.id },
      });
      expect(left.map((m) => m.role)).toEqual(['member']);
    });

    it('AC1.17 lets one user have independent roles in different workspaces', async () => {
      const [u, w1, w2] = [
        await user('u@x.test'),
        await workspace('W1'),
        await workspace('W2'),
      ];
      await prisma.membership.create({
        data: { userId: u.id, workspaceId: w1.id, role: 'admin' },
      });
      await prisma.membership.create({
        data: { userId: u.id, workspaceId: w2.id, role: 'member' },
      });
      const rows = await prisma.membership.findMany({
        where: { userId: u.id },
        orderBy: { role: 'asc' },
      });
      expect(rows.map((m) => [m.workspaceId, m.role])).toEqual(
        expect.arrayContaining([
          [w1.id, 'admin'],
          [w2.id, 'member'],
        ]),
      );
      expect(rows).toHaveLength(2);
    });

    it('AC1.18 rejects a membership of a missing user (FK)', async () => {
      const w = await workspace('W');
      const err = await caught(() =>
        prisma.membership.create({
          data: { userId: MISSING_ID, workspaceId: w.id, role: 'member' },
        }),
      );
      expect(prismaCode(err)).toBe('P2003');
      const raw = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO memberships (user_id, workspace_id, role)
            VALUES (${MISSING_ID}::uuid, ${w.id}::uuid, 'member')`,
      );
      expect(sqlState(raw)).toBe('23503');
    });

    it('AC1.19 rejects a membership of a missing workspace (FK)', async () => {
      const u = await user('u@x.test');
      const err = await caught(() =>
        prisma.membership.create({
          data: { userId: u.id, workspaceId: MISSING_ID, role: 'member' },
        }),
      );
      expect(prismaCode(err)).toBe('P2003');
    });

    it('AC1.20 deleting a workspace deletes only its memberships', async () => {
      const [u1, u2, w, other] = [
        await user('u1@x.test'),
        await user('u2@x.test'),
        await workspace('W'),
        await workspace('O'),
      ];
      await prisma.membership.createMany({
        data: [
          { userId: u1.id, workspaceId: w.id, role: 'owner' },
          { userId: u2.id, workspaceId: w.id, role: 'member' },
          { userId: u1.id, workspaceId: other.id, role: 'owner' },
          { userId: u2.id, workspaceId: other.id, role: 'admin' },
        ],
      });
      await prisma.workspace.delete({ where: { id: w.id } });
      expect(
        await prisma.membership.count({ where: { workspaceId: w.id } }),
      ).toBe(0);
      expect(await prisma.user.count()).toBe(2);
      expect(
        await prisma.membership.count({ where: { workspaceId: other.id } }),
      ).toBe(2);
    });

    it('AC1.21 deleting a user deletes only their memberships', async () => {
      const [u, keep, w1, w2] = [
        await user('u@x.test'),
        await user('k@x.test'),
        await workspace('W1'),
        await workspace('W2'),
      ];
      await prisma.membership.createMany({
        data: [
          { userId: u.id, workspaceId: w1.id, role: 'admin' },
          { userId: u.id, workspaceId: w2.id, role: 'member' },
          { userId: keep.id, workspaceId: w1.id, role: 'owner' },
          { userId: keep.id, workspaceId: w2.id, role: 'owner' },
        ],
      });
      await prisma.user.delete({ where: { id: u.id } });
      expect(await prisma.membership.count({ where: { userId: u.id } })).toBe(
        0,
      );
      expect(await prisma.workspace.count()).toBe(2);
      expect(
        await prisma.membership.count({ where: { userId: keep.id } }),
      ).toBe(2);
    });

    it('AC1.22 changes the role in place (same membership id)', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      const m = await prisma.membership.create({
        data: { userId: u.id, workspaceId: w.id, role: 'member' },
      });
      const updated = await prisma.membership.update({
        where: { id: m.id },
        data: { role: 'admin' },
      });
      expect(updated).toMatchObject({ id: m.id, role: 'admin' });
      expect(await prisma.membership.count()).toBe(1);
    });
  });

  // CRM-005: auth tables are user-scoped (no workspace_id), see ADR 0003.
  describe('sessions and refresh_tokens (CRM-005)', () => {
    const inHour = () => new Date(Date.now() + 3_600_000);
    const hash = (c: string) => c.repeat(64);

    async function user(email: string) {
      return prisma.user.create({ data: { email } });
    }
    async function session(userId: string) {
      return prisma.session.create({ data: { userId, expiresAt: inHour() } });
    }

    it('creates a session with generated id, createdAt and null revokedAt', async () => {
      const u = await user('u@x.test');
      const s = await session(u.id);
      expect(s.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(s.createdAt).toBeInstanceOf(Date);
      expect(s.revokedAt).toBeNull();
      expect(s.userId).toBe(u.id);
    });

    it('creates a refresh token with generated id, createdAt and null usedAt', async () => {
      const s = await session((await user('u@x.test')).id);
      const t = await prisma.refreshToken.create({
        data: { sessionId: s.id, tokenHash: hash('a') },
      });
      expect(t.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(t.createdAt).toBeInstanceOf(Date);
      expect(t.usedAt).toBeNull();
    });

    it('requires expires_at, user_id and session_id (not-null)', async () => {
      const u = await user('u@x.test');
      const s = await session(u.id);
      const attempts = [
        () =>
          prisma.$executeRaw`INSERT INTO sessions (user_id) VALUES (${u.id}::uuid)`,
        () =>
          prisma.$executeRaw`INSERT INTO sessions (expires_at) VALUES (now())`,
        () =>
          prisma.$executeRaw`INSERT INTO refresh_tokens (session_id) VALUES (${s.id}::uuid)`,
        () =>
          prisma.$executeRaw`INSERT INTO refresh_tokens (token_hash) VALUES (${hash('b')})`,
      ];
      for (const attempt of attempts) {
        expect(sqlState(await caught(attempt))).toBe('23502');
      }
      expect(await prisma.session.count()).toBe(1);
      expect(await prisma.refreshToken.count()).toBe(0);
    });

    it('rejects a session of a missing user (FK)', async () => {
      const err = await caught(() =>
        prisma.session.create({
          data: { userId: MISSING_ID, expiresAt: inHour() },
        }),
      );
      expect(prismaCode(err)).toBe('P2003');
      expect(await prisma.session.count()).toBe(0);
    });

    it('rejects a refresh token of a missing session (FK)', async () => {
      const err = await caught(() =>
        prisma.refreshToken.create({
          data: { sessionId: MISSING_ID, tokenHash: hash('a') },
        }),
      );
      expect(prismaCode(err)).toBe('P2003');
      expect(await prisma.refreshToken.count()).toBe(0);
    });

    it('rejects a duplicate token_hash (unique, P2002), also across sessions', async () => {
      const u = await user('u@x.test');
      const [s1, s2] = [await session(u.id), await session(u.id)];
      await prisma.refreshToken.create({
        data: { sessionId: s1.id, tokenHash: hash('a') },
      });
      const same = await caught(() =>
        prisma.refreshToken.create({
          data: { sessionId: s1.id, tokenHash: hash('a') },
        }),
      );
      expect(prismaCode(same)).toBe('P2002');
      const other = await caught(() =>
        prisma.refreshToken.create({
          data: { sessionId: s2.id, tokenHash: hash('a') },
        }),
      );
      expect(prismaCode(other)).toBe('P2002');
      expect(await prisma.refreshToken.count()).toBe(1);
      // different hashes may coexist in one session (rotation keeps the used ones)
      await prisma.refreshToken.create({
        data: { sessionId: s1.id, tokenHash: hash('b') },
      });
      expect(
        await prisma.refreshToken.count({ where: { sessionId: s1.id } }),
      ).toBe(2);
    });

    it('rejects a token_hash longer than 64 characters', async () => {
      const s = await session((await user('u@x.test')).id);
      const err = await caught(() =>
        prisma.refreshToken.create({
          data: { sessionId: s.id, tokenHash: 'a'.repeat(65) },
        }),
      );
      expect(prismaCode(err)).toBe('P2000');
    });

    it('deleting a user cascades to their sessions and refresh tokens only', async () => {
      const [u, keep] = [await user('u@x.test'), await user('k@x.test')];
      const [s1, s2, ks] = [
        await session(u.id),
        await session(u.id),
        await session(keep.id),
      ];
      await prisma.refreshToken.createMany({
        data: [
          { sessionId: s1.id, tokenHash: hash('a') },
          { sessionId: s1.id, tokenHash: hash('b') },
          { sessionId: s2.id, tokenHash: hash('c') },
          { sessionId: ks.id, tokenHash: hash('d') },
        ],
      });
      await prisma.user.delete({ where: { id: u.id } });
      expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
      expect(
        await prisma.refreshToken.count({
          where: { sessionId: { in: [s1.id, s2.id] } },
        }),
      ).toBe(0);
      expect(await prisma.session.count({ where: { userId: keep.id } })).toBe(
        1,
      );
      expect(
        await prisma.refreshToken.findMany({ select: { tokenHash: true } }),
      ).toEqual([{ tokenHash: hash('d') }]);
      expect(await prisma.user.count()).toBe(1);
    });

    it('deleting a session cascades to its refresh tokens and keeps the user', async () => {
      const u = await user('u@x.test');
      const [s1, s2] = [await session(u.id), await session(u.id)];
      await prisma.refreshToken.createMany({
        data: [
          { sessionId: s1.id, tokenHash: hash('a') },
          { sessionId: s2.id, tokenHash: hash('b') },
        ],
      });
      await prisma.session.delete({ where: { id: s1.id } });
      expect(
        await prisma.refreshToken.count({ where: { sessionId: s1.id } }),
      ).toBe(0);
      expect(
        await prisma.refreshToken.count({ where: { sessionId: s2.id } }),
      ).toBe(1);
      expect(await prisma.user.count()).toBe(1);
    });

    it('resetDatabase empties sessions and refresh_tokens', async () => {
      const s = await session((await user('u@x.test')).id);
      await prisma.refreshToken.create({
        data: { sessionId: s.id, tokenHash: hash('a') },
      });
      await resetDatabase(prisma);
      expect(await prisma.session.count()).toBe(0);
      expect(await prisma.refreshToken.count()).toBe(0);
    });

    it('stores revokedAt and usedAt in place', async () => {
      const s = await session((await user('u@x.test')).id);
      const t = await prisma.refreshToken.create({
        data: { sessionId: s.id, tokenHash: hash('a') },
      });
      const now = new Date();
      expect(
        (
          await prisma.session.update({
            where: { id: s.id },
            data: { revokedAt: now },
          })
        ).revokedAt,
      ).toEqual(now);
      expect(
        (
          await prisma.refreshToken.update({
            where: { id: t.id },
            data: { usedAt: now },
          })
        ).usedAt,
      ).toEqual(now);
    });
  });
  describe('companies (CRM-007, I2)', () => {
    const workspace = (name = 'W') =>
      prisma.workspace.create({ data: { name } });

    it('stores name with the ICU collation "und-x-icu" (db:drift cannot see it)', async () => {
      const [col] = await prisma.$queryRaw<
        { collation: string; udt: string; nullable: string }[]
      >`
        SELECT co.collname AS collation, c.udt_name AS udt, c.is_nullable AS nullable
        FROM information_schema.columns c
        JOIN pg_attribute a ON a.attrelid = 'public.companies'::regclass AND a.attname = c.column_name
        JOIN pg_collation co ON co.oid = a.attcollation
        WHERE c.table_name = 'companies' AND c.column_name = 'name'`;
      expect(col).toEqual({
        collation: 'und-x-icu',
        udt: 'text',
        nullable: 'NO',
      });
    });

    it('sorts name by ICU rules, not by bytes (byte order would put "Zeta" before "alpha")', async () => {
      const w = await workspace();
      await prisma.company.createMany({
        data: ['Zeta', 'alpha', 'Beta', 'Ärger'].map((name) => ({
          workspaceId: w.id,
          name,
        })),
      });
      const rows = await prisma.$queryRaw<{ name: string }[]>`
        SELECT name FROM companies WHERE workspace_id = ${w.id}::uuid ORDER BY name`;
      expect(rows.map((r) => r.name)).toEqual([
        'alpha',
        'Ärger',
        'Beta',
        'Zeta',
      ]);
    });

    it('makes industry citext, nullable, and compares it case-insensitively', async () => {
      const [col] = await prisma.$queryRaw<
        { udt_name: string; is_nullable: string }[]
      >`
        SELECT udt_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'companies' AND column_name = 'industry'`;
      expect(col).toEqual({ udt_name: 'citext', is_nullable: 'YES' });
      const w = await workspace();
      await prisma.company.create({
        data: { workspaceId: w.id, name: 'A', industry: 'Software' },
      });
      expect(
        await prisma.company.count({
          where: { workspaceId: w.id, industry: 'SOFTWARE' },
        }),
      ).toBe(1);
    });

    it('has exactly the three (workspace_id, sort key, id) indexes, the GIN search index, the (workspace_id, id) unique key (CRM-036 FK target) and the primary key', async () => {
      const rows = await prisma.$queryRaw<
        { indexname: string; indexdef: string }[]
      >`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'companies'
        ORDER BY indexname`;
      const byName = Object.fromEntries(
        rows.map((r) => [r.indexname, r.indexdef]),
      );
      expect(Object.keys(byName)).toEqual([
        'companies_pkey',
        'companies_search_vector_idx', // CRM-045 (GIN, see the full-text search block)
        'companies_workspace_id_created_at_id_idx',
        'companies_workspace_id_id_key',
        'companies_workspace_id_name_id_idx',
        'companies_workspace_id_updated_at_id_idx',
      ]);
      expect(byName['companies_workspace_id_created_at_id_idx']).toMatch(
        /\(workspace_id, created_at, id\)$/,
      );
      expect(byName['companies_workspace_id_updated_at_id_idx']).toMatch(
        /\(workspace_id, updated_at, id\)$/,
      );
      expect(byName['companies_workspace_id_name_id_idx']).toMatch(
        /\(workspace_id, name, id\)$/,
      );
      expect(byName['companies_workspace_id_id_key']).toMatch(
        /^CREATE UNIQUE INDEX .* \(workspace_id, id\)$/,
      );
      const plain = Object.entries(byName).filter(([n]) => n.endsWith('_idx'));
      expect(plain.map(([, d]) => d).join('\n')).not.toMatch(/WHERE|UNIQUE/);
    });

    it('has a workspace_id FK with ON DELETE CASCADE', async () => {
      const [fk] = await prisma.$queryRaw<
        { delete_rule: string; ref: string }[]
      >`
        SELECT rc.delete_rule, ccu.table_name AS ref
        FROM information_schema.referential_constraints rc
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.unique_constraint_name
        WHERE rc.constraint_name = 'companies_workspace_id_fkey'`;
      expect(fk).toEqual({ delete_rule: 'CASCADE', ref: 'workspaces' });
      const err = await caught(() =>
        prisma.company.create({ data: { workspaceId: MISSING_ID, name: 'X' } }),
      );
      expect(prismaCode(err)).toBe('P2003');
    });

    it("AC7.14 deleting a workspace removes its companies, deleted ones included, and no one else's", async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      await prisma.company.createMany({
        data: [
          { workspaceId: a.id, name: 'live' },
          { workspaceId: a.id, name: 'trashed', deletedAt: new Date() },
          { workspaceId: b.id, name: 'other' },
        ],
      });
      await prisma.workspace.delete({ where: { id: a.id } });
      expect(await prisma.company.count({ where: { workspaceId: a.id } })).toBe(
        0,
      );
      expect(await prisma.company.count({ where: { workspaceId: b.id } })).toBe(
        1,
      );
    });

    it('defaults: generated id, timestamps, null optional columns and deletedAt; name is required', async () => {
      const w = await workspace();
      const c = await prisma.company.create({
        data: { workspaceId: w.id, name: 'Acme' },
      });
      expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(c).toMatchObject({
        website: null,
        industry: null,
        phone: null,
        notes: null,
        deletedAt: null,
      });
      expect(c.createdAt).toBeInstanceOf(Date);
      const err = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO companies (workspace_id, name) VALUES (${w.id}::uuid, NULL)`,
      );
      expect(sqlState(err)).toBe('23502');
    });

    it('resetDatabase empties companies', async () => {
      const w = await workspace();
      await prisma.company.create({
        data: { workspaceId: w.id, name: 'Acme' },
      });
      await resetDatabase(prisma);
      expect(await prisma.company.count()).toBe(0);
    });
  });

  describe('contacts (CRM-036, I2)', () => {
    const workspace = (name = 'W') =>
      prisma.workspace.create({ data: { name } });
    const company = (workspaceId: string, name = 'Acme') =>
      prisma.company.create({ data: { workspaceId, name } });

    it('stores first_name, last_name and email with the ICU collation "und-x-icu" (db:drift cannot see it)', async () => {
      const cols = await prisma.$queryRaw<
        { column: string; collation: string; udt: string; nullable: string }[]
      >`
        SELECT a.attname AS "column", co.collname AS collation, c.udt_name AS udt, c.is_nullable AS nullable
        FROM pg_attribute a
        JOIN pg_collation co ON co.oid = a.attcollation
        JOIN information_schema.columns c ON c.table_name = 'contacts' AND c.column_name = a.attname
        WHERE a.attrelid = 'public.contacts'::regclass AND a.attname IN ('first_name', 'last_name', 'email')
        ORDER BY a.attname`;
      expect(cols).toEqual([
        {
          column: 'email',
          collation: 'und-x-icu',
          udt: 'citext',
          nullable: 'YES',
        },
        {
          column: 'first_name',
          collation: 'und-x-icu',
          udt: 'text',
          nullable: 'NO',
        },
        {
          column: 'last_name',
          collation: 'und-x-icu',
          udt: 'text',
          nullable: 'YES',
        },
      ]);
    });

    it('sorts first_name and last_name by ICU rules, not by bytes', async () => {
      const w = await workspace();
      await prisma.contact.createMany({
        data: ['Zeta', 'alpha', 'Beta', 'Ärger'].map((firstName) => ({
          workspaceId: w.id,
          firstName,
          lastName: firstName,
        })),
      });
      for (const column of ['first_name', 'last_name']) {
        const rows = await prisma.$queryRawUnsafe<{ v: string }[]>(
          `SELECT ${column} AS v FROM contacts WHERE workspace_id = $1::uuid ORDER BY ${column}`,
          w.id,
        );
        expect(rows.map((r) => r.v)).toEqual([
          'alpha',
          'Ärger',
          'Beta',
          'Zeta',
        ]);
      }
    });

    it('has the primary key, the active-email unique index and the six (workspace_id, ...) indexes, nothing else', async () => {
      const rows = await prisma.$queryRaw<
        { indexname: string; indexdef: string }[]
      >`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'contacts'
        ORDER BY indexname`;
      const byName = Object.fromEntries(
        rows.map((r) => [r.indexname, r.indexdef]),
      );
      expect(Object.keys(byName)).toEqual([
        'contacts_pkey',
        'contacts_search_vector_idx', // CRM-045 (GIN, see the full-text search block)
        'contacts_workspace_id_company_id_idx',
        'contacts_workspace_id_created_at_id_idx',
        'contacts_workspace_id_email_active_key',
        'contacts_workspace_id_email_id_idx',
        'contacts_workspace_id_first_name_id_idx',
        'contacts_workspace_id_id_key', // target of deals(workspace_id, contact_id) (CRM-040)
        'contacts_workspace_id_last_name_id_idx',
        'contacts_workspace_id_updated_at_id_idx',
      ]);
      expect(byName['contacts_workspace_id_company_id_idx']).toMatch(
        /\(workspace_id, company_id\)$/,
      );
      expect(byName['contacts_workspace_id_created_at_id_idx']).toMatch(
        /\(workspace_id, created_at, id\)$/,
      );
      expect(byName['contacts_workspace_id_updated_at_id_idx']).toMatch(
        /\(workspace_id, updated_at, id\)$/,
      );
      expect(byName['contacts_workspace_id_first_name_id_idx']).toMatch(
        /\(workspace_id, first_name, id\)$/,
      );
      expect(byName['contacts_workspace_id_last_name_id_idx']).toMatch(
        /\(workspace_id, last_name, id\)$/,
      );
      expect(byName['contacts_workspace_id_email_id_idx']).toMatch(
        /\(workspace_id, email, id\)$/,
      );
      const plain = Object.entries(byName).filter(
        ([n]) => n !== 'contacts_pkey' && n !== 'contacts_workspace_id_id_key' && !n.endsWith('_active_key'),
      );
      expect(plain.map(([, d]) => d).join('\n')).not.toMatch(/WHERE|UNIQUE/);
    });

    it('makes the email unique index UNIQUE and partial: WHERE (deleted_at IS NULL) (db:drift sees it, this pins it)', async () => {
      const [idx] = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes WHERE indexname = 'contacts_workspace_id_email_active_key'`;
      expect(idx?.indexdef).toMatch(/^CREATE UNIQUE INDEX /);
      expect(idx?.indexdef).toMatch(
        /\(workspace_id, email\) WHERE \(deleted_at IS NULL\)$/,
      );
    });

    it('has a workspace_id FK with ON DELETE CASCADE', async () => {
      const [fk] = await prisma.$queryRaw<
        { delete_rule: string; ref: string }[]
      >`
        SELECT rc.delete_rule, ccu.table_name AS ref
        FROM information_schema.referential_constraints rc
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.unique_constraint_name
        WHERE rc.constraint_name = 'contacts_workspace_id_fkey'`;
      expect(fk).toEqual({ delete_rule: 'CASCADE', ref: 'workspaces' });
      const err = await caught(() =>
        prisma.contact.create({
          data: { workspaceId: MISSING_ID, firstName: 'X' },
        }),
      );
      expect(prismaCode(err)).toBe('P2003');
    });

    it('has the composite FK (workspace_id, company_id) -> companies(workspace_id, id), ON DELETE/UPDATE NO ACTION', async () => {
      const [fk] = await prisma.$queryRaw<
        {
          confdeltype: string;
          confupdtype: string;
          confmatchtype: string;
          cols: string[];
          refcols: string[];
          ref: string;
          refidx: string;
        }[]
      >`
        SELECT c.confdeltype::text AS confdeltype, c.confupdtype::text AS confupdtype, c.confmatchtype::text AS confmatchtype,
          ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, o)
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
          ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, o)
                JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o) AS refcols,
          c.confrelid::regclass::text AS ref, i.relname::text AS refidx
        FROM pg_constraint c JOIN pg_class i ON i.oid = c.conindid
        WHERE c.conname = 'contacts_workspace_id_company_id_fkey'`;
      expect(fk).toEqual({
        confdeltype: 'a',
        confupdtype: 'a',
        confmatchtype: 's',
        cols: ['workspace_id', 'company_id'],
        refcols: ['workspace_id', 'id'],
        ref: 'companies',
        refidx: 'companies_workspace_id_id_key',
      });
      const [uq] = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes WHERE indexname = 'companies_workspace_id_id_key'`;
      expect(uq?.indexdef).toMatch(
        /^CREATE UNIQUE INDEX .* \(workspace_id, id\)$/,
      );
    });

    it('rejects a company of another workspace (23503), on create and on update; accepts the same workspace', async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      const [ca, cb] = [await company(a.id), await company(b.id)];
      const ok = await prisma.contact.create({
        data: { workspaceId: a.id, firstName: 'Ok', companyId: ca.id },
      });
      expect(ok.companyId).toBe(ca.id);
      const create = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO contacts (workspace_id, first_name, company_id) VALUES (${a.id}::uuid, 'X', ${cb.id}::uuid)`,
      );
      expect(sqlState(create)).toBe('23503');
      const update = await caught(
        () =>
          prisma.$executeRaw`UPDATE contacts SET company_id = ${cb.id}::uuid WHERE id = ${ok.id}::uuid`,
      );
      expect(sqlState(update)).toBe('23503');
      expect(
        (await prisma.contact.findUniqueOrThrow({ where: { id: ok.id } }))
          .companyId,
      ).toBe(ca.id);
    });

    it('allows company_id NULL (MATCH SIMPLE) and a soft-deleted company (the row still exists)', async () => {
      const w = await workspace();
      const c = await company(w.id);
      const none = await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'None' },
      });
      expect(none.companyId).toBeNull();
      await prisma.company.update({
        where: { id: c.id },
        data: { deletedAt: new Date() },
      });
      const linked = await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'Linked', companyId: c.id },
      });
      expect(linked.companyId).toBe(c.id);
    });

    it('refuses to hard-delete a referenced company (NO ACTION, 23503) and leaves the contact untouched', async () => {
      const w = await workspace();
      const c = await company(w.id);
      const contact = await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'A', companyId: c.id },
      });
      const err = await caught(() =>
        prisma.company.delete({ where: { id: c.id } }),
      );
      expect(prismaCode(err)).toBe('P2003');
      expect(
        (await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } }))
          .companyId,
      ).toBe(c.id);
      expect(await prisma.company.count({ where: { id: c.id } })).toBe(1);
    });

    it('makes email unique among ACTIVE contacts of one workspace, case-insensitively (23505)', async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      const first = await prisma.contact.create({
        data: { workspaceId: a.id, firstName: 'One', email: 'dup@x.test' },
      });
      const err = await caught(() =>
        prisma.contact.create({
          data: { workspaceId: a.id, firstName: 'Two', email: 'DUP@X.test' },
        }),
      );
      expect(prismaCode(err)).toBe('P2002');
      const cause = (
        err as {
          meta?: {
            driverAdapterError?: {
              cause?: {
                originalCode?: string;
                constraint?: { index?: string };
              };
            };
          };
        }
      ).meta?.driverAdapterError?.cause;
      expect(cause?.originalCode).toBe('23505');
      expect(cause?.constraint?.index).toBe(
        'contacts_workspace_id_email_active_key',
      );
      // Another workspace, NULL emails, and a deleted duplicate are all fine.
      await prisma.contact.create({
        data: { workspaceId: b.id, firstName: 'Other', email: 'dup@x.test' },
      });
      await prisma.contact.createMany({
        data: [1, 2].map((n) => ({ workspaceId: a.id, firstName: `N${n}` })),
      });
      await prisma.contact.update({
        where: { id: first.id },
        data: { deletedAt: new Date() },
      });
      await prisma.contact.create({
        data: { workspaceId: a.id, firstName: 'Three', email: 'dup@x.test' },
      });
      await prisma.contact.create({
        data: {
          workspaceId: a.id,
          firstName: 'Gone',
          email: 'dup@x.test',
          deletedAt: new Date(),
        },
      });
      expect(
        await prisma.contact.count({
          where: { workspaceId: a.id, email: 'dup@x.test' },
        }),
      ).toBe(3);
    });

    it('refuses to restore a deleted contact whose email is taken by an active one (23505)', async () => {
      const w = await workspace();
      const gone = await prisma.contact.create({
        data: {
          workspaceId: w.id,
          firstName: 'Gone',
          email: 'e@x.test',
          deletedAt: new Date(),
        },
      });
      await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'Live', email: 'e@x.test' },
      });
      const err = await caught(() =>
        prisma.contact.update({
          where: { id: gone.id },
          data: { deletedAt: null },
        }),
      );
      expect(prismaCode(err)).toBe('P2002');
    });

    it("AC7.18 deleting a workspace removes its contacts, deleted ones included, and no one else's", async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      const ca = await company(a.id);
      await prisma.contact.createMany({
        data: [
          { workspaceId: a.id, firstName: 'live', companyId: ca.id },
          { workspaceId: a.id, firstName: 'trashed', deletedAt: new Date() },
          { workspaceId: b.id, firstName: 'other' },
        ],
      });
      await prisma.workspace.delete({ where: { id: a.id } });
      expect(await prisma.contact.count({ where: { workspaceId: a.id } })).toBe(
        0,
      );
      expect(await prisma.company.count({ where: { workspaceId: a.id } })).toBe(
        0,
      );
      expect(await prisma.contact.count({ where: { workspaceId: b.id } })).toBe(
        1,
      );
    });

    it('defaults: generated id, timestamps, null optional columns and deletedAt; first_name is required', async () => {
      const w = await workspace();
      const c = await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'Olena' },
      });
      expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(c).toMatchObject({
        lastName: null,
        email: null,
        phone: null,
        jobTitle: null,
        notes: null,
        companyId: null,
        deletedAt: null,
      });
      expect(c.createdAt).toBeInstanceOf(Date);
      const err = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO contacts (workspace_id, first_name) VALUES (${w.id}::uuid, NULL)`,
      );
      expect(sqlState(err)).toBe('23502');
    });

    it('resetDatabase empties contacts (and companies they reference)', async () => {
      const w = await workspace();
      const c = await company(w.id);
      await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'A', companyId: c.id },
      });
      await resetDatabase(prisma);
      expect(await prisma.contact.count()).toBe(0);
      expect(await prisma.company.count()).toBe(0);
    });
  });

  describe('pipelines and stages (CRM-037, I2)', () => {
    const workspace = (name = 'W') =>
      prisma.workspace.create({ data: { name } });
    const pipeline = (workspaceId: string, name = 'Sales') =>
      prisma.pipeline.create({ data: { workspaceId, name } });
    const stage = (
      workspaceId: string,
      pipelineId: string,
      name: string,
      position: number,
    ) =>
      prisma.stage.create({
        data: { workspaceId, pipelineId, name, position },
      });

    it('stores pipelines.name and stages.name as citext with the ICU collation "und-x-icu" (db:drift cannot see it)', async () => {
      const cols = await prisma.$queryRaw<
        { table: string; collation: string; udt: string }[]
      >`
        SELECT c.relname AS "table", co.collname AS collation, t.typname AS udt
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_type t ON t.oid = a.atttypid
        JOIN pg_collation co ON co.oid = a.attcollation
        WHERE c.relname IN ('pipelines', 'stages') AND a.attname = 'name' AND c.relnamespace = 'public'::regnamespace
        ORDER BY c.relname`;
      expect(cols).toEqual([
        { table: 'pipelines', collation: 'und-x-icu', udt: 'citext' },
        { table: 'stages', collation: 'und-x-icu', udt: 'citext' },
      ]);
    });

    it('defaults: generated id, timestamps, type open, null deletedAt; position is nullable', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      expect(p.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(p.deletedAt).toBeNull();
      const s = await prisma.stage.create({
        data: {
          workspaceId: w.id,
          pipelineId: p.id,
          name: 'Lead',
          position: 0,
        },
      });
      expect(s).toMatchObject({ type: 'open', position: 0, deletedAt: null });
      expect(s.createdAt).toBeInstanceOf(Date);
    });

    it('declares the position unique as DEFERRABLE INITIALLY IMMEDIATE and the CHECK (db:drift cannot see them)', async () => {
      const [unique] = await prisma.$queryRaw<
        { deferrable: boolean; deferred: boolean; def: string }[]
      >`
        SELECT condeferrable AS deferrable, condeferred AS deferred, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE conname = 'stages_workspace_id_pipeline_id_position_key' AND contype = 'u'`;
      expect(unique).toMatchObject({ deferrable: true, deferred: false });
      expect(unique!.def).toMatch(
        /UNIQUE \(workspace_id, pipeline_id, "position"\) DEFERRABLE/,
      );
      const [check] = await prisma.$queryRaw<{ def: string }[]>`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'stages_position_check' AND contype = 'c'`;
      expect(check!.def).toMatch(
        /deleted_at IS NULL\) = \("position" IS NOT NULL\)/,
      );
      expect(check!.def).toMatch(/"position" >= 0/);
    });

    it('declares both name uniques as partial indexes over active rows and the composite unique targets', async () => {
      const idx = await prisma.$queryRaw<
        { indexname: string; indexdef: string }[]
      >`
        SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename IN ('pipelines', 'stages') ORDER BY indexname`;
      const byName = Object.fromEntries(
        idx.map((i) => [i.indexname, i.indexdef]),
      );
      expect(byName['pipelines_workspace_id_name_active_key']).toMatch(
        /UNIQUE INDEX .* \(workspace_id, name\) WHERE \(deleted_at IS NULL\)/,
      );
      expect(byName['stages_workspace_id_pipeline_id_name_active_key']).toMatch(
        /UNIQUE INDEX .* \(workspace_id, pipeline_id, name\) WHERE \(deleted_at IS NULL\)/,
      );
      expect(byName['pipelines_workspace_id_id_key']).toMatch(
        /UNIQUE INDEX .* \(workspace_id, id\)/,
      );
      expect(byName['stages_workspace_id_id_key']).toMatch(
        /UNIQUE INDEX .* \(workspace_id, id\)/,
      );
      expect(byName['pipelines_workspace_id_created_at_id_idx']).toMatch(
        /\(workspace_id, created_at, id\)/,
      );
    });

    it('stages_workspace_id_pipeline_id_fkey is a composite FK with ON DELETE NO ACTION', async () => {
      const [fk] = await prisma.$queryRaw<
        { confdeltype: string; confupdtype: string; def: string }[]
      >`
        SELECT confdeltype::text AS confdeltype, confupdtype::text AS confupdtype, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE conname = 'stages_workspace_id_pipeline_id_fkey'`;
      expect(fk).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
      expect(fk!.def).toMatch(
        /FOREIGN KEY \(workspace_id, pipeline_id\) REFERENCES pipelines\(workspace_id, id\)/,
      );
    });

    it('rejects a second active pipeline whose name differs only in case (Sales/sales, Продажі/ПРОДАЖІ), 23505', async () => {
      const w = await workspace();
      await pipeline(w.id, 'Sales');
      await pipeline(w.id, 'Продажі');
      const e1 = await caught(() => pipeline(w.id, 'sales'));
      const e2 = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO pipelines (workspace_id, name) VALUES (${w.id}::uuid, ${'ПРОДАЖІ'})`,
      );
      expect(prismaCode(e1)).toBe('P2002');
      expect(sqlState(e2)).toBe('23505');
      expect(await prisma.pipeline.count()).toBe(2);
    });

    it('allows the name of a deleted pipeline and the same name in another workspace', async () => {
      const w = await workspace();
      const other = await workspace('Other');
      const old = await pipeline(w.id, 'Sales');
      await prisma.pipeline.update({
        where: { id: old.id },
        data: { deletedAt: new Date() },
      });
      await pipeline(w.id, 'sales');
      await pipeline(other.id, 'SALES');
      expect(await prisma.pipeline.count()).toBe(3);
    });

    it('stage names are unique per pipeline among active stages, case-insensitively', async () => {
      const w = await workspace();
      const p1 = await pipeline(w.id, 'P1');
      const p2 = await pipeline(w.id, 'P2');
      await stage(w.id, p1.id, 'Lead', 0);
      const err = await caught(() => stage(w.id, p1.id, 'LEAD', 1));
      expect(prismaCode(err)).toBe('P2002');
      const err2 = await caught(
        () => prisma.$executeRaw`
        INSERT INTO stages (workspace_id, pipeline_id, name, position) VALUES (${w.id}::uuid, ${p1.id}::uuid, ${'ПРОДАЖІ'}, 1), (${w.id}::uuid, ${p1.id}::uuid, ${'продажі'}, 2)`,
      );
      expect(sqlState(err2)).toBe('23505');
      await stage(w.id, p2.id, 'lead', 0); // another pipeline
      await prisma.stage.updateMany({
        where: { pipelineId: p1.id, name: 'Lead' },
        data: { deletedAt: new Date(), position: null },
      });
      await stage(w.id, p1.id, 'lead', 0); // name of a deleted stage is free
      expect(await prisma.stage.count()).toBe(3);
    });

    it('rejects a duplicate active position (23505) and a negative one (23514)', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      await stage(w.id, p.id, 'A', 0);
      const dup = await caught(() => stage(w.id, p.id, 'B', 0));
      expect(prismaCode(dup)).toBe('P2002');
      const neg = await caught(() => stage(w.id, p.id, 'C', -1));
      expect(sqlState(neg)).toBe('23514');
    });

    it('CHECK: an active stage needs a position, a deleted stage must not have one', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      const active = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO stages (workspace_id, pipeline_id, name) VALUES (${w.id}::uuid, ${p.id}::uuid, 'A')`,
      );
      expect(sqlState(active)).toBe('23514');
      const deletedWithPosition = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO stages (workspace_id, pipeline_id, name, position, deleted_at) VALUES (${w.id}::uuid, ${p.id}::uuid, 'A', 0, now())`,
      );
      expect(sqlState(deletedWithPosition)).toBe('23514');
      const s = await stage(w.id, p.id, 'B', 0);
      // delete: deleted_at and position = NULL in one UPDATE passes; restore with a position too
      await prisma.$executeRaw`UPDATE stages SET deleted_at = now(), position = NULL WHERE id = ${s.id}::uuid`;
      await prisma.$executeRaw`UPDATE stages SET deleted_at = NULL, position = 0 WHERE id = ${s.id}::uuid`;
      const half = await caught(
        () =>
          prisma.$executeRaw`UPDATE stages SET deleted_at = now() WHERE id = ${s.id}::uuid`,
      );
      expect(sqlState(half)).toBe('23514');
    });

    it('many deleted stages (position NULL) never collide on the position unique', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      for (const n of ['A', 'B', 'C']) {
        await prisma.stage.create({
          data: {
            workspaceId: w.id,
            pipelineId: p.id,
            name: n,
            position: null,
            deletedAt: new Date(),
          },
        });
      }
      expect(await prisma.stage.count({ where: { position: null } })).toBe(3);
    });

    it('swaps / rotates positions with ONE UPDATE (deferrable, checked at the end of the statement)', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      const ids: string[] = [];
      for (const [i, n] of ['A', 'B', 'C', 'D', 'E', 'F'].entries())
        ids.push((await stage(w.id, p.id, n, i)).id);
      const reversed = [...ids].reverse();
      await prisma.$executeRaw`
        UPDATE stages s SET position = o.ord - 1
        FROM unnest(${reversed}::uuid[]) WITH ORDINALITY AS o(id, ord)
        WHERE s.id = o.id AND s.workspace_id = ${w.id}::uuid`;
      const rows = await prisma.stage.findMany({
        where: { pipelineId: p.id },
        orderBy: { position: 'asc' },
      });
      expect(rows.map((r) => r.id)).toEqual(reversed);
      // shift for an insert at the start
      await prisma.$executeRaw`UPDATE stages SET position = position + 1 WHERE pipeline_id = ${p.id}::uuid`;
      expect(
        (
          await prisma.stage.findMany({
            where: { pipelineId: p.id },
            orderBy: { position: 'asc' },
          })
        ).map((r) => r.position),
      ).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('a statement that leaves a duplicate position still fails (23505) and changes nothing', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      await stage(w.id, p.id, 'A', 0);
      await stage(w.id, p.id, 'B', 1);
      const err = await caught(
        () =>
          prisma.$executeRaw`UPDATE stages SET position = 0 WHERE pipeline_id = ${p.id}::uuid`,
      );
      expect(sqlState(err)).toBe('23505');
      expect(
        (await prisma.stage.findMany({ orderBy: { position: 'asc' } })).map(
          (r) => r.position,
        ),
      ).toEqual([0, 1]);
    });

    it('rejects a stage whose pipeline belongs to another workspace (23503)', async () => {
      const a = await workspace('A');
      const b = await workspace('B');
      const pa = await pipeline(a.id);
      const err = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO stages (workspace_id, pipeline_id, name, position) VALUES (${b.id}::uuid, ${pa.id}::uuid, 'X', 0)`,
      );
      expect(sqlState(err)).toBe('23503');
      expect(await prisma.stage.count()).toBe(0);
    });

    it('does not let a pipeline with stages be hard-deleted (NO ACTION), but deleting the workspace cascades (AC11.22)', async () => {
      const w = await workspace();
      const p = await pipeline(w.id);
      await stage(w.id, p.id, 'A', 0);
      const err = await caught(
        () =>
          prisma.$executeRaw`DELETE FROM pipelines WHERE id = ${p.id}::uuid`,
      );
      expect(sqlState(err)).toBe('23503');
      await prisma.workspace.delete({ where: { id: w.id } });
      expect(await prisma.pipeline.count()).toBe(0);
      expect(await prisma.stage.count()).toBe(0);
    });

    it('stage_type enum has open, won, lost; resetDatabase empties pipelines and stages', async () => {
      const labels = await prisma.$queryRaw<{ label: string }[]>`
        SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'stage_type' ORDER BY e.enumsortorder`;
      expect(labels.map((l) => l.label)).toEqual(['open', 'won', 'lost']);
      const w = await workspace();
      const p = await pipeline(w.id);
      await stage(w.id, p.id, 'A', 0);
      await resetDatabase(prisma);
      expect(await prisma.pipeline.count()).toBe(0);
      expect(await prisma.stage.count()).toBe(0);
    });
  });

  describe('deals (CRM-040, I2, AC9.1)', () => {
    const OK = (wsId: string, pId: string, sId: string) => prisma.deal.create({ data: { workspaceId: wsId, pipelineId: pId, stageId: sId, title: 'D' } });
    async function fixture(name = 'W') {
      const w = await prisma.workspace.create({ data: { name } });
      const p = await prisma.pipeline.create({ data: { workspaceId: w.id, name: 'Sales' } });
      const s = await prisma.stage.create({ data: { workspaceId: w.id, pipelineId: p.id, name: 'Lead', position: 0 } });
      return { w, p, s };
    }
    const insert = (cols: string, vals: Prisma.Sql) => prisma.$executeRaw(Prisma.sql`INSERT INTO deals (${Prisma.raw(cols)}) VALUES (${vals})`);

    it('has the primary key, the eight (workspace_id, ...) indexes and the composite unique targets, nothing else', async () => {
      const idx = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('deals', 'stages', 'contacts') ORDER BY indexname`;
      const by = Object.fromEntries(idx.map((i) => [i.indexname, i.indexdef]));
      expect(by['stages_workspace_id_pipeline_id_id_key']).toMatch(/UNIQUE INDEX .* \(workspace_id, pipeline_id, id\)/);
      expect(by['contacts_workspace_id_id_key']).toMatch(/UNIQUE INDEX .* \(workspace_id, id\)/);
      const dealIdx = idx.filter((i) => i.indexname.startsWith('deals_')).map((i) => i.indexname).sort();
      expect(dealIdx).toEqual([
        'deals_pkey',
        'deals_search_vector_idx', // CRM-045 (GIN, see the full-text search block)
        'deals_workspace_id_amount_minor_id_idx',
        'deals_workspace_id_company_id_idx',
        'deals_workspace_id_contact_id_idx',
        'deals_workspace_id_created_at_id_idx',
        'deals_workspace_id_expected_close_date_id_idx',
        'deals_workspace_id_id_key', // CRM-038: target of tasks(workspace_id, deal_id)
        'deals_workspace_id_pipeline_id_stage_id_idx',
        'deals_workspace_id_title_id_idx',
        'deals_workspace_id_updated_at_id_idx',
      ]);
    });

    it('amount_minor is bigint, expected_close_date is date; defaults: generated id, timestamps, null optional columns', async () => {
      const cols = await prisma.$queryRaw<{ column_name: string; data_type: string; is_nullable: string }[]>`
        SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'deals'`;
      const c = Object.fromEntries(cols.map((x) => [x.column_name, x]));
      expect(c['amount_minor']).toMatchObject({ data_type: 'bigint', is_nullable: 'YES' });
      expect(c['expected_close_date']).toMatchObject({ data_type: 'date', is_nullable: 'YES' });
      expect(c['pipeline_id']).toMatchObject({ is_nullable: 'NO' });
      const { w, p, s } = await fixture();
      const d = await OK(w.id, p.id, s.id);
      expect(d).toMatchObject({ amountMinor: null, currency: null, contactId: null, companyId: null, expectedCloseDate: null, notes: null, deletedAt: null });
      expect(d.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(d.createdAt).toBeInstanceOf(Date);
    });

    it('declares the three FKs as composite with ON DELETE/UPDATE NO ACTION, and the workspace FK as CASCADE', async () => {
      const fks = await prisma.$queryRaw<{ conname: string; confdeltype: string; confupdtype: string; def: string }[]>`
        SELECT conname, confdeltype::text AS confdeltype, confupdtype::text AS confupdtype, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE conrelid = 'deals'::regclass AND contype = 'f' ORDER BY conname`;
      const by = Object.fromEntries(fks.map((f) => [f.conname, f]));
      expect(by['deals_workspace_id_pipeline_id_stage_id_fkey']).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
      expect(by['deals_workspace_id_pipeline_id_stage_id_fkey']!.def).toMatch(/FOREIGN KEY \(workspace_id, pipeline_id, stage_id\) REFERENCES stages\(workspace_id, pipeline_id, id\)/);
      expect(by['deals_workspace_id_contact_id_fkey']).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
      expect(by['deals_workspace_id_company_id_fkey']).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
      expect(by['deals_workspace_id_fkey']).toMatchObject({ confdeltype: 'c' });
    });

    it('declares the three CHECK constraints (db:drift cannot see them)', async () => {
      const checks = await prisma.$queryRaw<{ conname: string }[]>`
        SELECT conname FROM pg_constraint WHERE conrelid = 'deals'::regclass AND contype = 'c' ORDER BY conname`;
      expect(checks.map((c) => c.conname)).toEqual(['deals_amount_currency_check', 'deals_amount_minor_check', 'deals_currency_check']);
    });

    it('rejects a stage of another workspace, and a pipeline_id that is not the pipeline of the stage (23503)', async () => {
      const a = await fixture('A');
      const b = await fixture('B');
      const foreignStage = await caught(() => insert('workspace_id, pipeline_id, stage_id, title', Prisma.sql`${b.w.id}::uuid, ${b.p.id}::uuid, ${a.s.id}::uuid, 'D'`));
      expect(sqlState(foreignStage)).toBe('23503');
      const foreignPipeline = await caught(() => insert('workspace_id, pipeline_id, stage_id, title', Prisma.sql`${a.w.id}::uuid, ${b.p.id}::uuid, ${a.s.id}::uuid, 'D'`));
      expect(sqlState(foreignPipeline)).toBe('23503');
      const p2 = await prisma.pipeline.create({ data: { workspaceId: a.w.id, name: 'Other' } });
      const otherOfSameWs = await caught(() => insert('workspace_id, pipeline_id, stage_id, title', Prisma.sql`${a.w.id}::uuid, ${p2.id}::uuid, ${a.s.id}::uuid, 'D'`));
      expect(sqlState(otherOfSameWs)).toBe('23503');
      expect(await prisma.deal.count()).toBe(0);
      await expect(OK(a.w.id, a.p.id, a.s.id)).resolves.toBeTruthy();
    });

    it('rejects moving a deal to a stage of another pipeline or workspace with a plain UPDATE (23503)', async () => {
      const a = await fixture('A');
      const b = await fixture('B');
      const d = await OK(a.w.id, a.p.id, a.s.id);
      const err = await caught(() => prisma.$executeRaw`UPDATE deals SET stage_id = ${b.s.id}::uuid WHERE id = ${d.id}::uuid`);
      expect(sqlState(err)).toBe('23503');
    });

    it('rejects a contact or company of another workspace (23503), accepts own ones, a null reference, and a soft-deleted target', async () => {
      const a = await fixture('A');
      const b = await fixture('B');
      const contactB = await prisma.contact.create({ data: { workspaceId: b.w.id, firstName: 'C' } });
      const companyB = await prisma.company.create({ data: { workspaceId: b.w.id, name: 'Co' } });
      const withContact = await caught(() => insert('workspace_id, pipeline_id, stage_id, title, contact_id', Prisma.sql`${a.w.id}::uuid, ${a.p.id}::uuid, ${a.s.id}::uuid, 'D', ${contactB.id}::uuid`));
      expect(sqlState(withContact)).toBe('23503');
      const withCompany = await caught(() => insert('workspace_id, pipeline_id, stage_id, title, company_id', Prisma.sql`${a.w.id}::uuid, ${a.p.id}::uuid, ${a.s.id}::uuid, 'D', ${companyB.id}::uuid`));
      expect(sqlState(withCompany)).toBe('23503');
      const contactA = await prisma.contact.create({ data: { workspaceId: a.w.id, firstName: 'C', deletedAt: new Date() } });
      const companyA = await prisma.company.create({ data: { workspaceId: a.w.id, name: 'Co' } });
      const ok = await prisma.deal.create({ data: { workspaceId: a.w.id, pipelineId: a.p.id, stageId: a.s.id, title: 'D', contactId: contactA.id, companyId: companyA.id } });
      expect(ok.contactId).toBe(contactA.id);
      const hard = await caught(() => prisma.$executeRaw`DELETE FROM companies WHERE id = ${companyA.id}::uuid`);
      expect(sqlState(hard)).toBe('23503');
    });

    it('does not let a stage with deals be hard-deleted (NO ACTION), but deleting the workspace cascades to its deals', async () => {
      const a = await fixture('A');
      const b = await fixture('B');
      await OK(a.w.id, a.p.id, a.s.id);
      await OK(b.w.id, b.p.id, b.s.id);
      const err = await caught(() => prisma.$executeRaw`DELETE FROM stages WHERE id = ${a.s.id}::uuid`);
      expect(sqlState(err)).toBe('23503');
      await prisma.workspace.delete({ where: { id: a.w.id } });
      expect(await prisma.deal.count({ where: { workspaceId: a.w.id } })).toBe(0);
      expect(await prisma.deal.count({ where: { workspaceId: b.w.id } })).toBe(1);
    });

    it('CHECK amount_minor: 0 and 999999999999999 pass; -1 and 10^15 fail (23514); a bigint round-trips exactly', async () => {
      const { w, p, s } = await fixture();
      const mk = (amount: bigint) =>
        prisma.deal.create({ data: { workspaceId: w.id, pipelineId: p.id, stageId: s.id, title: 'D', amountMinor: amount, currency: 'USD' } });
      expect((await mk(0n)).amountMinor).toBe(0n);
      expect((await mk(999_999_999_999_999n)).amountMinor).toBe(999_999_999_999_999n);
      for (const bad of [-1n, 1_000_000_000_000_000n]) {
        expect(sqlState(await caught(() => mk(bad)))).toBe('23514');
      }
      expect(await prisma.deal.count()).toBe(2);
    });

    it('CHECK currency: three upper-case letters only; "usd", "US", "USDX", "U1D" fail (23514)', async () => {
      const { w, p, s } = await fixture();
      for (const bad of ['usd', 'US', 'USDX', 'U1D', 'Usd']) {
        const err = await caught(() => prisma.deal.create({ data: { workspaceId: w.id, pipelineId: p.id, stageId: s.id, title: 'D', amountMinor: 1n, currency: bad } }));
        expect(sqlState(err), bad).toBe('23514');
      }
    });

    it('CHECK pair: amount without currency, and currency without amount, fail (23514); both null and both set pass', async () => {
      const { w, p, s } = await fixture();
      const amountOnly = await caught(() => prisma.deal.create({ data: { workspaceId: w.id, pipelineId: p.id, stageId: s.id, title: 'D', amountMinor: 5n } }));
      expect(sqlState(amountOnly)).toBe('23514');
      const currencyOnly = await caught(() => prisma.deal.create({ data: { workspaceId: w.id, pipelineId: p.id, stageId: s.id, title: 'D', currency: 'USD' } }));
      expect(sqlState(currencyOnly)).toBe('23514');
      await expect(OK(w.id, p.id, s.id)).resolves.toBeTruthy();
      await expect(prisma.deal.create({ data: { workspaceId: w.id, pipelineId: p.id, stageId: s.id, title: 'D', amountMinor: 5n, currency: 'JPY' } })).resolves.toBeTruthy();
      const clear = await caught(() => prisma.$executeRaw`UPDATE deals SET amount_minor = NULL WHERE currency = 'JPY'`);
      expect(sqlState(clear)).toBe('23514');
    });

    it('resetDatabase empties deals', async () => {
      const { w, p, s } = await fixture();
      await OK(w.id, p.id, s.id);
      await resetDatabase(prisma);
      expect(await prisma.deal.count()).toBe(0);
    });

  describe('tasks (CRM-038, I2)', () => {
    const workspace = (name = 'W') => prisma.workspace.create({ data: { name } });
    const member = async (workspaceId: string) => {
      const u = await prisma.user.create({ data: { email: `u-${randomUUID()}@t.test` } });
      await prisma.membership.create({ data: { userId: u.id, workspaceId, role: 'member' } });
      return u.id;
    };
    const task = (workspaceId: string, extra: Record<string, unknown> = {}) =>
      prisma.task.create({ data: { workspaceId, title: 'T', ...extra } });
    const stageOf = async (workspaceId: string) => {
      const p = await prisma.pipeline.create({ data: { workspaceId, name: 'P' } });
      return prisma.stage.create({ data: { workspaceId, pipelineId: p.id, name: 'S', position: 0 } });
    };

    it('AC8.1 tasks_assignee_fkey is ON DELETE SET NULL ("assignee_id") (the hand-written column list; db:drift cannot see it)', async () => {
      const [fk] = await prisma.$queryRaw<{ def: string }[]>`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'tasks_assignee_fkey'`;
      expect(fk!.def).toContain('FOREIGN KEY (workspace_id, assignee_id) REFERENCES memberships(workspace_id, user_id)');
      expect(fk!.def).toContain('ON DELETE SET NULL (assignee_id)');
    });

    it('the other three references are composite FKs ON DELETE/UPDATE NO ACTION, the workspace FK is CASCADE', async () => {
      const fks = await prisma.$queryRaw<{ conname: string; confdeltype: string; confupdtype: string; def: string }[]>`
        SELECT conname, confdeltype::text AS confdeltype, confupdtype::text AS confupdtype, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE conrelid = 'tasks'::regclass AND contype = 'f' ORDER BY conname`;
      const by = Object.fromEntries(fks.map((f) => [f.conname, f]));
      for (const [name, col, target] of [
        ['tasks_workspace_id_contact_id_fkey', 'contact_id', 'contacts'],
        ['tasks_workspace_id_company_id_fkey', 'company_id', 'companies'],
        ['tasks_workspace_id_deal_id_fkey', 'deal_id', 'deals'],
      ] as const) {
        expect(by[name], name).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
        expect(by[name]!.def).toContain(`FOREIGN KEY (workspace_id, ${col}) REFERENCES ${target}(workspace_id, id)`);
      }
      expect(by['tasks_workspace_id_fkey']).toMatchObject({ confdeltype: 'c' });
      expect(fks).toHaveLength(5);
    });

    it('has the primary key and the eight (workspace_id, ...) indexes, nothing else; deals got the (workspace_id, id) unique key', async () => {
      const idx = await prisma.$queryRaw<{ indexname: string }[]>`
        SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('tasks', 'deals') AND (indexname LIKE 'tasks_%' OR indexname = 'deals_workspace_id_id_key') ORDER BY indexname`;
      expect(idx.map((i) => i.indexname)).toEqual([
        'deals_workspace_id_id_key',
        'tasks_pkey',
        'tasks_workspace_id_assignee_id_due_at_idx',
        'tasks_workspace_id_company_id_idx',
        'tasks_workspace_id_contact_id_idx',
        'tasks_workspace_id_created_at_id_idx',
        'tasks_workspace_id_deal_id_idx',
        'tasks_workspace_id_due_at_id_idx',
        'tasks_workspace_id_title_id_idx',
        'tasks_workspace_id_updated_at_id_idx',
      ]);
    });

    it('defaults: generated id, timestamps, null optional columns; due_at and completed_at are timestamptz', async () => {
      const w = await workspace();
      const t = await task(w.id);
      expect(t).toMatchObject({ description: null, dueAt: null, completedAt: null, assigneeId: null, contactId: null, companyId: null, dealId: null, deletedAt: null });
      expect(t.id).toMatch(/^[0-9a-f-]{36}$/);
      const cols = await prisma.$queryRaw<{ column_name: string; data_type: string }[]>`
        SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'tasks' AND column_name IN ('due_at', 'completed_at')`;
      expect(cols.map((c) => c.data_type)).toEqual(['timestamp with time zone', 'timestamp with time zone']);
    });

    it('a task that references a contact, company, deal or assignee of ANOTHER workspace is refused (23503)', async () => {
      const a = await workspace('A');
      const b = await workspace('B');
      const contact = await prisma.contact.create({ data: { workspaceId: b.id, firstName: 'C' } });
      const company = await prisma.company.create({ data: { workspaceId: b.id, name: 'Co' } });
      const stage = await stageOf(b.id);
      const deal = await prisma.deal.create({ data: { workspaceId: b.id, pipelineId: stage.pipelineId, stageId: stage.id, title: 'D' } });
      const userB = await member(b.id);
      for (const [label, extra] of [['contact', { contactId: contact.id }], ['company', { companyId: company.id }], ['deal', { dealId: deal.id }], ['assignee', { assigneeId: userB }]] as const) {
        expect(prismaCode(await caught(() => task(a.id, extra))), label).toBe('P2003');
      }
      expect(await prisma.task.count()).toBe(0);
      // the same references inside their own workspace are fine
      await expect(task(b.id, { contactId: contact.id, companyId: company.id, dealId: deal.id, assigneeId: userB })).resolves.toBeTruthy();
    });

    it('AC8.1 deleting a membership nulls ONLY assignee_id (workspace_id stays), keeps the task and its other columns', async () => {
      const w = await workspace();
      const u = await member(w.id);
      const other = await member(w.id);
      const t = await task(w.id, { assigneeId: u, title: 'Keep me', dueAt: new Date('2027-01-01T10:00:00Z') });
      const t2 = await task(w.id, { assigneeId: other });
      await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: w.id, userId: u } } });
      expect(await prisma.task.findFirstOrThrow({ where: { id: t.id } })).toMatchObject({
        workspaceId: w.id, assigneeId: null, title: 'Keep me', updatedAt: t.updatedAt, dueAt: new Date('2027-01-01T10:00:00Z'),
      });
      expect((await prisma.task.findFirstOrThrow({ where: { id: t2.id } })).assigneeId).toBe(other);
    });

    it('deleting a user (membership cascade) and a workspace behave the same: tasks survive the first, go with the second', async () => {
      const w = await workspace();
      const u = await member(w.id);
      const t = await task(w.id, { assigneeId: u });
      await prisma.user.delete({ where: { id: u } });
      expect((await prisma.task.findFirstOrThrow({ where: { id: t.id } })).assigneeId).toBeNull();
      await prisma.workspace.delete({ where: { id: w.id } });
      expect(await prisma.task.count()).toBe(0);
    });

    it('resetDatabase empties tasks', async () => {
      const w = await workspace();
      await task(w.id);
      await resetDatabase(prisma);
      expect(await prisma.task.count()).toBe(0);
    });
  });

  describe('activities (CRM-039, I2, AC6.2)', () => {
    const workspace = (name = 'W') => prisma.workspace.create({ data: { name } });
    const stageOf = async (workspaceId: string) => {
      const p = await prisma.pipeline.create({ data: { workspaceId, name: 'P' } });
      return prisma.stage.create({ data: { workspaceId, pipelineId: p.id, name: 'S', position: 0 } });
    };
    const dealOf = async (workspaceId: string) => {
      const stage = await stageOf(workspaceId);
      return prisma.deal.create({ data: { workspaceId, pipelineId: stage.pipelineId, stageId: stage.id, title: 'D' } });
    };
    const insert = (data: Record<string, unknown>) => prisma.activity.create({ data: data as Prisma.ActivityUncheckedCreateInput });
    const PAYLOAD = { stage: { id: MISSING_ID, name: 'Lead' } };

    it('a note and an event are accepted; defaults: generated id, timestamps, null optional columns', async () => {
      const w = await workspace();
      const d = await dealOf(w.id);
      const note = await insert({ workspaceId: w.id, type: 'note', body: 'Hello', dealId: d.id });
      expect(note).toMatchObject({ payload: null, authorId: null, contactId: null, companyId: null, deletedAt: null });
      expect(note.id).toMatch(/^[0-9a-f-]{36}$/);
      const ev = await insert({ workspaceId: w.id, type: 'deal_created', payload: PAYLOAD, dealId: d.id });
      expect(ev).toMatchObject({ body: null, payload: PAYLOAD });
    });

    it('AC6.2 a target of ANOTHER workspace is refused (23503) for the contact, the company and the deal', async () => {
      const a = await workspace('A');
      const b = await workspace('B');
      const contact = await prisma.contact.create({ data: { workspaceId: b.id, firstName: 'C' } });
      const company = await prisma.company.create({ data: { workspaceId: b.id, name: 'Co' } });
      const deal = await dealOf(b.id);
      for (const [label, extra] of [['contact', { contactId: contact.id }], ['company', { companyId: company.id }], ['deal', { dealId: deal.id }]] as const) {
        const err = await caught(() => insert({ workspaceId: a.id, type: 'note', body: 'x', ...extra }));
        expect(prismaCode(err), label).toBe('P2003');
      }
      expect(await prisma.activity.count()).toBe(0);
      await expect(insert({ workspaceId: b.id, type: 'note', body: 'x', contactId: contact.id, companyId: company.id, dealId: deal.id })).resolves.toBeTruthy();
    });

    it('AC6.2 activities_target_check: no target at all is refused (23514)', async () => {
      const w = await workspace();
      const err = await caught(() => insert({ workspaceId: w.id, type: 'note', body: 'x' }));
      expect(sqlState(err)).toBe('23514');
    });

    it.each<[string, Record<string, unknown>]>([
      ['a note without a body', { type: 'note' }],
      ['a note with a payload', { type: 'note', body: 'x', payload: PAYLOAD }],
      ['an event with a body', { type: 'deal_created', body: 'x', payload: PAYLOAD }],
      ['an event without a payload', { type: 'deal_stage_changed' }],
      ['a payload that is not an object', { type: 'deal_created', payload: [1, 2] }],
      ['a payload of 3 KB', { type: 'deal_created', payload: { stage: { id: MISSING_ID, name: 'x'.repeat(3000) } } }],
    ])('AC6.2 kind/payload checks: %s is refused (23514)', async (_n, extra) => {
      const w = await workspace();
      const d = await dealOf(w.id);
      const err = await caught(() => insert({ workspaceId: w.id, dealId: d.id, ...extra }));
      expect(sqlState(err)).toBe('23514');
      expect(await prisma.activity.count()).toBe(0);
    });

    it('AC6.2 the three hand-written CHECKs are in the catalogue (db:drift cannot see them)', async () => {
      const checks = await prisma.$queryRaw<{ conname: string; def: string }[]>`
        SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'activities'::regclass AND contype = 'c' ORDER BY conname`;
      expect(checks.map((c) => c.conname)).toEqual(['activities_kind_check', 'activities_payload_check', 'activities_target_check']);
      const by = Object.fromEntries(checks.map((c) => [c.conname, c.def]));
      expect(by['activities_target_check']).toContain('num_nonnulls(contact_id, company_id, deal_id) >= 1');
      expect(by['activities_payload_check']).toContain('jsonb_typeof(payload) = \'object\'');
      expect(by['activities_payload_check']).toContain('octet_length((payload)::text) <= 2048');
      expect(by['activities_kind_check']).toContain("type = 'note'");
    });

    it('the foreign keys: workspace CASCADE, the author SET NULL, the three composite targets NO ACTION', async () => {
      const fks = await prisma.$queryRaw<{ conname: string; confdeltype: string; confupdtype: string; def: string }[]>`
        SELECT conname, confdeltype::text AS confdeltype, confupdtype::text AS confupdtype, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE conrelid = 'activities'::regclass AND contype = 'f' ORDER BY conname`;
      const by = Object.fromEntries(fks.map((f) => [f.conname, f]));
      for (const [name, col, target] of [
        ['activities_workspace_id_contact_id_fkey', 'contact_id', 'contacts'],
        ['activities_workspace_id_company_id_fkey', 'company_id', 'companies'],
        ['activities_workspace_id_deal_id_fkey', 'deal_id', 'deals'],
      ] as const) {
        expect(by[name], name).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
        expect(by[name]!.def).toContain(`FOREIGN KEY (workspace_id, ${col}) REFERENCES ${target}(workspace_id, id)`);
      }
      expect(by['activities_workspace_id_fkey']).toMatchObject({ confdeltype: 'c' });
      expect(by['activities_author_id_fkey']).toMatchObject({ confdeltype: 'n' });
      expect(by['activities_author_id_fkey']!.def).toContain('REFERENCES users(id)');
      expect(fks).toHaveLength(5);
    });

    it('has the primary key and the three feed indexes (workspace_id, <target>, created_at, id), nothing else', async () => {
      const idx = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'activities' ORDER BY indexname`;
      expect(idx.map((i) => i.indexname)).toEqual([
        'activities_pkey',
        'activities_workspace_id_company_id_created_at_id_idx',
        'activities_workspace_id_contact_id_created_at_id_idx',
        'activities_workspace_id_deal_id_created_at_id_idx',
      ]);
      expect(idx.find((i) => i.indexname.includes('deal_id'))!.indexdef).toContain('(workspace_id, deal_id, created_at, id)');
    });

    it('created_at is timestamptz(3) (ADR 0010 point 2); the type is the activity_type enum', async () => {
      const cols = await prisma.$queryRaw<{ column_name: string; data_type: string; datetime_precision: number; udt_name: string }[]>`
        SELECT column_name, data_type, datetime_precision, udt_name FROM information_schema.columns
        WHERE table_name = 'activities' AND column_name IN ('created_at', 'type')`;
      const c = Object.fromEntries(cols.map((x) => [x.column_name, x]));
      expect(c['created_at']).toMatchObject({ data_type: 'timestamp with time zone', datetime_precision: 3 });
      expect(c['type']!.udt_name).toBe('activity_type');
      const labels = await prisma.$queryRaw<{ label: string }[]>`
        SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'activity_type' ORDER BY e.enumsortorder`;
      expect(labels.map((l) => l.label)).toEqual(['note', 'deal_created', 'deal_stage_changed']);
    });

    it('deleting the author keeps the activity and nulls author_id; deleting the workspace removes its activities; resetDatabase empties the table', async () => {
      const w = await workspace();
      const d = await dealOf(w.id);
      const u = await prisma.user.create({ data: { email: `u-${randomUUID()}@t.test` } });
      const n = await insert({ workspaceId: w.id, type: 'note', body: 'x', dealId: d.id, authorId: u.id });
      await prisma.user.delete({ where: { id: u.id } });
      expect((await prisma.activity.findFirstOrThrow({ where: { id: n.id } })).authorId).toBeNull();
      await prisma.workspace.delete({ where: { id: w.id } });
      expect(await prisma.activity.count()).toBe(0);
      const w2 = await workspace();
      await insert({ workspaceId: w2.id, type: 'note', body: 'x', dealId: (await dealOf(w2.id)).id });
      await resetDatabase(prisma);
      expect(await prisma.activity.count()).toBe(0);
    });
  });
  });

  describe('attachments (CRM-008, AC30)', () => {
    const workspace = (name = 'W') => prisma.workspace.create({ data: { name } });
    const dealOf = async (workspaceId: string) => {
      const p = await prisma.pipeline.create({ data: { workspaceId, name: 'P' } });
      const stage = await prisma.stage.create({ data: { workspaceId, pipelineId: p.id, name: 'S', position: 0 } });
      return prisma.deal.create({ data: { workspaceId, pipelineId: p.id, stageId: stage.id, title: 'D' } });
    };
    const SHA = 'a'.repeat(64);
    const insert = (data: Record<string, unknown>) =>
      prisma.attachment.create({
        data: { id: randomUUID(), fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10, sha256: SHA, ...data } as Prisma.AttachmentUncheckedCreateInput,
      });

    it('a valid row is accepted; defaults: timestamps, null deleted_at', async () => {
      const w = await workspace();
      const d = await dealOf(w.id);
      expect(await insert({ workspaceId: w.id, dealId: d.id })).toMatchObject({ deletedAt: null, uploaderId: null, contactId: null, companyId: null });
    });

    it('a target of ANOTHER workspace is refused (23503) for the contact, the company and the deal', async () => {
      const a = await workspace('A');
      const b = await workspace('B');
      const contact = await prisma.contact.create({ data: { workspaceId: b.id, firstName: 'C' } });
      const company = await prisma.company.create({ data: { workspaceId: b.id, name: 'Co' } });
      const deal = await dealOf(b.id);
      for (const [label, extra] of [['contact', { contactId: contact.id }], ['company', { companyId: company.id }], ['deal', { dealId: deal.id }]] as const) {
        expect(prismaCode(await caught(() => insert({ workspaceId: a.id, ...extra }))), label).toBe('P2003');
      }
      expect(await prisma.attachment.count()).toBe(0);
    });

    it('attachments_target_check: no target, or two targets, is refused (23514)', async () => {
      const w = await workspace();
      const d = await dealOf(w.id);
      const c = await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'C' } });
      expect(sqlState(await caught(() => insert({ workspaceId: w.id })))).toBe('23514');
      expect(sqlState(await caught(() => insert({ workspaceId: w.id, dealId: d.id, contactId: c.id })))).toBe('23514');
      expect(await prisma.attachment.count()).toBe(0);
    });

    it.each<[string, Record<string, unknown>]>([
      ['size_bytes = 0', { sizeBytes: 0 }],
      ['a negative size', { sizeBytes: -1 }],
      ['an upper-case sha256', { sha256: 'A'.repeat(64) }],
      ['a short sha256', { sha256: 'a'.repeat(63) }],
      ['a non-hex sha256', { sha256: 'g'.repeat(64) }],
      ['an empty file name', { fileName: '' }],
      ['a 256-character file name', { fileName: 'x'.repeat(256) }],
      ['an empty content type', { contentType: '' }],
      ['a 101-character content type', { contentType: 'x'.repeat(101) }],
    ])('CHECK: %s is refused (23514)', async (_n, extra) => {
      const w = await workspace();
      const d = await dealOf(w.id);
      expect(sqlState(await caught(() => insert({ workspaceId: w.id, dealId: d.id, ...extra })))).toBe('23514');
      expect(await prisma.attachment.count()).toBe(0);
    });

    it('the five hand-written CHECKs are in the catalogue (db:drift cannot see them)', async () => {
      const checks = await prisma.$queryRaw<{ conname: string; def: string }[]>`
        SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'attachments'::regclass AND contype = 'c' ORDER BY conname`;
      expect(checks.map((c) => c.conname)).toEqual([
        'attachments_content_type_check',
        'attachments_file_name_check',
        'attachments_sha256_check',
        'attachments_size_bytes_check',
        'attachments_target_check',
      ]);
      const by = Object.fromEntries(checks.map((c) => [c.conname, c.def]));
      expect(by['attachments_target_check']).toContain('num_nonnulls(contact_id, company_id, deal_id) = 1');
      expect(by['attachments_size_bytes_check']).toContain('size_bytes > 0');
      expect(by['attachments_sha256_check']).toContain('^[0-9a-f]{64}$');
      expect(by['attachments_file_name_check']).toContain('char_length(file_name)');
    });

    it('the foreign keys: workspace CASCADE, the uploader SET NULL, the three composite targets NO ACTION; the indexes', async () => {
      const fks = await prisma.$queryRaw<{ conname: string; confdeltype: string; confupdtype: string; def: string }[]>`
        SELECT conname, confdeltype::text AS confdeltype, confupdtype::text AS confupdtype, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE conrelid = 'attachments'::regclass AND contype = 'f' ORDER BY conname`;
      const by = Object.fromEntries(fks.map((f) => [f.conname, f]));
      for (const [name, col, target] of [
        ['attachments_workspace_id_contact_id_fkey', 'contact_id', 'contacts'],
        ['attachments_workspace_id_company_id_fkey', 'company_id', 'companies'],
        ['attachments_workspace_id_deal_id_fkey', 'deal_id', 'deals'],
      ] as const) {
        expect(by[name], name).toMatchObject({ confdeltype: 'a', confupdtype: 'a' });
        expect(by[name]!.def).toContain(`FOREIGN KEY (workspace_id, ${col}) REFERENCES ${target}(workspace_id, id)`);
      }
      expect(by['attachments_workspace_id_fkey']).toMatchObject({ confdeltype: 'c' });
      expect(by['attachments_uploader_id_fkey']).toMatchObject({ confdeltype: 'n' });
      expect(fks).toHaveLength(5);
      const idx = await prisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'attachments' ORDER BY indexname`;
      expect(idx.map((i) => i.indexname)).toEqual([
        'attachments_deleted_at_idx',
        'attachments_pkey',
        'attachments_uploader_id_idx',
        'attachments_workspace_id_company_id_created_at_id_idx',
        'attachments_workspace_id_contact_id_created_at_id_idx',
        'attachments_workspace_id_deal_id_created_at_id_idx',
      ]);
    });

    it('deleting the uploader keeps the file row (uploader_id NULL); deleting the workspace removes its attachments; resetDatabase empties the table', async () => {
      const w = await workspace();
      const d = await dealOf(w.id);
      const u = await prisma.user.create({ data: { email: `u-${randomUUID()}@t.test` } });
      const a = await insert({ workspaceId: w.id, dealId: d.id, uploaderId: u.id });
      await prisma.user.delete({ where: { id: u.id } });
      expect((await prisma.attachment.findFirstOrThrow({ where: { id: a.id } })).uploaderId).toBeNull();
      await prisma.workspace.delete({ where: { id: w.id } });
      expect(await prisma.attachment.count()).toBe(0);
      const w2 = await workspace();
      await insert({ workspaceId: w2.id, dealId: (await dealOf(w2.id)).id });
      await resetDatabase(prisma);
      expect(await prisma.attachment.count()).toBe(0);
    });
  });
  describe('full-text search (CRM-045, ADR 0013)', () => {
    const TABLES = [
      { table: 'contacts', columns: ['first_name', 'last_name', 'email', 'job_title', 'notes'] },
      { table: 'companies', columns: ['name', 'website', 'industry', 'notes'] },
      { table: 'deals', columns: ['title', 'notes'] },
    ] as const;

    it('AC4.1 each table has a nullable tsvector search_vector column and a GIN index on it (and no generated column)', async () => {
      for (const { table } of TABLES) {
        const [col] = await prisma.$queryRaw<{ udt_name: string; is_nullable: string; attgenerated: string }[]>`
          SELECT c.udt_name, c.is_nullable, a.attgenerated::text AS attgenerated
          FROM information_schema.columns c
          JOIN pg_attribute a ON a.attrelid = ('public.' || c.table_name)::regclass AND a.attname = c.column_name
          WHERE c.table_schema = 'public' AND c.table_name = ${table} AND c.column_name = 'search_vector'`;
        // not GENERATED: Prisma 7 db:drift would report the generation expression as a changed default (risk R1 of the design)
        expect(col, table).toEqual({ udt_name: 'tsvector', is_nullable: 'YES', attgenerated: '' });
        const [idx] = await prisma.$queryRaw<{ indexdef: string }[]>`
          SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${`${table}_search_vector_idx`}`;
        expect(idx!.indexdef, table).toMatch(new RegExp(`USING gin \\(search_vector\\)$`));
      }
    });

    it('AC4.1 each table has a BEFORE INSERT OR UPDATE OF <indexed columns> trigger whose function uses the simple config', async () => {
      for (const { table, columns } of TABLES) {
        const [trg] = await prisma.$queryRaw<{ def: string; src: string }[]>`
          SELECT pg_get_triggerdef(t.oid) AS def, p.prosrc AS src
          FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = ${`public.${table}`}::regclass AND t.tgname = ${`${table}_search_vector_trg`} AND NOT t.tgisinternal`;
        expect(trg, table).toBeDefined();
        expect(trg!.def).toMatch(/BEFORE INSERT OR UPDATE OF /);
        expect(trg!.def).toMatch(/FOR EACH ROW/);
        for (const column of columns) expect(trg!.def, `${table}.${column}`).toContain(column);
        // only the indexed columns: a soft delete or any other update must not recompute the vector
        const listed = /UPDATE OF (.+) ON /.exec(trg!.def)![1]!.split(', ').sort();
        expect(listed).toEqual([...columns].sort());
        expect(trg!.src).toContain("'simple'::regconfig");
        expect(trg!.src).not.toMatch(/english|unaccent/i);
      }
    });

    it('AC4.5 the test database folds Cyrillic to lower case (LC_CTYPE is not plain C), so a prefix search finds it', async () => {
      const [r] = await prisma.$queryRaw<{ v: string; q: boolean }[]>`
        SELECT to_tsvector('simple', 'ІВАН Петренко-Ко')::text AS v,
               to_tsvector('simple', 'ІВАН Петренко-Ко') @@ to_tsquery('simple', '''іван'':* & ''петр'':*') AS q`;
      expect(r!.v).toContain("'іван'");
      expect(r!.v).toContain("'петренко'");
      expect(r!.q).toBe(true);
    });

    it('AC4.2 rows inserted by any path get a vector (raw SQL too); the migration backfill statement restores a missing one', async () => {
      const w = await prisma.workspace.create({ data: { name: 'fts' } });
      await prisma.$executeRaw`INSERT INTO contacts (workspace_id, first_name, email) VALUES (${w.id}::uuid, 'Рулон', 'roll@fts.test')`;
      const find = async (term: string) =>
        prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM contacts WHERE workspace_id = ${w.id}::uuid AND search_vector @@ to_tsquery('simple', ${`'${term}':*`})`;
      expect(Number((await find('рул'))[0]!.n)).toBe(1);
      expect(Number((await find('roll'))[0]!.n)).toBe(1);
      // simulate a row from before the migration, then run the migration's backfill statement
      await prisma.$executeRaw`UPDATE contacts SET search_vector = NULL WHERE workspace_id = ${w.id}::uuid`;
      expect(Number((await find('рул'))[0]!.n)).toBe(0);
      await prisma.$executeRaw`UPDATE contacts SET first_name = first_name WHERE workspace_id = ${w.id}::uuid`;
      expect(Number((await find('рул'))[0]!.n)).toBe(1);
    });

    it('weights: a name is A, the email B, the job title C and the notes D (ts_rank order)', async () => {
      const w = await prisma.workspace.create({ data: { name: 'fts-weights' } });
      await prisma.contact.createMany({
        data: [
          { workspaceId: w.id, firstName: 'Needleword' },
          { workspaceId: w.id, firstName: 'B', email: 'needleword@x.test' },
          { workspaceId: w.id, firstName: 'C', jobTitle: 'Needleword' },
          { workspaceId: w.id, firstName: 'D', notes: 'Needleword' },
        ],
      });
      const rows = await prisma.$queryRaw<{ first_name: string }[]>`
        SELECT first_name FROM contacts WHERE workspace_id = ${w.id}::uuid AND search_vector @@ to_tsquery('simple', '''needleword'':*')
        ORDER BY ts_rank(search_vector, to_tsquery('simple', '''needleword'':*')) DESC`;
      expect(rows.map((r) => r.first_name)).toEqual(['Needleword', 'B', 'C', 'D']);
    });

    it('an update of an indexed column recomputes the vector; an update of another column keeps it', async () => {
      const w = await prisma.workspace.create({ data: { name: 'fts-update' } });
      const c = await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'Before' } });
      const vector = async () => (await prisma.$queryRaw<{ v: string }[]>`SELECT search_vector::text AS v FROM contacts WHERE id = ${c.id}::uuid`)[0]!.v;
      expect(await vector()).toContain("'before'");
      await prisma.contact.update({ where: { id: c.id }, data: { phone: '123', deletedAt: new Date() } });
      expect(await vector()).toContain("'before'");
      await prisma.contact.update({ where: { id: c.id }, data: { firstName: 'After' } });
      expect(await vector()).toContain("'after'");
      expect(await vector()).not.toContain("'before'");
    });
  });
});
