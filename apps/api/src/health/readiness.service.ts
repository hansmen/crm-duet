import { Injectable, Logger } from '@nestjs/common';
import { describeForLog } from '../common/all-exceptions.filter.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queue/queue.service.js';

/** Upper bound for the checks (they run in parallel); leaves headroom under the 3 s limit of AC4.4. */
export const READINESS_TIMEOUT_MS = 2_000;

/**
 * A shared in-flight probe older than this is abandoned and the next call starts a new one,
 * so a hung connection cannot keep /ready at 503 for as long as the driver takes to give up.
 */
export const READINESS_MAX_INFLIGHT_MS = 3 * READINESS_TIMEOUT_MS;

export type CheckState = 'ok' | 'down';

export interface ReadinessResult {
  status: 'ok' | 'error';
  checks: { database: CheckState; redis: CheckState };
}

class ReadinessTimeoutError extends Error {}

/**
 * One dependency check. Concurrent calls share one in-flight probe: after a timeout the probe may still hang and hold a
 * connection, so repeated probes must not multiply it. The shared promise is dropped as soon as it settles or once it is
 * older than READINESS_MAX_INFLIGHT_MS (a hung probe then no longer blocks recovery); nothing else is cached.
 */
class SharedProbe {
  private inFlight: Promise<unknown> | undefined;
  private inFlightSince = 0;

  constructor(private readonly run: () => Promise<unknown>) {}

  private start(): Promise<unknown> {
    if (this.inFlight && performance.now() - this.inFlightSince >= READINESS_MAX_INFLIGHT_MS) this.inFlight = undefined;
    if (!this.inFlight) {
      const current: Promise<unknown> = (async () => this.run())().finally(() => {
        if (this.inFlight === current) this.inFlight = undefined;
      });
      this.inFlight = current;
      this.inFlightSince = performance.now();
    }
    return this.inFlight;
  }

  /** Resolves when the probe succeeds; rejects on its error or after READINESS_TIMEOUT_MS (each caller has its own timer). */
  async check(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ReadinessTimeoutError()), READINESS_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.start(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Readiness: "can this instance serve traffic?" It needs the database (`SELECT 1`) and Redis (`PING`, the queue's
 * connection), checked in parallel. Object storage is deliberately not a dependency (CRM-048 D7). The result names
 * only which check is down; the driver's reason goes to the server log, never to the client (AC4.3).
 */
@Injectable()
export class ReadinessService {
  private readonly logger = new Logger(ReadinessService.name);
  private readonly database: SharedProbe;
  private readonly redis: SharedProbe;

  constructor(prisma: PrismaService, queue: QueueService) {
    this.database = new SharedProbe(() => prisma.$queryRaw`SELECT 1`);
    this.redis = new SharedProbe(() => queue.ping());
  }

  private async state(name: 'Database' | 'Redis', probe: SharedProbe): Promise<CheckState> {
    try {
      await probe.check();
      return 'ok';
    } catch (err) {
      const reason =
        err instanceof ReadinessTimeoutError ? `timed out after ${READINESS_TIMEOUT_MS} ms` : err instanceof Error && !err.name.startsWith('PrismaClient') ? err.message : describeForLog(err);
      this.logger.warn(`Readiness check failed (${name}): ${reason}`);
      return 'down';
    }
  }

  async check(): Promise<ReadinessResult> {
    const [database, redis] = await Promise.all([this.state('Database', this.database), this.state('Redis', this.redis)]);
    return { status: database === 'ok' && redis === 'ok' ? 'ok' : 'error', checks: { database, redis } };
  }
}
