import { z } from 'zod';
import { Email } from '../../common/email.js';
import { NewPassword } from '../auth.schemas.js';
import { RESET_TOKEN_PATTERN } from './password-reset.tokens.js';

// `.prefault({})`: a missing body is parsed as {} so the 400 names every field (as in register/login).
// z.object strips unknown keys.
export const PasswordResetRequestBody = z.object({ email: Email }).prefault({} as never);
export type PasswordResetRequestBody = z.infer<typeof PasswordResetRequestBody>;

export const PasswordResetConfirmBody = z
  .object({
    token: z.string().regex(RESET_TOKEN_PATTERN, 'must be a 43-character reset token'),
    password: NewPassword,
  })
  .prefault({} as never);
export type PasswordResetConfirmBody = z.infer<typeof PasswordResetConfirmBody>;

export const PasswordResetAccepted = z.object({ message: z.string() });
export type PasswordResetAccepted = z.infer<typeof PasswordResetAccepted>;

/** The one answer of `request`, whatever the email (AC-Q1, AC-Q2). */
export const PASSWORD_RESET_ACCEPTED_MESSAGE = 'If an account exists for this email, a password reset link has been sent';
export const PASSWORD_RESET_UNAVAILABLE_MESSAGE = 'Password reset is temporarily unavailable, try again later';
export const INVALID_RESET_TOKEN_MESSAGE = 'Invalid or expired reset token';

/** Job payload (D1, AC-Q3): never a token or a hash. `requestedAt` is ISO-8601. */
export const PasswordResetJob = z.object({ requestId: z.uuid(), email: z.string(), requestedAt: z.iso.datetime() });
export type PasswordResetJob = z.infer<typeof PasswordResetJob>;
