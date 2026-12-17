import { Module } from '@nestjs/common';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';

@Module({
  controllers: [TasksController],
  providers: [TasksService, WorkspaceMembershipGuard],
})
export class TasksModule {}
