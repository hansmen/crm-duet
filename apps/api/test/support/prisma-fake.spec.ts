import { expectScopedCalls, guardedPrisma, recordingDelegate, type PrismaCall } from './prisma-fake.js';
import { loadRelations, loadSchemaModels, parseSchema } from './prisma-schema-relations.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const OTHER = '9d1f2c0b-2a3e-4d4c-9b5f-6a7b8c9d0e1f';
const call = (method: string, args: unknown, model = 'company'): PrismaCall => ({ model, method, args });

describe('recordingDelegate (AC0.1)', () => {
  it('records model, method and args and resolves the configured value', async () => {
    const journal: PrismaCall[] = [];
    const d = recordingDelegate('company', { findFirst: { id: 1 } }, journal);
    await expect(d.findFirst!({ where: {} })).resolves.toEqual({ id: 1 });
    expect(journal).toEqual([{ model: 'company', method: 'findFirst', args: { where: {} } }]);
  });

  it('reads results at call time and supports function values (return and throw)', async () => {
    const results: Record<string, unknown> = { findMany: [1], count: (a: { n: number }) => a.n, boom: () => { throw new Error('x'); } };
    const d = recordingDelegate('company', results);
    results.findMany = [2];
    await expect(d.findMany!({})).resolves.toEqual([2]);
    await expect(d.count!({ n: 7 })).resolves.toBe(7);
    await expect(d.boom!({})).rejects.toThrow('x');
  });

  it('a method without a value in results throws with the model and method name', () => {
    const d = recordingDelegate('company', { findMany: [] });
    expect(() => d.updateMany!({})).toThrow('Unexpected prisma.company.updateMany call');
  });
});

describe('guardedPrisma (AC0.3)', () => {
  it('records all delegates into one journal', async () => {
    const { prisma, calls } = guardedPrisma({ company: { findFirst: null }, contact: { count: 0 } });
    await (prisma as any).company.findFirst({ a: 1 });
    await (prisma as any).contact.count({ b: 2 });
    expect(calls.map((c) => `${c.model}.${c.method}`)).toEqual(['company.findFirst', 'contact.count']);
  });

  it('an undeclared delegate or $-member throws on access', () => {
    const { prisma } = guardedPrisma({ company: {} });
    for (const name of ['contact', 'membership', '$transaction', '$queryRaw']) {
      expect(() => (prisma as any)[name]).toThrow(`Unexpected prisma.${name} access`);
    }
  });

  it('allow passes the listed members through', () => {
    const tx = () => 'tx';
    const { prisma } = guardedPrisma({ company: {} }, { allow: { $transaction: tx } });
    expect((prisma as any).$transaction).toBe(tx);
    expect(() => (prisma as any).$queryRaw).toThrow('Unexpected prisma.$queryRaw access');
  });

  it('symbol keys and then read as undefined (not thenable, printable)', async () => {
    const { prisma } = guardedPrisma({ company: {} });
    expect((prisma as any).then).toBeUndefined();
    expect((prisma as any)[Symbol.toPrimitive]).toBeUndefined();
    await expect(Promise.resolve(prisma)).resolves.toBe(prisma);
    expect(() => String(Object.prototype.toString.call(prisma))).not.toThrow();
  });
});

describe('expectScopedCalls catches violations (AC0.2, AC0.4)', () => {
  const good = { where: { workspaceId: WS, deletedAt: null } };

  it('accepts scoped calls', () => {
    expect(() =>
      expectScopedCalls(
        [
          call('findMany', good),
          call('count', { where: { workspaceId: WS, deletedAt: { not: null } } }),
          call('create', { data: { workspaceId: WS, name: 'a' } }),
          call('createMany', { data: [{ workspaceId: WS }, { workspaceId: WS }] }),
        ],
        WS,
        'ok',
      ),
    ).not.toThrow();
  });

  it.each<[string, PrismaCall, RegExp]>([
    ['no workspaceId', call('findMany', { where: { deletedAt: null } }), /op: prisma\.company\.findMany .*workspaceId/],
    ['another workspace', call('findMany', { where: { workspaceId: OTHER, deletedAt: null } }), /workspaceId/],
    ['no deletedAt key', call('findFirst', { where: { workspaceId: WS } }), /op: prisma\.company\.findFirst .*deletedAt/],
    ['deletedAt undefined', call('count', { where: { workspaceId: WS, deletedAt: undefined } }), /deletedAt/],
    ['deletedAt a date', call('count', { where: { workspaceId: WS, deletedAt: new Date() } }), /deletedAt/],
    ['findUnique', call('findUnique', { where: { id: 'x' } }), /op: prisma\.company\.findUnique is forbidden/],
    ['findUniqueOrThrow', call('findUniqueOrThrow', good), /findUniqueOrThrow is forbidden/],
    ['upsert', call('upsert', good), /upsert is forbidden/],
    ['delete', call('delete', good), /delete is forbidden/],
    ['deleteMany', call('deleteMany', good), /deleteMany is forbidden/],
    ['create without workspaceId', call('create', { data: { name: 'a' } }), /op: prisma\.company\.create .*workspaceId/],
    ['create with deletedAt', call('create', { data: { workspaceId: WS, deletedAt: null } }), /must not set data\.deletedAt/],
    ['createMany with a foreign row', call('createMany', { data: [{ workspaceId: WS }, { workspaceId: OTHER }] }), /workspaceId/],
    ['a non-company model', call('findMany', { where: { deletedAt: null } }, 'contact'), /prisma\.contact\.findMany/],
  ])('%s', (_name, bad, message) => {
    expect(() => expectScopedCalls([call('findMany', good), bad], WS, 'op')).toThrow(message);
  });

  it('fails on an empty journal', () => {
    expect(() => expectScopedCalls([], WS, 'op')).toThrow(/op: no prisma calls/);
  });

  it('an undeclared delegate in a service surfaces as a failure instead of passing silently', () => {
    const { prisma } = guardedPrisma({ company: { findMany: [] } });
    expect(() => (prisma as any).contact.findMany({})).toThrow('Unexpected prisma.contact access');
  });
});

describe('prisma-schema-relations parser (CRM-037 Q9)', () => {
  it('finds relation fields by type (not by name), to-many flag, skips scalars, enums, comments and @@ lines', () => {
    const models = parseSchema(`
enum Kind {
  A
}
model Pipeline {
  id      String  @id
  kind    Kind
  // stages Stage[]
  stages  Stage[]
  owner   Owner?  @relation(fields: [ownerId], references: [id])
  ownerId String?
  deletedAt DateTime? @map("deleted_at")
  @@index([id])
}
model Stage {
  id String @id
}
model Owner {
  id String @id
}
`);
    expect([...models.keys()]).toEqual(['Pipeline', 'Stage', 'Owner']);
    expect([...models.get('Pipeline')!.relations]).toEqual([
      ['stages', { target: 'Stage', list: true }],
      ['owner', { target: 'Owner', list: false }],
    ]);
    expect(models.get('Pipeline')!.fields.has('deletedAt')).toBe(true);
    expect(models.get('Stage')!.fields.has('deletedAt')).toBe(false);
  });

  it('reads the real schema: contact.company is to-one, company.contacts to-many, workspaceId is a scalar', () => {
    const rel = loadRelations();
    expect(rel.get('Contact')!.get('company')).toBe('Company');
    expect(rel.get('Company')!.get('contacts')).toBe('Contact');
    expect(rel.get('Contact')!.has('workspaceId')).toBe(false);
    expect(loadSchemaModels().get('Company')!.relations.get('contacts')!.list).toBe(true);
  });
});

describe('expectScopedCalls relation guard (CRM-037 S0: AC0.1-0.4)', () => {
  const scoped = { workspaceId: WS, deletedAt: null };
  const read = (extra: Record<string, unknown>, model = 'contact') => call('findMany', { where: scoped, ...extra }, model);
  const run = (c: PrismaCall, opts?: Parameters<typeof expectScopedCalls>[3]) => expectScopedCalls([c], WS, 'op', opts);

  it.each<[string, PrismaCall, RegExp]>([
    ['include: true on a to-one', read({ include: { company: true } }), /op: prisma\.contact\.findMany: relation "company" in include is not scoped/],
    ['select of a to-one', read({ select: { company: { select: { name: true } } } }), /relation "company" in select/],
    ['to-many include without where', read({ include: { contacts: true } }, 'company'), /relation "contacts" in include/],
    ['to-many include with an unscoped where', read({ include: { contacts: { where: { deletedAt: null } } } }, 'company'), /relation "contacts" in include/],
    ['to-many include scoped by workspace only (soft-delete target)', read({ include: { contacts: { where: { workspaceId: WS } } } }, 'company'), /relation "contacts" in include/],
    ['to-many include scoped for another workspace', read({ include: { contacts: { where: { workspaceId: OTHER, deletedAt: null } } } }, 'company'), /relation "contacts" in include/],
    ['select at depth 2', read({ select: { id: true, contacts: { where: scoped, select: { company: { select: { id: true } } } } } }, 'company'), /relation "company" in select/],
    ['include at depth 2', read({ include: { contacts: { where: scoped, include: { company: true } } } }, 'company'), /relation "company" in include/],
    ['_count of a relation', read({ select: { _count: { select: { contacts: true } } } }, 'company'), /relation "contacts" in select/],
    ['_count with an unscoped where', read({ select: { _count: { select: { contacts: { where: { deletedAt: null } } } } } }, 'company'), /relation "contacts" in select/],
    ['_count: true counts every to-many relation unscoped', read({ select: { id: true, _count: true } }, 'company'), /relation "(contacts|deals)" in select/],
    ['_count: true under include', read({ include: { _count: true } }, 'company'), /relation "(contacts|deals)" in include/],
    ['_count: { select: true }', read({ select: { _count: { select: true } } }, 'company'), /relation "(contacts|deals)" in select/],
    ['orderBy a field of a to-one relation', read({ orderBy: { company: { name: 'asc' } } }), /relation "company" in orderBy/],
    ['orderBy a relation in an array', read({ orderBy: [{ createdAt: 'asc' }, { company: { name: 'asc' } }] }), /relation "company" in orderBy/],
    ['orderBy the _count of a to-many relation', read({ orderBy: { contacts: { _count: 'desc' } } }, 'company'), /relation "contacts" in orderBy/],
    ['orderBy a relation inside a select of a scoped relation', read({ select: { contacts: { where: scoped, orderBy: { company: { name: 'asc' } } } } }, 'company'), /relation "company" in orderBy/],
    ['some without workspaceId', read({ where: { ...scoped, contacts: { some: { firstName: 'x' } } } }, 'company'), /op: prisma\.company\.findMany: relation "contacts" in where/],
    ['none / every without workspaceId', read({ where: { ...scoped, contacts: { every: { deletedAt: null } } } }, 'company'), /relation "contacts" in where/],
    ['is without workspaceId', read({ where: { ...scoped, company: { is: { deletedAt: null } } } }), /relation "company" in where/],
    ['isNot without workspaceId', read({ where: { ...scoped, company: { isNot: { name: 'x' } } } }), /relation "company" in where/],
    ['a direct nested object', read({ where: { ...scoped, company: { name: 'x' } } }), /relation "company" in where/],
    ['workspaceId without deletedAt on a soft-delete target', read({ where: { ...scoped, company: { is: { workspaceId: WS } } } }), /relation "company" in where/],
    ['a deletedAt date on the target', read({ where: { ...scoped, company: { is: { workspaceId: WS, deletedAt: new Date() } } } }), /relation "company" in where/],
    ['relation filter in OR', read({ where: { ...scoped, OR: [{ firstName: 'a' }, { company: { is: { name: 'x' } } }] } }), /relation "company" in where/],
    ['relation filter in NOT', read({ where: { ...scoped, NOT: { company: { name: 'x' } } } }), /relation "company" in where/],
    ['relation filter in NOT inside AND inside OR (depth 3)', read({ where: { ...scoped, OR: [{ AND: [{ NOT: [{ company: { is: { name: 'x' } } }] }] }] } }), /relation "company" in where/],
    ['nested relation filter inside a scoped one', read({ where: { ...scoped, company: { is: { ...scoped, contacts: { some: { firstName: 'x' } } } } } }), /relation "contacts" in where/],
    ['connect in data', call('create', { data: { workspaceId: WS, company: { connect: { id: 'c' } } } }, 'contact'), /op: prisma\.contact\.create: relation "company" in data/],
    ['nested create in data', call('create', { data: { workspaceId: WS, contacts: { create: [{ firstName: 'a' }] } } }, 'company'), /relation "contacts" in data/],
    ['connectOrCreate in a createMany row', call('createMany', { data: [{ workspaceId: WS, company: { connectOrCreate: {} } }] }, 'contact'), /relation "company" in data/],
    ['disconnect in update data', call('updateMany', { where: scoped, data: { company: { disconnect: true } } }, 'contact'), /relation "company" in data/],
    ['set in update data', call('updateMany', { where: scoped, data: { contacts: { set: [] } } }, 'company'), /relation "contacts" in data/],
    ['select in updateManyAndReturn', call('updateManyAndReturn', { where: scoped, data: {}, include: { company: true } }, 'contact'), /relation "company" in include/],
    ['a model that is not in schema.prisma', call('findMany', { where: scoped }, 'nothing'), /model Nothing is not in schema\.prisma/],
  ])('catches: %s', (_name, bad) => {
    expect(() => run(bad)).toThrow(/relation|schema\.prisma/);
    expect(() => run(bad)).toThrow(_name === 'a model that is not in schema.prisma' ? /schema\.prisma/ : /is not scoped/);
  });

  it('the failure names the label, model, method, relation field and place', () => {
    expect(() => run(read({ include: { company: true } }))).toThrow('op: prisma.contact.findMany: relation "company" in include is not scoped');
  });

  it.each<[string, PrismaCall]>([
    ['a scoped to-many include', read({ include: { contacts: { where: scoped, orderBy: { id: 'asc' } } } }, 'company')],
    ['a scoped to-many select with { not: null }', read({ select: { id: true, contacts: { where: { workspaceId: WS, deletedAt: { not: null } }, select: { id: true } } } }, 'company')],
    ['_count with a scoped where', read({ select: { _count: { select: { contacts: { where: scoped } } } } }, 'company')],
    ['orderBy scalars only (also with undefined)', read({ orderBy: [{ createdAt: 'asc' }, { id: 'desc' }, { company: undefined }] })],
    ['_count: false and an empty _count select', read({ select: { id: true, _count: false } }, 'company')],
    ['scalar select only', read({ select: { id: true, companyId: true, firstName: false } })],
    ['is with workspaceId and deletedAt', read({ where: { ...scoped, company: { is: scoped } } })],
    ['to-many some with workspaceId and deletedAt { not: null }', read({ where: { ...scoped, contacts: { some: { workspaceId: WS, deletedAt: { not: null } } } } }, 'company')],
    ['a direct scoped nested object', read({ where: { ...scoped, company: scoped } })],
    ['relation absence tests (is: null, null)', read({ where: { ...scoped, company: null, OR: [{ company: { is: null } }] } })],
    ['scoped relation filters in AND / OR / NOT at depth', read({ where: { ...scoped, AND: [{ OR: [{ NOT: { company: { is: scoped } } }] }] } })],
    ['scalar companyId in create data', call('create', { data: { workspaceId: WS, companyId: 'c', firstName: 'a' } }, 'contact')],
    ['a relation key that is undefined in data', call('updateMany', { where: scoped, data: { company: undefined, firstName: 'x' } }, 'contact')],
  ])('passes: %s', (_name, good) => {
    expect(() => run(good)).not.toThrow();
  });

  it('allowRelations lifts the rule for exactly one <model>.<field> and needs a reason', () => {
    const toOne = read({ include: { company: true } });
    expect(() => run(toOne, { allowRelations: { 'contact.company': 'to-one: its target row is already pinned by the composite FK (ADR 0007)' } })).not.toThrow();
    // another model/field is not lifted
    expect(() => run(read({ include: { company: true } }, 'contact'), { allowRelations: { 'company.contacts': 'reason' } })).toThrow(/relation "company" in include/);
    expect(() => run(call('create', { data: { workspaceId: WS, company: { connect: {} } } }, 'contact'), { allowRelations: { 'contact.company': 'reason' } })).not.toThrow();
  });

  it('allowRelations lifts _count: true (every TO-MANY relation of the model; to-one need nothing) and orderBy of a relation', () => {
    const all = read({ select: { _count: true } }, 'company');
    expect(() => run(all, { allowRelations: { 'company.contacts': 'reason' } })).toThrow(/relation "deals" in select/);
    expect(() => run(all, { allowRelations: { 'company.contacts': 'reason', 'company.deals': 'reason' } })).toThrow(/relation "tasks" in select/);
    expect(() => run(all, { allowRelations: { 'company.contacts': 'reason', 'company.deals': 'reason', 'company.tasks': 'reason' } })).toThrow(/relation "activities" in select/);
    expect(() => run(all, { allowRelations: { 'company.contacts': 'reason', 'company.deals': 'reason', 'company.tasks': 'reason', 'company.activities': 'reason' } })).toThrow(/relation "attachments" in select/);
    expect(() => run(all, { allowRelations: { 'company.contacts': 'reason', 'company.deals': 'reason', 'company.tasks': 'reason', 'company.activities': 'reason', 'company.attachments': 'reason' } })).not.toThrow();
    // a model with only to-one relations (task): `_count: true` counts nothing, so it passes without allowRelations
    expect(() => run(read({ select: { _count: true } }, 'task'))).not.toThrow();
    const ordered = read({ orderBy: { company: { name: 'asc' } } });
    expect(() => run(ordered, { allowRelations: { 'contact.company': 'sorted by the name of its own company; the order leaks nothing' } })).not.toThrow();
  });

  it('an allowed relation is still walked inside (its own nested relations are not allowed)', () => {
    const nested = read({ include: { company: { include: { contacts: true } } } });
    expect(() => run(nested, { allowRelations: { 'contact.company': 'reason' } })).toThrow(/relation "contacts" in include/);
  });

  it('allowRelations without a reason, or for a non-relation, fails the helper itself', () => {
    const toOne = read({ include: { company: true } });
    expect(() => run(toOne, { allowRelations: { 'contact.company': '' } })).toThrow(/needs a reason/);
    expect(() => run(toOne, { allowRelations: { 'contact.company': '   ' } })).toThrow(/needs a reason/);
    expect(() => run(toOne, { allowRelations: { 'contact.firstName': 'reason' } })).toThrow(/not a relation of schema\.prisma/);
    expect(() => run(toOne, { allowRelations: { 'contakt.company': 'reason' } })).toThrow(/not a relation/);
  });

  it('the CRM-036 checks still run first (a relation never hides a missing workspaceId)', () => {
    expect(() => run(call('findMany', { where: { deletedAt: null }, include: { company: true } }, 'contact'))).toThrow(/where\.workspaceId is missing/);
  });

  it('count, aggregate, groupBy and updateMany use the same where rule (AC0.7)', () => {
    for (const method of ['count', 'aggregate', 'groupBy', 'updateMany', 'updateManyAndReturn']) {
      expect(() => run(call(method, { where: scoped }, 'contact'))).not.toThrow();
      expect(() => run(call(method, { where: { workspaceId: WS } }, 'contact'))).toThrow(/deletedAt/);
      expect(() => run(call(method, { where: { ...scoped, company: { is: { name: 'x' } } } }, 'contact'))).toThrow(/relation "company" in where/);
    }
  });

  it('$queryRaw / $executeRaw need an explicit allow in guardedPrisma (AC0.7)', () => {
    const { prisma } = guardedPrisma({ contact: {} });
    expect(() => (prisma as any).$queryRaw).toThrow('Unexpected prisma.$queryRaw access');
    expect(() => (prisma as any).$executeRaw).toThrow('Unexpected prisma.$executeRaw access');
  });
});
