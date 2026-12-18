import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Worker } from 'bullmq';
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

const ERROR_LOG_INTERVAL_MS = 30_000;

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
  private connected = false;
  private lastErrorLogAt = 0;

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
        await handler({ id: job.id, name: job.name, data: job.data as unknown, attemptsMade: job.attemptsMade });
      },
      { connection: { url: this.options.redisUrl }, prefix: this.options.prefix },
    );
    worker.on('ready', () => {
      this.connected = true;
    });
    worker.on('error', (err) => {
      this.connected = false;
      const now = Date.now();
      if (now - this.lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
      this.lastErrorLogAt = now;
      this.logger.warn(`Worker error: ${errorLabel(err)}`);
    });
    // Never log job.data (it carries the email address) or err.message (SMTP errors can echo the address).
    worker.on('failed', (job, err) => {
      this.logger.warn(`Job ${job?.id ?? '?'} failed (attempt ${job?.attemptsMade ?? '?'}): ${errorLabel(err)}`);
    });
    this.worker = worker;
  }

  /** Waits for the active job; with Redis down a graceful close never finishes, so that case is forced (AC-J7). */
  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    if (!worker) return;
    await worker.close(!this.connected).catch(() => undefined);
  }
}
