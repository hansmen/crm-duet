/** At most this many ACTIVE pipelines per workspace (BR12). Enforced by the gated statements under `workspacePipelinesLock`. */
export const MAX_ACTIVE_PIPELINES = 10;
/** At most this many ACTIVE stages per pipeline (BR13). Enforced under `pipelineStagesLock`. */
export const MAX_ACTIVE_STAGES = 20;

/** Partial unique index over active pipeline names of a workspace; = `map` in schema.prisma. */
export const PIPELINE_NAME_UNIQUE = 'pipelines_workspace_id_name_active_key';
/** Partial unique index over active stage names of a pipeline; = `map` in schema.prisma. */
export const STAGE_NAME_UNIQUE = 'stages_workspace_id_pipeline_id_name_active_key';

export const PIPELINE_LIMIT_MESSAGE = `Pipeline limit reached: at most ${MAX_ACTIVE_PIPELINES} active pipelines`;
export const PIPELINE_NAME_MESSAGE = 'Pipeline name already exists';
export const STAGE_LIMIT_MESSAGE = `Stage limit reached: at most ${MAX_ACTIVE_STAGES} active stages per pipeline`;
export const STAGE_NAME_MESSAGE = 'Stage name already exists';
export const LAST_STAGE_MESSAGE = 'Pipeline must keep at least one stage';
export const STAGE_HAS_DEALS_MESSAGE = 'Stage has deals';
export const PIPELINE_HAS_DEALS_MESSAGE = 'Pipeline has deals';
