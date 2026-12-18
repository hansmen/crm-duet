import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { EMAIL_QUEUE } from './queue.constants.js';
import { buildJobOptions, QUEUE_OPTIONS, type QueueOptions } from './queue.options.js';

/** Redis did not accept the job in time, or refused it (D6). Carries no job data. */
export class QueueUnavailableError extends Error {
  constructor() {
    super('Queue is unavailable');
    this.name = 'QueueUnavailableError';
  }
}

/** Connection errors repeat every reconnect attempt; log one line per this many ms. */
const ERROR_LOG_INTERVAL_MS = 30_000;
/** A graceful `Queue.close()` is not awaited longer than this (Redis may be down). */
const CLOSE_TIMEOUT_MS = 2000;

/** Thin wrapper over the BullMQ producer (ADR 0011, D9). */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private readonly queue: Queue;
  private lastErrorLogAt = 0;

  constructor(@Inject(QUEUE_OPTIONS) private readonly options: QueueOptions) {
    this.queue = new Queue(EMAIL_QUEUE, {
      connection: { url: options.redisUrl },
      prefix: options.prefix,
      defaultJobOptions: buildJobOptions(options),
    });
    // Without a listener an 'error' event would crash the process.
    this.queue.on('error', (err) => {
      const now = Date.now();
      if (now - this.lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
      this.lastErrorLogAt = now;
      this.logger.warn(`Queue connection error: ${errorLabel(err)}`);
    });
  }

  /**
   * Adds a job and resolves once Redis has it. While Redis is unreachable `Queue.add` neither resolves nor rejects
   * (spike, ADR 0011), so the call is bounded by QUEUE_ENQUEUE_TIMEOUT_MS. An `add` that completes after the
   * timeout is harmless: the caller got a 503, the job is a new request id nobody will use (the newest wins).
   * The same `jobId` twice is a no-op.
   */
  async add(name: string, data: object, jobId: string): Promise<void> {
    const pending = this.queue.add(name, data, { jobId });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new QueueUnavailableError()), this.options.enqueueTimeoutMs);
    });
    try {
      await Promise.race([pending, timeout]);
    } catch (err) {
      pending.catch(() => undefined); // a late rejection must not become an unhandled rejection
      if (err instanceof QueueUnavailableError) throw err;
      this.logger.warn(`Enqueue failed: ${errorLabel(err)}`);
      throw new QueueUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  }

  async onModuleDestroy(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.queue.close().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
}

/** Error name (and code) only: messages of connection/SMTP errors can carry addresses or hosts. */
export function errorLabel(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${err.name} ${code}` : err.name;
}
