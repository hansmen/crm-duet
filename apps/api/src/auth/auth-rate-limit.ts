import { applyDecorators, ExecutionContext, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { hours, minutes, SkipThrottle, Throttle, ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Response } from 'express';
import { normalizeEmail } from '../common/normalize-email.js';
import { onStorageFailure } from '../rate-limit/storage-failure.js';

/**
 * Throttler names registered in AuthModule: one counter by client IP, one by (normalized) email.
 * The IP one is named `default` so that its headers are the standard `Retry-After` / `X-RateLimit-*`
 * (the throttler suffixes the headers of every other name, e.g. `Retry-After-email`).
 */
export const IP_THROTTLER = 'default';
export const EMAIL_THROTTLER = 'email';

/** `ttl` in milliseconds. Counters are per route and per application instance (in-memory storage) unless RATE_LIMIT_STORAGE=redis. */
export const AUTH_RATE_LIMITS = {
  login: {
    [IP_THROTTLER]: { limit: 10, ttl: minutes(1) },
    [EMAIL_THROTTLER]: { limit: 10, ttl: minutes(15) },
  },
  register: { [IP_THROTTLER]: { limit: 10, ttl: hours(1) } },
  refresh: { [IP_THROTTLER]: { limit: 30, ttl: minutes(1) } },
  logout: { [IP_THROTTLER]: { limit: 30, ttl: minutes(1) } },
  // CRM-024 D7: per IP and per (normalized) email on request, so a victim's inbox cannot be flooded; confirm per IP.
  passwordResetRequest: {
    [IP_THROTTLER]: { limit: 5, ttl: minutes(15) },
    [EMAIL_THROTTLER]: { limit: 3, ttl: hours(1) },
  },
  passwordResetConfirm: { [IP_THROTTLER]: { limit: 10, ttl: minutes(15) } },
} as const;

export type AuthRateLimitedRoute = keyof typeof AUTH_RATE_LIMITS;

/**
 * CRM-047: routes that answer 503 when the throttler storage (Redis) is down, because their limit is what protects
 * credentials and inboxes. Every other limited route fails open (request allowed, outage logged).
 */
export const FAIL_CLOSED_ROUTES: readonly AuthRateLimitedRoute[] = ['login', 'register', 'passwordResetRequest', 'passwordResetConfirm'];
const FAIL_CLOSED_KEY = 'auth-rate-limit:fail-closed';

/** Longest address the schema accepts after normalization (see `Email` in auth.schemas.ts). */
const MAX_EMAIL_LENGTH = 254;

/**
 * Tracker of the email throttler (login and password reset request). The guard runs before validation pipes, so the body is
 * untrusted. It normalizes exactly like the schema (trim + lower case) and only then checks the length, so
 * the key is the address that actually signs in; anything that is not a string, or is too long even after
 * normalization, falls back to the IP (Zod answers 400 later).
 */
export function emailTracker(req: { body?: unknown; ip?: string }): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof email === 'string') {
    const normalized = normalizeEmail(email);
    if (normalized.length <= MAX_EMAIL_LENGTH) return `email:${normalized}`;
  }
  return `ip:${req.ip ?? 'unknown'}`;
}

/**
 * The email throttler does not send its own `X-RateLimit-*-email` headers (they would reveal how many sign-in
 * attempts an address had, security review CRM-023 #3). The throttler only writes the plain `Retry-After` for
 * the IP limit, so when any limit fires this guard sets the standard `Retry-After` itself.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      return await super.canActivate(context);
    } catch (err) {
      const closed = this.reflector.getAllAndOverride<boolean>(FAIL_CLOSED_KEY, [context.getHandler(), context.getClass()]);
      onStorageFailure(err, closed ? 'closed' : 'open', `auth:${context.getHandler().name}`);
      return true;
    }
  }

  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(detail.timeToBlockExpire));
    await super.throwThrottlingException(context, detail);
  }
}

/**
 * Rate limit for one auth route (D6): the throttler guard is attached to the method, not globally, so only
 * these routes are limited. The counter ticks on every request that reaches the route, whatever the outcome.
 */
export function AuthRateLimit(route: AuthRateLimitedRoute): MethodDecorator {
  return applyDecorators(
    UseGuards(AuthThrottlerGuard),
    SetMetadata(FAIL_CLOSED_KEY, FAIL_CLOSED_ROUTES.includes(route)),
    Throttle(AUTH_RATE_LIMITS[route]),
    SkipThrottle({ [EMAIL_THROTTLER]: route !== 'login' && route !== 'passwordResetRequest' }),
  ) as MethodDecorator;
}
