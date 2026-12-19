import { Module } from '@nestjs/common';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { AuditRetention } from './audit-retention.js';
import { AuditController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

/** Read API of the audit log and its retention job (CRM-046). The events themselves are written by database triggers. */
@Module({
  controllers: [AuditController],
  providers: [AuditService, AuditRetention, WorkspaceMembershipGuard],
})
export class AuditModule {}
