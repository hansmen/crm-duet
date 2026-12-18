import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import type { MailTransport } from '../../mail/mail.transport.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { WorkerHost } from '../../queue/worker.host.js';
import { JOB_PASSWORD_RESET } from '../../queue/queue.constants.js';
import { PasswordResetProcessor } from './password-reset.processor.js';
import { ResetTokenCodec } from './password-reset.tokens.js';

const REQUEST_ID = '0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';
const NOW = new Date('2026-12-18T12:00:00.000Z');
const payload = (over: Record<string, unknown> = {}) => ({
  requestId: REQUEST_ID,
  email: 'alice@acme.test',
  requestedAt: '2026-12-18T11:59:00.000Z',
  ...over,
});
const job = (data: unknown, attemptsMade = 0) => ({ id: `pwreset-${REQUEST_ID}`, name: JOB_PASSWORD_RESET, data, attemptsMade });

function setup(state: { usedAt: Date | null; newest: boolean } | undefined = { usedAt: null, newest: true }) {
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'user-1', passwordHash: '$argon2id$x' }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue(state ? [state] : []),
  };
  const mail: MailTransport & { send: ReturnType<typeof vi.fn> } = { send: vi.fn().mockResolvedValue(undefined) };
  const config = new ConfigService<Env, true>({
    PASSWORD_RESET_TTL: 1800,
    PASSWORD_RESET_URL: 'http://localhost:5173/reset-password',
    MAIL_FROM: 'CRM <no-reply@crm.local>',
  });
  const codec = new ResetTokenCodec('s'.repeat(40));
  const worker = { register: vi.fn() };
  const processor = new PasswordResetProcessor(
    prisma as unknown as PrismaService,
    codec,
    config,
    worker as unknown as WorkerHost,
    mail,
  );
  return { prisma, mail, codec, worker, processor };
}

describe('PasswordResetProcessor', () => {
  it('registers itself for the job name', () => {
    const { processor, worker } = setup();
    processor.onModuleInit();
    expect(worker.register).toHaveBeenCalledWith(JOB_PASSWORD_RESET, expect.any(Function));
  });

  it('AC-J3 sends the same token every time the same payload is processed, with one stored row', async () => {
    const { processor, mail, prisma } = setup();
    await processor.handle(job(payload()), NOW);
    await processor.handle(job(payload(), 1), NOW);

    expect(mail.send).toHaveBeenCalledTimes(2);
    const [a, b] = mail.send.mock.calls.map((c) => c[0] as { text: string; messageId: string });
    expect(a!.text).toBe(b!.text);
    expect(a!.messageId).toBe(b!.messageId);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2); // ON CONFLICT (request_id) DO NOTHING makes the second a no-op
    expect(String(prisma.$executeRaw.mock.calls[0]![0])).toContain('ON CONFLICT (request_id) DO NOTHING');
  });

  it('tells the time that is left, not the full TTL, when the job runs late', async () => {
    const { processor, mail } = setup();
    await processor.handle(job(payload({ requestedAt: '2026-12-18T11:45:00.000Z' }), 2), NOW); // 15 minutes ago
    expect((mail.send.mock.calls[0]![0] as { text: string }).text).toContain('valid for 15 minutes');
  });

  it('AC-S1 stores only the hash of the token that is mailed', async () => {
    const { processor, mail, prisma, codec } = setup();
    await processor.handle(job(payload()), NOW);
    const token = codec.tokenFor(REQUEST_ID);
    const values = prisma.$executeRaw.mock.calls[0]!.slice(1);
    expect(values).toContain(codec.hash(token));
    expect(values).not.toContain(token);
    expect((mail.send.mock.calls[0]![0] as { text: string }).text).toContain(`#token=${token}`);
    // expires_at = requestedAt + TTL, counted from the HTTP request
    expect(values).toContainEqual(new Date('2026-12-18T12:29:00.000Z'));
  });

  it('AC-J5 sends nothing for an unknown user', async () => {
    const { processor, mail, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue(null);
    await processor.handle(job(payload()), NOW);
    expect(mail.send).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('AC-J5 sends nothing for a user without a password', async () => {
    const { processor, mail, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', passwordHash: null });
    await processor.handle(job(payload()), NOW);
    expect(mail.send).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('AC-J5 sends nothing when the token is already used', async () => {
    const { processor, mail } = setup({ usedAt: new Date(), newest: true });
    await processor.handle(job(payload()), NOW);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('AC-J5 sends nothing when a newer request exists', async () => {
    const { processor, mail } = setup({ usedAt: null, newest: false });
    await processor.handle(job(payload()), NOW);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('AC-J5 sends nothing once the TTL has passed (the retry does not extend it)', async () => {
    const { processor, mail, prisma } = setup();
    await processor.handle(job(payload({ requestedAt: '2026-12-18T11:29:59.000Z' }), 3), NOW);
    expect(mail.send).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('ignores a malformed payload instead of failing forever', async () => {
    const { processor, mail, prisma } = setup();
    await processor.handle(job({ requestId: 'nope' }), NOW);
    await processor.handle(job(null), NOW);
    expect(mail.send).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('AC-J4 rethrows a transport failure (BullMQ retries) and logs neither email, token nor link', async () => {
    const { processor, mail, codec } = setup();
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(Logger.prototype, m).mockImplementation((msg: unknown) => void logs.push(String(msg))),
    );
    mail.send.mockRejectedValue(Object.assign(new Error('550 rejected alice@acme.test'), { code: 'EENVELOPE' }));
    await expect(processor.handle(job(payload()), NOW)).rejects.toThrow();
    spies.forEach((s) => s.mockRestore());

    const text = logs.join('\n');
    expect(text).toContain('EENVELOPE');
    expect(text).not.toContain('alice');
    expect(text).not.toContain(codec.tokenFor(REQUEST_ID));
    expect(text).not.toContain('#token=');
  });
});
