import { CreateTaskBody, ListTasksQuery, TaskView, UpdateTaskBody } from './tasks.schemas.js';

const ID = '9B1E5C2A-0D3F-4A6B-8C7D-1E2F3A4B5C6D';
const paths = (r: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  (r.error?.issues ?? []).map((i) => `${i.path.map(String).join('.')}: ${i.message}`);
const fields = (r: { error?: { issues: { path: PropertyKey[] }[] } }) => new Set(r.error?.issues.map((i) => String(i.path[0])));
const create = (body: unknown) => CreateTaskBody.safeParse({ title: 'T', ...(body as object) });
const update = (body: unknown) => UpdateTaskBody.safeParse(body);
const list = (q: unknown) => ListTasksQuery.safeParse(q);

describe('CreateTaskBody (AC1.1-AC1.3, AC1.5)', () => {
  it('AC1.1 the minimum; AC1.2 all fields (ids lower-cased, dueAt kept as given), null for every optional', () => {
    expect(CreateTaskBody.parse({ title: ' Call ' })).toEqual({ title: 'Call' });
    const full = { title: 'T', description: 'a\nb', dueAt: '2027-01-31T15:00:00+02:00', assigneeId: ID, contactId: ID, companyId: ID, dealId: ID };
    expect(CreateTaskBody.parse(full)).toEqual({ ...full, assigneeId: ID.toLowerCase(), contactId: ID.toLowerCase(), companyId: ID.toLowerCase(), dealId: ID.toLowerCase() });
    const nulls = { title: 'T', description: null, dueAt: null, assigneeId: null, contactId: null, companyId: null, dealId: null };
    expect(CreateTaskBody.parse(nulls)).toEqual(nulls);
  });

  it.each<[string, unknown, string]>([
    ['title missing', { title: undefined }, 'title'],
    ['title empty', { title: '' }, 'title'],
    ['title spaces', { title: '   ' }, 'title'],
    ['title 201 code points', { title: '😀'.repeat(201) }, 'title'],
    ['title control char', { title: 'a\u0000b' }, 'title'],
    ['title bidi', { title: 'a\u202Eb' }, 'title'],
    ['title number', { title: 5 }, 'title'],
    ['title null', { title: null }, 'title'],
    ['description 5001', { description: 'x'.repeat(5001) }, 'description'],
    ['description number', { description: 5 }, 'description'],
    ['dueAt not ISO', { dueAt: 'tomorrow' }, 'dueAt'],
    ['dueAt without offset', { dueAt: '2027-01-01T10:00:00' }, 'dueAt'],
    ['dueAt date only', { dueAt: '2027-01-01' }, 'dueAt'],
    ['dueAt year 1899', { dueAt: '1899-12-31T23:00:00Z' }, 'dueAt'],
    ['dueAt year 3000', { dueAt: '3000-01-01T00:00:00Z' }, 'dueAt'],
    ['dueAt number', { dueAt: 1_700_000_000 }, 'dueAt'],
    ['assigneeId not a UUID', { assigneeId: 'x' }, 'assigneeId'],
    ['assigneeId me', { assigneeId: 'me' }, 'assigneeId'],
    ['contactId not a UUID', { contactId: 'x' }, 'contactId'],
    ['companyId number', { companyId: 5 }, 'companyId'],
    ['dealId empty', { dealId: '' }, 'dealId'],
  ])('AC1.3 %s is a 400 that names the field', (_n, body, field) => {
    const r = create(body);
    expect(r.success).toBe(false);
    expect(fields(r)).toEqual(new Set([field]));
  });

  it('AC1.3 an empty / absent body is a 400 that names title', () => {
    for (const body of [{}, undefined]) expect(fields(CreateTaskBody.safeParse(body))).toEqual(new Set(['title']));
  });

  it('AC1.3 messages carry the field path; the year range has its own text', () => {
    expect(paths(create({ dueAt: '3000-01-01T00:00:00Z' }))).toEqual(['dueAt: must be between years 1900 and 2999']);
    expect(paths(create({ title: ' ' }))).toEqual(['title: must not be empty']);
  });

  it('AC1.5 id, workspaceId, status, completedAt, createdAt, deletedAt and projections are stripped', () => {
    const out = CreateTaskBody.parse({
      title: 'T', id: ID, workspaceId: ID, status: 'done', completedAt: '2020-01-01T00:00:00Z', createdAt: 'x', deletedAt: 'x',
      assignee: { userId: ID }, contact: { id: ID }, company: {}, deal: {},
    });
    expect(out).toEqual({ title: 'T' });
  });
});

describe('UpdateTaskBody (AC3.1, AC3.2)', () => {
  it('absent keys stay absent, null clears the optional ones, status is open|done', () => {
    expect(UpdateTaskBody.parse({ title: 'x' })).toEqual({ title: 'x' });
    const nulls = { description: null, dueAt: null, assigneeId: null, contactId: null, companyId: null, dealId: null };
    expect(UpdateTaskBody.parse(nulls)).toEqual(nulls);
    expect(UpdateTaskBody.parse({ status: 'done' })).toEqual({ status: 'done' });
    expect(UpdateTaskBody.parse({ status: 'open' })).toEqual({ status: 'open' });
  });

  it.each<[string, unknown, string]>([
    ['title null', { title: null }, 'title'],
    ['title empty', { title: '' }, 'title'],
    ['status null', { status: null }, 'status'],
    ['status other', { status: 'doing' }, 'status'],
    ['status number', { status: 1 }, 'status'],
    ['dueAt without offset', { dueAt: '2027-01-01T10:00' }, 'dueAt'],
    ['assigneeId me', { assigneeId: 'me' }, 'assigneeId'],
    ['dealId not a UUID', { dealId: 'x' }, 'dealId'],
  ])('%s is a 400 naming the field', (_n, body, field) => {
    expect(fields(update(body))).toEqual(new Set([field]));
  });

  it('an empty body, or only stripped keys (completedAt, id, workspaceId), is a 400 body: must contain at least one of ...', () => {
    for (const body of [{}, undefined, { completedAt: '2020-01-01T00:00:00Z' }, { id: ID, workspaceId: ID }]) {
      expect(paths(update(body))).toEqual(['body: must contain at least one of: title, description, dueAt, status, assigneeId, contactId, companyId, dealId']);
    }
  });

  it('AC3.2 completedAt in the body is stripped, status stays', () => {
    expect(UpdateTaskBody.parse({ status: 'done', completedAt: '2020-01-01T00:00:00Z' })).toEqual({ status: 'done' });
  });
});

describe('ListTasksQuery (AC2.2-AC2.4)', () => {
  it('defaults: limit 20, offset 0, sort dueAt asc, deleted exclude', () => {
    expect(ListTasksQuery.parse({})).toEqual({ limit: 20, offset: 0, sort: 'dueAt', order: 'asc', deleted: 'exclude' });
  });

  it('accepts every filter; ids are lower-cased; q is trimmed and empty q is no filter', () => {
    const q = ListTasksQuery.parse({
      q: ' Call ', assigneeId: ID, status: 'done', overdue: 'true', dueAfter: '2027-01-01T00:00:00Z', dueBefore: '2027-02-01T00:00:00+01:00',
      contactId: ID, companyId: ID, dealId: ID, sort: 'title', order: 'desc', deleted: 'only', limit: '100', offset: '5',
    });
    expect(q).toMatchObject({ q: 'Call', assigneeId: ID.toLowerCase(), status: 'done', overdue: 'true', contactId: ID.toLowerCase(), limit: 100, offset: 5, deleted: 'only' });
    expect(ListTasksQuery.parse({ q: '  ' }).q).toBeUndefined();
    expect(ListTasksQuery.parse({ assigneeId: 'me' }).assigneeId).toBe('me');
    expect(ListTasksQuery.parse({ assigneeId: 'none' }).assigneeId).toBe('none');
  });

  it.each<[string, unknown, string]>([
    ['limit 0', { limit: '0' }, 'limit'],
    ['limit 101', { limit: '101' }, 'limit'],
    ['offset -1', { offset: '-1' }, 'offset'],
    ['q 201 code points', { q: 'x'.repeat(201) }, 'q'],
    ['q repeated', { q: ['a', 'b'] }, 'q'],
    ['assigneeId other word', { assigneeId: 'everyone' }, 'assigneeId'],
    ['assigneeId empty', { assigneeId: '' }, 'assigneeId'],
    ['assigneeId repeated', { assigneeId: ['me', 'none'] }, 'assigneeId'],
    ['status other', { status: 'doing' }, 'status'],
    ['overdue false', { overdue: 'false' }, 'overdue'],
    ['overdue 1', { overdue: '1' }, 'overdue'],
    ['dueAfter without offset', { dueAfter: '2027-01-01T00:00:00' }, 'dueAfter'],
    ['dueBefore date only', { dueBefore: '2027-01-01' }, 'dueBefore'],
    ['dueAfter after dueBefore', { dueAfter: '2027-02-01T00:00:00Z', dueBefore: '2027-01-01T00:00:00Z' }, 'dueAfter'],
    ['contactId not a UUID', { contactId: 'x' }, 'contactId'],
    ['companyId empty', { companyId: '' }, 'companyId'],
    ['dealId me', { dealId: 'me' }, 'dealId'],
    ['sort unknown', { sort: 'priority' }, 'sort'],
    ['order unknown', { order: 'up' }, 'order'],
    ['deleted include', { deleted: 'include' }, 'deleted'],
  ])('%s is a 400 naming the field', (_n, q, field) => {
    expect(fields(list(q))).toEqual(new Set([field]));
  });

  it('dueAfter = dueBefore is allowed (an empty window); instants are compared as dates, not as strings', () => {
    expect(list({ dueAfter: '2027-01-01T00:00:00Z', dueBefore: '2027-01-01T00:00:00Z' }).success).toBe(true);
    // 10:00+05:00 = 05:00Z is BEFORE 08:00Z although the string is "greater"
    expect(list({ dueAfter: '2027-01-01T10:00:00+05:00', dueBefore: '2027-01-01T08:00:00Z' }).success).toBe(true);
    expect(list({ dueAfter: '2027-01-01T09:00:00Z', dueBefore: '2027-01-01T10:00:00+05:00' }).success).toBe(false);
  });
});

describe('TaskView', () => {
  it('accepts the full shape and one with every optional null', () => {
    const base = {
      id: ID.toLowerCase(), title: 'T', description: null, status: 'open', completedAt: null, dueAt: null, assigneeId: null, assignee: null,
      contactId: null, contact: null, companyId: null, company: null, dealId: null, deal: null,
      createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z', deletedAt: null,
    };
    expect(TaskView.safeParse(base).success).toBe(true);
    expect(TaskView.safeParse({ ...base, status: 'doing' }).success).toBe(false);
  });
});
