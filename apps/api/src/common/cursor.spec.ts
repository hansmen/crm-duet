import { randomUUID } from 'node:crypto';
import { CursorQuery, cursorPageOf, decodeCursor, encodeCursor, sliceCursorPage } from './cursor.js';
import { z } from 'zod';

const enc = (o: unknown) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const ID = randomUUID();
const T = '2026-12-17T10:00:00.123Z';
const good = { v: 1, t: T, i: ID };

describe('cursor (ADR 0010)', () => {
  it('round trip keeps the millisecond and the id; the id is lower-cased', () => {
    const c = encodeCursor({ createdAt: new Date(T), id: ID });
    expect(decodeCursor(c)).toEqual({ t: new Date(T), i: ID });
    expect(decodeCursor(enc({ ...good, i: ID.toUpperCase() }))?.i).toBe(ID);
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual(good);
  });

  it.each<[string, string]>([
    ['not base64url', 'a+b/c=='],
    ['empty', ''],
    ['padding', `${enc(good)}=`],
    ['not canonical base64', `${enc(good).slice(0, -1)}${enc(good).endsWith('Q') ? 'R' : 'Q'}`],
    ['not JSON', enc('not json')],
    ['JSON null', enc('null')],
    ['JSON array', enc([1, T, ID])],
    ['JSON string', enc('"x"')],
    ['missing key', enc({ v: 1, t: T })],
    ['extra key', enc({ ...good, x: 1 })],
    ['v is not 1', enc({ ...good, v: 2 })],
    ['v is a string', enc({ ...good, v: '1' })],
    ['t is not a string', enc({ ...good, t: 5 })],
    ['t without milliseconds', enc({ ...good, t: '2026-12-17T10:00:00Z' })],
    ['t with an offset', enc({ ...good, t: '2026-12-17T10:00:00.123+02:00' })],
    ['t is not a date', enc({ ...good, t: '2026-13-45T10:00:00.123Z' })],
    ['t out of range', enc({ ...good, t: '0001-01-01T00:00:00.000Z' })],
    ['i is not a uuid', enc({ ...good, i: 'abc' })],
    ['i is a number', enc({ ...good, i: 7 })],
    ['longer than 200 characters', 'A'.repeat(201)],
  ])('rejects: %s', (_n, raw) => {
    expect(decodeCursor(raw)).toBeNull();
  });
});

describe('CursorQuery', () => {
  it('defaults: limit 20, no cursor; offset is stripped', () => {
    expect(CursorQuery.parse({ offset: '5' })).toEqual({ limit: 20 });
  });

  it('decodes the cursor', () => {
    expect(CursorQuery.parse({ limit: '5', cursor: encodeCursor({ createdAt: new Date(T), id: ID }) })).toEqual({
      limit: 5,
      cursor: { t: new Date(T), i: ID },
    });
  });

  it.each(['0', '101', '-1', '1.5', 'abc', ['1', '2']])('rejects limit=%j', (limit) => {
    expect(CursorQuery.safeParse({ limit }).success).toBe(false);
  });

  it.each(['garbage', 'A'.repeat(201), ['a', 'b'], 5])('rejects cursor=%j with "Invalid cursor" on the cursor field', (cursor) => {
    const r = CursorQuery.safeParse({ cursor });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0]).toMatchObject({ path: ['cursor'], message: 'Invalid cursor' });
    }
  });
});

describe('sliceCursorPage', () => {
  const row = (ms: number, id = randomUUID()) => ({ createdAt: new Date(ms), id });

  it('limit + 1 rows: page of limit, nextCursor of the last row of the page', () => {
    const rows = [row(3), row(2), row(1)];
    const r = sliceCursorPage(rows, 2);
    expect(r.rows).toEqual(rows.slice(0, 2));
    expect(decodeCursor(r.nextCursor!)).toEqual({ t: rows[1]!.createdAt, i: rows[1]!.id });
  });

  it('limit rows or fewer: the last page, nextCursor null', () => {
    const rows = [row(2), row(1)];
    expect(sliceCursorPage(rows, 2)).toEqual({ rows, nextCursor: null });
    expect(sliceCursorPage([], 2)).toEqual({ rows: [], nextCursor: null });
  });

  it('a tie on created_at is told apart by the id in the cursor', () => {
    const a = row(5, '00000000-0000-4000-8000-000000000002');
    const b = row(5, '00000000-0000-4000-8000-000000000001');
    const r = sliceCursorPage([a, b], 1);
    expect(decodeCursor(r.nextCursor!)).toEqual({ t: a.createdAt, i: a.id });
  });
});

describe('cursorPageOf', () => {
  it('is { items, nextCursor, limit }', () => {
    const S = cursorPageOf(z.object({ id: z.string() }));
    expect(S.parse({ items: [{ id: 'x' }], nextCursor: null, limit: 20 })).toEqual({ items: [{ id: 'x' }], nextCursor: null, limit: 20 });
    expect(S.safeParse({ items: [], limit: 20 }).success).toBe(false);
  });
});
