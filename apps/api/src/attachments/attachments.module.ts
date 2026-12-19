import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { STORAGE_OPTIONS, type StorageOptions } from '../storage/storage.driver.js';
import { WorkspaceMembershipGuard } from '../workspaces/workspace-membership.guard.js';
import { AttachmentPurgeScheduler } from './attachment-purge.scheduler.js';
import { AttachmentPurgeService } from './attachment-purge.service.js';
import { AttachmentsController } from './attachments.controller.js';
import { AttachmentsService } from './attachments.service.js';
import { UploadSlotsGuard } from './upload-slots.guard.js';

@Module({
  imports: [
    MulterModule.registerAsync({
      inject: [STORAGE_OPTIONS],
      // No `dest` / `storage` = multer's in-memory storage (D3): at most `maxBytes` per request; one file part, no text fields; names decoded as UTF-8 (default is latin1)
      useFactory: (options: StorageOptions) => ({
        limits: { fileSize: options.maxBytes, files: 1, fields: 0, parts: 1 },
        defParamCharset: 'utf8',
      }),
    }),
  ],
  controllers: [AttachmentsController],
  providers: [AttachmentsService, AttachmentPurgeService, AttachmentPurgeScheduler, WorkspaceMembershipGuard, UploadSlotsGuard],
})
export class AttachmentsModule {}
