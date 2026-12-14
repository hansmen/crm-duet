import { z } from 'zod';
import { plainText } from '../common/text.js';

// BR1. The rules (trim, 1..100 code points, no Cc, no Cf except ZWJ/ZWNJ, messages starting with the field path) live
// in the shared `plainText` helper (`common/text.ts`), reused by every plain-text field of M7 resources.
export const WorkspaceName = plainText({ max: 100 });

// prefault({}): an empty or non-JSON body gives a 400 that names `name` (like RegisterBody).
// z.object strips unknown keys (BR8): workspaceId, role, id... in the body are ignored.
export const CreateWorkspaceBody = z.object({ name: WorkspaceName }).prefault({} as never);
export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBody>;
export const RenameWorkspaceBody = CreateWorkspaceBody;
export type RenameWorkspaceBody = CreateWorkspaceBody;

export const WorkspaceView = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(['owner', 'admin', 'member']),
  createdAt: z.iso.datetime(),
});
export type WorkspaceView = z.infer<typeof WorkspaceView>;
export const WorkspaceList = z.object({ items: z.array(WorkspaceView) });
export type WorkspaceList = z.infer<typeof WorkspaceList>;
