import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from './prisma.service.js';

describe('PrismaService', () => {
  // Port 1 is closed: if the constructor tried to connect, this would fail or hang.
  const config = new ConfigService<Env, true>({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/nothing_test' });

  it('connects lazily: construction opens no connection', () => {
    expect(() => new PrismaService(config)).not.toThrow();
  });

  it('AC4.11 disconnects once on module destroy', async () => {
    const prisma = new PrismaService(config);
    const disconnect = vi.spyOn(prisma, '$disconnect').mockResolvedValue(undefined);
    await prisma.onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('closes a never-used pool without errors', async () => {
    await expect(new PrismaService(config).onModuleDestroy()).resolves.toBeUndefined();
  });
});
