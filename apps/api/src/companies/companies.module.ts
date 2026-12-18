import { Module } from '@nestjs/common';
import { WorkspaceQuotaService } from '../common/workspace-quota.service.js';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';

@Module({
  controllers: [CompaniesController],
  providers: [CompaniesService, WorkspaceMembershipGuard, WorkspaceQuotaService],
})
export class CompaniesModule {}
