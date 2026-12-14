import { expectScopedCalls, guardedPrisma, recordingDelegate, type PrismaCall } from './prisma-fake.js';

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
