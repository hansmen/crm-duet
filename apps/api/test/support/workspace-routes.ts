import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { TenantFixture } from './tenancy.js';

/**
 * Watchdog for AC5.5 / ADR 0004: every route whose path contains `{workspaceId}` must answer a non-member with the
 * standard 404. Routes are enumerated from the OpenAPI document, so a new controller is covered automatically; one
 * without @WorkspaceScoped() shows up here.
 */
export interface WorkspaceRoute {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** OpenAPI path, e.g. `/v1/workspaces/{workspaceId}/contacts/{contactId}`. */
  path: string;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const PREFIX = '/v1/workspaces/{workspaceId}';

export function listWorkspaceRoutes(app: INestApplication<App>): WorkspaceRoute[] {
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  const routes: WorkspaceRoute[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.includes('{workspaceId}')) continue;
    for (const method of METHODS) if (item[method]) routes.push({ method, path });
  }
  return routes;
}

/** Routes that contain `{workspaceId}` outside the `/v1/workspaces/{workspaceId}` prefix (convention, ADR 0004). */
export function findOffConventionRoutes(routes: WorkspaceRoute[]): string[] {
  return routes
    .filter((r) => r.path !== PREFIX && !r.path.startsWith(`${PREFIX}/`))
    .map((r) => `${r.method.toUpperCase()} ${r.path}`);
}

/**
 * Calls every workspace route as a non-member (the selector names a workspace the caller does not belong to, other
 * path params are random UUIDs, body `{}`) and returns a description of each route that does not answer 404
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
      const url = route.path.replace(/\{(\w+)\}/g, (_m, name: string) => (name === 'workspaceId' ? workspaceId : randomUUID()));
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
