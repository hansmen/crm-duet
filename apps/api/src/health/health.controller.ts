import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';

/**
 * Liveness: "the process is up". It must not touch the database,
 * otherwise an orchestrator would restart a healthy process during a DB outage.
 * Readiness (/ready, can this instance serve traffic?) is added with the database.
 */
@Controller({ version: VERSION_NEUTRAL })
export class HealthController {
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
