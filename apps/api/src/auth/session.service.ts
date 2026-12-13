import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REFRESH_TOKEN_FORMAT, TokenService } from './token.service.js';
import type { AuthContext } from './token.service.js';

/** At most this many active sessions per user; a new login revokes the oldest ones beyond it (D5). */
export const MAX_ACTIVE_SESSIONS = 10;

export interface RotatedSession extends AuthContext {
  /** The new refresh token (plain; only its hash is stored). */
  refreshToken: string;
  /** Remaining lifetime of the session in seconds: rotation never extends it. */
  refreshTtlSeconds: number;
}

/**
 * Everything about sessions and refresh tokens. No interactive transactions (D4): every step is one
 * statement; the claim of a refresh token is a conditional UPDATE, so exactly one caller wins.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** A new session with its first refresh token; revokes the oldest active sessions beyond the limit (D5). */
  async create(userId: string): Promise<{ sessionId: string; refreshToken: string }> {
    const refresh = this.tokens.newRefreshToken();
    const now = new Date();
    const refreshTtl = this.config.get('JWT_REFRESH_TTL', { infer: true });
    const session = await this.prisma.session.create({
      data: {
        userId,
        expiresAt: new Date(now.getTime() + refreshTtl * 1000),
        refreshTokens: { create: { tokenHash: refresh.hash } },
      },
      select: { id: true },
    });

    const excess = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: MAX_ACTIVE_SESSIONS,
      select: { id: true },
    });
    await this.revoke(excess.map((s) => s.id));

    return { sessionId: session.id, refreshToken: refresh.token };
  }

  /**
   * Exchanges a refresh token for the next one (design §4.1). Every failure is the same 401.
   * A second use of a token, including a parallel one, is reuse and revokes the whole session (D3).
   */
  async rotate(rawToken: unknown): Promise<RotatedSession> {
    if (typeof rawToken !== 'string' || !REFRESH_TOKEN_FORMAT.test(rawToken)) throw invalidRefreshToken();

    const found = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hashRefreshToken(rawToken) },
      select: {
        id: true,
        usedAt: true,
        session: { select: { id: true, userId: true, expiresAt: true, revokedAt: true } },
      },
    });
    if (!found) throw invalidRefreshToken();

    const { session } = found;
    const now = new Date();
    if (session.revokedAt !== null || session.expiresAt.getTime() <= now.getTime()) throw invalidRefreshToken();
    if (found.usedAt !== null) throw await this.reuse(session.id);

    const claim = await this.prisma.refreshToken.updateMany({
      where: { id: found.id, usedAt: null },
      data: { usedAt: now },
    });
    if (claim.count === 0) throw await this.reuse(session.id);

    const next = this.tokens.newRefreshToken();
    await this.prisma.refreshToken.create({
      data: { sessionId: session.id, tokenHash: next.hash },
      select: { id: true },
    });

    return {
      userId: session.userId,
      sessionId: session.id,
      refreshToken: next.token,
      refreshTtlSeconds: Math.ceil((session.expiresAt.getTime() - now.getTime()) / 1000),
    };
  }

  /** Idempotent; already revoked sessions keep their original `revoked_at`. */
  async revoke(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    await this.prisma.session.updateMany({
      where: { id: { in: [...sessionIds] }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** The session a refresh token belongs to, even if the token is already used; null for garbage or unknown. */
  async sessionIdByRefreshToken(rawToken: unknown): Promise<string | null> {
    if (typeof rawToken !== 'string' || !REFRESH_TOKEN_FORMAT.test(rawToken)) return null;
    const found = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hashRefreshToken(rawToken) },
      select: { sessionId: true },
    });
    return found?.sessionId ?? null;
  }

  /** The guard's check (D2): the session exists, belongs to `userId`, is not revoked and has not expired. */
  async isActive({ userId, sessionId }: AuthContext): Promise<boolean> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { userId: true, expiresAt: true, revokedAt: true },
    });
    return (
      session !== null &&
      session.userId === userId &&
      session.revokedAt === null &&
      session.expiresAt.getTime() > Date.now()
    );
  }

  private async reuse(sessionId: string): Promise<UnauthorizedException> {
    await this.revoke([sessionId]);
    // Never log the token or its hash.
    this.logger.warn(`Refresh token reuse detected; session ${sessionId} revoked`);
    return invalidRefreshToken();
  }
}

function invalidRefreshToken(): UnauthorizedException {
  return new UnauthorizedException('Invalid refresh token');
}
