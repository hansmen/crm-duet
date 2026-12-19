import { z } from 'zod';
import { pageOf, PaginationQuery } from '../common/pagination.js';
import { UuidField } from '../common/uuid.js';

const targetFields = {
  contactId: UuidField.optional().meta({ description: 'The ACTIVE contact the file belongs to' }),
  companyId: UuidField.optional().meta({ description: 'The ACTIVE company the file belongs to' }),
  dealId: UuidField.optional().meta({ description: 'The ACTIVE deal the file belongs to' }),
};
const exactlyOne = {
  message: 'must contain exactly one of contactId, companyId, dealId',
  path: ['query'], // the pipe prefixes the path: "query: must contain exactly one of ..."
};
const countTargets = (q: { contactId?: string; companyId?: string; dealId?: string }) =>
  [q.contactId, q.companyId, q.dealId].filter((v) => v !== undefined).length;

/** Upload: the file is in the multipart body, its target in the query (D3); exactly one target. */
export const UploadQuery = z.object(targetFields).refine((q) => countTargets(q) === 1, exactlyOne);
export type UploadQuery = z.infer<typeof UploadQuery>;

export const ListAttachmentsQuery = PaginationQuery.extend({
  ...targetFields,
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = the trash of deleted files (admin or owner)' }),
}).refine((q) => countTargets(q) === 1, exactlyOne);
export type ListAttachmentsQuery = z.infer<typeof ListAttachmentsQuery>;

export const AttachmentView = z.object({
  id: z.uuid(),
  fileName: z.string().meta({ description: 'Display name (sanitized); its extension matches the detected type' }),
  contentType: z.string().meta({ description: 'Detected from the file content, never taken from the client' }),
  sizeBytes: z.number().int(),
  sha256: z.string().meta({ description: 'Lower-case hex SHA-256 of the file' }),
  contactId: z.uuid().nullable(),
  companyId: z.uuid().nullable(),
  dealId: z.uuid().nullable(),
  uploaderId: z.uuid().nullable().meta({ description: 'Stays when the user leaves' }),
  uploader: z.object({ userId: z.uuid(), email: z.string() }).nullable().meta({ description: 'null when the uploader is no longer a member' }),
  createdAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
  purgeAt: z.iso.datetime().nullable().meta({ description: 'Trash only: from this moment the file is removed for good and cannot be restored (temporary policy, CRM-044); null for an active file' }),
});
export type AttachmentView = z.infer<typeof AttachmentView>;
export const AttachmentPage = pageOf(AttachmentView);
export type AttachmentPage = z.infer<typeof AttachmentPage>;
