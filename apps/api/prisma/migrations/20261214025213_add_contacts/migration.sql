-- CreateTable
CREATE TABLE "contacts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "first_name" TEXT COLLATE "und-x-icu" NOT NULL,
    "last_name" TEXT COLLATE "und-x-icu",
    "email" CITEXT COLLATE "und-x-icu",
    "phone" TEXT,
    "job_title" TEXT,
    "notes" TEXT,
    "company_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "contacts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contacts_workspace_id_created_at_id_idx" ON "contacts"("workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "contacts_workspace_id_updated_at_id_idx" ON "contacts"("workspace_id", "updated_at", "id");

-- CreateIndex
CREATE INDEX "contacts_workspace_id_first_name_id_idx" ON "contacts"("workspace_id", "first_name", "id");

-- CreateIndex
CREATE INDEX "contacts_workspace_id_last_name_id_idx" ON "contacts"("workspace_id", "last_name", "id");

-- CreateIndex
CREATE INDEX "contacts_workspace_id_email_id_idx" ON "contacts"("workspace_id", "email", "id");

-- CreateIndex
CREATE INDEX "contacts_workspace_id_company_id_idx" ON "contacts"("workspace_id", "company_id");

-- CreateIndex
CREATE UNIQUE INDEX "contacts_workspace_id_email_active_key" ON "contacts"("workspace_id", "email") WHERE ("deleted_at" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "companies_workspace_id_id_key" ON "companies"("workspace_id", "id");

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_workspace_id_company_id_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

