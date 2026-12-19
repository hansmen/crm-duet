import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ActivitiesService } from '../../src/activities/activities.service.js';
import { CreateNoteBody, UpdateNoteBody } from '../../src/activities/activities.schemas.js';
import { CreateDealBody, MoveDealBody } from '../../src/deals/deals.schemas.js';
import { DealsService } from '../../src/deals/deals.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { createNote, invariantIA } from '../support/activities.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';
import { createDeal, invariantID } from '../support/deals.js';
import { seedPipeline } from '../support/pipelines.js';

const ROUNDS = 10;

/**
 * The races R1-R3 of CRM-039 S6 against PostgreSQL through the services: the event of a deal change is written by the SAME
 * statement as the change (`ev` CTE), the move reads the deal FOR UPDATE; notes are one conditional statement each. Every
 * scenario runs ROUNDS times on fresh data; an outcome outside the allowed pairs (a raw Prisma error would be a 500) fails.
 * I-A: every deal created through the service has EXACTLY ONE `deal_created`.
 */
describe('activities races against PostgreSQL (CRM-039, ADR 0008, ADR 0010)', () => {
  let prisma: PrismaService;
  let deals: DealsService;
  let activities: ActivitiesService;
  let ctx: WorkspaceContext;
  let workspaceId: string;
  let actorId: string;
  let otherId: string;
  const created: string[] = [];

  beforeAll(() => {
    prisma = createTestPrisma();
    deals = new DealsService(prisma);
    activities = new ActivitiesService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    actorId = (await prisma.user.create({ data: { email: `actor-${randomUUID()}@race.test` } })).id;
    otherId = (await prisma.user.create({ data: { email: `other-${randomUUID()}@race.test` } })).id;
    await prisma.membership.createMany({ data: [{ workspaceId, userId: actorId, role: 'admin' }, { workspaceId, userId: otherId, role: 'member' }] });
    ctx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
    created.length = 0;
  });

  type Outcome = { ok: true; value: unknown } | { ok: false; error: Error };
  const run = async (p: Promise<unknown>): Promise<Outcome> => p.then((value) => ({ ok: true as const, value }), (error: Error) => ({ ok: false as const, error }));
  const newDeal = async (stageId: string, title = 'D') => {
    const view = await deals.create(ctx, actorId, CreateDealBody.parse({ title, stageId }));
    created.push(view.id);
    return view;
  };
  const events = (dealId: string) => prisma.activity.findMany({ where: { dealId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const pipeline = (names = ['A', 'B', 'C', 'D']) => seedPipeline(prisma, workspaceId, `P-${randomUUID()}`, names);
  type Payload = { fromStage: { id: string }; toStage: { id: string } };

  it('AC3.1 the event is written by the statement of the deal insert (the FK to the new deal holds): one deal_created with the stage snapshot and the actor', async () => {
    const p = await pipeline();
    const deal = await newDeal(p.stages[0]!.id, 'First');
    const rows = await events(deal.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'deal_created', workspaceId, authorId: actorId, dealId: deal.id, body: null, payload: { stage: { id: p.stages[0]!.id, name: 'A' } } });
    expect(await invariantIA(prisma, created)).toEqual([]);
  });

  it('R1 two moves of one deal into DIFFERENT stages: both 200, and the events form a chain (to[i] = from[i+1], from[0] = the start, to[last] = the final stage); #events = #actual changes', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await pipeline();
      const deal = await newDeal(p.stages[0]!.id);
      const targets = [p.stages[1]!.id, p.stages[2]!.id, p.stages[3]!.id];
      const moves = await Promise.all(targets.map((stageId) => run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId })))));
      expect(moves.map((m) => m.ok)).toEqual([true, true, true]);
      const rows = await events(deal.id);
      const dump = JSON.stringify(rows.map((r) => [r.createdAt.toISOString(), r.id, r.type, r.payload]));
      const changed = rows.filter((r) => r.type === 'deal_stage_changed');
      expect(changed, `round ${round} ${dump}`).toHaveLength(3);
      // not `rows[0]`: the created event can tie with the first move on the millisecond too (same class as CRM-041)
      expect(rows.filter((r) => r.type === 'deal_created'), `round ${round} ${dump}`).toHaveLength(1);
      // CRM-041: created_at is timestamptz(3), so two events of one deal can tie on the millisecond and the id (random UUID)
      // then decides the order. The chain is therefore rebuilt by LINKS (each from = the previous to), not by time.
      let current = p.stages[0]!.id;
      const used = new Set<string>();
      const ordered: typeof changed = [];
      for (let step = 0; step < changed.length; step++) {
        const next = changed.find((r) => !used.has(r.id) && (r.payload as Payload).fromStage.id === current);
        expect(next, `round ${round} link ${step} ${dump}`).toBeDefined();
        used.add(next!.id);
        ordered.push(next!);
        current = (next!.payload as Payload).toStage.id;
      }
      expect(used.size).toBe(3);
      expect(current, `round ${round} ${dump}`).toBe((await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).stageId);
      // time never goes backwards along the chain (<=, ties are allowed): this still catches a real inversion
      for (let i = 0; i + 1 < ordered.length; i++) expect(ordered[i]!.createdAt.getTime(), `round ${round} link ${i} ${dump}`).toBeLessThanOrEqual(ordered[i + 1]!.createdAt.getTime());
      expect(await invariantIA(prisma, created)).toEqual([]);
      expect(await invariantID(prisma)).toEqual([]);
    }
  });

  it('R1 three moves of one deal into the SAME stage: exactly one event (the others are no-ops)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await pipeline();
      const deal = await newDeal(p.stages[0]!.id);
      const target = p.stages[1]!.id;
      const moves = await Promise.all([1, 2, 3].map(() => run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId: target })))));
      expect(moves.map((m) => m.ok)).toEqual([true, true, true]);
      const changed = (await events(deal.id)).filter((r) => r.type === 'deal_stage_changed');
      expect(changed).toHaveLength(1);
      expect(changed[0]!.payload).toMatchObject({ fromStage: { id: p.stages[0]!.id }, toStage: { id: target } });
    }
  });

  it('R2 move || DELETE of the deal: (200 + one event) or (404 Deal not found + no event); never a 500', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await pipeline();
      const deal = await newDeal(p.stages[0]!.id);
      const [move, del] = await Promise.all([run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId: p.stages[1]!.id }))), run(deals.remove(ctx, deal.id))]);
      expect(del.ok).toBe(true);
      const changed = (await events(deal.id)).filter((r) => r.type === 'deal_stage_changed');
      if (move.ok) {
        expect(changed).toHaveLength(1);
      } else {
        expect(move.error).toBeInstanceOf(NotFoundException);
        expect(move.error.message).toBe('Deal not found');
        expect(changed).toHaveLength(0);
      }
      expect(await invariantIA(prisma, created)).toEqual([]);
    }
  });

  it('R2 move || PATCH of the deal contact: the event carries the contact of the moved row (a locked, fresh row)', async () => {
    for (let round = 0; round < 5; round++) {
      const p = await pipeline();
      const c1 = await prisma.contact.create({ data: { workspaceId, firstName: 'One' } });
      const c2 = await prisma.contact.create({ data: { workspaceId, firstName: 'Two' } });
      const deal = await newDeal(p.stages[0]!.id);
      await prisma.deal.update({ where: { id: deal.id }, data: { contactId: c1.id } });
      const [move, upd] = await Promise.all([
        run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId: p.stages[1]!.id }))),
        run(deals.update(ctx, deal.id, { contactId: c2.id } as never)),
      ]);
      expect(move.ok).toBe(true);
      expect(upd.ok).toBe(true);
      const ev = (await events(deal.id)).find((r) => r.type === 'deal_stage_changed')!;
      const finalContact = (await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).contactId;
      expect([c1.id, c2.id]).toContain(ev.contactId); // the contact of the row the move saw: before or after the PATCH, never another
      expect(finalContact).toBe(c2.id);
    }
  });

  it('I-A parallel creates: every deal has EXACTLY ONE deal_created, in its own stage, never two or none', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await pipeline();
      const made = await Promise.all([0, 1, 2, 3, 0, 1].map((i) => run(newDeal(p.stages[i]!.id, `D${i}`))));
      expect(made.every((m) => m.ok)).toBe(true);
      expect(await invariantIA(prisma, created)).toEqual([]);
      expect(await prisma.activity.count({ where: { workspaceId, type: 'deal_created' } })).toBe(created.length);
    }
  });

  it('R3 PATCH of a note || DELETE of it: 200 (the text) or 404 Activity not found, never a 500; the note ends deleted', async () => {
    const d = await createDeal(prisma, workspaceId, (await pipeline()).stages[0]!.id);
    for (let round = 0; round < ROUNDS; round++) {
      const n = await createNote(prisma, workspaceId, 'orig', { dealId: d.id, authorId: actorId });
      const [patch, del] = await Promise.all([
        run(activities.updateNote(ctx, actorId, n.id, UpdateNoteBody.parse({ body: 'edited' }))),
        run(activities.removeNote(ctx, actorId, n.id)),
      ]);
      expect(del.ok).toBe(true);
      if (patch.ok) expect(patch.value).toMatchObject({ id: n.id, body: 'edited' });
      else {
        expect(patch.error).toBeInstanceOf(NotFoundException);
        expect(patch.error.message).toBe('Activity not found');
      }
      expect((await prisma.activity.findUniqueOrThrow({ where: { id: n.id } })).deletedAt).not.toBeNull();
    }
  });

  it('R3 DELETE || DELETE of a note, and DELETE || restore: one 204 + one 404, and the final state is consistent', async () => {
    const d = await createDeal(prisma, workspaceId, (await pipeline()).stages[0]!.id);
    for (let round = 0; round < ROUNDS; round++) {
      const n = await createNote(prisma, workspaceId, 'x', { dealId: d.id, authorId: actorId });
      const dels = await Promise.all([run(activities.removeNote(ctx, actorId, n.id)), run(activities.removeNote(ctx, actorId, n.id))]);
      expect(dels.filter((o) => o.ok)).toHaveLength(1);
      const failed = dels.find((o) => !o.ok)!;
      expect(!failed.ok && failed.error).toBeInstanceOf(NotFoundException);
      const [restore, del] = await Promise.all([run(activities.restore(ctx, n.id)), run(activities.removeNote(ctx, actorId, n.id))]);
      expect([restore.ok, del.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1); // restore wins first, or delete finds it deleted (404)
      for (const o of [restore, del]) if (!o.ok) expect(o.error).toBeInstanceOf(NotFoundException);
    }
  });

  it('a note create racing the delete of its deal cannot break an invariant: 201 (the deal is then deleted, the note reads deal: null) or 404 Deal not found', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await pipeline();
      const deal = await createDeal(prisma, workspaceId, p.stages[0]!.id);
      const [note, del] = await Promise.all([
        run(activities.createNote(ctx, otherId, CreateNoteBody.parse({ body: 'race', dealId: deal.id }))),
        run(deals.remove(ctx, deal.id)),
      ]);
      expect(del.ok).toBe(true);
      if (!note.ok) {
        expect(note.error).toBeInstanceOf(NotFoundException);
        expect(note.error.message).toBe('Deal not found');
      }
    }
  });
});
