import { Injectable } from '@nestjs/common';
import { sliceCursorPage, type CursorPage } from '../common/cursor.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import type { AuditEventView, ListAuditEventsQuery } from './audit.schemas.js';

interface AuditRow {
  id: string;
  action: AuditEventView['action'];
  entityType: AuditEventView['entityType'];
  entityId: string;
  actorId: string | null;
  changes: AuditEventView['changes'];
  createdAt: Date;
}

/**
 * The page of audit events of a workspace, newest first (ADR 0010 point 5: the row comparison is an index condition of
 * `(workspace_id, [entity_type, entity_id,] created_at, id)`, so one raw statement). Every value is a bound parameter.
 */
export function auditPageSql(ws: string, q: Pick<ListAuditEventsQuery, 'entityType' | 'entityId' | 'cursor'>, take: number): Prisma.Sql {
  const entity = q.entityType !== undefined && q.entityId !== undefined ? Prisma.sql`AND entity_type = ${q.entityType}::text AND entity_id = ${q.entityId}::uuid` : Prisma.empty;
  const after = q.cursor === undefined ? Prisma.empty : Prisma.sql`AND (created_at, id) < (${q.cursor.t}::timestamptz, ${q.cursor.i}::uuid)`;
  return Prisma.sql`
    SELECT id, action, entity_type AS "entityType", entity_id AS "entityId", actor_id AS "actorId", changes, created_at AS "createdAt"
    FROM audit_events
    WHERE workspace_id = ${ws}::uuid ${entity} ${after}
    ORDER BY created_at DESC, id DESC
    LIMIT ${take}`;
}

/** Read side of the audit log (CRM-046). Events are written by the database (row triggers); nothing here changes them. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: WorkspaceContext, q: ListAuditEventsQuery): Promise<CursorPage<AuditEventView>> {
    const read = await this.prisma.$queryRaw<AuditRow[]>(auditPageSql(ctx.workspaceId, q, q.limit + 1));
    const { rows, nextCursor } = sliceCursorPage(read, q.limit);
    return { items: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })), nextCursor, limit: q.limit };
  }
}
