import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/public.decorator.js';
import { ReadinessService } from './readiness.service.js';

/**
 * /health is liveness: "the process is up". It must not touch the database,
 * otherwise an orchestrator would restart a healthy process during a DB outage.
 * /ready is readiness: "can this instance serve traffic?" (checks the database).
 */
@ApiTags('health')
@Controller({ version: VERSION_NEUTRAL })
export class HealthController {
  constructor(private readonly readiness: ReadinessService) {}

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Liveness probe (does not check dependencies)' })
  @ApiOkResponse({ schema: { example: { status: 'ok' } } })
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe (checks the database)' })
  @ApiOkResponse({ schema: { example: { status: 'ok' } } })
  @ApiServiceUnavailableResponse({ description: 'Database is not reachable' })
  ready(): Promise<{ status: 'ok' }> {
    return this.readiness.check();
  }
}
