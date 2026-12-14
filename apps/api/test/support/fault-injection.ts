import type { PrismaService } from '../../src/prisma/prisma.service.js';

/**
 * Atomicity fixtures (CRM-037 AC1.14, AC10.3; design spike P10/P12). A DEFERRED constraint trigger on `stages` raises at
 * COMMIT when the stage belongs to a marked pipeline/workspace/owner, so everything the transaction wrote - also the
 * rows inserted BEFORE the stages (user, workspace, membership, session) - must disappear. Markers: a pipeline or
 * workspace named `fault-injection`, or an owner whose email starts with `fault-`. Test database only.
 */
export const FAULT_NAME = 'fault-injection';

export async function installStageFault(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION crm_test_stage_fault() RETURNS trigger AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pipelines p WHERE p.id = NEW.pipeline_id AND p.name = '${FAULT_NAME}')
         OR EXISTS (SELECT 1 FROM workspaces w WHERE w.id = NEW.workspace_id AND w.name = '${FAULT_NAME}')
         OR EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                    WHERE m.workspace_id = NEW.workspace_id AND u.email LIKE 'fault-%')
      THEN
        RAISE EXCEPTION 'injected fault';
      END IF;
      RETURN NULL;
    END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_stage_fault ON stages');
  await prisma.$executeRawUnsafe(
    `CREATE CONSTRAINT TRIGGER crm_test_stage_fault AFTER INSERT ON stages DEFERRABLE INITIALLY DEFERRED
     FOR EACH ROW EXECUTE FUNCTION crm_test_stage_fault()`,
  );
}

/** Idempotent. Call from `finally`/`afterAll`; `resetDatabase` also removes it. */
export async function uninstallStageFault(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_stage_fault ON stages');
  await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_test_stage_fault()');
}
