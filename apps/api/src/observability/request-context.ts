import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** An inbound ID is trusted only if it is short and made of these characters (it ends up in logs and a response header). */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** The inbound `X-Request-Id` if it is well-formed, otherwise a new UUID (CRM-048 D2). */
export function resolveRequestId(inbound: unknown): string {
  return typeof inbound === 'string' && REQUEST_ID_PATTERN.test(inbound) ? inbound : randomUUID();
}

/** Runs `fn` (and everything it starts asynchronously) with `requestId` as the current request ID. */
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId }, fn);
}

/** The ID of the request (or `job:<queue>:<jobId>`) the current code runs for, if any. */
export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}
