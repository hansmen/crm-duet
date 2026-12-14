import { Controller, Get, INestApplication } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { setupApp } from '../src/setup-app.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, type TenantFixture } from './support/tenancy.js';
import {
  findOffConventionRoutes,
  findRoutesHiddenFromOpenApi,
  findUnguardedWorkspaceRoutes,
  listWorkspaceRoutes,
} from './support/workspace-routes.js';

/** Under the workspace prefix but without @WorkspaceScoped(): the watchdog must report it as unguarded. */
@Controller('workspaces/:workspaceId/probe')
class UnguardedProbeController {
  @Get()
  probe() {
    return { ok: true };
  }
}

/** Wrong parameter name: not `:workspaceId`, so a Swagger-based `{workspaceId}` search would never see it. */
@Controller('workspaces/:wsId/renamed')
class RenamedParamProbeController {
  @Get()
  probe() {
    return { ok: true };
  }
}

/** Hidden from OpenAPI: invisible to a Swagger-based watchdog, but still a live route. */
@ApiExcludeController()
@Controller('workspaces/:workspaceId/hidden')
class HiddenProbeController {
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

  const routeNames = (a: INestApplication<App>) => listWorkspaceRoutes(a).map((r) => `${r.method.toUpperCase()} ${r.path}`);

  it('AC5.5 the watchdog sees the workspace routes (from the router) and is not empty', () => {
    const routes = routeNames(app);
    expect(routes.length).toBeGreaterThanOrEqual(5);
    expect(routes).toEqual(
      expect.arrayContaining([
        'GET /v1/workspaces/:workspaceId',
        'PATCH /v1/workspaces/:workspaceId',
        'GET /v1/workspaces/:workspaceId/members', // CRM-032, AC5.2
        'PATCH /v1/workspaces/:workspaceId/members/:userId',
        'DELETE /v1/workspaces/:workspaceId/members/:userId',
      ]),
    );
    expect(routes).not.toContain('GET /v1/workspaces'); // the user-level list route is not workspace-scoped
  });

  it('AC5.2 AC5.5 every workspace route answers a non-member with the standard 404', async () => {
    expect(await findUnguardedWorkspaceRoutes(app, fx)).toEqual([]);
  });

  it('ADR 0004: every path under /v1/workspaces/ starts with /v1/workspaces/:workspaceId', () => {
    expect(findOffConventionRoutes(listWorkspaceRoutes(app))).toEqual([]);
  });

  it('ADR 0004: no workspace route is hidden from OpenAPI (@ApiExclude*)', () => {
    expect(findRoutesHiddenFromOpenApi(app, listWorkspaceRoutes(app))).toEqual([]);
  });

  it('the convention check flags other parameter names, literal segments and a misplaced :workspaceId', () => {
    const flagged = findOffConventionRoutes([
      { method: 'get', path: '/v1/workspaces/:id/contacts' },
      { method: 'get', path: '/v1/workspaces/:wsId' },
      { method: 'get', path: '/v1/workspaces/archived' },
      { method: 'get', path: '/v1/contacts/:workspaceId' },
      { method: 'get', path: '/v1/workspaces' },
      { method: 'get', path: '/v1/workspaces/:workspaceId' },
      { method: 'post', path: '/v1/workspaces/:workspaceId/contacts/:id' },
    ]);
    expect(flagged).toEqual([
      'GET /v1/workspaces/:id/contacts',
      'GET /v1/workspaces/:wsId',
      'GET /v1/workspaces/archived',
      'GET /v1/contacts/:workspaceId',
    ]);
  });

  describe('self-check with deliberately broken controllers', () => {
    let probeApp: INestApplication<App>;
    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
        controllers: [UnguardedProbeController, RenamedParamProbeController, HiddenProbeController],
      })
        .overrideProvider(ThrottlerStorage)
        .useValue({ increment: () => Promise.resolve({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
        .compile();
      probeApp = moduleRef.createNestApplication<INestApplication<App>>();
      setupApp(probeApp);
      await probeApp.init();
    });
    afterAll(async () => {
      await probeApp.close();
    });

    it('AC5.5 an unguarded route and a route hidden from Swagger are both reported as unguarded (-> 200)', async () => {
      const unguarded = (await findUnguardedWorkspaceRoutes(probeApp, fx)).join('\n');
      expect(unguarded).toContain('GET /v1/workspaces/:workspaceId/probe');
      expect(unguarded).toContain('GET /v1/workspaces/:workspaceId/hidden');
      expect(unguarded).toContain('-> 200');
      // the real routes are still fine: nothing else is reported
      expect(unguarded).not.toContain('PATCH /v1/workspaces/:workspaceId ');
    });

    it('a route with another parameter name (:wsId) is reported by the convention check', () => {
      expect(findOffConventionRoutes(listWorkspaceRoutes(probeApp))).toEqual(['GET /v1/workspaces/:wsId/renamed']);
    });

    it('a route hidden with @ApiExcludeController is reported as hidden from OpenAPI', () => {
      expect(findRoutesHiddenFromOpenApi(probeApp, listWorkspaceRoutes(probeApp))).toEqual(['GET /v1/workspaces/:workspaceId/hidden']);
    });
  });
});
