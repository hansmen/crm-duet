import { z } from 'zod';
import { codePoints } from '../common/code-points.js';

// BR1. String.prototype.trim (inside z.trim) strips every ECMAScript WhiteSpace/LineTerminator: \t \n \r, NBSP,
// U+2000-U+200A, U+3000, U+FEFF... Length counts code points, not UTF-16 units.
// Every message starts with `name` through the field path.
// Cheap bound on the raw string before trim/code-point counting (100 code points are at most 400 UTF-16 units).
// Invisible and bidirectional formatting characters are rejected (CRM-006 security review #3): they allow spoofing
// ("Acme" + U+200B looks like "Acme"; RLO/isolates reorder what a member sees in a workspace switcher).
export const WorkspaceName = z
  .string()
  .max(400, 'must be at most 100 characters')
  .trim()
  .refine((s) => codePoints(s) >= 1, 'must not be empty')
  .refine((s) => codePoints(s) <= 100, 'must be at most 100 characters')
  .refine((s) => !/\p{Cc}/u.test(s), 'must not contain control characters')
  .refine(
    (s) => !/[\u200B-\u200D\u2060\uFEFF\u202A-\u202E\u2066-\u2069]/u.test(s),
    'must not contain invisible or bidirectional control characters',
  );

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
