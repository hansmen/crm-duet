import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiProduces,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { create as contentDisposition } from 'content-disposition';
import type { Response } from 'express';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import type { AuthContext } from '../auth/token.service.js';
import { UuidOrNotFoundPipe } from '../common/uuid-or-not-found.pipe.js';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import { MinRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import { ATTACHMENT_NOT_FOUND_MESSAGE } from './attachments.constants.js';
import { AttachmentPage, AttachmentView, ListAttachmentsQuery, UploadQuery } from './attachments.schemas.js';
import { UploadSlotsGuard } from './upload-slots.guard.js';
import { AttachmentsService, type UploadedFile as UploadedFileInfo } from './attachments.service.js';

const ATTACHMENT_ID = new UuidOrNotFoundPipe(ATTACHMENT_NOT_FOUND_MESSAGE);
const ATTACHMENT_ID_DOC = { name: 'attachmentId', format: 'uuid', description: 'Attachment id (a malformed id is a 404)' };
const CSRF = 'cross-origin request rejected (CSRF protection)';
const TARGET_NOT_FOUND =
  'Workspace not found (not a member), or `Contact not found` / `Company not found` / `Deal not found` (not active in the workspace)';
const SECURITY_NOTE =
  'Files are NOT scanned for viruses. The type is decided by the file CONTENT (allowlist: pdf, png, jpeg, gif, webp, docx, xlsx, pptx, and UTF-8 .txt/.csv); ' +
  'a download is always an `attachment` with `X-Content-Type-Options: nosniff` and a sandboxing CSP.';

/**
 * File attachments of contacts, companies and deals (CRM-008). `@Param` is listed BEFORE other parameters so that a malformed
 * id (404) wins over a validation error (400). The storage key is never part of any response.
 */
@ApiTags('attachments')
@Controller('workspaces/:workspaceId/attachments')
@WorkspaceScoped()
@ApiUnauthorizedResponse({ description: 'Not authenticated' })
@ApiNotFoundResponse({ description: 'Workspace not found (not a member), or attachment not found' })
export class AttachmentsController {
  private readonly logger = new Logger(AttachmentsController.name);

  constructor(private readonly attachments: AttachmentsService) {}

  @Post()
  // the guard runs BEFORE the interceptor reads (and buffers) the body: Content-Length pre-check and the upload slots
  @UseGuards(UploadSlotsGuard)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({
    summary: `Upload ONE file (any member) to exactly one ACTIVE contact, company or deal (\`contactId\` | \`companyId\` | \`dealId\` in the query). Multipart with a single part named \`file\`, at most ATTACHMENT_MAX_BYTES (10 MiB by default). ${SECURITY_NOTE}`,
  })
  @ApiCreatedResponse({ standardSchema: AttachmentView })
  @ApiBadRequestResponse({ description: 'No `file` part, an extra part or field, an empty file, or not exactly one target in the query' })
  @ApiForbiddenResponse({ description: CSRF })
  @ApiNotFoundResponse({ description: TARGET_NOT_FOUND })
  @ApiPayloadTooLargeResponse({ description: 'The file (`Content-Length`, checked before the body is read) is larger than the limit' })
  @ApiResponse({ status: 411, description: '`Content-Length` is missing (chunked uploads are not accepted)' })
  @ApiTooManyRequestsResponse({ description: 'The user already has ATTACHMENT_UPLOADS_PER_USER uploads in progress' })
  @ApiServiceUnavailableResponse({ description: 'The instance is busy (ATTACHMENT_UPLOADS_PER_INSTANCE); see `Retry-After`' })
  @ApiUnsupportedMediaTypeResponse({ description: '`Unsupported file type` (decided by the content)' })
  @ApiConflictResponse({ description: '`Workspace limit reached: …` (number of files or total bytes, deleted files included)' })
  upload(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: UploadQuery }) query: UploadQuery,
    @UploadedFile() file: UploadedFileInfo | undefined,
  ) {
    return this.attachments.upload(ws, auth.userId, query, file);
  }

  @Get()
  @ApiOperation({ summary: 'Files of ONE contact, company or deal (exactly one of `contactId`, `companyId`, `dealId`), newest first. `deleted=only` is the trash (admin or owner)' })
  @ApiOkResponse({ standardSchema: AttachmentPage })
  @ApiBadRequestResponse({ description: 'Invalid query parameter, or not exactly one target' })
  @ApiForbiddenResponse({ description: 'Insufficient role (`deleted=only` needs admin or owner)' })
  list(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: ListAttachmentsQuery }) query: ListAttachmentsQuery) {
    return this.attachments.list(ws, query);
  }

  @Get(':attachmentId')
  @ApiOperation({ summary: 'Metadata of a file (no storage key). Not found when deleted, foreign, or its contact / company / deal is deleted' })
  @ApiParam(ATTACHMENT_ID_DOC)
  @ApiOkResponse({ standardSchema: AttachmentView })
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('attachmentId', ATTACHMENT_ID) id: string) {
    return this.attachments.get(ws, id);
  }

  @Get(':attachmentId/content')
  @ApiOperation({ summary: `Download the bytes (streamed through the API). Always \`Content-Disposition: attachment\`. ${SECURITY_NOTE}` })
  @ApiParam(ATTACHMENT_ID_DOC)
  @ApiProduces('application/octet-stream')
  @ApiOkResponse({ description: 'The file; `Content-Type` is the stored detected type', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } })
  async content(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('attachmentId', ATTACHMENT_ID) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.attachments.content(ws, id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(file.stream, {
      type: file.contentType,
      length: file.sizeBytes,
      // RFC 6266: an ASCII fallback plus `filename*=UTF-8''...`; NOT `res.attachment()`, which would set Content-Type by extension
      disposition: contentDisposition(file.fileName, { type: 'attachment' }),
    }).setErrorHandler((err, response) => {
      this.logger.warn(`Download of attachment ${id} failed while streaming: ${err.name}`);
      const res = response as unknown as Response;
      if (!res.headersSent) {
        // nothing of the file was sent yet: the regular 500 of the exception filter, without the file's headers
        for (const h of ['Content-Disposition', 'Content-Length', 'Content-Type', 'Content-Security-Policy', 'X-Content-Type-Options']) res.removeHeader(h);
        res.status(500).json({
          statusCode: 500,
          error: 'INTERNAL_SERVER_ERROR',
          message: 'Internal server error',
          path: res.req?.url,
          timestamp: new Date().toISOString(),
        });
      } else if (!res.destroyed) {
        res.destroy(err); // part of the body is out: the only honest answer is a broken connection
      }
    });
  }

  @Delete(':attachmentId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a file (soft delete): its uploader, or an admin or owner. The bytes are kept, so it can be restored' })
  @ApiParam(ATTACHMENT_ID_DOC)
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: `Insufficient role (somebody else's file), or ${CSRF}` })
  async remove(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentAuth() auth: AuthContext,
    @Param('attachmentId', ATTACHMENT_ID) id: string,
  ): Promise<void> {
    await this.attachments.remove(ws, auth.userId, id);
  }

  @Post(':attachmentId/restore')
  @MinRole('admin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore a deleted file (admin or owner); not possible while its contact, company or deal is deleted' })
  @ApiParam(ATTACHMENT_ID_DOC)
  @ApiOkResponse({ standardSchema: AttachmentView })
  @ApiForbiddenResponse({ description: `Insufficient role, or ${CSRF}` })
  restore(@CurrentWorkspace() ws: WorkspaceContext, @Param('attachmentId', ATTACHMENT_ID) id: string) {
    return this.attachments.restore(ws, id);
  }
}
