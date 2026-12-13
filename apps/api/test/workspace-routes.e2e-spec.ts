import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { setupApp } from '../src/setup-app.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, type TenantFixture } from './support/tenancy.js';
import { findOffConventionRoutes, findUnguardedWorkspaceRoutes, listWorkspaceRoutes } from './support/workspace-routes.js';

/** A route under the workspace prefix that deliberately lacks @WorkspaceScoped(): the watchdog must catch it. */
@Controller('workspaces/:workspaceId/probe')
class UnguardedProbeController {
  @Get()
  probe() {
    return { ok: true };
  }
}

describe('workspace routes watchdog (AC5.5, ADR 0004 point 6)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let fx: TenantFixture;

  beforeAll(async () => {
    const server = await createTestApp();
    ({ app, prisma } = server);
    await resetDatabase(prisma);
    fx = await createTenantFixture(server.server, prisma);
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  it('AC5.5 the watchdog sees the workspace routes and is not empty', () => {
    const routes = listWorkspaceRoutes(app).map((r) => `${r.method.toUpperCase()} ${r.path}`);
    expect(routes.length).toBeGreaterThanOrEqual(2);
    expect(routes).toEqual(expect.arrayContaining(['GET /v1/workspaces/{workspaceId}', 'PATCH /v1/workspaces/{workspaceId}']));
  });

  it('AC5.2 AC5.5 every route with {workspaceId} answers a non-member with the standard 404', async () => {
    expect(await findUnguardedWorkspaceRoutes(app, fx)).toEqual([]);
  });

  it('ADR 0004: no {workspaceId} outside the /v1/workspaces/{workspaceId} prefix', () => {
    expect(findOffConventionRoutes(listWorkspaceRoutes(app))).toEqual([]);
    expect(findOffConventionRoutes([{ method: 'get', path: '/v1/contacts/{workspaceId}' }])).toEqual(['GET /v1/contacts/{workspaceId}']);
  });

  it('AC5.5 self-check: a deliberately unguarded route is reported', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule], controllers: [UnguardedProbeController] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => Promise.resolve({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    const probeApp = moduleRef.createNestApplication<INestApplication<App>>();
    setupApp(probeApp);
    await probeApp.init();
    try {
      const unguarded = await findUnguardedWorkspaceRoutes(probeApp, fx);
      expect(unguarded.length).toBeGreaterThan(0);
      expect(unguarded.every((line) => line.startsWith('GET /v1/workspaces/{workspaceId}/probe'))).toBe(true);
      expect(unguarded.join('\n')).toContain('-> 200');
    } finally {
      await probeApp.close();
    }
  });
});
