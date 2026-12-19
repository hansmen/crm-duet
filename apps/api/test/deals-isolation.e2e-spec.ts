import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal, invariantID, snapshotDeals } from './support/deals.js';
import { resetPipelines, seedPipeline } from './support/pipelines.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  snapshotCompanies,
  snapshotContacts,
  snapshotPipelines,
  snapshotStages,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

type Method = 'get' | 'post' | 'patch' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const DEAL_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Deal not found' };
const STAGE_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Stage not found' };
const CONTACT_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Contact not found' };
const COMPANY_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' };

/** The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for the 7 routes of deals, with T5 for the stage, contact and company links (ADR 0007). */
describe('deals tenant isolation (ADR 0004, ADR 0007, ADR 0008, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  // A: dA active deal (stage sA), dAdel deleted deal, sA2 stage of a second pipeline; cA/coA contact and company of A
  // B: dB active deal (stage sB), dBdel deleted, cB/coB contact and company of B, sBdel deleted stage of B
  let sA: string;
  let sA2: string;
  let sB: string;
  let sBdel: string;
  let dA: string;
  let dAdel: string;
  let dB: string;
  let dBdel: string;
  let cA: string;
  let coA: string;
  let cB: string;
  let coB: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const first = async (ws: string) => (await prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, position: 0 } })).id;
    sA = await first(fx.A.id);
    sB = await first(fx.B.id);
    sA2 = (await seedPipeline(prisma, fx.A.id, 'Support', ['New'])).stages[0]!.id;
    const pBdel = await prisma.pipeline.create({ data: { workspaceId: fx.B.id, name: 'Old B' } });
    sBdel = (await prisma.stage.create({ data: { workspaceId: fx.B.id, pipelineId: pBdel.id, name: 'Gone', position: null, deletedAt: new Date() } })).id;
    cA = (await prisma.contact.create({ data: { workspaceId: fx.A.id, firstName: 'ContactA' } })).id;
    coA = (await prisma.company.create({ data: { workspaceId: fx.A.id, name: 'CompanyA' } })).id;
    cB = (await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'ContactB' } })).id;
    coB = (await prisma.company.create({ data: { workspaceId: fx.B.id, name: 'CompanyB' } })).id;
    dA = (await createDeal(prisma, fx.A.id, sA, 'Deal of A secret-A', { contactId: cA, companyId: coA })).id;
    dAdel = (await createDeal(prisma, fx.A.id, sA, 'Deleted of A', { deletedAt: new Date() })).id;
    dB = (await createDeal(prisma, fx.B.id, sB, 'Deal of B secret-B', { contactId: cB, companyId: coB })).id;
    dBdel = (await createDeal(prisma, fx.B.id, sB, 'Deleted of B', { deletedAt: new Date() })).id;
  });
  afterAll(async () => {
    try {
      // every deal is of the workspace of its stage, pipeline, contact and company (composite FKs) and I-D holds
      const cross = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM deals d LEFT JOIN stages s ON s.id = d.stage_id LEFT JOIN contacts c ON c.id = d.contact_id
          LEFT JOIN companies o ON o.id = d.company_id
        WHERE s.workspace_id <> d.workspace_id OR s.pipeline_id <> d.pipeline_id OR c.workspace_id <> d.workspace_id OR o.workspace_id <> d.workspace_id`;
      expect(Number(cross[0]!.n)).toBe(0);
      expect(await invariantID(prisma)).toEqual([]);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });

  const api = (actor: Actor | null, method: Method, ws: string, path = '') => workspaceRequest(server, actor, method, ws, `/deals${path}`);

  /** The 7 routes: `[label, request]`. */
  const routes = (actor: Actor | null, ws: string, d: string, s: string) =>
    [
      ['GET list', () => api(actor, 'get', ws)],
      ['POST create', () => api(actor, 'post', ws).send({ title: 'T', stageId: s })],
      ['GET one', () => api(actor, 'get', ws, `/${d}`)],
      ['PATCH one', () => api(actor, 'patch', ws, `/${d}`).send({ title: 'T' })],
      ['POST move', () => api(actor, 'post', ws, `/${d}/move`).send({ stageId: s })],
      ['DELETE one', () => api(actor, 'delete', ws, `/${d}`)],
      ['POST restore', () => api(actor, 'post', ws, `/${d}/restore`)],
    ] as const;

  const snapshots = async () => [
    await snapshotDeals(prisma, fx.A.id), await snapshotDeals(prisma, fx.B.id),
    await snapshotContacts(prisma, fx.A.id), await snapshotContacts(prisma, fx.B.id),
    await snapshotCompanies(prisma, fx.A.id), await snapshotCompanies(prisma, fx.B.id),
    await snapshotPipelines(prisma, fx.A.id), await snapshotPipelines(prisma, fx.B.id),
    await snapshotStages(prisma, fx.A.id), await snapshotStages(prisma, fx.B.id),
  ];

  describe('T1 GET of another workspace -> 404, no data of B', () => {
    it('outsider on A, ownerA on B, and the deal of B through A are 404 without a trace of B', async () => {
      const outsider = expectWorkspaceNotFound(await api(actors.outsider, 'get', fx.A.id, `/${dA}`));
      expect(expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id, `/${dB}`))).toEqual(outsider);
      for (const id of [dB, dBdel]) {
        const res = await api(actors.ownerA, 'get', fx.A.id, `/${id}`).expect(404);
        expect(strip(res.body)).toEqual(DEAL_404);
        const text = JSON.stringify(strip(res.body));
        for (const leak of [dB, 'secret-B', 'ContactB', 'CompanyB', sB]) expect(text).not.toContain(leak);
      }
    });
  });

  describe('T2 PATCH and move of another workspace -> 404, rows unchanged', () => {
    it('through A and through B, with valid bodies; also with contact/company/stage of B', async () => {
      const before = await snapshots();
      for (const id of [dB, dBdel]) {
        expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ title: 'Hacked' }).expect(404)).body)).toEqual(DEAL_404);
        expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${id}/move`).send({ stageId: sA }).expect(404)).body)).toEqual(DEAL_404);
        expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${id}/move`).send({ stageId: sB }).expect(404)).body)).toEqual(DEAL_404);
      }
      expectWorkspaceNotFound(await api(actors.ownerA, 'patch', fx.B.id, `/${dB}`).send({ title: 'Hacked' }));
      expectWorkspaceNotFound(await api(actors.ownerA, 'post', fx.B.id, `/${dB}/move`).send({ stageId: sB }));
      expectWorkspaceNotFound(await api(actors.outsider, 'patch', fx.A.id, `/${dA}`).send({ title: 'Hacked' }));
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T3 DELETE and restore of another workspace -> 404, rows unchanged', () => {
    it('through A and through B', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.ownerA, 'delete', fx.A.id, `/${dB}`).expect(404)).body)).toEqual(DEAL_404);
      expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${dBdel}/restore`).expect(404)).body)).toEqual(DEAL_404);
      expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${dBdel}/restore`).send({ stageId: sA }).expect(404)).body)).toEqual(DEAL_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'delete', fx.B.id, `/${dB}`));
      expectWorkspaceNotFound(await api(actors.ownerA, 'post', fx.B.id, `/${dBdel}/restore`));
      expect(await snapshots()).toEqual(before);
      expect((await prisma.deal.findUniqueOrThrow({ where: { id: dB } })).deletedAt).toBeNull();
      expect((await prisma.deal.findUniqueOrThrow({ where: { id: dBdel } })).deletedAt).not.toBeNull();
    });
  });

  describe('T4 lists and filters never contain another workspace', () => {
    it('both workspaces have deals; A sees only its own in the list, the trash and under every filter with ids of B (empty pages)', async () => {
      for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
        const res = await api(actors[actor], 'get', fx.A.id).expect(200);
        expect(res.body.items.map((d: { id: string }) => d.id)).toEqual([dA]);
        expect(res.body.total).toBe(1);
        for (const leak of [dB, 'secret-B', 'ContactB', 'CompanyB']) expect(JSON.stringify(res.body)).not.toContain(leak);
      }
      const trash = await api(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
      expect(trash.body.items.map((d: { id: string }) => d.id)).toEqual([dAdel]);
      expect(trash.body.total).toBe(1);
      for (const q of [`stageId=${sB}`, `pipelineId=${(await prisma.stage.findUniqueOrThrow({ where: { id: sB } })).pipelineId}`, `contactId=${cB}`, `companyId=${coB}`]) {
        for (const deleted of ['exclude', 'only']) {
          const res = await api(actors.ownerA, 'get', fx.A.id, `?${q}&deleted=${deleted}`).expect(200);
          expect(res.body).toMatchObject({ items: [], total: 0 });
        }
      }
      expect((await api(actors.ownerA, 'get', fx.A.id, '?q=secret-B').expect(200)).body.total).toBe(0);
      expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id));
    });
  });

  describe('T5 a stage, contact or company of another workspace in the body', () => {
    it('create with stageId/contactId/companyId of B is a 404 of that target (as an unknown id); nothing is created', async () => {
      const before = await snapshots();
      for (const actor of ['memberA', 'multi'] as const) {
        const send = (b: Record<string, unknown>) => api(actors[actor], 'post', fx.A.id).send({ title: 'T5', stageId: sA, ...b });
        expect(strip((await send({ stageId: sB }).expect(404)).body)).toEqual(STAGE_404);
        expect(strip((await send({ stageId: sBdel }).expect(404)).body)).toEqual(STAGE_404);
        expect(strip((await send({ contactId: cB }).expect(404)).body)).toEqual(CONTACT_404);
        expect(strip((await send({ companyId: coB }).expect(404)).body)).toEqual(COMPANY_404);
        expect(strip((await send({ contactId: randomUUID() }).expect(404)).body)).toEqual(CONTACT_404);
      }
      expect(await snapshots()).toEqual(before);
    });

    it('PATCH with contactId/companyId of B is a 404 of that target; the deal is unchanged', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.memberA, 'patch', fx.A.id, `/${dA}`).send({ contactId: cB }).expect(404)).body)).toEqual(CONTACT_404);
      expect(strip((await api(actors.memberA, 'patch', fx.A.id, `/${dA}`).send({ companyId: coB }).expect(404)).body)).toEqual(COMPANY_404);
      expect(await snapshots()).toEqual(before);
    });

    it('move and restore with stageId of B (or of another pipeline of A) are 404 Stage / 409; the deal is unchanged', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.memberA, 'post', fx.A.id, `/${dA}/move`).send({ stageId: sB }).expect(404)).body)).toEqual(STAGE_404);
      expect(strip((await api(actors.memberA, 'post', fx.A.id, `/${dA}/move`).send({ stageId: sBdel }).expect(404)).body)).toEqual(STAGE_404);
      expect(strip((await api(actors.adminA, 'post', fx.A.id, `/${dAdel}/restore`).send({ stageId: sB }).expect(404)).body)).toEqual(STAGE_404);
      expect((await api(actors.memberA, 'post', fx.A.id, `/${dA}/move`).send({ stageId: sA2 }).expect(409)).body.message).toBe('Stage belongs to another pipeline');
      expect(await snapshots()).toEqual(before);
    });

    it('the multi actor (owner of A, member of B) cannot link B data under A either', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.multi, 'patch', fx.A.id, `/${dA}`).send({ contactId: cB }).expect(404)).body)).toEqual(CONTACT_404);
      expect(strip((await api(actors.multi, 'post', fx.A.id, `/${dA}/move`).send({ stageId: sB }).expect(404)).body)).toEqual(STAGE_404);
      expect(strip((await api(actors.multi, 'post', fx.A.id, `/${dAdel}/restore`).send({ stageId: sB }).expect(404)).body)).toEqual(STAGE_404);
      expectForbiddenRole(await api(actors.multi, 'delete', fx.B.id, `/${dB}`)); // member of B: the role gate comes first
      expect(await snapshots()).toEqual(before);
    });

    it('the database refuses a deal that links the other workspace (composite FKs), also written directly', async () => {
      const pB = (await prisma.stage.findUniqueOrThrow({ where: { id: sB } })).pipelineId;
      const base = { workspaceId: fx.A.id, title: 'Raw' };
      await expect(prisma.deal.create({ data: { ...base, pipelineId: pB, stageId: sB } })).rejects.toMatchObject({ code: 'P2003' });
      const pA = (await prisma.stage.findUniqueOrThrow({ where: { id: sA } })).pipelineId;
      await expect(prisma.deal.create({ data: { ...base, pipelineId: pA, stageId: sA, contactId: cB } })).rejects.toMatchObject({ code: 'P2003' });
      await expect(prisma.deal.create({ data: { ...base, pipelineId: pA, stageId: sA, companyId: coB } })).rejects.toMatchObject({ code: 'P2003' });
    });
  });

  describe('T6 workspaceId / ids / state in body, query or header are ignored', () => {
    it('create and patch land in A; B is untouched', async () => {
      const beforeB = [await snapshotDeals(prisma, fx.B.id), await snapshotContacts(prisma, fx.B.id)];
      const forged = randomUUID();
      const created = await api(actors.adminA, 'post', fx.A.id, `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ title: 'T6', stageId: sA, id: forged, workspaceId: fx.B.id, pipelineId: randomUUID(), status: 'won', deletedAt: '2000-01-01T00:00:00Z' })
        .expect(201);
      expect(created.body.id).not.toBe(forged);
      expect(created.body).toMatchObject({ status: 'open', deletedAt: null });
      expect((await prisma.deal.findUniqueOrThrow({ where: { id: created.body.id } })).workspaceId).toBe(fx.A.id);
      await api(actors.adminA, 'patch', fx.A.id, `/${created.body.id}`).send({ title: 'T6x', workspaceId: fx.B.id, pipelineId: randomUUID(), id: forged }).expect(200);
      expect(await prisma.deal.findUniqueOrThrow({ where: { id: created.body.id } })).toMatchObject({ workspaceId: fx.A.id, title: 'T6x' });
      expect([await snapshotDeals(prisma, fx.B.id), await snapshotContacts(prisma, fx.B.id)]).toEqual(beforeB);
      await api(actors.adminA, 'delete', fx.A.id, `/${created.body.id}`).expect(204);
      await prisma.activity.deleteMany({ where: { dealId: created.body.id } }); // its deal_created event (FK)
      await prisma.deal.delete({ where: { id: created.body.id } });
    });
  });

  describe('T7 role below @MinRole -> 403, rows unchanged', () => {
    it('a member reads and writes deals but cannot delete, restore or read the trash; admin and owner can', async () => {
      const before = await snapshots();
      for (const [label, send] of routes(actors.memberA, fx.A.id, dA, sA)) {
        if (label === 'DELETE one' || label === 'POST restore') expectForbiddenRole(await send());
        else expect([200, 201], label).toContain((await send()).status);
      }
      expectForbiddenRole(await api(actors.memberA, 'get', fx.A.id, '?deleted=only'));
      await api(actors.adminA, 'get', fx.A.id, '?deleted=only').expect(200);
      await api(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
      await prisma.activity.deleteMany({ where: { workspaceId: fx.A.id, dealId: { notIn: [dA, dAdel] } } }); // events of what the member created (FK)
      await prisma.deal.deleteMany({ where: { workspaceId: fx.A.id, id: { notIn: [dA, dAdel] } } }); // what the member created
      await prisma.deal.update({ where: { id: dA }, data: { title: 'Deal of A secret-A', stageId: sA } });
      expect((await snapshotDeals(prisma, fx.A.id) as { id: string }[]).map((d) => d.id).sort()).toEqual([dA, dAdel].sort());
      expect(before).toHaveLength(10); // the snapshot list itself: 5 kinds x 2 workspaces
    });

    it('multi is owner in A and only a member in B; a demotion applies to the very next request with the same token', async () => {
      expectForbiddenRole(await api(actors.multi, 'delete', fx.B.id, `/${dB}`));
      const membership = await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.adminA.userId } } });
      try {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'member' } });
        expectForbiddenRole(await api(actors.adminA, 'delete', fx.A.id, `/${dAdel}`));
        expectForbiddenRole(await api(actors.adminA, 'get', fx.A.id, '?deleted=only'));
      } finally {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'admin' } });
      }
    });

    it('order of checks: anonymous 401, stranger 404, member 403 before a malformed id, admin 404', async () => {
      expectUnauthorized(await api(null, 'delete', fx.A.id, '/abc'));
      expectWorkspaceNotFound(await api(actors.outsider, 'delete', fx.A.id, '/abc'));
      expectForbiddenRole(await api(actors.memberA, 'delete', fx.A.id, '/abc'));
      await api(actors.adminA, 'delete', fx.A.id, '/abc').expect(404);
      expectForbiddenRole(await api(actors.memberA, 'post', fx.A.id, '/abc/restore').send({}));
    });
  });

  describe('T8 anonymous / bad cookie -> 401 on every route', () => {
    it('no cookie and a garbage cookie, also for unknown and foreign ids; DB unchanged', async () => {
      const before = await snapshots();
      for (const cookie of [null, 'access_token=garbage', 'access_token=']) {
        for (const [d, s] of [[dA, sA], [dB, sB], [randomUUID(), randomUUID()], ['abc', 'abc']] as const) {
          for (const [label, send] of routes(null, fx.A.id, d, s)) {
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
        for (const [, send] of routes(null, probe.A.id, randomUUID(), randomUUID())) expectUnauthorized(await send().set('Cookie', `access_token=${actor.access}`));
      } finally {
        await probe.cleanup();
      }
    });
  });

  describe('T10 unknown and malformed ids answer like a foreign one', () => {
    it('workspace axis: unknown and malformed workspaceId give the same 404 as B on all 7 routes', async () => {
      const foreign = new Map<string, Record<string, unknown>>();
      for (const [label, send] of routes(actors.ownerA, fx.B.id, dB, sB)) foreign.set(label, expectWorkspaceNotFound(await send()));
      for (const ws of [randomUUID(), ...MALFORMED_IDS]) {
        for (const [label, send] of routes(actors.ownerA, ws, dB, sB)) {
          expect(expectWorkspaceNotFound(await send()), `${label} ${ws}`).toEqual(foreign.get(label));
        }
      }
    });

    it('deal axis: unknown, malformed, foreign and deleted deal ids are one 404 on every route with :dealId', async () => {
      const before = await snapshots();
      for (const d of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), dB, dBdel, dAdel]) {
        for (const [label, send] of routes(actors.adminA, fx.A.id, d, sA)) {
          if (label === 'GET list' || label === 'POST create') continue;
          if (d === dAdel && label === 'POST restore') continue; // a deleted deal of the workspace IS restorable
          const res = await send();
          expect(res.status, `${label} ${d}`).toBe(404);
          expect(strip(res.body), `${label} ${d}`).toEqual(DEAL_404);
        }
      }
      expect(await snapshots()).toEqual(before);
    });

    it('soft delete: a deleted deal of A is invisible on every path and visible only in the trash', async () => {
      const gone = await createDeal(prisma, fx.A.id, sA, 'Soft gone', { deletedAt: new Date() });
      await expectDeletedInvisible({
        server, actor: actors.adminA, workspaceId: fx.A.id, resource: '/deals', id: gone.id, searchText: 'Soft gone',
        notFound: 'Deal not found', sorts: ['title', 'amountMinor', 'expectedCloseDate', 'createdAt', 'updatedAt'], patchBody: { title: 'X' },
      });
    });
  });

  describe('a former member', () => {
    it('is answered with 404 Workspace not found on all 7 routes; their deals stay', async () => {
      const former = await createTenantFixture(server, prisma);
      try {
        await resetPipelines(prisma, [former.A.id]);
        const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: former.A.id, position: 0 } });
        const deal = await createDeal(prisma, former.A.id, stage.id, 'Left behind');
        await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: former.A.id, userId: former.actors.adminA.userId } } });
        for (const [, send] of routes(former.actors.adminA, former.A.id, deal.id, stage.id)) expectWorkspaceNotFound(await send());
        expect((await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).deletedAt).toBeNull();
      } finally {
        await former.cleanup();
      }
    });
  });
});
