import { Module } from '@nestjs/common';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';

@Module({
  controllers: [CompaniesController],
  providers: [CompaniesService, WorkspaceMembershipGuard],
})
export class CompaniesModule {}
