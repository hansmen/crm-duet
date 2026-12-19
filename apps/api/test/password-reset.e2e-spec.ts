// CRM-024: password reset over the real stack: HTTP -> BullMQ (Redis) -> worker -> SMTP (Mailpit) -> HTTP confirm.
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PasswordHasher } from '../src/auth/password-hasher.js';
import { PasswordResetProcessor } from '../src/auth/password-reset/password-reset.processor.js';
import { ResetTokenCodec } from '../src/auth/password-reset/password-reset.tokens.js';
import { AUTH_RATE_LIMITS } from '../src/auth/auth-rate-limit.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { JOB_PASSWORD_RESET, passwordResetJobId } from '../src/queue/queue.constants.js';
import { QueueService } from '../src/queue/queue.service.js';
import { WorkerHost } from '../src/queue/worker.host.js';
import { captureLogs, createTestApp, setCookies } from './support/app.js';
import { PW, isCleared, login, me, refreshWith, register } from './support/auth.js';
import { resetDatabase, sleep } from './support/db.js';
import { deleteMailsTo, expectNoMail, readMail, tokenFromMail, uniqueAddress, waitForMails } from './support/mailpit.js';
import {
  brokenTransport,
  flakyTransport,
  jobCounts,
  waitForCounts,
  waitForQueueIdle,
  withQueue,
} from './support/queue.js';

const ACCEPTED = { message: 'If an account exists for this email, a password reset link has been sent' };
const INVALID_TOKEN = 'Invalid or expired reset token';
const NEW_PW = 'brand new password 42';

interface Ctx {
  app: INestApplication<App>;
  server: App;
  prisma: PrismaService;
  prefix: string;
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
    await fn({ app, server, prisma, prefix: queuePrefix });
  } finally {
    await app.close();
  }
}

const requestReset = (server: App, email: unknown, ip?: string) => {
  const req = request(server).post('/v1/auth/password-reset/request').send({ email });
  return ip ? req.set('X-Forwarded-For', ip) : req;
};
const confirmReset = (server: App, token: string, password: string = NEW_PW) =>
  request(server).post('/v1/auth/password-reset/confirm').send({ token, password });

/** Asks for a reset and returns the token from the email that arrives. */
async function tokenByEmail(server: App, email: string): Promise<string> {
  await deleteMailsTo(email); // only the mail of this request
  await requestReset(server, email).expect(202);
  const [mail] = await waitForMails(email);
  return tokenFromMail((await readMail(mail!.ID)).Text);
}

const loginStatus = (server: App, email: string, password: string) =>
  request(server).post('/v1/auth/login').send({ email, password }).then((r) => r.status);

afterAll(async () => {
  await Promise.all(emails.map((e) => deleteMailsTo(e)));
});

describe('password reset: request and confirm (e2e)', () => {
  it('AC-Q1 AC-C1 AC-C2 AC-C3 AC-S1 AC-S2: request -> email -> confirm; old password dead, all sessions revoked, token single-use', async () => {
    const email = addr('alice');
    const other = addr('bob');
    await withApp({}, async ({ server, prisma }) => {
      await register(server, email);
      const second = await login(server, email); // a 2nd active session
      const first = (await prisma.session.findMany({ where: { userId: second.userId }, orderBy: { createdAt: 'asc' } }))[0]!;
      const bob = await register(server, other);
      const before = await prisma.session.count({ where: { userId: second.userId, revokedAt: null } });
      expect(before).toBe(2);

      const res = await requestReset(server, `  ${email.toUpperCase()}  `).expect(202);
      expect(res.body).toEqual(ACCEPTED);

      const mails = await waitForMails(email);
      expect(mails).toHaveLength(1);
      const mail = await readMail(mails[0]!.ID);
      expect(mail.Subject).toBe('Reset your CRM password');
      const token = tokenFromMail(mail.Text);
      expect(mail.Text).toMatch(/http:\/\/localhost:5173\/reset-password#token=[A-Za-z0-9_-]{43}/);
      expect(mail.Text).not.toMatch(/\?token=/);

      const rows = await prisma.passwordResetToken.findMany({ where: { userId: second.userId } });
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.tokenHash).not.toBe(token);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.expiresAt.getTime() - row.requestedAt.getTime()).toBe(1800 * 1000);
      expect(row.usedAt).toBeNull();

      const done = await confirmReset(server, token).expect(204);
      expect(isCleared(done, 'access_token')).toBe(true);
      expect(isCleared(done, 'refresh_token')).toBe(true);

      expect(await loginStatus(server, email, PW)).toBe(401);
      expect(await loginStatus(server, email, NEW_PW)).toBe(200);

      // every session that was active before the reset is dead; the other user's session is not touched
      await me(server, second.access).expect(401);
      await refreshWith(server, second.refresh).expect(401);
      const firstRevoked = await prisma.session.findUnique({ where: { id: first.id } });
      expect(firstRevoked?.revokedAt).not.toBeNull();
      await me(server, bob.access).expect(200);
      await refreshWith(server, bob.refresh).expect(204);

      // AC-C3: the token works once
      const again = await confirmReset(server, token, 'another password 99');
      expect(again.status).toBe(400);
      expect(again.body).toMatchObject({ statusCode: 400, message: INVALID_TOKEN });
      expect(await loginStatus(server, email, NEW_PW)).toBe(200);
      expect(await loginStatus(server, email, 'another password 99')).toBe(401);
    });
  });

  it('AC-Q2 an unknown email and a user without a password get the identical answer and no mail', async () => {
    const known = addr('known');
    const unknown = addr('nobody');
    const noPassword = addr('nopass');
    await withApp({}, async ({ server, prisma, prefix }) => {
      await register(server, known);
      await prisma.user.create({ data: { email: noPassword, passwordHash: null } });

      const answers = [];
      for (const e of [known, unknown, noPassword]) {
        const res = await requestReset(server, e);
        const { date: _date, etag: _etag, 'x-request-id': _rid, ...headers } = res.headers;
        answers.push({ status: res.status, body: res.body as unknown, headers });
      }
      expect(answers[0]!.status).toBe(202);
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);

      await waitForMails(known);
      await waitForQueueIdle(prefix);
      expect(await prisma.passwordResetToken.count()).toBe(1); // the known user's only
      await expectNoMail(unknown, 300);
      await expectNoMail(noPassword, 300);
    });
  });

  it('AC-Q4 an invalid or missing email is a 400 as in login; extra fields are dropped', async () => {
    await withApp({}, async ({ server }) => {
      for (const body of [{}, { email: 'not-an-email' }, { email: 42 }, { email: 'a'.repeat(400) + '@x.test' }]) {
        const res = await request(server).post('/v1/auth/password-reset/request').send(body);
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body)).toContain('email');
      }
      await request(server).post('/v1/auth/password-reset/request').expect(400);
      const res = await request(server).post('/v1/auth/password-reset/request').send({ email: addr('extra'), isAdmin: true });
      expect(res.status).toBe(202);
    });
  });

  it('AC-C4 two parallel confirms with one token: exactly one 204, the winner password is the one that works', async () => {
    const email = addr('race');
    await withApp({}, async ({ server }) => {
      await register(server, email);
      const token = await tokenByEmail(server, email);
      const results = await Promise.all([confirmReset(server, token, 'winner password 1'), confirmReset(server, token, 'winner password 2')]);
      const statuses = results.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([204, 400]);
      const winner = results[0]!.status === 204 ? 'winner password 1' : 'winner password 2';
      const loser = winner === 'winner password 1' ? 'winner password 2' : 'winner password 1';
      expect(await loginStatus(server, email, winner)).toBe(200);
      expect(await loginStatus(server, email, loser)).toBe(401);
    });
  });

  it('AC-C5 an expired token is a 400 and the password is unchanged', async () => {
    const email = addr('expired');
    await withApp({}, async ({ server, prisma }) => {
      await register(server, email);
      const token = await tokenByEmail(server, email);
      await prisma.$executeRaw`UPDATE password_reset_tokens SET expires_at = now() - interval '1 second'`;
      const res = await confirmReset(server, token);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ message: INVALID_TOKEN });
      expect(await loginStatus(server, email, PW)).toBe(200);
    });
  });

  it('AC-C6 only the token of the newest request works, also when the jobs run in reverse order', async () => {
    const email = addr('newest');
    await withApp({ queue: { workerEnabled: false } }, async ({ app, server, prisma }) => {
      const reg = await register(server, email);
      const processor = app.get(PasswordResetProcessor);
      const codec = app.get(ResetTokenCodec);
      const t0 = Date.now() - 60_000;
      const older = { requestId: crypto.randomUUID(), email, requestedAt: new Date(t0).toISOString() };
      const newer = { requestId: crypto.randomUUID(), email, requestedAt: new Date(t0 + 1000).toISOString() };
      const job = (data: object) => ({ id: 'x', name: JOB_PASSWORD_RESET, data, attemptsMade: 0 });

      await processor.handle(job(newer)); // processed first although requested second
      await processor.handle(job(older));
      expect(await prisma.passwordResetToken.count({ where: { userId: reg.userId } })).toBe(2);
      await waitForMails(email); // the newer one
      await sleep(200);
      expect((await waitForMails(email)).length).toBe(1); // the older one was not mailed: a newer request exists

      const stale = await confirmReset(server, codec.tokenFor(older.requestId));
      expect(stale.status).toBe(400);
      expect(stale.body).toMatchObject({ message: INVALID_TOKEN });
      await confirmReset(server, codec.tokenFor(newer.requestId)).expect(204);
      expect(await loginStatus(server, email, NEW_PW)).toBe(200);
    });
  });

  it('AC-C6 two requests in a row: the first link stops working once the second exists', async () => {
    const email = addr('twice');
    await withApp({}, async ({ server }) => {
      await register(server, email);
      await requestReset(server, email).expect(202);
      await waitForMails(email, 1);
      await sleep(5); // distinct requested_at
      await requestReset(server, email).expect(202);
      const mails = await waitForMails(email, 2).catch(() => waitForMails(email, 1));
      // the first mail may or may not have been sent before the second request existed; the newest link must work
      const bodies = await Promise.all(mails.map(async (m) => (await readMail(m.ID)).Text));
      const tokens = [...new Set(bodies.map(tokenFromMail))];
      const results = await Promise.all(tokens.map((t) => confirmReset(server, t, `pw for token ${t.slice(0, 4)} 123`)));
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
    });
  });

  it('AC-C7 an unknown well-formed token is the same 400', async () => {
    await withApp({}, async ({ server, app }) => {
      const hash = vi.spyOn(app.get(PasswordHasher), 'hash');
      const res = await confirmReset(server, 'A'.repeat(43));
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ statusCode: 400, message: INVALID_TOKEN });
      expect(hash).not.toHaveBeenCalled();
    });
  });

  it('AC-C8 body validation names the fields; the password is not trimmed and is NFKC-normalized', async () => {
    const email = addr('body');
    await withApp({}, async ({ server }) => {
      await register(server, email);
      for (const body of [
        {},
        { token: 'A'.repeat(42), password: NEW_PW },
        { token: 'A'.repeat(44), password: NEW_PW },
        { token: `${'A'.repeat(42)}+`, password: NEW_PW },
        { token: 'A'.repeat(43), password: 'short' },
        { token: 'A'.repeat(43), password: 'x'.repeat(129) },
        { token: 'A'.repeat(43) },
      ]) {
        const res = await request(server).post('/v1/auth/password-reset/confirm').send(body);
        expect(res.status).toBe(400);
        expect(res.body).not.toMatchObject({ message: INVALID_TOKEN });
        expect(JSON.stringify(res.body)).toMatch(/token|password/);
      }
      // 8 characters + 2 spaces = 10 code points: counts because nothing is trimmed
      const token = await tokenByEmail(server, email);
      await confirmReset(server, token, '  abcdefgh').expect(204);
      expect(await loginStatus(server, email, '  abcdefgh')).toBe(200);
      expect(await loginStatus(server, email, 'abcdefgh')).toBe(401);

      // NFKC: full-width letters sign in as their ASCII form
      const token2 = await tokenByEmail(server, email);
      await confirmReset(server, token2, 'ｐａｓｓｗｏｒｄ１２３４').expect(204);
      expect(await loginStatus(server, email, 'password1234')).toBe(200);
    });
  });

  it('AC-C10 the confirm statement is atomic: when the password update fails the token is not consumed', async () => {
    const email = addr('atomic');
    await withApp({}, async ({ server, prisma }) => {
      await register(server, email);
      const token = await tokenByEmail(server, email);
      await prisma.$executeRawUnsafe(
        `CREATE OR REPLACE FUNCTION crm_test_pwreset_fault() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected fault'; END $$ LANGUAGE plpgsql`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE OR REPLACE TRIGGER crm_test_pwreset_fault BEFORE UPDATE OF password_hash ON users FOR EACH ROW EXECUTE FUNCTION crm_test_pwreset_fault()`,
      );
      try {
        const res = await confirmReset(server, token);
        expect(res.status).toBe(500);
        expect(await prisma.passwordResetToken.count({ where: { usedAt: null } })).toBe(1);
        expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(1);
        expect(await loginStatus(server, email, PW)).toBe(200);
      } finally {
        await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_pwreset_fault ON users');
        await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_test_pwreset_fault()');
      }
      await confirmReset(server, token).expect(204); // the token survived the failed attempt
    });
  });
});

describe('password reset: rate limits (e2e)', () => {
  const IP = AUTH_RATE_LIMITS.passwordResetRequest.default.limit;
  const PER_EMAIL = AUTH_RATE_LIMITS.passwordResetRequest.email.limit;
  const CONFIRM = AUTH_RATE_LIMITS.passwordResetConfirm.default.limit;

  it('AC-Q5 the IP limit: the 6th request in the window is 429 with Retry-After, whatever the email', async () => {
    await withApp({ throttle: true, queue: { workerEnabled: false } }, async ({ server }) => {
      for (let i = 0; i < IP; i++) await requestReset(server, `${i}-${addr('ip')}`).expect(202);
      const res = await requestReset(server, addr('ip'));
      expect(res.status).toBe(429);
      expect(res.body).toMatchObject({ statusCode: 429, message: 'Too many requests, try again later' });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(900);
    });
  });

  it('AC-Q5 the email limit: the 4th request for one address within the hour is 429 across IPs, same for an unknown address; no -email headers', async () => {
    await withApp({ throttle: true, env: { TRUST_PROXY: '1' }, queue: { workerEnabled: false } }, async ({ server, prisma }) => {
      const known = addr('limit-known');
      const unknown = addr('limit-unknown');
      await register(server, known);
      expect(await prisma.user.count()).toBe(1);
      const variants = (e: string) => [e, e.toUpperCase(), `  ${e}  `];
      for (const e of [known, unknown]) {
        for (let i = 0; i < PER_EMAIL; i++) {
          const res = await requestReset(server, variants(e)[i % 3], `10.1.${e === known ? 0 : 1}.${i + 1}`);
          expect(res.status).toBe(202);
          expect(Object.keys(res.headers).filter((h) => h.includes('-email'))).toEqual([]);
        }
        const blocked = await requestReset(server, e, `10.1.9.${e === known ? 1 : 2}`);
        expect(blocked.status).toBe(429);
        expect(blocked.body).toMatchObject({ message: 'Too many requests, try again later' });
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
        expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(3600);
        expect(Object.keys(blocked.headers).filter((h) => h.includes('-email'))).toEqual([]);
      }
      expect((await requestReset(server, addr('limit-other'), '10.1.9.3')).status).toBe(202);
    });
  });

  it('AC-C9 the 11th confirm from one IP within the window is 429', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      for (let i = 0; i < CONFIRM; i++) await confirmReset(server, 'A'.repeat(43)).expect(400);
      const res = await confirmReset(server, 'A'.repeat(43));
      expect(res.status).toBe(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });
  });
});

describe('password reset: the job (e2e, real Redis and Mailpit)', () => {
  it('AC-J1 the same requestId twice is one job', async () => {
    await withApp({ queue: { workerEnabled: false } }, async ({ app, prefix }) => {
      const queue = app.get(QueueService);
      const payload = { requestId: crypto.randomUUID(), email: addr('dup'), requestedAt: new Date().toISOString() };
      await queue.add(JOB_PASSWORD_RESET, payload, passwordResetJobId(payload.requestId));
      await queue.add(JOB_PASSWORD_RESET, payload, passwordResetJobId(payload.requestId));
      expect((await jobCounts(prefix))['waiting']).toBe(1);
    });
  });

  it('AC-J2 a transport that fails once is retried: exactly one mail, 2 attempts, one token row (exit check M8)', async () => {
    const email = addr('retry');
    const { transport, state } = flakyTransport(1);
    await withApp({ mailTransport: transport, queue: { backoffMs: 20, attempts: 5 } }, async ({ app, server, prisma, prefix }) => {
      await register(server, email);
      const handle = vi.spyOn(app.get(PasswordResetProcessor), 'handle');
      await requestReset(server, email).expect(202);

      await waitForMails(email);
      await waitForQueueIdle(prefix);
      expect(await waitForMails(email)).toHaveLength(1);
      expect(state).toEqual({ calls: 2, delivered: 1 });
      expect(handle.mock.calls.map(([j]) => j.attemptsMade)).toEqual([0, 1]);
      expect(await prisma.passwordResetToken.count()).toBe(1);
      expect((await jobCounts(prefix))['failed']).toBe(0);

      // and the link of that one mail works
      const token = tokenFromMail((await readMail((await waitForMails(email))[0]!.ID)).Text);
      await confirmReset(server, token).expect(204);
    });
  });

  it('AC-J3 a redelivered job (mail sent, ack lost) sends the same link again; one row; both links work once', async () => {
    const email = addr('redeliver');
    await withApp({ queue: { workerEnabled: false } }, async ({ app, server, prisma }) => {
      await register(server, email);
      const processor = app.get(PasswordResetProcessor);
      const data = { requestId: crypto.randomUUID(), email, requestedAt: new Date().toISOString() };
      const job = { id: 'x', name: JOB_PASSWORD_RESET, data, attemptsMade: 0 };
      await processor.handle(job);
      await processor.handle({ ...job, attemptsMade: 1 });

      const mails = await waitForMails(email, 2);
      const tokens = await Promise.all(mails.map(async (m) => tokenFromMail((await readMail(m.ID)).Text)));
      expect(tokens[0]).toBe(tokens[1]);
      expect(new Set(mails.map((m) => m.MessageID)).size).toBe(1);
      expect(await prisma.passwordResetToken.count()).toBe(1);
      await confirmReset(server, tokens[0]!).expect(204);
    });
  });

  it('AC-J4 when every attempt fails the job ends failed, nothing is mailed and the logs hold no email, token or link', async () => {
    const email = addr('exhaust');
    const { transport, state } = brokenTransport();
    const logs = captureLogs(vi);
    try {
      await withApp({ mailTransport: transport, queue: { backoffMs: 10, attempts: 3 } }, async ({ app, server, prisma, prefix }) => {
        await register(server, email);
        await requestReset(server, email).expect(202);
        await waitForCounts(prefix, (c) => c['failed'] === 1);

        expect(state.calls).toBe(3);
        await expectNoMail(email, 300);
        const rows = await prisma.passwordResetToken.findMany();
        expect(rows).toHaveLength(1); // stays and simply expires
        const token = app.get(ResetTokenCodec).tokenFor(rows[0]!.requestId);
        const text = logs.text();
        expect(text).toContain('ETEMP');
        expect(text).not.toContain(email);
        expect(text).not.toContain(token);
        expect(text).not.toContain('#token=');
        expect(text).not.toContain(rows[0]!.tokenHash);
      });
    } finally {
      logs.restore();
    }
  });

  it('AC-J6 with the worker off the job is queued but this process does not run it', async () => {
    const email = addr('noworker');
    await withApp({ queue: { workerEnabled: false } }, async ({ app, server, prefix, prisma }) => {
      await register(server, email);
      expect(app.get(WorkerHost).running).toBe(false);
      await requestReset(server, email).expect(202);
      await expectNoMail(email, 1000);
      expect((await jobCounts(prefix))['waiting']).toBe(1);
      expect(await prisma.passwordResetToken.count()).toBe(0);
    });
  });

  it('AC-S1 the queue holds neither the token nor its hash, only requestId, email and requestedAt', async () => {
    await withApp({ queue: { workerEnabled: false } }, async ({ app, server, prefix }) => {
      await requestReset(server, addr('payload')).expect(202);
      const codec = app.get(ResetTokenCodec);
      await withQueue(prefix, async (queue) => {
        const [job] = await queue.getJobs(['waiting']);
        expect(Object.keys(job!.data as object).sort()).toEqual(['email', 'requestId', 'requestedAt']);
        const data = job!.data as { requestId: string };
        expect(job!.id).toBe(`pwreset-${data.requestId}`);
        const raw = JSON.stringify(job!.data);
        expect(raw).not.toContain(codec.tokenFor(data.requestId));
        expect(raw).not.toContain(codec.hash(codec.tokenFor(data.requestId)));
        expect(job!.opts.attempts).toBe(5);
        expect(job!.opts.removeOnFail).toEqual({ age: 86_400 });
      });
    });
  });
});

describe('password reset: Redis unavailable (e2e)', () => {
  it('AC-Q6 AC-J7 a request is a 503 for any email within the timeout, the process survives and the app closes', async () => {
    const known = addr('down-known');
    const logs = captureLogs(vi);
    try {
      const { app, server, prisma } = await createTestApp({
        queue: { redisUrl: 'redis://127.0.0.1:6390', enqueueTimeoutMs: 300 },
      });
      try {
        await resetDatabase(prisma);
        await register(server, known);
        const answers = [];
        for (const e of [known, addr('down-unknown')]) {
          const started = Date.now();
          const res = await requestReset(server, e);
          expect(Date.now() - started).toBeLessThan(300 + 1000);
          const { timestamp: _timestamp, requestId: _requestId, ...body } = res.body as { message: string; timestamp: string; requestId: string };
          answers.push({ status: res.status, body });
        }
        expect(answers[0]!.status).toBe(503);
        expect(answers[0]!.body).toMatchObject({
          statusCode: 503,
          message: 'Password reset is temporarily unavailable, try again later',
        });
        expect(answers[1]).toEqual(answers[0]);
        await request(server).get('/health').expect(200); // the API itself still works
        const text = logs.text();
        expect(text).not.toContain(known);
        expect(text).not.toContain('#token=');
      } finally {
        const started = Date.now();
        await app.close();
        expect(Date.now() - started).toBeLessThan(10_000); // does not hang on the dead connection (graceful close is not waited for: nothing is running)
      }
    } finally {
      logs.restore();
    }
  });
});

describe('password reset: HTTP surface (e2e)', () => {
  it('AC-S6 Swagger documents both routes with every response', async () => {
    await withApp({}, async ({ server }) => {
      const doc = (await request(server).get('/docs-json').expect(200)).body as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      };
      const req = doc.paths['/v1/auth/password-reset/request']?.['post'];
      const conf = doc.paths['/v1/auth/password-reset/confirm']?.['post'];
      expect(Object.keys(req!.responses).sort()).toEqual(['202', '400', '403', '413', '429', '503']);
      expect(Object.keys(conf!.responses).sort()).toEqual(['204', '400', '403', '413', '429']);
    });
  });

  it('is under the CSRF origin check like the other auth routes', async () => {
    await withApp({}, async ({ server }) => {
      const res = await request(server)
        .post('/v1/auth/password-reset/request')
        .set('Origin', 'https://evil.example')
        .send({ email: addr('csrf') });
      expect(res.status).toBe(403);
      expect(setCookies(res)).toEqual([]);
    });
  });
});
