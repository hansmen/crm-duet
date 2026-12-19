import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRequest } from '../auth/current-auth.decorator.js';
import type { WorkspaceRequest } from '../workspaces/workspace-context.js';
import { REQUEST_ID_HEADER, resolveRequestId, runWithRequestId } from './request-context.js';

/**
 * First middleware (CRM-048 D2): takes a well-formed inbound `X-Request-Id` or generates one, echoes it in the response
 * header and makes it the current request ID for everything the request starts.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = resolveRequestId(req.headers['x-request-id']);
  res.setHeader(REQUEST_ID_HEADER, requestId);
  runWithRequestId(requestId, next);
}

const logger = new Logger('HttpAccess');
const QUIET_ROUTES = new Set(['/health', '/ready']);

/**
 * One line per request when the response is finished (D4): the ID, method, matched route PATTERN (never the raw URL, so no
 * ids, query strings or tokens), status, duration and, when known, the caller. Never headers, cookies, body or query.
 * Probes are logged at debug level only.
 */
export function accessLogMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  const requestId = res.getHeader('x-request-id');
  res.on('finish', () => {
    const route = req.route === undefined ? 'unmatched' : `${req.baseUrl}${String((req.route as { path?: unknown }).path)}`;
    const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e4) / 100;
    const fields = Object.fromEntries(Object.entries({
      requestId: typeof requestId === 'string' ? requestId : undefined,
      method: req.method,
      route,
      status: res.statusCode,
      durationMs,
      userId: (req as AuthenticatedRequest).auth?.userId,
      workspaceId: (req as WorkspaceRequest).workspace?.workspaceId,
    }).filter(([, value]) => value !== undefined));
    const message = `${req.method} ${route} ${res.statusCode} ${durationMs}ms`;
    if (QUIET_ROUTES.has(route)) logger.debug(message, fields);
    else logger.log(message, fields);
  });
  next();
}
