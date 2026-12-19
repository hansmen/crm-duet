import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { pipelineStagesLock } from '../common/advisory-locks.js';
import { isUniqueViolation } from '../common/prisma-errors.js';
import { scoped } from '../common/soft-delete.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import {
  createStageSql,
  deleteStageSql,
  reorderStagesSql,
  restoreStageSql,
  type CreateStageResult,
  type DeleteStageResult,
  type ReorderStagesResult,
  type RestoreStageResult,
} from './pipeline-statements.js';
import {
  LAST_STAGE_MESSAGE,
  STAGE_HAS_DEALS_MESSAGE,
  STAGE_LIMIT_MESSAGE,
  STAGE_NAME_MESSAGE,
  STAGE_NAME_UNIQUE,
} from './pipelines.constants.js';
import type {
  CreateStageBody,
  ListStagesQuery,
  ReorderedStages,
  ReorderStagesBody,
  StageList,
  StageView,
  UpdateStageBody,
} from './pipelines.schemas.js';
import { STAGE_SELECT, toStageView } from './pipelines.views.js';

type StageRecord = Prisma.StageGetPayload<{ select: typeof STAGE_SELECT }>;

const pipelineNotFound = () => new NotFoundException('Pipeline not found');
const stageNotFound = () => new NotFoundException('Stage not found');

/** The one 400 of reorder (D11): same body for a missing, extra, foreign, deleted, unknown or repeated id. */
const REORDER_MISMATCH = 'stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry';

/**
 * Stages of a pipeline (CRM-037, ADR 0008): an ordered child collection with dense positions 0..n-1 among the active
 * ones. EVERY write is a batch `[pipelineStagesLock({ pipelineId }), statement]` at READ COMMITTED: the lock (key read in SQL
 * from the pipeline's own row of this workspace, so a foreign id takes no lock) serializes writers of the pipeline, the
 * statement (one operator) takes its snapshot after it, validates (limit, name, set of ids) and rewrites positions in
 * the same operator; the deferrable unique constraint is only a safety net. A refusal
 * is read from the facts row of the same statement, never from a second query. The pipeline is part of every
 * statement (`pipe` CTE: active, of this workspace), so a foreign or deleted pipeline is a 404 (T5).
 */
@Injectable()
export class StagesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, pipelineId: string, q: ListStagesQuery): Promise<StageList> {
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    await this.assertPipeline(ctx, pipelineId);
    const deleted = q.deleted === 'only';
    const where = { ...scoped(ctx.workspaceId, deleted ? 'deleted' : 'active'), pipelineId };
    // Total orders (ADR 0005 rule 3); the trash is unbounded (deleted stages are not counted by the limit of 20).
    const [rows, total] = await Promise.all([
      this.prisma.stage.findMany({
        where,
        orderBy: deleted ? [{ deletedAt: 'desc' }, { id: 'desc' }] : [{ position: 'asc' }],
        skip: q.offset,
        take: q.limit,
        select: STAGE_SELECT,
      }),
      this.prisma.stage.count({ where }),
    ]);
    return { items: rows.map(toStageView), total, limit: q.limit, offset: q.offset };
  }

  async create(ctx: WorkspaceContext, pipelineId: string, b: CreateStageBody): Promise<StageView> {
    const rows = await this.write(
      this.prisma.$queryRaw<CreateStageResult[]>(
        createStageSql(ctx.workspaceId, pipelineId, { name: b.name, type: b.type, position: b.position }, new Date()),
      ),
      ctx,
      pipelineId,
    );
    const f = rows[0]!;
    if (!f.pipelineFound) throw pipelineNotFound();
    if (!f.underLimit) throw new ConflictException(STAGE_LIMIT_MESSAGE);
    if (!f.nameFree) throw new ConflictException(STAGE_NAME_MESSAGE);
    return toStageView(f.stage!);
  }

  async update(ctx: WorkspaceContext, pipelineId: string, stageId: string, b: UpdateStageBody): Promise<StageView> {
    // Explicit data from the whitelist and only the present keys; never a spread of the body.
    const data: Prisma.StageUpdateManyMutationInput = {};
    if (b.name !== undefined) data.name = b.name;
    if (b.type !== undefined) data.type = b.type;
    const [, rows] = await this.mapNameConflict(
      auditedTransaction<[number, StageRecord[]]>(
        this.prisma,
        ctx.userId,
        [
          pipelineStagesLock(this.prisma, ctx.workspaceId, { pipelineId }),
          this.prisma.stage.updateManyAndReturn({
            where: { ...scoped(ctx.workspaceId), id: stageId, pipelineId, pipeline: { is: scoped(ctx.workspaceId) } },
            data,
            select: STAGE_SELECT,
          }),
        ],
        { readCommitted: true },
      ),
    );
    if (rows.length === 1) return toStageView(rows[0]!);
    // Error path only: 404 of the pipeline before 404 of the stage.
    await this.assertPipeline(ctx, pipelineId);
    throw stageNotFound();
  }

  async remove(ctx: WorkspaceContext, pipelineId: string, stageId: string): Promise<void> {
    const rows = await this.write(
      this.prisma.$queryRaw<DeleteStageResult[]>(deleteStageSql(ctx.workspaceId, pipelineId, stageId, new Date())),
      ctx,
      pipelineId,
    );
    const f = rows[0]!;
    if (!f.pipelineFound) throw pipelineNotFound();
    if (!f.stageFound) throw stageNotFound();
    if (!f.noDeals) throw new ConflictException(STAGE_HAS_DEALS_MESSAGE);
    if (!f.notLast) throw new ConflictException(LAST_STAGE_MESSAGE);
  }

  async restore(ctx: WorkspaceContext, pipelineId: string, stageId: string): Promise<StageView> {
    const rows = await this.write(
      this.prisma.$queryRaw<RestoreStageResult[]>(restoreStageSql(ctx.workspaceId, pipelineId, stageId, new Date())),
      ctx,
      pipelineId,
    );
    const f = rows[0]!;
    if (!f.pipelineFound) throw pipelineNotFound();
    if (!f.stageFound) throw stageNotFound();
    if (!f.underLimit) throw new ConflictException(STAGE_LIMIT_MESSAGE);
    if (!f.nameFree) throw new ConflictException(STAGE_NAME_MESSAGE);
    return toStageView(f.stage!);
  }

  async reorder(ctx: WorkspaceContext, pipelineId: string, b: ReorderStagesBody): Promise<ReorderedStages> {
    const rows = await this.write(
      this.prisma.$queryRaw<ReorderStagesResult[]>(reorderStagesSql(ctx.workspaceId, pipelineId, b.stageIds)),
      ctx,
      pipelineId,
    );
    const f = rows[0]!;
    if (!f.pipelineFound) throw pipelineNotFound();
    if (!f.ok) throw new BadRequestException([REORDER_MISMATCH]);
    return { items: (f.stages ?? []).map(toStageView) };
  }

  /** `[pipelineStagesLock, statement]` at READ COMMITTED; resolves to the rows of the statement. */
  private async write<T>(statement: Prisma.PrismaPromise<T[]>, ctx: WorkspaceContext, pipelineId: string): Promise<T[]> {
    const [, rows] = await this.mapNameConflict(
      // readCommitted is explicit: in REPEATABLE READ/SERIALIZABLE the snapshot would be taken by the first statement, before the lock.
      auditedTransaction<[number, T[]]>(this.prisma, ctx.userId, [pipelineStagesLock(this.prisma, ctx.workspaceId, { pipelineId }), statement], {
        readCommitted: true,
      }),
    );
    return rows;
  }

  /** 409 for the active-name unique index only (a safety net behind the gate); every other error is rethrown. */
  private async mapNameConflict<T>(write: Promise<T>): Promise<T> {
    try {
      return await write;
    } catch (err) {
      if (isUniqueViolation(err, STAGE_NAME_UNIQUE)) throw new ConflictException(STAGE_NAME_MESSAGE);
      throw err;
    }
  }

  private async assertPipeline(ctx: WorkspaceContext, pipelineId: string): Promise<void> {
    const found = await this.prisma.pipeline.findFirst({ where: { ...scoped(ctx.workspaceId), id: pipelineId }, select: { id: true } });
    if (!found) throw pipelineNotFound();
  }
}
