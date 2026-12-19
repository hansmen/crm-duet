import { ConfigService } from '@nestjs/config';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Env } from '../config/env.schema.js';
import { RedisThrottlerStorage } from './redis-throttler-storage.js';

/** The `storage` of the throttler module: Redis when RATE_LIMIT_STORAGE=redis, otherwise the default in-memory one. */
export function throttlerStorageFromConfig(config: ConfigService<Env, true>): ThrottlerStorage | undefined {
  if (config.get('RATE_LIMIT_STORAGE', { infer: true }) !== 'redis') return undefined;
  return new RedisThrottlerStorage({
    url: config.get('REDIS_URL', { infer: true }),
    prefix: config.get('QUEUE_PREFIX', { infer: true }),
    timeoutMs: config.get('RATE_LIMIT_REDIS_TIMEOUT_MS', { infer: true }),
  });
}
