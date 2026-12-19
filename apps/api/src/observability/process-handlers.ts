import type { LoggerService } from '@nestjs/common';
import { describeForLog } from '../common/all-exceptions.filter.js';

export interface FatalHandlerDeps {
  logger: Pick<LoggerService, 'fatal'>;
  /** Closes the application (drains HTTP, Prisma, BullMQ, Redis). */
  close: () => Promise<void>;
  exit: (code: number) => void;
  /** The orchestrator restarts the process anyway: shutdown is not awaited longer than this. */
  closeTimeoutMs?: number;
}

/**
 * What to do with an error nobody handled (CRM-048 D6): log it once at `fatal` (class and codes only for a Prisma
 * error, CRM-030), close the application gracefully, then exit with 1 so the orchestrator restarts the process.
 * A second error while shutting down only exits.
 */
export function createFatalHandler(deps: FatalHandlerDeps): (kind: 'unhandledRejection' | 'uncaughtException', reason: unknown) => Promise<void> {
  let shuttingDown = false;
  return async (kind, reason) => {
    if (shuttingDown) {
      deps.exit(1);
      return;
    }
    shuttingDown = true;
    deps.logger.fatal?.(`${kind}: ${describeForLog(reason)}`, 'Process');
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        deps.close(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, deps.closeTimeoutMs ?? 10_000);
        }),
      ]);
    } catch {
      // closing failed: exit anyway
    } finally {
      clearTimeout(timer);
    }
    deps.exit(1);
  };
}

export function installProcessHandlers(proc: Pick<NodeJS.Process, 'on'>, deps: FatalHandlerDeps): void {
  const handle = createFatalHandler(deps);
  proc.on('unhandledRejection', (reason) => void handle('unhandledRejection', reason));
  proc.on('uncaughtException', (error) => void handle('uncaughtException', error));
}
