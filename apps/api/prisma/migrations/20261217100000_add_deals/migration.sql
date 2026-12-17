-- CreateTable
CREATE TABLE "deals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "pipeline_id" UUID NOT NULL,
    "stage_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "amount_minor" BIGINT,
    "currency" TEXT,
    "contact_id" UUID,
    "company_id" UUID,
    "expected_close_date" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "deals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "deals_workspace_id_created_at_id_idx" ON "deals"("workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_updated_at_id_idx" ON "deals"("workspace_id", "updated_at", "id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_title_id_idx" ON "deals"("workspace_id", "title", "id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_amount_minor_id_idx" ON "deals"("workspace_id", "amount_minor", "id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_expected_close_date_id_idx" ON "deals"("workspace_id", "expected_close_date", "id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_pipeline_id_stage_id_idx" ON "deals"("workspace_id", "pipeline_id", "stage_id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_contact_id_idx" ON "deals"("workspace_id", "contact_id");

-- CreateIndex
CREATE INDEX "deals_workspace_id_company_id_idx" ON "deals"("workspace_id", "company_id");

-- CreateIndex
CREATE UNIQUE INDEX "contacts_workspace_id_id_key" ON "contacts"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stages_workspace_id_pipeline_id_id_key" ON "stages"("workspace_id", "pipeline_id", "id");

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_workspace_id_pipeline_id_stage_id_fkey" FOREIGN KEY ("workspace_id", "pipeline_id", "stage_id") REFERENCES "stages"("workspace_id", "pipeline_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_workspace_id_contact_id_fkey" FOREIGN KEY ("workspace_id", "contact_id") REFERENCES "contacts"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_workspace_id_company_id_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- Hand-written (CRM-040 design 3.2; drift does not see CHECK constraints, schema.int-spec does).
-- 10^15 - 1 < 2^53: the amount is a safe JSON number in the API (D5).
ALTER TABLE "deals" ADD CONSTRAINT "deals_amount_minor_check" CHECK ("amount_minor" BETWEEN 0 AND 999999999999999);

-- ISO 4217 shape only; the code list is checked by the API (D7).
ALTER TABLE "deals" ADD CONSTRAINT "deals_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

-- The amount and its currency are set together or not at all (D6).
ALTER TABLE "deals" ADD CONSTRAINT "deals_amount_currency_check" CHECK (("amount_minor" IS NULL) = ("currency" IS NULL));
