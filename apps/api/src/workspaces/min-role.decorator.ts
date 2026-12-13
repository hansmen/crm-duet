import { SetMetadata } from '@nestjs/common';
import type { WorkspaceRole } from './workspace-context.js';

export const ROLE_RANK: Readonly<Record<WorkspaceRole, number>> = { member: 1, admin: 2, owner: 3 };
export const MIN_ROLE_KEY = 'workspace:minRole';

const rank = (role: unknown): number | undefined =>
  typeof role === 'string' && Object.hasOwn(ROLE_RANK, role) ? ROLE_RANK[role as WorkspaceRole] : undefined;

/** `owner > admin > member`. Fails closed: an unknown role or an unknown minimum never passes. */
export function hasRole(actual: unknown, min: unknown): boolean {
  const have = rank(actual);
  const need = rank(min);
  return have !== undefined && need !== undefined && have >= need;
}

/** Minimum role for a route (default `member`). Checked by WorkspaceMembershipGuard after the membership. */
export const MinRole = (role: WorkspaceRole) => SetMetadata(MIN_ROLE_KEY, role);

/**
 * The requirement that applies when @MinRole() is set on both the handler and the class: the strictest one, so a
 * method can never lower what its controller demands (security review #6). No value means `member`. An unknown
 * value wins over every known one, so `hasRole` fails closed.
 */
export function strictestMinRole(values: readonly unknown[]): unknown {
  const set = values.filter((v) => v !== undefined);
  if (set.length === 0) return 'member';
  const unknown = set.find((v) => rank(v) === undefined);
  if (unknown !== undefined) return unknown;
  return set.reduce((a, b) => (rank(b)! > rank(a)! ? b : a));
}
