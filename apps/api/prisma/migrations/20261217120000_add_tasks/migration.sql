-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "due_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "assignee_id" UUID,
    "contact_id" UUID,
    "company_id" UUID,
    "deal_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tasks_workspace_id_due_at_id_idx" ON "tasks"("workspace_id", "due_at", "id");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_created_at_id_idx" ON "tasks"("workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_updated_at_id_idx" ON "tasks"("workspace_id", "updated_at", "id");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_title_id_idx" ON "tasks"("workspace_id", "title", "id");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_assignee_id_due_at_idx" ON "tasks"("workspace_id", "assignee_id", "due_at");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_contact_id_idx" ON "tasks"("workspace_id", "contact_id");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_company_id_idx" ON "tasks"("workspace_id", "company_id");

-- CreateIndex
CREATE INDEX "tasks_workspace_id_deal_id_idx" ON "tasks"("workspace_id", "deal_id");

-- CreateIndex
CREATE UNIQUE INDEX "deals_workspace_id_id_key" ON "deals"("workspace_id", "id");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- HAND-EDITED (CRM-038 D4): the column list makes a deleted membership null ONLY assignee_id (plain SET NULL would also
-- null the NOT NULL workspace_id and make leaving a workspace fail). PostgreSQL 15+. Keep it if this FK is ever regenerated.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_fkey" FOREIGN KEY ("workspace_id", "assignee_id") REFERENCES "memberships"("workspace_id", "user_id") ON DELETE SET NULL ("assignee_id") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_id_contact_id_fkey" FOREIGN KEY ("workspace_id", "contact_id") REFERENCES "contacts"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_id_company_id_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_id_deal_id_fkey" FOREIGN KEY ("workspace_id", "deal_id") REFERENCES "deals"("workspace_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

