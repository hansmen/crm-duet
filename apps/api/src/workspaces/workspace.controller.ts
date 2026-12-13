import { Body, Controller, Get, Patch } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentWorkspace } from './current-workspace.decorator.js';
import { MinRole } from './min-role.decorator.js';
import { WorkspaceScoped } from './workspace-scoped.decorator.js';
import type { WorkspaceContext } from './workspace-context.js';
import { RenameWorkspaceBody, WorkspaceView } from './workspaces.schemas.js';
import { WorkspacesService } from './workspaces.service.js';

/**
 * The workspace itself, under `workspaces/:workspaceId` (ADR 0004). Reference for every later resource controller:
 * @WorkspaceScoped() on the class, @MinRole() for admin/owner actions, @CurrentWorkspace() into the service.
 */
@ApiTags('workspaces')
@Controller('workspaces/:workspaceId')
@WorkspaceScoped()
export class WorkspaceController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  @ApiOperation({ summary: 'View a workspace with the caller\'s role in it' })
  @ApiOkResponse({ standardSchema: WorkspaceView })
  get(@CurrentWorkspace() ws: WorkspaceContext): Promise<WorkspaceView> {
    return this.workspaces.get(ws);
  }

  @Patch()
  @MinRole('admin')
  @ApiOperation({ summary: 'Rename a workspace (admin or owner)' })
  @ApiOkResponse({ standardSchema: WorkspaceView })
  @ApiBadRequestResponse({ description: 'Invalid name' })
  @ApiForbiddenResponse({ description: 'Insufficient role, or cross-origin request rejected (CSRF protection)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  rename(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Body({ schema: RenameWorkspaceBody }) body: RenameWorkspaceBody,
  ): Promise<WorkspaceView> {
    return this.workspaces.rename(ws, body.name);
  }
}
