import { Module } from '@nestjs/common';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { PipelinesController } from './pipelines.controller.js';
import { PipelinesService } from './pipelines.service.js';
import { StagesController } from './stages.controller.js';
import { StagesService } from './stages.service.js';

@Module({
  controllers: [PipelinesController, StagesController],
  providers: [PipelinesService, StagesService, WorkspaceMembershipGuard],
})
export class PipelinesModule {}
