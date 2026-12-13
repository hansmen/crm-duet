import { Body, Controller, Get, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import type { AuthContext } from '../auth/token.service.js';
import {
  CreateWorkspaceBody,
  WorkspaceList,
  WorkspaceView,
} from './workspaces.schemas.js';
import { WorkspacesService } from './workspaces.service.js';

/** User-level routes: the caller's workspaces and creating a new one. No workspace selector, no membership guard. */
@ApiTags('workspaces')
@ApiCookieAuth('access_token')
@Controller('workspaces')
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  @ApiOperation({ summary: 'Workspaces the signed-in user is a member of, with their role in each' })
  @ApiOkResponse({ description: 'Wrapped in { items }; query parameters are ignored', standardSchema: WorkspaceList })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  list(@CurrentAuth() auth: AuthContext): Promise<WorkspaceList> {
    return this.workspaces.list(auth.userId);
  }

  @Post()
  @ApiOperation({ summary: 'Create a workspace; the caller becomes its owner' })
  @ApiCreatedResponse({ standardSchema: WorkspaceView })
  @ApiBadRequestResponse({ description: 'Invalid name' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiConflictResponse({ description: 'The user already owns the maximum number of workspaces' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  create(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateWorkspaceBody }) body: CreateWorkspaceBody,
  ): Promise<WorkspaceView> {
    return this.workspaces.create(auth.userId, body.name);
  }
}
