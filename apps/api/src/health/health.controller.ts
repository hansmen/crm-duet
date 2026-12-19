import { Controller, Get, HttpStatus, Res, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator.js';
import { ReadinessService, type ReadinessResult } from './readiness.service.js';

/**
 * /health is liveness: "the process is up". It must not touch the database,
 * otherwise an orchestrator would restart a healthy process during a DB outage.
 * /ready is readiness: "can this instance serve traffic?" (checks the database and Redis).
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
  @ApiOperation({ summary: 'Readiness probe (checks the database and Redis)' })
  @ApiOkResponse({ schema: { example: { status: 'ok' } } })
  @ApiServiceUnavailableResponse({
    description: 'A dependency is not reachable; names which one, nothing else',
    schema: { example: { status: 'error', checks: { database: 'ok', redis: 'down' } } },
  })
  async ready(@Res({ passthrough: true }) res: Response): Promise<{ status: 'ok' } | ReadinessResult> {
    const result = await this.readiness.check();
    if (result.status === 'ok') return { status: 'ok' };
    res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return result;
  }
}
