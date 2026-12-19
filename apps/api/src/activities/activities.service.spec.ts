import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { auditAllow } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma, type PrismaCall } from '../../test/support/prisma-fake.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { CreateNoteBody, ListActivitiesQuery, UpdateNoteBody } from './activities.schemas.js';
import { ActivitiesService } from './activities.service.js';

const WS = randomUUID();
const A = randomUUID();
const ME = randomUUID();
const OTHER = randomUUID();
const C = randomUUID();
const O = randomUUID();
const D = randomUUID();
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-17T10:00:00.123Z');
const row = {
  id: A, type: 'note' as 'note' | 'deal_created' | 'deal_stage_changed', body: 'Hello' as string | null, payload: null as unknown,
  authorId: ME as string | null, contactId: null as string | null, companyId: null as string | null, dealId: D as string | null,
  createdAt: T0, updatedAt: T0, deletedAt: null as Date | null,
};
const query = (q: Record<string, unknown>) => ListActivitiesQuery.parse(q);

function setup() {
  const activity: Record<string, unknown> = { findMany: [row], findFirst: { type: 'note' }, create: row, updateManyAndReturn: [row], updateMany: { count: 1 } };
  const contact: Record<string, unknown> = { findFirst: { id: C }, findMany: [{ id: C, firstName: 'Олена', lastName: null }] };
  const company: Record<string, unknown> = { findFirst: { id: O }, findMany: [{ id: O, name: 'Acme' }] };
  const deal: Record<string, unknown> = { findFirst: { id: D }, findMany: [{ id: D, title: 'Big deal' }] };
  const membership: Record<string, unknown> = { findMany: [{ userId: ME, user: { email: 'me@x.test' } }] };
  const queryRaw = vi.fn().mockResolvedValue([row]);
  const { prisma, calls } = guardedPrisma({ activity, contact, company, deal, membership }, { allow: auditAllow({ $queryRaw: queryRaw }).allow });
  return { service: new ActivitiesService(prisma), calls: calls as PrismaCall[], activity, contact, company, deal, membership, queryRaw };
}
type H = ReturnType<typeof setup>;
const models = (h: H) => h.calls.map((c) => c.model);
/** The guard demands a `deletedAt` state on every call; memberships are not soft-deletable, so they are checked on their own. */
function expectScoped(h: H, label: string) {
  const members = h.calls.filter((c) => c.model === 'membership');
  const rest = h.calls.filter((c) => c.model !== 'membership');
  for (const m of members) expect(m.args.where.workspaceId, `${label}: membership.${m.method}`).toBe(WS);
  if (rest.length > 0) expectScopedCalls(rest, WS, label);
}
/** The statement of the last feed read: its text with `?` for every bound value, and the values. */
const feedSqlOf = (h: H) => {
  const sql = h.queryRaw.mock.calls.at(-1)![0] as Prisma.Sql;
  return { text: sql.strings.join('?').replace(/\s+/g, ' '), values: sql.values };
};

describe('ActivitiesService tenant guard (T5, ADR 0006/0007)', () => {
  const invocations: [string, (s: ActivitiesService) => Promise<unknown>, (h: H) => void][] = [
    ['feed of a contact', (s) => s.feed(member, query({ contactId: C })), () => undefined],
    ['feed of a company', (s) => s.feed(member, query({ companyId: O })), () => undefined],
    ['feed of a deal, with a cursor', (s) => s.feed(member, query({ dealId: D, cursor: encodeCursor({ createdAt: T0, id: A }) })), () => undefined],
    ['trash', (s) => s.feed(admin, query({ dealId: D, deleted: 'only' })), () => undefined],
    ['feed with every reference', (s) => s.feed(member, query({ dealId: D })), (h) => { h.queryRaw.mockResolvedValue([{ ...row, contactId: C, companyId: O }]); }],
    ['create (every target)', (s) => s.createNote(member, ME, CreateNoteBody.parse({ body: 'x', contactId: C, companyId: O, dealId: D })), () => undefined],
    ['create (one target)', (s) => s.createNote(member, ME, CreateNoteBody.parse({ body: 'x', dealId: D })), () => undefined],
    ['update', (s) => s.updateNote(member, ME, A, UpdateNoteBody.parse({ body: 'y' })), () => undefined],
    ['update (error path)', async (s) => { await expect(s.updateNote(member, ME, A, UpdateNoteBody.parse({ body: 'y' }))).rejects.toBeInstanceOf(ForbiddenException); }, (h) => { h.activity.updateManyAndReturn = []; h.activity.findFirst = { type: 'note', authorId: OTHER }; }],
    ['remove', (s) => s.removeNote(member, ME, A), () => undefined],
    ['remove as admin', (s) => s.removeNote(admin, ME, A), () => undefined],
    ['remove (error path)', async (s) => { await expect(s.removeNote(member, ME, A)).rejects.toBeInstanceOf(NotFoundException); }, (h) => { h.activity.updateMany = { count: 0 }; h.activity.findFirst = null; }],
    ['restore', (s) => s.restore(admin, A), () => undefined],
  ];
  it.each(invocations)('%s: every prisma call is scoped to the workspace', async (label, run, tune) => {
    const h = setup();
    tune(h);
    await run(h.service);
    expectScoped(h, label);
  });
});

describe('feed (AC4.2-AC4.4, D9)', () => {
  it('ONE raw statement: the workspace, active state, the target column + the ACTIVE target, order created_at desc, id desc, LIMIT limit + 1', async () => {
    const h = setup();
    await h.service.feed(member, query({ contactId: C, limit: '5' }));
    const { text, values } = feedSqlOf(h);
    expect(text).toContain('WHERE a.workspace_id = ?::uuid AND a.deleted_at IS NULL AND a.contact_id = ?::uuid');
    expect(text).toContain('EXISTS (SELECT 1 FROM contacts t WHERE t.workspace_id = ?::uuid AND t.id = ?::uuid AND t.deleted_at IS NULL)');
    expect(text).toContain('ORDER BY a.created_at DESC, a.id DESC LIMIT ?');
    expect(text).not.toContain('<'); // no cursor, no keyset condition
    expect(values).toEqual([WS, C, WS, C, 6]);
    expect(h.calls.filter((c) => c.model === 'activity')).toHaveLength(0); // no Prisma read of the activities table
  });

  it.each([['contactId', C, 'contact_id', 'contacts'], ['companyId', O, 'company_id', 'companies'], ['dealId', D, 'deal_id', 'deals']] as const)('filters by %s only', async (key, id, column, table) => {
    const h = setup();
    await h.service.feed(member, query({ [key]: id }));
    const { text, values } = feedSqlOf(h);
    expect(text).toContain(`a.${column} = ?::uuid`);
    expect(text).toContain(`FROM ${table} t WHERE t.workspace_id = ?::uuid`);
    for (const other of ['contact_id', 'company_id', 'deal_id'].filter((c) => c !== column)) expect(text).not.toContain(`a.${other} = `);
    expect(values).toEqual([WS, id, WS, id, 21]);
  });

  it('the keyset is the ROW comparison (a.created_at, a.id) < (t, i) (an index condition), both bound', async () => {
    const h = setup();
    await h.service.feed(member, query({ dealId: D, cursor: encodeCursor({ createdAt: T0, id: A }) }));
    const { text, values } = feedSqlOf(h);
    expect(text).toContain('AND (a.created_at, a.id) < (?::timestamptz, ?::uuid) ORDER BY');
    expect(values).toEqual([WS, D, WS, D, T0, A, 21]);
  });

  it('no value is spliced into the SQL text (one statement, parameters only)', async () => {
    const h = setup();
    await h.service.feed(member, query({ dealId: D, cursor: encodeCursor({ createdAt: T0, id: A }) }));
    const { text } = feedSqlOf(h);
    for (const v of [WS, D, A, '2026-12-17']) expect(text).not.toContain(v);
    expect(text).not.toContain(';');
  });

  it('limit + 1 rows: the page has `limit` items and nextCursor encodes the LAST ITEM of the page; limit rows: nextCursor null', async () => {
    const h = setup();
    const r = (n: number, id: string) => ({ ...row, id, createdAt: new Date(T0.getTime() - n) });
    const [a, b, c] = [r(0, randomUUID()), r(1, randomUUID()), r(2, randomUUID())];
    h.queryRaw.mockResolvedValue([a, b, c]);
    const page = await h.service.feed(member, query({ dealId: D, limit: '2' }));
    expect(page.items.map((i) => i.id)).toEqual([a.id, b.id]);
    expect(page.limit).toBe(2);
    expect(decodeCursor(page.nextCursor!)).toEqual({ t: b.createdAt, i: b.id });
    h.queryRaw.mockResolvedValue([a, b]);
    expect((await h.service.feed(member, query({ dealId: D, limit: '2' }))).nextCursor).toBeNull();
    h.queryRaw.mockResolvedValue([]);
    expect(await h.service.feed(member, query({ dealId: D }))).toEqual({ items: [], nextCursor: null, limit: 20 });
  });

  it('deleted=only is the trash: the deleted state, admin+ only (403 before any query)', async () => {
    const h = setup();
    await h.service.feed(admin, query({ dealId: D, deleted: 'only' }));
    expect(feedSqlOf(h).text).toContain('a.deleted_at IS NOT NULL');
    const h2 = setup();
    await expect(h2.service.feed(member, query({ dealId: D, deleted: 'only' }))).rejects.toEqual(new ForbiddenException('Insufficient role'));
    expect(h2.calls).toHaveLength(0);
    expect(h2.queryRaw).not.toHaveBeenCalled();
  });

  it('AC4.6 an empty page makes ONE query; a full page of mixed rows makes the statement plus at most four more, one per kind', async () => {
    const h = setup();
    h.queryRaw.mockResolvedValue([]);
    await h.service.feed(member, query({ dealId: D }));
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(h.calls).toHaveLength(0);
    const h2 = setup();
    h2.queryRaw.mockResolvedValue([
      { ...row, id: randomUUID(), contactId: C, companyId: O },
      { ...row, id: randomUUID(), contactId: C, authorId: OTHER },
      { ...row, id: randomUUID(), type: 'deal_created', body: null, payload: { stage: { id: randomUUID(), name: 'Lead' } } },
    ]);
    await h2.service.feed(member, query({ dealId: D }));
    expect(models(h2).sort()).toEqual(['company', 'contact', 'deal', 'membership']);
    for (const c of h2.calls) expect(c.method).toBe('findMany');
    expect(h2.calls.find((c) => c.model === 'membership')!.args.where.userId.in.sort()).toEqual([ME, OTHER].sort());
  });

  it('AC4.6 the view: author of a current member, null for a former member (authorId kept); deleted/foreign targets are null (ids kept)', async () => {
    const h = setup();
    const other = randomUUID();
    h.queryRaw.mockResolvedValue([
      { ...row, id: randomUUID(), contactId: C, companyId: O },
      { ...row, id: randomUUID(), authorId: OTHER, dealId: other },
    ]);
    h.deal.findMany = [{ id: D, title: 'Big deal' }];
    const page = await h.service.feed(member, query({ dealId: D }));
    expect(page.items[0]).toMatchObject({
      authorId: ME, author: { userId: ME, email: 'me@x.test' }, contact: { id: C, firstName: 'Олена', lastName: null }, company: { id: O, name: 'Acme' },
      deal: { id: D, title: 'Big deal' }, createdAt: T0.toISOString(), deletedAt: null,
    });
    expect(page.items[1]).toMatchObject({ authorId: OTHER, author: null, dealId: other, deal: null });
  });
});

describe('createNote (AC1.1, AC1.4, AC1.5)', () => {
  it('writes type note, the body, the CALLER as the author and only the given targets; returns the view', async () => {
    const h = setup();
    const view = await h.service.createNote(member, ME, CreateNoteBody.parse({ body: 'Hello', dealId: D }));
    const create = h.calls.find((c) => c.method === 'create')!;
    expect(create.args.data).toEqual({ id: expect.any(String), workspaceId: WS, type: 'note', body: 'Hello', authorId: ME, contactId: null, companyId: null, dealId: D });
    expect(view).toMatchObject({ id: A, type: 'note', body: 'Hello', payload: null, author: { userId: ME, email: 'me@x.test' }, deletedAt: null });
  });

  it('AC1.4 the 404 order is Contact, Company, Deal; nothing is created', async () => {
    const body = CreateNoteBody.parse({ body: 'x', contactId: C, companyId: O, dealId: D });
    for (const [fails, message] of [[['contact', 'company', 'deal'], 'Contact not found'], [['company', 'deal'], 'Company not found'], [['deal'], 'Deal not found']] as const) {
      const h = setup();
      for (const m of fails) (h[m] as Record<string, unknown>).findFirst = null;
      await expect(h.service.createNote(member, ME, body)).rejects.toEqual(new NotFoundException(message));
      expect(h.calls.some((c) => c.method === 'create')).toBe(false);
    }
  });

  it('checks only the targets that are present, each scoped and active', async () => {
    const h = setup();
    await h.service.createNote(member, ME, CreateNoteBody.parse({ body: 'x', companyId: O }));
    const checks = h.calls.filter((c) => c.method === 'findFirst');
    expect(checks.map((c) => c.model)).toEqual(['company']);
    expect(checks[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: O });
  });
});

describe('updateNote / removeNote / restore (AC2.1-AC2.7)', () => {
  const body = UpdateNoteBody.parse({ body: 'Edited' });

  it('AC2.1 one conditional statement: active note of the workspace, by id, written by the caller; only the body changes', async () => {
    const h = setup();
    await h.service.updateNote(member, ME, A, body);
    expect(h.calls[0]!.method).toBe('updateManyAndReturn');
    expect(h.calls.slice(1).every((c) => c.method === 'findMany')).toBe(true); // the view only; no pre-read of the note
    const call = h.calls[0]!.args;
    expect(call.where).toEqual({ workspaceId: WS, deletedAt: null, id: A, type: 'note', authorId: ME });
    expect(call.data).toEqual({ body: 'Edited' });
  });

  it('AC2.5 the error path: 404 unknown / foreign / deleted, 409 a system event, 403 not the author - in that order', async () => {
    const run = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
    for (const op of [
      (s: ActivitiesService) => s.updateNote(member, OTHER, A, body),
      (s: ActivitiesService) => s.removeNote(member, OTHER, A),
    ]) {
      const h = setup();
      h.activity.updateManyAndReturn = [];
      h.activity.updateMany = { count: 0 };
      h.activity.findFirst = null;
      expect(await run(op(h.service))).toEqual(new NotFoundException('Activity not found'));
      h.activity.findFirst = { type: 'deal_stage_changed', authorId: ME };
      expect(await run(op(h.service))).toEqual(new ConflictException('System activities cannot be changed'));
      h.activity.findFirst = { type: 'deal_created', authorId: ME };
      expect(await run(op(h.service))).toEqual(new ConflictException('System activities cannot be changed'));
      h.activity.findFirst = { type: 'note', authorId: ME };
      expect(await run(op(h.service))).toEqual(new ForbiddenException('Insufficient role'));
      // the note is there and was the caller's to change (it was deleted and restored in between): 404, not 403
      h.activity.findFirst = { type: 'note', authorId: OTHER };
      expect(await run(op(h.service))).toEqual(new NotFoundException('Activity not found'));
      const explain = h.calls.filter((c) => c.method === 'findFirst').at(-1)!.args;
      expect(explain).toEqual({ where: { workspaceId: WS, deletedAt: null, id: A }, select: { type: true, authorId: true } });
    }
  });

  it('an admin whose delete changed no row of a note that is still there lost a race: 404 (never 403)', async () => {
    const h = setup();
    h.activity.updateMany = { count: 0 };
    h.activity.findFirst = { type: 'note', authorId: OTHER };
    await expect(h.service.removeNote(admin, ME, A)).rejects.toEqual(new NotFoundException('Activity not found'));
  });

  it('AC2.3 a member deletes only a note of their own (authorId in the where); admin and owner delete any note, never an event', async () => {
    const h = setup();
    await h.service.removeNote(member, ME, A);
    expect(h.calls[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: A, type: 'note', authorId: ME });
    expect(h.calls[0]!.args.data.deletedAt).toBeInstanceOf(Date);
    const h2 = setup();
    await h2.service.removeNote(admin, ME, A);
    expect(h2.calls[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, id: A, type: 'note' });
    const h3 = setup();
    await h3.service.removeNote({ workspaceId: WS, role: 'owner', userId: '00000000-0000-4000-8000-0000000000aa' }, ME, A);
    expect(h3.calls[0]!.args.where).not.toHaveProperty('authorId');
  });

  it('AC2.7 restore reads the trash only: a deleted NOTE of the workspace; no row is a 404 without an explanation', async () => {
    const h = setup();
    await h.service.restore(admin, A);
    expect(h.calls[0]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: { not: null }, id: A, type: 'note' }, data: { deletedAt: null } });
    const h2 = setup();
    h2.activity.updateManyAndReturn = [];
    await expect(h2.service.restore(admin, A)).rejects.toEqual(new NotFoundException('Activity not found'));
    expect(h2.calls.map((c) => c.method)).toEqual(['updateManyAndReturn']);
  });
});
