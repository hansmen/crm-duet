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
