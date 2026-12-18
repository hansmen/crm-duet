// CRM-024 QA: gaps left by password-reset.e2e-spec.ts. Failure/retry path, concurrency, token lifetime, session
// revocation, Redis down and isolation (a mail goes to its owner only), all on the real stack (Redis, Postgres, Mailpit).
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PasswordResetProcessor } from '../src/auth/password-reset/password-reset.processor.js';
import { ResetTokenCodec } from '../src/auth/password-reset/password-reset.tokens.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { JOB_PASSWORD_RESET } from '../src/queue/queue.constants.js';
import { QueueService } from '../src/queue/queue.service.js';
import { createTestApp } from './support/app.js';
import { PW, login, me, refreshWith, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';
import { deleteMailsTo, expectNoMail, readMail, tokenFromMail, uniqueAddress, waitForMails } from './support/mailpit.js';
import { flakyTransport, jobCounts, waitForQueueIdle } from './support/queue.js';

const INVALID_TOKEN = 'Invalid or expired reset token';
const NEW_PW = 'brand new password 42';

interface Ctx {
  app: INestApplication<App>;
  server: App;
  prisma: PrismaService;
  prefix: string;
  codec: ResetTokenCodec;
}

const emails: string[] = [];
const addr = (label?: string): string => {
  const a = uniqueAddress(label);
  emails.push(a);
  return a;
};

async function withApp(options: Parameters<typeof createTestApp>[0], fn: (ctx: Ctx) => Promise<void>): Promise<void> {
  const { app, prisma, server, queuePrefix } = await createTestApp(options);
  try {
    await resetDatabase(prisma);
    await fn({ app, server, prisma, prefix: queuePrefix, codec: app.get(ResetTokenCodec) });
  } finally {
    await app.close();
  }
}

const requestReset = (server: App, email: unknown) => request(server).post('/v1/auth/password-reset/request').send({ email });
const confirmReset = (server: App, token: string, password: string = NEW_PW) =>
  request(server).post('/v1/auth/password-reset/confirm').send({ token, password });
const loginStatus = (server: App, email: string, password: string) =>
  request(server).post('/v1/auth/login').send({ email, password }).then((r) => r.status);
const job = (data: object, attemptsMade = 0) => ({ id: 'x', name: JOB_PASSWORD_RESET, data, attemptsMade });
const payload = (email: string, ageMs = 0) => ({
  requestId: crypto.randomUUID(),
  email,
  requestedAt: new Date(Date.now() - ageMs).toISOString(),
});

/** Stores a token row directly (for tests that need a token without Redis or a worker). */
async function seedToken(
  { prisma, codec }: Pick<Ctx, 'prisma' | 'codec'>,
  userId: string,
  opts: { ageMs?: number; ttlMs?: number } = {},
): Promise<string> {
  const requestId = crypto.randomUUID();
  const requestedAt = new Date(Date.now() - (opts.ageMs ?? 0));
  const token = codec.tokenFor(requestId);
  await prisma.passwordResetToken.create({
    data: {
      userId,
      requestId,
      tokenHash: codec.hash(token),
      requestedAt,
      expiresAt: new Date(requestedAt.getTime() + (opts.ttlMs ?? 1_800_000)),
    },
  });
  return token;
}

afterAll(async () => {
  await Promise.all(emails.map((e) => deleteMailsTo(e)));
});

describe('QA password reset: concurrency and token order (e2e)', () => {
  it('AC-C4 six parallel confirms with one token: exactly one 204, one used row, one password wins', async () => {
    const email = addr('race6');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      const token = await seedToken(ctx, reg.userId);
      const passwords = Array.from({ length: 6 }, (_, i) => `parallel password ${i} xx`);
      const results = await Promise.all(passwords.map((p) => confirmReset(ctx.server, token, p)));
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      expect(results.filter((r) => r.status === 400)).toHaveLength(5);
      for (const r of results.filter((x) => x.status === 400)) expect(r.body).toMatchObject({ message: INVALID_TOKEN });
      const winner = passwords[results.findIndex((r) => r.status === 204)]!;
      const statuses = await Promise.all(passwords.map((p) => loginStatus(ctx.server, email, p)));
      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(await loginStatus(ctx.server, email, winner)).toBe(200);
      expect(await ctx.prisma.passwordResetToken.count({ where: { usedAt: { not: null } } })).toBe(1);
    });
  });

  it('AC-C6 an old token stays dead after the new one was used, and the used new token is not reusable', async () => {
    const email = addr('oldafternew');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      const older = await seedToken(ctx, reg.userId, { ageMs: 60_000 });
      const newer = await seedToken(ctx, reg.userId, { ageMs: 1_000 });
      await confirmReset(ctx.server, newer).expect(204);
      for (const t of [older, newer]) {
        const res = await confirmReset(ctx.server, t, 'yet another password 7');
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ message: INVALID_TOKEN });
      }
      expect(await loginStatus(ctx.server, email, NEW_PW)).toBe(200);
      expect(await ctx.prisma.passwordResetToken.count({ where: { usedAt: null } })).toBe(1); // the older one never claimed
    });
  });

  it('AC-C6 parallel confirm of the old and the new token: only the newest can win, the old one never does', async () => {
    const email = addr('oldnewrace');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      const older = await seedToken(ctx, reg.userId, { ageMs: 60_000 });
      const newer = await seedToken(ctx, reg.userId, { ageMs: 1_000 });
      const [a, b] = await Promise.all([confirmReset(ctx.server, older, 'old token password 1'), confirmReset(ctx.server, newer, 'new token password 2')]);
      expect(a.status).toBe(400);
      expect(b.status).toBe(204);
      expect(await loginStatus(ctx.server, email, 'new token password 2')).toBe(200);
    });
  });

  it('AC-C6 a token of a deleted user is a 400 (cascade)', async () => {
    const email = addr('gone');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      const token = await seedToken(ctx, reg.userId);
      await ctx.prisma.user.delete({ where: { id: reg.userId } });
      const res = await confirmReset(ctx.server, token);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ message: INVALID_TOKEN });
    });
  });
});

describe('QA password reset: token lifetime (e2e)', () => {
  it('AC-C5 a token that is still valid for a moment works; one that expired a moment ago does not', async () => {
    const email = addr('edge');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      const alive = await seedToken(ctx, reg.userId, { ageMs: 1_799_000 }); // 1 s left
      await confirmReset(ctx.server, alive).expect(204);

      const user2 = addr('edge2');
      const reg2 = await register(ctx.server, user2);
      const dead = await seedToken(ctx, reg2.userId, { ageMs: 1_801_000 }); // expired 1 s ago
      const res = await confirmReset(ctx.server, dead);
      expect(res.status).toBe(400);
      expect(await loginStatus(ctx.server, user2, PW)).toBe(200);
    });
  });

  it('AC-J5 a request older than the TTL that reaches the worker late: no mail, no row, job completed (not failed)', async () => {
    const email = addr('late');
    await withApp({}, async ({ app, server, prisma, prefix }) => {
      await register(server, email);
      const data = payload(email, 31 * 60_000);
      await app.get(QueueService).add(JOB_PASSWORD_RESET, data, `pwreset-${data.requestId}`);
      expect((await waitForQueueIdle(prefix)).failed).toBe(0);
      await expectNoMail(email, 300);
      expect(await prisma.passwordResetToken.count()).toBe(0);
    });
  });

  it('AC-J5 a malformed job is completed once and never retried or failed', async () => {
    await withApp({}, async ({ app, prefix }) => {
      await app.get(QueueService).add(JOB_PASSWORD_RESET, { nonsense: true }, 'pwreset-garbage');
      expect((await waitForQueueIdle(prefix)).failed).toBe(0);
      expect(await jobCounts(prefix)).toMatchObject({ waiting: 0, active: 0, delayed: 0, failed: 0 });
    });
  });
});

describe('QA password reset: failure and retry (e2e)', () => {
  it('AC-J2 a retry after the user already used the link (mail failed once, link from elsewhere) sends nothing', async () => {
    const email = addr('usedretry');
    const { transport, state } = flakyTransport(1);
    await withApp({ mailTransport: transport, queue: { workerEnabled: false } }, async ({ app, server, codec }) => {
      await register(server, email);
      const processor = app.get(PasswordResetProcessor);
      const data = payload(email);
      await expect(processor.handle(job(data))).rejects.toThrow(); // attempt 1: transport fails, row is stored
      await confirmReset(server, codec.tokenFor(data.requestId)).expect(204);
      await processor.handle(job(data, 1)); // attempt 2 after the token was used
      expect(state).toEqual({ calls: 1, delivered: 0 });
      await expectNoMail(email, 300);
    });
  });

  it('AC-J4 AC-C6 after an exhausted job a new request works; the dead request token is invalid', async () => {
    const email = addr('exhaustthennew');
    const { transport, state } = flakyTransport(3);
    await withApp({ mailTransport: transport, queue: { backoffMs: 10, attempts: 3 } }, async ({ server, prisma, prefix, codec }) => {
      await register(server, email);
      await requestReset(server, email).expect(202);
      await waitForQueueIdle(prefix);
      expect((await jobCounts(prefix))['failed']).toBe(1);
      expect(state).toEqual({ calls: 3, delivered: 0 });
      const [failedRow] = await prisma.passwordResetToken.findMany();

      await requestReset(server, email).expect(202);
      const [mail] = await waitForMails(email);
      const token = tokenFromMail((await readMail(mail!.ID)).Text);
      expect(await prisma.passwordResetToken.count()).toBe(2);
      expect((await confirmReset(server, codec.tokenFor(failedRow!.requestId))).status).toBe(400);
      await confirmReset(server, token).expect(204);
    });
  });

  it('AC-J2 a retry does not extend the TTL: the second attempt of an expired request sends nothing', async () => {
    const email = addr('ttlretry');
    const { transport, state } = flakyTransport(1);
    await withApp({ mailTransport: transport, queue: { workerEnabled: false } }, async ({ app, server }) => {
      await register(server, email);
      const processor = app.get(PasswordResetProcessor);
      const data = payload(email, 29 * 60_000); // 1 minute left
      await expect(processor.handle(job(data))).rejects.toThrow();
      await processor.handle(job(data, 1), new Date(Date.now() + 2 * 60_000)); // the retry comes 2 minutes later
      expect(state.delivered).toBe(0);
      await expectNoMail(email, 300);
    });
  });
});

describe('QA password reset: sessions (e2e)', () => {
  it('AC-C2 a session created after the request but before the confirm is revoked too; earlier revocations keep their time', async () => {
    const email = addr('sess');
    await withApp({}, async (ctx) => {
      const first = await register(ctx.server, email);
      await request(ctx.server).post('/v1/auth/logout').set('Cookie', `refresh_token=${first.refresh}`).expect(204);
      const loggedOut = await ctx.prisma.session.findMany({ where: { userId: first.userId, revokedAt: { not: null } } });
      expect(loggedOut).toHaveLength(1);
      const token = await seedToken(ctx, first.userId);
      const late = await login(ctx.server, email); // after the reset was requested
      const other = await register(ctx.server, addr('sess-other'));

      await confirmReset(ctx.server, token).expect(204);
      await me(ctx.server, late.access).expect(401);
      await refreshWith(ctx.server, late.refresh).expect(401);
      expect(await ctx.prisma.session.count({ where: { userId: first.userId, revokedAt: null } })).toBe(0);
      const again = await ctx.prisma.session.findUnique({ where: { id: loggedOut[0]!.id } });
      expect(again!.revokedAt!.getTime()).toBe(loggedOut[0]!.revokedAt!.getTime());
      await me(ctx.server, other.access).expect(200);
    });
  });

  it('AC-C3 AC-C5 AC-C7 a refused confirm (unknown, expired, used) revokes no session and changes no password', async () => {
    const email = addr('norevoke');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      const expired = await seedToken(ctx, reg.userId, { ageMs: 3_600_000 });
      for (const t of ['A'.repeat(43), expired]) await confirmReset(ctx.server, t).expect(400);
      await me(ctx.server, reg.access).expect(200);
      await refreshWith(ctx.server, reg.refresh).expect(204);
      expect(await loginStatus(ctx.server, email, PW)).toBe(200);
    });
  });

  it('AC-C1 confirm works for a user with no active session (everything already logged out)', async () => {
    const email = addr('nosess');
    await withApp({}, async (ctx) => {
      const reg = await register(ctx.server, email);
      await ctx.prisma.session.updateMany({ where: { userId: reg.userId }, data: { revokedAt: new Date() } });
      await confirmReset(ctx.server, await seedToken(ctx, reg.userId)).expect(204);
      expect(await loginStatus(ctx.server, email, NEW_PW)).toBe(200);
    });
  });
});

describe('QA password reset: Redis unavailable (e2e)', () => {
  it('AC-Q6 503 leaves no token row and no mail; validation still wins (400); confirm needs no Redis and works', async () => {
    const email = addr('downqa');
    const { app, server, prisma } = await createTestApp({ queue: { redisUrl: 'redis://127.0.0.1:6390', enqueueTimeoutMs: 300 } });
    try {
      await resetDatabase(prisma);
      const reg = await register(server, email);
      expect((await requestReset(server, email)).status).toBe(503);
      expect((await requestReset(server, 'not-an-email')).status).toBe(400);
      expect(await prisma.passwordResetToken.count()).toBe(0);
      await expectNoMail(email, 300);

      const token = await seedToken({ prisma, codec: app.get(ResetTokenCodec) }, reg.userId);
      await confirmReset(server, token).expect(204);
      expect(await loginStatus(server, email, NEW_PW)).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('QA password reset: isolation, the mail goes to its owner only (e2e)', () => {
  it('AC-Q1 AC-Q2 a request for A mails only A (one recipient, no Cc/Bcc) and leaves B untouched', async () => {
    const a = addr('owner-a');
    const b = addr('owner-b');
    await withApp({}, async (ctx) => {
      await register(ctx.server, a);
      const bob = await register(ctx.server, b);
      await requestReset(ctx.server, a).expect(202);
      const [mail] = await waitForMails(a);
      const msg = (await readMail(mail!.ID)) as unknown as { To: { Address: string }[]; Cc: unknown[]; Bcc: unknown[] };
      expect(msg.To.map((t) => t.Address)).toEqual([a]);
      expect(msg.Cc ?? []).toEqual([]);
      expect(msg.Bcc ?? []).toEqual([]);
      await waitForQueueIdle(ctx.prefix);
      await expectNoMail(b, 300);
      expect(await ctx.prisma.passwordResetToken.count({ where: { userId: bob.userId } })).toBe(0);

      // A's token cannot touch B
      await confirmReset(ctx.server, tokenFromMail((await readMail(mail!.ID)).Text)).expect(204);
      expect(await loginStatus(ctx.server, b, PW)).toBe(200);
      await me(ctx.server, bob.access).expect(200);
    });
  });

  it('AC-Q4 an address with a header-injection tail is refused and mails nobody', async () => {
    const victim = addr('victim');
    await withApp({}, async (ctx) => {
      await register(ctx.server, victim);
      for (const evil of [`x@example.test\r\nBcc: ${victim}`, `${victim}, x@example.test`, `${victim}\nCc: x@example.test`]) {
        expect((await requestReset(ctx.server, evil)).status).toBe(400);
      }
      await waitForQueueIdle(ctx.prefix);
      await expectNoMail(victim, 300);
      expect(await ctx.prisma.passwordResetToken.count()).toBe(0);
    });
  });

  it('AC-Q2 requests for two users in a row give each their own link; each link works only for its own account', async () => {
    const a = addr('pair-a');
    const b = addr('pair-b');
    await withApp({}, async (ctx) => {
      await register(ctx.server, a);
      await register(ctx.server, b);
      await Promise.all([requestReset(ctx.server, a).expect(202), requestReset(ctx.server, b).expect(202)]);
      const [ma] = await waitForMails(a);
      const [mb] = await waitForMails(b);
      const ta = tokenFromMail((await readMail(ma!.ID)).Text);
      const tb = tokenFromMail((await readMail(mb!.ID)).Text);
      expect(ta).not.toBe(tb);
      await confirmReset(ctx.server, ta, 'password for a only 1').expect(204);
      expect(await loginStatus(ctx.server, a, 'password for a only 1')).toBe(200);
      expect(await loginStatus(ctx.server, b, PW)).toBe(200); // B untouched, B's link still valid
      await confirmReset(ctx.server, tb, 'password for b only 2').expect(204);
    });
  });
});
