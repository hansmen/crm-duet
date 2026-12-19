import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { Response } from 'express';
import { onStorageFailure } from '../rate-limit/storage-failure.js';
import type { Env } from '../config/env.schema.js';
import type { AuthenticatedRequest } from './current-auth.decorator.js';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const THROTTLER_NAME = 'writes';

/** `/v1/workspaces`, `/v1/workspaces/...` (query string and trailing slash tolerated), nothing else. */
export const isWorkspaceWrite = (method: string, path: string): boolean =>
  WRITE_METHODS.has(method) && /^\/v1\/workspaces(?:\/|$)/i.test(path);

/**
 * CRM-035: rate limit of mutations under /v1/workspaces, per user (tracker = user id), storage shared with the auth limits
 * (in-memory per instance, or Redis with RATE_LIMIT_STORAGE=redis; fail-open when Redis is down, CRM-047). Global guard registered AFTER AccessTokenGuard (see AuthModule), so `req.auth` is set; a request
 * without it is left to that guard (401). Reads are not counted. The 429 is an HttpException: AllExceptionsFilter formats it.
 */
@Injectable()
export class WriteRateLimitGuard implements CanActivate {
  constructor(
    @Inject(ThrottlerStorage) private readonly storage: ThrottlerStorage,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!isWorkspaceWrite(req.method, req.path)) return true;
    const userId = req.auth?.userId;
    if (!userId) return true;

    const limit = this.config.get('WRITE_RATE_LIMIT', { infer: true });
    const ttl = this.config.get('WRITE_RATE_WINDOW_SECONDS', { infer: true }) * 1000;
    let record;
    try {
      record = await this.storage.increment(`writes:${userId}`, ttl, limit, 0, THROTTLER_NAME);
    } catch (err) {
      // CRM-047: fail open. A write limit is abuse control, not a credential barrier: a Redis outage must not stop all writes.
      onStorageFailure(err, 'open', 'writes');
      return true;
    }
    if (record.totalHits > limit) {
      const retryAfter = Math.max(1, record.timeToExpire);
      context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(retryAfter));
      throw new HttpException('Too many requests, try again later', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
