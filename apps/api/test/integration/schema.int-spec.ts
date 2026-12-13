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
});
