import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { escapeLike } from '../common/escape-like.js';
import type { Page } from '../common/pagination.js';
import { isUniqueViolation } from '../common/prisma-errors.js';
import { scoped } from '../common/soft-delete.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import {
  UPDATABLE,
  type CompanyRef,
  type ContactView,
  type CreateContactBody,
  type ListContactsQuery,
  type UpdateContactBody,
} from './contacts.schemas.js';

/** The partial unique index over active contacts; = `map` in schema.prisma. P2002 on it is the 409 (ADR 0007). */
export const CONTACT_EMAIL_UNIQUE = 'contacts_workspace_id_email_active_key';

const SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  jobTitle: true,
  notes: true,
  companyId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.ContactSelect;

type ContactRow = Prisma.ContactGetPayload<{ select: typeof SELECT }>;

const toView = (r: ContactRow, company: CompanyRef | null): ContactView => ({
  ...r,
  company,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  deletedAt: r.deletedAt?.toISOString() ?? null,
});

const contactNotFound = () => new NotFoundException('Contact not found');
const companyNotFound = () => new NotFoundException('Company not found');

const NULLABLE_SORTS: ReadonlySet<string> = new Set(['lastName', 'email']);

/**
 * Total order (BR10): the main key, NULLs always last for the nullable text keys, and the unique id ending it in the
 * same direction (the index is scanned one way).
 */
export function orderOf(q: Pick<ListContactsQuery, 'sort' | 'order'>): Prisma.ContactOrderByWithRelationInput[] {
  const main: Prisma.ContactOrderByWithRelationInput = NULLABLE_SORTS.has(q.sort)
    ? { [q.sort]: { sort: q.order, nulls: 'last' } }
    : { [q.sort]: q.order };
  return [main, { id: q.order }];
}

const like = (s: string) => ({ contains: escapeLike(s), mode: 'insensitive' as const });

/** CRM-035: "first last" is tried at the first few spaces only, so one `q` is at most 3 + MAX_NAME_SPLITS ILIKE conditions. */
export const MAX_NAME_SPLITS = 3;

/**
 * `q` (BR11, design 3.3): case-insensitive substring of firstName, lastName, email or the full name
 * `firstName + ' ' + lastName`, without a generated column. A match inside the full name that crosses the single
 * separator space is: for the space of `q` at position i, firstName ends with q[0..i) and lastName starts with q(i..].
 */
export function nameOrEmailMatches(q: string): Prisma.ContactWhereInput {
  const or: Prisma.ContactWhereInput[] = [{ firstName: like(q) }, { lastName: like(q) }, { email: like(q) }];
  let splits = 0;
  for (let i = 0; i < q.length && splits < MAX_NAME_SPLITS; i++) {
    if (q[i] !== ' ') continue;
    splits++;
    or.push({
      firstName: { endsWith: escapeLike(q.slice(0, i)), mode: 'insensitive' },
      lastName: { startsWith: escapeLike(q.slice(i + 1)), mode: 'insensitive' },
    });
  }
  return { OR: or };
}

/** 409 for the active-email unique index only; every other error (another P2002, P2003, ...) is a bug: rethrow. */
function mapEmailConflict(err: unknown): never {
  if (isUniqueViolation(err, CONTACT_EMAIL_UNIQUE)) throw new ConflictException('Contact with this email already exists');
  throw err;
}

/**
 * Contacts of a workspace (CRM-036, soft delete per ADR 0006, references per ADR 0007). Every Prisma call is built
 * from `scoped(workspaceId, state)` (contacts AND the companies read for the link); `findUnique` and the generated
 * `workspaceId_email` input are never used. Writes are single conditional statements; email uniqueness is the partial
 * unique index (P2002 -> 409), the tenant-safe company link is the composite FK plus an active-company pre-check.
 * No interactive transaction, no lock.
 */
@Injectable()
export class ContactsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, q: ListContactsQuery): Promise<Page<ContactView>> {
    // The trash needs admin+; checked here (after Zod, so a 400 comes first) because it depends on a query value.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const where: Prisma.ContactWhereInput = {
      ...scoped(ctx.workspaceId, q.deleted === 'only' ? 'deleted' : 'active'),
      ...(q.q !== undefined && nameOrEmailMatches(q.q)),
      ...(q.email !== undefined && { email: q.email }), // citext: case-insensitive equality, no wildcards
      // D8: only contacts of an ACTIVE company of this workspace; a foreign/unknown/deleted one is just an empty page
      ...(q.companyId !== undefined && { companyId: q.companyId, company: { is: scoped(ctx.workspaceId) } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.contact.findMany({ where, orderBy: orderOf(q), skip: q.offset, take: q.limit, select: SELECT }),
      this.prisma.contact.count({ where }),
    ]);
    return { items: await this.withCompanies(ctx, rows), total, limit: q.limit, offset: q.offset };
  }

  async create(ctx: WorkspaceContext, b: CreateContactBody, idem?: IdempotencyClaim): Promise<ContactView> {
    if (b.companyId) await this.assertActiveCompany(ctx, b.companyId);
    const id = randomUUID(); // generated here so that the idempotency commit knows it without a read (ADR 0014)
    let row: ContactRow;
    try {
      [row] = await auditedTransaction<[ContactRow]>(
        this.prisma,
        ctx.userId,
        [
          this.prisma.contact.create({
            data: {
              id,
              workspaceId: ctx.workspaceId,
              firstName: b.firstName,
              lastName: b.lastName ?? null,
              email: b.email ?? null,
              phone: b.phone ?? null,
              jobTitle: b.jobTitle ?? null,
              notes: b.notes ?? null,
              companyId: b.companyId ?? null,
            },
            select: SELECT,
          }),
        ],
        { idempotency: idem && { claim: idem, entity: 'contact', resourceId: id } },
      );
    } catch (err) {
      return mapEmailConflict(err);
    }
    return (await this.withCompanies(ctx, [row]))[0]!;
  }

  async get(ctx: WorkspaceContext, id: string): Promise<ContactView> {
    const row = await this.prisma.contact.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: SELECT });
    if (!row) throw contactNotFound();
    return (await this.withCompanies(ctx, [row]))[0]!;
  }

  async update(ctx: WorkspaceContext, id: string, b: UpdateContactBody): Promise<ContactView> {
    if (typeof b.companyId === 'string' && !(await this.activeCompany(ctx, b.companyId))) {
      // Error path only: BR18 wants "Contact not found" before "Company not found".
      const exists = await this.prisma.contact.findFirst({ where: { ...scoped(ctx.workspaceId), id }, select: { id: true } });
      throw exists ? companyNotFound() : contactNotFound();
    }
    // Explicit data from the whitelist and only the present keys (absent = no change, null = clear); never a spread.
    const data: Prisma.ContactUpdateManyMutationInput & { companyId?: string | null } = {};
    for (const key of UPDATABLE) if (b[key] !== undefined) Object.assign(data, { [key]: b[key] });
    let rows: ContactRow[];
    try {
      [rows] = await auditedTransaction<[ContactRow[]]>(this.prisma, ctx.userId, [
        this.prisma.contact.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId), id }, data, select: SELECT }),
      ]);
    } catch (err) {
      return mapEmailConflict(err);
    }
    if (rows.length !== 1) throw contactNotFound();
    return (await this.withCompanies(ctx, rows))[0]!;
  }

  async remove(ctx: WorkspaceContext, id: string): Promise<void> {
    const [{ count }] = await auditedTransaction<[{ count: number }]>(this.prisma, ctx.userId, [
      this.prisma.contact.updateMany({ where: { ...scoped(ctx.workspaceId), id }, data: { deletedAt: new Date() } }),
    ]);
    if (count !== 1) throw contactNotFound();
  }

  async restore(ctx: WorkspaceContext, id: string): Promise<ContactView> {
    let rows: ContactRow[];
    try {
      [rows] = await auditedTransaction<[ContactRow[]]>(this.prisma, ctx.userId, [
        this.prisma.contact.updateManyAndReturn({ where: { ...scoped(ctx.workspaceId, 'deleted'), id }, data: { deletedAt: null }, select: SELECT }),
      ]);
    } catch (err) {
      return mapEmailConflict(err); // the statement did not happen: the row stays deleted
    }
    if (rows.length !== 1) throw contactNotFound();
    return (await this.withCompanies(ctx, rows))[0]!;
  }

  private async activeCompany(ctx: WorkspaceContext, companyId: string): Promise<boolean> {
    const company = await this.prisma.company.findFirst({ where: { ...scoped(ctx.workspaceId), id: companyId }, select: { id: true } });
    return company !== null;
  }

  /** Unknown, foreign and deleted companies are one and the same 404 (T5, no existence oracle). */
  private async assertActiveCompany(ctx: WorkspaceContext, companyId: string): Promise<void> {
    if (!(await this.activeCompany(ctx, companyId))) throw companyNotFound();
  }

  /**
   * `company { id, name }` for a page of rows with ONE scoped query (none when no row has a company; ADR 0007).
   * A deleted or foreign company is never loaded, so it cannot leak its name: the view gets `null` for it.
   */
  private async withCompanies(ctx: WorkspaceContext, rows: ContactRow[]): Promise<ContactView[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.companyId ? [r.companyId] : [])))];
    const companies = new Map<string, CompanyRef>();
    if (ids.length > 0) {
      const found = await this.prisma.company.findMany({
        where: { ...scoped(ctx.workspaceId), id: { in: ids } },
        select: { id: true, name: true },
      });
      for (const c of found) companies.set(c.id, c);
    }
    return rows.map((r) => toView(r, r.companyId ? (companies.get(r.companyId) ?? null) : null));
  }
}
