import { PaginationQuery } from './pagination.js';

describe('PaginationQuery (ADR 0005)', () => {
  it('AC1.1 defaults: limit 20, offset 0', () => {
    expect(PaginationQuery.parse({})).toEqual({ limit: 20, offset: 0 });
  });

  it('coerces numeric strings from the query string', () => {
    expect(PaginationQuery.parse({ limit: '2', offset: '1' })).toEqual({ limit: 2, offset: 1 });
    expect(PaginationQuery.parse({ limit: '100', offset: '1000000' })).toEqual({ limit: 100, offset: 1_000_000 });
  });

  it.each(['0', '101', '-1', '1.5', 'abc', ['1', '2'], 'NaN', 'Infinity'])('AC1.3 rejects limit=%j', (limit) => {
    expect(PaginationQuery.safeParse({ limit }).success).toBe(false);
  });

  it.each(['-1', '1000001', 'abc', '0.5', ['1', '2']])('AC1.3 rejects offset=%j', (offset) => {
    expect(PaginationQuery.safeParse({ offset }).success).toBe(false);
  });

  it('AC1.3 strips unknown keys', () => {
    expect(PaginationQuery.parse({ workspaceId: 'x', role: 'owner', page: '3', limit: '5' })).toEqual({ limit: 5, offset: 0 });
  });

  it('an empty offset is 0 and an empty limit is rejected', () => {
    expect(PaginationQuery.parse({ offset: '' }).offset).toBe(0);
    expect(PaginationQuery.safeParse({ limit: '' }).success).toBe(false);
  });
});
