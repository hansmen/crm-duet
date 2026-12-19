import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiConflictResponse,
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
import { TASK_NOT_FOUND_MESSAGE } from './tasks.constants.js';
import { CreateTaskBody, ListTasksQuery, TaskList, TaskView, UpdateTaskBody } from './tasks.schemas.js';
import { TasksService } from './tasks.service.js';

const TASK_ID = new UuidOrNotFoundPipe(TASK_NOT_FOUND_MESSAGE);
const TASK_ID_DOC = { name: 'taskId', format: 'uuid', description: 'Task id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const REFS_NOT_FOUND =
  'Workspace not found (not a member), `Contact not found` / `Company not found` / `Deal not found` (not active in the workspace), or `Assignee not found` (not a member of the workspace); checked in this order';
const REFS_NOTE =
  '`contactId`, `companyId` and `dealId` (any combination, or none) must be ACTIVE records of the workspace; `assigneeId` must be a user id of a MEMBER of the workspace.';

/**
 * Tasks of a workspace (CRM-038), the sixth soft-deletable resource. `status` is derived from `completedAt` and changed
 * through PATCH (`status: done|open`). A member leaving the workspace keeps the tasks and only loses the assignment.
 * `@Param` is listed BEFORE `@Body` so that a malformed id (404) wins over a body validation error (400).
 */
@ApiTags('tasks')
@Controller('workspaces/:workspaceId/tasks')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or task not found' })
export class TasksController {
  constructor(
    private readonly tasks: TasksService,
    private readonly quota: WorkspaceQuotaService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'List tasks: search by title; filter by assignee (`assigneeId` = user id, `me` or `none`), status, `overdue=true`, due window (`dueAfter` inclusive / `dueBefore` exclusive), contact, company, deal; sort (default by due date, tasks without one last); paginate; `deleted=only` is the trash (admin or owner)',
  })
  @ApiOkResponse({ standardSchema: TaskList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @CurrentAuth() auth: AuthContext, @Query({ schema: ListTasksQuery }) query: ListTasksQuery) {
    return this.tasks.list(ws, auth.userId, query);
  }

  @Post()
  @Idempotent('tasks.create', TasksService, 'get')
  @ApiOperation({ summary: `Create a task (any member). ${REFS_NOTE}` })
  @ApiCreatedResponse({ standardSchema: TaskView, headers: REPLAYED_HEADER_DOC })
  @ApiConflictResponse({ description: IDEMPOTENCY_CONFLICT_DOC })
  @ApiUnprocessableEntityResponse({ description: IDEMPOTENCY_MISMATCH_DOC })
  @ApiBadRequestResponse({ description: 'Invalid body, or invalid `Idempotency-Key`' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: REFS_NOT_FOUND })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  async create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Body({ schema: CreateTaskBody }) body: CreateTaskBody,
    @CurrentIdempotency() idem: IdempotencyClaim | undefined,
  ) {
    await this.quota.assertRoom(ws.workspaceId, 'tasks');
    return this.tasks.create(ws, body, idem);
  }

  @Get(':taskId')
  @ApiOperation({ summary: 'View an active task (a deleted one is not found)' })
  @ApiParam(TASK_ID_DOC)
  @ApiOkResponse({ standardSchema: TaskView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('taskId', TASK_ID) id: string) {
    return this.tasks.get(ws, id);
  }

  @Patch(':taskId')
  @ApiOperation({
    summary: `Update some fields of an active task (any member); \`null\` clears an optional field; \`status: done\` completes the task, \`open\` reopens it. ${REFS_NOTE}`,
  })
  @ApiParam(TASK_ID_DOC)
  @ApiOkResponse({ standardSchema: TaskView })
  @ApiBadRequestResponse({ description: 'Invalid body or no updatable field' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: `Task not found, or: ${REFS_NOT_FOUND}` })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('taskId', TASK_ID) id: string,
    @Body({ schema: UpdateTaskBody }) body: UpdateTaskBody,
  ) {
    return this.tasks.update(ws, id, body);
  }

  @Delete(':taskId')
  @MinRole('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a task (soft delete; admin or owner). It can be restored' })
  @ApiParam(TASK_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  async remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('taskId', TASK_ID) id: string): Promise<void> {
    await this.tasks.remove(ws, id);
  }

  @Post(':taskId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted task (admin or owner); deleted targets stay `null` in its view' })
  @ApiParam(TASK_ID_DOC)
  @ApiOkResponse({ standardSchema: TaskView })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  @ApiNotFoundResponse({ description: 'Workspace not found (not a member), or task not found (not in the trash)' })
  async restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('taskId', TASK_ID) id: string) {
    await this.quota.assertRoom(ws.workspaceId, 'tasks');
    return this.tasks.restore(ws, id);
  }
}
