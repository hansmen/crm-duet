import type { PrismaService } from '../../src/prisma/prisma.service.js';

/** Direct insert of an ACTIVE task (any workspace). `extra`: description, dueAt, completedAt, assigneeId, contactId, companyId, dealId, deletedAt. */
export async function createTask(
  prisma: PrismaService,
  workspaceId: string,
  title = 'Task',
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const t = await prisma.task.create({ data: { workspaceId, title, ...extra } });
  return { id: t.id };
}

/** All tasks of a workspace, deleted ones included (all columns, `updated_at` too, ordered) for "did not change" checks. */
export async function snapshotTasks(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.task.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}

/**
 * Invariant I-T of CRM-038 (AC7.1) as ONE query over the whole database; returns the violations (empty = ok): a task
 * with an assignee that is not a member of the task's workspace. (The foreign key guarantees it; the test proves that
 * the races cannot get around it.)
 */
export async function invariantIT(prisma: PrismaService): Promise<{ invariant: string; id: string }[]> {
  return prisma.$queryRaw<{ invariant: string; id: string }[]>`
    SELECT 'I-T assignee' AS invariant, t.id::text AS id FROM tasks t
    WHERE t.assignee_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = t.workspace_id AND m.user_id = t.assignee_id)`;
}
