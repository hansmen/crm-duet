import {
  CreatePipelineBody,
  CreateStageBody,
  ListPipelinesQuery,
  ListStagesQuery,
  PipelineView,
  ReorderStagesBody,
  StageView,
  UpdatePipelineBody,
  UpdateStageBody,
} from './pipelines.schemas.js';

const paths = (r: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  new Set(r.error?.issues.map((i) => i.path.map(String).join('.')));
const ID1 = '9B1E5C2A-0D3F-4A6B-8C7D-1E2F3A4B5C6D';
const ID2 = '1e2f3a4b-5c6d-4a6b-8c7d-9b1e5c2a0d3f';

describe('CreatePipelineBody (AC1.4, 1.10, 1.11, 1.12)', () => {
  it('accepts only a name; stages stay undefined (the server default applies)', () => {
    expect(CreatePipelineBody.parse({ name: ' Hiring ' })).toEqual({ name: 'Hiring' });
  });

  it('accepts stages, defaults the type to open and strips id/position/pipelineId/deletedAt', () => {
    const body = CreatePipelineBody.parse({
      name: 'H',
      id: 'x',
      workspaceId: 'y',
      stages: [{ name: 'A', id: 'z', position: 9, pipelineId: 'p', deletedAt: 'now' }, { name: 'B', type: 'won' }],
    });
    expect(body).toEqual({ name: 'H', stages: [{ name: 'A', type: 'open' }, { name: 'B', type: 'won' }] });
  });

  it.each([{}, undefined, { name: null }, { name: 1 }, { name: ['a'] }, { name: '  ' }, { name: 'a\u0000b' }, { name: 'a\u200Bb' }])(
    'names `name` for %j',
    (body) => {
      expect(paths(CreatePipelineBody.safeParse(body))).toEqual(new Set(['name']));
    },
  );

  it('name: 100 code points pass, 101 fail, in code points not UTF-16 units', () => {
    expect(CreatePipelineBody.safeParse({ name: '\u{1F600}'.repeat(100) }).success).toBe(true);
    expect(paths(CreatePipelineBody.safeParse({ name: '\u{1F600}'.repeat(101) }))).toEqual(new Set(['name']));
  });

  it('allows ZWJ and ZWNJ in a name', () => {
    expect(CreatePipelineBody.safeParse({ name: 'a\u200Db\u200Cc' }).success).toBe(true);
  });

  it.each([null, 'text', 42, ['a']])('rejects the non-object body %j', (body) => {
    expect(CreatePipelineBody.safeParse(body).success).toBe(false);
  });

  it('stages: 1..20 items, a list of 21 or an empty list is a 400 naming stages', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `S${i}` }));
    expect(CreatePipelineBody.safeParse({ name: 'P', stages: many(20) }).success).toBe(true);
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: many(21) }))).toEqual(new Set(['stages']));
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: [] }))).toEqual(new Set(['stages']));
    expect(CreatePipelineBody.safeParse({ name: 'P', stages: null }).success).toBe(false);
  });

  it('stages: names the field of an invalid element (stages.1.name, stages.0.type)', () => {
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: [{ name: 'A' }, { name: ' ' }] }))).toEqual(new Set(['stages.1.name']));
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: [{ name: 'A', type: 'done' }] }))).toEqual(new Set(['stages.0.type']));
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: ['A'] }))).toEqual(new Set(['stages.0']));
  });

  it('stages: duplicate names, case-insensitively, are a 400 naming stages', () => {
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: [{ name: 'Won' }, { name: 'WON' }] }))).toEqual(new Set(['stages']));
    expect(paths(CreatePipelineBody.safeParse({ name: 'P', stages: [{ name: 'Нова' }, { name: 'НОВА' }] }))).toEqual(new Set(['stages']));
  });
});

describe('UpdatePipelineBody (AC3.x)', () => {
  it('takes only name; stages and other keys are stripped', () => {
    expect(UpdatePipelineBody.parse({ name: ' X ', stages: [], id: 'a' })).toEqual({ name: 'X' });
  });
  it.each([{}, undefined, { stages: [] }, { name: '' }])('names name for %j', (body) => {
    expect(paths(UpdatePipelineBody.safeParse(body))).toEqual(new Set(['name']));
  });
});

describe('CreateStageBody (AC6.x)', () => {
  it('defaults type to open, leaves position undefined, strips mass-assignment keys', () => {
    expect(CreateStageBody.parse({ name: 'A', id: 'x', pipelineId: 'y', deletedAt: 'z' })).toEqual({ name: 'A', type: 'open' });
  });
  it.each([0, 1, 19])('accepts position %i', (position) => {
    expect(CreateStageBody.parse({ name: 'A', position }).position).toBe(position);
  });
  it.each([-1, 20, 1.5, '1', null, Number.NaN])('rejects position %j naming position', (position) => {
    expect(paths(CreateStageBody.safeParse({ name: 'A', position }))).toEqual(new Set(['position']));
  });
  it.each([{}, undefined, { name: ' ' }])('names name for %j', (body) => {
    expect(paths(CreateStageBody.safeParse(body))).toEqual(new Set(['name']));
  });
  it('rejects an unknown type', () => {
    expect(paths(CreateStageBody.safeParse({ name: 'A', type: 'closed' }))).toEqual(new Set(['type']));
  });
});

describe('UpdateStageBody (AC7.x)', () => {
  it('accepts name and/or type', () => {
    expect(UpdateStageBody.parse({ name: ' B ' })).toEqual({ name: 'B' });
    expect(UpdateStageBody.parse({ type: 'lost', position: 3 })).toEqual({ type: 'lost' });
  });
  it.each([{}, undefined, { position: 1 }, { id: 'x' }])('needs at least one field: %j', (body) => {
    expect(paths(UpdateStageBody.safeParse(body))).toEqual(new Set(['body']));
  });
  it('null name or type is a 400 naming the field', () => {
    expect(paths(UpdateStageBody.safeParse({ name: null }))).toEqual(new Set(['name']));
    expect(paths(UpdateStageBody.safeParse({ type: null }))).toEqual(new Set(['type']));
  });
});

describe('ReorderStagesBody (AC8.x)', () => {
  it('lower-cases the ids', () => {
    expect(ReorderStagesBody.parse({ stageIds: [ID1, ID2] })).toEqual({ stageIds: [ID1.toLowerCase(), ID2] });
  });
  it.each([{}, undefined, { stageIds: [] }, { stageIds: 'x' }, { stageIds: null }])('names stageIds for %j', (body) => {
    expect(paths(ReorderStagesBody.safeParse(body))).toEqual(new Set(['stageIds']));
  });
  it('a non-UUID element names stageIds.<i>', () => {
    expect(paths(ReorderStagesBody.safeParse({ stageIds: [ID1, 'abc'] }))).toEqual(new Set(['stageIds.1']));
  });
  it('duplicates (also differing only in letter case) are a 400', () => {
    expect(paths(ReorderStagesBody.safeParse({ stageIds: [ID1, ID1.toLowerCase()] }))).toEqual(new Set(['stageIds']));
  });
  it('more than 20 ids is a 400', () => {
    const ids = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(paths(ReorderStagesBody.safeParse({ stageIds: ids }))).toEqual(new Set(['stageIds']));
    expect(ReorderStagesBody.safeParse({ stageIds: ids.slice(0, 20) }).success).toBe(true);
  });
});

describe.each([
  ['ListPipelinesQuery', ListPipelinesQuery],
  ['ListStagesQuery', ListStagesQuery],
])('%s', (_name, schema) => {
  it('defaults to exclude, limit 20, offset 0 (ADR 0005); strips sort/q (D5)', () => {
    expect(schema.parse({})).toEqual({ deleted: 'exclude', limit: 20, offset: 0 });
    expect(schema.parse({ limit: '5', offset: '1', sort: 'name', q: 'x' })).toEqual({ deleted: 'exclude', limit: 5, offset: 1 });
  });
  it('accepts deleted=only; limit 1..100 and offset 0..1000000 are the bounds', () => {
    expect(schema.parse({ deleted: 'only', limit: '100', offset: '1000000' })).toEqual({ deleted: 'only', limit: 100, offset: 1_000_000 });
    expect(schema.parse({ limit: '1' })).toMatchObject({ limit: 1 });
  });
  it.each([
    ['limit', '0'],
    ['limit', '101'],
    ['limit', '1.5'],
    ['limit', 'x'],
    ['offset', '-1'],
    ['offset', '1000001'],
  ])('rejects %s=%s', (key, value) => {
    expect(paths(schema.safeParse({ [key]: value }))).toEqual(new Set([key]));
  });
  it.each(['all', '', ['only', 'exclude']])('rejects deleted=%j', (deleted) => {
    expect(paths(schema.safeParse({ deleted }))).toEqual(new Set(['deleted']));
  });
});

describe('views', () => {
  const stage = {
    id: '1e2f3a4b-5c6d-4a6b-8c7d-9b1e5c2a0d3f',
    pipelineId: '2e2f3a4b-5c6d-4a6b-8c7d-9b1e5c2a0d3f',
    name: 'Lead',
    type: 'open',
    position: 0,
    createdAt: '2026-12-14T10:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
    deletedAt: null,
  };
  it('a deleted stage has a null position (D9); a negative one is invalid', () => {
    expect(StageView.safeParse({ ...stage, position: null, deletedAt: '2026-12-14T10:00:00.000Z' }).success).toBe(true);
    expect(StageView.safeParse({ ...stage, position: -1 }).success).toBe(false);
  });
  it('PipelineView nests stage views', () => {
    const view = { id: stage.pipelineId, name: 'Sales', stages: [stage], createdAt: stage.createdAt, updatedAt: stage.updatedAt, deletedAt: null };
    expect(PipelineView.safeParse(view).success).toBe(true);
  });
});
