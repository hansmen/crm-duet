import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { MemberView } from './members.schemas.js';
import type { WorkspaceRole } from './workspace-context.js';

/**
 * Rules of member management (CRM-032 design 4.1-4.2, review M1). The rules and the PRIORITY of the reasons live in
 * exactly one place: the `verdict` CASE of the mutating CTEs in `members.service.ts` (404 caller -> 404 target ->
 * 403 rights -> 409 last owner -> 409 limit -> ok). That same column is the WHERE condition of the DELETE/UPDATE, so
 * what the statement does and what the answer says cannot differ. The functions below only map a verdict to the HTTP
 * answer, with an exhaustive `switch`: a new verdict does not compile until it is mapped.
 */
export type RemoveVerdict = 'ok' | 'no_caller' | 'no_target' | 'forbidden' | 'last_owner';
export type UpdateVerdict = RemoveVerdict | 'limit';

/** What the DELETE statement returns: the verdict and the number of deleted rows (1 only for `ok`). */
export interface RemoveFacts {
  verdict: RemoveVerdict;
}

/** What the UPDATE statement returns: the verdict and, for `ok`, the updated row (otherwise all `null`). */
export interface UpdateFacts {
  verdict: UpdateVerdict;
  userId: string | null;
  email: string | null;
  role: WorkspaceRole | null;
  joinedAt: Date | null;
}

const LAST_OWNER = 'A workspace must have at least one owner';

function failure(verdict: Exclude<UpdateVerdict, 'ok'>, limit: number): never {
  switch (verdict) {
    case 'no_caller':
      throw new NotFoundException('Workspace not found'); // removed after the guard (AC4.5)
    case 'no_target':
      throw new NotFoundException('Member not found');
    case 'forbidden':
      throw new ForbiddenException('Insufficient role');
    case 'last_owner':
      throw new ConflictException(LAST_OWNER);
    case 'limit':
      throw new ConflictException(`The user already owns the maximum number of workspaces (${limit})`);
    default:
      throw new Error(`unknown member verdict: ${String(verdict satisfies never)}`);
  }
}

/** Returns on `ok`; otherwise throws the 404 / 403 / 409 of the verdict. */
export function decideRemove(facts: RemoveFacts): void {
  if (facts.verdict === 'ok') return;
  failure(facts.verdict, 0);
}

/** Returns the updated member on `ok`; otherwise throws the 404 / 403 / 409 of the verdict. */
export function decideUpdate(facts: UpdateFacts, limit: number): MemberView {
  if (facts.verdict !== 'ok') return failure(facts.verdict, limit);
  if (facts.userId === null || facts.email === null || facts.role === null || facts.joinedAt === null) {
    throw new Error('UPDATE reported ok without returning the row'); // 500: cannot happen unless the SQL is broken
  }
  return { userId: facts.userId, email: facts.email, role: facts.role, joinedAt: facts.joinedAt.toISOString() };
}
