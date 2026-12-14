-- CreateEnum
CREATE TYPE "stage_type" AS ENUM ('open', 'won', 'lost');

-- CreateTable
CREATE TABLE "pipelines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "name" CITEXT COLLATE "und-x-icu" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "pipelines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "pipeline_id" UUID NOT NULL,
    "name" CITEXT COLLATE "und-x-icu" NOT NULL,
    "type" "stage_type" NOT NULL DEFAULT 'open',
    "position" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "stages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pipelines_workspace_id_created_at_id_idx" ON "pipelines"("workspace_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "pipelines_workspace_id_id_key" ON "pipelines"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "pipelines_workspace_id_name_active_key" ON "pipelines"("workspace_id", "name") WHERE ("deleted_at" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "stages_workspace_id_id_key" ON "stages"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stages_workspace_id_pipeline_id_name_active_key" ON "stages"("workspace_id", "pipeline_id", "name") WHERE ("deleted_at" IS NULL);

-- AddForeignKey
ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stages" ADD CONSTRAINT "stages_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stages" ADD CONSTRAINT "stages_workspace_id_pipeline_id_fkey" FOREIGN KEY ("workspace_id", "pipeline_id") REFERENCES "pipelines"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Hand-written (ADR 0008; drift does not see DEFERRABLE or CHECK, schema.int-spec does): a constraint instead of a
-- plain unique index so that reorder / shift rewrite positions in one statement (checked at the end of the statement).
-- A deleted stage has position NULL, and NULLs are distinct.
ALTER TABLE "stages" ADD CONSTRAINT "stages_workspace_id_pipeline_id_position_key" UNIQUE ("workspace_id", "pipeline_id", "position") DEFERRABLE INITIALLY IMMEDIATE;

-- Hand-written: active <=> has a position.
ALTER TABLE "stages" ADD CONSTRAINT "stages_position_check" CHECK (("deleted_at" IS NULL) = ("position" IS NOT NULL) AND "position" >= 0);

-- Backfill (ADR 0009): the default "Sales" pipeline for every workspace that has no pipeline row at all (a deleted
-- one counts, so a deleted "Sales" is never resurrected and a second run inserts nothing).
-- crm:backfill-default-pipeline:begin (template = src/pipelines/default-pipeline.ts, checked by migrations.int-spec)
WITH template ("name", "type", "position") AS (
  VALUES ('Lead', 'open'::"stage_type", 0), ('Qualified', 'open', 1), ('Proposal', 'open', 2),
         ('Negotiation', 'open', 3), ('Won', 'won', 4), ('Lost', 'lost', 5)
), p AS (
  INSERT INTO "pipelines" ("workspace_id", "name")
  SELECT w."id", 'Sales' FROM "workspaces" w
  WHERE NOT EXISTS (SELECT 1 FROM "pipelines" x WHERE x."workspace_id" = w."id")
  RETURNING "id", "workspace_id"
)
INSERT INTO "stages" ("workspace_id", "pipeline_id", "name", "type", "position")
SELECT p."workspace_id", p."id", t."name", t."type", t."position" FROM p CROSS JOIN template t;
-- crm:backfill-default-pipeline:end
