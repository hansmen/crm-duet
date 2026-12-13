/* oxlint-disable typescript/unbound-method -- handlers are only used as metadata carriers */
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccessTokenGuard } from './access-token.guard.js';
import { Public } from './public.decorator.js';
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
  const guard = new AccessTokenGuard(new Reflector(), { verifyAccess } as unknown as TokenService);

  beforeEach(() => verifyAccess.mockReset());

  it('lets @Public() routes through without looking at cookies', async () => {
    await expect(guard.canActivate(ctx(Ctrl.prototype.open, {}))).resolves.toBe(true);
    expect(verifyAccess).not.toHaveBeenCalled();
  });

  it('sets req.auth for a valid access cookie', async () => {
    verifyAccess.mockResolvedValue({ userId: 'u', sessionId: 's' });
    const req: Record<string, unknown> = { cookies: { access_token: 'tok' } };
    await expect(guard.canActivate(ctx(Ctrl.prototype.closed, req))).resolves.toBe(true);
    expect(verifyAccess).toHaveBeenCalledWith('tok');
    expect(req['auth']).toEqual({ userId: 'u', sessionId: 's' });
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
  });

  it('AC3.3 rejects with 401 when the token does not verify', async () => {
    verifyAccess.mockResolvedValue(null);
    await expect(
      guard.canActivate(ctx(Ctrl.prototype.closed, { cookies: { access_token: 'bad' } })),
    ).rejects.toThrow(UnauthorizedException);
  });
});
