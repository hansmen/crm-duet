import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { validateEnv, type Env } from '../../src/config/env.schema.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { setupApp } from '../../src/setup-app.js';

export interface TestApp {
  app: INestApplication<App>;
  prisma: PrismaService;
  server: App;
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
}

/** Storage that counts nothing and never blocks. */
const neverBlockingStorage = {
  increment: () => Promise.resolve({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const { throttle = false, env = {} } = options;
  let builder = Test.createTestingModule({ imports: [AppModule] });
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
  setupApp(app);
  await app.init();
  const close = app.close.bind(app);
  app.close = async () => {
    await close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return { app, prisma: app.get(PrismaService), server: app.getHttpServer() as App };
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
