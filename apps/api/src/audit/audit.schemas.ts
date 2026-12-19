import { z } from 'zod';
import { CursorQuery, cursorPageOf } from '../common/cursor.js';
import { UuidField } from '../common/uuid.js';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from './audit.constants.js';

export const ListAuditEventsQuery = CursorQuery.extend({
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional().meta({ description: 'Only events of this entity type; needs `entityId`' }),
  entityId: UuidField.optional().meta({ description: 'Only events of this entity (also after it was deleted); needs `entityType`' }),
}).refine((q) => (q.entityType === undefined) === (q.entityId === undefined), {
  message: 'entityType and entityId must be given together',
  path: ['query'],
});
export type ListAuditEventsQuery = z.infer<typeof ListAuditEventsQuery>;

export const AuditEventView = z.object({
  id: z.uuid(),
  action: z.enum(AUDIT_ACTIONS),
  entityType: z.enum(AUDIT_ENTITY_TYPES),
  entityId: z.uuid().meta({ description: 'For `member` events the user id' }),
  actorId: z.uuid().nullable().meta({ description: 'The user who made the change; null = the system (a job, a migration, a seed)' }),
  changes: z
    .record(z.string(), z.tuple([z.unknown(), z.unknown()]))
    .meta({ description: 'Audited fields only: `{ field: [before, after] }`; `created` has `null` before, `removed` has `null` after' }),
  createdAt: z.iso.datetime(),
});
export type AuditEventView = z.infer<typeof AuditEventView>;

export const AuditEventList = cursorPageOf(AuditEventView);
export type AuditEventList = z.infer<typeof AuditEventList>;
