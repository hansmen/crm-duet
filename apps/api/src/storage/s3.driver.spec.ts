import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { S3Driver } from './s3.driver.js';
import { attachmentKey, StorageError, StorageObjectNotFoundError } from './storage.driver.js';

describe('S3Driver (CRM-008 AC28, mocked client: no network)', () => {
  const s3 = mockClient(S3Client);
  const client = new S3Client({ region: 'eu-central-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
  const driver = new S3Driver({ bucket: 'bucket-1', region: 'eu-central-1' }, client);
  const key = attachmentKey(randomUUID(), randomUUID());

  beforeEach(() => s3.reset());
  afterAll(() => s3.restore());

  it('put sends bucket, key, content type, length and the base64 SHA-256 checksum', async () => {
    s3.on(PutObjectCommand).resolves({});
    const body = Buffer.from('pdf-bytes');
    const sha256 = createHash('sha256').update(body).digest('hex');
    await driver.put(key, body, { contentType: 'application/pdf', sha256 });
    const input = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
    expect(input).toMatchObject({
      Bucket: 'bucket-1',
      Key: key,
      ContentType: 'application/pdf',
      ContentLength: body.length,
      ChecksumSHA256: createHash('sha256').update(body).digest('base64'),
    });
    expect(input.Body).toEqual(body);
  });

  it('get returns a readable stream and the size', async () => {
    s3.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from('abc')]) as never, ContentLength: 3 });
    const out = await driver.get(key);
    expect(out.size).toBe(3);
    const chunks: Buffer[] = [];
    for await (const c of out.stream) chunks.push(Buffer.from(c as Buffer));
    expect(Buffer.concat(chunks).toString()).toBe('abc');
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input).toEqual({ Bucket: 'bucket-1', Key: key });
  });

  it('NoSuchKey / 404 -> StorageObjectNotFoundError', async () => {
    s3.on(GetObjectCommand).rejects(Object.assign(new Error('nope'), { name: 'NoSuchKey' }));
    await expect(driver.get(key)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
    s3.on(GetObjectCommand).rejects(Object.assign(new Error('nope'), { $metadata: { httpStatusCode: 404 } }));
    await expect(driver.get(key)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
  });

  it('delete calls DeleteObject with the key', async () => {
    s3.on(DeleteObjectCommand).resolves({});
    await driver.delete(key);
    expect(s3.commandCalls(DeleteObjectCommand)[0]!.args[0].input).toEqual({ Bucket: 'bucket-1', Key: key });
  });

  it('SDK errors surface as StorageError with the name and HTTP status ONLY (no message, ARN, key or stack of the SDK); a key that is not ours never reaches the SDK', async () => {
    const sdk = Object.assign(new Error('User arn:aws:iam::123456789012:user/x is not allowed on arn:aws:s3:::bucket-1/secret-key'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
    s3.on(PutObjectCommand).rejects(sdk);
    const err = await driver.put(key, Buffer.from('x'), { contentType: 'a/b', sha256: 'a'.repeat(64) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as StorageError).message).toBe('Storage put failed: AccessDenied (HTTP 403)');
    expect((err as StorageError).httpStatusCode).toBe(403);
    expect(JSON.stringify(err) + String((err as Error).stack)).not.toMatch(/arn:|123456789012|secret-key|bucket-1/);
    s3.on(GetObjectCommand).rejects(Object.assign(new Error('boom'), { name: 'InternalError', $metadata: { httpStatusCode: 500 } }));
    await expect(driver.get(key)).rejects.toThrow('Storage get failed: InternalError (HTTP 500)');
    s3.on(DeleteObjectCommand).rejects(new Error('x'));
    await expect(driver.delete(key)).rejects.toThrow('Storage delete failed: Error');
    s3.reset();
    await expect(driver.get('../x')).rejects.toThrow('Invalid storage key');
    await expect(driver.delete('x')).rejects.toThrow('Invalid storage key');
    expect(s3.calls()).toHaveLength(0);
  });
});

describe('S3Driver.list (CRM-042, mocked client)', () => {
  const s3 = mockClient(S3Client);
  const client = new S3Client({ region: 'eu-central-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
  const driver = new S3Driver({ bucket: 'bucket-1', region: 'eu-central-1' }, client);
  beforeEach(() => s3.reset());
  afterAll(() => s3.restore());

  it('sends prefix, MaxKeys and the continuation token; returns keys of the pattern with their date and the next token', async () => {
    const key = attachmentKey(randomUUID(), randomUUID());
    const date = new Date('2026-12-01T00:00:00Z');
    s3.on(ListObjectsV2Command).resolves({
      Contents: [{ Key: key, LastModified: date }, { Key: 'ws/not-a-key', LastModified: date }, { Key: `${key}.tmp`, LastModified: date }],
      IsTruncated: true,
      NextContinuationToken: 'tok2',
    });
    const page = await driver.list('ws/', { limit: 50, cursor: 'tok1' });
    expect(s3.commandCalls(ListObjectsV2Command)[0]!.args[0].input).toEqual({ Bucket: 'bucket-1', Prefix: 'ws/', MaxKeys: 50, ContinuationToken: 'tok1' });
    expect(page).toEqual({ objects: [{ key, lastModified: date }], nextCursor: 'tok2' });
  });

  it('the last page has no cursor; an empty bucket is an empty page; an SDK error is reduced to name and status', async () => {
    s3.on(ListObjectsV2Command).resolves({ IsTruncated: false });
    expect(await driver.list('ws/', { limit: 5 })).toEqual({ objects: [] });
    s3.on(ListObjectsV2Command).rejects(Object.assign(new Error('arn:aws:s3:::bucket-1 secret'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }));
    const err = await driver.list('ws/', { limit: 5 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as Error).message).toBe('Storage list failed: AccessDenied (HTTP 403)');
  });
});

