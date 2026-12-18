/** BullMQ queue names (ADR 0011: one queue per concern). Keys in Redis: `<QUEUE_PREFIX>:<name>:*`. */
export const EMAIL_QUEUE = 'email';

/** Job names; the worker dispatches to a handler by `job.name`. */
export const JOB_PASSWORD_RESET = 'password-reset-email';

/** `jobId` of a password reset email job: deterministic, so adding it twice is a no-op. No `:` allowed by BullMQ. */
export const passwordResetJobId = (requestId: string): string => `pwreset-${requestId}`;
