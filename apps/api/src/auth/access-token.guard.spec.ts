/* oxlint-disable typescript/unbound-method -- handlers are only used as metadata carriers */
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccessTokenGuard } from './access-token.guard.js';
import { Public } from './public.decorator.js';
import type { SessionService } from './session.service.js';
import type { TokenService } from './token.service.js';

class Ctrl {
  @Public()
  open() {}
  closed() {}
}

function ctx(handler: () => void, request: object): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => Ctrl,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('AccessTokenGuard', () => {
  const verifyAccess = vi.fn();
  const isActive = vi.fn();
  const guard = new AccessTokenGuard(
    new Reflector(),
    { verifyAccess } as unknown as TokenService,
    { isActive } as unknown as SessionService,
  );

  beforeEach(() => {
    verifyAccess.mockReset();
    isActive.mockReset();
    isActive.mockResolvedValue(true);
  });

  it('AC-S5 lets @Public() routes through without looking at cookies or the session', async () => {
    await expect(guard.canActivate(ctx(Ctrl.prototype.open, {}))).resolves.toBe(true);
    expect(verifyAccess).not.toHaveBeenCalled();
    expect(isActive).not.toHaveBeenCalled();
  });

  it('sets req.auth for a valid access cookie', async () => {
    verifyAccess.mockResolvedValue({ userId: 'u', sessionId: 's' });
    const req: Record<string, unknown> = { cookies: { access_token: 'tok' } };
    await expect(guard.canActivate(ctx(Ctrl.prototype.closed, req))).resolves.toBe(true);
    expect(verifyAccess).toHaveBeenCalledWith('tok');
    expect(req['auth']).toEqual({ userId: 'u', sessionId: 's' });
    expect(isActive).toHaveBeenCalledWith({ userId: 'u', sessionId: 's' });
  });

  it('AC-S1..S3 rejects with 401 when the session is not active, and leaves req.auth unset', async () => {
    verifyAccess.mockResolvedValue({ userId: 'u', sessionId: 's' });
    isActive.mockResolvedValue(false);
    const req: Record<string, unknown> = { cookies: { access_token: 'tok' } };
    await expect(guard.canActivate(ctx(Ctrl.prototype.closed, req))).rejects.toThrow(
      new UnauthorizedException('Authentication required'),
    );
    expect(req['auth']).toBeUndefined();
  });

  it('a session lookup failure is not swallowed (fail closed, 500)', async () => {
    verifyAccess.mockResolvedValue({ userId: 'u', sessionId: 's' });
    const boom = new Error('db down');
    isActive.mockRejectedValue(boom);
    await expect(
      guard.canActivate(ctx(Ctrl.prototype.closed, { cookies: { access_token: 'tok' } })),
    ).rejects.toBe(boom);
  });

  it.each([
    ['no cookies object', {}],
    ['no access cookie', { cookies: {} }],
    ['non-string cookie', { cookies: { access_token: { a: 1 } } }],
    ['empty cookie', { cookies: { access_token: '' } }],
  ])('AC3.2 rejects with 401 when there is %s', async (_n, req) => {
    await expect(guard.canActivate(ctx(Ctrl.prototype.closed, req))).rejects.toThrow(
      new UnauthorizedException('Authentication required'),
    );
    expect(verifyAccess).not.toHaveBeenCalled();
    expect(isActive).not.toHaveBeenCalled();
  });

  it('AC3.3 rejects with 401 when the token does not verify', async () => {
    verifyAccess.mockResolvedValue(null);
    await expect(
      guard.canActivate(ctx(Ctrl.prototype.closed, { cookies: { access_token: 'bad' } })),
    ).rejects.toThrow(UnauthorizedException);
    expect(isActive).not.toHaveBeenCalled();
  });
});
