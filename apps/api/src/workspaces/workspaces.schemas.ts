import { z } from 'zod';
import { codePoints } from '../common/code-points.js';

// BR1. String.prototype.trim (inside z.trim) strips every ECMAScript WhiteSpace/LineTerminator: \t \n \r, NBSP,
// U+2000-U+200A, U+3000, U+FEFF... Length counts code points, not UTF-16 units.
// Every message starts with `name` through the field path.
// Cheap bound on the raw string before trim/code-point counting: 100 code points are at most 200 UTF-16 units,
// 400 leaves room for whitespace padding that trim removes.
// Format characters (Unicode Cf: bidi marks and overrides, zero-width space, word joiner, BOM inside, soft hyphen,
// tag characters...) are rejected (security review #3): they allow spoofing ("Acme" + U+200B looks like "Acme";
// RLO/isolates reorder what a member sees). Exceptions: ZWJ (U+200D) and ZWNJ (U+200C), which emoji sequences
// (family, profession) and Persian/Indic scripts need.
export const WorkspaceName = z
  .string()
  .max(400, 'must be at most 100 characters')
  .trim()
  .refine((s) => codePoints(s) >= 1, 'must not be empty')
  .refine((s) => codePoints(s) <= 100, 'must be at most 100 characters')
  .refine((s) => !/\p{Cc}/u.test(s), 'must not contain control characters')
  .refine(
    (s) => !/(?![\u200C\u200D])\p{Cf}/u.test(s),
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
