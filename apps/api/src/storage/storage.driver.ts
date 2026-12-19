import type { Readable } from 'node:stream';

/** Injection tokens (ADR 0012). Tests replace `STORAGE_OPTIONS` (own temp directory per test file, small size limit). */
export const STORAGE_DRIVER = Symbol('STORAGE_DRIVER');
export const STORAGE_OPTIONS = Symbol('STORAGE_OPTIONS');

export interface StorageObjectMeta {
  contentType: string;
  /** Lower-case hex SHA-256 of the body. */
  sha256: string;
}

/**
 * Where the bytes of attachments live (ADR 0012). Keys are produced only by `attachmentKey` (never user input);
 * `delete` is idempotent; `get` of a missing object throws `StorageObjectNotFoundError`.
 */
export interface StoredObject {
  key: string;
  lastModified: Date;
}

export interface StoredObjectPage {
  objects: StoredObject[];
  /** Pass it back as `cursor` for the next page; absent on the last page. */
  nextCursor?: string;
}

export interface StorageDriver {
  put(key: string, body: Buffer, meta: StorageObjectMeta): Promise<void>;
  /** Opens the object; the stream is ready to read, so a missing object fails here, before any HTTP header is sent. */
  get(key: string): Promise<{ stream: Readable; size?: number }>;
  delete(key: string): Promise<void>;
  /**
   * Objects whose key starts with `prefix` (only keys that match the attachment key pattern are returned), in ascending key
   * order, at most `limit` per page (CRM-042 orphan sweep). The cursor is opaque to the caller.
   */
  list(prefix: string, options: { limit: number; cursor?: string }): Promise<StoredObjectPage>;
}

export class StorageObjectNotFoundError extends Error {
  constructor() {
    super('Storage object not found');
    this.name = 'StorageObjectNotFoundError';
  }
}

/**
 * A failure of the storage backend, reduced to what is safe to log: the SDK error `name` and the HTTP status. The original error
 * (message, stack, request ids, bucket, ARN, key) is dropped on purpose; it never reaches the logs or a response.
 */
export class StorageError extends Error {
  constructor(
    operation: string,
    errorName: string,
    readonly httpStatusCode?: number,
  ) {
    super(`Storage ${operation} failed: ${errorName}${httpStatusCode === undefined ? '' : ` (HTTP ${httpStatusCode})`}`);
    this.name = 'StorageError';
  }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const KEY_PATTERN = new RegExp(`^ws/${UUID}/${UUID}$`);

/** The ONE place that builds a storage key: `ws/<workspaceId>/<attachmentId>` (both lower-case UUIDs). */
export function attachmentKey(workspaceId: string, attachmentId: string): string {
  const key = `ws/${workspaceId}/${attachmentId}`;
  assertStorageKey(key);
  return key;
}

/** A key that does not match the strict pattern is a bug of the application (never a client error): throws. */
export function assertStorageKey(key: string): void {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) throw new Error('Invalid storage key');
}

export interface StorageOptions {
  driver: 'local' | 's3';
  localDir: string;
  s3: { bucket?: string; region?: string; endpoint?: string; forcePathStyle: boolean };
  /** Largest accepted file (bytes); also the multer `fileSize` limit. */
  maxBytes: number;
}
