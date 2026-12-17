import { z } from 'zod';
import { PaginationQuery, pageOf } from '../common/pagination.js';
import { Notes, plainText, queryText } from '../common/text.js';
import { UuidField } from '../common/uuid.js';
import { CompanyRef, ContactRef } from '../contacts/contacts.schemas.js';
import { DealRef } from '../deals/deals.schemas.js';

/** Absent = no change (PATCH) or null (create); `null` = clear. */
const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();

export const TaskTitle = plainText({ max: 200 });
export const DueAt = z.iso
  .datetime({ offset: true })
  .refine((v) => {
    const y = new Date(v).getUTCFullYear();
    return y >= 1900 && y <= 2999;
  }, 'must be between years 1900 and 2999')
  .meta({ description: 'ISO 8601 date-time WITH a UTC offset (`2027-01-31T15:00:00Z`), years 1900-2999' });

// prefault({}): an empty or non-JSON body gives a 400 that names `title`.
// z.object strips id, workspaceId, status, completedAt, createdAt, updatedAt, deletedAt, projections and unknown keys (T6).
export const CreateTaskBody = z
  .object({
    title: TaskTitle,
    description: optional(Notes),
    dueAt: optional(DueAt),
    assigneeId: optional(UuidField).meta({ description: 'User id of a MEMBER of the workspace (not `me`)' }),
    contactId: optional(UuidField),
    companyId: optional(UuidField),
    dealId: optional(UuidField),
  })
  .prefault({} as never);
export type CreateTaskBody = z.infer<typeof CreateTaskBody>;

export const UPDATABLE = ['title', 'description', 'dueAt', 'status', 'assigneeId', 'contactId', 'companyId', 'dealId'] as const;
export const UpdateTaskBody = z
  .object({
    title: TaskTitle.optional(), // null is a 400
    description: optional(Notes),
    dueAt: optional(DueAt),
    status: z.enum(['open', 'done']).optional().meta({ description: '`done` sets `completedAt` to now, `open` clears it' }), // null is a 400
    assigneeId: optional(UuidField),
    contactId: optional(UuidField),
    companyId: optional(UuidField),
    dealId: optional(UuidField),
  })
  .prefault({} as never)
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), {
    message: `must contain at least one of: ${UPDATABLE.join(', ')}`,
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..."
  });
export type UpdateTaskBody = z.infer<typeof UpdateTaskBody>;

export const TASK_SORTS = ['dueAt', 'createdAt', 'updatedAt', 'title'] as const;

// A repeated parameter reaches the schema as an array and is a 400 naming the field; an empty id is a 400.
export const ListTasksQuery = PaginationQuery.extend({
  q: queryText(200).meta({ description: 'Case-insensitive substring of the title; % _ \\ are literal' }),
  assigneeId: z
    .union([z.literal('me'), z.literal('none'), UuidField])
    .optional()
    .meta({ description: 'A user id, `me` (the caller) or `none` (unassigned); an unknown or foreign user gives an empty page' }),
  status: z.enum(['open', 'done']).optional(),
  overdue: z.literal('true').optional().meta({ description: '`true` = open tasks whose `dueAt` is in the past' }),
  dueAfter: DueAt.optional().meta({ description: '`dueAt` >= this instant; tasks without a due date never match' }),
  dueBefore: DueAt.optional().meta({ description: '`dueAt` < this instant; tasks without a due date never match' }),
  contactId: UuidField.optional().meta({ description: 'Tasks of this ACTIVE contact; unknown, foreign or deleted gives an empty page' }),
  companyId: UuidField.optional().meta({ description: 'Tasks of this ACTIVE company; unknown, foreign or deleted gives an empty page' }),
  dealId: UuidField.optional().meta({ description: 'Tasks of this ACTIVE deal; unknown, foreign or deleted gives an empty page' }),
  sort: z.enum(TASK_SORTS).default('dueAt').meta({ description: '`dueAt` puts tasks without a due date last in both directions' }),
  order: z.enum(['asc', 'desc']).default('asc'),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' }),
}).refine((x) => x.dueAfter === undefined || x.dueBefore === undefined || new Date(x.dueAfter) <= new Date(x.dueBefore), {
  message: 'must not be after dueBefore',
  path: ['dueAfter'],
});
export type ListTasksQuery = z.infer<typeof ListTasksQuery>;

export const TaskView = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  status: z.enum(['open', 'done']).meta({ description: '`done` when `completedAt` is set (not stored)' }),
  completedAt: z.iso.datetime().nullable(),
  dueAt: z.iso.datetime().nullable(),
  assigneeId: z.uuid().nullable().meta({ description: 'Becomes null when the member leaves the workspace' }),
  assignee: z.object({ userId: z.uuid(), email: z.string() }).nullable(),
  contactId: z.uuid().nullable(),
  contact: ContactRef.nullable(),
  companyId: z.uuid().nullable(),
  company: CompanyRef.nullable(),
  dealId: z.uuid().nullable(),
  deal: DealRef.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
});
export type TaskView = z.infer<typeof TaskView>;
export const TaskList = pageOf(TaskView);
export type TaskList = z.infer<typeof TaskList>;
