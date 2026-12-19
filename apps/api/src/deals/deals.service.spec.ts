import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { isActorStatement } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma, type PrismaCall } from '../../test/support/prisma-fake.js';
import { Prisma } from '../generated/prisma/client.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { CreateDealBody, ListDealsQuery, MAX_AMOUNT_MINOR, MoveDealBody, RestoreDealBody, UpdateDealBody } from './deals.schemas.js';
import { DealsService, orderOf } from './deals.service.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const ME = '23232323-2323-4323-8323-232323232323';
const D = '11111111-1111-4111-8111-111111111111';
const D2 = '12121212-1212-4212-8212-121212121212';
const S = '33333333-3333-4333-8333-333333333333';
const S2 = '34343434-3434-4434-8434-343434343434';
const P = '22222222-2222-4222-8222-222222222222';
const C = '44444444-4444-4444-8444-444444444444';
const O = '55555555-5555-4555-8555-555555555555';
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-17T10:00:00.000Z');
const row = {
  id: D, pipelineId: P, stageId: S, title: 'ACME', amountMinor: null as bigint | null, currency: null as string | null,
  contactId: null as string | null, companyId: null as string | null, expectedCloseDate: null as Date | null, notes: null as string | null,
  createdAt: T0, updatedAt: T0, deletedAt: null as Date | null,
};
const json = { ...row, createdAt: T0.toISOString(), updatedAt: T0.toISOString() }; // what a statement returns
const stageRef = { id: S, name: 'Lead', type: 'open' };
const pipelineRef = { id: P, name: 'Sales' };
const query = (q: Record<string, unknown> = {}) => ListDealsQuery.parse(q);

function setup() {
  const deal: Record<string, unknown> = { findMany: [row], count: 1, findFirst: row, updateManyAndReturn: [row], updateMany: { count: 1 } };
  const stage: Record<string, unknown> = { findMany: [stageRef] };
  const pipeline: Record<string, unknown> = { findMany: [pipelineRef] };
  const contact: Record<string, unknown> = { findFirst: { id: C }, findMany: [{ id: C, firstName: 'Олена', lastName: null }] };
  const company: Record<string, unknown> = { findFirst: { id: O }, findMany: [{ id: O, name: 'Acme' }] };
  const queryRaw = vi.fn().mockResolvedValue([]);
  const locks: { sql: Prisma.Sql; promise: Promise<number> }[] = [];
  const transaction = vi.fn(async (ops: Promise<unknown>[], _options?: unknown) => Promise.all(ops));
  const executeRaw = vi.fn((sql: Prisma.Sql) => {
    if (isActorStatement(sql)) return Promise.resolve(1); // auditActor, the first statement of every batch (CRM-046)
    const promise = Promise.resolve(1);
    locks.push({ sql, promise });
    return promise;
  });
  const { prisma, calls } = guardedPrisma(
    { deal, stage, pipeline, contact, company },
    { allow: { $transaction: transaction, $queryRaw: queryRaw, $executeRaw: executeRaw } },
  );
  return { service: new DealsService(prisma), calls: calls as PrismaCall[], deal, stage, pipeline, contact, company, queryRaw, transaction, executeRaw, locks };
}
type H = ReturnType<typeof setup>;
const lastSql = (h: H) => h.queryRaw.mock.calls.at(-1)![0] as Prisma.Sql;
const models = (h: H) => h.calls.map((c) => c.model);
const createBody = (b: Record<string, unknown> = {}) => CreateDealBody.parse({ title: 'ACME', stageId: S, ...b });

describe('DealsService tenant guard (T5, ADR 0006/0007, AC7.2)', () => {
  const invocations: [string, (s: DealsService) => Promise<unknown>, (h: H) => void][] = [
    ['list', (s) => s.list(member, query()), () => undefined],
    ['list deleted=only', (s) => s.list(admin, query({ deleted: 'only' })), () => undefined],
    ['list with every filter', (s) => s.list(member, query({ q: 'a_%', pipelineId: P, stageId: S, status: 'won', contactId: C, companyId: O })), () => undefined],
    ['list trash with every filter', (s) => s.list(admin, query({ deleted: 'only', status: 'lost', contactId: C, companyId: O })), (h) => { h.deal.findMany = [{ ...row, deletedAt: T0, contactId: C, companyId: O }]; }],
    ['list trash with a deleted stage and pipeline', (s) => s.list(admin, query({ deleted: 'only' })), (h) => {
      h.deal.findMany = [{ ...row, deletedAt: T0 }];
      h.stage.findMany = (args: any) => (args.where.deletedAt === null ? [] : [stageRef]);
      h.pipeline.findMany = (args: any) => (args.where.deletedAt === null ? [] : [pipelineRef]);
    }],
    ['get', (s) => s.get(member, D), () => undefined],
    ['get with contact and company', (s) => s.get(member, D), (h) => { h.deal.findFirst = { ...row, contactId: C, companyId: O }; }],
    ['create', (s) => s.create(member, ME, createBody()), (h) => h.queryRaw.mockResolvedValue([{ stageFound: true, contactFound: true, companyFound: true, deal: json }])],
    ['update', (s) => s.update(member, D, UpdateDealBody.parse({ title: 'X' })), () => undefined],
    ['update with contact and company', (s) => s.update(member, D, UpdateDealBody.parse({ contactId: C, companyId: O })), () => undefined],
    ['update (error path: contact not active)', async (s) => {
      await expect(s.update(member, D, UpdateDealBody.parse({ contactId: C }))).rejects.toEqual(new NotFoundException('Contact not found'));
    }, (h) => { h.contact.findFirst = null; }],
    ['update (error path: deal missing)', async (s) => {
      await expect(s.update(member, D, UpdateDealBody.parse({ companyId: O }))).rejects.toEqual(new NotFoundException('Deal not found'));
    }, (h) => { h.company.findFirst = null; h.deal.findFirst = null; }],
    ['move', (s) => s.move(member, ME, D, MoveDealBody.parse({ stageId: S2 })), (h) => h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, deal: json }])],
    ['remove', (s) => s.remove(admin, D), () => undefined],
    ['restore', (s) => s.restore(admin, D, RestoreDealBody.parse({})), (h) => h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, pipelineActive: true, stageActive: true, deal: json }])],
  ];

  it.each(invocations)('%s: every Prisma model call is scoped to the workspace and names a deletedAt state', async (name, run, prepare) => {
    const h = setup();
    prepare(h);
    await run(h.service);
    expectScopedCalls(h.calls, WS, name);
  });

  it('the list filters carry the scoped relation filters: contact/company active in the workspace, status through a scoped stage', async () => {
    const h = setup();
    await h.service.list(member, query({ contactId: C, companyId: O, status: 'won', pipelineId: P, stageId: S, q: 'a%' }));
    expect(h.calls[0]!.args.where).toEqual({
      workspaceId: WS, deletedAt: null, title: { contains: 'a\\%', mode: 'insensitive' }, pipelineId: P, stageId: S,
      stage: { is: { workspaceId: WS, deletedAt: null, type: 'won' } },
      contactId: C, contact: { is: { workspaceId: WS, deletedAt: null } }, companyId: O, company: { is: { workspaceId: WS, deletedAt: null } },
    });
    const t = setup();
    await t.service.list(admin, query({ deleted: 'only', status: 'open' }));
    expect(t.calls[0]!.args.where).toEqual({
      workspaceId: WS, deletedAt: { not: null },
      OR: [{ stage: { is: { workspaceId: WS, deletedAt: null, type: 'open' } } }, { stage: { is: { workspaceId: WS, deletedAt: { not: null }, type: 'open' } } }],
    });
  });
});

describe('orderOf (AC2.4)', () => {
  it('the main key then id in the same direction; NULLs last for amountMinor and expectedCloseDate in both directions', () => {
    expect(orderOf({ sort: 'createdAt', order: 'desc' })).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(orderOf({ sort: 'title', order: 'asc' })).toEqual([{ title: 'asc' }, { id: 'asc' }]);
    expect(orderOf({ sort: 'amountMinor', order: 'desc' })).toEqual([{ amountMinor: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }]);
    expect(orderOf({ sort: 'expectedCloseDate', order: 'asc' })).toEqual([{ expectedCloseDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]);
    expect(orderOf({ sort: 'updatedAt', order: 'asc' })).toEqual([{ updatedAt: 'asc' }, { id: 'asc' }]);
  });
});

describe('DealsService reads', () => {
  it('list: the trash needs admin (403 before the database); skip/take/orderBy reach Prisma; the count uses the SAME where', async () => {
    const h = setup();
    await expect(h.service.list(member, query({ deleted: 'only' }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.calls).toHaveLength(0);
    const page = await h.service.list(member, query({ limit: 5, offset: 10, sort: 'amountMinor', order: 'asc' }));
    expect(page).toMatchObject({ total: 1, limit: 5, offset: 10 });
    const [find, count] = h.calls.filter((c) => c.model === 'deal');
    expect(find!.args).toMatchObject({ skip: 10, take: 5, orderBy: [{ amountMinor: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }] });
    expect(count!.args.where).toEqual(find!.args.where);
  });

  it('get: a missing deal is 404 and no reference is read', async () => {
    const h = setup();
    h.deal.findFirst = null;
    await expect(h.service.get(member, D)).rejects.toEqual(new NotFoundException('Deal not found'));
    expect(models(h)).toEqual(['deal']);
  });

  it('AC2.5 the projection of a page is at most four queries (stages, pipelines, contacts, companies); none for an empty page', async () => {
    const h = setup();
    h.deal.findMany = [{ ...row, contactId: C, companyId: O }, { ...row, id: D2, stageId: S2, contactId: C, companyId: null }];
    h.stage.findMany = [stageRef, { ...stageRef, id: S2 }];
    const page = await h.service.list(member, query());
    const refs = h.calls.filter((c) => c.model !== 'deal');
    expect(refs.map((c) => `${c.model}.${c.method}`).sort()).toEqual(['company.findMany', 'contact.findMany', 'pipeline.findMany', 'stage.findMany']);
    expect(refs.find((c) => c.model === 'stage')!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: { in: [S, S2] } });
    expect(refs.find((c) => c.model === 'contact')!.args.where.id).toEqual({ in: [C] }); // distinct ids
    expect(page.items.map((i) => i.contact?.id ?? null)).toEqual([C, C]);
    expect(page.items[1]!.company).toBeNull();
    const empty = setup();
    empty.deal.findMany = [];
    empty.deal.count = 0;
    await expect(empty.service.list(member, query())).resolves.toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    expect(models(empty)).toEqual(['deal', 'deal']);
    // no contact and no company on any row: only the stage and pipeline queries
    const plain = setup();
    await plain.service.list(member, query());
    expect(models(plain).filter((m) => m !== 'deal').sort()).toEqual(['pipeline', 'stage']);
  });

  it('AC2.5 the trash needs at most six queries: the deleted stages and pipelines are read only for the ids not found active', async () => {
    const h = setup();
    h.deal.findMany = [{ ...row, deletedAt: T0, contactId: C, companyId: O }];
    h.stage.findMany = (args: any) => (args.where.deletedAt === null ? [] : [stageRef]);
    h.pipeline.findMany = (args: any) => (args.where.deletedAt === null ? [] : [pipelineRef]);
    const page = await h.service.list(admin, query({ deleted: 'only' }));
    expect(h.calls.filter((c) => c.model !== 'deal').length).toBeLessThanOrEqual(6);
    expect(h.calls.filter((c) => c.model === 'stage').map((c) => c.args.where.deletedAt)).toEqual([null, { not: null }]);
    expect(page.items[0]).toMatchObject({ stage: stageRef, pipeline: pipelineRef, status: 'open' });
    // an active stage and pipeline: no second round
    const ok = setup();
    ok.deal.findMany = [{ ...row, deletedAt: T0 }];
    await ok.service.list(admin, query({ deleted: 'only' }));
    expect(ok.calls.filter((c) => c.model === 'stage')).toHaveLength(1);
  });

  it('a deleted or foreign contact/company is null in the view, its id stays; nothing else of it is exposed', async () => {
    const h = setup();
    h.deal.findFirst = { ...row, contactId: C, companyId: O };
    h.contact.findMany = [];
    h.company.findMany = [];
    const view = await h.service.get(member, D);
    expect(view).toMatchObject({ contactId: C, contact: null, companyId: O, company: null });
  });

  it('a stage or pipeline missing for an ACTIVE deal breaks I-D: a plain Error (500), never a half view', async () => {
    const h = setup();
    h.stage.findMany = [];
    await expect(h.service.get(member, D)).rejects.toThrow('deal reference invariant');
    const p = setup();
    p.pipeline.findMany = [];
    await expect(p.service.get(member, D)).rejects.toThrow('deal reference invariant');
  });

  it('the view maps BigInt to a JSON number (also 999999999999999), the date to YYYY-MM-DD, and status to the stage type', async () => {
    const h = setup();
    h.deal.findFirst = { ...row, amountMinor: BigInt(MAX_AMOUNT_MINOR), currency: 'JPY', expectedCloseDate: new Date('2027-01-31T00:00:00.000Z') };
    h.stage.findMany = [{ ...stageRef, type: 'won' }];
    const view = await h.service.get(member, D);
    expect(view).toMatchObject({ amountMinor: MAX_AMOUNT_MINOR, currency: 'JPY', expectedCloseDate: '2027-01-31', status: 'won', stage: { type: 'won' } });
    expect(typeof view.amountMinor).toBe('number');
    expect(() => JSON.stringify(view)).not.toThrow();
    expect(view.createdAt).toBe('2026-12-17T10:00:00.000Z');
  });
});

describe('DealsService writes', () => {
  it('create/move/restore are the batch [auditActor, lock SHARED, statement] at READ COMMITTED; the lock follows the actor; update/remove take only the actor, reads nothing', async () => {
    const h = setup();
    h.queryRaw.mockResolvedValue([{ stageFound: true, contactFound: true, companyFound: true, deal: json }]);
    await h.service.create(member, ME, createBody());
    h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, deal: json }]);
    await h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }));
    h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, pipelineActive: true, stageActive: true, deal: json }]);
    await h.service.restore(admin, D, RestoreDealBody.parse({}));
    expect(h.transaction).toHaveBeenCalledTimes(3);
    h.transaction.mock.calls.forEach(([ops, options], i) => {
      expect(ops).toHaveLength(3); // [auditActor, lock, statement]
      expect(ops[1]).toBe(h.locks[i]!.promise);
      expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    });
    // the keys: create reads the pipeline from the STAGE of the body, move/restore from the DEAL row; all SHARED
    const sql = (i: number) => ({ text: h.locks[i]!.sql.strings.join('?'), values: h.locks[i]!.sql.values });
    expect(sql(0)).toEqual({
      text: "SELECT pg_advisory_xact_lock_shared(?, hashtext(?::uuid::text || ':' || (SELECT pipeline_id FROM stages WHERE workspace_id = ?::uuid AND id = ?::uuid)::text))",
      values: [6137, WS, WS, S],
    });
    for (const i of [1, 2]) {
      expect(sql(i)).toEqual({
        text: "SELECT pg_advisory_xact_lock_shared(?, hashtext(?::uuid::text || ':' || (SELECT pipeline_id FROM deals WHERE workspace_id = ?::uuid AND id = ?::uuid)::text))",
        values: [6137, WS, WS, D],
      });
    }
    h.transaction.mockClear();
    await h.service.update(member, D, UpdateDealBody.parse({ title: 'X' }));
    await h.service.remove(admin, D);
    await h.service.get(member, D);
    await h.service.list(member, query());
    expect(h.transaction).toHaveBeenCalledTimes(2); // update and remove: [auditActor, write] without a lock
    for (const [ops] of h.transaction.mock.calls) expect(ops).toHaveLength(2);
    expect(h.locks).toHaveLength(3);
  });

  it('create: the statement gets the amount, the references and the date; Stage 404 before Contact 404 before Company 404', async () => {
    const h = setup();
    const facts = (f: object) => h.queryRaw.mockResolvedValue([{ stageFound: true, contactFound: true, companyFound: true, deal: json, ...f }]);
    facts({ stageFound: false, contactFound: false, companyFound: false, deal: null });
    await expect(h.service.create(member, ME, createBody())).rejects.toEqual(new NotFoundException('Stage not found'));
    facts({ contactFound: false, companyFound: false, deal: null });
    await expect(h.service.create(member, ME, createBody())).rejects.toEqual(new NotFoundException('Contact not found'));
    facts({ companyFound: false, deal: null });
    await expect(h.service.create(member, ME, createBody())).rejects.toEqual(new NotFoundException('Company not found'));
    facts({ deal: { ...json, amountMinor: MAX_AMOUNT_MINOR, currency: 'USD', expectedCloseDate: '2027-01-31', contactId: C, companyId: O } });
    const view = await h.service.create(member, ME, createBody({ amountMinor: MAX_AMOUNT_MINOR, currency: 'USD', contactId: C, companyId: O, expectedCloseDate: '2027-01-31', notes: 'n' }));
    expect(view).toMatchObject({ amountMinor: MAX_AMOUNT_MINOR, expectedCloseDate: '2027-01-31', contact: { id: C }, company: { id: O } });
    expect(lastSql(h).values).toEqual(expect.arrayContaining([WS, S, 'ACME', String(MAX_AMOUNT_MINOR), 'USD', C, O, '2027-01-31', 'n']));
  });

  it('move: Deal 404, Stage 404, other-pipeline 409, in that order', async () => {
    const h = setup();
    const facts = (f: object) => h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, deal: json, ...f }]);
    facts({ dealFound: false, stageFound: false, samePipeline: false });
    await expect(h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }))).rejects.toEqual(new NotFoundException('Deal not found'));
    facts({ stageFound: false, samePipeline: false });
    await expect(h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }))).rejects.toEqual(new NotFoundException('Stage not found'));
    facts({ samePipeline: false });
    await expect(h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }))).rejects.toEqual(new ConflictException('Stage belongs to another pipeline'));
    facts({});
    await expect(h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }))).resolves.toMatchObject({ id: D });
    expect(lastSql(h).values).toEqual(expect.arrayContaining([WS, D, S2]));
  });

  it('move: deal = NULL with every fact true (a concurrent writer won) re-reads the deal: gone -> 404, there -> the ACTUAL row (AC0.1)', async () => {
    const h = setup();
    h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, deal: null }]);
    h.deal.findFirst = null;
    await expect(h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }))).rejects.toEqual(new NotFoundException('Deal not found'));
    h.deal.findFirst = { ...row, stageId: S2 };
    h.stage.findMany = [{ ...stageRef, id: S2 }];
    await expect(h.service.move(member, ME, D, MoveDealBody.parse({ stageId: S2 }))).resolves.toMatchObject({ id: D, stageId: S2 });
  });

  it('restore: deal = NULL with every fact true (a concurrent restore won) is a 404 Deal not found (AC0.2)', async () => {
    const h = setup();
    h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, pipelineActive: true, stageActive: true, deal: null }]);
    await expect(h.service.restore(admin, D, RestoreDealBody.parse({}))).rejects.toEqual(new NotFoundException('Deal not found'));
  });

  it('an ACTIVE deal whose stage and pipeline were deleted meanwhile still gets its view: 5 queries (AC0.3)', async () => {
    const h = setup();
    h.stage.findMany = (args: any) => (args.where.deletedAt === null ? [] : [stageRef]);
    h.pipeline.findMany = (args: any) => (args.where.deletedAt === null ? [] : [pipelineRef]);
    const view = await h.service.get(member, D);
    expect(view).toMatchObject({ stage: stageRef, pipeline: pipelineRef });
    expect(h.calls).toHaveLength(5); // deal + (stage, pipeline) active + (stage, pipeline) deleted
  });

  it('restore: Deal 404, Stage 404, other pipeline 409, Pipeline is deleted 409, Stage is deleted 409, in that order', async () => {
    const h = setup();
    const facts = (f: object) => h.queryRaw.mockResolvedValue([{ dealFound: true, stageFound: true, samePipeline: true, pipelineActive: true, stageActive: true, deal: json, ...f }]);
    const run = () => h.service.restore(admin, D, RestoreDealBody.parse({ stageId: S2 }));
    facts({ dealFound: false, stageFound: false, samePipeline: false, pipelineActive: false, stageActive: false });
    await expect(run()).rejects.toEqual(new NotFoundException('Deal not found'));
    facts({ stageFound: false, samePipeline: false, pipelineActive: false, stageActive: false });
    await expect(run()).rejects.toEqual(new NotFoundException('Stage not found'));
    facts({ samePipeline: false, pipelineActive: false, stageActive: false });
    await expect(run()).rejects.toEqual(new ConflictException('Stage belongs to another pipeline'));
    facts({ pipelineActive: false, stageActive: false });
    await expect(run()).rejects.toEqual(new ConflictException('Pipeline is deleted'));
    facts({ stageActive: false });
    await expect(run()).rejects.toEqual(new ConflictException('Stage is deleted'));
    facts({});
    await expect(run()).resolves.toMatchObject({ id: D });
    expect(lastSql(h).values).toEqual(expect.arrayContaining([WS, D, S2]));
    await h.service.restore(admin, D, RestoreDealBody.parse({}));
    expect(lastSql(h).values).toContain(null); // no stageId: the saved stage
  });

  it('update: whitelisted data only, absent keys are not written, null clears, the amount is a BigInt and the date a UTC date', async () => {
    const h = setup();
    await h.service.update(member, D, UpdateDealBody.parse({ title: 'X', notes: null, amountMinor: MAX_AMOUNT_MINOR, currency: 'EUR', expectedCloseDate: '2027-01-31', contactId: null }));
    expect(h.calls.find((c) => c.method === 'updateManyAndReturn')!.args).toMatchObject({
      where: { workspaceId: WS, deletedAt: null, id: D },
      data: { title: 'X', notes: null, amountMinor: BigInt(MAX_AMOUNT_MINOR), currency: 'EUR', expectedCloseDate: new Date('2027-01-31T00:00:00.000Z'), contactId: null },
    });
    const only = setup();
    await only.service.update(member, D, UpdateDealBody.parse({ amountMinor: null, currency: null, expectedCloseDate: null }));
    expect(only.calls.find((c) => c.method === 'updateManyAndReturn')!.args.data).toEqual({ amountMinor: null, currency: null, expectedCloseDate: null });
    expect(only.calls.map((c) => c.model)).not.toContain('contact'); // no reference in the body: no pre-check
  });

  it('update: the pre-checks run for the references of the body only; the deal 404 beats contact beats company; no write on the error path', async () => {
    const h = setup();
    h.contact.findFirst = null;
    h.company.findFirst = null;
    await expect(h.service.update(member, D, UpdateDealBody.parse({ contactId: C, companyId: O }))).rejects.toEqual(new NotFoundException('Contact not found'));
    h.deal.findFirst = null;
    await expect(h.service.update(member, D, UpdateDealBody.parse({ contactId: C, companyId: O }))).rejects.toEqual(new NotFoundException('Deal not found'));
    h.contact.findFirst = { id: C };
    h.deal.findFirst = row;
    await expect(h.service.update(member, D, UpdateDealBody.parse({ contactId: C, companyId: O }))).rejects.toEqual(new NotFoundException('Company not found'));
    expect(h.calls.map((c) => c.method)).not.toContain('updateManyAndReturn');
    const gone = setup();
    gone.deal.updateManyAndReturn = [];
    await expect(gone.service.update(member, D, UpdateDealBody.parse({ title: 'X' }))).rejects.toEqual(new NotFoundException('Deal not found'));
  });

  it('remove: sets deletedAt on an active deal of the workspace; count 0 is a 404', async () => {
    const h = setup();
    await expect(h.service.remove(admin, D)).resolves.toBeUndefined();
    expect(h.calls[0]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: null, id: D }, data: { deletedAt: expect.any(Date) } });
    h.deal.updateMany = { count: 0 };
    await expect(h.service.remove(admin, D)).rejects.toEqual(new NotFoundException('Deal not found'));
  });
});
