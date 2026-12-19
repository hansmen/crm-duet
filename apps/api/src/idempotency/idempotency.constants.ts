export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/** 1..255 printable ASCII characters (no space). */
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,255}$/;

export const IDEMPOTENCY_INVALID_MESSAGE = 'Idempotency-Key: Invalid';
export const IDEMPOTENCY_MISMATCH_MESSAGE = 'Idempotency-Key was used with a different request body';
export const IDEMPOTENCY_IN_PROGRESS_MESSAGE = 'A request with this Idempotency-Key is in progress';
export const IDEMPOTENCY_GONE_MESSAGE = 'Original response is no longer available';

/** Entities whose creation can complete a key (`crm_idempotency_commit`). */
export type IdempotentEntity = 'company' | 'contact' | 'deal' | 'task' | 'pipeline' | 'note';

/** The lease a request owns after a successful claim. */
export interface IdempotencyClaim {
  id: string;
  token: string;
}

/** Cleanup of expired keys: rows per statement and statements per run. */
export const CLEANUP_BATCH_SIZE = 1000;
export const CLEANUP_MAX_BATCHES = 50;

/** Swagger: the response header of a replay, and the texts of the two idempotency errors (shared by the six create routes). */
export const REPLAYED_HEADER_DOC = {
  [IDEMPOTENT_REPLAYED_HEADER]: { description: '`true` when this is the stored answer of an earlier request with the same `Idempotency-Key`', schema: { type: 'string' as const, enum: ['true'] } },
};
export const IDEMPOTENCY_CONFLICT_DOC = 'A request with this `Idempotency-Key` is still in progress (retry later), or its original answer is no longer available';
export const IDEMPOTENCY_MISMATCH_DOC = 'The `Idempotency-Key` was used with a different request body';
