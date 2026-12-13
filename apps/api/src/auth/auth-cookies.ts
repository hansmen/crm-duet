import type { Response } from 'express';
import type { Env } from '../config/env.schema.js';

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';
/** The refresh cookie is only sent to /v1/auth/*, never to business routes. */
export const REFRESH_COOKIE_PATH = '/v1/auth';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds (JWT_ACCESS_TTL). */
  accessTtlSeconds: number;
  /** Seconds: JWT_REFRESH_TTL at login, the remaining session lifetime after a refresh. */
  refreshTtlSeconds: number;
}

/** HttpOnly cookies, host-only (no Domain). `Secure` follows NODE_ENV=production (BR9). */
export function setAuthCookies(res: Response, tokens: AuthTokens, nodeEnv: Env['NODE_ENV']): void {
  const secure = nodeEnv === 'production';
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: tokens.accessTtlSeconds * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    maxAge: tokens.refreshTtlSeconds * 1000,
  });
}

/**
 * Expires both cookies (logout, and every failed refresh). Attributes match setAuthCookies, otherwise
 * the browser would keep the original cookie.
 */
export function clearAuthCookies(res: Response, nodeEnv: Env['NODE_ENV']): void {
  const secure = nodeEnv === 'production';
  res.clearCookie(ACCESS_COOKIE, { httpOnly: true, secure, sameSite: 'lax', path: '/' });
  res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure, sameSite: 'strict', path: REFRESH_COOKIE_PATH });
}
