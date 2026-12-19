const DAY_MS = 86_400_000;

/**
 * Trash retention of attachments (CRM-042, TEMPORARY policy, CRM-044). A deleted file is restorable while
 * `deletedAt >= cutoff`; from `deletedAt + retention` on it is purged for good. One definition for restore, the trash
 * list and the purge job, so they can never disagree.
 */
export const trashCutoff = (now: Date, retentionDays: number): Date => new Date(now.getTime() - retentionDays * DAY_MS);

export const purgeAt = (deletedAt: Date, retentionDays: number): Date => new Date(deletedAt.getTime() + retentionDays * DAY_MS);
