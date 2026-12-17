import { Module } from '@nestjs/common';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { DealsController } from './deals.controller.js';
import { DealsService } from './deals.service.js';

@Module({
  controllers: [DealsController],
  providers: [DealsService, WorkspaceMembershipGuard],
})
export class DealsModule {}
