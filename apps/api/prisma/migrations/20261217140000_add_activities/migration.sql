-- CreateEnum
CREATE TYPE "activity_type" AS ENUM ('note', 'deal_created', 'deal_stage_changed');

-- CreateTable
CREATE TABLE "activities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "type" "activity_type" NOT NULL,
    "body" TEXT,
    "payload" JSONB,
    "author_id" UUID,
    "contact_id" UUID,
    "company_id" UUID,
    "deal_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "activities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "activities_workspace_id_contact_id_created_at_id_idx" ON "activities"("workspace_id", "contact_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "activities_workspace_id_company_id_created_at_id_idx" ON "activities"("workspace_id", "company_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "activities_workspace_id_deal_id_created_at_id_idx" ON "activities"("workspace_id", "deal_id", "created_at", "id");

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_workspace_id_contact_id_fkey" FOREIGN KEY ("workspace_id", "contact_id") REFERENCES "contacts"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_workspace_id_company_id_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_workspace_id_deal_id_fkey" FOREIGN KEY ("workspace_id", "deal_id") REFERENCES "deals"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- HAND-WRITTEN (CRM-039 §4): db:drift cannot see CHECK constraints; schema.int-spec checks them with pg_get_constraintdef.
-- Keep them if this table is ever regenerated.
-- at least one target
ALTER TABLE "activities" ADD CONSTRAINT "activities_target_check"
  CHECK (num_nonnulls("contact_id", "company_id", "deal_id") >= 1);

-- a note has a body and no payload; a system event has a payload and no body
ALTER TABLE "activities" ADD CONSTRAINT "activities_kind_check"
  CHECK (("type" = 'note' AND "body" IS NOT NULL AND "payload" IS NULL)
      OR ("type" <> 'note' AND "body" IS NULL AND "payload" IS NOT NULL));

-- the payload is a small JSON object (stage snapshot)
ALTER TABLE "activities" ADD CONSTRAINT "activities_payload_check"
  CHECK ("payload" IS NULL OR (jsonb_typeof("payload") = 'object' AND octet_length("payload"::text) <= 2048));
