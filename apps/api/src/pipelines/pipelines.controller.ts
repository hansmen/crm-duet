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
import { MAX_ACTIVE_PIPELINES } from './pipelines.constants.js';
import { PipelinesService } from './pipelines.service.js';

const PIPELINE_ID = new UuidOrNotFoundPipe('Pipeline not found');
const PIPELINE_ID_DOC = { name: 'pipelineId', format: 'uuid', description: 'Pipeline id (a malformed id is a 404)' };
const PIPELINE_NOT_FOUND = 'Workspace not found (not a member), or pipeline not found';
const CSRF = 'cross-origin request rejected (CSRF protection)';
const ROLE_OR_CSRF = `Insufficient role (admin or owner), or ${CSRF}`;
const LIMIT_OR_NAME = `At most ${MAX_ACTIVE_PIPELINES} active pipelines per workspace, or another active pipeline of the workspace has this name (case-insensitive)`;

/**
 * Pipelines of a workspace (CRM-037), the third soft-deletable resource (ADR 0006). Writes need admin or owner. `@Param`
 * is listed BEFORE `@Body` so that a malformed id (404) wins over a body validation error (400).
 */
@ApiTags('pipelines')
@Controller('workspaces/:workspaceId/pipelines')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member)' })
export class PipelinesController {
  constructor(private readonly pipelines: PipelinesService) {}

  @Get()
  @ApiOperation({
    summary:
      `List the pipelines of the workspace with their active stages (at most ${MAX_ACTIVE_PIPELINES} active, so the default page holds them all); \`deleted=only\` is the paginated trash, newest first (admin or owner)`,
  })
  @ApiOkResponse({ standardSchema: PipelineList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter (`limit` 1-100, `offset` 0-1000000, `deleted`)' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListPipelinesQuery }) query: ListPipelinesQuery) {
    return this.pipelines.list(ws, query);
  }

  @Post()
  @Idempotent('pipelines.create', PipelinesService, 'get')
  @MinRole('admin')
  @ApiOperation({
    summary:
      'Create a pipeline (admin or owner). Without `stages` it gets the default six: Lead, Qualified, Proposal, Negotiation, Won (won), Lost (lost)',
  })
  @ApiCreatedResponse({ standardSchema: PipelineView, headers: REPLAYED_HEADER_DOC })
  @ApiUnprocessableEntityResponse({ description: IDEMPOTENCY_MISMATCH_DOC })
  @ApiBadRequestResponse({ description: 'Invalid body (`stages` must have 1-20 distinct names), or invalid `Idempotency-Key`' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: `${LIMIT_OR_NAME}; ${IDEMPOTENCY_CONFLICT_DOC}` })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Body({ schema: CreatePipelineBody }) body: CreatePipelineBody,
    @CurrentIdempotency() idem: IdempotencyClaim | undefined,
  ) {
    return this.pipelines.create(ws, body, idem);
  }

  @Get(':pipelineId')
  @ApiOperation({ summary: 'View an active pipeline with its active stages (a deleted one is not found)' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiNotFoundResponse({ description: PIPELINE_NOT_FOUND })
  @ApiOkResponse({ standardSchema: PipelineView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('pipelineId', PIPELINE_ID) id: string) {
    return this.pipelines.get(ws, id);
  }

  @Patch(':pipelineId')
  @MinRole('admin')
  @ApiOperation({ summary: 'Rename an active pipeline (admin or owner); the stages are edited on their own routes' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiNotFoundResponse({ description: PIPELINE_NOT_FOUND })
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
  @ApiNotFoundResponse({ description: PIPELINE_NOT_FOUND })
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: 'An active deal sits in a stage of the pipeline (`Pipeline has deals`); move or delete the deals first' })
  async remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('pipelineId', PIPELINE_ID) id: string): Promise<void> {
    await this.pipelines.remove(ws, id);
  }

  @Post(':pipelineId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted pipeline with its stages (admin or owner); the request body is ignored' })
  @ApiParam(PIPELINE_ID_DOC)
  @ApiNotFoundResponse({ description: PIPELINE_NOT_FOUND })
  @ApiOkResponse({ standardSchema: PipelineView })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: `${LIMIT_OR_NAME}; the pipeline stays deleted` })
  restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('pipelineId', PIPELINE_ID) id: string) {
    return this.pipelines.restore(ws, id);
  }
}
