import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createNote, snapshotActivities } from './support/activities.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal, snapshotDeals } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  snapshotCompanies,
  snapshotContacts,
  snapshotMemberships,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

type Method = 'get' | 'post' | 'patch' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const ACT_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Activity not found' };
const nf = (what: string) => ({ statusCode: 404, error: 'NOT_FOUND', message: `${what} not found` });

/** The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for the 5 routes of activities, with T5 for contact, company and deal (ADR 0007) and a cursor made in B used in A (ADR 0010 point 7). */
describe('activities tenant isolation (ADR 0004, ADR 0007, ADR 0010, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  // A: nA (note on cA/coA/dlA by memberA), nA2, nAdel (deleted), evA (deal_created of dlA); B: the same with secret-B
  let nA: string;
  let nA2: string;
  let nAdel: string;
  let evA: string;
  let nB: string;
  let nB2: string;
  let nBdel: string;
  let evB: string;
  let cA: string;
  let coA: string;
  let dlA: string;
  let cB: string;
  let coB: string;
  let dlB: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const first = async (ws: string) => (await prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, position: 0 } }));
    const seed = async (ws: string, tag: string, author: string) => {
      const stage = await first(ws);
      const c = (await prisma.contact.create({ data: { workspaceId: ws, firstName: `Contact${tag}` } })).id;
      const co = (await prisma.company.create({ data: { workspaceId: ws, name: `Company${tag}` } })).id;
      const dl = (await createDeal(prisma, ws, stage.id, `Deal${tag}`)).id;
      const at = (ago: number) => new Date(Date.now() - ago * 1000);
      const ev = (await prisma.activity.create({ data: { workspaceId: ws, type: 'deal_created', payload: { stage: { id: stage.id, name: stage.name } }, authorId: author, dealId: dl, createdAt: at(30) } })).id;
      const n = (await createNote(prisma, ws, `Note of ${tag} secret-${tag}`, { contactId: c, companyId: co, dealId: dl, authorId: author, createdAt: at(10) })).id;
      const n2 = (await createNote(prisma, ws, `Second of ${tag} secret-${tag}`, { dealId: dl, authorId: author, createdAt: at(20) })).id;
      const del = (await createNote(prisma, ws, `Deleted of ${tag} secret-${tag}`, { dealId: dl, authorId: author, deletedAt: new Date() })).id;
      return { c, co, dl, ev, n, n2, del };
    };
    const a = await seed(fx.A.id, 'A', actors.memberA.userId);
    const b = await seed(fx.B.id, 'B', actors.ownerB.userId);
    ({ c: cA, co: coA, dl: dlA, ev: evA, n: nA, n2: nA2, del: nAdel } = a);
    ({ c: cB, co: coB, dl: dlB, ev: evB, n: nB, n2: nB2, del: nBdel } = b);
  });
  afterAll(async () => {
    try {
      // every activity is of the workspace of its contact, company and deal (composite FKs)
      const cross = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM activities t LEFT JOIN contacts c ON c.id = t.contact_id LEFT JOIN companies o ON o.id = t.company_id
          LEFT JOIN deals d ON d.id = t.deal_id
        WHERE c.workspace_id <> t.workspace_id OR o.workspace_id <> t.workspace_id OR d.workspace_id <> t.workspace_id`;
      expect(Number(cross[0]!.n)).toBe(0);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });

  const api = (actor: Actor | null, method: Method, ws: string, path = '') => workspaceRequest(server, actor, method, ws, `/activities${path}`);

  /** The 5 routes: `[label, request]`. */
  const routes = (actor: Actor | null, ws: string, id: string) =>
    [
      ['GET feed', () => api(actor, 'get', ws, `?dealId=${dlB}`)],
      ['POST create', () => api(actor, 'post', ws).send({ body: 'T', dealId: dlA })],
      ['PATCH one', () => api(actor, 'patch', ws, `/${id}`).send({ body: 'T' })],
      ['DELETE one', () => api(actor, 'delete', ws, `/${id}`)],
      ['POST restore', () => api(actor, 'post', ws, `/${id}/restore`)],
    ] as const;

  const snapshots = async () => [
    await snapshotActivities(prisma, fx.A.id), await snapshotActivities(prisma, fx.B.id),
    await snapshotContacts(prisma, fx.A.id), await snapshotContacts(prisma, fx.B.id),
    await snapshotCompanies(prisma, fx.A.id), await snapshotCompanies(prisma, fx.B.id),
    await snapshotDeals(prisma, fx.A.id), await snapshotDeals(prisma, fx.B.id),
    await snapshotMemberships(prisma, fx.A.id), await snapshotMemberships(prisma, fx.B.id),
  ];
  const LEAKS = () => [nB, nB2, nBdel, evB, 'secret-B', 'ContactB', 'CompanyB', 'DealB', actors.ownerB.email, actors.ownerB.userId];

  describe('T1 a request through another workspace -> 404, no data of B', () => {
    it('outsider on A, ownerA on B: 404 Workspace not found, the same body; B ids through A are an empty page without a trace of B', async () => {
      const outsider = expectWorkspaceNotFound(await api(actors.outsider, 'get', fx.A.id, `?dealId=${dlA}`));
      expect(expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id, `?dealId=${dlB}`))).toEqual(outsider);
      for (const q of [`dealId=${dlB}`, `contactId=${cB}`, `companyId=${coB}`]) {
        const res = await api(actors.ownerA, 'get', fx.A.id, `?${q}`).expect(200);
        expect(res.body).toEqual({ items: [], nextCursor: null, limit: 20 });
      }
    });
  });

  describe('T2 PATCH of another workspace -> 404, rows unchanged', () => {
    it('through A and through B, with valid bodies, also of a system event of B', async () => {
      const before = await snapshots();
      for (const id of [nB, nBdel, evB]) {
        expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ body: 'Hacked' }).expect(404)).body)).toEqual(ACT_404);
        expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ body: 'Hacked', dealId: dlA }).expect(404)).body)).toEqual(ACT_404);
      }
      expectWorkspaceNotFound(await api(actors.ownerA, 'patch', fx.B.id, `/${nB}`).send({ body: 'Hacked' }));
      expectWorkspaceNotFound(await api(actors.outsider, 'patch', fx.A.id, `/${nA}`).send({ body: 'Hacked' }));
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T3 DELETE and restore of another workspace -> 404, rows unchanged', () => {
    it('through A and through B', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.ownerA, 'delete', fx.A.id, `/${nB}`).expect(404)).body)).toEqual(ACT_404);
      expect(strip((await api(actors.ownerA, 'delete', fx.A.id, `/${evB}`).expect(404)).body)).toEqual(ACT_404);
      expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${nBdel}/restore`).expect(404)).body)).toEqual(ACT_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'delete', fx.B.id, `/${nB}`));
      expectWorkspaceNotFound(await api(actors.ownerA, 'post', fx.B.id, `/${nBdel}/restore`));
      expect(await snapshots()).toEqual(before);
      expect((await prisma.activity.findFirstOrThrow({ where: { id: nB } })).deletedAt).toBeNull();
      expect((await prisma.activity.findFirstOrThrow({ where: { id: nBdel } })).deletedAt).not.toBeNull();
    });
  });

  describe('T4 feeds never contain another workspace, also with a cursor made in B', () => {
    it('A sees only its own rows in the feed of each target and in the trash; B ids give empty pages', async () => {
      for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
        const res = await api(actors[actor], 'get', fx.A.id, `?dealId=${dlA}`).expect(200);
        expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([nA, nA2, evA]);
        for (const leak of LEAKS()) expect(JSON.stringify(res.body)).not.toContain(leak);
      }
      expect((await api(actors.ownerA, 'get', fx.A.id, `?contactId=${cA}`).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([nA]);
      expect((await api(actors.ownerA, 'get', fx.A.id, `?companyId=${coA}`).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([nA]);
      expect((await api(actors.ownerA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([nAdel]);
      for (const q of [`contactId=${cB}`, `companyId=${coB}`, `dealId=${dlB}`]) {
        for (const deleted of ['exclude', 'only']) {
          expect((await api(actors.ownerA, 'get', fx.A.id, `?${q}&deleted=${deleted}`).expect(200)).body, q).toEqual({ items: [], nextCursor: null, limit: 20 });
        }
      }
      expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id, `?dealId=${dlB}`));
    });

    it('a cursor produced in B is only a position in A: it shows nothing of B, with a selector of A or of B', async () => {
      const pageB = (await api(actors.ownerB, 'get', fx.B.id, `?dealId=${dlB}&limit=1`).expect(200)).body;
      expect(pageB.items.map((i: { id: string }) => i.id)).toEqual([nB]);
      const cursorB = pageB.nextCursor as string;
      expect(cursorB).toEqual(expect.any(String));
      // the cursor of B is only a position (nB, ~10 s ago): in A it leaves the rows of A older than that, never one of B
      const throughA = await api(actors.ownerA, 'get', fx.A.id, `?dealId=${dlA}&cursor=${encodeURIComponent(cursorB)}`).expect(200);
      expect(throughA.body.items.length).toBeGreaterThanOrEqual(2);
      for (const item of throughA.body.items) expect([nA, nA2, evA]).toContain(item.id);
      expect(throughA.body.items.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining([nA2, evA]));
      for (const leak of LEAKS()) expect(JSON.stringify(throughA.body)).not.toContain(leak);
      expect((await api(actors.ownerA, 'get', fx.A.id, `?dealId=${dlB}&cursor=${encodeURIComponent(cursorB)}`).expect(200)).body).toEqual({ items: [], nextCursor: null, limit: 20 });
      // and the other way round: a cursor of A in B shows rows of B only
      const pageA = (await api(actors.ownerA, 'get', fx.A.id, `?dealId=${dlA}&limit=1`).expect(200)).body;
      const throughB = await api(actors.ownerB, 'get', fx.B.id, `?dealId=${dlB}&cursor=${encodeURIComponent(pageA.nextCursor)}`).expect(200);
      for (const item of throughB.body.items) expect([nB, nB2, evB]).toContain(item.id);
    });
  });

  describe('T5 a contact, company or deal of another workspace in the body', () => {
    it('create with the target of B is a 404 of that target (the same as an unknown id); nothing is created', async () => {
      const before = await snapshots();
      for (const actor of ['memberA', 'multi'] as const) {
        const send = (b: Record<string, unknown>) => api(actors[actor], 'post', fx.A.id).send({ body: 'T5', ...b });
        expect(strip((await send({ contactId: cB }).expect(404)).body)).toEqual(nf('Contact'));
        expect(strip((await send({ companyId: coB }).expect(404)).body)).toEqual(nf('Company'));
        expect(strip((await send({ dealId: dlB }).expect(404)).body)).toEqual(nf('Deal'));
        expect(strip((await send({ contactId: cA, companyId: coA, dealId: dlB }).expect(404)).body)).toEqual(nf('Deal'));
        expect(strip((await send({ contactId: randomUUID() }).expect(404)).body)).toEqual(nf('Contact'));
      }
      expect(await snapshots()).toEqual(before);
    });

    it('a user who is a member of BOTH workspaces writes into B only through B: the target decides, not the actor', async () => {
      const inB = await api(actors.multi, 'post', fx.B.id).send({ body: 'In B', dealId: dlB }).expect(201);
      expect((await prisma.activity.findFirstOrThrow({ where: { id: inB.body.id } })).workspaceId).toBe(fx.B.id);
      await api(actors.multi, 'post', fx.A.id).send({ body: 'In A with B', dealId: dlB }).expect(404);
      await prisma.activity.deleteMany({ where: { id: inB.body.id } });
    });

    it('the database refuses an activity that links the other workspace (composite FKs), also written directly', async () => {
      const base = { workspaceId: fx.A.id, type: 'note' as const, body: 'Raw' };
      for (const extra of [{ contactId: cB }, { companyId: coB }, { dealId: dlB }, { contactId: cA, dealId: dlB }]) {
        await expect(prisma.activity.create({ data: { ...base, ...extra } })).rejects.toMatchObject({ code: 'P2003' });
      }
    });

    it('a deal event written by the API cannot carry a contact of another workspace: the deal create is a 404 and writes nothing', async () => {
      const before = await snapshots();
      const stage = (await first(fx.A.id)).id;
      await workspaceRequest(server, actors.memberA, 'post', fx.A.id, '/deals').send({ title: 'x', stageId: stage, contactId: cB }).expect(404);
      await workspaceRequest(server, actors.memberA, 'post', fx.A.id, '/deals').send({ title: 'x', stageId: stage, companyId: coB }).expect(404);
      expect(await snapshots()).toEqual(before);
    });
  });

  const first = (ws: string) => prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, position: 0 } });

  describe('T6 workspaceId / ids / state in body, query or header are ignored', () => {
    it('create and patch land in A; B is untouched', async () => {
      const beforeB = [await snapshotActivities(prisma, fx.B.id), await snapshotContacts(prisma, fx.B.id)];
      const forged = randomUUID();
      const created = await api(actors.adminA, 'post', fx.A.id, `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ body: 'T6', dealId: dlA, id: forged, workspaceId: fx.B.id, type: 'deal_stage_changed', payload: { x: 1 }, authorId: actors.ownerB.userId, deletedAt: '2000-01-01T00:00:00Z' })
        .expect(201);
      expect(created.body.id).not.toBe(forged);
      expect(created.body).toMatchObject({ type: 'note', payload: null, authorId: actors.adminA.userId, deletedAt: null });
      expect((await prisma.activity.findFirstOrThrow({ where: { id: created.body.id } })).workspaceId).toBe(fx.A.id);
      await api(actors.adminA, 'patch', fx.A.id, `/${created.body.id}`).send({ body: 'T6x', workspaceId: fx.B.id, id: forged, dealId: dlB }).expect(200);
      expect(await prisma.activity.findFirstOrThrow({ where: { id: created.body.id } })).toMatchObject({ workspaceId: fx.A.id, body: 'T6x', dealId: dlA });
      expect([await snapshotActivities(prisma, fx.B.id), await snapshotContacts(prisma, fx.B.id)]).toEqual(beforeB);
      await prisma.activity.deleteMany({ where: { id: created.body.id } });
    });
  });

  describe('T7 role below the requirement -> 403, rows unchanged', () => {
    it('a member reads and writes notes but cannot restore, read the trash, delete or edit another one; admin and owner restore and delete', async () => {
      const before = await snapshotActivities(prisma, fx.A.id);
      expectForbiddenRole(await api(actors.memberA, 'post', fx.A.id, `/${nAdel}/restore`));
      expectForbiddenRole(await api(actors.memberA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`));
      const mine = await api(actors.memberA, 'post', fx.A.id).send({ body: 'mine', dealId: dlA }).expect(201);
      const adminNote = (await createNote(prisma, fx.A.id, 'admin note', { dealId: dlA, authorId: actors.adminA.userId })).id;
      expectForbiddenRole(await api(actors.memberA, 'delete', fx.A.id, `/${adminNote}`));
      expectForbiddenRole(await api(actors.memberA, 'patch', fx.A.id, `/${adminNote}`).send({ body: 'x' }));
      await api(actors.memberA, 'patch', fx.A.id, `/${mine.body.id}`).send({ body: 'mine 2' }).expect(200);
      await api(actors.adminA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`).expect(200);
      await api(actors.ownerA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`).expect(200);
      expect((await prisma.activity.findFirstOrThrow({ where: { id: adminNote } })).body).toBe('admin note');
      await prisma.activity.deleteMany({ where: { id: { in: [mine.body.id, adminNote] } } });
      expect(await snapshotActivities(prisma, fx.A.id)).toEqual(before);
      for (const actor of ['adminA', 'ownerA'] as const) {
        const n = await createNote(prisma, fx.A.id, 'to delete', { dealId: dlA, authorId: actors.memberA.userId });
        await api(actors[actor], 'delete', fx.A.id, `/${n.id}`).expect(204);
        await api(actors[actor], 'post', fx.A.id, `/${n.id}/restore`).expect(200);
        await prisma.activity.deleteMany({ where: { id: n.id } });
      }
    });

    it('a demotion applies to the very next request with the same token', async () => {
      const membership = await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.adminA.userId } } });
      try {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'member' } });
        expectForbiddenRole(await api(actors.adminA, 'post', fx.A.id, `/${nAdel}/restore`));
        expectForbiddenRole(await api(actors.adminA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`));
      } finally {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'admin' } });
      }
    });

    it('order of checks: anonymous 401, stranger 404, member 403 before a malformed id on restore, admin 404', async () => {
      expectUnauthorized(await api(null, 'post', fx.A.id, '/abc/restore'));
      expectWorkspaceNotFound(await api(actors.outsider, 'post', fx.A.id, '/abc/restore'));
      expectForbiddenRole(await api(actors.memberA, 'post', fx.A.id, '/abc/restore'));
      await api(actors.adminA, 'post', fx.A.id, '/abc/restore').expect(404);
    });
  });

  describe('T8 anonymous / bad cookie -> 401 on every route', () => {
    it('no cookie and a garbage cookie, also for unknown and foreign ids; DB unchanged', async () => {
      const before = await snapshots();
      for (const cookie of [null, 'access_token=garbage', 'access_token=']) {
        for (const id of [nA, nB, randomUUID(), 'abc']) {
          for (const [label, send] of routes(null, fx.A.id, id)) {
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
    it('after logout the old access token is rejected everywhere', async () => {
      const probe = await createTenantFixture(server, prisma);
      try {
        const actor = probe.actors.ownerA;
        await request(server).post('/v1/auth/logout').set('Cookie', actor.cookie).expect(204);
        for (const [, send] of routes(null, probe.A.id, randomUUID())) expectUnauthorized(await send().set('Cookie', `access_token=${actor.access}`));
      } finally {
        await probe.cleanup();
      }
    });
  });

  describe('T10 unknown and malformed ids answer like a foreign one', () => {
    it('workspace axis: unknown and malformed workspaceId give the same 404 as B on all 5 routes', async () => {
      const foreign = new Map<string, Record<string, unknown>>();
      for (const [label, send] of routes(actors.ownerA, fx.B.id, nB)) foreign.set(label, expectWorkspaceNotFound(await send()));
      for (const ws of [randomUUID(), ...MALFORMED_IDS]) {
        for (const [label, send] of routes(actors.ownerA, ws, nB)) {
          expect(expectWorkspaceNotFound(await send()), `${label} ${ws}`).toEqual(foreign.get(label));
        }
      }
    });

    it('activity axis: unknown, malformed, foreign, deleted and system ids on :activityId answer with the documented codes, one 404 for the foreign ones', async () => {
      const before = await snapshots();
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), nB, nBdel, evB, nAdel]) {
        for (const [label, send] of routes(actors.adminA, fx.A.id, id)) {
          if (label === 'GET feed' || label === 'POST create') continue;
          if (id === nAdel && label === 'POST restore') continue; // a deleted note of the workspace IS restorable
          const res = await send();
          expect(res.status, `${label} ${id}`).toBe(404);
          expect(strip(res.body), `${label} ${id}`).toEqual(ACT_404);
        }
      }
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('a former member', () => {
    it('is answered with 404 Workspace not found on all 5 routes; their notes stay', async () => {
      const former = await createTenantFixture(server, prisma);
      try {
        const d = await prisma.deal.create({
          data: { workspaceId: former.A.id, pipelineId: (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: former.A.id } })).id, stageId: (await first(former.A.id)).id, title: 'D' },
        });
        const n = await createNote(prisma, former.A.id, 'Left behind', { dealId: d.id, authorId: former.actors.adminA.userId });
        await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: former.A.id, userId: former.actors.adminA.userId } } });
        for (const [, send] of routes(former.actors.adminA, former.A.id, n.id)) expectWorkspaceNotFound(await send());
        expect((await prisma.activity.findFirstOrThrow({ where: { id: n.id } })).deletedAt).toBeNull();
      } finally {
        await prisma.activity.deleteMany({ where: { workspaceId: former.A.id } });
        await former.cleanup();
      }
    });
  });
});
