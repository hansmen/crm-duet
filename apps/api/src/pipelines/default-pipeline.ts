import type { Prisma, PrismaClient, StageType } from '../generated/prisma/client.js';

/**
 * The default pipeline of a workspace (ADR 0009, BR14). The ONE template: the workspace create CTE, the registration
 * nested create, `POST /pipelines` without `stages` and the seed import it; the backfill in the migration
 * `20261214103000_add_pipelines_and_stages` carries a literal copy of the same values (default-pipeline.spec.ts
 * proves they are equal). No Nest dependencies: importers are services, the seed and tests.
 */
export const DEFAULT_PIPELINE = {
  name: 'Sales',
  stages: [
    { name: 'Lead', type: 'open' },
    { name: 'Qualified', type: 'open' },
    { name: 'Proposal', type: 'open' },
    { name: 'Negotiation', type: 'open' },
    { name: 'Won', type: 'won' },
    { name: 'Lost', type: 'lost' },
  ],
} as const satisfies { name: string; stages: readonly { name: string; type: StageType }[] };

/** Parallel arrays for `unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY`; positions are `ordinality - 1`. */
export function stageArrays(stages: readonly { name: string; type: StageType }[]): { names: string[]; types: StageType[] } {
  return { names: stages.map((s) => s.name), types: stages.map((s) => s.type) };
}

/** Nested Prisma create for the registration write: the pipeline with its stages (workspace id comes from the parent). */
export function defaultPipelineNestedCreate(): Prisma.PipelineCreateWithoutWorkspaceInput {
  return {
    name: DEFAULT_PIPELINE.name,
    stages: {
      create: DEFAULT_PIPELINE.stages.map((s, position) => ({ name: s.name, type: s.type, position })),
    },
  };
}

/**
 * Seed (AC10.11): ONE statement of the same shape as the migration backfill, limited to `workspaceIds`. Idempotent:
 * a workspace that has any pipeline (even a deleted one) is skipped.
 */
export function insertDefaultPipelines(
  prisma: Pick<PrismaClient, '$executeRaw'>,
  workspaceIds: readonly string[],
): Prisma.PrismaPromise<number> {
  const { names, types } = stageArrays(DEFAULT_PIPELINE.stages);
  return prisma.$executeRaw`
    WITH p AS (
      INSERT INTO pipelines (workspace_id, name)
      SELECT w.id, ${DEFAULT_PIPELINE.name}
      FROM workspaces w
      WHERE w.id = ANY(${[...workspaceIds]}::uuid[])
        AND NOT EXISTS (SELECT 1 FROM pipelines x WHERE x.workspace_id = w.id)
      RETURNING id, workspace_id
    )
    INSERT INTO stages (workspace_id, pipeline_id, name, type, position)
    SELECT p.workspace_id, p.id, t.name, t.type, t.ord - 1
    FROM p CROSS JOIN unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY AS t(name, type, ord)`;
}
