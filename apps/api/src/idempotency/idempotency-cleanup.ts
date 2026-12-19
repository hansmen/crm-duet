import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { MaintenanceJobs } from '../queue/maintenance-jobs.js';
import { JOB_IDEMPOTENCY_CLEANUP } from '../queue/queue.constants.js';
import { IdempotencyService } from './idempotency.service.js';

/**
 * Registers the `idempotency-cleanup` job on the maintenance queue (CRM-042 worker): expired keys are deleted in batches.
 * Expired rows are harmless before the job runs (a claim treats them as absent). Off with the other maintenance jobs
 * (no worker, NODE_ENV=test); tests call `IdempotencyService.cleanupExpired`.
 */
@Injectable()
export class IdempotencyCleanup implements OnModuleInit {
  constructor(
    private readonly keys: IdempotencyService,
    private readonly jobs: MaintenanceJobs,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit(): void {
    this.jobs.register({
      name: JOB_IDEMPOTENCY_CLEANUP,
      everyMs: this.config.get('IDEMPOTENCY_CLEANUP_INTERVAL_MINUTES', { infer: true }) * 60_000,
      run: () => this.keys.cleanupExpired(),
    });
  }
}
