import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DEFAULT_PIPELINE, stageArrays } from '../pipelines/default-pipeline.js';
import { WorkspacesService } from './workspaces.service.js';

const USER = 'f1f1f1f1-1111-4111-8111-111111111111';
const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const created = new Date('2026-12-13T20:05:00.000Z');

function setup(limit = 20) {
  const prisma = {
    membership: { findMany: vi.fn() },
    workspace: { findUnique: vi.fn(), update: vi.fn() },
    $executeRaw: vi.fn().mockReturnValue('lock'),
    $queryRaw: vi.fn().mockReturnValue('insert'),
    $transaction: vi.fn(async (ops: Promise<unknown>[], _options?: unknown) => Promise.all(ops)),
  };
  const config = { get: vi.fn().mockReturnValue(limit) };
  const service = new WorkspacesService(prisma as unknown as PrismaService, config as unknown as ConfigService<Env, true>);
  return { service, prisma, config };
}

describe('WorkspacesService', () => {
  it('AC1.2 list maps memberships to views, in query order, with the role of each membership', async () => {
    const { service, prisma } = setup();
    prisma.membership.findMany.mockResolvedValue([
      { role: 'owner', workspace: { id: 'a', name: 'A', createdAt: created } },
      { role: 'member', workspace: { id: 'b', name: 'B', createdAt: created } },
    ]);
    await expect(service.list(USER)).resolves.toEqual({
      items: [
        { id: 'a', name: 'A', role: 'owner', createdAt: created.toISOString() },
        { id: 'b', name: 'B', role: 'member', createdAt: created.toISOString() },
      ],
    });
    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    );
  });

  it('AC2.1 create returns the inserted row as an owner view', async () => {
    const { service, prisma } = setup();
    prisma.$transaction.mockResolvedValue([1, 1, [{ id: WS, name: 'Acme', createdAt: created }]]);
    await expect(service.create(USER, 'Acme')).resolves.toEqual({
      id: WS,
      name: 'Acme',
      role: 'owner',
      createdAt: created.toISOString(),
    });
    // batch [auditActor, lock, statement] at READ COMMITTED (design 5.2, spike S1; CRM-046)
    const [batch, options] = prisma.$transaction.mock.calls[0]!;
    expect(batch).toHaveLength(3);
    expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  });

  it('AC10.1 U7 the create statement also inserts the default pipeline and its stages from the template', async () => {
    const { service, prisma } = setup();
    prisma.$transaction.mockResolvedValue([1, 1, [{ id: WS, name: 'Acme', createdAt: created }]]);
    await service.create(USER, 'Acme');
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as [string[], ...unknown[]];
    const sql = strings.join('?');
    expect(sql).toMatch(/INSERT INTO pipelines/);
    expect(sql).toMatch(/INSERT INTO stages/);
    expect(sql).toMatch(/unnest\(\?::text\[\], \?::stage_type\[\]\) WITH ORDINALITY/);
    const { names, types } = stageArrays(DEFAULT_PIPELINE.stages);
    expect(values).toContainEqual(names);
    expect(values).toContainEqual(types);
    expect(values).toContain(DEFAULT_PIPELINE.name);
  });

  it('AC2.11 an empty result means the limit is reached: 409 naming the configured limit', async () => {
    const { service, prisma } = setup(3);
    prisma.$transaction.mockResolvedValue([1, 1, []]);
    const err = await service.create(USER, 'Acme').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toBe('Workspace limit reached: you can own at most 3 workspaces');
  });

  it('AC2.12 the limit is read from the config on every call', async () => {
    const { service, prisma, config } = setup();
    prisma.$transaction.mockResolvedValue([1, 1, []]);
    config.get.mockReturnValueOnce(2).mockReturnValueOnce(5);
    await expect(service.create(USER, 'x')).rejects.toThrow('at most 2');
    await expect(service.create(USER, 'x')).rejects.toThrow('at most 5');
  });

  it('AC2.10 a database failure is not swallowed (becomes a 500)', async () => {
    const { service, prisma } = setup();
    prisma.$transaction.mockRejectedValue(new Error('boom'));
    await expect(service.create(USER, 'x')).rejects.toThrow('boom');
  });

  it('AC3.1 get returns the row with the role from the context', async () => {
    const { service, prisma } = setup();
    prisma.workspace.findUnique.mockResolvedValue({ id: WS, name: 'W', createdAt: created });
    await expect(service.get({ workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' })).resolves.toEqual({
      id: WS,
      name: 'W',
      role: 'admin',
      createdAt: created.toISOString(),
    });
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: WS } }));
  });

  it('get: a workspace that vanished after the guard is a 404', async () => {
    const { service, prisma } = setup();
    prisma.workspace.findUnique.mockResolvedValue(null);
    await expect(service.get({ workspaceId: WS, role: 'owner', userId: '00000000-0000-4000-8000-0000000000aa' })).rejects.toEqual(new NotFoundException('Workspace not found'));
  });

  it('AC4.1 rename updates only the name of ctx.workspaceId', async () => {
    const { service, prisma } = setup();
    prisma.workspace.update.mockResolvedValue({ id: WS, name: 'New', createdAt: created });
    await expect(service.rename({ workspaceId: WS, role: 'owner', userId: '00000000-0000-4000-8000-0000000000aa' }, 'New')).resolves.toMatchObject({ name: 'New', role: 'owner' });
    expect(prisma.workspace.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: WS }, data: { name: 'New' } }));
  });

  it('rename: P2025 is a 404, other errors pass through', async () => {
    const { service, prisma } = setup();
    prisma.workspace.update.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('gone', { code: 'P2025', clientVersion: 'x' }));
    await expect(service.rename({ workspaceId: WS, role: 'owner', userId: '00000000-0000-4000-8000-0000000000aa' }, 'N')).rejects.toBeInstanceOf(NotFoundException);
    prisma.workspace.update.mockRejectedValueOnce(new Error('boom'));
    await expect(service.rename({ workspaceId: WS, role: 'owner', userId: '00000000-0000-4000-8000-0000000000aa' }, 'N')).rejects.toThrow('boom');
  });
});
