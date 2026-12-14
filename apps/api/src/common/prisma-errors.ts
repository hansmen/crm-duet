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
