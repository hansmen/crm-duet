import { Global, Module } from '@nestjs/common';
import { IdempotencyCleanup } from './idempotency-cleanup.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { IdempotencyService } from './idempotency.service.js';

/** Idempotency keys of the create routes (CRM-046, ADR 0014). Global: the interceptor is instantiated in the module of each controller. */
@Global()
@Module({
  providers: [IdempotencyService, IdempotencyInterceptor, IdempotencyCleanup],
  exports: [IdempotencyService, IdempotencyInterceptor],
})
export class IdempotencyModule {}
