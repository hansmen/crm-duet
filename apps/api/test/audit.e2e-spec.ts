import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { AuditRetention } from '../src/audit/audit-retention.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { PDF } from './support/attachments.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { resetPipelines } from './support/pipelines.js';
import { createTenantFixture, expectForbiddenRole, expectUnauthorized, expectWorkspaceNotFound, workspaceRequest, type Actor, type TenantFixture } from './support/tenancy.js';

interface Ev {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  changes: Record<string, [unknown, unknown]>;
  createdAt: string;
}

/** CRM-046 AC16-AC19, AC24-AC27: the audit log of the six-entity write routes and `GET /audit-events`. */
describe('audit log (CRM-046)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let A: string;
  let stageId: string;
  let stage2Id: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    A = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const stages = await prisma.stage.findMany({ where: { workspaceId: A }, orderBy: { position: 'asc' } });
    stageId = stages[0].id;
    stage2Id = stages[1].id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.$executeRaw`DELETE FROM audit_events`;
  });

  const call = (actor: Actor | null, method: 'get' | 'post' | 'patch' | 'delete', path: string, ws = A) => workspaceRequest(server, actor, method, ws, path);
  const events = async (query = ''): Promise<Ev[]> => (await call(fx.actors.ownerA, 'get', `/audit-events?limit=100${query}`).expect(200)).body.items;
  const of = async (type: string, id: string) => (await events(`&entityType=${type}&entityId=${id}`)).reverse();
  const actions = (list: Ev[]) => list.map((e) => e.action);

  describe('AC16 each entity: created, updated, deleted, restored with the right actor', () => {
    const cases: [string, string, Record<string, unknown>, Record<string, unknown>, string][] = [
      ['company', '/companies', { name: 'Acme' }, { name: 'Acme 2' }, 'name'],
      ['contact', '/contacts', { firstName: 'Ann' }, { firstName: 'Anna' }, 'firstName'],
      ['task', '/tasks', { title: 'T' }, { title: 'T2' }, 'title'],
    ];
    it.each(cases)('%s', async (type, path, create, patch, field) => {
      const actor = fx.actors.memberA;
      const admin = fx.actors.adminA;
      const id = (await call(actor, 'post', path).send(create).expect(201)).body.id;
      await call(fx.actors.adminA, 'patch', `${path}/${id}`).send(patch).expect(200);
      await call(admin, 'delete', `${path}/${id}`).expect(204);
      await call(admin, 'post', `${path}/${id}/restore`).expect(200);
      const list = await of(type, id);
      expect(actions(list)).toEqual(['created', 'updated', 'deleted', 'restored']);
      expect(list.map((e) => e.actorId)).toEqual([actor, admin, admin, admin].map((a) => a.userId));
      expect(list[1].changes[field]).toEqual([Object.values(create)[0], Object.values(patch)[0]]);
      expect(list[2].changes.deletedAt?.[0]).toBeNull();
      expect(list[3].changes.deletedAt?.[1]).toBeNull();
      expect(JSON.stringify(list)).not.toContain('searchVector');
    });

    it('deal: created, updated, move = one `updated {stageId}`, a no-op move writes nothing, deleted, restored', async () => {
      const actor = fx.actors.memberA;
      const id = (await call(actor, 'post', '/deals').send({ title: 'D', stageId }).expect(201)).body.id;
      await call(actor, 'patch', `/deals/${id}`).send({ title: 'D2' }).expect(200);
      await call(actor, 'post', `/deals/${id}/move`).send({ stageId: stage2Id }).expect(200);
      await call(actor, 'post', `/deals/${id}/move`).send({ stageId: stage2Id }).expect(200);
      await call(fx.actors.adminA, 'delete', `/deals/${id}`).expect(204);
      await call(fx.actors.adminA, 'post', `/deals/${id}/restore`).expect(200);
      const list = await of('deal', id);
      expect(actions(list)).toEqual(['created', 'updated', 'updated', 'deleted', 'restored']);
      expect(Object.keys(list[2].changes)).toEqual(['stageId']);
      expect(list[2].changes.stageId).toEqual([stageId, stage2Id]);
    });

    it('pipeline and stage', async () => {
      const actor = fx.actors.adminA;
      const p = (await call(actor, 'post', '/pipelines').send({ name: 'Audit pipe' }).expect(201)).body;
      await call(actor, 'patch', `/pipelines/${p.id}`).send({ name: 'Audit pipe 2' }).expect(200);
      const s = (await call(actor, 'post', `/pipelines/${p.id}/stages`).send({ name: 'Extra' }).expect(201)).body;
      await call(actor, 'patch', `/pipelines/${p.id}/stages/${s.id}`).send({ name: 'Extra 2' }).expect(200);
      await call(actor, 'delete', `/pipelines/${p.id}/stages/${s.id}`).expect(204);
      await call(actor, 'post', `/pipelines/${p.id}/stages/${s.id}/restore`).expect(200);
      await call(actor, 'delete', `/pipelines/${p.id}`).expect(204);
      await call(actor, 'post', `/pipelines/${p.id}/restore`).expect(200);
      expect(actions(await of('pipeline', p.id))).toEqual(['created', 'updated', 'deleted', 'restored']);
      const sl = await of('stage', s.id);
      expect(actions(sl)).toEqual(['created', 'updated', 'deleted', 'restored']);
      expect(sl.every((e) => e.actorId === actor.userId)).toBe(true);
    });

    it('note', async () => {
      const actor = fx.actors.memberA;
      const contact = (await call(actor, 'post', '/contacts').send({ firstName: 'N' }).expect(201)).body.id;
      const id = (await call(actor, 'post', '/activities').send({ body: 'hello', contactId: contact }).expect(201)).body.id;
      await call(actor, 'patch', `/activities/${id}`).send({ body: 'bye' }).expect(200);
      await call(fx.actors.adminA, 'delete', `/activities/${id}`).expect(204);
      await call(fx.actors.adminA, 'post', `/activities/${id}/restore`).expect(200);
      const list = await of('note', id);
      expect(actions(list)).toEqual(['created', 'updated', 'deleted', 'restored']);
      expect(list[1].changes.body).toEqual(['hello', 'bye']);
    });

    it('attachment', async () => {
      const actor = fx.actors.memberA;
      const contact = (await call(actor, 'post', '/contacts').send({ firstName: 'F' }).expect(201)).body.id;
      const id = (await call(actor, 'post', `/attachments?contactId=${contact}`).attach('file', PDF, { filename: 'a.pdf' }).expect(201)).body.id;
      await call(fx.actors.adminA, 'delete', `/attachments/${id}`).expect(204);
      await call(fx.actors.adminA, 'post', `/attachments/${id}/restore`).expect(200);
      const list = await of('attachment', id);
      expect(actions(list)).toEqual(['created', 'deleted', 'restored']);
      expect(list.map((e) => e.actorId)).toEqual([actor.userId, fx.actors.adminA.userId, fx.actors.adminA.userId]);
    });
  });

  it('AC19 members: role change, removal; workspace rename; a new workspace has a `member created` event', async () => {
    const owner = fx.actors.ownerA;
    const target = fx.actors.memberA;
    await call(owner, 'patch', `/members/${target.userId}`).send({ role: 'admin' }).expect(200);
    await call(owner, 'patch', `/members/${target.userId}`).send({ role: 'member' }).expect(200);
    await call(owner, 'delete', `/members/${target.userId}`).expect(204);
    const list = await of('member', target.userId);
    expect(actions(list)).toEqual(['updated', 'updated', 'removed']);
    expect(list[0].changes.role).toEqual(['member', 'admin']);
    expect(list.every((e) => e.actorId === owner.userId)).toBe(true);
    await prisma.membership.create({ data: { workspaceId: A, userId: target.userId, role: 'member' } });

    await call(owner, 'patch', '').send({ name: 'Renamed A' }).expect(200);
    const ws = await of('workspace', A);
    expect(actions(ws)).toEqual(['updated']);
    expect(ws[0].changes.name).toEqual(['Workspace A', 'Renamed A']);
    await call(owner, 'patch', '').send({ name: 'Workspace A' }).expect(200);

    const created = (await workspaceRequest(server, owner, 'post', '', '').send({ name: 'Brand new' }).expect(201)).body;
    const rows = await prisma.$queryRaw<{ action: string; actor_id: string }[]>`SELECT action, actor_id FROM audit_events WHERE workspace_id = ${created.id}::uuid AND entity_type = 'member' ORDER BY entity_type`;
    expect(rows.map((r) => r.action)).toEqual(['created']);
    expect(rows.every((r) => r.actor_id === owner.userId)).toBe(true);
  });

  describe('AC24 access', () => {
    it('owner and admin 200; member 403; foreign workspace 404; anonymous 401', async () => {
      await call(fx.actors.ownerA, 'get', '/audit-events').expect(200);
      await call(fx.actors.adminA, 'get', '/audit-events').expect(200);
      expectForbiddenRole(await call(fx.actors.memberA, 'get', '/audit-events'));
      expectWorkspaceNotFound(await call(fx.actors.outsider, 'get', '/audit-events'));
      expectUnauthorized(await call(null, 'get', '/audit-events'));
    });
    it('shows only the events of the workspace', async () => {
      await call(fx.actors.ownerB, 'post', '/companies', fx.B.id).send({ name: 'B only' }).expect(201);
      await call(fx.actors.ownerA, 'post', '/companies').send({ name: 'A only' }).expect(201);
      const a = await events();
      expect(a.map((e) => e.changes.name?.[1])).toEqual(['A only']);
      const b = (await call(fx.actors.ownerB, 'get', '/audit-events?limit=100', fx.B.id).expect(200)).body.items as Ev[];
      expect(b.map((e) => e.changes.name?.[1])).toEqual(['B only']);
    });
  });

  describe('AC25 pagination', () => {
    it('newest first, a cursor walk sees every event once; bad cursor and limits are 400', async () => {
      for (let i = 0; i < 5; i++) await call(fx.actors.memberA, 'post', '/companies').send({ name: `P${i}` }).expect(201);
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard++) {
        const res: { body: { items: Ev[]; nextCursor: string | null } } = await call(fx.actors.ownerA, 'get', `/audit-events?limit=2${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
        seen.push(...res.body.items.map((e) => String(e.changes.name[1])));
        cursor = res.body.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual(['P4', 'P3', 'P2', 'P1', 'P0']);
      await call(fx.actors.ownerA, 'get', '/audit-events?cursor=nonsense').expect(400);
      await call(fx.actors.ownerA, 'get', '/audit-events?limit=0').expect(400);
      await call(fx.actors.ownerA, 'get', '/audit-events?limit=101').expect(400);
    });
  });

  describe('AC26 entity filter', () => {
    it('works after the entity was deleted; one parameter alone is 400', async () => {
      const id = (await call(fx.actors.memberA, 'post', '/tasks').send({ title: 'gone' }).expect(201)).body.id;
      await call(fx.actors.adminA, 'delete', `/tasks/${id}`).expect(204);
      expect(actions((await of('task', id)))).toEqual(['created', 'deleted']);
      await call(fx.actors.ownerA, 'get', '/audit-events?entityType=task').expect(400);
      await call(fx.actors.ownerA, 'get', `/audit-events?entityId=${id}`).expect(400);
      await call(fx.actors.ownerA, 'get', `/audit-events?entityType=bogus&entityId=${id}`).expect(400);
    });
  });

  describe('AC27 retention and append-only', () => {
    it('purges events older than the retention in batches, keeps newer ones; only GET is routed', async () => {
      await call(fx.actors.memberA, 'post', '/companies').send({ name: 'fresh' }).expect(201);
      await prisma.$executeRaw`
        INSERT INTO audit_events (id, workspace_id, entity_type, entity_id, action, changes, created_at)
        SELECT gen_random_uuid(), ${A}::uuid, 'company', gen_random_uuid(), 'created', '{}'::jsonb, now() - interval '400 days' FROM generate_series(1, 5)`;
      const purged = await app.get(AuditRetention).purgeExpired(2);
      expect(purged).toBe(5);
      expect((await events()).map((e) => e.changes.name?.[1])).toEqual(['fresh']);
      for (const method of ['post', 'patch', 'delete'] as const) {
        const res = await call(fx.actors.ownerA, method, '/audit-events');
        expect([404, 405]).toContain(res.status);
      }
    });
  });
});
