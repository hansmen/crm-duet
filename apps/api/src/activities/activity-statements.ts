import type { Cursor } from '../common/cursor.js';
import type { RecordState } from '../common/soft-delete.js';
import { Prisma } from '../generated/prisma/client.js';

/**
 * The feed page of ONE target as a single read statement (CRM-039 design 9, ADR 0010 point 5). Why raw SQL: the keyset
 * `(created_at, id) < (t, i)` written as a Prisma `OR` is only a FILTER for PostgreSQL (measured: the backward index scan
 * reads and discards every row before the cursor, O(offset)); the row comparison is an INDEX CONDITION of
 * `(workspace_id, <target>_id, created_at, id)`, so a deep page costs O(limit).
 * Every value is a bound parameter; both tables carry `workspace_id = ws` and an explicit `deleted_at` state; the target
 * must be ACTIVE (a foreign, unknown or deleted one is an empty page, D9).
 */
export type FeedTarget = 'contact' | 'company' | 'deal';

// Constant identifiers, chosen from this table and never from client input.
const TARGETS: Record<FeedTarget, { column: Prisma.Sql; table: Prisma.Sql }> = {
  contact: { column: Prisma.raw('a.contact_id'), table: Prisma.raw('contacts') },
  company: { column: Prisma.raw('a.company_id'), table: Prisma.raw('companies') },
  deal: { column: Prisma.raw('a.deal_id'), table: Prisma.raw('deals') },
};

/** A row as the statement returns it (`type` as text; timestamps as `Date`, `payload` parsed JSON). */
export interface FeedRow {
  id: string;
  type: 'note' | 'deal_created' | 'deal_stage_changed';
  body: string | null;
  payload: unknown;
  authorId: string | null;
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export function feedSql(
  ws: string,
  target: FeedTarget,
  targetId: string,
  state: RecordState,
  cursor: Cursor | undefined,
  take: number,
): Prisma.Sql {
  const { column, table } = TARGETS[target];
  const activityState = Prisma.raw(state === 'active' ? 'a.deleted_at IS NULL' : 'a.deleted_at IS NOT NULL');
  const after = cursor === undefined ? Prisma.empty : Prisma.sql`AND (a.created_at, a.id) < (${cursor.t}::timestamptz, ${cursor.i}::uuid)`;
  return Prisma.sql`
    SELECT a.id, a.type::text AS type, a.body, a.payload, a.author_id AS "authorId", a.contact_id AS "contactId",
           a.company_id AS "companyId", a.deal_id AS "dealId", a.created_at AS "createdAt", a.updated_at AS "updatedAt",
           a.deleted_at AS "deletedAt"
    FROM activities a
    WHERE a.workspace_id = ${ws}::uuid AND ${activityState} AND ${column} = ${targetId}::uuid
      AND EXISTS (SELECT 1 FROM ${table} t WHERE t.workspace_id = ${ws}::uuid AND t.id = ${targetId}::uuid AND t.deleted_at IS NULL)
      ${after}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${take}`;
}
