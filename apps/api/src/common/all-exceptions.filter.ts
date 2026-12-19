import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { getRequestId } from '../observability/request-context.js';

const SAFE_CODE = /^[A-Za-z0-9_]{1,16}$/;
const safeCode = (v: unknown): string | undefined => (typeof v === 'string' && SAFE_CODE.test(v) ? v : undefined);

/**
 * What is logged for an unexpected error. A Prisma error carries query arguments and values (emails, hashes) in its
 * message, meta and stack, so only its class name and codes are logged (CRM-030): `code`, `meta.code` (raw queries) and
 * `meta.driverAdapterError.cause.originalCode` (SQLSTATE), each only if it looks like a code.
 */
export function describeForLog(exception: unknown): string {
  if (exception instanceof Error && exception.name.startsWith('PrismaClient')) {
    const e = exception as { code?: unknown; meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } } };
    const parts = [
      `Prisma error: ${exception.name}`,
      ['code', safeCode(e.code)],
      ['meta.code', safeCode(e.meta?.code)],
      ['originalCode', safeCode(e.meta?.driverAdapterError?.cause?.originalCode)],
    ]
      .map((p) => (typeof p === 'string' ? p : p[1] === undefined ? '' : `${p[0]}=${p[1]}`))
      .filter(Boolean);
    return parts.join(' ');
  }
  return exception instanceof Error ? (exception.stack ?? exception.name) : String(exception);
}

/**
 * One error shape for the whole API:
 *   { statusCode, error, message, path, timestamp, requestId }
 * `requestId` (CRM-048 D3) is the `X-Request-Id` of the response, so a user can quote the ID that is in the server log.
 * Unknown errors become 500 and their details are logged, never sent to the client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object' && 'message' in body) {
        message = (body as { message: string | string[] }).message;
      }
    } else {
      this.logger.error(describeForLog(exception));
    }

    const headerId = res.getHeader?.('x-request-id');
    const requestId = getRequestId() ?? (typeof headerId === 'string' ? headerId : undefined);
    res.status(status).json({
      statusCode: status,
      error: HttpStatus[status] ?? 'Error',
      message,
      path: req.url,
      timestamp: new Date().toISOString(),
      ...(requestId === undefined ? {} : { requestId }),
    });
  }
}
