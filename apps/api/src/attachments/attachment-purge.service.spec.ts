import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { Env } from '../config/env.schema.js';
import { guardedPrisma } from '../../test/support/prisma-fake.js';
import { attachmentKey, type StorageDriver } from '../storage/storage.driver.js';
import { AttachmentPurgeService } from './attachment-purge.service.js';

const NOW = new Date('2026-12-19T12:00:00Z');
const WS = randomUUID();
const config = new ConfigService<Env, true>({ ATTACHMENT_TRASH_RETENTION_DAYS: 30, ATTACHMENT_ORPHAN_MIN_AGE_HOURS: 24, ATTACHMENT_PURGE_BATCH_SIZE: 2 });

function setup(rows: { id: string; workspaceId: string }[][] = [[]]) {
  const order: string[] = [];
  const driver = {
    put: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(async (key: string) => void order.push(`object ${key}`)),
    list: vi.fn(),
  } satisfies StorageDriver;
  const queue = [...rows];
  const findMany = vi.fn(async (_args: { where: unknown; take?: number }) => queue.shift() ?? []);
  const deleteMany = vi.fn(async (args: { where: { id: string } }) => {
    order.push(`row ${args.where.id}`);
    return { count: 1 };
  });
  const { prisma } = guardedPrisma({ attachment: { findMany, deleteMany } });
  return { service: new AttachmentPurgeService(prisma, config, driver), driver, findMany, deleteMany, order };
}

describe('AttachmentPurgeService.purgeExpired (CRM-042)', () => {
  it('selects rows deleted BEFORE now - 30 days, deletes the object first and the row second, guarded by the cutoff', async () => {
    const a = { id: randomUUID(), workspaceId: WS };
    const h = setup([[a]]);
    await expect(h.service.purgeExpired(NOW)).resolves.toEqual({ purged: 1, failed: 0 });
    const cutoff = new Date(NOW.getTime() - 30 * 86_400_000);
    expect(h.findMany.mock.calls[0]![0]).toMatchObject({ where: { deletedAt: { lt: cutoff } }, take: 2 });
    expect(h.deleteMany).toHaveBeenCalledWith({ where: { id: a.id, workspaceId: WS, deletedAt: { lt: cutoff } } });
    expect(h.order).toEqual([`object ${attachmentKey(WS, a.id)}`, `row ${a.id}`]);
  });

  it('a storage error keeps THAT row (nothing lost, retried next run) and the batch goes on', async () => {
    const [a, b] = [{ id: randomUUID(), workspaceId: WS }, { id: randomUUID(), workspaceId: WS }];
    const h = setup([[a, b]]);
    h.driver.delete.mockRejectedValueOnce(new Error('boom /secret/path'));
    await expect(h.service.purgeExpired(NOW)).resolves.toEqual({ purged: 1, failed: 1 });
    expect(h.deleteMany).toHaveBeenCalledTimes(1);
    expect(h.deleteMany.mock.calls[0]![0].where.id).toBe(b.id);
  });

  it('continues with the next batch after the last id and stops at a short batch', async () => {
    const r = [1, 2, 3].map(() => ({ id: randomUUID(), workspaceId: WS })).sort((x, y) => (x.id < y.id ? -1 : 1));
    const h = setup([[r[0]!, r[1]!], [r[2]!]]);
    await expect(h.service.purgeExpired(NOW)).resolves.toEqual({ purged: 3, failed: 0 });
    expect(h.findMany.mock.calls[1]![0]).toMatchObject({ where: { id: { gt: r[1]!.id } } });
    expect(h.findMany).toHaveBeenCalledTimes(2);
  });

  it('nothing to do -> no object and no row is touched', async () => {
    const h = setup([[]]);
    await expect(h.service.purgeExpired(NOW)).resolves.toEqual({ purged: 0, failed: 0 });
    expect(h.driver.delete).not.toHaveBeenCalled();
  });
});

describe('AttachmentPurgeService.sweepOrphans (CRM-042)', () => {
  const old = new Date(NOW.getTime() - 25 * 3_600_000);
  const young = new Date(NOW.getTime() - 3_600_000);

  it('deletes only old objects without a row (workspace AND id must match); never touches young ones', async () => {
    const known = { id: randomUUID(), workspaceId: WS };
    const orphan = { id: randomUUID(), workspaceId: WS };
    const youngOrphan = { id: randomUUID(), workspaceId: WS };
    const h = setup([[known]]);
    const key = (o: { id: string; workspaceId: string }) => attachmentKey(o.workspaceId, o.id);
    h.driver.list.mockResolvedValueOnce({ objects: [{ key: key(known), lastModified: old }, { key: key(orphan), lastModified: old }, { key: key(youngOrphan), lastModified: young }] });
    await expect(h.service.sweepOrphans(NOW)).resolves.toEqual({ scanned: 3, deleted: 1, nextCursor: undefined });
    expect(h.driver.delete).toHaveBeenCalledTimes(1);
    expect(h.driver.delete).toHaveBeenCalledWith(key(orphan));
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ id: { in: [known.id, orphan.id] } });
  });

  it('a row of ANOTHER workspace with the same id does not protect the object', async () => {
    const id = randomUUID();
    const h = setup([[{ id, workspaceId: randomUUID() }]]);
    h.driver.list.mockResolvedValueOnce({ objects: [{ key: attachmentKey(WS, id), lastModified: old }] });
    await expect(h.service.sweepOrphans(NOW)).resolves.toMatchObject({ deleted: 1 });
  });

  it('follows the cursor across pages, returns the cursor when the run limit stops it, and survives a failing delete', async () => {
    const [x, y] = [randomUUID(), randomUUID()];
    const h = setup([[], []]);
    h.driver.list
      .mockResolvedValueOnce({ objects: [{ key: attachmentKey(WS, x), lastModified: old }], nextCursor: 'c1' })
      .mockResolvedValueOnce({ objects: [{ key: attachmentKey(WS, y), lastModified: old }] });
    h.driver.delete.mockRejectedValueOnce(new Error('x'));
    const r = await h.service.sweepOrphans(NOW, 'c0', 1);
    expect(h.driver.list.mock.calls.map((c) => c[1])).toEqual([{ limit: 1, cursor: 'c0' }, { limit: 1, cursor: 'c1' }]);
    expect(r).toEqual({ scanned: 2, deleted: 1, nextCursor: undefined });
  });
});
