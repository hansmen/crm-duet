/** Entity types of the audit log (CHECK `audit_events_entity_type_check`). */
export const AUDIT_ENTITY_TYPES = ['company', 'contact', 'deal', 'task', 'pipeline', 'stage', 'note', 'attachment', 'member', 'workspace'] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/** Actions of the audit log (CHECK `audit_events_action_check`). */
export const AUDIT_ACTIONS = ['created', 'updated', 'deleted', 'restored', 'removed'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Transaction-local setting read by the trigger `crm_audit_row`. */
export const AUDIT_ACTOR_SETTING = 'crm.actor_id';
