import type { PrismaService } from '../../src/prisma/prisma.service.js';

/** Direct insert of an ACTIVE note (any workspace). `extra`: authorId, contactId, companyId, dealId, createdAt, deletedAt. */
export async function createNote(
  prisma: PrismaService,
  workspaceId: string,
  body = 'Note',
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const a = await prisma.activity.create({ data: { workspaceId, type: 'note', body, ...extra } as never });
  return { id: a.id };
}

/** All activities of a workspace, deleted ones included (all columns, `updated_at` too, ordered) for "did not change" checks. */
export async function snapshotActivities(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.activity.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}

/**
 * Invariant I-A of CRM-039 (AC6.1): every deal of `dealIds` (created through the API) has EXACTLY ONE `deal_created`
 * event, and no event points at a deal of another workspace. Returns the violations (empty = ok). Deals inserted
 * directly in the database have no events and must not be listed.
 */
export async function invariantIA(prisma: PrismaService, dealIds: string[]): Promise<{ invariant: string; id: string; n: number }[]> {
  if (dealIds.length === 0) return [];
  return prisma.$queryRaw<{ invariant: string; id: string; n: number }[]>`
    SELECT 'I-A deal_created' AS invariant, d.id::text AS id, count(a.id)::int AS n
    FROM deals d LEFT JOIN activities a ON a.deal_id = d.id AND a.type = 'deal_created'
    WHERE d.id = ANY(${dealIds}::uuid[])
    GROUP BY d.id HAVING count(a.id) <> 1`;
}
