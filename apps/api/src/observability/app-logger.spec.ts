import { Logger } from '@nestjs/common';
import { AppLogger, createAppLogger, resolveLogFormat, resolveLogLevels } from './app-logger.js';
import { runWithRequestId } from './request-context.js';

function capture() {
  const lines: string[] = [];
  const write = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(write);
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(write);
  return { lines, restore: () => (out.mockRestore(), err.mockRestore()) };
}

describe('AppLogger (CRM-048)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('AC1 json: every line is one JSON object with level, timestamp, context and message', () => {
    const c = capture();
    const logger = createAppLogger({ NODE_ENV: 'development', LOG_FORMAT: 'json', LOG_LEVEL: 'debug' });
    logger.log('hello', 'Ctx');
    logger.warn('careful', 'Ctx');
    logger.error('bad', undefined, 'Ctx');
    logger.fatal('dead', 'Ctx');
    logger.debug('detail', 'Ctx');
    c.restore();
    expect(c.lines).toHaveLength(5);
    const parsed = c.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const p of parsed) expect(p).toMatchObject({ context: 'Ctx', level: expect.any(String), timestamp: expect.any(Number), message: expect.any(String) });
    expect(parsed.map((p) => p['level'])).toEqual(['log', 'warn', 'error', 'fatal', 'debug']);
  });

  it('AC2 the default format is json in production and text otherwise; LOG_FORMAT wins', () => {
    expect(resolveLogFormat({ NODE_ENV: 'production', LOG_FORMAT: undefined })).toBe('json');
    expect(resolveLogFormat({ NODE_ENV: 'development', LOG_FORMAT: undefined })).toBe('text');
    expect(resolveLogFormat({ NODE_ENV: 'test', LOG_FORMAT: undefined })).toBe('text');
    expect(resolveLogFormat({ NODE_ENV: 'production', LOG_FORMAT: 'text' })).toBe('text');
    expect(resolveLogFormat({ NODE_ENV: 'development', LOG_FORMAT: 'json' })).toBe('json');
  });

  it('AC2 LOG_LEVEL filters lower levels', () => {
    expect(resolveLogLevels('error')).toEqual(['error', 'fatal']);
    expect(resolveLogLevels('warn')).toEqual(['warn', 'error', 'fatal']);
    expect(resolveLogLevels('log')).not.toContain('debug');
    expect(resolveLogLevels('debug')).toContain('verbose');
    const c = capture();
    const logger = createAppLogger({ NODE_ENV: 'production', LOG_FORMAT: undefined, LOG_LEVEL: 'warn' });
    logger.log('hidden');
    logger.debug('hidden');
    logger.warn('shown');
    c.restore();
    expect(c.lines.map((l) => (JSON.parse(l) as { message: string }).message)).toEqual(['shown']);
  });

  it('adds the current request ID; an explicit requestId in the fields wins; none outside a request', () => {
    const c = capture();
    const logger = createAppLogger({ NODE_ENV: 'production', LOG_FORMAT: 'json', LOG_LEVEL: 'log' });
    logger.log('outside');
    runWithRequestId('req-1', () => {
      logger.log('inside');
      logger.log('explicit', { requestId: 'job:email:7', jobId: '7' });
    });
    c.restore();
    const [outside, inside, explicit] = c.lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(outside).not.toHaveProperty('requestId');
    expect(inside).toMatchObject({ requestId: 'req-1' });
    expect(explicit).toMatchObject({ requestId: 'job:email:7', jobId: '7' });
  });

  it('redacts structured fields and masks e-mail addresses in messages (text mode too)', () => {
    const c = capture();
    const json = createAppLogger({ NODE_ENV: 'production', LOG_FORMAT: 'json', LOG_LEVEL: 'log' });
    json.log('login failed for alice@acme.test', { password: 'hunter2', token: 'abc', who: { email: 'bob@acme.test' } });
    const text = new AppLogger({ json: false, colors: false });
    text.warn('reset for carol@acme.test', { authorization: 'Bearer zzz' });
    c.restore();
    const all = c.lines.join('\n');
    expect(all).not.toMatch(/hunter2|abc|zzz|alice@|bob@|carol@/);
    expect(all).toContain('a***@acme.test');
    expect(all).toContain('[REDACTED]');
  });

  it('works through Nest Logger instances once installed with useLogger-style override', () => {
    const c = capture();
    Logger.overrideLogger(createAppLogger({ NODE_ENV: 'production', LOG_FORMAT: 'json', LOG_LEVEL: 'log' }));
    runWithRequestId('req-9', () => new Logger('Svc').log('via Logger'));
    Logger.overrideLogger(new AppLogger());
    c.restore();
    expect(JSON.parse(c.lines[0]!)).toMatchObject({ context: 'Svc', message: 'via Logger', requestId: 'req-9' });
  });
});
