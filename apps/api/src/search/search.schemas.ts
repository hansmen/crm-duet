import { z } from 'zod';
import { PaginationQuery, pageOf } from '../common/pagination.js';
import { codePoints } from '../common/code-points.js';
import { buildTsQuery } from './search-query.js';

export const SEARCH_TYPES = ['contact', 'company', 'deal'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

const MAX_Q = 200;
const TYPES_MESSAGE = `must be a comma-separated list of: ${SEARCH_TYPES.join(', ')}`;

/** `types=contact,deal` -> `['contact', 'deal']` (a set: repeats collapse, order does not matter); an unknown or empty element is a 400. */
const SearchTypes = z
  .string()
  .max(40, TYPES_MESSAGE)
  .transform((raw, ctx): SearchType[] => {
    const wanted = new Set<SearchType>();
    for (const part of raw.split(',')) {
      const type = SEARCH_TYPES.find((t) => t === part);
      if (type === undefined) {
        ctx.addIssue({ code: 'custom', message: TYPES_MESSAGE });
        return z.NEVER;
      }
      wanted.add(type);
    }
    return SEARCH_TYPES.filter((t) => wanted.has(t));
  });

/**
 * `GET /search` query (CRM-045): ADR 0005 pagination plus the required `q` and the optional `types`. `q` is trimmed and
 * bounded like every free-text filter (`queryText`), but it is REQUIRED here: a missing, empty or whitespace-only `q` is a
 * 400, and so is one without a word of at least 2 characters (design AC1.1, AC1.3). Written out instead of `queryText`,
 * whose empty-is-no-filter / optional semantics are the opposite of what a search needs.
 */
export const SearchQuery = PaginationQuery.extend({
  q: z
    .string('Required')
    .max(MAX_Q * 4, `must be at most ${MAX_Q} characters`)
    .trim()
    .refine((s) => s !== '', 'Required')
    .refine((s) => codePoints(s) <= MAX_Q, `must be at most ${MAX_Q} characters`)
    .refine((s) => !/\p{Cc}/u.test(s), 'must not contain control characters')
    .refine((s) => buildTsQuery(s) !== null, 'must contain a word of at least 2 characters')
    .meta({
      description:
        'Search text, 2-200 characters. Up to 8 words (letters and digits), each at least 2 characters, ALL of which must match the START of a word (prefix search, case-insensitive): `петр` finds `Петренко`, `ренко` does not (it is not a substring search). `%` `_` and punctuation are not special',
    }),
  types: SearchTypes.optional().meta({
    description: 'Comma-separated resource types to search: `contact`, `company`, `deal` (default: all three)',
  }),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchItem = z.object({
  type: z.enum(SEARCH_TYPES),
  id: z.uuid(),
  title: z.string().meta({ description: 'Contact: first and last name; company: name; deal: title' }),
  subtitle: z.string().nullable().meta({ description: 'Contact: email; company: website; deal: null' }),
});
export type SearchItem = z.infer<typeof SearchItem>;
export const SearchList = pageOf(SearchItem);
export type SearchList = z.infer<typeof SearchList>;
