import { Prisma } from '../generated/prisma/client.js';

/**
 * True when `err` is a unique violation (Prisma P2002) raised by the unique index named `index`.
 * With the pg driver adapter `meta.target` is absent; the violated index is in
 * `meta.driverAdapterError.cause.constraint.index` (CRM-036 spike S2). Anything else (another index, another
 * code, a non-Prisma error, a missing `meta`) is false, so callers rethrow what they do not understand.
 */
export function isUniqueViolation(err: unknown, index: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  const meta = err.meta as { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } | undefined;
  return meta?.driverAdapterError?.cause?.constraint?.index === index;
}
