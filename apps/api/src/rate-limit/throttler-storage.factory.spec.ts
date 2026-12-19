import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { RedisThrottlerStorage } from './redis-throttler-storage.js';
import { throttlerStorageFromConfig } from './throttler-storage.factory.js';

const config = (values: Partial<Env>) => new ConfigService<Env, true>({ REDIS_URL: 'redis://127.0.0.1:1', QUEUE_PREFIX: 'crm', RATE_LIMIT_REDIS_TIMEOUT_MS: 100, ...values });

describe('throttlerStorageFromConfig (CRM-047)', () => {
  it('RATE_LIMIT_STORAGE=memory keeps the default in-memory storage (undefined = the throttler default)', () => {
    expect(throttlerStorageFromConfig(config({ RATE_LIMIT_STORAGE: 'memory' }))).toBeUndefined();
  });

  it('RATE_LIMIT_STORAGE=redis builds the Redis storage', async () => {
    const storage = throttlerStorageFromConfig(config({ RATE_LIMIT_STORAGE: 'redis' }));
    expect(storage).toBeInstanceOf(RedisThrottlerStorage);
    await (storage as RedisThrottlerStorage).onApplicationShutdown();
  });
});
