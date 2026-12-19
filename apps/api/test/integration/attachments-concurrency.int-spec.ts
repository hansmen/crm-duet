import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AttachmentsService } from '../../src/attachments/attachments.service.js';
import type { Env } from '../../src/config/env.schema.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { LocalDriver } from '../../src/storage/local.driver.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { filesIn, PDF } from '../support/attachments.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';
import { createDeal } from '../support/deals.js';
import { seedPipeline } from '../support/pipelines.js';

const ROUNDS = 10;

/** CRM-008 AC23: the races of soft delete and restore against PostgreSQL through the service. Every outcome outside the allowed pairs (a raw Prisma error would be a 500) fails. */
describe('attachments races against PostgreSQL (CRM-008, ADR 0006)', () => {
  let prisma: PrismaService;
  let service: AttachmentsService;
  let root: string;
  let ctx: WorkspaceContext;
  let adminCtx: WorkspaceContext;
  let workspaceId: string;
  let uploaderId: string;
  let adminId: string;
  let dealId: string;

  beforeAll(async () => {
    prisma = createTestPrisma();
    root = await mkdtemp(path.join(tmpdir(), 'crm-att-race-'));
    const config = new ConfigService<Env, true>({ QUOTA_ATTACHMENTS: 1000, QUOTA_ATTACHMENT_BYTES: 1_073_741_824, QUOTA_OWNER_ATTACHMENT_BYTES: 5_368_709_120, ATTACHMENT_TRASH_RETENTION_DAYS: 30 });
    service = new AttachmentsService(prisma, config, await LocalDriver.create(root));
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await rm(path.join(root, 'ws'), { recursive: true, force: true });
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    uploaderId = (await prisma.user.create({ data: { email: `up-${randomUUID()}@race.test` } })).id;
    adminId = (await prisma.user.create({ data: { email: `ad-${randomUUID()}@race.test` } })).id;
    await prisma.membership.createMany({ data: [{ workspaceId, userId: uploaderId, role: 'member' }, { workspaceId, userId: adminId, role: 'admin' }] });
    ctx = { workspaceId, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
    adminCtx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
    const p = await seedPipeline(prisma, workspaceId, `P-${randomUUID()}`, ['A']);
    dealId = (await createDeal(prisma, workspaceId, p.stages[0]!.id)).id;
  });

  type Outcome = { ok: true; value: unknown } | { ok: false; error: Error };
  const run = async (p: Promise<unknown>): Promise<Outcome> => p.then((value) => ({ ok: true as const, value }), (error: Error) => ({ ok: false as const, error }));
  const file = () => service.upload(ctx, uploaderId, { dealId }, { buffer: PDF, originalname: 'a.pdf' });

  it('DELETE || DELETE: exactly one 204 and one 404 (Attachment not found), never a 500', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const a = await file();
      const [x, y] = await Promise.all([run(service.remove(adminCtx, adminId, a.id)), run(service.remove(adminCtx, adminId, a.id))]);
      expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
      const failed = x.ok ? y : x;
      expect(!failed.ok && failed.error).toBeInstanceOf(NotFoundException);
      expect(!failed.ok && failed.error.message).toBe('Attachment not found');
      expect((await prisma.attachment.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).not.toBeNull();
    }
  });

  it('DELETE || restore of a deleted file: both outcomes are legal (200/204 or 404) and the final state is consistent; never a 500', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const a = await file();
      await service.remove(adminCtx, adminId, a.id);
      const [restore, del] = await Promise.all([run(service.restore(adminCtx, a.id)), run(service.remove(adminCtx, adminId, a.id))]);
      for (const o of [restore, del]) if (!o.ok) expect(o.error).toBeInstanceOf(NotFoundException);
      const row = await prisma.attachment.findUniqueOrThrow({ where: { id: a.id } });
      // restore ok -> (delete first 404: active) or (delete second: deleted again); restore 404 -> delete found it deleted (404 too) and it stays deleted
      if (!restore.ok) expect(row.deletedAt).not.toBeNull();
      if (restore.ok && !del.ok) expect(row.deletedAt).toBeNull();
    }
  });

  it('restore || restore of a deleted file: exactly one 200 and one 404; and a member who is not the uploader gets 403 on a file that is active', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const a = await file();
      await service.remove(adminCtx, adminId, a.id);
      const [x, y] = await Promise.all([run(service.restore(adminCtx, a.id)), run(service.restore(adminCtx, a.id))]);
      expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
      const failed = x.ok ? y : x;
      expect(!failed.ok && failed.error).toBeInstanceOf(NotFoundException);
      expect((await prisma.attachment.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).toBeNull();
      const [del, again] = await Promise.all([run(service.remove(ctx, randomUUID(), a.id)), run(service.restore(adminCtx, a.id))]);
      expect(!del.ok && del.error).toBeInstanceOf(ForbiddenException);
      expect(!again.ok && again.error).toBeInstanceOf(NotFoundException); // it is active: nothing to restore
    }
  });

  it('parallel uploads leave exactly one object per row and no orphans', async () => {
    const made = await Promise.all(Array.from({ length: 8 }, () => run(file())));
    expect(made.every((m) => m.ok)).toBe(true);
    const rows = await prisma.attachment.findMany({ select: { id: true } });
    expect(await filesIn(root)).toEqual(rows.map((r) => `ws/${workspaceId}/${r.id}`).sort());
  });
});
