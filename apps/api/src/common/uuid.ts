import { z } from 'zod';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for the canonical 8-4-4-4-12 hex form of any UUID version (what PostgreSQL's `uuid` accepts), any letter case. */
export function isUuidShaped(value: unknown): value is string {
  return typeof value === 'string' && UUID_SHAPE.test(value);
}

/**
 * Same rule as `UuidOrNotFoundPipe` (any version, any case; z.uuid() would reject RFC-invalid variants that the path
 * accepts), canonical lower case. A body/query field that is not a UUID is a 400.
 */
export const UuidField = z
  .string()
  .refine(isUuidShaped, 'must be a UUID')
  .transform((s) => s.toLowerCase());
