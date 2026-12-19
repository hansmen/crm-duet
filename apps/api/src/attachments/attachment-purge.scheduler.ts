import { Inject, Injectable, Logger, Optional, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import type { Env } from '../config/env.schema.js';
import { JOB_ATTACHMENT_PURGE, JOB_ATTACHMENT_SWEEP, MAINTENANCE_QUEUE } from '../queue/queue.constants.js';
import { MaintenanceJobs } from '../queue/maintenance-jobs.js';
import { QUEUE_OPTIONS, REMOVE_ON_FAIL_AGE_SECONDS, type QueueOptions } from '../queue/queue.options.js';
import { errorLabel } from '../queue/queue.service.js';
import { AttachmentPurgeService } from './attachment-purge.service.js';

const CLOSE_TIMEOUT_MS = 5000;

/**
 * CRM-042: two BullMQ job schedulers (repeatable jobs, ADR 0011) on the `maintenance` queue: the trash purge and the orphan
 * sweep. CRM-046: this class owns the ONE worker of the queue, so it also runs (and schedules) the jobs other modules put
 * into `MaintenanceJobs` (idempotency cleanup, audit retention). `upsertJobScheduler` is idempotent, so every instance may call it on boot; BullMQ hands each tick to ONE worker.
 * Off when QUEUE_WORKER_ENABLED=false, ATTACHMENT_PURGE_ENABLED=false or NODE_ENV=test (tests call the service). Registration
 * is not awaited (Redis may be down at boot); a failure is logged by name only and retried at the next start.
 */
@Injectable()
export class AttachmentPurgeScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AttachmentPurgeScheduler.name);
  private queue: Queue | undefined;
  private worker: Worker | undefined;
  /** Where the sweep continues (kept in memory: a restart starts a new walk, which is only slower). */
  private sweepCursor: string | undefined;
  private running = false;
  private onIdle: (() => void) | undefined;

  constructor(
    private readonly purge: AttachmentPurgeService,
    private readonly config: ConfigService<Env, true>,
    @Inject(QUEUE_OPTIONS) private readonly options: QueueOptions,
    @Optional() private readonly jobs?: MaintenanceJobs,
  ) {}

  private get attachmentJobs(): boolean {
    return this.config.get('ATTACHMENT_PURGE_ENABLED', { infer: true });
  }

  get enabled(): boolean {
    const anything = this.attachmentJobs || (this.jobs?.list().length ?? 0) > 0;
    return this.options.workerEnabled && anything && this.config.get('NODE_ENV', { infer: true }) !== 'test';
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    const connection = { url: this.options.redisUrl };
    const warn = (what: string) => (err: unknown) => this.logger.warn(`${what}: ${errorLabel(err)}`);
    const queue = new Queue(MAINTENANCE_QUEUE, { connection, prefix: this.options.prefix });
    queue.on('error', warn('Maintenance queue error'));
    this.queue = queue;
    this.worker = new Worker(MAINTENANCE_QUEUE, (job) => this.handle(job.name), { connection, prefix: this.options.prefix });
    this.worker.on('error', warn('Maintenance worker error'));
    this.worker.on('failed', (job, err) => this.logger.warn(`Job ${job?.name ?? '?'} failed: ${errorLabel(err)}`));
    const jobOptions = { attempts: 1, removeOnComplete: true, removeOnFail: { age: REMOVE_ON_FAIL_AGE_SECONDS } };
    const minutes = (key: 'ATTACHMENT_PURGE_INTERVAL_MINUTES' | 'ATTACHMENT_SWEEP_INTERVAL_MINUTES') => this.config.get(key, { infer: true }) * 60_000;
    const registrations = [
      ...(this.attachmentJobs
        ? [
            queue.upsertJobScheduler(JOB_ATTACHMENT_PURGE, { every: minutes('ATTACHMENT_PURGE_INTERVAL_MINUTES') }, { name: JOB_ATTACHMENT_PURGE, opts: jobOptions }),
            queue.upsertJobScheduler(JOB_ATTACHMENT_SWEEP, { every: minutes('ATTACHMENT_SWEEP_INTERVAL_MINUTES') }, { name: JOB_ATTACHMENT_SWEEP, opts: jobOptions }),
          ]
        : []),
      ...(this.jobs?.list() ?? []).map((job) => queue.upsertJobScheduler(job.name, { every: job.everyMs }, { name: job.name, opts: jobOptions })),
    ];
    void Promise.all(registrations).catch(warn('Could not register the maintenance job schedulers'));
  }

  /** Public for tests. One job at a time per instance (BullMQ default concurrency 1); the guard also covers a direct call. */
  async handle(name: string): Promise<void> {
    if (this.running) {
      this.logger.warn(`Job ${name} skipped: the previous job is still running`);
      return;
    }
    this.running = true;
    try {
      if (name === JOB_ATTACHMENT_PURGE) await this.purge.purgeExpired();
      else if (name === JOB_ATTACHMENT_SWEEP) this.sweepCursor = (await this.purge.sweepOrphans({ cursor: this.sweepCursor })).nextCursor;
      else {
        const job = this.jobs?.get(name);
        if (!job) throw new Error(`No handler for job ${name}`);
        await job.run();
      }
    } finally {
      this.running = false;
      this.onIdle?.();
    }
  }

  /** Waits for the job in progress (at most CLOSE_TIMEOUT_MS, as `WorkerHost`), then closes the worker with force and the queue. Jobs are idempotent: one cut off is simply repeated. */
  async onModuleDestroy(): Promise<void> {
    const { worker, queue } = this;
    this.worker = this.queue = undefined;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
    });
    if (this.running) {
      await Promise.race([
        new Promise<void>((resolve) => {
          this.onIdle = resolve;
        }),
        deadline,
      ]);
    }
    await Promise.race([Promise.all([worker?.close(true), queue?.close()]).catch(() => undefined), deadline]);
    clearTimeout(timer);
  }
}
