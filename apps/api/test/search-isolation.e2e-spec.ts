import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectUnauthorized,
  expectWorkspaceNotFound,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

interface Item {
  type: string;
  id: string;
  title: string;
}
type Page = { items: Item[]; total: number };

/** Tenant isolation, trash and write-through of the search (CRM-045 S3; checklist T1-T10 of skill `tenant-isolation`, read-only part). */
describe('search tenant isolation (CRM-045, ADR 0004)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    const seed = async (ws: string, tag: string, deleted?: Date) => {
      const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: ws } });
      const c = await prisma.contact.create({ data: { workspaceId: ws, firstName: 'Sharedword', lastName: tag, deletedAt: deleted ?? null } });
      const co = await prisma.company.create({ data: { workspaceId: ws, name: `Sharedword ${tag}`, deletedAt: deleted ?? null } });
      const d = await createDeal(prisma, ws, stage.id, `Sharedword ${tag}`, { deletedAt: deleted ?? null });
      return { contact: c.id, company: co.id, deal: d.id };
    };
    ids['A'] = JSON.stringify(await seed(fx.A.id, 'alpha'));
    ids['B'] = JSON.stringify(await seed(fx.B.id, 'beta'));
    ids['Adel'] = JSON.stringify(await seed(fx.A.id, 'trashed', new Date()));
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  const A = () => JSON.parse(ids['A']!) as Record<'contact' | 'company' | 'deal', string>;
  const B = () => JSON.parse(ids['B']!) as Record<'contact' | 'company' | 'deal', string>;
  const Adel = () => JSON.parse(ids['Adel']!) as Record<'contact' | 'company' | 'deal', string>;
  const find = (actor: Actor | null, ws: string, qs: string) => workspaceRequest(server, actor, 'get', ws, `/search${qs}`);
  const search = async (actor: Actor, ws: string, q: string) => (await find(actor, ws, `?q=${encodeURIComponent(q)}`).expect(200)).body as Page;

  it('AC3.1 a word present in two workspaces finds only the rows of the requested one, in items and in total', async () => {
    const a = await search(fx.actors.ownerA, fx.A.id, 'sharedword');
    expect(a.items.map((i) => i.id).sort()).toEqual([A().contact, A().company, A().deal].sort());
    expect(a.total).toBe(3);
    const b = await search(fx.actors.ownerB, fx.B.id, 'sharedword');
    expect(b.items.map((i) => i.id).sort()).toEqual([B().contact, B().company, B().deal].sort());
    expect(b.total).toBe(3);
    // the type filter and the offset change nothing about the boundary
    expect((await search(fx.actors.ownerA, fx.A.id, 'beta')).total).toBe(0);
    expect((await search(fx.actors.ownerB, fx.B.id, 'alpha')).total).toBe(0);
  });

  it('AC3.1 T1/T3: a non-member (also of a real workspace) gets the standard workspace 404, with no hint of the data', async () => {
    const res = await find(fx.actors.outsider, fx.A.id, '?q=sharedword');
    expect(JSON.stringify(expectWorkspaceNotFound(res))).not.toMatch(/sharedword|alpha/i);
    expectWorkspaceNotFound(await find(fx.actors.ownerB, fx.A.id, '?q=sharedword'));
    expectWorkspaceNotFound(await find(fx.actors.ownerA, fx.B.id, '?q=sharedword'));
  });

  it('AC3.1 T4: an unknown or malformed workspace id is the same 404; an invalid q still needs membership first', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', ...MALFORMED_IDS]) {
      expectWorkspaceNotFound(await find(fx.actors.ownerA, id, '?q=sharedword'));
    }
    expectWorkspaceNotFound(await find(fx.actors.outsider, fx.A.id, '?q='));
  });

  it('AC3.1 T2: anonymous is 401', async () => {
    expectUnauthorized(await find(null, fx.A.id, '?q=sharedword'));
  });

  it('AC3.1 every member role may search; a user in two workspaces sees each one separately', async () => {
    for (const actor of [fx.actors.memberA, fx.actors.adminA, fx.actors.ownerA]) {
      expect((await search(actor, fx.A.id, 'sharedword')).total).toBe(3);
    }
    expect((await search(fx.actors.multi, fx.A.id, 'sharedword')).total).toBe(3);
    expect((await search(fx.actors.multi, fx.B.id, 'sharedword')).total).toBe(3);
  });

  it('AC3.2 soft-deleted rows are not found and not counted; restore brings them back', async () => {
    const before = await search(fx.actors.ownerA, fx.A.id, 'trashed');
    expect(before).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    const ws = fx.A.id;
    const del = Adel();
    // the API restores (admin+), the trash is invisible until then
    await workspaceRequest(server, fx.actors.ownerA, 'post', ws, `/contacts/${del.contact}/restore`).expect(200);
    await workspaceRequest(server, fx.actors.ownerA, 'post', ws, `/companies/${del.company}/restore`).expect(200);
    await workspaceRequest(server, fx.actors.ownerA, 'post', ws, `/deals/${del.deal}/restore`).expect(200);
    const restored = await search(fx.actors.ownerA, ws, 'trashed');
    expect(restored.items.map((i) => i.id).sort()).toEqual([del.contact, del.company, del.deal].sort());
    expect(restored.total).toBe(3);
    // and deleting through the API hides them again
    await workspaceRequest(server, fx.actors.ownerA, 'delete', ws, `/contacts/${del.contact}`).expect(204);
    await workspaceRequest(server, fx.actors.ownerA, 'delete', ws, `/companies/${del.company}`).expect(204);
    await workspaceRequest(server, fx.actors.ownerA, 'delete', ws, `/deals/${del.deal}`).expect(204);
    expect((await search(fx.actors.ownerA, ws, 'trashed')).total).toBe(0);
  });

  it('AC3.3 an update through the API is searchable at once: the old word no longer finds it, the new one does', async () => {
    const ws = fx.A.id;
    const call = (method: 'post' | 'patch', path: string) => workspaceRequest(server, fx.actors.ownerA, method, ws, path);
    const contact = (await call('post', '/contacts').send({ firstName: 'Oldname' }).expect(201)).body as { id: string };
    const company = (await call('post', '/companies').send({ name: 'Oldcorp' }).expect(201)).body as { id: string };
    const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: ws } });
    const deal = (
      await call('post', '/deals').send({ title: 'Olddeal', pipelineId: stage.pipelineId, stageId: stage.id }).expect(201)
    ).body as { id: string };
    expect((await search(fx.actors.ownerA, ws, 'oldname')).items.map((i) => i.id)).toEqual([contact.id]);
    expect((await search(fx.actors.ownerA, ws, 'oldcorp')).items.map((i) => i.id)).toEqual([company.id]);
    expect((await search(fx.actors.ownerA, ws, 'olddeal')).items.map((i) => i.id)).toEqual([deal.id]);

    await call('patch', `/contacts/${contact.id}`).send({ firstName: 'Newname' }).expect(200);
    await call('patch', `/companies/${company.id}`).send({ name: 'Newcorp' }).expect(200);
    await call('patch', `/deals/${deal.id}`).send({ title: 'Newdeal' }).expect(200);
    for (const old of ['oldname', 'oldcorp', 'olddeal']) expect((await search(fx.actors.ownerA, ws, old)).total, old).toBe(0);
    expect((await search(fx.actors.ownerA, ws, 'newname')).items.map((i) => i.id)).toEqual([contact.id]);
    expect((await search(fx.actors.ownerA, ws, 'newcorp')).items.map((i) => i.id)).toEqual([company.id]);
    expect((await search(fx.actors.ownerA, ws, 'newdeal')).items.map((i) => i.id)).toEqual([deal.id]);

    // clearing the optional fields and a notes edit reach the vector too
    await call('patch', `/contacts/${contact.id}`).send({ notes: 'Needle haystack' }).expect(200);
    expect((await search(fx.actors.ownerA, ws, 'needle')).items.map((i) => i.id)).toEqual([contact.id]);
    await call('patch', `/contacts/${contact.id}`).send({ notes: null }).expect(200);
    expect((await search(fx.actors.ownerA, ws, 'needle')).total).toBe(0);
  });
});
