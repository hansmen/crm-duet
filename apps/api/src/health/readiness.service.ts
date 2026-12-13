import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/** Upper bound for the check; leaves headroom under the 3 s limit of AC4.4. */
export const READINESS_TIMEOUT_MS = 2_000;

/**
 * A shared in-flight query older than this is abandoned and the next call starts a new one,
 * so a hung connection cannot keep /ready at 503 for as long as the driver takes to give up.
 */
export const READINESS_MAX_INFLIGHT_MS = 3 * READINESS_TIMEOUT_MS;

class ReadinessTimeoutError extends Error {}

/**
 * Readiness: "can this instance serve traffic?" (needs the database).
 * A trivial query is run per call, but concurrent calls share one in-flight query: after a timeout the
 * query may still hang and hold a pool connection, so repeated probes must not multiply it. The shared
 * promise is dropped as soon as it settles or once it is older than READINESS_MAX_INFLIGHT_MS (a hung
 * query then no longer blocks recovery); nothing else is cached.
 */
@Injectable()
export class ReadinessService {
  private readonly logger = new Logger(ReadinessService.name);

  private inFlight: Promise<unknown> | undefined;

  private inFlightSince = 0;

  constructor(private readonly prisma: PrismaService) {}

  private probe(): Promise<unknown> {
    if (this.inFlight && performance.now() - this.inFlightSince >= READINESS_MAX_INFLIGHT_MS) {
      this.inFlight = undefined;
    }
    if (!this.inFlight) {
      const current: Promise<unknown> = (async () => this.prisma.$queryRaw`SELECT 1`)().finally(() => {
        if (this.inFlight === current) this.inFlight = undefined;
      });
      this.inFlight = current;
      this.inFlightSince = performance.now();
    }
    return this.inFlight;
  }

  async check(): Promise<{ status: 'ok' }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ReadinessTimeoutError()), READINESS_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.probe(), timeout]);
      return { status: 'ok' };
    } catch (err) {
      // Driver details go to the server log only, never to the client (AC4.3).
      const reason =
        err instanceof ReadinessTimeoutError
          ? `timed out after ${READINESS_TIMEOUT_MS} ms`
          : err instanceof Error
            ? err.message
            : String(err);
      this.logger.warn(`Readiness check failed: ${reason}`);
      throw new ServiceUnavailableException('Database is not reachable');
    } finally {
      clearTimeout(timer);
    }
  }
}
