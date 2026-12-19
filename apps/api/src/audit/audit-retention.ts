import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MaintenanceJobs } from '../queue/maintenance-jobs.js';
import { JOB_AUDIT_RETENTION } from '../queue/queue.constants.js';

const BATCH_SIZE = 1000;
const MAX_BATCHES = 50;

/**
 * Deletes audit events older than AUDIT_RETENTION_DAYS (the database clock), in batches: the ONLY code that deletes events
 * (besides the cascade of a deleted workspace). Registered as the `audit-retention` job of the maintenance queue.
 */
@Injectable()
export class AuditRetention implements OnModuleInit {
  private readonly logger = new Logger(AuditRetention.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: MaintenanceJobs,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit(): void {
    this.jobs.register({
      name: JOB_AUDIT_RETENTION,
      everyMs: this.config.get('AUDIT_RETENTION_INTERVAL_MINUTES', { infer: true }) * 60_000,
      run: () => this.purgeExpired(),
    });
  }

  async purgeExpired(batchSize: number = BATCH_SIZE): Promise<number> {
    const days = this.config.get('AUDIT_RETENTION_DAYS', { infer: true });
    let total = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
      // audit_events refuses DELETE unless this transaction says it is the retention job (CRM-048 S0). A batch, not an
      // interactive transaction: the setting is transaction-local (set_config(.., true) = SET LOCAL).
      const [, n] = await this.prisma.$transaction([
        this.prisma.$executeRaw`SELECT set_config('crm.audit_purge', 'on', true)`,
        this.prisma.$executeRaw`
          DELETE FROM audit_events
          WHERE id IN (SELECT id FROM audit_events WHERE created_at < now() - make_interval(days => ${days}::int) LIMIT ${batchSize}::int)`,
      ]);
      total += n;
      if (n < batchSize) break;
    }
    if (total > 0) this.logger.log(`Audit retention: ${total} events older than ${days} days removed`);
    return total;
  }
}
