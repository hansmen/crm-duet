import type { PrismaService } from '../../src/prisma/prisma.service.js';

/**
 * Direct insert of an ACTIVE deal into `stageId` (any workspace); the pipeline is read from the stage, like the API does.
 * `extra` may carry `amountMinor` (bigint) + `currency`, `contactId`, `companyId`, `deletedAt`, ...
 */
export async function createDeal(
  prisma: PrismaService,
  workspaceId: string,
  stageId: string,
  title = 'Deal',
  extra: Record<string, unknown> = {},
): Promise<{ id: string; pipelineId: string; stageId: string }> {
  const stage = await prisma.stage.findFirstOrThrow({ where: { id: stageId, workspaceId } });
  const d = await prisma.deal.create({ data: { workspaceId, pipelineId: stage.pipelineId, stageId, title, ...extra } });
  return { id: d.id, pipelineId: d.pipelineId, stageId: d.stageId };
}

/**
 * Invariant I-D of CRM-040 (AC6.4) as ONE query over the whole database; returns the violations (empty = ok):
 * an ACTIVE deal whose stage or pipeline is deleted. (The composite FK already guarantees that the stage exists, is of the
 * same workspace and the same pipeline as the deal.)
 */
export async function invariantID(prisma: PrismaService): Promise<{ invariant: string; id: string }[]> {
  return prisma.$queryRaw<{ invariant: string; id: string }[]>`
    SELECT 'I-D stage' AS invariant, d.id::text AS id FROM deals d JOIN stages s ON s.id = d.stage_id
      WHERE d.deleted_at IS NULL AND s.deleted_at IS NOT NULL
    UNION ALL
    SELECT 'I-D pipeline', d.id::text FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
      WHERE d.deleted_at IS NULL AND p.deleted_at IS NOT NULL`;
}

/** All deals of a workspace, deleted ones included (all columns, `updated_at` too, ordered) for "did not change" checks. */
export async function snapshotDeals(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.deal.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}
