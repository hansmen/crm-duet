import { Prisma } from '../generated/prisma/client.js';
import { isUniqueViolation } from './prisma-errors.js';

const INDEX = 'contacts_workspace_id_email_active_key';
const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test', meta });
const p2002 = (index: unknown) =>
  known('P2002', { driverAdapterError: { cause: { originalCode: '23505', constraint: { index } } } });

describe('isUniqueViolation', () => {
  it('is true for P2002 raised by the named index', () => {
    expect(isUniqueViolation(p2002(INDEX), INDEX)).toBe(true);
  });

  it('is true for P2010 (raw statement) raised by the named index, false for another index (CRM-037 P13)', () => {
    const p2010 = (index: unknown) =>
      known('P2010', { driverAdapterError: { cause: { originalCode: '23505', constraint: { index } } } });
    expect(isUniqueViolation(p2010(INDEX), INDEX)).toBe(true);
    expect(isUniqueViolation(p2010('other_key'), INDEX)).toBe(false);
    expect(isUniqueViolation(known('P2010', { code: '42P01' }), INDEX)).toBe(false);
    expect(isUniqueViolation(known('P2010'), INDEX)).toBe(false);
  });

  it('is false for P2002 raised by another index', () => {
    expect(isUniqueViolation(p2002('other_key'), INDEX)).toBe(false);
  });

  it('is false for other Prisma codes, even with the same index in meta', () => {
    expect(isUniqueViolation(known('P2003', { driverAdapterError: { cause: { constraint: { index: INDEX } } } }), INDEX)).toBe(false);
  });

  it('is false when meta has no driverAdapterError (or no meta at all)', () => {
    expect(isUniqueViolation(known('P2002', { target: ['email'] }), INDEX)).toBe(false);
    expect(isUniqueViolation(known('P2002'), INDEX)).toBe(false);
    expect(isUniqueViolation(known('P2002', { driverAdapterError: {} }), INDEX)).toBe(false);
  });

  it('is false for non-Prisma errors and non-errors', () => {
    expect(isUniqueViolation(new Error('x'), INDEX)).toBe(false);
    expect(isUniqueViolation({ code: 'P2002' }, INDEX)).toBe(false);
    expect(isUniqueViolation(null, INDEX)).toBe(false);
    expect(isUniqueViolation(undefined, INDEX)).toBe(false);
  });
});
