import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service.js';
import { JOB_PASSWORD_RESET, passwordResetJobId } from '../../queue/queue.constants.js';
import { errorLabel, QueueService, QueueUnavailableError } from '../../queue/queue.service.js';
import { PasswordHasher } from '../password-hasher.js';
import {
  INVALID_RESET_TOKEN_MESSAGE,
  PASSWORD_RESET_UNAVAILABLE_MESSAGE,
  type PasswordResetJob,
} from './password-reset.schemas.js';
import { ResetTokenCodec } from './password-reset.tokens.js';

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly queue: QueueService,
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly codec: ResetTokenCodec,
  ) {}

  /**
   * D1: validation and rate limiting happened before; this only enqueues. It reads nothing from the database and
   * its payload has the same shape for every email, so the response cannot tell whether the account exists.
   * Redis down is a 503 for every email alike (D6).
   */
  async request(email: string): Promise<void> {
    const requestId = randomUUID();
    const payload: PasswordResetJob = { requestId, email, requestedAt: new Date().toISOString() };
    try {
      await this.queue.add(JOB_PASSWORD_RESET, payload, passwordResetJobId(requestId));
    } catch (err) {
      if (err instanceof QueueUnavailableError) {
        this.logger.error(`Password reset request not queued: ${errorLabel(err)}`);
        throw new ServiceUnavailableException(PASSWORD_RESET_UNAVAILABLE_MESSAGE);
      }
      throw err;
    }
  }

  /**
   * D4: changes the password and revokes every active session of the user in ONE SQL statement (data-modifying CTEs;
   * no interactive transaction, CRM-027), so it is all or nothing and exactly one of two parallel confirms wins.
   * The token is valid only if it is unused, not expired and the newest of the user's requests (D3).
   * Argon2 runs before the statement so that the slow hash holds no row; an obviously bad token skips it (AC-C7).
   */
  async confirm(token: string, password: string): Promise<void> {
    const tokenHash = this.codec.hash(token);
    const known = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { usedAt: true, expiresAt: true },
    });
    if (!known || known.usedAt !== null || known.expiresAt <= new Date()) {
      throw new BadRequestException(INVALID_RESET_TOKEN_MESSAGE);
    }

    const passwordHash = await this.hasher.hash(password);
    const changed = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH claimed AS (
        UPDATE password_reset_tokens t SET used_at = now()
        WHERE t.token_hash = ${tokenHash} AND t.used_at IS NULL AND t.expires_at > now()
          AND NOT EXISTS (
            SELECT 1 FROM password_reset_tokens n
            WHERE n.user_id = t.user_id AND (n.requested_at, n.id) > (t.requested_at, t.id)
          )
        RETURNING t.user_id
      ), changed AS (
        UPDATE users u SET password_hash = ${passwordHash}, updated_at = now()
        FROM claimed c WHERE u.id = c.user_id
        RETURNING u.id
      ), revoked AS (
        UPDATE sessions s SET revoked_at = now()
        FROM changed ch WHERE s.user_id = ch.id AND s.revoked_at IS NULL
        RETURNING s.id
      )
      SELECT id FROM changed`;
    if (changed.length === 0) throw new BadRequestException(INVALID_RESET_TOKEN_MESSAGE);
  }
}
