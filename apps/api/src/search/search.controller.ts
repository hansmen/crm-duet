import { Controller, Get, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentWorkspace } from '../workspaces/current-workspace.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { WorkspaceScoped } from '../workspaces/workspace-scoped.decorator.js';
import { SearchList, SearchQuery } from './search.schemas.js';
import { SearchService } from './search.service.js';

/** Full-text search across the contacts, companies and deals of a workspace (CRM-045). Any member may search. */
@ApiTags('search')
@Controller('workspaces/:workspaceId/search')
@WorkspaceScoped()
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  @ApiOperation({
    summary:
      'Search contacts, companies and deals by word prefix (name, email, company name and website, notes, ...), best match first',
  })
  @ApiOkResponse({ standardSchema: SearchList })
  @ApiBadRequestResponse({ description: 'Invalid query parameter (`q` missing or without a word of at least 2 characters, `types`, `limit`, `offset`)' })
  find(@CurrentWorkspace() ws: WorkspaceContext, @Query({ schema: SearchQuery }) query: SearchQuery) {
    return this.search.search(ws, query);
  }
}
