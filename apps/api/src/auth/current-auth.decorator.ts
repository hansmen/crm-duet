import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from './token.service.js';

export type AuthenticatedRequest = Request & { auth?: AuthContext };

/** The `{ userId, sessionId }` the AccessTokenGuard took from the access token. */
export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth;
  // Only reachable on a @Public() route by mistake; fail closed instead of passing undefined on.
  if (!auth) throw new UnauthorizedException('Authentication required');
  return auth;
});
