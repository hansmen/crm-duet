import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthTokens } from './auth-cookies.js';
import type { AuthResult, LoginBody, RegisterBody } from './auth.schemas.js';
import { PasswordHasher } from './password-hasher.js';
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
  ) {}

  /** `body.email` is already normalized by the schema. Never updates an existing user (AC1.9, AC4.4). */
  async register(body: RegisterBody): Promise<AuthOutcome> {
    const passwordHash = await this.hasher.hash(body.password);
    const refresh = this.tokens.newRefreshToken();
    const refreshTtl = this.config.get('JWT_REFRESH_TTL', { infer: true });

    let user: AuthUser & { sessions: { id: string }[] };
    try {
      // One nested write: user + membership + workspace + session + refresh token, atomic (BR1).
      user = await this.prisma.user.create({
        data: {
          email: body.email,
          passwordHash,
          memberships: { create: { role: 'owner', workspace: { create: { name: 'Personal workspace' } } } },
          sessions: {
            create: {
              expiresAt: new Date(Date.now() + refreshTtl * 1000),
              refreshTokens: { create: { tokenHash: refresh.hash } },
            },
          },
        },
        select: { ...authResultSelect, sessions: { select: { id: true } } },
      });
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

    const refresh = this.tokens.newRefreshToken();
    const refreshTtl = this.config.get('JWT_REFRESH_TTL', { infer: true });
    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        expiresAt: new Date(Date.now() + refreshTtl * 1000),
        refreshTokens: { create: { tokenHash: refresh.hash } },
      },
      select: { id: true },
    });

    const result = await this.me(user.id);
    return { result, tokens: await this.issue(user.id, session.id, refresh.token) };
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
