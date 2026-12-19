import { codePoints } from '../common/code-points.js';

/** Words of `q` that reach the tsquery: at most this many (the rest are dropped, ADR 0013 point 3). */
export const MAX_SEARCH_TERMS = 8;
/** A term shorter than this many code points is dropped (a 1-character prefix matches most of the table, design D6). */
export const MIN_TERM_LENGTH = 2;

const WORD = /[\p{L}\p{N}]+/gu;

/**
 * The prefix `tsquery` text for the user's `q` (design D4): letters/digits runs, lower case, at least 2 code points,
 * at most 8, each `'term':*`, joined by `&`. Returns `null` when no term is left. A run of letters and digits cannot
 * contain `& | ! ( ) : * < > ' \` or a space, so the result never carries tsquery syntax from the user; it goes to
 * `to_tsquery('simple', $1)` as a bound parameter. The split matches the PostgreSQL parser (`'`, `-`, `@`, `.` divide words).
 */
export function buildTsQuery(q: string): string | null {
  const terms: string[] = [];
  for (const [word] of q.toLowerCase().matchAll(WORD)) {
    if (codePoints(word) < MIN_TERM_LENGTH) continue;
    terms.push(`'${word}':*`);
    if (terms.length === MAX_SEARCH_TERMS) break;
  }
  return terms.length === 0 ? null : terms.join(' & ');
}
