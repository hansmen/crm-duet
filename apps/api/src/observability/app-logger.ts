import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import type { Env } from '../config/env.schema.js';
import { getRequestId } from './request-context.js';
import { maskEmails, redact } from './redact.js';

export type LogFormat = 'json' | 'text';

/** `LOG_FORMAT`, or `json` in production and `text` otherwise (CRM-048 D1). */
export function resolveLogFormat(env: Pick<Env, 'NODE_ENV' | 'LOG_FORMAT'>): LogFormat {
  return env.LOG_FORMAT ?? (env.NODE_ENV === 'production' ? 'json' : 'text');
}

const LEVELS: Record<Env['LOG_LEVEL'], LogLevel[]> = {
  error: ['error', 'fatal'],
  warn: ['warn', 'error', 'fatal'],
  log: ['log', 'warn', 'error', 'fatal'],
  debug: ['debug', 'verbose', 'log', 'warn', 'error', 'fatal'],
};

/** Every level at or above the threshold. */
export function resolveLogLevels(level: Env['LOG_LEVEL']): LogLevel[] {
  return LEVELS[level];
}

/**
 * Nest's logger plus two things done for every line (CRM-048 D2, D5): the current request ID is added as `requestId`
 * (an explicit `requestId` in the line's own fields wins), and structured fields and e-mail addresses are redacted.
 * One JSON object per line in `json` mode; the same fields are appended to the line in `text` mode.
 */
export class AppLogger extends ConsoleLogger {
  protected override printMessages(
    messages: unknown[],
    context?: string,
    logLevel?: LogLevel,
    writeStreamType?: 'stdout' | 'stderr',
    errorStack?: unknown,
    params?: Record<string, unknown>,
  ): void {
    const requestId = getRequestId();
    const safeMessages = messages.map((message) => (typeof message === 'string' ? maskEmails(message) : redact(message)));
    const fields = params === undefined ? undefined : (redact(params) as Record<string, unknown>);
    const withId = requestId === undefined ? fields : { requestId, ...fields };
    const safeStack = typeof errorStack === 'string' ? maskEmails(errorStack) : errorStack;
    super.printMessages(safeMessages, context, logLevel, writeStreamType, safeStack, withId);
  }
}

export function createAppLogger(env: Pick<Env, 'NODE_ENV' | 'LOG_FORMAT' | 'LOG_LEVEL'>): AppLogger {
  return new AppLogger({
    json: resolveLogFormat(env) === 'json',
    flattenParams: true,
    logLevels: resolveLogLevels(env.LOG_LEVEL),
  });
}
