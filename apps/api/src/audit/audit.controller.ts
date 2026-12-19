import { Controller, Get, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import { MinRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import { AuditEventList, ListAuditEventsQuery } from './audit.schemas.js';
import { AuditService } from './audit.service.js';

/**
 * Audit log of a workspace (CRM-046, ADR 0014): read-only, admin or owner. Not the activity feed: that one is the business
 * timeline of one record, visible to every member; this one is forensics (every change, before/after, immutable).
 */
@ApiTags('audit')
@Controller('workspaces/:workspaceId/audit-events')
@WorkspaceScoped()
@MinRole('admin')
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member)' })
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({
    summary:
      'Audit events of the workspace, newest first (admin or owner). Created, updated, deleted, restored and removed records of companies, contacts, deals, tasks, pipelines, stages, notes, attachments and members, with the changed fields `[before, after]` and the actor (`null` = system). ' +
      'Filter by `entityType` + `entityId` (together); events of deleted records stay readable. Pagination is by cursor (pass `nextCursor` back as `cursor`, unchanged). Events are immutable; there is no write endpoint.',
  })
  @ApiOkResponse({ standardSchema: AuditEventList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter, only one of `entityType` / `entityId`, or an invalid `cursor`' })
  @ApiForbiddenResponse({ description: 'Insufficient role (admin or owner only)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListAuditEventsQuery }) query: ListAuditEventsQuery) {
    return this.audit.list(ws, query);
  }
}
