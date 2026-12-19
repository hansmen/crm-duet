import { findBreakingChanges } from './openapi-compat.js';

const op = (extra: Record<string, unknown> = {}) => ({
  parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }],
  requestBody: {
    required: true,
    content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['a', 'b'] } }, required: ['name'] } } },
  },
  responses: {
    '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } }, required: ['id'] } } } },
    '404': {},
  },
  ...extra,
});
const doc = (operation: unknown = op()) => ({ paths: { '/v1/things': { post: operation }, '/health': { get: {} } } });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('findBreakingChanges (CRM-047: /v1 is additive only)', () => {
  it('an identical document has no breaking changes', () => {
    expect(findBreakingChanges(doc(), doc())).toEqual([]);
  });

  it('additive changes are allowed: new path, new operation, optional parameter, optional request property, response property, new enum value, new response status', () => {
    const next = clone(doc()) as any;
    next.paths['/v1/other'] = { get: {} };
    next.paths['/v1/things'].get = {};
    const post = next.paths['/v1/things'].post;
    post.parameters.push({ name: 'page', in: 'query', required: false, schema: { type: 'integer' } });
    post.requestBody.content['application/json'].schema.properties.note = { type: 'string' };
    post.requestBody.content['application/json'].schema.properties.kind.enum.push('c');
    post.responses['200'].content['application/json'].schema.properties.createdAt = { type: 'string' };
    post.responses['409'] = {};
    expect(findBreakingChanges(doc(), next)).toEqual([]);
  });

  it('operational endpoints outside /v1 are not part of the contract', () => {
    const next = clone(doc());
    delete (next.paths as Record<string, unknown>)['/health'];
    expect(findBreakingChanges(doc(), next)).toEqual([]);
  });

  it.each([
    ['a removed path', (d: any) => delete d.paths['/v1/things'], '/v1/things: path removed'],
    ['a removed operation', (d: any) => { d.paths['/v1/things'] = { get: {} }; }, 'POST /v1/things: operation removed'],
    ['a removed parameter', (d: any) => { d.paths['/v1/things'].post.parameters = []; }, 'parameter query:q removed'],
    ['an optional parameter that became required', (d: any) => { d.paths['/v1/things'].post.parameters[0].required = true; }, 'parameter query:q became required'],
    ['a new required parameter', (d: any) => { d.paths['/v1/things'].post.parameters.push({ name: 'x', in: 'header', required: true }); }, 'new required parameter header:x'],
    ['a removed request body', (d: any) => { delete d.paths['/v1/things'].post.requestBody; }, 'request body removed'],
    ['a request property that became required', (d: any) => { d.paths['/v1/things'].post.requestBody.content['application/json'].schema.required.push('kind'); }, 'request body.kind: became required in a request'],
    ['a removed request property', (d: any) => { delete d.paths['/v1/things'].post.requestBody.content['application/json'].schema.properties.kind; }, 'request body.kind: property removed'],
    ['a removed request enum value', (d: any) => { d.paths['/v1/things'].post.requestBody.content['application/json'].schema.properties.kind.enum = ['a']; }, 'enum value "b" removed'],
    ['a removed response status', (d: any) => { delete d.paths['/v1/things'].post.responses['404']; }, 'response 404 removed'],
    ['a removed response property', (d: any) => { delete d.paths['/v1/things'].post.responses['200'].content['application/json'].schema.properties.name; }, 'response 200.name: property removed'],
    ['a response property that is no longer always present', (d: any) => { d.paths['/v1/things'].post.responses['200'].content['application/json'].schema.required = []; }, 'response 200.id: no longer always present in a response'],
    ['a changed property type', (d: any) => { d.paths['/v1/things'].post.responses['200'].content['application/json'].schema.properties.id.type = 'integer'; }, 'response 200.id: type changed'],
  ])('rejects %s', (_name, mutate, expected) => {
    const next = clone(doc());
    mutate(next);
    expect(findBreakingChanges(doc(), next).join('\n')).toContain(expected);
  });

  it('a new required request body on an operation that had none is breaking', () => {
    const base = doc(op({ requestBody: undefined }));
    expect(findBreakingChanges(base, doc()).join('\n')).toContain('new required request body');
  });

  describe('nullable, composition and request constraints', () => {
    const body = (schema: unknown) => ({ requestBody: { content: { 'application/json': { schema } } }, responses: { '200': { content: { 'application/json': { schema } } } } });
    const resp = (schema: unknown) => ({ responses: { '200': { content: { 'application/json': { schema } } } } });
    const req = (schema: unknown) => ({ requestBody: { content: { 'application/json': { schema } } }, responses: {} });
    const prop = (extra: Record<string, unknown>) => ({ type: 'object', properties: { a: { type: 'string', ...extra } } });

    it('a response field that becomes nullable is breaking; one that stops being nullable is not', () => {
      expect(findBreakingChanges(doc(resp(prop({}))), doc(resp(prop({ nullable: true })))).join()).toContain('may now be null');
      expect(findBreakingChanges(doc(resp(prop({ nullable: true }))), doc(resp(prop({}))))).toEqual([]);
    });

    it('a request field that stops accepting null is breaking; one that starts accepting it is not', () => {
      expect(findBreakingChanges(doc(req(prop({ nullable: true }))), doc(req(prop({})))).join()).toContain('no longer accepts null');
      expect(findBreakingChanges(doc(req(prop({}))), doc(req(prop({ nullable: true }))))).toEqual([]);
    });

    it('walks anyOf/oneOf/allOf by index: a change inside a branch is found', () => {
      const withBranch = (type: string) => ({ anyOf: [{ type: 'object', properties: { x: { type: 'string' } } }, { type: 'object', properties: { y: { type } } }] });
      expect(findBreakingChanges(doc(resp(withBranch('string'))), doc(resp(withBranch('integer')))).join()).toContain('anyOf[1].y: type changed');
      expect(findBreakingChanges(doc(resp(withBranch('string'))), doc(resp(withBranch('string'))))).toEqual([]);
    });

    it('a request may gain a branch but not lose one; a response may not gain one', () => {
      const one = { oneOf: [{ type: 'string' }, { type: 'integer' }] };
      const more = { oneOf: [{ type: 'string' }, { type: 'integer' }, { type: 'boolean' }] };
      expect(findBreakingChanges(doc(req(one)), doc(req(more)))).toEqual([]);
      expect(findBreakingChanges(doc(req(more)), doc(req(one))).join()).toContain('oneOf branch removed');
      expect(findBreakingChanges(doc(resp(one)), doc(resp(more))).join()).toContain('oneOf branch added to a response');
    });

    it.each([
      ['maxLength', { maxLength: 100 }, { maxLength: 50 }, 'maxLength tightened 100 -> 50'],
      ['a new maxLength', {}, { maxLength: 50 }, 'maxLength tightened none -> 50'],
      ['minLength', { minLength: 1 }, { minLength: 3 }, 'minLength tightened 1 -> 3'],
      ['maximum', { maximum: 10 }, { maximum: 5 }, 'maximum tightened'],
      ['minimum', { minimum: 0 }, { minimum: 1 }, 'minimum tightened'],
      ['a new pattern', {}, { pattern: '^a' }, 'pattern added or changed'],
      ['a new format', {}, { format: 'email' }, 'format added or changed'],
    ])('a tighter request %s is breaking', (_n, before, after, expected) => {
      expect(findBreakingChanges(doc(req(prop(before))), doc(req(prop(after)))).join()).toContain(expected);
    });

    it('looser request constraints and any response constraint change are not breaking', () => {
      expect(findBreakingChanges(doc(req(prop({ maxLength: 50, minLength: 3 }))), doc(req(prop({ maxLength: 100, minLength: 1 }))))).toEqual([]);
      expect(findBreakingChanges(doc(resp(prop({ maxLength: 100 }))), doc(resp(prop({ maxLength: 50 }))))).toEqual([]);
    });

    it('additionalProperties: true -> false is breaking in a request', () => {
      expect(findBreakingChanges(doc(req({ type: 'object' })), doc(req({ type: 'object', additionalProperties: false }))).join()).toContain('additionalProperties became false');
      expect(findBreakingChanges(doc(body(prop({}))), doc(body(prop({}))))).toEqual([]);
    });
  });
});
