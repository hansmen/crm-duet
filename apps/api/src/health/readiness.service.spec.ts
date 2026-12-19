import type { MockInstance } from 'vitest';
import { Logger } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { QueueService } from '../queue/queue.service.js';
import { READINESS_MAX_INFLIGHT_MS, READINESS_TIMEOUT_MS, ReadinessService } from './readiness.service.js';

const OK = { status: 'ok', checks: { database: 'ok', redis: 'ok' } };
const dbDown = { status: 'error', checks: { database: 'down', redis: 'ok' } };

function serviceWith(queryRaw: () => Promise<unknown>, ping: () => Promise<void> = () => Promise.resolve()): ReadinessService {
  return new ReadinessService({ $queryRaw: queryRaw } as unknown as PrismaService, { ping } as unknown as QueueService);
}

describe('ReadinessService', () => {
  let warn: MockInstance<(message: string) => void>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns ok when the query succeeds', async () => {
    await expect(serviceWith(() => Promise.resolve([{ '?column?': 1 }])).check()).resolves.toEqual(OK);
  });

  it('AC4.2 maps a driver error to 503 with a neutral message and logs the details', async () => {
    const service = serviceWith(() => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.1:5432')));
    const result = await service.check();
    expect(result).toEqual(dbDown);
    expect(JSON.stringify(result)).not.toMatch(/ECONNREFUSED|10\.0\.0\.1/);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
  });

  it('AC4.4 gives up after the timeout when the query never settles', async () => {
    vi.useFakeTimers();
    const service = serviceWith(() => new Promise(() => undefined));
    const result = service.check();
    await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS - 1);
    expect(vi.getTimerCount()).toBe(1); // only the database check is still waiting (Redis answered)
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(dbDown);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out'));
  });

  it('clears the timer after a fast answer', async () => {
    vi.useFakeTimers();
    await serviceWith(() => Promise.resolve([])).check();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('AC4.5 does not cache: every call hits the database', async () => {
    const query = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([]);
    const service = serviceWith(query);
    await expect(service.check()).resolves.toEqual(dbDown);
    await expect(service.check()).resolves.toEqual(OK);
    expect(query).toHaveBeenCalledTimes(2);
  });

  describe('in-flight deduplication (CRM-015)', () => {
    function deferred(): { promise: Promise<unknown>; resolve: () => void; reject: (e: Error) => void } {
      let resolve!: () => void;
      let reject!: (e: Error) => void;
      const promise = new Promise<unknown>((res, rej) => {
        resolve = () => res([]);
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    it('runs one query for several parallel calls', async () => {
      const d = deferred();
      const query = vi.fn(() => d.promise);
      const service = serviceWith(query);
      const calls = [service.check(), service.check(), service.check()];
      d.resolve();
      await expect(Promise.all(calls)).resolves.toEqual(Array(3).fill(OK));
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('starts a new query after the previous one has settled', async () => {
      const query = vi.fn(() => Promise.resolve([]));
      const service = serviceWith(query);
      await service.check();
      await service.check();
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('starts a new query after a failed one has settled', async () => {
      const query = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([]);
      const service = serviceWith(query);
      await expect(service.check()).resolves.toEqual(dbDown);
      await expect(service.check()).resolves.toEqual(OK);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('times out with 503 and does not multiply queries while the hung one is in flight', async () => {
      vi.useFakeTimers();
      const d = deferred();
      const query = vi.fn(() => d.promise);
      const service = serviceWith(query);

      const first = service.check();
      await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);
      expect(await first).toEqual(dbDown);

      const second = service.check();
      await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);
      expect(await second).toEqual(dbDown);
      expect(query).toHaveBeenCalledTimes(1);

      d.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await expect(service.check()).resolves.toEqual(OK);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('CRM-020 abandons a query older than the max age and starts a new one', async () => {
      vi.useFakeTimers();
      const hung = deferred();
      const query = vi.fn().mockReturnValueOnce(hung.promise).mockResolvedValue([]);
      const service = serviceWith(query);

      const first = service.check();
      await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);
      expect(await first).toEqual(dbDown);

      // Just before the max age the hung query is still shared.
      await vi.advanceTimersByTimeAsync(READINESS_MAX_INFLIGHT_MS - READINESS_TIMEOUT_MS - 1);
      const early = service.check();
      await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);
      expect(await early).toEqual(dbDown);
      expect(query).toHaveBeenCalledTimes(1);

      // Past the max age a new query starts and recovery is seen although the old one still hangs.
      await expect(service.check()).resolves.toEqual(OK);
      expect(query).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('gives every caller its own timeout while sharing the query', async () => {
      vi.useFakeTimers();
      const d = deferred();
      const query = vi.fn(() => d.promise);
      const service = serviceWith(query);

      const first = service.check();
      await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS - 500);
      const late = service.check();
      await vi.advanceTimersByTimeAsync(500);
      expect(await first).toEqual(dbDown);
      // The late caller has waited only 500 ms and is still pending.
      d.resolve();
      expect(await late).toEqual(OK);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  describe('Redis (CRM-048 AC15)', () => {
    const redisDown = { status: 'error', checks: { database: 'ok', redis: 'down' } };

    it('a failing PING marks only Redis down and logs the reason, not the body', async () => {
      const service = serviceWith(() => Promise.resolve([]), () => Promise.reject(new Error('connect ECONNREFUSED 10.1.2.3:6379')));
      const result = await service.check();
      expect(result).toEqual(redisDown);
      expect(JSON.stringify(result)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|6379/);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('(Redis)'));
    });

    it('a PING that never answers is down after the timeout, in parallel with the database check', async () => {
      vi.useFakeTimers();
      const service = serviceWith(() => Promise.resolve([]), () => new Promise(() => undefined));
      const result = service.check();
      await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);
      expect(await result).toEqual(redisDown);
    });

    it('both down: both reported', async () => {
      const service = serviceWith(() => Promise.reject(new Error('x')), () => Promise.reject(new Error('y')));
      await expect(service.check()).resolves.toEqual({ status: 'error', checks: { database: 'down', redis: 'down' } });
    });
  });
});
