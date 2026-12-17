import { vi, type Mock } from 'vitest';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { loadSchemaModels, modelOfDelegate, type SchemaModel } from './prisma-schema-relations.js';

/** One recorded Prisma delegate call. */
export interface PrismaCall {
  model: string;
  method: string;
  args: any;
}

/** Result per method: a value (resolved) or a function of the args (its return value is resolved, its throw rejects). */
export type Results = Record<string, unknown>;

/** Methods that must never be used on a soft-delete resource (ADR 0006): their unique/unscoped input skips the guard. */
const FORBIDDEN_METHODS = ['findUnique', 'findUniqueOrThrow', 'upsert', 'delete', 'deleteMany'];

/**
 * AC0.1: a fake of one Prisma delegate. Every method named in `results` is a `vi.fn` that records
 * `{ model, method, args }` into `journal` and resolves the value in `results` (read at call time, so a test may
 * change `results` after creating the delegate). Any OTHER method throws `Unexpected prisma.<model>.<method> call`
 * when called (it never returns undefined). The set of methods is fixed by `Object.keys(results)` at creation, so a key added to `results` later
 * (e.g. `results.updateMany = ...` after `recordingDelegate(...)`) is not a method and gives `Unexpected ... call`;
 * only the VALUES of existing keys may change afterwards.
 */
export function recordingDelegate(model: string, results: Results, journal: PrismaCall[] = []): Record<string, Mock> {
  const methods: Record<string, Mock> = {};
  for (const method of Object.keys(results)) {
    methods[method] = vi.fn((args: unknown) => {
      journal.push({ model, method, args });
      const value = results[method];
      try {
        return Promise.resolve(typeof value === 'function' ? (value as (a: unknown) => unknown)(args) : value);
      } catch (error) {
        return Promise.reject(error);
      }
    });
  }
  return new Proxy(methods, {
    get(target, key) {
      if (typeof key === 'symbol' || key === 'then') return undefined;
      if (Object.hasOwn(target, key)) return target[key];
      return () => {
        throw new Error(`Unexpected prisma.${model}.${key} call`);
      };
    },
  });
}

/**
 * AC0.3: a Proxy over the whole PrismaService. Declared delegates record into ONE journal; `allow` passes other
 * members through (e.g. `$transaction` when a service needs it); any other string key throws
 * `Unexpected prisma.<name> access`. Symbol keys and `then` read as undefined (not thenable, printable by vitest).
 */
export function guardedPrisma(
  delegates: Record<string, Results>,
  opts: { allow?: Record<string, unknown> } = {},
): { prisma: PrismaService; calls: PrismaCall[]; delegates: Record<string, Record<string, Mock>> } {
  const calls: PrismaCall[] = [];
  const allow = opts.allow ?? {};
  const made = Object.fromEntries(
    Object.entries(delegates).map(([model, results]) => [model, recordingDelegate(model, results, calls)]),
  );
  const prisma = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol' || key === 'then') return undefined;
        if (Object.hasOwn(made, key)) return made[key];
        if (Object.hasOwn(allow, key)) return allow[key];
        throw new Error(`Unexpected prisma.${key} access`);
      },
    },
  ) as unknown as PrismaService;
  return { prisma, calls, delegates: made };
}

const RELATION_DATA_OPS = ['connect', 'connectOrCreate', 'create', 'createMany', 'update', 'upsert', 'set', 'disconnect'];
const RELATION_FILTER_OPS = ['is', 'isNot', 'some', 'none', 'every'];

const isObject = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNullOrNotNull = (d: unknown): boolean => d === null || (isObject(d) && Object.hasOwn(d, 'not') && d.not === null);

/** Relations that a call explicitly allows, each with a reason, keyed `<model>.<field>` (e.g. `contact.company`). */
export type AllowRelations = Record<string, string>;

interface Walk {
  at: string;
  workspaceId: string;
  models: Map<string, SchemaModel>;
  allowed: Set<string>;
}

/** A relation filter / nested `where` is scoped: its workspaceId is the workspace and (soft-delete model) deletedAt is named. */
function isScopedWhere(w: Walk, target: string, where: unknown): boolean {
  if (!isObject(where) || where.workspaceId !== w.workspaceId) return false;
  if (!w.models.get(target)!.fields.has('deletedAt')) return true;
  return Object.hasOwn(where, 'deletedAt') && isNullOrNotNull(where.deletedAt);
}

const isAllowed = (w: Walk, model: string, field: string): boolean =>
  w.allowed.has(`${model.charAt(0).toLowerCase()}${model.slice(1)}.${field}`);

const relationError = (w: Walk, field: string, where: 'where' | 'select' | 'include' | 'data' | 'orderBy'): Error =>
  new Error(`${w.at}: relation "${field}" in ${where} is not scoped`);

/** `where` on any depth of AND/OR/NOT; every relation filter must be scoped itself and is walked in turn. */
function walkWhere(w: Walk, model: string, where: unknown): void {
  if (!isObject(where)) return;
  const relations = w.models.get(model)!.relations;
  for (const [key, value] of Object.entries(where)) {
    if (key === 'AND' || key === 'OR' || key === 'NOT') {
      for (const part of Array.isArray(value) ? value : [value]) walkWhere(w, model, part);
      continue;
    }
    const rel = relations.get(key);
    if (!rel || value === null || value === undefined) continue;
    const wrapped = isObject(value) && Object.keys(value).some((k) => RELATION_FILTER_OPS.includes(k));
    const filters: unknown[] = wrapped
      ? RELATION_FILTER_OPS.flatMap((op) => (Object.hasOwn(value, op) ? [value[op]] : []))
      : [value];
    for (const filter of filters) {
      if (filter === null || filter === undefined) continue; // `is: null` / `company: null` only tests absence
      if (!isAllowed(w, model, key) && !isScopedWhere(w, rel.target, filter)) throw relationError(w, key, 'where');
      walkWhere(w, rel.target, filter);
    }
  }
}

/** One relation inside select/include/_count: a to-many with a scoped `where` passes; anything else needs `allowRelations`. */
function checkSelected(w: Walk, model: string, field: string, value: unknown, kind: 'select' | 'include'): void {
  const rel = w.models.get(model)!.relations.get(field)!;
  const ownWhere = isObject(value) ? value.where : undefined;
  if (!isAllowed(w, model, field) && !(rel.list && isScopedWhere(w, rel.target, ownWhere))) throw relationError(w, field, kind);
  if (isObject(value)) walkSelection(w, rel.target, value);
}

/** `select` / `include` / `where` of one level (the object that holds them), recursively. */
function walkSelection(w: Walk, model: string, args: Record<string, any>): void {
  const relations = w.models.get(model)!.relations;
  for (const kind of ['select', 'include'] as const) {
    const sel = args[kind];
    if (!isObject(sel)) continue;
    for (const [field, value] of Object.entries(sel)) {
      if (value === false || value === undefined) continue;
      if (field === '_count') {
        // `_count: true` (or `select: true`) counts EVERY TO-MANY relation of the model with no `where` (Prisma counts
        // no to-one relation): each of those must be allowed.
        const all = value === true || (isObject(value) && value.select === true);
        const counted = isObject(value) && isObject(value.select) ? value.select : {};
        if (all) {
          for (const [name, rel] of relations) if (rel.list && !isAllowed(w, model, name)) throw relationError(w, name, kind);
        }
        for (const [name, v] of Object.entries(counted)) {
          if (v !== false && relations.has(name)) checkSelected(w, model, name, v, kind);
        }
        continue;
      }
      if (relations.has(field)) checkSelected(w, model, field, value, kind);
    }
  }
  walkWhere(w, model, args.where);
  walkOrderBy(w, model, args.orderBy);
}

/**
 * `orderBy` cannot carry a `where`: sorting by a field of a relation (or by `{ rel: { _count } }`) reads the related rows
 * unscoped, so every relation key in it needs `allowRelations`; scalar keys are fine.
 */
function walkOrderBy(w: Walk, model: string, orderBy: unknown): void {
  const relations = w.models.get(model)!.relations;
  for (const entry of Array.isArray(orderBy) ? orderBy : [orderBy]) {
    if (!isObject(entry)) continue;
    for (const [key, value] of Object.entries(entry)) {
      const rel = relations.get(key);
      if (!rel || value === undefined) continue;
      if (!isAllowed(w, model, key)) throw relationError(w, key, 'orderBy');
      walkOrderBy(w, rel.target, value);
    }
  }
}

/** `data` of create/update: a nested relation write of any form is forbidden unless allowed (ADR 0007: scalar FK instead). */
function walkData(w: Walk, model: string, data: unknown): void {
  for (const row of Array.isArray(data) ? data : [data]) {
    if (!isObject(row)) continue;
    for (const [field, value] of Object.entries(row)) {
      if (value === undefined || !w.models.get(model)!.relations.has(field)) continue;
      const ops = isObject(value) ? Object.keys(value) : [];
      const nested = ops.length === 0 || ops.some((op) => RELATION_DATA_OPS.includes(op));
      if (nested && !isAllowed(w, model, field)) throw relationError(w, field, 'data');
    }
  }
}

/**
 * AC0.2: create/createMany need `data.workspaceId === workspaceId` and no `data.deletedAt`; any other method needs
 * `where.workspaceId === workspaceId` and an own `where.deletedAt` of `null` or `{ not: null }`; findUnique,
 * findUniqueOrThrow, upsert, delete and deleteMany are forbidden. Also fails when `calls` is empty.
 *
 * CRM-037 S0: besides the top level, the guard walks `select`/`include` (incl. `_count`), `where` (any depth of
 * AND/OR/NOT and every relation filter) and `data` using relation metadata from `prisma/schema.prisma`:
 *   - a relation in `select`/`include` passes only as a to-many with its own scoped `where`;
 *   - a relation filter in `where` must itself carry `workspaceId` (and `deletedAt` null/not-null for soft-delete models);
 *   - `_count: true` counts every to-many relation without a `where`: each to-many relation of the model must be allowed (to-one: no);
 *   - a relation in `orderBy` (a field of the related row, or its `_count`) reads unscoped rows: it needs `allowRelations`;
 *   - a nested relation write in `data` (connect, create, ...) is forbidden (the reference is a scalar FK, ADR 0007).
 * `allowRelations` lifts the rule for one `<model>.<field>` (e.g. `contact.company`) and needs a non-empty reason.
 */
export function expectScopedCalls(
  calls: readonly PrismaCall[],
  workspaceId: string,
  label: string,
  opts: { allowRelations?: AllowRelations } = {},
): void {
  const models = loadSchemaModels();
  const allowed = new Set<string>();
  for (const [key, reason] of Object.entries(opts.allowRelations ?? {})) {
    if (typeof reason !== 'string' || reason.trim() === '') {
      throw new Error(`${label}: allowRelations "${key}" needs a reason (why this relation cannot leak another workspace)`);
    }
    const [model = '', field = ''] = key.split('.');
    if (!models.get(modelOfDelegate(model))?.relations.has(field)) {
      throw new Error(`${label}: allowRelations "${key}" is not a relation of schema.prisma`);
    }
    allowed.add(key);
  }
  if (calls.length === 0) throw new Error(`${label}: no prisma calls were recorded`);
  for (const { model, method, args } of calls) {
    const at = `${label}: prisma.${model}.${method}`;
    if (FORBIDDEN_METHODS.includes(method)) throw new Error(`${at} is forbidden on soft-delete resources`);
    const schemaModel = modelOfDelegate(model);
    if (!models.has(schemaModel)) throw new Error(`${at}: model ${schemaModel} is not in schema.prisma`);
    const walk: Walk = { at, workspaceId, models, allowed };
    if (method === 'create' || method === 'createMany') {
      const rows: any[] = Array.isArray(args?.data) ? args.data : [args?.data];
      for (const data of rows) {
        if (data?.workspaceId !== workspaceId) throw new Error(`${at} has no data.workspaceId of the workspace`);
        if (data !== null && typeof data === 'object' && Object.hasOwn(data, 'deletedAt')) {
          throw new Error(`${at} must not set data.deletedAt`);
        }
      }
    } else {
      const where = args?.where;
      if (where?.workspaceId !== workspaceId) throw new Error(`${at} is not scoped: where.workspaceId is missing or wrong`);
      if (!Object.hasOwn(where, 'deletedAt')) throw new Error(`${at} does not name a deletedAt state in where`);
      if (!isNullOrNotNull(where.deletedAt)) throw new Error(`${at} where.deletedAt must be null or { not: null }`);
    }
    if (isObject(args)) {
      walkSelection(walk, schemaModel, args);
      walkData(walk, schemaModel, args.data);
    }
  }
}
