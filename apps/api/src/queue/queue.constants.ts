/** BullMQ queue names (ADR 0011: one queue per concern). Keys in Redis: `<QUEUE_PREFIX>:<name>:*`. */
export const EMAIL_QUEUE = 'email';

/** Job names; the worker dispatches to a handler by `job.name`. */
export const JOB_PASSWORD_RESET = 'password-reset-email';

/** `jobId` of a password reset email job: deterministic, so adding it twice is a no-op. No `:` allowed by BullMQ. */
export const passwordResetJobId = (requestId: string): string => `pwreset-${requestId}`;

/** Housekeeping queue (CRM-042): repeatable jobs created by BullMQ job schedulers (ADR 0011). */
export const MAINTENANCE_QUEUE = 'maintenance';
export const JOB_ATTACHMENT_PURGE = 'attachment-purge';
export const JOB_ATTACHMENT_SWEEP = 'attachment-orphan-sweep';
export const JOB_IDEMPOTENCY_CLEANUP = 'idempotency-cleanup';
export const JOB_AUDIT_RETENTION = 'audit-retention';
