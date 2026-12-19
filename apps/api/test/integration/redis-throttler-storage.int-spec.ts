import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { Redis } from 'ioredis';
import { RedisThrottlerStorage, ThrottlerStorageUnavailableError } from '../../src/rate-limit/redis-throttler-storage.js';
import { sleep } from '../support/db.js';

const URL = process.env['REDIS_URL'] ?? 'redis://127.0.0.1:6379';

/** CRM-047: the Redis ThrottlerStorage against a real Redis (RATE_LIMIT_STORAGE=redis). */
describe('RedisThrottlerStorage (CRM-047)', () => {
  const prefix = `crm-test-${randomBytes(4).toString('hex')}`;
  const storages: RedisThrottlerStorage[] = [];
  const make = (timeoutMs = 500, p = prefix, url = URL) => {
    const storage = new RedisThrottlerStorage({ url, prefix: p, timeoutMs });
    storages.push(storage);
    return storage;
  };
  const connected = async (storage: RedisThrottlerStorage) => {
    for (let i = 0; i < 100; i++) {
      try {
        await storage.increment('warmup', 1000, 1, 0, 'warmup');
        return storage;
      } catch {
        await sleep(20);
      }
    }
    throw new Error('Redis not reachable for the test');
  };

  afterAll(async () => {
    await Promise.all(storages.map((s) => s.onApplicationShutdown()));
    const redis = new Redis(URL);
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    redis.disconnect();
  });

  it('counts hits, then reports the first one over the limit as blocked (totalHits = limit + 1) with a Retry-After of at least 1 s', async () => {
    const s = await connected(make());
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await s.increment('count', 60_000, 3, 0, 'default'));
    expect(results.map((r) => r.totalHits)).toEqual([1, 2, 3, 4]);
    expect(results.map((r) => r.isBlocked)).toEqual([false, false, false, true]);
    expect(results[3]!.timeToExpire).toBeGreaterThanOrEqual(1);
    expect(results[3]!.timeToExpire).toBeLessThanOrEqual(60);
    // a refused hit is not recorded: the counter stays at the limit
    expect((await s.increment('count', 60_000, 3, 0, 'default')).totalHits).toBe(4);
  });

  it('is atomic: 40 parallel hits with a limit of 10 let exactly 10 through', async () => {
    const s = await connected(make());
    const results = await Promise.all(Array.from({ length: 40 }, () => s.increment('race', 60_000, 10, 0, 'default')));
    expect(results.filter((r) => !r.isBlocked)).toHaveLength(10);
  });

  it('is shared: a second instance (own connection) sees the hits of the first', async () => {
    const a = await connected(make());
    const b = await connected(make());
    for (let i = 0; i < 3; i++) await a.increment('shared', 60_000, 3, 0, 'default');
    expect((await b.increment('shared', 60_000, 3, 0, 'default')).isBlocked).toBe(true);
  });

  it('is a sliding window: a hit leaves the count after ttl, and keys / throttler names are separate counters', async () => {
    const s = await connected(make());
    await s.increment('slide', 400, 1, 0, 'default');
    expect((await s.increment('slide', 400, 1, 0, 'default')).isBlocked).toBe(true);
    expect((await s.increment('slide', 400, 1, 0, 'email')).isBlocked).toBe(false);
    expect((await s.increment('other', 400, 1, 0, 'default')).isBlocked).toBe(false);
    await sleep(550);
    expect((await s.increment('slide', 400, 1, 0, 'default')).isBlocked).toBe(false);
  });

  it('keys live under <prefix>:ratelimit: and expire by themselves (no key without a TTL)', async () => {
    const s = await connected(make());
    await s.increment('ttl', 5000, 5, 0, 'default');
    const redis = new Redis(URL);
    const keys = await redis.keys(`${prefix}:ratelimit:{default:ttl}`);
    expect(keys).toHaveLength(1);
    const pttl = await redis.pttl(keys[0]!);
    redis.disconnect();
    expect(pttl).toBeGreaterThan(0);
    expect(pttl).toBeLessThanOrEqual(5000);
  });

  it('with blockDuration (auth limits) the hit over the limit starts a block of that length; hits during the block are refused and not counted; afterwards the count starts from zero', async () => {
    const s = await connected(make());
    const hits = [];
    for (let i = 0; i < 4; i++) hits.push(await s.increment('block', 60_000, 3, 400, 'default'));
    expect(hits.map((r) => r.isBlocked)).toEqual([false, false, false, true]);
    expect(hits[3]!.timeToBlockExpire).toBe(1); // 400 ms, rounded up to whole seconds
    expect((await s.increment('block', 60_000, 3, 400, 'default')).isBlocked).toBe(true);
    await sleep(550);
    const after = await s.increment('block', 60_000, 3, 400, 'default');
    expect([after.isBlocked, after.totalHits]).toEqual([false, 1]);
  });

  it('the block lasts blockDuration, not the window: a 3 s block is reported as a Retry-After of 3', async () => {
    const s = await connected(make());
    for (let i = 0; i < 2; i++) await s.increment('block2', 60_000, 1, 3000, 'default');
    const res = await s.increment('block2', 60_000, 1, 3000, 'default');
    expect([res.isBlocked, res.timeToBlockExpire]).toEqual([true, 3]);
  });

  it('a Redis reply error (WRONGTYPE: a foreign key under our name) is NOT "unavailable": it is rethrown, so no silent fail-open', async () => {
    const s = await connected(make());
    const redis = new Redis(URL);
    await redis.set(`${prefix}:ratelimit:{default:wrongtype}`, 'x');
    redis.disconnect();
    const err = await s.increment('wrongtype', 1000, 1, 0, 'default').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ThrottlerStorageUnavailableError);
    expect((err as Error).name).toBe('ReplyError');
  });

  it.each(['READONLY You can\'t write against a read only replica.', 'OOM command not allowed when used memory > maxmemory.', 'LOADING Redis is loading the dataset in memory'])(
    'an outage reply error (%s) IS "unavailable", so the route policy (fail-open / fail-closed) applies',
    async (message) => {
      const s = await connected(make());
      const client = (s as unknown as { redis: { rlIncrement: (...args: unknown[]) => Promise<unknown> } }).redis;
      const original = client.rlIncrement.bind(client);
      client.rlIncrement = () => Promise.reject(Object.assign(new Error(message), { name: 'ReplyError' }));
      try {
        const err = await s.increment('outage', 1000, 1, 0, 'default').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ThrottlerStorageUnavailableError);
      } finally {
        client.rlIncrement = original;
      }
    },
  );

  it('an unreachable Redis is a ThrottlerStorageUnavailableError, fast, and its message carries no key', async () => {
    const s = make(300, prefix, 'redis://127.0.0.1:1');
    const started = Date.now();
    const err = await s.increment('user:secret@example.com', 1000, 1, 0, 'default').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ThrottlerStorageUnavailableError);
    expect((err as Error).message).not.toContain('secret');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('a Redis that accepts the connection but never answers times out after timeoutMs', async () => {
    const sockets: net.Socket[] = [];
    const server = net.createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as net.AddressInfo).port;
      const s = make(200, prefix, `redis://127.0.0.1:${port}`);
      await sleep(100);
      const started = Date.now();
      await expect(s.increment('hung', 1000, 1, 0, 'default')).rejects.toBeInstanceOf(ThrottlerStorageUnavailableError);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      sockets.forEach((socket) => socket.destroy());
      server.close();
    }
  });
});
