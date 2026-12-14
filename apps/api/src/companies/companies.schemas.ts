import { z } from 'zod';
import { codePoints } from '../common/code-points.js';
import { PaginationQuery, pageOf } from '../common/pagination.js';
import { CF_EXCEPT_JOINERS, plainText, queryText } from '../common/text.js';

export const CompanyName = plainText({ max: 200 }); // BR1
export const Industry = plainText({ max: 100 }); // BR6
export const Phone = plainText({ max: 50 }); // BR4
export const Notes = plainText({ max: 5000, multiline: true }); // BR5

/**
 * `http(s)://` is required explicitly: WHATWG `URL` also accepts `http:acme.test` as `http://acme.test`. The scheme
 * check is case-insensitive; a host is required and credentials are refused.
 */
function isHttpUrl(s: string): boolean {
  if (!/^https?:\/\//i.test(s) || !URL.canParse(s)) return false;
  const u = new URL(s);
  return u.hostname !== '' && u.username === '' && u.password === '';
}

// Characters that WHATWG `URL` silently rewrites or that browsers treat differently from servers (`\` becomes `/`, so
// `https://evil.test\@good.test` has the host evil.test) are refused outright instead of being normalised.
// BR3: the raw trimmed string is stored (not `u.href`), so the value is returned verbatim.
export const Website = z
  .string()
  .max(2048 * 4, 'must be at most 2048 characters')
  .trim()
  .refine((s) => codePoints(s) >= 1, 'must not be empty')
  .refine((s) => codePoints(s) <= 2048, 'must be at most 2048 characters')
  .refine((s) => !/[\s\p{Cc}]/u.test(s) && !CF_EXCEPT_JOINERS.test(s), 'must not contain spaces or control characters')
  .refine((s) => !/[\\"<>`{}|^]/.test(s), 'must not contain \\ " < > ` { } | ^')
  .refine(isHttpUrl, 'must be an http(s) URL with a host and without credentials');

/** Absent = no change (PATCH) or null (create); `null` = clear. */
const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();

// prefault({}): an empty or non-JSON body gives a 400 that names `name` (like CreateWorkspaceBody).
// z.object strips id, workspaceId, createdAt, updatedAt, deletedAt, role and unknown keys (BR15, T6).
export const CreateCompanyBody = z
  .object({
    name: CompanyName,
    website: optional(Website),
    industry: optional(Industry),
    phone: optional(Phone),
    notes: optional(Notes),
  })
  .prefault({} as never);
export type CreateCompanyBody = z.infer<typeof CreateCompanyBody>;

export const UPDATABLE = ['name', 'website', 'industry', 'phone', 'notes'] as const;
export const UpdateCompanyBody = z
  .object({
    name: CompanyName.optional(), // null is a 400 (AC3.5)
    website: optional(Website),
    industry: optional(Industry),
    phone: optional(Phone),
    notes: optional(Notes),
  })
  .prefault({} as never)
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), {
    message: `must contain at least one of: ${UPDATABLE.join(', ')}`,
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..." (AC3.6)
  });
export type UpdateCompanyBody = z.infer<typeof UpdateCompanyBody>;

// A repeated parameter (`sort=a&sort=b`, `q=a&q=b`) reaches the schema as an array and is a 400 naming the field.
export const ListCompaniesQuery = PaginationQuery.extend({
  q: queryText(100).meta({ description: 'Case-insensitive substring of the name; % _ \\ are literal' }),
  industry: queryText(100).meta({ description: 'Exact industry, case-insensitive' }),
  sort: z.enum(['name', 'createdAt', 'updatedAt']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' }),
});
export type ListCompaniesQuery = z.infer<typeof ListCompaniesQuery>;

export const CompanyView = z.object({
  id: z.uuid(),
  name: z.string(),
  website: z.string().nullable(),
  industry: z.string().nullable(),
  phone: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
});
export type CompanyView = z.infer<typeof CompanyView>;
export const CompanyList = pageOf(CompanyView);
export type CompanyList = z.infer<typeof CompanyList>;
