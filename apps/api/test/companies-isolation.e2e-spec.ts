import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  snapshotCompanies,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

type Method = 'get' | 'post' | 'patch' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, ...rest } = body;
  return rest;
};

/**
 * The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for companies (CRM-007).
 * T5 on the company side: a contact cannot reference a foreign company (the contact-side tests are in contacts-isolation).
 */
describe('companies tenant isolation (ADR 0004, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let cA: string;
  let cB: string;
  let cBdel: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    // cA is created through the API (ownerA), cB through the API (ownerB), cBdel straight in the database
    cA = ((await call(actors.ownerA, 'post', fx.A.id).send({ name: 'Shared name', industry: 'Same' }).expect(201)).body as { id: string }).id;
    cB = ((await call(actors.ownerB, 'post', fx.B.id).send({ name: 'Shared name', industry: 'Same' }).expect(201)).body as { id: string }).id;
    cBdel = (await prisma.company.create({ data: { workspaceId: fx.B.id, name: 'Shared name deleted', industry: 'Same', deletedAt: new Date() } })).id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  const call = (actor: Actor | null, method: Method, ws: string, path = '') =>
    workspaceRequest(server, actor, method, ws, `/companies${path}`);

  /** A fresh active company in A (mutating tests never touch the shared cA). */
  const freshA = async () =>
    ((await call(actors.ownerA, 'post', fx.A.id).send({ name: `fresh ${randomUUID()}` }).expect(201)).body as { id: string }).id;

  /** The six routes as [label, builder]; `ids` picks the company id, `ws` the workspace selector. */
  const routes = (actor: Actor | null, ws: string, id: string) =>
    [
      ['GET list', () => call(actor, 'get', ws)],
      ['POST create', () => call(actor, 'post', ws).send({ name: 'T' })],
      ['GET one', () => call(actor, 'get', ws, `/${id}`)],
      ['PATCH one', () => call(actor, 'patch', ws, `/${id}`).send({ name: 'T' })],
      ['DELETE one', () => call(actor, 'delete', ws, `/${id}`)],
      ['POST restore', () => call(actor, 'post', ws, `/${id}/restore`)],
    ] as const;

  const snapshots = async () => [await snapshotCompanies(prisma, fx.A.id), await snapshotCompanies(prisma, fx.B.id)];

  describe('T1 GET of another workspace → 404, no data of B', () => {
    it('AC7.1 outsider on A, ownerA on B (workspace axis) and ownerA on cB under A (company axis)', async () => {
      const outsider = expectWorkspaceNotFound(await call(actors.outsider, 'get', fx.A.id, `/${cA}`));
      const wsAxis = expectWorkspaceNotFound(await call(actors.ownerA, 'get', fx.B.id, `/${cB}`));
      expect(wsAxis).toEqual(outsider);
      const res = await call(actors.ownerA, 'get', fx.A.id, `/${cB}`).expect(404);
      expect(strip(res.body)).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' });
      // `path` echoes the requested URL by design; everything else must carry nothing of B
      const text = JSON.stringify(strip(res.body));
      expect(text).not.toContain('Shared name');
      expect(text).not.toContain(cB);
    });
  });

  describe('T2 PATCH of another workspace → 404, rows unchanged', () => {
    it('AC7.2 three ways, valid body; snapshots of A and B are identical afterwards', async () => {
      const before = await snapshots();
      expect(strip((await call(actors.ownerA, 'patch', fx.A.id, `/${cB}`).send({ name: 'Hacked' }).expect(404)).body).message).toBe('Company not found');
      expectWorkspaceNotFound(await call(actors.ownerA, 'patch', fx.B.id, `/${cB}`).send({ name: 'Hacked' }));
      expectWorkspaceNotFound(await call(actors.outsider, 'patch', fx.A.id, `/${cA}`).send({ name: 'Hacked' }));
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T3 DELETE and restore of another workspace → 404, rows unchanged', () => {
    it('AC7.3 delete cB, delete cB in B, restore cBdel in A and in B', async () => {
      const before = await snapshots();
      await call(actors.ownerA, 'delete', fx.A.id, `/${cB}`).expect(404);
      expectWorkspaceNotFound(await call(actors.ownerA, 'delete', fx.B.id, `/${cB}`));
      expect(strip((await call(actors.ownerA, 'post', fx.A.id, `/${cBdel}/restore`).expect(404)).body).message).toBe('Company not found');
      expectWorkspaceNotFound(await call(actors.ownerA, 'post', fx.B.id, `/${cBdel}/restore`));
      expect(await snapshots()).toEqual(before);
      const b = await prisma.company.findUniqueOrThrow({ where: { id: cB } });
      const bd = await prisma.company.findUniqueOrThrow({ where: { id: cBdel } });
      expect([b.deletedAt, bd.deletedAt === null]).toEqual([null, false]);
    });
  });

  describe('T4 list never contains another workspace', () => {
    it('AC7.4 every filter and the trash show only A, total independent of B', async () => {
      const queries = ['', '?q=Shared', '?industry=Same', '?sort=name&limit=100', '?q=shared&industry=same&sort=updatedAt&order=asc'];
      for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
        for (const q of queries) {
          const res = await call(actors[actor], 'get', fx.A.id, q).expect(200);
          const ids = (res.body.items as { id: string }[]).map((i) => i.id);
          expect(ids).not.toContain(cB);
          expect(ids).not.toContain(cBdel);
          expect(res.body.total).toBe(ids.length);
        }
      }
      const trash = await call(actors.ownerA, 'get', fx.A.id, '?deleted=only&limit=100').expect(200);
      expect(trash.body.items.map((i: { id: string }) => i.id)).not.toContain(cBdel);
      expect(trash.body.total).toBe(0);
      // B grows: A's totals do not move
      const extra = await prisma.company.create({ data: { workspaceId: fx.B.id, name: 'Shared name 2', industry: 'Same' } });
      try {
        expect((await call(actors.ownerA, 'get', fx.A.id, '?q=Shared').expect(200)).body.total).toBe(1);
      } finally {
        await prisma.company.delete({ where: { id: extra.id } });
      }
      expectWorkspaceNotFound(await call(actors.ownerA, 'get', fx.B.id));
    });
  });

  describe('T5 reference to a foreign entity', () => {
    it('AC7.5 a contact of A cannot be attached to cB through the contacts API; cB and its contacts do not change', async () => {
      const kB = await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'Linked', companyId: cB } });
      const own = await prisma.contact.create({ data: { workspaceId: fx.A.id, firstName: 'Own' } });
      try {
        const beforeContacts = [await prisma.contact.findMany({ where: { workspaceId: fx.A.id }, orderBy: { id: 'asc' } }), await prisma.contact.findMany({ where: { workspaceId: fx.B.id }, orderBy: { id: 'asc' } })];
        const beforeCompanies = await snapshots();
        const post = await workspaceRequest(server, actors.ownerA, 'post', fx.A.id, '/contacts').send({ firstName: 'T5', companyId: cB }).expect(404);
        const patch = await workspaceRequest(server, actors.ownerA, 'patch', fx.A.id, `/contacts/${own.id}`).send({ companyId: cB }).expect(404);
        for (const res of [post, patch]) expect(strip(res.body)).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' });
        expect([await prisma.contact.findMany({ where: { workspaceId: fx.A.id }, orderBy: { id: 'asc' } }), await prisma.contact.findMany({ where: { workspaceId: fx.B.id }, orderBy: { id: 'asc' } })]).toEqual(beforeContacts);
        expect(await snapshots()).toEqual(beforeCompanies);
      } finally {
        await prisma.contact.deleteMany({ where: { id: { in: [kB.id, own.id] } } });
      }
    });
  });

  describe('T6 workspaceId / role / id / deletedAt in body, query or header are ignored', () => {
    it('AC1.18 AC1.19 create lands in A whatever the body, query and header say', async () => {
      const beforeB = await snapshotCompanies(prisma, fx.B.id);
      const forged = randomUUID();
      const res = await call(actors.memberA, 'post', fx.A.id, `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ name: 'T6', id: forged, workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', role: 'owner', foo: 1 })
        .expect(201);
      expect(res.body.id).not.toBe(forged);
      expect(res.body.deletedAt).toBeNull();
      expect(res.body).not.toHaveProperty('foo');
      expect(res.body).not.toHaveProperty('workspaceId');
      expect(Date.parse(res.body.createdAt)).toBeGreaterThan(Date.parse('2001-01-01'));
      const row = await prisma.company.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row.workspaceId).toBe(fx.A.id);
      expect(await snapshotCompanies(prisma, fx.B.id)).toEqual(beforeB);
      expect((await call(actors.memberA, 'get', fx.A.id, '?q=T6').expect(200)).body.items.map((i: { id: string }) => i.id)).toContain(res.body.id);
    });

    it('AC3.9 AC7.6 patch keeps workspace, id and deletedAt; a role in body or query does not lift a member to admin', async () => {
      const id = await freshA();
      const res = await call(actors.memberA, 'patch', fx.A.id, `/${id}?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ name: 'P', workspaceId: fx.B.id, id: randomUUID(), deletedAt: '2000-01-01T00:00:00Z' })
        .expect(200);
      expect(res.body).toMatchObject({ id, name: 'P', deletedAt: null });
      const row = await prisma.company.findUniqueOrThrow({ where: { id } });
      expect([row.workspaceId, row.deletedAt]).toEqual([fx.A.id, null]);
      const before = await snapshotCompanies(prisma, fx.A.id);
      for (const attempt of [
        call(actors.memberA, 'delete', fx.A.id, `/${id}?role=admin`),
        call(actors.memberA, 'delete', fx.A.id, `/${id}`).set('x-role', 'owner'),
        call(actors.memberA, 'post', fx.A.id, `/${id}/restore`).send({ role: 'owner' }),
      ]) expectForbiddenRole(await attempt);
      expect(await snapshotCompanies(prisma, fx.A.id)).toEqual(before);
    });

    it('AC6.10 AC4.21 restore body and list query keys are ignored', async () => {
      const id = await freshA();
      await prisma.company.update({ where: { id }, data: { deletedAt: new Date() } });
      const res = await call(actors.adminA, 'post', fx.A.id, `/${id}/restore`).send({ name: 'Hack', workspaceId: fx.B.id, deletedAt: null }).expect(200);
      expect(res.body.name).not.toBe('Hack');
      const list = await call(actors.adminA, 'get', fx.A.id, `?workspaceId=${fx.B.id}&deleted=exclude`).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(cB);
    });
  });

  describe('T7 role below @MinRole → 403, row unchanged; roles are read per request', () => {
    it('AC7.7 a member cannot delete, restore or read the trash; admin and owner can', async () => {
      const id = await freshA();
      const before = await snapshotCompanies(prisma, fx.A.id);
      expectForbiddenRole(await call(actors.memberA, 'delete', fx.A.id, `/${id}`));
      expectForbiddenRole(await call(actors.memberA, 'post', fx.A.id, `/${id}/restore`));
      expectForbiddenRole(await call(actors.memberA, 'get', fx.A.id, '?deleted=only'));
      expect(await snapshotCompanies(prisma, fx.A.id)).toEqual(before);
      await call(actors.memberA, 'get', fx.A.id, `/${id}`).expect(200);
      await call(actors.memberA, 'patch', fx.A.id, `/${id}`).send({ name: 'ok' }).expect(200);
      await call(actors.adminA, 'delete', fx.A.id, `/${id}`).expect(204);
      await call(actors.ownerA, 'post', fx.A.id, `/${id}/restore`).expect(200);
      await call(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
    });

    it('AC7.12 multi is owner in A and only a member in B', async () => {
      const inA = await freshA();
      const inB = ((await call(actors.ownerB, 'post', fx.B.id).send({ name: 'for multi' }).expect(201)).body as { id: string }).id;
      expectForbiddenRole(await call(actors.multi, 'delete', fx.B.id, `/${inB}`));
      expectForbiddenRole(await call(actors.multi, 'get', fx.B.id, '?deleted=only'));
      await call(actors.multi, 'get', fx.B.id, `/${inB}`).expect(200);
      await call(actors.multi, 'delete', fx.A.id, `/${inA}`).expect(204);
    });

    it('AC5.11 a demotion in the database applies to the very next request with the same token', async () => {
      const id = await freshA();
      const membership = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.adminA.userId } },
      });
      try {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'member' } });
        expectForbiddenRole(await call(actors.adminA, 'delete', fx.A.id, `/${id}`));
        expect((await prisma.company.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
      } finally {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'admin' } });
      }
      await call(actors.adminA, 'delete', fx.A.id, `/${id}`).expect(204);
    });

    it('order of checks: anonymous 401, stranger 404, member 403 before a malformed id, admin 404', async () => {
      expectUnauthorized(await call(null, 'delete', fx.A.id, '/abc'));
      expectWorkspaceNotFound(await call(actors.outsider, 'delete', fx.A.id, '/abc'));
      expectForbiddenRole(await call(actors.memberA, 'delete', fx.A.id, '/abc'));
      await call(actors.adminA, 'delete', fx.A.id, '/abc').expect(404);
    });
  });

  describe('T8 anonymous / bad cookie → 401 on every route', () => {
    it('AC7.8 no cookie and a garbage cookie, even for unknown and foreign ids; DB unchanged', async () => {
      const before = await snapshots();
      for (const cookie of [null, 'access_token=garbage', 'access_token=']) {
        for (const id of [cA, cB, randomUUID(), 'abc']) {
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

  describe('T9 revoked session → 401 on every route', () => {
    it('AC7.9 after logout the old access token is rejected everywhere', async () => {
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
    it('AC7.10 workspace axis: unknown and malformed workspaceId give the same 404 as B on all six routes', async () => {
      const foreign = new Map<string, Record<string, unknown>>();
      for (const [label, send] of routes(actors.ownerA, fx.B.id, cB)) foreign.set(label, expectWorkspaceNotFound(await send()));
      for (const ws of [randomUUID(), ...MALFORMED_IDS]) {
        for (const [label, send] of routes(actors.ownerA, ws, cB)) {
          expect(expectWorkspaceNotFound(await send()), `${label} ${ws}`).toEqual(foreign.get(label));
        }
      }
    });

    it('AC7.10 company axis: unknown, malformed, foreign and deleted ids give one 404 for get / patch / delete', async () => {
      const deletedA = await freshA();
      await prisma.company.update({ where: { id: deletedA }, data: { deletedAt: new Date() } });
      const ids = [randomUUID(), ...MALFORMED_IDS.map((i) => encodeURIComponent(i)), cB, cBdel, deletedA];
      const before = await snapshots();
      for (const method of ['get', 'patch', 'delete'] as const) {
        const bodies: Record<string, unknown>[] = [];
        for (const id of ids) {
          const req = call(actors.adminA, method, fx.A.id, `/${id}`);
          const res = await (method === 'patch' ? req.send({ name: 'x' }) : req);
          expect(res.status, `${method} ${id}`).toBe(404);
          bodies.push(strip(res.body));
        }
        for (const b of bodies) expect(b).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' });
      }
      // restore: an unknown / malformed / foreign id and an ACTIVE own company
      for (const id of [randomUUID(), 'abc', cB, cA]) {
        expect(strip((await call(actors.adminA, 'post', fx.A.id, `/${id}/restore`).expect(404)).body)).toEqual({
          statusCode: 404,
          error: 'NOT_FOUND',
          message: 'Company not found',
        });
      }
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('AC7.11 a former member', () => {
    it('is answered with 404 Workspace not found on all six routes; their companies stay', async () => {
      const former = await createTenantFixture(server, prisma);
      try {
        const id = ((await call(former.actors.memberA, 'post', former.A.id).send({ name: 'Left behind' }).expect(201)).body as { id: string }).id;
        await prisma.membership.delete({
          where: { workspaceId_userId: { workspaceId: former.A.id, userId: former.actors.memberA.userId } },
        });
        for (const [, send] of routes(former.actors.memberA, former.A.id, id)) expectWorkspaceNotFound(await send());
        expect((await prisma.company.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
      } finally {
        await former.cleanup();
      }
    });
  });
});
