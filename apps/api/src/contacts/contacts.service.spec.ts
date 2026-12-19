import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { auditAllow } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma } from '../../test/support/prisma-fake.js';
import { Prisma } from '../generated/prisma/client.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { ListContactsQuery } from './contacts.schemas.js';
import { CONTACT_EMAIL_UNIQUE, ContactsService, nameOrEmailMatches, orderOf } from './contacts.service.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const ID = '11111111-1111-4111-8111-111111111111';
const CO = '22222222-2222-4222-8222-222222222222';
const CO2 = '33333333-3333-4333-8333-333333333333';
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-14T10:00:00.000Z');
const row = {
  id: ID, firstName: 'Олена', lastName: null, email: null, phone: null, jobTitle: null, notes: null,
  companyId: null as string | null, createdAt: T0, updatedAt: T0, deletedAt: null,
};
const withCo = (companyId: string, id = ID) => ({ ...row, id, companyId });
const query = (q: Record<string, unknown> = {}) => ListContactsQuery.parse(q);

const p2002 = (index: string) =>
  new Prisma.PrismaClientKnownRequestError('dup', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '23505', constraint: { index } } } },
  });

/** `prisma.contact` and `prisma.company` are recording fakes behind the guarded Proxy: any other model/member throws (AC0.9). */
function setup() {
  const contact: Record<string, unknown> = {
    findMany: [row], count: 1, findFirst: row, create: row, updateManyAndReturn: [row], updateMany: { count: 1 },
  };
  const company: Record<string, unknown> = { findFirst: { id: CO }, findMany: [{ id: CO, name: 'Acme' }] };
  const { prisma, calls, delegates } = guardedPrisma({ contact, company }, { allow: auditAllow().allow });
  return { service: new ContactsService(prisma), calls, contact, company, delegates };
}
const callsOf = (calls: { model: string; method: string; args: any }[], model: string, method: string) =>
  calls.filter((c) => c.model === model && c.method === method);

describe('ContactsService soft-delete + tenant guard (ADR 0006/0007, AC0.9)', () => {
  const invocations: [string, (s: ContactsService) => Promise<unknown>][] = [
    ['list', (s) => s.list(admin, query())],
    ['list deleted=only', (s) => s.list(admin, query({ deleted: 'only' }))],
    ['list with q, email and companyId', (s) => s.list(member, query({ q: 'a b', email: 'x@y.test', companyId: CO }))],
    ['create', (s) => s.create(member, { firstName: 'A' })],
    ['create with companyId', (s) => s.create(member, { firstName: 'A', companyId: CO })],
    ['get', (s) => s.get(member, ID)],
    ['update', (s) => s.update(member, ID, { firstName: 'B' })],
    ['update with companyId', (s) => s.update(member, ID, { companyId: CO })],
    ['update with companyId (company error path)', async (s) => {
      // the company is not active: the contact lookup decides which 404
      await expect(s.update(member, ID, { companyId: CO })).rejects.toEqual(new NotFoundException('Company not found'));
    }],
    ['remove', (s) => s.remove(admin, ID)],
    ['restore', (s) => s.restore(admin, ID)],
  ];

  it.each(invocations)('%s: every Prisma call is scoped to the workspace and names a deletedAt state', async (name, run) => {
    const { service, calls, company, contact } = setup();
    if (name.includes('error path')) company.findFirst = null;
    // rows that carry a companyId make the service look the company up, so `withCompanies` runs under the guard too
    if (name.startsWith('list')) contact.findMany = [withCo(CO)];
    if (name === 'create with companyId') contact.create = withCo(CO);
    if (name === 'update with companyId') contact.updateManyAndReturn = [withCo(CO)];
    await run(service);
    expectScopedCalls(calls, WS, name);
  });

  it('the guarded fake rejects members the service must not use', async () => {
    const { prisma } = guardedPrisma({ contact: {}, company: {} });
    expect(() => (prisma as any).membership).toThrow(/Unexpected prisma\.membership access/);
    expect(() => (prisma as any).contact.findUnique({})).toThrow(/Unexpected prisma\.contact\.findUnique call/);
  });
});

describe('orderOf (BR10)', () => {
  it.each(['firstName', 'createdAt', 'updatedAt'] as const)('%s: plain key, id tail in the same direction', (sort) => {
    for (const order of ['asc', 'desc'] as const) expect(orderOf({ sort, order })).toEqual([{ [sort]: order }, { id: order }]);
  });
  it.each(['lastName', 'email'] as const)('%s: NULLs last in both directions', (sort) => {
    for (const order of ['asc', 'desc'] as const)
      expect(orderOf({ sort, order })).toEqual([{ [sort]: { sort: order, nulls: 'last' } }, { id: order }]);
  });
});

describe('nameOrEmailMatches (BR11, design 3.3)', () => {
  const ci = (field: string, op: string, v: string) => ({ [field]: { [op]: v, mode: 'insensitive' } });

  it('no space: first name, last name or email contains the text', () => {
    expect(nameOrEmailMatches('ов')).toEqual({
      OR: [ci('firstName', 'contains', 'ов'), ci('lastName', 'contains', 'ов'), ci('email', 'contains', 'ов')],
    });
  });

  it('one space adds the full-name branch: first ends with the left part, last starts with the right part', () => {
    expect(nameOrEmailMatches('олена ков').OR).toEqual([
      ci('firstName', 'contains', 'олена ков'),
      ci('lastName', 'contains', 'олена ков'),
      ci('email', 'contains', 'олена ков'),
      { ...ci('firstName', 'endsWith', 'олена'), ...ci('lastName', 'startsWith', 'ков') },
    ]);
  });

  it('every space gets its own branch (two spaces in a row too)', () => {
    const or = nameOrEmailMatches('a  b c').OR!;
    expect(or).toHaveLength(3 + 3);
    expect(or[3]).toEqual({ ...ci('firstName', 'endsWith', 'a'), ...ci('lastName', 'startsWith', ' b c') });
    expect(or[4]).toEqual({ ...ci('firstName', 'endsWith', 'a '), ...ci('lastName', 'startsWith', 'b c') });
    expect(or[5]).toEqual({ ...ci('firstName', 'endsWith', 'a  b'), ...ci('lastName', 'startsWith', 'c') });
  });

  it('escapes % _ \\ in every fragment', () => {
    const or = nameOrEmailMatches('a%_ b\\').OR!;
    expect(or[0]).toEqual(ci('firstName', 'contains', 'a\\%\\_ b\\\\'));
    expect(or[3]).toEqual({ ...ci('firstName', 'endsWith', 'a\\%\\_'), ...ci('lastName', 'startsWith', 'b\\\\') });
  });
});

describe('ContactsService.list', () => {
  it('AC4.1 defaults: active records, createdAt desc with an id tail, a page and a count of the same where', async () => {
    const { service, calls } = setup();
    await expect(service.list(member, query())).resolves.toEqual({
      items: [{ ...row, company: null, createdAt: T0.toISOString(), updatedAt: T0.toISOString(), deletedAt: null }],
      total: 1, limit: 20, offset: 0,
    });
    const find = callsOf(calls, 'contact', 'findMany')[0]!.args;
    expect(find.where).toEqual({ workspaceId: WS, deletedAt: null });
    expect(find.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect([find.skip, find.take]).toEqual([0, 20]);
    expect(callsOf(calls, 'contact', 'count')[0]!.args.where).toEqual(find.where);
  });

  it('AC4.20 deleted=only is the trash for admin and 403 for member before any database call', async () => {
    const { service, calls } = setup();
    await service.list(admin, query({ deleted: 'only' }));
    expect(callsOf(calls, 'contact', 'findMany')[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: { not: null } });
    const other = setup();
    await expect(other.service.list(member, query({ deleted: 'only' }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(other.calls).toHaveLength(0);
  });

  it('AC4.17 email is an exact match (citext equality); companyId requires an active company of the workspace', async () => {
    const { service, calls } = setup();
    await service.list(member, query({ email: ' A@B.test ', companyId: CO.toUpperCase() }));
    const where = callsOf(calls, 'contact', 'findMany')[0]!.args.where;
    expect(where).toEqual({
      workspaceId: WS, deletedAt: null, email: 'a@b.test', companyId: CO, company: { is: { workspaceId: WS, deletedAt: null } },
    });
  });

  it('empty q and email add no filter', async () => {
    const { service, calls } = setup();
    await service.list(member, query({ q: ' ', email: '' }));
    expect(callsOf(calls, 'contact', 'findMany')[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null });
  });

  it('AC4.26 reads the companies of a whole page with ONE scoped query; foreign/deleted ones come back as null', async () => {
    const { service, calls, contact, company } = setup();
    contact.findMany = [withCo(CO, 'a'), withCo(CO, 'b'), withCo(CO2, 'c'), { ...row, id: 'd' }];
    company.findMany = [{ id: CO, name: 'Acme' }]; // CO2 is deleted: scoped() does not return it
    const page = await service.list(member, query());
    expect(page.items.map((i) => i.company)).toEqual([{ id: CO, name: 'Acme' }, { id: CO, name: 'Acme' }, null, null]);
    expect(page.items.map((i) => i.companyId)).toEqual([CO, CO, CO2, null]);
    const lookups = callsOf(calls, 'company', 'findMany');
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.args).toEqual({ where: { workspaceId: WS, deletedAt: null, id: { in: [CO, CO2] } }, select: { id: true, name: true } });
  });

  it('does not query companies when no row has one', async () => {
    const { service, calls } = setup();
    await service.list(member, query());
    expect(callsOf(calls, 'company', 'findMany')).toHaveLength(0);
  });
});

describe('ContactsService.create', () => {
  it('stores the workspace from the context, null for absent optionals, and checks no company without companyId', async () => {
    const { service, calls } = setup();
    await service.create(member, { firstName: 'A' });
    expect(callsOf(calls, 'contact', 'create')[0]!.args.data).toEqual({
      id: expect.any(String),
      workspaceId: WS, firstName: 'A', lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: null,
    });
    expect(callsOf(calls, 'company', 'findFirst')).toHaveLength(0);
  });

  it('AC1.24 checks the company first; an unknown/foreign/deleted one is 404 and nothing is created', async () => {
    const { service, calls, company } = setup();
    company.findFirst = null;
    await expect(service.create(member, { firstName: 'A', companyId: CO })).rejects.toEqual(new NotFoundException('Company not found'));
    expect(callsOf(calls, 'contact', 'create')).toHaveLength(0);
    expect(callsOf(calls, 'company', 'findFirst')[0]!.args).toEqual({ where: { workspaceId: WS, deletedAt: null, id: CO }, select: { id: true } });
  });

  it('AC1.15 maps a P2002 of the active-email index to 409', async () => {
    const { service, contact } = setup();
    contact.create = () => { throw p2002(CONTACT_EMAIL_UNIQUE); };
    await expect(service.create(member, { firstName: 'A', email: 'a@b.test' })).rejects.toEqual(
      new ConflictException('Contact with this email already exists'),
    );
  });

  it('rethrows any other error (another unique index, a foreign key)', async () => {
    const { service, contact } = setup();
    const other = p2002('some_other_key');
    contact.create = () => { throw other; };
    await expect(service.create(member, { firstName: 'A' })).rejects.toBe(other);
    const fk = new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'test' });
    contact.create = () => { throw fk; };
    await expect(service.create(member, { firstName: 'A' })).rejects.toBe(fk);
  });

  it('returns the company object of the active company', async () => {
    const { service, contact } = setup();
    contact.create = withCo(CO);
    await expect(service.create(member, { firstName: 'A', companyId: CO })).resolves.toMatchObject({ companyId: CO, company: { id: CO, name: 'Acme' } });
  });
});

describe('ContactsService.get / remove / restore', () => {
  it('get: scoped findFirst; no row is 404 Contact not found', async () => {
    const { service, calls, contact } = setup();
    await service.get(member, ID);
    expect(callsOf(calls, 'contact', 'findFirst')[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: ID });
    contact.findFirst = null;
    await expect(service.get(member, ID)).rejects.toEqual(new NotFoundException('Contact not found'));
  });

  it('remove: one conditional updateMany on active rows; count != 1 is 404', async () => {
    const { service, calls, contact } = setup();
    await service.remove(admin, ID);
    const call = callsOf(calls, 'contact', 'updateMany')[0]!.args;
    expect(call.where).toEqual({ workspaceId: WS, deletedAt: null, id: ID });
    expect(call.data.deletedAt).toBeInstanceOf(Date);
    contact.updateMany = { count: 0 };
    await expect(service.remove(admin, ID)).rejects.toEqual(new NotFoundException('Contact not found'));
  });

  it('restore: acts on deleted rows only, clears deletedAt, 404 for no row', async () => {
    const { service, calls, contact } = setup();
    await service.restore(admin, ID);
    const call = callsOf(calls, 'contact', 'updateManyAndReturn')[0]!.args;
    expect(call.where).toEqual({ workspaceId: WS, deletedAt: { not: null }, id: ID });
    expect(call.data).toEqual({ deletedAt: null });
    contact.updateManyAndReturn = [];
    await expect(service.restore(admin, ID)).rejects.toEqual(new NotFoundException('Contact not found'));
  });

  it('AC6.12 restore maps the email unique violation to 409 and rethrows others', async () => {
    const { service, contact } = setup();
    contact.updateManyAndReturn = () => { throw p2002(CONTACT_EMAIL_UNIQUE); };
    await expect(service.restore(admin, ID)).rejects.toEqual(new ConflictException('Contact with this email already exists'));
    const other = p2002('x');
    contact.updateManyAndReturn = () => { throw other; };
    await expect(service.restore(admin, ID)).rejects.toBe(other);
  });
});

describe('ContactsService.update', () => {
  it('AC3 builds data from the whitelist and only the present keys; null clears; no spread', async () => {
    const { service, calls } = setup();
    await service.update(member, ID, { lastName: null, phone: '1' });
    expect(callsOf(calls, 'contact', 'updateManyAndReturn')[0]!.args.data).toEqual({ lastName: null, phone: '1' });
    expect(callsOf(calls, 'company', 'findFirst')).toHaveLength(0);
  });

  it('companyId: null unlinks without any company lookup', async () => {
    const { service, calls } = setup();
    await service.update(member, ID, { companyId: null });
    expect(callsOf(calls, 'contact', 'updateManyAndReturn')[0]!.args.data).toEqual({ companyId: null });
    expect(callsOf(calls, 'company', 'findFirst')).toHaveLength(0);
  });

  it('a companyId is checked again, even if it equals the stored one (D7), before the write', async () => {
    const { service, calls } = setup();
    await service.update(member, ID, { companyId: CO });
    expect(calls.slice(0, 2).map((c) => `${c.model}.${c.method}`)).toEqual(['company.findFirst', 'contact.updateManyAndReturn']);
    expect(callsOf(calls, 'contact', 'updateManyAndReturn')[0]!.args.data).toEqual({ companyId: CO });
  });

  it('AC3.14/3.15 an inactive company: the contact lookup picks the 404; the write never happens', async () => {
    const { service, calls, company, contact } = setup();
    company.findFirst = null;
    await expect(service.update(member, ID, { companyId: CO, firstName: 'B' })).rejects.toEqual(new NotFoundException('Company not found'));
    contact.findFirst = null;
    await expect(service.update(member, ID, { companyId: CO })).rejects.toEqual(new NotFoundException('Contact not found'));
    expect(callsOf(calls, 'contact', 'updateManyAndReturn')).toHaveLength(0);
    expect(callsOf(calls, 'contact', 'findFirst')[0]!.args).toEqual({ where: { workspaceId: WS, deletedAt: null, id: ID }, select: { id: true } });
  });

  it('no row updated is 404 Contact not found', async () => {
    const { service, contact } = setup();
    contact.updateManyAndReturn = [];
    await expect(service.update(member, ID, { firstName: 'B' })).rejects.toEqual(new NotFoundException('Contact not found'));
  });

  it('AC3.22 maps the email unique violation to 409; other errors are rethrown', async () => {
    const { service, contact } = setup();
    contact.updateManyAndReturn = () => { throw p2002(CONTACT_EMAIL_UNIQUE); };
    await expect(service.update(member, ID, { email: 'a@b.test' })).rejects.toEqual(new ConflictException('Contact with this email already exists'));
    const other = new Error('db down');
    contact.updateManyAndReturn = () => { throw other; };
    await expect(service.update(member, ID, { email: 'a@b.test' })).rejects.toBe(other);
  });
});

describe('nameOrEmailMatches split limit (CRM-035)', () => {
  it('AC13 a q with many spaces gives at most 3 + MAX_NAME_SPLITS conditions', async () => {
    const { nameOrEmailMatches, MAX_NAME_SPLITS } = await import('./contacts.service.js');
    const or = nameOrEmailMatches(Array.from({ length: 50 }, () => 'a').join(' ')).OR as unknown[];
    expect(or).toHaveLength(3 + MAX_NAME_SPLITS);
    expect((nameOrEmailMatches('ann lee').OR as unknown[]).length).toBe(4);
  });
});
