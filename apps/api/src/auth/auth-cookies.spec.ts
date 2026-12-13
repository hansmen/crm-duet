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

  it('clearAuthCookies clears both with the same path attributes', () => {
    const { res, clearCookie } = fakeRes();
    clearAuthCookies(res, 'production');
    expect(clearCookie).toHaveBeenCalledWith('access_token', expect.objectContaining({ path: '/', httpOnly: true }));
    expect(clearCookie).toHaveBeenCalledWith('refresh_token', expect.objectContaining({ path: '/v1/auth', httpOnly: true }));
  });
});
