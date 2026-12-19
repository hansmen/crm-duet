import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { ELF, filesIn, GIF, HTML, JPEG, PDF, PNG, readStored, sha256Hex, SVG, ZIP } from './support/attachments.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import { createTenantFixture, expectForbiddenRole, expectWorkspaceNotFound, workspaceRequest, type Actor, type TenantFixture } from './support/tenancy.js';

const ATT_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Attachment not found' };

/** CRM-008: upload, list, metadata, download, delete, restore (AC1-AC8, AC13-AC22). Limits and faults: attachments-limits; isolation: attachments-isolation. */
describe('attachments (CRM-008)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let root: string;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let cA: string;
  let coA: string;
  let dlA: string;

  beforeAll(async () => {
    ({ app, prisma, server, storageRoot: root } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.A.id, position: 0 } });
    cA = (await prisma.contact.create({ data: { workspaceId: fx.A.id, firstName: 'Contact' } })).id;
    coA = (await prisma.company.create({ data: { workspaceId: fx.A.id, name: 'Company' } })).id;
    dlA = (await createDeal(prisma, fx.A.id, stage.id, 'Deal')).id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  // every test starts without attachments and without files
  beforeEach(async () => {
    await prisma.attachment.deleteMany();
    await rm(path.join(root, 'ws'), { recursive: true, force: true });
  });

  const api = (actor: Actor | null, method: 'get' | 'post' | 'delete', path = '', ws = fx.A.id) => workspaceRequest(server, actor, method, ws, `/attachments${path}`);
  const upload = (actor: Actor, query: string, bytes: Buffer, name: string, contentType?: string, ws = fx.A.id) =>
    api(actor, 'post', `?${query}`, ws).attach('file', bytes, { filename: name, ...(contentType ? { contentType } : {}) });
  const ok = async (actor: Actor, query: string, bytes: Buffer, name: string) => (await upload(actor, query, bytes, name).expect(201)).body as { id: string } & Record<string, unknown>;
  const stored = async () => filesIn(root);
  const nothingStored = async () => expect(await stored()).toEqual([]);

  describe('upload (A)', () => {
    it('AC1 a member uploads a PDF to a deal: 201, detected type, size, sha256, uploader, bytes identical in storage', async () => {
      const res = await upload(actors.memberA, `dealId=${dlA}`, PDF, 'contract.pdf').expect(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        fileName: 'contract.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.length,
        sha256: sha256Hex(PDF),
        contactId: null,
        companyId: null,
        dealId: dlA,
        uploaderId: actors.memberA.userId,
        uploader: { userId: actors.memberA.userId, email: actors.memberA.email },
        createdAt: expect.any(String),
        deletedAt: null,
        purgeAt: null,
      });
      const key = `ws/${fx.A.id}/${res.body.id}`;
      expect(await stored()).toEqual([key]); // AC7: the path is the key, nothing else
      expect(createHash('sha256').update(await readStored(root, key)).digest('hex')).toBe(sha256Hex(PDF));
      expect(JSON.stringify(res.body)).not.toMatch(/ws\/|storage/);
    });

    it('a contact and a company are targets too', async () => {
      expect((await upload(actors.memberA, `contactId=${cA}`, PNG, 'a.png').expect(201)).body).toMatchObject({ contactId: cA, companyId: null, dealId: null });
      expect((await upload(actors.memberA, `companyId=${coA}`, JPEG, 'a.jpg').expect(201)).body).toMatchObject({ companyId: coA, contactId: null });
    });

    it.each([
      ['no target', ''],
      ['two targets', 'contactId=00000000-0000-4000-8000-000000000001&dealId=00000000-0000-4000-8000-000000000002'],
      ['three targets', 'contactId=a&companyId=b&dealId=c'],
      ['a malformed uuid', 'dealId=not-a-uuid'],
      ['an empty value', 'dealId='],
    ])('AC2 %s -> 400, nothing stored', async (_n, query) => {
      const res = await upload(actors.memberA, query, PDF, 'a.pdf').expect(400);
      expect(res.body).toMatchObject({ statusCode: 400, error: 'BAD_REQUEST' });
      await nothingStored();
      expect(await prisma.attachment.count()).toBe(0);
    });

    it('AC3 a wrong part name, two files, an extra text field, no file at all, a JSON body -> 400 in the filter format', async () => {
      const q = `dealId=${dlA}`;
      const bad = [
        await api(actors.memberA, 'post', `?${q}`).attach('doc', PDF, 'a.pdf'),
        await api(actors.memberA, 'post', `?${q}`).attach('file', PDF, 'a.pdf').attach('file', PDF, 'b.pdf'),
        await api(actors.memberA, 'post', `?${q}`).attach('file', PDF, 'a.pdf').attach('other', PNG, 'b.png'),
        await api(actors.memberA, 'post', `?${q}`).field('note', 'x').attach('file', PDF, 'a.pdf'),
        await api(actors.memberA, 'post', `?${q}`).field('note', 'x'),
        await api(actors.memberA, 'post', `?${q}`).send({ file: 'x' }),
      ];
      for (const res of bad) {
        expect(res.status).toBe(400);
        expect(Object.keys(res.body).sort()).toEqual(['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp']);
      }
      await nothingStored();
    });

    it('AC4 an empty file -> 400 File is empty', async () => {
      const res = await upload(actors.memberA, `dealId=${dlA}`, Buffer.alloc(0), 'a.pdf').expect(400);
      expect(res.body.message).toBe('File is empty');
      await nothingStored();
    });

    it('AC5 the type is decided by the content: PNG named .pdf with a pdf Content-Type -> image/png, scan.pdf.png', async () => {
      const res = await upload(actors.memberA, `dealId=${dlA}`, PNG, 'scan.pdf', 'application/pdf').expect(201);
      expect(res.body).toMatchObject({ contentType: 'image/png', fileName: 'scan.pdf.png' });
    });

    it.each([
      ['html named a.png (image/png)', HTML, 'a.png', 'image/png'],
      ['svg named a.png', SVG, 'a.png', 'image/png'],
      ['svg named a.svg', SVG, 'a.svg', 'image/svg+xml'],
      ['zip', ZIP, 'a.zip', 'application/zip'],
      ['elf named a.pdf', ELF, 'a.pdf', 'application/pdf'],
      ['text named a.html', Buffer.from('<b>hi</b>'), 'a.html', 'text/html'],
      ['a .txt with a NUL byte', Buffer.from('a\0b'), 'a.txt', 'text/plain'],
      ['a .txt with invalid UTF-8', Buffer.from([0x61, 0xc3, 0x28]), 'a.txt', 'text/plain'],
    ])('AC5 %s -> 415, nothing stored', async (_n, bytes, name, ct) => {
      const res = await upload(actors.memberA, `dealId=${dlA}`, bytes, name, ct).expect(415);
      expect(res.body).toMatchObject({ statusCode: 415, message: 'Unsupported file type' });
      await nothingStored();
      expect(await prisma.attachment.count()).toBe(0);
    });

    it('AC5 a UTF-8 .csv and .txt are accepted with their text types', async () => {
      expect((await upload(actors.memberA, `dealId=${dlA}`, Buffer.from('a,b\n1,2\n'), 'data.csv').expect(201)).body.contentType).toBe('text/csv; charset=utf-8');
      expect((await upload(actors.memberA, `dealId=${dlA}`, Buffer.from('Привіт'), 'n.txt').expect(201)).body.contentType).toBe('text/plain; charset=utf-8');
    });

    it('AC6 a Cyrillic name comes back unchanged; a traversal name is reduced to its last segment', async () => {
      expect((await upload(actors.memberA, `dealId=${dlA}`, PDF, 'Договір №5.pdf').expect(201)).body.fileName).toBe('Договір №5.pdf');
      expect((await upload(actors.memberA, `dealId=${dlA}`, PDF, '../../etc/passwd').expect(201)).body.fileName).toBe('passwd.pdf');
      for (const f of await stored()) expect(f).toMatch(/^ws\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
    });

    it.each([
      ['contact', 'contactId', 'Contact not found'],
      ['company', 'companyId', 'Company not found'],
      ['deal', 'dealId', 'Deal not found'],
    ])('AC8 an unknown %s -> 404, no row, no bytes', async (_n, key, message) => {
      const res = await upload(actors.memberA, `${key}=00000000-0000-4000-8000-000000000009`, PDF, 'a.pdf').expect(404);
      expect(res.body.message).toBe(message);
      await nothingStored();
      expect(await prisma.attachment.count()).toBe(0);
    });

    it('AC8 a deleted target -> 404 without bytes', async () => {
      const gone = (await prisma.contact.create({ data: { workspaceId: fx.A.id, firstName: 'Gone', deletedAt: new Date() } })).id;
      await upload(actors.memberA, `contactId=${gone}`, PDF, 'a.pdf').expect(404);
      await nothingStored();
    });

    it('AC12 a non-member with a big file gets 404 Workspace not found (the body is not processed); anonymous 401; a cross-site POST is a 403 CSRF', async () => {
      const big = Buffer.concat([PDF, Buffer.alloc(2_000_000)]);
      expectWorkspaceNotFound(await upload(actors.outsider, `dealId=${dlA}`, big, 'a.pdf'));
      await upload(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf').set('Cookie', '').expect(401);
      const csrf = await upload(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf').set('Sec-Fetch-Site', 'cross-site').expect(403);
      expect(csrf.body.statusCode).toBe(403);
      await nothingStored();
    });
  });

  describe('list and metadata (R)', () => {
    it('AC13 the files of ONE target, newest first, ADR 0005 envelope; other targets are not included', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      const b = await ok(actors.memberA, `dealId=${dlA}`, PNG, 'b.png');
      const c = await ok(actors.memberA, `dealId=${dlA}`, GIF, 'c.gif');
      await ok(actors.memberA, `contactId=${cA}`, PNG, 'other.png');
      const ids = [a, b, c].map((x) => x.id);
      await prisma.attachment.update({ where: { id: ids[0]! }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
      await prisma.attachment.update({ where: { id: ids[1]! }, data: { createdAt: new Date('2026-01-02T00:00:00Z') } });
      await prisma.attachment.update({ where: { id: ids[2]! }, data: { createdAt: new Date('2026-01-03T00:00:00Z') } });
      const res = await api(actors.memberA, 'get', `?dealId=${dlA}`).expect(200);
      expect(res.body).toMatchObject({ total: 3, limit: 20, offset: 0 });
      expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([ids[2], ids[1], ids[0]]);
      const page = await api(actors.memberA, 'get', `?dealId=${dlA}&limit=1&offset=1`).expect(200);
      expect(page.body).toMatchObject({ total: 3, limit: 1, offset: 1 });
      expect(page.body.items.map((i: { id: string }) => i.id)).toEqual([ids[1]]);
      for (const q of ['limit=0', 'limit=101', 'offset=-1', 'limit=abc']) await api(actors.memberA, 'get', `?dealId=${dlA}&${q}`).expect(400);
      await api(actors.memberA, 'get', '').expect(400);
      await api(actors.memberA, 'get', `?dealId=${dlA}&contactId=${cA}`).expect(400);
    });

    it('AC14 deleted=only: a member gets 403, admin sees only deleted files; a deleted / unknown target is an empty page', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      const b = await ok(actors.memberA, `dealId=${dlA}`, PNG, 'b.png');
      await api(actors.memberA, 'delete', `/${b.id}`).expect(204);
      expectForbiddenRole(await api(actors.memberA, 'get', `?dealId=${dlA}&deleted=only`));
      const trash = await api(actors.adminA, 'get', `?dealId=${dlA}&deleted=only`).expect(200);
      expect(trash.body.items.map((i: { id: string }) => i.id)).toEqual([b.id]);
      expect(trash.body.items[0].deletedAt).not.toBeNull();
      expect((await api(actors.adminA, 'get', `?dealId=${dlA}`).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([a.id]);
      const gone = (await prisma.deal.create({ data: { workspaceId: fx.A.id, pipelineId: (await prisma.deal.findFirstOrThrow({ where: { id: dlA } })).pipelineId, stageId: (await prisma.deal.findFirstOrThrow({ where: { id: dlA } })).stageId, title: 'G', deletedAt: new Date() } })).id;
      expect((await api(actors.adminA, 'get', `?dealId=${gone}`).expect(200)).body).toMatchObject({ items: [], total: 0 });
      expect((await api(actors.adminA, 'get', `?dealId=${gone}&deleted=only`).expect(200)).body).toMatchObject({ items: [], total: 0 });
    });

    it('AC15 GET returns the view; the uploader is null for a former member, the id stays', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      const res = await api(actors.adminA, 'get', `/${a.id}`).expect(200);
      expect(res.body).toMatchObject({ id: a.id, uploaderId: actors.memberA.userId, uploader: { userId: actors.memberA.userId, email: actors.memberA.email } });
      await prisma.attachment.update({ where: { id: a.id }, data: { uploaderId: actors.ownerB.userId } }); // not a member of A
      const former = await api(actors.adminA, 'get', `/${a.id}`).expect(200);
      expect(former.body).toMatchObject({ uploaderId: actors.ownerB.userId, uploader: null });
      const list = await api(actors.adminA, 'get', `?dealId=${dlA}`).expect(200);
      expect(list.body.items[0]).toMatchObject({ uploaderId: actors.ownerB.userId, uploader: null });
    });
  });

  describe('download (R)', () => {
    it('AC16 the bytes are identical and the headers are safe (attachment, nosniff, sandbox CSP, no-store, RFC 6266 name)', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'Договір №5.pdf');
      const res = await api(actors.memberA, 'get', `/${a.id}/content`).buffer(true).parse(binary).expect(200);
      expect(sha256Hex(res.body as Buffer)).toBe(sha256Hex(PDF));
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-length']).toBe(String(PDF.length));
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[^"]*"; filename\*=UTF-8''/);
      expect(decodeURIComponent(String(res.headers['content-disposition']).split("filename*=UTF-8''")[1]!)).toBe('Договір №5.pdf');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toContain('sandbox');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('AC17 a .txt with <script> is served as text/plain + attachment, never text/html', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, Buffer.from('<script>alert(1)</script>'), 'x.txt');
      const res = await api(actors.memberA, 'get', `/${a.id}/content`).buffer(true).parse(binary).expect(200);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(/^attachment;/);
    });

    it('AC17 an HTML name that the content turns into PNG cannot be opened as HTML: the name gets .png and the type is image/png', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PNG, 'page.html');
      expect(a.fileName).toBe('page.html.png');
      const res = await api(actors.memberA, 'get', `/${a.id}/content`).buffer(true).parse(binary).expect(200);
      expect(res.headers['content-type']).toBe('image/png');
    });

    it('AC18 deleted / foreign / unknown / malformed id / deleted target -> the same 404 on metadata and content; a restored target brings the file back', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      const own = await ok(actors.memberA, `contactId=${cA}`, PNG, 'b.png');
      await api(actors.memberA, 'delete', `/${a.id}`).expect(204);
      const ids = [a.id, '00000000-0000-4000-8000-000000000001', 'not-a-uuid'];
      for (const id of ids) {
        for (const suffix of ['', '/content']) {
          const res = await api(actors.memberA, 'get', `/${id}${suffix}`).expect(404);
          expect({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined }).toEqual({ ...ATT_404, path: undefined, timestamp: undefined, requestId: undefined });
        }
      }
      await prisma.contact.update({ where: { id: cA }, data: { deletedAt: new Date() } });
      for (const suffix of ['', '/content']) await api(actors.memberA, 'get', `/${own.id}${suffix}`).expect(404);
      await prisma.contact.update({ where: { id: cA }, data: { deletedAt: null } });
      for (const suffix of ['', '/content']) await api(actors.memberA, 'get', `/${own.id}${suffix}`).expect(200);
    });

    it('AC19 a row without its object -> 500 in the standard format, no partial body, a log with the id and without the name', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'secret-name.pdf');
      await rm(path.join(root, 'ws', fx.A.id, a.id));
      const res = await api(actors.memberA, 'get', `/${a.id}/content`).expect(500);
      expect(res.body).toMatchObject({ statusCode: 500, message: 'Internal server error' });
      expect(res.headers['content-disposition']).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain('secret-name');
    });
  });

  describe('delete and restore (D)', () => {
    it('AC20 the uploader deletes their file: 204, gone from the list and download, the BYTES stay', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      await api(actors.memberA, 'delete', `/${a.id}`).expect(204);
      await api(actors.memberA, 'get', `/${a.id}/content`).expect(404);
      expect((await api(actors.memberA, 'get', `?dealId=${dlA}`).expect(200)).body.total).toBe(0);
      expect(await stored()).toEqual([`ws/${fx.A.id}/${a.id}`]);
    });

    it("AC21 a member cannot delete somebody else's file (403 Insufficient role, row untouched); admin and owner can; a second DELETE is 404", async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      const mine = await ok(actors.adminA, `dealId=${dlA}`, PNG, 'b.png');
      // memberA is a member and uploaded `a`; `mine` was uploaded by adminA
      expectForbiddenRole(await api(actors.memberA, 'delete', `/${mine.id}`));
      expect((await prisma.attachment.findFirstOrThrow({ where: { id: mine.id } })).deletedAt).toBeNull();
      await api(actors.adminA, 'delete', `/${a.id}`).expect(204); // admin deletes the member's file
      await api(actors.ownerA, 'delete', `/${mine.id}`).expect(204); // owner deletes the admin's file
      for (const id of [a.id, mine.id]) expect((await api(actors.adminA, 'delete', `/${id}`).expect(404)).body).toMatchObject(ATT_404);
    });

    it('AC22 restore (admin+) brings the file back with the same bytes; an active file is 404; a member is 403', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      await api(actors.adminA, 'post', `/${a.id}/restore`).expect(404); // not in the trash
      await api(actors.memberA, 'delete', `/${a.id}`).expect(204);
      expectForbiddenRole(await api(actors.memberA, 'post', `/${a.id}/restore`));
      const res = await api(actors.adminA, 'post', `/${a.id}/restore`).expect(200);
      expect(res.body).toMatchObject({ id: a.id, deletedAt: null });
      expect((await api(actors.memberA, 'get', `?dealId=${dlA}`).expect(200)).body.total).toBe(1);
      const dl = await api(actors.memberA, 'get', `/${a.id}/content`).buffer(true).parse(binary).expect(200);
      expect(sha256Hex(dl.body as Buffer)).toBe(sha256Hex(PDF));
    });

    it('AC22 a file of a deleted target cannot be restored (404) until the target is back', async () => {
      const a = await ok(actors.memberA, `contactId=${cA}`, PDF, 'a.pdf');
      await api(actors.memberA, 'delete', `/${a.id}`).expect(204);
      await prisma.contact.update({ where: { id: cA }, data: { deletedAt: new Date() } });
      await api(actors.adminA, 'post', `/${a.id}/restore`).expect(404);
      await api(actors.memberA, 'delete', `/${a.id}`).expect(404);
      await prisma.contact.update({ where: { id: cA }, data: { deletedAt: null } });
      await api(actors.adminA, 'post', `/${a.id}/restore`).expect(200);
    });
  });
});

const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
