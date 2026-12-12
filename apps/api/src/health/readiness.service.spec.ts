import type { MockInstance } from 'vitest';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import { READINESS_TIMEOUT_MS, ReadinessService } from './readiness.service.js';

function serviceWith(queryRaw: () => Promise<unknown>): ReadinessService {
  return new ReadinessService({ $queryRaw: queryRaw } as unknown as PrismaService);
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
    await expect(serviceWith(() => Promise.resolve([{ '?column?': 1 }])).check()).resolves.toEqual({
      status: 'ok',
    });
  });

  it('AC4.2 maps a driver error to 503 with a neutral message and logs the details', async () => {
    const service = serviceWith(() => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.1:5432')));
    const err = await service.check().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as ServiceUnavailableException).message).toBe('Database is not reachable');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
  });

  it('AC4.4 gives up after the timeout when the query never settles', async () => {
    vi.useFakeTimers();
    const service = serviceWith(() => new Promise(() => undefined));
    const result = service.check().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS - 1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    const err = await result;
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as ServiceUnavailableException).message).toBe('Database is not reachable');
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
    await expect(service.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.check()).resolves.toEqual({ status: 'ok' });
    expect(query).toHaveBeenCalledTimes(2);
  });
});
