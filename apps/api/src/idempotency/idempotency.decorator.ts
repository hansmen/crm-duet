import { applyDecorators, createParamDecorator, SetMetadata, UseInterceptors, type ExecutionContext, type Type } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { Request } from 'express';
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENT_REPLAYED_HEADER, type IdempotencyClaim } from './idempotency.constants.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

export const IDEMPOTENT_KEY = 'idempotency:route';

/** How a replay without a stored snapshot reads the resource: `service[method](ctx: WorkspaceContext, resourceId)`. */
export interface IdempotentRoute {
  routeId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  service: Type<any>;
  method: string;
}

/**
 * Marks a create route as idempotent with the optional `Idempotency-Key` header (CRM-046, ADR 0014). `routeId` is a constant
 * per handler (never the raw path), part of the key scope.
 */
export const Idempotent = (routeId: string, service: IdempotentRoute['service'], method: string) =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_KEY, { routeId, service, method } satisfies IdempotentRoute),
    UseInterceptors(IdempotencyInterceptor),
    ApiHeader({
      name: IDEMPOTENCY_KEY_HEADER,
      required: false,
      description:
        'Optional, 1-255 printable ASCII characters. The same key with the same body (within 24 h, same user and workspace) returns the first answer with `' +
        IDEMPOTENT_REPLAYED_HEADER +
        ': true` and creates nothing again; the same key with another body is a 422; while the first request is still running it is a 409.',
    }),
  );

export type IdempotencyRequest = Request & { idempotency?: IdempotencyClaim };

/** The lease the interceptor took for this request; `undefined` without an `Idempotency-Key`. */
export const CurrentIdempotency = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): IdempotencyClaim | undefined => ctx.switchToHttp().getRequest<IdempotencyRequest>().idempotency,
);
