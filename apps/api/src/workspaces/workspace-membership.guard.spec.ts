import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MIN_ROLE_KEY } from './min-role.decorator.js';
import type { WorkspaceRequest } from './workspace-context.js';
import { WorkspaceMembershipGuard } from './workspace-membership.guard.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const USER = 'f1f1f1f1-1111-4111-8111-111111111111';

function setup(opts: { role?: string | null; min?: string; classMin?: string; auth?: boolean; param?: unknown } = {}) {
  const findUnique = vi.fn().mockResolvedValue(opts.role ? { role: opts.role } : null);
  const prisma = { membership: { findUnique } } as unknown as PrismaService;
  const reflector = new Reflector();
  // getAll with [handler, class] returns [handlerValue, classValue]
  vi.spyOn(reflector, 'getAll').mockImplementation((key) => (key === MIN_ROLE_KEY ? [opts.min, opts.classMin] : []) as never);
  const request = {
    params: { workspaceId: 'param' in opts ? opts.param : WS },
    ...(opts.auth === false ? {} : { auth: { userId: USER, sessionId: 's' } }),
  } as unknown as WorkspaceRequest;
  const ctx = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as never;
  const guard = new WorkspaceMembershipGuard(reflector, prisma);
  return { guard, ctx, request, findUnique };
}

describe('WorkspaceMembershipGuard', () => {
  it('AC5.1 puts { workspaceId, role, userId } read from memberships on the request', async () => {
    const { guard, ctx, request, findUnique } = setup({ role: 'admin' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.workspace).toEqual({ workspaceId: WS, role: 'admin', userId: USER });
    expect(findUnique).toHaveBeenCalledWith({
      where: { workspaceId_userId: { workspaceId: WS, userId: USER } },
      select: { role: true },
    });
  });

  it('AC3.6 a non-UUID selector is a 404 without touching the database', async () => {
    for (const param of ['abc', '123', '', "'; DROP TABLE", `${WS}x`, undefined, ['a']]) {
      const { guard, ctx, findUnique } = setup({ role: 'owner', param });
      await expect(guard.canActivate(ctx)).rejects.toEqual(new NotFoundException('Workspace not found'));
      expect(findUnique).not.toHaveBeenCalled();
    }
  });

  it('AC3.6 an upper-case UUID is valid and is lower-cased in the context', async () => {
    const { guard, ctx, request, findUnique } = setup({ role: 'member', param: WS.toUpperCase() });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.workspace?.workspaceId).toBe(WS);
    expect(findUnique.mock.calls[0]![0].where.workspaceId_userId.workspaceId).toBe(WS);
  });

  it('AC5.2 no membership is the same 404', async () => {
    const { guard, ctx, request } = setup({ role: null, min: 'owner' });
    await expect(guard.canActivate(ctx)).rejects.toEqual(new NotFoundException('Workspace not found'));
    expect(request.workspace).toBeUndefined();
  });

  it('401 without an authenticated user (fail closed), before any query', async () => {
    const { guard, ctx, findUnique } = setup({ role: 'owner', auth: false });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('AC6.1 a role below @MinRole is a 403 "Insufficient role" and sets no context', async () => {
    const { guard, ctx, request } = setup({ role: 'member', min: 'admin' });
    await expect(guard.canActivate(ctx)).rejects.toEqual(new ForbiddenException('Insufficient role'));
    expect(request.workspace).toBeUndefined();
  });

  it('AC6.1 default minimum is member; owner passes an admin route', async () => {
    const s = setup({ role: 'member' });
    await expect(s.guard.canActivate(s.ctx)).resolves.toBe(true);
    const { guard, ctx } = setup({ role: 'owner', min: 'admin' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('AC6.6 an unknown role in memberships or an unknown minimum is a 403 (fail closed)', async () => {
    for (const [role, min] of [['viewer', undefined], ['owner', 'superuser'], ['__proto__', undefined]] as const) {
      const { guard, ctx } = setup({ role, min });
      await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('a @MinRole on the method cannot lower the one on the class (strictest wins)', async () => {
    const lowered = setup({ role: 'member', min: 'member', classMin: 'admin' });
    await expect(lowered.guard.canActivate(lowered.ctx)).rejects.toBeInstanceOf(ForbiddenException);
    const raised = setup({ role: 'admin', min: 'owner', classMin: 'admin' });
    await expect(raised.guard.canActivate(raised.ctx)).rejects.toBeInstanceOf(ForbiddenException);
    const ok = setup({ role: 'admin', min: 'member', classMin: 'admin' });
    await expect(ok.guard.canActivate(ok.ctx)).resolves.toBe(true);
  });
});
