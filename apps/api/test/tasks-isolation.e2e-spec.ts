import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { createTask, invariantIT, snapshotTasks } from './support/tasks.js';
import {
  MALFORMED_IDS,
  addMember,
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
import { snapshotDeals } from './support/deals.js';

type Method = 'get' | 'post' | 'patch' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const TASK_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Task not found' };
const nf = (what: string) => ({ statusCode: 404, error: 'NOT_FOUND', message: `${what} not found` });

/** The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for the 6 routes of tasks, with T5 for contact, company, deal and assignee (ADR 0007). */
describe('tasks tenant isolation (ADR 0004, ADR 0007, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  // A: tA active task (with cA/coA/dlA and the assignee memberA), tAdel deleted; B: tB active (cB/coB/dlB, assignee ownerB), tBdel deleted
  let tA: string;
  let tAdel: string;
  let tB: string;
  let tBdel: string;
  let cA: string;
  let coA: string;
  let dlA: string;
  let cB: string;
  let coB: string;
  let dlB: string;
  let onlyB: { userId: string; email: string }; // a member of B and of NO other workspace

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const first = async (ws: string) => (await prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, position: 0 } })).id;
    cA = (await prisma.contact.create({ data: { workspaceId: fx.A.id, firstName: 'ContactA' } })).id;
    coA = (await prisma.company.create({ data: { workspaceId: fx.A.id, name: 'CompanyA' } })).id;
    dlA = (await createDeal(prisma, fx.A.id, await first(fx.A.id), 'DealA')).id;
    cB = (await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'ContactB' } })).id;
    coB = (await prisma.company.create({ data: { workspaceId: fx.B.id, name: 'CompanyB' } })).id;
    dlB = (await createDeal(prisma, fx.B.id, await first(fx.B.id), 'DealB')).id;
    onlyB = await addMember(prisma, fx.B.id, 'member');
    tA = (await createTask(prisma, fx.A.id, 'Task of A secret-A', { contactId: cA, companyId: coA, dealId: dlA, assigneeId: actors.memberA.userId })).id;
    tAdel = (await createTask(prisma, fx.A.id, 'Deleted of A', { deletedAt: new Date() })).id;
    tB = (await createTask(prisma, fx.B.id, 'Task of B secret-B', { contactId: cB, companyId: coB, dealId: dlB, assigneeId: onlyB.userId })).id;
    tBdel = (await createTask(prisma, fx.B.id, 'Deleted of B', { deletedAt: new Date() })).id;
  });
  afterAll(async () => {
    try {
      // every task is of the workspace of its contact, company, deal and assignee (composite FKs) and I-T holds
      const cross = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id LEFT JOIN companies o ON o.id = t.company_id
          LEFT JOIN deals d ON d.id = t.deal_id
        WHERE c.workspace_id <> t.workspace_id OR o.workspace_id <> t.workspace_id OR d.workspace_id <> t.workspace_id`;
      expect(Number(cross[0]!.n)).toBe(0);
      expect(await invariantIT(prisma)).toEqual([]);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });

  const api = (actor: Actor | null, method: Method, ws: string, path = '') => workspaceRequest(server, actor, method, ws, `/tasks${path}`);

  /** The 6 routes: `[label, request]`. */
  const routes = (actor: Actor | null, ws: string, t: string) =>
    [
      ['GET list', () => api(actor, 'get', ws)],
      ['POST create', () => api(actor, 'post', ws).send({ title: 'T' })],
      ['GET one', () => api(actor, 'get', ws, `/${t}`)],
      ['PATCH one', () => api(actor, 'patch', ws, `/${t}`).send({ title: 'T' })],
      ['DELETE one', () => api(actor, 'delete', ws, `/${t}`)],
      ['POST restore', () => api(actor, 'post', ws, `/${t}/restore`)],
    ] as const;

  const snapshots = async () => [
    await snapshotTasks(prisma, fx.A.id), await snapshotTasks(prisma, fx.B.id),
    await snapshotContacts(prisma, fx.A.id), await snapshotContacts(prisma, fx.B.id),
    await snapshotCompanies(prisma, fx.A.id), await snapshotCompanies(prisma, fx.B.id),
    await snapshotDeals(prisma, fx.A.id), await snapshotDeals(prisma, fx.B.id),
    await snapshotMemberships(prisma, fx.A.id), await snapshotMemberships(prisma, fx.B.id),
  ];

  describe('T1 GET of another workspace -> 404, no data of B', () => {
    it('outsider on A, ownerA on B, and the task of B through A are 404 without a trace of B', async () => {
      const outsider = expectWorkspaceNotFound(await api(actors.outsider, 'get', fx.A.id, `/${tA}`));
      expect(expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id, `/${tB}`))).toEqual(outsider);
      for (const id of [tB, tBdel]) {
        const res = await api(actors.ownerA, 'get', fx.A.id, `/${id}`).expect(404);
        expect(strip(res.body)).toEqual(TASK_404);
        const text = JSON.stringify(strip(res.body));
        for (const leak of [tB, 'secret-B', 'ContactB', 'CompanyB', 'DealB', onlyB.email, onlyB.userId]) expect(text).not.toContain(leak);
      }
    });
  });

  describe('T2 PATCH of another workspace -> 404, rows unchanged', () => {
    it('through A and through B, with valid bodies; also with references of A and B', async () => {
      const before = await snapshots();
      for (const id of [tB, tBdel]) {
        expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ title: 'Hacked' }).expect(404)).body)).toEqual(TASK_404);
        expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ status: 'done', contactId: cA }).expect(404)).body)).toEqual(TASK_404);
        expect(strip((await api(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ contactId: cB, assigneeId: onlyB.userId }).expect(404)).body)).toEqual(TASK_404);
      }
      expectWorkspaceNotFound(await api(actors.ownerA, 'patch', fx.B.id, `/${tB}`).send({ title: 'Hacked' }));
      expectWorkspaceNotFound(await api(actors.outsider, 'patch', fx.A.id, `/${tA}`).send({ title: 'Hacked' }));
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T3 DELETE and restore of another workspace -> 404, rows unchanged', () => {
    it('through A and through B', async () => {
      const before = await snapshots();
      expect(strip((await api(actors.ownerA, 'delete', fx.A.id, `/${tB}`).expect(404)).body)).toEqual(TASK_404);
      expect(strip((await api(actors.ownerA, 'post', fx.A.id, `/${tBdel}/restore`).expect(404)).body)).toEqual(TASK_404);
      expectWorkspaceNotFound(await api(actors.ownerA, 'delete', fx.B.id, `/${tB}`));
      expectWorkspaceNotFound(await api(actors.ownerA, 'post', fx.B.id, `/${tBdel}/restore`));
      expect(await snapshots()).toEqual(before);
      expect((await prisma.task.findFirstOrThrow({ where: { id: tB } })).deletedAt).toBeNull();
      expect((await prisma.task.findFirstOrThrow({ where: { id: tBdel } })).deletedAt).not.toBeNull();
    });
  });

  describe('T4 lists and filters never contain another workspace', () => {
    it('A sees only its own tasks in the list, the trash and under every filter with ids of B (empty pages)', async () => {
      for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
        const res = await api(actors[actor], 'get', fx.A.id).expect(200);
        expect(res.body.items.map((t: { id: string }) => t.id)).toEqual([tA]);
        expect(res.body.total).toBe(1);
        for (const leak of [tB, 'secret-B', 'ContactB', 'CompanyB', 'DealB', onlyB.email]) expect(JSON.stringify(res.body)).not.toContain(leak);
      }
      const trash = await api(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
      expect(trash.body.items.map((t: { id: string }) => t.id)).toEqual([tAdel]);
      for (const q of [`contactId=${cB}`, `companyId=${coB}`, `dealId=${dlB}`, `assigneeId=${onlyB.userId}`]) {
        for (const deleted of ['exclude', 'only']) {
          const res = await api(actors.ownerA, 'get', fx.A.id, `?${q}&deleted=${deleted}`).expect(200);
          expect(res.body, q).toMatchObject({ items: [], total: 0 });
        }
      }
      expect((await api(actors.ownerA, 'get', fx.A.id, '?q=secret-B').expect(200)).body.total).toBe(0);
      expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id));
    });
  });

  describe('T5 a contact, company, deal or assignee of another workspace in the body', () => {
    it('create with the target of B is a 404 of that target (the same as an unknown id); nothing is created', async () => {
      const before = await snapshots();
      for (const actor of ['memberA', 'multi'] as const) {
        const send = (b: Record<string, unknown>) => api(actors[actor], 'post', fx.A.id).send({ title: 'T5', ...b });
        expect(strip((await send({ contactId: cB }).expect(404)).body)).toEqual(nf('Contact'));
        expect(strip((await send({ companyId: coB }).expect(404)).body)).toEqual(nf('Company'));
        expect(strip((await send({ dealId: dlB }).expect(404)).body)).toEqual(nf('Deal'));
        expect(strip((await send({ assigneeId: onlyB.userId }).expect(404)).body)).toEqual(nf('Assignee'));
        expect(strip((await send({ assigneeId: randomUUID() }).expect(404)).body)).toEqual(nf('Assignee'));
        expect(strip((await send({ contactId: randomUUID() }).expect(404)).body)).toEqual(nf('Contact'));
      }
      expect(await snapshots()).toEqual(before);
    });

    it('PATCH with the target of B is a 404 of that target; the task is unchanged', async () => {
      const before = await snapshots();
      for (const actor of ['memberA', 'multi'] as const) {
        const send = (b: Record<string, unknown>) => api(actors[actor], 'patch', fx.A.id, `/${tA}`).send(b);
        expect(strip((await send({ contactId: cB }).expect(404)).body)).toEqual(nf('Contact'));
        expect(strip((await send({ companyId: coB }).expect(404)).body)).toEqual(nf('Company'));
        expect(strip((await send({ dealId: dlB }).expect(404)).body)).toEqual(nf('Deal'));
        expect(strip((await send({ assigneeId: onlyB.userId }).expect(404)).body)).toEqual(nf('Assignee'));
      }
      expect(await snapshots()).toEqual(before);
    });

    it('a user who is a member of BOTH workspaces may be the assignee in A (they are a member of A); their membership in B changes nothing', async () => {
      const multi = actors.multi.userId; // owner of A, member of B
      const created = await api(actors.memberA, 'post', fx.A.id).send({ title: 'Multi', assigneeId: multi }).expect(201);
      expect(created.body).toMatchObject({ assigneeId: multi, assignee: { userId: multi, email: actors.multi.email } });
      const patched = await api(actors.memberA, 'patch', fx.A.id, `/${tA}`).send({ assigneeId: multi }).expect(200);
      expect(patched.body.assigneeId).toBe(multi);
      await prisma.task.update({ where: { id: tA }, data: { assigneeId: actors.memberA.userId, title: 'Task of A secret-A' } });
      await prisma.task.deleteMany({ where: { id: created.body.id } });
      // the same user is NOT assignable through B's membership into A's data: B's tasks use B's membership row
      const inB = await api(actors.multi, 'post', fx.B.id).send({ title: 'In B', assigneeId: actors.multi.userId }).expect(201);
      expect((await prisma.task.findFirstOrThrow({ where: { id: inB.body.id } })).workspaceId).toBe(fx.B.id);
      await prisma.task.deleteMany({ where: { id: inB.body.id } });
    });

    it('the database refuses a task that links the other workspace (composite FKs), also written directly', async () => {
      const base = { workspaceId: fx.A.id, title: 'Raw' };
      for (const extra of [{ contactId: cB }, { companyId: coB }, { dealId: dlB }, { assigneeId: onlyB.userId }]) {
        await expect(prisma.task.create({ data: { ...base, ...extra } })).rejects.toMatchObject({ code: 'P2003' });
      }
    });
  });

  describe('T6 workspaceId / ids / state in body, query or header are ignored', () => {
    it('create and patch land in A; B is untouched', async () => {
      const beforeB = [await snapshotTasks(prisma, fx.B.id), await snapshotContacts(prisma, fx.B.id)];
      const forged = randomUUID();
      const created = await api(actors.adminA, 'post', fx.A.id, `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ title: 'T6', id: forged, workspaceId: fx.B.id, status: 'done', completedAt: '2000-01-01T00:00:00Z', deletedAt: '2000-01-01T00:00:00Z' })
        .expect(201);
      expect(created.body.id).not.toBe(forged);
      expect(created.body).toMatchObject({ status: 'open', completedAt: null, deletedAt: null });
      expect((await prisma.task.findFirstOrThrow({ where: { id: created.body.id } })).workspaceId).toBe(fx.A.id);
      await api(actors.adminA, 'patch', fx.A.id, `/${created.body.id}`).send({ title: 'T6x', workspaceId: fx.B.id, id: forged, completedAt: '2000-01-01T00:00:00Z' }).expect(200);
      expect(await prisma.task.findFirstOrThrow({ where: { id: created.body.id } })).toMatchObject({ workspaceId: fx.A.id, title: 'T6x', completedAt: null });
      expect([await snapshotTasks(prisma, fx.B.id), await snapshotContacts(prisma, fx.B.id)]).toEqual(beforeB);
      await prisma.task.deleteMany({ where: { id: created.body.id } });
    });
  });

  describe('T7 role below @MinRole -> 403, rows unchanged', () => {
    it('a member reads and writes tasks but cannot delete, restore or read the trash; admin and owner can', async () => {
      const before = await snapshotTasks(prisma, fx.A.id);
      for (const [label, send] of routes(actors.memberA, fx.A.id, tA)) {
        if (label === 'DELETE one' || label === 'POST restore') expectForbiddenRole(await send());
        else expect([200, 201], label).toContain((await send()).status);
      }
      expectForbiddenRole(await api(actors.memberA, 'get', fx.A.id, '?deleted=only'));
      await api(actors.adminA, 'get', fx.A.id, '?deleted=only').expect(200);
      await api(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
      expect((await prisma.task.findFirstOrThrow({ where: { id: tA } })).deletedAt).toBeNull();
      expect((await prisma.task.findFirstOrThrow({ where: { id: tAdel } })).deletedAt).not.toBeNull();
      await prisma.task.deleteMany({ where: { workspaceId: fx.A.id, id: { notIn: [tA, tAdel] } } }); // what the member created
      await prisma.task.update({ where: { id: tA }, data: { title: 'Task of A secret-A' } });
      expect(await snapshotTasks(prisma, fx.A.id)).toHaveLength((before as unknown[]).length);
      // admin and owner delete and restore
      for (const actor of ['adminA', 'ownerA'] as const) {
        const t = await createTask(prisma, fx.A.id, 'to delete');
        await api(actors[actor], 'delete', fx.A.id, `/${t.id}`).expect(204);
        await api(actors[actor], 'post', fx.A.id, `/${t.id}/restore`).expect(200);
        await prisma.task.deleteMany({ where: { id: t.id } });
      }
    });

    it('a demotion applies to the very next request with the same token; multi is only a member in B', async () => {
      expectForbiddenRole(await api(actors.multi, 'delete', fx.B.id, `/${tB}`));
      const membership = await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.adminA.userId } } });
      try {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'member' } });
        expectForbiddenRole(await api(actors.adminA, 'delete', fx.A.id, `/${tAdel}`));
        expectForbiddenRole(await api(actors.adminA, 'post', fx.A.id, `/${tAdel}/restore`));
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
        for (const id of [tA, tB, randomUUID(), 'abc']) {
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
    it('workspace axis: unknown and malformed workspaceId give the same 404 as B on all 6 routes', async () => {
      const foreign = new Map<string, Record<string, unknown>>();
      for (const [label, send] of routes(actors.ownerA, fx.B.id, tB)) foreign.set(label, expectWorkspaceNotFound(await send()));
      for (const ws of [randomUUID(), ...MALFORMED_IDS]) {
        for (const [label, send] of routes(actors.ownerA, ws, tB)) {
          expect(expectWorkspaceNotFound(await send()), `${label} ${ws}`).toEqual(foreign.get(label));
        }
      }
    });

    it('task axis: unknown, malformed, foreign and deleted task ids are one 404 on every route with :taskId', async () => {
      const before = await snapshots();
      for (const t of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), tB, tBdel, tAdel]) {
        for (const [label, send] of routes(actors.adminA, fx.A.id, t)) {
          if (label === 'GET list' || label === 'POST create') continue;
          if (t === tAdel && (label === 'POST restore')) continue; // a deleted task of the workspace IS restorable
          const res = await send();
          expect(res.status, `${label} ${t}`).toBe(404);
          expect(strip(res.body), `${label} ${t}`).toEqual(TASK_404);
        }
      }
      expect(await snapshots()).toEqual(before);
    });

    it('soft delete: a deleted task of A is invisible on every path and visible only in the trash', async () => {
      await expectDeletedInvisible({
        server, actor: actors.adminA, workspaceId: fx.A.id, resource: '/tasks', id: tAdel, searchText: 'Deleted of A',
        notFound: 'Task not found', sorts: ['dueAt', 'createdAt', 'updatedAt', 'title'], patchBody: { title: 'X' },
      });
    });
  });

  describe('a former member', () => {
    it('is answered with 404 Workspace not found on all 6 routes; their tasks stay', async () => {
      const former = await createTenantFixture(server, prisma);
      try {
        const task = await createTask(prisma, former.A.id, 'Left behind');
        await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: former.A.id, userId: former.actors.adminA.userId } } });
        for (const [, send] of routes(former.actors.adminA, former.A.id, task.id)) expectWorkspaceNotFound(await send());
        expect((await prisma.task.findFirstOrThrow({ where: { id: task.id } })).deletedAt).toBeNull();
      } finally {
        await former.cleanup();
      }
    });
  });
});
