import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { assertStorageKey, KEY_PATTERN, StorageError, StorageObjectNotFoundError, type StorageDriver, type StorageObjectMeta, type StoredObjectPage } from './storage.driver.js';

export interface S3DriverOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

/** The SDK error reduced to `StorageError` (name + HTTP status only). */
const sanitize = (operation: string, err: unknown): StorageError => {
  const e = err as { name?: unknown; $metadata?: { httpStatusCode?: unknown } } | null;
  const status = e?.$metadata?.httpStatusCode;
  return new StorageError(operation, typeof e?.name === 'string' && /^[A-Za-z0-9_.]{1,64}$/.test(e.name) ? e.name : 'Error', typeof status === 'number' ? status : undefined);
};

const isNotFound = (err: unknown): boolean => {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
};

/**
 * Objects in an S3 (compatible) bucket (ADR 0012, D13). Credentials come ONLY from the AWS SDK default chain
 * (env, profile, role); nothing here reads or logs them. `PutObject` sends the SHA-256 so S3 verifies integrity.
 * Unit-tested against a mocked client only (no bucket is available).
 */
export class S3Driver implements StorageDriver {
  private readonly client: S3Client;

  constructor(
    private readonly options: S3DriverOptions,
    client?: S3Client,
  ) {
    this.client =
      client ??
      new S3Client({
        region: options.region,
        ...(options.endpoint ? { endpoint: options.endpoint } : {}),
        forcePathStyle: options.forcePathStyle ?? false,
        maxAttempts: 3,
        requestHandler: { connectionTimeout: 3000, requestTimeout: 30_000 },
      });
  }

  /** Releases the sockets of the client (application shutdown). */
  destroy(): void {
    this.client.destroy();
  }

  async put(key: string, body: Buffer, meta: StorageObjectMeta): Promise<void> {
    assertStorageKey(key);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.options.bucket,
          Key: key,
          Body: body,
          ContentType: meta.contentType,
          ContentLength: body.length,
          ChecksumSHA256: Buffer.from(meta.sha256, 'hex').toString('base64'),
        }),
      );
    } catch (err) {
      throw sanitize('put', err);
    }
  }

  async get(key: string) {
    assertStorageKey(key);
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.options.bucket, Key: key }));
      if (!out.Body) throw new StorageObjectNotFoundError();
      const stream = out.Body instanceof Readable ? out.Body : Readable.fromWeb(out.Body.transformToWebStream() as never);
      return { stream, size: out.ContentLength };
    } catch (err) {
      if (err instanceof StorageObjectNotFoundError) throw err;
      if (isNotFound(err)) throw new StorageObjectNotFoundError();
      throw sanitize('get', err);
    }
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
    } catch (err) {
      throw sanitize('delete', err);
    }
  }

  async list(prefix: string, options: { limit: number; cursor?: string }): Promise<StoredObjectPage> {
    try {
      const out = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.options.bucket, Prefix: prefix, MaxKeys: options.limit, ...(options.cursor ? { ContinuationToken: options.cursor } : {}) }),
      );
      const objects = (out.Contents ?? []).flatMap((o) => (o.Key !== undefined && o.LastModified !== undefined && KEY_PATTERN.test(o.Key) ? [{ key: o.Key, lastModified: o.LastModified }] : []));
      return { objects, ...(out.IsTruncated && out.NextContinuationToken ? { nextCursor: out.NextContinuationToken } : {}) };
    } catch (err) {
      throw sanitize('list', err);
    }
  }
}
