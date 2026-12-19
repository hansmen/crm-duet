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
import { WorkspaceQuotaService } from '../common/workspace-quota.service.js';
import { UuidOrNotFoundPipe } from '../common/uuid-or-not-found.pipe.js';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import { MinRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import {
  CompanyList,
  CompanyView,
  CreateCompanyBody,
  ListCompaniesQuery,
  UpdateCompanyBody,
} from './companies.schemas.js';
import { CompaniesService } from './companies.service.js';

const COMPANY_ID = new UuidOrNotFoundPipe('Company not found');
const COMPANY_ID_DOC = { name: 'companyId', format: 'uuid', description: 'Company id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';

/**
 * Companies of a workspace (CRM-007), the first soft-deletable resource (ADR 0006). `@Param` is listed BEFORE `@Body`
 * so that a malformed id (404) wins over a body validation error (400). Whether a UUID-shaped id exists, is foreign or
 * is deleted is decided by the service, after the body validation (design, R7).
 */
@ApiTags('companies')
@Controller('workspaces/:workspaceId/companies')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or company not found' })
export class CompaniesController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly quota: WorkspaceQuotaService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List companies: search by name, filter by industry, sort, paginate; `deleted=only` is the trash (admin or owner)',
  })
  @ApiOkResponse({ standardSchema: CompanyList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListCompaniesQuery }) query: ListCompaniesQuery) {
    return this.companies.list(ws, query);
  }

  @Post()
  @Idempotent('companies.create', CompaniesService, 'get')
  @ApiOperation({ summary: 'Create a company (any member); optional `Idempotency-Key`' })
  @ApiCreatedResponse({ standardSchema: CompanyView, headers: REPLAYED_HEADER_DOC })
  @ApiBadRequestResponse({ description: 'Invalid body, or invalid `Idempotency-Key`' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiConflictResponse({ description: IDEMPOTENCY_CONFLICT_DOC })
  @ApiUnprocessableEntityResponse({ description: IDEMPOTENCY_MISMATCH_DOC })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  async create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Body({ schema: CreateCompanyBody }) body: CreateCompanyBody,
    @CurrentIdempotency() idem: IdempotencyClaim | undefined,
  ) {
    await this.quota.assertRoom(ws.workspaceId, 'companies');
    return this.companies.create(ws, body, idem);
  }

  @Get(':companyId')
  @ApiOperation({ summary: 'View an active company (a deleted one is not found)' })
  @ApiParam(COMPANY_ID_DOC)
  @ApiOkResponse({ standardSchema: CompanyView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('companyId', COMPANY_ID) id: string) {
    return this.companies.get(ws, id);
  }

  @Patch(':companyId')
  @ApiOperation({ summary: 'Update some fields of an active company (any member); `null` clears an optional field' })
  @ApiParam(COMPANY_ID_DOC)
  @ApiOkResponse({ standardSchema: CompanyView })
  @ApiBadRequestResponse({ description: 'Invalid body, or no updatable field' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('companyId', COMPANY_ID) id: string,
    @Body({ schema: UpdateCompanyBody }) body: UpdateCompanyBody,
  ) {
    return this.companies.update(ws, id, body);
  }

  @Delete(':companyId')
  @MinRole('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a company (soft delete; admin or owner). It can be restored' })
  @ApiParam(COMPANY_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  async remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('companyId', COMPANY_ID) id: string): Promise<void> {
    await this.companies.remove(ws, id);
  }

  @Post(':companyId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted company (admin or owner); the request body is ignored' })
  @ApiParam(COMPANY_ID_DOC)
  @ApiOkResponse({ standardSchema: CompanyView })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  async restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('companyId', COMPANY_ID) id: string) {
    await this.quota.assertRoom(ws.workspaceId, 'companies');
    return this.companies.restore(ws, id);
  }
}
