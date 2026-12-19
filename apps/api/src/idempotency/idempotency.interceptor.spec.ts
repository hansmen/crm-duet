import { HttpCode, type ExecutionContext } from '@nestjs/common';
import { Reflector, type ModuleRef } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';
import { IDEMPOTENT_KEY } from './idempotency.decorator.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import type { IdempotencyService } from './idempotency.service.js';

class Routes {
  @HttpCode(200)
  explicit(): void {}

  implicit(): void {}
}

function setup(handler: () => void, method: string, claimOutcome: unknown) {
  Reflect.defineMetadata(IDEMPOTENT_KEY, { routeId: 'x.create', service: Object, method: 'get' }, handler);
  const claim = { id: 'c1', token: 't1' };
  const keys = {
    claim: vi.fn().mockResolvedValue(claimOutcome ?? { kind: 'claimed', claim }),
    snapshot: vi.fn().mockResolvedValue(undefined),
    release: vi.fn().mockResolvedValue(undefined),
  };
  const res = { setHeader: vi.fn(), status: vi.fn() };
  const req = {
    method,
    headersDistinct: { 'idempotency-key': ['key-1'] },
    workspace: { workspaceId: 'w', userId: 'u', role: 'member' },
    params: {},
    body: { a: 1 },
  };
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  const interceptor = new IdempotencyInterceptor(new Reflector(), {} as ModuleRef, keys as unknown as IdempotencyService);
  return { interceptor, context, keys, res };
}

describe('IdempotencyInterceptor stored status (CRM-048 AC24)', () => {
  it('stores the status the route will answer with: @HttpCode(200) -> 200, a POST without it -> 201', async () => {
    for (const [handler, method, expected] of [
      [Routes.prototype.explicit, 'POST', 200],
      [Routes.prototype.implicit, 'POST', 201],
      [Routes.prototype.implicit, 'PUT', 200],
    ] as const) {
      const { interceptor, context, keys } = setup(handler, method, undefined);
      await firstValueFrom(await interceptor.intercept(context, { handle: () => of({ id: 'r1' }) }));
      expect(keys.snapshot).toHaveBeenCalledWith(expect.anything(), expected, { id: 'r1' });
    }
  });

  it('a replay answers with the stored status and body', async () => {
    const { interceptor, context, res } = setup(Routes.prototype.explicit, 'POST', { kind: 'replay', resourceId: 'r1', status: 200, body: { id: 'r1' } });
    const handle = vi.fn();
    await expect(firstValueFrom(await interceptor.intercept(context, { handle }))).resolves.toEqual({ id: 'r1' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true');
    expect(handle).not.toHaveBeenCalled();
  });
});
