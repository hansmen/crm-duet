import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const CLEANUP_BATCH_SIZE = 1000;
export const CLEANUP_MAX_BATCHES = 50;
const DAY_MS = 86_400_000;

/**
 * CRM-028: removes sessions that were revoked or expired more than SESSION_RETENTION_DAYS ago; their refresh tokens go
 * with them (FK ON DELETE CASCADE). Batches `DELETE ... WHERE id IN (SELECT ... LIMIT n)` keep each statement short, and a
 * run stops after CLEANUP_MAX_BATCHES (the next tick continues). No Redis/BullMQ yet (M8): a `setInterval` that is
 * `unref`'d, never overlaps itself, and is off in tests or with SESSION_CLEANUP_ENABLED=false.
 */
@Injectable()
export class SessionCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SessionCleanupService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('SESSION_CLEANUP_ENABLED', { infer: true }) || this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    const every = this.config.get('SESSION_CLEANUP_INTERVAL_MINUTES', { infer: true }) * 60_000;
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Whether the timer is armed (for tests). */
  get scheduled(): boolean {
    return this.timer !== undefined;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const deleted = await this.cleanup();
      if (deleted > 0) this.logger.log(`Removed ${deleted} old sessions`);
    } catch (err) {
      // Name only: a database error can carry values.
      this.logger.error(`Session cleanup failed: ${err instanceof Error ? err.name : 'unknown'}`);
    } finally {
      this.running = false;
    }
  }

  /** Deletes old sessions and expired password reset tokens in batches; returns how many rows were deleted. */
  async cleanup(now: Date = new Date(), batchSize: number = CLEANUP_BATCH_SIZE): Promise<number> {
    const cutoff = new Date(now.getTime() - this.config.get('SESSION_RETENTION_DAYS', { infer: true }) * DAY_MS);
    let total = 0;
    for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
      const n = await this.prisma.$executeRaw`
        DELETE FROM sessions WHERE id IN (
          SELECT id FROM sessions
          WHERE (revoked_at IS NOT NULL AND revoked_at < ${cutoff}) OR expires_at < ${cutoff}
          LIMIT ${batchSize})`;
      total += n;
      if (n < batchSize) break;
    }
    // CRM-024: password reset tokens, deleted SESSION_RETENTION_DAYS after their link expired (used or not); the rows have no other use.
    for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
      const n = await this.prisma.$executeRaw`
        DELETE FROM password_reset_tokens WHERE id IN (
          SELECT id FROM password_reset_tokens WHERE expires_at < ${cutoff} LIMIT ${batchSize})`;
      total += n;
      if (n < batchSize) break;
    }
    return total;
  }
}
