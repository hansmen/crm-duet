import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import type { QueueOptions } from '../queue/queue.options.js';
import { JOB_ATTACHMENT_PURGE, JOB_ATTACHMENT_SWEEP, MAINTENANCE_QUEUE } from '../queue/queue.constants.js';
import { MaintenanceJobs } from '../queue/maintenance-jobs.js';
import { AttachmentPurgeScheduler } from './attachment-purge.scheduler.js';
import type { AttachmentPurgeService } from './attachment-purge.service.js';

const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
const queueClose = vi.fn().mockResolvedValue(undefined);
const workerClose = vi.fn().mockResolvedValue(undefined);
const queues: string[] = [];
const workers: string[] = [];
vi.mock('bullmq', () => ({
  Queue: class {
    constructor(name: string) {
      queues.push(name);
    }
    on = vi.fn();
    upsertJobScheduler = upsertJobScheduler;
    close = queueClose;
  },
  Worker: class {
    constructor(name: string) {
      workers.push(name);
    }
    on = vi.fn();
    close = workerClose;
  },
}));

const options: QueueOptions = { redisUrl: 'redis://127.0.0.1:6379', prefix: 'crm-unit', workerEnabled: true, enqueueTimeoutMs: 100, attempts: 3, backoffMs: 10 };
const make = (env: Partial<Env> = {}, queue: Partial<QueueOptions> = {}) => {
  const purge = { purgeExpired: vi.fn().mockResolvedValue({}), sweepOrphans: vi.fn().mockResolvedValue({ nextCursor: 'next' }) };
  const config = new ConfigService<Env, true>({ NODE_ENV: 'production', ATTACHMENT_PURGE_ENABLED: true, ATTACHMENT_PURGE_INTERVAL_MINUTES: 60, ATTACHMENT_SWEEP_INTERVAL_MINUTES: 360, ...env });
  return { purge, scheduler: new AttachmentPurgeScheduler(purge as unknown as AttachmentPurgeService, config, { ...options, ...queue }) };
};

describe('AttachmentPurgeScheduler (CRM-042, ADR 0011)', () => {
  beforeEach(() => {
    upsertJobScheduler.mockClear();
    queues.length = workers.length = 0;
  });

  it.each([
    ['NODE_ENV=test', { NODE_ENV: 'test' as const }, {}],
    ['ATTACHMENT_PURGE_ENABLED=false', { ATTACHMENT_PURGE_ENABLED: false }, {}],
    ['the queue worker is off', {}, { workerEnabled: false }],
  ])('does nothing when %s', (_label, env, queue) => {
    const { scheduler } = make(env, queue);
    scheduler.onApplicationBootstrap();
    expect(scheduler.enabled).toBe(false);
    expect(queues).toEqual([]);
    expect(upsertJobScheduler).not.toHaveBeenCalled();
  });

  it('registers one repeatable job per task on the maintenance queue, with a worker', () => {
    const { scheduler } = make();
    scheduler.onApplicationBootstrap();
    expect(queues).toEqual([MAINTENANCE_QUEUE]);
    expect(workers).toEqual([MAINTENANCE_QUEUE]);
    expect(upsertJobScheduler).toHaveBeenCalledWith(JOB_ATTACHMENT_PURGE, { every: 3_600_000 }, expect.objectContaining({ name: JOB_ATTACHMENT_PURGE }));
    expect(upsertJobScheduler).toHaveBeenCalledWith(JOB_ATTACHMENT_SWEEP, { every: 21_600_000 }, expect.objectContaining({ name: JOB_ATTACHMENT_SWEEP }));
  });

  it('a failing registration (Redis down) does not throw out of bootstrap', async () => {
    upsertJobScheduler.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const { scheduler } = make();
    expect(() => scheduler.onApplicationBootstrap()).not.toThrow();
    await new Promise((r) => setImmediate(r));
  });

  it('dispatches by job name; the sweep continues from the cursor of the previous run; an unknown job fails', async () => {
    const { scheduler, purge } = make();
    await scheduler.handle(JOB_ATTACHMENT_PURGE);
    expect(purge.purgeExpired).toHaveBeenCalledTimes(1);
    await scheduler.handle(JOB_ATTACHMENT_SWEEP);
    await scheduler.handle(JOB_ATTACHMENT_SWEEP);
    expect(purge.sweepOrphans.mock.calls.map((c) => c[0])).toEqual([{ cursor: undefined }, { cursor: 'next' }]);
    await expect(scheduler.handle('other')).rejects.toThrow('No handler for job other');
  });

  it('closes the worker and the queue on shutdown', async () => {
    const { scheduler } = make();
    scheduler.onApplicationBootstrap();
    await scheduler.onModuleDestroy();
    expect(workerClose).toHaveBeenCalled();
    expect(queueClose).toHaveBeenCalled();
  });

  it('a job that arrives while another runs is skipped with a warning, and shutdown waits for the running job (up to 5 s)', async () => {
    const { scheduler, purge } = make();
    let finish!: () => void;
    purge.purgeExpired.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    scheduler.onApplicationBootstrap();
    workerClose.mockClear();
    const running = scheduler.handle(JOB_ATTACHMENT_PURGE);
    await scheduler.handle(JOB_ATTACHMENT_SWEEP); // skipped
    expect(purge.sweepOrphans).not.toHaveBeenCalled();
    const closing = scheduler.onModuleDestroy();
    await new Promise((r) => setImmediate(r));
    expect(workerClose).not.toHaveBeenCalled(); // still waiting for the job
    finish();
    await running;
    await closing;
    expect(workerClose).toHaveBeenCalled();
  });

  describe('registered maintenance jobs (CRM-046)', () => {
    const withJobs = (env: Partial<Env> = {}, queue: Partial<QueueOptions> = {}) => {
      const jobs = new MaintenanceJobs();
      const run = vi.fn().mockResolvedValue(undefined);
      jobs.register({ name: 'idempotency-cleanup', everyMs: 120_000, run });
      const config = new ConfigService<Env, true>({ NODE_ENV: 'production', ATTACHMENT_PURGE_ENABLED: false, ATTACHMENT_PURGE_INTERVAL_MINUTES: 60, ATTACHMENT_SWEEP_INTERVAL_MINUTES: 360, ...env });
      const purge = { purgeExpired: vi.fn(), sweepOrphans: vi.fn() };
      return { run, scheduler: new AttachmentPurgeScheduler(purge as unknown as AttachmentPurgeService, config, { ...options, ...queue }, jobs) };
    };

    it('runs the worker for registered jobs even with ATTACHMENT_PURGE_ENABLED=false, and schedules only them', () => {
      const { scheduler } = withJobs();
      scheduler.onApplicationBootstrap();
      expect(scheduler.enabled).toBe(true);
      expect(upsertJobScheduler).toHaveBeenCalledTimes(1);
      expect(upsertJobScheduler).toHaveBeenCalledWith('idempotency-cleanup', { every: 120_000 }, expect.objectContaining({ name: 'idempotency-cleanup' }));
    });

    it('stays off under NODE_ENV=test or without a worker', () => {
      expect(withJobs({ NODE_ENV: 'test' }).scheduler.enabled).toBe(false);
      expect(withJobs({}, { workerEnabled: false }).scheduler.enabled).toBe(false);
    });

    it('dispatches a registered job by name', async () => {
      const { scheduler, run } = withJobs();
      await scheduler.handle('idempotency-cleanup');
      expect(run).toHaveBeenCalledTimes(1);
    });
  });
});
