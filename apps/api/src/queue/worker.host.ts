import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import { runWithRequestId } from '../observability/request-context.js';
import { EMAIL_QUEUE } from './queue.constants.js';
import { QUEUE_OPTIONS, type QueueOptions } from './queue.options.js';
import { errorLabel } from './queue.service.js';

/** What a handler sees of a job. `attemptsMade` is 0 on the first attempt. */
export interface JobContext {
  id: string | undefined;
  name: string;
  data: unknown;
  attemptsMade: number;
}

export type JobHandler = (job: JobContext) => Promise<void>;

/** The request ID of the log lines written for one job. */
export const jobRequestId = (jobId: string | undefined): string => `job:${EMAIL_QUEUE}:${jobId ?? 'unknown'}`;

const ERROR_LOG_INTERVAL_MS = 30_000;
/** How long shutdown waits for the active job before the worker is closed with force. */
const CLOSE_TIMEOUT_MS = 10_000;

/**
 * Runs the `email` queue worker in this process (D8), unless QUEUE_WORKER_ENABLED is false. Processors register a
 * handler per job name in `onModuleInit`; the worker starts afterwards (`onApplicationBootstrap`), so no job can
 * arrive before its handler exists.
 */
@Injectable()
export class WorkerHost implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHost.name);
  private readonly handlers = new Map<string, JobHandler>();
  private worker: Worker | undefined;
  private lastErrorLogAt = 0;
  private active = 0;
  private onIdle: (() => void) | undefined;

  constructor(@Inject(QUEUE_OPTIONS) private readonly options: QueueOptions) {}

  register(jobName: string, handler: JobHandler): void {
    this.handlers.set(jobName, handler);
  }

  /** Whether this process consumes the queue (for tests). */
  get running(): boolean {
    return this.worker !== undefined;
  }

  onApplicationBootstrap(): void {
    if (!this.options.workerEnabled) return;
    const worker = new Worker(
      EMAIL_QUEUE,
      async (job) => {
        const handler = this.handlers.get(job.name);
        if (!handler) throw new Error(`No handler for job ${job.name}`);
        this.active += 1;
        try {
          // log lines written while the job runs carry `job:<queue>:<jobId>` as their request ID (CRM-048 D2)
          await runWithRequestId(jobRequestId(job.id), () =>
            handler({ id: job.id, name: job.name, data: job.data as unknown, attemptsMade: job.attemptsMade }),
          );
        } finally {
          this.active -= 1;
          if (this.active === 0) this.onIdle?.();
        }
      },
      { connection: { url: this.options.redisUrl }, prefix: this.options.prefix },
    );
    worker.on('error', (err) => {
      const now = Date.now();
      if (now - this.lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
      this.lastErrorLogAt = now;
      this.logger.warn(`Worker error: ${errorLabel(err)}`);
    });
    // Never log job.data (it carries the email address) or err.message (SMTP errors can echo the address).
    worker.on('failed', (job, err) => this.onJobFailed(job, err));
    this.worker = worker;
  }

  /**
   * Every failed attempt is a warning; the final one (no retries left) is an `error` with the job name, id and attempts
   * (CRM-048 D6). Never the payload (`job.data`: e-mail address, token) and never the error message.
   */
  private onJobFailed(job: Job | undefined, err: Error): void {
    this.logger.warn(`Job ${job?.id ?? '?'} failed (attempt ${job?.attemptsMade ?? '?'}): ${errorLabel(err)}`);
    if (!job) return;
    const maxAttempts = job.opts?.attempts ?? 1;
    if (job.attemptsMade >= maxAttempts) {
      this.logger.error(`Job ${job.name} failed for good: ${errorLabel(err)}`, {
        requestId: jobRequestId(job.id),
        job: job.name,
        jobId: job.id,
        attempts: job.attemptsMade,
        maxAttempts,
      });
    }
  }

  /**
   * Waits for the job in progress (at most CLOSE_TIMEOUT_MS), then closes the worker with force. BullMQ's graceful
   * `Worker.close()` cannot be used for this: with Redis down it never returns, and a forced close issued while it is
   * pending never returns either. With nothing running (idle, or Redis down) shutdown is immediate (AC-J7). A job cut
   * off by the timeout is recovered by BullMQ as stalled and retried; every job is idempotent.
   */
  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    if (!worker) return;
    if (this.active > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        new Promise<void>((resolve) => {
          this.onIdle = resolve;
        }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    await worker.close(true).catch(() => undefined);
  }
}
