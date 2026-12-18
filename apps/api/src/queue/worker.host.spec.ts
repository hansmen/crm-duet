import { WorkerHost } from './worker.host.js';
import type { QueueOptions } from './queue.options.js';

let processor: (job: { id: string; name: string; data: unknown; attemptsMade: number }) => Promise<void>;
const close = vi.fn().mockResolvedValue(undefined);
vi.mock('bullmq', () => ({
  Worker: class {
    constructor(_name: string, fn: typeof processor) {
      processor = fn;
    }
    on = vi.fn();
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
