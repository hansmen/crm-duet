/**
 * CRM-047: the "additive only" rule of `/v1` (docs/api/external-api.md). `findBreakingChanges(base, next)` lists what a
 * client of `base` could notice breaking in `next`. Adding paths, operations, optional parameters, optional request
 * properties and response properties is allowed; everything below is not. Only `/v1/...` paths are compared
 * (`/health` and `/ready` are operational endpoints, not part of the versioned contract).
 */
type Json = Record<string, unknown>;
type Direction = 'request' | 'response';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const asObject = (value: unknown): Json => (isObject(value) ? value : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asStrings = (value: unknown): string[] => asArray(value).filter((v): v is string => typeof v === 'string');

const parameterKey = (p: Json): string => `${String(p['in'])}:${String(p['name'])}`;

/** Request constraints that got tighter: a value a client used to send may now be refused. */
const UPPER_BOUNDS = ['maxLength', 'maximum', 'exclusiveMaximum', 'maxItems', 'maxProperties'] as const;
const LOWER_BOUNDS = ['minLength', 'minimum', 'exclusiveMinimum', 'minItems', 'minProperties'] as const;

function compareConstraints(base: Json, next: Json, where: string, out: string[]): void {
  const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
  for (const key of UPPER_BOUNDS) {
    const before = num(base[key]);
    const after = num(next[key]);
    if (after !== undefined && (before === undefined || after < before)) out.push(`${where}: ${key} tightened ${before ?? 'none'} -> ${after}`);
  }
  for (const key of LOWER_BOUNDS) {
    const before = num(base[key]);
    const after = num(next[key]);
    if (after !== undefined && (before === undefined || after > before)) out.push(`${where}: ${key} tightened ${before ?? 'none'} -> ${after}`);
  }
  for (const key of ['pattern', 'format'] as const) {
    if (typeof next[key] === 'string' && next[key] !== base[key]) out.push(`${where}: ${key} added or changed`);
  }
  if (next['additionalProperties'] === false && base['additionalProperties'] !== false) out.push(`${where}: additionalProperties became false`);
}

/** anyOf / oneOf / allOf: compared branch by branch (by index). A request may only gain branches, a response only keep them. */
function compareComposition(base: Json, next: Json, where: string, direction: Direction, out: string[]): void {
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const before = asArray(base[key]);
    const after = asArray(next[key]);
    if (before.length === 0 && after.length === 0) continue;
    if (key !== 'allOf' && before.length > 0 && direction === 'request' && after.length < before.length) out.push(`${where}: ${key} branch removed`);
    if (key !== 'allOf' && direction === 'response' && after.length > before.length && before.length > 0) out.push(`${where}: ${key} branch added to a response`);
    if (key === 'allOf' && before.length !== after.length) out.push(`${where}: allOf changed`);
    for (let i = 0; i < Math.min(before.length, after.length); i++) compareSchema(before[i], after[i], `${where}.${key}[${i}]`, direction, out);
  }
}

function compareSchema(base: unknown, next: unknown, where: string, direction: Direction, out: string[]): void {
  if (!isObject(base)) return;
  if (!isObject(next)) {
    out.push(`${where}: schema removed`);
    return;
  }
  if (JSON.stringify(base['type']) !== JSON.stringify(next['type'])) {
    out.push(`${where}: type changed ${JSON.stringify(base['type'])} -> ${JSON.stringify(next['type'])}`);
    return;
  }
  const baseNullable = base['nullable'] === true;
  const nextNullable = next['nullable'] === true;
  if (direction === 'request' && baseNullable && !nextNullable) out.push(`${where}: no longer accepts null`);
  if (direction === 'response' && !baseNullable && nextNullable) out.push(`${where}: may now be null in a response`);
  if (direction === 'request') compareConstraints(base, next, where, out);
  compareComposition(base, next, where, direction, out);
  const baseEnum = asArray(base['enum']);
  const nextEnum = asArray(next['enum']);
  if (direction === 'request' && baseEnum.length > 0) {
    // a request enum may only grow: a value a client used to send must still be accepted
    for (const value of baseEnum) {
      if (!nextEnum.some((v) => JSON.stringify(v) === JSON.stringify(value))) out.push(`${where}: enum value ${JSON.stringify(value)} removed`);
    }
  }
  const baseProps = asObject(base['properties']);
  const nextProps = asObject(next['properties']);
  for (const name of Object.keys(baseProps)) {
    if (!(name in nextProps)) out.push(`${where}.${name}: property removed`);
    else compareSchema(baseProps[name], nextProps[name], `${where}.${name}`, direction, out);
  }
  const baseRequired = new Set(asStrings(base['required']));
  const nextRequired = new Set(asStrings(next['required']));
  if (direction === 'request') {
    for (const name of nextRequired) if (!baseRequired.has(name)) out.push(`${where}.${name}: became required in a request`);
    // a brand-new property that is optional is fine; a new required one is reported above
  } else {
    for (const name of baseRequired) if (!nextRequired.has(name) && name in baseProps) out.push(`${where}.${name}: no longer always present in a response`);
  }
  if (base['items'] !== undefined) compareSchema(base['items'], next['items'], `${where}[]`, direction, out);
}

const jsonSchemaOf = (content: unknown): unknown => asObject(asObject(content)['application/json'])['schema'];

function compareOperation(base: Json, next: Json, where: string, out: string[]): void {
  const nextParams = new Map(asArray(next['parameters']).map((p) => [parameterKey(asObject(p)), asObject(p)]));
  const baseParams = new Map(asArray(base['parameters']).map((p) => [parameterKey(asObject(p)), asObject(p)]));
  for (const [key, param] of baseParams) {
    const after = nextParams.get(key);
    if (!after) out.push(`${where}: parameter ${key} removed`);
    else if (after['required'] === true && param['required'] !== true) out.push(`${where}: parameter ${key} became required`);
    else compareSchema(param['schema'], after['schema'], `${where} parameter ${key}`, 'request', out);
  }
  for (const [key, param] of nextParams) {
    if (!baseParams.has(key) && param['required'] === true) out.push(`${where}: new required parameter ${key}`);
  }

  const baseBody = asObject(base['requestBody']);
  const nextBody = asObject(next['requestBody']);
  if (Object.keys(baseBody).length > 0) {
    if (Object.keys(nextBody).length === 0) out.push(`${where}: request body removed`);
    else compareSchema(jsonSchemaOf(baseBody['content']), jsonSchemaOf(nextBody['content']), `${where} request body`, 'request', out);
  } else if (nextBody['required'] === true) {
    out.push(`${where}: new required request body`);
  }

  const baseResponses = asObject(base['responses']);
  const nextResponses = asObject(next['responses']);
  for (const status of Object.keys(baseResponses)) {
    if (!(status in nextResponses)) out.push(`${where}: response ${status} removed`);
    else {
      compareSchema(
        jsonSchemaOf(asObject(baseResponses[status])['content']),
        jsonSchemaOf(asObject(nextResponses[status])['content']),
        `${where} response ${status}`,
        'response',
        out,
      );
    }
  }
}

export function findBreakingChanges(base: unknown, next: unknown): string[] {
  const out: string[] = [];
  const basePaths = asObject(asObject(base)['paths']);
  const nextPaths = asObject(asObject(next)['paths']);
  for (const path of Object.keys(basePaths).filter((p) => p.startsWith('/v1/'))) {
    const nextItem = nextPaths[path];
    if (!isObject(nextItem)) {
      out.push(`${path}: path removed`);
      continue;
    }
    for (const method of METHODS) {
      const baseOp = asObject(basePaths[path])[method];
      if (!isObject(baseOp)) continue;
      const nextOp = nextItem[method];
      if (!isObject(nextOp)) out.push(`${method.toUpperCase()} ${path}: operation removed`);
      else compareOperation(baseOp, nextOp, `${method.toUpperCase()} ${path}`, out);
    }
  }
  return out;
}
