import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env.schema.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { WorkspacesService } from '../../src/workspaces/workspaces.service.js';
import { createTestPrisma, dropFailureTriggers, installFailureTrigger, resetDatabase } from '../support/db.js';

describe('WorkspacesService.create against PostgreSQL (CRM-006)', () => {
  let prisma: PrismaService;
  let service: WorkspacesService;

  beforeAll(() => {
    prisma = createTestPrisma();
    service = new WorkspacesService(prisma, new ConfigService<Env, true>({ MAX_OWNED_WORKSPACES: 20 }));
  });
  afterAll(async () => {
    await prisma.onModuleDestroy();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });
  afterEach(async () => {
    await dropFailureTriggers(prisma);
  });

  const newUser = async (email = 'u@acme.test') => (await prisma.user.create({ data: { email } })).id;
  const own = async (userId: string, count: number) => {
    for (let i = 0; i < count; i++) {
      await prisma.workspace.create({ data: { name: `W${i}`, memberships: { create: { userId, role: 'owner' } } } });
    }
  };
  const owned = (userId: string) => prisma.membership.count({ where: { userId, role: 'owner' } });
  const counts = async () => [await prisma.workspace.count(), await prisma.membership.count()];

  it('AC2.1 creates the workspace and the owner membership together', async () => {
    const userId = await newUser();
    const view = await service.create(userId, 'Acme');
    expect(view).toMatchObject({ name: 'Acme', role: 'owner' });
    const membership = await prisma.membership.findFirstOrThrow({ where: { workspaceId: view.id } });
    expect(membership).toMatchObject({ userId, role: 'owner' });
    expect(await counts()).toEqual([1, 1]);
  });

  it('AC2.11 the 20th workspace is created, the 21st is a 409 and creates nothing', async () => {
    const userId = await newUser();
    await own(userId, 19);
    await service.create(userId, 'twentieth');
    const before = await counts();
    await expect(service.create(userId, 'twenty-first')).rejects.toBeInstanceOf(ConflictException);
    expect(await counts()).toEqual(before);
    expect(await owned(userId)).toBe(20);
  });

  it.each([5, 10])('AC2.15 %i parallel creates at 18 owned: exactly 2 succeed, 3+ are rejected, total 20', async (parallel) => {
    const userId = await newUser();
    await own(userId, 18);
    const results = await Promise.allSettled(Array.from({ length: parallel }, (_, i) => service.create(userId, `race-${i}`)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(parallel - 2);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(ConflictException);
    expect(await owned(userId)).toBe(20);
  });

  it('AC2.14 the limit of one user does not block another', async () => {
    const a = await newUser('a@acme.test');
    const b = await newUser('b@acme.test');
    await own(a, 20);
    await expect(service.create(a, 'x')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.create(b, 'x')).resolves.toMatchObject({ role: 'owner' });
  });

  it('AC2.13 admin/member memberships do not count towards the limit', async () => {
    const userId = await newUser();
    await own(userId, 1);
    for (let i = 0; i < 25; i++) {
      await prisma.workspace.create({ data: { name: `X${i}`, memberships: { create: { userId, role: i % 2 ? 'admin' : 'member' } } } });
    }
    await expect(service.create(userId, 'new')).resolves.toMatchObject({ role: 'owner' });
  });

  it.each(['memberships', 'workspaces'] as const)(
    'AC2.10 a failing insert into %s leaves no rows (atomic) and the next create succeeds',
    async (table) => {
      const userId = await newUser();
      await installFailureTrigger(prisma, table);
      const before = await counts();
      await expect(service.create(userId, 'x')).rejects.toThrow();
      expect(await counts()).toEqual(before);
      await dropFailureTriggers(prisma);
      await expect(service.create(userId, 'x')).resolves.toMatchObject({ role: 'owner' });
      expect(await counts()).toEqual([before[0]! + 1, before[1]! + 1]);
    },
  );

  it('the SQL treats the name as data (AC2.6)', async () => {
    const userId = await newUser();
    const view = await service.create(userId, "'; DROP TABLE workspaces;--");
    expect(view.name).toBe("'; DROP TABLE workspaces;--");
    expect(await prisma.workspace.count()).toBe(1);
  });
});
