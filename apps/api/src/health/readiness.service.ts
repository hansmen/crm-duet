import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/** Upper bound for the check; leaves headroom under the 3 s limit of AC4.4. */
export const READINESS_TIMEOUT_MS = 2_000;

class ReadinessTimeoutError extends Error {}

/**
 * Readiness: "can this instance serve traffic?" (needs the database).
 * Every call runs a trivial query; nothing is cached, so recovery is seen immediately.
 */
@Injectable()
export class ReadinessService {
  private readonly logger = new Logger(ReadinessService.name);

  constructor(private readonly prisma: PrismaService) {}

  async check(): Promise<{ status: 'ok' }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ReadinessTimeoutError()), READINESS_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.prisma.$queryRaw`SELECT 1`, timeout]);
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
