import { z } from 'zod';

/**
 * Query of every paginated list (ADR 0005): `limit` 1..100 (default 20), `offset` 0..1 000 000 (default 0).
 * Out-of-range and non-integer values are a 400; unknown keys are stripped by `z.object`. Swagger expands this schema
 * into the query parameters, so the descriptions below are the API documentation.
 */
export const PaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20).meta({ description: 'Page size, 1-100 (default 20)' }),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .default(0)
    .meta({ description: 'Rows to skip, 0-1000000 (default 0)' }),
});
export type PaginationQuery = z.infer<typeof PaginationQuery>;

/** Response envelope of a paginated list (ADR 0005); `limit`/`offset` echo the applied values. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), limit: z.number().int(), offset: z.number().int() });
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
