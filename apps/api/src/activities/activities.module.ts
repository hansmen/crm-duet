import { Module } from '@nestjs/common';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { ActivitiesController } from './activities.controller.js';
import { ActivitiesService } from './activities.service.js';

@Module({
  controllers: [ActivitiesController],
  providers: [ActivitiesService, WorkspaceMembershipGuard],
})
export class ActivitiesModule {}
