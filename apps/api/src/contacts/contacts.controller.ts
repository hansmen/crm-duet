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
  ContactList,
  ContactView,
  CreateContactBody,
  ListContactsQuery,
  UpdateContactBody,
} from './contacts.schemas.js';
import { ContactsService } from './contacts.service.js';

const CONTACT_ID = new UuidOrNotFoundPipe('Contact not found');
const CONTACT_ID_DOC = { name: 'contactId', format: 'uuid', description: 'Contact id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const COMPANY_NOT_FOUND = 'Workspace not found (not a member), or company not found (not an active company of the workspace)';
const COMPANY_OR_CONTACT_NOT_FOUND = 'Workspace not found (not a member), contact not found, or company not found (not an active company of the workspace)';
const EMAIL_CONFLICT = 'Another active contact of the workspace has this email';

/**
 * Contacts of a workspace (CRM-036), the second soft-deletable resource (ADR 0006) and the first with a reference to
 * another resource (ADR 0007). `@Param` is listed BEFORE `@Body` so that a malformed id (404) wins over a body
 * validation error (400).
 */
@ApiTags('contacts')
@Controller('workspaces/:workspaceId/contacts')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or contact not found' })
export class ContactsController {
  constructor(
    private readonly contacts: ContactsService,
    private readonly quota: WorkspaceQuotaService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'List contacts: search by name or email, filter by company or email, sort, paginate; `deleted=only` is the trash (admin or owner)',
  })
  @ApiOkResponse({ standardSchema: ContactList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListContactsQuery }) query: ListContactsQuery) {
    return this.contacts.list(ws, query);
  }

  @Post()
  @Idempotent('contacts.create', ContactsService, 'get')
  @ApiOperation({ summary: 'Create a contact, optionally linked to an active company of the workspace (any member)' })
  @ApiCreatedResponse({ standardSchema: ContactView, headers: REPLAYED_HEADER_DOC })
  @ApiUnprocessableEntityResponse({ description: IDEMPOTENCY_MISMATCH_DOC })
  @ApiBadRequestResponse({ description: 'Invalid body, or invalid `Idempotency-Key`' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: COMPANY_NOT_FOUND })
  @ApiConflictResponse({ description: `${EMAIL_CONFLICT}; ${IDEMPOTENCY_CONFLICT_DOC}` })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  async create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Body({ schema: CreateContactBody }) body: CreateContactBody,
    @CurrentIdempotency() idem: IdempotencyClaim | undefined,
  ) {
    await this.quota.assertRoom(ws.workspaceId, 'contacts');
    return this.contacts.create(ws, body, idem);
  }

  @Get(':contactId')
  @ApiOperation({ summary: 'View an active contact (a deleted one is not found)' })
  @ApiParam(CONTACT_ID_DOC)
  @ApiOkResponse({ standardSchema: ContactView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('contactId', CONTACT_ID) id: string) {
    return this.contacts.get(ws, id);
  }

  @Patch(':contactId')
  @ApiOperation({ summary: 'Update some fields of an active contact (any member); `null` clears an optional field or the company' })
  @ApiParam(CONTACT_ID_DOC)
  @ApiOkResponse({ standardSchema: ContactView })
  @ApiBadRequestResponse({ description: 'Invalid body, or no updatable field' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: COMPANY_OR_CONTACT_NOT_FOUND })
  @ApiConflictResponse({ description: EMAIL_CONFLICT })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('contactId', CONTACT_ID) id: string,
    @Body({ schema: UpdateContactBody }) body: UpdateContactBody,
  ) {
    return this.contacts.update(ws, id, body);
  }

  @Delete(':contactId')
  @MinRole('admin')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a contact (soft delete; admin or owner). It can be restored' })
  @ApiParam(CONTACT_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  async remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('contactId', CONTACT_ID) id: string): Promise<void> {
    await this.contacts.remove(ws, id);
  }

  @Post(':contactId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted contact (admin or owner); the request body is ignored' })
  @ApiParam(CONTACT_ID_DOC)
  @ApiOkResponse({ standardSchema: ContactView })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  @ApiConflictResponse({ description: `${EMAIL_CONFLICT}; the contact stays deleted` })
  async restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('contactId', CONTACT_ID) id: string) {
    await this.quota.assertRoom(ws.workspaceId, 'contacts');
    return this.contacts.restore(ws, id);
  }
}
