import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { App } from 'supertest/types.js';
import { AttachmentPurgeScheduler } from '../src/attachments/attachment-purge.scheduler.js';
import { AttachmentPurgeService } from '../src/attachments/attachment-purge.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { filesIn, PDF } from './support/attachments.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import { createTenantFixture, workspaceRequest, type Actor, type TenantFixture } from './support/tenancy.js';

const DAY = 86_400_000;
const ATT_404 = { statusCode: 404, error: 'NOT_FOUND', message: 'Attachment not found' };
const sized = (n: number) => Buffer.concat([PDF, Buffer.alloc(n - PDF.length, 0x20)]);

/** CRM-042 (purge of the trash, orphan sweep) and CRM-043 (quota per owner account). Tests call the services directly: the schedulers are off under NODE_ENV=test. */
describe('attachment purge, orphan sweep and owner quota (CRM-042, CRM-043)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let root: string;
  let fx: TenantFixture;
  let purge: AttachmentPurgeService;
  let dealId: string;

  beforeAll(async () => {
    ({ app, prisma, server, storageRoot: root } = await createTestApp({ env: { QUOTA_OWNER_ATTACHMENT_BYTES: '1048576', ATTACHMENT_ORPHAN_SWEEP_ENABLED: 'true' } }));
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.A.id, position: 0 } });
    dealId = (await createDeal(prisma, fx.A.id, stage.id, 'Deal')).id;
    purge = app.get(AttachmentPurgeService);
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.attachment.deleteMany();
    await rm(path.join(root, 'ws'), { recursive: true, force: true });
  });

  const api = (actor: Actor, method: 'get' | 'post' | 'delete', p = '', ws = fx.A.id) => workspaceRequest(server, actor, method, ws, `/attachments${p}`);
  const upload = async (bytes = PDF) => (await api(fx.actors.memberA, 'post', `?dealId=${dealId}`).attach('file', bytes, 'a.pdf').expect(201)).body as { id: string };
  const trash = async (id: string, daysAgo: number) => {
    await prisma.attachment.update({ where: { id }, data: { deletedAt: new Date(Date.now() - daysAgo * DAY) } });
  };

  describe('purge of the trash', () => {
    it('removes bytes AND row of files deleted more than 30 days ago; keeps newer ones and active ones', async () => {
      const old = await upload();
      const fresh = await upload();
      const active = await upload();
      await trash(old.id, 31);
      await trash(fresh.id, 29);
      expect(await purge.purgeExpired()).toEqual({ purged: 1, failed: 0 });
      expect(await filesIn(root)).toEqual([`ws/${fx.A.id}/${active.id}`, `ws/${fx.A.id}/${fresh.id}`].sort());
      expect((await prisma.attachment.findMany({ select: { id: true } })).map((r) => r.id).sort()).toEqual([active.id, fresh.id].sort());
    });

    it('is idempotent and survives a crash between the two steps (bytes gone, row left): the next run finishes it', async () => {
      const a = await upload();
      await trash(a.id, 40);
      await rm(path.join(root, 'ws', fx.A.id, a.id)); // the process died after the object was deleted
      expect(await purge.purgeExpired()).toEqual({ purged: 1, failed: 0 });
      expect(await prisma.attachment.count()).toBe(0);
      expect(await purge.purgeExpired()).toEqual({ purged: 0, failed: 0 });
    });

    it('works in batches: more rows than one batch are all purged within a run', async () => {
      const ids = [await upload(), await upload(), await upload()];
      for (const i of ids) await trash(i.id, 31);
      expect(await purge.purgeExpired(new Date(), 2)).toEqual({ purged: 3, failed: 0 });
      expect(await prisma.attachment.count()).toBe(0);
    });

    it('restore past the retention window is 404 (the row is still there until the job runs); inside the window it works', async () => {
      const gone = await upload();
      const kept = await upload();
      await trash(gone.id, 31);
      await trash(kept.id, 29);
      expect((await api(fx.actors.adminA, 'post', `/${gone.id}/restore`).expect(404)).body).toMatchObject(ATT_404);
      expect(await prisma.attachment.count({ where: { id: gone.id } })).toBe(1);
      await api(fx.actors.adminA, 'post', `/${kept.id}/restore`).expect(200);
    });

    it('the trash lists only restorable files and shows purgeAt = deletedAt + 30 days; an active file has purgeAt null', async () => {
      const gone = await upload();
      const kept = await upload();
      const active = await upload();
      await trash(gone.id, 31);
      await trash(kept.id, 10);
      const res = await api(fx.actors.adminA, 'get', `?dealId=${dealId}&deleted=only`).expect(200);
      expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([kept.id]);
      const row = await prisma.attachment.findFirstOrThrow({ where: { id: kept.id } });
      expect(res.body.items[0].purgeAt).toBe(new Date(row.deletedAt!.getTime() + 30 * DAY).toISOString());
      expect(res.body.total).toBe(1);
      const list = await api(fx.actors.adminA, 'get', `?dealId=${dealId}`).expect(200);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0]).toMatchObject({ id: active.id, purgeAt: null });
    });
  });

  describe('orphan sweep', () => {
    const plant = async (workspaceId: string, id: string, ageHours: number) => {
      const dir = path.join(root, 'ws', workspaceId);
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, id);
      await writeFile(file, 'x');
      const t = new Date(Date.now() - ageHours * 3_600_000);
      await utimes(file, t, t);
      return `ws/${workspaceId}/${id}`;
    };

    it('deletes old objects without a row; keeps objects with a row (deleted rows too) and objects younger than 24 h', async () => {
      const withRow = await upload();
      const inTrash = await upload();
      await trash(inTrash.id, 5);
      for (const r of [withRow, inTrash]) {
        const t = new Date(Date.now() - 100 * 3_600_000);
        await utimes(path.join(root, 'ws', fx.A.id, r.id), t, t);
      }
      const orphanOld = await plant(fx.A.id, randomUUID(), 25);
      const orphanOtherWs = await plant(randomUUID(), randomUUID(), 48);
      const orphanYoung = await plant(fx.A.id, randomUUID(), 1);
      const result = await purge.sweepOrphans({ maxFraction: 1 });
      expect(result).toMatchObject({ scanned: 5, deleted: 2 });
      expect(result.nextCursor).toBeUndefined();
      const left = await filesIn(root);
      expect(left).not.toContain(orphanOld);
      expect(left).not.toContain(orphanOtherWs);
      expect(left).toEqual([orphanYoung, `ws/${fx.A.id}/${withRow.id}`, `ws/${fx.A.id}/${inTrash.id}`].sort());
    });

    it('an object whose id belongs to ANOTHER workspace is still an orphan (the row must match workspace and id)', async () => {
      const a = await upload();
      const ghost = await plant(randomUUID(), a.id, 30);
      await purge.sweepOrphans({ maxFraction: 1 });
      expect(await filesIn(root)).toEqual([`ws/${fx.A.id}/${a.id}`]);
      expect(await filesIn(root)).not.toContain(ghost);
    });

    it('is resumable: a small batch returns a cursor, and the following run continues after it', async () => {
      for (let i = 0; i < 3; i++) await plant(fx.A.id, randomUUID(), 30);
      const first = await purge.sweepOrphans({ batchSize: 1, maxFraction: 1 });
      expect(first.scanned).toBeGreaterThan(0);
      let cursor = first.nextCursor;
      let guard = 0;
      while (cursor && guard++ < 10) cursor = (await purge.sweepOrphans({ cursor, batchSize: 1, maxFraction: 1 })).nextCursor;
      expect(await filesIn(root)).toEqual([]);
    });
  });

  describe('scheduler', () => {
    it('is off under NODE_ENV=test even though the worker flag is on', () => {
      expect(app.get(AttachmentPurgeScheduler).enabled).toBe(false);
    });
  });

  describe('quota per owner account (CRM-043)', () => {
    it('counts all workspaces owned by the same account, deleted files included; another owner is not affected', async () => {
      // the account of A is its oldest owner (the fixture back-dates memberships, so that is not necessarily ownerA); W2 has the same account
      const account = await prisma.membership.findFirstOrThrow({ where: { workspaceId: fx.A.id, role: 'owner' }, orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }] });
      const ownerA = await prisma.user.findFirstOrThrow({ where: { email: fx.actors.ownerA.email } });
      const w2 = await prisma.workspace.create({ data: { name: 'W2' } });
      await prisma.membership.create({ data: { workspaceId: w2.id, userId: account.userId, role: 'owner' } });
      if (ownerA.id !== account.userId) await prisma.membership.create({ data: { workspaceId: w2.id, userId: ownerA.id, role: 'admin' } });
      const company = await prisma.company.create({ data: { workspaceId: w2.id, name: 'C' } });
      const toW2 = (actor: Actor, bytes: Buffer) => workspaceRequest(server, actor, 'post', w2.id, `/attachments?companyId=${company.id}`).attach('file', bytes, 'a.pdf');

      const big = await upload(sized(600_000));
      await toW2(fx.actors.ownerA, sized(600_000)).expect(409).then((r) => expect(r.body.message).toMatch(/^Account limit reached/));
      await api(fx.actors.memberA, 'delete', `/${big.id}`).expect(204); // deleted bytes still count
      await toW2(fx.actors.ownerA, sized(600_000)).expect(409);
      await toW2(fx.actors.ownerA, sized(400_000)).expect(201); // 1 000 000 <= cap
      // the other account (ownerB, workspace B) is not touched by ownerA's usage
      const stage = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id, position: 0 } });
      const dealB = await createDeal(prisma, fx.B.id, stage.id, 'DB');
      await workspaceRequest(server, fx.actors.ownerB, 'post', fx.B.id, `/attachments?dealId=${dealB.id}`).attach('file', sized(600_000), 'b.pdf').expect(201);
      // after the purge the bytes are free again
      await trash(big.id, 31);
      await purge.purgeExpired();
      await toW2(fx.actors.ownerA, sized(700_000)).expect(409); // 400 000 + 700 000 > cap
      await toW2(fx.actors.ownerA, sized(600_000)).expect(201); // 400 000 + 600 000 <= cap: the purged file no longer counts
    });
  });
});
