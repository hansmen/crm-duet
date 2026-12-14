// S3: deterministic, idempotent seed, plus data-level workspace isolation (AC1.23).
import { Prisma } from '../../src/generated/prisma/client.js';
import { DEFAULT_PIPELINE } from '../../src/pipelines/default-pipeline.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import {
  runSeed,
  SEED_MEMBERSHIPS,
  SEED_USERS,
  SEED_WORKSPACES,
  USER_BOB,
  WS_ACME,
  WS_GLOBEX,
} from '../../prisma/seed-data.js';
import { caught, createTestPrisma, resetDatabase } from '../support/db.js';
import { runTsx } from '../support/prisma-cli.js';

const CANONICAL = [
  ['alice@acme.test', 'Acme Sales', 'owner'],
  ['bob@acme.test', 'Acme Sales', 'admin'],
  ['carol@acme.test', 'Acme Sales', 'member'],
  ['dave@globex.test', 'Globex Partners', 'owner'],
  ['erin@example.test', 'Acme Sales', 'member'],
  ['erin@example.test', 'Globex Partners', 'admin'],
];

describe('seed (S3)', () => {
  let prisma: PrismaService;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const counts = async () => ({
    workspaces: await prisma.workspace.count(),
    users: await prisma.user.count(),
    memberships: await prisma.membership.count(),
  });

  const memberships = async () =>
    (
      await prisma.membership.findMany({
        include: { user: true, workspace: true },
      })
    )
      .map((m) => [m.user.email, m.workspace.name, m.role])
      .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));

  it('AC3.1 AC3.2 creates exactly 2 workspaces, 5 users and 6 memberships with the given roles', async () => {
    await runSeed(prisma);
    expect(await counts()).toEqual({ workspaces: 2, users: 5, memberships: 6 });
    expect(await memberships()).toEqual(CANONICAL);
    // AC3.10 / BR10: no passwords
    expect(await prisma.user.count({ where: { passwordHash: { not: null } } })).toBe(0);
  });

  it('AC3.3 is idempotent: second and third runs keep 2 / 5 / 6', async () => {
    await runSeed(prisma);
    await runSeed(prisma);
    await runSeed(prisma);
    expect(await counts()).toEqual({ workspaces: 2, users: 5, memberships: 6 });
  });

  it('AC3.4 uses the exported fixed primary keys', async () => {
    await runSeed(prisma);
    const ids = async () => ({
      workspaces: (await prisma.workspace.findMany({ orderBy: { id: 'asc' } })).map((w) => w.id),
      users: (await prisma.user.findMany({ orderBy: { id: 'asc' } })).map((u) => u.id),
      memberships: (await prisma.membership.findMany({ orderBy: { id: 'asc' } })).map((m) => m.id),
    });
    const expected = {
      workspaces: SEED_WORKSPACES.map((w) => w.id).sort(),
      users: SEED_USERS.map((u) => u.id).sort(),
      memberships: SEED_MEMBERSHIPS.map((m) => m.id).sort(),
    };
    expect(await ids()).toEqual(expected);
    await runSeed(prisma);
    expect(await ids()).toEqual(expected);
  });

  it('AC3.5 restores changed seed records to their canonical state', async () => {
    await runSeed(prisma);
    await prisma.membership.update({
      where: { workspaceId_userId: { workspaceId: WS_ACME, userId: USER_BOB } },
      data: { role: 'member' },
    });
    await prisma.workspace.update({ where: { id: WS_ACME }, data: { name: 'X' } });

    await runSeed(prisma);

    expect(await memberships()).toEqual(CANONICAL);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: WS_ACME } })).name).toBe('Acme Sales');
  });

  it('AC3.6 keeps records that are not part of the seed', async () => {
    await runSeed(prisma);
    await prisma.user.create({ data: { email: 'zoe@local.test' } });
    await runSeed(prisma);
    expect(await prisma.user.findUnique({ where: { email: 'zoe@local.test' } })).not.toBeNull();
    expect(await prisma.user.count()).toBe(6);
  });

  it('AC3.7 is atomic: a failure in the middle leaves nothing of that run', async () => {
    // A foreign user already owns bob's email under another id -> the users upsert fails with P2002
    // after the workspaces were written in the same transaction.
    const foreign = await prisma.user.create({ data: { email: 'BOB@acme.test' } });

    const err = await caught(() => runSeed(prisma));

    expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((err as Prisma.PrismaClientKnownRequestError).code).toBe('P2002');
    expect(await counts()).toEqual({ workspaces: 0, users: 1, memberships: 0 });
    expect((await prisma.user.findFirstOrThrow()).id).toBe(foreign.id);
  });

  it('AC10.11 the seed workspaces each get one "Sales" with the six default stages; a repeated run changes nothing', async () => {
    const sales = async () =>
      (await prisma.stage.findMany({ where: { deletedAt: null }, orderBy: [{ workspaceId: 'asc' }, { position: 'asc' }], include: { pipeline: true } })).map(
        (s) => [s.workspaceId, s.pipeline.name, s.name, s.type, s.position],
      );
    await runSeed(prisma);
    const first = await sales();
    expect(first).toHaveLength(12);
    for (const { id } of SEED_WORKSPACES) {
      expect(await prisma.pipeline.findMany({ where: { workspaceId: id }, select: { name: true } })).toEqual([{ name: 'Sales' }]);
      expect(first.filter((r) => r[0] === id).map((r) => [r[2], r[3], r[4]])).toEqual(
        DEFAULT_PIPELINE.stages.map((st, position) => [st.name, st.type, position]),
      );
    }
    await runSeed(prisma);
    await runSeed(prisma);
    expect(await sales()).toEqual(first);
    // a deleted default is not resurrected
    await prisma.pipeline.updateMany({ where: { workspaceId: WS_ACME }, data: { deletedAt: new Date() } });
    await runSeed(prisma);
    expect(await prisma.pipeline.count({ where: { workspaceId: WS_ACME, deletedAt: null } })).toBe(0);
    expect(await prisma.pipeline.count({ where: { workspaceId: WS_ACME } })).toBe(1);
  });

  it('AC3.8 every workspace has exactly one owner', async () => {
    await runSeed(prisma);
    for (const { id } of SEED_WORKSPACES) {
      expect(await prisma.membership.count({ where: { workspaceId: id, role: 'owner' } })).toBe(1);
    }
  });

  it('AC3.9 refuses to run with NODE_ENV=production and writes nothing', () => {
    const result = runTsx('prisma/seed.ts', {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: process.env['DATABASE_URL'],
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/production/);
    return expect(counts()).resolves.toEqual({ workspaces: 0, users: 0, memberships: 0 });
  }, 30_000);

  it('CRM-019 refuses to run when NODE_ENV is unset and writes nothing', () => {
    const { NODE_ENV: _nodeEnv, ALLOW_SEED: _allowSeed, ...rest } = process.env;
    const result = runTsx('prisma/seed.ts', { ...rest, DATABASE_URL: process.env['DATABASE_URL'] });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Refusing to seed/);
    expect(result.stderr).not.toContain(process.env['DATABASE_URL'] ?? '\0');
    return expect(counts()).resolves.toEqual({ workspaces: 0, users: 0, memberships: 0 });
  }, 30_000);

  it('AC1.23 memberships filtered by workspace contain only that workspace, backed by an index', async () => {
    await runSeed(prisma);
    const globex = await prisma.membership.findMany({ where: { workspaceId: WS_GLOBEX } });
    const acme = await prisma.membership.findMany({ where: { workspaceId: WS_ACME } });
    expect(globex).toHaveLength(2);
    expect(globex.every((m) => m.workspaceId === WS_GLOBEX)).toBe(true);
    expect(acme).toHaveLength(4);
    expect(acme.every((m) => m.workspaceId === WS_ACME)).toBe(true);

    const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'memberships'`;
    expect(indexes.some((i) => /\(workspace_id[,)]/.test(i.indexdef))).toBe(true);
  });
});
