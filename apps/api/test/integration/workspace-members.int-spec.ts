import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env.schema.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { WorkspaceContext, WorkspaceRole } from '../../src/workspaces/workspace-context.js';
import { MembersService } from '../../src/workspaces/members.service.js';
import { WorkspacesService } from '../../src/workspaces/workspaces.service.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';

const LIMIT = 3;
const ROLES: WorkspaceRole[] = ['owner', 'admin', 'member'];

/**
 * MembersService against PostgreSQL (CRM-032 design 6): the full role matrix of 4.1, the "at least one owner"
 * invariant, MAX_OWNED_WORKSPACES on promotion, and the races AC2.11, AC2.12, AC4.4, AC4.5.
 */
describe('MembersService against PostgreSQL (CRM-032)', () => {
  let prisma: PrismaService;
  let members: MembersService;
  let workspaces: WorkspacesService;
  let seq = 0;

  beforeAll(() => {
    prisma = createTestPrisma();
    const config = new ConfigService<Env, true>({ MAX_OWNED_WORKSPACES: LIMIT });
    members = new MembersService(prisma, config);
    workspaces = new WorkspacesService(prisma, config);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const newUser = async () => (await prisma.user.create({ data: { email: `u${++seq}@acme.test` } })).id;
  /** A workspace with one member per entry; returns the workspace id and the user ids in the same order. */
  const makeWorkspace = async (roles: WorkspaceRole[]) => {
    const userIds: string[] = [];
    for (let i = 0; i < roles.length; i++) userIds.push(await newUser());
    const ws = await prisma.workspace.create({
      data: {
        name: `W${++seq}`,
        memberships: { create: roles.map((role, i) => ({ userId: userIds[i]!, role })) },
      },
    });
    return { id: ws.id, users: userIds };
  };
  const ctx = (workspaceId: string, role: WorkspaceRole): WorkspaceContext => ({ workspaceId, role, userId: '00000000-0000-4000-8000-0000000000aa' });
  const roleOf = async (workspaceId: string, userId: string) =>
    (await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } }))?.role ?? null;
  const owners = (workspaceId: string) => prisma.membership.count({ where: { workspaceId, role: 'owner' } });
  const owned = (userId: string) => prisma.membership.count({ where: { userId, role: 'owner' } });
  const snapshot = (workspaceId: string) =>
    prisma.membership.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
  const outcome = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return 'ok';
    } catch (err) {
      if (err instanceof ForbiddenException) return 403;
      if (err instanceof ConflictException) return 409;
      if (err instanceof NotFoundException) return (err.getResponse() as { message: string }).message;
      throw err; // anything else (a DB error, a "drift" Error) is a failure of the test
    }
  };

  describe('role matrix, design 4.1 (caller x target x other/self)', () => {
    // A workspace with a second owner, so the "last owner" rule never interferes with the matrix.
    describe.each(ROLES)('caller is %s', (callerRole) => {
      describe.each(ROLES)('remove: target is %s (someone else)', (targetRole) => {
        it('matches the matrix and changes nothing when denied', async () => {
          const w = await makeWorkspace(['owner', callerRole, targetRole]);
          const [, caller, target] = w.users as [string, string, string];
          const before = await snapshot(w.id);
          const expected = callerRole === 'owner' || (callerRole === 'admin' && targetRole === 'member') ? 'ok' : 403;
          expect(await outcome(() => members.remove(ctx(w.id, callerRole), caller, target))).toBe(expected);
          if (expected === 'ok') expect(await roleOf(w.id, target)).toBeNull();
          else expect(await snapshot(w.id)).toEqual(before);
        });
      });

      it('remove: target is the caller (leave) is always allowed while another owner remains', async () => {
        const w = await makeWorkspace(['owner', callerRole]);
        const caller = w.users[1]!;
        expect(await outcome(() => members.remove(ctx(w.id, callerRole), caller, 'me'))).toBe('ok');
        expect(await roleOf(w.id, caller)).toBeNull();
      });

      it('remove: leaving by own uuid equals `me`', async () => {
        const w = await makeWorkspace(['owner', callerRole]);
        const caller = w.users[1]!;
        expect(await outcome(() => members.remove(ctx(w.id, callerRole), caller, caller))).toBe('ok');
      });

      describe.each(ROLES)('updateRole: target is %s (someone else), new role is any', (targetRole) => {
        it.each(ROLES)('-> %s matches the matrix and changes nothing when denied', async (newRole) => {
          const w = await makeWorkspace(['owner', callerRole, targetRole]);
          const [, caller, target] = w.users as [string, string, string];
          const before = await snapshot(w.id);
          const expected = callerRole === 'owner' ? 'ok' : 403;
          expect(await outcome(() => members.updateRole(ctx(w.id, callerRole), caller, target, newRole))).toBe(expected);
          if (expected === 'ok') expect(await roleOf(w.id, target)).toBe(newRole);
          else expect(await snapshot(w.id)).toEqual(before);
        });
      });

      it.each(ROLES)('updateRole: the caller changes own role to %s', async (newRole) => {
        const w = await makeWorkspace(['owner', callerRole]);
        const caller = w.users[1]!;
        const expected = callerRole === 'owner' ? 'ok' : 403;
        expect(await outcome(() => members.updateRole(ctx(w.id, callerRole), caller, 'me', newRole))).toBe(expected);
        expect(await roleOf(w.id, caller)).toBe(expected === 'ok' ? newRole : callerRole);
      });
    });
  });

  describe('M2 rights come before the invariant: a non-owner touching the only owner is a 403, not a 409', () => {
    it.each(['admin', 'member'] as const)('%s removing or demoting the only owner: 403, rows unchanged', async (callerRole) => {
      const w = await makeWorkspace(['owner', callerRole]);
      const [owner, caller] = w.users as [string, string];
      const before = await snapshot(w.id);
      expect(await outcome(() => members.remove(ctx(w.id, callerRole), caller, owner))).toBe(403);
      // a stale ctx: the caller was an owner at the guard, is `callerRole` in the database
      expect(await outcome(() => members.updateRole(ctx(w.id, 'owner'), caller, owner, 'member'))).toBe(403);
      expect(await snapshot(w.id)).toEqual(before);
    });
  });

  describe('invariant: at least one owner', () => {
    it.each(['admin', 'member'] as const)('AC2.5 the only owner cannot demote self to %s: 409, row unchanged', async (newRole) => {
      const w = await makeWorkspace(['owner', 'member']);
      const before = await snapshot(w.id);
      expect(await outcome(() => members.updateRole(ctx(w.id, 'owner'), w.users[0]!, 'me', newRole))).toBe(409);
      expect(await snapshot(w.id)).toEqual(before);
    });

    it('AC4.3 the only owner cannot leave (me and own uuid): 409, membership stays', async () => {
      const w = await makeWorkspace(['owner', 'admin', 'member']);
      for (const target of ['me', w.users[0]!]) {
        expect(await outcome(() => members.remove(ctx(w.id, 'owner'), w.users[0]!, target))).toBe(409);
      }
      expect(await owners(w.id)).toBe(1);
    });

    it('AC4.3 also for a personal workspace made by the service', async () => {
      const userId = await newUser();
      const view = await workspaces.create(userId, 'Personal');
      expect(await outcome(() => members.remove(ctx(view.id, 'owner'), userId, 'me'))).toBe(409);
    });

    it('AC2.7 setting the current role is idempotent, owner -> owner included, even at the limit', async () => {
      const w = await makeWorkspace(['owner', 'owner']);
      const [o1, o2] = w.users as [string, string];
      for (let i = 0; i < LIMIT - 1; i++) {
        const other = await prisma.workspace.create({ data: { name: `lim${++seq}`, memberships: { create: { userId: o2, role: 'owner' } } } });
        expect(other.id).toBeTruthy();
      }
      expect(await owned(o2)).toBe(LIMIT);
      for (let i = 0; i < 2; i++) {
        await expect(members.updateRole(ctx(w.id, 'owner'), o1, o2, 'owner')).resolves.toMatchObject({ userId: o2, role: 'owner' });
      }
      await expect(members.updateRole(ctx(w.id, 'owner'), o1, 'me', 'owner')).resolves.toMatchObject({ userId: o1, role: 'owner' });
    });

    it('AC2.3 an owner demotes another owner; AC3.1 an owner removes another owner', async () => {
      const w = await makeWorkspace(['owner', 'owner', 'owner']);
      expect(await outcome(() => members.updateRole(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!, 'member'))).toBe('ok');
      expect(await outcome(() => members.remove(ctx(w.id, 'owner'), w.users[0]!, w.users[2]!))).toBe('ok');
      expect(await owners(w.id)).toBe(1);
    });
  });

  describe('AC2.6 MAX_OWNED_WORKSPACES on promotion', () => {
    const ownN = async (userId: string, n: number) => {
      for (let i = 0; i < n; i++) {
        await prisma.workspace.create({ data: { name: `own${++seq}`, memberships: { create: { userId, role: 'owner' } } } });
      }
    };

    it('promoting a user who already owns the limit is a 409 naming the limit; nothing changes', async () => {
      const w = await makeWorkspace(['owner', 'member']);
      await ownN(w.users[1]!, LIMIT);
      const before = await snapshot(w.id);
      await expect(members.updateRole(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!, 'owner')).rejects.toThrow(
        new ConflictException(`The user already owns the maximum number of workspaces (${LIMIT})`),
      );
      expect(await snapshot(w.id)).toEqual(before);
    });

    it('at limit - 1 the promotion succeeds and the user owns exactly the limit', async () => {
      const w = await makeWorkspace(['owner', 'member']);
      await ownN(w.users[1]!, LIMIT - 1);
      await expect(members.updateRole(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!, 'owner')).resolves.toMatchObject({ role: 'owner' });
      expect(await owned(w.users[1]!)).toBe(LIMIT);
    });

    it('admin/member memberships elsewhere do not count', async () => {
      const w = await makeWorkspace(['owner', 'member']);
      for (let i = 0; i < 5; i++) {
        const other = await makeWorkspace(['owner']);
        await prisma.membership.create({ data: { workspaceId: other.id, userId: w.users[1]!, role: i % 2 ? 'admin' : 'member' } });
      }
      await expect(members.updateRole(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!, 'owner')).resolves.toMatchObject({ role: 'owner' });
    });
  });

  describe('lock key and ids', () => {
    it('an upper-case target uuid reaches the same row and the same lock key as the lower-case one', async () => {
      const w = await makeWorkspace(['owner', 'member']);
      const view = await members.updateRole(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!.toUpperCase(), 'admin');
      expect(view).toMatchObject({ userId: w.users[1], role: 'admin' });
    });

    it('AC2.10 / AC3.4 a user who is not a member (even a member of another workspace) is "Member not found"', async () => {
      const w = await makeWorkspace(['owner']);
      const other = await makeWorkspace(['owner']);
      const before = await snapshot(other.id);
      for (const target of [other.users[0]!, '00000000-0000-4000-8000-000000000000']) {
        expect(await outcome(() => members.updateRole(ctx(w.id, 'owner'), w.users[0]!, target, 'admin'))).toBe('Member not found');
        expect(await outcome(() => members.remove(ctx(w.id, 'owner'), w.users[0]!, target))).toBe('Member not found');
      }
      expect(await snapshot(other.id)).toEqual(before);
    });

    it('AC3.4 removing the same member twice: 204 then 404', async () => {
      const w = await makeWorkspace(['owner', 'member']);
      await members.remove(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!);
      expect(await outcome(() => members.remove(ctx(w.id, 'owner'), w.users[0]!, w.users[1]!))).toBe('Member not found');
    });
  });

  describe('AC4.5 the caller vanished between the guard and the operation', () => {
    it('remove and updateRole answer 404 Workspace not found and change nothing', async () => {
      const w = await makeWorkspace(['owner', 'owner', 'member']);
      const [o1, , m] = w.users as [string, string, string];
      await prisma.membership.deleteMany({ where: { workspaceId: w.id, userId: o1 } }); // stale ctx still says owner
      const before = await snapshot(w.id);
      expect(await outcome(() => members.remove(ctx(w.id, 'owner'), o1, m))).toBe('Workspace not found');
      expect(await outcome(() => members.updateRole(ctx(w.id, 'owner'), o1, m, 'admin'))).toBe('Workspace not found');
      expect(await outcome(() => members.remove(ctx(w.id, 'owner'), o1, 'me'))).toBe('Workspace not found');
      expect(await snapshot(w.id)).toEqual(before);
    });

    it('a caller whose role was lowered after the guard is judged by the real role (403)', async () => {
      const w = await makeWorkspace(['owner', 'admin', 'owner']);
      const [, admin, o2] = w.users as [string, string, string];
      expect(await outcome(() => members.remove(ctx(w.id, 'owner'), admin, o2))).toBe(403);
      expect(await outcome(() => members.updateRole(ctx(w.id, 'owner'), admin, o2, 'member'))).toBe(403);
    });
  });

  describe('races (Promise.allSettled, repeated, no sleeps)', () => {
    const REPEAT = 10;
    const settle = async (calls: (() => Promise<unknown>)[]) => Promise.all(calls.map((c) => outcome(c)));
    const count = (results: unknown[], what: unknown) => results.filter((r) => r === what).length;

    it(`AC2.11 two owners demote each other at once, x${REPEAT}: exactly one wins, an owner remains`, async () => {
      for (let i = 0; i < REPEAT; i++) {
        const w = await makeWorkspace(['owner', 'owner']);
        const [o1, o2] = w.users as [string, string];
        const results = await settle([
          () => members.updateRole(ctx(w.id, 'owner'), o1, o2, 'member'),
          () => members.updateRole(ctx(w.id, 'owner'), o2, o1, 'member'),
        ]);
        expect(count(results, 'ok')).toBe(1);
        expect([403, 409, 'Workspace not found', 'Member not found']).toContain(results.find((r) => r !== 'ok'));
        expect(await owners(w.id)).toBe(1);
      }
    });

    it(`AC4.4 two owners leave at once, x${REPEAT}: one 204, one 409, one owner left`, async () => {
      for (let i = 0; i < REPEAT; i++) {
        const w = await makeWorkspace(['owner', 'owner']);
        const [o1, o2] = w.users as [string, string];
        const results = await settle([
          () => members.remove(ctx(w.id, 'owner'), o1, 'me'),
          () => members.remove(ctx(w.id, 'owner'), o2, 'me'),
        ]);
        expect(count(results, 'ok')).toBe(1);
        expect(count(results, 409)).toBe(1);
        expect(await owners(w.id)).toBe(1);
      }
    });

    it(`AC4.4 one owner leaves while the other demotes self, x${REPEAT}: one succeeds, one owner left`, async () => {
      for (let i = 0; i < REPEAT; i++) {
        const w = await makeWorkspace(['owner', 'owner']);
        const [o1, o2] = w.users as [string, string];
        const results = await settle([
          () => members.remove(ctx(w.id, 'owner'), o1, 'me'),
          () => members.updateRole(ctx(w.id, 'owner'), o2, 'me', 'admin'),
        ]);
        expect(count(results, 'ok')).toBe(1);
        expect(count(results, 409)).toBe(1);
        expect(await owners(w.id)).toBe(1);
      }
    });

    it(`AC4.4 two owners remove each other at once, x${REPEAT}: one succeeds, the other is a 404/403/409, one owner left`, async () => {
      for (let i = 0; i < REPEAT; i++) {
        const w = await makeWorkspace(['owner', 'owner']);
        const [o1, o2] = w.users as [string, string];
        const results = await settle([
          () => members.remove(ctx(w.id, 'owner'), o1, o2),
          () => members.remove(ctx(w.id, 'owner'), o2, o1),
        ]);
        expect(count(results, 'ok')).toBe(1);
        expect(await owners(w.id)).toBe(1);
      }
    });

    it(`AC2.12 promotions in two workspaces and a create at limit - 1, x${REPEAT}: exactly one wins, no deadlock`, async () => {
      for (let i = 0; i < REPEAT; i++) {
        const t = await newUser();
        for (let k = 0; k < LIMIT - 1; k++) {
          await prisma.workspace.create({ data: { name: `t${++seq}`, memberships: { create: { userId: t, role: 'owner' } } } });
        }
        const w1 = await makeWorkspace(['owner']);
        const w2 = await makeWorkspace(['owner']);
        await prisma.membership.createMany({
          data: [
            { workspaceId: w1.id, userId: t, role: 'member' },
            { workspaceId: w2.id, userId: t, role: 'admin' },
          ],
        });
        const results = await settle([
          () => members.updateRole(ctx(w1.id, 'owner'), w1.users[0]!, t, 'owner'),
          () => members.updateRole(ctx(w2.id, 'owner'), w2.users[0]!, t, 'owner'),
          () => workspaces.create(t, 'race'),
        ]);
        expect(count(results, 'ok')).toBe(1);
        expect(count(results, 409)).toBe(2);
        expect(await owned(t)).toBe(LIMIT);
      }
    });
  });
});
