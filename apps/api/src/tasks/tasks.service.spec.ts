import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { auditAllow } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma, type PrismaCall } from '../../test/support/prisma-fake.js';
import { Prisma } from '../generated/prisma/client.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { CreateTaskBody, ListTasksQuery, UpdateTaskBody } from './tasks.schemas.js';
import { TasksService, orderOf } from './tasks.service.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const T = '11111111-1111-4111-8111-111111111111';
const T2 = '12121212-1212-4212-8212-121212121212';
const U = '22222222-2222-4222-8222-222222222222';
const ME = '23232323-2323-4323-8323-232323232323';
const C = '44444444-4444-4444-8444-444444444444';
const O = '55555555-5555-4555-8555-555555555555';
const D = '66666666-6666-4666-8666-666666666666';
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-17T10:00:00.000Z');
const row = {
  id: T, title: 'Call', description: null as string | null, dueAt: null as Date | null, completedAt: null as Date | null,
  assigneeId: null as string | null, contactId: null as string | null, companyId: null as string | null, dealId: null as string | null,
  createdAt: T0, updatedAt: T0, deletedAt: null as Date | null,
};
const full = { ...row, assigneeId: U, contactId: C, companyId: O, dealId: D };
const query = (q: Record<string, unknown> = {}) => ListTasksQuery.parse(q);
const fk = (constraint: string) =>
  new Prisma.PrismaClientKnownRequestError('fk', {
    code: 'P2003',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '23503', constraint: { index: constraint } } } },
  });

function setup() {
  const task: Record<string, unknown> = { findMany: [row], count: 1, findFirst: row, create: row, updateManyAndReturn: [row], updateMany: { count: 1 } };
  const contact: Record<string, unknown> = { findFirst: { id: C }, findMany: [{ id: C, firstName: 'Олена', lastName: null }] };
  const company: Record<string, unknown> = { findFirst: { id: O }, findMany: [{ id: O, name: 'Acme' }] };
  const deal: Record<string, unknown> = { findFirst: { id: D }, findMany: [{ id: D, title: 'Big deal' }] };
  const membership: Record<string, unknown> = { findFirst: { userId: U }, findMany: [{ userId: U, user: { email: 'u@x.test' } }] };
  const { prisma, calls } = guardedPrisma({ task, contact, company, deal, membership }, { allow: auditAllow().allow });
  return { service: new TasksService(prisma), calls: calls as PrismaCall[], task, contact, company, deal, membership };
}
type H = ReturnType<typeof setup>;
const models = (h: H) => h.calls.map((c) => c.model);
/** The guard demands a `deletedAt` state on every call; memberships are not soft-deletable, so they are checked on their own. */
function expectScoped(h: H, label: string) {
  const [members, rest] = [h.calls.filter((c) => c.model === 'membership'), h.calls.filter((c) => c.model !== 'membership')];
  for (const m of members) expect(m.args.where.workspaceId, `${label}: membership.${m.method}`).toBe(WS);
  if (rest.length > 0) expectScopedCalls(rest, WS, label);
}

describe('TasksService tenant guard (T5, ADR 0006/0007)', () => {
  const invocations: [string, (s: TasksService) => Promise<unknown>, (h: H) => void][] = [
    ['list', (s) => s.list(member, ME, query()), () => undefined],
    ['list deleted=only', (s) => s.list(admin, ME, query({ deleted: 'only' })), () => undefined],
    ['list with every filter', (s) => s.list(member, ME, query({
      q: 'a_%', assigneeId: 'me', status: 'open', overdue: 'true', dueAfter: '2027-01-01T00:00:00Z', dueBefore: '2027-02-01T00:00:00Z', contactId: C, companyId: O, dealId: D,
    })), () => undefined],
    ['list with every reference', (s) => s.list(member, ME, query()), (h) => { h.task.findMany = [full]; }],
    ['get', (s) => s.get(member, T), () => undefined],
    ['get with every reference', (s) => s.get(member, T), (h) => { h.task.findFirst = full; }],
    ['create', (s) => s.create(member, CreateTaskBody.parse({ title: 'T' })), () => undefined],
    ['create with every reference', (s) => s.create(member, CreateTaskBody.parse({ title: 'T', assigneeId: U, contactId: C, companyId: O, dealId: D })), (h) => { h.task.create = full; }],
    ['update', (s) => s.update(member, T, UpdateTaskBody.parse({ title: 'X' })), () => undefined],
    ['update with every reference', (s) => s.update(member, T, UpdateTaskBody.parse({ assigneeId: U, contactId: C, companyId: O, dealId: D })), (h) => { h.task.updateManyAndReturn = [full]; }],
    ['update (error path: reference missing, task there)', async (s) => {
      await expect(s.update(member, T, UpdateTaskBody.parse({ dealId: D }))).rejects.toEqual(new NotFoundException('Deal not found'));
    }, (h) => { h.deal.findFirst = null; }],
    ['update (error path: task missing)', async (s) => {
      await expect(s.update(member, T, UpdateTaskBody.parse({ contactId: C }))).rejects.toEqual(new NotFoundException('Task not found'));
    }, (h) => { h.contact.findFirst = null; h.task.findFirst = null; }],
    ['remove', (s) => s.remove(admin, T), () => undefined],
    ['restore', (s) => s.restore(admin, T), () => undefined],
  ];

  it.each(invocations)('%s: every Prisma call is scoped to the workspace (memberships by workspaceId)', async (name, run, prepare) => {
    const h = setup();
    prepare(h);
    await run(h.service);
    expectScoped(h, name);
  });

  it('the list filters carry the scoped relation filters and the right assignee / due / status conditions', async () => {
    const h = setup();
    const now = Date.now();
    await h.service.list(member, ME, query({
      q: 'a%', assigneeId: 'me', status: 'done', overdue: 'true', dueAfter: '2027-01-01T00:00:00Z', dueBefore: '2027-02-01T00:00:00Z', contactId: C, companyId: O, dealId: D,
    }));
    const where = h.calls[0]!.args.where;
    expect(where).toMatchObject({
      workspaceId: WS, deletedAt: null, title: { contains: 'a\\%', mode: 'insensitive' }, assigneeId: ME, completedAt: { not: null },
      contactId: C, contact: { is: { workspaceId: WS, deletedAt: null } },
      companyId: O, company: { is: { workspaceId: WS, deletedAt: null } },
      dealId: D, deal: { is: { workspaceId: WS, deletedAt: null } },
    });
    // overdue and the due window are separate AND parts, so they do not overwrite status / each other
    expect(where.AND).toHaveLength(2);
    expect(where.AND[0]).toEqual({ completedAt: null, dueAt: { lt: expect.any(Date) } });
    expect(Math.abs(where.AND[0].dueAt.lt.getTime() - now)).toBeLessThan(5_000);
    expect(where.AND[1]).toEqual({ dueAt: { gte: new Date('2027-01-01T00:00:00Z'), lt: new Date('2027-02-01T00:00:00Z') } });
  });

  it('assigneeId: a uuid is itself, me is the caller, none is NULL; status open is NULL completedAt; no AND without due filters', async () => {
    const wh = async (q: Record<string, unknown>) => {
      const h = setup();
      await h.service.list(admin, ME, query(q));
      return h.calls[0]!.args.where;
    };
    expect(await wh({ assigneeId: U })).toMatchObject({ assigneeId: U });
    expect(await wh({ assigneeId: 'me' })).toMatchObject({ assigneeId: ME });
    const none = await wh({ assigneeId: 'none' });
    expect(Object.hasOwn(none, 'assigneeId')).toBe(true);
    expect(none.assigneeId).toBeNull();
    expect(await wh({ status: 'open' })).toMatchObject({ completedAt: null });
    const plain = await wh({});
    expect(plain).toEqual({ workspaceId: WS, deletedAt: null });
    expect(await wh({ dueBefore: '2027-02-01T00:00:00Z' })).toMatchObject({ AND: [{ dueAt: { lt: new Date('2027-02-01T00:00:00Z') } }] });
    expect(await wh({ deleted: 'only' })).toMatchObject({ deletedAt: { not: null } });
  });
});

describe('orderOf (AC2.4)', () => {
  it('dueAt: NULLs last in both directions; other keys plain; the id ends it in the same direction', () => {
    expect(orderOf({ sort: 'dueAt', order: 'asc' })).toEqual([{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]);
    expect(orderOf({ sort: 'dueAt', order: 'desc' })).toEqual([{ dueAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }]);
    expect(orderOf({ sort: 'createdAt', order: 'desc' })).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(orderOf({ sort: 'title', order: 'asc' })).toEqual([{ title: 'asc' }, { id: 'asc' }]);
    expect(orderOf({ sort: 'updatedAt', order: 'asc' })).toEqual([{ updatedAt: 'asc' }, { id: 'asc' }]);
  });
});

describe('TasksService reads', () => {
  it('list: the trash needs admin (403 before the database); skip/take/orderBy reach Prisma; the count uses the SAME where', async () => {
    const h = setup();
    await expect(h.service.list(member, ME, query({ deleted: 'only' }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.calls).toHaveLength(0);
    const page = await h.service.list(member, ME, query({ limit: 5, offset: 10, sort: 'title', order: 'desc' }));
    expect(page).toMatchObject({ total: 1, limit: 5, offset: 10 });
    const [find, count] = h.calls.filter((c) => c.model === 'task');
    expect(find!.args).toMatchObject({ skip: 10, take: 5, orderBy: [{ title: 'desc' }, { id: 'desc' }] });
    expect(count!.args.where).toEqual(find!.args.where);
  });

  it('get: a missing task is 404 and no reference is read', async () => {
    const h = setup();
    h.task.findFirst = null;
    await expect(h.service.get(member, T)).rejects.toEqual(new NotFoundException('Task not found'));
    expect(models(h)).toEqual(['task']);
  });

  it('AC2.5 the projection of a page is at most four queries (members+email, contacts, companies, deals); none for an empty page or no references', async () => {
    const h = setup();
    h.task.findMany = [full, { ...full, id: T2 }, { ...row, id: randomUUID() }];
    const page = await h.service.list(member, ME, query());
    const refs = h.calls.filter((c) => c.model !== 'task');
    expect(refs.map((c) => `${c.model}.${c.method}`).sort()).toEqual(['company.findMany', 'contact.findMany', 'deal.findMany', 'membership.findMany']);
    expect(refs.find((c) => c.model === 'membership')!.args).toEqual({
      where: { workspaceId: WS, userId: { in: [U] } }, select: { userId: true, user: { select: { email: true } } },
    });
    expect(refs.find((c) => c.model === 'deal')!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: { in: [D] } }); // distinct ids
    expect(page.items.map((i) => i.assignee?.email ?? null)).toEqual(['u@x.test', 'u@x.test', null]);
    const plain = setup();
    await plain.service.list(member, ME, query());
    expect(models(plain)).toEqual(['task', 'task']); // no ids -> no reference query
    const empty = setup();
    empty.task.findMany = [];
    empty.task.count = 0;
    await expect(empty.service.list(member, ME, query())).resolves.toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    expect(models(empty)).toEqual(['task', 'task']);
  });

  it('a deleted or foreign target / a non-member assignee is null in the view, its id stays; nothing else of it is exposed', async () => {
    const h = setup();
    h.task.findFirst = full;
    h.contact.findMany = [];
    h.company.findMany = [];
    h.deal.findMany = [];
    h.membership.findMany = [];
    expect(await h.service.get(member, T)).toMatchObject({
      assigneeId: U, assignee: null, contactId: C, contact: null, companyId: O, company: null, dealId: D, deal: null,
    });
  });

  it('the view: status from completedAt, ISO dates, projections, in the exact key order', async () => {
    const h = setup();
    h.task.findFirst = { ...full, dueAt: new Date('2027-01-31T13:00:00Z'), completedAt: T0, description: 'd' };
    const view = await h.service.get(member, T);
    expect(view).toEqual({
      id: T, title: 'Call', description: 'd', status: 'done', completedAt: '2026-12-17T10:00:00.000Z', dueAt: '2027-01-31T13:00:00.000Z',
      assigneeId: U, assignee: { userId: U, email: 'u@x.test' }, contactId: C, contact: { id: C, firstName: 'Олена', lastName: null },
      companyId: O, company: { id: O, name: 'Acme' }, dealId: D, deal: { id: D, title: 'Big deal' },
      createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z', deletedAt: null,
    });
    expect((await setup().service.get(member, T)).status).toBe('open');
  });
});

describe('TasksService writes', () => {
  it('AC1.4 create: Contact, Company, Deal, Assignee 404 in that order; nothing is written', async () => {
    const body = CreateTaskBody.parse({ title: 'T', assigneeId: U, contactId: C, companyId: O, dealId: D });
    const run = (h: H) => h.service.create(member, body);
    const h = setup();
    h.contact.findFirst = null; h.company.findFirst = null; h.deal.findFirst = null; h.membership.findFirst = null;
    await expect(run(h)).rejects.toEqual(new NotFoundException('Contact not found'));
    h.contact.findFirst = { id: C };
    await expect(run(h)).rejects.toEqual(new NotFoundException('Company not found'));
    h.company.findFirst = { id: O };
    await expect(run(h)).rejects.toEqual(new NotFoundException('Deal not found'));
    h.deal.findFirst = { id: D };
    await expect(run(h)).rejects.toEqual(new NotFoundException('Assignee not found'));
    expect(h.calls.some((c) => c.method === 'create')).toBe(false);
  });

  it('create: only the given references are checked (in one parallel round); data has the workspace and no state; null/absent are null', async () => {
    const h = setup();
    await h.service.create(member, CreateTaskBody.parse({ title: ' T ', description: 'd', dueAt: '2027-01-31T15:00:00+02:00', contactId: C }));
    expect(models(h).slice(0, 2)).toEqual(['contact', 'task']); // no company/deal/membership read
    expect(h.calls.find((c) => c.method === 'create')!.args.data).toEqual({
      id: expect.any(String),
      workspaceId: WS, title: 'T', description: 'd', dueAt: new Date('2027-01-31T13:00:00.000Z'), assigneeId: null, contactId: C, companyId: null, dealId: null,
    });
    const refs = h.calls.find((c) => c.model === 'contact')!;
    expect(refs.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: C });
    const a = setup();
    await a.service.create(member, CreateTaskBody.parse({ title: 'T', assigneeId: U }));
    expect(a.calls[0]).toMatchObject({ model: 'membership', method: 'findFirst', args: { where: { workspaceId: WS, userId: U } } });
  });

  it('D6/R1 create: P2003 on tasks_assignee_fkey is a 404 Assignee not found; any other error is rethrown as is', async () => {
    const h = setup();
    h.task.create = () => { throw fk('tasks_assignee_fkey'); };
    await expect(h.service.create(member, CreateTaskBody.parse({ title: 'T', assigneeId: U }))).rejects.toEqual(new NotFoundException('Assignee not found'));
    const other = fk('tasks_workspace_id_deal_id_fkey');
    h.task.create = () => { throw other; };
    await expect(h.service.create(member, CreateTaskBody.parse({ title: 'T' }))).rejects.toBe(other);
    const boom = new Error('boom');
    h.task.create = () => { throw boom; };
    await expect(h.service.create(member, CreateTaskBody.parse({ title: 'T' }))).rejects.toBe(boom);
  });

  it('D6/R2 update: the same mapping of P2003; the unknown task is still 404 Task', async () => {
    const h = setup();
    h.task.updateManyAndReturn = () => { throw fk('tasks_assignee_fkey'); };
    await expect(h.service.update(member, T, UpdateTaskBody.parse({ assigneeId: U }))).rejects.toEqual(new NotFoundException('Assignee not found'));
    const other = fk('x_fkey');
    h.task.updateManyAndReturn = () => { throw other; };
    await expect(h.service.update(member, T, UpdateTaskBody.parse({ title: 'x' }))).rejects.toBe(other);
    h.task.updateManyAndReturn = [];
    await expect(h.service.update(member, T, UpdateTaskBody.parse({ title: 'x' }))).rejects.toEqual(new NotFoundException('Task not found'));
  });

  it('AC3.3 update: the TASK is reported before a bad reference; the reference order is Contact, Company, Deal, Assignee', async () => {
    const h = setup();
    h.contact.findFirst = null; h.company.findFirst = null; h.deal.findFirst = null; h.membership.findFirst = null;
    const b = UpdateTaskBody.parse({ assigneeId: U, contactId: C, companyId: O, dealId: D });
    h.task.findFirst = null;
    await expect(h.service.update(member, T, b)).rejects.toEqual(new NotFoundException('Task not found'));
    h.task.findFirst = row;
    await expect(h.service.update(member, T, b)).rejects.toEqual(new NotFoundException('Contact not found'));
    h.contact.findFirst = { id: C };
    await expect(h.service.update(member, T, b)).rejects.toEqual(new NotFoundException('Company not found'));
    h.company.findFirst = { id: O };
    await expect(h.service.update(member, T, b)).rejects.toEqual(new NotFoundException('Deal not found'));
    h.deal.findFirst = { id: D };
    await expect(h.service.update(member, T, b)).rejects.toEqual(new NotFoundException('Assignee not found'));
    expect(h.calls.some((c) => c.method === 'updateManyAndReturn')).toBe(false);
  });

  it('update: whitelisted data only, absent keys are not written, null clears references, status maps to completedAt, dueAt to a Date', async () => {
    const send = async (body: Record<string, unknown>) => {
      const h = setup();
      await h.service.update(member, T, UpdateTaskBody.parse({ ...body, workspaceId: randomUUID(), id: randomUUID(), completedAt: '2000-01-01T00:00:00Z' }));
      const call = h.calls.find((c) => c.method === 'updateManyAndReturn')!;
      expect(call.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: T });
      return call.args.data as Record<string, unknown>;
    };
    expect(await send({ title: ' New ' })).toEqual({ title: 'New' });
    expect(await send({ description: null, dueAt: null, assigneeId: null, contactId: null, companyId: null, dealId: null })).toEqual({
      description: null, dueAt: null, assigneeId: null, contactId: null, companyId: null, dealId: null,
    });
    expect(await send({ dueAt: '2027-01-31T15:00:00+02:00' })).toEqual({ dueAt: new Date('2027-01-31T13:00:00.000Z') });
    const done = await send({ status: 'done' });
    expect(Object.keys(done)).toEqual(['completedAt']);
    expect(Math.abs((done.completedAt as Date).getTime() - Date.now())).toBeLessThan(5_000);
    expect(await send({ status: 'open' })).toEqual({ completedAt: null });
  });

  it('update: a null reference is not checked (clearing needs no lookup)', async () => {
    const h = setup();
    await h.service.update(member, T, UpdateTaskBody.parse({ contactId: null, assigneeId: null }));
    expect(models(h)).toEqual(['task']);
  });

  it('remove: sets deletedAt on an active task of the workspace; count 0 is a 404', async () => {
    const h = setup();
    await expect(h.service.remove(admin, T)).resolves.toBeUndefined();
    expect(h.calls[0]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: null, id: T }, data: { deletedAt: expect.any(Date) } });
    h.task.updateMany = { count: 0 };
    await expect(h.service.remove(admin, T)).rejects.toEqual(new NotFoundException('Task not found'));
  });

  it('restore: reads the TRASH of the workspace and sets deletedAt to null; nothing found is a 404', async () => {
    const h = setup();
    await expect(h.service.restore(admin, T)).resolves.toMatchObject({ id: T, deletedAt: null });
    expect(h.calls[0]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: { not: null }, id: T }, data: { deletedAt: null } });
    h.task.updateManyAndReturn = [];
    await expect(h.service.restore(admin, T)).rejects.toEqual(new NotFoundException('Task not found'));
  });
});
