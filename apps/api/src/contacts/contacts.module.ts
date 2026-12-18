import { Module } from '@nestjs/common';
import { WorkspaceQuotaService } from '../common/workspace-quota.service.js';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { ContactsController } from './contacts.controller.js';
import { ContactsService } from './contacts.service.js';

@Module({
  controllers: [ContactsController],
  providers: [ContactsService, WorkspaceMembershipGuard, WorkspaceQuotaService],
})
export class ContactsModule {}
