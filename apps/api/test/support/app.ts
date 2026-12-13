import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { setupApp } from '../../src/setup-app.js';

export interface TestApp {
  app: INestApplication<App>;
  prisma: PrismaService;
  server: App;
}

/** The real AppModule with the real HTTP setup, bound to the test database (see setup-test-env.ts). */
export async function createTestApp(): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  setupApp(app);
  await app.init();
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
