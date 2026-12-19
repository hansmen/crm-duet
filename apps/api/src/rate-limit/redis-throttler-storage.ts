import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';

/** Redis did not answer in time, is unreachable or refused the command. Carries no key or tracker (they hold emails/user ids). */
export class ThrottlerStorageUnavailableError extends Error {
  constructor(cause?: unknown) {
    super('Rate limit storage is unavailable');
    this.name = 'ThrottlerStorageUnavailableError';
    this.cause = cause;
  }
}

interface ScriptRedis {
  rlIncrement(...args: string[]): Promise<unknown>;
}

const isReplyError = (err: unknown): boolean => err instanceof Error && err.name === 'ReplyError';
/**
 * Reply errors that mean "Redis cannot serve right now" (failover, memory, loading, cluster state): an OUTAGE, handled by
 * each route's fail-open / fail-closed policy like a lost connection. Any other reply error (WRONGTYPE, a Lua error) is a bug.
 */
const OUTAGE_REPLY_PREFIXES = ['READONLY', 'OOM', 'LOADING', 'BUSY', 'MASTERDOWN', 'CLUSTERDOWN', 'TRYAGAIN', 'NOREPLICAS', 'MISCONF'];
export const isOutageReply = (err: unknown): boolean =>
  isReplyError(err) && OUTAGE_REPLY_PREFIXES.includes((err as Error).message.split(' ')[0] ?? '');
const ERROR_LOG_INTERVAL_MS = 30_000;

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

export interface RedisThrottlerStorageOptions {
  url: string;
  /** Key prefix, e.g. `crm` -> `crm:throttle:<key>`. */
  prefix: string;
  /** A command that does not finish in this time fails (-> ThrottlerStorageUnavailableError). */
  timeoutMs: number;
}

/**
 * Sliding window log in one sorted set per key: members are hits, the score is the moment the hit stops counting.
 * Same semantics as the in-memory `ThrottlerStorageService`:
 * - `blockDuration = 0` (WriteRateLimitGuard): a hit over the limit is NOT recorded, `totalHits = limit + 1`, and
 *   `timeToExpire` is the time until the oldest hit leaves the window;
 * - `blockDuration > 0` (the auth limits: the throttler defaults it to the ttl): the hit that exceeds the limit starts a
 *   block (a separate key with its own TTL) and clears the counter; while the block lasts every hit is refused and not
 *   counted, `timeToBlockExpire` is the rest of the block; when it ends the counter starts from zero.
 * It all runs in ONE script, so counters of several instances stay exact under concurrency. The clock is Redis' own
 * (`TIME`), so instances with skewed clocks agree. Keys expire by themselves, so idle ones vanish.
 */
const INCREMENT_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockMs = tonumber(ARGV[4])
if blockMs > 0 then
  local blockedFor = redis.call('PTTL', KEYS[2])
  if blockedFor > 0 then
    return { limit + 1, math.ceil(blockedFor / 1000), 1, math.ceil(blockedFor / 1000) }
  end
end
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local count = redis.call('ZCARD', KEYS[1])
if blockMs <= 0 and count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local seconds = math.max(1, math.ceil((tonumber(oldest[2]) - now) / 1000))
  return { count + 1, seconds, 1, seconds }
end
redis.call('ZADD', KEYS[1], now + ttl, ARGV[3])
redis.call('PEXPIRE', KEYS[1], ttl)
count = count + 1
if blockMs > 0 and count > limit then
  redis.call('SET', KEYS[2], '1', 'PX', blockMs)
  redis.call('DEL', KEYS[1])
  return { count, math.ceil(blockMs / 1000), 1, math.ceil(blockMs / 1000) }
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return { count, math.max(1, math.ceil((tonumber(oldest[2]) - now) / 1000)), 0, 0 }
`;

/**
 * `@nestjs/throttler` storage shared by all API instances (CRM-047, part of CRM-031). Fails FAST: no offline queue and a
 * command timeout, so an unreachable Redis costs at most `timeoutMs` per request, never a hung request. It does not
 * decide fail-open or fail-closed: it throws ThrottlerStorageUnavailableError and each guard applies its own policy
 * (docs/api/external-api.md, "Failure modes").
 */
export class RedisThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly redis: Redis;
  private readonly prefix: string;
  private readonly timeoutMs: number;
  private lastReset = 0;
  private lastErrorLog = 0;

  constructor(options: RedisThrottlerStorageOptions, redis?: Redis) {
    this.timeoutMs = options.timeoutMs;
    this.prefix = `${options.prefix}:ratelimit:`;
    this.redis =
      redis ??
      new Redis(options.url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: options.timeoutMs,
        commandTimeout: options.timeoutMs,
        // keeps reconnecting in the background; commands fail at once meanwhile
        retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
      });
    let lastLogged = 0;
    this.redis.defineCommand('rlIncrement', { numberOfKeys: 2, lua: INCREMENT_SCRIPT });
    this.redis.on('error', (err: Error) => {
      // Do not flood the log while Redis is down: one line per 30 s. The message may hold the URL, so only the code/name.
      if (Date.now() - lastLogged < 30_000) return;
      lastLogged = Date.now();
      this.logger.warn(`Redis connection error: ${(err as NodeJS.ErrnoException).code ?? err.name}`);
    });
    // Not awaited: the API starts without Redis (it is reported by /ready); the first requests fail fast until it is up.
    this.redis.connect().catch(() => undefined);
  }

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    try {
      // `{...}` hash tag: both keys of one counter land in the same slot if Redis is ever clustered
      const base = `${this.prefix}{${throttlerName}:${key}}`;
      const [totalHits, timeToExpire, blocked, timeToBlockExpire] = (await (this.redis as unknown as ScriptRedis).rlIncrement(
        base,
        `${base}:block`,
        String(ttl),
        String(limit),
        randomUUID(),
        String(Math.max(0, blockDuration)),
      )) as [number, number, number, number];
      return { totalHits, timeToExpire, isBlocked: blocked === 1, timeToBlockExpire };
    } catch (err) {
      // A reply error (Lua error, WRONGTYPE from a key collision) is a BUG, not an outage: never turn it into a silent
      // fail-open. Rethrown as is (the request gets a 500) and logged at error level, without key or message.
      if (isReplyError(err) && !isOutageReply(err)) {
        if (Date.now() - this.lastErrorLog >= ERROR_LOG_INTERVAL_MS) {
          this.lastErrorLog = Date.now();
          this.logger.error(`Redis rejected the rate limit script: ${(err as Error).message.split(' ')[0]}`);
        }
        throw err;
      }
      // A timed-out command may still sit in the socket and run when Redis recovers, counting a request that was already
      // answered; a READONLY replica after a failover must be left for the new primary. Dropping the connection handles
      // both; ioredis reconnects by itself (`disconnect(true)`), at most once per timeout period.
      const readOnly = isReplyError(err) && (err as Error).message.startsWith('READONLY');
      if (((err as Error).message?.includes('timed out') || readOnly) && Date.now() - this.lastReset > this.timeoutMs) {
        this.lastReset = Date.now();
        this.redis.disconnect(true);
      }
      throw new ThrottlerStorageUnavailableError(err);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await Promise.race([this.redis.quit(), new Promise((resolve) => setTimeout(resolve, 1000))]);
    } catch {
      // already closed
    }
    this.redis.disconnect();
  }
}
