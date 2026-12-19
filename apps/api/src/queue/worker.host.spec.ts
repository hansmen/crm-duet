import { Logger } from '@nestjs/common';
import { getRequestId } from '../observability/request-context.js';
import { WorkerHost } from './worker.host.js';
import type { QueueOptions } from './queue.options.js';

let failedHandler: (job: unknown, err: Error) => void;
let processor: (job: { id: string; name: string; data: unknown; attemptsMade: number }) => Promise<void>;
const close = vi.fn().mockResolvedValue(undefined);
vi.mock('bullmq', () => ({
  Worker: class {
    constructor(_name: string, fn: typeof processor) {
      processor = fn;
    }
    on = vi.fn((event: string, fn: typeof failedHandler) => {
      if (event === 'failed') failedHandler = fn;
    });
    close = close;
  },
}));

const options: QueueOptions = { redisUrl: 'redis://127.0.0.1:6379', prefix: 'x', workerEnabled: true, enqueueTimeoutMs: 100, attempts: 1, backoffMs: 10 };
const job = { id: '1', name: 'j', data: {}, attemptsMade: 0 };

describe('WorkerHost shutdown (CRM-024)', () => {
  beforeEach(() => close.mockClear());

  it('closes at once with force when no job is running', async () => {
    const host = new WorkerHost(options);
    host.onApplicationBootstrap();
    await host.onModuleDestroy();
    expect(close).toHaveBeenCalledWith(true);
  });

  it('waits for the job in progress before the forced close', async () => {
    const host = new WorkerHost(options);
    let release: () => void = () => undefined;
    host.register('j', () => new Promise<void>((resolve) => (release = resolve)));
    host.onApplicationBootstrap();
    const running = processor(job);
    const destroyed = host.onModuleDestroy();
    await new Promise((r) => setTimeout(r, 20));
    expect(close).not.toHaveBeenCalled();
    release();
    await running;
    await destroyed;
    expect(close).toHaveBeenCalledWith(true);
  });

  it('does nothing when the worker is disabled', async () => {
    const host = new WorkerHost({ ...options, workerEnabled: false });
    host.onApplicationBootstrap();
    await host.onModuleDestroy();
    expect(close).not.toHaveBeenCalled();
    expect(host.running).toBe(false);
  });
});

describe('WorkerHost logging (CRM-048)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('AC13 the final failed attempt is an error with job name, id and attempts, without the payload', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    new WorkerHost(options).onApplicationBootstrap();
    const failed = { id: '77', name: 'password-reset-email', data: { email: 'victim@acme.test', token: 'tok-123' }, attemptsMade: 5, opts: { attempts: 5 } };
    failedHandler(failed, new Error('SMTP said no to victim@acme.test'));
    expect(error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain('password-reset-email');
    expect(error.mock.calls[0]![1]).toMatchObject({ job: 'password-reset-email', jobId: '77', attempts: 5, requestId: 'job:email:77' });
    expect(logged).not.toMatch(/victim|tok-123|SMTP said/);
  });

  it('an attempt that will be retried is only a warning', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    new WorkerHost(options).onApplicationBootstrap();
    failedHandler({ id: '1', name: 'j', data: {}, attemptsMade: 2, opts: { attempts: 5 } }, new Error('x'));
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('the handler runs with job:<queue>:<jobId> as the request ID', async () => {
    const host = new WorkerHost(options);
    let seen: string | undefined;
    host.register('j', () => {
      seen = getRequestId();
      return Promise.resolve();
    });
    host.onApplicationBootstrap();
    await processor({ id: '9', name: 'j', data: {}, attemptsMade: 0 });
    expect(seen).toBe('job:email:9');
  });
});
