import { Prisma, type StageType } from '../generated/prisma/client.js';
import { MAX_ACTIVE_PIPELINES, MAX_ACTIVE_STAGES } from './pipelines.constants.js';

/**
 * The gated CTE statements of pipelines and stages (ADR 0008, CRM-037 design 4.2/4.3). Pure builders of `Prisma.Sql`:
 * every value (workspace, ids, names, timestamps, limits) is a bound parameter, the text is constant. Each statement
 * is ONE operator that
 *  - reads the facts it needs (found / under the limit / name free ...) from the snapshot taken AFTER the advisory
 *    lock (the service runs `[lock, statement]` as a batch at READ COMMITTED),
 *  - changes data only when every fact allows it (the gate), and
 *  - returns one row: the facts, so that the service maps a refusal to 404/409/400 without a second round, plus the
 *    rows it wrote, so that the response describes exactly what was done.
 * Every table is filtered by `workspace_id = ws` and an explicit `deleted_at` state; a pipeline is always reached
 * through the `pipe` CTE (active, of this workspace). `updated_at` is written explicitly and only for the row the
 * operation is about (BR16): Prisma's `@updatedAt` does not exist in raw SQL, and shifts and reorder do not touch it.
 * Timestamps in the JSON columns are ISO-like strings; the service normalizes them.
 */

/** A stage as returned by the statements (camelCase keys, JSON). */
export interface StageRow {
  id: string;
  pipelineId: string;
  name: string;
  type: StageType;
  position: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface PipelineRow {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface CreatePipelineResult {
  underLimit: boolean;
  nameFree: boolean;
  stagesDistinct: boolean;
  pipeline: PipelineRow | null;
  stages: StageRow[] | null;
}

export interface RestorePipelineResult {
  found: boolean;
  underLimit: boolean;
  nameFree: boolean;
  pipeline: PipelineRow | null;
  stages: StageRow[] | null;
}

export interface CreateStageResult {
  pipelineFound: boolean;
  underLimit: boolean;
  nameFree: boolean;
  stage: StageRow | null;
}

export interface DeleteStageResult {
  pipelineFound: boolean;
  stageFound: boolean;
  /** No ACTIVE deal sits in the stage (CRM-040, AC6.1). */
  noDeals: boolean;
  notLast: boolean;
}

export interface DeletePipelineResult {
  found: boolean;
  /** No ACTIVE deal sits in any stage of the pipeline (CRM-040, AC6.2). */
  noDeals: boolean;
}

export interface RestoreStageResult {
  pipelineFound: boolean;
  stageFound: boolean;
  underLimit: boolean;
  nameFree: boolean;
  stage: StageRow | null;
}

export interface ReorderStagesResult {
  pipelineFound: boolean;
  ok: boolean;
  stages: StageRow[] | null;
}

// Constant column lists (no values): `RETURNING` of a stage / of a pipeline, in the shape of StageRow / PipelineRow.
const STAGE_RETURNING = Prisma.raw(
  'stages.id, stages.pipeline_id AS "pipelineId", stages.name::text AS name, stages.type, stages.position, ' +
    'stages.created_at AS "createdAt", stages.updated_at AS "updatedAt", stages.deleted_at AS "deletedAt"',
);
const STAGE_COLUMNS = Prisma.raw(
  'id, pipeline_id AS "pipelineId", name::text AS name, type, position, created_at AS "createdAt", ' +
    'updated_at AS "updatedAt", deleted_at AS "deletedAt"',
);
const PIPELINE_RETURNING = Prisma.raw(
  'pipelines.id, pipelines.name::text AS name, pipelines.created_at AS "createdAt", ' +
    'pipelines.updated_at AS "updatedAt", pipelines.deleted_at AS "deletedAt"',
);

/** POST /pipelines: pipeline + its stages (positions 0..n-1), gated by the limit, the active name and distinct stage names. */
export function createPipelineSql(
  ws: string,
  name: string,
  stages: { names: string[]; types: StageType[] },
  now: Date,
  id: string,
): Prisma.Sql {
  return Prisma.sql`
    WITH active AS (
      SELECT name FROM pipelines WHERE workspace_id = ${ws}::uuid AND deleted_at IS NULL
    ), input AS (
      SELECT t.name, t.type, t.ord
      FROM unnest(${stages.names}::text[], ${stages.types}::stage_type[]) WITH ORDINALITY AS t(name, type, ord)
    ), facts AS (
      SELECT (SELECT count(*) FROM active) < ${MAX_ACTIVE_PIPELINES}::int AS "underLimit",
             NOT EXISTS (SELECT 1 FROM active WHERE name = ${name}::citext) AS "nameFree",
             -- the same collation as the unique index (ICU), not the database default: the gate must agree with the index
             (SELECT count(DISTINCT name::citext COLLATE "und-x-icu") FROM input) = cardinality(${stages.names}::text[]) AS "stagesDistinct"
    ), p AS (
      INSERT INTO pipelines (id, workspace_id, name, created_at, updated_at)
      SELECT ${id}::uuid, ${ws}::uuid, ${name}::citext, ${now}::timestamptz, ${now}::timestamptz
      FROM facts WHERE "underLimit" AND "nameFree" AND "stagesDistinct"
      RETURNING ${PIPELINE_RETURNING}
    ), s AS (
      INSERT INTO stages (workspace_id, pipeline_id, name, type, position, created_at, updated_at)
      SELECT ${ws}::uuid, p.id, i.name::citext, i.type, i.ord - 1, ${now}::timestamptz, ${now}::timestamptz
      FROM p CROSS JOIN input i
      RETURNING ${STAGE_RETURNING}
    )
    SELECT f."underLimit", f."nameFree", f."stagesDistinct",
           (SELECT row_to_json(p) FROM p) AS pipeline,
           (SELECT json_agg(s ORDER BY s.position) FROM s) AS stages
    FROM facts f`;
}

/** POST /pipelines/:id/restore: un-delete under the limit and the name; returns the pipeline and its active stages. */
export function restorePipelineSql(ws: string, id: string, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH target AS (
      SELECT id, name FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = ${id}::uuid AND deleted_at IS NOT NULL
    ), active AS (
      SELECT name FROM pipelines WHERE workspace_id = ${ws}::uuid AND deleted_at IS NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM target) AS found,
             (SELECT count(*) FROM active) < ${MAX_ACTIVE_PIPELINES}::int AS "underLimit",
             NOT EXISTS (SELECT 1 FROM active a JOIN target t ON a.name = t.name) AS "nameFree"
    ), p AS (
      UPDATE pipelines SET deleted_at = NULL, updated_at = ${now}::timestamptz
      FROM facts f
      WHERE pipelines.workspace_id = ${ws}::uuid AND pipelines.id = ${id}::uuid AND pipelines.deleted_at IS NOT NULL
        AND f.found AND f."underLimit" AND f."nameFree"
      RETURNING ${PIPELINE_RETURNING}
    )
    SELECT f.found, f."underLimit", f."nameFree",
           (SELECT row_to_json(p) FROM p) AS pipeline,
           (SELECT json_agg(x ORDER BY x.position)
              FROM (SELECT ${STAGE_COLUMNS} FROM stages
                    WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${id}::uuid AND deleted_at IS NULL) x) AS stages
    FROM facts f`;
}

/**
 * POST .../stages: the new stage at `position` (clamped to the end; absent = the end), the stages from there on shift
 * by +1 in the same operator. The deferrable unique constraint is checked at the end of the statement (ADR 0008).
 */
export function createStageSql(
  ws: string,
  pipelineId: string,
  stage: { name: string; type: StageType; position: number | undefined },
  now: Date,
): Prisma.Sql {
  return Prisma.sql`
    WITH pipe AS (
      SELECT id FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), active AS (
      SELECT name FROM stages WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM pipe) AS "pipelineFound",
             (SELECT count(*) FROM active) < ${MAX_ACTIVE_STAGES}::int AS "underLimit",
             NOT EXISTS (SELECT 1 FROM active WHERE name = ${stage.name}::citext) AS "nameFree",
             (SELECT count(*) FROM active)::int AS n
    ), gate AS (
      SELECT LEAST(COALESCE(${stage.position ?? null}::int, n), n) AS at
      FROM facts WHERE "pipelineFound" AND "underLimit" AND "nameFree"
    ), shifted AS (
      UPDATE stages SET position = stages.position + 1
      FROM gate
      WHERE stages.workspace_id = ${ws}::uuid AND stages.pipeline_id = ${pipelineId}::uuid
        AND stages.deleted_at IS NULL AND stages.position >= gate.at
      RETURNING stages.id
    ), ins AS (
      INSERT INTO stages (workspace_id, pipeline_id, name, type, position, created_at, updated_at)
      SELECT ${ws}::uuid, ${pipelineId}::uuid, ${stage.name}::citext, ${stage.type}::stage_type, gate.at,
             ${now}::timestamptz, ${now}::timestamptz
      FROM gate
      RETURNING ${STAGE_RETURNING}
    )
    SELECT f."pipelineFound", f."underLimit", f."nameFree", (SELECT row_to_json(ins) FROM ins) AS stage
    FROM facts f`;
}

/**
 * DELETE .../stages/:id: soft delete (`position = NULL`) and close the gap (positions after it move by -1) in ONE
 * UPDATE. Refused (nothing changes) while an active deal sits in the stage (`noDeals`, CRM-040; the caller holds the
 * pipeline lock EXCLUSIVE, deal writers hold it shared, so the fact cannot be overtaken by an insert) and for the last
 * active stage of the pipeline.
 */
export function deleteStageSql(ws: string, pipelineId: string, stageId: string, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH pipe AS (
      SELECT id FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), target AS (
      SELECT id, position FROM stages
      WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND id = ${stageId}::uuid AND deleted_at IS NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM pipe) AS "pipelineFound",
             EXISTS (SELECT 1 FROM target) AS "stageFound",
             NOT EXISTS (SELECT 1 FROM deals
               WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND stage_id = ${stageId}::uuid
                 AND deleted_at IS NULL) AS "noDeals",
             (SELECT count(*) FROM stages
               WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND deleted_at IS NULL) > 1 AS "notLast"
    ), upd AS (
      UPDATE stages SET
        deleted_at = CASE WHEN stages.id = t.id THEN ${now}::timestamptz ELSE stages.deleted_at END,
        updated_at = CASE WHEN stages.id = t.id THEN ${now}::timestamptz ELSE stages.updated_at END,
        position = CASE WHEN stages.id = t.id THEN NULL ELSE stages.position - 1 END
      FROM target t, facts f
      WHERE stages.workspace_id = ${ws}::uuid AND stages.pipeline_id = ${pipelineId}::uuid
        AND stages.deleted_at IS NULL AND stages.position >= t.position
        AND f."pipelineFound" AND f."stageFound" AND f."noDeals" AND f."notLast"
      RETURNING stages.id
    )
    SELECT f."pipelineFound", f."stageFound", f."noDeals", f."notLast" FROM facts f`;
}

/**
 * DELETE /pipelines/:id: soft delete, refused (nothing changes) while an active deal sits in any stage of the pipeline.
 * The stages are not touched (BR10). Runs under the pipeline lock EXCLUSIVE (deal writers hold it shared).
 */
export function deletePipelineSql(ws: string, id: string, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH target AS (
      SELECT id FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = ${id}::uuid AND deleted_at IS NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM target) AS found,
             NOT EXISTS (SELECT 1 FROM deals
               WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${id}::uuid AND deleted_at IS NULL) AS "noDeals"
    ), upd AS (
      UPDATE pipelines SET deleted_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
      FROM facts f
      WHERE pipelines.workspace_id = ${ws}::uuid AND pipelines.id = ${id}::uuid AND pipelines.deleted_at IS NULL
        AND f.found AND f."noDeals"
      RETURNING pipelines.id
    )
    SELECT f.found, f."noDeals" FROM facts f`;
}

/** POST .../stages/:id/restore: back to the end of the pipeline, under the limit and the active name. */
export function restoreStageSql(ws: string, pipelineId: string, stageId: string, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH pipe AS (
      SELECT id FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), target AS (
      SELECT id, name FROM stages
      WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND id = ${stageId}::uuid AND deleted_at IS NOT NULL
    ), active AS (
      SELECT name FROM stages WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM pipe) AS "pipelineFound",
             EXISTS (SELECT 1 FROM target) AS "stageFound",
             (SELECT count(*) FROM active) < ${MAX_ACTIVE_STAGES}::int AS "underLimit",
             NOT EXISTS (SELECT 1 FROM active a JOIN target t ON a.name = t.name) AS "nameFree",
             (SELECT count(*) FROM active)::int AS n
    ), st AS (
      UPDATE stages SET deleted_at = NULL, updated_at = ${now}::timestamptz, position = f.n
      FROM facts f
      WHERE stages.workspace_id = ${ws}::uuid AND stages.pipeline_id = ${pipelineId}::uuid
        AND stages.id = ${stageId}::uuid AND stages.deleted_at IS NOT NULL
        AND f."pipelineFound" AND f."stageFound" AND f."underLimit" AND f."nameFree"
      RETURNING ${STAGE_RETURNING}
    )
    SELECT f."pipelineFound", f."stageFound", f."underLimit", f."nameFree", (SELECT row_to_json(st) FROM st) AS stage
    FROM facts f`;
}

/**
 * PUT .../stages/order: `stageIds` must be EXACTLY the active stages of the pipeline (no more, no fewer, no
 * duplicates); positions become `ordinality - 1` in ONE UPDATE. Otherwise `ok = false` and nothing changes.
 */
export function reorderStagesSql(ws: string, pipelineId: string, stageIds: string[]): Prisma.Sql {
  return Prisma.sql`
    WITH pipe AS (
      SELECT id FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), input AS (
      SELECT t.id, t.ord FROM unnest(${stageIds}::uuid[]) WITH ORDINALITY AS t(id, ord)
    ), active AS (
      SELECT id FROM stages WHERE workspace_id = ${ws}::uuid AND pipeline_id = ${pipelineId}::uuid AND deleted_at IS NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM pipe) AS "pipelineFound",
             (SELECT count(*) FROM active) = (SELECT count(*) FROM input)
               AND (SELECT count(DISTINCT id) FROM input) = (SELECT count(*) FROM input)
               AND NOT EXISTS (SELECT 1 FROM input i WHERE NOT EXISTS (SELECT 1 FROM active a WHERE a.id = i.id)) AS ok
    ), upd AS (
      UPDATE stages SET position = i.ord - 1
      FROM input i, facts f
      WHERE stages.id = i.id AND stages.workspace_id = ${ws}::uuid AND stages.pipeline_id = ${pipelineId}::uuid
        AND stages.deleted_at IS NULL AND f."pipelineFound" AND f.ok
      RETURNING ${STAGE_RETURNING}
    )
    SELECT f."pipelineFound", f.ok, (SELECT json_agg(u ORDER BY u.position) FROM upd u) AS stages
    FROM facts f`;
}
