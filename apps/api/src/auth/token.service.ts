import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../config/env.schema.js';

export interface AuthContext {
  userId: string;
  sessionId: string;
}

// exp and iat are mandatory: jsonwebtoken accepts a token without exp, which would never expire (security #3).
const AccessPayload = z.object({ sub: z.uuid(), sid: z.uuid(), exp: z.number().int(), iat: z.number().int() });

/** Shape of a refresh token: `randomBytes(32).toString('base64url')`. Checked before any database lookup. */
export const REFRESH_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** HS256 JWT `{ sub, sid, iat, exp }`: no email, roles or workspaces (ADR 0003). */
  signAccess({ userId, sessionId }: AuthContext): Promise<string> {
    return this.jwt.signAsync({ sid: sessionId }, { subject: userId });
  }

  /** Any failure (bad signature, expired, wrong alg, wrong payload shape) is `null`; callers answer 401. */
  async verifyAccess(token: string): Promise<AuthContext | null> {
    let payload: unknown;
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      return null;
    }
    const parsed = AccessPayload.safeParse(payload);
    return parsed.success ? { userId: parsed.data.sub, sessionId: parsed.data.sid } : null;
  }

  /** 32 random bytes; only the HMAC-SHA256 of the token is stored. */
  newRefreshToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hashRefreshToken(token) };
  }

  hashRefreshToken(token: string): string {
    return createHmac('sha256', this.config.get('JWT_REFRESH_SECRET', { infer: true }))
      .update(token)
      .digest('hex');
  }
}
