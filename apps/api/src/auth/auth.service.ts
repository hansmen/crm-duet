import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auditedTransaction } from '../audit/audited-transaction.js';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import { defaultPipelineNestedCreate } from '../pipelines/default-pipeline.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthTokens } from './auth-cookies.js';
import type { AuthResult, LoginBody, RegisterBody } from './auth.schemas.js';
import { PasswordHasher } from './password-hasher.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

/** The only fields of a user and their workspaces that ever leave the API (AC3.5). */
const authResultSelect = {
  id: true,
  email: true,
  createdAt: true,
  memberships: {
    select: { role: true, workspace: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], // BR7, AC3.7
  },
} satisfies Prisma.UserSelect;

type AuthUser = Prisma.UserGetPayload<{ select: typeof authResultSelect }>;

export interface AuthOutcome {
  result: AuthResult;
  tokens: AuthTokens;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<Env, true>,
    private readonly sessions: SessionService,
  ) {}

  /** `body.email` is already normalized by the schema. Never updates an existing user (AC1.9, AC4.4). */
  async register(body: RegisterBody): Promise<AuthOutcome> {
    const passwordHash = await this.hasher.hash(body.password);
    const refresh = this.tokens.newRefreshToken();
    const refreshTtl = this.config.get('JWT_REFRESH_TTL', { infer: true });

    let user: AuthUser & { sessions: { id: string }[] };
    try {
      // One nested write: user + membership + workspace + default pipeline with stages (ADR 0009) + session + refresh token, atomic (BR1).
      const userId = randomUUID(); // the actor of the audit events of the new membership: the user themself
      [user] = await auditedTransaction<[AuthUser & { sessions: { id: string }[] }]>(this.prisma, userId, [
        this.prisma.user.create({
          data: {
            id: userId,
            email: body.email,
            passwordHash,
            memberships: {
              create: {
                role: 'owner',
                workspace: { create: { name: 'Personal workspace', pipelines: { create: defaultPipelineNestedCreate() } } },
              },
            },
            sessions: {
              create: {
                expiresAt: new Date(Date.now() + refreshTtl * 1000),
                refreshTokens: { create: { tokenHash: refresh.hash } },
              },
            },
          },
          select: { ...authResultSelect, sessions: { select: { id: true } } },
        }),
      ]);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Email is already registered');
      }
      throw err;
    }

    return this.outcome(user, user.sessions[0]!.id, refresh.token);
  }

  /** Exactly one password verification in every outcome, so response time does not reveal the account (BR6). */
  async login(body: LoginBody): Promise<AuthOutcome> {
    const user = await this.prisma.user.findUnique({
      where: { email: body.email },
      select: { id: true, passwordHash: true },
    });
    const ok = await this.hasher.verify(user?.passwordHash ?? null, body.password);
    if (!user || !user.passwordHash || !ok) throw new UnauthorizedException('Invalid credentials');

    // Also revokes the oldest active sessions beyond the limit (D5).
    const session = await this.sessions.create(user.id);

    const result = await this.me(user.id);
    return { result, tokens: await this.issue(user.id, session.sessionId, session.refreshToken) };
  }

  /** Rotates the refresh token (design §4.1). Every failure is a 401 `Invalid refresh token`. */
  async refresh(refreshCookie: unknown): Promise<AuthTokens> {
    const rotated = await this.sessions.rotate(refreshCookie);
    return {
      accessToken: await this.tokens.signAccess({ userId: rotated.userId, sessionId: rotated.sessionId }),
      refreshToken: rotated.refreshToken,
      accessTtlSeconds: this.config.get('JWT_ACCESS_TTL', { infer: true }),
      refreshTtlSeconds: rotated.refreshTtlSeconds,
    };
  }

  /**
   * Revokes the session named by the refresh cookie (even a used token) and/or by the access cookie.
   * Idempotent: garbage, unknown or missing cookies revoke nothing and are not an error.
   */
  async logout(refreshCookie: unknown, accessCookie: unknown): Promise<void> {
    const ids = new Set<string>();
    const fromRefresh = await this.sessions.sessionIdByRefreshToken(refreshCookie);
    if (fromRefresh) ids.add(fromRefresh);
    if (typeof accessCookie === 'string' && accessCookie !== '') {
      const auth = await this.tokens.verifyAccess(accessCookie);
      if (auth) ids.add(auth.sessionId);
    }
    if (ids.size > 0) await this.sessions.revoke([...ids]);
  }

  async me(userId: string): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: authResultSelect });
    if (!user) throw new UnauthorizedException('Authentication required');
    return toAuthResult(user);
  }

  private async outcome(user: AuthUser, sessionId: string, refreshToken: string): Promise<AuthOutcome> {
    return { result: toAuthResult(user), tokens: await this.issue(user.id, sessionId, refreshToken) };
  }

  private async issue(userId: string, sessionId: string, refreshToken: string): Promise<AuthTokens> {
    return {
      accessToken: await this.tokens.signAccess({ userId, sessionId }),
      refreshToken,
      accessTtlSeconds: this.config.get('JWT_ACCESS_TTL', { infer: true }),
      refreshTtlSeconds: this.config.get('JWT_REFRESH_TTL', { infer: true }),
    };
  }
}

function toAuthResult(user: AuthUser): AuthResult {
  return {
    user: { id: user.id, email: user.email, createdAt: user.createdAt.toISOString() },
    workspaces: user.memberships.map((m) => ({ id: m.workspace.id, name: m.workspace.name, role: m.role })),
  };
}
