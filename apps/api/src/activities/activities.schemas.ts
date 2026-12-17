import { z } from 'zod';
import { CursorQuery, cursorPageOf } from '../common/cursor.js';
import { Notes } from '../common/text.js';
import { UuidField } from '../common/uuid.js';
import { CompanyRef, ContactRef } from '../contacts/contacts.schemas.js';
import { DealRef } from '../deals/deals.schemas.js';

export const ACTIVITY_TYPES = ['note', 'deal_created', 'deal_stage_changed'] as const;

// prefault({}): an empty or non-JSON body gives a 400 that names `body`.
// z.object strips type, payload, authorId, id, workspaceId, createdAt, deletedAt and unknown keys (T6).
export const CreateNoteBody = z
  .object({
    body: Notes.meta({ description: 'The note text, 1-5000 characters (trimmed); line breaks allowed' }),
    contactId: UuidField.optional(),
    companyId: UuidField.optional(),
    dealId: UuidField.optional(),
  })
  .prefault({} as never)
  .refine((b) => b.contactId !== undefined || b.companyId !== undefined || b.dealId !== undefined, {
    message: 'must contain at least one of: contactId, companyId, dealId',
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..."
  });
export type CreateNoteBody = z.infer<typeof CreateNoteBody>;

// The targets of a note never change: their keys are stripped.
export const UpdateNoteBody = z.object({ body: Notes }).prefault({} as never);
export type UpdateNoteBody = z.infer<typeof UpdateNoteBody>;

export const ListActivitiesQuery = CursorQuery.extend({
  contactId: UuidField.optional().meta({ description: 'The feed of this ACTIVE contact' }),
  companyId: UuidField.optional().meta({ description: 'The feed of this ACTIVE company' }),
  dealId: UuidField.optional().meta({ description: 'The feed of this ACTIVE deal' }),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash of deleted notes (admin or owner)' }),
}).refine((q) => [q.contactId, q.companyId, q.dealId].filter((v) => v !== undefined).length === 1, {
  message: 'must contain exactly one of contactId, companyId, dealId',
  path: ['query'],
});
export type ListActivitiesQuery = z.infer<typeof ListActivitiesQuery>;

const StageRef = z.object({ id: z.uuid(), name: z.string() });
/** `deal_created`: the stage the deal started in; `deal_stage_changed`: the move. A snapshot: a later rename does not change it. */
export const ActivityPayload = z.union([
  z.object({ stage: StageRef }),
  z.object({ fromStage: StageRef, toStage: StageRef }),
]);
export type ActivityPayload = z.infer<typeof ActivityPayload>;

export const ActivityView = z.object({
  id: z.uuid(),
  type: z.enum(ACTIVITY_TYPES),
  body: z.string().nullable().meta({ description: 'The text of a note; null for a system event' }),
  payload: ActivityPayload.nullable().meta({ description: 'Stage snapshot of a system event; null for a note' }),
  authorId: z.uuid().nullable().meta({ description: 'The note author / the user who made the deal change; stays when they leave' }),
  author: z.object({ userId: z.uuid(), email: z.string() }).nullable().meta({ description: 'null when the author is no longer a member' }),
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
export type ActivityView = z.infer<typeof ActivityView>;
export const ActivityFeed = cursorPageOf(ActivityView);
export type ActivityFeed = z.infer<typeof ActivityFeed>;
