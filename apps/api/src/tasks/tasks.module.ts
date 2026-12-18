import { Module } from '@nestjs/common';
import { WorkspaceQuotaService } from '../common/workspace-quota.service.js';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';

@Module({
  controllers: [TasksController],
  providers: [TasksService, WorkspaceMembershipGuard, WorkspaceQuotaService],
})
export class TasksModule {}
