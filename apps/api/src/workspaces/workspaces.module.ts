import { Module } from '@nestjs/common';
import { MembersController } from './members.controller.js';
import { MembersService } from './members.service.js';
import { WorkspaceController } from './workspace.controller.js';
import { WorkspaceMembershipGuard } from './workspace-membership.guard.js';
import { WorkspacesController } from './workspaces.controller.js';
import { WorkspacesService } from './workspaces.service.js';

// WorkspaceMembershipGuard needs only Reflector and the global PrismaService, so a module of a future resource
// can use @WorkspaceScoped() without importing this one; it is listed here for this module's own controller.
@Module({
  controllers: [WorkspacesController, WorkspaceController, MembersController],
  providers: [WorkspacesService, MembersService, WorkspaceMembershipGuard],
})
export class WorkspacesModule {}
