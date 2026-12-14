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
} from '@nestjs/swagger';
import { UuidOrNotFoundPipe } from '../common/uuid-or-not-found.pipe.js';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import { MinRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import {
  CreatePipelineBody,
  ListPipelinesQuery,
  PipelineList,
  PipelineView,
  UpdatePipelineBody,
} from './pipelines.schemas.js';
import { PipelinesService } from './pipelines.service.js';

const PIPELINE_ID = new UuidOrNotFoundPipe('Pipeline not found');
const PIPELINE_ID_DOC = { name: 'pipelineId', format: 'uuid', description: 'Pipeline id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const ROLE_OR_CSRF = `Insufficient role (admin or owner), or ${CSRF}`;
const LIMIT_OR_NAME = 'At most 10 active pipelines per workspace, or another active pipeline of the workspace has this name (case-insensitive)';

/**
 * Pipelines of a workspace (CRM-037), the third soft-deletable resource (ADR 0006). Writes need admin or owner. `@Param`
 * is listed BEFORE `@Body` so that a malformed id (404) wins over a body validation error (400).
 */
@ApiTags('pipelines')
@Controller('workspaces/:workspaceId/pipelines')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or pipeline not found' })
export class PipelinesController {
  constructor(private readonly pipelines: PipelinesService) {}

  @Get()
  @ApiOperation({
    summary:
      'List the pipelines of the workspace with their active stages (no pagination: at most 10 active); `deleted=only` is the trash (admin or owner)',
  })
  @ApiOkResponse({ standardSchema: PipelineList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListPipelinesQuery }) query: ListPipelinesQuery) {
    return this.pipelines.list(ws, query);
  }

  @Post()
  @MinRole('admin')
  @ApiOperation({
    summary:
      'Create a pipeline (admin or owner). Without `stages` it gets the default six: Lead, Qualified, Proposal, Negotiation, Won (won), Lost (lost)',
  })
  @ApiCreatedResponse({ standardSchema: PipelineView })
  @ApiBadRequestResponse({ description: 'Invalid body (`stages` must have 1-20 distinct names)' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: LIMIT_OR_NAME })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  create(@CurrentWorkspace() ws: WorkspaceContext, @Body({ schema: CreatePipelineBody }) body: CreatePipelineBody) {
    return this.pipelines.create(ws, body);
  }

  @Get(':pipelineId')
  @ApiOperation({ summary: 'View an active pipeline with its active stages (a deleted one is not found)' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiOkResponse({ standardSchema: PipelineView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('pipelineId', PIPELINE_ID) id: string) {
    return this.pipelines.get(ws, id);
  }

  @Patch(':pipelineId')
  @MinRole('admin')
  @ApiOperation({ summary: 'Rename an active pipeline (admin or owner); the stages are edited on their own routes' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiOkResponse({ standardSchema: PipelineView })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: 'Another active pipeline of the workspace has this name (case-insensitive)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  rename(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) id: string,
    @Body({ schema: UpdatePipelineBody }) body: UpdatePipelineBody,
  ) {
    return this.pipelines.rename(ws, id, body);
  }

  @Delete(':pipelineId')
  @MinRole('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a pipeline (soft delete; admin or owner). Its stages are kept; it can be restored' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  async remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('pipelineId', PIPELINE_ID) id: string): Promise<void> {
    await this.pipelines.remove(ws, id);
  }

  @Post(':pipelineId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted pipeline with its stages (admin or owner); the request body is ignored' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiOkResponse({ standardSchema: PipelineView })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: `${LIMIT_OR_NAME}; the pipeline stays deleted` })
  restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('pipelineId', PIPELINE_ID) id: string) {
    return this.pipelines.restore(ws, id);
  }
}
