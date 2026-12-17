import { z } from 'zod';
import { isUuidShaped } from './uuid.js';

/**
 * Keyset (cursor) pagination of append-only feeds (ADR 0010): order `created_at DESC, id DESC`, an opaque cursor
 * `base64url({ v: 1, t, i })` of the last row of a page, `{ items, nextCursor, limit }` as the response.
 */

/** A decoded cursor: the position of the last row of the previous page. */
export interface Cursor {
  t: Date;
  i: string;
}

const INVALID = 'Invalid cursor';
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const ISO_MS_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KEYS = ['i', 't', 'v'];

export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ v: 1, t: row.createdAt.toISOString(), i: row.id })).toString('base64url');
}

/** Strict decoding (ADR 0010 point 4); `null` for anything that is not exactly a cursor this module produced. */
export function decodeCursor(raw: string): Cursor | null {
  if (raw.length > 200 || !BASE64URL.test(raw)) return null;
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.toString('base64url') !== raw) return null; // not canonical (stray bits / padding tricks)
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== KEYS.join() || o['v'] !== 1) return null;
  const { t, i } = o;
  if (typeof t !== 'string' || !ISO_MS_UTC.test(t) || typeof i !== 'string' || !isUuidShaped(i)) return null;
  const date = new Date(t);
  const year = date.getUTCFullYear();
  if (Number.isNaN(date.getTime()) || date.toISOString() !== t || year < 1900 || year > 2999) return null;
  return { t: date, i: i.toLowerCase() };
}

/** `limit` 1..100 (default 20) and the optional `cursor`, decoded; an invalid one is a 400 `cursor: Invalid cursor`. */
export const CursorQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20).meta({ description: 'Page size, 1-100 (default 20)' }),
  cursor: z
    .string({ error: INVALID })
    .max(200, INVALID)
    .transform((s, ctx) => {
      const c = decodeCursor(s);
      if (c === null) {
        ctx.addIssue({ code: 'custom', message: INVALID });
        return z.NEVER;
      }
      return c;
    })
    .optional()
    .meta({ description: 'Opaque; pass the `nextCursor` of the previous page back unchanged. Absent = the first page' }),
});
export type CursorQuery = z.infer<typeof CursorQuery>;

/**
 * Splits the `limit + 1` rows read into the page and its `nextCursor` (the last row of the page, only when a further row
 * exists).
 */
export function sliceCursorPage<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): { rows: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { rows, nextCursor: null };
  const page = rows.slice(0, limit);
  return { rows: page, nextCursor: encodeCursor(page[limit - 1]!) };
}

/** Response envelope of a cursor-paginated feed (ADR 0010). */
export const cursorPageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.string().nullable().meta({ description: '`null` on the last page; otherwise pass it as `cursor` for the next page, unchanged' }),
    limit: z.number().int(),
  });
export type CursorPage<T> = { items: T[]; nextCursor: string | null; limit: number };
