import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { cookieHeader, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';
import { activeStages, invariantViolations, resetPipelines, seedPipeline } from './support/pipelines.js';
import { createTenantFixture, snapshotPipelines, snapshotStages, type TenantFixture, workspaceRequest } from './support/tenancy.js';

type Stage = { id: string; name: string; type: string; position: number | null; updatedAt: string; deletedAt: string | null };
type Pipe = { id: string; name: string; stages: Stage[]; deletedAt: string | null };
const clean = (body: Record<string, unknown>) => ({ ...body, path: undefined, timestamp: undefined, requestId: undefined });
const SALES = [['Lead', 'open', 0], ['Qualified', 'open', 1], ['Proposal', 'open', 2], ['Negotiation', 'open', 3], ['Won', 'won', 4], ['Lost', 'lost', 5]];

/**
 * QA gap-filling for CRM-037 (see docs/work/CRM-037-deals-pipelines/qa-report.md). Scenarios the per-slice specs only touch
 * indirectly: reorder against stale/incomplete/duplicated lists, density across delete/restore sequences, the 10/20 limits
 * and their order against the name check, case-insensitive Cyrillic names on every write path, the last-stage rule, the
 * default "Sales", roles, identical 404s and the stages of a deleted pipeline. Every test prepares its own data.
 */
describe('pipelines and stages QA (CRM-037)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let W: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    W = fx.A.id;
  });
  afterAll(async () => {
    expect(await invariantViolations(prisma)).toEqual([]);
    await fx.cleanup();
    await app.close();
  });
  beforeEach(() => resetPipelines(prisma, [fx.A.id, fx.B.id]));
  afterEach(async () => {
    expect(await invariantViolations(prisma)).toEqual([]);
  });

  type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
  type Who = keyof TenantFixture['actors'] | null;
  const as = (who: Who) => (who ? fx.actors[who] : null);
  const pipes = (who: Who, method: Method, path = '', ws = W) => workspaceRequest(server, as(who), method, ws, `/pipelines${path}`);
  const stg = (who: Who, method: Method, pipeline: string, path = '') => pipes(who, method, `/${pipeline}/stages${path}`);
  const mkPipeline = async (name: string, stages?: unknown[]) => (await pipes('adminA', 'post').send({ name, stages }).expect(201)).body as Pipe;
  const list = async (pipeline: string) => (await stg('memberA', 'get', pipeline).expect(200)).body.items as Stage[];
  const ids = async (pipeline: string) => (await list(pipeline)).map((s) => s.id);
  const nm = async (pipeline: string) => (await list(pipeline)).map((s) => [s.name, s.position]);
  const dense = (names: string[]) => names.map((n, i) => [n, i]);
  const salesId = async () => (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W, name: 'Sales' } })).id;
  const order = (pipeline: string, stageIds: unknown, who: Who = 'adminA') => stg(who, 'put', pipeline, '/order').send({ stageIds });
  const stageNames = (n: number, prefix = 'S') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

  describe('reorder: any list that is not the current set of active stages', () => {
    const REORDER_400 = ['stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry'];

    it('stale (after add), stale (after delete), stale (same size, different set), incomplete, extra and foreign lists answer with one identical 400', async () => {
      const p = await seedPipeline(prisma, W, 'Reorder', ['A', 'B', 'C', 'D']);
      const other = await seedPipeline(prisma, W, 'Other', ['X', 'Y']);
      const foreign = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      const [a, b, c, d] = await ids(p.id);

      const staleAdd = await ids(p.id); // client read 4 stages ...
      await stg('adminA', 'post', p.id).send({ name: 'E' }).expect(201); // ... and someone added a 5th
      const e = (await ids(p.id))[4]!;
      const bodies: Record<string, unknown>[] = [];
      const bad = async (label: string, list: string[]) => {
        const res = await order(p.id, list).expect(400);
        bodies.push({ label, ...clean(res.body) });
        return res;
      };
      await bad('stale-add', staleAdd);
      await bad('incomplete', [a!, b!, c!, e]);
      await bad('extra-foreign-ws', [a!, b!, c!, d!, e, foreign.id]);
      await bad('extra-other-pipeline', [a!, b!, c!, d!, e, other.stages[0]!.id]);
      await bad('swap-with-other-pipeline', [a!, b!, c!, d!, other.stages[0]!.id]);

      const staleDel = await ids(p.id); // client read 5, someone deleted D
      await stg('adminA', 'delete', p.id, `/${d}`).expect(204);
      await bad('stale-delete', staleDel);
      const live = await ids(p.id); // 4 stages: A B C E
      const created = (await stg('adminA', 'post', p.id).send({ name: 'F' }).expect(201)).body as Stage;
      await bad('stale-same-size-other-set', [...live, d!]); // deleted stage instead of F

      for (const x of bodies) expect({ ...x, label: undefined }).toEqual({ ...bodies[0], label: undefined });
      expect(bodies[0]).toMatchObject({ statusCode: 400, error: 'BAD_REQUEST', message: REORDER_400 });
      expect(await nm(p.id)).toEqual(dense(['A', 'B', 'C', 'E', 'F']));
      expect(created.position).toBe(4);
      // the other pipeline and workspace B were never touched by the failed requests
      expect(await nm(other.id)).toEqual(dense(['X', 'Y']));
    });

    it('a duplicated list is a 400 naming stageIds, also for a list as long as the set, and changes nothing (message differs by design: schema vs set check)', async () => {
      const p = await seedPipeline(prisma, W, 'Dups', ['A', 'B', 'C']);
      const [a, b, c] = await ids(p.id);
      const before = await snapshotStages(prisma, W);
      for (const dup of [[a, a, b], [a, b, b, c], [c, c, c], [a, a!.toUpperCase(), b, c]]) {
        const res = await order(p.id, dup).expect(400);
        expect(res.body).toMatchObject({ statusCode: 400, error: 'BAD_REQUEST' });
        expect([res.body.message].flat().join('|')).toMatch(/^stageIds/);
        // never an oracle: neither a 404 nor a message with an id
        expect(JSON.stringify(res.body)).not.toContain(a);
      }
      expect(await snapshotStages(prisma, W)).toEqual(before);
    });

    it('the failure is atomic and exact: a valid permutation applied right after a refused one gives dense positions; other pipelines keep their positions and updatedAt', async () => {
      const p = await seedPipeline(prisma, W, 'Atomic', ['A', 'B', 'C']);
      const other = await seedPipeline(prisma, W, 'Bystander', ['X', 'Y', 'Z']);
      const otherBefore = await list(other.id);
      const [a, b, c] = await ids(p.id);
      await order(p.id, [c, b]).expect(400);
      const res = await order(p.id, [c, b, a]).expect(200);
      expect(res.body.items.map((s: Stage) => [s.name, s.position])).toEqual([['C', 0], ['B', 1], ['A', 2]]);
      expect(await list(other.id)).toEqual(otherBefore);
    });

    it('a restored stage lives at the end, so a pre-restore list is stale (400) and the fresh one works', async () => {
      const p = await seedPipeline(prisma, W, 'Restore', ['A', 'B', 'C']);
      const [a, b, c] = await ids(p.id);
      await stg('adminA', 'delete', p.id, `/${b}`).expect(204);
      const preRestore = await ids(p.id);
      await stg('adminA', 'post', p.id, `/${b}/restore`).expect(200);
      await order(p.id, preRestore).expect(400);
      expect((await order(p.id, [b, c, a]).expect(200)).body.items.map((s: Stage) => s.name)).toEqual(['B', 'C', 'A']);
    });

    it('a reorder of a pipeline in the trash is "Pipeline not found" even for a stale/foreign list', async () => {
      const p = await seedPipeline(prisma, W, 'Trashed', ['A', 'B']);
      const staleIds = await ids(p.id);
      await pipes('adminA', 'delete', `/${p.id}`).expect(204);
      for (const body of [staleIds, [randomUUID()], 'garbage']) {
        const res = await order(p.id, body);
        if (body === 'garbage') expect(res.status).toBe(400);
        else expect(clean(res.body)).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' });
      }
    });
  });

  describe('positions stay dense through delete / restore / insert sequences', () => {
    it('delete first, middle and last, then restore in a different order: every restored stage goes to the end, no holes', async () => {
      const p = await seedPipeline(prisma, W, 'Dense', ['A', 'B', 'C', 'D', 'E', 'F']);
      const s = Object.fromEntries((await list(p.id)).map((x) => [x.name, x.id])) as Record<string, string>;
      await stg('adminA', 'delete', p.id, `/${s.A}`).expect(204);
      expect(await nm(p.id)).toEqual(dense(['B', 'C', 'D', 'E', 'F']));
      await stg('adminA', 'delete', p.id, `/${s.D}`).expect(204);
      expect(await nm(p.id)).toEqual(dense(['B', 'C', 'E', 'F']));
      await stg('adminA', 'delete', p.id, `/${s.F}`).expect(204);
      expect(await nm(p.id)).toEqual(dense(['B', 'C', 'E']));
      expect((await stg('adminA', 'post', p.id, `/${s.D}/restore`).expect(200)).body.position).toBe(3);
      expect((await stg('adminA', 'post', p.id, `/${s.A}/restore`).expect(200)).body.position).toBe(4);
      expect(await nm(p.id)).toEqual(dense(['B', 'C', 'E', 'D', 'A']));
      // insert in the middle, at 0 and past the end after all that
      expect((await stg('adminA', 'post', p.id).send({ name: 'M', position: 2 }).expect(201)).body.position).toBe(2);
      expect((await stg('adminA', 'post', p.id).send({ name: 'Z', position: 19 }).expect(201)).body.position).toBe(6);
      expect(await nm(p.id)).toEqual(dense(['B', 'C', 'M', 'E', 'D', 'A', 'Z']));
      // the trash keeps only F; the deleted row has no position
      const trash = (await stg('adminA', 'get', p.id, '?deleted=only').expect(200)).body.items as Stage[];
      expect(trash.map((x) => [x.name, x.position])).toEqual([['F', null]]);
      // in the database the whole set is 0..n-1 and F is still NULL
      expect(await activeStages(prisma, p.id)).toEqual(dense(['B', 'C', 'M', 'E', 'D', 'A', 'Z']));
    });

    it('delete -> restore cycles of the same stage are repeatable and never leave a gap or a duplicate', async () => {
      const p = await seedPipeline(prisma, W, 'Cycle', ['A', 'B', 'C']);
      const [a] = await ids(p.id);
      for (let i = 0; i < 4; i++) {
        await stg('adminA', 'delete', p.id, `/${a}`).expect(204);
        expect((await stg('adminA', 'post', p.id, `/${a}/restore`).expect(200)).body.position).toBe(2);
        expect((await nm(p.id)).map(([n]) => n)).toHaveLength(3);
      }
      expect(await nm(p.id)).toEqual(dense(['B', 'C', 'A']));
    });

    it('deleting a pipeline and restoring it keeps the stages dense; a stage deleted while the pipeline was in the trash is not possible (404)', async () => {
      const p = await seedPipeline(prisma, W, 'Whole', ['A', 'B', 'C']);
      const [a, b] = await ids(p.id);
      await stg('adminA', 'delete', p.id, `/${a}`).expect(204);
      await pipes('adminA', 'delete', `/${p.id}`).expect(204);
      await stg('adminA', 'delete', p.id, `/${b}`).expect(404);
      await pipes('adminA', 'post', `/${p.id}/restore`).expect(200);
      expect(await nm(p.id)).toEqual(dense(['B', 'C']));
    });
  });

  describe('limits 10 pipelines / 20 stages and the order limit -> name', () => {
    it('at 10 active pipelines: create is a limit 409 (even for a name that is also taken, any case/Cyrillic); rename and stage writes still work; one delete frees exactly one slot', async () => {
      await mkPipeline('Продажі');
      for (let i = 2; i < 10; i++) await mkPipeline(`P${i}`); // Sales + Продажі + 8 = 10
      const limit = 'Pipeline limit reached: at most 10 active pipelines';
      const before = [await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)];
      for (const name of ['New', 'sales', 'ПРОДАЖІ', 'продажі']) {
        expect((await pipes('adminA', 'post').send({ name }).expect(409)).body).toMatchObject({ statusCode: 409, message: limit });
      }
      expect([await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)]).toEqual(before);
      const p5 = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W, name: 'P5' } })).id;
      await pipes('adminA', 'patch', `/${p5}`).send({ name: 'Renamed' }).expect(200); // rename is not a new slot
      await stg('adminA', 'post', p5).send({ name: 'Extra' }).expect(201);
      await pipes('adminA', 'delete', `/${p5}`).expect(204);
      await mkPipeline('Fresh');
      await pipes('adminA', 'post').send({ name: 'One more' }).expect(409);
    });

    it('restore at the limit is a limit 409 (before the name); after freeing a slot the restore works; a taken name stays a 409', async () => {
      const gone = await mkPipeline('Archive');
      await pipes('adminA', 'delete', `/${gone.id}`).expect(204);
      for (let i = 1; i < 10; i++) await mkPipeline(`P${i}`); // Sales + 9 = 10
      expect((await pipes('adminA', 'post', `/${gone.id}/restore`).expect(409)).body.message).toBe('Pipeline limit reached: at most 10 active pipelines');
      await mkPipeline('x').catch(() => undefined); // 11th must not be possible
      expect(await prisma.pipeline.count({ where: { workspaceId: W, deletedAt: null } })).toBe(10);
      const p1 = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W, name: 'P1' } })).id;
      await pipes('adminA', 'delete', `/${p1}`).expect(204);
      await pipes('adminA', 'post').send({ name: 'ARCHIVE' }).expect(201); // takes the name while "Archive" is deleted
      await pipes('adminA', 'delete', `/${(await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W, name: 'P2' } })).id}`).expect(204);
      expect((await pipes('adminA', 'post', `/${gone.id}/restore`).expect(409)).body.message).toBe('Pipeline name already exists');
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: gone.id } })).deletedAt).not.toBeNull();
    });

    it('at 20 stages: create (also with a position) is a limit 409 that moves nothing; PATCH and reorder still work; delete + create + restore never exceeds 20', async () => {
      const p = await seedPipeline(prisma, W, 'Twenty', stageNames(20));
      const limit = 'Stage limit reached: at most 20 active stages per pipeline';
      const before = await snapshotStages(prisma, W);
      for (const body of [{ name: 'New' }, { name: 'New', position: 0 }, { name: 's0' }, { name: 'S0', position: 19 }]) {
        expect((await stg('adminA', 'post', p.id).send(body).expect(409)).body).toMatchObject({ statusCode: 409, message: limit });
      }
      expect(await snapshotStages(prisma, W)).toEqual(before);
      const all = await list(p.id);
      await stg('adminA', 'patch', p.id, `/${all[3]!.id}`).send({ name: 'Renamed', type: 'won' }).expect(200);
      await order(p.id, all.map((s) => s.id).reverse()).expect(200);
      await stg('adminA', 'delete', p.id, `/${all[0]!.id}`).expect(204);
      await stg('adminA', 'post', p.id).send({ name: 'Replacement', position: 0 }).expect(201);
      expect((await stg('adminA', 'post', p.id, `/${all[0]!.id}/restore`).expect(409)).body.message).toBe(limit);
      expect(await list(p.id)).toHaveLength(20);
    });

    it('at the stage limit with a taken name: limit wins on create, restore and (for the name) PATCH is unaffected by the limit', async () => {
      const p = await seedPipeline(prisma, W, 'Mixed', stageNames(20));
      const [first] = await list(p.id);
      await stg('adminA', 'delete', p.id, `/${first!.id}`).expect(204);
      await stg('adminA', 'post', p.id).send({ name: 'S0' }).expect(201); // name of the deleted stage is free now
      const res = await stg('adminA', 'post', p.id, `/${first!.id}/restore`).expect(409);
      expect(res.body.message).toBe('Stage limit reached: at most 20 active stages per pipeline'); // not "name already exists"
      expect((await stg('adminA', 'patch', p.id, `/${(await list(p.id))[1]!.id}`).send({ name: 's0' }).expect(409)).body.message).toBe('Stage name already exists');
    });

    it('a pipeline created with 20 stages is fine, with 21 is a 400 and creates nothing', async () => {
      const ok = await mkPipeline('Max', stageNames(20).map((name) => ({ name })));
      expect(ok.stages).toHaveLength(20);
      const count = await prisma.pipeline.count({ where: { workspaceId: W } });
      const res = await pipes('adminA', 'post').send({ name: 'TooMany', stages: stageNames(21).map((name) => ({ name })) }).expect(400);
      expect([res.body.message].flat().join('|')).toMatch(/^stages/);
      expect(await prisma.pipeline.count({ where: { workspaceId: W } })).toBe(count);
    });
  });

  describe('names are unique case-insensitively, Cyrillic included, on every write path', () => {
    const PAIRS: [string, string][] = [['Продажі', 'ПРОДАЖІ'], ['ґанок Їжак', 'Ґанок їжак'], ['Угода №1', 'УГОДА №1'], ['Éclair', 'éCLAIR']];

    it.each(PAIRS)('pipeline "%s" vs "%s": create, rename and restore', async (lower, upper) => {
      const a = await mkPipeline(lower);
      await pipes('adminA', 'post').send({ name: upper }).expect(409);
      await pipes('adminA', 'post').send({ name: ` ${upper.toLowerCase()} ` }).expect(409);
      const b = await mkPipeline('Other');
      expect((await pipes('adminA', 'patch', `/${b.id}`).send({ name: upper }).expect(409)).body.message).toBe('Pipeline name already exists');
      // the pipeline itself may change only the case
      expect((await pipes('adminA', 'patch', `/${a.id}`).send({ name: upper }).expect(200)).body.name).toBe(upper);
      // after a delete the name is free, and restoring the old one then conflicts
      await pipes('adminA', 'delete', `/${a.id}`).expect(204);
      await mkPipeline(lower);
      expect((await pipes('adminA', 'post', `/${a.id}/restore`).expect(409)).body.message).toBe('Pipeline name already exists');
    });

    it.each(PAIRS)('stage "%s" vs "%s": create, rename and restore', async (lower, upper) => {
      const p = await seedPipeline(prisma, W, 'Names', ['Base', 'Other']);
      const [base, other] = await ids(p.id);
      await stg('adminA', 'patch', p.id, `/${base}`).send({ name: lower }).expect(200);
      expect((await stg('adminA', 'post', p.id).send({ name: upper }).expect(409)).body.message).toBe('Stage name already exists');
      expect((await stg('adminA', 'patch', p.id, `/${other}`).send({ name: upper }).expect(409)).body.message).toBe('Stage name already exists');
      expect((await stg('adminA', 'patch', p.id, `/${base}`).send({ name: upper }).expect(200)).body.name).toBe(upper);
      await stg('adminA', 'delete', p.id, `/${base}`).expect(204);
      await stg('adminA', 'post', p.id).send({ name: lower }).expect(201);
      expect((await stg('adminA', 'post', p.id, `/${base}/restore`).expect(409)).body.message).toBe('Stage name already exists');
      // the same name in a sibling pipeline and in another workspace is not a conflict
      const sibling = await seedPipeline(prisma, W, 'Sibling', ['Base']);
      await stg('adminA', 'post', sibling.id).send({ name: lower }).expect(201);
    });

    it('a stage name lookalike that differs by more than case is NOT a conflict (no accidental normalisation)', async () => {
      const p = await seedPipeline(prisma, W, 'Distinct', ['Продажі']);
      await stg('adminA', 'post', p.id).send({ name: 'Продажі 2' }).expect(201);
      await stg('adminA', 'post', p.id).send({ name: 'Продажi' }).expect(201); // Latin "i" instead of Cyrillic "і"
      expect(await list(p.id)).toHaveLength(3);
    });
  });

  describe('the last stage of a pipeline', () => {
    it('can not be deleted whichever way the pipeline got there; after a restore the other one can go', async () => {
      const p = await mkPipeline('Lonely', [{ name: 'One' }, { name: 'Two' }, { name: 'Three' }]);
      const [one, two, three] = p.stages.map((s) => s.id);
      await stg('adminA', 'delete', p.id, `/${one}`).expect(204);
      await stg('adminA', 'delete', p.id, `/${two}`).expect(204);
      const before = await snapshotStages(prisma, W);
      const res = await stg('adminA', 'delete', p.id, `/${three}`).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: 'Pipeline must keep at least one stage' });
      expect(await snapshotStages(prisma, W)).toEqual(before);
      await stg('adminA', 'post', p.id, `/${one}/restore`).expect(200);
      await stg('adminA', 'delete', p.id, `/${three}`).expect(204);
      await stg('adminA', 'delete', p.id, `/${one}`).expect(409);
      expect(await nm(p.id)).toEqual([['One', 0]]);
    });

    it('a single-stage pipeline: member 403 and a stranger 404 win over the 409; owner gets the same 409 as admin', async () => {
      const p = await mkPipeline('Solo', [{ name: 'Only' }]);
      const only = p.stages[0]!.id;
      await stg('memberA', 'delete', p.id, `/${only}`).expect(403);
      await stg('outsider', 'delete', p.id, `/${only}`).expect(404);
      await stg('ownerA', 'delete', p.id, `/${only}`).expect(409);
      await stg('adminA', 'delete', p.id, `/${only}`).expect(409);
      // the stage can still be renamed and the pipeline deleted as a whole
      await stg('adminA', 'patch', p.id, `/${only}`).send({ name: 'Renamed' }).expect(200);
      await pipes('adminA', 'delete', `/${p.id}`).expect(204);
    });
  });

  describe('default "Sales"', () => {
    it('a registered user and a second workspace of that user each get their own Sales with the six stages; ids are distinct and the stages belong to the right workspace', async () => {
      const email = `qa+${randomUUID()}.crm037@example.test`;
      const creds = await register(server, email);
      const cookie = cookieHeader(creds);
      const me = (await request(server).get('/v1/auth/me').set('Cookie', cookie).expect(200)).body;
      const personal = me.workspaces[0].id as string;
      const second = (await request(server).post('/v1/workspaces').set('Cookie', cookie).send({ name: 'Second' }).expect(201)).body.id as string;
      const sets = [];
      for (const ws of [personal, second]) {
        const items = (await request(server).get(`/v1/workspaces/${ws}/pipelines`).set('Cookie', cookie).expect(200)).body.items as Pipe[];
        expect(items).toHaveLength(1);
        expect(items[0]!.name).toBe('Sales');
        expect(items[0]!.stages.map((s) => [s.name, s.type, s.position])).toEqual(SALES);
        sets.push(items[0]!.id, ...items[0]!.stages.map((s) => s.id));
        expect(await prisma.stage.count({ where: { pipelineId: items[0]!.id, workspaceId: ws } })).toBe(6);
      }
      expect(new Set(sets).size).toBe(14);
      // the owner can read it with a registration-time session; Sales of one workspace is invisible in the other
      await request(server).get(`/v1/workspaces/${personal}/pipelines/${sets[7]}`).set('Cookie', cookie).expect(404);
    });

    it('a new workspace has no extra pipelines when the user creates a pipeline in another workspace (no cross-seeding)', async () => {
      const before = await prisma.pipeline.count();
      const creds = await register(server, `qa+${randomUUID()}.crm037@example.test`);
      expect(await prisma.pipeline.count()).toBe(before + 1);
      const ws = (await request(server).get('/v1/auth/me').set('Cookie', cookieHeader(creds)).expect(200)).body.workspaces[0].id;
      expect(await prisma.stage.count({ where: { workspaceId: ws } })).toBe(6);
    });
  });

  describe('roles: member reads, admin and owner write, others are blind', () => {
    it('member: every read 200, every write 403 and the database is unchanged; admin and owner both succeed through the same routes', async () => {
      const p = await seedPipeline(prisma, W, 'Roles', ['A', 'B', 'C']);
      const [a, b, c] = await ids(p.id);
      const before = [await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)];
      const writes: [Method, string, unknown][] = [
        ['post', '', { name: 'N' }], ['patch', `/${p.id}`, { name: 'N' }], ['delete', `/${p.id}`, undefined], ['post', `/${p.id}/restore`, undefined],
        ['post', `/${p.id}/stages`, { name: 'N' }], ['put', `/${p.id}/stages/order`, { stageIds: [c, b, a] }], ['patch', `/${p.id}/stages/${a}`, { name: 'N' }],
        ['delete', `/${p.id}/stages/${a}`, undefined], ['post', `/${p.id}/stages/${a}/restore`, undefined],
      ];
      for (const [method, path, body] of writes) {
        const res = body === undefined ? await pipes('memberA', method, path) : await pipes('memberA', method, path).send(body as object);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(res.body).toMatchObject({ statusCode: 403, error: 'FORBIDDEN', message: 'Insufficient role' });
      }
      expect([await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)]).toEqual(before);
      for (const path of ['', `/${p.id}`, `/${p.id}/stages`]) await pipes('memberA', 'get', path).expect(200);
      for (const path of ['?deleted=only', `/${p.id}/stages?deleted=only`]) await pipes('memberA', 'get', path).expect(403);
      for (const who of ['adminA', 'ownerA'] as const) {
        const n = await pipes(who, 'post').send({ name: `By ${who}` }).expect(201);
        await pipes(who, 'patch', `/${n.body.id}`).send({ name: `Renamed ${who}` }).expect(200);
        await stg(who, 'post', n.body.id).send({ name: 'Extra' }).expect(201);
        await order(n.body.id, (await ids(n.body.id)).reverse(), who).expect(200);
        await stg(who, 'get', n.body.id, '?deleted=only').expect(200);
        await pipes(who, 'delete', `/${n.body.id}`).expect(204);
        await pipes(who, 'post', `/${n.body.id}/restore`).expect(200);
      }
    });
  });

  describe('one 404 whatever the reason', () => {
    it('unknown, malformed, foreign-workspace and deleted pipeline ids give a byte-identical body on every route with :pipelineId (a stranger is told nothing more)', async () => {
      const gone = await seedPipeline(prisma, W, 'Gone', ['A', 'B']);
      await pipes('adminA', 'delete', `/${gone.id}`).expect(204);
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      const fstage = await prisma.stage.findFirstOrThrow({ where: { pipelineId: foreign.id } });
      const sid = randomUUID();
      const routes = (p: string): [Method, string, object | undefined][] => [
        ['get', `/${p}`, undefined], ['patch', `/${p}`, { name: 'x' }], ['delete', `/${p}`, undefined], ['post', `/${p}/restore`, undefined],
        ['get', `/${p}/stages`, undefined], ['post', `/${p}/stages`, { name: 'x' }], ['put', `/${p}/stages/order`, { stageIds: [sid] }],
        ['patch', `/${p}/stages/${sid}`, { name: 'x' }], ['delete', `/${p}/stages/${sid}`, undefined], ['post', `/${p}/stages/${fstage.id}/restore`, undefined],
      ];
      const seen = new Set<string>();
      for (const p of [randomUUID(), 'abc', '%00', `${randomUUID()}x`, foreign.id, gone.id]) {
        for (const [method, path, body] of routes(encodeURIComponent(p) === p ? p : encodeURIComponent(p))) {
          if (p === gone.id && path === `/${p}/restore`) continue; // restoring a deleted pipeline is the one legal call
          const res = body ? await pipes('adminA', method, path).send(body) : await pipes('adminA', method, path);
          expect(res.status, `${method} ${path}`).toBe(404);
          seen.add(JSON.stringify({ ...clean(res.body), method: undefined }));
        }
      }
      expect([...seen]).toHaveLength(1);
      expect(JSON.parse([...seen][0]!)).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' });
    });

    it('every stage route of a deleted pipeline, including the trash and restore of an already deleted stage, is "Pipeline not found" (never "Stage not found", never 200)', async () => {
      const p = await seedPipeline(prisma, W, 'Doomed', ['A', 'B', 'C']);
      const [a, b] = await ids(p.id);
      await stg('adminA', 'delete', p.id, `/${b}`).expect(204);
      await pipes('adminA', 'delete', `/${p.id}`).expect(204);
      const before = [await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)];
      const cases: [Who, Method, string, object | undefined][] = [
        ['adminA', 'get', '', undefined], ['adminA', 'get', '?deleted=only', undefined], ['ownerA', 'get', '?deleted=only', undefined],
        ['adminA', 'post', '', { name: 'N' }], ['adminA', 'put', '/order', { stageIds: [a] }], ['adminA', 'patch', `/${a}`, { name: 'N' }],
        ['adminA', 'delete', `/${a}`, undefined], ['adminA', 'post', `/${b}/restore`, undefined], ['adminA', 'delete', `/${b}`, undefined], ['memberA', 'get', '', undefined],
      ];
      for (const [who, method, path, body] of cases) {
        const r = stg(who, method, p.id, path);
        const res = body ? await r.send(body) : await r;
        expect(res.status, `${who} ${method} ${path}`).toBe(404);
        expect(clean(res.body)).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' });
      }
      expect([await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)]).toEqual(before);
      // after the restore the data is exactly as it was: B still deleted, A and C dense
      await pipes('adminA', 'post', `/${p.id}/restore`).expect(200);
      expect(await nm(p.id)).toEqual(dense(['A', 'C']));
      expect(((await stg('adminA', 'get', p.id, '?deleted=only').expect(200)).body.items as Stage[]).map((s) => s.name)).toEqual(['B']);
    });

    it('a stage id of another pipeline / another workspace / a deleted stage is one identical "Stage not found" on patch, delete and restore', async () => {
      const p = await seedPipeline(prisma, W, 'Mine', ['A', 'B']);
      const sibling = await seedPipeline(prisma, W, 'Sibling', ['X', 'Y']);
      const foreign = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      const [a, b] = await ids(p.id);
      await stg('adminA', 'delete', p.id, `/${a}`).expect(204);
      const seen = new Set<string>();
      for (const id of [randomUUID(), 'abc', sibling.stages[0]!.id, foreign.id]) {
        for (const [method, path, body] of [['patch', `/${id}`, { name: 'x' }], ['delete', `/${id}`, undefined], ['post', `/${id}/restore`, undefined]] as const) {
          const res = body ? await stg('adminA', method, p.id, path).send(body) : await stg('adminA', method, p.id, path);
          expect(res.status).toBe(404);
          seen.add(JSON.stringify(clean(res.body)));
        }
      }
      for (const [method, path, body] of [['patch', `/${a}`, { name: 'x' }], ['delete', `/${a}`, undefined], ['post', `/${b}/restore`, undefined]] as const) {
        const res = body ? await stg('adminA', method, p.id, path).send(body) : await stg('adminA', method, p.id, path);
        expect(res.status).toBe(404);
        seen.add(JSON.stringify(clean(res.body)));
      }
      expect([...seen]).toHaveLength(1);
      expect(JSON.parse([...seen][0]!)).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', message: 'Stage not found' });
    });
  });

  describe('error format', () => {
    it('400, 403, 404 and 409 of the new routes carry { statusCode, error, message, path, timestamp }', async () => {
      const p = await salesId();
      const res = [
        await pipes('adminA', 'post').send({}).expect(400),
        await pipes('memberA', 'post').send({ name: 'x' }).expect(403),
        await pipes('adminA', 'get', `/${randomUUID()}`).expect(404),
        await pipes('adminA', 'post').send({ name: 'sales' }).expect(409),
        await order(p, [randomUUID()]).expect(400),
      ];
      for (const r of res) {
        expect(Object.keys(r.body).sort()).toEqual(['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp']);
        expect(r.body.statusCode).toBe(r.status);
        expect(Number.isNaN(Date.parse(r.body.timestamp))).toBe(false);
        expect(r.body.path).toContain(`/v1/workspaces/${W}/pipelines`);
        expect(r.headers['cache-control']).toBe('no-store');
      }
    });
  });
});
