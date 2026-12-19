import { randomUUID } from 'node:crypto';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { escapeLike } from '../common/escape-like.js';
import type { Page } from '../common/pagination.js';
import { isForeignKeyViolation } from '../common/prisma-errors.js';
import { scoped, type RecordState } from '../common/soft-delete.js';
import { loadTargetRefs } from '../common/target-refs.js';
import { COMPANY_NOT_FOUND_MESSAGE, CONTACT_NOT_FOUND_MESSAGE, DEAL_NOT_FOUND_MESSAGE } from '../deals/deals.constants.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { ASSIGNEE_NOT_FOUND_MESSAGE, TASK_ASSIGNEE_FKEY, TASK_NOT_FOUND_MESSAGE } from './tasks.constants.js';
import {
  UPDATABLE,
  type CreateTaskBody,
  type ListTasksQuery,
  type TaskView,
  type UpdateTaskBody,
} from './tasks.schemas.js';

const SELECT = {
  id: true,
  title: true,
  description: true,
  dueAt: true,
  completedAt: true,
  assigneeId: true,
  contactId: true,
  companyId: true,
  dealId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.TaskSelect;

type PrismaTask = Prisma.TaskGetPayload<{ select: typeof SELECT }>;

const taskNotFound = () => new NotFoundException(TASK_NOT_FOUND_MESSAGE);
const assigneeNotFound = () => new NotFoundException(ASSIGNEE_NOT_FOUND_MESSAGE);

/**
 * Total order (AC2.4): the main key, `dueAt` NULLs always last (both directions), and the unique id ending it in the same
 * direction (the index is scanned one way).
 */
export function orderOf(q: Pick<ListTasksQuery, 'sort' | 'order'>): Prisma.TaskOrderByWithRelationInput[] {
  const main: Prisma.TaskOrderByWithRelationInput = q.sort === 'dueAt' ? { dueAt: { sort: q.order, nulls: 'last' } } : { [q.sort]: q.order };
  return [main, { id: q.order }];
}

/** The four references a task may carry, as ids (null / absent = none). */
interface Refs {
  contactId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
  assigneeId?: string | null;
}

/**
 * Tasks of a workspace (CRM-038, ADR 0006/0007). No raw SQL and no transaction: every Prisma call is built from
 * `scoped(workspaceId, state)` (tasks AND the contacts, companies and deals read for the view); memberships (not
 * soft-deletable) are filtered by `workspaceId`. `findUnique` is never used.
 *  - The references (contact, company, deal, assignee) are pre-checked in parallel with the write path (ADR 0007 point 2);
 *    the composite foreign keys are the invariant. The one race that matters, the assignee leaving between the check and
 *    the write, is closed by the foreign key: P2003 on `tasks_assignee_fkey` is a 404 `Assignee not found` (D6). A
 *    contact/company/deal deleted in between only soft-deletes, so the task points at a deleted target: `null` in the view.
 *  - A member leaving nulls `assignee_id` in the database (`ON DELETE SET NULL (assignee_id)`, D4): nothing here.
 *  - Projection without N+1: `withRefs` loads members (+ email), contacts, companies and deals of a whole page with one
 *    query each. A deleted or foreign target is never loaded: `null`, its id is kept.
 */
@Injectable()
export class TasksService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, userId: string, q: ListTasksQuery): Promise<Page<TaskView>> {
    // The trash needs admin+; checked here (after Zod, so a 400 comes first) because it depends on a query value.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const state: RecordState = q.deleted === 'only' ? 'deleted' : 'active';
    const ws = ctx.workspaceId;
    const and: Prisma.TaskWhereInput[] = [];
    if (q.overdue !== undefined) and.push({ completedAt: null, dueAt: { lt: new Date() } });
    if (q.dueAfter !== undefined || q.dueBefore !== undefined) {
      and.push({ dueAt: { ...(q.dueAfter !== undefined && { gte: new Date(q.dueAfter) }), ...(q.dueBefore !== undefined && { lt: new Date(q.dueBefore) }) } });
    }
    const where: Prisma.TaskWhereInput = {
      ...scoped(ws, state),
      ...(q.q !== undefined && { title: { contains: escapeLike(q.q), mode: 'insensitive' as const } }),
      ...(q.assigneeId !== undefined && { assigneeId: q.assigneeId === 'me' ? userId : q.assigneeId === 'none' ? null : q.assigneeId }),
      ...(q.status !== undefined && { completedAt: q.status === 'open' ? null : { not: null } }),
      // only tasks of an ACTIVE contact / company / deal of this workspace; a foreign/unknown/deleted one is an empty page
      ...(q.contactId !== undefined && { contactId: q.contactId, contact: { is: scoped(ws) } }),
      ...(q.companyId !== undefined && { companyId: q.companyId, company: { is: scoped(ws) } }),
      ...(q.dealId !== undefined && { dealId: q.dealId, deal: { is: scoped(ws) } }),
      ...(and.length > 0 && { AND: and }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.task.findMany({ where, orderBy: orderOf(q), skip: q.offset, take: q.limit, select: SELECT }),
      this.prisma.task.count({ where }),
    ]);
    return { items: await this.withRefs(ctx, rows), total, limit: q.limit, offset: q.offset };
  }

  async get(ctx: WorkspaceContext, id: string): Promise<TaskView> {
    const row = await this.prisma.task.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: SELECT });
    if (!row) throw taskNotFound();
    return (await this.withRefs(ctx, [row]))[0]!;
  }

  async create(ctx: WorkspaceContext, b: CreateTaskBody, idem?: IdempotencyClaim): Promise<TaskView> {
    const refs = await this.checkRefs(ctx, b);
    if (refs) throw refs;
    const id = randomUUID(); // generated here so that the idempotency commit knows it without a read (ADR 0014)
    try {
      const [row] = await auditedTransaction<[PrismaTask]>(
        this.prisma,
        ctx.userId,
        [
          this.prisma.task.create({
            data: {
              id,
              workspaceId: ctx.workspaceId,
              title: b.title,
              description: b.description ?? null,
              dueAt: b.dueAt ? new Date(b.dueAt) : null,
              assigneeId: b.assigneeId ?? null,
              contactId: b.contactId ?? null,
              companyId: b.companyId ?? null,
              dealId: b.dealId ?? null,
            },
            select: SELECT,
          }),
        ],
        { idempotency: idem && { claim: idem, entity: 'task', resourceId: id } },
      );
      return (await this.withRefs(ctx, [row]))[0]!;
    } catch (err) {
      throw isForeignKeyViolation(err, TASK_ASSIGNEE_FKEY) ? assigneeNotFound() : err; // R1: the member left meanwhile
    }
  }

  async update(ctx: WorkspaceContext, id: string, b: UpdateTaskBody): Promise<TaskView> {
    const refs = await this.checkRefs(ctx, b);
    if (refs) {
      // Error path only: the task is reported first (ADR 0007 point 2), then the reference.
      const exists = await this.prisma.task.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: { id: true } });
      throw exists ? refs : taskNotFound();
    }
    // Explicit data from the whitelist and only the present keys (absent = no change, null = clear); never a spread.
    const data: Prisma.TaskUncheckedUpdateManyInput = {};
    for (const key of UPDATABLE) {
      const v = b[key];
      if (v === undefined) continue;
      if (key === 'status') data.completedAt = v === 'done' ? new Date() : null;
      else if (key === 'dueAt') data.dueAt = v === null ? null : new Date(v as string);
      else Object.assign(data, { [key]: v });
    }
    try {
      const [rows] = await auditedTransaction<[PrismaTask[]]>(this.prisma, ctx.userId, [
        this.prisma.task.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId), id }, data, select: SELECT }),
      ]);
      if (rows.length !== 1) throw taskNotFound();
      return (await this.withRefs(ctx, rows))[0]!;
    } catch (err) {
      throw isForeignKeyViolation(err, TASK_ASSIGNEE_FKEY) ? assigneeNotFound() : err; // R2: the member left meanwhile
    }
  }

  async remove(ctx: WorkspaceContext, id: string): Promise<void> {
    const [{ count }] = await auditedTransaction<[{ count: number }]>(this.prisma, ctx.userId, [
      this.prisma.task.updateMany({ where: { ...scoped(ctx.workspaceId), id }, data: { deletedAt: new Date() } }),
    ]);
    if (count !== 1) throw taskNotFound();
  }

  async restore(ctx: WorkspaceContext, id: string): Promise<TaskView> {
    const [rows] = await auditedTransaction<[PrismaTask[]]>(this.prisma, ctx.userId, [
      this.prisma.task.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId, 'deleted'), id }, data: { deletedAt: null }, select: SELECT }),
    ]);
    if (rows.length !== 1) throw taskNotFound();
    return (await this.withRefs(ctx, rows))[0]!;
  }

  /**
   * The references present in `refs` (a string id; null/absent = nothing to check), in parallel: an ACTIVE contact,
   * company and deal of the workspace, a MEMBER of the workspace. Returns the first failure in the order of AC1.4
   * (Contact, Company, Deal, Assignee) or null. A foreign, unknown, deleted or non-member id is the same 404.
   */
  private async checkRefs(ctx: WorkspaceContext, refs: Refs): Promise<NotFoundException | null> {
    const ws = ctx.workspaceId;
    const only = { id: true } as const;
    const [contact, company, deal, member] = await Promise.all([
      typeof refs.contactId === 'string' ? this.prisma.contact.findFirst({ where: { ...scoped(ws), id: refs.contactId }, select: only }) : only,
      typeof refs.companyId === 'string' ? this.prisma.company.findFirst({ where: { ...scoped(ws), id: refs.companyId }, select: only }) : only,
      typeof refs.dealId === 'string' ? this.prisma.deal.findFirst({ where: { ...scoped(ws), id: refs.dealId }, select: only }) : only,
      typeof refs.assigneeId === 'string'
        ? this.prisma.membership.findFirst({ where: { workspaceId: ws, userId: refs.assigneeId }, select: { userId: true } })
        : only,
    ]);
    if (!contact) return new NotFoundException(CONTACT_NOT_FOUND_MESSAGE);
    if (!company) return new NotFoundException(COMPANY_NOT_FOUND_MESSAGE);
    if (!deal) return new NotFoundException(DEAL_NOT_FOUND_MESSAGE);
    if (!member) return assigneeNotFound();
    return null;
  }

  /**
   * The views of a page of tasks with at most four queries (members with their email, contacts, companies, deals; none
   * when no row needs it). Contacts, companies and deals are loaded with `scoped(ws)` (active), so a deleted or foreign
   * target never leaks: `null`, the id stays. An assignee who is no longer a member is already `null` in the row.
   */
  private async withRefs(ctx: WorkspaceContext, rows: PrismaTask[]): Promise<TaskView[]> {
    const ws = ctx.workspaceId;
    const ids = (pick: (r: PrismaTask) => string | null) => [...new Set(rows.flatMap((r) => pick(r) ?? []))];
    const userIds = ids((r) => r.assigneeId);
    const contactIds = ids((r) => r.contactId);
    const companyIds = ids((r) => r.companyId);
    const dealIds = ids((r) => r.dealId);
    const [members, { contactById, companyById, dealById }] = await Promise.all([
      userIds.length
        ? this.prisma.membership.findMany({
            where: { workspaceId: ws, userId: { in: userIds } },
            select: { userId: true, user: { select: { email: true } } },
          })
        : [],
      loadTargetRefs(this.prisma, ws, { contactIds, companyIds, dealIds }),
    ]);
    const memberById = new Map(members.map((m) => [m.userId, { userId: m.userId, email: m.user.email }]));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      status: r.completedAt === null ? 'open' : 'done',
      completedAt: r.completedAt?.toISOString() ?? null,
      dueAt: r.dueAt?.toISOString() ?? null,
      assigneeId: r.assigneeId,
      assignee: r.assigneeId ? (memberById.get(r.assigneeId) ?? null) : null,
      contactId: r.contactId,
      contact: r.contactId ? (contactById.get(r.contactId) ?? null) : null,
      companyId: r.companyId,
      company: r.companyId ? (companyById.get(r.companyId) ?? null) : null,
      dealId: r.dealId,
      deal: r.dealId ? (dealById.get(r.dealId) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      deletedAt: r.deletedAt?.toISOString() ?? null,
    }));
  }
}
