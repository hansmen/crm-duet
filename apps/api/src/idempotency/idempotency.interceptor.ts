import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NotFoundException,
  NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { catchError, from, mergeMap, of, throwError, type Observable } from 'rxjs';
import { isIdempotencyLeaseLost } from '../common/prisma-errors.js';
import type { WorkspaceRequest } from '../workspaces/workspace-context.js';
import { requestHash } from './canonical-json.js';
import {
  IDEMPOTENCY_GONE_MESSAGE,
  IDEMPOTENCY_IN_PROGRESS_MESSAGE,
  IDEMPOTENCY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_PATTERN,
  IDEMPOTENCY_MISMATCH_MESSAGE,
  IDEMPOTENT_REPLAYED_HEADER,
} from './idempotency.constants.js';
import { IDEMPOTENT_KEY, type IdempotencyRequest, type IdempotentRoute } from './idempotency.decorator.js';
import { IdempotencyService } from './idempotency.service.js';

/** Nest stores `@HttpCode()` under this key; the status is applied after the interceptors, so `res.statusCode` is not yet the route's. */
const HTTP_CODE_METADATA = '__httpCode__';

/** The status Nest will send for this route: `@HttpCode()` if present, else 201 for POST and 200 otherwise (CRM-048 D9c). */
function routeStatus(reflector: Reflector, context: ExecutionContext, method: string): number {
  return reflector.get<number | undefined>(HTTP_CODE_METADATA, context.getHandler()) ?? (method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);
}

/**
 * `Idempotency-Key` on a create route (CRM-046). Runs AFTER the guards (membership, role, rate limit) and BEFORE the
 * pipes, so a replay after the user lost access is still a 404/403 and the hash is that of the body as Express parsed it.
 * Statuses: 400 invalid header, 422 other body, 409 in progress. A 2xx answer is stored; any other outcome releases the key.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly moduleRef: ModuleRef,
    private readonly keys: IdempotencyService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const route = this.reflector.get<IdempotentRoute | undefined>(IDEMPOTENT_KEY, context.getHandler());
    const http = context.switchToHttp();
    const req = http.getRequest<WorkspaceRequest & IdempotencyRequest>();
    const res = http.getResponse<Response>();
    if (!route || !req.workspace) return next.handle();

    const values = req.headersDistinct['idempotency-key'];
    if (values === undefined) return next.handle(); // no header: nothing stored, behaviour unchanged
    const key = values[0];
    if (values.length !== 1 || key === undefined || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new BadRequestException([IDEMPOTENCY_INVALID_MESSAGE]);
    }

    const ctx = req.workspace;
    const scope = { workspaceId: ctx.workspaceId, userId: ctx.userId, routeId: route.routeId, key };
    // Path parameters are part of the request: the same body on another resource is another request.
    const hash = requestHash({ params: req.params, body: req.body ?? null });

    return from(this.keys.claim(scope, hash)).pipe(
      mergeMap((outcome): Observable<unknown> => {
        if (outcome.kind === 'mismatch') return throwError(() => new UnprocessableEntityException(IDEMPOTENCY_MISMATCH_MESSAGE));
        if (outcome.kind === 'in-progress') return throwError(() => new ConflictException(IDEMPOTENCY_IN_PROGRESS_MESSAGE));
        if (outcome.kind === 'replay') {
          res.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
          if (outcome.body !== null && outcome.status !== null) {
            res.status(outcome.status);
            return of(outcome.body);
          }
          return from(this.currentView(route, ctx, outcome.resourceId));
        }
        const { claim } = outcome;
        req.idempotency = claim;
        const status = routeStatus(this.reflector, context, req.method);
        return next.handle().pipe(
          mergeMap(async (body: unknown) => {
            await this.keys.snapshot(claim, status, body);
            return body;
          }),
          catchError((err: unknown) =>
            from(this.keys.release(claim)).pipe(
              mergeMap(() => throwError(() => (isIdempotencyLeaseLost(err) ? new ConflictException(IDEMPOTENCY_IN_PROGRESS_MESSAGE) : err))),
            ),
          ),
        );
      }),
    );
  }

  /** The key completed but its snapshot was lost (crash): the answer is the resource as it is now; gone = 409. */
  private async currentView(route: IdempotentRoute, ctx: NonNullable<WorkspaceRequest['workspace']>, resourceId: string | null): Promise<unknown> {
    if (resourceId === null) throw new ConflictException(IDEMPOTENCY_GONE_MESSAGE);
    const service = this.moduleRef.get<Record<string, (c: unknown, id: string) => Promise<unknown>>>(route.service, { strict: false });
    try {
      return await service[route.method]!(ctx, resourceId);
    } catch (err) {
      throw err instanceof NotFoundException ? new ConflictException(IDEMPOTENCY_GONE_MESSAGE) : err;
    }
  }
}
