-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "contact_id" UUID,
    "company_id" UUID,
    "deal_id" UUID,
    "uploader_id" UUID,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attachments_workspace_id_contact_id_created_at_id_idx" ON "attachments"("workspace_id", "contact_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "attachments_workspace_id_company_id_created_at_id_idx" ON "attachments"("workspace_id", "company_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "attachments_workspace_id_deal_id_created_at_id_idx" ON "attachments"("workspace_id", "deal_id", "created_at", "id");

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_workspace_id_contact_id_fkey" FOREIGN KEY ("workspace_id", "contact_id") REFERENCES "contacts"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_workspace_id_company_id_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_workspace_id_deal_id_fkey" FOREIGN KEY ("workspace_id", "deal_id") REFERENCES "deals"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploader_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- HAND-WRITTEN (CRM-008 §3): db:drift cannot see CHECK constraints; schema.int-spec checks them with pg_get_constraintdef.
-- Keep them if this table is ever regenerated.
-- exactly one target
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_target_check"
  CHECK (num_nonnulls("contact_id", "company_id", "deal_id") = 1);

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_file_name_check"
  CHECK (char_length("file_name") BETWEEN 1 AND 255);

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_content_type_check"
  CHECK (char_length("content_type") BETWEEN 1 AND 100);

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_size_bytes_check"
  CHECK ("size_bytes" > 0);

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_sha256_check"
  CHECK ("sha256" ~ '^[0-9a-f]{64}$');
