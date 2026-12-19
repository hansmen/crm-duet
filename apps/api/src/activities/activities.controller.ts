import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CurrentIdempotency, Idempotent } from '../idempotency/idempotency.decorator.js';
import { IDEMPOTENCY_CONFLICT_DOC, IDEMPOTENCY_MISMATCH_DOC, REPLAYED_HEADER_DOC, type IdempotencyClaim } from '../idempotency/idempotency.constants.js';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import type { AuthContext } from '../auth/token.service.js';
import { UuidOrNotFoundPipe } from '../common/uuid-or-not-found.pipe.js';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import { MinRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import { ACTIVITY_NOT_FOUND_MESSAGE } from './activities.constants.js';
import { ActivityFeed, ActivityView, CreateNoteBody, ListActivitiesQuery, UpdateNoteBody } from './activities.schemas.js';
import { ActivitiesService } from './activities.service.js';

const ACTIVITY_ID = new UuidOrNotFoundPipe(ACTIVITY_NOT_FOUND_MESSAGE);
const ACTIVITY_ID_DOC = { name: 'activityId', format: 'uuid', description: 'Activity id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const TARGET_NOT_FOUND =
  'Workspace not found (not a member), or `Contact not found` / `Company not found` / `Deal not found` (not active in the workspace); checked in this order';
const FEED_NOTE =
  'The feed of ONE contact, company or deal (exactly one of `contactId`, `companyId`, `dealId`), newest first (`createdAt desc, id desc`), mixing user notes with system events of deals (`deal_created`, `deal_stage_changed`; their `payload` is a stage snapshot). ' +
  'Pagination is by cursor: pass `nextCursor` of a page back as `cursor`, UNCHANGED (it is opaque); `nextCursor` is `null` on the last page. A note added while you page appears at the head on a reload, never as a duplicate in a later page; there is no `total` and no `offset`.';

/**
 * Activity timeline of a workspace (CRM-039): notes (member writes, author edits) and read-only system events of deals.
 * `@Param` is listed BEFORE `@Body` so that a malformed id (404) wins over a body validation error (400).
 */
@ApiTags('activities')
@Controller('workspaces/:workspaceId/activities')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or activity not found' })
export class ActivitiesController {
  constructor(private readonly activities: ActivitiesService) {}

  @Get()
  @ApiOperation({ summary: `Activity feed. ${FEED_NOTE} \`deleted=only\` is the trash of deleted notes (admin or owner).` })
  @ApiOkResponse({ standardSchema: ActivityFeed })
  @ApiBadRequestResponse({ description: 'Invalid query parameter, not exactly one target, or an invalid `cursor` (`Invalid cursor`)' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  feed(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListActivitiesQuery }) query: ListActivitiesQuery) {
    return this.activities.feed(ws, query);
  }

  @Post()
  @Idempotent('notes.create', ActivitiesService, 'getNote')
  @ApiOperation({
    summary:
      'Create a note (any member). At least one of `contactId`, `companyId`, `dealId` (any combination) must be given and be an ACTIVE record of the workspace. The author is the caller',
  })
  @ApiCreatedResponse({ standardSchema: ActivityView, headers: REPLAYED_HEADER_DOC })
  @ApiConflictResponse({ description: IDEMPOTENCY_CONFLICT_DOC })
  @ApiUnprocessableEntityResponse({ description: IDEMPOTENCY_MISMATCH_DOC })
  @ApiBadRequestResponse({ description: 'Invalid body, or invalid `Idempotency-Key`' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: TARGET_NOT_FOUND })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateNoteBody }) body: CreateNoteBody,
    @CurrentIdempotency() idem: IdempotencyClaim | undefined,
  ) {
    return this.activities.createNote(ws, auth.userId, body, idem);
  }

  @Patch(':activityId')
  @ApiOperation({ summary: 'Edit the text of a note (its author only, whatever the role). The targets never change' })
  @ApiParam(ACTIVITY_ID_DOC)
  @ApiOkResponse({ standardSchema: ActivityView })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiForbiddenResponse({ description: `Insufficient role (not the author), or ${CSRF}` })
  @ApiNotFoundResponse({ description: 'Workspace not found (not a member), or `Activity not found` (unknown, foreign or deleted)' })
  @ApiConflictResponse({ description: '`System activities cannot be changed`' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Param('activityId', ACTIVITY_ID) id: string,
    @Body({ schema: UpdateNoteBody }) body: UpdateNoteBody,
  ) {
    return this.activities.updateNote(ws, auth.userId, id, body);
  }

  @Delete(':activityId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a note (soft delete): its author, or an admin or owner. A system event cannot be deleted. It can be restored' })
  @ApiParam(ACTIVITY_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: `Insufficient role (not the author of the note), or ${CSRF}` })
  @ApiNotFoundResponse({ description: 'Workspace not found (not a member), or `Activity not found`' })
  @ApiConflictResponse({ description: '`System activities cannot be changed`' })
  async remove(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Param('activityId', ACTIVITY_ID) id: string,
  ): Promise<void> {
    await this.activities.removeNote(ws, auth.userId, id);
  }

  @Post(':activityId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted note (admin or owner); deleted targets stay `null` in its view' })
  @ApiParam(ACTIVITY_ID_DOC)
  @ApiOkResponse({ standardSchema: ActivityView })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  @ApiNotFoundResponse({ description: 'Workspace not found (not a member), or `Activity not found` (not a deleted note)' })
  restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('activityId', ACTIVITY_ID) id: string) {
    return this.activities.restore(ws, id);
  }
}
