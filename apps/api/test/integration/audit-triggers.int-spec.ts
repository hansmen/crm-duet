import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AuditRetention } from '../../src/audit/audit-retention.js';
import type { Env } from '../../src/config/env.schema.js';
import { auditActor, auditedTransaction } from '../../src/audit/audited-transaction.js';
import { isIdempotencyLeaseLost } from '../../src/common/prisma-errors.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { caught, createTestPrisma, purgeAuditEvents, resetDatabase, sqlState } from '../support/db.js';

interface Event {
  action: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  changes: Record<string, [unknown, unknown]>;
}

/** CRM-046 AC17, AC20-23, AC28: the row triggers of the audit log against PostgreSQL (the spike of the design included). */
describe('audit triggers (CRM-046)', () => {
  let prisma: PrismaService;
  let ws: string;
  let actor: string;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    ws = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    actor = (await prisma.user.create({ data: { email: `actor-${randomUUID()}@x.test` } })).id;
  });

  const events = (entityType?: string) =>
    prisma.$queryRaw<Event[]>`
      SELECT action, entity_type AS "entityType", entity_id AS "entityId", actor_id AS "actorId", changes
      FROM audit_events WHERE workspace_id = ${ws}::uuid AND (${entityType ?? null}::text IS NULL OR entity_type = ${entityType ?? null}::text)
      ORDER BY created_at, id`;
  const audited = <T>(write: Parameters<typeof auditedTransaction>[2]) => auditedTransaction<[T]>(prisma, actor, write);

  it('AC28 the functions and one trigger per covered table exist (Prisma does not model them; db:drift ignores them)', async () => {
    const functions = await prisma.$queryRaw<{ proname: string }[]>`
      SELECT proname FROM pg_proc WHERE proname LIKE 'crm\\_%' ESCAPE '\\' ORDER BY proname`;
    expect(functions.map((f) => f.proname)).toEqual([
      'crm_audit_events_append_only',
      'crm_audit_events_guard_delete',
      'crm_audit_events_guard_truncate',
      'crm_audit_row',
      'crm_camel',
      'crm_idempotency_commit',
    ]);
    const triggers = await prisma.$queryRaw<{ tgname: string; table: string }[]>`
      SELECT t.tgname, c.relname AS "table" FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE t.tgname LIKE 'crm\\_audit%' ESCAPE '\\' AND NOT t.tgisinternal ORDER BY t.tgname`;
    expect(triggers.map((t) => [t.tgname, t.table])).toEqual([
      ['crm_audit_attachments', 'attachments'],
      ['crm_audit_companies', 'companies'],
      ['crm_audit_contacts', 'contacts'],
      ['crm_audit_deals', 'deals'],
      ['crm_audit_events_no_delete', 'audit_events'],
      ['crm_audit_events_no_truncate', 'audit_events'],
      ['crm_audit_events_no_update', 'audit_events'],
      ['crm_audit_memberships', 'memberships'],
      ['crm_audit_notes_insert', 'activities'],
      ['crm_audit_notes_update', 'activities'],
      ['crm_audit_pipelines', 'pipelines'],
      ['crm_audit_stages_insert', 'stages'],
      ['crm_audit_stages_update', 'stages'],
      ['crm_audit_tasks', 'tasks'],
      ['crm_audit_workspaces', 'workspaces'],
    ]);
  });

  it('spike (a)+AC22 the actor set first in a batch is seen by the trigger of the next statement; it does not leak to the next use of the pool', async () => {
    const [created] = await audited<{ id: string }>([prisma.company.create({ data: { workspaceId: ws, name: 'A' }, select: { id: true } })]);
    for (let i = 0; i < 5; i++) await prisma.company.create({ data: { workspaceId: ws, name: `direct${i}` } }); // no context: system
    const all = await events('company');
    expect(all).toHaveLength(6);
    expect(all[0]).toMatchObject({ action: 'created', entityId: created.id, actorId: actor });
    expect(all.slice(1).map((e) => e.actorId)).toEqual([null, null, null, null, null]);
  });

  it('AC17 an update lists only the changed whitelisted fields as [before, after]; updated_at alone writes nothing', async () => {
    const c = await prisma.company.create({ data: { workspaceId: ws, name: 'Acme', phone: '1' } });
    await audited([prisma.company.update({ where: { id: c.id }, data: { name: 'Acme 2', phone: '1', website: 'https://a.test' } })]);
    await audited([prisma.company.update({ where: { id: c.id }, data: { name: 'Acme 2' } })]); // same value: no audited change
    await prisma.$executeRaw`UPDATE companies SET updated_at = now() + interval '1 second' WHERE id = ${c.id}::uuid`;
    const rows = await events('company');
    expect(rows.map((e) => e.action)).toEqual(['created', 'updated']);
    expect(rows[0]!.changes).toEqual({ name: [null, 'Acme'], phone: [null, '1'] }); // created: non-null fields only
    expect(rows[1]).toMatchObject({ actorId: actor, changes: { name: ['Acme', 'Acme 2'], website: [null, 'https://a.test'] } });
    expect(Object.keys(rows[1]!.changes).sort()).toEqual(['name', 'website']);
  });

  it('soft delete and restore are `deleted` / `restored` with deletedAt only', async () => {
    const c = await prisma.company.create({ data: { workspaceId: ws, name: 'Acme' } });
    await audited([prisma.company.updateMany({ where: { id: c.id }, data: { deletedAt: new Date() } })]);
    await audited([prisma.company.updateMany({ where: { id: c.id }, data: { deletedAt: null } })]);
    const rows = await events('company');
    expect(rows.map((e) => e.action)).toEqual(['created', 'deleted', 'restored']);
    expect(Object.keys(rows[1]!.changes)).toEqual(['deletedAt']);
    expect(rows[1]!.changes['deletedAt']![1]).not.toBeNull();
    expect(rows[2]!.changes['deletedAt']![0]).not.toBeNull();
    expect(rows[2]!.changes['deletedAt']![1]).toBeNull();
  });

  it('AC20 columns outside the whitelist never appear: timestamps, storage hash, a search vector added later; a purge is `removed` by the system', async () => {
    const contact = await prisma.contact.create({ data: { workspaceId: ws, firstName: 'Olena', email: 'o@x.test' } });
    await prisma.$executeRaw`UPDATE contacts SET search_vector = to_tsvector('simple', 'olena'), updated_at = now() WHERE id = ${contact.id}::uuid`;
    const att = await audited<{ id: string }>([
      prisma.attachment.create({
        data: { id: randomUUID(), workspaceId: ws, contactId: contact.id, uploaderId: actor, fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 5, sha256: 'a'.repeat(64) },
        select: { id: true },
      }),
    ]);
    await prisma.attachment.updateMany({ where: { id: att[0].id }, data: { deletedAt: new Date() } });
    await prisma.attachment.deleteMany({ where: { id: att[0].id } }); // the purge job: no actor
    const all = await events();
    const text = JSON.stringify(all);
    for (const forbidden of ['search_vector', 'searchVector', 'storage', 'sha256', 'createdAt', 'updatedAt', 'created_at', 'updated_at', 'a'.repeat(64)]) expect(text).not.toContain(forbidden);
    expect(all.filter((e) => e.entityType === 'contact').map((e) => e.action)).toEqual(['created']); // the vector update wrote nothing
    const attachment = all.filter((e) => e.entityType === 'attachment');
    expect(attachment.map((e) => [e.action, e.actorId])).toEqual([['created', actor], ['deleted', null], ['removed', null]]);
    expect(attachment[2]!.changes).toMatchObject({ fileName: ['a.pdf', null], sizeBytes: [5, null] });
  });

  it('AC21 a batch that fails after the write leaves no event; a gated statement that changes nothing writes none', async () => {
    const err = await caught(() =>
      auditedTransaction(prisma, actor, [prisma.company.create({ data: { workspaceId: ws, name: 'Doomed' } })], {
        idempotency: { claim: { id: randomUUID(), token: randomUUID() }, entity: 'company', resourceId: randomUUID() },
      }),
    );
    expect(isIdempotencyLeaseLost(err)).toBe(true); // SQLSTATE CR409 of crm_idempotency_commit
    expect(await prisma.company.count({ where: { workspaceId: ws } })).toBe(0);
    expect(await events()).toEqual([]);
    const [{ count }] = await audited<{ count: number }>([prisma.company.updateMany({ where: { workspaceId: ws, name: 'nobody' }, data: { name: 'x' } })]);
    expect(count).toBe(0);
    expect(await events()).toEqual([]);
  });

  it('AC22 an invalid actor setting is a system write (the write itself never fails because of the audit)', async () => {
    await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('crm.actor_id', 'not-a-uuid', true)`,
      prisma.company.create({ data: { workspaceId: ws, name: 'X' } }),
    ]);
    await prisma.$transaction([auditActor(prisma, ''), prisma.company.create({ data: { workspaceId: ws, name: 'Y' } })]);
    expect((await events('company')).map((e) => e.actorId)).toEqual([null, null]);
  });

  it('AC23 UPDATE of an audit event raises; DELETE only through the retention setting or the workspace cascade (AC21)', async () => {
    await prisma.company.create({ data: { workspaceId: ws, name: 'Acme' } });
    const err = await caught(() => prisma.$executeRaw`UPDATE audit_events SET action = 'removed' WHERE workspace_id = ${ws}::uuid`);
    expect(sqlState(err)).toBe('23001');
    expect(await events('company')).toHaveLength(1);
    await expect(purgeAuditEvents(prisma, ws)).resolves.toBe(1);
  });

  it('AC21 a direct DELETE or TRUNCATE of audit events fails with restrict_violation; the retention job still deletes old rows', async () => {
    await prisma.company.create({ data: { workspaceId: ws, name: 'Acme' } });
    expect(sqlState(await caught(() => prisma.$executeRaw`DELETE FROM audit_events WHERE workspace_id = ${ws}::uuid`))).toBe('23001');
    expect(sqlState(await caught(() => prisma.$executeRaw`TRUNCATE TABLE audit_events`))).toBe('23001');
    expect(await events('company')).toHaveLength(1);

    // 0 days = everything is older than the cutoff (events cannot be back-dated: UPDATE is refused too)
    const retention = new AuditRetention(prisma, {} as never, new ConfigService<Env, true>({ AUDIT_RETENTION_DAYS: 0 }));
    expect(await retention.purgeExpired()).toBe(1);
    expect(await events('company')).toHaveLength(0);
  });

  it('AC22 deleting a workspace still cascades its audit events', async () => {
    await prisma.company.create({ data: { workspaceId: ws, name: 'Acme' } });
    expect(await events('company')).toHaveLength(1);
    await prisma.workspace.delete({ where: { id: ws } });
    const [{ n }] = await prisma.$queryRaw<[{ n: number }]>`SELECT count(*)::int AS n FROM audit_events WHERE workspace_id = ${ws}::uuid`;
    expect(n).toBe(0);
  });

  it('AC23 a stage reorder (position only) writes no audit event, a rename does', async () => {
    const pipeline = await prisma.pipeline.create({ data: { workspaceId: ws, name: 'P' } });
    const stage = await prisma.stage.create({ data: { workspaceId: ws, pipelineId: pipeline.id, name: 'S', position: 0 } });
    expect(await events('stage')).toHaveLength(1);
    await prisma.stage.update({ where: { id: stage.id }, data: { position: 5 } });
    expect(await events('stage')).toHaveLength(1);
    await prisma.stage.update({ where: { id: stage.id }, data: { name: 'S2' } });
    expect((await events('stage')).map((e) => e.action)).toEqual(['created', 'updated']);
  });

  it('AC19 memberships: created / updated / removed, entity id = the user id; a rename of the workspace is an event, its creation is not', async () => {
    const member = (await prisma.user.create({ data: { email: `m-${randomUUID()}@x.test` } })).id;
    const m = (await audited<{ id: string }>([prisma.membership.create({ data: { workspaceId: ws, userId: member, role: 'member' }, select: { id: true } })]))[0];
    await audited([prisma.membership.update({ where: { id: m.id }, data: { role: 'admin' } })]);
    await audited([prisma.membership.delete({ where: { id: m.id } })]);
    await audited([prisma.workspace.update({ where: { id: ws }, data: { name: 'Renamed' } })]);
    const rows = await events();
    expect(rows.map((e) => [e.entityType, e.action, e.entityId === member || e.entityId === ws])).toEqual([
      ['member', 'created', true],
      ['member', 'updated', true],
      ['member', 'removed', true],
      ['workspace', 'updated', true],
    ]);
    expect(rows[1]!.changes).toEqual({ role: ['member', 'admin'] });
    expect(rows[3]!.changes).toEqual({ name: ['W', 'Renamed'] });
    expect(rows.every((e) => e.actorId === actor)).toBe(true);
  });

  it('deleting a workspace with members and records is not blocked by the audit (the trail goes with it)', async () => {
    const member = (await prisma.user.create({ data: { email: `m-${randomUUID()}@x.test` } })).id;
    await prisma.membership.create({ data: { workspaceId: ws, userId: member, role: 'owner' } });
    await prisma.company.create({ data: { workspaceId: ws, name: 'Acme' } });
    await prisma.workspace.delete({ where: { id: ws } });
    expect(await prisma.$queryRaw`SELECT 1 FROM audit_events WHERE workspace_id = ${ws}::uuid`).toEqual([]);
  });

  it('system events of deals are not audited as notes; a note is; stage positions are not audited, a stage delete is', async () => {
    const pipeline = await prisma.pipeline.create({ data: { workspaceId: ws, name: 'P' } });
    const stage = await prisma.stage.create({ data: { workspaceId: ws, pipelineId: pipeline.id, name: 'S', position: 0 } });
    await prisma.stage.update({ where: { id: stage.id }, data: { position: 3 } });
    const deal = await prisma.deal.create({ data: { workspaceId: ws, pipelineId: pipeline.id, stageId: stage.id, title: 'D' } });
    await prisma.activity.create({ data: { workspaceId: ws, type: 'deal_created', payload: { stage: { id: stage.id, name: 'S' } }, dealId: deal.id } });
    const note = await prisma.activity.create({ data: { workspaceId: ws, type: 'note', body: 'hi', authorId: actor, dealId: deal.id } });
    await audited([prisma.activity.updateMany({ where: { id: note.id }, data: { body: 'hi 2' } })]);
    await prisma.stage.update({ where: { id: stage.id }, data: { deletedAt: new Date(), position: null } });
    expect((await events('stage')).map((e) => e.action)).toEqual(['created', 'deleted']);
    expect((await events('note')).map((e) => [e.action, e.changes])).toEqual([
      ['created', expect.objectContaining({ body: [null, 'hi'], dealId: [null, deal.id] })],
      ['updated', { body: ['hi', 'hi 2'] }],
    ]);
    expect(await events('deal')).toHaveLength(1);
  });
});
