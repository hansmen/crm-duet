import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { CompaniesService } from '../../src/companies/companies.service.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';

/**
 * The three races of ADR 0006 point 3 against PostgreSQL (CRM-007 AC3.13, AC5.9, AC6.8): conditional single
 * statements, no transactions. The service is called directly; every attempt runs concurrently with `Promise.all`.
 */
describe('CompaniesService races against PostgreSQL (CRM-007)', () => {
  let prisma: PrismaService;
  let service: CompaniesService;
  let ctx: WorkspaceContext;
  let workspaceId: string;

  beforeAll(() => {
    prisma = createTestPrisma();
    service = new CompaniesService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    ctx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
  });

  const newCompany = async (deleted = false) =>
    (await prisma.company.create({ data: { workspaceId, name: 'Acme', deletedAt: deleted ? new Date() : null } })).id;
  const settle = (promises: Promise<unknown>[]) => Promise.allSettled(promises);
  const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled');
  const notFound = (rs: PromiseSettledResult<unknown>[]) =>
    rs.filter((r) => r.status === 'rejected' && r.reason instanceof NotFoundException);

  it('AC3.13 PATCH vs DELETE x10: the delete wins, the patch is 200 or 404, nothing is resurrected', async () => {
    for (let i = 0; i < 10; i++) {
      const id = await newCompany();
      const [patch, del] = await settle([service.update(ctx, id, { name: `P${i}` }), service.remove(ctx, id)]);
      expect(del!.status).toBe('fulfilled');
      expect(patch!.status === 'fulfilled' || (patch as PromiseRejectedResult).reason instanceof NotFoundException).toBe(true);
      const row = await prisma.company.findUniqueOrThrow({ where: { id } });
      expect(row.deletedAt).not.toBeNull();
      expect(row.name).toBe(patch!.status === 'fulfilled' ? `P${i}` : 'Acme');
    }
  });

  it('AC5.9 five parallel DELETEs: exactly one succeeds, the rest are 404; deletedAt is set once', async () => {
    for (let i = 0; i < 3; i++) {
      const id = await newCompany();
      const results = await settle(Array.from({ length: 5 }, () => service.remove(ctx, id)));
      expect(ok(results)).toHaveLength(1);
      expect(notFound(results)).toHaveLength(4);
      expect((await prisma.company.findUniqueOrThrow({ where: { id } })).deletedAt).not.toBeNull();
    }
  });

  it('AC6.8 five parallel restores: exactly one succeeds, the rest are 404', async () => {
    for (let i = 0; i < 3; i++) {
      const id = await newCompany(true);
      const results = await settle(Array.from({ length: 5 }, () => service.restore(ctx, id)));
      expect(ok(results)).toHaveLength(1);
      expect(notFound(results)).toHaveLength(4);
      expect((await prisma.company.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
    }
  });

  it('ADR 0006 delete vs restore of the same record leaves a consistent state and never errors other than 404', async () => {
    const id = await newCompany();
    const results = await settle([service.remove(ctx, id), service.restore(ctx, id), service.remove(ctx, id)]);
    for (const r of results) expect(r.status === 'fulfilled' || r.reason instanceof NotFoundException).toBe(true);
    await expect(prisma.company.findUniqueOrThrow({ where: { id } })).resolves.toBeDefined();
  });
});
