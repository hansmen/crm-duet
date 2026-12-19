import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, UnsupportedMediaTypeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { auditedTransaction } from '../audit/audited-transaction.js';
import { scoped, type RecordState } from '../common/soft-delete.js';
import { databaseNow } from '../common/database-now.js';
import type { Page } from '../common/pagination.js';
import type { Env } from '../config/env.schema.js';
import { COMPANY_NOT_FOUND_MESSAGE, CONTACT_NOT_FOUND_MESSAGE, DEAL_NOT_FOUND_MESSAGE } from '../deals/deals.constants.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { attachmentKey, STORAGE_DRIVER, StorageError, StorageObjectNotFoundError, type StorageDriver } from '../storage/storage.driver.js';
import { hasRole } from '../workspaces/min-role.decorator.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { purgeAt, trashCutoff } from './attachment-retention.js';
import { ATTACHMENT_NOT_FOUND_MESSAGE } from './attachments.constants.js';
import type { AttachmentView, ListAttachmentsQuery, UploadQuery } from './attachments.schemas.js';
import { sanitizeFileName } from './file-name.js';
import { detectAllowedType } from './file-type-policy.js';

const SELECT = {
  id: true,
  contactId: true,
  companyId: true,
  dealId: true,
  uploaderId: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  sha256: true,
  createdAt: true,
  deletedAt: true,
} satisfies Prisma.AttachmentSelect;
type Row = Prisma.AttachmentGetPayload<{ select: typeof SELECT }>;

/** The bytes of an uploaded file (multer `memoryStorage`) and what the client claimed about it (only the name is used). */
export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
}

const notFound = () => new NotFoundException(ATTACHMENT_NOT_FOUND_MESSAGE);
type TargetKey = 'contactId' | 'companyId' | 'dealId';
const targetOf = (q: { contactId?: string; companyId?: string; dealId?: string }): [TargetKey, string] =>
  q.contactId !== undefined ? ['contactId', q.contactId] : q.companyId !== undefined ? ['companyId', q.companyId] : ['dealId', q.dealId!];

/**
 * Attachments of contacts, companies and deals (CRM-008, ADR 0012, ADR 0006/0007). No transaction:
 *  - Upload: type by content, name sanitized, target and quota checked, THEN `driver.put`, THEN the row; a failed insert
 *    deletes the object (best effort, D8). Orphans (a crash between the steps) are CRM-042's sweep.
 *  - Every Prisma call is built from `scoped(workspaceId, state)`; an attachment is visible only while its target is ACTIVE
 *    (`<target>: { is: scoped(ws) }`, D2). The storage key is derived ONLY from a row read this way (`attachmentKey`), never
 *    from a request parameter. The only raw SQL is the quota count (names `workspace_id`).
 *  - Soft delete keeps the bytes (restore must work); quotas count deleted rows too (D10).
 *  - Logs carry ids, sizes and error names, never the file name, content or keys of S3 (D15).
 */
@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger(AttachmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(STORAGE_DRIVER) private readonly driver: StorageDriver,
  ) {}

  async upload(ctx: WorkspaceContext, userId: string, query: UploadQuery, file: UploadedFile | undefined): Promise<AttachmentView> {
    if (!file) throw new BadRequestException('file: is required (multipart/form-data, one part named "file")');
    if (file.buffer.length === 0) throw new BadRequestException('File is empty');
    const type = await detectAllowedType(file.buffer, file.originalname);
    if (!type) throw new UnsupportedMediaTypeException('Unsupported file type');
    const fileName = sanitizeFileName(file.originalname, type);
    const ws = ctx.workspaceId;
    const [targetKey, targetId] = targetOf(query);
    await this.assertTargetActive(ws, targetKey, targetId);
    await this.assertQuota(ws, file.buffer.length);
    await this.assertOwnerQuota(ws, file.buffer.length);

    // read BEFORE anything is stored: after the insert the view is built from memory, so a failure there cannot leave a row behind a 500 (a retry would duplicate the file)
    const uploader = await this.memberViews(ws, [userId]);
    const id = randomUUID();
    const key = attachmentKey(ws, id);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    await this.driver.put(key, file.buffer, { contentType: type.contentType, sha256 });
    let row: Row;
    try {
      [row] = await auditedTransaction<[Row]>(this.prisma, userId, [
        this.prisma.attachment.create({
          data: {
            id,
            workspaceId: ws,
            [targetKey]: targetId,
            uploaderId: userId,
            fileName,
            contentType: type.contentType,
            sizeBytes: file.buffer.length,
            sha256,
          },
          select: SELECT,
        }),
      ]);
    } catch (err) {
      await this.driver.delete(key).catch((e: unknown) => this.logger.warn(`Could not remove the object of a failed upload ${id}: ${errorName(e)}`));
      throw err;
    }
    this.logger.log(`Attachment ${id} stored in workspace ${ws}: ${row.sizeBytes} bytes, ${row.contentType}`);
    return toView(row, uploader, this.config.get('ATTACHMENT_TRASH_RETENTION_DAYS', { infer: true }));
  }

  async list(ctx: WorkspaceContext, q: ListAttachmentsQuery): Promise<Page<AttachmentView>> {
    // The trash needs admin+; checked after Zod so that a 400 comes first.
    if (q.deleted === 'only' && !hasRole(ctx.role, 'admin')) throw new ForbiddenException('Insufficient role');
    const state: RecordState = q.deleted === 'only' ? 'deleted' : 'active';
    const ws = ctx.workspaceId;
    const [key, id] = targetOf(q);
    // The trash lists only what can still be restored: a file past its retention is about to be purged (CRM-042)
    const where = { ...scoped(ws, state), ...(state === 'deleted' ? await this.restorable() : {}), [key]: id, ...this.activeTarget(ws, key) } as Prisma.AttachmentWhereInput;
    const [rows, total] = await Promise.all([
      this.prisma.attachment.findMany({ where, select: SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit, skip: q.offset }),
      this.prisma.attachment.count({ where }),
    ]);
    return { items: await this.views(ws, rows), total, limit: q.limit, offset: q.offset };
  }

  async get(ctx: WorkspaceContext, id: string): Promise<AttachmentView> {
    const row = await this.findVisible(ctx.workspaceId, id);
    if (!row) throw notFound();
    return (await this.views(ctx.workspaceId, [row]))[0]!;
  }

  /** The object is opened BEFORE any header is sent, so a missing object is a clean 500 (AC19). The key comes from the row. */
  async content(ctx: WorkspaceContext, id: string): Promise<{ stream: Readable; fileName: string; contentType: string; sizeBytes: number }> {
    const row = await this.findVisible(ctx.workspaceId, id);
    if (!row) throw notFound();
    let opened: Awaited<ReturnType<StorageDriver['get']>>;
    try {
      opened = await this.driver.get(attachmentKey(ctx.workspaceId, row.id));
    } catch (err) {
      // only the error class (and an HTTP status for S3) is logged: never a stack, key, bucket or ARN
      this.logger.error(`Attachment ${row.id} of workspace ${ctx.workspaceId}: ${err instanceof StorageObjectNotFoundError ? 'the stored object is missing' : `storage error ${describeStorageError(err)}`}`);
      throw new Error('Attachment object is not readable');
    }
    if (opened.size !== undefined && opened.size !== row.sizeBytes) {
      // the object is not what the row describes: never send it under the row's headers
      opened.stream.destroy();
      this.logger.error(`Attachment ${row.id} of workspace ${ctx.workspaceId}: the stored object has a different size than the row`);
      throw new Error('Attachment object is not readable');
    }
    return { stream: opened.stream, fileName: row.fileName, contentType: row.contentType, sizeBytes: row.sizeBytes };
  }

  /** The uploader, or admin / owner, deletes (soft delete, D9); the bytes stay. */
  async remove(ctx: WorkspaceContext, userId: string, id: string): Promise<void> {
    const ws = ctx.workspaceId;
    const anyUploader = hasRole(ctx.role, 'admin');
    const [{ count }] = await auditedTransaction<[{ count: number }]>(this.prisma, userId, [
      this.prisma.attachment.updateMany({
        where: { ...scoped(ws), id, ...this.anyActiveTarget(ws), ...(anyUploader ? {} : { uploaderId: userId }) },
        data: { deletedAt: new Date() },
      }),
    ]);
    if (count === 1) return;
    // Error path: 404 unknown / foreign / deleted / target deleted, 403 somebody else's file for a member. A row that was the
    // caller's to delete means a concurrent writer got in between: 404, as if the second statement had run a moment later.
    const row = await this.prisma.attachment.findFirst({ where: { ...scoped(ws), id, ...this.anyActiveTarget(ws) }, select: { uploaderId: true } });
    if (row && !anyUploader && row.uploaderId !== userId) throw new ForbiddenException('Insufficient role');
    throw notFound();
  }

  async restore(ctx: WorkspaceContext, id: string): Promise<AttachmentView> {
    const ws = ctx.workspaceId;
    const where = { ...scoped(ws, 'deleted'), ...(await this.restorable()), id, ...this.anyActiveTarget(ws) };
    const [rows] = await auditedTransaction<[Row[]]>(this.prisma, ctx.userId, [
      this.prisma.attachment.updateManyAndReturn({ where, data: { deletedAt: null }, select: SELECT }),
    ]);
    if (rows.length !== 1) throw notFound();
    return (await this.views(ws, rows))[0]!;
  }

  /** CRM-042: past the retention window a file in the trash is as good as gone: restore says 404 (the same answer as after the purge). */
  private async restorable(): Promise<Prisma.AttachmentWhereInput> {
    return { AND: [{ deletedAt: { gte: trashCutoff(await databaseNow(this.prisma), this.config.get('ATTACHMENT_TRASH_RETENTION_DAYS', { infer: true })) } }] };
  }

  private async findVisible(ws: string, id: string): Promise<Row | null> {
    return this.prisma.attachment.findFirst({ where: { ...scoped(ws), id, ...this.anyActiveTarget(ws) }, select: SELECT });
  }

  /** `<target>: { is: ACTIVE record of the workspace }` for one target column (ADR 0007 point 3: a relation filter, one statement). */
  private activeTarget(ws: string, key: TargetKey): Prisma.AttachmentWhereInput {
    return key === 'contactId' ? { contact: { is: scoped(ws) } } : key === 'companyId' ? { company: { is: scoped(ws) } } : { deal: { is: scoped(ws) } };
  }

  /** Exactly one target is set (CHECK), so "some active target" = the one it has is active. */
  private anyActiveTarget(ws: string): Prisma.AttachmentWhereInput {
    return { OR: [{ contact: { is: scoped(ws) } }, { company: { is: scoped(ws) } }, { deal: { is: scoped(ws) } }] };
  }

  /** The ACTIVE contact / company / deal of the workspace, else 404 `<Kind> not found` (ADR 0007 point 2). */
  private async assertTargetActive(ws: string, key: TargetKey, id: string): Promise<void> {
    const only = { id: true } as const;
    const found =
      key === 'contactId'
        ? await this.prisma.contact.findFirst({ where: { ...scoped(ws), id }, select: only })
        : key === 'companyId'
          ? await this.prisma.company.findFirst({ where: { ...scoped(ws), id }, select: only })
          : await this.prisma.deal.findFirst({ where: { ...scoped(ws), id }, select: only });
    if (!found) throw new NotFoundException(key === 'contactId' ? CONTACT_NOT_FOUND_MESSAGE : key === 'companyId' ? COMPANY_NOT_FOUND_MESSAGE : DEAL_NOT_FOUND_MESSAGE);
  }

  /**
   * D10: rows and bytes of the WORKSPACE, deleted rows included on purpose (their bytes still occupy storage until purged,
   * CRM-042). Check-then-insert without a lock (as CRM-035): in-flight uploads can overshoot, bounded by the write rate limit.
   */
  private async assertQuota(ws: string, size: number): Promise<void> {
    const maxCount = this.config.get('QUOTA_ATTACHMENTS', { infer: true });
    const maxBytes = this.config.get('QUOTA_ATTACHMENT_BYTES', { infer: true });
    const [usage] = await this.prisma.$queryRaw<{ n: number; bytes: bigint | number | string }[]>`
      SELECT count(*)::int AS n, COALESCE(sum(size_bytes), 0)::bigint AS bytes FROM attachments WHERE workspace_id = ${ws}::uuid`;
    if (usage!.n + 1 > maxCount) throw new ConflictException(`Workspace limit reached: at most ${maxCount} attachments`);
    if (Number(usage!.bytes) + size > maxBytes) {
      throw new ConflictException('Workspace limit reached: attachment storage is full (deleted files count until purged)');
    }
  }

  /**
   * CRM-043: bytes per ACCOUNT. The account of a workspace is its oldest owner (`memberships.role = 'owner'`, ties by user id);
   * the usage is the bytes of every attachment, deleted ones included until purged, in all workspaces whose account is
   * that user. A workspace without an owner (cannot happen: "at least one owner") skips the check. Same tolerance as D10:
   * check-then-insert without a lock, concurrent uploads can overshoot by the write rate limit.
   */
  private async assertOwnerQuota(ws: string, size: number): Promise<void> {
    const max = this.config.get('QUOTA_OWNER_ATTACHMENT_BYTES', { infer: true });
    const [usage] = await this.prisma.$queryRaw<{ bytes: bigint | number | string | null }[]>`
      WITH acct AS (
        SELECT user_id FROM memberships WHERE workspace_id = ${ws}::uuid AND role = 'owner' ORDER BY created_at, user_id LIMIT 1
      ), owned AS (
        SELECT m.workspace_id FROM memberships m, acct
        WHERE m.user_id = acct.user_id AND m.role = 'owner'
          AND (SELECT o.user_id FROM memberships o WHERE o.workspace_id = m.workspace_id AND o.role = 'owner' ORDER BY o.created_at, o.user_id LIMIT 1) = acct.user_id
      )
      SELECT CASE WHEN EXISTS (SELECT 1 FROM acct) THEN COALESCE(sum(size_bytes), 0)::bigint END AS bytes
      FROM attachments WHERE workspace_id IN (SELECT workspace_id FROM owned)`;
    const used = usage?.bytes;
    if (used === null || used === undefined) return;
    if (Number(used) + size > max) {
      throw new ConflictException('Account limit reached: the attachment storage of the workspace owner is full (deleted files count until purged)');
    }
  }

  /** Views of a page with one membership query (the uploader must still be a member, else `uploader: null`). */
  private async views(ws: string, rows: Row[]): Promise<AttachmentView[]> {
    const byId = await this.memberViews(ws, [...new Set(rows.flatMap((r) => r.uploaderId ?? []))]);
    const days = this.config.get('ATTACHMENT_TRASH_RETENTION_DAYS', { infer: true });
    return rows.map((r) => toView(r, byId, days));
  }

  private async memberViews(ws: string, userIds: string[]): Promise<Map<string, { userId: string; email: string }>> {
    const members = userIds.length
      ? await this.prisma.membership.findMany({ where: { workspaceId: ws, userId: { in: userIds } }, select: { userId: true, user: { select: { email: true } } } })
      : [];
    return new Map(members.map((m) => [m.userId, { userId: m.userId, email: m.user.email }]));
  }
}

const toView = (r: Row, uploaders: Map<string, { userId: string; email: string }>, retentionDays: number): AttachmentView => ({
  id: r.id,
  fileName: r.fileName,
  contentType: r.contentType,
  sizeBytes: r.sizeBytes,
  sha256: r.sha256,
  contactId: r.contactId,
  companyId: r.companyId,
  dealId: r.dealId,
  uploaderId: r.uploaderId,
  uploader: r.uploaderId ? (uploaders.get(r.uploaderId) ?? null) : null,
  createdAt: r.createdAt.toISOString(),
  deletedAt: r.deletedAt?.toISOString() ?? null,
  purgeAt: r.deletedAt ? purgeAt(r.deletedAt, retentionDays).toISOString() : null,
});

const errorName = (e: unknown): string => (e instanceof Error ? e.name : 'unknown error');

/** `name` and, for an AWS SDK error, the HTTP status: nothing else of the error (message, stack, request ids, ARNs, keys) is logged. */
const describeStorageError = (e: unknown): string => {
  const status = (e as { httpStatusCode?: unknown } | null)?.httpStatusCode;
  return e instanceof StorageError ? e.message.replace(/^Storage \w+ failed: /, '') : typeof status === 'number' ? `${errorName(e)} (HTTP ${status})` : errorName(e);
};
