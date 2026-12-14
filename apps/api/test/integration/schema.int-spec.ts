// S1: schema constraints of users / workspaces / memberships, checked against the real test database.
import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { caught, createTestPrisma, resetDatabase, sleep, sqlState } from '../support/db.js';

const MISSING_ID = '99999999-0000-4000-8000-000000000000';

function prismaCode(err: unknown): string | undefined {
  return err instanceof Prisma.PrismaClientKnownRequestError ? err.code : undefined;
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
      const user = await prisma.user.create({ data: { email: 'alice@acme.test' } });
      expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(user.createdAt).toBeInstanceOf(Date);
      expect(user.updatedAt).toBeInstanceOf(Date);
      expect(user.passwordHash).toBeNull();
    });

    it('AC1.2 reads the same user back by id and by email', async () => {
      const created = await prisma.user.create({ data: { email: 'alice@acme.test' } });
      expect(await prisma.user.findUnique({ where: { id: created.id } })).toEqual(created);
      expect(await prisma.user.findUnique({ where: { email: 'alice@acme.test' } })).toEqual(created);
    });

    it('AC1.3 rejects a user without email (not-null)', async () => {
      const err = await caught(() => prisma.$executeRaw`INSERT INTO users (email) VALUES (NULL)`);
      expect(sqlState(err)).toBe('23502');
      expect(await prisma.user.count()).toBe(0);
    });

    it('AC1.4 rejects an exact duplicate email (P2002) and keeps the count', async () => {
      await prisma.user.create({ data: { email: 'alice@acme.test' } });
      const err = await caught(() => prisma.user.create({ data: { email: 'alice@acme.test' } }));
      expect(prismaCode(err)).toBe('P2002');
      expect(await prisma.user.count()).toBe(1);
    });

    it('AC1.5 rejects an email that differs only in case at the database level (raw SQL, 23505)', async () => {
      await prisma.user.create({ data: { email: 'alice@acme.test' } });
      const err = await caught(() => prisma.$executeRaw`INSERT INTO users (email) VALUES (${'ALICE@Acme.Test'})`);
      expect(sqlState(err)).toBe('23505');
      expect(await prisma.user.count()).toBe(1);
      // citext: lookups are case-insensitive as well
      expect(await prisma.user.findUnique({ where: { email: 'ALICE@ACME.TEST' } })).not.toBeNull();
    });

    it('AC1.7 bumps updatedAt on update and keeps createdAt', async () => {
      const created = await prisma.user.create({ data: { email: 'alice@acme.test' } });
      await sleep(10); // timestamptz(3): make sure the clock moved by more than a millisecond
      const updated = await prisma.user.update({
        where: { id: created.id },
        data: { passwordHash: 'not-a-real-hash' },
      });
      expect(updated.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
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
      const ws = await prisma.workspace.create({ data: { name: 'Acme Sales' } });
      expect(ws).toMatchObject({ name: 'Acme Sales' });
      expect(ws.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(ws.createdAt).toBeInstanceOf(Date);
      expect(ws.updatedAt).toBeInstanceOf(Date);
    });

    it('AC1.10 rejects a workspace without name (not-null)', async () => {
      const err = await caught(() => prisma.$executeRaw`INSERT INTO workspaces (name) VALUES (NULL)`);
      expect(sqlState(err)).toBe('23502');
      expect(await prisma.workspace.count()).toBe(0);
    });

    it('AC1.11 allows two workspaces with the same name', async () => {
      await prisma.workspace.create({ data: { name: 'Acme Sales' } });
      await prisma.workspace.create({ data: { name: 'Acme Sales' } });
      expect(await prisma.workspace.count({ where: { name: 'Acme Sales' } })).toBe(2);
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
      const m = await prisma.membership.create({ data: { userId: u.id, workspaceId: w.id, role: 'owner' } });
      expect(m.createdAt).toBeInstanceOf(Date);
      const list = await prisma.membership.findMany({ where: { workspaceId: w.id } });
      expect(list).toEqual([m]);
      expect(list[0]?.role).toBe('owner');
    });

    it('AC1.13 stores owner, admin and member', async () => {
      const w = await workspace('W');
      for (const role of ['owner', 'admin', 'member'] as const) {
        const u = await user(`${role}@x.test`);
        await prisma.membership.create({ data: { userId: u.id, workspaceId: w.id, role } });
      }
      const roles = (await prisma.membership.findMany({ where: { workspaceId: w.id } })).map((m) => m.role);
      expect(roles.sort()).toEqual(['admin', 'member', 'owner']);
    });

    it.each(['superadmin', 'OWNER', ''])('AC1.14 rejects role %j at the database level (22P02)', async (role) => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      const err = await caught(
        () =>
          prisma.$executeRaw`INSERT INTO memberships (user_id, workspace_id, role)
            VALUES (${u.id}::uuid, ${w.id}::uuid, ${role}::membership_role)`,
      );
      expect(sqlState(err)).toBe('22P02');
      expect(await prisma.membership.count()).toBe(0);
    });

    it('AC1.15 requires role, user_id and workspace_id (no default role)', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      const attempts = [
        () => prisma.$executeRaw`INSERT INTO memberships (user_id, workspace_id) VALUES (${u.id}::uuid, ${w.id}::uuid)`,
        () => prisma.$executeRaw`INSERT INTO memberships (workspace_id, role) VALUES (${w.id}::uuid, 'member')`,
        () => prisma.$executeRaw`INSERT INTO memberships (user_id, role) VALUES (${u.id}::uuid, 'member')`,
      ];
      for (const attempt of attempts) {
        expect(sqlState(await caught(attempt))).toBe('23502');
      }
      expect(await prisma.membership.count()).toBe(0);
    });

    it('AC1.16 rejects a second membership for the same user and workspace', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      await prisma.membership.create({ data: { userId: u.id, workspaceId: w.id, role: 'member' } });
      const err = await caught(() =>
        prisma.membership.create({ data: { userId: u.id, workspaceId: w.id, role: 'admin' } }),
      );
      expect(prismaCode(err)).toBe('P2002');
      const left = await prisma.membership.findMany({ where: { userId: u.id, workspaceId: w.id } });
      expect(left.map((m) => m.role)).toEqual(['member']);
    });

    it('AC1.17 lets one user have independent roles in different workspaces', async () => {
      const [u, w1, w2] = [await user('u@x.test'), await workspace('W1'), await workspace('W2')];
      await prisma.membership.create({ data: { userId: u.id, workspaceId: w1.id, role: 'admin' } });
      await prisma.membership.create({ data: { userId: u.id, workspaceId: w2.id, role: 'member' } });
      const rows = await prisma.membership.findMany({ where: { userId: u.id }, orderBy: { role: 'asc' } });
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
        prisma.membership.create({ data: { userId: MISSING_ID, workspaceId: w.id, role: 'member' } }),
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
        prisma.membership.create({ data: { userId: u.id, workspaceId: MISSING_ID, role: 'member' } }),
      );
      expect(prismaCode(err)).toBe('P2003');
    });

    it('AC1.20 deleting a workspace deletes only its memberships', async () => {
      const [u1, u2, w, other] = [await user('u1@x.test'), await user('u2@x.test'), await workspace('W'), await workspace('O')];
      await prisma.membership.createMany({
        data: [
          { userId: u1.id, workspaceId: w.id, role: 'owner' },
          { userId: u2.id, workspaceId: w.id, role: 'member' },
          { userId: u1.id, workspaceId: other.id, role: 'owner' },
          { userId: u2.id, workspaceId: other.id, role: 'admin' },
        ],
      });
      await prisma.workspace.delete({ where: { id: w.id } });
      expect(await prisma.membership.count({ where: { workspaceId: w.id } })).toBe(0);
      expect(await prisma.user.count()).toBe(2);
      expect(await prisma.membership.count({ where: { workspaceId: other.id } })).toBe(2);
    });

    it('AC1.21 deleting a user deletes only their memberships', async () => {
      const [u, keep, w1, w2] = [await user('u@x.test'), await user('k@x.test'), await workspace('W1'), await workspace('W2')];
      await prisma.membership.createMany({
        data: [
          { userId: u.id, workspaceId: w1.id, role: 'admin' },
          { userId: u.id, workspaceId: w2.id, role: 'member' },
          { userId: keep.id, workspaceId: w1.id, role: 'owner' },
          { userId: keep.id, workspaceId: w2.id, role: 'owner' },
        ],
      });
      await prisma.user.delete({ where: { id: u.id } });
      expect(await prisma.membership.count({ where: { userId: u.id } })).toBe(0);
      expect(await prisma.workspace.count()).toBe(2);
      expect(await prisma.membership.count({ where: { userId: keep.id } })).toBe(2);
    });

    it('AC1.22 changes the role in place (same membership id)', async () => {
      const [u, w] = [await user('u@x.test'), await workspace('W')];
      const m = await prisma.membership.create({ data: { userId: u.id, workspaceId: w.id, role: 'member' } });
      const updated = await prisma.membership.update({ where: { id: m.id }, data: { role: 'admin' } });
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
      const t = await prisma.refreshToken.create({ data: { sessionId: s.id, tokenHash: hash('a') } });
      expect(t.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(t.createdAt).toBeInstanceOf(Date);
      expect(t.usedAt).toBeNull();
    });

    it('requires expires_at, user_id and session_id (not-null)', async () => {
      const u = await user('u@x.test');
      const s = await session(u.id);
      const attempts = [
        () => prisma.$executeRaw`INSERT INTO sessions (user_id) VALUES (${u.id}::uuid)`,
        () => prisma.$executeRaw`INSERT INTO sessions (expires_at) VALUES (now())`,
        () => prisma.$executeRaw`INSERT INTO refresh_tokens (session_id) VALUES (${s.id}::uuid)`,
        () => prisma.$executeRaw`INSERT INTO refresh_tokens (token_hash) VALUES (${hash('b')})`,
      ];
      for (const attempt of attempts) {
        expect(sqlState(await caught(attempt))).toBe('23502');
      }
      expect(await prisma.session.count()).toBe(1);
      expect(await prisma.refreshToken.count()).toBe(0);
    });

    it('rejects a session of a missing user (FK)', async () => {
      const err = await caught(() => prisma.session.create({ data: { userId: MISSING_ID, expiresAt: inHour() } }));
      expect(prismaCode(err)).toBe('P2003');
      expect(await prisma.session.count()).toBe(0);
    });

    it('rejects a refresh token of a missing session (FK)', async () => {
      const err = await caught(() =>
        prisma.refreshToken.create({ data: { sessionId: MISSING_ID, tokenHash: hash('a') } }),
      );
      expect(prismaCode(err)).toBe('P2003');
      expect(await prisma.refreshToken.count()).toBe(0);
    });

    it('rejects a duplicate token_hash (unique, P2002), also across sessions', async () => {
      const u = await user('u@x.test');
      const [s1, s2] = [await session(u.id), await session(u.id)];
      await prisma.refreshToken.create({ data: { sessionId: s1.id, tokenHash: hash('a') } });
      const same = await caught(() => prisma.refreshToken.create({ data: { sessionId: s1.id, tokenHash: hash('a') } }));
      expect(prismaCode(same)).toBe('P2002');
      const other = await caught(() => prisma.refreshToken.create({ data: { sessionId: s2.id, tokenHash: hash('a') } }));
      expect(prismaCode(other)).toBe('P2002');
      expect(await prisma.refreshToken.count()).toBe(1);
      // different hashes may coexist in one session (rotation keeps the used ones)
      await prisma.refreshToken.create({ data: { sessionId: s1.id, tokenHash: hash('b') } });
      expect(await prisma.refreshToken.count({ where: { sessionId: s1.id } })).toBe(2);
    });

    it('rejects a token_hash longer than 64 characters', async () => {
      const s = await session((await user('u@x.test')).id);
      const err = await caught(() => prisma.refreshToken.create({ data: { sessionId: s.id, tokenHash: 'a'.repeat(65) } }));
      expect(prismaCode(err)).toBe('P2000');
    });

    it('deleting a user cascades to their sessions and refresh tokens only', async () => {
      const [u, keep] = [await user('u@x.test'), await user('k@x.test')];
      const [s1, s2, ks] = [await session(u.id), await session(u.id), await session(keep.id)];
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
      expect(await prisma.refreshToken.count({ where: { sessionId: { in: [s1.id, s2.id] } } })).toBe(0);
      expect(await prisma.session.count({ where: { userId: keep.id } })).toBe(1);
      expect(await prisma.refreshToken.findMany({ select: { tokenHash: true } })).toEqual([{ tokenHash: hash('d') }]);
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
      expect(await prisma.refreshToken.count({ where: { sessionId: s1.id } })).toBe(0);
      expect(await prisma.refreshToken.count({ where: { sessionId: s2.id } })).toBe(1);
      expect(await prisma.user.count()).toBe(1);
    });

    it('resetDatabase empties sessions and refresh_tokens', async () => {
      const s = await session((await user('u@x.test')).id);
      await prisma.refreshToken.create({ data: { sessionId: s.id, tokenHash: hash('a') } });
      await resetDatabase(prisma);
      expect(await prisma.session.count()).toBe(0);
      expect(await prisma.refreshToken.count()).toBe(0);
    });

    it('stores revokedAt and usedAt in place', async () => {
      const s = await session((await user('u@x.test')).id);
      const t = await prisma.refreshToken.create({ data: { sessionId: s.id, tokenHash: hash('a') } });
      const now = new Date();
      expect((await prisma.session.update({ where: { id: s.id }, data: { revokedAt: now } })).revokedAt).toEqual(now);
      expect((await prisma.refreshToken.update({ where: { id: t.id }, data: { usedAt: now } })).usedAt).toEqual(now);
    });
  });
  describe('companies (CRM-007, I2)', () => {
    const workspace = (name = 'W') => prisma.workspace.create({ data: { name } });

    it('stores name with the ICU collation "und-x-icu" (db:drift cannot see it)', async () => {
      const [col] = await prisma.$queryRaw<{ collation: string; udt: string; nullable: string }[]>`
        SELECT co.collname AS collation, c.udt_name AS udt, c.is_nullable AS nullable
        FROM information_schema.columns c
        JOIN pg_attribute a ON a.attrelid = 'public.companies'::regclass AND a.attname = c.column_name
        JOIN pg_collation co ON co.oid = a.attcollation
        WHERE c.table_name = 'companies' AND c.column_name = 'name'`;
      expect(col).toEqual({ collation: 'und-x-icu', udt: 'text', nullable: 'NO' });
    });

    it('sorts name by ICU rules, not by bytes (byte order would put "Zeta" before "alpha")', async () => {
      const w = await workspace();
      await prisma.company.createMany({
        data: ['Zeta', 'alpha', 'Beta', 'Ärger'].map((name) => ({ workspaceId: w.id, name })),
      });
      const rows = await prisma.$queryRaw<{ name: string }[]>`
        SELECT name FROM companies WHERE workspace_id = ${w.id}::uuid ORDER BY name`;
      expect(rows.map((r) => r.name)).toEqual(['alpha', 'Ärger', 'Beta', 'Zeta']);
    });

    it('makes industry citext, nullable, and compares it case-insensitively', async () => {
      const [col] = await prisma.$queryRaw<{ udt_name: string; is_nullable: string }[]>`
        SELECT udt_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'companies' AND column_name = 'industry'`;
      expect(col).toEqual({ udt_name: 'citext', is_nullable: 'YES' });
      const w = await workspace();
      await prisma.company.create({ data: { workspaceId: w.id, name: 'A', industry: 'Software' } });
      expect(await prisma.company.count({ where: { workspaceId: w.id, industry: 'SOFTWARE' } })).toBe(1);
    });

    it('has exactly the three (workspace_id, sort key, id) indexes, the (workspace_id, id) unique key (CRM-036 FK target) and the primary key', async () => {
      const rows = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'companies'
        ORDER BY indexname`;
      const byName = Object.fromEntries(rows.map((r) => [r.indexname, r.indexdef]));
      expect(Object.keys(byName)).toEqual([
        'companies_pkey',
        'companies_workspace_id_created_at_id_idx',
        'companies_workspace_id_id_key',
        'companies_workspace_id_name_id_idx',
        'companies_workspace_id_updated_at_id_idx',
      ]);
      expect(byName['companies_workspace_id_created_at_id_idx']).toMatch(/\(workspace_id, created_at, id\)$/);
      expect(byName['companies_workspace_id_updated_at_id_idx']).toMatch(/\(workspace_id, updated_at, id\)$/);
      expect(byName['companies_workspace_id_name_id_idx']).toMatch(/\(workspace_id, name, id\)$/);
      expect(byName['companies_workspace_id_id_key']).toMatch(/^CREATE UNIQUE INDEX .* \(workspace_id, id\)$/);
      const plain = Object.entries(byName).filter(([n]) => n.endsWith('_idx'));
      expect(plain.map(([, d]) => d).join('\n')).not.toMatch(/WHERE|UNIQUE/);
    });

    it('has a workspace_id FK with ON DELETE CASCADE', async () => {
      const [fk] = await prisma.$queryRaw<{ delete_rule: string; ref: string }[]>`
        SELECT rc.delete_rule, ccu.table_name AS ref
        FROM information_schema.referential_constraints rc
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.unique_constraint_name
        WHERE rc.constraint_name = 'companies_workspace_id_fkey'`;
      expect(fk).toEqual({ delete_rule: 'CASCADE', ref: 'workspaces' });
      const err = await caught(() => prisma.company.create({ data: { workspaceId: MISSING_ID, name: 'X' } }));
      expect(prismaCode(err)).toBe('P2003');
    });

    it('AC7.14 deleting a workspace removes its companies, deleted ones included, and no one else\'s', async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      await prisma.company.createMany({
        data: [
          { workspaceId: a.id, name: 'live' },
          { workspaceId: a.id, name: 'trashed', deletedAt: new Date() },
          { workspaceId: b.id, name: 'other' },
        ],
      });
      await prisma.workspace.delete({ where: { id: a.id } });
      expect(await prisma.company.count({ where: { workspaceId: a.id } })).toBe(0);
      expect(await prisma.company.count({ where: { workspaceId: b.id } })).toBe(1);
    });

    it('defaults: generated id, timestamps, null optional columns and deletedAt; name is required', async () => {
      const w = await workspace();
      const c = await prisma.company.create({ data: { workspaceId: w.id, name: 'Acme' } });
      expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(c).toMatchObject({ website: null, industry: null, phone: null, notes: null, deletedAt: null });
      expect(c.createdAt).toBeInstanceOf(Date);
      const err = await caught(
        () => prisma.$executeRaw`INSERT INTO companies (workspace_id, name) VALUES (${w.id}::uuid, NULL)`,
      );
      expect(sqlState(err)).toBe('23502');
    });

    it('resetDatabase empties companies', async () => {
      const w = await workspace();
      await prisma.company.create({ data: { workspaceId: w.id, name: 'Acme' } });
      await resetDatabase(prisma);
      expect(await prisma.company.count()).toBe(0);
    });
  });

  describe('contacts (CRM-036, I2)', () => {
    const workspace = (name = 'W') => prisma.workspace.create({ data: { name } });
    const company = (workspaceId: string, name = 'Acme') => prisma.company.create({ data: { workspaceId, name } });

    it('stores first_name, last_name and email with the ICU collation "und-x-icu" (db:drift cannot see it)', async () => {
      const cols = await prisma.$queryRaw<{ column: string; collation: string; udt: string; nullable: string }[]>`
        SELECT a.attname AS "column", co.collname AS collation, c.udt_name AS udt, c.is_nullable AS nullable
        FROM pg_attribute a
        JOIN pg_collation co ON co.oid = a.attcollation
        JOIN information_schema.columns c ON c.table_name = 'contacts' AND c.column_name = a.attname
        WHERE a.attrelid = 'public.contacts'::regclass AND a.attname IN ('first_name', 'last_name', 'email')
        ORDER BY a.attname`;
      expect(cols).toEqual([
        { column: 'email', collation: 'und-x-icu', udt: 'citext', nullable: 'YES' },
        { column: 'first_name', collation: 'und-x-icu', udt: 'text', nullable: 'NO' },
        { column: 'last_name', collation: 'und-x-icu', udt: 'text', nullable: 'YES' },
      ]);
    });

    it('sorts first_name and last_name by ICU rules, not by bytes', async () => {
      const w = await workspace();
      await prisma.contact.createMany({
        data: ['Zeta', 'alpha', 'Beta', 'Ärger'].map((firstName) => ({ workspaceId: w.id, firstName, lastName: firstName })),
      });
      for (const column of ['first_name', 'last_name']) {
        const rows = await prisma.$queryRawUnsafe<{ v: string }[]>(
          `SELECT ${column} AS v FROM contacts WHERE workspace_id = $1::uuid ORDER BY ${column}`,
          w.id,
        );
        expect(rows.map((r) => r.v)).toEqual(['alpha', 'Ärger', 'Beta', 'Zeta']);
      }
    });

    it('has the primary key, the active-email unique index and the six (workspace_id, ...) indexes, nothing else', async () => {
      const rows = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'contacts'
        ORDER BY indexname`;
      const byName = Object.fromEntries(rows.map((r) => [r.indexname, r.indexdef]));
      expect(Object.keys(byName)).toEqual([
        'contacts_pkey',
        'contacts_workspace_id_company_id_idx',
        'contacts_workspace_id_created_at_id_idx',
        'contacts_workspace_id_email_active_key',
        'contacts_workspace_id_email_id_idx',
        'contacts_workspace_id_first_name_id_idx',
        'contacts_workspace_id_last_name_id_idx',
        'contacts_workspace_id_updated_at_id_idx',
      ]);
      expect(byName['contacts_workspace_id_company_id_idx']).toMatch(/\(workspace_id, company_id\)$/);
      expect(byName['contacts_workspace_id_created_at_id_idx']).toMatch(/\(workspace_id, created_at, id\)$/);
      expect(byName['contacts_workspace_id_updated_at_id_idx']).toMatch(/\(workspace_id, updated_at, id\)$/);
      expect(byName['contacts_workspace_id_first_name_id_idx']).toMatch(/\(workspace_id, first_name, id\)$/);
      expect(byName['contacts_workspace_id_last_name_id_idx']).toMatch(/\(workspace_id, last_name, id\)$/);
      expect(byName['contacts_workspace_id_email_id_idx']).toMatch(/\(workspace_id, email, id\)$/);
      const plain = Object.entries(byName).filter(([n]) => n !== 'contacts_pkey' && !n.endsWith('_active_key'));
      expect(plain.map(([, d]) => d).join('\n')).not.toMatch(/WHERE|UNIQUE/);
    });

    it('makes the email unique index UNIQUE and partial: WHERE (deleted_at IS NULL) (db:drift sees it, this pins it)', async () => {
      const [idx] = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes WHERE indexname = 'contacts_workspace_id_email_active_key'`;
      expect(idx?.indexdef).toMatch(/^CREATE UNIQUE INDEX /);
      expect(idx?.indexdef).toMatch(/\(workspace_id, email\) WHERE \(deleted_at IS NULL\)$/);
    });

    it('has a workspace_id FK with ON DELETE CASCADE', async () => {
      const [fk] = await prisma.$queryRaw<{ delete_rule: string; ref: string }[]>`
        SELECT rc.delete_rule, ccu.table_name AS ref
        FROM information_schema.referential_constraints rc
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.unique_constraint_name
        WHERE rc.constraint_name = 'contacts_workspace_id_fkey'`;
      expect(fk).toEqual({ delete_rule: 'CASCADE', ref: 'workspaces' });
      const err = await caught(() => prisma.contact.create({ data: { workspaceId: MISSING_ID, firstName: 'X' } }));
      expect(prismaCode(err)).toBe('P2003');
    });

    it('has the composite FK (workspace_id, company_id) -> companies(workspace_id, id), ON DELETE/UPDATE NO ACTION', async () => {
      const [fk] = await prisma.$queryRaw<
        { confdeltype: string; confupdtype: string; confmatchtype: string; cols: string[]; refcols: string[]; ref: string; refidx: string }[]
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
      expect(uq?.indexdef).toMatch(/^CREATE UNIQUE INDEX .* \(workspace_id, id\)$/);
    });

    it('rejects a company of another workspace (23503), on create and on update; accepts the same workspace', async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      const [ca, cb] = [await company(a.id), await company(b.id)];
      const ok = await prisma.contact.create({ data: { workspaceId: a.id, firstName: 'Ok', companyId: ca.id } });
      expect(ok.companyId).toBe(ca.id);
      const create = await caught(() =>
        prisma.$executeRaw`INSERT INTO contacts (workspace_id, first_name, company_id) VALUES (${a.id}::uuid, 'X', ${cb.id}::uuid)`,
      );
      expect(sqlState(create)).toBe('23503');
      const update = await caught(
        () => prisma.$executeRaw`UPDATE contacts SET company_id = ${cb.id}::uuid WHERE id = ${ok.id}::uuid`,
      );
      expect(sqlState(update)).toBe('23503');
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: ok.id } })).companyId).toBe(ca.id);
    });

    it('allows company_id NULL (MATCH SIMPLE) and a soft-deleted company (the row still exists)', async () => {
      const w = await workspace();
      const c = await company(w.id);
      const none = await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'None' } });
      expect(none.companyId).toBeNull();
      await prisma.company.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      const linked = await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'Linked', companyId: c.id } });
      expect(linked.companyId).toBe(c.id);
    });

    it('refuses to hard-delete a referenced company (NO ACTION, 23503) and leaves the contact untouched', async () => {
      const w = await workspace();
      const c = await company(w.id);
      const contact = await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'A', companyId: c.id } });
      const err = await caught(() => prisma.company.delete({ where: { id: c.id } }));
      expect(prismaCode(err)).toBe('P2003');
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).companyId).toBe(c.id);
      expect(await prisma.company.count({ where: { id: c.id } })).toBe(1);
    });

    it('makes email unique among ACTIVE contacts of one workspace, case-insensitively (23505)', async () => {
      const [a, b] = [await workspace('A'), await workspace('B')];
      const first = await prisma.contact.create({ data: { workspaceId: a.id, firstName: 'One', email: 'dup@x.test' } });
      const err = await caught(() => prisma.contact.create({ data: { workspaceId: a.id, firstName: 'Two', email: 'DUP@X.test' } }));
      expect(prismaCode(err)).toBe('P2002');
      const cause = (err as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }).meta
        ?.driverAdapterError?.cause;
      expect(cause?.originalCode).toBe('23505');
      expect(cause?.constraint?.index).toBe('contacts_workspace_id_email_active_key');
      // Another workspace, NULL emails, and a deleted duplicate are all fine.
      await prisma.contact.create({ data: { workspaceId: b.id, firstName: 'Other', email: 'dup@x.test' } });
      await prisma.contact.createMany({ data: [1, 2].map((n) => ({ workspaceId: a.id, firstName: `N${n}` })) });
      await prisma.contact.update({ where: { id: first.id }, data: { deletedAt: new Date() } });
      await prisma.contact.create({ data: { workspaceId: a.id, firstName: 'Three', email: 'dup@x.test' } });
      await prisma.contact.create({ data: { workspaceId: a.id, firstName: 'Gone', email: 'dup@x.test', deletedAt: new Date() } });
      expect(await prisma.contact.count({ where: { workspaceId: a.id, email: 'dup@x.test' } })).toBe(3);
    });

    it('refuses to restore a deleted contact whose email is taken by an active one (23505)', async () => {
      const w = await workspace();
      const gone = await prisma.contact.create({
        data: { workspaceId: w.id, firstName: 'Gone', email: 'e@x.test', deletedAt: new Date() },
      });
      await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'Live', email: 'e@x.test' } });
      const err = await caught(() => prisma.contact.update({ where: { id: gone.id }, data: { deletedAt: null } }));
      expect(prismaCode(err)).toBe('P2002');
    });

    it('AC7.18 deleting a workspace removes its contacts, deleted ones included, and no one else\'s', async () => {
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
      expect(await prisma.contact.count({ where: { workspaceId: a.id } })).toBe(0);
      expect(await prisma.company.count({ where: { workspaceId: a.id } })).toBe(0);
      expect(await prisma.contact.count({ where: { workspaceId: b.id } })).toBe(1);
    });

    it('defaults: generated id, timestamps, null optional columns and deletedAt; first_name is required', async () => {
      const w = await workspace();
      const c = await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'Olena' } });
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
        () => prisma.$executeRaw`INSERT INTO contacts (workspace_id, first_name) VALUES (${w.id}::uuid, NULL)`,
      );
      expect(sqlState(err)).toBe('23502');
    });

    it('resetDatabase empties contacts (and companies they reference)', async () => {
      const w = await workspace();
      const c = await company(w.id);
      await prisma.contact.create({ data: { workspaceId: w.id, firstName: 'A', companyId: c.id } });
      await resetDatabase(prisma);
      expect(await prisma.contact.count()).toBe(0);
      expect(await prisma.company.count()).toBe(0);
    });
  });
});
