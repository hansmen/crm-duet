import type { LoggerService } from '@nestjs/common';
import type { Env } from '../config/env.schema.js';

/**
 * Warnings written once at startup (CRM-048 D8). A `NODE_ENV` other than `production` is the default for local work, so it
 * is a warning, not an error: the image sets `NODE_ENV=production` (CRM-049).
 */
export function logBootWarnings(env: Pick<Env, 'NODE_ENV'>, logger: Pick<LoggerService, 'warn'>): void {
  if (env.NODE_ENV !== 'production') {
    logger.warn(`NODE_ENV is "${env.NODE_ENV}", not "production": auth cookies are not Secure and production config checks are off`, 'Bootstrap');
  }
}
