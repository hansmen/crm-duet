import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { WorkspaceContext, WorkspaceRequest } from './workspace-context.js';

/** The `{ workspaceId, role }` WorkspaceMembershipGuard verified for this request. */
export const CurrentWorkspace = createParamDecorator((_data: unknown, ctx: ExecutionContext): WorkspaceContext => {
  const workspace = ctx.switchToHttp().getRequest<WorkspaceRequest>().workspace;
  // A configuration bug (the controller lacks @WorkspaceScoped()): a plain Error becomes a 500 that leaks nothing.
  if (!workspace) throw new Error('WorkspaceMembershipGuard is missing on this route');
  return workspace;
});
