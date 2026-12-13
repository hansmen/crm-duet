import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { MemberView } from './members.schemas.js';
import type { WorkspaceRole } from './workspace-context.js';

/**
 * Rules of member management (CRM-032 design 4.1-4.2). They exist in TWO places on purpose: the SQL conditions of
 * the mutating CTEs in `MembersService` decide atomically (under the advisory lock) WHETHER to change a row, and the
 * functions below turn the facts the same statement returns into the HTTP answer without a second query. When the
 * statement changed nothing for a reason these functions do not know, they throw a plain Error (500) instead of
 * answering wrongly: a drift between the two is loud, and the role matrix in the integration test catches it.
 * Keep both in sync with the SQL conditions in `members.service.ts`.
 */

/** Facts read by the DELETE statement before it changed anything (`null` = no such membership in this workspace). */
export interface RemoveFacts {
  callerRole: WorkspaceRole | null;
  targetRole: WorkspaceRole | null;
  owners: number;
  changed: number;
}

/** Facts of the UPDATE statement plus the updated row (all `null` when nothing changed). */
export interface UpdateFacts extends RemoveFacts {
  /** Workspaces the target user owns (all workspaces: user-level, for MAX_OWNED_WORKSPACES). */
  owned: number;
  userId: string | null;
  email: string | null;
  role: WorkspaceRole | null;
  joinedAt: Date | null;
}

const LAST_OWNER = 'A workspace must have at least one owner';

/** Who may remove whom: oneself (leave) always; an owner anyone; an admin only a plain member. */
export function canRemove(caller: WorkspaceRole, target: WorkspaceRole, self: boolean): boolean {
  return self || caller === 'owner' || (caller === 'admin' && target === 'member');
}

/** Returns on success (`changed = 1`); otherwise throws the 404 / 403 / 409 the facts explain. */
export function decideRemove(facts: RemoveFacts, self: boolean): void {
  if (facts.changed === 1) return;
  if (facts.callerRole === null) throw new NotFoundException('Workspace not found'); // removed after the guard (AC4.5)
  if (facts.targetRole === null) throw new NotFoundException('Member not found');
  if (!canRemove(facts.callerRole, facts.targetRole, self)) throw new ForbiddenException('Insufficient role');
  if (facts.targetRole === 'owner' && facts.owners <= 1) throw new ConflictException(LAST_OWNER);
  throw new Error('member rules drift: DELETE changed nothing for an unexplained reason');
}

/** Returns the updated member on success (`changed = 1`); otherwise throws the 404 / 403 / 409 the facts explain. */
export function decideUpdate(facts: UpdateFacts, limit: number, role: WorkspaceRole): MemberView {
  if (facts.changed === 1) {
    return {
      userId: facts.userId!,
      email: facts.email!,
      role: facts.role!,
      joinedAt: facts.joinedAt!.toISOString(),
    };
  }
  if (facts.callerRole === null) throw new NotFoundException('Workspace not found');
  if (facts.targetRole === null) throw new NotFoundException('Member not found');
  if (facts.callerRole !== 'owner') throw new ForbiddenException('Insufficient role');
  if (facts.targetRole === 'owner' && role !== 'owner' && facts.owners <= 1) throw new ConflictException(LAST_OWNER);
  if (role === 'owner' && facts.targetRole !== 'owner' && facts.owned >= limit) {
    throw new ConflictException(`The user already owns the maximum number of workspaces (${limit})`);
  }
  throw new Error('member rules drift: UPDATE changed nothing for an unexplained reason');
}
