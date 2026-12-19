import { ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { auditAllow } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma, type PrismaCall } from '../../test/support/prisma-fake.js';
import { ELF, PDF } from '../../test/support/attachments.js';
import type { Env } from '../config/env.schema.js';
import { attachmentKey, StorageError, StorageObjectNotFoundError, type StorageDriver } from '../storage/storage.driver.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { ListAttachmentsQuery, UploadQuery } from './attachments.schemas.js';
import { AttachmentsService } from './attachments.service.js';

const WS = randomUUID();
const ID = randomUUID();
const ME = randomUUID();
const OTHER = randomUUID();
const D = randomUUID();
const C = randomUUID();
const O = randomUUID();
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-18T10:00:00.123Z');
const row = { id: ID, contactId: null as string | null, companyId: null as string | null, dealId: D as string | null, uploaderId: ME as string | null, fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: PDF.length, sha256: 'a'.repeat(64), createdAt: T0, deletedAt: null as Date | null };
const file = { buffer: PDF, originalname: 'secret-name.pdf' };

function setup(over: { quota?: Partial<{ n: number; bytes: number }>; limits?: Partial<Env> } = {}) {
  const driver = {
    put: vi.fn().mockResolvedValue(undefined),
    get: vi.fn().mockResolvedValue({ stream: Readable.from([PDF]), size: PDF.length }),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue({ objects: [] }),
  } satisfies StorageDriver;
  const attachment: Record<string, unknown> = { findFirst: row, findMany: [row], count: 1, create: row, updateMany: { count: 1 }, updateManyAndReturn: [row] };
  const contact: Record<string, unknown> = { findFirst: { id: C } };
  const company: Record<string, unknown> = { findFirst: { id: O } };
  const deal: Record<string, unknown> = { findFirst: { id: D } };
  const membership: Record<string, unknown> = { findMany: [{ userId: ME, user: { email: 'me@x.test' } }] };
  const usage = [{ n: over.quota?.n ?? 0, bytes: BigInt(over.quota?.bytes ?? 0) }];
  // `databaseNow` (restore, trash) asks for the clock; every other raw query is a quota query (indexes in the tests below)
  const queryRaw = vi.fn((strings: TemplateStringsArray, ..._values: unknown[]): Promise<unknown[]> => Promise.resolve(strings.join('?').includes('now()') ? [{ now: new Date() }] : usage));
  const { prisma, calls } = guardedPrisma({ attachment, contact, company, deal, membership }, { allow: auditAllow({ $queryRaw: queryRaw }).allow });
  const config = new ConfigService<Env, true>({ QUOTA_ATTACHMENTS: 3, QUOTA_ATTACHMENT_BYTES: 1_000_000, QUOTA_OWNER_ATTACHMENT_BYTES: 5_000_000, ATTACHMENT_TRASH_RETENTION_DAYS: 30, ...over.limits });
  return { service: new AttachmentsService(prisma, config, driver), driver, calls: calls as PrismaCall[], attachment, contact, deal, queryRaw };
}
type H = ReturnType<typeof setup>;
/** Memberships are not soft-deletable: they are checked on their own, everything else by the guard (workspace + deletedAt state + nested relation filters). */
function expectScoped(h: H, label: string) {
  const members = h.calls.filter((c) => c.model === 'membership');
  for (const m of members) expect(m.args.where.workspaceId, `${label}: membership.${m.method}`).toBe(WS);
  const rest = h.calls.filter((c) => c.model !== 'membership');
  if (rest.length > 0) expectScopedCalls(rest, WS, label);
}
beforeEach(() => {
  // the service logs ids on purpose; keep the test output clean (tests that read the log spy again)
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(Logger.prototype, m).mockImplementation(() => undefined);
});

const q = (x: Record<string, unknown>) => ListAttachmentsQuery.parse(x);
const upq = (x: Record<string, unknown>) => UploadQuery.parse(x);

describe('AttachmentsService tenant guard (AC25, ADR 0006/0007)', () => {
  const invocations: [string, (s: AttachmentsService) => Promise<unknown>, (h: H) => void][] = [
    ['upload to a deal', (s) => s.upload(member, ME, upq({ dealId: D }), file), () => undefined],
    ['upload to a contact', (s) => s.upload(member, ME, upq({ contactId: C }), file), () => undefined],
    ['upload to a company', (s) => s.upload(member, ME, upq({ companyId: O }), file), () => undefined],
    ['list', (s) => s.list(member, q({ dealId: D })), () => undefined],
    ['trash', (s) => s.list(admin, q({ contactId: C, deleted: 'only' })), () => undefined],
    ['get', (s) => s.get(member, ID), () => undefined],
    ['content', (s) => s.content(member, ID), () => undefined],
    ['remove', (s) => s.remove(member, ME, ID), () => undefined],
    ['remove as admin', (s) => s.remove(admin, ME, ID), () => undefined],
    ['remove (error path, somebody else\'s file)', async (s) => { await expect(s.remove(member, ME, ID)).rejects.toBeInstanceOf(ForbiddenException); }, (h) => { h.attachment.updateMany = { count: 0 }; h.attachment.findFirst = { uploaderId: OTHER }; }],
    ['restore', (s) => s.restore(admin, ID), () => undefined],
  ];
  it.each(invocations)('%s: every prisma call is scoped to the workspace', async (label, run, tune) => {
    const h = setup();
    tune(h);
    await run(h.service);
    expectScoped(h, label);
  });

  it('the raw SQL of the quota names workspace_id and binds the workspace', async () => {
    const h = setup();
    await h.service.upload(member, ME, upq({ dealId: D }), file);
    const [strings, ...values] = h.queryRaw.mock.calls[0]! as unknown as [string[], ...unknown[]];
    expect(strings.join('?')).toContain('WHERE workspace_id = ?::uuid');
    expect(values).toEqual([WS]);
  });
});

describe('storage key (AC26, D6)', () => {
  it('download opens the key derived from the workspace of the context and the id of the ROW', async () => {
    const h = setup();
    h.attachment.findFirst = { ...row, id: randomUUID() };
    await h.service.content(member, ID); // the request id differs from the row id on purpose
    expect(h.driver.get).toHaveBeenCalledTimes(1);
    expect(h.driver.get).toHaveBeenCalledWith(attachmentKey(WS, (h.attachment.findFirst as typeof row).id));
  });

  it('upload puts the object under ws/<workspace>/<new id> - the key holds nothing from the file name', async () => {
    const h = setup();
    await h.service.upload(member, ME, upq({ dealId: D }), file);
    const key = h.driver.put.mock.calls[0]![0] as string;
    expect(key).toBe(`ws/${WS}/${h.calls.find((c) => c.method === 'create')!.args.data.id as string}`);
    expect(key).not.toContain('secret-name');
    expect(h.calls.find((c) => c.method === 'create')!.args.data).toMatchObject({ workspaceId: WS, uploaderId: ME, dealId: D, contentType: 'application/pdf', fileName: 'secret-name.pdf', sizeBytes: PDF.length });
  });

  it('no call to the driver when the target is not found, the type is refused, or the quota is full', async () => {
    const a = setup();
    a.deal.findFirst = null;
    await expect(a.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toBeInstanceOf(NotFoundException);
    const b = setup();
    await expect(b.service.upload(member, ME, upq({ dealId: D }), { buffer: ELF, originalname: 'a.pdf' })).rejects.toMatchObject({ status: 415 });
    const c = setup({ quota: { n: 3 } });
    await expect(c.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toBeInstanceOf(ConflictException);
    for (const h of [a, b, c]) expect(h.driver.put).not.toHaveBeenCalled();
  });
});

describe('quota (AC9, AC10, D10)', () => {
  it('the count: n + 1 > max is refused, n + 1 = max passes', async () => {
    await expect(setup({ quota: { n: 3 } }).service.upload(member, ME, upq({ dealId: D }), file)).rejects.toThrow('Workspace limit reached: at most 3 attachments');
    await expect(setup({ quota: { n: 2 } }).service.upload(member, ME, upq({ dealId: D }), file)).resolves.toBeTruthy();
  });
  it('the bytes: sum + size > max is refused, = max passes (the sum arrives as a bigint)', async () => {
    const max = 1_000_000;
    await expect(setup({ quota: { n: 0, bytes: max - PDF.length + 1 } }).service.upload(member, ME, upq({ dealId: D }), file)).rejects.toThrow('attachment storage is full');
    await expect(setup({ quota: { n: 0, bytes: max - PDF.length } }).service.upload(member, ME, upq({ dealId: D }), file)).resolves.toBeTruthy();
  });
});

describe('compensation and logs (D8, D15, AC11)', () => {
  it('a failing insert deletes the object under the same key and rethrows the ORIGINAL error', async () => {
    const h = setup();
    const boom = new Error('insert failed');
    h.attachment.create = () => { throw boom; };
    await expect(h.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toBe(boom);
    expect(h.driver.delete).toHaveBeenCalledWith(h.driver.put.mock.calls[0]![0]);
  });

  it('a failing put writes no row and does not try to delete', async () => {
    const h = setup();
    h.driver.put.mockRejectedValue(new Error('disk full'));
    await expect(h.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toThrow('disk full');
    expect(h.calls.some((c) => c.model === 'attachment' && c.method === 'create')).toBe(false);
    expect(h.driver.delete).not.toHaveBeenCalled();
  });

  it('a failing cleanup does not hide the insert error', async () => {
    const h = setup();
    const boom = new Error('insert failed');
    h.attachment.create = () => { throw boom; };
    h.driver.delete.mockRejectedValue(new Error('cleanup failed'));
    await expect(h.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toBe(boom);
  });

  it('a missing object is logged with the id and WITHOUT the file name, and surfaces as a plain error (500)', async () => {
    const h = setup();
    h.attachment.findFirst = { ...row, fileName: 'secret-name.pdf' };
    h.driver.get.mockRejectedValue(new StorageObjectNotFoundError());
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(Logger.prototype, m).mockImplementation((msg: unknown) => void lines.push(String(msg))));
    try {
      await expect(h.service.content(member, ID)).rejects.toThrow('Attachment object is not readable');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(lines.join('\n')).toContain(ID);
    expect(lines.join('\n')).not.toContain('secret-name');
    expect(lines.join('\n')).not.toContain(attachmentKey(WS, ID));
  });

  it('the upload log has the id, size and type, never the name', async () => {
    const h = setup();
    const lines: string[] = [];
    const spy = vi.spyOn(Logger.prototype, 'log').mockImplementation((msg: unknown) => void lines.push(String(msg)));
    try {
      await h.service.upload(member, ME, upq({ dealId: D }), file);
    } finally {
      spy.mockRestore();
    }
    expect(lines.join('\n')).toMatch(/Attachment [0-9a-f-]{36} stored in workspace .*application\/pdf/);
    expect(lines.join('\n')).not.toContain('secret-name');
  });
});

describe('download size check and the view of an upload (fix round)', () => {
  it('a stored object of another size than the row is refused before any header; the stream is destroyed and only the id is logged', async () => {
    const h = setup();
    const stream = Readable.from([PDF]);
    h.driver.get.mockResolvedValue({ stream, size: PDF.length + 1 });
    h.attachment.findFirst = { ...row, fileName: 'secret-name.pdf' };
    const lines: string[] = [];
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation((msg: unknown) => void lines.push(String(msg)));
    try {
      await expect(h.service.content(member, ID)).rejects.toThrow('Attachment object is not readable');
    } finally {
      spy.mockRestore();
    }
    expect(stream.destroyed).toBe(true);
    expect(lines.join('\n')).toContain(ID);
    expect(lines.join('\n')).not.toContain('secret-name');
  });

  it('an unknown size (undefined) is accepted; the exact size passes', async () => {
    const h = setup();
    h.driver.get.mockResolvedValue({ stream: Readable.from([PDF]) });
    await expect(h.service.content(member, ID)).resolves.toMatchObject({ sizeBytes: PDF.length });
  });

  it('the uploader is read BEFORE the object is stored and the view is built from memory: a failing membership read leaves nothing behind, and there is one read only', async () => {
    const h = setup();
    const view = await h.service.upload(member, ME, upq({ dealId: D }), file);
    expect(view.uploader).toEqual({ userId: ME, email: 'me@x.test' });
    expect(h.calls.filter((c) => c.model === 'membership')).toHaveLength(1);
    const failing = setup();
    failing.calls.length = 0;
    (failing as unknown as { service: { memberViews: () => Promise<never> } }).service.memberViews = () => Promise.reject(new Error('db down'));
    await expect(failing.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toThrow('db down');
    expect(failing.driver.put).not.toHaveBeenCalled();
  });

  it('S3 errors are logged as name and HTTP status only', async () => {
    const h = setup();
    h.driver.get.mockRejectedValue(new StorageError('get', 'AccessDenied', 403));
    const lines: string[] = [];
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation((msg: unknown) => void lines.push(String(msg)));
    try {
      await expect(h.service.content(member, ID)).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(lines.join('\n')).toContain('storage error AccessDenied (HTTP 403)');
  });
});

describe('roles and errors', () => {
  it('an empty file is 400, a missing file is 400, the trash needs admin', async () => {
    const h = setup();
    await expect(h.service.upload(member, ME, upq({ dealId: D }), { buffer: Buffer.alloc(0), originalname: 'a.pdf' })).rejects.toMatchObject({ status: 400, message: 'File is empty' });
    await expect(h.service.upload(member, ME, upq({ dealId: D }), undefined)).rejects.toMatchObject({ status: 400 });
    await expect(h.service.list(member, q({ dealId: D, deleted: 'only' }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a member deletes only their own file: the update filters by uploader; an admin has no such filter', async () => {
    const h = setup();
    await h.service.remove(member, ME, ID);
    await h.service.remove(admin, ME, ID);
    const [m, a] = h.calls.filter((c) => c.method === 'updateMany');
    expect(m!.args.where.uploaderId).toBe(ME);
    expect(a!.args.where).not.toHaveProperty('uploaderId');
  });

  it('delete: 404 when no visible row, 404 (not 403) when the row was the caller\'s own', async () => {
    const h = setup();
    h.attachment.updateMany = { count: 0 };
    h.attachment.findFirst = null;
    await expect(h.service.remove(member, ME, ID)).rejects.toBeInstanceOf(NotFoundException);
    h.attachment.findFirst = { uploaderId: ME };
    await expect(h.service.remove(member, ME, ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('restore of nothing is 404; the view never carries a storage key', async () => {
    const h = setup();
    expect(JSON.stringify(await h.service.get(member, ID))).not.toMatch(/ws\/|storage|key/i);
    h.attachment.updateManyAndReturn = [];
    await expect(h.service.restore(admin, ID)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('owner account quota (CRM-043) and trash retention (CRM-042)', () => {
  const ownerUsage = (h: ReturnType<typeof setup>, bytes: bigint | number | null) => {
    h.queryRaw.mockResolvedValueOnce([{ n: 0, bytes: 0n }]).mockResolvedValueOnce([{ bytes }]);
  };

  it('the second raw query is the owner usage: it names memberships and attachments, binds only the workspace', async () => {
    const h = setup();
    await h.service.upload(member, ME, upq({ dealId: D }), file);
    const [strings, ...values] = h.queryRaw.mock.calls[1]! as unknown as [string[], ...unknown[]];
    expect(strings.join('?')).toMatch(/FROM memberships[\s\S]*role = 'owner'[\s\S]*FROM attachments WHERE workspace_id IN/);
    expect(values).toEqual([WS]);
  });

  it('usage + size > QUOTA_OWNER_ATTACHMENT_BYTES -> 409 Account limit reached, nothing stored; = max passes; no owner (null) skips the check', async () => {
    const full = setup();
    ownerUsage(full, 5_000_000 - PDF.length + 1);
    await expect(full.service.upload(member, ME, upq({ dealId: D }), file)).rejects.toThrow('Account limit reached');
    expect(full.driver.put).not.toHaveBeenCalled();
    const exact = setup();
    ownerUsage(exact, BigInt(5_000_000 - PDF.length));
    await expect(exact.service.upload(member, ME, upq({ dealId: D }), file)).resolves.toBeTruthy();
    const none = setup();
    ownerUsage(none, null);
    await expect(none.service.upload(member, ME, upq({ dealId: D }), file)).resolves.toBeTruthy();
  });

  it('restore and the trash list only reach rows deleted within the retention window; purgeAt = deletedAt + retention', async () => {
    const h = setup();
    const deletedAt = new Date('2026-12-10T00:00:00.000Z');
    h.attachment.findMany = [{ ...row, deletedAt }];
    const page = await h.service.list(admin, q({ contactId: C, deleted: 'only' }));
    expect(page.items[0]).toMatchObject({ deletedAt: deletedAt.toISOString(), purgeAt: '2027-01-09T00:00:00.000Z' });
    const restoreWhere = (call: PrismaCall) => JSON.stringify(call.args.where);
    await h.service.restore(admin, ID);
    for (const call of h.calls.filter((c) => c.model === 'attachment' && (c.method === 'findMany' || c.method === 'updateManyAndReturn'))) {
      expect(call.args.where.AND).toEqual([{ deletedAt: { gte: expect.any(Date) } }]);
      const gte = call.args.where.AND[0].deletedAt.gte as Date;
      expect(Math.abs(Date.now() - 30 * 86_400_000 - gte.getTime())).toBeLessThan(5000);
      expect(restoreWhere(call)).toContain('"deletedAt":{"not":null}');
    }
  });

  it('an active row has purgeAt null', async () => {
    const h = setup();
    expect((await h.service.get(member, ID)).purgeAt).toBeNull();
  });
});

