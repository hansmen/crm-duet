import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { ListCompaniesQuery } from './companies.schemas.js';
import { CompaniesService } from './companies.service.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const ID = '11111111-1111-4111-8111-111111111111';
const member: WorkspaceContext = { workspaceId: WS, role: 'member' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin' };
const T0 = new Date('2026-12-14T10:00:00.000Z');
const row = {
  id: ID,
  name: 'Acme',
  website: null,
  industry: null,
  phone: null,
  notes: null,
  createdAt: T0,
  updatedAt: T0,
  deletedAt: null,
};
const query = (q: Record<string, unknown> = {}) => ListCompaniesQuery.parse(q);

/** Recording fake of `prisma.company`: every call is kept with its delegate method name. */
function setup() {
  const calls: { method: string; args: any }[] = [];
  const result: Record<string, unknown> = {
    findMany: [row],
    count: 1,
    findFirst: row,
    create: row,
    updateManyAndReturn: [row],
    updateMany: { count: 1 },
  };
  const delegate = Object.fromEntries(
    Object.keys(result).map((method) => [
      method,
      vi.fn((args: unknown) => {
        calls.push({ method, args });
        return Promise.resolve(result[method]);
      }),
    ]),
  );
  const service = new CompaniesService({ company: delegate } as unknown as PrismaService);
  return { service, calls, result, delegate };
}

describe('CompaniesService soft-delete guard (ADR 0006)', () => {
  const invocations: [string, (s: CompaniesService) => Promise<unknown>][] = [
    ['list', (s) => s.list(admin, query())],
    ['list deleted=only', (s) => s.list(admin, query({ deleted: 'only' }))],
    ['list with q and industry', (s) => s.list(member, query({ q: 'a', industry: 'x' }))],
    ['create', (s) => s.create(member, { name: 'A' })],
    ['get', (s) => s.get(member, ID)],
    ['update', (s) => s.update(member, ID, { name: 'B' })],
    ['remove', (s) => s.remove(admin, ID)],
    ['restore', (s) => s.restore(admin, ID)],
  ];

  it.each(invocations)('%s: every Prisma call is scoped to the workspace and names a deletedAt state', async (name, run) => {
    const { service, calls } = setup();
    await run(service);
    expect(calls.length).toBeGreaterThan(0);
    for (const { method, args } of calls) {
      if (method === 'create') {
        expect(args.data.workspaceId).toBe(WS);
        expect(args.data).not.toHaveProperty('deletedAt');
      } else {
        expect(args.where.workspaceId, `${name}/${method}`).toBe(WS);
        expect(args.where, `${name}/${method}`).toHaveProperty('deletedAt');
        expect(args.where.deletedAt === null || args.where.deletedAt?.not === null).toBe(true);
      }
      expect(method).not.toBe('findUnique');
    }
  });
});

describe('CompaniesService.list', () => {
  it('AC4.1 defaults: active records, createdAt desc with an id tail in the same direction, a page and a count', async () => {
    const { service, calls } = setup();
    await expect(service.list(member, query())).resolves.toEqual({
      items: [{ ...row, createdAt: T0.toISOString(), updatedAt: T0.toISOString() }],
      total: 1,
      limit: 20,
      offset: 0,
    });
    const find = calls.find((c) => c.method === 'findMany')!.args;
    expect(find.where).toEqual({ workspaceId: WS, deletedAt: null });
    expect(find.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(find.skip).toBe(0);
    expect(find.take).toBe(20);
    expect(calls.find((c) => c.method === 'count')!.args.where).toEqual({ workspaceId: WS, deletedAt: null });
  });

  it.each(['name', 'createdAt', 'updatedAt'] as const)('AC4.6/4.7 sort=%s keeps the id tail in the same direction', async (sort) => {
    for (const order of ['asc', 'desc'] as const) {
      const { service, calls } = setup();
      await service.list(member, query({ sort, order }));
      expect(calls.find((c) => c.method === 'findMany')!.args.orderBy).toEqual([{ [sort]: order }, { id: order }]);
    }
  });

  it('AC4.4 passes limit and offset as take and skip', async () => {
    const { service, calls } = setup();
    const page = await service.list(member, query({ limit: '5', offset: '10' }));
    expect(page).toMatchObject({ limit: 5, offset: 10 });
    const find = calls.find((c) => c.method === 'findMany')!.args;
    expect([find.take, find.skip]).toEqual([5, 10]);
  });

  it.each([
    ['%', '\\%'],
    ['_', '\\_'],
    ['e_C', 'e\\_C'],
    ['back\\slash', 'back\\\\slash'],
    ['ромашка', 'ромашка'],
  ])('AC4.9/4.11 q=%j becomes an escaped, case-insensitive contains (%j)', async (q, escaped) => {
    const { service, calls } = setup();
    await service.list(member, query({ q }));
    for (const method of ['findMany', 'count']) {
      expect(calls.find((c) => c.method === method)!.args.where.name).toEqual({
        contains: escaped,
        mode: 'insensitive',
      });
    }
  });

  it('AC4.12 an empty q adds no filter', async () => {
    const { service, calls } = setup();
    await service.list(member, query({ q: '  ', industry: '' }));
    const where = calls.find((c) => c.method === 'findMany')!.args.where;
    expect(where).not.toHaveProperty('name');
    expect(where).not.toHaveProperty('industry');
  });

  it('AC4.14 industry is an exact `equals` (citext), never insensitive-contains', async () => {
    const { service, calls } = setup();
    await service.list(member, query({ industry: 'software' }));
    expect(calls.find((c) => c.method === 'findMany')!.args.where.industry).toBe('software');
  });

  it('AC4.16 combines the filters with the total of the same where', async () => {
    const { service, calls } = setup();
    await service.list(member, query({ q: 'ac', industry: 'it' }));
    const [find, count] = ['findMany', 'count'].map((m) => calls.find((c) => c.method === m)!.args.where);
    expect(find).toEqual(count);
    expect(find).toEqual({
      workspaceId: WS,
      deletedAt: null,
      name: { contains: 'ac', mode: 'insensitive' },
      industry: 'it',
    });
  });

  it('AC4.18 deleted=only reads the trash for an admin', async () => {
    const { service, calls } = setup();
    await service.list(admin, query({ deleted: 'only' }));
    expect(calls.find((c) => c.method === 'findMany')!.args.where).toEqual({
      workspaceId: WS,
      deletedAt: { not: null },
    });
  });

  it('AC4.19 deleted=only is a 403 for a member, before any query', async () => {
    const { service, calls } = setup();
    await expect(service.list(member, query({ deleted: 'only' }))).rejects.toThrow(ForbiddenException);
    await expect(service.list(member, query({ deleted: 'only' }))).rejects.toThrow('Insufficient role');
    expect(calls).toEqual([]);
  });

  it('AC4.19 an unknown role fails closed for the trash', async () => {
    const { service, calls } = setup();
    await expect(
      service.list({ workspaceId: WS, role: 'bogus' as never }, query({ deleted: 'only' })),
    ).rejects.toThrow(ForbiddenException);
    expect(calls).toEqual([]);
  });

  it('AC4.19 deleted=exclude is fine for a member', async () => {
    const { service } = setup();
    await expect(service.list(member, query({ deleted: 'exclude' }))).resolves.toMatchObject({ total: 1 });
  });

  it('BR13 selects no workspaceId', async () => {
    const { service, calls } = setup();
    await service.list(admin, query());
    const select = calls.find((c) => c.method === 'findMany')!.args.select;
    expect(Object.keys(select).sort()).toEqual(
      ['createdAt', 'deletedAt', 'id', 'industry', 'name', 'notes', 'phone', 'updatedAt', 'website'].sort(),
    );
  });
});

describe('CompaniesService.create', () => {
  it('AC1.1 takes the workspace from the context and nulls the absent optionals', async () => {
    const { service, calls } = setup();
    const view = await service.create(member, { name: 'Acme' });
    expect(calls[0]!.args.data).toEqual({
      workspaceId: WS,
      name: 'Acme',
      website: null,
      industry: null,
      phone: null,
      notes: null,
    });
    expect(view).toEqual({ ...row, createdAt: T0.toISOString(), updatedAt: T0.toISOString(), deletedAt: null });
    expect(view).not.toHaveProperty('workspaceId');
  });

  it('AC1.2 passes all fields', async () => {
    const { service, calls } = setup();
    await service.create(admin, { name: 'A', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'n' });
    expect(calls[0]!.args.data).toEqual({
      workspaceId: WS,
      name: 'A',
      website: 'https://a.test',
      industry: 'IT',
      phone: '1',
      notes: 'n',
    });
  });
});

describe('CompaniesService.get', () => {
  it('AC2.1 finds an active record of the workspace', async () => {
    const { service, calls } = setup();
    await expect(service.get(member, ID)).resolves.toMatchObject({ id: ID, deletedAt: null });
    expect(calls[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: ID });
  });

  it('AC2.3/2.5 null becomes 404 Company not found', async () => {
    const { service, result } = setup();
    result.findFirst = null;
    await expect(service.get(member, ID)).rejects.toThrow(NotFoundException);
    await expect(service.get(member, ID)).rejects.toThrow('Company not found');
  });
});

describe('CompaniesService.update', () => {
  it('AC3.1 writes only the present keys, as one conditional updateManyAndReturn on an active record', async () => {
    const { service, calls } = setup();
    await service.update(member, ID, { name: 'New' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('updateManyAndReturn');
    expect(calls[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: ID });
    expect(calls[0]!.args.data).toEqual({ name: 'New' });
    expect(Object.keys(calls[0]!.args.data)).toEqual(['name']);
  });

  it('AC3.3 null clears; AC3.4 an absent key is not written', async () => {
    const { service, calls } = setup();
    await service.update(member, ID, { website: null, notes: 'x' });
    expect(calls[0]!.args.data).toEqual({ website: null, notes: 'x' });
    expect(calls[0]!.args.data).not.toHaveProperty('industry');
    expect(calls[0]!.args.data).not.toHaveProperty('phone');
  });

  it('AC3.9 never writes deletedAt, id, workspaceId or timestamps even if the body object carries them', async () => {
    const { service, calls } = setup();
    await service.update(member, ID, {
      name: 'N',
      deletedAt: null,
      id: 'x',
      workspaceId: 'y',
      createdAt: 'z',
    } as never);
    expect(calls[0]!.args.data).toEqual({ name: 'N' });
  });

  it('AC3.10 an empty result is 404 Company not found', async () => {
    const { service, result } = setup();
    result.updateManyAndReturn = [];
    await expect(service.update(member, ID, { name: 'N' })).rejects.toThrow(NotFoundException);
    await expect(service.update(member, ID, { name: 'N' })).rejects.toThrow('Company not found');
  });
});

describe('CompaniesService.remove', () => {
  it('AC5.1 is one conditional updateMany setting deletedAt on an active record', async () => {
    const { service, calls } = setup();
    const before = Date.now();
    await expect(service.remove(admin, ID)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('updateMany');
    expect(calls[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: ID });
    expect(Object.keys(calls[0]!.args.data)).toEqual(['deletedAt']);
    expect(calls[0]!.args.data.deletedAt).toBeInstanceOf(Date);
    expect(calls[0]!.args.data.deletedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('AC5.3 count 0 is 404 Company not found', async () => {
    const { service, result } = setup();
    result.updateMany = { count: 0 };
    await expect(service.remove(admin, ID)).rejects.toThrow(NotFoundException);
    await expect(service.remove(admin, ID)).rejects.toThrow('Company not found');
  });
});

describe('CompaniesService.restore', () => {
  it('AC6.1 is one conditional updateManyAndReturn on a deleted record that clears deletedAt', async () => {
    const { service, calls } = setup();
    await service.restore(admin, ID);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('updateManyAndReturn');
    expect(calls[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: { not: null }, id: ID });
    expect(calls[0]!.args.data).toEqual({ deletedAt: null });
  });

  it('AC6.3 an empty result is 404 Company not found', async () => {
    const { service, result } = setup();
    result.updateManyAndReturn = [];
    await expect(service.restore(admin, ID)).rejects.toThrow(NotFoundException);
    await expect(service.restore(admin, ID)).rejects.toThrow('Company not found');
  });
});
