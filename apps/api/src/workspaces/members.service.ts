import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { ownedWorkspacesLock, workspaceMembersLock } from '../common/advisory-locks.js';
import type { Page, PaginationQuery } from '../common/pagination.js';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { decideRemove, decideUpdate, type RemoveFacts, type UpdateFacts } from './member-rules.js';
import type { MemberView } from './members.schemas.js';
import type { WorkspaceContext, WorkspaceRole } from './workspace-context.js';

const resolveTarget = (target: string, callerId: string) => (target === 'me' ? callerId : target);

/**
 * Members of a workspace (CRM-032). Reads are plain Prisma queries filtered by `ctx.workspaceId`. Every mutation is a
 * batch transaction (no interactive transaction, no application code between the statements), ReadCommitted:
 *   1. `workspaceMembersLock(W)` - serializes all membership mutations of the workspace (invariant: >= 1 owner);
 *   2. `ownedWorkspacesLock(target)` - only when granting `owner` (MAX_OWNED_WORKSPACES, security review #5);
 *   3. one CTE statement that re-reads the caller and the target UNDER the locks (its snapshot is taken after them;
 *      in the same statement as the lock it would precede it, design spike S1/S2), computes the verdict, changes the
 *      row only for `ok` and returns the verdict (and the updated row).
 * Lock order: workspaceMembers -> ownedWorkspaces (see `common/advisory-locks.ts`).
 * The rules live ONLY in the `verdict` CASE of each CTE (it is also the WHERE condition of the mutation); the order
 * of its branches is the priority of the answers. `member-rules.ts` merely maps a verdict to an HTTP exception.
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
    const targetId = resolveTarget(target, callerId);
    const limit = this.config.get('MAX_OWNED_WORKSPACES', { infer: true }); // read on every call, like create
    const statements: Prisma.PrismaPromise<unknown>[] = [
      workspaceMembersLock(this.prisma, ws),
      ...(role === 'owner' ? [ownedWorkspacesLock(this.prisma, targetId)] : []),
      this.prisma.$queryRaw<UpdateFacts[]>`
        WITH caller AS (SELECT role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${callerId}::uuid),
             target AS (SELECT id, role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${targetId}::uuid),
             owners AS (SELECT count(*)::int AS n FROM memberships WHERE workspace_id = ${ws}::uuid AND role = 'owner'),
             owned  AS (SELECT count(*)::int AS n FROM memberships WHERE user_id = ${targetId}::uuid AND role = 'owner'),
             verdict AS (
               SELECT CASE
                 WHEN c.role IS NULL THEN 'no_caller'
                 WHEN t.id IS NULL THEN 'no_target'
                 WHEN c.role <> 'owner' THEN 'forbidden'
                 WHEN t.role = 'owner' AND ${role}::text <> 'owner' AND o.n <= 1 THEN 'last_owner'
                 WHEN ${role}::text = 'owner' AND t.role <> 'owner' AND u.n >= ${limit}::int THEN 'limit'
                 ELSE 'ok' END AS v
               FROM (SELECT 1) one LEFT JOIN caller c ON true LEFT JOIN target t ON true, owners o, owned u),
             upd AS (
               UPDATE memberships m SET role = ${role}::membership_role, updated_at = now()
               FROM target t, verdict d
               WHERE m.id = t.id AND d.v = 'ok'
               RETURNING m.user_id, m.role, m.created_at)
        SELECT d.v AS verdict, upd.user_id AS "userId", usr.email, upd.role::text AS role, upd.created_at AS "joinedAt"
        FROM verdict d LEFT JOIN upd ON true LEFT JOIN users usr ON usr.id = upd.user_id`,
    ];
    const results = await auditedTransaction<unknown[]>(this.prisma, callerId, statements, { readCommitted: true });
    const facts = (results[results.length - 1] as UpdateFacts[])[0]!; // the CTE is the last statement of the batch
    return decideUpdate(facts, limit);
  }

  /** `target` is a user uuid (lower case, from the pipe) or `me`: removing oneself is leaving the workspace. */
  async remove(ctx: WorkspaceContext, callerId: string, target: string): Promise<void> {
    const ws = ctx.workspaceId;
    const targetId = resolveTarget(target, callerId);
    const [, rows] = await auditedTransaction<[number, RemoveFacts[]]>(
      this.prisma,
      callerId,
      [
        workspaceMembersLock(this.prisma, ws),
        this.prisma.$queryRaw<RemoveFacts[]>`
          WITH caller AS (SELECT role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${callerId}::uuid),
               target AS (SELECT id, role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${targetId}::uuid),
               owners AS (SELECT count(*)::int AS n FROM memberships WHERE workspace_id = ${ws}::uuid AND role = 'owner'),
               verdict AS (
                 SELECT CASE
                   WHEN c.role IS NULL THEN 'no_caller'
                   WHEN t.id IS NULL THEN 'no_target'
                   WHEN NOT (${targetId}::uuid = ${callerId}::uuid OR c.role = 'owner' OR (c.role = 'admin' AND t.role = 'member'))
                     THEN 'forbidden'
                   WHEN t.role = 'owner' AND o.n <= 1 THEN 'last_owner'
                   ELSE 'ok' END AS v
                 FROM (SELECT 1) one LEFT JOIN caller c ON true LEFT JOIN target t ON true, owners o),
               del AS (
                 DELETE FROM memberships m USING target t, verdict d
                 WHERE m.id = t.id AND d.v = 'ok'
                 RETURNING m.id)
          SELECT d.v AS verdict FROM verdict d`,
      ],
      { readCommitted: true },
    );
    decideRemove(rows[0]!);
  }
}
