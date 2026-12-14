import { vi, type Mock } from 'vitest';
import type { PrismaService } from '../../src/prisma/prisma.service.js';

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
 * when called (it never returns undefined).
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

/**
 * AC0.2: create/createMany need `data.workspaceId === workspaceId` and no `data.deletedAt`; any other method needs
 * `where.workspaceId === workspaceId` and an own `where.deletedAt` of `null` or `{ not: null }`; findUnique,
 * findUniqueOrThrow, upsert, delete and deleteMany are forbidden. Also fails when `calls` is empty.
 */
export function expectScopedCalls(calls: readonly PrismaCall[], workspaceId: string, label: string): void {
  if (calls.length === 0) throw new Error(`${label}: no prisma calls were recorded`);
  for (const { model, method, args } of calls) {
    const at = `${label}: prisma.${model}.${method}`;
    if (FORBIDDEN_METHODS.includes(method)) throw new Error(`${at} is forbidden on soft-delete resources`);
    if (method === 'create' || method === 'createMany') {
      const rows: any[] = Array.isArray(args?.data) ? args.data : [args?.data];
      for (const data of rows) {
        if (data?.workspaceId !== workspaceId) throw new Error(`${at} has no data.workspaceId of the workspace`);
        if (data !== null && typeof data === 'object' && Object.hasOwn(data, 'deletedAt')) {
          throw new Error(`${at} must not set data.deletedAt`);
        }
      }
      continue;
    }
    const where = args?.where;
    if (where?.workspaceId !== workspaceId) throw new Error(`${at} is not scoped: where.workspaceId is missing or wrong`);
    if (!Object.hasOwn(where, 'deletedAt')) throw new Error(`${at} does not name a deletedAt state in where`);
    const d = where.deletedAt;
    const named = d === null || (d !== undefined && typeof d === 'object' && Object.hasOwn(d, 'not') && d.not === null);
    if (!named) throw new Error(`${at} where.deletedAt must be null or { not: null }`);
  }
}
