import { UseGuards, applyDecorators } from '@nestjs/common';
import { ApiCookieAuth, ApiNotFoundResponse, ApiParam, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { WorkspaceMembershipGuard } from './workspace-membership.guard.js';

/**
 * Put on every controller whose path contains `:workspaceId` (ADR 0004). Adds the membership guard and the
 * Swagger description of the selector. Do not hide such controllers from Swagger (@ApiExcludeController):
 * the watchdog test enumerates the routes from the OpenAPI document.
 */
export const WorkspaceScoped = () =>
  applyDecorators(
    UseGuards(WorkspaceMembershipGuard),
    ApiCookieAuth('access_token'),
    ApiParam({
      name: 'workspaceId',
      format: 'uuid',
      description: 'Workspace the request is made in. The caller must be a member, otherwise the answer is 404.',
    }),
    ApiUnauthorizedResponse({ description: 'Authentication required' }),
    ApiNotFoundResponse({ description: 'Workspace not found (also for a workspace the caller is not a member of)' }),
  );
