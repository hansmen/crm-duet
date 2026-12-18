import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService, POOL_OPTIONS } from './prisma.service.js';

const poolOptions = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock('@prisma/adapter-pg', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisma/adapter-pg')>();
  class SpyPrismaPg extends actual.PrismaPg {
    constructor(...args: ConstructorParameters<typeof actual.PrismaPg>) {
      super(...args);
      poolOptions.calls.push(args[0]);
    }
  }
  return { ...actual, PrismaPg: SpyPrismaPg };
});

describe('PrismaService', () => {
  // Port 1 is closed: if the constructor tried to connect, this would fail or hang.
  const config = new ConfigService<Env, true>({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/nothing_test' });

  it('connects lazily: construction opens no connection', () => {
    expect(() => new PrismaService(config)).not.toThrow();
  });

  it('CRM-020 bounds queries and keeps sockets alive in the pool', () => {
    new PrismaService(config);
    const options = poolOptions.calls.at(-1);
    expect(options).toMatchObject({
      connectionString: 'postgresql://u:p@127.0.0.1:1/nothing_test',
      connectionTimeoutMillis: 5_000,
      statement_timeout: 10_000,
      query_timeout: 15_000,
      keepAlive: true,
    });
    expect(POOL_OPTIONS.query_timeout).toBeGreaterThan(POOL_OPTIONS.statement_timeout);
  });

  it('CRM-005 closes abandoned transactions on the server, above query_timeout', () => {
    new PrismaService(config);
    expect(poolOptions.calls.at(-1)).toMatchObject({ idle_in_transaction_session_timeout: 20_000 });
    expect(POOL_OPTIONS.idle_in_transaction_session_timeout).toBeGreaterThan(POOL_OPTIONS.query_timeout);
  });

  it('CRM-005 uses the minimal Prisma error format (no source code frame in errors)', async () => {
    const prisma = new PrismaService(config);
    const err = await prisma.user
      .findMany({ where: { email: 12345 as unknown as string } })
      .then(() => undefined, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err?.message).not.toContain('prisma.service.spec');
    await prisma.onApplicationShutdown();
  });

  it('AC4.11 disconnects once on module destroy', async () => {
    const prisma = new PrismaService(config);
    const disconnect = vi.spyOn(prisma, '$disconnect').mockResolvedValue(undefined);
    await prisma.onApplicationShutdown();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('closes a never-used pool without errors', async () => {
    await expect(new PrismaService(config).onApplicationShutdown()).resolves.toBeUndefined();
  });
});
