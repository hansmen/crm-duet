import type { AuthenticatedRequest } from '../auth/current-auth.decorator.js';

export type WorkspaceRole = 'owner' | 'admin' | 'member';

/** What WorkspaceMembershipGuard proves for the current request: membership read from the database. */
export interface WorkspaceContext {
  workspaceId: string;
  role: WorkspaceRole;
}

export type WorkspaceRequest = AuthenticatedRequest & { workspace?: WorkspaceContext };
