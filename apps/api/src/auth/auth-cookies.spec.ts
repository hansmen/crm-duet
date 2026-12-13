import type { Response } from 'express';
import { ACCESS_COOKIE, REFRESH_COOKIE, REFRESH_COOKIE_PATH, clearAuthCookies, setAuthCookies } from './auth-cookies.js';

function fakeRes() {
  const cookie = vi.fn();
  const clearCookie = vi.fn();
  return { res: { cookie, clearCookie } as unknown as Response, cookie, clearCookie };
}

const tokens = { accessToken: 'jwt', refreshToken: 'rt', accessTtlSeconds: 900, refreshTtlSeconds: 2_592_000 };

describe('auth cookies', () => {
  it('uses the documented names and refresh path', () => {
    expect(ACCESS_COOKIE).toBe('access_token');
    expect(REFRESH_COOKIE).toBe('refresh_token');
    expect(REFRESH_COOKIE_PATH).toBe('/v1/auth');
  });

  it.each([
    ['production', true],
    ['development', false],
    ['test', false],
  ] as const)('NODE_ENV=%s sets Secure=%s on both cookies', (nodeEnv, secure) => {
    const { res, cookie } = fakeRes();
    setAuthCookies(res, tokens, nodeEnv);
    expect(cookie).toHaveBeenCalledWith('access_token', 'jwt', {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 900_000,
    });
    expect(cookie).toHaveBeenCalledWith('refresh_token', 'rt', {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: '/v1/auth',
      maxAge: 2_592_000_000,
    });
  });

  it('never sets a Domain attribute', () => {
    const { res, cookie } = fakeRes();
    setAuthCookies(res, tokens, 'production');
    for (const call of cookie.mock.calls) expect(call[2]).not.toHaveProperty('domain');
  });

  it.each([
    ['production', true],
    ['development', false],
    ['test', false],
  ] as const)('AC-L1 clearAuthCookies (NODE_ENV=%s) uses the same attributes as issuing, Secure=%s', (nodeEnv, secure) => {
    const { res, clearCookie } = fakeRes();
    clearAuthCookies(res, nodeEnv);
    expect(clearCookie).toHaveBeenCalledTimes(2);
    expect(clearCookie).toHaveBeenCalledWith('access_token', { httpOnly: true, secure, sameSite: 'lax', path: '/' });
    expect(clearCookie).toHaveBeenCalledWith('refresh_token', {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: '/v1/auth',
    });
  });

  it('AC-R1 the refresh cookie Max-Age is the remaining session lifetime, the access cookie keeps the access TTL', () => {
    const { res, cookie } = fakeRes();
    setAuthCookies(res, { ...tokens, refreshTtlSeconds: 3600 }, 'development');
    expect(cookie).toHaveBeenCalledWith('access_token', 'jwt', expect.objectContaining({ maxAge: 900_000 }));
    expect(cookie).toHaveBeenCalledWith('refresh_token', 'rt', expect.objectContaining({ maxAge: 3_600_000 }));
  });
});
