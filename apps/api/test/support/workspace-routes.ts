import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { TenantFixture } from './tenancy.js';

/**
 * Watchdog for AC5.5 / ADR 0004: every route under `/v1/workspaces/...` must answer a non-member with the standard
 * 404, and must follow the path convention `/v1/workspaces/:workspaceId/...`.
 *
 * Routes are read from the Express router that Nest filled in, NOT from the OpenAPI document: a controller hidden
 * with `@ApiExcludeController()` / `@ApiExcludeEndpoint()` is still a real route and is still probed. The OpenAPI
 * document is only used to report such hidden routes (`findRoutesHiddenFromOpenApi`), because the convention
 * forbids hiding workspace controllers. Paths use Express syntax (`:workspaceId`).
 */
export interface WorkspaceRoute {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** Express path, e.g. `/v1/workspaces/:workspaceId/contacts/:contactId`. */
  path: string;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const LIST_PATH = '/v1/workspaces';
const PREFIX = '/v1/workspaces/:workspaceId';

interface RouterLayer {
  route?: { path: unknown; methods?: Record<string, boolean> };
}

/** Every registered application route (Swagger UI and static files included; callers filter by path). */
export function listRouterRoutes(app: INestApplication<App>): WorkspaceRoute[] {
  const instance = app.getHttpAdapter().getInstance() as { router?: { stack?: RouterLayer[] } };
  const stack = instance.router?.stack;
  if (!stack) throw new Error('Express router not found: the watchdog cannot enumerate routes');
  const routes: WorkspaceRoute[] = [];
  for (const layer of stack) {
    const route = layer.route;
    if (!route || typeof route.path !== 'string') continue;
    for (const method of METHODS) if (route.methods?.[method]) routes.push({ method, path: route.path });
  }
  return routes;
}

/**
 * Workspace routes: everything under `/v1/workspaces/` (the list route `/v1/workspaces` itself is user-level and
 * excluded) plus any route elsewhere that takes a `:workspaceId` parameter.
 */
export function listWorkspaceRoutes(app: INestApplication<App>): WorkspaceRoute[] {
  return listRouterRoutes(app).filter((r) => r.path.startsWith(`${LIST_PATH}/`) || r.path.includes(':workspaceId'));
}

/**
 * Convention violations (ADR 0004): a path under `/v1/workspaces/` that does not start with
 * `/v1/workspaces/:workspaceId` (another parameter name such as `:id` / `:wsId`, or a literal segment), and a
 * `:workspaceId` parameter outside that prefix.
 */
export function findOffConventionRoutes(routes: WorkspaceRoute[]): string[] {
  return routes
    .filter((r) => {
      if (r.path === LIST_PATH) return false;
      const underWorkspaces = r.path.startsWith(`${LIST_PATH}/`);
      const onPrefix = r.path === PREFIX || r.path.startsWith(`${PREFIX}/`);
      if (underWorkspaces) return !onPrefix;
      return r.path.includes(':workspaceId');
    })
    .map((r) => `${r.method.toUpperCase()} ${r.path}`);
}

/** Workspace routes that exist in the router but not in the OpenAPI document (`@ApiExclude*`): forbidden. */
export function findRoutesHiddenFromOpenApi(app: INestApplication<App>, routes: WorkspaceRoute[]): string[] {
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  const documented = new Set<string>();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) if (item[method]) documented.add(`${method} ${path.replace(/\{(\w+)\}/g, ':$1')}`);
  }
  return routes.filter((r) => !documented.has(`${r.method} ${r.path}`)).map((r) => `${r.method.toUpperCase()} ${r.path}`);
}

/**
 * Calls every workspace route as a non-member (`:workspaceId` = a workspace the caller does not belong to, any other
 * path parameter = a random UUID, body `{}`) and returns a description of each route that does not answer 404
 * `Workspace not found`. Empty array = every route is guarded.
 */
export async function findUnguardedWorkspaceRoutes(
  app: INestApplication<App>,
  fixture: TenantFixture,
): Promise<string[]> {
  const server = app.getHttpServer() as App;
  const attempts = [
    { actor: fixture.actors.outsider, workspaceId: fixture.B.id },
    { actor: fixture.actors.ownerB, workspaceId: fixture.A.id },
  ];
  const unguarded: string[] = [];
  for (const route of listWorkspaceRoutes(app)) {
    for (const { actor, workspaceId } of attempts) {
      const url = route.path.replace(/:(\w+)/g, (_m, name: string) => (name === 'workspaceId' ? workspaceId : randomUUID()));
      let req = request(server)[route.method](url).set('Cookie', actor.cookie);
      if (route.method !== 'get' && route.method !== 'delete') req = req.send({});
      const res = await req;
      const body = res.body as { message?: unknown; error?: unknown };
      if (res.status !== 404 || body.error !== 'NOT_FOUND' || body.message !== 'Workspace not found') {
        unguarded.push(`${route.method.toUpperCase()} ${route.path} as ${actor.name} -> ${res.status}`);
      }
    }
  }
  return unguarded;
}
