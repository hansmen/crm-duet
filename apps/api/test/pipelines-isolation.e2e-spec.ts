import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { invariantViolations, resetPipelines } from './support/pipelines.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  snapshotPipelines,
  snapshotStages,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const PIPELINE_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' };
const STAGE_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Stage not found' };
const STAGE_400 = 'stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry';

/** The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for pipelines and stages, with T5 for the parent link (ADR 0007). */
describe('pipelines and stages tenant isolation (ADR 0004, ADR 0007, ADR 0008, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  // pA/sA: active pipeline and stage of A (Sales); pA2/sA2: second pipeline of A; pB/sB: Sales of B; pBdel/sBdel: deleted in B
  let pA: string;
  let sA: string;
  let pA2: string;
  let sA2: string;
  let pB: string;
  let sB: string;
  let pBdel: string;
  let sBdel: string;
  let sAdel: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const first = async (ws: string, pipelineId: string, position = 0) =>
      (await prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, pipelineId, position } })).id;
    pA = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.A.id } })).id;
    pB = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } })).id;
    sA = await first(fx.A.id, pA);
    sB = await first(fx.B.id, pB);
    pA2 = ((await api(actors.ownerA, 'post', fx.A.id).send({ name: 'Support' }).expect(201)).body as { id: string }).id;
    sA2 = await first(fx.A.id, pA2);
    pBdel = (await prisma.pipeline.create({ data: { workspaceId: fx.B.id, name: 'Old B', deletedAt: new Date() } })).id;
    sBdel = (await prisma.stage.create({ data: { workspaceId: fx.B.id, pipelineId: pBdel, name: 'Gone', position: null, deletedAt: new Date() } })).id;
    sAdel = (await prisma.stage.create({ data: { workspaceId: fx.A.id, pipelineId: pA, name: 'Deleted A', position: null, deletedAt: new Date() } })).id;
  });
  afterAll(async () => {
    try {
      // AC11.9: every stage belongs to a pipeline of its own workspace; plus the invariants I1-I6
      const cross = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE p.workspace_id <> s.workspace_id`;
      expect(Number(cross[0]!.n)).toBe(0);
      expect(await invariantViolations(prisma)).toEqual([]);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });

  const api = (actor: Actor | null, method: Method, ws: string, path = '') =>
    workspaceRequest(server, actor, method, ws, `/pipelines${path}`);

  /** The 12 routes (AC11.12): `[label, request]`. */
  const routes = (actor: Actor | null, ws: string, p: string, s: string) =>
    [
      ['GET list', () => api(actor, 'get', ws)],
      ['POST create', () => api(actor, 'post', ws).send({ name: 'T' })],
      ['GET one', () => api(actor, 'get', ws, `/${p}`)],
      ['PATCH one', () => api(actor, 'patch', ws, `/${p}`).send({ name: 'T' })],
      ['DELETE one', () => api(actor, 'delete', ws, `/${p}`)],
      ['POST restore', () => api(actor, 'post', ws, `/${p}/restore`)],
      ['GET stages', () => api(actor, 'get', ws, `/${p}/stages`)],
      ['POST stage', () => api(actor, 'post', ws, `/${p}/stages`).send({ name: 'T' })],
      ['PUT order', () => api(actor, 'put', ws, `/${p}/stages/order`).send({ stageIds: [randomUUID()] })],
      ['PATCH stage', () => api(actor, 'patch', ws, `/${p}/stages/${s}`).send({ name: 'T' })],
      ['DELETE stage', () => api(actor, 'delete', ws, `/${p}/stages/${s}`)],
      ['POST restore stage', () => api(actor, 'post', ws, `/${p}/stages/${s}/restore`)],
    ] as const;

  const snapshots = async () => [
    await snapshotPipelines(prisma, fx.A.id), await snapshotPipelines(prisma, fx.B.id),
    await snapshotStages(prisma, fx.A.id), await snapshotStages(prisma, fx.B.id),
  ];

  describe('T1 GET of another workspace -> 404, no data of B', () => {
    it('AC11.1 outsider on A, ownerA on B, ownerA on pB under A and under A/pB/stages', async () => {
      const outsider = expectWorkspaceNotFound(await api(actors.outsider, 'get', fx.A.id, `/${pA}`));
      expect(expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id, `/${pB}`))).toEqual(outsider);
      for (const path of [`/${pB}`, `/${pB}/stages`]) {
        const res = await api(actors.ownerA, 'get', fx.A.id, path).expect(404);
        expect(strip(res.body)).toEqual(PIPELINE_404);
        const text = JSON.stringify(strip(res.body));
        for (const leak of [pB, sB, 'Lead']) expect(text).not.toContain(leak);
      }
    });
  });

  describe('T2 PATCH of another workspace -> 404, rows unchanged', () => {
    it('AC11.2 six ways with a valid body; the snapshots of A and B are identical afterwards', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${pB}`).send({ name: 'Hacked' }).expect(404)).body)).toEqual(PIPELINE_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'patch', fx.B.id, `/${pB}`).send({ name: 'Hacked' }));
      expectWorkspaceNotFound(await api(actors.outsider, 'patch', fx.A.id, `/${pA}`).send({ name: 'Hacked' }));
      expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${pA}/stages/${sB}`).send({ name: 'Hacked' }).expect(404)).body)).toEqual(STAGE_404);
      expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${pB}/stages/${sB}`).send({ name: 'Hacked' }).expect(404)).body)).toEqual(PIPELINE_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'patch', fx.B.id, `/${pB}/stages/${sB}`).send({ name: 'Hacked' }));
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T3 DELETE and restore of another workspace -> 404, rows unchanged', () => {
    it('AC11.3 pipelines and stages, through A and through B', async () => {
      const before = await snapshots();
      await api(actors.ownerA, 'delete', fx.A.id, `/${pB}`).expect(404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'delete', fx.B.id, `/${pB}`));
      await api(actors.ownerA, 'post', fx.A.id, `/${pBdel}/restore`).expect(404);
      expect(strip((await api(actors.ownerA, 'delete', fx.A.id, `/${pA}/stages/${sB}`).expect(404)).body)).toEqual(STAGE_404);
      expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${pA}/stages/${sBdel}/restore`).expect(404)).body)).toEqual(STAGE_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'delete', fx.B.id, `/${pB}/stages/${sB}`));
      expectWorkspaceNotFound(await api(actors.ownerA, 'post', fx.B.id, `/${pB}/stages/${sBdel}/restore`));
      expect(await snapshots()).toEqual(before);
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: pB } })).deletedAt).toBeNull();
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: pBdel } })).deletedAt).not.toBeNull();
    });
  });

  describe('T4 lists never contain another workspace', () => {
    it('AC11.4 AC11.17 both workspaces have a "Sales"; A sees only its own, in the list, the trash and the stages', async () => {
      for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
        const res = await api(actors[actor], 'get', fx.A.id).expect(200);
        const ids = res.body.items.map((p: { id: string }) => p.id);
        expect(ids).toEqual(expect.arrayContaining([pA, pA2]));
        expect(ids).not.toContain(pB);
        expect(JSON.stringify(res.body)).not.toContain(sB);
        const stages = await api(actors[actor], 'get', fx.A.id, `/${pA}/stages`).expect(200);
        expect(stages.body.items.every((s: { pipelineId: string }) => s.pipelineId === pA)).toBe(true);
        expect(JSON.stringify(stages.body)).not.toContain(sB);
      }
      const trash = await api(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
      expect(JSON.stringify(trash.body)).not.toContain(pBdel);
      expect(trash.body.total).toBe(await prisma.pipeline.count({ where: { workspaceId: fx.A.id, deletedAt: { not: null } } })); // total counts A only
      const stageTrash = await api(actors.ownerA, 'get', fx.A.id, `/${pA}/stages?deleted=only`).expect(200);
      expect(stageTrash.body.items.map((s: { id: string }) => s.id)).toEqual([sAdel]);
      expect(stageTrash.body.total).toBe(1);
      expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id));
    });

    it('AC11.17 AC11.18 names and limits do not leak: B-only names are free in A; B deleting its Sales does not touch A', async () => {
      const bOnly = await api(actors.ownerB, 'post', fx.B.id).send({ name: 'Only in B' }).expect(201);
      await api(actors.adminA, 'post', fx.A.id).send({ name: 'Only in B' }).expect(201).then((r) => api(actors.adminA, 'delete', fx.A.id, `/${r.body.id}`).expect(204));
      const before = [await snapshotPipelines(prisma, fx.A.id), await snapshotStages(prisma, fx.A.id)];
      await api(actors.ownerB, 'delete', fx.B.id, `/${bOnly.body.id}`).expect(204);
      await api(actors.ownerB, 'delete', fx.B.id, `/${pB}`).expect(204);
      expect([await snapshotPipelines(prisma, fx.A.id), await snapshotStages(prisma, fx.A.id)]).toEqual(before);
      await api(actors.ownerB, 'post', fx.B.id, `/${pB}/restore`).expect(200);
    });
  });

  describe('T5 a stage of another pipeline or workspace under my path', () => {
    it('AC11.5 sA2 (same workspace, other pipeline) and sB under /A/pA: patch, delete, restore -> one 404 Stage not found', async () => {
      const before = await snapshots();
      for (const foreign of [sA2, sB, sBdel]) {
        for (const actor of ['ownerA', 'adminA'] as const) {
          expect(strip((await api(actors[actor], 'patch', fx.A.id, `/${pA}/stages/${foreign}`).send({ name: 'Hack' }).expect(404)).body)).toEqual(STAGE_404);
          expect(strip((await api(actors[actor], 'delete', fx.A.id, `/${pA}/stages/${foreign}`).expect(404)).body)).toEqual(STAGE_404);
          expect(strip((await api(actors[actor], 'post', fx.A.id, `/${pA}/stages/${foreign}/restore`).expect(404)).body)).toEqual(STAGE_404);
        }
      }
      expect(await snapshots()).toEqual(before);
    });

    it('AC11.6 AC8.5 reorder with sB or sA2 added or substituted: the same 400, no position changes anywhere', async () => {
      const own = (await prisma.stage.findMany({ where: { pipelineId: pA, deletedAt: null }, orderBy: { position: 'asc' } })).map((s) => s.id);
      const before = await snapshots();
      for (const stageIds of [[...own, sB], [...own, sA2], [...own.slice(1), sB], [...own.slice(1), sA2], [sB], [sA2, ...own.slice(1)]]) {
        const res = await api(actors.ownerA, 'put', fx.A.id, `/${pA}/stages/order`).send({ stageIds }).expect(400);
        expect(res.body.message).toEqual([STAGE_400]);
        expect(JSON.stringify(res.body)).not.toContain(sB);
      }
      expect(await snapshots()).toEqual(before);
    });

    it('AC11.7 creating a stage in the pipeline of B: 404 Pipeline (through A) or Workspace (through B); no new rows', async () => {
      const before = await prisma.stage.count();
      expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${pB}/stages`).send({ name: 'Hack' }).expect(404)).body)).toEqual(PIPELINE_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'post', fx.B.id, `/${pB}/stages`).send({ name: 'Hack' }));
      expect(await prisma.stage.count()).toBe(before);
    });

    it('AC11.8 multi (owner of A, member of B): a pipeline of the other workspace under the wrong path is a 404; no cross links', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.multi, 'get', fx.B.id, `/${pA}/stages`).expect(404)).body)).toEqual(PIPELINE_404);
      expectForbiddenRole(await api(actors.multi, 'post', fx.B.id, `/${pA}/stages`).send({ name: 'Hack' })); // member of B: the role gate comes first
      expect(strip((await api(actors.multi, 'patch', fx.A.id, `/${pB}/stages/${sB}`).send({ name: 'Hack' }).expect(404)).body)).toEqual(PIPELINE_404);
      const own = (await prisma.stage.findMany({ where: { pipelineId: pA, deletedAt: null } })).map((s) => s.id);
      expect((await api(actors.multi, 'put', fx.A.id, `/${pA}/stages/order`).send({ stageIds: [...own.slice(1), sB] }).expect(400)).body.message).toEqual([STAGE_400]);
      expect(await snapshots()).toEqual(before);
    });

    it('AC11.9 the database refuses a stage whose pipeline is of another workspace (composite FK)', async () => {
      await expect(prisma.stage.create({ data: { workspaceId: fx.A.id, pipelineId: pB, name: 'Raw', position: 99 } })).rejects.toMatchObject({ code: 'P2003' });
    });
  });

  describe('T6 workspaceId / ids / state in body, query or header are ignored', () => {
    it('AC11.10 create pipeline, create stage and patch land in A', async () => {
      const beforeB = [await snapshotPipelines(prisma, fx.B.id), await snapshotStages(prisma, fx.B.id)];
      const forged = randomUUID();
      const created = await api(actors.adminA, 'post', fx.A.id, `?workspaceId=${fx.B.id}`).set('X-Workspace-Id', fx.B.id).send({ name: 'T6', id: forged, workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z' }).expect(201);
      expect(created.body.id).not.toBe(forged);
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: created.body.id } })).workspaceId).toBe(fx.A.id);
      const stage = await api(actors.adminA, 'post', fx.A.id, `/${created.body.id}/stages`).send({ name: 'T6s', workspaceId: fx.B.id, pipelineId: pB, position: 0 }).expect(201);
      expect(stage.body).toMatchObject({ pipelineId: created.body.id, position: 0 });
      expect((await prisma.stage.findUniqueOrThrow({ where: { id: stage.body.id } })).workspaceId).toBe(fx.A.id);
      await api(actors.adminA, 'patch', fx.A.id, `/${created.body.id}/stages/${stage.body.id}`).send({ name: 'T6x', workspaceId: fx.B.id, pipelineId: pB, position: 3 }).expect(200);
      expect(await prisma.stage.findUniqueOrThrow({ where: { id: stage.body.id } })).toMatchObject({ workspaceId: fx.A.id, pipelineId: created.body.id, position: 0 });
      expect([await snapshotPipelines(prisma, fx.B.id), await snapshotStages(prisma, fx.B.id)]).toEqual(beforeB);
      await api(actors.adminA, 'delete', fx.A.id, `/${created.body.id}`).expect(204);
    });
  });

  describe('T7 role below @MinRole -> 403, rows unchanged', () => {
    it('AC11.11 a member cannot write or read the trash; admin and owner can; a member reads', async () => {
      const before = await snapshots();
      for (const [label, send] of routes(actors.memberA, fx.A.id, pA, sA)) {
        if (label.startsWith('GET') && label !== 'GET list') {
          expect((await send()).status, label).toBe(200);
        } else if (label === 'GET list') {
          expect((await send()).status).toBe(200);
        } else {
          expectForbiddenRole(await send());
        }
      }
      expectForbiddenRole(await api(actors.memberA, 'get', fx.A.id, '?deleted=only'));
      expectForbiddenRole(await api(actors.memberA, 'get', fx.A.id, `/${pA}/stages?deleted=only`));
      expect(await snapshots()).toEqual(before);
      await api(actors.adminA, 'get', fx.A.id, '?deleted=only').expect(200);
      await api(actors.ownerA, 'get', fx.A.id, `/${pA}/stages?deleted=only`).expect(200);
    });

    it('AC11.16 multi is owner in A and only a member in B', async () => {
      expectForbiddenRole(await api(actors.multi, 'post', fx.B.id).send({ name: 'Nope' }));
      const res = await api(actors.multi, 'post', fx.A.id).send({ name: 'By multi' }).expect(201);
      await api(actors.multi, 'delete', fx.A.id, `/${res.body.id}`).expect(204);
    });

    it('a demotion in the database applies to the very next request with the same token', async () => {
      const membership = await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.adminA.userId } } });
      try {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'member' } });
        expectForbiddenRole(await api(actors.adminA, 'patch', fx.A.id, `/${pA}/stages/${sA}`).send({ name: 'Demoted' }));
      } finally {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'admin' } });
      }
    });

    it('order of checks: anonymous 401, stranger 404, member 403 before a malformed id, admin 404', async () => {
      expectUnauthorized(await api(null, 'delete', fx.A.id, '/abc'));
      expectWorkspaceNotFound(await api(actors.outsider, 'delete', fx.A.id, '/abc'));
      expectForbiddenRole(await api(actors.memberA, 'delete', fx.A.id, '/abc'));
      await api(actors.adminA, 'delete', fx.A.id, '/abc').expect(404);
      expectForbiddenRole(await api(actors.memberA, 'patch', fx.A.id, `/${pA}/stages/abc`).send({}));
    });
  });

  describe('T8 anonymous / bad cookie -> 401 on every route', () => {
    it('AC11.12 no cookie and a garbage cookie, also for unknown and foreign ids; DB unchanged', async () => {
      const before = await snapshots();
      for (const cookie of [null, 'access_token=garbage', 'access_token=']) {
        for (const [p, s] of [[pA, sA], [pB, sB], [randomUUID(), randomUUID()], ['abc', 'abc']] as const) {
          for (const [label, send] of routes(null, fx.A.id, p, s)) {
            const req = send();
            const res = cookie === null ? await req : await req.set('Cookie', cookie);
            expectUnauthorized(res);
            expect(res.body.message, label).toBe('Authentication required');
          }
        }
      }
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T9 revoked session -> 401 on every route', () => {
    it('AC11.13 after logout the old access token is rejected everywhere', async () => {
      const probe = await createTenantFixture(server, prisma);
      try {
        const actor = probe.actors.ownerA;
        await request(server).post('/v1/auth/logout').set('Cookie', actor.cookie).expect(204);
        for (const [, send] of routes(null, probe.A.id, randomUUID(), randomUUID())) expectUnauthorized(await send().set('Cookie', `access_token=${actor.access}`));
      } finally {
        await probe.cleanup();
      }
    });
  });

  describe('T10 unknown and malformed ids answer like a foreign one', () => {
    it('AC11.14 workspace axis: unknown and malformed workspaceId give the same 404 as B on all 12 routes', async () => {
      const foreign = new Map<string, Record<string, unknown>>();
      for (const [label, send] of routes(actors.ownerA, fx.B.id, pB, sB)) foreign.set(label, expectWorkspaceNotFound(await send()));
      for (const ws of [randomUUID(), ...MALFORMED_IDS]) {
        for (const [label, send] of routes(actors.ownerA, ws, pB, sB)) {
          expect(expectWorkspaceNotFound(await send()), `${label} ${ws}`).toEqual(foreign.get(label));
        }
      }
    });

    it('AC11.14 pipeline axis: unknown, malformed, foreign and deleted pipeline ids are one 404 on every route with :pipelineId', async () => {
      const deletedA = (await prisma.pipeline.create({ data: { workspaceId: fx.A.id, name: 'Deleted A', deletedAt: new Date() } })).id;
      const before = await snapshots();
      for (const p of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), pB, pBdel, deletedA]) {
        for (const [label, send] of routes(actors.adminA, fx.A.id, p, sA)) {
          if (label === 'GET list' || label === 'POST create') continue;
          if (p === deletedA && label === 'POST restore') continue; // a deleted pipeline of the workspace IS restorable
          const res = await send();
          expect(res.status, `${label} ${p}`).toBe(404);
          expect(strip(res.body), `${label} ${p}`).toEqual(PIPELINE_404);
        }
      }
      expect(await snapshots()).toEqual(before);
      await prisma.pipeline.delete({ where: { id: deletedA } });
    });

    it('AC11.14 stage axis: unknown, malformed, foreign, other-pipeline and deleted stage ids are one 404 on patch/delete/restore', async () => {
      const before = await snapshots();
      const ids = [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), sB, sA2, sBdel];
      for (const s of ids) {
        for (const [label, send] of routes(actors.adminA, fx.A.id, pA, s).slice(9)) {
          if (label === 'DELETE stage' || label === 'PATCH stage' || label === 'POST restore stage') {
            const res = await send();
            expect(res.status, `${label} ${s}`).toBe(404);
            expect(strip(res.body), `${label} ${s}`).toEqual(STAGE_404);
          }
        }
      }
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('AC11.15 a former member', () => {
    it('is answered with 404 Workspace not found on all 12 routes; their pipelines stay', async () => {
      const former = await createTenantFixture(server, prisma);
      try {
        const p = (await api(former.actors.adminA, 'post', former.A.id).send({ name: 'Left behind' }).expect(201)).body as { id: string; stages: { id: string }[] };
        await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: former.A.id, userId: former.actors.adminA.userId } } });
        for (const [, send] of routes(former.actors.adminA, former.A.id, p.id, p.stages[0]!.id)) expectWorkspaceNotFound(await send());
        expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: p.id } })).deletedAt).toBeNull();
      } finally {
        await former.cleanup();
      }
    });
  });
});
