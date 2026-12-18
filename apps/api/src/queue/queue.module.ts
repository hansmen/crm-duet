import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QUEUE_OPTIONS, queueOptionsFromConfig } from './queue.options.js';
import { QueueService } from './queue.service.js';
import { WorkerHost } from './worker.host.js';

/** BullMQ on Redis (ADR 0011): the producer (`QueueService`) and the in-process worker (`WorkerHost`). */
@Global()
@Module({
  providers: [
    { provide: QUEUE_OPTIONS, inject: [ConfigService], useFactory: queueOptionsFromConfig },
    QueueService,
    WorkerHost,
  ],
  exports: [QUEUE_OPTIONS, QueueService, WorkerHost],
})
export class QueueModule {}
