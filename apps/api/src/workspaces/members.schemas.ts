import { z } from 'zod';
import { PaginationQuery, pageOf } from '../common/pagination.js';

export const MemberRole = z.enum(['owner', 'admin', 'member']);

// z.object strips unknown keys: workspaceId, role, page... in the query are ignored.
export const ListMembersQuery = PaginationQuery;
export type ListMembersQuery = z.infer<typeof ListMembersQuery>;

// prefault({}): an empty or non-JSON body gives a 400 that names `role` (like CreateWorkspaceBody).
export const UpdateMemberBody = z.object({ role: MemberRole }).prefault({} as never);
export type UpdateMemberBody = z.infer<typeof UpdateMemberBody>;

export const MemberView = z.object({
  userId: z.uuid(),
  email: z.string(),
  role: MemberRole,
  joinedAt: z.iso.datetime(),
});
export type MemberView = z.infer<typeof MemberView>;

export const MemberList = pageOf(MemberView);
export type MemberList = z.infer<typeof MemberList>;
