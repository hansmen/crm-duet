import { z } from 'zod';
import { isIsoCurrency } from '../common/currency.js';
import { PaginationQuery, pageOf } from '../common/pagination.js';
import { Notes, plainText, queryText } from '../common/text.js';
import { UuidField } from '../common/uuid.js';
import { CompanyRef, ContactRef } from '../contacts/contacts.schemas.js';
import { StageType } from '../pipelines/pipelines.schemas.js';

/** 10^15 - 1 < 2^53: the largest amount (minor units) that is a safe JSON number (D5). */
export const MAX_AMOUNT_MINOR = 999_999_999_999_999;

/** Absent = no change (PATCH) or null (create); `null` = clear. */
const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();

export const DealTitle = plainText({ max: 200 });
export const AmountMinor = z
  .int()
  .min(0)
  .max(MAX_AMOUNT_MINOR)
  .meta({ description: 'Amount in MINOR units of `currency` (USD/EUR: cents, 2 decimals; JPY: 0 decimals); the client owns the scale' });
export const Currency = z
  .string()
  .regex(/^[A-Z]{3}$/, 'must be 3 upper-case letters')
  .refine(isIsoCurrency, 'must be an ISO 4217 currency code')
  .meta({ description: 'ISO 4217 code, upper case (USD, EUR, UAH); set together with `amountMinor`' });
export const CloseDate = z.iso
  .date()
  .refine((d) => d >= '1900-01-01' && d <= '2999-12-31', 'must be between 1900-01-01 and 2999-12-31');

/** D6: the amount and the currency are set together or not at all (null and absent both count as "not set"). */
const pairOk = (b: { amountMinor?: number | null; currency?: string | null }) =>
  (b.amountMinor ?? null) === null ? (b.currency ?? null) === null : (b.currency ?? null) !== null;
const PAIR_MESSAGE = 'amountMinor and currency must be set together';

// prefault({}): an empty or non-JSON body gives a 400 that names `title`.
// z.object strips id, workspaceId, pipelineId, status, stage, createdAt, deletedAt and unknown keys (T6).
export const CreateDealBody = z
  .object({
    title: DealTitle,
    stageId: UuidField,
    amountMinor: optional(AmountMinor),
    currency: optional(Currency),
    contactId: optional(UuidField),
    companyId: optional(UuidField),
    expectedCloseDate: optional(CloseDate),
    notes: optional(Notes),
  })
  .prefault({} as never)
  .refine(pairOk, { message: PAIR_MESSAGE, path: ['currency'] });
export type CreateDealBody = z.infer<typeof CreateDealBody>;

export const UPDATABLE = ['title', 'amountMinor', 'currency', 'contactId', 'companyId', 'expectedCloseDate', 'notes'] as const;
export const UpdateDealBody = z
  .object({
    title: DealTitle.optional(), // null is a 400
    amountMinor: optional(AmountMinor),
    currency: optional(Currency),
    contactId: optional(UuidField),
    companyId: optional(UuidField),
    expectedCloseDate: optional(CloseDate),
    notes: optional(Notes),
    stageId: z.unknown().optional(), // accepted only to answer 400 below (AC3.3)
  })
  .prefault({} as never)
  .refine((b) => b.stageId === undefined, { message: 'use POST /deals/{dealId}/move', path: ['stageId'] })
  .refine((b) => b.stageId !== undefined || UPDATABLE.some((k) => b[k] !== undefined), {
    message: `must contain at least one of: ${UPDATABLE.join(', ')}`,
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..."
  })
  .refine((b) => (b.amountMinor === undefined) === (b.currency === undefined) && pairOk(b), {
    message: PAIR_MESSAGE,
    path: ['currency'],
  });
export type UpdateDealBody = z.infer<typeof UpdateDealBody>;

export const MoveDealBody = z.object({ stageId: UuidField }).prefault({} as never);
export type MoveDealBody = z.infer<typeof MoveDealBody>;

export const RestoreDealBody = z.object({ stageId: UuidField.optional() }).prefault({} as never);
export type RestoreDealBody = z.infer<typeof RestoreDealBody>;

export const DEAL_SORTS = ['title', 'amountMinor', 'expectedCloseDate', 'createdAt', 'updatedAt'] as const;

// A repeated parameter reaches the schema as an array and is a 400 naming the field; `contactId=` (empty) is a 400.
export const ListDealsQuery = PaginationQuery.extend({
  q: queryText(200).meta({ description: 'Case-insensitive substring of the title; % _ \\ are literal' }),
  pipelineId: UuidField.optional(),
  stageId: UuidField.optional(),
  status: StageType.optional().meta({ description: 'Type of the stage the deal sits in' }),
  contactId: UuidField.optional().meta({ description: 'Deals of this ACTIVE contact; unknown, foreign or deleted gives an empty page' }),
  companyId: UuidField.optional().meta({ description: 'Deals of this ACTIVE company; unknown, foreign or deleted gives an empty page' }),
  sort: z.enum(DEAL_SORTS).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' }),
});
export type ListDealsQuery = z.infer<typeof ListDealsQuery>;

export const DealView = z.object({
  id: z.uuid(),
  title: z.string(),
  pipelineId: z.uuid(),
  pipeline: z.object({ id: z.uuid(), name: z.string() }),
  stageId: z.uuid(),
  stage: z.object({ id: z.uuid(), name: z.string(), type: StageType }),
  status: StageType.meta({ description: 'The type of the stage the deal sits in (not stored)' }),
  amountMinor: z.int().nullable().meta({ description: 'Minor units of `currency` (cents; JPY has none)' }),
  currency: z.string().nullable(),
  contactId: z.uuid().nullable(),
  contact: ContactRef.nullable(),
  companyId: z.uuid().nullable(),
  company: CompanyRef.nullable(),
  expectedCloseDate: z.iso.date().nullable(),
  notes: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
});
export type DealView = z.infer<typeof DealView>;
export const DealList = pageOf(DealView);
export type DealList = z.infer<typeof DealList>;

/** The deal as other resources show it (tasks, activities): the active deal's id and title. */
export const DealRef = z.object({ id: z.uuid(), title: z.string() });
export type DealRef = z.infer<typeof DealRef>;
