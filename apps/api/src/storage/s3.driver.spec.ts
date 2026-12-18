import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { S3Driver } from './s3.driver.js';
import { attachmentKey, StorageObjectNotFoundError } from './storage.driver.js';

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

  it('other SDK errors surface (not swallowed) and a key that is not ours never reaches the SDK', async () => {
    s3.on(PutObjectCommand).rejects(new Error('AccessDenied'));
    await expect(driver.put(key, Buffer.from('x'), { contentType: 'a/b', sha256: 'a'.repeat(64) })).rejects.toThrow('AccessDenied');
    s3.on(GetObjectCommand).rejects(Object.assign(new Error('boom'), { name: 'InternalError' }));
    await expect(driver.get(key)).rejects.toThrow('boom');
    s3.reset();
    await expect(driver.get('../x')).rejects.toThrow('Invalid storage key');
    await expect(driver.delete('x')).rejects.toThrow('Invalid storage key');
    expect(s3.calls()).toHaveLength(0);
  });
});
