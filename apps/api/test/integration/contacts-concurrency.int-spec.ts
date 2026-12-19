import { ConflictException, NotFoundException } from '@nestjs/common';
import { CompaniesService } from '../../src/companies/companies.service.js';
import { CreateContactBody, ListContactsQuery, UpdateContactBody } from '../../src/contacts/contacts.schemas.js';
import { ContactsService } from '../../src/contacts/contacts.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';

const CONFLICT = 'Contact with this email already exists';

/**
 * The races of CRM-036 (AC1.32, AC1.33, AC3.21-3.23, AC5.10, AC6.11-6.13, AC8.9) against PostgreSQL: the partial unique
 * index and conditional single statements, no transactions and no locks. The services are called directly; every
 * attempt of a round runs concurrently with `Promise.allSettled`. Any outcome other than the documented ones
 * (200/201/204, ConflictException, NotFoundException) is a failure: a raw Prisma error would be a 500.
 */
describe('ContactsService races against PostgreSQL (CRM-036)', () => {
  let prisma: PrismaService;
  let contacts: ContactsService;
  let companies: CompaniesService;
  let ctx: WorkspaceContext;
  let workspaceId: string;

  beforeAll(() => {
    prisma = createTestPrisma();
    contacts = new ContactsService(prisma);
    companies = new CompaniesService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    ctx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
  });

  const settle = (promises: Promise<unknown>[]) => Promise.allSettled(promises);
  const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled');
  const reasons = (rs: PromiseSettledResult<unknown>[]) => rs.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
  const conflicts = (rs: PromiseSettledResult<unknown>[]) => reasons(rs).filter((e) => e instanceof ConflictException);
  const notFound = (rs: PromiseSettledResult<unknown>[]) => reasons(rs).filter((e) => e instanceof NotFoundException);
  /** Every rejection is a 409 or a 404 (a raw Prisma error would be a 500). */
  const onlyHttp = (rs: PromiseSettledResult<unknown>[]) => {
    for (const e of reasons(rs)) expect(e instanceof ConflictException || e instanceof NotFoundException, String(e)).toBe(true);
  };
  const create = (body: Record<string, unknown>) => contacts.create(ctx, CreateContactBody.parse(body));
  const seed = (data: Record<string, unknown> = {}) =>
    prisma.contact.create({ data: { workspaceId, firstName: 'X', ...data } });
  const activeWithEmail = (email: string) => prisma.contact.count({ where: { workspaceId, email, deletedAt: null } });

  it('AC1.32 parallel creates of one email (any case/padding): exactly one 201, the rest 409', async () => {
    const variants = [(e: string) => e, (e: string) => e.toUpperCase(), (e: string) => ` ${e} `, (e: string) => `${e[0]!.toUpperCase()}${e.slice(1)}`, (e: string) => e, (e: string) => e.toUpperCase(), (e: string) => ` ${e.toUpperCase()}`];
    for (let round = 0; round < 5; round++) {
      const email = `race${round}@b.test`;
      const results = await settle(variants.map((v) => create({ firstName: 'R', email: v(email) })));
      expect(ok(results)).toHaveLength(1);
      expect(conflicts(results)).toHaveLength(variants.length - 1);
      for (const c of conflicts(results)) expect((c as ConflictException).message).toBe(CONFLICT);
      onlyHttp(results);
      expect(await activeWithEmail(email)).toBe(1);
    }
  });

  it('AC1.33 parallel creates without an email: all succeed', async () => {
    const results = await settle(Array.from({ length: 8 }, () => create({ firstName: 'N' })));
    expect(ok(results)).toHaveLength(8);
    expect(await prisma.contact.count({ where: { workspaceId } })).toBe(8);
  });

  it('AC3.21 PATCH vs DELETE x10: the delete wins, the patch is 200 or 404, nothing is resurrected', async () => {
    for (let i = 0; i < 10; i++) {
      const x = await seed();
      const [patch, del] = await settle([contacts.update(ctx, x.id, UpdateContactBody.parse({ firstName: `P${i}` })), contacts.remove(ctx, x.id)]);
      expect(del!.status).toBe('fulfilled');
      expect(patch!.status === 'fulfilled' || (patch as PromiseRejectedResult).reason instanceof NotFoundException).toBe(true);
      const row = await prisma.contact.findUniqueOrThrow({ where: { id: x.id } });
      expect(row.deletedAt).not.toBeNull();
      expect(row.firstName).toBe(patch!.status === 'fulfilled' ? `P${i}` : 'X');
    }
  });

  it('AC3.22 PATCH of two contacts to one email (other case): exactly one 200 and one 409', async () => {
    for (let i = 0; i < 5; i++) {
      const [x, y] = [await seed(), await seed()];
      const email = `same${i}@b.test`;
      const results = await settle([
        contacts.update(ctx, x.id, UpdateContactBody.parse({ email })),
        contacts.update(ctx, y.id, UpdateContactBody.parse({ email: email.toUpperCase() })),
      ]);
      expect(ok(results)).toHaveLength(1);
      expect(conflicts(results)).toHaveLength(1);
      onlyHttp(results);
      expect(await activeWithEmail(email)).toBe(1);
    }
  });

  it('AC3.23 PATCH companyId vs DELETE of the company x10: the patch is 200 or 404 Company not found, never anything else', async () => {
    for (let i = 0; i < 10; i++) {
      const c = await prisma.company.create({ data: { workspaceId, name: `C${i}` } });
      const x = await seed();
      const [patch, del] = await settle([contacts.update(ctx, x.id, UpdateContactBody.parse({ companyId: c.id })), companies.remove(ctx, c.id)]);
      expect(del!.status).toBe('fulfilled');
      if (patch!.status === 'fulfilled') {
        const view = (patch as PromiseFulfilledResult<{ company: { id: string } | null }>).value;
        expect(view.company === null || view.company.id === c.id).toBe(true);
        expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).companyId).toBe(c.id);
      } else {
        const reason = (patch as PromiseRejectedResult).reason as NotFoundException;
        expect(reason).toBeInstanceOf(NotFoundException);
        expect(reason.message).toBe('Company not found');
        expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).companyId).toBeNull();
      }
    }
  });

  it('AC5.10 five parallel DELETEs: exactly one succeeds, the rest are 404; deletedAt is set once', async () => {
    for (let i = 0; i < 3; i++) {
      const x = await seed();
      const results = await settle(Array.from({ length: 5 }, () => contacts.remove(ctx, x.id)));
      expect(ok(results)).toHaveLength(1);
      expect(notFound(results)).toHaveLength(4);
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).deletedAt).not.toBeNull();
    }
  });

  it('AC6.11 five parallel restores: exactly one succeeds, the rest are 404', async () => {
    for (let i = 0; i < 3; i++) {
      const x = await seed({ deletedAt: new Date() });
      const results = await settle(Array.from({ length: 5 }, () => contacts.restore(ctx, x.id)));
      expect(ok(results)).toHaveLength(1);
      expect(notFound(results)).toHaveLength(4);
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).deletedAt).toBeNull();
    }
  });

  it('AC6.12 restore vs create of the same email x10: exactly one wins, the other is a 409, one active row', async () => {
    for (let i = 0; i < 10; i++) {
      const email = `r${i}@b.test`;
      const x = await seed({ email, deletedAt: new Date() });
      const results = await settle([contacts.restore(ctx, x.id), create({ firstName: 'New', email })]);
      expect(ok(results)).toHaveLength(1);
      expect(conflicts(results)).toHaveLength(1);
      onlyHttp(results);
      expect(await activeWithEmail(email)).toBe(1);
    }
  });

  it('AC6.13 restore of two deleted contacts with one email x5: exactly one 200 and one 409; the loser stays deleted', async () => {
    for (let i = 0; i < 5; i++) {
      const email = `d${i}@b.test`;
      const [x1, x2] = [await seed({ email, deletedAt: new Date() }), await seed({ email, deletedAt: new Date() })];
      const results = await settle([contacts.restore(ctx, x1.id), contacts.restore(ctx, x2.id)]);
      expect(ok(results)).toHaveLength(1);
      expect(conflicts(results)).toHaveLength(1);
      onlyHttp(results);
      expect(await activeWithEmail(email)).toBe(1);
      expect(await prisma.contact.count({ where: { workspaceId, email, deletedAt: { not: null } } })).toBe(1);
    }
  });

  it('AC8.9 create with companyId vs DELETE of the company x10: 201 (company object or null) or 404 Company not found, never a 500', async () => {
    for (let i = 0; i < 10; i++) {
      const c = await prisma.company.create({ data: { workspaceId, name: `C${i}` } });
      const [made, del] = await settle([create({ firstName: `K${i}`, companyId: c.id }), companies.remove(ctx, c.id)]);
      expect(del!.status).toBe('fulfilled');
      const rows = await prisma.contact.findMany({ where: { workspaceId, firstName: `K${i}` } });
      if (made!.status === 'fulfilled') {
        const view = (made as PromiseFulfilledResult<{ id: string; companyId: string; company: { id: string; name: string } | null }>).value;
        expect(view.companyId).toBe(c.id);
        expect(view.company === null || view.company.id === c.id).toBe(true);
        expect(rows).toHaveLength(1);
        const page = await contacts.list(ctx, ListContactsQuery.parse({ limit: '100', q: `K${i}` }));
        expect(page.items.map((it) => it.id)).toContain(view.id);
      } else {
        const reason = (made as PromiseRejectedResult).reason as NotFoundException;
        expect(reason).toBeInstanceOf(NotFoundException);
        expect(reason.message).toBe('Company not found');
        expect(rows).toHaveLength(0);
      }
    }
  });
});
