import { CreateDealBody, DealView, ListDealsQuery, MAX_AMOUNT_MINOR, MoveDealBody, RestoreDealBody, UpdateDealBody } from './deals.schemas.js';

const STAGE = '9B1E5C2A-0D3F-4A6B-8C7D-1E2F3A4B5C6D';
const paths = (r: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  (r.error?.issues ?? []).map((i) => `${i.path.map(String).join('.')}: ${i.message}`);
const fields = (r: { error?: { issues: { path: PropertyKey[] }[] } }) => new Set(r.error?.issues.map((i) => String(i.path[0])));
const create = (body: unknown) => CreateDealBody.safeParse({ title: 'T', stageId: STAGE, ...(body as object) });
const update = (body: unknown) => UpdateDealBody.safeParse(body);

describe('CreateDealBody (AC1.1-AC1.3, AC1.5)', () => {
  it('AC1.1 the minimum; stageId is lower-cased; optionals stay undefined', () => {
    expect(CreateDealBody.parse({ title: ' ACME ', stageId: STAGE })).toEqual({ title: 'ACME', stageId: STAGE.toLowerCase() });
  });

  it('AC1.2 all fields, the largest amount, and null for every optional', () => {
    const full = { title: 'T', stageId: STAGE.toLowerCase(), amountMinor: MAX_AMOUNT_MINOR, currency: 'USD', contactId: STAGE.toLowerCase(), companyId: null, expectedCloseDate: '2027-01-31', notes: 'a\nb' };
    expect(CreateDealBody.parse(full)).toEqual(full);
    expect(CreateDealBody.parse({ title: 'T', stageId: STAGE, amountMinor: 0, currency: 'JPY' }).amountMinor).toBe(0);
    const nulls = { title: 'T', stageId: STAGE.toLowerCase(), amountMinor: null, currency: null, contactId: null, companyId: null, expectedCloseDate: null, notes: null };
    expect(CreateDealBody.parse(nulls)).toEqual(nulls);
  });

  it.each<[string, unknown, string]>([
    ['title missing', { title: undefined }, 'title'],
    ['title empty', { title: '' }, 'title'],
    ['title spaces', { title: '  ' }, 'title'],
    ['title 201 code points', { title: '😀'.repeat(201) }, 'title'],
    ['title control char', { title: 'a\u0000b' }, 'title'],
    ['title bidi', { title: 'a\u202Eb' }, 'title'],
    ['title number', { title: 5 }, 'title'],
    ['stageId missing', { stageId: undefined }, 'stageId'],
    ['stageId not a UUID', { stageId: 'x' }, 'stageId'],
    ['stageId null', { stageId: null }, 'stageId'],
    ['amount -1', { amountMinor: -1, currency: 'USD' }, 'amountMinor'],
    ['amount 1.5', { amountMinor: 1.5, currency: 'USD' }, 'amountMinor'],
    ['amount "100"', { amountMinor: '100', currency: 'USD' }, 'amountMinor'],
    ['amount 1e15', { amountMinor: 1e15, currency: 'USD' }, 'amountMinor'],
    ['amount true', { amountMinor: true, currency: 'USD' }, 'amountMinor'],
    ['amount unsafe integer', { amountMinor: 2 ** 60, currency: 'USD' }, 'amountMinor'],
    ['currency usd', { amountMinor: 1, currency: 'usd' }, 'currency'],
    ['currency US', { amountMinor: 1, currency: 'US' }, 'currency'],
    ['currency ABC', { amountMinor: 1, currency: 'ABC' }, 'currency'],
    ['currency 123', { amountMinor: 1, currency: 123 }, 'currency'],
    ['amount only', { amountMinor: 1 }, 'currency'],
    ['currency only', { currency: 'USD' }, 'currency'],
    ['amount null, currency set', { amountMinor: null, currency: 'USD' }, 'currency'],
    ['date 2026-02-30', { expectedCloseDate: '2026-02-30' }, 'expectedCloseDate'],
    ['date 2026-1-5', { expectedCloseDate: '2026-1-5' }, 'expectedCloseDate'],
    ['date datetime', { expectedCloseDate: '2026-01-05T00:00:00Z' }, 'expectedCloseDate'],
    ['date 1899', { expectedCloseDate: '1899-12-31' }, 'expectedCloseDate'],
    ['date 3000', { expectedCloseDate: '3000-01-01' }, 'expectedCloseDate'],
    ['notes 5001', { notes: 'я'.repeat(5001) }, 'notes'],
    ['contactId not a UUID', { contactId: 'x' }, 'contactId'],
    ['companyId not a UUID', { companyId: 5 }, 'companyId'],
  ])('AC1.3 %s is rejected with the path starting at the field', (_n, body, field) => {
    const r = create(body);
    expect(r.success).toBe(false);
    expect([...fields(r)], paths(r).join('|')).toContain(field);
    expect(paths(r)[0]).toMatch(new RegExp(`^${field}`));
  });

  it('AC1.3 the boundaries pass: 200 code points, 5000 code points, 1900-01-01 and 2999-12-31, leap day', () => {
    expect(create({ title: 'я'.repeat(200) }).success).toBe(true);
    expect(create({ notes: 'я'.repeat(5000) }).success).toBe(true);
    for (const expectedCloseDate of ['1900-01-01', '2999-12-31', '2028-02-29']) expect(create({ expectedCloseDate }).success).toBe(true);
    expect(create({ expectedCloseDate: '2027-02-29' }).success).toBe(false);
  });

  it('AC1.3 an absent or empty body is an error that names title', () => {
    for (const body of [undefined, {}]) expect(fields(CreateDealBody.safeParse(body))).toContain('title');
  });

  it('AC1.5 server-owned keys are stripped', () => {
    const parsed = CreateDealBody.parse({
      title: 'T', stageId: STAGE, id: 'x', workspaceId: 'x', pipelineId: 'x', status: 'won', stage: {}, createdAt: 'x', deletedAt: 'x', extra: 1,
    });
    expect(Object.keys(parsed).sort()).toEqual(['stageId', 'title']);
  });
});

describe('UpdateDealBody (AC3.1-AC3.3)', () => {
  it('AC3.1 a present key is kept, an absent one stays absent, null clears; title cannot be null', () => {
    expect(update({ title: ' X ' }).data).toEqual({ title: 'X' });
    expect(update({ notes: null, contactId: null, companyId: null, expectedCloseDate: null }).success).toBe(true);
    expect(fields(update({ title: null }))).toContain('title');
  });

  it('AC3.1 an empty body, only unknown keys, or null are 400 "body: must contain at least one of: ..."', () => {
    for (const body of [{}, undefined, { unknown: 1 }, { id: 'x', status: 'won' }]) {
      expect(paths(update(body))).toEqual([expect.stringMatching(/^body: must contain at least one of: title, amountMinor, currency, contactId, companyId, expectedCloseDate, notes$/)]);
    }
  });

  it('AC3.2 amountMinor and currency only together; both null clears; both undefined is fine', () => {
    for (const body of [{ amountMinor: 5 }, { currency: 'USD' }, { amountMinor: null }, { currency: null }, { amountMinor: 5, currency: null }, { amountMinor: null, currency: 'USD' }]) {
      const r = update(body);
      expect(r.success, JSON.stringify(body)).toBe(false);
      expect(paths(r)).toContain('currency: amountMinor and currency must be set together');
    }
    expect(update({ amountMinor: null, currency: null }).data).toEqual({ amountMinor: null, currency: null });
    expect(update({ amountMinor: 5, currency: 'EUR' }).data).toEqual({ amountMinor: 5, currency: 'EUR' });
    expect(update({ title: 'x' }).success).toBe(true);
  });

  it('AC3.3 stageId in any form is "stageId: use POST /deals/{dealId}/move" and nothing else; pipelineId and status are stripped', () => {
    for (const body of [{ stageId: STAGE }, { stageId: null }, { stageId: 5 }, { title: 'x', stageId: STAGE }]) {
      expect(paths(update(body))).toEqual(['stageId: use POST /deals/{dealId}/move']);
    }
    expect(update({ title: 'x', pipelineId: 'p', status: 'won', id: 'i' }).data).toEqual({ title: 'x' });
  });
});

describe('MoveDealBody and RestoreDealBody (AC4.3, D10)', () => {
  it('move needs a UUID stageId; an empty body names stageId', () => {
    expect(MoveDealBody.parse({ stageId: STAGE })).toEqual({ stageId: STAGE.toLowerCase() });
    for (const body of [undefined, {}, { stageId: 'x' }, { stageId: null }]) expect(fields(MoveDealBody.safeParse(body))).toContain('stageId');
  });

  it('restore: the body and stageId are optional; a present stageId must be a UUID', () => {
    expect(RestoreDealBody.parse(undefined)).toEqual({});
    expect(RestoreDealBody.parse({})).toEqual({});
    expect(RestoreDealBody.parse({ stageId: STAGE })).toEqual({ stageId: STAGE.toLowerCase() });
    expect(RestoreDealBody.safeParse({ stageId: 'x' }).success).toBe(false);
    expect(RestoreDealBody.safeParse({ stageId: null }).success).toBe(false);
  });
});

describe('ListDealsQuery (AC2.2-AC2.4)', () => {
  it('defaults: limit 20, offset 0, createdAt desc, active only; q "" means no filter', () => {
    expect(ListDealsQuery.parse({})).toEqual({ limit: 20, offset: 0, sort: 'createdAt', order: 'desc', deleted: 'exclude' });
    expect(ListDealsQuery.parse({ q: '  ' }).q).toBeUndefined();
  });

  it('filters are parsed; ids are lower-cased', () => {
    const q = ListDealsQuery.parse({ q: ' abc ', pipelineId: STAGE, stageId: STAGE, status: 'won', contactId: STAGE, companyId: STAGE, sort: 'amountMinor', order: 'asc', deleted: 'only', limit: '5', offset: '10' });
    expect(q).toMatchObject({ q: 'abc', pipelineId: STAGE.toLowerCase(), status: 'won', sort: 'amountMinor', order: 'asc', deleted: 'only', limit: 5, offset: 10 });
  });

  it.each<[string, unknown]>([
    ['limit 0', { limit: '0' }], ['limit 101', { limit: '101' }], ['offset -1', { offset: '-1' }], ['limit not a number', { limit: 'x' }],
    ['q 201 code points', { q: 'a'.repeat(201) }], ['q repeated', { q: ['a', 'b'] }], ['q control char', { q: 'a\u0000' }],
    ['status other', { status: 'closed' }], ['pipelineId not a UUID', { pipelineId: 'x' }], ['stageId empty', { stageId: '' }],
    ['contactId not a UUID', { contactId: 'x' }], ['companyId repeated', { companyId: [STAGE, STAGE] }],
    ['sort other', { sort: 'notes' }], ['sort status', { sort: 'status' }], ['order other', { order: 'up' }], ['deleted other', { deleted: 'maybe' }],
  ])('%s is rejected', (_n, q) => {
    expect(ListDealsQuery.safeParse(q).success).toBe(false);
  });
});

describe('DealView', () => {
  it('describes a full view; the amount is an integer number or null', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const view = {
      id, title: 'T', pipelineId: id, pipeline: { id, name: 'P' }, stageId: id, stage: { id, name: 'S', type: 'open' }, status: 'open',
      amountMinor: MAX_AMOUNT_MINOR, currency: 'USD', contactId: null, contact: null, companyId: null, company: null,
      expectedCloseDate: '2027-01-31', notes: null, createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z', deletedAt: null,
    };
    expect(DealView.safeParse(view).success).toBe(true);
    expect(DealView.safeParse({ ...view, amountMinor: '5' }).success).toBe(false);
    expect(DealView.safeParse({ ...view, status: 'closed' }).success).toBe(false);
  });
});
