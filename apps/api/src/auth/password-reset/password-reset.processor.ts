import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { MAIL_TRANSPORT, type MailTransport } from '../../mail/mail.transport.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { JOB_PASSWORD_RESET } from '../../queue/queue.constants.js';
import { errorLabel } from '../../queue/queue.service.js';
import { WorkerHost, type JobContext } from '../../queue/worker.host.js';
import { buildResetEmail } from './password-reset.email.js';
import { PasswordResetJob } from './password-reset.schemas.js';
import { ResetTokenCodec } from './password-reset.tokens.js';

/**
 * The `password-reset-email` job (design D1, §3.1). Everything that depends on the user happens here, not in the
 * HTTP request: find the user, store the token hash, send the email. Idempotent: the token is a function of
 * `requestId`, the row is keyed by it (`ON CONFLICT DO NOTHING`), and the email checks the current state first, so
 * a retry sends the same link. A transport failure is thrown so BullMQ retries; every "nothing to send" case
 * returns normally (the job is `completed`).
 *
 * Logs never contain the email address, the token, the link or an SMTP error message.
 */
@Injectable()
export class PasswordResetProcessor implements OnModuleInit {
  private readonly logger = new Logger(PasswordResetProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly codec: ResetTokenCodec,
    private readonly config: ConfigService<Env, true>,
    private readonly worker: WorkerHost,
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
  ) {}

  onModuleInit(): void {
    this.worker.register(JOB_PASSWORD_RESET, (job) => this.handle(job));
  }

  async handle(job: JobContext, now: Date = new Date()): Promise<void> {
    const parsed = PasswordResetJob.safeParse(job.data);
    if (!parsed.success) {
      this.logger.warn(`Job ${job.id ?? '?'} skipped: invalid payload`);
      return;
    }
    const { requestId, email, requestedAt: requestedAtIso } = parsed.data;

    // 1. Unknown email or an account without a password (D5): nothing to send.
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true, passwordHash: true } });
    if (!user || user.passwordHash === null) return;

    // 2. A link that is already dead is not sent. The TTL counts from the HTTP request, retries do not extend it.
    const ttlSeconds = this.config.get('PASSWORD_RESET_TTL', { infer: true });
    const requestedAt = new Date(requestedAtIso);
    const expiresAt = new Date(requestedAt.getTime() + ttlSeconds * 1000);
    if (now >= expiresAt) return;

    // 3. One row per request; a retry inserts nothing.
    const token = this.codec.tokenFor(requestId);
    const tokenHash = this.codec.hash(token);
    await this.prisma.$executeRaw`
      INSERT INTO password_reset_tokens (user_id, request_id, token_hash, requested_at, expires_at)
      VALUES (${user.id}::uuid, ${requestId}::uuid, ${tokenHash}, ${requestedAt}, ${expiresAt})
      ON CONFLICT (request_id) DO NOTHING`;

    // 4. Already used (a retry after the user finished), or a newer request exists: this email would be useless.
    const [state] = await this.prisma.$queryRaw<{ usedAt: Date | null; newest: boolean }[]>`
      SELECT t.used_at AS "usedAt",
             NOT EXISTS (
               SELECT 1 FROM password_reset_tokens n
               WHERE n.user_id = t.user_id AND (n.requested_at, n.id) > (t.requested_at, t.id)
             ) AS newest
      FROM password_reset_tokens t
      WHERE t.request_id = ${requestId}::uuid`;
    if (!state || state.usedAt !== null || !state.newest) return;

    // 5. Send. A rejection propagates: BullMQ retries with backoff (D10).
    const message = buildResetEmail({
      to: email,
      messageKey: this.codec.messageKeyFor(requestId),
      token,
      baseUrl: this.config.get('PASSWORD_RESET_URL', { infer: true }),
      // The time that is really left (the link counts from the request, a retried job has less than the full TTL).
      ttlMinutes: Math.max(1, Math.floor((expiresAt.getTime() - now.getTime()) / 60_000)),
      from: this.config.get('MAIL_FROM', { infer: true }),
    });
    try {
      await this.mail.send(message);
    } catch (err) {
      this.logger.warn(`Reset email for user ${user.id} not sent (attempt ${job.attemptsMade + 1}): ${errorLabel(err)}`);
      throw err;
    }
  }
}
