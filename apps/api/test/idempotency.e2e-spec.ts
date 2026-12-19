import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { requestHash } from '../src/idempotency/canonical-json.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { PDF } from './support/attachments.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { resetPipelines } from './support/pipelines.js';
import { createTenantFixture, expectWorkspaceNotFound, workspaceRequest, type Actor, type TenantFixture } from './support/tenancy.js';

const REPLAYED = 'idempotent-replayed';
const message = (res: { body: { message: unknown } }) => [res.body.message].flat().join('|');

interface RouteCase {
  name: string;
  path: string;
  actor: 'memberA' | 'adminA';
  body: (n: number) => Record<string, unknown>;
  other: (n: number) => Record<string, unknown>;
  count: () => Promise<number>;
}

/** CRM-046 AC1-AC9, AC11-AC13: `Idempotency-Key` on the six create routes (the claim and the commit are in idempotency.int-spec). */
describe('idempotency keys (CRM-046)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let A: string;
  let stageId: string;
  let contactId: string;
  let dealId: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    A = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    stageId = (await prisma.stage.findFirstOrThrow({ where: { workspaceId: A, position: 0 } })).id;
    contactId = (await prisma.contact.create({ data: { workspaceId: A, firstName: 'Target' } })).id;
    const pipelineId = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: A } })).id;
    dealId = (await prisma.deal.create({ data: { workspaceId: A, pipelineId, stageId, title: 'Target deal' } })).id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.idempotencyKey.deleteMany();
    await prisma.activity.deleteMany({ where: { workspaceId: A, OR: [{ type: 'note' }, { dealId: { not: dealId } }] } });
    await prisma.task.deleteMany({ where: { workspaceId: A } });
    await prisma.company.deleteMany({ where: { workspaceId: A } });
    await prisma.contact.deleteMany({ where: { workspaceId: A, firstName: { not: 'Target' } } });
    await prisma.deal.deleteMany({ where: { workspaceId: A, id: { not: dealId } } });
    await prisma.stage.deleteMany({ where: { workspaceId: A, pipeline: { name: { not: 'Sales' } } } });
    await prisma.pipeline.deleteMany({ where: { workspaceId: A, name: { not: 'Sales' } } });
  });

  const post = (actor: Actor | null, path: string, body: unknown, key?: string, ws = A) => {
    const req = workspaceRequest(server, actor, 'post', ws, path).send(body as object);
    return key === undefined ? req : req.set('Idempotency-Key', key);
  };
  const hash = (path: string, body: unknown, ws = A) => requestHash({ params: { workspaceId: ws }, body });

  const routes = (): RouteCase[] => [
    { name: 'companies', path: '/companies', actor: 'memberA', body: (n) => ({ name: `Co ${n}` }), other: (n) => ({ name: `Other ${n}` }), count: () => prisma.company.count({ where: { workspaceId: A } }) },
    { name: 'contacts', path: '/contacts', actor: 'memberA', body: (n) => ({ firstName: `Ann ${n}` }), other: (n) => ({ firstName: `Bob ${n}` }), count: () => prisma.contact.count({ where: { workspaceId: A, firstName: { not: 'Target' } } }) },
    { name: 'deals', path: '/deals', actor: 'memberA', body: (n) => ({ title: `Deal ${n}`, stageId }), other: (n) => ({ title: `Else ${n}`, stageId }), count: () => prisma.deal.count({ where: { workspaceId: A, id: { not: dealId } } }) },
    { name: 'tasks', path: '/tasks', actor: 'memberA', body: (n) => ({ title: `Task ${n}` }), other: (n) => ({ title: `Else ${n}` }), count: () => prisma.task.count({ where: { workspaceId: A } }) },
    { name: 'pipelines', path: '/pipelines', actor: 'adminA', body: (n) => ({ name: `Pipe ${n}` }), other: (n) => ({ name: `Else ${n}` }), count: () => prisma.pipeline.count({ where: { workspaceId: A, name: { not: 'Sales' } } }) },
    { name: 'notes', path: '/activities', actor: 'memberA', body: (n) => ({ body: `Note ${n}`, dealId }), other: (n) => ({ body: `Note ${n}`, contactId }), count: () => prisma.activity.count({ where: { workspaceId: A, type: 'note' } }) },
  ];

  describe('without the header', () => {
    it.each(routes().map((r) => [r.name, r] as const))('AC1 %s: behaves as before (201, no replay header) and stores nothing', async (_name, r) => {
      const a = await post(fx.actors[r.actor], r.path, r.body(1)).expect(201);
      const b = await post(fx.actors[r.actor], r.path, r.body(1));
      expect(a.headers[REPLAYED]).toBeUndefined();
      expect(await prisma.idempotencyKey.count()).toBe(0);
      expect(b.status === 201 || b.status === 409).toBe(true); // pipelines: the same name is a 409 as always
    });
  });

  describe('same key, same body', () => {
    it.each(routes().map((r) => [r.name, r] as const))('AC2 %s: the second answer is the first (201, same body, Idempotent-Replayed) and nothing is created twice', async (_name, r) => {
      const first = await post(fx.actors[r.actor], r.path, r.body(2), 'key-2').expect(201);
      expect(first.headers[REPLAYED]).toBeUndefined();
      const second = await post(fx.actors[r.actor], r.path, r.body(2), 'key-2').expect(201);
      expect(second.headers[REPLAYED]).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(await r.count()).toBe(1);
      const stored = await prisma.idempotencyKey.findMany();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ state: 'completed', responseStatus: 201, resourceId: first.body.id });
    });

    it('AC2 key order and whitespace of the JSON do not matter', async () => {
      const first = await workspaceRequest(server, fx.actors.memberA, 'post', A, '/companies').set('Idempotency-Key', 'order').type('json').send('{"name":"Acme","website":"https://a.test"}').expect(201);
      const second = await workspaceRequest(server, fx.actors.memberA, 'post', A, '/companies').set('Idempotency-Key', 'order').type('json').send('{ "website" : "https://a.test",\n "name" : "Acme" }').expect(201);
      expect(second.headers[REPLAYED]).toBe('true');
      expect(second.body.id).toBe(first.body.id);
    });
  });

  describe('same key, other body', () => {
    it.each(routes().map((r) => [r.name, r] as const))('AC3 %s: 422, nothing created, the stored answer is not shown', async (_name, r) => {
      const first = await post(fx.actors[r.actor], r.path, r.body(3), 'key-3').expect(201);
      const res = await post(fx.actors[r.actor], r.path, r.other(3), 'key-3').expect(422);
      expect(res.body).toMatchObject({ statusCode: 422, error: 'UNPROCESSABLE_ENTITY', message: 'Idempotency-Key was used with a different request body' });
      expect(JSON.stringify(res.body)).not.toContain(first.body.id);
      expect(await r.count()).toBe(1);
    });
  });

  it('AC4 parallel requests with one key and body: exactly one 201 that ran, the rest 409 or replays; one resource', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => post(fx.actors.memberA, '/companies', { name: 'Race' }, 'race')));
    const created = results.filter((r) => r.status === 201 && r.headers[REPLAYED] === undefined);
    const replays = results.filter((r) => r.status === 201 && r.headers[REPLAYED] === 'true');
    const busy = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(created.length + replays.length + busy.length).toBe(8);
    for (const r of busy) expect(message(r)).toBe('A request with this Idempotency-Key is in progress');
    for (const r of replays) expect(r.body).toEqual(created[0]!.body);
    expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(1);
    expect(await prisma.idempotencyKey.count()).toBe(1);
  });

  describe('AC5 / AC12 a failed original releases the key', () => {
    it('400 validation: the same key then succeeds', async () => {
      await post(fx.actors.memberA, '/companies', {}, 'k5').expect(400);
      expect(await prisma.idempotencyKey.count()).toBe(0);
      const ok = await post(fx.actors.memberA, '/companies', { name: 'Fine' }, 'k5').expect(201);
      expect(ok.headers[REPLAYED]).toBeUndefined();
    });

    it('404 unknown stage (a gated create that inserts nothing): not completed, released, the same key then succeeds', async () => {
      const res = await post(fx.actors.memberA, '/deals', { title: 'X', stageId: randomUUID() }, 'k12').expect(404);
      expect(message(res)).toContain('Stage not found');
      expect(await prisma.idempotencyKey.count()).toBe(0);
      expect(await prisma.deal.count({ where: { workspaceId: A, id: { not: dealId } } })).toBe(0);
      await post(fx.actors.memberA, '/deals', { title: 'X', stageId }, 'k12').expect(201);
    });

    it('404 of a note target and 409 of a duplicate pipeline name release the key too', async () => {
      await post(fx.actors.memberA, '/activities', { body: 'n', dealId: randomUUID() }, 'k5n').expect(404);
      await post(fx.actors.adminA, '/pipelines', { name: 'Sales' }, 'k5p').expect(409);
      expect(await prisma.idempotencyKey.count()).toBe(0);
    });
  });

  describe('AC6 independence', () => {
    it('another user, another route and another workspace use the same key independently', async () => {
      const a = await post(fx.actors.memberA, '/companies', { name: 'Same' }, 'shared').expect(201);
      const user = await post(fx.actors.adminA, '/companies', { name: 'Same' }, 'shared').expect(201);
      const route = await post(fx.actors.memberA, '/contacts', { firstName: 'Same' }, 'shared').expect(201);
      const ws = await post(fx.actors.multi, '/companies', { name: 'Same' }, 'shared', fx.B.id).expect(201);
      expect(new Set([a.body.id, user.body.id, ws.body.id]).size).toBe(3);
      expect(route.headers[REPLAYED]).toBeUndefined();
      expect(await prisma.idempotencyKey.count()).toBe(4);
      await prisma.company.deleteMany({ where: { workspaceId: fx.B.id } });
    });
  });

  it('AC7 an expired key runs as new', async () => {
    const first = await post(fx.actors.memberA, '/companies', { name: 'Old' }, 'k7').expect(201);
    await prisma.$executeRaw`UPDATE idempotency_keys SET expires_at = now() - interval '1 second'`;
    const second = await post(fx.actors.memberA, '/companies', { name: 'Old' }, 'k7').expect(201);
    expect(second.headers[REPLAYED]).toBeUndefined();
    expect(second.body.id).not.toBe(first.body.id);
    expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(2);
    expect(await prisma.idempotencyKey.count()).toBe(1);
  });

  describe('AC8 the header', () => {
    it.each([['a space', 'bad key'], ['256 characters', 'x'.repeat(256)], ['a control character', 'bad\tkey']])('%s: 400 in the standard format, nothing created', async (_label, key) => {
      const res = await post(fx.actors.memberA, '/companies', { name: 'X' }, key).expect(400);
      expect(Object.keys(res.body).sort()).toEqual(['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp']);
      expect(message(res)).toBe('Idempotency-Key: Invalid');
      expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(0);
    });

    it('a repeated header is invalid; an empty one too; 255 characters are fine', async () => {
      const twice = await workspaceRequest(server, fx.actors.memberA, 'post', A, '/companies').set('Idempotency-Key', ['k1', 'k2'] as never).send({ name: 'X' }).expect(400);
      expect(message(twice)).toBe('Idempotency-Key: Invalid');
      await post(fx.actors.memberA, '/companies', { name: 'X' }, '').expect(400);
      await post(fx.actors.memberA, '/companies', { name: 'X' }, 'x'.repeat(255)).expect(201);
    });

    it('a route that does not support the key (attachment upload) ignores it', async () => {
      const res = await workspaceRequest(server, fx.actors.memberA, 'post', A, `/attachments?contactId=${contactId}`)
        .set('Idempotency-Key', 'upload')
        .attach('file', PDF, { filename: 'a.pdf' })
        .expect(201);
      expect(res.headers[REPLAYED]).toBeUndefined();
      expect(await prisma.idempotencyKey.count()).toBe(0);
      await prisma.attachment.deleteMany({ where: { workspaceId: A } });
    });
  });

  describe('AC9 a pending key whose lease ran out', () => {
    const stale = (path: string, body: unknown, key: string) =>
      prisma.$executeRaw`
        INSERT INTO idempotency_keys (workspace_id, user_id, route_id, key, request_hash, state, lease_token, locked_until, created_at, expires_at)
        VALUES (${A}::uuid, ${fx.actors.memberA.userId}::uuid, 'companies.create', ${key}::text, ${hash(path, body)}::text, 'pending', gen_random_uuid(),
                now() - interval '1 minute', now() - interval '2 minutes', now() + interval '1 day')`;

    it('the same body takes it over and runs once; another body is a 422', async () => {
      await stale('/companies', { name: 'Crashed' }, 'k9');
      await post(fx.actors.memberA, '/companies', { name: 'Different' }, 'k9').expect(422);
      const res = await post(fx.actors.memberA, '/companies', { name: 'Crashed' }, 'k9').expect(201);
      expect(res.headers[REPLAYED]).toBeUndefined();
      const again = await post(fx.actors.memberA, '/companies', { name: 'Crashed' }, 'k9').expect(201);
      expect(again.headers[REPLAYED]).toBe('true');
      expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(1);
    });

    it('a pending key with a live lease is a 409', async () => {
      await stale('/companies', { name: 'Busy' }, 'k9b');
      await prisma.$executeRaw`UPDATE idempotency_keys SET locked_until = now() + interval '1 minute'`;
      expect(message(await post(fx.actors.memberA, '/companies', { name: 'Busy' }, 'k9b').expect(409))).toBe('A request with this Idempotency-Key is in progress');
    });
  });

  describe('AC11 a completed key whose snapshot was lost', () => {
    it('answers 201 with the current view of the resource; 409 when it is gone', async () => {
      const first = await post(fx.actors.memberA, '/companies', { name: 'Before' }, 'k11').expect(201);
      await prisma.$executeRaw`UPDATE idempotency_keys SET response_status = NULL, response_body = NULL`;
      await prisma.company.update({ where: { id: first.body.id }, data: { name: 'After' } });
      const replay = await post(fx.actors.memberA, '/companies', { name: 'Before' }, 'k11').expect(201);
      expect(replay.headers[REPLAYED]).toBe('true');
      expect(replay.body).toMatchObject({ id: first.body.id, name: 'After' });
      await prisma.company.update({ where: { id: first.body.id }, data: { deletedAt: new Date() } });
      const gone = await post(fx.actors.memberA, '/companies', { name: 'Before' }, 'k11').expect(409);
      expect(message(gone)).toBe('Original response is no longer available');
    });
  });

  describe('AC13 a replay is still subject to the guards', () => {
    it('a non-member and a user who lost access get the guard answers, never a stored body', async () => {
      await post(fx.actors.memberA, '/companies', { name: 'Secret' }, 'k13').expect(201);
      expectWorkspaceNotFound(await post(fx.actors.outsider, '/companies', { name: 'Secret' }, 'k13'));
      await prisma.membership.deleteMany({ where: { workspaceId: A, userId: fx.actors.memberA.userId } });
      try {
        expectWorkspaceNotFound(await post(fx.actors.memberA, '/companies', { name: 'Secret' }, 'k13'));
      } finally {
        await prisma.membership.create({ data: { workspaceId: A, userId: fx.actors.memberA.userId, role: 'member' } });
      }
    });

    it('a member cannot replay an admin-only route (403)', async () => {
      await post(fx.actors.adminA, '/pipelines', { name: 'Admin only' }, 'k13p').expect(201);
      expect((await post(fx.actors.memberA, '/pipelines', { name: 'Admin only' }, 'k13p')).status).toBe(403);
    });
  });

  describe('replays and the limits', () => {
    let limited: INestApplication<App>;
    let lserver: App;
    let lfx: TenantFixture;

    beforeAll(async () => {
      ({ app: limited, server: lserver } = await createTestApp({ throttle: true, env: { WRITE_RATE_LIMIT: '3', WRITE_RATE_WINDOW_SECONDS: '60', QUOTA_COMPANIES: '1' } }));
      lfx = await createTenantFixture(lserver, prisma);
    });
    afterAll(async () => {
      await lfx.cleanup();
      await limited.close();
    });
    const lpost = (actor: Actor, body: unknown, key: string) => workspaceRequest(lserver, actor, 'post', lfx.A.id, '/companies').set('Idempotency-Key', key).send(body as object);

    it('AC2 / AC13 a replay is not subject to the quota, but it counts for the write rate limit; a quota refusal releases the key (AC5)', async () => {
      await prisma.company.deleteMany({ where: { workspaceId: lfx.A.id } });
      const first = await lpost(lfx.actors.adminA, { name: 'One' }, 'q1').expect(201);
      const replay = await lpost(lfx.actors.adminA, { name: 'One' }, 'q1').expect(201); // the quota (1) is full: no quota check on a replay
      expect(replay.headers[REPLAYED]).toBe('true');
      expect(replay.body).toEqual(first.body);
      const full = await lpost(lfx.actors.adminA, { name: 'Two' }, 'q2').expect(409);
      expect(message(full)).toMatch(/limit/i);
      expect(await prisma.idempotencyKey.count({ where: { workspaceId: lfx.A.id, key: 'q2' } })).toBe(0);
      await lpost(lfx.actors.adminA, { name: 'One' }, 'q1').expect(429); // the 4th write of the window, a replay
    });
  });
});

/** CRM-046 AC30: the documentation of the header, the new errors and the audit endpoint. */
describe('idempotency and audit in Swagger (CRM-046)', () => {
  let app: INestApplication<App>;
  let doc: { paths: Record<string, Record<string, any>> };

  beforeAll(async () => {
    ({ app } = await createTestApp());
    doc = (await request(app.getHttpServer()).get('/docs-json').expect(200)).body;
  });
  afterAll(async () => {
    await app.close();
  });

  it.each(['companies', 'contacts', 'deals', 'tasks', 'pipelines', 'activities'])('AC30 POST /%s: the Idempotency-Key header, 409 and 422, the replay header', (resource) => {
    const op = doc.paths[`/v1/workspaces/{workspaceId}/${resource}`]!['post'];
    expect(op.parameters.find((p: { name: string }) => p.name === 'Idempotency-Key')).toMatchObject({ in: 'header', required: false });
    expect(op.responses['409'].description).toMatch(/Idempotency-Key/);
    expect(op.responses['422'].description).toMatch(/Idempotency-Key/);
    expect(Object.keys(op.responses['201'].headers)).toEqual(['Idempotent-Replayed']);
    expect(op.responses['400'].description).toMatch(/Idempotency-Key/);
  });

  it('AC30 the other POST routes do not advertise it; the audit endpoint is documented', () => {
    const upload = doc.paths['/v1/workspaces/{workspaceId}/attachments']!['post'];
    expect((upload.parameters ?? []).some((p: { name: string }) => p.name === 'Idempotency-Key')).toBe(false);
    const audit = doc.paths['/v1/workspaces/{workspaceId}/audit-events']!['get'];
    expect(audit.summary).toMatch(/Audit events/);
    expect(audit.parameters.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['workspaceId', 'entityType', 'entityId', 'cursor', 'limit']));
    expect(Object.keys(doc.paths['/v1/workspaces/{workspaceId}/audit-events']!)).toEqual(['get']);
  });
});
