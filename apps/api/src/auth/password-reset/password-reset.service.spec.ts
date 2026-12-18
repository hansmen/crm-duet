import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { JOB_PASSWORD_RESET } from '../../queue/queue.constants.js';
import { QueueUnavailableError, type QueueService } from '../../queue/queue.service.js';
import type { PasswordHasher } from '../password-hasher.js';
import { PasswordResetService } from './password-reset.service.js';
import { ResetTokenCodec } from './password-reset.tokens.js';

function setup() {
  const prisma = {
    passwordResetToken: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    $executeRaw: vi.fn(),
  };
  const queue = { add: vi.fn().mockResolvedValue(undefined) };
  const hasher = { hash: vi.fn().mockResolvedValue('$argon2id$new') };
  const codec = new ResetTokenCodec('s'.repeat(40));
  const service = new PasswordResetService(
    queue as unknown as QueueService,
    prisma as unknown as PrismaService,
    hasher as unknown as PasswordHasher,
    codec,
  );
  return { prisma, queue, hasher, codec, service };
}

describe('PasswordResetService.request', () => {
  it('AC-Q3 never touches the database and enqueues a payload of the same shape for any email', async () => {
    const { service, queue, prisma } = setup();
    await service.request('exists@acme.test');
    await service.request('nobody@nowhere.test');

    const prismaCalls = [
      prisma.passwordResetToken.findUnique,
      prisma.user.findUnique,
      prisma.$queryRaw,
      prisma.$executeRaw,
    ].map((fn) => fn.mock.calls.length);
    expect(prismaCalls).toEqual([0, 0, 0, 0]);
    expect(queue.add).toHaveBeenCalledTimes(2);
    const [[name1, data1, id1], [, data2]] = queue.add.mock.calls as [[string, Record<string, unknown>, string], [string, Record<string, unknown>]];
    expect(name1).toBe(JOB_PASSWORD_RESET);
    expect(Object.keys(data1).sort()).toEqual(['email', 'requestId', 'requestedAt']);
    expect(Object.keys(data2).sort()).toEqual(Object.keys(data1).sort());
    expect(id1).toBe(`pwreset-${String(data1['requestId'])}`);
    expect(data1['requestId']).not.toBe(data2['requestId']);
    expect(JSON.stringify(data1)).not.toMatch(/token|hash/i);
  });

  it('AC-Q6 answers 503 when the queue is unavailable', async () => {
    const { service, queue } = setup();
    queue.add.mockRejectedValue(new QueueUnavailableError());
    await expect(service.request('a@acme.test')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('PasswordResetService.confirm', () => {
  it('AC-C7 rejects an unknown token without running Argon2 or the update', async () => {
    const { service, prisma, hasher } = setup();
    prisma.passwordResetToken.findUnique.mockResolvedValue(null);
    await expect(service.confirm('A'.repeat(43), 'new password 123')).rejects.toThrow('Invalid or expired reset token');
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it.each([
    ['used', { usedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }],
    ['expired', { usedAt: null, expiresAt: new Date(Date.now() - 1000) }],
  ])('rejects a %s token before hashing', async (_name, row) => {
    const { service, prisma, hasher } = setup();
    prisma.passwordResetToken.findUnique.mockResolvedValue(row);
    await expect(service.confirm('A'.repeat(43), 'new password 123')).rejects.toBeInstanceOf(BadRequestException);
    expect(hasher.hash).not.toHaveBeenCalled();
  });

  it('looks the token up by its HMAC, never by the raw token', async () => {
    const { service, prisma, codec } = setup();
    prisma.passwordResetToken.findUnique.mockResolvedValue(null);
    const token = codec.tokenFor('0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f');
    await service.confirm(token, 'new password 123').catch(() => undefined);
    expect(prisma.passwordResetToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: codec.hash(token) } }),
    );
  });

  it('AC-C10 changes the password and revokes sessions in one statement; no row from it means 400', async () => {
    const { service, prisma, hasher } = setup();
    prisma.passwordResetToken.findUnique.mockResolvedValue({ usedAt: null, expiresAt: new Date(Date.now() + 60_000) });
    prisma.$queryRaw.mockResolvedValue([{ id: 'user-1' }]);
    await service.confirm('A'.repeat(43), 'new password 123');
    expect(hasher.hash).toHaveBeenCalledWith('new password 123');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = (prisma.$queryRaw.mock.calls[0]![0] as string[]).join('?');
    expect(sql).toMatch(/WITH claimed AS[\s\S]*UPDATE users[\s\S]*UPDATE sessions/);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();

    prisma.$queryRaw.mockResolvedValue([]); // lost the race / superseded between the check and the statement
    await expect(service.confirm('A'.repeat(43), 'new password 123')).rejects.toThrow('Invalid or expired reset token');
  });
});
