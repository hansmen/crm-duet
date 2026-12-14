import { z } from 'zod';
import { PaginationQuery, pageOf } from '../common/pagination.js';
import { plainText } from '../common/text.js';
import { UuidField } from '../common/uuid.js';
import { MAX_ACTIVE_STAGES } from './pipelines.constants.js';

export const PipelineName = plainText({ max: 100 }); // BR1
export const StageName = plainText({ max: 100 }); // BR1
export const STAGE_TYPES = ['open', 'won', 'lost'] as const;
export const StageType = z.enum(STAGE_TYPES);
export type StageType = z.infer<typeof StageType>;

const lowerKey = (s: string) => s.toLowerCase();

// z.object strips id, position, pipelineId, workspaceId, deletedAt and unknown keys (BR15, T6).
export const StageInput = z.object({ name: StageName, type: StageType.default('open') });
export type StageInput = z.infer<typeof StageInput>;

// prefault({}): an empty or non-JSON body gives a 400 that names `name`.
export const CreatePipelineBody = z
  .object({
    name: PipelineName,
    stages: z
      .array(StageInput)
      .min(1)
      .max(MAX_ACTIVE_STAGES)
      .optional()
      .refine((a) => !a || new Set(a.map((s) => lowerKey(s.name))).size === a.length, 'must not contain duplicate names'),
  })
  .prefault({} as never);
export type CreatePipelineBody = z.infer<typeof CreatePipelineBody>;

export const UpdatePipelineBody = z.object({ name: PipelineName }).prefault({} as never);
export type UpdatePipelineBody = z.infer<typeof UpdatePipelineBody>;

export const CreateStageBody = z
  .object({
    name: StageName,
    type: StageType.default('open'),
    position: z.int().min(0).max(MAX_ACTIVE_STAGES - 1).optional(), // >= number of stages: clamped to the end (D7)
  })
  .prefault({} as never);
export type CreateStageBody = z.infer<typeof CreateStageBody>;

export const UpdateStageBody = z
  .object({ name: StageName.optional(), type: StageType.optional() })
  .prefault({} as never)
  .refine((b) => b.name !== undefined || b.type !== undefined, {
    message: 'must contain at least one of: name, type',
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..."
  });
export type UpdateStageBody = z.infer<typeof UpdateStageBody>;

export const ReorderStagesBody = z
  .object({
    stageIds: z
      .array(UuidField)
      .min(1)
      .max(MAX_ACTIVE_STAGES)
      .refine((a) => new Set(a).size === a.length, 'must not contain duplicates'), // after lower-casing
  })
  .prefault({} as never);
export type ReorderStagesBody = z.infer<typeof ReorderStagesBody>;

const Deleted = z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' });
// Both lists are paginated (ADR 0005, D5): the trash is unbounded (deleted rows are not counted by the limits 10/20), the
// active list is bounded, but one envelope and one query are simpler. sort/q are not parameters: unknown keys are stripped.
export const ListPipelinesQuery = PaginationQuery.extend({ deleted: Deleted });
export type ListPipelinesQuery = z.infer<typeof ListPipelinesQuery>;
export const ListStagesQuery = PaginationQuery.extend({ deleted: Deleted });
export type ListStagesQuery = z.infer<typeof ListStagesQuery>;

export const StageView = z.object({
  id: z.uuid(),
  pipelineId: z.uuid(),
  name: z.string(),
  type: StageType,
  position: z.int().min(0).nullable(), // null only for a deleted stage (D9)
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
});
export type StageView = z.infer<typeof StageView>;

export const PipelineView = z.object({
  id: z.uuid(),
  name: z.string(),
  stages: z.array(StageView), // the ACTIVE stages by position
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
});
export type PipelineView = z.infer<typeof PipelineView>;

export const PipelineList = pageOf(PipelineView);
export type PipelineList = z.infer<typeof PipelineList>;
export const StageList = pageOf(StageView);
export type StageList = z.infer<typeof StageList>;
/** Response of `PUT order`: all the active stages of the pipeline (at most 20), not a page. */
export const ReorderedStages = z.object({ items: z.array(StageView) });
export type ReorderedStages = z.infer<typeof ReorderedStages>;
