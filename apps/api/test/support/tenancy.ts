import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { WorkspaceRole } from '../../src/workspaces/workspace-context.js';
import { cookieHeader, register } from './auth.js';

/**
 * Tenant-isolation fixture and helpers (CRM-006, ADR 0004). Every workspace-scoped resource (CRM-007+) copies the
 * T1-T10 checklist in `test/workspaces-isolation.e2e-spec.ts` and uses these helpers: only `workspaceRequest` knows
 * how the client names the workspace, so a resource test never builds a workspace URL by hand.
 */
export type ActorName = 'ownerA' | 'adminA' | 'memberA' | 'ownerB' | 'outsider' | 'multi';

export interface Actor {
  name: ActorName;
  userId: string;
  email: string;
  access: string;
  refresh: string;
  /** Ready `Cookie` header value (access + refresh). */
  cookie: string;
}

export interface TenantFixture {
  A: { id: string; name: string };
  B: { id: string; name: string };
  actors: Record<ActorName, Actor>;
  /** Removes the users and workspaces of this fixture (memberships and sessions cascade). */
  cleanup(): Promise<void>;
}

/** Users made by `addMember` (workspace they were added to); the `cleanup()` of the fixture owning it removes them. */
const extraUsers = new Map<string, string>();

const ACTOR_NAMES: readonly ActorName[] = ['ownerA', 'adminA', 'memberA', 'ownerB', 'outsider', 'multi'];

/**
 * Two workspaces and six actors (AC7.1):
 *   ownerA/adminA/memberA - owner/admin/member of A; ownerB - owner of B; outsider - member of neither;
 *   multi - owner of A and member of B (membership created in this order, for list-order assertions).
 * A and B are the personal workspaces of ownerA and ownerB, renamed `Workspace A` / `Workspace B`. Every actor also
 * has their own personal workspace. Emails are unique per call, so the fixture does not depend on test order.
 * Cost: six registrations (argon2), roughly 0.3-0.5 s - use `beforeAll` for read-only tests.
 */
export async function createTenantFixture(server: App, prisma: PrismaService): Promise<TenantFixture> {
  const startedAt = new Date();
  const suffix = randomUUID();
  const actors = {} as Record<ActorName, Actor>;
  for (const name of ACTOR_NAMES) {
    const email = `${name.toLowerCase()}-${suffix}@fixture.test`;
    const creds = await register(server, email);
    actors[name] = { name, email, ...creds, cookie: cookieHeader(creds) };
  }

  const personal = async (actor: Actor, name: string) => {
    const membership = await prisma.membership.findFirstOrThrow({ where: { userId: actor.userId }, select: { workspaceId: true } });
    return prisma.workspace.update({ where: { id: membership.workspaceId }, data: { name }, select: { id: true, name: true } });
  };
  const A = await personal(actors.ownerA, 'Workspace A');
  const B = await personal(actors.ownerB, 'Workspace B');

  // Explicit, increasing createdAt, all IN THE PAST (an hour ago), so that memberships created later in a test
  // (API or direct) sort after A and B. multi's personal membership gets the first slot, so the list order is
  // personal, A, B; list-order assertions then do not depend on clock resolution.
  const base = Date.now() - 3_600_000;
  await prisma.membership.updateMany({
    where: { userId: actors.multi.userId, workspace: { name: 'Personal workspace' } },
    data: { createdAt: new Date(base - 1_000) },
  });
  const grants = [
    [actors.adminA, A.id, 'admin'],
    [actors.memberA, A.id, 'member'],
    [actors.multi, A.id, 'owner'],
    [actors.multi, B.id, 'member'],
  ] as const;
  for (const [i, [actor, workspaceId, role]] of grants.entries()) {
    await prisma.membership.create({
      data: { userId: actor.userId, workspaceId, role, createdAt: new Date(base + i * 1_000) },
    });
  }

  return {
    A,
    B,
    actors,
    async cleanup() {
      const actorIds = Object.values(actors).map((a) => a.userId);
      const workspaces = await prisma.workspace.findMany({
        where: { memberships: { some: { userId: { in: actorIds } } } },
        select: { id: true },
      });
      const workspaceIds = new Set(workspaces.map((w) => w.id));
      const extraIds = [...extraUsers].filter(([, workspaceId]) => workspaceIds.has(workspaceId)).map(([userId]) => userId);
      for (const id of extraIds) extraUsers.delete(id);
      await prisma.workspace.deleteMany({ where: { id: { in: [...workspaceIds] } } });
      await prisma.user.deleteMany({ where: { id: { in: [...actorIds, ...extraIds] } } });
      // Workspaces a test made directly in the database for such users (e.g. "owns N workspaces") or emptied by
      // removing the last membership are left without members now: remove those created since this fixture started.
      await prisma.workspace.deleteMany({ where: { memberships: { none: {} }, createdAt: { gte: startedAt } } });
    },
  };
}

/**
 * Adds a bare user (no password, no session) to a workspace with the given role; returns `{ userId, email }`.
 * Mutating tests aim at such users instead of the shared actors. Removed by the `cleanup()` of the fixture that owns
 * `workspaceId` (together with member-less workspaces created since that fixture started).
 */
export async function addMember(
  prisma: PrismaService,
  workspaceId: string,
  role: WorkspaceRole,
): Promise<{ userId: string; email: string }> {
  const email = `extra-${randomUUID()}@fixture.test`;
  const user = await prisma.user.create({ data: { email }, select: { id: true } });
  extraUsers.set(user.id, workspaceId);
  await prisma.membership.create({ data: { userId: user.id, workspaceId, role } });
  return { userId: user.id, email };
}

/** All memberships of a workspace (all columns, `updated_at` included, ordered) for "did not change" checks. */
export async function snapshotMemberships(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.membership.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}

/** All companies of a workspace, deleted ones included (all columns, `updated_at` too, ordered) for "did not change" checks. */
export async function snapshotCompanies(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.company.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}

/** `/v1/workspaces/${workspaceId}${path}` with the actor's cookies (no cookie for `null` = anonymous). */
export function workspaceRequest(
  server: App,
  actor: Actor | null,
  method: 'get' | 'post' | 'patch' | 'put' | 'delete',
  workspaceId: string,
  path = '',
): request.Test {
  const req = request(server)[method](`/v1/workspaces/${encodeURIComponent(workspaceId)}${path}`);
  return actor ? req.set('Cookie', actor.cookie) : req;
}

type Res = Pick<request.Response, 'status' | 'body'>;

/** Asserts the guard's 404 `Workspace not found`; returns the body without `path`/`timestamp` for comparisons. */
export function expectWorkspaceNotFound(res: Res): Record<string, unknown> {
  expect(res.status).toBe(404);
  const { path: _path, timestamp: _timestamp, requestId: _requestId, ...rest } = res.body as Record<string, unknown>;
  expect(rest).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Workspace not found' });
  return rest;
}

export function expectForbiddenRole(res: Res): void {
  expect(res.status).toBe(403);
  expect(res.body).toMatchObject({ statusCode: 403, error: 'FORBIDDEN', message: 'Insufficient role' });
}

export function expectUnauthorized(res: Res): void {
  expect(res.status).toBe(401);
  expect(res.body).toMatchObject({ statusCode: 401, error: 'UNAUTHORIZED', message: 'Authentication required' });
}

/** The whole `workspaces` row (all columns, `updated_at` included) for "did not change" checks (T2/T3/T7). */
export async function snapshotWorkspace(prisma: PrismaService, id: string): Promise<unknown> {
  return prisma.workspace.findUnique({ where: { id } });
}

/**
 * Workspace selectors that are not UUIDs (T10). Pass them to `workspaceRequest`, which URL-encodes them.
 * An empty selector is not here: `/v1/workspaces/` is the list route (design 0).
 */
export const MALFORMED_IDS: readonly string[] = [
  'abc',
  '123',
  "'; DROP TABLE workspaces;--",
  `${randomUUID()}x`,
  `x${randomUUID()}`,
  randomUUID().replaceAll('-', ''),
  'null',
  'undefined',
  '../auth/me',
  '\u0000',
];

/** All contacts of a workspace, deleted ones included (all columns, `updated_at` too, ordered) for "did not change" checks. */
export async function snapshotContacts(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.contact.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}

/** All pipelines of a workspace, deleted ones included (all columns, `updated_at` too, ordered) for "did not change" checks. */
export async function snapshotPipelines(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.pipeline.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}

/** All stages of a workspace, deleted ones included (all columns, `updated_at` and `position` too, ordered). */
export async function snapshotStages(prisma: PrismaService, workspaceId: string): Promise<unknown> {
  return prisma.stage.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } });
}
