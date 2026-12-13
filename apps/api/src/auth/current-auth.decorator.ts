import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from './token.service.js';

export type AuthenticatedRequest = Request & { auth?: AuthContext };

/** The `{ userId, sessionId }` the AccessTokenGuard took from the access token. */
export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  return ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth as AuthContext;
});
