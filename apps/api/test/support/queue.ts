// Test helpers for the BullMQ email queue of one test app (CRM-024). Each app has its own random key prefix.
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import type { Env } from '../../src/config/env.schema.js';
import type { MailMessage, MailTransport } from '../../src/mail/mail.transport.js';
import { SmtpMailTransport } from '../../src/mail/smtp-mail.transport.js';
import { EMAIL_QUEUE } from '../../src/queue/queue.constants.js';
import { sleep } from './db.js';

const redisUrl = (): string => process.env['REDIS_URL'] ?? 'redis://127.0.0.1:6379';

/** Runs `fn` with a second producer-side handle on the app's queue (read-only use), closed afterwards. */
export async function withQueue<T>(prefix: string, fn: (queue: Queue) => Promise<T>): Promise<T> {
  const queue = new Queue(EMAIL_QUEUE, { connection: { url: redisUrl() }, prefix });
  queue.on('error', () => undefined);
  try {
    return await fn(queue);
  } finally {
    await queue.close();
  }
}

export const jobCounts = (prefix: string) =>
  withQueue(prefix, (q) => q.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'));

/** Polls until nothing is waiting, active or delayed (a completed job is removed at once, D10). */
export async function waitForQueueIdle(prefix: string, timeoutMs = 10_000): Promise<{ failed: number }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const c = await jobCounts(prefix);
    if ((c['waiting'] ?? 0) + (c['active'] ?? 0) + (c['delayed'] ?? 0) === 0) return { failed: c['failed'] ?? 0 };
    if (Date.now() >= deadline) throw new Error(`Queue not idle after ${timeoutMs} ms: ${JSON.stringify(c)}`);
    await sleep(50);
  }
}

/** Polls until `predicate` holds for the job counts. */
export async function waitForCounts(
  prefix: string,
  predicate: (counts: Record<string, number>) => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const c = await jobCounts(prefix);
    if (predicate(c)) return;
    if (Date.now() >= deadline) throw new Error(`Job counts never matched: ${JSON.stringify(c)}`);
    await sleep(50);
  }
}

/** The real SMTP transport (Mailpit), built from the environment like the app does. */
export function realSmtpTransport(): SmtpMailTransport {
  return new SmtpMailTransport(
    new ConfigService<Env, true>({
      SMTP_HOST: process.env['SMTP_HOST'] ?? '127.0.0.1',
      SMTP_PORT: Number(process.env['SMTP_PORT'] ?? 1025),
      SMTP_SECURE: false,
    }),
  );
}

/** Fails the first `failures` sends with an error that carries the address (as a real SMTP error could), then delegates. */
export function flakyTransport(failures: number, inner: MailTransport = realSmtpTransport()) {
  const state = { calls: 0, delivered: 0 };
  const transport: MailTransport = {
    async send(message: MailMessage): Promise<void> {
      state.calls += 1;
      if (state.calls <= failures) {
        throw Object.assign(new Error(`451 try again later for ${message.to}`), { code: 'ETEMP' });
      }
      await inner.send(message);
      state.delivered += 1;
    },
  };
  return { transport, state };
}

/** A transport that always fails. */
export const brokenTransport = () => flakyTransport(Number.POSITIVE_INFINITY);
