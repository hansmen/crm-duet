import type { AuthenticatedRequest } from '../auth/current-auth.decorator.js';

export type WorkspaceRole = 'owner' | 'admin' | 'member';

/** What WorkspaceMembershipGuard proves for the current request: membership read from the database. */
export interface WorkspaceContext {
  workspaceId: string;
  role: WorkspaceRole;
  /** The authenticated caller; the actor of every audited write (CRM-046). */
  userId: string;
}

export type WorkspaceRequest = AuthenticatedRequest & { workspace?: WorkspaceContext };
