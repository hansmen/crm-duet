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
import { WorkspaceQuotaService } from '../common/workspace-quota.service.js';
import { UuidOrNotFoundPipe } from '../common/uuid-or-not-found.pipe.js';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import { MinRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import { DEAL_NOT_FOUND_MESSAGE } from './deals.constants.js';
import {
  CreateDealBody,
  DealList,
  DealView,
  ListDealsQuery,
  MoveDealBody,
  RestoreDealBody,
  UpdateDealBody,
} from './deals.schemas.js';
import { DealsService } from './deals.service.js';

const DEAL_ID = new UuidOrNotFoundPipe(DEAL_NOT_FOUND_MESSAGE);
const DEAL_ID_DOC = { name: 'dealId', format: 'uuid', description: 'Deal id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const CREATE_NOT_FOUND =
  'Workspace not found (not a member), stage not found (not an active stage of an active pipeline of the workspace), or contact / company not found (not active in the workspace)';
const PATCH_NOT_FOUND = 'Workspace not found (not a member), deal not found, or contact / company not found (not active in the workspace)';
const MOVE_NOT_FOUND = 'Workspace not found (not a member), deal not found, or stage not found (not an active stage of an active pipeline of the workspace)';
const RESTORE_NOT_FOUND = 'Workspace not found (not a member), deal not found (not in the trash), or `stageId` not an active stage of the workspace';
const AMOUNT_NOTE =
  '`amountMinor` is in MINOR units of `currency` (USD/EUR: cents, 2 decimals; JPY: 0 decimals; scaling is the client\'s job), 0..999999999999999, and is set together with `currency` or not at all';

/**
 * Deals of a workspace (CRM-040), the fifth soft-deletable resource. `status` is the type of the stage; a deal is moved
 * with `POST .../move`, never by PATCH. `@Param` is listed BEFORE `@Body` so that a malformed id (404) wins over a body
 * validation error (400).
 */
@ApiTags('deals')
@Controller('workspaces/:workspaceId/deals')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or deal not found' })
export class DealsController {
  constructor(
    private readonly deals: DealsService,
    private readonly quota: WorkspaceQuotaService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'List deals: search by title; filter by pipeline, stage, status (stage type), contact, company; sort; paginate; `deleted=only` is the trash (admin or owner)',
  })
  @ApiOkResponse({ standardSchema: DealList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListDealsQuery }) query: ListDealsQuery) {
    return this.deals.list(ws, query);
  }

  @Post()
  @Idempotent('deals.create', DealsService, 'get')
  @ApiOperation({ summary: `Create a deal in an active stage (its pipeline follows the stage); any member. Writes a \`deal_created\` activity. ${AMOUNT_NOTE}` })
  @ApiCreatedResponse({ standardSchema: DealView, headers: REPLAYED_HEADER_DOC })
  @ApiConflictResponse({ description: IDEMPOTENCY_CONFLICT_DOC })
  @ApiUnprocessableEntityResponse({ description: IDEMPOTENCY_MISMATCH_DOC })
  @ApiBadRequestResponse({ description: 'Invalid body, or invalid `Idempotency-Key`' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: CREATE_NOT_FOUND })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  async create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateDealBody }) body: CreateDealBody,
    @CurrentIdempotency() idem: IdempotencyClaim | undefined,
  ) {
    await this.quota.assertRoom(ws.workspaceId, 'deals');
    return this.deals.create(ws, auth.userId, body, idem);
  }

  @Get(':dealId')
  @ApiOperation({ summary: 'View an active deal (a deleted one is not found)' })
  @ApiParam(DEAL_ID_DOC)
  @ApiOkResponse({ standardSchema: DealView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('dealId', DEAL_ID) id: string) {
    return this.deals.get(ws, id);
  }

  @Patch(':dealId')
  @ApiOperation({
    summary: `Update some fields of an active deal (any member); \`null\` clears an optional field. The stage changes only through \`POST .../move\`. ${AMOUNT_NOTE}`,
  })
  @ApiParam(DEAL_ID_DOC)
  @ApiOkResponse({ standardSchema: DealView })
  @ApiBadRequestResponse({ description: 'Invalid body, no updatable field, or `stageId` (use the move route)' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: PATCH_NOT_FOUND })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('dealId', DEAL_ID) id: string,
    @Body({ schema: UpdateDealBody }) body: UpdateDealBody,
  ) {
    return this.deals.update(ws, id, body);
  }

  @Post(':dealId/move')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move an active deal to an active stage of the SAME pipeline (any member); writes a `deal_stage_changed` activity; the same stage is a no-op (no activity)' })
  @ApiParam(DEAL_ID_DOC)
  @ApiOkResponse({ standardSchema: DealView })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: MOVE_NOT_FOUND })
  @ApiConflictResponse({ description: 'The stage belongs to another pipeline (`Stage belongs to another pipeline`)' })
  move(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Param('dealId', DEAL_ID) id: string,
    @Body({ schema: MoveDealBody }) body: MoveDealBody,
  ) {
    return this.deals.move(ws, auth.userId, id, body);
  }

  @Delete(':dealId')
  @MinRole('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a deal (soft delete; admin or owner). It can be restored' })
  @ApiParam(DEAL_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  async remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('dealId', DEAL_ID) id: string): Promise<void> {
    await this.deals.remove(ws, id);
  }

  @Post(':dealId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Restore a deleted deal (admin or owner) into the stage it was deleted from, or into `stageId` (an active stage of the same pipeline)',
  })
  @ApiParam(DEAL_ID_DOC)
  @ApiOkResponse({ standardSchema: DealView })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  @ApiNotFoundResponse({ description: RESTORE_NOT_FOUND })
  @ApiConflictResponse({
    description:
      '`Stage belongs to another pipeline`, `Pipeline is deleted` or `Stage is deleted` (restore the pipeline/stage first, or pass another `stageId`); the deal stays deleted',
  })
  async restore(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('dealId', DEAL_ID) id: string,
    @Body({ schema: RestoreDealBody }) body: RestoreDealBody,
  ) {
    await this.quota.assertRoom(ws.workspaceId, 'deals');
    return this.deals.restore(ws, id, body);
  }
}
