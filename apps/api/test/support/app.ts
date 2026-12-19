import { INestApplication, Logger, type LoggerService, type LogLevel } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Redis } from 'ioredis';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { validateEnv, type Env } from '../../src/config/env.schema.js';
import { MAIL_TRANSPORT, type MailTransport } from '../../src/mail/mail.transport.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { QUEUE_OPTIONS, queueOptionsFromConfig, type QueueOptions } from '../../src/queue/queue.options.js';
import { setupApp } from '../../src/setup-app.js';
import { STORAGE_OPTIONS, type StorageOptions } from '../../src/storage/storage.driver.js';
import { storageOptionsFromConfig } from '../../src/storage/storage.options.js';

export interface TestApp {
  app: INestApplication<App>;
  prisma: PrismaService;
  server: App;
  /** The unique Redis key prefix of this app's queues (removed when the app is closed). */
  queuePrefix: string;
  /** The temporary directory of this app's attachment storage (CRM-008); removed when the app is closed. */
  storageRoot: string;
}

/** The real AppModule with the real HTTP setup, bound to the test database (see setup-test-env.ts). */
export interface TestAppOptions {
  /**
   * Keep the real rate limiting (default false). Without it the throttler storage never blocks: the e2e
   * suites register dozens of users from 127.0.0.1 and must not hit the auth limits (CRM-023, design 4.4).
   */
  throttle?: boolean;
  /**
   * Environment overrides for this app (validated like the real ones), restored when the app is closed.
   * They are applied after the module is compiled, so they only affect values read later, e.g. in `setupApp`
   * (`TRUST_PROXY`, `CORS_ORIGIN`); providers that read config during init (JWT, Prisma) do not see them.
   */
  env?: Record<string, string>;
  /**
   * Overrides of the queue settings (CRM-024): a small backoff, `workerEnabled: false`, an unreachable `redisUrl`...
   * `env` cannot do this: it is applied after the module is compiled, and QueueModule reads its settings during init.
   * Every app gets its own random `prefix` anyway, so test files never see each other's jobs.
   */
  queue?: Partial<QueueOptions>;
  /**
   * Overrides of the attachment storage settings (CRM-008), e.g. a small `maxBytes`. Every app gets its OWN temporary
   * `localDir` (under `os.tmpdir()`, removed on close) unless `localDir` is given; `env` cannot do this for the same
   * reason as `queue`: StorageModule reads its settings during init.
   */
  storage?: Partial<StorageOptions>;
  /** Replaces the SMTP transport (e.g. one that fails on the first attempts). Default: the real SMTP transport (Mailpit). */
  mailTransport?: MailTransport;
  /**
   * What the app logs with (CRM-048): a logger (e.g. an `AppLogger` whose output the test reads) or the enabled levels.
   * Default: warnings and errors only, so the access log line of every request does not flood the test output.
   */
  logger?: LoggerService | LogLevel[];
  /** Any other `overrideProvider` calls. */
  overrides?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

/** Storage that counts nothing and never blocks. */
const neverBlockingStorage = {
  increment: () => Promise.resolve({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const { throttle = false, env = {}, queue = {}, storage = {}, mailTransport, overrides, logger = ['warn', 'error', 'fatal'] } = options;
  const queuePrefix = queue.prefix ?? `crm-test-${randomBytes(4).toString('hex')}`;
  const storageRoot = storage.localDir ?? (await mkdtemp(path.join(tmpdir(), 'crm-test-storage-')));
  let builder = Test.createTestingModule({ imports: [AppModule] });
  builder = builder.overrideProvider(STORAGE_OPTIONS).useFactory({
    inject: [ConfigService],
    factory: (config: ConfigService<Env, true>): StorageOptions => ({ ...storageOptionsFromConfig(config), ...storage, localDir: storageRoot }),
  });
  builder = builder.overrideProvider(QUEUE_OPTIONS).useFactory({
    inject: [ConfigService],
    factory: (config: ConfigService<Env, true>): QueueOptions => ({ ...queueOptionsFromConfig(config), ...queue, prefix: queuePrefix }),
  });
  if (mailTransport) builder = builder.overrideProvider(MAIL_TRANSPORT).useValue(mailTransport);
  if (overrides) builder = overrides(builder);
  if (!throttle) builder = builder.overrideProvider(ThrottlerStorage).useValue(neverBlockingStorage);
  const moduleRef = await builder.compile();
  // ConfigModule validated process.env at import time, so overrides go through ConfigService: validated
  // and coerced exactly like real env values (e.g. TRUST_PROXY '1' -> 1).
  const config = moduleRef.get(ConfigService<Env, true>);
  // ConfigService.set also writes process.env: remember the old values so app.close() can restore them.
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const validated = validateEnv({ ...process.env, ...env }) as Record<string, unknown>;
  for (const key of Object.keys(env)) config.set(key as keyof Env, validated[key]);
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  app.useLogger(logger);
  setupApp(app);
  await app.init();
  const close = app.close.bind(app);
  app.close = async () => {
    await close();
    await removeQueueKeys(queuePrefix);
    if (storage.localDir === undefined) await rm(storageRoot, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return { app, prisma: app.get(PrismaService), server: app.getHttpServer() as App, queuePrefix, storageRoot };
}

/** Deletes every Redis key under the prefix; best effort (Redis may be down on purpose in a test). */
async function removeQueueKeys(prefix: string): Promise<void> {
  const redis = new Redis(process.env['REDIS_URL'] ?? 'redis://127.0.0.1:6379', {
    lazyConnect: true,
    connectTimeout: 1000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  redis.on('error', () => undefined);
  try {
    await redis.connect();
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== '0');
  } catch {
    // nothing to clean
  } finally {
    redis.disconnect();
  }
}

/**
 * Records everything the process logs while it is active: Nest Logger calls plus raw stdout/stderr writes.
 * Used to prove that passwords and hashes never reach the logs (AC1.22, AC2.10).
 */
export function captureLogs(vi_: typeof vi): { text: () => string; restore: () => void } {
  const chunks: string[] = [];
  const record = (...args: unknown[]) => {
    chunks.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  const spies = (['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const).map((m) =>
    vi_.spyOn(Logger.prototype, m).mockImplementation(record),
  );
  const out = vi_.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    record(String(chunk));
    return true;
  });
  const err = vi_.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    record(String(chunk));
    return true;
  });
  const all = [...spies, out, err];
  return {
    text: () => chunks.join('\n'),
    restore: () => all.forEach((s) => s.mockRestore()),
  };
}

/** Set-Cookie headers of a supertest response as an array. */
export function setCookies(res: { headers: Record<string, unknown> }): string[] {
  const value = res.headers['set-cookie'];
  return Array.isArray(value) ? (value as string[]) : [];
}

export function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | undefined {
  const line = setCookies(res).find((c) => c.startsWith(`${name}=`));
  return line?.slice(name.length + 1).split(';')[0];
}
