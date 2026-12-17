import { randomUUID } from 'node:crypto';
import { encodeCursor } from '../common/cursor.js';
import { ActivityFeed, ActivityView, CreateNoteBody, ListActivitiesQuery, UpdateNoteBody } from './activities.schemas.js';

const ID = randomUUID();
const paths = (r: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  (r.error?.issues ?? []).map((i) => `${i.path.map(String).join('.')}: ${i.message}`);
const fields = (r: { error?: { issues: { path: PropertyKey[] }[] } }) => new Set(r.error?.issues.map((i) => String(i.path[0])));
const create = (body: unknown) => CreateNoteBody.safeParse({ dealId: ID, ...(body as object) });
const list = (q: unknown) => ListActivitiesQuery.safeParse(q);

describe('CreateNoteBody (AC1.1-AC1.3, AC1.5)', () => {
  it('AC1.1 the body is trimmed; AC1.2 any combination of 1-3 targets, ids lower-cased', () => {
    expect(CreateNoteBody.parse({ body: ' Hi ', dealId: ID })).toEqual({ body: 'Hi', dealId: ID });
    const all = { body: 'a\nb\tc', contactId: ID.toUpperCase(), companyId: ID, dealId: ID };
    expect(CreateNoteBody.parse(all)).toEqual({ ...all, contactId: ID });
    expect(CreateNoteBody.safeParse({ body: 'x', contactId: ID }).success).toBe(true);
    expect(CreateNoteBody.safeParse({ body: 'x', companyId: ID }).success).toBe(true);
  });

  it('AC1.2 no target at all is a 400 "body: must contain at least one of: contactId, companyId, dealId"', () => {
    expect(paths(CreateNoteBody.safeParse({ body: 'x' }))).toEqual(['body: must contain at least one of: contactId, companyId, dealId']);
  });

  it.each<[string, unknown, string]>([
    ['body missing', { body: undefined }, 'body'],
    ['body empty', { body: '' }, 'body'],
    ['body spaces', { body: ' \n\t ' }, 'body'],
    ['body 5001 code points', { body: '😀'.repeat(5001) }, 'body'],
    ['body control char', { body: 'a\u0007b' }, 'body'],
    ['body bidi mark', { body: 'a\u202Eb' }, 'body'],
    ['body number', { body: 5 }, 'body'],
    ['body null', { body: null }, 'body'],
    ['contactId not a UUID', { contactId: 'x' }, 'contactId'],
    ['companyId number', { companyId: 5 }, 'companyId'],
    ['dealId empty', { dealId: '' }, 'dealId'],
    ['dealId null', { dealId: null }, 'dealId'],
  ])('AC1.3 %s is a 400 that names the field', (_n, body, field) => {
    const r = create({ body: 'ok', ...(body as object) });
    expect(r.success).toBe(false);
    expect(fields(r)).toEqual(new Set([field]));
  });

  it('AC1.3 5000 code points pass; ZWJ emoji and line breaks are fine', () => {
    expect(create({ body: '😀'.repeat(5000) }).success).toBe(true);
    expect(create({ body: '👨\u200D👩\nline2' }).success).toBe(true);
  });

  it('AC1.3 an empty / absent body names the body field', () => {
    for (const body of [{}, undefined]) expect(fields(CreateNoteBody.safeParse(body))).toEqual(new Set(['body']));
  });

  it('AC1.5 type, payload, authorId, id, workspaceId, createdAt, deletedAt and unknown keys are stripped', () => {
    const out = CreateNoteBody.parse({
      body: 'x', dealId: ID, type: 'deal_created', payload: { stage: {} }, authorId: ID, id: ID, workspaceId: ID,
      createdAt: '2020-01-01T00:00:00Z', updatedAt: 'x', deletedAt: '2020-01-01T00:00:00Z', author: {}, extra: 1,
    });
    expect(out).toEqual({ body: 'x', dealId: ID });
  });
});

describe('UpdateNoteBody (AC2.1)', () => {
  it('only the body; target keys and everything else are stripped', () => {
    expect(UpdateNoteBody.parse({ body: ' New ', contactId: ID, dealId: ID, type: 'x', authorId: ID })).toEqual({ body: 'New' });
  });

  it.each<unknown>([{}, undefined, { body: '' }, { body: '  ' }, { body: null }, { body: 3 }, { body: 'x'.repeat(5001) }])('%j is a 400 that names body', (b) => {
    expect(fields(UpdateNoteBody.safeParse(b))).toEqual(new Set(['body']));
  });
});

describe('ListActivitiesQuery (AC4.1, AC4.4, AC4.5)', () => {
  it('exactly one target; defaults: limit 20, deleted exclude; offset is stripped', () => {
    expect(list({ dealId: ID.toUpperCase(), offset: '9' }).data).toEqual({ dealId: ID, limit: 20, deleted: 'exclude' });
    expect(list({ contactId: ID }).success).toBe(true);
    expect(list({ companyId: ID, limit: '100', deleted: 'only' }).data).toEqual({ companyId: ID, limit: 100, deleted: 'only' });
  });

  it.each<[string, unknown]>([
    ['none', {}],
    ['two', { contactId: ID, dealId: ID }],
    ['three', { contactId: ID, companyId: ID, dealId: ID }],
  ])('AC4.1 %s of the targets is a 400 "query: must contain exactly one of contactId, companyId, dealId"', (_n, q) => {
    expect(paths(list(q))).toEqual(['query: must contain exactly one of contactId, companyId, dealId']);
  });

  it.each<[string, unknown]>([
    ['dealId not a UUID', { dealId: 'x' }],
    ['dealId repeated', { dealId: [ID, ID] }],
    ['dealId empty', { dealId: '' }],
    ['limit 0', { dealId: ID, limit: '0' }],
    ['limit 101', { dealId: ID, limit: '101' }],
    ['limit abc', { dealId: ID, limit: 'abc' }],
    ['deleted=all', { dealId: ID, deleted: 'all' }],
  ])('AC4.1 AC4.4 %s is a 400', (_n, q) => {
    expect(list(q).success).toBe(false);
  });

  it('AC4.5 a valid cursor is decoded; every kind of invalid one is "cursor: Invalid cursor"', () => {
    const cursor = encodeCursor({ createdAt: new Date('2026-12-17T10:00:00.123Z'), id: ID });
    expect(list({ dealId: ID, cursor }).data?.cursor).toEqual({ t: new Date('2026-12-17T10:00:00.123Z'), i: ID });
    for (const bad of ['x', 'A'.repeat(201), Buffer.from('{"v":2}').toString('base64url'), [cursor, cursor]]) {
      expect(paths(list({ dealId: ID, cursor: bad }))).toEqual(['cursor: Invalid cursor']);
    }
  });
});

describe('ActivityView / ActivityFeed', () => {
  const stage = { id: ID, name: 'Lead' };
  const base = {
    id: ID, body: null, payload: null, authorId: null, author: null, contactId: null, contact: null, companyId: null, company: null,
    dealId: ID, deal: { id: ID, title: 'D' }, createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z', deletedAt: null,
  };

  it('a note, a deal_created and a deal_stage_changed are valid; a payload of another shape or an unknown type is not', () => {
    expect(ActivityView.safeParse({ ...base, type: 'note', body: 'x' }).success).toBe(true);
    expect(ActivityView.safeParse({ ...base, type: 'deal_created', payload: { stage } }).success).toBe(true);
    expect(ActivityView.safeParse({ ...base, type: 'deal_stage_changed', payload: { fromStage: stage, toStage: stage } }).success).toBe(true);
    expect(ActivityView.safeParse({ ...base, type: 'deal_created', payload: { stage: 1 } }).success).toBe(false);
    expect(ActivityView.safeParse({ ...base, type: 'task_done' }).success).toBe(false);
  });

  it('the feed is { items, nextCursor, limit } without total/offset', () => {
    const feed = ActivityFeed.parse({ items: [], nextCursor: null, limit: 20 });
    expect(Object.keys(feed).sort()).toEqual(['items', 'limit', 'nextCursor']);
  });
});
