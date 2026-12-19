import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { attachmentKey, STORAGE_DRIVER, type StorageDriver } from '../storage/storage.driver.js';
import { trashCutoff } from './attachment-retention.js';

const HOUR_MS = 3_600_000;
/** A run handles at most this many batches (the next run continues): bounds the time of one job. */
export const MAX_BATCHES_PER_RUN = 10;

export interface PurgeResult {
  purged: number;
  failed: number;
}

export interface SweepResult {
  scanned: number;
  deleted: number;
  /** Continue here in the next run; undefined = the whole `ws/` prefix was walked (start over next time). */
  nextCursor: string | undefined;
}

const errorName = (e: unknown): string => (e instanceof Error ? e.name : 'unknown');

/**
 * CRM-042 (design.md): permanent removal of the attachment trash and the sweep of orphan objects. Both are idempotent and
 * safe to run in parallel (several instances) or to be killed at any moment; they are called by the BullMQ job handlers
 * and, directly, by tests. Cross-workspace by nature (maintenance), so no `scoped()`: every statement is keyed by id.
 * Logs carry counts and error names only (no keys, no file names).
 */
@Injectable()
export class AttachmentPurgeService {
  private readonly logger = new Logger(AttachmentPurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(STORAGE_DRIVER) private readonly driver: StorageDriver,
  ) {}

  /**
   * Order: (1) read a batch of rows deleted before the cutoff, (2) delete the OBJECT (idempotent), (3) delete the ROW
   * (only if it is still past the cutoff). A crash after (2) leaves a row without bytes that is already unrestorable
   * (restore refuses it) and is finished by the next run; a crash before (2) loses nothing. The reverse order would
   * leave bytes nobody references. A storage error skips that row (retried next run) and never stops the batch.
   */
  async purgeExpired(now: Date = new Date(), batchSize: number = this.config.get('ATTACHMENT_PURGE_BATCH_SIZE', { infer: true })): Promise<PurgeResult> {
    const cutoff = trashCutoff(now, this.config.get('ATTACHMENT_TRASH_RETENTION_DAYS', { infer: true }));
    const result: PurgeResult = { purged: 0, failed: 0 };
    let after: string | undefined;
    for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
      // keyset by id inside one run: a row that keeps failing cannot starve the rows behind it
      const rows = await this.prisma.attachment.findMany({
        where: { deletedAt: { lt: cutoff }, ...(after ? { id: { gt: after } } : {}) },
        select: { id: true, workspaceId: true },
        orderBy: { id: 'asc' },
        take: batchSize,
      });
      for (const r of rows) {
        try {
          await this.driver.delete(attachmentKey(r.workspaceId, r.id));
          await this.prisma.attachment.deleteMany({ where: { id: r.id, workspaceId: r.workspaceId, deletedAt: { lt: cutoff } } });
          result.purged += 1;
        } catch (err) {
          result.failed += 1;
          this.logger.warn(`Purge of attachment ${r.id} failed: ${errorName(err)}`);
        }
      }
      if (rows.length < batchSize) break;
      after = rows[rows.length - 1]!.id;
    }
    if (result.purged + result.failed > 0) this.logger.log(`Attachment purge: ${result.purged} removed, ${result.failed} failed`);
    return result;
  }

  /**
   * Objects under `ws/` that no row (deleted rows included) refers to and that are older than ATTACHMENT_ORPHAN_MIN_AGE_HOURS
   * (an upload writes the bytes first and the row a moment later). Scans at most `maxObjects` per run, resumable by cursor.
   */
  async sweepOrphans(
    now: Date = new Date(),
    cursor?: string,
    batchSize: number = this.config.get('ATTACHMENT_PURGE_BATCH_SIZE', { infer: true }),
  ): Promise<SweepResult> {
    const olderThan = now.getTime() - this.config.get('ATTACHMENT_ORPHAN_MIN_AGE_HOURS', { infer: true }) * HOUR_MS;
    const result: SweepResult = { scanned: 0, deleted: 0, nextCursor: cursor };
    for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
      const page = await this.driver.list('ws/', { limit: batchSize, ...(result.nextCursor ? { cursor: result.nextCursor } : {}) });
      result.scanned += page.objects.length;
      const old = page.objects.filter((o) => o.lastModified.getTime() < olderThan).map((o) => ({ key: o.key, ...parseKey(o.key) }));
      if (old.length > 0) {
        const known = await this.prisma.attachment.findMany({ where: { id: { in: old.map((o) => o.id) } }, select: { id: true, workspaceId: true } });
        const has = new Set(known.map((k) => `${k.workspaceId}/${k.id}`));
        for (const o of old) {
          if (has.has(`${o.workspaceId}/${o.id}`)) continue;
          try {
            await this.driver.delete(o.key);
            result.deleted += 1;
          } catch (err) {
            this.logger.warn(`Orphan sweep: delete failed: ${errorName(err)}`);
          }
        }
      }
      result.nextCursor = page.nextCursor;
      if (!page.nextCursor) break;
    }
    if (result.deleted > 0) this.logger.log(`Orphan sweep: ${result.deleted} of ${result.scanned} scanned objects removed`);
    return result;
  }
}

/** `ws/<workspaceId>/<attachmentId>` (the driver returns only keys of this shape). */
function parseKey(key: string): { workspaceId: string; id: string } {
  const [, workspaceId, id] = key.split('/') as [string, string, string];
  return { workspaceId, id };
}
