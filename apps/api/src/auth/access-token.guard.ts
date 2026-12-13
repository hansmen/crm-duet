import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ACCESS_COOKIE } from './auth-cookies.js';
import type { AuthenticatedRequest } from './current-auth.decorator.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

/**
 * Global guard (APP_GUARD): every route requires a valid access-token cookie unless it is @Public().
 * After the JWT check it looks the session up by primary key (ADR 0003 Amendment CRM-023, D2): a revoked,
 * expired or foreign session is a 401 even for a correctly signed token. @Public() routes never touch the database.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token: unknown = request.cookies?.[ACCESS_COOKIE];
    const auth = typeof token === 'string' && token !== '' ? await this.tokens.verifyAccess(token) : null;
    if (!auth || !(await this.sessions.isActive(auth))) throw new UnauthorizedException('Authentication required');
    request.auth = auth;
    return true;
  }
}
