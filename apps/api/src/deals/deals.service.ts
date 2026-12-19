import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { pipelineStagesLock } from '../common/advisory-locks.js';
import { escapeLike } from '../common/escape-like.js';
import type { Page } from '../common/pagination.js';
import { scoped, type RecordState } from '../common/soft-delete.js';
import { Prisma } from '../generated/prisma/client.js';
import type { IdempotencyCommit } from '../idempotency/idempotency-commit.js';
import type { IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import {
  createDealSql,
  moveDealSql,
  restoreDealSql,
  type CreateDealResult,
  type DealRow,
  type MoveDealResult,
  type RestoreDealResult,
} from './deal-statements.js';
import {
  COMPANY_NOT_FOUND_MESSAGE,
  CONTACT_NOT_FOUND_MESSAGE,
  DEAL_NOT_FOUND_MESSAGE,
  OTHER_PIPELINE_MESSAGE,
  PIPELINE_DELETED_MESSAGE,
  STAGE_DELETED_MESSAGE,
  STAGE_NOT_FOUND_MESSAGE,
} from './deals.constants.js';
import {
  UPDATABLE,
  type CreateDealBody,
  type DealView,
  type ListDealsQuery,
  type MoveDealBody,
  type RestoreDealBody,
  type UpdateDealBody,
} from './deals.schemas.js';

const SELECT = {
  id: true,
  pipelineId: true,
  stageId: true,
  title: true,
  amountMinor: true,
  currency: true,
  contactId: true,
  companyId: true,
  expectedCloseDate: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.DealSelect;

type PrismaDeal = Prisma.DealGetPayload<{ select: typeof SELECT }>;

const STAGE_SELECT = { id: true, name: true, type: true } as const;
const PIPELINE_SELECT = { id: true, name: true } as const;
type StageRef = Prisma.StageGetPayload<{ select: typeof STAGE_SELECT }>;
type PipelineRef = Prisma.PipelineGetPayload<{ select: typeof PIPELINE_SELECT }>;

const dealNotFound = () => new NotFoundException(DEAL_NOT_FOUND_MESSAGE);
const stageNotFound = () => new NotFoundException(STAGE_NOT_FOUND_MESSAGE);
const contactNotFound = () => new NotFoundException(CONTACT_NOT_FOUND_MESSAGE);
const companyNotFound = () => new NotFoundException(COMPANY_NOT_FOUND_MESSAGE);

const iso = (v: string | Date): string => new Date(v).toISOString();
const day = (v: Date): string => v.toISOString().slice(0, 10);
const dateOnly = (v: string): Date => new Date(`${v}T00:00:00.000Z`);

/** A Prisma row as the JSON a statement returns: number amount (safe by D5), `YYYY-MM-DD` date, ISO strings. */
function fromPrisma(r: PrismaDeal): DealRow {
  return {
    ...r,
    amountMinor: r.amountMinor === null ? null : Number(r.amountMinor),
    expectedCloseDate: r.expectedCloseDate === null ? null : day(r.expectedCloseDate),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt?.toISOString() ?? null,
  };
}

const NULLABLE_SORTS: ReadonlySet<string> = new Set(['amountMinor', 'expectedCloseDate']);

/**
 * Total order (AC2.4): the main key, NULLs always last for the nullable keys (both directions), and the unique id ending
 * it in the same direction (the index is scanned one way).
 */
export function orderOf(q: Pick<ListDealsQuery, 'sort' | 'order'>): Prisma.DealOrderByWithRelationInput[] {
  const main: Prisma.DealOrderByWithRelationInput = NULLABLE_SORTS.has(q.sort)
    ? { [q.sort]: { sort: q.order, nulls: 'last' } }
    : { [q.sort]: q.order };
  return [main, { id: q.order }];
}

/**
 * Deals of a workspace (CRM-040, ADR 0006/0007/0008). Every Prisma call is built from `scoped(workspaceId, state)`
 * (deals AND the stages, pipelines, contacts and companies read for the view); `findUnique` is never used.
 *  - Writes that PUT an active deal into a stage (create, move, restore) are the batch
 *    `[pipelineStagesLock(shared), gated statement]` at READ COMMITTED: the lock key is read in SQL from a row of this
 *    workspace; stage/pipeline deletion holds the same key exclusively and checks `noDeals`, so a deal can never end up in
 *    a deleted stage (I-D). Shared locks do not conflict, so deal writers of one pipeline run in parallel.
 *  - PATCH never changes the stage (400 in the schema) and DELETE only shrinks the set of active deals: no lock (D4).
 *  - Projection without N+1: `withRefs` loads the stages, pipelines, contacts and companies of a whole page with one
 *    scoped query each (ADR 0007 point 3). A deleted contact/company is `null` in the view, its id is kept.
 * No interactive transaction.
 */
@Injectable()
export class DealsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, q: ListDealsQuery): Promise<Page<DealView>> {
    // The trash needs admin+; checked here (after Zod, so a 400 comes first) because it depends on a query value.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const state: RecordState = q.deleted === 'only' ? 'deleted' : 'active';
    const ws = ctx.workspaceId;
    const where: Prisma.DealWhereInput = {
      ...scoped(ws, state),
      ...(q.q !== undefined && { title: { contains: escapeLike(q.q), mode: 'insensitive' as const } }),
      ...(q.pipelineId !== undefined && { pipelineId: q.pipelineId }),
      ...(q.stageId !== undefined && { stageId: q.stageId }),
      // status = the type of the stage; in the trash the stage may be deleted, so both states are accepted there
      ...(q.status !== undefined &&
        (state === 'active'
          ? { stage: { is: { ...scoped(ws), type: q.status } } }
          : { OR: [{ stage: { is: { ...scoped(ws), type: q.status } } }, { stage: { is: { ...scoped(ws, 'deleted'), type: q.status } } }] })),
      // only deals of an ACTIVE contact / company of this workspace; a foreign/unknown/deleted one is an empty page
      ...(q.contactId !== undefined && { contactId: q.contactId, contact: { is: scoped(ws) } }),
      ...(q.companyId !== undefined && { companyId: q.companyId, company: { is: scoped(ws) } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.deal.findMany({ where, orderBy: orderOf(q), skip: q.offset, take: q.limit, select: SELECT }),
      this.prisma.deal.count({ where }),
    ]);
    return { items: await this.withRefs(ctx, rows.map(fromPrisma)), total, limit: q.limit, offset: q.offset };
  }

  async get(ctx: WorkspaceContext, id: string): Promise<DealView> {
    const row = await this.prisma.deal.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: SELECT });
    if (!row) throw dealNotFound();
    return (await this.withRefs(ctx, [fromPrisma(row)]))[0]!;
  }

  async create(ctx: WorkspaceContext, actorId: string, b: CreateDealBody, idem?: IdempotencyClaim): Promise<DealView> {
    const id = randomUUID(); // generated here so that the idempotency commit knows it without a read (ADR 0014)
    const [, rows] = await this.batch(
      ctx,
      idem && { claim: idem, entity: 'deal', resourceId: id },
      pipelineStagesLock(this.prisma, ctx.workspaceId, { stageId: b.stageId }, 'shared'),
      this.prisma.$queryRaw<CreateDealResult[]>(
        createDealSql(
          ctx.workspaceId,
          {
            title: b.title,
            stageId: b.stageId,
            amountMinor: b.amountMinor ?? null,
            currency: b.currency ?? null,
            contactId: b.contactId ?? null,
            companyId: b.companyId ?? null,
            expectedCloseDate: b.expectedCloseDate ?? null,
            notes: b.notes ?? null,
          },
          new Date(),
          actorId,
          id,
        ),
      ),
    );
    const f = rows[0]!;
    if (!f.stageFound) throw stageNotFound();
    if (!f.contactFound) throw contactNotFound();
    if (!f.companyFound) throw companyNotFound();
    return (await this.withRefs(ctx, [f.deal!]))[0]!;
  }

  /**
   * The pre-check of the contact/company runs before the write and is not atomic with it: a contact deleted in between
   * stays linked to the deal and reads as `null` — accepted by ADR 0007 point 2 (CRM-040 minor 3).
   */
  async update(ctx: WorkspaceContext, id: string, b: UpdateDealBody): Promise<DealView> {
    const [contactOk, companyOk] = await Promise.all([
      typeof b.contactId === 'string' ? this.activeContact(ctx, b.contactId) : true,
      typeof b.companyId === 'string' ? this.activeCompany(ctx, b.companyId) : true,
    ]);
    if (!contactOk || !companyOk) {
      // Error path only: the deal is reported first (ADR 0007 point 2), then the contact, then the company.
      const exists = await this.prisma.deal.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: { id: true } });
      throw !exists ? dealNotFound() : !contactOk ? contactNotFound() : companyNotFound();
    }
    // Explicit data from the whitelist and only the present keys (absent = no change, null = clear); never a spread.
    const data: Prisma.DealUpdateManyMutationInput & { contactId?: string | null; companyId?: string | null } = {};
    for (const key of UPDATABLE) {
      const v = b[key];
      if (v === undefined) continue;
      if (key === 'amountMinor') data.amountMinor = v === null ? null : BigInt(v as number);
      else if (key === 'expectedCloseDate') data.expectedCloseDate = v === null ? null : dateOnly(v as string);
      else Object.assign(data, { [key]: v });
    }
    const [rows] = await auditedTransaction<[PrismaDeal[]]>(this.prisma, ctx.userId, [
      this.prisma.deal.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId), id }, data, select: SELECT }),
    ]);
    if (rows.length !== 1) throw dealNotFound();
    return (await this.withRefs(ctx, rows.map(fromPrisma)))[0]!;
  }

  async move(ctx: WorkspaceContext, actorId: string, id: string, b: MoveDealBody): Promise<DealView> {
    const [, rows] = await this.batch(
      ctx,
      undefined,
      pipelineStagesLock(this.prisma, ctx.workspaceId, { dealId: id }, 'shared'),
      this.prisma.$queryRaw<MoveDealResult[]>(moveDealSql(ctx.workspaceId, id, b.stageId, new Date(), actorId)),
    );
    const f = rows[0]!;
    if (!f.dealFound) throw dealNotFound();
    if (!f.stageFound) throw stageNotFound();
    if (!f.samePipeline) throw new ConflictException(OTHER_PIPELINE_MESSAGE);
    let deal = f.deal;
    if (deal === null) {
      // Safeguard only: the statement locks the row (FOR UPDATE), so a concurrent writer cannot get between the facts and
      // the update; if the row is nevertheless gone or changed, answer with the actual row.
      const row = await this.prisma.deal.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: SELECT });
      if (!row) throw dealNotFound();
      deal = fromPrisma(row);
    }
    return (await this.withRefs(ctx, [deal]))[0]!;
  }

  async remove(ctx: WorkspaceContext, id: string): Promise<void> {
    const [{ count }] = await auditedTransaction<[{ count: number }]>(this.prisma, ctx.userId, [
      this.prisma.deal.updateMany({ where: { ...scoped(ctx.workspaceId), id }, data: { deletedAt: new Date() } }),
    ]);
    if (count !== 1) throw dealNotFound();
  }

  async restore(ctx: WorkspaceContext, id: string, b: RestoreDealBody): Promise<DealView> {
    const [, rows] = await this.batch(
      ctx,
      undefined,
      pipelineStagesLock(this.prisma, ctx.workspaceId, { dealId: id }, 'shared'),
      this.prisma.$queryRaw<RestoreDealResult[]>(restoreDealSql(ctx.workspaceId, id, b.stageId ?? null, new Date())),
    );
    const f = rows[0]!;
    if (!f.dealFound) throw dealNotFound();
    if (!f.stageFound) throw stageNotFound();
    if (!f.samePipeline) throw new ConflictException(OTHER_PIPELINE_MESSAGE);
    if (!f.pipelineActive) throw new ConflictException(PIPELINE_DELETED_MESSAGE);
    if (!f.stageActive) throw new ConflictException(STAGE_DELETED_MESSAGE);
    if (f.deal === null) throw dealNotFound(); // a concurrent restore won: the deal is no longer in the trash
    return (await this.withRefs(ctx, [f.deal]))[0]!;
  }

  /** `[lock, statement]` at READ COMMITTED: the snapshot of the statement is taken after the lock (CRM-006 S1). */
  private batch<T>(
    ctx: WorkspaceContext,
    idempotency: IdempotencyCommit | undefined,
    lock: Prisma.PrismaPromise<number>,
    statement: Prisma.PrismaPromise<T[]>,
  ): Promise<[number, T[]]> {
    return auditedTransaction<[number, T[]]>(this.prisma, ctx.userId, [lock, statement], { readCommitted: true, idempotency });
  }

  private async activeContact(ctx: WorkspaceContext, contactId: string): Promise<boolean> {
    const c = await this.prisma.contact.findFirst({ where: { ...scoped(ctx.workspaceId), id: contactId }, select: { id: true } });
    return c !== null;
  }

  private async activeCompany(ctx: WorkspaceContext, companyId: string): Promise<boolean> {
    const c = await this.prisma.company.findFirst({ where: { ...scoped(ctx.workspaceId), id: companyId }, select: { id: true } });
    return c !== null;
  }

  /**
   * The views of a page of deals with at most four scoped queries (stages, pipelines, contacts, companies; none when no
   * row needs it) plus, only when some stage/pipeline is not among the active ones (trash, or deleted meanwhile), one
   * more for the stages and one for the pipelines that are deleted (D9, CRM-038 AC0.3).
   * A deleted or foreign contact/company is never loaded, so it cannot leak its name: `null`. A stage or pipeline that
   * cannot be found in either state breaks the reference invariant: a 500 (`Error`), never a half view.
   */
  private async withRefs(ctx: WorkspaceContext, rows: DealRow[]): Promise<DealView[]> {
    const ws = ctx.workspaceId;
    const ids = (pick: (r: DealRow) => string | null) => [...new Set(rows.flatMap((r) => pick(r) ?? []))];
    const stageIds = ids((r) => r.stageId);
    const pipelineIds = ids((r) => r.pipelineId);
    const contactIds = ids((r) => r.contactId);
    const companyIds = ids((r) => r.companyId);
    const [stages, pipelines, contacts, companies] = await Promise.all([
      stageIds.length ? this.prisma.stage.findMany({ where: { ...scoped(ws), id: { in: stageIds } }, select: STAGE_SELECT }) : [],
      pipelineIds.length ? this.prisma.pipeline.findMany({ where: { ...scoped(ws), id: { in: pipelineIds } }, select: PIPELINE_SELECT }) : [],
      contactIds.length
        ? this.prisma.contact.findMany({ where: { ...scoped(ws), id: { in: contactIds } }, select: { id: true, firstName: true, lastName: true } })
        : [],
      companyIds.length ? this.prisma.company.findMany({ where: { ...scoped(ws), id: { in: companyIds } }, select: { id: true, name: true } }) : [],
    ]);
    const stageById = new Map(stages.map((s) => [s.id, s]));
    const pipelineById = new Map(pipelines.map((p) => [p.id, p]));
    await this.addDeletedStagesAndPipelines(ws, stageIds, pipelineIds, stageById, pipelineById);
    const contactById = new Map(contacts.map((c) => [c.id, c]));
    const companyById = new Map(companies.map((c) => [c.id, c]));
    return rows.map((r) => {
      const stage = stageById.get(r.stageId);
      const pipeline = pipelineById.get(r.pipelineId);
      if (!stage || !pipeline) throw new Error('deal reference invariant');
      return {
        id: r.id,
        title: r.title,
        pipelineId: r.pipelineId,
        pipeline: { id: pipeline.id, name: pipeline.name },
        stageId: r.stageId,
        stage: { id: stage.id, name: stage.name, type: stage.type },
        status: stage.type,
        amountMinor: r.amountMinor,
        currency: r.currency,
        contactId: r.contactId,
        contact: r.contactId ? (contactById.get(r.contactId) ?? null) : null,
        companyId: r.companyId,
        company: r.companyId ? (companyById.get(r.companyId) ?? null) : null,
        expectedCloseDate: r.expectedCloseDate,
        notes: r.notes,
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
        deletedAt: r.deletedAt === null ? null : iso(r.deletedAt),
      };
    });
  }

  /**
   * A stage/pipeline missing among the active ones is read from the deleted: the trash shows such deals (D9), and an
   * active deal can meet one deleted between the write and this projection (CRM-038 AC0.3). Fills the maps in place;
   * one that is still missing is left out (the caller answers 500).
   */
  private async addDeletedStagesAndPipelines(
    ws: string,
    stageIds: string[],
    pipelineIds: string[],
    stageById: Map<string, StageRef>,
    pipelineById: Map<string, PipelineRef>,
  ): Promise<void> {
    const missingStages = stageIds.filter((id) => !stageById.has(id));
    const missingPipelines = pipelineIds.filter((id) => !pipelineById.has(id));
    const [deletedStages, deletedPipelines] = await Promise.all([
      missingStages.length
        ? this.prisma.stage.findMany({ where: { ...scoped(ws, 'deleted'), id: { in: missingStages } }, select: STAGE_SELECT })
        : [],
      missingPipelines.length
        ? this.prisma.pipeline.findMany({ where: { ...scoped(ws, 'deleted'), id: { in: missingPipelines } }, select: PIPELINE_SELECT })
        : [],
    ]);
    for (const s of deletedStages) stageById.set(s.id, s);
    for (const p of deletedPipelines) pipelineById.set(p.id, p);
  }
}
