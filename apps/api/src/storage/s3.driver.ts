import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { assertStorageKey, StorageObjectNotFoundError, type StorageDriver, type StorageObjectMeta } from './storage.driver.js';

export interface S3DriverOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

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

  async put(key: string, body: Buffer, meta: StorageObjectMeta): Promise<void> {
    assertStorageKey(key);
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
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
  }
}
