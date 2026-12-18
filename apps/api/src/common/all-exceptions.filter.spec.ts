import { HttpException, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { AllExceptionsFilter, describeForLog } from './all-exceptions.filter.js';

function run(exception: unknown) {
  const json = vi.fn();
  const res = { status: vi.fn().mockReturnValue({ json }) };
  const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ url: '/x' }) }) };
  new AllExceptionsFilter().catch(exception, host as never);
  return { status: res.status.mock.calls[0]![0] as number, body: json.mock.calls[0]![0] as Record<string, unknown> };
}

describe('AllExceptionsFilter logging (CRM-030)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('AC1 logs only name and codes of a Prisma error, never message, stack, args or values', () => {
    const err = new Prisma.PrismaClientKnownRequestError('Invalid insert of secret@example.com hash=abc', {
      code: 'P2010',
      clientVersion: 'x',
      meta: { code: '23505', args: ['secret@example.com'], driverAdapterError: { cause: { originalCode: '23505', detail: 'secret@example.com' } } },
    });
    const text = describeForLog(err);
    expect(text).toBe('Prisma error: PrismaClientKnownRequestError code=P2010 meta.code=23505 originalCode=23505');
    expect(text).not.toMatch(/secret|hash|at /);
  });

  it('AC1 drops codes that do not look like codes', () => {
    const err = new Prisma.PrismaClientKnownRequestError('m', { code: 'P2002', clientVersion: 'x', meta: { code: 'secret@example.com' } });
    expect(describeForLog(err)).toBe('Prisma error: PrismaClientKnownRequestError code=P2002');
  });

  it('AC1 handles other Prisma classes without code', () => {
    expect(describeForLog(new Prisma.PrismaClientValidationError('where: { email: "a@b.c" }', { clientVersion: 'x' }))).toBe(
      'Prisma error: PrismaClientValidationError',
    );
  });

  it('AC2 keeps the stack of a non-Prisma error', () => {
    const err = new Error('boom');
    expect(describeForLog(err)).toBe(err.stack);
    expect(describeForLog('plain')).toBe('plain');
  });

  it('AC3 answers a generic 500 and logs the short line', () => {
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const err = new Prisma.PrismaClientKnownRequestError('leak a@b.c', { code: 'P2002', clientVersion: 'x' });
    const { status, body } = run(err);
    expect(status).toBe(500);
    expect(body['message']).toBe('Internal server error');
    expect(spy).toHaveBeenCalledWith('Prisma error: PrismaClientKnownRequestError code=P2002');
  });

  it('does not log HttpExceptions', () => {
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(run(new HttpException('Too many requests', 429)).status).toBe(429);
    expect(spy).not.toHaveBeenCalled();
  });
});
