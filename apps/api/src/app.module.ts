import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuditModule } from './audit/audit.module.js';
import { IdempotencyModule } from './idempotency/idempotency.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CompaniesModule } from './companies/companies.module.js';
import { ContactsModule } from './contacts/contacts.module.js';
import { ActivitiesModule } from './activities/activities.module.js';
import { AttachmentsModule } from './attachments/attachments.module.js';
import { StorageModule } from './storage/storage.module.js';
import { DealsModule } from './deals/deals.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { SearchModule } from './search/search.module.js';
import { PipelinesModule } from './pipelines/pipelines.module.js';
import { validateEnv } from './config/env.schema.js';
import { HealthModule } from './health/health.module.js';
import { MailModule } from './mail/mail.module.js';
import { QueueModule } from './queue/queue.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { WorkspacesModule } from './workspaces/workspaces.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // pnpm runs scripts from apps/api, the .env file lives in the repository root
      envFilePath: ['.env', '../../.env'],
      validate: validateEnv,
    }),
    PrismaModule,
    QueueModule,
    StorageModule,
    MailModule,
    HealthModule,
    AuthModule,
    WorkspacesModule,
    CompaniesModule,
    ContactsModule,
    PipelinesModule,
    DealsModule,
    TasksModule,
    ActivitiesModule,
    AttachmentsModule,
    IdempotencyModule,
    AuditModule,
    SearchModule,
  ],
})
export class AppModule {}
