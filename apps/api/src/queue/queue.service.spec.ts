import { QueueUnavailableError, QueueService, errorLabel } from './queue.service.js';
import type { QueueOptions } from './queue.options.js';

const add = vi.fn();
const waitUntilReady = vi.fn();
const close = vi.fn().mockResolvedValue(undefined);
vi.mock('bullmq', () => ({
  Queue: class {
    on = vi.fn();
    waitUntilReady = waitUntilReady;
    add = add;
    close = close;
  },
}));

const options: QueueOptions = {
  redisUrl: 'redis://127.0.0.1:6379',
  prefix: 'crm-unit',
  workerEnabled: false,
  enqueueTimeoutMs: 100,
  attempts: 3,
  backoffMs: 10,
};

describe('QueueService.add', () => {
  beforeEach(() => {
    add.mockReset();
    waitUntilReady.mockReset().mockResolvedValue(undefined);
  });

  it('passes the name, data and jobId through', async () => {
    add.mockResolvedValue({ id: 'x' });
    await new QueueService(options).add('job', { a: 1 }, 'pwreset-1');
    expect(add).toHaveBeenCalledWith('job', { a: 1 }, { jobId: 'pwreset-1' });
  });

  it('AC-Q6 fails with QueueUnavailableError when Redis never answers (no timeout in BullMQ itself)', async () => {
    add.mockReturnValue(new Promise(() => undefined));
    const started = Date.now();
    await expect(new QueueService(options).add('job', {}, 'id')).rejects.toBeInstanceOf(QueueUnavailableError);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('never calls add while the connection is not ready (no late job after a 503)', async () => {
    waitUntilReady.mockReturnValue(new Promise(() => undefined));
    await expect(new QueueService(options).add('job', {}, 'id')).rejects.toBeInstanceOf(QueueUnavailableError);
    expect(add).not.toHaveBeenCalled();
  });

  it('turns a rejected add into QueueUnavailableError and ignores a late rejection', async () => {
    add.mockRejectedValue(new Error('boom'));
    await expect(new QueueService(options).add('job', {}, 'id')).rejects.toBeInstanceOf(QueueUnavailableError);
  });

  it('closes the queue on shutdown', async () => {
    await new QueueService(options).onModuleDestroy();
    expect(close).toHaveBeenCalled();
  });
});

describe('errorLabel', () => {
  it('gives the name and code, never the message', () => {
    expect(errorLabel(Object.assign(new Error('550 alice@acme.test'), { code: 'EENVELOPE' }))).toBe('Error EENVELOPE');
    expect(errorLabel(new TypeError('x'))).toBe('TypeError');
    expect(errorLabel('str')).toBe('unknown');
  });
});
