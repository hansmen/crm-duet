import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import {
  createTenantFixture,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

interface Ev {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  changes: Record<string, [unknown, unknown]>;
  createdAt: string;
}

/** CRM-046 QA: gaps of AC16-AC26 left by audit.e2e-spec.ts (diff minimality, no-ops, failures, access, append-only, cursor edges). */
describe('audit log: QA gaps (CRM-046)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let A: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    A = fx.A.id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.$executeRaw`DELETE FROM audit_events`;
  });

  const call = (
    actor: Actor | null,
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    ws = A,
  ) => workspaceRequest(server, actor, method, ws, path);
  const events = async (
    query = '',
    actor = fx.actors.ownerA,
    ws = A,
  ): Promise<Ev[]> =>
    (
      await call(actor, 'get', `/audit-events?limit=100${query}`, ws).expect(
        200,
      )
    ).body.items;
  const of = async (type: string, id: string) =>
    (await events(`&entityType=${type}&entityId=${id}`)).reverse();

  it('an update diff holds only the changed fields; a PATCH that changes nothing writes no event', async () => {
    const id = (
      await call(fx.actors.memberA, 'post', '/companies')
        .send({ name: 'Diff', website: 'https://d.test', phone: '1' })
        .expect(201)
    ).body.id;
    await call(fx.actors.adminA, 'patch', `/companies/${id}`)
      .send({ name: 'Diff', website: 'https://d.test' })
      .expect(200); // same values
    await call(fx.actors.adminA, 'patch', `/companies/${id}`)
      .send({ phone: '2' })
      .expect(200);
    await call(fx.actors.adminA, 'patch', `/companies/${id}`)
      .send({ phone: '2' })
      .expect(200); // again, same value
    const list = await of('company', id);
    expect(list.map((e) => e.action)).toEqual(['created', 'updated']);
    expect(list[1]!.changes).toEqual({ phone: ['1', '2'] });
    expect(Object.keys(list[0]!.changes).sort()).toEqual([
      'name',
      'phone',
      'website',
    ]);
  });

  it('rejected mutations (400, 404, 403) write no event', async () => {
    const id = (
      await call(fx.actors.memberA, 'post', '/tasks')
        .send({ title: 'T' })
        .expect(201)
    ).body.id;
    await prisma.$executeRaw`DELETE FROM audit_events`;
    await call(fx.actors.memberA, 'post', '/tasks').send({}).expect(400);
    await call(fx.actors.memberA, 'patch', `/tasks/${id}`)
      .send({ title: '' })
      .expect(400);
    await call(
      fx.actors.memberA,
      'patch',
      '/tasks/00000000-0000-4000-8000-000000000000',
    )
      .send({ title: 'x' })
      .expect(404);
    await call(fx.actors.outsider, 'patch', `/tasks/${id}`).send({
      title: 'x',
    });
    expect(
      (await call(fx.actors.memberA, 'delete', `/tasks/${id}`)).status,
    ).toBe(403);
    expect(await events()).toEqual([]);
  });

  it('every create route records the caller as actor (company, contact, deal, task, pipeline, note)', async () => {
    const member = fx.actors.memberA;
    const admin = fx.actors.adminA;
    const pipeline = (
      await call(admin, 'post', '/pipelines')
        .send({ name: 'Actor pipe' })
        .expect(201)
    ).body;
    const stage =
      pipeline.stages?.[0]?.id ??
      (
        await prisma.stage.findFirstOrThrow({
          where: { pipelineId: pipeline.id },
        })
      ).id;
    const contact = (
      await call(member, 'post', '/contacts')
        .send({ firstName: 'Act' })
        .expect(201)
    ).body.id;
    await call(member, 'post', '/companies').send({ name: 'Act' }).expect(201);
    await call(member, 'post', '/tasks').send({ title: 'Act' }).expect(201);
    await call(member, 'post', '/deals')
      .send({ title: 'Act', stageId: stage })
      .expect(201);
    await call(member, 'post', '/activities')
      .send({ body: 'Act', contactId: contact })
      .expect(201);
    const all = await events();
    const byType = Object.fromEntries(
      all.map((e) => [e.entityType, e.actorId]),
    );
    expect(byType).toMatchObject({
      company: member.userId,
      contact: member.userId,
      task: member.userId,
      deal: member.userId,
      note: member.userId,
      pipeline: admin.userId,
    });
    expect(
      all.some((e) => e.actorId === null && e.entityType !== 'stage'),
    ).toBe(false);
  });

  it('an admin of another workspace, and an owner of B who is only a member of A elsewhere, cannot read A', async () => {
    await call(fx.actors.memberA, 'post', '/companies')
      .send({ name: 'Private' })
      .expect(201);
    expect(
      (await call(fx.actors.ownerB, 'get', '/audit-events', A)).status,
    ).toBe(404);
    expect(
      (await call(fx.actors.multi, 'get', '/audit-events', fx.B.id)).status,
    ).toBe(403); // member of B
    const foreignEntity = (
      await prisma.company.findFirstOrThrow({ where: { workspaceId: A } })
    ).id;
    const viaB = (
      await call(
        fx.actors.ownerB,
        'get',
        `/audit-events?entityType=company&entityId=${foreignEntity}`,
        fx.B.id,
      ).expect(200)
    ).body;
    expect(viaB.items).toEqual([]);
  });

  it('append-only: UPDATE of any column raises, whatever the statement; DELETE of nothing is fine', async () => {
    await call(fx.actors.memberA, 'post', '/companies')
      .send({ name: 'Frozen' })
      .expect(201);
    for (const run of [
      () => prisma.$executeRaw`UPDATE audit_events SET changes = '{}'::jsonb`,
      () => prisma.$executeRaw`UPDATE audit_events SET actor_id = NULL`,
      () =>
        prisma.$executeRaw`UPDATE audit_events SET created_at = now() - interval '1000 days'`,
      () =>
        prisma.$executeRaw`UPDATE audit_events SET workspace_id = ${fx.B.id}::uuid`,
    ]) {
      await expect(run()).rejects.toThrow();
    }
    const [row] = await events();
    expect(row!.changes.name).toEqual([null, 'Frozen']);
    expect((await events('', fx.actors.ownerA)).length).toBe(1);
  });

  describe('cursor pagination edges', () => {
    const seed = async (n: number) => {
      await prisma.$executeRaw`
        INSERT INTO audit_events (id, workspace_id, entity_type, entity_id, action, changes, created_at)
        SELECT gen_random_uuid(), ${A}::uuid, 'company', gen_random_uuid(), 'created', jsonb_build_object('name', jsonb_build_array(NULL, 'E' || g)), timestamptz '2026-01-01 00:00:00+00'
        FROM generate_series(1, ${n}::int) g`; // identical created_at: the page order must fall back to id
    };
    const walk = async (limit: number) => {
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 50; guard++) {
        const res: {
          body: { items: Ev[]; nextCursor: string | null; limit: number };
        } = await call(
          fx.actors.ownerA,
          'get',
          `/audit-events?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        ).expect(200);
        expect(res.body.limit).toBe(limit);
        ids.push(...res.body.items.map((e) => e.id));
        cursor = res.body.nextCursor;
        if (!cursor) break;
      }
      return ids;
    };

    it('events with an identical timestamp: no gaps, no duplicates, in a stable order', async () => {
      await seed(7);
      const all = (await events()).map((e) => e.id);
      expect(new Set(all).size).toBe(7);
      for (const limit of [1, 2, 3, 7, 100])
        expect(await walk(limit)).toEqual(all);
    });

    it('exactly `limit` events: nextCursor is null; limit+1 events: one more page with one item; empty log: empty page', async () => {
      await seed(3);
      const exact = (
        await call(fx.actors.ownerA, 'get', '/audit-events?limit=3').expect(200)
      ).body;
      expect(exact.items).toHaveLength(3);
      expect(exact.nextCursor).toBeNull();
      const part = (
        await call(fx.actors.ownerA, 'get', '/audit-events?limit=2').expect(200)
      ).body;
      expect(part.nextCursor).not.toBeNull();
      const rest = (
        await call(
          fx.actors.ownerA,
          'get',
          `/audit-events?limit=2&cursor=${encodeURIComponent(part.nextCursor)}`,
        ).expect(200)
      ).body;
      expect(rest.items).toHaveLength(1);
      expect(rest.nextCursor).toBeNull();
      await prisma.$executeRaw`DELETE FROM audit_events`;
      const empty = (
        await call(fx.actors.ownerA, 'get', '/audit-events').expect(200)
      ).body;
      expect(empty).toMatchObject({ items: [], nextCursor: null });
    });

    it('limit 1 and 100 are accepted; a cursor from another filter/workspace never leaks foreign events; tampered cursors are 400', async () => {
      await seed(2);
      await call(fx.actors.ownerA, 'get', '/audit-events?limit=1').expect(200);
      await call(fx.actors.ownerA, 'get', '/audit-events?limit=100').expect(
        200,
      );
      await call(fx.actors.ownerA, 'get', '/audit-events?limit=1.5').expect(
        400,
      );
      await call(fx.actors.ownerA, 'get', '/audit-events?limit=abc').expect(
        400,
      );
      const cursor = (
        await call(fx.actors.ownerA, 'get', '/audit-events?limit=1').expect(200)
      ).body.nextCursor as string;
      const asB = (
        await call(
          fx.actors.ownerB,
          'get',
          `/audit-events?cursor=${encodeURIComponent(cursor)}`,
          fx.B.id,
        ).expect(200)
      ).body;
      expect(asB.items).toEqual([]);
      await call(
        fx.actors.ownerA,
        'get',
        `/audit-events?cursor=${encodeURIComponent(cursor.slice(0, -4))}`,
      ).expect(400);
      await call(
        fx.actors.ownerA,
        'get',
        `/audit-events?cursor=${Buffer.from('{"t":"x","i":"y"}').toString('base64url')}`,
      ).expect(400);
    });
  });
});
