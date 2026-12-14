import { z } from 'zod';
import { Email } from '../common/email.js';
import { normalizeEmail } from '../common/normalize-email.js';
import { PaginationQuery, pageOf } from '../common/pagination.js';
import { plainText, queryText } from '../common/text.js';
import { isUuidShaped } from '../common/uuid.js';

export const PersonName = plainText({ max: 100 }); // BR1: firstName, lastName
export const JobTitle = plainText({ max: 100 }); // BR5
export const Phone = plainText({ max: 50 }); // BR4
export const Notes = plainText({ max: 5000, multiline: true }); // BR6

/**
 * Same rule as `UuidOrNotFoundPipe` (any version, any case; z.uuid() would reject RFC-invalid variants that the path
 * accepts), canonical lower case. A body/query field that is not a UUID is a 400 (D6, BR8).
 */
export const UuidField = z
  .string()
  .refine(isUuidShaped, 'must be a UUID')
  .transform((s) => s.toLowerCase());

/** Absent = no change (PATCH) or null (create); `null` = clear. */
const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();

// prefault({}): an empty or non-JSON body gives a 400 that names `firstName`.
// z.object strips id, workspaceId, company, createdAt, updatedAt, deletedAt and unknown keys (BR15, T6).
export const CreateContactBody = z
  .object({
    firstName: PersonName,
    lastName: optional(PersonName),
    email: optional(Email),
    phone: optional(Phone),
    jobTitle: optional(JobTitle),
    notes: optional(Notes),
    companyId: optional(UuidField),
  })
  .prefault({} as never);
export type CreateContactBody = z.infer<typeof CreateContactBody>;

export const UPDATABLE = ['firstName', 'lastName', 'email', 'phone', 'jobTitle', 'notes', 'companyId'] as const;
export const UpdateContactBody = z
  .object({
    firstName: PersonName.optional(), // null is a 400 (AC3.5)
    lastName: optional(PersonName),
    email: optional(Email),
    phone: optional(Phone),
    jobTitle: optional(JobTitle),
    notes: optional(Notes),
    companyId: optional(UuidField),
  })
  .prefault({} as never)
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), {
    message: `must contain at least one of: ${UPDATABLE.join(', ')}`,
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..."
  });
export type UpdateContactBody = z.infer<typeof UpdateContactBody>;

export const CONTACT_SORTS = ['firstName', 'lastName', 'email', 'createdAt', 'updatedAt'] as const;

// A repeated parameter (`sort=a&sort=b`) reaches the schema as an array and is a 400 naming the field.
// `companyId=` (empty) is a 400 (UuidField), unlike `q=` / `email=` (empty = no filter), AC4.16.
export const ListContactsQuery = PaginationQuery.extend({
  q: queryText(100).meta({
    description: 'Case-insensitive substring of first name, last name, "first last" or email; % _ \\ are literal',
  }),
  companyId: UuidField.optional().meta({
    description: 'Contacts of this ACTIVE company; unknown, foreign or deleted company gives an empty page',
  }),
  email: queryText(320)
    .transform((v) => (v === undefined ? undefined : normalizeEmail(v)))
    .meta({ description: 'Exact email after trim and lower case; the format is not checked' }),
  sort: z.enum(CONTACT_SORTS).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' }),
});
export type ListContactsQuery = z.infer<typeof ListContactsQuery>;

export const CompanyRef = z.object({ id: z.uuid(), name: z.string() });
export type CompanyRef = z.infer<typeof CompanyRef>;

export const ContactView = z.object({
  id: z.uuid(),
  firstName: z.string(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  jobTitle: z.string().nullable(),
  notes: z.string().nullable(),
  companyId: z.uuid().nullable(),
  company: CompanyRef.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
});
export type ContactView = z.infer<typeof ContactView>;
export const ContactList = pageOf(ContactView);
export type ContactList = z.infer<typeof ContactList>;
