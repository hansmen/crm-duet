import { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DEFAULT_PIPELINE, insertDefaultPipelines } from '../../src/pipelines/default-pipeline.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createTestApp } from '../support/app.js';
import { PW, register } from '../support/auth.js';
import { resetDatabase } from '../support/db.js';
import { FAULT_NAME, installStageFault, uninstallStageFault } from '../support/fault-injection.js';

const MIGRATION = join(import.meta.dirname, '..', '..', 'prisma', 'migrations', '20261214103000_add_pipelines_and_stages', 'migration.sql');
const TEMPLATE = DEFAULT_PIPELINE.stages.map((s, position) => [s.name, s.type, position]);

/**
 * Default pipeline of a workspace (CRM-037 S10, ADR 0009) against PostgreSQL: atomicity with the workspace (AC1.14,
 * AC10.3) and ONE template for every path that creates it (AC10.13).
 */
describe('default pipeline and atomic creation (CRM-037)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
  });
  afterAll(async () => {
    await uninstallStageFault(prisma);
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });
  afterEach(async () => {
    await uninstallStageFault(prisma);
  });

  const counts = async () => ({
    users: await prisma.user.count(),
    workspaces: await prisma.workspace.count(),
    memberships: await prisma.membership.count(),
    sessions: await prisma.session.count(),
    pipelines: await prisma.pipeline.count(),
    stages: await prisma.stage.count(),
  });
  const stagesOf = async (workspaceId: string, pipelineName?: string) =>
    (
      await prisma.stage.findMany({
        where: { workspaceId, deletedAt: null, ...(pipelineName ? { pipeline: { name: pipelineName } } : {}) },
        orderBy: [{ pipelineId: 'asc' }, { position: 'asc' }],
      })
    ).map((s) => [s.name, s.type, s.position]);

  it('AC1.14 a failure while the stages are written leaves no pipeline and no stage', async () => {
    const owner = await register(server, 'owner@acme.test');
    const ws = (await prisma.membership.findFirstOrThrow({ where: { userId: owner.userId } })).workspaceId;
    const before = await counts();
    await installStageFault(prisma);
    try {
      for (const body of [{ name: FAULT_NAME }, { name: FAULT_NAME, stages: [{ name: 'A' }, { name: 'B' }] }]) {
        const res = await request(server).post(`/v1/workspaces/${ws}/pipelines`).set('Cookie', `access_token=${owner.access}`).send(body);
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('injected');
      }
    } finally {
      await uninstallStageFault(prisma);
    }
    expect(await counts()).toEqual(before);
    await request(server).post(`/v1/workspaces/${ws}/pipelines`).set('Cookie', `access_token=${owner.access}`).send({ name: FAULT_NAME }).expect(201);
  });

  it('AC10.3 POST /workspaces: a failure while the default stages are written leaves no workspace, membership, pipeline or stage', async () => {
    const owner = await register(server, 'owner@acme.test');
    const before = await counts();
    await installStageFault(prisma);
    try {
      const res = await request(server).post('/v1/workspaces').set('Cookie', `access_token=${owner.access}`).send({ name: FAULT_NAME });
      expect(res.status).toBe(500);
    } finally {
      await uninstallStageFault(prisma);
    }
    expect(await counts()).toEqual(before);
    await request(server).post('/v1/workspaces').set('Cookie', `access_token=${owner.access}`).send({ name: FAULT_NAME }).expect(201);
  });

  it('AC10.3 registration: a failure while the default stages are written leaves no user, session, workspace, membership or pipeline', async () => {
    const before = await counts();
    await installStageFault(prisma);
    try {
      const res = await request(server).post('/v1/auth/register').send({ email: 'fault-user@acme.test', password: PW });
      expect(res.status).toBe(500);
    } finally {
      await uninstallStageFault(prisma);
    }
    expect(await counts()).toEqual(before);
    expect(before).toEqual({ users: 0, workspaces: 0, memberships: 0, sessions: 0, pipelines: 0, stages: 0 });
    await request(server).post('/v1/auth/register').send({ email: 'fault-user@acme.test', password: PW }).expect(201);
  });

  it('AC10.13 one template: POST /pipelines without stages, POST /workspaces, registration, backfill and seed give the same stages', async () => {
    const owner = await register(server, 'owner@acme.test');
    // registration
    const personal = (await prisma.membership.findFirstOrThrow({ where: { userId: owner.userId } })).workspaceId;
    expect(await stagesOf(personal)).toEqual(TEMPLATE);
    // POST /workspaces
    const created = (await request(server).post('/v1/workspaces').set('Cookie', `access_token=${owner.access}`).send({ name: 'Two' }).expect(201)).body.id as string;
    expect(await stagesOf(created)).toEqual(TEMPLATE);
    // POST /pipelines without stages
    await request(server).post(`/v1/workspaces/${created}/pipelines`).set('Cookie', `access_token=${owner.access}`).send({ name: 'Support' }).expect(201);
    expect(await stagesOf(created, 'Support')).toEqual(TEMPLATE);
    // backfill block of the migration, on a workspace without pipelines
    const bare = (await prisma.workspace.create({ data: { name: 'Bare' } })).id;
    const sql = readFileSync(MIGRATION, 'utf8');
    const block = /-- crm:backfill-default-pipeline:begin[^\n]*\n([\s\S]*?)-- crm:backfill-default-pipeline:end/.exec(sql)![1]!;
    await prisma.$executeRawUnsafe(block);
    expect(await stagesOf(bare)).toEqual(TEMPLATE);
    expect((await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: bare } })).name).toBe(DEFAULT_PIPELINE.name);
    // seed helper
    const seeded = (await prisma.workspace.create({ data: { name: 'Seeded' } })).id;
    expect(await insertDefaultPipelines(prisma, [seeded])).toBe(6); // rows of the final INSERT: the six stages
    expect(await stagesOf(seeded)).toEqual(TEMPLATE);
    // and the seed helper is idempotent
    expect(await insertDefaultPipelines(prisma, [seeded, bare])).toBe(0);
    expect(await prisma.pipeline.count({ where: { workspaceId: { in: [seeded, bare] } } })).toBe(2);
  });
});
