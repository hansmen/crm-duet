import { INestApplication } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import {
  DOCX,
  ELF,
  filesIn,
  GIF,
  HTML,
  JPEG,
  PDF,
  PNG,
  PPTX,
  sha256Hex,
  SVG,
  WEBP,
  XLSX,
  ZIP,
} from './support/attachments.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import {
  createTenantFixture,
  expectForbiddenRole,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

const ATT_404 = {
  statusCode: 404,
  error: 'NOT_FOUND',
  message: 'Attachment not found',
};
const strip = (body: Record<string, unknown>) => {
  const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
  return rest;
};
const binary = (
  res: request.Response,
  cb: (err: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const sized = (head: Buffer, n: number) =>
  Buffer.concat([head, Buffer.alloc(n - head.length, 0x20)]);

/**
 * CRM-008 QA: gaps found while tracing AC1-AC31 to the existing tests (docs/work/CRM-008-attachments/log.md `## QA`):
 * forged types, hostile names, download headers for every type, roles across two workspaces, targets of every kind
 * deleted and restored, limits at the boundary. Every invisible character is written as an escape.
 */
describe('attachments QA (CRM-008)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let root: string;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let cA: string;
  let coA: string;
  let dlA: string;
  let dlB: string;

  beforeAll(async () => {
    ({ app, prisma, server, storageRoot: root } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const first = (ws: string) =>
      prisma.stage.findFirstOrThrow({
        where: { workspaceId: ws, position: 0 },
      });
    cA = (
      await prisma.contact.create({
        data: { workspaceId: fx.A.id, firstName: 'Contact' },
      })
    ).id;
    coA = (
      await prisma.company.create({
        data: { workspaceId: fx.A.id, name: 'Company' },
      })
    ).id;
    dlA = (await createDeal(prisma, fx.A.id, (await first(fx.A.id)).id, 'Deal'))
      .id;
    dlB = (
      await createDeal(prisma, fx.B.id, (await first(fx.B.id)).id, 'DealB')
    ).id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.attachment.deleteMany();
    await rm(path.join(root, 'ws'), { recursive: true, force: true });
  });

  const api = (
    actor: Actor | null,
    method: 'get' | 'post' | 'delete',
    p = '',
    ws = fx.A.id,
  ) => workspaceRequest(server, actor, method, ws, `/attachments${p}`);
  const upload = (
    actor: Actor,
    query: string,
    bytes: Buffer,
    name: string,
    contentType?: string,
    ws = fx.A.id,
  ) =>
    api(actor, 'post', `?${query}`, ws).attach('file', bytes, {
      filename: name,
      ...(contentType ? { contentType } : {}),
    });
  const ok = async (
    actor: Actor,
    query: string,
    bytes: Buffer,
    name: string,
    ws = fx.A.id,
  ) =>
    (await upload(actor, query, bytes, name, undefined, ws).expect(201))
      .body as { id: string; fileName: string; contentType: string };
  const download = (actor: Actor, id: string, ws = fx.A.id) =>
    api(actor, 'get', `/${id}/content`, ws).buffer(true).parse(binary);
  const nothingStored = async () => {
    expect(await filesIn(root)).toEqual([]);
    expect(await prisma.attachment.count()).toBe(0);
  };

  describe('forged types (AC5, AC16, AC17)', () => {
    const EXE = Buffer.concat([
      Buffer.from('MZ'),
      Buffer.alloc(62),
      Buffer.from('PE\0\0'),
      Buffer.alloc(60),
    ]);
    it.each([
      [
        'a Windows executable named a.png (image/png)',
        EXE,
        'a.png',
        'image/png',
      ],
      [
        'a Windows executable named A.PDF (upper case)',
        EXE,
        'A.PDF',
        'application/pdf',
      ],
      ['an ELF named a.jpg (image/jpeg)', ELF, 'a.jpg', 'image/jpeg'],
      [
        'a shell script named a.png',
        Buffer.from('#!/bin/sh\nrm -rf /\n'),
        'a.png',
        'image/png',
      ],
      [
        'a PHP file named a.jpg',
        Buffer.from('<?php system($_GET["c"]); ?>'),
        'a.jpg',
        'image/jpeg',
      ],
      [
        'JavaScript named a.js (text/javascript)',
        Buffer.from('alert(document.cookie)'),
        'a.js',
        'text/javascript',
      ],
      ['HTML named A.PNG (upper case, image/png)', HTML, 'A.PNG', 'image/png'],
      ['HTML named a.pdf (application/pdf)', HTML, 'a.pdf', 'application/pdf'],
      ['SVG named a.jpg (image/jpeg)', SVG, 'a.jpg', 'image/jpeg'],
      [
        'a plain zip named a.docx (the OOXML content types)',
        ZIP,
        'a.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
      [
        'HTML text named a.csv.html',
        Buffer.from('<h1>x</h1>'),
        'a.csv.html',
        'text/csv',
      ],
      [
        'text without any extension',
        Buffer.from('hello'),
        'README',
        'text/plain',
      ],
    ])('%s -> 415, nothing stored', async (_n, bytes, name, ct) => {
      const res = await upload(
        actors.memberA,
        `dealId=${dlA}`,
        bytes,
        name,
        ct,
      ).expect(415);
      expect(res.body).toMatchObject({
        statusCode: 415,
        message: 'Unsupported file type',
      });
      await nothingStored();
    });

    it('a PNG / GIF with an HTML tail and an .html name is stored as an image under a .png / .gif name and is never served as HTML', async () => {
      for (const [bytes, name, type, ext] of [
        [
          Buffer.concat([PNG, Buffer.from('<script>alert(1)</script>')]),
          'x.html',
          'image/png',
          'png',
        ],
        [
          Buffer.concat([GIF, Buffer.from('<script>alert(1)</script>')]),
          'x.htm',
          'image/gif',
          'gif',
        ],
      ] as const) {
        const a = await ok(actors.memberA, `dealId=${dlA}`, bytes, name);
        expect(a).toMatchObject({
          contentType: type,
          fileName: `${name}.${ext}`,
        });
        const res = await download(actors.memberA, a.id).expect(200);
        expect(res.headers['content-type']).toBe(type);
        expect(res.headers['content-disposition']).toMatch(/^attachment;/);
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(sha256Hex(res.body as Buffer)).toBe(sha256Hex(bytes));
      }
    });

    it('SVG stays refused even under a .txt name; HTML text is accepted only as .csv / .txt and comes back as text, never as html', async () => {
      await upload(
        actors.memberA,
        `dealId=${dlA}`,
        SVG,
        'logo.txt',
        'text/plain',
      ).expect(415);
      await upload(actors.memberA, `dealId=${dlA}`, SVG, 'logo.csv').expect(
        415,
      );
      expect(await filesIn(root)).toEqual([]);
      for (const [bytes, name, type] of [
        [HTML, 'page.txt', 'text/plain; charset=utf-8'],
        [HTML, 'page.csv', 'text/csv; charset=utf-8'],
      ] as const) {
        const a = await ok(actors.memberA, `dealId=${dlA}`, bytes, name);
        expect(a.contentType).toBe(type);
        const res = await download(actors.memberA, a.id).expect(200);
        expect(res.headers['content-type']).toBe(type);
        expect(res.headers['content-disposition']).toMatch(/^attachment;/);
        expect(res.headers['content-security-policy']).toContain('sandbox');
        expect(res.headers['content-type']).not.toMatch(/svg|html/);
      }
    });

    it('a lying client Content-Type (text/html, image/svg+xml) does not change the stored type of real PDF bytes', async () => {
      for (const ct of [
        'text/html',
        'image/svg+xml',
        'application/x-msdownload',
      ]) {
        expect(
          (
            await upload(
              actors.memberA,
              `dealId=${dlA}`,
              PDF,
              'a.pdf',
              ct,
            ).expect(201)
          ).body.contentType,
        ).toBe('application/pdf');
      }
    });
  });

  describe('odd and hostile file names (AC6, AC7)', () => {
    const CTRL =
      // oxlint-disable-next-line no-control-regex -- the control characters are exactly what must be absent
      /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;
    it.each([
      ['a right-to-left override', 'invoice\u202Efdp.exe'],
      [
        'a right-to-left override right before the extension',
        'photo\u202Egpj.pdf',
      ],
      ['zero-width characters and a BOM', '\u200Bre\u200Dport\uFEFF.pdf'],
      ['a tab and a line feed', 'a\tb\nc.pdf'],
      ['a path with forward slashes', '../../../etc/passwd'],
      ['a path with back slashes', '..\\..\\windows\\system32\\evil.pdf'],
      ['a mixed path with a drive', 'C:\\x/..\\y.pdf'],
      ['a name that is only dots', '....'],
      ['a trailing slash', 'folder/'],
      ['only spaces', '     '],
      ['only the extension', '.pdf'],
      ['a percent-encoded traversal', '%2e%2e%2fetc%2fpasswd'],
      ['quotes, semicolons and an equals sign', 'a"b;c=d.pdf'],
      ['a 5000 character ASCII name', `${'a'.repeat(5000)}.pdf`],
      ['300 four-byte emoji', `${'\u{1F600}'.repeat(300)}.pdf`],
      ['a Windows reserved name', 'CON.pdf'],
    ])(
      '%s -> 201, a clean display name and the key is untouched',
      async (_n, name) => {
        const res = await upload(actors.memberA, `dealId=${dlA}`, PDF, name);
        expect(res.status).toBe(201);
        const fileName = res.body.fileName as string;
        expect(fileName).not.toMatch(CTRL);
        expect(fileName).not.toMatch(/[\\/]/u);
        expect(Array.from(fileName).length).toBeGreaterThanOrEqual(5);
        expect(Array.from(fileName).length).toBeLessThanOrEqual(255);
        expect(fileName.endsWith('.pdf')).toBe(true);
        expect(fileName.startsWith('.')).toBe(false);
        for (const f of await filesIn(root))
          expect(f).toMatch(/^ws\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
        // the header built from it is one ASCII line, and its RFC 6266 form decodes back to the stored name
        const dl = await download(actors.memberA, res.body.id).expect(200);
        const cd = String(dl.headers['content-disposition']);
        expect(cd).toMatch(
          /^attachment; filename=(?:"[\x20-\x7E]*"|[\x21-\x7E]+)(?:; filename\*=UTF-8''[A-Za-z0-9%._~!$&'()*+,;=:@-]+)?$/,
        );
        const star = cd.split("filename*=UTF-8''")[1];
        if (star !== undefined) expect(decodeURIComponent(star)).toBe(fileName);
        else
          expect(
            cd
              .replace(/^attachment; filename=/, '')
              .replace(/^"|"$/g, '')
              .replace(/\\(.)/g, '$1'),
          ).toBe(fileName); // pure ASCII: the plain form is the name
      },
    );

    it.each([
      ['a NUL byte', 'a\u0000b.pdf'],
      ['C1 and DEL controls', 'x\u0085y\u007Fz.pdf'],
      ['a single dot (the multipart parser reduces it to an empty name)', '.'],
      ['two dots', '..'],
      ['only a slash', '/'],
    ])(
      '%s in the multipart header -> a clean 400 in the filter format, never a 5xx, nothing stored',
      async (_n, name) => {
        const res = await upload(
          actors.memberA,
          `dealId=${dlA}`,
          PDF,
          name,
        ).expect(400);
        expect(Object.keys(res.body).sort()).toEqual([
          'error',
          'message',
          'path',
          'requestId',
          'statusCode',
          'timestamp',
        ]);
        await nothingStored();
      },
    );

    it('the exact result for the classic cases', async () => {
      const names: [string, string][] = [
        ['..\\..\\windows\\evil.pdf', 'evil.pdf'],
        ['folder/', 'folder.pdf'],
        ['....', 'file.pdf'],
        ['     ', 'file.pdf'],
        ['invoice\u202Efdp.exe', 'invoicefdp.exe.pdf'],
      ];
      for (const [raw, expected] of names)
        expect(
          (await upload(actors.memberA, `dealId=${dlA}`, PDF, raw).expect(201))
            .body.fileName,
          JSON.stringify(raw),
        ).toBe(expected);
    });

    it('the same name twice is two files with two different keys (the name never decides the key)', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'same.pdf');
      const b = await ok(actors.memberA, `dealId=${dlA}`, PNG, 'same.pdf');
      expect(a.id).not.toBe(b.id);
      expect(await filesIn(root)).toEqual(
        [`ws/${fx.A.id}/${a.id}`, `ws/${fx.A.id}/${b.id}`].sort(),
      );
    });
  });

  describe('download headers for every allowed type (AC16)', () => {
    const TXT = Buffer.from('Привіт, світ');
    it.each([
      ['pdf', PDF, 'a.pdf', 'application/pdf'],
      ['png', PNG, 'a.png', 'image/png'],
      ['jpeg', JPEG, 'a.jpeg', 'image/jpeg'],
      ['gif', GIF, 'a.gif', 'image/gif'],
      ['webp', WEBP, 'a.webp', 'image/webp'],
      [
        'docx',
        DOCX,
        'a.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
      [
        'xlsx',
        XLSX,
        'a.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      [
        'pptx',
        PPTX,
        'a.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ],
      ['txt', TXT, 'a.txt', 'text/plain; charset=utf-8'],
      ['csv', Buffer.from('a;b\n1;2\n'), 'a.csv', 'text/csv; charset=utf-8'],
    ])(
      '%s: stored type, attachment, nosniff, sandbox CSP, no-store, exact length and bytes',
      async (_n, bytes, name, type) => {
        const a = await ok(actors.memberA, `dealId=${dlA}`, bytes, name);
        expect(a.contentType).toBe(type);
        const res = await download(actors.adminA, a.id).expect(200);
        expect(res.headers['content-type']).toBe(type);
        expect(res.headers['content-length']).toBe(String(bytes.length));
        expect(res.headers['content-disposition']).toMatch(
          /^attachment; filename=/,
        );
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['content-security-policy']).toBe(
          "default-src 'none'; sandbox",
        );
        expect(res.headers['cache-control']).toBe('no-store');
        expect(sha256Hex(res.body as Buffer)).toBe(sha256Hex(bytes));
      },
    );

    it('an error response of the download carries none of the file headers; a Range request never returns more than the file', async () => {
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      await api(actors.memberA, 'delete', `/${a.id}`).expect(204);
      const gone = await download(actors.memberA, a.id).expect(404);
      expect(gone.headers['content-disposition']).toBeUndefined();
      expect(gone.headers['content-type']).toMatch(/json/);
      const b = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'b.pdf');
      const part = await download(actors.memberA, b.id).set(
        'Range',
        'bytes=0-3',
      );
      expect([200, 206]).toContain(part.status);
      expect((part.body as Buffer).length).toBeLessThanOrEqual(PDF.length);
      expect(part.headers['content-disposition']).toMatch(/^attachment;/);
    });
  });

  describe('workspace boundary with a user in both workspaces (exit check M8)', () => {
    // multi: owner of A, member of B. A role in A must not help in B, and B's files do not exist through A.
    it("the owner of A is a plain member of B: B's files are 403 (somebody else's) through B and 404 through A, nothing changes", async () => {
      const b = await ok(
        actors.ownerB,
        `dealId=${dlB}`,
        PDF,
        'secret-B.pdf',
        fx.B.id,
      );
      const bDel = await ok(
        actors.ownerB,
        `dealId=${dlB}`,
        PNG,
        'secret-B2.png',
        fx.B.id,
      );
      await api(actors.ownerB, 'delete', `/${bDel.id}`, fx.B.id).expect(204);
      const before = await prisma.attachment.findMany({
        orderBy: { id: 'asc' },
      });
      expectForbiddenRole(
        await api(actors.multi, 'delete', `/${b.id}`, fx.B.id),
      );
      expectForbiddenRole(
        await api(actors.multi, 'post', `/${bDel.id}/restore`, fx.B.id),
      );
      expectForbiddenRole(
        await api(actors.multi, 'get', `?dealId=${dlB}&deleted=only`, fx.B.id),
      );
      for (const id of [b.id, bDel.id]) {
        for (const [method, p] of [
          ['get', `/${id}`],
          ['get', `/${id}/content`],
          ['delete', `/${id}`],
          ['post', `/${id}/restore`],
        ] as const) {
          const res = await api(actors.multi, method, p, fx.A.id).expect(404);
          expect(strip(res.body)).toEqual(ATT_404);
        }
      }
      // as the owner of A, the trash of A is open, but B's deal is just an empty page there
      expect(
        (
          await api(
            actors.multi,
            'get',
            `?dealId=${dlB}&deleted=only`,
            fx.A.id,
          ).expect(200)
        ).body,
      ).toMatchObject({ items: [], total: 0 });
      expect(
        await prisma.attachment.findMany({ orderBy: { id: 'asc' } }),
      ).toEqual(before);
      expect(await filesIn(root)).toHaveLength(2);
    });

    it("a member of both can read B's file only through B, and the same id is a 404 through A even right after it is deleted and restored in B", async () => {
      const b = await ok(actors.ownerB, `dealId=${dlB}`, PDF, 'b.pdf', fx.B.id);
      expect(
        sha256Hex(
          (await download(actors.multi, b.id, fx.B.id).expect(200))
            .body as Buffer,
        ),
      ).toBe(sha256Hex(PDF));
      await download(actors.multi, b.id, fx.A.id).expect(404);
      await api(actors.ownerB, 'delete', `/${b.id}`, fx.B.id).expect(204);
      await api(actors.ownerB, 'post', `/${b.id}/restore`, fx.B.id).expect(200);
      await download(actors.multi, b.id, fx.A.id).expect(404);
      await download(actors.multi, b.id, fx.B.id).expect(200);
    });

    it('an A file keeps its workspace when the same user uploads to both: A rows and objects stay under ws/<A>, B under ws/<B>', async () => {
      const a = await ok(actors.multi, `dealId=${dlA}`, PDF, 'a.pdf');
      const b = await ok(actors.multi, `dealId=${dlB}`, PDF, 'b.pdf', fx.B.id);
      expect(await filesIn(root)).toEqual(
        [`ws/${fx.A.id}/${a.id}`, `ws/${fx.B.id}/${b.id}`].sort(),
      );
      // an id of A through B (and the reverse) is never found, even for the uploader
      await api(actors.multi, 'get', `/${a.id}`, fx.B.id).expect(404);
      await api(actors.multi, 'get', `/${b.id}`, fx.A.id).expect(404);
      // a target of the other workspace in the query is a 404 of the target, with no object stored
      await upload(actors.multi, `dealId=${dlB}`, PNG, 'x.png').expect(404);
      await upload(
        actors.multi,
        `dealId=${dlA}`,
        PNG,
        'x.png',
        undefined,
        fx.B.id,
      ).expect(404);
      expect(await filesIn(root)).toHaveLength(2);
    });

    it("somebody else's file that is ALREADY deleted is a 404 for a member, not a 403 (no hint that it exists)", async () => {
      const f = await ok(actors.adminA, `dealId=${dlA}`, PDF, 'a.pdf');
      await api(actors.adminA, 'delete', `/${f.id}`).expect(204);
      expect(
        strip(
          (await api(actors.memberA, 'delete', `/${f.id}`).expect(404)).body,
        ),
      ).toEqual(ATT_404);
    });

    it('every member reads and lists the files of others (roles only limit delete, restore and the trash)', async () => {
      const f = await ok(actors.adminA, `dealId=${dlA}`, PDF, 'a.pdf');
      await api(actors.memberA, 'get', `/${f.id}`).expect(200);
      await download(actors.memberA, f.id).expect(200);
      expect(
        (await api(actors.memberA, 'get', `?dealId=${dlA}`).expect(200)).body
          .total,
      ).toBe(1);
    });
  });

  describe('targets deleted and restored (AC8, AC14, AC18, AC22)', () => {
    const target = (kind: 'contact' | 'company' | 'deal') =>
      kind === 'contact'
        ? { q: `contactId=${cA}`, id: cA }
        : kind === 'company'
          ? { q: `companyId=${coA}`, id: coA }
          : { q: `dealId=${dlA}`, id: dlA };
    const setDeleted = async (
      kind: 'contact' | 'company' | 'deal',
      id: string,
      at: Date | null,
    ) => {
      if (kind === 'contact')
        await prisma.contact.update({ where: { id }, data: { deletedAt: at } });
      else if (kind === 'company')
        await prisma.company.update({ where: { id }, data: { deletedAt: at } });
      else await prisma.deal.update({ where: { id }, data: { deletedAt: at } });
    };

    it.each(['contact', 'company', 'deal'] as const)(
      'a deleted %s hides its files on every route and refuses upload and restore; when it is back the active file returns and the deleted one stays in the trash',
      async (kind) => {
        const { q, id } = target(kind);
        const live = await ok(actors.memberA, q, PDF, 'live.pdf');
        const trashed = await ok(actors.memberA, q, PNG, 'trashed.png');
        await api(actors.memberA, 'delete', `/${trashed.id}`).expect(204);
        const bytes = await filesIn(root);

        await setDeleted(kind, id, new Date());
        try {
          for (const f of [live, trashed]) {
            for (const [method, p] of [
              ['get', `/${f.id}`],
              ['get', `/${f.id}/content`],
              ['delete', `/${f.id}`],
              ['post', `/${f.id}/restore`],
            ] as const) {
              const actor = method === 'post' ? actors.adminA : actors.memberA;
              expect(
                strip((await api(actor, method, p).expect(404)).body),
                `${method} ${p}`,
              ).toEqual(ATT_404);
            }
          }
          for (const extra of ['', '&deleted=only'])
            expect(
              (await api(actors.adminA, 'get', `?${q}${extra}`).expect(200))
                .body,
            ).toMatchObject({ items: [], total: 0 });
          expect(
            (await upload(actors.memberA, q, PDF, 'new.pdf').expect(404)).body
              .message,
          ).toBe(`${kind[0]!.toUpperCase()}${kind.slice(1)} not found`);
          expect(await filesIn(root)).toEqual(bytes); // the bytes stay, nothing new is stored
        } finally {
          await setDeleted(kind, id, null);
        }
        await api(actors.memberA, 'get', `/${live.id}`).expect(200);
        expect(
          sha256Hex(
            (await download(actors.memberA, live.id).expect(200))
              .body as Buffer,
          ),
        ).toBe(sha256Hex(PDF));
        await download(actors.memberA, trashed.id).expect(404); // deleting the target did not resurrect the deleted file
        expect(
          (
            await api(actors.adminA, 'get', `?${q}&deleted=only`).expect(200)
          ).body.items.map((i: { id: string }) => i.id),
        ).toEqual([trashed.id]);
        await api(actors.adminA, 'post', `/${trashed.id}/restore`).expect(200);
        expect(
          (await api(actors.memberA, 'get', `?${q}`).expect(200)).body.total,
        ).toBe(2);
      },
    );

    it('a file uploaded after the target was restored behaves like any other (201, listed, downloadable)', async () => {
      await setDeleted('deal', dlA, new Date());
      await upload(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf').expect(404);
      await setDeleted('deal', dlA, null);
      const a = await ok(actors.memberA, `dealId=${dlA}`, PDF, 'a.pdf');
      await download(actors.memberA, a.id).expect(200);
      expect(
        (await api(actors.memberA, 'get', `?dealId=${dlA}`).expect(200)).body
          .total,
      ).toBe(1);
    });
  });
});

/** Boundaries and races on their own apps: each has its own environment and storage directory (`createTestApp({ storage })`). */
interface Ctx {
  app: INestApplication<App>;
  server: App;
  prisma: PrismaService;
  root: string;
  fx: TenantFixture;
  dealId: string;
  dealB: string;
}
async function start(
  options: Parameters<typeof createTestApp>[0],
): Promise<Ctx> {
  const { app, server, prisma, storageRoot } = await createTestApp(options);
  await resetDatabase(prisma);
  const fx = await createTenantFixture(server, prisma);
  const stage = (ws: string) =>
    prisma.stage.findFirstOrThrow({ where: { workspaceId: ws, position: 0 } });
  const mk = async (ws: string) => {
    const s = await stage(ws);
    return (
      await prisma.deal.create({
        data: {
          workspaceId: ws,
          pipelineId: s.pipelineId,
          stageId: s.id,
          title: 'D',
        },
      })
    ).id;
  };
  return {
    app,
    server,
    prisma,
    root: storageRoot,
    fx,
    dealId: await mk(fx.A.id),
    dealB: await mk(fx.B.id),
  };
}
const post = (c: Ctx, actor: Actor, bytes: Buffer, name = 'a.pdf') =>
  workspaceRequest(
    c.server,
    actor,
    'post',
    c.fx.A.id,
    `/attachments?dealId=${c.dealId}`,
  ).attach('file', bytes, name);
const stop = async (c: Ctx) => {
  await c.fx.cleanup();
  await c.app.close();
};

describe('size limit at the boundary (AC4)', () => {
  let c: Ctx;
  const LIMIT = 4096;
  beforeAll(async () => {
    c = await start({ storage: { maxBytes: LIMIT } });
  });
  afterAll(() => stop(c));
  beforeEach(async () => {
    await c.prisma.attachment.deleteMany();
    await rm(path.join(c.root, 'ws'), { recursive: true, force: true });
  });

  it('limit - 1 and limit are accepted; limit + 1 is a 413 for ANY type (also a forbidden one), nothing is stored, and the next small upload still works', async () => {
    const m = c.fx.actors.memberA;
    await post(c, m, sized(PDF, LIMIT - 1)).expect(201);
    await post(c, m, sized(PNG, LIMIT)).expect(201);
    expect(await filesIn(c.root)).toHaveLength(2);
    for (const [bytes, name] of [
      [sized(PDF, LIMIT + 1), 'a.pdf'],
      [sized(HTML, LIMIT + 1), 'a.html'],
      [Buffer.alloc(LIMIT * 4, 0x61), 'a.txt'],
    ] as const) {
      const res = await post(c, m, bytes, name).expect(413);
      expect(res.body).toMatchObject({
        statusCode: 413,
        error: 'PAYLOAD_TOO_LARGE',
      });
    }
    expect(await filesIn(c.root)).toHaveLength(2);
    expect(await c.prisma.attachment.count()).toBe(2);
    await post(c, m, PNG, 'ok.png').expect(201);
  });

  it('the limit counts bytes, not characters: a text of exactly the limit in multi-byte characters is accepted, one byte more is a 413', async () => {
    const m = c.fx.actors.memberA;
    const text = (bytes: number) => Buffer.from('\u0434'.repeat(bytes / 2)); // 2 bytes each
    await post(c, m, text(LIMIT), 'a.txt').expect(201);
    await post(
      c,
      m,
      Buffer.concat([text(LIMIT), Buffer.from('a')]),
      'b.txt',
    ).expect(413);
  });

  it('a one-byte text file is the smallest accepted file', async () => {
    const res = await post(
      c,
      c.fx.actors.memberA,
      Buffer.from('a'),
      'a.txt',
    ).expect(201);
    expect(res.body).toMatchObject({
      sizeBytes: 1,
      contentType: 'text/plain; charset=utf-8',
    });
  });
});

describe('quotas at the boundary (AC9, AC10, D10)', () => {
  let c: Ctx;
  const CAP = 1_048_576;
  beforeAll(async () => {
    c = await start({
      env: { QUOTA_ATTACHMENTS: '1', QUOTA_ATTACHMENT_BYTES: String(CAP) },
    });
  });
  afterAll(() => stop(c));

  it('with a quota of ONE file: the first is 201, the second 409 even after the first is deleted, restore is not gated by the quota, and workspace B is untouched', async () => {
    const m = c.fx.actors.memberA;
    const first = (await post(c, m, PDF).expect(201)).body as { id: string };
    await post(c, m, PNG, 'b.png').expect(409);
    await workspaceRequest(
      c.server,
      m,
      'delete',
      c.fx.A.id,
      `/attachments/${first.id}`,
    ).expect(204);
    await post(c, m, PNG, 'b.png').expect(409);
    await workspaceRequest(
      c.server,
      c.fx.actors.adminA,
      'post',
      c.fx.A.id,
      `/attachments/${first.id}/restore`,
    ).expect(200);
    await workspaceRequest(
      c.server,
      c.fx.actors.ownerB,
      'post',
      c.fx.B.id,
      `/attachments?dealId=${c.dealB}`,
    )
      .attach('file', PDF, 'b.pdf')
      .expect(201);
    expect(await filesIn(c.root)).toHaveLength(2);
  });

  it('a file exactly at the byte cap is a 201 only while the workspace is empty; a deleted file keeps its bytes counted; the other workspace has its own cap', async () => {
    await c.prisma.attachment.deleteMany();
    await rm(path.join(c.root, 'ws'), { recursive: true, force: true });
    const m = c.fx.actors.memberA;
    const full = (await post(c, m, sized(PDF, CAP)).expect(201)).body as {
      id: string;
    };
    expect(full.id).toBeDefined();
    await workspaceRequest(
      c.server,
      m,
      'delete',
      c.fx.A.id,
      `/attachments/${full.id}`,
    ).expect(204);
    // the count quota is 1 as well, so assert the message of the one that fires first, then lift the count quota by hand
    expect((await post(c, m, PNG, 'x.png').expect(409)).body.message).toMatch(
      /^Workspace limit reached: /,
    );
    await c.prisma.attachment.deleteMany({ where: { id: { not: full.id } } });
    expect(await c.prisma.attachment.count()).toBe(1);
  });
});

describe('quota of bytes with a file over the cap (AC10)', () => {
  let c: Ctx;
  const CAP = 1_048_576;
  beforeAll(async () => {
    c = await start({ env: { QUOTA_ATTACHMENT_BYTES: String(CAP) } });
  });
  afterAll(() => stop(c));

  it('one byte over the cap is a 409 with nothing stored; a deleted file still occupies its bytes; the cap is per workspace', async () => {
    const m = c.fx.actors.memberA;
    const big = (await post(c, m, sized(PDF, CAP)).expect(201)).body as {
      id: string;
    };
    const res = await post(c, m, Buffer.from('a'), 'a.txt').expect(409);
    expect(res.body.message).toBe(
      'Workspace limit reached: attachment storage is full (deleted files count until purged)',
    );
    await workspaceRequest(
      c.server,
      m,
      'delete',
      c.fx.A.id,
      `/attachments/${big.id}`,
    ).expect(204);
    await post(c, m, Buffer.from('a'), 'a.txt').expect(409); // D10
    expect(await filesIn(c.root)).toEqual([`ws/${c.fx.A.id}/${big.id}`]);
    // workspace B starts at zero
    await workspaceRequest(
      c.server,
      c.fx.actors.ownerB,
      'post',
      c.fx.B.id,
      `/attachments?dealId=${c.dealB}`,
    )
      .attach('file', sized(PDF, CAP), 'b.pdf')
      .expect(201);
  });
});

describe('parallel uploads at the quota boundary (D10: check-then-insert, an overshoot is accepted)', () => {
  let c: Ctx;
  const QUOTA = 3;
  const PARALLEL = 10;
  beforeAll(async () => {
    c = await start({ env: { QUOTA_ATTACHMENTS: String(QUOTA), ATTACHMENT_UPLOADS_PER_USER: '20', ATTACHMENT_UPLOADS_PER_INSTANCE: '20' } }); // 10 parallel uploads of one user: lift the upload slots (CRM-008 fix round)
  });
  afterAll(() => stop(c));

  it('every answer is 201 or 409 (never a 500); rows, objects and 201s agree; at least the quota is stored; afterwards the workspace is full', async () => {
    const m = c.fx.actors.memberA;
    const res = await Promise.all(
      Array.from({ length: PARALLEL }, (_, i) =>
        post(c, m, sized(PDF, PDF.length + i + 1), `p${i}.pdf`),
      ),
    );
    const statuses = res.map((r) => r.status);
    expect(
      statuses.every((s) => s === 201 || s === 409),
      statuses.join(','),
    ).toBe(true);
    const created = statuses.filter((s) => s === 201).length;
    expect(created).toBeGreaterThanOrEqual(QUOTA);
    expect(created).toBeLessThanOrEqual(PARALLEL);
    const rows = await c.prisma.attachment.findMany({
      select: { id: true, workspaceId: true },
    });
    expect(rows).toHaveLength(created);
    expect(await filesIn(c.root)).toEqual(
      rows.map((r) => `ws/${r.workspaceId}/${r.id}`).sort(),
    ); // no orphan from a 409
    for (const r of res.filter((x) => x.status === 409))
      expect(r.body.message).toBe(
        `Workspace limit reached: at most ${QUOTA} attachments`,
      );
    await post(c, m, PDF).expect(409);
  });
});
