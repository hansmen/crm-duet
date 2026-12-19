import { randomUUID } from 'node:crypto';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { escapeLike } from '../common/escape-like.js';
import type { Page } from '../common/pagination.js';
import { scoped } from '../common/soft-delete.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { UPDATABLE, type CompanyView, type CreateCompanyBody, type ListCompaniesQuery, type UpdateCompanyBody } from './companies.schemas.js';

const SELECT = {
  id: true,
  name: true,
  website: true,
  industry: true,
  phone: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.CompanySelect;

type CompanyRow = Prisma.CompanyGetPayload<{ select: typeof SELECT }>;

const toView = (r: CompanyRow): CompanyView => ({
  ...r,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  deletedAt: r.deletedAt?.toISOString() ?? null,
});

const notFound = () => new NotFoundException('Company not found');

/**
 * Companies of a workspace (CRM-007, soft delete per ADR 0006). Every Prisma call is built from `scoped(workspaceId,
 * state)`; `findUnique` is never used. Writes are single conditional statements whose `where` carries the state the
 * operation starts from: no rows affected = 404 (not found, foreign, or in the wrong state), no read-then-write, no
 * interactive transaction. `deletedAt` is only ever written by `remove` and `restore`.
 */
@Injectable()
export class CompaniesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, q: ListCompaniesQuery): Promise<Page<CompanyView>> {
    // The trash needs admin+; checked here (after Zod, so a 400 comes first) because it depends on a query value.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const where: Prisma.CompanyWhereInput = {
      ...scoped(ctx.workspaceId, q.deleted === 'only' ? 'deleted' : 'active'),
      ...(q.q !== undefined && { name: { contains: escapeLike(q.q), mode: 'insensitive' } }),
      ...(q.industry !== undefined && { industry: q.industry }), // citext: case-insensitive equality, no wildcards
    };
    // Total order: the unique id ends it, in the same direction as the main key (the index is scanned one way).
    const [rows, total] = await Promise.all([
      this.prisma.company.findMany({
        where,
        orderBy: [{ [q.sort]: q.order }, { id: q.order }],
        skip: q.offset,
        take: q.limit,
        select: SELECT,
      }),
      this.prisma.company.count({ where }),
    ]);
    return { items: rows.map(toView), total, limit: q.limit, offset: q.offset };
  }

  async create(ctx: WorkspaceContext, b: CreateCompanyBody, idem?: IdempotencyClaim): Promise<CompanyView> {
    const id = randomUUID(); // generated here so that the idempotency commit knows it without a read (ADR 0014)
    const [row] = await auditedTransaction<[CompanyRow]>(
      this.prisma,
      ctx.userId,
      [
        this.prisma.company.create({
          data: {
            id,
            workspaceId: ctx.workspaceId,
            name: b.name,
            website: b.website ?? null,
            industry: b.industry ?? null,
            phone: b.phone ?? null,
            notes: b.notes ?? null,
          },
          select: SELECT,
        }),
      ],
      { idempotency: idem && { claim: idem, entity: 'company', resourceId: id } },
    );
    return toView(row);
  }

  async get(ctx: WorkspaceContext, id: string): Promise<CompanyView> {
    const row = await this.prisma.company.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: SELECT });
    if (!row) throw notFound();
    return toView(row);
  }

  async update(ctx: WorkspaceContext, id: string, b: UpdateCompanyBody): Promise<CompanyView> {
    // Explicit data from the whitelist and only the present keys (absent = no change, null = clear); never a spread.
    const data: Prisma.CompanyUpdateManyMutationInput = {};
    for (const key of UPDATABLE) if (b[key] !== undefined) Object.assign(data, { [key]: b[key] });
    const [rows] = await auditedTransaction<[CompanyRow[]]>(this.prisma, ctx.userId, [
      this.prisma.company.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId), id }, data, select: SELECT }),
    ]);
    if (rows.length !== 1) throw notFound();
    return toView(rows[0]!);
  }

  async remove(ctx: WorkspaceContext, id: string): Promise<void> {
    const [{ count }] = await auditedTransaction<[{ count: number }]>(this.prisma, ctx.userId, [
      this.prisma.company.updateMany({ where: { ...scoped(ctx.workspaceId), id }, data: { deletedAt: new Date() } }),
    ]);
    if (count !== 1) throw notFound();
  }

  async restore(ctx: WorkspaceContext, id: string): Promise<CompanyView> {
    const [rows] = await auditedTransaction<[CompanyRow[]]>(this.prisma, ctx.userId, [
      this.prisma.company.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId, 'deleted'), id }, data: { deletedAt: null }, select: SELECT }),
    ]);
    if (rows.length !== 1) throw notFound();
    return toView(rows[0]!);
  }
}
