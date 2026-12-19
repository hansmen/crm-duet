import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ThrottlerStorageUnavailableError } from './redis-throttler-storage.js';

export const RATE_LIMIT_UNAVAILABLE_MESSAGE = 'Rate limiting is temporarily unavailable, try again later';

const logger = new Logger('RateLimit');
const lastLogged = new Map<string, number>();

/**
 * Policy when the throttler storage (Redis) is unavailable (CRM-047, docs/api/external-api.md "Failure modes"):
 * - `open`: the request is let through (availability beats a counter) and the outage is logged, at most once per 30 s per scope;
 * - `closed`: the request is refused with 503, because the limit is what protects credentials and inboxes (login brute
 *   force, password reset flooding), so "no limit" must not mean "no protection".
 * Any other error is not an outage and is rethrown.
 */
export function onStorageFailure(err: unknown, policy: 'open' | 'closed', scope: string): void {
  if (!(err instanceof ThrottlerStorageUnavailableError)) throw err;
  const now = Date.now();
  if (now - (lastLogged.get(scope) ?? 0) >= 30_000) {
    lastLogged.set(scope, now);
    logger.warn(`Rate limit storage unavailable for ${scope}: ${policy === 'open' ? 'failing open (request allowed)' : 'failing closed (503)'}`);
  }
  if (policy === 'closed') throw new ServiceUnavailableException(RATE_LIMIT_UNAVAILABLE_MESSAGE);
}
