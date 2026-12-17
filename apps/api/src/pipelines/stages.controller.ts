import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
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
  CreateStageBody,
  ListStagesQuery,
  ReorderedStages,
  ReorderStagesBody,
  StageList,
  StageView,
  UpdateStageBody,
} from './pipelines.schemas.js';
import { MAX_ACTIVE_STAGES } from './pipelines.constants.js';
import { StagesService } from './stages.service.js';

const PIPELINE_ID = new UuidOrNotFoundPipe('Pipeline not found');
const STAGE_ID = new UuidOrNotFoundPipe('Stage not found');
const PIPELINE_ID_DOC = { name: 'pipelineId', format: 'uuid', description: 'Pipeline id (a malformed id is a 404)' };
const STAGE_ID_DOC = { name: 'stageId', format: 'uuid', description: 'Stage id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const ROLE_OR_CSRF = `Insufficient role (admin or owner), or ${CSRF}`;
const STAGE_NOT_FOUND = 'Workspace not found (not a member), pipeline not found (not an active pipeline of the workspace), or stage not found';
const LIMIT_OR_NAME = `At most ${MAX_ACTIVE_STAGES} active stages per pipeline, or another active stage of the pipeline has this name (case-insensitive)`;

/**
 * Stages of a pipeline (CRM-037, ADR 0008): an ordered collection with dense positions 0..n-1. Writes need admin or
 * owner. `PUT order` is declared BEFORE the `:stageId` routes. `@Param` is listed BEFORE `@Body` so that a malformed
 * id (404) wins over a body validation error (400).
 */
@ApiTags('stages')
@Controller('workspaces/:workspaceId/pipelines/:pipelineId/stages')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or pipeline not found (not an active pipeline of the workspace)' })
@ApiParam(PIPELINE_ID_DOC)
export class StagesController {
  constructor(private readonly stages: StagesService) {}

  @Get()
  @ApiOperation({
    summary: `List the stages of an active pipeline by position (at most ${MAX_ACTIVE_STAGES} active, so the default page holds them all); \`deleted=only\` is the paginated trash, newest first (admin or owner)`,
  })
  @ApiOkResponse({ standardSchema: StageList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter (`limit` 1-100, `offset` 0-1000000, `deleted`)' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) pipelineId: string,
    @Query({ schema: ListStagesQuery }) query: ListStagesQuery,
  ) {
    return this.stages.list(ws, pipelineId, query);
  }

  @Post()
  @MinRole('admin')
  @ApiOperation({
    summary: 'Add a stage (admin or owner) at `position` (shifts the following stages; at or past the end, or absent, appends)',
  })
  @ApiCreatedResponse({ standardSchema: StageView })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiConflictResponse({ description: LIMIT_OR_NAME })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) pipelineId: string,
    @Body({ schema: CreateStageBody }) body: CreateStageBody,
  ) {
    return this.stages.create(ws, pipelineId, body);
  }

  @Put('order')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Reorder the stages (admin or owner): `stageIds` must list every active stage exactly once; positions become 0..n-1 in that order',
  })
  @ApiOkResponse({ standardSchema: ReorderedStages })
  @ApiBadRequestResponse({
    description:
      'Invalid body, or `stageIds` is not exactly the set of active stages (stale list: reload the stages and retry)',
  })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  reorder(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) pipelineId: string,
    @Body({ schema: ReorderStagesBody }) body: ReorderStagesBody,
  ) {
    return this.stages.reorder(ws, pipelineId, body);
  }

  @Patch(':stageId')
  @MinRole('admin')
  @ApiOperation({ summary: 'Rename a stage and/or change its type (admin or owner); the position changes only by `PUT order`' })
  @ApiParam(STAGE_ID_DOC)
  @ApiOkResponse({ standardSchema: StageView })
  @ApiBadRequestResponse({ description: 'Invalid body, or no updatable field' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiNotFoundResponse({ description: STAGE_NOT_FOUND })
  @ApiConflictResponse({ description: 'Another active stage of the pipeline has this name (case-insensitive)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) pipelineId: string,
    @Param('stageId', STAGE_ID) stageId: string,
    @Body({ schema: UpdateStageBody }) body: UpdateStageBody,
  ) {
    return this.stages.update(ws, pipelineId, stageId, body);
  }

  @Delete(':stageId')
  @MinRole('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a stage (soft delete; admin or owner); the following stages move up. It can be restored' })
  @ApiParam(STAGE_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiNotFoundResponse({ description: STAGE_NOT_FOUND })
  @ApiConflictResponse({
    description:
      'An active deal sits in the stage (`Stage has deals`; move or delete the deals first), or it is the last active stage of the pipeline',
  })
  async remove(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) pipelineId: string,
    @Param('stageId', STAGE_ID) stageId: string,
  ): Promise<void> {
    await this.stages.remove(ws, pipelineId, stageId);
  }

  @Post(':stageId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted stage at the end of the pipeline (admin or owner); the request body is ignored' })
  @ApiParam(STAGE_ID_DOC)
  @ApiOkResponse({ standardSchema: StageView })
  @ApiForbiddenResponse({ description: ROLE_OR_CSRF })
  @ApiNotFoundResponse({ description: STAGE_NOT_FOUND })
  @ApiConflictResponse({ description: `${LIMIT_OR_NAME}; the stage stays deleted` })
  restore(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('pipelineId', PIPELINE_ID) pipelineId: string,
    @Param('stageId', STAGE_ID) stageId: string,
  ) {
    return this.stages.restore(ws, pipelineId, stageId);
  }
}
