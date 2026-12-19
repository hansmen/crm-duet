import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { LocalDriver } from '../src/storage/local.driver.js';
import { STORAGE_DRIVER, type StorageDriver } from '../src/storage/storage.driver.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { filesIn, installAttachmentFault, PDF, PNG, uninstallAttachmentFault } from './support/attachments.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, workspaceRequest, type Actor, type TenantFixture } from './support/tenancy.js';

/** CRM-008: size limit, quotas, compensation (D8) and the write rate limit, each with its own app (own env, own storage directory). */
interface Ctx {
  app: INestApplication<App>;
  server: App;
  prisma: PrismaService;
  root: string;
  fx: TenantFixture;
  dealId: string;
}
async function start(options: Parameters<typeof createTestApp>[0]): Promise<Ctx> {
  const { app, server, prisma, storageRoot } = await createTestApp(options);
  await resetDatabase(prisma);
  const fx = await createTenantFixture(server, prisma);
  const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.A.id, position: 0 } });
  const deal = await prisma.deal.create({ data: { workspaceId: fx.A.id, pipelineId: stage.pipelineId, stageId: stage.id, title: 'D' } });
  return { app, server, prisma, root: storageRoot, fx, dealId: deal.id };
}
const post = (c: Ctx, actor: Actor, bytes: Buffer, name = 'a.pdf', query = `dealId=${c.dealId}`) =>
  workspaceRequest(c.server, actor, 'post', c.fx.A.id, `/attachments?${query}`).attach('file', bytes, name);
const stop = async (c: Ctx) => {
  await c.fx.cleanup();
  await c.app.close();
};

describe('size limit (AC4)', () => {
  let c: Ctx;
  const LIMIT = 4096;
  beforeAll(async () => {
    c = await start({ storage: { maxBytes: LIMIT } });
  });
  afterAll(() => stop(c));

  it('a file over the limit -> 413 and nothing stored; exactly the limit -> 201', async () => {
    const at = (n: number) => Buffer.concat([PDF, Buffer.alloc(n - PDF.length, 0x20)]);
    const big = await post(c, c.fx.actors.memberA, at(LIMIT + 1)).expect(413);
    expect(big.body).toMatchObject({ statusCode: 413, error: 'PAYLOAD_TOO_LARGE' });
    expect(await filesIn(c.root)).toEqual([]);
    expect(await c.prisma.attachment.count()).toBe(0);
    await post(c, c.fx.actors.memberA, at(LIMIT)).expect(201);
    expect(await filesIn(c.root)).toHaveLength(1);
  });
});

describe('quota of files (AC9)', () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await start({ env: { QUOTA_ATTACHMENTS: '2' } });
  });
  afterAll(() => stop(c));

  it('the 3rd file -> 409; a deleted file still counts; another workspace is not affected; the rejected bytes are not stored', async () => {
    const m = c.fx.actors.memberA;
    const first = (await post(c, m, PDF).expect(201)).body as { id: string };
    await post(c, m, PNG, 'b.png').expect(201);
    const res = await post(c, m, PDF).expect(409);
    expect(res.body).toMatchObject({ statusCode: 409, message: 'Workspace limit reached: at most 2 attachments' });
    expect(await filesIn(c.root)).toHaveLength(2);
    await workspaceRequest(c.server, m, 'delete', c.fx.A.id, `/attachments/${first.id}`).expect(204);
    await post(c, m, PDF).expect(409); // soft delete does not free the place (D10)
    // workspace B (owned by ownerB) has its own quota
    const stageB = await c.prisma.stage.findFirstOrThrow({ where: { workspaceId: c.fx.B.id, position: 0 } });
    const dealB = await c.prisma.deal.create({ data: { workspaceId: c.fx.B.id, pipelineId: stageB.pipelineId, stageId: stageB.id, title: 'B' } });
    await workspaceRequest(c.server, c.fx.actors.ownerB, 'post', c.fx.B.id, `/attachments?dealId=${dealB.id}`).attach('file', PDF, 'a.pdf').expect(201);
  });
});

describe('quota of bytes (AC10)', () => {
  let c: Ctx;
  const CAP = 1_048_576; // the smallest QUOTA_ATTACHMENT_BYTES the schema allows
  beforeAll(async () => {
    c = await start({ env: { QUOTA_ATTACHMENT_BYTES: String(CAP) } });
  });
  afterAll(() => stop(c));

  it('sum + new file over the cap -> 409 `storage is full`; exactly the cap -> 201', async () => {
    const m = c.fx.actors.memberA;
    const sized = (n: number) => Buffer.concat([PDF, Buffer.alloc(n - PDF.length, 0x20)]);
    await post(c, m, sized(CAP - 100)).expect(201);
    const res = await post(c, m, sized(101)).expect(409);
    expect(res.body.message).toBe('Workspace limit reached: attachment storage is full (deleted files count until purged)');
    expect(await filesIn(c.root)).toHaveLength(1);
    await post(c, m, sized(100)).expect(201); // exactly the cap
    await post(c, m, PNG, 'x.png').expect(409);
  });
});

describe('consistency of the database and the storage (AC11, D8)', () => {
  let c: Ctx;
  const failing: StorageDriver = {
    put: () => Promise.reject(new Error('disk full')),
    get: () => Promise.reject(new Error('unused')),
    delete: () => Promise.resolve(),
    list: () => Promise.resolve({ objects: [] }),
  };
  let failPut = false;
  let real: StorageDriver;
  beforeAll(async () => {
    c = await start({
      overrides: (b) =>
        b.overrideProvider(STORAGE_DRIVER).useFactory({
          inject: [],
          factory: () => ({
            put: (...a: Parameters<StorageDriver['put']>) => (failPut ? failing.put(...a) : real.put(...a)),
            get: (...a: Parameters<StorageDriver['get']>) => real.get(...a),
            delete: (...a: Parameters<StorageDriver['delete']>) => real.delete(...a),
          }),
        }),
    });
  });
  afterAll(async () => {
    await uninstallAttachmentFault(c.prisma);
    await stop(c);
  });

  it('a failing INSERT -> 500 and the object is deleted; a failing put -> 500 and no row', async () => {
    real = await LocalDriver.create(c.root); // the same directory as the app's storage
    const m = c.fx.actors.memberA;
    await installAttachmentFault(c.prisma);
    const res = await post(c, m, PDF).expect(500);
    expect(res.body).toMatchObject({ statusCode: 500, message: 'Internal server error' });
    await uninstallAttachmentFault(c.prisma);
    expect(await filesIn(c.root)).toEqual([]);
    expect(await c.prisma.attachment.count()).toBe(0);

    failPut = true;
    await post(c, m, PDF).expect(500);
    failPut = false;
    expect(await c.prisma.attachment.count()).toBe(0);
    expect(await filesIn(c.root)).toEqual([]);
    await post(c, m, PDF).expect(201); // the app still works
  });
});

describe('write rate limit (AC12)', () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await start({ throttle: true, env: { WRITE_RATE_LIMIT: '3', WRITE_RATE_WINDOW_SECONDS: '60' } });
  });
  afterAll(() => stop(c));

  it('an upload is a write: the 4th is a 429 and its bytes are not stored', async () => {
    const m = c.fx.actors.memberA;
    for (let i = 0; i < 3; i++) await post(c, m, PDF).expect(201);
    const res = await post(c, m, PDF).expect(429);
    expect(res.body).toMatchObject({ statusCode: 429 });
    expect(await filesIn(c.root)).toHaveLength(3);
  });
});
