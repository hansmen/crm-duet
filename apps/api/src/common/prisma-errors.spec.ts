import { Prisma } from '../generated/prisma/client.js';
import { isForeignKeyViolation, isIdempotencyLeaseLost, isUniqueViolation } from './prisma-errors.js';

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

describe('isForeignKeyViolation (CRM-038 AC7.1)', () => {
  const FK = 'tasks_assignee_fkey';
  const fk = (code: string, constraint: unknown, originalCode = '23503') =>
    known(code, { driverAdapterError: { cause: { originalCode, kind: 'ForeignKeyConstraintViolation', constraint: { index: constraint } } } });

  it('is true for P2003 (and a raw P2010 with SQLSTATE 23503) raised by the named constraint', () => {
    expect(isForeignKeyViolation(fk('P2003', FK), FK)).toBe(true);
    expect(isForeignKeyViolation(fk('P2010', FK), FK)).toBe(true);
  });

  it('is false for another constraint, another code, or a P2010 that is not a 23503', () => {
    expect(isForeignKeyViolation(fk('P2003', 'other_fkey'), FK)).toBe(false);
    expect(isForeignKeyViolation(fk('P2002', FK), FK)).toBe(false);
    expect(isForeignKeyViolation(fk('P2010', FK, '23505'), FK)).toBe(false);
  });

  it('is false without meta / driverAdapterError and for non-Prisma errors', () => {
    expect(isForeignKeyViolation(known('P2003'), FK)).toBe(false);
    expect(isForeignKeyViolation(known('P2003', { field_name: FK }), FK)).toBe(false);
    expect(isForeignKeyViolation(known('P2003', { driverAdapterError: {} }), FK)).toBe(false);
    expect(isForeignKeyViolation(new Error('x'), FK)).toBe(false);
    expect(isForeignKeyViolation({ code: 'P2003' }, FK)).toBe(false);
    expect(isForeignKeyViolation(undefined, FK)).toBe(false);
  });
});

describe('isIdempotencyLeaseLost (CRM-046)', () => {
  const raw = (originalCode: string) => known('P2010', { driverAdapterError: { cause: { originalCode } } });
  it('is true only for a database error with SQLSTATE CR409', () => {
    expect(isIdempotencyLeaseLost(raw('CR409'))).toBe(true);
    expect(isIdempotencyLeaseLost(raw('23505'))).toBe(false);
    expect(isIdempotencyLeaseLost(known('P2010'))).toBe(false);
    expect(isIdempotencyLeaseLost(new Error('CR409'))).toBe(false);
    expect(isIdempotencyLeaseLost(null)).toBe(false);
  });
});
