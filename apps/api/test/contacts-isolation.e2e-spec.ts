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
  snapshotContacts,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

type Method = 'get' | 'post' | 'patch' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const COMPANY_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' };
const CONTACT_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Contact not found' };

/** The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for contacts, with T5 (ADR 0007) for `companyId`. */
describe('contacts tenant isolation (ADR 0004, ADR 0007, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let cA: string;
  let cAdel: string;
  let cB: string;
  let cBdel: string;
  let kA: string;
  let kB: string;
  let kBdel: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    const company = (workspaceId: string, name: string, deleted = false) =>
      prisma.company.create({ data: { workspaceId, name, deletedAt: deleted ? new Date() : null } }).then((c) => c.id);
    cA = await company(fx.A.id, 'Shared company');
    cAdel = await company(fx.A.id, 'Deleted A', true);
    cB = await company(fx.B.id, 'Shared company');
    cBdel = await company(fx.B.id, 'Deleted B', true);
    // kA through the API (ownerA), kB through the API (ownerB) with cB, kBdel in the database
    kA = ((await call(actors.ownerA, 'post', fx.A.id).send({ firstName: 'Shared', lastName: 'Name', email: 'shared@x.test', companyId: cA }).expect(201)).body as { id: string }).id;
    kB = ((await call(actors.ownerB, 'post', fx.B.id).send({ firstName: 'Shared', lastName: 'Name', email: 'shared@x.test', companyId: cB }).expect(201)).body as { id: string }).id;
    kBdel = (await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'Shared', lastName: 'Deleted', email: 'shared-del@x.test', deletedAt: new Date() } })).id;
  });
  afterAll(async () => {
    try {
      // AC8.10 / AC7.6: no contact points to a missing company or to a company of another workspace
      const dangling = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM contacts k LEFT JOIN companies c ON c.id = k.company_id
        WHERE k.company_id IS NOT NULL AND (c.id IS NULL OR c.workspace_id <> k.workspace_id)`;
      expect(Number(dangling[0]!.n)).toBe(0);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });

  const call = (actor: Actor | null, method: Method, ws: string, path = '') =>
    workspaceRequest(server, actor, method, ws, `/contacts${path}`);

  /** A fresh active contact in A (mutating tests never touch the shared kA). */
  const freshA = async (extra: Record<string, unknown> = {}) =>
    ((await call(actors.ownerA, 'post', fx.A.id).send({ firstName: `fresh ${randomUUID()}`, ...extra }).expect(201)).body as { id: string }).id;

  const routes = (actor: Actor | null, ws: string, id: string) =>
    [
      ['GET list', () => call(actor, 'get', ws)],
      ['POST create', () => call(actor, 'post', ws).send({ firstName: 'T' })],
      ['GET one', () => call(actor, 'get', ws, `/${id}`)],
      ['PATCH one', () => call(actor, 'patch', ws, `/${id}`).send({ firstName: 'T' })],
      ['DELETE one', () => call(actor, 'delete', ws, `/${id}`)],
      ['POST restore', () => call(actor, 'post', ws, `/${id}/restore`)],
    ] as const;

  const snapshots = async () => [await snapshotContacts(prisma, fx.A.id), await snapshotContacts(prisma, fx.B.id)];

  describe('T1 GET of another workspace → 404, no data of B', () => {
    it('AC7.1 outsider on A, ownerA on B (workspace axis) and ownerA on kB under A (contact axis)', async () => {
      const outsider = expectWorkspaceNotFound(await call(actors.outsider, 'get', fx.A.id, `/${kA}`));
      const wsAxis = expectWorkspaceNotFound(await call(actors.ownerA, 'get', fx.B.id, `/${kB}`));
      expect(wsAxis).toEqual(outsider);
      const res = await call(actors.ownerA, 'get', fx.A.id, `/${kB}`).expect(404);
      expect(strip(res.body)).toEqual(CONTACT_404);
      const text = JSON.stringify(strip(res.body));
      for (const leak of ['Shared', 'shared@x.test', kB, cB]) expect(text).not.toContain(leak);
    });
  });

  describe('T2 PATCH of another workspace → 404, rows unchanged', () => {
    it('AC7.2 three ways, valid body; snapshots of A and B are identical afterwards', async () => {
      const before = await snapshots();
      expect(strip((await call(actors.ownerA, 'patch', fx.A.id, `/${kB}`).send({ firstName: 'Hacked' }).expect(404)).body)).toEqual(CONTACT_404);
      expectWorkspaceNotFound(await call(actors.ownerA, 'patch', fx.B.id, `/${kB}`).send({ firstName: 'Hacked' }));
      expectWorkspaceNotFound(await call(actors.outsider, 'patch', fx.A.id, `/${kA}`).send({ firstName: 'Hacked' }));
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('T3 DELETE and restore of another workspace → 404, rows unchanged', () => {
    it('AC7.3 delete kB, delete kB in B, restore kBdel in A and in B', async () => {
      const before = await snapshots();
      await call(actors.ownerA, 'delete', fx.A.id, `/${kB}`).expect(404);
      expectWorkspaceNotFound(await call(actors.ownerA, 'delete', fx.B.id, `/${kB}`));
      expect(strip((await call(actors.ownerA, 'post', fx.A.id, `/${kBdel}/restore`).expect(404)).body)).toEqual(CONTACT_404);
      expectWorkspaceNotFound(await call(actors.ownerA, 'post', fx.B.id, `/${kBdel}/restore`));
      expect(await snapshots()).toEqual(before);
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: kB } })).deletedAt).toBeNull();
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: kBdel } })).deletedAt).not.toBeNull();
    });
  });

  describe('T4 list never contains another workspace', () => {
    it('AC7.4 every filter and the trash show only A, total independent of B', async () => {
      const queries = ['', '?q=Shared', '?q=shared%20name', '?email=shared@x.test', `?companyId=${cB}`, `?companyId=${cA}`, '?sort=lastName&limit=100', '?q=shared&sort=email&order=asc'];
      for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
        for (const q of queries) {
          const res = await call(actors[actor], 'get', fx.A.id, q).expect(200);
          const ids = (res.body.items as { id: string }[]).map((i) => i.id);
          expect(ids).not.toContain(kB);
          expect(ids).not.toContain(kBdel);
          expect(res.body.total).toBe(ids.length);
        }
      }
      const trash = await call(actors.ownerA, 'get', fx.A.id, '?deleted=only&limit=100').expect(200);
      expect(trash.body.items.map((i: { id: string }) => i.id)).not.toContain(kBdel);
      expect(trash.body.total).toBe(0);
      const extra = await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'Shared', lastName: 'Name 2' } });
      try {
        expect((await call(actors.ownerA, 'get', fx.A.id, '?q=Shared').expect(200)).body.total).toBe(1);
      } finally {
        await prisma.contact.delete({ where: { id: extra.id } });
      }
      expectWorkspaceNotFound(await call(actors.ownerA, 'get', fx.B.id));
    });
  });

  describe('T5 reference to a foreign entity (companyId, ADR 0007)', () => {
    it('AC7.5 create and PATCH with cB / cBdel / unknown / own deleted: one 404 Company not found, nothing changes', async () => {
      const own = await freshA({ companyId: cA });
      const before = await snapshots();
      const bodies: Record<string, unknown>[] = [];
      for (const companyId of [cB, cBdel, randomUUID(), cAdel]) {
        for (const actor of ['ownerA', 'adminA', 'memberA'] as const) {
          const created = await call(actors[actor], 'post', fx.A.id).send({ firstName: 'T5', companyId }).expect(404);
          const patched = await call(actors[actor], 'patch', fx.A.id, `/${kA}`).send({ companyId }).expect(404);
          const patched2 = await call(actors[actor], 'patch', fx.A.id, `/${own}`).send({ companyId, firstName: 'N' }).expect(404);
          bodies.push(strip(created.body), strip(patched.body), strip(patched2.body));
        }
      }
      for (const b of bodies) expect(b).toEqual(COMPANY_404);
      expect(await snapshots()).toEqual(before);
    });

    it('AC7.6 multi (member of both workspaces) cannot link across workspaces in either direction', async () => {
      const before = await snapshots();
      const toB = await call(actors.multi, 'post', fx.B.id).send({ firstName: 'T5', companyId: cA }).expect(404);
      const toA = await call(actors.multi, 'post', fx.A.id).send({ firstName: 'T5', companyId: cB }).expect(404);
      expect(strip(toB.body)).toEqual(COMPANY_404);
      expect(strip(toA.body)).toEqual(COMPANY_404);
      await call(actors.multi, 'patch', fx.B.id, `/${kB}`).send({ companyId: cA }).expect(404);
      await call(actors.multi, 'patch', fx.A.id, `/${kA}`).send({ companyId: cB }).expect(404);
      expect(await snapshots()).toEqual(before);
    });

    it('a foreign company id in the list filter is just an empty page, not an oracle', async () => {
      for (const id of [cB, cBdel, randomUUID()]) {
        expect((await call(actors.ownerA, 'get', fx.A.id, `?companyId=${id}`).expect(200)).body).toMatchObject({ items: [], total: 0 });
      }
    });

    it('the database refuses a cross-workspace link even past the service (composite FK, AC8.10)', async () => {
      await expect(prisma.contact.create({ data: { workspaceId: fx.A.id, firstName: 'Raw', companyId: cB } })).rejects.toMatchObject({ code: 'P2003' });
    });

    it('AC7.15 deleting cB does not touch A: its contacts and their company are the same', async () => {
      const aBefore = await snapshotContacts(prisma, fx.A.id);
      const viewBefore = (await call(actors.ownerA, 'get', fx.A.id, `/${kA}`).expect(200)).body;
      await prisma.company.update({ where: { id: cB }, data: { deletedAt: new Date() } });
      try {
        expect(await snapshotContacts(prisma, fx.A.id)).toEqual(aBefore);
        expect((await call(actors.ownerA, 'get', fx.A.id, `/${kA}`).expect(200)).body).toEqual(viewBefore);
        expect((await call(actors.ownerB, 'get', fx.B.id, `/${kB}`).expect(200)).body).toMatchObject({ companyId: cB, company: null });
      } finally {
        await prisma.company.update({ where: { id: cB }, data: { deletedAt: null } });
      }
    });

    it('AC7.14 email uniqueness does not cross workspaces: B-only emails are free in A and A-only ones in B', async () => {
      const id = await freshA();
      await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'OnlyB', email: 'only-b@x.test' } });
      await call(actors.ownerA, 'post', fx.A.id).send({ firstName: 'T', email: 'only-b@x.test' }).expect(201);
      await call(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ email: 'only-b@x.test' }).expect(409); // now taken in A itself
      expect((await call(actors.ownerA, 'patch', fx.A.id, `/${id}`).send({ email: 'shared@x.test' }).expect(409)).body.message).toBe('Contact with this email already exists');
      await call(actors.ownerB, 'post', fx.B.id).send({ firstName: 'T', email: 'shared-new@x.test' }).expect(201);
      await call(actors.ownerA, 'post', fx.A.id).send({ firstName: 'T', email: 'shared-new@x.test' }).expect(201);
    });
  });

  describe('T6 workspaceId / role / id / deletedAt in body, query or header are ignored', () => {
    it('AC1.27 AC1.28 create lands in A whatever the body, query and header say', async () => {
      const beforeB = await snapshotContacts(prisma, fx.B.id);
      const forged = randomUUID();
      const res = await call(actors.memberA, 'post', fx.A.id, `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ firstName: 'T6', id: forged, workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', company: { id: cB, name: 'Hack' }, role: 'owner', foo: 1 })
        .expect(201);
      expect(res.body.id).not.toBe(forged);
      expect(res.body).toMatchObject({ deletedAt: null, companyId: null, company: null });
      expect(res.body).not.toHaveProperty('workspaceId');
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: res.body.id } })).workspaceId).toBe(fx.A.id);
      expect(await snapshotContacts(prisma, fx.B.id)).toEqual(beforeB);
    });

    it('AC3.19 AC7.7 patch keeps workspace, id and deletedAt; a role in body or query does not lift a member to admin', async () => {
      const id = await freshA();
      const res = await call(actors.memberA, 'patch', fx.A.id, `/${id}?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ firstName: 'P', workspaceId: fx.B.id, id: randomUUID(), deletedAt: '2000-01-01T00:00:00Z', company: { id: cB } })
        .expect(200);
      expect(res.body).toMatchObject({ id, firstName: 'P', deletedAt: null, companyId: null });
      const row = await prisma.contact.findUniqueOrThrow({ where: { id } });
      expect([row.workspaceId, row.deletedAt]).toEqual([fx.A.id, null]);
      const before = await snapshotContacts(prisma, fx.A.id);
      for (const attempt of [
        call(actors.memberA, 'delete', fx.A.id, `/${id}?role=admin`),
        call(actors.memberA, 'delete', fx.A.id, `/${id}`).set('x-role', 'owner'),
        call(actors.memberA, 'post', fx.A.id, `/${id}/restore`).send({ role: 'owner' }),
      ]) expectForbiddenRole(await attempt);
      expect(await snapshotContacts(prisma, fx.A.id)).toEqual(before);
    });

    it('AC6.15 AC4.24 restore body and list query keys are ignored', async () => {
      const id = await freshA();
      await prisma.contact.update({ where: { id }, data: { deletedAt: new Date() } });
      const res = await call(actors.adminA, 'post', fx.A.id, `/${id}/restore`).send({ firstName: 'Hack', workspaceId: fx.B.id, deletedAt: null, companyId: cB }).expect(200);
      expect(res.body).toMatchObject({ companyId: null, company: null });
      expect(res.body.firstName).not.toBe('Hack');
      const list = await call(actors.adminA, 'get', fx.A.id, `?workspaceId=${fx.B.id}&deleted=exclude`).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(kB);
    });
  });

  describe('T7 role below @MinRole → 403, row unchanged; roles are read per request', () => {
    it('AC7.8 a member cannot delete, restore or read the trash; admin and owner can', async () => {
      const id = await freshA();
      const before = await snapshotContacts(prisma, fx.A.id);
      expectForbiddenRole(await call(actors.memberA, 'delete', fx.A.id, `/${id}`));
      expectForbiddenRole(await call(actors.memberA, 'post', fx.A.id, `/${id}/restore`));
      expectForbiddenRole(await call(actors.memberA, 'get', fx.A.id, '?deleted=only'));
      expect(await snapshotContacts(prisma, fx.A.id)).toEqual(before);
      await call(actors.memberA, 'get', fx.A.id, `/${id}`).expect(200);
      await call(actors.memberA, 'patch', fx.A.id, `/${id}`).send({ firstName: 'ok' }).expect(200);
      await call(actors.adminA, 'delete', fx.A.id, `/${id}`).expect(204);
      await call(actors.ownerA, 'post', fx.A.id, `/${id}/restore`).expect(200);
      await call(actors.ownerA, 'get', fx.A.id, '?deleted=only').expect(200);
    });

    it('AC7.13 multi is owner in A and only a member in B', async () => {
      const inA = await freshA();
      const inB = ((await call(actors.ownerB, 'post', fx.B.id).send({ firstName: 'for multi' }).expect(201)).body as { id: string }).id;
      expectForbiddenRole(await call(actors.multi, 'delete', fx.B.id, `/${inB}`));
      expectForbiddenRole(await call(actors.multi, 'get', fx.B.id, '?deleted=only'));
      await call(actors.multi, 'get', fx.B.id, `/${inB}`).expect(200);
      await call(actors.multi, 'delete', fx.A.id, `/${inA}`).expect(204);
    });

    it('AC5.12 a demotion in the database applies to the very next request with the same token', async () => {
      const id = await freshA();
      const membership = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.adminA.userId } },
      });
      try {
        await prisma.membership.update({ where: { id: membership.id }, data: { role: 'member' } });
        expectForbiddenRole(await call(actors.adminA, 'delete', fx.A.id, `/${id}`));
        expect((await prisma.contact.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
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
    it('AC7.9 AC1.29 no cookie and a garbage cookie, even for unknown and foreign ids; DB unchanged', async () => {
      const before = await snapshots();
      for (const cookie of [null, 'access_token=garbage', 'access_token=']) {
        for (const id of [kA, kB, randomUUID(), 'abc']) {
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
    it('AC7.10 after logout the old access token is rejected everywhere', async () => {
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
    it('AC7.11 workspace axis: unknown and malformed workspaceId give the same 404 as B on all six routes', async () => {
      const foreign = new Map<string, Record<string, unknown>>();
      for (const [label, send] of routes(actors.ownerA, fx.B.id, kB)) foreign.set(label, expectWorkspaceNotFound(await send()));
      for (const ws of [randomUUID(), ...MALFORMED_IDS]) {
        for (const [label, send] of routes(actors.ownerA, ws, kB)) {
          expect(expectWorkspaceNotFound(await send()), `${label} ${ws}`).toEqual(foreign.get(label));
        }
      }
    });

    it('AC7.11 contact axis: unknown, malformed, foreign and deleted ids give one 404 for get / patch / delete / restore', async () => {
      const deletedA = await freshA();
      await prisma.contact.update({ where: { id: deletedA }, data: { deletedAt: new Date() } });
      const ids = [randomUUID(), ...MALFORMED_IDS.map((i) => encodeURIComponent(i)), kB, kBdel, deletedA];
      const before = await snapshots();
      for (const method of ['get', 'patch', 'delete'] as const) {
        for (const id of ids) {
          const req = call(actors.adminA, method, fx.A.id, `/${id}`);
          const res = await (method === 'patch' ? req.send({ firstName: 'x' }) : req);
          expect(res.status, `${method} ${id}`).toBe(404);
          expect(strip(res.body), `${method} ${id}`).toEqual(CONTACT_404);
        }
      }
      for (const id of [randomUUID(), 'abc', kB, kA]) {
        expect(strip((await call(actors.adminA, 'post', fx.A.id, `/${id}/restore`).expect(404)).body)).toEqual(CONTACT_404);
      }
      expect(await snapshots()).toEqual(before);
    });
  });

  describe('AC7.12 a former member', () => {
    it('is answered with 404 Workspace not found on all six routes; their contacts stay', async () => {
      const former = await createTenantFixture(server, prisma);
      try {
        const id = ((await call(former.actors.memberA, 'post', former.A.id).send({ firstName: 'Left behind' }).expect(201)).body as { id: string }).id;
        await prisma.membership.delete({
          where: { workspaceId_userId: { workspaceId: former.A.id, userId: former.actors.memberA.userId } },
        });
        for (const [, send] of routes(former.actors.memberA, former.A.id, id)) expectWorkspaceNotFound(await send());
        expect((await prisma.contact.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
      } finally {
        await former.cleanup();
      }
    });
  });
});
