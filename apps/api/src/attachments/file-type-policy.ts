import { fileTypeFromBuffer } from 'file-type';

/** A type an attachment may have (CRM-008 §4.2): the stored `contentType`, the canonical extension and the accepted ones. */
export interface AllowedType {
  contentType: string;
  canonical: string;
  extensions: readonly string[];
}

const T = (contentType: string, canonical: string, extensions: readonly string[] = [canonical]): AllowedType => ({ contentType, canonical, extensions });

/** Detected MIME (from the bytes) -> what is stored. Everything else (zip, exe, html, svg, xml...) is refused. */
const BY_MAGIC: Readonly<Record<string, AllowedType>> = {
  'application/pdf': T('application/pdf', 'pdf'),
  'image/png': T('image/png', 'png'),
  'image/jpeg': T('image/jpeg', 'jpg', ['jpg', 'jpeg']),
  'image/gif': T('image/gif', 'gif'),
  'image/webp': T('image/webp', 'webp'),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': T('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': T('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'),
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': T('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'),
};

const TEXT_PLAIN = T('text/plain; charset=utf-8', 'txt');
const TEXT_CSV = T('text/csv; charset=utf-8', 'csv');

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Valid UTF-8 without a NUL byte (a binary file is not text). */
function isPlainUtf8(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  try {
    utf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** The extension of a name (lower case, without the dot), or '' when there is none. */
export const extensionOf = (name: string): string => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};

/**
 * The type of an upload, decided by its CONTENT (D4): magic bytes against the allowlist. The client's `Content-Type`
 * and extension never decide it; the extension only chooses between `.txt` and `.csv` for a file with no magic bytes
 * that is valid UTF-8 text. `null` = not allowed (415).
 */
export async function detectAllowedType(bytes: Buffer, clientName: string): Promise<AllowedType | null> {
  const detected = await fileTypeFromBuffer(bytes);
  if (detected) return BY_MAGIC[detected.mime] ?? null;
  const ext = extensionOf(clientName);
  if ((ext === 'txt' || ext === 'csv') && isPlainUtf8(bytes)) return ext === 'csv' ? TEXT_CSV : TEXT_PLAIN;
  return null;
}
