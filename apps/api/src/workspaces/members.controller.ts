import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import type { AuthContext } from '../auth/token.service.js';
import { UuidOrNotFoundPipe } from '../common/uuid-or-not-found.pipe.js';
import { CurrentWorkspace } from './current-workspace.decorator.js';
import { ListMembersQuery, MemberList, MemberView, UpdateMemberBody } from './members.schemas.js';
import { MembersService } from './members.service.js';
import { MinRole } from './min-role.decorator.js';
import type { WorkspaceContext } from './workspace-context.js';
import { WorkspaceScoped } from './workspace-scoped.decorator.js';

const USER_ID_DOC = { name: 'userId', description: 'User id (uuid) of a member, or the literal "me" for the caller' };

/**
 * Members of a workspace (CRM-032). `:userId` is a user id, or `me`: `DELETE .../members/me` is leaving the workspace
 * (one handler for "me" and the caller's own uuid, so that the leave rules apply however the client names itself).
 * A malformed id is a 404 `Member not found`, never a body 400 (the `@Param` pipe is listed before `@Body()`;
 * covered by the AC2.10 e2e test).
 * Rights depend on the target (admin removes only members) and are decided in the service, under a lock.
 */
@ApiTags('workspace members')
@Controller('workspaces/:workspaceId/members')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or member not found' })
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @ApiOperation({ summary: 'List the members of a workspace (any member), oldest membership first' })
  @ApiQuery({ name: 'limit', required: false, description: 'Page size, 1-100 (default 20)' })
  @ApiQuery({ name: 'offset', required: false, description: 'Rows to skip, 0-1000000 (default 0)' })
  @ApiOkResponse({ standardSchema: MemberList })
  @ApiBadRequestResponse({ description: 'Invalid limit or offset' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListMembersQuery }) query: ListMembersQuery) {
    return this.members.list(ws, query);
  }

  @Patch(':userId')
  @MinRole('owner')
  @ApiOperation({ summary: 'Change the role of a member (owner only; may promote to owner, may demote oneself)' })
  @ApiParam(USER_ID_DOC)
  @ApiOkResponse({ standardSchema: MemberView })
  @ApiBadRequestResponse({ description: 'Invalid role' })
  @ApiForbiddenResponse({ description: 'Insufficient role, or cross-origin request rejected (CSRF protection)' })
  @ApiConflictResponse({
    description: 'Would leave the workspace without an owner, or the user would own too many workspaces',
  })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new UuidOrNotFoundPipe('Member not found', ['me'])) userId: string,
    @Body({ schema: UpdateMemberBody }) body: UpdateMemberBody,
  ): Promise<MemberView> {
    return this.members.updateRole(ws, auth.userId, userId, body.role);
  }

  @Delete(':userId')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Remove a member (owner: anyone; admin: members only) or leave the workspace (`me` or own id)',
  })
  @ApiParam(USER_ID_DOC)
  @ApiNoContentResponse({ description: 'Removed' })
  @ApiForbiddenResponse({ description: 'Insufficient role for this member, or cross-origin request rejected (CSRF protection)' })
  @ApiConflictResponse({ description: 'The last owner cannot be removed or leave' })
  async remove(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new UuidOrNotFoundPipe('Member not found', ['me'])) userId: string,
  ): Promise<void> {
    await this.members.remove(ws, auth.userId, userId);
  }
}
