import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ownedWorkspacesLock, workspaceMembersLock } from '../common/advisory-locks.js';
import type { Page, PaginationQuery } from '../common/pagination.js';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { decideRemove, decideUpdate, type RemoveFacts, type UpdateFacts } from './member-rules.js';
import type { MemberView } from './members.schemas.js';
import type { WorkspaceContext, WorkspaceRole } from './workspace-context.js';

const ME = 'me';

/**
 * Members of a workspace (CRM-032). Reads are plain Prisma queries filtered by `ctx.workspaceId`. Every mutation is a
 * batch transaction (no interactive transaction, no application code between the statements), ReadCommitted:
 *   1. `workspaceMembersLock(W)` - serializes all membership mutations of the workspace (invariant: >= 1 owner);
 *   2. `ownedWorkspacesLock(target)` - only when granting `owner` (MAX_OWNED_WORKSPACES, security review #5);
 *   3. one CTE statement that re-reads the caller and the target UNDER the locks (its snapshot is taken after them;
 *      in the same statement as the lock it would precede it, design spike S1/S2), decides atomically whether to
 *      change the row, and returns the facts so `member-rules.ts` can pick 204/200, 404, 403 or 409.
 * Lock order: workspaceMembers -> ownedWorkspaces (see `common/advisory-locks.ts`).
 * The SQL conditions below and `member-rules.ts` express the same rules: change both together.
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Members of the workspace, oldest membership first (total order: createdAt, id), ADR 0005. */
  async list(ctx: WorkspaceContext, page: PaginationQuery): Promise<Page<MemberView>> {
    const where = { workspaceId: ctx.workspaceId };
    const [rows, total] = await Promise.all([
      this.prisma.membership.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: page.offset,
        take: page.limit,
        select: { userId: true, role: true, createdAt: true, user: { select: { email: true } } },
      }),
      this.prisma.membership.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        userId: r.userId,
        email: r.user.email,
        role: r.role,
        joinedAt: r.createdAt.toISOString(),
      })),
      total,
      limit: page.limit,
      offset: page.offset,
    };
  }

  /** `target` is a user uuid (lower case, from the pipe) or `me`. Only an owner may call it (guard + rules). */
  async updateRole(ctx: WorkspaceContext, callerId: string, target: string, role: WorkspaceRole): Promise<MemberView> {
    const ws = ctx.workspaceId;
    const targetId = target === ME ? callerId : target;
    const limit = this.config.get('MAX_OWNED_WORKSPACES', { infer: true }); // read on every call, like create
    const statements: Prisma.PrismaPromise<unknown>[] = [
      workspaceMembersLock(this.prisma, ws),
      ...(role === 'owner' ? [ownedWorkspacesLock(this.prisma, targetId)] : []),
      this.prisma.$queryRaw<UpdateFacts[]>`
        WITH caller AS (SELECT role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${callerId}::uuid),
             target AS (SELECT id, role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${targetId}::uuid),
             owners AS (SELECT count(*)::int AS n FROM memberships WHERE workspace_id = ${ws}::uuid AND role = 'owner'),
             owned  AS (SELECT count(*)::int AS n FROM memberships WHERE user_id = ${targetId}::uuid AND role = 'owner'),
             upd AS (
               UPDATE memberships m SET role = ${role}::membership_role, updated_at = now()
               FROM target t, caller c, owners o, owned u
               WHERE m.id = t.id
                 AND c.role = 'owner'
                 AND (t.role <> 'owner' OR ${role}::text = 'owner' OR o.n > 1)
                 AND (${role}::text <> 'owner' OR t.role = 'owner' OR u.n < ${limit}::int)
               RETURNING m.user_id, m.role, m.created_at)
        SELECT (SELECT role FROM caller)::text AS "callerRole", (SELECT role FROM target)::text AS "targetRole",
               (SELECT n FROM owners) AS owners, (SELECT n FROM owned) AS owned, (SELECT count(*)::int FROM upd) AS changed,
               upd.user_id AS "userId", usr.email, upd.role::text AS role, upd.created_at AS "joinedAt"
        FROM (SELECT 1) one LEFT JOIN upd ON true LEFT JOIN users usr ON usr.id = upd.user_id`,
    ];
    const results = await this.prisma.$transaction(statements, {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
    const facts = (results.at(-1) as UpdateFacts[])[0]!;
    return decideUpdate(facts, limit, role);
  }

  /** `target` is a user uuid (lower case, from the pipe) or `me`: removing oneself is leaving the workspace. */
  async remove(ctx: WorkspaceContext, callerId: string, target: string): Promise<void> {
    const ws = ctx.workspaceId;
    const targetId = target === ME ? callerId : target;
    const [, rows] = await this.prisma.$transaction(
      [
        workspaceMembersLock(this.prisma, ws),
        this.prisma.$queryRaw<RemoveFacts[]>`
          WITH caller AS (SELECT role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${callerId}::uuid),
               target AS (SELECT id, role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${targetId}::uuid),
               owners AS (SELECT count(*)::int AS n FROM memberships WHERE workspace_id = ${ws}::uuid AND role = 'owner'),
               del AS (
                 DELETE FROM memberships m USING target t, caller c, owners o
                 WHERE m.id = t.id
                   AND (${targetId}::uuid = ${callerId}::uuid OR c.role = 'owner' OR (c.role = 'admin' AND t.role = 'member'))
                   AND (t.role <> 'owner' OR o.n > 1)
                 RETURNING m.id)
          SELECT (SELECT role FROM caller)::text AS "callerRole", (SELECT role FROM target)::text AS "targetRole",
                 (SELECT n FROM owners) AS owners, (SELECT count(*)::int FROM del) AS changed`,
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    decideRemove(rows[0]!, targetId === callerId);
  }
}
