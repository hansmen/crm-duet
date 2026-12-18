import { z } from 'zod';
import { codePoints } from '../common/code-points.js';
import { Email } from '../common/email.js';

// BR3: 10..128 code points, never trimmed. `.max(512)` is a cheap UTF-16 bound before counting code points
// (128 code points are at most 256 UTF-16 units).
export const NewPassword = z
  .string()
  .max(512, 'must be at most 128 characters')
  .refine((p) => codePoints(p) >= 10, 'must be at least 10 characters')
  .refine((p) => codePoints(p) <= 128, 'must be at most 128 characters');

// AC2.7: on login only "non-empty, <= 128"; a short password is a 401, not a 400.
const AnyPassword = z
  .string()
  .min(1, 'must not be empty')
  .max(512, 'must be at most 128 characters')
  .refine((p) => codePoints(p) <= 128, 'must be at most 128 characters');

// `.prefault({})`: a missing body is parsed as {} so the 400 names both fields (AC1.12).
// The cast is needed because {} is not a valid output value; prefault feeds it to the *input* side.
// z.object strips unknown keys (AC1.21).
export const RegisterBody = z.object({ email: Email, password: NewPassword }).prefault({} as never);
export type RegisterBody = z.infer<typeof RegisterBody>;
export const LoginBody = z.object({ email: Email, password: AnyPassword }).prefault({} as never);
export type LoginBody = z.infer<typeof LoginBody>;

export const AuthResult = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), createdAt: z.iso.datetime() }),
  workspaces: z.array(
    z.object({ id: z.uuid(), name: z.string(), role: z.enum(['owner', 'admin', 'member']) }),
  ),
});
export type AuthResult = z.infer<typeof AuthResult>;
