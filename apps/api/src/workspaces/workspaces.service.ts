import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { ownedWorkspacesLock } from '../common/advisory-locks.js';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DEFAULT_PIPELINE, stageArrays } from '../pipelines/default-pipeline.js';
import type { WorkspaceContext } from './workspace-context.js';
import type { WorkspaceList, WorkspaceView } from './workspaces.schemas.js';

const workspaceSelect = { id: true, name: true, createdAt: true } satisfies Prisma.WorkspaceSelect;
const notFound = () => new NotFoundException('Workspace not found');

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** The caller's workspaces, in the same order as `me.workspaces` (membership createdAt, id). User-level query. */
  async list(userId: string): Promise<WorkspaceList> {
    const rows = await this.prisma.membership.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { role: true, workspace: { select: workspaceSelect } },
    });
    return {
      items: rows.map((r) => ({
        id: r.workspace.id,
        name: r.workspace.name,
        role: r.role,
        createdAt: r.workspace.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Creates a workspace plus the creator's owner membership, unless the user already owns `MAX_OWNED_WORKSPACES`.
   * Two statements in one batch transaction (no interactive transaction, no application code between them):
   *  1. an advisory lock per user serializes concurrent creates of the same user;
   *  2. a gated CTE insert of workspace + membership + the default pipeline with its stages (ADR 0009), atomic as
   *     one statement. It is a separate statement so that
   *     its snapshot is taken AFTER the lock (READ COMMITTED); in a single statement the snapshot would precede
   *     the lock and the limit would leak (design spike S1).
   */
  async create(userId: string, name: string): Promise<WorkspaceView> {
    const limit = this.config.get('MAX_OWNED_WORKSPACES', { infer: true }); // read on every call (AC2.12)
    const { names, types } = stageArrays(DEFAULT_PIPELINE.stages);
    const [, rows] = await auditedTransaction<[number, { id: string; name: string; createdAt: Date }[]]>(
      this.prisma,
      userId,
      [
        ownedWorkspacesLock(this.prisma, userId),
        this.prisma.$queryRaw<{ id: string; name: string; createdAt: Date }[]>`
          WITH ws AS (
            INSERT INTO workspaces (name)
            SELECT ${name}
            WHERE (SELECT count(*) FROM memberships WHERE user_id = ${userId}::uuid AND role = 'owner') < ${limit}
            RETURNING id, name, created_at
          ), m AS (
            INSERT INTO memberships (user_id, workspace_id, role)
            SELECT ${userId}::uuid, id, 'owner'::membership_role FROM ws
          ), p AS (
            -- default pipeline is part of the same statement (ADR 0009); the template is DEFAULT_PIPELINE
            INSERT INTO pipelines (workspace_id, name)
            SELECT id, ${DEFAULT_PIPELINE.name} FROM ws
            RETURNING id, workspace_id
          ), s AS (
            INSERT INTO stages (workspace_id, pipeline_id, name, type, position)
            SELECT p.workspace_id, p.id, t.name, t.type, t.ord - 1
            FROM p CROSS JOIN unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY AS t(name, type, ord)
          )
          SELECT id, name, created_at AS "createdAt" FROM ws`,
      ],
      // Explicit: in REPEATABLE READ/SERIALIZABLE the snapshot would be taken by the first statement, before the lock.
      { readCommitted: true },
    );
    const row = rows[0];
    if (!row) throw new ConflictException(`Workspace limit reached: you can own at most ${limit} workspaces`);
    return { id: row.id, name: row.name, role: 'owner', createdAt: row.createdAt.toISOString() };
  }

  /** The tenant's own row: `id = ctx.workspaceId` is the workspace filter. */
  async get(ctx: WorkspaceContext): Promise<WorkspaceView> {
    const ws = await this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: workspaceSelect });
    if (!ws) throw notFound(); // vanished between the guard and the query
    return this.view(ws, ctx);
  }

  async rename(ctx: WorkspaceContext, name: string): Promise<WorkspaceView> {
    try {
      const [ws] = await auditedTransaction<[{ id: string; name: string; createdAt: Date }]>(this.prisma, ctx.userId, [
        this.prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { name }, select: workspaceSelect }),
      ]);
      return this.view(ws, ctx);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') throw notFound();
      throw err;
    }
  }

  private view(ws: { id: string; name: string; createdAt: Date }, ctx: WorkspaceContext): WorkspaceView {
    return { id: ws.id, name: ws.name, role: ctx.role, createdAt: ws.createdAt.toISOString() };
  }
}
