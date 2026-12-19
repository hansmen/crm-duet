import { Prisma } from '../generated/prisma/client.js';
import { createFatalHandler, installProcessHandlers } from './process-handlers.js';
import { createAppLogger } from './app-logger.js';

describe('process handlers (CRM-048 AC12)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs a fatal JSON line, closes the application, then exits with 1 (in that order)', async () => {
    const lines: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => (lines.push(String(chunk)), true));
    const order: string[] = [];
    const logger = createAppLogger({ NODE_ENV: 'production', LOG_FORMAT: 'json', LOG_LEVEL: 'log' });
    const handle = createFatalHandler({
      logger,
      close: () => {
        order.push(`close after ${lines.length} line`);
        return Promise.resolve();
      },
      exit: (code) => order.push(`exit ${code}`),
    });
    await handle('unhandledRejection', new Error('boom'));
    expect(order).toEqual(['close after 1 line', 'exit 1']);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'fatal', context: 'Process' });
    expect((JSON.parse(lines[0]!) as { message: string }).message).toMatch(/^unhandledRejection: Error: boom/);
  });

  it('logs only the class and codes of a Prisma error (CRM-030)', async () => {
    const fatal = vi.fn();
    const err = new Prisma.PrismaClientKnownRequestError('leak a@b.c', { code: 'P2002', clientVersion: 'x' });
    await createFatalHandler({ logger: { fatal }, close: () => Promise.resolve(), exit: () => undefined })('uncaughtException', err);
    expect(fatal).toHaveBeenCalledWith('uncaughtException: Prisma error: PrismaClientKnownRequestError code=P2002', 'Process');
  });

  it('exits even if closing fails or hangs, and exits at once on a second error', async () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const logger = { fatal: vi.fn() };
    const hang = createFatalHandler({ logger, close: () => new Promise(() => undefined), exit, closeTimeoutMs: 50 });
    const first = hang('uncaughtException', new Error('a'));
    await hang('unhandledRejection', new Error('b')); // second: exits at once
    expect(exit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    await first;
    expect(exit).toHaveBeenCalledTimes(2);
    expect(logger.fatal).toHaveBeenCalledTimes(1);

    const failing = createFatalHandler({ logger, close: () => Promise.reject(new Error('x')), exit });
    await failing('uncaughtException', new Error('c'));
    expect(exit).toHaveBeenLastCalledWith(1);
    vi.useRealTimers();
  });

  it('installs both listeners', () => {
    const on = vi.fn();
    installProcessHandlers({ on } as never, { logger: { fatal: vi.fn() }, close: () => Promise.resolve(), exit: () => undefined });
    expect(on.mock.calls.map((c) => c[0])).toEqual(['unhandledRejection', 'uncaughtException']);
  });
});
