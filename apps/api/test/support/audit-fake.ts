import { vi } from 'vitest';

/** True for the statement `auditActor` builds (`SELECT set_config('crm.actor_id', ...)`), whatever its parameters. */
export const isActorStatement = (strings: unknown): boolean => Array.isArray(strings) && strings.join('?').includes('set_config');

/**
 * The raw members every audited write needs from a guarded Prisma fake (CRM-046): `$transaction` runs the batch the way
 * Prisma does (the statements are already promises) and `$executeRaw` stands for the actor statement. Every actor statement
 * is journaled in `actors` (its bound values), so a test can assert who the actor was.
 */
export function auditAllow(extra: Record<string, unknown> = {}) {
  const actors: unknown[][] = [];
  const executeRaw = (strings: unknown, ...values: unknown[]) => {
    if (isActorStatement(strings)) actors.push(values);
    return Promise.resolve(1);
  };
  const $transaction = vi.fn(async (ops: Promise<unknown>[], _options?: unknown) => Promise.all(ops));
  return { allow: { $transaction, $executeRaw: executeRaw, ...extra }, actors, $transaction };
}
