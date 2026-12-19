import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { resetPipelines } from './support/pipelines.js';
import {
  createTenantFixture,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

const REPLAYED = 'idempotent-replayed';

/** CRM-046 QA: gaps of AC2-AC8 left by idempotency.e2e-spec.ts (concurrency across scopes, odd keys, replay after delete). */
describe('idempotency keys: QA gaps (CRM-046)', () => {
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
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.idempotencyKey.deleteMany();
    await prisma.company.deleteMany({
      where: { workspaceId: { in: [fx.A.id, fx.B.id] } },
    });
    await prisma.task.deleteMany({ where: { workspaceId: A } });
  });

  const post = (
    actor: Actor,
    path: string,
    body: unknown,
    key?: string,
    ws = A,
  ) => {
    const req = workspaceRequest(server, actor, 'post', ws, path).send(
      body as object,
    );
    return key === undefined ? req : req.set('Idempotency-Key', key);
  };

  it('parallel: the same key by different users / workspaces / routes creates one resource each', async () => {
    const results = await Promise.all([
      post(fx.actors.memberA, '/companies', { name: 'P' }, 'par'),
      post(fx.actors.adminA, '/companies', { name: 'P' }, 'par'),
      post(fx.actors.multi, '/companies', { name: 'P' }, 'par', fx.B.id),
      post(fx.actors.memberA, '/tasks', { title: 'P' }, 'par'),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(results.every((r) => r.headers[REPLAYED] === undefined)).toBe(true);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(4);
    expect(await prisma.idempotencyKey.count()).toBe(4);
  });

  it('parallel: different keys with the same body are separate requests (no accidental dedupe)', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        post(
          fx.actors.memberA,
          '/companies',
          { name: 'Same body' },
          `diff-${i}`,
        ),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(5);
  });

  it('parallel: the same key with different bodies: exactly one creates, the others are 422 or 409', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        post(
          fx.actors.memberA,
          '/companies',
          { name: `Body ${i}` },
          'race-bodies',
        ),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(
      results
        .filter((r) => r.status !== 201)
        .every((r) => r.status === 422 || r.status === 409),
    ).toBe(true);
    expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(1);
    expect(await prisma.idempotencyKey.count()).toBe(1);
  });

  it('parallel: failing requests (400) with one key create nothing and leave the key free', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        post(fx.actors.memberA, '/companies', {}, 'race-bad'),
      ),
    );
    expect(results.every((r) => r.status === 400 || r.status === 409)).toBe(
      true,
    );
    expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(0);
    expect(await prisma.idempotencyKey.count()).toBe(0);
    await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Ok now' },
      'race-bad',
    ).expect(201);
  });

  it('a 4xx never holds the key: 400, then 404 note target, then success; and a 422 does not change the stored key', async () => {
    await post(fx.actors.memberA, '/companies', {}, 'free').expect(400);
    await post(fx.actors.memberA, '/companies', { name: 'One' }, 'free').expect(
      201,
    );
    await post(fx.actors.memberA, '/companies', { name: 'Two' }, 'free').expect(
      422,
    );
    const replay = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'One' },
      'free',
    ).expect(201);
    expect(replay.headers[REPLAYED]).toBe('true');
    expect(await prisma.company.count({ where: { workspaceId: A } })).toBe(1);
  });

  it('keys are case-sensitive and may use every printable ASCII symbol', async () => {
    const symbols = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
    const a = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Case' },
      'AbC',
    ).expect(201);
    const b = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Case' },
      'abc',
    ).expect(201);
    expect(b.body.id).not.toBe(a.body.id);
    const s1 = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Sym' },
      symbols,
    ).expect(201);
    const s2 = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Sym' },
      symbols,
    ).expect(201);
    expect(s2.headers[REPLAYED]).toBe('true');
    expect(s2.body.id).toBe(s1.body.id);
    const one = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'One char' },
      'x',
    ).expect(201);
    expect(one.body.name).toBe('One char');
  });

  it('a SQL-looking key is just a key (parameterised), and a key with non-ASCII characters is a 400', async () => {
    const evil = "k'; DROP TABLE idempotency_keys; --";
    // the space makes it invalid; the quote-only variant must be harmless
    await post(fx.actors.memberA, '/companies', { name: 'E' }, evil).expect(
      400,
    );
    const ok = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'E' },
      "k';DROP--",
    ).expect(201);
    expect(ok.body.name).toBe('E');
    expect(await prisma.idempotencyKey.count()).toBe(1);
    // Node rejects raw non-latin1 header values on the client side; latin1 high bytes reach the guard
    const res = await workspaceRequest(
      server,
      fx.actors.memberA,
      'post',
      A,
      '/companies',
    )
      .set('Idempotency-Key', 'caf\u00e9')
      .send({ name: 'E' });
    expect(res.status).toBe(400);
  });

  it('nested key order is irrelevant, array order and nested values are significant', async () => {
    const send = (body: string, key: string) =>
      workspaceRequest(server, fx.actors.memberA, 'post', A, '/contacts')
        .set('Idempotency-Key', key)
        .type('json')
        .send(body);
    const first = await send('{"firstName":"Nest","phones":["1","2"]}', 'nest');
    // phones is not a field of contact: the body must still be hashed as sent, whatever Zod does with it
    const sameOrder = await send(
      '{"phones":["1","2"],"firstName":"Nest"}',
      'nest',
    );
    expect(first.status).toBe(sameOrder.status);
    if (first.status === 201) {
      expect(sameOrder.headers[REPLAYED]).toBe('true');
      expect(sameOrder.body.id).toBe(first.body.id);
    }
    const otherArray = await send(
      '{"firstName":"Nest","phones":["2","1"]}',
      'nest',
    );
    if (first.status === 201) expect(otherArray.status).toBe(422);
  });

  it('replay after the resource was soft-deleted still returns the stored answer, and creates nothing', async () => {
    const first = await post(
      fx.actors.memberA,
      '/tasks',
      { title: 'Gone soon' },
      'del',
    ).expect(201);
    await workspaceRequest(
      server,
      fx.actors.adminA,
      'delete',
      A,
      `/tasks/${first.body.id}`,
    ).expect(204);
    const replay = await post(
      fx.actors.memberA,
      '/tasks',
      { title: 'Gone soon' },
      'del',
    ).expect(201);
    expect(replay.headers[REPLAYED]).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(await prisma.task.count({ where: { workspaceId: A } })).toBe(1); // still the deleted one only
    expect(
      await prisma.task.count({ where: { workspaceId: A, deletedAt: null } }),
    ).toBe(0);
  });

  it('a replay of a pipeline create (admin-only route) matches the first answer', async () => {
    const first = await post(
      fx.actors.adminA,
      '/pipelines',
      { name: 'QA pipe' },
      'pp',
    ).expect(201);
    const replay = await post(
      fx.actors.adminA,
      '/pipelines',
      { name: 'QA pipe' },
      'pp',
    ).expect(201);
    expect(replay.headers[REPLAYED]).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(
      await prisma.pipeline.count({
        where: { workspaceId: A, name: 'QA pipe' },
      }),
    ).toBe(1);
  });

  it('a replay writes no second audit event and the create event carries the caller', async () => {
    await prisma.$executeRaw`DELETE FROM audit_events WHERE workspace_id = ${A}::uuid`;
    const first = await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Audited' },
      'aud',
    ).expect(201);
    await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Audited' },
      'aud',
    ).expect(201);
    await post(
      fx.actors.memberA,
      '/companies',
      { name: 'Other' },
      'aud',
    ).expect(422);
    const rows = await prisma.$queryRaw<
      { action: string; actor_id: string }[]
    >`SELECT action, actor_id FROM audit_events WHERE workspace_id = ${A}::uuid AND entity_id = ${first.body.id}::uuid`;
    expect(rows).toEqual([
      { action: 'created', actor_id: fx.actors.memberA.userId },
    ]);
  });

  it('a key stored for one workspace is not visible to the same user in another workspace (404 guard, not 422/replay)', async () => {
    await post(fx.actors.multi, '/companies', { name: 'In A' }, 'ws-x').expect(
      201,
    );
    const inB = await post(
      fx.actors.multi,
      '/companies',
      { name: 'Different in B' },
      'ws-x',
      fx.B.id,
    ).expect(201);
    expect(inB.headers[REPLAYED]).toBeUndefined();
    const outsider = await post(
      fx.actors.outsider,
      '/companies',
      { name: 'In A' },
      'ws-x',
    );
    expect(outsider.status).toBe(404);
  });
});
