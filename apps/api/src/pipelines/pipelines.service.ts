import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { pipelineStagesLock, workspacePipelinesLock } from '../common/advisory-locks.js';
import { isUniqueViolation } from '../common/prisma-errors.js';
import { scoped } from '../common/soft-delete.js';
import { Prisma } from '../generated/prisma/client.js';
import type { IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { DEFAULT_PIPELINE, stageArrays } from './default-pipeline.js';
import {
  createPipelineSql,
  deletePipelineSql,
  restorePipelineSql,
  type CreatePipelineResult,
  type DeletePipelineResult,
  type RestorePipelineResult,
} from './pipeline-statements.js';
import {
  PIPELINE_HAS_DEALS_MESSAGE,
  PIPELINE_LIMIT_MESSAGE,
  PIPELINE_NAME_MESSAGE,
  PIPELINE_NAME_UNIQUE,
} from './pipelines.constants.js';
import type {
  CreatePipelineBody,
  ListPipelinesQuery,
  PipelineList,
  PipelineView,
  StageView,
  UpdatePipelineBody,
} from './pipelines.schemas.js';
import { PIPELINE_SELECT, STAGE_SELECT, toPipelineView, toStageView } from './pipelines.views.js';

type PipelineRecord = Prisma.PipelineGetPayload<{ select: typeof PIPELINE_SELECT }>;

const pipelineNotFound = () => new NotFoundException('Pipeline not found');

/**
 * Pipelines of a workspace (CRM-037, soft delete per ADR 0006, ordered child collection per ADR 0008). Reads and the
 * simple writes are Prisma calls built from `scoped(workspaceId, state)`; the writes that must respect the limit of
 * 10 active pipelines and the active name (create, rename, restore) are a batch `[workspacePipelinesLock, statement]`
 * at READ COMMITTED: the statement takes its snapshot AFTER the lock (CRM-006 spike S1), so concurrent writers
 * serialize. No interactive transaction. Refusals (404/409/400) come from the facts row of the same statement.
 */
@Injectable()
export class PipelinesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, q: ListPipelinesQuery): Promise<PipelineList> {
    // The trash needs admin+; checked here (after Zod, so a 400 comes first) because it depends on a query value.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const deleted = q.deleted === 'only';
    const where = scoped(ctx.workspaceId, deleted ? 'deleted' : 'active');
    // Total orders (ADR 0005 rule 3); the trash is unbounded, so the page (limit <= 100) also bounds `withStages`.
    const [rows, total] = await Promise.all([
      this.prisma.pipeline.findMany({
        where,
        orderBy: deleted ? [{ deletedAt: 'desc' }, { id: 'desc' }] : [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: q.offset,
        take: q.limit,
        select: PIPELINE_SELECT,
      }),
      this.prisma.pipeline.count({ where }),
    ]);
    return { items: await this.withStages(ctx, rows), total, limit: q.limit, offset: q.offset };
  }

  async get(ctx: WorkspaceContext, id: string): Promise<PipelineView> {
    const row = await this.prisma.pipeline.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: PIPELINE_SELECT });
    if (!row) throw pipelineNotFound();
    return (await this.withStages(ctx, [row]))[0]!;
  }

  async create(ctx: WorkspaceContext, b: CreatePipelineBody, idem?: IdempotencyClaim): Promise<PipelineView> {
    const stages = stageArrays(b.stages ?? DEFAULT_PIPELINE.stages);
    const id = randomUUID(); // generated here so that the idempotency commit knows it without a read (ADR 0014)
    const [, rows] = await this.writeWithNameConflict(
      // readCommitted is explicit: in REPEATABLE READ/SERIALIZABLE the snapshot would be taken by the first statement, before the lock.
      auditedTransaction<[number, CreatePipelineResult[]]>(
        this.prisma,
        ctx.userId,
        [
          workspacePipelinesLock(this.prisma, ctx.workspaceId),
          this.prisma.$queryRaw<CreatePipelineResult[]>(createPipelineSql(ctx.workspaceId, b.name, stages, new Date(), id)),
        ],
        { readCommitted: true, idempotency: idem && { claim: idem, entity: 'pipeline', resourceId: id } },
      ),
    );
    const f = rows[0]!;
    // BR12: the limit is reported before the name.
    if (!f.underLimit) throw new ConflictException(PIPELINE_LIMIT_MESSAGE);
    if (!f.nameFree) throw new ConflictException(PIPELINE_NAME_MESSAGE);
    if (!f.stagesDistinct) throw new BadRequestException(['stages: must not contain duplicate names']);
    return toPipelineView(f.pipeline!, (f.stages ?? []).map(toStageView));
  }

  async rename(ctx: WorkspaceContext, id: string, b: UpdatePipelineBody): Promise<PipelineView> {
    const [, rows] = await this.writeWithNameConflict(
      auditedTransaction<[number, PipelineRecord[]]>(
        this.prisma,
        ctx.userId,
        [
          workspacePipelinesLock(this.prisma, ctx.workspaceId),
          this.prisma.pipeline.updateManyAndReturn({
            where: { ...scoped(ctx.workspaceId), id },
            data: { name: b.name },
            select: PIPELINE_SELECT,
          }),
        ],
        { readCommitted: true },
      ),
    );
    if (rows.length !== 1) throw pipelineNotFound();
    return (await this.withStages(ctx, rows))[0]!;
  }

  /**
   * Soft delete. The stages are not touched (BR10), so after a restore their positions are still dense. Batch
   * `[pipelineStagesLock (exclusive), deletePipelineSql]`: refused with 409 while an active deal sits in any stage of the
   * pipeline; deal writers hold the same key shared, so a deal cannot slip in between the fact and the update (CRM-040).
   */
  async remove(ctx: WorkspaceContext, id: string): Promise<void> {
    const [, rows] = await auditedTransaction<[number, DeletePipelineResult[]]>(
      this.prisma,
      ctx.userId,
      [
        pipelineStagesLock(this.prisma, ctx.workspaceId, { pipelineId: id }),
        this.prisma.$queryRaw<DeletePipelineResult[]>(deletePipelineSql(ctx.workspaceId, id, new Date())),
      ],
      { readCommitted: true },
    );
    const f = rows[0]!;
    if (!f.found) throw pipelineNotFound();
    if (!f.noDeals) throw new ConflictException(PIPELINE_HAS_DEALS_MESSAGE);
  }

  async restore(ctx: WorkspaceContext, id: string): Promise<PipelineView> {
    const [, rows] = await this.writeWithNameConflict(
      auditedTransaction<[number, RestorePipelineResult[]]>(
        this.prisma,
        ctx.userId,
        [
          workspacePipelinesLock(this.prisma, ctx.workspaceId),
          this.prisma.$queryRaw<RestorePipelineResult[]>(restorePipelineSql(ctx.workspaceId, id, new Date())),
        ],
        { readCommitted: true },
      ),
    );
    const f = rows[0]!;
    if (!f.found) throw pipelineNotFound();
    if (!f.underLimit) throw new ConflictException(PIPELINE_LIMIT_MESSAGE);
    if (!f.nameFree) throw new ConflictException(PIPELINE_NAME_MESSAGE);
    return toPipelineView(f.pipeline!, (f.stages ?? []).map(toStageView));
  }

  /**
   * 409 for the active-name unique index only (a safety net: the gates and the lock keep it from firing; P2002 from a
   * model write, P2010 from a raw statement); every other error is a bug: rethrow.
   */
  private async writeWithNameConflict<T>(write: Promise<T>): Promise<T> {
    try {
      return await write;
    } catch (err) {
      if (isUniqueViolation(err, PIPELINE_NAME_UNIQUE)) throw new ConflictException(PIPELINE_NAME_MESSAGE);
      throw err;
    }
  }

  /**
   * Views with the ACTIVE stages by position, for any number of pipelines with ONE scoped query (none for no rows).
   * Also for the trash: a deleted pipeline shows the stages it keeps (BR15).
   */
  private async withStages(ctx: WorkspaceContext, rows: PipelineRecord[]): Promise<PipelineView[]> {
    const stages = new Map<string, StageView[]>();
    if (rows.length > 0) {
      const found = await this.prisma.stage.findMany({
        where: { ...scoped(ctx.workspaceId), pipelineId: { in: rows.map((r) => r.id) } },
        orderBy: [{ pipelineId: 'asc' }, { position: 'asc' }],
        select: STAGE_SELECT,
      });
      for (const s of found) {
        const list = stages.get(s.pipelineId) ?? [];
        list.push(toStageView(s));
        stages.set(s.pipelineId, list);
      }
    }
    return rows.map((r) => toPipelineView(r, stages.get(r.id) ?? []));
  }
}
