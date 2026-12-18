import type { ConfigService } from '@nestjs/config';
import type { JobsOptions } from 'bullmq';
import type { Env } from '../config/env.schema.js';

/** Injection token of the queue settings; tests replace it with `overrideProvider` (small backoff, unreachable Redis...). */
export const QUEUE_OPTIONS = Symbol('QUEUE_OPTIONS');

export interface QueueOptions {
  redisUrl: string;
  prefix: string;
  /** Run the worker in this process (D8). The producer always works. */
  workerEnabled: boolean;
  /** `add` that does not finish in this time fails with QueueUnavailableError (D6). */
  enqueueTimeoutMs: number;
  /** Total attempts of an email job, first one included. */
  attempts: number;
  /** Base of the exponential backoff between attempts. */
  backoffMs: number;
}

export function queueOptionsFromConfig(config: ConfigService<Env, true>): QueueOptions {
  return {
    redisUrl: config.get('REDIS_URL', { infer: true }),
    prefix: config.get('QUEUE_PREFIX', { infer: true }),
    workerEnabled: config.get('QUEUE_WORKER_ENABLED', { infer: true }),
    enqueueTimeoutMs: config.get('QUEUE_ENQUEUE_TIMEOUT_MS', { infer: true }),
    attempts: config.get('EMAIL_JOB_ATTEMPTS', { infer: true }),
    backoffMs: config.get('EMAIL_JOB_BACKOFF_MS', { infer: true }),
  };
}

/** Failed jobs keep the email address (PII) in Redis; they are removed after this many seconds (D10). */
export const REMOVE_ON_FAIL_AGE_SECONDS = 86_400;

/** D10: retries with exponential backoff; completed jobs are dropped at once, failed ones after a day. */
export function buildJobOptions(options: Pick<QueueOptions, 'attempts' | 'backoffMs'>): JobsOptions {
  return {
    attempts: options.attempts,
    backoff: { type: 'exponential', delay: options.backoffMs },
    removeOnComplete: true,
    removeOnFail: { age: REMOVE_ON_FAIL_AGE_SECONDS },
  };
}
