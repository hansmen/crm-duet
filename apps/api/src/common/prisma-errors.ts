import { Prisma } from '../generated/prisma/client.js';

/**
 * True when `err` is a unique violation raised by the unique index named `index`: P2002 from a model write, or P2010
 * from a raw statement (`$queryRaw`; CRM-037 spike P13). With the pg driver adapter `meta.target` is absent; the
 * violated index is in `meta.driverAdapterError.cause.constraint.index` (CRM-036 spike S2), the same for both codes.
 * Anything else (another index, another code, a non-Prisma error, a missing `meta`) is false, so callers rethrow what
 * they do not understand.
 */
export function isUniqueViolation(err: unknown, index: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || (err.code !== 'P2002' && err.code !== 'P2010')) return false;
  const meta = err.meta as { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } | undefined;
  return meta?.driverAdapterError?.cause?.constraint?.index === index;
}

/**
 * True when `err` is a foreign-key violation (SQLSTATE 23503) raised by the constraint named `constraint`: P2003 from a
 * model write, or P2010 from a raw statement. Under the pg driver adapter the name is in
 * `meta.driverAdapterError.cause.constraint.index` (CRM-038 spike: same shape as a unique violation). Anything else
 * (another constraint, another code, a non-Prisma error, a missing `meta`) is false, so callers rethrow it.
 */
export function isForeignKeyViolation(err: unknown, constraint: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || (err.code !== 'P2003' && err.code !== 'P2010')) return false;
  const meta = err.meta as { driverAdapterError?: { cause?: { originalCode?: unknown; constraint?: { index?: unknown } } } } | undefined;
  const cause = meta?.driverAdapterError?.cause;
  return cause?.constraint?.index === constraint && (err.code === 'P2003' || cause.originalCode === '23503');
}

/**
 * True when `err` is SQLSTATE CR409 raised by `crm_idempotency_commit`: the lease of an `Idempotency-Key` was lost (taken
 * over by another request) before this batch could commit, so the whole batch rolled back (CRM-046, ADR 0014).
 */
export function isIdempotencyLeaseLost(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const meta = err.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined;
  return meta?.driverAdapterError?.cause?.originalCode === 'CR409';
}
