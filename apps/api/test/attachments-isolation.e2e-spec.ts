import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { filesIn, PDF, PNG, sha256Hex } from './support/attachments.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectUnauthorized,
  expectWorkspaceNotFound,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

type Method = 'get' | 'post' | 'delete';
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const ATT_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Attachment not found' };

/** The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for the 6 routes of attachments, with T5 for contact, company and deal (ADR 0007): the exit check of roadmap §8 - file operations do not cross the workspace boundary. */
describe('attachments tenant isolation (ADR 0004, ADR 0007, CRM-008 AC24, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let root: string;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let aId: string; // active file of A (deal dlA)
  let aDel: string; // deleted file of A
  let bId: string; // active file of B
  let bDel: string; // deleted file of B
  let dlA: string;
  let cB: string;
  let coB: string;
  let dlB: string;

  beforeAll(async () => {
    ({ app, prisma, server, storageRoot: root } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const first = (ws: string) => prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, position: 0 } });
    dlA = (await createDeal(prisma, fx.A.id, (await first(fx.A.id)).id, 'DealA')).id;
    dlB = (await createDeal(prisma, fx.B.id, (await first(fx.B.id)).id, 'DealB')).id;
    cB = (await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'ContactB' } })).id;
    coB = (await prisma.company.create({ data: { workspaceId: fx.B.id, name: 'CompanyB' } })).id;
    const up = async (actor: Actor, ws: string, query: string, bytes: Buffer, name: string) =>
      ((await workspaceRequest(server, actor, 'post', ws, `/attachments?${query}`).attach('file', bytes, name).expect(201)).body as { id: string }).id;
    aId = await up(actors.memberA, fx.A.id, `dealId=${dlA}`, PDF, 'a-file.pdf');
    aDel = await up(actors.memberA, fx.A.id, `dealId=${dlA}`, PNG, 'a-deleted.png');
    bId = await up(actors.ownerB, fx.B.id, `dealId=${dlB}`, PDF, 'secret-B.pdf');
    bDel = await up(actors.ownerB, fx.B.id, `contactId=${cB}`, PNG, 'secret-B-deleted.png');
    await up(actors.ownerB, fx.B.id, `companyId=${coB}`, PNG, 'secret-B-company.png');
    await workspaceRequest(server, actors.memberA, 'delete', fx.A.id, `/attachments/${aDel}`).expect(204);
    await workspaceRequest(server, actors.ownerB, 'delete', fx.B.id, `/attachments/${bDel}`).expect(204);
  });
  afterAll(async () => {
    try {
      // every attachment is of the workspace of its contact, company and deal (composite FKs), and its object lives under its own workspace
      const cross = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM attachments t LEFT JOIN contacts c ON c.id = t.contact_id LEFT JOIN companies o ON o.id = t.company_id
          LEFT JOIN deals d ON d.id = t.deal_id
        WHERE c.workspace_id <> t.workspace_id OR o.workspace_id <> t.workspace_id OR d.workspace_id <> t.workspace_id`;
      expect(Number(cross[0]!.n)).toBe(0);
      const rows = await prisma.attachment.findMany({ select: { id: true, workspaceId: true } });
      expect((await filesIn(root)).sort()).toEqual(rows.map((r) => `ws/${r.workspaceId}/${r.id}`).sort());
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });

  const api = (actor: Actor | null, method: Method, ws: string, path = '') => workspaceRequest(server, actor, method, ws, `/attachments${path}`);
  const upload = (actor: Actor | null, ws: string, query: string) => api(actor, 'post', ws, `?${query}`).attach('file', PDF, 'x.pdf');

  /** The 6 routes: `[label, request]`; `id` is an attachment, `target` a deal query. */
  const routes = (actor: Actor | null, ws: string, id: string, target: string) =>
    [
      ['GET list', () => api(actor, 'get', ws, `?dealId=${target}`)],
      ['POST upload', () => upload(actor, ws, `dealId=${target}`)],
      ['GET one', () => api(actor, 'get', ws, `/${id}`)],
      ['GET content', () => api(actor, 'get', ws, `/${id}/content`)],
      ['DELETE one', () => api(actor, 'delete', ws, `/${id}`)],
      ['POST restore', () => api(actor, 'post', ws, `/${id}/restore`)],
    ] as const;

  const state = async () => ({
    rows: await prisma.attachment.findMany({ orderBy: { id: 'asc' } }),
    files: await filesIn(root),
  });
  const LEAKS = () => [bId, bDel, 'secret-B', 'ContactB', 'CompanyB', 'DealB', actors.ownerB.email, actors.ownerB.userId, `ws/${fx.B.id}`];

  it('T1 a request through another workspace -> 404 Workspace not found (the same body); B targets through A are an empty page without a trace of B', async () => {
    const outsider = expectWorkspaceNotFound(await api(actors.outsider, 'get', fx.A.id, `?dealId=${dlA}`));
    expect(expectWorkspaceNotFound(await api(actors.ownerA, 'get', fx.B.id, `?dealId=${dlB}`))).toEqual(outsider);
    for (const q of [`dealId=${dlB}`, `contactId=${cB}`, `companyId=${coB}`]) {
      const res = await api(actors.ownerA, 'get', fx.A.id, `?${q}`).expect(200);
      expect(res.body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    }
    const trash = await api(actors.ownerA, 'get', fx.A.id, `?contactId=${cB}&deleted=only`).expect(200);
    expect(trash.body.total).toBe(0);
  });

  it("T2-T4 the file of B through A: GET, content, DELETE, restore -> 404 Attachment not found, nothing changes (rows and bytes), nothing of B in the response", async () => {
    const before = await state();
    for (const id of [bId, bDel]) {
      for (const actor of [actors.ownerA, actors.multi]) {
        for (const [label, send] of routes(actor, fx.A.id, id, dlB).filter(([l]) => !l.startsWith('GET list') && !l.startsWith('POST upload'))) {
          const res = await send();
          expect(res.status, `${actor.name} ${label} ${id}`).toBe(404);
          expect(strip(res.body), `${actor.name} ${label}`).toEqual(ATT_404);
          for (const leak of LEAKS()) expect(JSON.stringify(strip(res.body))).not.toContain(leak);
        }
      }
    }
    expect(await state()).toEqual(before);
  });

  it('T5 upload to A with a contact, company or deal of B -> 404 `<Kind> not found`, no row and NO bytes (also for the member of both)', async () => {
    const before = await state();
    for (const actor of [actors.ownerA, actors.multi]) {
      for (const [q, message] of [[`contactId=${cB}`, 'Contact not found'], [`companyId=${coB}`, 'Company not found'], [`dealId=${dlB}`, 'Deal not found']] as const) {
        const res = await upload(actor, fx.A.id, q).expect(404);
        expect(res.body).toMatchObject({ statusCode: 404, message });
      }
    }
    expect(await state()).toEqual(before);
  });

  it('T6 B\'s own routes work for B (positive control): the file downloads with the right bytes, and A\'s file is not reachable through B', async () => {
    const res = await api(actors.ownerB, 'get', fx.B.id, `/${bId}`).expect(200);
    expect(res.body).toMatchObject({ id: bId, dealId: dlB, sha256: sha256Hex(PDF) });
    expect(strip((await api(actors.ownerB, 'get', fx.B.id, `/${aId}`).expect(404)).body)).toEqual(ATT_404);
    expect(strip((await api(actors.ownerB, 'get', fx.B.id, `/${aId}/content`).expect(404)).body)).toEqual(ATT_404);
  });

  it('T7 a non-member gets 404 Workspace not found on ALL routes (a big body is not read), nothing changes', async () => {
    const before = await state();
    const bodies = [];
    for (const [label, send] of routes(actors.outsider, fx.A.id, aId, dlA)) {
      const res = await send();
      bodies.push(expectWorkspaceNotFound(res));
      expect(res.status, label).toBe(404);
    }
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    expect(await state()).toEqual(before);
  });

  it('T8 anonymous -> 401 on every route', async () => {
    for (const [, send] of routes(null, fx.A.id, aId, dlA)) expectUnauthorized(await send());
  });

  it('T9 a member cannot use the admin-only routes of A: restore and the trash are 403', async () => {
    await api(actors.memberA, 'post', fx.A.id, `/${aDel}/restore`).expect(403);
    await api(actors.memberA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`).expect(403);
    expect((await api(actors.adminA, 'get', fx.A.id, `?dealId=${dlA}&deleted=only`).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([aDel]);
  });

  it.each(MALFORMED_IDS)('T10 a malformed workspace id %j -> 404 Workspace not found on every route', async (bad) => {
    for (const [label, send] of routes(actors.ownerA, bad, aId, dlA)) {
      const res = await send();
      expect(res.status, label).toBe(404);
    }
  });

  it('a deleted target of A hides its files in A; the restore of the file is refused while the target is deleted', async () => {
    const own = (await prisma.attachment.findFirstOrThrow({ where: { id: aId } })).id;
    await prisma.deal.update({ where: { id: dlA }, data: { deletedAt: new Date() } });
    try {
      await api(actors.ownerA, 'get', fx.A.id, `/${own}`).expect(404);
      await api(actors.ownerA, 'get', fx.A.id, `/${own}/content`).expect(404);
      await api(actors.ownerA, 'delete', fx.A.id, `/${own}`).expect(404);
      await api(actors.ownerA, 'post', fx.A.id, `/${aDel}/restore`).expect(404);
      expect((await api(actors.ownerA, 'get', fx.A.id, `?dealId=${dlA}`).expect(200)).body.total).toBe(0);
    } finally {
      await prisma.deal.update({ where: { id: dlA }, data: { deletedAt: null } });
    }
    await api(actors.ownerA, 'get', fx.A.id, `/${own}`).expect(200);
  });
});
