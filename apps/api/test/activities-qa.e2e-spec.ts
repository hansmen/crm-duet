import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createNote } from './support/activities.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import {
  createTenantFixture,
  type TenantFixture,
  workspaceRequest,
} from './support/tenancy.js';

type Feed = {
  items: { id: string; type: string; body: string | null }[];
  nextCursor: string | null;
  limit: number;
};

/** QA gaps of CRM-039 on top of activities.e2e / activities-isolation.e2e: error envelope, code points, trash of contact/company, hostile cursors. */
describe('activities QA gaps (CRM-039)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let W: string;
  let lead: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    W = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    lead = (
      await prisma.stage.findFirstOrThrow({
        where: { workspaceId: W, name: 'Lead', deletedAt: null },
      })
    ).id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    const both = { in: [fx.A.id, fx.B.id] };
    await prisma.activity.deleteMany({ where: { workspaceId: both } });
    await prisma.deal.deleteMany({ where: { workspaceId: both } });
    await prisma.contact.deleteMany({ where: { workspaceId: both } });
    await prisma.company.deleteMany({ where: { workspaceId: both } });
  });

  const api = (
    actor: keyof TenantFixture['actors'],
    method: 'get' | 'post' | 'patch' | 'delete',
    path = '',
  ) =>
    workspaceRequest(server, fx.actors[actor], method, W, `/activities${path}`);
  const feed = async (
    q: string,
    actor: keyof TenantFixture['actors'] = 'memberA',
  ) => (await api(actor, 'get', `?${q}`).expect(200)).body as Feed;
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');

  it('error envelope { statusCode, error, message, path, timestamp } on 400 / 403 / 404 / 409 of the activity routes', async () => {
    const d = await createDeal(prisma, W, lead, 'D');
    const n = await createNote(prisma, W, 'x', {
      dealId: d.id,
      authorId: fx.actors.memberA.userId,
    });
    const ev = await prisma.activity.create({
      data: {
        workspaceId: W,
        type: 'deal_created',
        dealId: d.id,
        payload: { stage: { id: lead, name: 'Lead' } },
      } as never,
    });
    const cases = [
      [await api('memberA', 'get').expect(400), 400],
      [
        await api('memberA', 'get', `?dealId=${d.id}&deleted=only`).expect(403),
        403,
      ],
      [
        await api('memberA', 'patch', `/${randomUUID()}`)
          .send({ body: 'y' })
          .expect(404),
        404,
      ],
      [
        await api('memberA', 'patch', `/${ev.id}`)
          .send({ body: 'y' })
          .expect(409),
        409,
      ],
      [
        await api('adminA', 'patch', `/${n.id}`)
          .send({ body: 'y' })
          .expect(403),
        403,
      ],
    ] as const;
    for (const [res, code] of cases) {
      expect(Object.keys(res.body).sort()).toEqual([
        'error',
        'message',
        'path',
        'requestId',
        'statusCode',
        'timestamp',
      ]);
      expect(res.body.statusCode).toBe(code);
      expect(res.body.path).toContain('/activities');
      expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
    }
  });

  it('body limit counts code points: 5000 astral emoji are fine, 5001 are a 400; ZWJ, newline and tab survive', async () => {
    const d = await createDeal(prisma, W, lead, 'D');
    await api('memberA', 'post')
      .send({ body: '😀'.repeat(5000), dealId: d.id })
      .expect(201);
    await api('memberA', 'post')
      .send({ body: '😀'.repeat(5001), dealId: d.id })
      .expect(400);
    const text = 'a\n\tb \u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const res = await api('memberA', 'post')
      .send({ body: text, dealId: d.id })
      .expect(201);
    expect(res.body.body).toBe(text);
    await api('memberA', 'patch', `/${res.body.id}`)
      .send({ body: '   ' })
      .expect(400);
    expect(
      (await prisma.activity.findFirstOrThrow({ where: { id: res.body.id } }))
        .body,
    ).toBe(text);
  });

  it('the trash works for contact and company feeds too, pages with a cursor, and restore returns the note to its old position', async () => {
    const c = await prisma.contact.create({
      data: { workspaceId: W, firstName: 'C' },
    });
    const co = await prisma.company.create({
      data: { workspaceId: W, name: 'Co' },
    });
    const t0 = Date.now() - 60_000;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(
        (
          await createNote(prisma, W, `n${i}`, {
            contactId: c.id,
            companyId: co.id,
            createdAt: new Date(t0 + i * 1000),
          })
        ).id,
      );
    for (const id of ids) await api('adminA', 'delete', `/${id}`).expect(204);
    for (const q of [`contactId=${c.id}`, `companyId=${co.id}`]) {
      expect((await feed(q)).items).toEqual([]);
      const p1 = await feed(`${q}&deleted=only&limit=2`, 'adminA');
      expect(p1.items.map((i) => i.id)).toEqual([ids[2], ids[1]]);
      const p2 = await feed(
        `${q}&deleted=only&limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`,
        'ownerA',
      );
      expect(p2.items.map((i) => i.id)).toEqual([ids[0]]);
      expect(p2.nextCursor).toBeNull();
    }
    await api('adminA', 'post', `/${ids[1]}/restore`).expect(200);
    await api('adminA', 'post', `/${ids[0]}/restore`).expect(200);
    expect((await feed(`contactId=${c.id}`)).items.map((i) => i.id)).toEqual([
      ids[1],
      ids[0],
    ]);
    expect(
      (await feed(`companyId=${co.id}&deleted=only`, 'adminA')).items.map(
        (i) => i.id,
      ),
    ).toEqual([ids[2]]);
  });

  it('hostile but well-formed cursors never give a 500; a cursor of one target and mode is only a position in another', async () => {
    const d = await createDeal(prisma, W, lead, 'D');
    const c = await prisma.contact.create({
      data: { workspaceId: W, firstName: 'C' },
    });
    const mine = await createNote(prisma, W, 'mine', { dealId: d.id });
    const other = await createNote(prisma, W, 'other', { contactId: c.id });
    const i = randomUUID();
    for (const t of [
      '0001-01-01T00:00:00.000Z',
      '9999-12-31T23:59:59.999Z',
      '2999-12-31T23:59:59.999Z',
      '+275760-09-13T00:00:00.000Z',
      '2026-12-17T10:00:00+02:00',
      '2026-12-17',
    ]) {
      const res = await api(
        'memberA',
        'get',
        `?dealId=${d.id}&cursor=${enc({ v: 1, t, i })}`,
      );
      expect([200, 400]).toContain(res.status);
      if (res.status === 400)
        expect([res.body.message].flat()).toEqual(['cursor: Invalid cursor']);
    }
    // future position: everything older is returned; far past: nothing
    expect(
      (
        await feed(
          `dealId=${d.id}&cursor=${enc({ v: 1, t: '2999-12-31T23:59:59.999Z', i })}`,
        )
      ).items.map((x) => x.id),
    ).toEqual([mine.id]);
    expect(
      (
        await feed(
          `dealId=${d.id}&cursor=${enc({ v: 1, t: '1900-01-01T00:00:00.000Z', i })}`,
        )
      ).items,
    ).toEqual([]);
    // a cursor taken from the deal feed used on the contact feed shows only the contact rows
    const p = await feed(`dealId=${d.id}&limit=1`);
    expect(p.nextCursor).toBeNull();
    const cur = enc({ v: 1, t: '2999-12-31T23:59:59.999Z', i });
    expect(
      (await feed(`contactId=${c.id}&cursor=${cur}`)).items.map((x) => x.id),
    ).toEqual([other.id]);
    expect(
      (await feed(`contactId=${c.id}&cursor=${cur}&deleted=only`, 'adminA'))
        .items,
    ).toEqual([]);
  });

  it('events of a deal show in the feed of its contact and company; after the deal is deleted they stay with deal: null; no event for a 400 move', async () => {
    const c = await prisma.contact.create({
      data: { workspaceId: W, firstName: 'C' },
    });
    const co = await prisma.company.create({
      data: { workspaceId: W, name: 'Co' },
    });
    const res = await workspaceRequest(
      server,
      fx.actors.memberA,
      'post',
      W,
      '/deals',
    )
      .send({ title: 'D', stageId: lead, contactId: c.id, companyId: co.id })
      .expect(201);
    await workspaceRequest(
      server,
      fx.actors.memberA,
      'post',
      W,
      `/deals/${res.body.id}/move`,
    )
      .send({ stageId: 'nope' })
      .expect(400);
    for (const q of [
      `dealId=${res.body.id}`,
      `contactId=${c.id}`,
      `companyId=${co.id}`,
    ]) {
      expect((await feed(q)).items.map((x) => x.type)).toEqual([
        'deal_created',
      ]);
    }
    await workspaceRequest(
      server,
      fx.actors.adminA,
      'delete',
      W,
      `/deals/${res.body.id}`,
    ).expect(204);
    expect((await feed(`dealId=${res.body.id}`)).items).toEqual([]);
    const after = await feed(`contactId=${c.id}`);
    expect(after.items).toHaveLength(1);
    expect(
      (after.items[0] as unknown as { deal: unknown; dealId: string }).deal,
    ).toBeNull();
    expect((after.items[0] as unknown as { dealId: string }).dealId).toBe(
      res.body.id,
    );
  });
});
