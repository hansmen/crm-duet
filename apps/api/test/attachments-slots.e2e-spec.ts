import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import type { App } from 'supertest/types.js';
import { UploadSlotsGuard } from '../src/attachments/upload-slots.guard.js';
import { LocalDriver } from '../src/storage/local.driver.js';
import { STORAGE_DRIVER, type StorageDriver } from '../src/storage/storage.driver.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { filesIn, PDF } from './support/attachments.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, workspaceRequest, type Actor, type TenantFixture } from './support/tenancy.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(20);
  }
  throw new Error(`timeout: ${what}`);
}

interface Ctx {
  app: INestApplication<App>;
  server: App;
  prisma: PrismaService;
  root: string;
  fx: TenantFixture;
  dealId: string;
  port: number;
}
async function start(options: Parameters<typeof createTestApp>[0]): Promise<Ctx> {
  const { app, server, prisma, storageRoot } = await createTestApp(options);
  await resetDatabase(prisma);
  const fx = await createTenantFixture(server, prisma);
  const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.A.id, position: 0 } });
  const deal = await prisma.deal.create({ data: { workspaceId: fx.A.id, pipelineId: stage.pipelineId, stageId: stage.id, title: 'D' } });
  await app.listen(0, '127.0.0.1');
  return { app, server, prisma, root: storageRoot, fx, dealId: deal.id, port: ((app.getHttpServer() as http.Server).address() as AddressInfo).port };
}
const stop = async (c: Ctx) => {
  await c.fx.cleanup();
  await c.app.close();
};
const post = (c: Ctx, actor: Actor, bytes: Buffer = PDF, name = 'a.pdf') =>
  workspaceRequest(c.server, actor, 'post', c.fx.A.id, `/attachments?dealId=${c.dealId}`).attach('file', bytes, name);

/** An upload that announces `declared` bytes and sends only the start of them: the server keeps its slot while it waits for the rest. */
function slowUpload(c: Ctx, actor: Actor, declared = 5000) {
  const req = http.request({
    agent: false, // own socket: an early answer leaves the connection unusable for the next request
    host: '127.0.0.1',
    port: c.port,
    method: 'POST',
    path: `/v1/workspaces/${c.fx.A.id}/attachments?dealId=${c.dealId}`,
    headers: { Cookie: actor.cookie, 'Content-Type': 'multipart/form-data; boundary=b', 'Content-Length': String(declared) },
  });
  req.on('error', () => undefined); // our own destroy()
  req.write('--b\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF');
  return req;
}
/** One raw request; resolves with the status and headers of the answer. */
function raw(c: Ctx, actor: Actor, headers: Record<string, string>, chunked = false): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { agent: false, host: '127.0.0.1', port: c.port, method: 'POST', path: `/v1/workspaces/${c.fx.A.id}/attachments?dealId=${c.dealId}`, headers: { Cookie: actor.cookie, 'Content-Type': 'multipart/form-data; boundary=b', ...headers } },
      (res) => {
        let body = '';
        res.on('data', (d: Buffer) => (body += d.toString()));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    if (chunked) req.write('--b\r\n'); // no Content-Length: Node sends it chunked
    req.end();
  });
}

describe('upload slots and Content-Length pre-check (CRM-008 security fix, ADR 0012 point 8)', () => {
  let c: Ctx;
  let guard: UploadSlotsGuard;
  const LIMIT = 4096;
  const open: http.ClientRequest[] = [];
  beforeAll(async () => {
    c = await start({ storage: { maxBytes: LIMIT }, env: { ATTACHMENT_UPLOADS_PER_USER: '2', ATTACHMENT_UPLOADS_PER_INSTANCE: '3' } });
    guard = c.app.get(UploadSlotsGuard, { strict: false });
  });
  afterAll(() => stop(c));
  afterEach(async () => {
    for (const r of open.splice(0)) r.destroy();
    await until(() => guard.inFlight === 0, 'all slots released');
  });
  const hold = (actor: Actor) => {
    const r = slowUpload(c, actor);
    open.push(r);
    return r;
  };

  it('a request without Content-Length (chunked) is 411 and a Content-Length over the limit + overhead is 413, both before the body is read and without taking a slot', async () => {
    const m = c.fx.actors.memberA;
    const chunked = await raw(c, m, {}, true);
    expect(chunked.status).toBe(411);
    expect(JSON.parse(chunked.body)).toMatchObject({ statusCode: 411, message: 'Content-Length is required' });
    const big = await raw(c, m, { 'Content-Length': String(LIMIT + 64 * 1024 + 1) });
    expect(big.status).toBe(413); // the body was never sent
    expect(guard.inFlight).toBe(0);
    expect(await filesIn(c.root)).toEqual([]);
  });

  it('a 3rd parallel upload of one user is 429 with Retry-After; another user is not affected; a normal upload is a 201 once a slot is free', async () => {
    const m = c.fx.actors.memberA;
    hold(m);
    hold(m);
    await until(() => guard.inFlight === 2, 'two slots taken');
    const res = await post(c, m).expect(429);
    expect(res.body).toMatchObject({ statusCode: 429, message: 'Too many uploads in progress, try again later' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    await post(c, c.fx.actors.adminA).expect(201); // its own slots
    expect(guard.inFlight).toBe(2); // the 429 and the finished 201 hold nothing
  });

  it('a slot is released when the request is aborted (no leak), and by a finished one', async () => {
    const m = c.fx.actors.memberA;
    const a = hold(m);
    hold(m);
    await until(() => guard.inFlight === 2, 'two slots taken');
    await post(c, m).expect(429);
    a.destroy(); // the client goes away in the middle of the body
    await until(() => guard.inFlight === 1, 'the slot of the aborted request is free');
    await post(c, m).expect(201);
    for (let i = 0; i < 5; i++) await post(c, m).expect(201); // sequential uploads never accumulate
    expect(guard.inFlight).toBe(1);
  });

  it('the instance limit: the 4th upload of ANY user is 503 with Retry-After', async () => {
    hold(c.fx.actors.memberA);
    hold(c.fx.actors.memberA);
    hold(c.fx.actors.adminA);
    await until(() => guard.inFlight === 3, 'three slots taken');
    const res = await post(c, c.fx.actors.ownerA).expect(503);
    expect(res.body).toMatchObject({ statusCode: 503, message: 'The server is busy, try again later' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('the guard runs after the membership check: a non-member still gets 404 and takes no slot', async () => {
    await post(c, c.fx.actors.outsider).expect(404);
    expect(guard.inFlight).toBe(0);
  });
});

describe('a failing download (CRM-008 fix round, M2/M3)', () => {
  let c: Ctx;
  let mode: 'ok' | 'early' | 'mid' | 'size';
  let real: StorageDriver;
  let id: string;
  beforeAll(async () => {
    c = await start({
      overrides: (b) =>
        b.overrideProvider(STORAGE_DRIVER).useFactory({
          inject: [],
          factory: (): StorageDriver => ({
            put: (...a) => real.put(...a),
            delete: (...a) => real.delete(...a),
            list: (...a) => real.list(...a),
            get: async (key) => {
              const out = await real.get(key);
              if (mode === 'early') {
                out.stream.destroy();
                return { size: out.size, stream: new Readable({ read() { this.destroy(new Error('read failed')); } }) };
              }
              if (mode === 'mid') {
                out.stream.destroy();
                let sent = false;
                return {
                  size: out.size,
                  stream: new Readable({
                    read() {
                      if (!sent) {
                        sent = true;
                        this.push(PDF.subarray(0, 10));
                      } else setTimeout(() => this.destroy(new Error('read failed')), 20);
                    },
                  }),
                };
              }
              if (mode === 'size') return { stream: out.stream, size: (out.size ?? 0) + 1 };
              return out;
            },
          }),
        }),
    });
    real = await LocalDriver.create(c.root);
    mode = 'ok';
    id = ((await post(c, c.fx.actors.memberA).expect(201)).body as { id: string }).id;
  });
  afterAll(() => stop(c));
  const download = () => workspaceRequest(c.server, c.fx.actors.memberA, 'get', c.fx.A.id, `/attachments/${id}/content`);

  it('an error before the first chunk is a regular 500 of the filter, without the headers of the file', async () => {
    mode = 'early';
    const res = await download().ok(() => true);
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ statusCode: 500, error: 'INTERNAL_SERVER_ERROR', message: 'Internal server error' });
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.headers['content-type']).toMatch(/json/);
  });

  it('an error in the middle of the body breaks the connection (nothing that looks like a whole file), and the server keeps working', async () => {
    mode = 'mid';
    const outcome = await download().buffer(true).parse(((res: http.IncomingMessage, cb: (err: Error | null, body: unknown) => void) => {
      let n = 0;
      res.on('data', (d: Buffer) => (n += d.length));
      res.on('end', () => cb(null, { n, complete: res.complete }));
      res.on('error', (e: Error) => cb(e, null));
      res.on('close', () => cb(null, { n, complete: res.complete }));
    }) as never).then((r) => r.body as { n: number; complete: boolean }, (e: Error) => ({ n: -1, complete: false, e }));
    expect(outcome.complete).toBe(false);
    mode = 'ok';
    await download().expect(200);
  });

  it('M3: a stored object whose size differs from the row is a 500 without the headers of the file', async () => {
    mode = 'size';
    const res = await download().ok(() => true);
    expect(res.status).toBe(500);
    expect(res.headers['content-disposition']).toBeUndefined();
    mode = 'ok';
  });
});
