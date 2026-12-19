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
      // enableOfflineQueue: false -> while Redis is unreachable `add` rejects at once instead of waiting in memory, so a
      // request that got a 503 can never turn into an email after Redis comes back. (A connection that is up but
      // slow is still bounded by the timeout below.)
      connection: { url: options.redisUrl, enableOfflineQueue: false },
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
   * Adds a job and resolves once Redis has it, within QUEUE_ENQUEUE_TIMEOUT_MS in total. BullMQ's `add` waits for the
   * connection and never gives up (spike, ADR 0011), and a call that was already waiting would complete when Redis
   * comes back: the caller got a 503, yet an email would still be sent. So the connection is awaited first, under the
   * deadline, and `add` is only called once it is ready; the producer connection also has no offline queue, so a
   * command fails at once instead of waiting in memory if the connection drops in between. Only a connection that is
   * up but slow can still finish an `add` after the deadline; that is harmless (a fresh request id, the newest wins).
   * The same `jobId` twice is a no-op.
   */
  async add(name: string, data: object, jobId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new QueueUnavailableError()), this.options.enqueueTimeoutMs);
    });
    const ready = this.queue.waitUntilReady();
    ready.catch(() => undefined);
    let pending: Promise<unknown> | undefined;
    try {
      await Promise.race([ready, deadline]);
      pending = this.queue.add(name, data, { jobId });
      await Promise.race([pending, deadline]);
    } catch (err) {
      pending?.catch(() => undefined); // a late rejection must not become an unhandled rejection
      if (err instanceof QueueUnavailableError) throw err;
      this.logger.warn(`Enqueue failed: ${errorLabel(err)}`);
      throw new QueueUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Redis `PING` over the producer connection (readiness, CRM-048 D7). The connection has no offline queue, so with
   * Redis down this rejects at once; the caller bounds a connection that is up but slow with its own timeout.
   */
  async ping(): Promise<void> {
    const client = await this.queue.getBackend().client;
    // BullMQ types the client as an adapter interface; the built-in one is ioredis, which has `ping`
    const reply = await (client as unknown as { ping(): Promise<string> }).ping();
    if (reply !== 'PONG') throw new Error('Unexpected PING reply');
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
