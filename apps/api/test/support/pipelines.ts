import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { insertDefaultPipelines } from '../../src/pipelines/default-pipeline.js';

/**
 * Pipeline/stage test helpers (CRM-037). `resetPipelines` brings the workspaces to the state a new workspace has: only
 * the default "Sales" pipeline with its six stages (ADR 0009), whatever a previous test left.
 */
export async function resetPipelines(prisma: PrismaService, workspaceIds: string[]): Promise<void> {
  await prisma.stage.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
  await prisma.pipeline.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
  await insertDefaultPipelines(prisma, workspaceIds);
}

/** Direct insert of an ACTIVE pipeline with `names.length` active stages at positions 0..n-1 (any workspace). */
export async function seedPipeline(
  prisma: PrismaService,
  workspaceId: string,
  name: string,
  stageNames: readonly string[] = ['Lead', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost'],
): Promise<{ id: string; stages: { id: string; name: string; position: number | null }[] }> {
  const p = await prisma.pipeline.create({ data: { workspaceId, name } });
  const stages = [];
  for (const [position, stageName] of stageNames.entries()) {
    stages.push(await prisma.stage.create({ data: { workspaceId, pipelineId: p.id, name: stageName, position } }));
  }
  return { id: p.id, stages: stages.map((s) => ({ id: s.id, name: s.name, position: s.position })) };
}

/** Soft delete exactly as the API does: `deleted_at` set, position NULL and the later positions closed up. */
export async function seedDeletedStage(prisma: PrismaService, workspaceId: string, pipelineId: string, name: string) {
  return prisma.stage.create({ data: { workspaceId, pipelineId, name, position: null, deletedAt: new Date() } });
}

/** Active stages of a pipeline as `[name, position]` by position. */
export async function activeStages(prisma: PrismaService, pipelineId: string): Promise<[string, number | null][]> {
  const rows = await prisma.stage.findMany({ where: { pipelineId, deletedAt: null }, orderBy: { position: 'asc' } });
  return rows.map((s) => [s.name, s.position]);
}

/**
 * The invariants I1-I5 of CRM-037 spec S12 as ONE query over the whole database; returns the violations (empty = ok):
 *  I1 active positions of a pipeline are exactly 0..n-1; I2 an active pipeline has >= 1 active stage;
 *  I3 <= 10 active pipelines per workspace; I4 <= 20 active stages per pipeline;
 *  I5 active names are unique case-insensitively (pipelines per workspace, stages per pipeline);
 *  I6 a stage and its pipeline are of the same workspace.
 * I2 only holds for pipelines made through the API (a test that seeds an empty pipeline directly must not call it).
 */
export async function invariantViolations(prisma: PrismaService): Promise<{ invariant: string; id: string }[]> {
  return prisma.$queryRaw<{ invariant: string; id: string }[]>`
    SELECT 'I1' AS invariant, pipeline_id::text AS id FROM stages WHERE deleted_at IS NULL
      GROUP BY pipeline_id
      HAVING count(*) <> max(position) + 1 OR count(DISTINCT position) <> count(*) OR min(position) <> 0
    UNION ALL
    SELECT 'I2', p.id::text FROM pipelines p
      WHERE p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM stages s WHERE s.pipeline_id = p.id AND s.deleted_at IS NULL)
    UNION ALL
    SELECT 'I3', workspace_id::text FROM pipelines WHERE deleted_at IS NULL GROUP BY workspace_id HAVING count(*) > 10
    UNION ALL
    SELECT 'I4', pipeline_id::text FROM stages WHERE deleted_at IS NULL GROUP BY pipeline_id HAVING count(*) > 20
    UNION ALL
    SELECT 'I5p', workspace_id::text FROM pipelines WHERE deleted_at IS NULL
      GROUP BY workspace_id, lower(name::text) HAVING count(*) > 1
    UNION ALL
    SELECT 'I5s', pipeline_id::text FROM stages WHERE deleted_at IS NULL
      GROUP BY pipeline_id, lower(name::text) HAVING count(*) > 1
    UNION ALL
    SELECT 'I6', s.id::text FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE p.workspace_id <> s.workspace_id`;
}
