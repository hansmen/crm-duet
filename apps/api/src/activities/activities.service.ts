import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { sliceCursorPage, type CursorPage } from '../common/cursor.js';
import { scoped, type RecordState } from '../common/soft-delete.js';
import { loadTargetRefs } from '../common/target-refs.js';
import { COMPANY_NOT_FOUND_MESSAGE, CONTACT_NOT_FOUND_MESSAGE, DEAL_NOT_FOUND_MESSAGE } from '../deals/deals.constants.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { ACTIVITY_NOT_FOUND_MESSAGE, SYSTEM_ACTIVITY_MESSAGE } from './activities.constants.js';
import { feedSql, type FeedRow, type FeedTarget } from './activity-statements.js';
import type {
  ActivityPayload,
  ActivityView,
  CreateNoteBody,
  ListActivitiesQuery,
  UpdateNoteBody,
} from './activities.schemas.js';

const SELECT = {
  id: true,
  type: true,
  body: true,
  payload: true,
  authorId: true,
  contactId: true,
  companyId: true,
  dealId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.ActivitySelect;

type PrismaActivity = Prisma.ActivityGetPayload<{ select: typeof SELECT }> | FeedRow;

const activityNotFound = () => new NotFoundException(ACTIVITY_NOT_FOUND_MESSAGE);

/**
 * Activities of a workspace (CRM-039, ADR 0006/0007/0010): notes written by users and, read-only here, the system events
 * of deals (written by the deal statements in the same SQL statement as the change). No transaction; the only raw
 * SQL is the feed page (`feedSql`, ADR 0010 point 5), which names `workspace_id` and the `deleted_at` state itself;
 * every Prisma call is built from `scoped(workspaceId, state)` (activities AND the contacts, companies and deals read for
 * the feed and the view); memberships (not soft-deletable) are filtered by `workspaceId`. `findUnique` is never used.
 *  - One conditional statement per write (ADR 0006 point 3): `updateManyAndReturn` / `updateMany` whose `where` carries
 *    the id, the kind (`note`), the author (when only the author may) and the state. Zero rows = the error path
 *    (`explain`), which decides 404 / 409 / 403; edit racing delete is therefore 200 or 404, never 500.
 *  - The feed is keyset-paginated (ADR 0010) from ONE target (D9); it is the only raw SQL here (`feedSql`: the keyset
 *    must be an index condition) and a plain read: no lock, no transaction.
 *  - Projection without N+1: `withRefs` loads members (+ email), contacts, companies and deals of a whole page with one
 *    query each; a deleted or foreign target is `null` with its id kept; a former member is `author: null`.
 */
@Injectable()
export class ActivitiesService {
  constructor(private readonly prisma: PrismaService) {}

  async feed(ctx: WorkspaceContext, q: ListActivitiesQuery): Promise<CursorPage<ActivityView>> {
    // The trash needs admin+; checked here (after Zod, so a 400 comes first) because it depends on a query value.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const state: RecordState = q.deleted === 'only' ? 'deleted' : 'active';
    const ws = ctx.workspaceId;
    const target: [FeedTarget, string] =
      q.contactId !== undefined ? ['contact', q.contactId] : q.companyId !== undefined ? ['company', q.companyId] : ['deal', q.dealId!];
    // Raw SQL (see activity-statements.ts): the keyset must be an index condition, which a Prisma `OR` is not.
    const read = await this.prisma.$queryRaw<FeedRow[]>(feedSql(ws, target[0], target[1], state, q.cursor, q.limit + 1));
    const { rows, nextCursor } = sliceCursorPage(read, q.limit);
    return { items: await this.withRefs(ctx, rows), nextCursor, limit: q.limit };
  }

  async createNote(ctx: WorkspaceContext, userId: string, b: CreateNoteBody, idem?: IdempotencyClaim): Promise<ActivityView> {
    const missing = await this.checkTargets(ctx, b);
    if (missing) throw missing;
    const id = randomUUID(); // generated here so that the idempotency commit knows it without a read (ADR 0014)
    const [row] = await auditedTransaction<[PrismaActivity]>(
      this.prisma,
      ctx.userId,
      [
        this.prisma.activity.create({
          data: {
            id,
            workspaceId: ctx.workspaceId,
            type: 'note',
            body: b.body,
            authorId: userId,
            contactId: b.contactId ?? null,
            companyId: b.companyId ?? null,
            dealId: b.dealId ?? null,
          },
          select: SELECT,
        }),
      ],
      { idempotency: idem && { claim: idem, entity: 'note', resourceId: id } },
    );
    return (await this.withRefs(ctx, [row]))[0]!;
  }

  /** One ACTIVE note (the current view of a created note: the replay of an `Idempotency-Key` whose stored answer was lost). */
  async getNote(ctx: WorkspaceContext, id: string): Promise<ActivityView> {
    const row = await this.prisma.activity.findFirst({ where: { ...scoped(ctx.workspaceId), id, type: 'note' }, select: SELECT });
    if (!row) throw activityNotFound();
    return (await this.withRefs(ctx, [row]))[0]!;
  }

  /** Only the author edits a note (D6). Zero rows: 404 unknown / foreign / deleted, 409 a system event, 403 not the author. */
  async updateNote(ctx: WorkspaceContext, userId: string, id: string, b: UpdateNoteBody): Promise<ActivityView> {
    const [rows] = await auditedTransaction<[PrismaActivity[]]>(this.prisma, ctx.userId, [
      this.prisma.activity.updateManyAndReturn({
        where: { ...scoped(ctx.workspaceId), id, type: 'note', authorId: userId },
        data: { body: b.body },
        select: SELECT,
      }),
    ]);
    if (rows.length !== 1) throw await this.explain(ctx, id, userId);
    return (await this.withRefs(ctx, rows))[0]!;
  }

  /** The author, or admin / owner, deletes a note (soft delete, D6/D8). */
  async removeNote(ctx: WorkspaceContext, userId: string, id: string): Promise<void> {
    const anyAuthor = hasRole(ctx.role, 'admin');
    const [{ count }] = await auditedTransaction<[{ count: number }]>(this.prisma, ctx.userId, [
      this.prisma.activity.updateMany({
        where: { ...scoped(ctx.workspaceId), id, type: 'note', ...(anyAuthor ? {} : { authorId: userId }) },
        data: { deletedAt: new Date() },
      }),
    ]);
    if (count !== 1) throw await this.explain(ctx, id, anyAuthor ? null : userId);
  }

  async restore(ctx: WorkspaceContext, id: string): Promise<ActivityView> {
    const [rows] = await auditedTransaction<[PrismaActivity[]]>(this.prisma, ctx.userId, [
      this.prisma.activity.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId, 'deleted'), id, type: 'note' }, data: { deletedAt: null }, select: SELECT }),
    ]);
    if (rows.length !== 1) throw activityNotFound();
    return (await this.withRefs(ctx, rows))[0]!;
  }

  /**
   * Error path only (a write changed no row): 404 when no ACTIVE activity of the workspace has this id, 409 for a system
   * event (nobody changes it), 403 when the note belongs to someone else while only its author (`onlyAuthor`) may write.
   * A note that is there and was the caller's to change means a concurrent writer got in between (deleted, then restored):
   * 404, the same as if the second statement had run a moment earlier.
   */
  private async explain(
    ctx: WorkspaceContext,
    id: string,
    onlyAuthor: string | null,
  ): Promise<NotFoundException | ConflictException | ForbiddenException> {
    const row = await this.prisma.activity.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: { type: true, authorId: true } });
    if (!row) return activityNotFound();
    if (row.type !== 'note') return new ConflictException(SYSTEM_ACTIVITY_MESSAGE);
    return onlyAuthor !== null && row.authorId !== onlyAuthor ? new ForbiddenException('Insufficient role') : activityNotFound();
  }

  /** The targets present in `refs`, in parallel: ACTIVE contact, company, deal of the workspace; the first failure in the order Contact, Company, Deal. */
  private async checkTargets(ctx: WorkspaceContext, refs: Pick<CreateNoteBody, 'contactId' | 'companyId' | 'dealId'>): Promise<NotFoundException | null> {
    const ws = ctx.workspaceId;
    const only = { id: true } as const;
    const [contact, company, deal] = await Promise.all([
      refs.contactId !== undefined ? this.prisma.contact.findFirst({ where: { ...scoped(ws), id: refs.contactId }, select: only }) : only,
      refs.companyId !== undefined ? this.prisma.company.findFirst({ where: { ...scoped(ws), id: refs.companyId }, select: only }) : only,
      refs.dealId !== undefined ? this.prisma.deal.findFirst({ where: { ...scoped(ws), id: refs.dealId }, select: only }) : only,
    ]);
    if (!contact) return new NotFoundException(CONTACT_NOT_FOUND_MESSAGE);
    if (!company) return new NotFoundException(COMPANY_NOT_FOUND_MESSAGE);
    if (!deal) return new NotFoundException(DEAL_NOT_FOUND_MESSAGE);
    return null;
  }

  /** The views of a page with at most four queries (members with email, contacts, companies, deals; none when no row needs it). */
  private async withRefs(ctx: WorkspaceContext, rows: PrismaActivity[]): Promise<ActivityView[]> {
    const ws = ctx.workspaceId;
    const ids = (pick: (r: PrismaActivity) => string | null) => [...new Set(rows.flatMap((r) => pick(r) ?? []))];
    const userIds = ids((r) => r.authorId);
    const [members, { contactById, companyById, dealById }] = await Promise.all([
      userIds.length
        ? this.prisma.membership.findMany({
            where: { workspaceId: ws, userId: { in: userIds } },
            select: { userId: true, user: { select: { email: true } } },
          })
        : [],
      loadTargetRefs(this.prisma, ws, {
        contactIds: ids((r) => r.contactId),
        companyIds: ids((r) => r.companyId),
        dealIds: ids((r) => r.dealId),
      }),
    ]);
    const memberById = new Map(members.map((m) => [m.userId, { userId: m.userId, email: m.user.email }]));
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      body: r.body,
      payload: r.payload as ActivityPayload | null,
      authorId: r.authorId,
      author: r.authorId ? (memberById.get(r.authorId) ?? null) : null,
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
