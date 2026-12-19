import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isUuidShaped } from '../common/uuid.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MIN_ROLE_KEY, hasRole, strictestMinRole } from './min-role.decorator.js';
import type { WorkspaceRequest, WorkspaceRole } from './workspace-context.js';

const notFound = () => new NotFoundException('Workspace not found');

/**
 * Controller-level guard (apply with @WorkspaceScoped()) for routes under `workspaces/:workspaceId` (ADR 0004).
 * Runs after the global AccessTokenGuard. The path value is only a selector: access comes from `memberships`.
 *   not UUID-shaped / no membership -> 404 `Workspace not found` (one answer for all of them)
 *   role below @MinRole()           -> 403 `Insufficient role`
 * On success puts `{ workspaceId, role }` on the request for @CurrentWorkspace().
 */
@Injectable()
export class WorkspaceMembershipGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<WorkspaceRequest>();
    const auth = request.auth;
    if (!auth) throw new UnauthorizedException('Authentication required'); // fail closed

    const raw: unknown = request.params['workspaceId'];
    // Checked before any query: a malformed value must never reach PostgreSQL (P2007 would be a 500).
    if (!isUuidShaped(raw)) throw notFound();
    const workspaceId = raw.toLowerCase();

    const membership = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: auth.userId } },
      select: { role: true },
    });
    if (!membership) throw notFound();

    // Strictest of the handler's and the class's @MinRole(): a method cannot lower the controller's requirement.
    const min = strictestMinRole(
      this.reflector.getAll<(WorkspaceRole | undefined)[]>(MIN_ROLE_KEY, [context.getHandler(), context.getClass()]),
    );
    if (!hasRole(membership.role, min)) throw new ForbiddenException('Insufficient role');

    request.workspace = { workspaceId, role: membership.role, userId: auth.userId };
    return true;
  }
}
