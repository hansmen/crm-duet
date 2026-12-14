import type { Prisma } from '../generated/prisma/client.js';
import type { PipelineRow, StageRow } from './pipeline-statements.js';
import type { PipelineView, StageView } from './pipelines.schemas.js';

export const PIPELINE_SELECT = {
  id: true,
  name: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.PipelineSelect;

export const STAGE_SELECT = {
  id: true,
  pipelineId: true,
  name: true,
  type: true,
  position: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.StageSelect;

/** Timestamps from raw JSON ('2026-12-14T10:00:00.123+00:00') or from Prisma (Date) as canonical ISO strings. */
const iso = (v: string | Date): string => new Date(v).toISOString();

/** A stage from a statement's JSON row or a Prisma row. */
export function toStageView(r: Omit<StageRow, 'createdAt' | 'updatedAt' | 'deletedAt'> & {
  createdAt: string | Date;
  updatedAt: string | Date;
  deletedAt: string | Date | null;
}): StageView {
  return {
    id: r.id,
    pipelineId: r.pipelineId,
    name: r.name,
    type: r.type,
    position: r.position,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    deletedAt: r.deletedAt === null ? null : iso(r.deletedAt),
  };
}

/** A pipeline with its (active) stages. */
export function toPipelineView(
  r: Omit<PipelineRow, 'createdAt' | 'updatedAt' | 'deletedAt'> & {
    createdAt: string | Date;
    updatedAt: string | Date;
    deletedAt: string | Date | null;
  },
  stages: readonly StageView[],
): PipelineView {
  return {
    id: r.id,
    name: r.name,
    stages: [...stages],
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    deletedAt: r.deletedAt === null ? null : iso(r.deletedAt),
  };
}
