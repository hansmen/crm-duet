import { Prisma } from '../generated/prisma/client.js';

/**
 * The gated CTE statements of deals (CRM-040 design 4.2), same conventions as `pipeline-statements.ts`: pure builders of
 * `Prisma.Sql`, every value a bound parameter, ONE operator that reads the facts (found / same pipeline / active ...)
 * from the snapshot taken AFTER the advisory lock (the service runs `[pipelineStagesLock(shared), statement]` at READ
 * COMMITTED), changes data only when every fact allows it, and returns one row: the facts plus the deal JSON.
 * Every table is filtered by `workspace_id = ws` and an explicit `deleted_at` state. The deal columns are camelCase
 * aliases; `amountMinor` is a JSON number (safe, < 2^53, D5) and the date is `YYYY-MM-DD`.
 */

/** A deal as returned by the statements (JSON). */
export interface DealRow {
  id: string;
  pipelineId: string;
  stageId: string;
  title: string;
  amountMinor: number | null;
  currency: string | null;
  contactId: string | null;
  companyId: string | null;
  expectedCloseDate: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface CreateDealResult {
  stageFound: boolean;
  contactFound: boolean;
  companyFound: boolean;
  deal: DealRow | null;
}

export interface MoveDealResult {
  dealFound: boolean;
  stageFound: boolean;
  samePipeline: boolean;
  deal: DealRow | null;
}

export interface RestoreDealResult {
  dealFound: boolean;
  stageFound: boolean;
  samePipeline: boolean;
  pipelineActive: boolean;
  stageActive: boolean;
  deal: DealRow | null;
}

// Constant column lists (no values): `RETURNING` with the table prefix, and plain columns for a SELECT.
const DEAL_RETURNING = Prisma.raw(
  'deals.id, deals.pipeline_id AS "pipelineId", deals.stage_id AS "stageId", deals.title, deals.amount_minor AS "amountMinor", ' +
    'deals.currency, deals.contact_id AS "contactId", deals.company_id AS "companyId", ' +
    'deals.expected_close_date AS "expectedCloseDate", deals.notes, deals.created_at AS "createdAt", ' +
    'deals.updated_at AS "updatedAt", deals.deleted_at AS "deletedAt"',
);
const DEAL_COLUMNS = Prisma.raw(
  'id, pipeline_id AS "pipelineId", stage_id AS "stageId", title, amount_minor AS "amountMinor", currency, ' +
    'contact_id AS "contactId", company_id AS "companyId", expected_close_date AS "expectedCloseDate", notes, ' +
    'created_at AS "createdAt", updated_at AS "updatedAt", deleted_at AS "deletedAt"',
);

export interface NewDeal {
  title: string;
  stageId: string;
  /** Minor units as a number (< 2^53, D5); the statement turns it into a string for the driver and casts it to bigint. */
  amountMinor: number | null;
  currency: string | null;
  contactId: string | null;
  companyId: string | null;
  expectedCloseDate: string | null;
  notes: string | null;
}

/**
 * POST /deals: the deal goes into an ACTIVE stage of an ACTIVE pipeline of the workspace (its pipeline is taken from the
 * stage, never from the client), linked to an active contact / company of the workspace; the insert is gated by all
 * three facts.
 */
export function createDealSql(ws: string, b: NewDeal, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH st AS (
      SELECT id, pipeline_id FROM stages
      WHERE workspace_id = ${ws}::uuid AND id = ${b.stageId}::uuid AND deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = stages.pipeline_id AND deleted_at IS NULL)
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM st) AS "stageFound",
             (${b.contactId}::uuid IS NULL OR EXISTS (
               SELECT 1 FROM contacts WHERE workspace_id = ${ws}::uuid AND id = ${b.contactId}::uuid AND deleted_at IS NULL)) AS "contactFound",
             (${b.companyId}::uuid IS NULL OR EXISTS (
               SELECT 1 FROM companies WHERE workspace_id = ${ws}::uuid AND id = ${b.companyId}::uuid AND deleted_at IS NULL)) AS "companyFound"
    ), ins AS (
      INSERT INTO deals (workspace_id, pipeline_id, stage_id, title, amount_minor, currency, contact_id, company_id,
                         expected_close_date, notes, created_at, updated_at)
      SELECT ${ws}::uuid, st.pipeline_id, st.id, ${b.title}::text, ${b.amountMinor === null ? null : String(b.amountMinor)}::bigint,
             ${b.currency}::text, ${b.contactId}::uuid, ${b.companyId}::uuid, ${b.expectedCloseDate}::date, ${b.notes}::text,
             ${now}::timestamptz, ${now}::timestamptz
      FROM st, facts f
      WHERE f."stageFound" AND f."contactFound" AND f."companyFound"
      RETURNING ${DEAL_RETURNING}
    )
    SELECT f."stageFound", f."contactFound", f."companyFound", (SELECT row_to_json(ins) FROM ins) AS deal
    FROM facts f`;
}

/**
 * POST /deals/:id/move: an active deal goes to an active stage of the SAME pipeline. A move into the stage the deal is
 * already in (by the snapshot) is a successful no-op (the row is returned unchanged, `updated_at` too).
 * `deal` is NULL when every fact allows the move but the UPDATE did not happen because a concurrent writer changed the
 * row after the snapshot (EvalPlanQual: deleted, or already in the target stage); the snapshot row `d` is stale then, so
 * the service re-reads the deal (CRM-038 AC0.1).
 */
export function moveDealSql(ws: string, dealId: string, stageId: string, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH d AS (
      SELECT ${DEAL_COLUMNS} FROM deals
      WHERE workspace_id = ${ws}::uuid AND id = ${dealId}::uuid AND deleted_at IS NULL
    ), st AS (
      SELECT id, pipeline_id FROM stages
      WHERE workspace_id = ${ws}::uuid AND id = ${stageId}::uuid AND deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM pipelines WHERE workspace_id = ${ws}::uuid AND id = stages.pipeline_id AND deleted_at IS NULL)
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM d) AS "dealFound",
             EXISTS (SELECT 1 FROM st) AS "stageFound",
             EXISTS (SELECT 1 FROM d, st WHERE d."pipelineId" = st.pipeline_id) AS "samePipeline"
    ), upd AS (
      UPDATE deals SET stage_id = st.id, updated_at = ${now}::timestamptz
      FROM st, facts f
      WHERE deals.workspace_id = ${ws}::uuid AND deals.id = ${dealId}::uuid AND deals.deleted_at IS NULL
        AND f."dealFound" AND f."stageFound" AND f."samePipeline" AND deals.stage_id <> st.id
      RETURNING ${DEAL_RETURNING}
    )
    SELECT f."dealFound", f."stageFound", f."samePipeline",
           COALESCE((SELECT row_to_json(upd) FROM upd),
                    (SELECT row_to_json(d) FROM d WHERE f."stageFound" AND d."stageId" = (SELECT id FROM st))) AS deal
    FROM facts f`;
}

/**
 * POST /deals/:id/restore: a deleted deal becomes active in `stageId` (an ACTIVE stage of its pipeline) or, without it,
 * in the stage it was deleted from. The target stage and its pipeline must be active; a deleted contact / company does
 * not block (the view shows null). The facts are ordered as the errors of AC5.4. `deal` is NULL when every fact allows
 * the restore but the UPDATE did not happen (a concurrent restore won): the service answers 404 (CRM-038 AC0.2).
 */
export function restoreDealSql(ws: string, dealId: string, stageId: string | null, now: Date): Prisma.Sql {
  return Prisma.sql`
    WITH d AS (
      SELECT ${DEAL_COLUMNS} FROM deals
      WHERE workspace_id = ${ws}::uuid AND id = ${dealId}::uuid AND deleted_at IS NOT NULL
    ), tgt AS (
      SELECT COALESCE(${stageId}::uuid, d."stageId") AS id FROM d
    ), st AS (
      SELECT id, pipeline_id, true AS active FROM stages
      WHERE workspace_id = ${ws}::uuid AND id = (SELECT id FROM tgt) AND deleted_at IS NULL
      UNION ALL
      SELECT id, pipeline_id, false AS active FROM stages
      WHERE workspace_id = ${ws}::uuid AND id = (SELECT id FROM tgt) AND deleted_at IS NOT NULL
    ), facts AS (
      SELECT EXISTS (SELECT 1 FROM d) AS "dealFound",
             EXISTS (SELECT 1 FROM st WHERE ${stageId}::uuid IS NULL OR st.active) AS "stageFound",
             EXISTS (SELECT 1 FROM d, st WHERE d."pipelineId" = st.pipeline_id) AS "samePipeline",
             EXISTS (SELECT 1 FROM pipelines
                     WHERE workspace_id = ${ws}::uuid AND id = (SELECT "pipelineId" FROM d) AND deleted_at IS NULL) AS "pipelineActive",
             EXISTS (SELECT 1 FROM st WHERE st.active) AS "stageActive"
    ), upd AS (
      UPDATE deals SET deleted_at = NULL, stage_id = st.id, updated_at = ${now}::timestamptz
      FROM st, facts f
      WHERE deals.workspace_id = ${ws}::uuid AND deals.id = ${dealId}::uuid AND deals.deleted_at IS NOT NULL
        AND f."dealFound" AND f."stageFound" AND f."samePipeline" AND f."pipelineActive" AND f."stageActive"
      RETURNING ${DEAL_RETURNING}
    )
    SELECT f."dealFound", f."stageFound", f."samePipeline", f."pipelineActive", f."stageActive",
           (SELECT row_to_json(upd) FROM upd) AS deal
    FROM facts f`;
}
